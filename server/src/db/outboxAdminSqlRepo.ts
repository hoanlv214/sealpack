import type { Pool, PoolClient } from "pg";
import type { MachineId } from "../catalog/cards.js";
import type { NetworkRuntimeConfig } from "../config.js";
import type { MachinePool, WalrusSealAnchor } from "../services/poolEngine.js";
import type { PullRecord } from "../services/store.js";
import type { OutboxJobType } from "./types.js";

export interface OutboxLaneCounts {
  pending: number;
  processing: number;
  completed: number;
  deadLetter: number;
}

export interface OutboxDiagnosticsDTO {
  lanes: {
    arc: OutboxLaneCounts;
    walrus: OutboxLaneCounts;
  };
  byJobType: Record<string, OutboxLaneCounts>;
  recentDeadLetters: Array<{
    jobId: string;
    jobType: OutboxJobType;
    attempts: number;
    maxAttempts: number;
    lastError: string | null;
    updatedAt: string;
  }>;
  backlog: {
    stagedProofsCount: number;
    localStagedPoolsCount: number;
    unsettledOrdersCount: number;
    stuckMintPendingCount: number;
    unmintedEligibleCardsCount: number;
    pendingPayoutsCount: number;
    staleReservedNoncesCount: number;
  };
}

const ARC_JOB_TYPE_SET = new Set<string>([
  "SETTLE_VAULT_ORDER",
  "RECONCILE_ARC_PAYOUT",
  "REFUND_GIFT_ORDER",
  "REFUND_BATTLE_ORDER",
  "REFUND_REJECTED_ORDER",
  "RECONCILE_ARC_WITHDRAW",
  "WITHDRAW_ARC_ERC721",
  "BURN_ARC_ERC721",
  "MINT_ARC_ERC721",
]);

function emptyCounts(): OutboxLaneCounts {
  return { pending: 0, processing: 0, completed: 0, deadLetter: 0 };
}

