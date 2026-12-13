import type { PoolClient } from "pg";
import type { MachineId } from "../catalog/cards.js";
import type { MachinePool, WalrusSealAnchor } from "../services/poolEngine.js";
import type { PullRecord } from "../services/store.js";
import type { OutboxJobRecord, OutboxJobType } from "./types.js";

export async function claimNextOutboxJobSql(
  client: PoolClient,
  workerId: string,
  specificJobId?: string,
  jobTypes?: OutboxJobType[],
): Promise<OutboxJobRecord | null> {
  const normalizedTypes =
    Array.isArray(jobTypes) && jobTypes.length > 0 ? jobTypes : null;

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
          AND ($2::text[] IS NULL OR job_type = ANY($2::text[]))
          AND (
            (status = 'PENDING' AND next_attempt_at <= NOW())
            OR (status = 'PROCESSING' AND locked_at <= NOW() - INTERVAL '120 seconds')
          )
        ORDER BY
          CASE job_type
            WHEN 'SETTLE_VAULT_ORDER' THEN 1
            WHEN 'RECONCILE_ARC_PAYOUT' THEN 2
            WHEN 'REFUND_GIFT_ORDER' THEN 2
            WHEN 'REFUND_BATTLE_ORDER' THEN 2
            WHEN 'REFUND_REJECTED_ORDER' THEN 2
            WHEN 'RECONCILE_ARC_WITHDRAW' THEN 2
            WHEN 'WITHDRAW_ARC_ERC721' THEN 3
            WHEN 'BURN_ARC_ERC721' THEN 3
            WHEN 'MINT_ARC_ERC721' THEN 4
            WHEN 'ANCHOR_WALRUS_POOL_SEAL' THEN 5
            WHEN 'ANCHOR_WALRUS_VAULT_SEAL' THEN 5
            ELSE 6
          END ASC,
          created_at ASC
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
    specificJobId ? [specificJobId, workerId] : [workerId, normalizedTypes],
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

export async function recordWalrusPoolSealedSql(
  client: PoolClient,
  params: {
    machineId: string;
    poolId: string;
    receiptContentSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<{ updatedPool: MachinePool | null }> {
  const poolRes = await client.query<{
    machine_id: string;
    pool_id: string;
    batch_number: number;
    merkle_root: string;
    walrus_seal: WalrusSealAnchor | null;
    slots: MachinePool["slots"];
    created_at: string;
  }>(
    `
    SELECT machine_id, pool_id, batch_number, merkle_root, walrus_seal, slots, created_at
    FROM sealpack_pools
    WHERE machine_id = $1 AND pool_id = $2
    FOR UPDATE
    `,
    [params.machineId, params.poolId],
  );

  const row = poolRes.rows[0];
  const mergedSeal: WalrusSealAnchor = {
    ...params.anchor,
    // Keep the initial sealedAt (createdAt) so sealedBeforePayment stays valid when sealed asynchronously
    sealedAt: row?.walrus_seal?.sealedAt || params.anchor.sealedAt,
  };

  let updatedPool: MachinePool | null = null;
  if (row) {
    await client.query(
      `
      UPDATE sealpack_pools
      SET walrus_seal = $3::jsonb,
          updated_at = NOW()
      WHERE machine_id = $1 AND pool_id = $2
      `,
      [params.machineId, params.poolId, JSON.stringify(mergedSeal)],
    );
    updatedPool = {
      poolId: row.pool_id,
      machineId: row.machine_id as MachineId,
      batchNumber: row.batch_number,
      merkleRoot: row.merkle_root,
      walrusSeal: mergedSeal,
      slots: row.slots,
      createdAt:
        typeof row.created_at === "string" ? row.created_at : new Date(row.created_at).toISOString(),
    };
  }

  const proofStatus = params.anchor.mode === "live_walrus_morse" ? "ANCHORED" : "STAGED";
  await client.query(
    `
    UPDATE sealpack_card_proofs
    SET proof_status = $8,
        receipt_content_sha256 = $2,
        walrus_blob_id = $3,
        walrus_blob_sha256 = $2,
        walrus_url = $4,
        mode = $5,
        entry_name = $6,
        collection_name = $7,
        payload = $9::jsonb,
        updated_at = NOW()
    WHERE proof_kind = 'POOL_SEAL'
      AND card_instance_id IN (
        SELECT card_instance_id FROM sealpack_card_instances WHERE pool_id = $1
      )
      AND (proof_status IN ('STAGED', 'FAILED') OR walrus_blob_id IS NULL)
    `,
    [
      params.poolId,
      params.receiptContentSha256,
      params.anchor.blobId || null,
      params.anchor.walrusUrl || null,
      params.anchor.mode,
      params.anchor.entryName,
      params.anchor.collection,
      proofStatus,
      JSON.stringify(mergedSeal),
    ],
  );

  // Also update walrusPoolSeal inside legacy pull JSON records for pulls drawn from this pool
  const pullRes = await client.query<{ pull_id: string; record: PullRecord }>(
    `
    SELECT p.pull_id, p.record
    FROM sealpack_pulls p
    INNER JOIN sealpack_card_instances ci ON ci.legacy_pull_id = p.pull_id
    WHERE ci.pool_id = $1
    FOR UPDATE OF p
    `,
    [params.poolId],
  );
  for (const pr of pullRes.rows) {
    const rec = pr.record;
    if (rec && (!rec.walrusPoolSeal || rec.walrusPoolSeal.mode !== "live_walrus_morse")) {
      rec.walrusPoolSeal = {
        ...mergedSeal,
        sealedAt: rec.walrusPoolSeal?.sealedAt || mergedSeal.sealedAt,
      };
      await client.query(`UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`, [
        pr.pull_id,
        JSON.stringify(rec),
      ]);
    }
  }

  return { updatedPool };
}
