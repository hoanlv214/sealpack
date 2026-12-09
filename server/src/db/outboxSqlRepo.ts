import type { PoolClient } from "pg";
import type { WalrusSealAnchor } from "../services/poolEngine.js";
import type { PullRecord } from "../services/store.js";
import type { OutboxJobRecord, OutboxJobType } from "./types.js";

export async function claimNextOutboxJobSql(
  client: PoolClient,
  workerId: string,
  specificJobId?: string,
): Promise<OutboxJobRecord | null> {
  const res = await client.query<{
    job_id: string;
    job_type: OutboxJobType;
    idempotency_key: string;
    status: "PENDING" | "PROCESSING" | "COMPLETED" | "DEAD_LETTER";
    payload: Record<string, unknown>;
    attempts: number;
    max_attempts: number;
    last_error: string | null;
  }>(
    specificJobId
      ? `
      UPDATE sealpack_outbox_jobs
      SET status = 'PROCESSING',
          locked_by = $2,
          locked_at = NOW(),
          attempts = attempts + 1,
          updated_at = NOW()
      WHERE job_id = $1
        AND attempts < max_attempts
        AND (
          status = 'PENDING'
          OR (status = 'PROCESSING' AND locked_at <= NOW() - INTERVAL '120 seconds')
        )
      RETURNING job_id, job_type, idempotency_key, status, payload, attempts, max_attempts, last_error
      `
      : `
      WITH next_job AS (
        SELECT job_id
        FROM sealpack_outbox_jobs
        WHERE attempts < max_attempts
          AND (
            (status = 'PENDING' AND next_attempt_at <= NOW())
            OR (status = 'PROCESSING' AND locked_at <= NOW() - INTERVAL '120 seconds')
          )
        ORDER BY created_at ASC
        FOR UPDATE SKIP LOCKED
        LIMIT 1
      )
      UPDATE sealpack_outbox_jobs j
      SET status = 'PROCESSING',
          locked_by = $1,
          locked_at = NOW(),
          attempts = j.attempts + 1,
          updated_at = NOW()
      FROM next_job
      WHERE j.job_id = next_job.job_id
      RETURNING j.job_id, j.job_type, j.idempotency_key, j.status, j.payload, j.attempts, j.max_attempts, j.last_error
      `,
    specificJobId ? [specificJobId, workerId] : [workerId],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    jobId: row.job_id,
    jobType: row.job_type,
    idempotencyKey: row.idempotency_key,
    status: row.status,
    payload: row.payload,
    attempts: row.attempts,
    maxAttempts: row.max_attempts,
    lastError: row.last_error,
  };
}

export async function completeOutboxJobSql(client: PoolClient, jobId: string): Promise<void> {
  await client.query(
    `
    UPDATE sealpack_outbox_jobs
    SET status = 'COMPLETED',
        locked_by = NULL,
        locked_at = NULL,
        last_error = NULL,
        updated_at = NOW()
    WHERE job_id = $1
    `,
    [jobId],
  );
}

export async function retryOrFailOutboxJobSql(client: PoolClient, jobId: string, errorMsg: string): Promise<void> {
  await client.query(
    `
    UPDATE sealpack_outbox_jobs
    SET status = CASE WHEN attempts >= max_attempts THEN 'DEAD_LETTER' ELSE 'PENDING' END,
        last_error = $2,
        locked_by = NULL,
        locked_at = NULL,
        next_attempt_at = NOW() + (LEAST(300, POWER(2, LEAST(attempts, 8))::int) * INTERVAL '1 second'),
        updated_at = NOW()
    WHERE job_id = $1
      AND status <> 'COMPLETED'
    `,
    [jobId, errorMsg.slice(0, 1000)],
  );
}

export async function recordWalrusProofAnchoredSql(
  client: PoolClient,
  params: {
    cardInstanceIds: string[];
    proofKind: "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<PullRecord[]> {
  const updatedPulls: PullRecord[] = [];
  const proofStatus = params.anchor.mode === "live_walrus_morse" ? "ANCHORED" : "STAGED";
  for (const id of params.cardInstanceIds) {
    const updProof = await client.query<{ proof_id: string }>(
      `
      UPDATE sealpack_card_proofs
      SET proof_status = $11,
          receipt_content_sha256 = $3,
          walrus_blob_id = $4,
          walrus_blob_sha256 = $5,
          walrus_url = $6,
          mode = $7,
          entry_name = $8,
          collection_name = $9,
          payload = $10::jsonb,
          updated_at = NOW()
      WHERE card_instance_id = $1
        AND proof_kind = $2
        AND (proof_status IN ('STAGED', 'FAILED') OR walrus_blob_id IS NULL)
      RETURNING proof_id
      `,
      [
        id,
        params.proofKind,
        params.receiptContentSha256,
        params.walrusBlobId,
        params.walrusBlobSha256,
        params.anchor.walrusUrl || null,
        params.anchor.mode,
        params.anchor.entryName,
        params.anchor.collection,
        JSON.stringify(params.anchor),
        proofStatus,
      ],
    );

    if ((updProof.rowCount ?? 0) === 0) {
      continue;
    }

    if (params.proofKind === "REVEAL_RECEIPT") {
      await client.query(
        `
        UPDATE sealpack_card_instances
        SET walrus_blob_id = COALESCE(walrus_blob_id, $2),
            walrus_blob_sha256 = COALESCE(walrus_blob_sha256, $3),
            updated_at = NOW()
        WHERE card_instance_id = $1
        `,
        [id, params.walrusBlobId, params.walrusBlobSha256],
      );
    }

    const legacyRes = await client.query<{ record: PullRecord }>(`SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`, [id]);
    const rec = legacyRes.rows[0]?.record;
    if (rec) {
      if (params.proofKind === "REVEAL_RECEIPT") {
        rec.walrusPullProof = params.anchor;
      } else {
        rec.walrusBuybackProof = params.anchor;
      }
      await client.query(`UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`, [id, JSON.stringify(rec)]);
      updatedPulls.push(rec);
    }
  }
  return updatedPulls;
}