export async function getOutboxDiagnosticsSql(
  pool: Pool,
  netCfg: NetworkRuntimeConfig,
): Promise<OutboxDiagnosticsDTO> {
  const [aggRes, dlRes, backlogRes] = await Promise.all([
    pool.query<{ job_type: OutboxJobType; status: string; cnt: number }>(`
      SELECT job_type, status, COUNT(*)::int AS cnt
      FROM sealpack_outbox_jobs
      GROUP BY job_type, status
    `),
    pool.query<{
      job_id: string;
      job_type: OutboxJobType;
      attempts: number;
      max_attempts: number;
      last_error: string | null;
      updated_at: string;
    }>(`
      SELECT job_id, job_type, attempts, max_attempts, last_error, updated_at
      FROM sealpack_outbox_jobs
      WHERE status = 'DEAD_LETTER'
      ORDER BY updated_at DESC
      LIMIT 15
    `),
    pool.query<{
      staged_proofs: number;
      local_staged_pools: number;
      unsettled_orders: number;
      stuck_mint_pending: number;
      unminted_cards: number;
      pending_payouts: number;
      stale_nonces: number;
    }>(
      `
      SELECT
        (
          SELECT COUNT(*)::int
          FROM sealpack_card_proofs cp
          INNER JOIN sealpack_card_instances ci ON ci.card_instance_id = cp.card_instance_id
          WHERE cp.proof_kind = 'REVEAL_RECEIPT'
            AND (cp.proof_status IN ('STAGED', 'FAILED') OR cp.walrus_blob_id IS NULL)
            AND (
              $1::boolean = FALSE
              OR ci.funding_source NOT IN ('SPONSORED_DEMO', 'HOUSE_BOT', 'FREE_DAILY')
            )
        ) AS staged_proofs,
        (
          SELECT COUNT(*)::int
          FROM sealpack_pools
          WHERE COALESCE(walrus_seal->>'mode', 'local_staged') <> 'live_walrus_morse'
        ) AS local_staged_pools,
        (
          SELECT COUNT(DISTINCT ci.vault_order_id)::int
          FROM sealpack_card_instances ci
          WHERE ci.vault_order_id IS NOT NULL
            AND NOT EXISTS (
              SELECT 1 FROM sealpack_outbox_jobs oj
              WHERE oj.idempotency_key = 'settle_vault_order:' || lower(ci.vault_order_id)
                AND oj.status = 'COMPLETED'
            )
        ) AS unsettled_orders,
        (
          SELECT COUNT(*)::int
          FROM sealpack_card_instances
          WHERE mint_status = 'MINT_PENDING'
            AND updated_at <= NOW() - INTERVAL '180 seconds'
        ) AS stuck_mint_pending,
        (
          SELECT COUNT(*)::int
          FROM sealpack_card_instances
          WHERE mint_status = 'NONE'
            AND ownership_state = 'OWNED'
            AND funding_source <> 'FREE_DAILY'
            AND ($1::boolean = FALSE OR funding_source = 'REAL_USDC')
        ) AS unminted_cards,
        (
          SELECT COUNT(*)::int
          FROM sealpack_payouts
          WHERE status IN ('PENDING', 'BROADCAST', 'UNKNOWN')
            AND created_at <= NOW() - INTERVAL '60 seconds'
        ) AS pending_payouts,
        (
          SELECT COUNT(*)::int
          FROM sealpack_arc_nonces
          WHERE chain_id = $2
            AND status = 'RESERVED'
            AND tx_hash IS NULL
            AND reserved_at <= NOW() - INTERVAL '120 seconds'
        ) AS stale_nonces
      `,
      [netCfg.isMainnet, netCfg.arc.chainId],
    ),
  ]);

  const arc = emptyCounts();
  const walrus = emptyCounts();
  const byJobType: Record<string, OutboxLaneCounts> = {};

  for (const row of aggRes.rows) {
    if (!byJobType[row.job_type]) {
      byJobType[row.job_type] = emptyCounts();
    }
    const bucket = ARC_JOB_TYPE_SET.has(row.job_type) ? arc : walrus;
    const perType = byJobType[row.job_type];
    const count = Number(row.cnt || 0);
    if (row.status === "PENDING") {
      bucket.pending += count;
      perType.pending += count;
    } else if (row.status === "PROCESSING") {
      bucket.processing += count;
      perType.processing += count;
    } else if (row.status === "COMPLETED") {
      bucket.completed += count;
      perType.completed += count;
    } else if (row.status === "DEAD_LETTER") {
      bucket.deadLetter += count;
      perType.deadLetter += count;
    }
  }

  const b = backlogRes.rows[0];
  return {
    lanes: { arc, walrus },
    byJobType,
    recentDeadLetters: dlRes.rows.map((r) => ({
      jobId: r.job_id,
      jobType: r.job_type,
      attempts: r.attempts,
      maxAttempts: r.max_attempts,
      lastError: r.last_error,
      updatedAt:
        typeof r.updated_at === "string" ? r.updated_at : new Date(r.updated_at).toISOString(),
    })),
    backlog: {
      stagedProofsCount: b?.staged_proofs ?? 0,
      localStagedPoolsCount: b?.local_staged_pools ?? 0,
      unsettledOrdersCount: b?.unsettled_orders ?? 0,
      stuckMintPendingCount: b?.stuck_mint_pending ?? 0,
      unmintedEligibleCardsCount: b?.unminted_cards ?? 0,
      pendingPayoutsCount: b?.pending_payouts ?? 0,
      staleReservedNoncesCount: b?.stale_nonces ?? 0,
    },
  };
}

export async function requeueDeadLetterJobsSql(
  client: PoolClient,
  params: {
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
  },
): Promise<{ requeuedJobIds: string[] }> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(params.limit || 50)));
  const typeFilter = Array.isArray(params.jobTypes) && params.jobTypes.length > 0 ? params.jobTypes : null;
  const includeFailClosed = Boolean(params.includeFailClosed);

  const res = await client.query<{ job_id: string }>(
    `
    WITH target AS (
      SELECT job_id
      FROM sealpack_outbox_jobs
      WHERE status = 'DEAD_LETTER'
        AND ($1::text[] IS NULL OR job_type = ANY($1::text[]))
        AND ($2::boolean = TRUE OR COALESCE(last_error, '') NOT LIKE 'Fail-closed:%')
      ORDER BY updated_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT $3
    )
    UPDATE sealpack_outbox_jobs j
    SET status = 'PENDING',
        attempts = 0,
        locked_by = NULL,
        locked_at = NULL,
        next_attempt_at = NOW(),
        updated_at = NOW()
    FROM target
    WHERE j.job_id = target.job_id
    RETURNING j.job_id
    `,
    [typeFilter, includeFailClosed, safeLimit],
  );
  return { requeuedJobIds: res.rows.map((r) => r.job_id) };
}

export async function releaseStaleProcessingJobsSql(
  client: PoolClient,
  staleSeconds = 120,
): Promise<{ releasedJobIds: string[] }> {
  const safeSec = Math.max(30, Math.floor(staleSeconds));
  const res = await client.query<{ job_id: string }>(
    `
    UPDATE sealpack_outbox_jobs
    SET status = 'PENDING',
        locked_by = NULL,
        locked_at = NULL,
        next_attempt_at = NOW(),
        updated_at = NOW()
    WHERE status = 'PROCESSING'
      AND locked_at <= NOW() - ($1 * INTERVAL '1 second')
    RETURNING job_id
    `,
    [safeSec],
  );
  return { releasedJobIds: res.rows.map((r) => r.job_id) };
}

export async function reconcileStaleReservedNoncesSql(
  client: PoolClient,
  params: {
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
    onChainConfirmedNonce: number;
    staleSeconds?: number;
    dryRun?: boolean;
  },
): Promise<{
  inspected: number;
  releasedGapNonces: number[];
  markedUnknownNonces: number[];
}> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  const safeSec = Math.max(30, Math.floor(params.staleSeconds ?? 120));

  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [
    `arc_nonce:${params.chainId}:${fromLower}`,
  ]);

  const staleRes = await client.query<{ nonce: string }>(
    `
    SELECT nonce::text AS nonce
    FROM sealpack_arc_nonces
    WHERE chain_id = $1
      AND from_address = $2
      AND status = 'RESERVED'
      AND tx_hash IS NULL
      AND reserved_at <= NOW() - ($3 * INTERVAL '1 second')
    ORDER BY nonce ASC
    FOR UPDATE
    `,
    [params.chainId, fromLower, safeSec],
  );

  const releasedGapNonces: number[] = [];
  const markedUnknownNonces: number[] = [];

  for (const row of staleRes.rows) {
    const n = Number(row.nonce);
    if (!Number.isFinite(n)) continue;
    if (n >= params.onChainPendingNonce) {
      releasedGapNonces.push(n);
      if (!params.dryRun) {
        await client.query(
          `
          UPDATE sealpack_arc_nonces
          SET status = 'FAILED',
              updated_at = NOW()
          WHERE chain_id = $1 AND from_address = $2 AND nonce = $3 AND status = 'RESERVED' AND tx_hash IS NULL
          `,
          [params.chainId, fromLower, n],
        );
      }
    } else if (n < params.onChainConfirmedNonce) {
      markedUnknownNonces.push(n);
      if (!params.dryRun) {
        await client.query(
          `
          UPDATE sealpack_arc_nonces
          SET status = 'UNKNOWN',
              updated_at = NOW()
          WHERE chain_id = $1 AND from_address = $2 AND nonce = $3 AND status = 'RESERVED' AND tx_hash IS NULL
          `,
          [params.chainId, fromLower, n],
        );
      }
    }
  }

  return {
    inspected: staleRes.rows.length,
    releasedGapNonces,
    markedUnknownNonces,
  };
}

export async function listStuckMintPendingCardsSql(
  pool: Pool,
  staleSeconds = 180,
  limit = 50,
): Promise<Array<{ cardInstanceId: string; tokenUri: string | null }>> {
  const safeSec = Math.max(30, Math.floor(staleSeconds));
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{ card_instance_id: string; token_uri: string | null }>(
    `
    SELECT card_instance_id, token_uri
    FROM sealpack_card_instances
    WHERE mint_status = 'MINT_PENDING'
      AND updated_at <= NOW() - ($1 * INTERVAL '1 second')
    ORDER BY updated_at ASC
    LIMIT $2
    `,
    [safeSec, safeLimit],
  );
  return res.rows.map((r) => ({
    cardInstanceId: r.card_instance_id,
    tokenUri: r.token_uri,
  }));
}

export async function recoverStuckMintConfirmedSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    contractAddress: string;
    tokenId: string;
    txHash?: string | null;
    tokenUri?: string | null;
  },
): Promise<void> {
  const contractLower = params.contractAddress.trim().toLowerCase();
  const cleanHash = params.txHash ? params.txHash.trim().toLowerCase() : null;

  // Trigger chk requires erc721_contract, erc721_token_id, and mint_tx_hash to all be non-null.
  const nonceHashRes = !cleanHash
    ? await client.query<{ tx_hash: string }>(
        `
        SELECT tx_hash
        FROM sealpack_arc_nonces
        WHERE tx_purpose = 'ERC721_MINT' AND entity_id = $1 AND tx_hash IS NOT NULL
        ORDER BY updated_at DESC
        LIMIT 1
        `,
        [params.cardInstanceId],
      )
    : null;
  const resolvedTxHash =
    cleanHash || nonceHashRes?.rows[0]?.tx_hash || `onchain-recovered:${params.tokenId}`;

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET mint_status = 'MINTED_ONCHAIN',
        erc721_contract = $2,
        erc721_token_id = $3,
        mint_tx_hash = COALESCE(mint_tx_hash, $4),
        token_uri = COALESCE(token_uri, $5),
        updated_at = NOW()
    WHERE card_instance_id = $1
      AND mint_status <> 'MINTED_ONCHAIN'
    `,
    [params.cardInstanceId, contractLower, params.tokenId, resolvedTxHash, params.tokenUri ?? null],
  );

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'CONFIRMED',
        tx_hash = COALESCE(tx_hash, $2),
        updated_at = NOW()
    WHERE tx_purpose = 'ERC721_MINT' AND entity_id = $1 AND status IN ('RESERVED', 'BROADCAST', 'UNKNOWN')
    `,
    [params.cardInstanceId, resolvedTxHash],
  );

  await client.query(
    `
    UPDATE sealpack_outbox_jobs
    SET status = 'COMPLETED',
        locked_by = NULL,
        locked_at = NULL,
        last_error = NULL,
        updated_at = NOW()
    WHERE idempotency_key = $1 AND status <> 'COMPLETED'
    `,
    [`mint_arc_erc721:${params.cardInstanceId}`],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      arc_tx_hash, metadata
    )
    VALUES ($1, $2, 'NFT_MINTED', 'OWNED', 'OWNED', $3, $4::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_nftmint_${params.cardInstanceId}`.slice(0, 120),
      params.cardInstanceId,
      resolvedTxHash,
      JSON.stringify({
        contractAddress: contractLower,
        tokenId: params.tokenId,
        recovered: true,
      }),
    ],
  );
}

export async function resetStuckMintPendingToNoneSql(
  client: PoolClient,
  params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
  },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET mint_status = 'NONE',
        updated_at = NOW()
    WHERE card_instance_id = $1
      AND mint_status = 'MINT_PENDING'
      AND mint_tx_hash IS NULL
    `,
    [params.cardInstanceId],
  );

  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'FAILED',
        updated_at = NOW()
    WHERE chain_id = $1
      AND from_address = $2
      AND tx_purpose = 'ERC721_MINT'
      AND entity_id = $3
      AND status = 'RESERVED'
      AND tx_hash IS NULL
    `,
    [params.chainId, fromLower, params.cardInstanceId],
  );

  const jobId = `job_nftmint_${params.cardInstanceId}`.slice(0, 120);
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload, next_attempt_at
    )
    VALUES ($1, 'MINT_ARC_ERC721', $2, 'PENDING', $3::jsonb, NOW())
    ON CONFLICT (idempotency_key) DO UPDATE SET
      status = 'PENDING',
      attempts = 0,
      locked_by = NULL,
      locked_at = NULL,
      next_attempt_at = NOW(),
      updated_at = NOW()
    WHERE sealpack_outbox_jobs.status IN ('DEAD_LETTER', 'PROCESSING')
    `,
    [jobId, `mint_arc_erc721:${params.cardInstanceId}`, JSON.stringify({ cardInstanceId: params.cardInstanceId })],
  );
}

export async function listUnsettledVaultOrdersSql(
  pool: Pool,
  limit = 50,
): Promise<Array<{ orderId: string; anchorRef: string }>> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{ order_id: string; anchor_ref: string | null }>(
    `
    WITH card_orders AS (
      SELECT ci.vault_order_id AS order_id, ci.receipt_content_sha256 AS anchor_ref, ci.revealed_at
      FROM sealpack_card_instances ci
      WHERE ci.vault_order_id IS NOT NULL
        AND ci.ownership_state <> 'FROZEN'
      UNION ALL
      SELECT jsonb_array_elements_text(ci.vault_order_ids) AS order_id, ci.receipt_content_sha256 AS anchor_ref, ci.revealed_at
      FROM sealpack_card_instances ci
      WHERE jsonb_typeof(ci.vault_order_ids) = 'array'
        AND ci.ownership_state <> 'FROZEN'
    )
    SELECT DISTINCT ON (lower(co.order_id))
      co.order_id,
      co.anchor_ref
    FROM card_orders co
    WHERE co.order_id IS NOT NULL
      AND co.order_id ~ '^0x[0-9a-fA-F]{64}$'
      AND NOT EXISTS (
        SELECT 1 FROM sealpack_outbox_jobs oj
        WHERE oj.idempotency_key = 'settle_vault_order:' || lower(co.order_id)
          AND oj.status IN ('PENDING', 'PROCESSING', 'COMPLETED')
      )
    ORDER BY lower(co.order_id), co.revealed_at ASC
    LIMIT $1
    `,
    [safeLimit],
  );
  return res.rows.map((r) => ({
    orderId: r.order_id,
    anchorRef: r.anchor_ref || `backfill:${r.order_id}`,
  }));
}

export async function freezeCardsForRefundedOrderSql(
  client: PoolClient,
  params: { orderId: string; reason: string },
): Promise<{ frozenCardInstanceIds: string[] }> {
  const orderLower = params.orderId.trim().toLowerCase();
  const cardsRes = await client.query<{
    card_instance_id: string;
    ownership_state: string;
    current_owner_wallet: string | null;
  }>(
    `
    SELECT ci.card_instance_id, ci.ownership_state, ci.current_owner_wallet
    FROM sealpack_card_instances ci
    WHERE ci.ownership_state NOT IN ('BOUGHT_BACK', 'WITHDRAWN', 'FROZEN')
      AND (
        lower(COALESCE(ci.vault_order_id, '')) = $1
        OR (
          jsonb_typeof(ci.vault_order_ids) = 'array'
          AND EXISTS (
            SELECT 1 FROM jsonb_array_elements_text(ci.vault_order_ids) elem
            WHERE lower(elem) = $1
          )
        )
        OR (
          ci.origin_type = 'VAULT_GRAIL'
          AND EXISTS (
            SELECT 1
            FROM sealpack_vaults v
            CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.record->'contributions', '[]'::jsonb)) AS contrib
            WHERE v.vault_id = ci.pool_id
              AND lower(COALESCE(contrib->'arcPayment'->>'orderId', '')) = $1
          )
        )
      )
    ORDER BY ci.card_instance_id ASC
    FOR UPDATE OF ci
    `,
    [orderLower],
  );

  if (cardsRes.rows.length === 0) return { frozenCardInstanceIds: [] };

  const targetIds = cardsRes.rows.map((r) => r.card_instance_id);
  const targetSet = new Set(targetIds);

  const openTradesRes = await client.query<{ trade_id: string }>(
    `
    SELECT DISTINCT ti.trade_id
    FROM sealpack_trade_items ti
    JOIN sealpack_trades t ON t.trade_id = ti.trade_id
    WHERE ti.card_instance_id = ANY($1::text[])
      AND t.status = 'OPEN'
    `,
    [targetIds],
  );
  for (const tr of openTradesRes.rows) {
    const otherOffered = await client.query<{ card_instance_id: string }>(
      `SELECT card_instance_id FROM sealpack_trade_items WHERE trade_id = $1 AND side = 'OFFERED' AND is_active = TRUE`,
      [tr.trade_id],
    );
    await client.query(`UPDATE sealpack_trade_items SET is_active = FALSE WHERE trade_id = $1`, [tr.trade_id]);
    await client.query(
      `UPDATE sealpack_trades SET status = 'CANCELLED', cancelled_at = NOW(), updated_at = NOW() WHERE trade_id = $1 AND status = 'OPEN'`,
      [tr.trade_id],
    );
    for (const o of otherOffered.rows) {
      if (!targetSet.has(o.card_instance_id)) {
        await client.query(
          `UPDATE sealpack_card_instances SET ownership_state = 'OWNED', updated_at = NOW() WHERE card_instance_id = $1 AND ownership_state = 'TRADE_PENDING'`,
          [o.card_instance_id],
        );
      }
    }
  }

  await client.query(
    `UPDATE sealpack_payout_items SET is_active = FALSE WHERE card_instance_id = ANY($1::text[]) AND is_active = TRUE`,
    [targetIds],
  );

  const frozenCardInstanceIds: string[] = [];
  for (const row of cardsRes.rows) {
    await client.query(
      `UPDATE sealpack_card_instances SET ownership_state = 'FROZEN', updated_at = NOW() WHERE card_instance_id = $1`,
      [row.card_instance_id],
    );
    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, metadata
      )
      VALUES ($1, $2, 'ESCROW_REFUNDED_FREEZE', $3, 'FROZEN', $4, $4, $5::jsonb)
      ON CONFLICT (event_id) DO NOTHING
      `,
      [
        `evt_freeze_${row.card_instance_id}_${orderLower.slice(2, 10)}`.slice(0, 120),
        row.card_instance_id,
        row.ownership_state,
        row.current_owner_wallet,
        JSON.stringify({ orderId: orderLower, reason: params.reason }),
      ],
    );
    frozenCardInstanceIds.push(row.card_instance_id);
  }
  return { frozenCardInstanceIds };
}

export async function listStuckWithdrawPendingCardsSql(
  pool: Pool,
  staleSeconds = 60,
  limit = 50,
): Promise<
  Array<{
    cardInstanceId: string;
    erc721Contract: string;
    erc721TokenId: string;
    currentOwnerWallet: string | null;
    txHash: string | null;
    nonce: number | null;
    recipientWallet: string | null;
  }>
> {
  const safeStale = Math.max(5, Math.floor(staleSeconds));
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{
    card_instance_id: string;
    erc721_contract: string;
    erc721_token_id: string;
    current_owner_wallet: string | null;
    tx_hash: string | null;
    nonce: string | null;
    entity_id: string | null;
  }>(
    `
    SELECT
      ci.card_instance_id,
      ci.erc721_contract,
      ci.erc721_token_id,
      ci.current_owner_wallet,
      n.tx_hash,
      n.nonce::text,
      n.entity_id
    FROM sealpack_card_instances ci
    LEFT JOIN LATERAL (
      SELECT tx_hash, nonce, entity_id
      FROM sealpack_arc_nonces
      WHERE tx_purpose = 'ERC721_WITHDRAW'
        AND entity_id LIKE ci.card_instance_id || ':%'
      ORDER BY reserved_at DESC
      LIMIT 1
    ) n ON TRUE
    WHERE ci.ownership_state = 'WITHDRAW_PENDING'
      AND ci.erc721_contract IS NOT NULL
      AND ci.erc721_token_id IS NOT NULL
      AND ci.updated_at <= NOW() - ($1::int * INTERVAL '1 second')
    ORDER BY ci.updated_at ASC
    LIMIT $2
    `,
    [safeStale, safeLimit],
  );
  return res.rows.map((r) => ({
    cardInstanceId: r.card_instance_id,
    erc721Contract: r.erc721_contract,
    erc721TokenId: r.erc721_token_id,
    currentOwnerWallet: r.current_owner_wallet,
    txHash: r.tx_hash,
    nonce: r.nonce !== null ? Number(r.nonce) : null,
    recipientWallet:
      r.entity_id && r.entity_id.includes(":") ? r.entity_id.split(":").slice(1).join(":") : null,
  }));
}

export async function recoverStuckWithdrawConfirmedSql(
  client: PoolClient,
  params: { cardInstanceId: string; recipientWallet: string; txHash?: string | null },
): Promise<void> {
  const recipientLower = params.recipientWallet.trim().toLowerCase();
  const resolvedTxHash =
    params.txHash && /^0x[0-9a-fA-F]{64}$/.test(params.txHash.trim())
      ? params.txHash.trim().toLowerCase()
      : `onchain_recovered_withdraw:${params.cardInstanceId}`;

  await client.query(
    `
    UPDATE sealpack_card_instances
    SET ownership_state = 'WITHDRAWN',
        current_owner_wallet = $2,
        withdraw_tx_hash = COALESCE(withdraw_tx_hash, $3),
        withdrawn_at = COALESCE(withdrawn_at, NOW()),
        updated_at = NOW()
    WHERE card_instance_id = $1 AND ownership_state = 'WITHDRAW_PENDING'
    `,
    [params.cardInstanceId, recipientLower, resolvedTxHash],
  );
  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'CONFIRMED', tx_hash = COALESCE(tx_hash, $2), updated_at = NOW()
    WHERE tx_purpose = 'ERC721_WITHDRAW' AND entity_id LIKE $1 || ':%' AND status IN ('RESERVED', 'BROADCAST', 'UNKNOWN')
    `,
    [params.cardInstanceId, resolvedTxHash],
  );
  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state, to_wallet, arc_tx_hash, metadata
    )
    VALUES ($1, $2, 'WITHDRAW_CONFIRMED', 'WITHDRAW_PENDING', 'WITHDRAWN', $3, $4, $5::jsonb)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [`evt_wconf_${params.cardInstanceId}`.slice(0, 120), params.cardInstanceId, recipientLower, resolvedTxHash, JSON.stringify({ recovered: true })],
  );
  const legRes = await client.query<{ record: PullRecord }>(`SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`, [params.cardInstanceId]);
  const rec = legRes.rows[0]?.record;
  if (rec) {
    rec.ownerWallet = recipientLower;
    await client.query(`UPDATE sealpack_pulls SET owner_wallet = $2, record = $3::jsonb WHERE pull_id = $1`, [params.cardInstanceId, recipientLower, JSON.stringify(rec)]);
  }
}

export async function resetStuckWithdrawPendingToOwnedSql(
  client: PoolClient,
  params: { cardInstanceId: string; chainId: number; fromAddress: string; nonce?: number | null; reason: string },
): Promise<void> {
  const fromLower = params.fromAddress.trim().toLowerCase();
  await client.query(
    `
    UPDATE sealpack_card_instances
    SET ownership_state = 'OWNED', updated_at = NOW()
    WHERE card_instance_id = $1 AND ownership_state = 'WITHDRAW_PENDING' AND withdraw_tx_hash IS NULL
    `,
    [params.cardInstanceId],
  );
  if (typeof params.nonce === "number" && Number.isInteger(params.nonce) && params.nonce >= 0) {
    await client.query(
      `
      UPDATE sealpack_arc_nonces
      SET status = 'FAILED', updated_at = NOW()
      WHERE chain_id = $1 AND from_address = $2 AND nonce = $3 AND status IN ('RESERVED', 'BROADCAST', 'UNKNOWN')
      `,
      [params.chainId, fromLower, params.nonce],
    );
  }
  await client.query(
    `
    INSERT INTO sealpack_ownership_events (event_id, card_instance_id, event_type, from_state, to_state, metadata)
    VALUES ($1, $2, 'WITHDRAW_FAILED', 'WITHDRAW_PENDING', 'OWNED', $3::jsonb)
    `,
    [`evt_wfail_rec_${params.cardInstanceId}_${Date.now().toString(36)}`.slice(0, 120), params.cardInstanceId, JSON.stringify({ reason: params.reason, reconciled: true, nonce: params.nonce ?? null })],
  );
}

export async function listLocalStagedPoolsSql(pool: Pool, limit = 25): Promise<MachinePool[]> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{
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
    WHERE COALESCE(walrus_seal->>'mode', 'local_staged') <> 'live_walrus_morse'
      AND NOT EXISTS (
        SELECT 1 FROM sealpack_outbox_jobs oj
        WHERE oj.idempotency_key = 'walrus_pool_seal:' || sealpack_pools.pool_id
          AND oj.status IN ('PENDING', 'PROCESSING', 'COMPLETED')
      )
    ORDER BY created_at ASC
    LIMIT $1
    `,
    [safeLimit],
  );
  return res.rows.map((row) => ({
    poolId: row.pool_id,
    machineId: row.machine_id as MachineId,
    batchNumber: row.batch_number,
    merkleRoot: row.merkle_root,
    walrusSeal: row.walrus_seal ?? undefined,
    slots: row.slots,
    createdAt:
      typeof row.created_at === "string" ? row.created_at : new Date(row.created_at).toISOString(),
  }));
}

export async function listStagedRevealProofsSql(
  pool: Pool,
  isMainnet: boolean,
  limit = 25,
): Promise<
  Array<{
    cardInstanceId: string;
    receiptContentSha256: string;
    entryName: string;
    collectionName: string;
    pull: PullRecord;
  }>
> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{
    card_instance_id: string;
    receipt_content_sha256: string;
    entry_name: string;
    collection_name: string;
    record: PullRecord;
  }>(
    `
    SELECT
      cp.card_instance_id,
      cp.receipt_content_sha256,
      cp.entry_name,
      cp.collection_name,
      p.record
    FROM sealpack_card_proofs cp
    INNER JOIN sealpack_card_instances ci ON ci.card_instance_id = cp.card_instance_id
    INNER JOIN sealpack_pulls p ON p.pull_id = ci.legacy_pull_id
    WHERE cp.proof_kind = 'REVEAL_RECEIPT'
      AND (cp.proof_status IN ('STAGED', 'FAILED') OR cp.walrus_blob_id IS NULL)
      AND ($1::boolean = FALSE OR ci.funding_source NOT IN ('SPONSORED_DEMO', 'HOUSE_BOT', 'FREE_DAILY'))
      AND NOT EXISTS (
        SELECT 1 FROM sealpack_outbox_jobs oj
        WHERE oj.idempotency_key = 'walrus_reveal:' || cp.entry_name
          AND oj.status IN ('PENDING', 'PROCESSING')
      )
    ORDER BY cp.created_at ASC
    LIMIT $2
    `,
    [isMainnet, safeLimit],
  );
  return res.rows.map((r) => ({
    cardInstanceId: r.card_instance_id,
    receiptContentSha256: r.receipt_content_sha256,
    entryName: r.entry_name,
    collectionName: r.collection_name,
    pull: r.record,
  }));
}

export async function listOrphanUnmintedCardsSql(
  pool: Pool,
  isMainnet: boolean,
  limit = 50,
): Promise<string[]> {
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{ card_instance_id: string }>(
    `
    SELECT ci.card_instance_id
    FROM sealpack_card_instances ci
    WHERE ci.mint_status = 'NONE'
      AND ci.ownership_state = 'OWNED'
      AND ci.funding_source <> 'FREE_DAILY'
      AND ($1::boolean = FALSE OR ci.funding_source = 'REAL_USDC')
      AND NOT EXISTS (
        SELECT 1 FROM sealpack_outbox_jobs oj
        WHERE oj.idempotency_key = 'mint_arc_erc721:' || ci.card_instance_id
          AND oj.status IN ('PENDING', 'PROCESSING')
      )
    ORDER BY ci.revealed_at ASC
    LIMIT $2
    `,
    [isMainnet, safeLimit],
  );
  return res.rows.map((r) => r.card_instance_id);
}

export async function listOrphanPendingPayoutsSql(
  pool: Pool,
  staleSeconds = 60,
  limit = 50,
): Promise<string[]> {
  const safeSec = Math.max(10, Math.floor(staleSeconds));
  const safeLimit = Math.min(200, Math.max(1, Math.floor(limit)));
  const res = await pool.query<{ payout_id: string }>(
    `
    SELECT p.payout_id
    FROM sealpack_payouts p
    WHERE p.status IN ('PENDING', 'BROADCAST', 'UNKNOWN')
      AND p.created_at <= NOW() - ($1 * INTERVAL '1 second')
      AND NOT EXISTS (
        SELECT 1 FROM sealpack_outbox_jobs oj
        WHERE oj.idempotency_key = 'reconcile_payout:' || p.payout_id
          AND oj.status IN ('PENDING', 'PROCESSING')
      )
    ORDER BY p.created_at ASC
    LIMIT $2
    `,
    [safeSec, safeLimit],
  );
  return res.rows.map((r) => r.payout_id);
}

export async function enqueueOrRequeueBackfillJobSql(
  client: PoolClient,
  params: {
    jobId: string;
    jobType: OutboxJobType;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  },
): Promise<boolean> {
  const res = await client.query<{ job_id: string }>(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload, next_attempt_at
    )
    VALUES ($1, $2, $3, 'PENDING', $4::jsonb, NOW())
    ON CONFLICT (idempotency_key) DO UPDATE SET
      status = 'PENDING',
      attempts = 0,
      locked_by = NULL,
      locked_at = NULL,
      next_attempt_at = NOW(),
      updated_at = NOW()
    WHERE sealpack_outbox_jobs.status = 'DEAD_LETTER'
    RETURNING job_id
    `,
    [params.jobId, params.jobType, params.idempotencyKey, JSON.stringify(params.payload)],
  );
  return (res.rowCount ?? 0) > 0;
}
