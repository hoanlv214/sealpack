import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getAllCollectionCardSeeds, P0_COLLECTIONS, type CardTemplate, type RarityTier } from "../catalog/cards.js";
import { CONFIG } from "../config.js";
import {
  computeCardIndividualScoreV1,
  computeCollectionScoreV1,
  computeLevelV1,
  getPeriodBoundsUtc,
  getPeriodKey,
  P0_COSMETICS_SEED,
} from "../services/progression.js";
import { canonicalJson, roundUsdc, sha256Hex, type MachinePool, type WalrusSealAnchor } from "../services/poolEngine.js";
import type { GrailVaultState, PullRecord, VaultContribution } from "../services/store.js";
import type {
  BinderCollectionDTO,
  BinderResponseDTO,
  CardInstanceDetailDTO,
  CardProofDTO,
  CosmeticItemDTO,
  MintStatus,
  MissionProgressDTO,
  OutboxJobRecord,
  OutboxJobType,
  OwnershipEventDTO,
  OwnershipState,
  PayoutRecordSummary,
  ProgressionResponseDTO,
  ReservedBuybackBatch,
  StagedBuybackAnchorPayload,
} from "./p0Types.js";
import {
  deriveCustodyMode,
  deriveGenericGrade,
  deriveGradingId,
  deriveParallelLabel,
  deriveVaultId,
  enqueueSlabMintJobTx,
} from "./p3SqlRepo.js";

function iso(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  return d instanceof Date ? d.toISOString() : String(d);
}

function buildPullCardSnapshot(
  row: {
    card_definition_id: string;
    machine_id: string;
    name: string;
    set_name: string;
    rarity: RarityTier;
    grade: string;
    fmv_usdc: string;
    edition: string;
    tagline: string;
    artwork_id: string;
    pool_copies: number;
  },
): CardTemplate {
  return {
    id: row.card_definition_id,
    machineId: (row.machine_id === "nova" || row.machine_id === "sovereign" ? row.machine_id : "spark"),
    name: row.name,
    set: row.set_name,
    rarity: row.rarity,
    grade: row.grade,
    fmvUsdc: Number(row.fmv_usdc),
    edition: row.edition,
    tagline: row.tagline,
    artworkId: row.artwork_id,
    poolCopies: row.pool_copies,
  };
}

export async function dualWriteRevealedPullsTx(
  client: PoolClient,
  params: {
    originType: "PACK_PULL" | "VAULT_GRAIL";
    poolId: string;
    walrusPoolSeal?: WalrusSealAnchor;
    pulls: PullRecord[];
    isCombo: boolean;
    revealOutbox?: {
      jobId: string;
      idempotencyKey: string;
      collection: string;
      entryName: string;
      receiptContentSha256: string;
      receiptPayload: Record<string, unknown>;
    };
  },
): Promise<void> {
  if (params.pulls.length === 0) return;
  const touchedWallets = new Set<string>();

  for (const pull of params.pulls) {
    const collectionId = params.originType === "VAULT_GRAIL" || pull.poolId.startsWith("vault_")
      ? "grail_vault"
      : pull.machineId;
    const ownerLower = pull.ownerWallet.toLowerCase();
    touchedWallets.add(ownerLower);
    const receiptSha =
      pull.walrusPullProof?.contentSha256 ||
      sha256Hex(canonicalJson({ pullId: pull.pullId, poolId: pull.poolId, slotIndex: pull.slotIndex }));

    const vaultId = deriveVaultId(pull.pullId);
    const gradingId = deriveGradingId(pull.pullId);
    const genericGrade = deriveGenericGrade(pull.card.grade);
    const parallelLabel = deriveParallelLabel(pull.card.rarity);

    await client.query(
      `
      INSERT INTO sealpack_card_instances (
        card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
        machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
        fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
        initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
        vault_id, grading_company, grading_id, generic_grade, parallel_label, release_year, nft_standard,
        is_demo_sponsored,
        arc_reveal_tx_hash, slot_commitment, entropy_digest, salt,
        receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
        revealed_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, 1, $10,
        $11, $12, $13, $14::timestamptz,
        $15, $16, 'OWNED', 'NONE',
        $17, 'SealPack Grading (SPG)', $18, $19, $20, 2026, 'ERC-721',
        $21,
        $22, $23, $24, $25,
        $26, $27, NULL,
        $28::timestamptz, NOW()
      )
      ON CONFLICT (card_instance_id) DO NOTHING
      `,
      [
        pull.pullId,
        pull.pullId,
        params.originType,
        collectionId,
        pull.card.id,
        pull.machineId,
        pull.poolId,
        pull.batchNumber,
        pull.slotIndex,
        pull.card.rarity,
        pull.card.fmvUsdc,
        pull.buybackRate,
        pull.buybackValueUsdc,
        pull.buybackExpiresAt,
        ownerLower,
        ownerLower,
        vaultId,
        gradingId,
        genericGrade,
        parallelLabel,
        Boolean(pull.isDemoSponsored ?? pull.arcPayment?.sponsored),
        pull.arcPayment.txHash.toLowerCase(),
        pull.slotCommitment,
        pull.entropyDigest,
        pull.salt,
        receiptSha,
        pull.walrusPullProof?.blobId || null,
        pull.createdAt,
      ],
    );

    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, payout_id, arc_tx_hash, metadata, created_at
      )
      VALUES ($1, $2, 'REVEALED', NULL, 'OWNED', NULL, $3, NULL, $4, $5::jsonb, $6::timestamptz)
      ON CONFLICT (event_id) DO NOTHING
      `,
      [
        `evt_rev_${pull.pullId}`,
        pull.pullId,
        ownerLower,
        pull.arcPayment.txHash.toLowerCase(),
        JSON.stringify({ originType: params.originType, poolId: pull.poolId, slotIndex: pull.slotIndex }),
        pull.createdAt,
      ],
    );

    if (params.walrusPoolSeal) {
      await client.query(
        `
        INSERT INTO sealpack_card_proofs (
          proof_id, card_instance_id, proof_kind, proof_status,
          receipt_content_sha256, walrus_blob_id, walrus_url, mode, entry_name, collection_name, payload, created_at
        )
        VALUES ($1, $2, 'POOL_SEAL', $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
        ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
        `,
        [
          `proof_pool_${pull.pullId}`,
          pull.pullId,
          params.walrusPoolSeal.mode === "live_walrus_morse" && params.walrusPoolSeal.blobId ? "ANCHORED" : "STAGED",
          params.walrusPoolSeal.contentSha256,
          params.walrusPoolSeal.blobId || null,
          params.walrusPoolSeal.walrusUrl || null,
          params.walrusPoolSeal.mode,
          params.walrusPoolSeal.entryName,
          params.walrusPoolSeal.collection,
          JSON.stringify(params.walrusPoolSeal),
          params.walrusPoolSeal.sealedAt || pull.createdAt,
        ],
      );
    }

    const revAnchored = pull.walrusPullProof?.mode === "live_walrus_morse" && Boolean(pull.walrusPullProof.blobId);
    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, walrus_blob_id, walrus_url, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'REVEAL_RECEIPT', $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_rev_${pull.pullId}`,
        pull.pullId,
        revAnchored ? "ANCHORED" : "STAGED",
        receiptSha,
        pull.walrusPullProof?.blobId || null,
        pull.walrusPullProof?.walrusUrl || null,
        pull.walrusPullProof?.mode || "local_staged",
        pull.walrusPullProof?.entryName || pull.pullId,
        pull.walrusPullProof?.collection || CONFIG.morseCollections.packPulls,
        JSON.stringify(pull.walrusPullProof || { pullId: pull.pullId, contentSha256: receiptSha }),
        pull.createdAt,
      ],
    );

    const isVaultGrail = params.originType === "VAULT_GRAIL";
    await recordProgressionEventTx(client, {
      wallet: ownerLower,
      eventType: isVaultGrail ? "VAULT_WON" : "PACK_OPENED",
      entityType: isVaultGrail ? "grail_vault" : "card_instance",
      entityId: isVaultGrail ? pull.poolId : pull.pullId,
      xpDelta: isVaultGrail ? 50 : 25,
      idempotencyKey: isVaultGrail ? `vault_won:${pull.poolId}` : `pack_opened:${pull.pullId}`,
      payload: { arcTxHash: pull.arcPayment.txHash.toLowerCase(), collectionId, pullId: pull.pullId },
      createdAt: pull.createdAt,
    });

    await enqueueSlabMintJobTx(client, pull.pullId);
  }

  if (params.isCombo && params.pulls.length > 1) {
    const first = params.pulls[0];
    const txHash = first.arcPayment.txHash.toLowerCase();
    await recordProgressionEventTx(client, {
      wallet: first.ownerWallet.toLowerCase(),
      eventType: "COMBO_OPENED",
      entityType: "arc_tx",
      entityId: txHash,
      xpDelta: 30,
      idempotencyKey: `combo_opened:${txHash}`,
      payload: { quantity: params.pulls.length },
      createdAt: first.createdAt,
    });
  }

  if (params.revealOutbox) {
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_REVEAL', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        params.revealOutbox.jobId,
        params.revealOutbox.idempotencyKey,
        JSON.stringify({
          cardInstanceIds: params.pulls.map((p) => p.pullId),
          collection: params.revealOutbox.collection,
          entryName: params.revealOutbox.entryName,
          receiptContentSha256: params.revealOutbox.receiptContentSha256,
          receiptPayload: params.revealOutbox.receiptPayload,
        }),
      ],
    );
  }

  for (const w of touchedWallets) {
    await syncAutoUnlockedCosmeticsTx(client, w);
  }
}

export async function recordProgressionEventTx(
  client: PoolClient,
  params: {
    wallet: string;
    eventType:
      | "PACK_OPENED"
      | "COMBO_OPENED"
      | "CARD_VERIFIED"
      | "MISSION_CLAIMED"
      | "COLLECTION_SCORE_MILESTONE"
      | "CARD_BOUGHT_BACK"
      | "BATTLE_PLAYED"
      | "BATTLE_WON"
      | "GIFT_SENT"
      | "GIFT_CLAIMED"
      | "TRADE_COMPLETED"
      | "VAULT_CONTRIBUTED"
      | "VAULT_WON";
    entityType: string;
    entityId: string;
    xpDelta: number;
    idempotencyKey: string;
    payload?: Record<string, unknown>;
    createdAt?: string;
  },
): Promise<{ inserted: boolean; totalXp: number; level: number }> {
  const wallet = params.wallet.trim().toLowerCase();
  const eventId = `pevt_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const ins = await client.query<{ event_id: string }>(
    `
    INSERT INTO sealpack_progression_events (
      event_id, wallet, event_type, entity_type, entity_id, xp_delta, idempotency_key, payload, created_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, COALESCE($9::timestamptz, NOW()))
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING event_id
    `,
    [
      eventId,
      wallet,
      params.eventType,
      params.entityType,
      params.entityId,
      params.xpDelta,
      params.idempotencyKey,
      JSON.stringify(params.payload || {}),
      params.createdAt || null,
    ],
  );

  const inserted = ins.rows.length > 0;
  const sumRes = await client.query<{ total_xp: number }>(
    `SELECT COALESCE(SUM(xp_delta), 0)::int AS total_xp FROM sealpack_progression_events WHERE wallet = $1`,
    [wallet],
  );
  const totalXp = sumRes.rows[0]?.total_xp ?? 0;
  const level = computeLevelV1(totalXp).level;

  await client.query(
    `
    INSERT INTO sealpack_player_xp (wallet, total_xp, level, updated_at)
    VALUES ($1, $2, $3, NOW())
    ON CONFLICT (wallet) DO UPDATE SET
      total_xp = EXCLUDED.total_xp,
      level = EXCLUDED.level,
      updated_at = NOW()
    `,
    [wallet, totalXp, level],
  );

  return { inserted, totalXp, level };
}

export async function syncAutoUnlockedCosmeticsTx(client: PoolClient, wallet: string): Promise<void> {
  const clean = wallet.trim().toLowerCase();
  const [xpRes, cardRes] = await Promise.all([
    client.query<{ level: number }>(`SELECT level FROM sealpack_player_xp WHERE wallet = $1`, [clean]),
    client.query<{
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: OwnershipState;
    }>(
      `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
      [clean],
    ),
  ]);

  const lvl = xpRes.rows[0]?.level ?? 1;
  const score = computeCollectionScoreV1(
    cardRes.rows.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
  ).totalScore;

  const unlockedIds = P0_COSMETICS_SEED.filter(
    (cos) =>
      cos.unlockRuleType === "DEFAULT" ||
      (cos.unlockRuleType === "LEVEL" && lvl >= cos.unlockThreshold) ||
      (cos.unlockRuleType === "COLLECTION_SCORE" && score >= cos.unlockThreshold),
  ).map((c) => c.cosmeticId);

  if (unlockedIds.length > 0) {
    await client.query(
      `
      INSERT INTO sealpack_player_cosmetics (wallet, cosmetic_id, equipped)
      SELECT $1, unnest($2::text[]), FALSE
      ON CONFLICT (wallet, cosmetic_id) DO NOTHING
      `,
      [clean, unlockedIds],
    );
  }

  // Ensure wallet has a default equipped frame & badge if none equipped yet (1 single UPDATE)
  await client.query(
    `
    UPDATE sealpack_player_cosmetics pc
    SET equipped = TRUE
    WHERE pc.wallet = $1
      AND (
        (pc.cosmetic_id = 'frame_default' AND NOT EXISTS (
          SELECT 1 FROM sealpack_player_cosmetics pc2
          JOIN sealpack_cosmetics c2 ON c2.cosmetic_id = pc2.cosmetic_id
          WHERE pc2.wallet = $1 AND c2.kind = 'FRAME' AND pc2.equipped = TRUE
        ))
        OR
        (pc.cosmetic_id = 'badge_genesis_collector' AND NOT EXISTS (
          SELECT 1 FROM sealpack_player_cosmetics pc2
          JOIN sealpack_cosmetics c2 ON c2.cosmetic_id = pc2.cosmetic_id
          WHERE pc2.wallet = $1 AND c2.kind = 'BADGE' AND pc2.equipped = TRUE
        ))
      )
    `,
    [clean],
  );
}

export async function reserveBuybackBatchSql(
  client: PoolClient,
  params: {
    pullIds: string[];
    playerWallet: string;
    idempotencyKey: string;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  },
): Promise<ReservedBuybackBatch> {
  const walletLower = params.playerWallet.trim().toLowerCase();
  const fromLower = params.fromAddress.trim().toLowerCase();
  const sortedIds = [...new Set(params.pullIds.map((s) => s.trim()).filter(Boolean))].sort();
  if (sortedIds.length === 0) {
    throw new Error("Select at least one card to buy back.");
  }

  // Serialize nonce allocation per chain/treasury sender across all backend instances
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`arc_nonce:${params.chainId}:${fromLower}`]);

  // Lock target cards in deterministic ID order to eliminate deadlocks
  const cardRes = await client.query<{
    card_instance_id: string;
    origin_type: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL";
    is_demo_sponsored: boolean;
    current_owner_wallet: string | null;
    ownership_state: OwnershipState;
    mint_status: MintStatus;
    buyback_value_usdc: string;
    buyback_expires_at: Date | string;
    legacy_record: PullRecord;
  }>(
    `
    SELECT
      ci.card_instance_id,
      ci.origin_type,
      COALESCE(ci.is_demo_sponsored, FALSE) AS is_demo_sponsored,
      ci.current_owner_wallet,
      ci.ownership_state,
      ci.mint_status,
      ci.buyback_value_usdc::text,
      ci.buyback_expires_at,
      sp.record AS legacy_record
    FROM sealpack_card_instances ci
    JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    WHERE ci.card_instance_id = ANY($1::text[])
    ORDER BY ci.card_instance_id ASC
    FOR UPDATE OF ci
    `,
    [sortedIds],
  );

  const byId = new Map(cardRes.rows.map((r) => [r.card_instance_id, r]));
  for (const id of sortedIds) {
    const row = byId.get(id);
    if (!row) {
      throw new Error(`Pull ${id} not found.`);
    }
    if (row.ownership_state === "BOUGHT_BACK") {
      throw new Error(`Card ${id} has already been bought back for USDC.`);
    }
    if (row.ownership_state === "BUYBACK_PENDING") {
      throw new Error(`Instant buyback already in flight for card ${id}.`);
    }
    if (row.ownership_state === "TRADE_PENDING") {
      throw new Error(`Card ${id} is reserved in an open trade offer; cancel the trade before buyback.`);
    }
    if (row.ownership_state === "WITHDRAW_PENDING" || row.ownership_state === "WITHDRAWN" || row.mint_status === "MINT_PENDING") {
      throw new Error(`Card ${id} is withdrawn or actively minting on-chain (${row.ownership_state}/${row.mint_status}); internal buyback is locked.`);
    }
    if (!row.current_owner_wallet || row.current_owner_wallet !== walletLower) {
      throw new Error("Only the card owner wallet can claim Instant Buyback.");
    }
    if ((row.origin_type === "VAULT_GRAIL" && row.is_demo_sponsored) || Number(row.buyback_value_usdc) <= 0) {
      throw new Error(`Sponsored testnet Grail Vault slab ${id} is collectible-only and ineligible for USDC buyback.`);
    }
    if (!CONFIG.allowSponsoredBuyback && row.is_demo_sponsored) {
      throw new Error(`Sponsored testnet card ${id} is ineligible for real USDC buyback.`);
    }
    const expMs = row.buyback_expires_at instanceof Date
      ? row.buyback_expires_at.getTime()
      : Date.parse(String(row.buyback_expires_at));
    if (Date.now() > expMs) {
      throw new Error(`7-day Instant Buyback window has expired for ${id}.`);
    }
  }

  const totalPayoutUsdc =
    Math.round(cardRes.rows.reduce((acc, r) => acc + Number(r.buyback_value_usdc), 0) * 1_000_000) / 1_000_000;
  const valueAtomic = BigInt(Math.round(totalPayoutUsdc * 1_000_000)).toString();

  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`${params.chainId}:${fromLower}`]);

  const nonceRes = await client.query<{ next_nonce: string }>(
    `
    SELECT COALESCE(MAX(nonce) + 1, 0)::text AS next_nonce
    FROM sealpack_arc_nonces
    WHERE chain_id = $1 AND from_address = $2 AND (status <> 'FAILED' OR tx_hash IS NOT NULL)
    `,
    [params.chainId, fromLower],
  );
  const dbNextNonce = Number(nonceRes.rows[0]?.next_nonce || "0");
  const allocatedNonce = Math.max(Math.max(0, Math.floor(params.onChainPendingNonce)), dbNextNonce);

  const payoutId = `payout_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;

  await client.query(
    `
    INSERT INTO sealpack_payouts (
      payout_id, idempotency_key, recipient_wallet, total_amount_usdc, value_atomic,
      chain_id, from_address, to_address, nonce, status
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING')
    `,
    [
      payoutId,
      params.idempotencyKey,
      walletLower,
      totalPayoutUsdc,
      valueAtomic,
      params.chainId,
      fromLower,
      walletLower,
      allocatedNonce,
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_arc_nonces (
      chain_id, from_address, nonce, payout_id, tx_purpose, entity_id, to_address, value_atomic, status
    )
    VALUES ($1, $2, $3, $4, 'PAYOUT', $4, $5, $6, 'RESERVED')
    ON CONFLICT (chain_id, from_address, nonce) DO UPDATE SET
      payout_id = EXCLUDED.payout_id,
      tx_purpose = 'PAYOUT',
      entity_id = EXCLUDED.entity_id,
      to_address = EXCLUDED.to_address,
      value_atomic = EXCLUDED.value_atomic,
      tx_hash = NULL,
      tx_fingerprint = NULL,
      raw_signed_tx = NULL,
      status = 'RESERVED',
      reserved_at = NOW(),
      updated_at = NOW()
    WHERE sealpack_arc_nonces.status = 'FAILED' AND sealpack_arc_nonces.tx_hash IS NULL
    `,
    [params.chainId, fromLower, allocatedNonce, payoutId, walletLower, valueAtomic],
  );

  for (const row of cardRes.rows) {
    await client.query(
      `
      INSERT INTO sealpack_payout_items (payout_id, card_instance_id, buyback_value_usdc, is_active)
      VALUES ($1, $2, $3, TRUE)
      `,
      [payoutId, row.card_instance_id, Number(row.buyback_value_usdc)],
    );

    await client.query(
      `
      UPDATE sealpack_card_instances
      SET ownership_state = 'BUYBACK_PENDING', updated_at = NOW()
      WHERE card_instance_id = $1
      `,
      [row.card_instance_id],
    );

    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, payout_id, metadata
      )
      VALUES ($1, $2, 'BUYBACK_INITIATED', 'OWNED', 'BUYBACK_PENDING', $3, NULL, $4, $5::jsonb)
      `,
      [
        `evt_bbinit_${payoutId}_${row.card_instance_id}`.slice(0, 120),
        row.card_instance_id,
        walletLower,
        payoutId,
        JSON.stringify({ buybackValueUsdc: Number(row.buyback_value_usdc), nonce: allocatedNonce }),
      ],
    );
  }

  return {
    payoutId,
    nonce: allocatedNonce,
    chainId: params.chainId,
    fromAddress: fromLower,
    toAddress: walletLower,
    totalPayoutUsdc,
    valueAtomic,
    items: cardRes.rows.map((r) => ({
      cardInstanceId: r.card_instance_id,
      buybackValueUsdc: Number(r.buyback_value_usdc),
      legacyPull: r.legacy_record,
    })),
  };
}

export async function recordPayoutSignedSql(
  client: PoolClient,
  params: {
    payoutId: string;
    txHash: string;
    txFingerprint: string;
    rawSignedTx: string;
    explorerUrl: string;
  },
): Promise<void> {
  const cleanHash = params.txHash.toLowerCase();
  await client.query(
    `
    UPDATE sealpack_payouts
    SET tx_hash = $2,
        tx_fingerprint = $3,
        raw_signed_tx = $4,
        explorer_url = $5,
        updated_at = NOW()
    WHERE payout_id = $1
    `,
    [params.payoutId, cleanHash, params.txFingerprint, params.rawSignedTx, params.explorerUrl],
  );
  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET tx_hash = $2,
        tx_fingerprint = $3,
        raw_signed_tx = $4,
        updated_at = NOW()
    WHERE payout_id = $1
    `,
    [params.payoutId, cleanHash, params.txFingerprint, params.rawSignedTx],
  );
}

export async function markPayoutBroadcastSql(client: PoolClient, payoutId: string, txHash?: string): Promise<void> {
  const cleanHash = txHash ? txHash.toLowerCase() : null;
  await client.query(
    `
    UPDATE sealpack_payouts
    SET status = 'BROADCAST',
        tx_hash = COALESCE($2, tx_hash),
        broadcast_at = COALESCE(broadcast_at, NOW()),
        updated_at = NOW()
    WHERE payout_id = $1 AND status IN ('PENDING', 'BROADCAST')
    `,
    [payoutId, cleanHash],
  );
  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'BROADCAST',
        tx_hash = COALESCE($2, tx_hash),
        updated_at = NOW()
    WHERE payout_id = $1 AND status IN ('RESERVED', 'BROADCAST')
    `,
    [payoutId, cleanHash],
  );
}

export async function markPayoutUnknownSql(
  client: PoolClient,
  params: { payoutId: string; reason: string },
): Promise<void> {
  await client.query(
    `
    UPDATE sealpack_payouts
    SET status = 'UNKNOWN',
        failure_reason = $2,
        updated_at = NOW()
    WHERE payout_id = $1 AND status IN ('PENDING', 'BROADCAST', 'UNKNOWN')
    `,
    [params.payoutId, params.reason],
  );
  await client.query(
    `
    UPDATE sealpack_arc_nonces
    SET status = 'UNKNOWN',
        updated_at = NOW()
    WHERE payout_id = $1 AND status IN ('RESERVED', 'BROADCAST', 'UNKNOWN')
    `,
    [params.payoutId],
  );
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload
    )
    VALUES ($1, 'RECONCILE_ARC_PAYOUT', $2, 'PENDING', $3::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [
      `job_rec_${params.payoutId}`,
      `reconcile_payout:${params.payoutId}`,
      JSON.stringify({ payoutId: params.payoutId }),
    ],
  );
}

export async function finalizePayoutConfirmedSql(
  client: PoolClient,
  params: {
    payoutId: string;
    txHash: string;
    blockNumber: number;
    explorerUrl: string;
    boughtBackAt: string;
    buildBuybackPayload: (ctx: {
      payoutId: string;
      recipientWallet: string;
      totalAmountUsdc: number;
      txHash: string;
      blockNumber: number;
      boughtBackAt: string;
      pulls: PullRecord[];
    }) => StagedBuybackAnchorPayload;
  },
): Promise<{ updatedPulls: PullRecord[]; stagedAnchor: StagedBuybackAnchorPayload }> {
  const payoutRes = await client.query<{
    payout_id: string;
    recipient_wallet: string;
    total_amount_usdc: string;
    status: string;
    tx_hash: string | null;
    block_number: string | null;
    explorer_url: string | null;
    confirmed_at: Date | string | null;
  }>(
    `SELECT payout_id, recipient_wallet, total_amount_usdc::text, status, tx_hash, block_number::text, explorer_url, confirmed_at FROM sealpack_payouts WHERE payout_id = $1 FOR UPDATE`,
    [params.payoutId],
  );
  const payout = payoutRes.rows[0];
  if (!payout) {
    throw new Error(`Payout ${params.payoutId} not found.`);
  }
  if (payout.status === "FAILED") {
    throw new Error(`Cannot confirm already FAILED payout ${params.payoutId}.`);
  }

  const itemRes = await client.query<{
    card_instance_id: string;
    ownership_state: OwnershipState;
    mint_status: MintStatus;
    erc721_token_id: string | null;
    record: PullRecord;
  }>(
    `
    SELECT pi.card_instance_id, ci.ownership_state, ci.mint_status, ci.erc721_token_id, sp.record
    FROM sealpack_payout_items pi
    JOIN sealpack_card_instances ci ON ci.card_instance_id = pi.card_instance_id
    JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    WHERE pi.payout_id = $1
    ORDER BY ci.card_instance_id ASC
    FOR UPDATE OF ci
    `,
    [params.payoutId],
  );

  const rawPulls = itemRes.rows.map((r) => r.record);
  const cleanHash = params.txHash.toLowerCase();
  const totalAmountUsdc = Number(payout.total_amount_usdc);

  const staged = params.buildBuybackPayload({
    payoutId: params.payoutId,
    recipientWallet: payout.recipient_wallet,
    totalAmountUsdc,
    txHash: cleanHash,
    blockNumber: params.blockNumber,
    boughtBackAt: params.boughtBackAt,
    pulls: rawPulls,
  });

  if (payout.status !== "CONFIRMED") {
    await client.query(
      `
      UPDATE sealpack_payouts
      SET status = 'CONFIRMED',
          tx_hash = $2,
          block_number = $3,
          explorer_url = $4,
          confirmed_at = $5::timestamptz,
          updated_at = NOW()
      WHERE payout_id = $1
      `,
      [params.payoutId, cleanHash, params.blockNumber, params.explorerUrl, params.boughtBackAt],
    );

    await client.query(
      `
      UPDATE sealpack_arc_nonces
      SET status = 'CONFIRMED',
          tx_hash = $2,
          updated_at = NOW()
      WHERE payout_id = $1
      `,
      [params.payoutId, cleanHash],
    );
  }

  const updatedPulls: PullRecord[] = [];

  for (const row of itemRes.rows) {
    const updatedLegacy: PullRecord = {
      ...row.record,
      status: "BOUGHT_BACK",
      boughtBackAt: row.record.boughtBackAt || params.boughtBackAt,
      arcBuyback: row.record.arcBuyback || {
        txHash: cleanHash,
        explorerUrl: params.explorerUrl,
        amountUsdc: totalAmountUsdc,
        recipient: payout.recipient_wallet,
        blockNumber: params.blockNumber,
      },
      walrusBuybackProof: row.record.walrusBuybackProof || staged.anchor,
    };
    updatedPulls.push(updatedLegacy);

    if (row.ownership_state !== "BOUGHT_BACK") {
      await client.query(
        `
        UPDATE sealpack_card_instances
        SET ownership_state = 'BOUGHT_BACK',
            current_owner_wallet = NULL,
            bought_back_at = $2::timestamptz,
            updated_at = NOW()
        WHERE card_instance_id = $1
        `,
        [row.card_instance_id, params.boughtBackAt],
      );

      await client.query(
        `
        INSERT INTO sealpack_ownership_events (
          event_id, card_instance_id, event_type, from_state, to_state,
          from_wallet, to_wallet, payout_id, arc_tx_hash, metadata, created_at
        )
        VALUES ($1, $2, 'BUYBACK_CONFIRMED', 'BUYBACK_PENDING', 'BOUGHT_BACK', $3, NULL, $4, $5, $6::jsonb, $7::timestamptz)
        ON CONFLICT (event_id) DO NOTHING
        `,
        [
          `evt_bbconf_${params.payoutId}_${row.card_instance_id}`.slice(0, 120),
          row.card_instance_id,
          payout.recipient_wallet,
          params.payoutId,
          cleanHash,
          JSON.stringify({ totalPayoutUsdc: totalAmountUsdc, blockNumber: params.blockNumber }),
          params.boughtBackAt,
        ],
      );
    }

    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'BUYBACK_RECEIPT', 'STAGED', $3, 'local_staged', $4, $5, $6::jsonb, $7::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_bb_${row.card_instance_id}`,
        row.card_instance_id,
        staged.receiptContentSha256,
        staged.entryName,
        staged.collection,
        JSON.stringify(staged.anchor),
        params.boughtBackAt,
      ],
    );

    // Dual-write legacy sealpack_pulls inside the exact same transaction
    await client.query(
      `
      UPDATE sealpack_pulls
      SET status = 'BOUGHT_BACK',
          bought_back_at = $2::timestamptz,
          record = $3::jsonb
      WHERE pull_id = $1
      `,
      [row.card_instance_id, updatedLegacy.boughtBackAt, JSON.stringify(updatedLegacy)],
    );

    await recordProgressionEventTx(client, {
      wallet: payout.recipient_wallet,
      eventType: "CARD_BOUGHT_BACK",
      entityType: "card_instance",
      entityId: row.card_instance_id,
      xpDelta: 0,
      idempotencyKey: `bought_back:${row.card_instance_id}`,
      payload: { payoutId: params.payoutId, txHash: cleanHash },
      createdAt: params.boughtBackAt,
    });

    if (row.mint_status === "MINTED_ONCHAIN" && row.erc721_token_id && CONFIG.arcSlabContractAddress) {
      await client.query(
        `
        INSERT INTO sealpack_outbox_jobs (
          job_id, job_type, idempotency_key, status, payload
        )
        VALUES ($1, 'BURN_ARC_ERC721', $2, 'PENDING', $3::jsonb)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          `job_nftburn_${row.card_instance_id}`.slice(0, 120),
          `burn_arc_erc721:${row.card_instance_id}`,
          JSON.stringify({ cardInstanceId: row.card_instance_id }),
        ],
      );
    }
  }

  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload
    )
    VALUES ($1, 'ANCHOR_WALRUS_BUYBACK', $2, 'PENDING', $3::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [
      `job_walbb_${params.payoutId}`,
      `walrus_buyback:${params.payoutId}`,
      JSON.stringify({
        cardInstanceIds: updatedPulls.map((p) => p.pullId),
        collection: staged.collection,
        entryName: staged.entryName,
        receiptContentSha256: staged.receiptContentSha256,
        receiptPayload: staged.receiptPayload,
      }),
    ],
  );

  return { updatedPulls, stagedAnchor: staged };
}

export async function finalizePayoutFailedSql(
  client: PoolClient,
  params: { payoutId: string; reason: string },
): Promise<{ restoredCardInstanceIds: string[] }> {
  const payoutRes = await client.query<{ status: string; recipient_wallet: string }>(
    `SELECT status, recipient_wallet FROM sealpack_payouts WHERE payout_id = $1 FOR UPDATE`,
    [params.payoutId],
  );
  const payout = payoutRes.rows[0];
  if (!payout) {
    throw new Error(`Payout ${params.payoutId} not found.`);
  }
  if (payout.status === "CONFIRMED") {
    throw new Error(`Cannot fail already CONFIRMED payout ${params.payoutId}.`);
  }

  if (payout.status !== "FAILED") {
    await client.query(
      `
      UPDATE sealpack_payouts
      SET status = 'FAILED',
          failure_reason = $2,
          updated_at = NOW()
      WHERE payout_id = $1
      `,
      [params.payoutId, params.reason],
    );
    await client.query(
      `UPDATE sealpack_arc_nonces SET status = 'FAILED', updated_at = NOW() WHERE payout_id = $1`,
      [params.payoutId],
    );
  }

  await client.query(
    `UPDATE sealpack_payout_items SET is_active = FALSE WHERE payout_id = $1 AND is_active = TRUE`,
    [params.payoutId],
  );

  const itemsRes = await client.query<{ card_instance_id: string; ownership_state: OwnershipState }>(
    `
    SELECT pi.card_instance_id, ci.ownership_state
    FROM sealpack_payout_items pi
    JOIN sealpack_card_instances ci ON ci.card_instance_id = pi.card_instance_id
    WHERE pi.payout_id = $1
    ORDER BY ci.card_instance_id ASC
    FOR UPDATE OF ci
    `,
    [params.payoutId],
  );

  const restored: string[] = [];
  for (const row of itemsRes.rows) {
    if (row.ownership_state === "BUYBACK_PENDING") {
      await client.query(
        `
        UPDATE sealpack_card_instances
        SET ownership_state = 'OWNED', updated_at = NOW()
        WHERE card_instance_id = $1
        `,
        [row.card_instance_id],
      );
      await client.query(
        `
        INSERT INTO sealpack_ownership_events (
          event_id, card_instance_id, event_type, from_state, to_state,
          from_wallet, to_wallet, payout_id, metadata
        )
        VALUES ($1, $2, 'BUYBACK_FAILED', 'BUYBACK_PENDING', 'OWNED', $3, $3, $4, $5::jsonb)
        ON CONFLICT (event_id) DO NOTHING
        `,
        [
          `evt_bbfail_${params.payoutId}_${row.card_instance_id}`.slice(0, 120),
          row.card_instance_id,
          payout.recipient_wallet,
          params.payoutId,
          JSON.stringify({ reason: params.reason }),
        ],
      );
      restored.push(row.card_instance_id);
    }
  }
  return { restoredCardInstanceIds: restored };
}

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
  for (const id of params.cardInstanceIds) {
    const updProof = await client.query<{ proof_id: string }>(
      `
      UPDATE sealpack_card_proofs
      SET proof_status = 'ANCHORED',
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

export async function getPayoutSummarySql(pool: Pool, payoutId: string): Promise<PayoutRecordSummary | null> {
  const res = await pool.query<{
    payout_id: string;
    recipient_wallet: string;
    total_amount_usdc: string;
    value_atomic: string;
    chain_id: number;
    from_address: string;
    to_address: string;
    nonce: string | null;
    tx_hash: string | null;
    tx_fingerprint: string | null;
    raw_signed_tx: string | null;
    block_number: string | null;
    explorer_url: string | null;
    status: PayoutRecordSummary["status"];
    failure_reason: string | null;
  }>(`SELECT * FROM sealpack_payouts WHERE payout_id = $1`, [payoutId]);
  const p = res.rows[0];
  if (!p) return null;

  const itemsRes = await pool.query<{ card_instance_id: string }>(
    `SELECT card_instance_id FROM sealpack_payout_items WHERE payout_id = $1 ORDER BY card_instance_id ASC`,
    [payoutId],
  );
  return {
    payoutId: p.payout_id,
    recipientWallet: p.recipient_wallet,
    totalAmountUsdc: Number(p.total_amount_usdc),
    valueAtomic: p.value_atomic,
    chainId: p.chain_id,
    fromAddress: p.from_address,
    toAddress: p.to_address,
    nonce: p.nonce !== null ? Number(p.nonce) : null,
    txHash: p.tx_hash,
    txFingerprint: p.tx_fingerprint,
    rawSignedTx: p.raw_signed_tx,
    blockNumber: p.block_number !== null ? Number(p.block_number) : null,
    explorerUrl: p.explorer_url,
    status: p.status,
    failureReason: p.failure_reason,
    cardInstanceIds: itemsRes.rows.map((r) => r.card_instance_id),
  };
}

export async function getBinderDataSql(pool: Pool, wallet: string): Promise<BinderResponseDTO> {
  const walletLower = wallet.trim().toLowerCase();
  const [colsRes, cardsRes, instRes] = await Promise.all([
    pool.query<{
      collection_id: string;
      name: string;
      subtitle: string;
      counts_toward_set_milestones: boolean;
      total_cards: number;
      sort_order: number;
    }>(`SELECT * FROM sealpack_collections ORDER BY sort_order ASC`),
    pool.query<{
      card_definition_id: string;
      collection_id: string;
      name: string;
      set_name: string;
      rarity: RarityTier;
      grade: string;
      fmv_usdc: string;
      edition: string;
      tagline: string;
      artwork_id: string;
      sort_order: number;
    }>(`SELECT * FROM sealpack_collection_cards ORDER BY collection_id ASC, sort_order ASC`),
    pool.query<{
      card_instance_id: string;
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: OwnershipState;
      current_owner_wallet: string | null;
      initial_owner_wallet: string;
      revealed_at: Date | string;
    }>(
      `
      SELECT card_instance_id, collection_id, card_definition_id, rarity, ownership_state,
             current_owner_wallet, initial_owner_wallet, revealed_at
      FROM sealpack_card_instances
      WHERE current_owner_wallet = $1 OR initial_owner_wallet = $1
      ORDER BY revealed_at DESC
      `,
      [walletLower],
    ),
  ]);

  const ownedInstances = instRes.rows.filter(
    (r) => r.current_owner_wallet === walletLower && r.ownership_state === "OWNED",
  );
  const score = computeCollectionScoreV1(
    ownedInstances.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
  );
  const scoreSetMap = new Map(score.sets.map((s) => [s.collectionId, s]));

  const ownedByDef = new Map<string, string[]>();
  const historicalByDef = new Map<string, string[]>();
  for (const r of instRes.rows) {
    if (r.current_owner_wallet === walletLower && r.ownership_state === "OWNED") {
      if (!ownedByDef.has(r.card_definition_id)) ownedByDef.set(r.card_definition_id, []);
      ownedByDef.get(r.card_definition_id)!.push(r.card_instance_id);
    }
    if (r.initial_owner_wallet === walletLower || r.current_owner_wallet === walletLower) {
      if (!historicalByDef.has(r.card_definition_id)) historicalByDef.set(r.card_definition_id, []);
      historicalByDef.get(r.card_definition_id)!.push(r.card_instance_id);
    }
  }

  const collections: BinderCollectionDTO[] = colsRes.rows.map((col) => {
    const colCards = cardsRes.rows.filter((c) => c.collection_id === col.collection_id);
    const setBreak = scoreSetMap.get(col.collection_id);
    let uniqueHistorical = 0;
    const slots = colCards.map((c) => {
      const ownedIds = ownedByDef.get(c.card_definition_id) || [];
      const histIds = historicalByDef.get(c.card_definition_id) || [];
      if (histIds.length > 0) uniqueHistorical += 1;
      const status: "OWNED" | "PREVIOUSLY_OWNED" | "MISSING" =
        ownedIds.length > 0 ? "OWNED" : histIds.length > 0 ? "PREVIOUSLY_OWNED" : "MISSING";
      return {
        cardDefinitionId: c.card_definition_id,
        collectionId: c.collection_id,
        name: c.name,
        setName: c.set_name,
        rarity: c.rarity,
        grade: c.grade,
        fmvUsdc: Number(c.fmv_usdc),
        edition: c.edition,
        tagline: c.tagline,
        artworkId: c.artwork_id,
        sortOrder: c.sort_order,
        ownedCount: ownedIds.length,
        historicalCount: histIds.length,
        status,
        primaryInstanceId: ownedIds[0] || histIds[0] || null,
        latestInstanceId: histIds[0] || null,
      };
    });

    return {
      collectionId: col.collection_id,
      name: col.name,
      subtitle: col.subtitle,
      countsTowardSetMilestones: col.counts_toward_set_milestones,
      totalCards: col.total_cards,
      uniqueOwned: setBreak?.uniqueOwned ?? 0,
      uniqueHistorical,
      totalOwnedCopies: setBreak?.totalOwnedCopies ?? 0,
      completionPct: setBreak?.completionPct ?? 0,
      milestoneBonus: setBreak?.milestoneBonus ?? 0,
      milestonesReached: setBreak?.milestonesReached ?? [],
      slots,
    };
  });

  return { wallet: walletLower, score, collections };
}

export async function getCardDetailSql(pool: Pool, cardInstanceId: string): Promise<CardInstanceDetailDTO | null> {
  const res = await pool.query<{
    card_instance_id: string;
    legacy_pull_id: string;
    origin_type: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL";
    collection_id: string;
    card_definition_id: string;
    machine_id: string;
    pool_id: string;
    batch_number: number;
    slot_index: number;
    serial_number: number;
    rarity: RarityTier;
    fmv_usdc: string;
    buyback_rate: string;
    buyback_value_usdc: string;
    buyback_expires_at: Date | string;
    initial_owner_wallet: string;
    current_owner_wallet: string | null;
    ownership_state: OwnershipState;
    is_demo_sponsored: boolean;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
    mint_tx_hash: string | null;
    vault_id: string | null;
    grading_company: string | null;
    grading_id: string | null;
    generic_grade: number | null;
    parallel_label: string | null;
    release_year: number | null;
    nft_standard: string | null;
    token_uri: string | null;
    withdraw_tx_hash: string | null;
    burn_tx_hash: string | null;
    arc_reveal_tx_hash: string;
    slot_commitment: string;
    entropy_digest: string;
    salt: string;
    receipt_content_sha256: string;
    walrus_blob_id: string | null;
    walrus_blob_sha256: string | null;
    revealed_at: Date | string;
    bought_back_at: Date | string | null;
    withdrawn_at: Date | string | null;
    name: string;
    set_name: string;
    grade: string;
    edition: string;
    tagline: string;
    artwork_id: string;
    pool_copies: number;
    legacy_record: PullRecord | null;
  }>(
    `
    SELECT
      ci.*,
      cc.name, cc.set_name, cc.grade, cc.edition, cc.tagline, cc.artwork_id, cc.pool_copies,
      sp.record AS legacy_record
    FROM sealpack_card_instances ci
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    LEFT JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    WHERE ci.card_instance_id = $1
    `,
    [cardInstanceId.trim()],
  );
  const row = res.rows[0];
  if (!row) return null;

  const [evRes, proofRes] = await Promise.all([
    pool.query<{
      event_id: string;
      card_instance_id: string;
      event_type: string;
      from_state: string | null;
      to_state: string;
      from_wallet: string | null;
      to_wallet: string | null;
      payout_id: string | null;
      arc_tx_hash: string | null;
      metadata: Record<string, unknown>;
      created_at: Date | string;
    }>(
      `SELECT * FROM sealpack_ownership_events WHERE card_instance_id = $1 ORDER BY created_at ASC, event_id ASC`,
      [row.card_instance_id],
    ),
    pool.query<{
      proof_id: string;
      proof_kind: "POOL_SEAL" | "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
      proof_status: "STAGED" | "ANCHORED" | "VERIFIED" | "FAILED";
      receipt_content_sha256: string;
      walrus_blob_id: string | null;
      walrus_blob_sha256: string | null;
      walrus_url: string | null;
      mode: string;
      entry_name: string;
      collection_name: string;
      verified_at: Date | string | null;
      created_at: Date | string;
    }>(
      `SELECT * FROM sealpack_card_proofs WHERE card_instance_id = $1 ORDER BY created_at ASC`,
      [row.card_instance_id],
    ),
  ]);

  const basePts = computeCardIndividualScoreV1(row.rarity, false);
  const dupePts = computeCardIndividualScoreV1(row.rarity, true);

  return {
    cardInstanceId: row.card_instance_id,
    legacyPullId: row.legacy_pull_id,
    originType: row.origin_type,
    collectionId: row.collection_id,
    cardDefinitionId: row.card_definition_id,
    machineId: row.machine_id,
    poolId: row.pool_id,
    batchNumber: row.batch_number,
    slotIndex: row.slot_index,
    serialNumber: row.serial_number,
    card: buildPullCardSnapshot(row),
    buybackRate: Number(row.buyback_rate),
    buybackValueUsdc: Number(row.buyback_value_usdc),
    buybackExpiresAt: iso(row.buyback_expires_at)!,
    initialOwnerWallet: row.initial_owner_wallet,
    currentOwnerWallet: row.current_owner_wallet,
    ownershipState: row.ownership_state,
    isDemoSponsored: Boolean(row.is_demo_sponsored),
    mintStatus: row.mint_status,
    erc721Contract: row.erc721_contract,
    erc721TokenId: row.erc721_token_id,
    mintTxHash: row.mint_tx_hash,
    vaultId: row.vault_id || deriveVaultId(row.card_instance_id),
    gradingCompany: row.grading_company || "SealPack Grading (SPG)",
    gradingId: row.grading_id || deriveGradingId(row.card_instance_id),
    genericGrade: row.generic_grade || deriveGenericGrade(row.grade),
    parallelLabel: row.parallel_label || deriveParallelLabel(row.rarity),
    releaseYear: row.release_year || 2026,
    nftStandard: row.nft_standard || "ERC-721",
    blockchainName: "Arc Testnet",
    chainId: CONFIG.arcChainId,
    tokenUri: row.token_uri || `${CONFIG.publicApiBaseUrl}/api/nft/metadata/${encodeURIComponent(row.card_instance_id)}`,
    mintExplorerUrl: row.mint_tx_hash ? `${CONFIG.arcExplorerUrl}/tx/${row.mint_tx_hash}` : null,
    tokenExplorerUrl:
      row.erc721_contract && row.erc721_token_id
        ? `${CONFIG.arcExplorerUrl}/token/${row.erc721_contract}/instance/${row.erc721_token_id}`
        : null,
    contractExplorerUrl: row.erc721_contract
      ? `${CONFIG.arcExplorerUrl}/address/${row.erc721_contract}`
      : CONFIG.arcSlabContractAddress
        ? `${CONFIG.arcExplorerUrl}/address/${CONFIG.arcSlabContractAddress.toLowerCase()}`
        : null,
    withdrawTxHash: row.withdraw_tx_hash,
    withdrawExplorerUrl: row.withdraw_tx_hash ? `${CONFIG.arcExplorerUrl}/tx/${row.withdraw_tx_hash}` : null,
    burnTxHash: row.burn_tx_hash,
    custodyMode: deriveCustodyMode({ ownershipState: row.ownership_state, burnTxHash: row.burn_tx_hash }),
    arcRevealTxHash: row.arc_reveal_tx_hash,
    slotCommitment: row.slot_commitment,
    entropyDigest: row.entropy_digest,
    salt: row.salt,
    receiptContentSha256: row.receipt_content_sha256,
    walrusBlobId: row.walrus_blob_id,
    walrusBlobSha256: row.walrus_blob_sha256,
    revealedAt: iso(row.revealed_at)!,
    boughtBackAt: iso(row.bought_back_at),
    withdrawnAt: iso(row.withdrawn_at),
    scoreContributionV1: {
      eligible: row.ownership_state === "OWNED",
      basePoints: row.ownership_state === "OWNED" ? basePts : 0,
      maxWithDuplicateBonus: row.ownership_state === "OWNED" ? dupePts : 0,
      formulaVersion: "v1",
    },
    evidenceBoundaryNote:
      "Walrus proves reveal & commitment authenticity only; current ownership is authoritative in Neon Vault Ledger (or Arc ERC-721 once withdrawn).",
    ownershipTimeline: evRes.rows.map((e): OwnershipEventDTO => ({
      eventId: e.event_id,
      cardInstanceId: e.card_instance_id,
      eventType: e.event_type,
      fromState: e.from_state,
      toState: e.to_state,
      fromWallet: e.from_wallet,
      toWallet: e.to_wallet,
      payoutId: e.payout_id,
      arcTxHash: e.arc_tx_hash,
      metadata: e.metadata || {},
      createdAt: iso(e.created_at)!,
    })),
    proofs: proofRes.rows.map((p): CardProofDTO => ({
      proofId: p.proof_id,
      proofKind: p.proof_kind,
      proofStatus: p.proof_status,
      receiptContentSha256: p.receipt_content_sha256,
      walrusBlobId: p.walrus_blob_id,
      walrusBlobSha256: p.walrus_blob_sha256,
      walrusUrl: p.walrus_url,
      mode: p.mode,
      entryName: p.entry_name,
      collectionName: p.collection_name,
      verifiedAt: iso(p.verified_at),
      createdAt: iso(p.created_at)!,
    })),
    legacyPull: row.legacy_record,
  };
}

export async function getProgressionDataSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  wallet: string,
): Promise<ProgressionResponseDTO> {
  const walletLower = wallet.trim().toLowerCase();

  const runReadQueries = () =>
    Promise.all([
      pool.query<{ total_xp: number }>(`SELECT total_xp FROM sealpack_player_xp WHERE wallet = $1`, [walletLower]),
      pool.query<{
        collection_id: string;
        card_definition_id: string;
        rarity: RarityTier;
        ownership_state: OwnershipState;
      }>(
        `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
        [walletLower],
      ),
      pool.query<{
        mission_id: string;
        code: string;
        title: string;
        description: string;
        cadence: "DAILY" | "WEEKLY" | "MILESTONE";
        metric_type: string;
        target_value: number;
        target_collection_id: string | null;
        xp_reward: number;
        cosmetic_reward_id: string | null;
      }>(`SELECT * FROM sealpack_missions WHERE active = TRUE ORDER BY sort_order ASC`),
      pool.query<{ mission_id: string; period_key: string }>(
        `SELECT mission_id, period_key FROM sealpack_player_missions WHERE wallet = $1`,
        [walletLower],
      ),
      pool.query<{
        event_type: string;
        entity_id: string;
        payload: Record<string, unknown>;
        created_at: Date | string;
      }>(
        `SELECT event_type, entity_id, payload, created_at FROM sealpack_progression_events WHERE wallet = $1`,
        [walletLower],
      ),
      pool.query<{
        cosmetic_id: string;
        kind: "FRAME" | "BADGE";
        name: string;
        description: string;
        css_class: string;
        unlock_rule_type: string;
        unlock_threshold: number;
        unlock_ref: string | null;
        unlocked: boolean;
        equipped: boolean;
      }>(
        `
        SELECT
          c.cosmetic_id, c.kind, c.name, c.description, c.css_class,
          c.unlock_rule_type, c.unlock_threshold, c.unlock_ref,
          (pc.cosmetic_id IS NOT NULL) AS unlocked,
          COALESCE(pc.equipped, FALSE) AS equipped
        FROM sealpack_cosmetics c
        LEFT JOIN sealpack_player_cosmetics pc
          ON pc.cosmetic_id = c.cosmetic_id AND pc.wallet = $1
        ORDER BY c.sort_order ASC
        `,
        [walletLower],
      ),
    ]);

  let [xpRes, ownedRes, missionsRes, claimsRes, eventsRes, cosmeticsRes] = await runReadQueries();
  const totalXpCheck = xpRes.rows[0]?.total_xp ?? 0;
  const lvlCheck = computeLevelV1(totalXpCheck).level;
  const scoreCheck = computeCollectionScoreV1(
    ownedRes.rows
      .filter((r) => r.ownership_state === "OWNED")
      .map((r) => ({
        collectionId: r.collection_id,
        cardDefinitionId: r.card_definition_id,
        rarity: r.rarity,
        ownershipState: r.ownership_state,
      })),
  ).totalScore;

  const needsCosmeticSync =
    !cosmeticsRes.rows.some((c) => c.kind === "FRAME" && c.equipped) ||
    !cosmeticsRes.rows.some((c) => c.kind === "BADGE" && c.equipped) ||
    cosmeticsRes.rows.some(
      (c) =>
        !c.unlocked &&
        (c.unlock_rule_type === "DEFAULT" ||
          (c.unlock_rule_type === "LEVEL" && lvlCheck >= c.unlock_threshold) ||
          (c.unlock_rule_type === "COLLECTION_SCORE" && scoreCheck >= c.unlock_threshold)),
    );

  if (needsCosmeticSync) {
    await withTx((client) => syncAutoUnlockedCosmeticsTx(client, walletLower));
    [xpRes, ownedRes, missionsRes, claimsRes, eventsRes, cosmeticsRes] = await runReadQueries();
  }

  const totalXp = xpRes.rows[0]?.total_xp ?? 0;
  const xp = computeLevelV1(totalXp);
  const ownedInstances = ownedRes.rows.filter((r) => r.ownership_state === "OWNED");
  const score = computeCollectionScoreV1(
    ownedInstances.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
  );

  const claimedSet = new Set(claimsRes.rows.map((c) => `${c.mission_id}:${c.period_key}`));
  const now = new Date();

  const missions: MissionProgressDTO[] = missionsRes.rows.map((m) => {
    const periodKey = getPeriodKey(m.cadence, now);
    const { start, end } = getPeriodBoundsUtc(m.cadence, now);
    const inPeriod = (dt: Date | string) => {
      if (!start || !end) return true;
      const ms = dt instanceof Date ? dt.getTime() : Date.parse(String(dt));
      return ms >= start.getTime() && ms < end.getTime();
    };

    let progressValue = 0;
    if (m.metric_type === "PACKS_OPENED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "PACK_OPENED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "COMBOS_OPENED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "COMBO_OPENED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "DISTINCT_CARDS_VERIFIED") {
      progressValue = new Set(
        eventsRes.rows
          .filter(
            (e) =>
              e.event_type === "CARD_VERIFIED" &&
              (e.payload?.verified === undefined || Boolean(e.payload.verified)) &&
              inPeriod(e.created_at),
          )
          .map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "UNIQUE_CARDS_IN_SET") {
      progressValue = new Set(
        ownedInstances.filter((r) => r.collection_id === m.target_collection_id).map((r) => r.card_definition_id),
      ).size;
    } else if (m.metric_type === "COLLECTION_SCORE") {
      progressValue = score.totalScore;
    } else if (m.metric_type === "BATTLES_PLAYED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "BATTLE_PLAYED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "BATTLES_WON") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "BATTLE_WON" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "GIFTS_SENT") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "GIFT_SENT" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    } else if (m.metric_type === "TRADES_COMPLETED") {
      progressValue = new Set(
        eventsRes.rows.filter((e) => e.event_type === "TRADE_COMPLETED" && inPeriod(e.created_at)).map((e) => e.entity_id),
      ).size;
    }

    const completed = progressValue >= m.target_value;
    const claimed = claimedSet.has(`${m.mission_id}:${periodKey}`);
    return {
      missionId: m.mission_id,
      code: m.code,
      title: m.title,
      description: m.description,
      cadence: m.cadence,
      metricType: m.metric_type,
      periodKey,
      progressValue: Math.min(progressValue, m.target_value),
      targetValue: m.target_value,
      completed,
      claimed,
      claimable: completed && !claimed,
      xpReward: m.xp_reward,
      cosmeticRewardId: m.cosmetic_reward_id,
    };
  });

  const cosmetics: CosmeticItemDTO[] = cosmeticsRes.rows.map((c) => ({
    cosmeticId: c.cosmetic_id,
    kind: c.kind,
    name: c.name,
    description: c.description,
    cssClass: c.css_class,
    unlockRuleType: c.unlock_rule_type,
    unlockThreshold: c.unlock_threshold,
    unlockRef: c.unlock_ref,
    unlocked: c.unlocked,
    equipped: c.equipped,
  }));

  return {
    wallet: walletLower,
    xp,
    score,
    missions,
    cosmetics,
    equippedFrame: cosmetics.find((c) => c.kind === "FRAME" && c.equipped) || null,
    equippedBadge: cosmetics.find((c) => c.kind === "BADGE" && c.equipped) || null,
  };
}

export async function claimMissionAtomicSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: { wallet: string; missionId: string },
): Promise<{
  missionId: string;
  periodKey: string;
  xpAwarded: number;
  cosmeticUnlocked: string | null;
  progression: ProgressionResponseDTO;
}> {
  const walletLower = params.wallet.trim().toLowerCase();
  const current = await getProgressionDataSql(pool, withTx, walletLower);
  const targetMission = current.missions.find((m) => m.missionId === params.missionId);
  if (!targetMission) {
    throw new Error(`Mission ${params.missionId} not found.`);
  }
  if (!targetMission.completed) {
    throw new Error(
      `Mission ${targetMission.title} not yet completed (${targetMission.progressValue}/${targetMission.targetValue}).`,
    );
  }
  if (targetMission.claimed) {
    throw new Error(`Mission ${targetMission.title} already claimed for ${targetMission.periodKey}.`);
  }

  await withTx(async (client) => {
    const ins = await client.query<{ mission_id: string }>(
      `
      INSERT INTO sealpack_player_missions (wallet, mission_id, period_key, xp_awarded)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (wallet, mission_id, period_key) DO NOTHING
      RETURNING mission_id
      `,
      [walletLower, targetMission.missionId, targetMission.periodKey, targetMission.xpReward],
    );
    if (ins.rows.length === 0) {
      throw new Error(`Mission ${targetMission.title} already claimed for ${targetMission.periodKey}.`);
    }

    await recordProgressionEventTx(client, {
      wallet: walletLower,
      eventType: "MISSION_CLAIMED",
      entityType: "mission",
      entityId: `${targetMission.missionId}:${targetMission.periodKey}`,
      xpDelta: targetMission.xpReward,
      idempotencyKey: `mission_claim:${walletLower}:${targetMission.missionId}:${targetMission.periodKey}`,
      payload: {
        missionId: targetMission.missionId,
        periodKey: targetMission.periodKey,
        cosmeticRewardId: targetMission.cosmeticRewardId,
      },
    });

    if (targetMission.cosmeticRewardId) {
      await client.query(
        `
        INSERT INTO sealpack_player_cosmetics (wallet, cosmetic_id, equipped)
        VALUES ($1, $2, FALSE)
        ON CONFLICT (wallet, cosmetic_id) DO NOTHING
        `,
        [walletLower, targetMission.cosmeticRewardId],
      );
    }

    await syncAutoUnlockedCosmeticsTx(client, walletLower);
  });

  const progression = await getProgressionDataSql(pool, withTx, walletLower);
  return {
    missionId: targetMission.missionId,
    periodKey: targetMission.periodKey,
    xpAwarded: targetMission.xpReward,
    cosmeticUnlocked: targetMission.cosmeticRewardId,
    progression,
  };
}

export async function equipCosmeticSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: { wallet: string; cosmeticId: string },
): Promise<ProgressionResponseDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  await withTx(async (client) => {
    await syncAutoUnlockedCosmeticsTx(client, walletLower);
    const meta = await client.query<{
      cosmetic_id: string;
      kind: "FRAME" | "BADGE";
      unlocked: boolean;
    }>(
      `
      SELECT c.cosmetic_id, c.kind, (pc.cosmetic_id IS NOT NULL) AS unlocked
      FROM sealpack_cosmetics c
      LEFT JOIN sealpack_player_cosmetics pc
        ON pc.cosmetic_id = c.cosmetic_id AND pc.wallet = $1
      WHERE c.cosmetic_id = $2
      `,
      [walletLower, params.cosmeticId],
    );
    const row = meta.rows[0];
    if (!row) {
      throw new Error(`Unknown cosmetic ${params.cosmeticId}.`);
    }
    if (!row.unlocked) {
      throw new Error(`Cosmetic ${params.cosmeticId} is locked for this wallet.`);
    }

    await client.query(
      `
      UPDATE sealpack_player_cosmetics pc
      SET equipped = (pc.cosmetic_id = $2)
      FROM sealpack_cosmetics c
      WHERE pc.cosmetic_id = c.cosmetic_id
        AND pc.wallet = $1
        AND c.kind = $3
      `,
      [walletLower, params.cosmeticId, row.kind],
    );
  });

  return getProgressionDataSql(pool, withTx, walletLower);
}

export async function recordVerificationResultSql(
  pool: Pool,
  withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: {
    cardInstanceId: string;
    verified: boolean;
    actualWalrusSha256: string | null;
    viewerWallet?: string;
  },
): Promise<{ progressionUpdated: boolean }> {
  let progressionUpdated = false;
  await withTx(async (client) => {
    const instRes = await client.query<{
      card_instance_id: string;
      initial_owner_wallet: string;
      current_owner_wallet: string | null;
      ownership_state: OwnershipState;
      collection_id: string;
    }>(
      `SELECT card_instance_id, initial_owner_wallet, current_owner_wallet, ownership_state, collection_id
       FROM sealpack_card_instances WHERE card_instance_id = $1`,
      [params.cardInstanceId],
    );
    const inst = instRes.rows[0];
    if (!inst) return;

    if (params.verified && params.actualWalrusSha256) {
      await client.query(
        `
        UPDATE sealpack_card_proofs
        SET proof_status = 'VERIFIED',
            walrus_blob_sha256 = $2,
            verified_at = COALESCE(verified_at, NOW()),
            updated_at = NOW()
        WHERE card_instance_id = $1 AND proof_kind = 'REVEAL_RECEIPT'
        `,
        [params.cardInstanceId, params.actualWalrusSha256],
      );
      await client.query(
        `
        UPDATE sealpack_card_instances
        SET walrus_blob_sha256 = $2,
            updated_at = NOW()
        WHERE card_instance_id = $1
        `,
        [params.cardInstanceId, params.actualWalrusSha256],
      );
    }

    if (params.verified && params.viewerWallet) {
      const viewer = params.viewerWallet.trim().toLowerCase();
      const isEligibleOwner =
        inst.current_owner_wallet === viewer || inst.initial_owner_wallet === viewer;
      if (isEligibleOwner) {
        const res = await recordProgressionEventTx(client, {
          wallet: viewer,
          eventType: "CARD_VERIFIED",
          entityType: "card_instance",
          entityId: inst.card_instance_id,
          xpDelta: 15,
          idempotencyKey: `card_verified:${viewer}:${inst.card_instance_id}`,
          payload: {
            verified: true,
            ownershipStateAtVerify: inst.ownership_state,
            collectionId: inst.collection_id,
          },
        });
        await syncAutoUnlockedCosmeticsTx(client, viewer);
    progressionUpdated = res.inserted;
      }
    }
  });
  return { progressionUpdated };
}

export async function saveVaultContributionSql(
  client: PoolClient,
  params: {
    vaultId: string;
    txHash: string;
    consumedFor: string;
    contribution: VaultContribution;
    insertUsedTxHash: (txHash: string, consumedFor: string) => Promise<void>;
    upsertPull: (pull: PullRecord) => Promise<void>;
  },
): Promise<{ vault: GrailVaultState; prizePull?: PullRecord; outboxJobId?: string }> {
  const lockedRes = await client.query<{
    vault_id: string;
    status: "SEALED" | "REVEALED";
    target_usdc: string;
    funded_usdc: string;
    crate_number: number;
    version: number;
    record: GrailVaultState;
  }>(
    `
    SELECT vault_id, status, target_usdc::text, funded_usdc::text, crate_number, version, record
    FROM sealpack_vaults
    WHERE vault_id = $1 AND is_active = TRUE
    FOR UPDATE
    `,
    [params.vaultId],
  );
  const row = lockedRes.rows[0];
  if (!row) {
    throw new Error("Active vault mismatch or crate is no longer active.");
  }
  if (row.status !== "SEALED" || row.record.status !== "SEALED") {
    throw new Error("This Grail Crate is already unsealed! Start the next crate first.");
  }

  const freshVault: GrailVaultState = {
    ...structuredClone(row.record),
    crateNumber: row.record.crateNumber || row.crate_number || 1,
    contributions: Array.isArray(row.record.contributions) ? structuredClone(row.record.contributions) : [],
  };

  if (freshVault.contributions.length >= 200) {
    throw new Error("Maximum contributor cap (200) reached for this Grail Crate.");
  }

  const incomingSponsored = Boolean(params.contribution.arcPayment?.sponsored);
  const hasReal = freshVault.contributions.some((c) => !c.arcPayment?.sponsored);
  const hasSponsored = Boolean(freshVault.hasSponsoredContributions) || freshVault.contributions.some((c) => c.arcPayment?.sponsored);
  if (incomingSponsored && hasReal) {
    throw new Error("Sponsored testnet contributions cannot be mixed into a real Arc USDC Grail Vault.");
  }
  if (!incomingSponsored && hasSponsored) {
    throw new Error("This crate is in Sponsored Testnet mode; wait for the next real USDC crate.");
  }

  await params.insertUsedTxHash(params.txHash, params.consumedFor);

  freshVault.contributions.push(params.contribution);
  if (incomingSponsored) {
    freshVault.hasSponsoredContributions = true;
  }
  freshVault.fundedUsdc = roundUsdc(
    freshVault.contributions.reduce((acc, c) => acc + Number(c.amountUsdc || 0), 0),
    4,
  );

  await recordProgressionEventTx(client, {
    wallet: params.contribution.contributorWallet.toLowerCase(),
    eventType: "VAULT_CONTRIBUTED",
    entityType: "grail_vault",
    entityId: freshVault.vaultId,
    xpDelta: 10,
    idempotencyKey: `vault_contrib:${params.contribution.contributionId}`,
    payload: {
      crateNumber: freshVault.crateNumber,
      amountUsdc: params.contribution.amountUsdc,
      sponsored: incomingSponsored,
    },
    createdAt: params.contribution.createdAt,
  });

  let prizePull: PullRecord | undefined;
  let outboxJobId: string | undefined;

  if (freshVault.fundedUsdc >= freshVault.targetUsdc) {
    const totalScaled = freshVault.contributions.reduce(
      (acc, c) => acc + Math.max(1, Math.round(c.amountUsdc * 10000)),
      0,
    );
    const payment = params.contribution.arcPayment;
    const entropy = sha256Hex(`${payment.txHash}:${payment.blockHash}:${freshVault.vaultId}:${totalScaled}`);
    let cursor = Number(BigInt(`0x${entropy}`) % BigInt(totalScaled));
    let winner = freshVault.contributions[freshVault.contributions.length - 1].contributorWallet;
    for (const c of freshVault.contributions) {
      const weight = Math.max(1, Math.round(c.amountUsdc * 10000));
      if (cursor < weight) {
        winner = c.contributorWallet;
        break;
      }
      cursor -= weight;
    }

    const revealedAt = new Date().toISOString();
    freshVault.status = "REVEALED";
    freshVault.winnerWallet = winner;
    freshVault.winningTxHash = payment.txHash;
    freshVault.revealedAt = revealedAt;

    const revealPayload = {
      schema: "sealpack.grail-vault.revealed.v1",
      vaultId: freshVault.vaultId,
      crateNumber: freshVault.crateNumber,
      targetUsdc: freshVault.targetUsdc,
      fundedUsdc: freshVault.fundedUsdc,
      secretCommitment: freshVault.secretCommitment,
      prizeCard: freshVault.prizeCard,
      salt: freshVault.salt,
      winnerWallet: winner,
      winningTxHash: payment.txHash,
      contributionsCount: freshVault.contributions.length,
      revealedAt,
    };
    const collection = CONFIG.morseCollections.grailVaults;
    const entryName = `${freshVault.vaultId}-reveal`;
    const receiptSha = sha256Hex(canonicalJson(revealPayload));

    freshVault.walrusReveal = {
      mode: "local_staged",
      publicationSlug: CONFIG.morsePublicationSlug,
      collection,
      entryName:
        freshVault.walrusSeal?.mode === "live_walrus_morse" && freshVault.walrusSeal.entryId !== null
          ? `entry-${freshVault.walrusSeal.entryId}-reveal`
          : entryName,
      entryId: freshVault.walrusSeal?.entryId ?? null,
      revisionId: 1,
      contentSha256: receiptSha,
      sealedAt: revealedAt,
    };

    const vaultIsSponsored =
      Boolean(freshVault.hasSponsoredContributions) || freshVault.contributions.some((c) => c.arcPayment?.sponsored);
    const buybackRate = vaultIsSponsored ? 0 : 0.9;
    const buybackValueUsdc = vaultIsSponsored ? 0 : roundUsdc(freshVault.prizeCard.fmvUsdc * buybackRate, 4);
    const pullId = `vaultpull_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;

    prizePull = {
      pullId,
      machineId: "sovereign",
      poolId: freshVault.vaultId,
      batchNumber: freshVault.crateNumber || 1,
      slotIndex: 0,
      card: freshVault.prizeCard,
      salt: freshVault.salt,
      slotCommitment: freshVault.secretCommitment,
      entropyDigest: entropy,
      payerWallet: winner,
      ownerWallet: winner,
      packPriceUsdc: freshVault.fundedUsdc,
      buybackRate,
      buybackValueUsdc,
      buybackExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
      status: "OWNED",
      isDemoSponsored: vaultIsSponsored,
      arcPayment: payment,
      walrusPoolSeal: freshVault.walrusSeal,
      walrusPullProof: freshVault.walrusReveal,
      createdAt: revealedAt,
    };

    await params.upsertPull(prizePull);
    await dualWriteRevealedPullsTx(client, {
      originType: "VAULT_GRAIL",
      poolId: freshVault.vaultId,
      walrusPoolSeal: freshVault.walrusSeal,
      pulls: [prizePull],
      isCombo: false,
    });

    outboxJobId = `job_walvault_${freshVault.vaultId}`;
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_VAULT_REVEAL', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        outboxJobId,
        `walrus_vault_rev:${freshVault.vaultId}`,
        JSON.stringify({
          vaultId: freshVault.vaultId,
          prizePullId: prizePull.pullId,
          cardInstanceIds: [prizePull.pullId],
          collection,
          entryId: freshVault.walrusSeal?.mode === "live_walrus_morse" ? freshVault.walrusSeal.entryId : null,
          entryName,
          receiptContentSha256: receiptSha,
          receiptPayload: revealPayload,
        }),
      ],
    );
  }

  await client.query(
    `
    UPDATE sealpack_vaults
    SET status = $2,
        funded_usdc = $3,
        crate_number = $4,
        version = version + 1,
        record = $5::jsonb,
        revealed_at = $6::timestamptz
    WHERE vault_id = $1
    `,
    [
      freshVault.vaultId,
      freshVault.status,
      freshVault.fundedUsdc,
      freshVault.crateNumber || 1,
      JSON.stringify(freshVault),
      freshVault.revealedAt || null,
    ],
  );

  return { vault: freshVault, prizePull, outboxJobId };
}

export async function recordWalrusVaultRevealedSql(
  pool: Pool,
  params: {
    vaultId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<{ updatedPulls: PullRecord[]; updatedVault: GrailVaultState | null }> {
  let updatedPulls: PullRecord[] = [];
  let updatedVault: GrailVaultState | null = null;
  const client = await pool.connect();
  let clientBroken = false;
  const onErr = (err: Error) => {
    clientBroken = true;
    console.warn("[p0SqlRepo] Vault reveal client socket error:", err.message);
  };
  client.on("error", onErr);
  try {
    await client.query("BEGIN");
    const vRes = await client.query<{ record: GrailVaultState }>(
      `SELECT record FROM sealpack_vaults WHERE vault_id = $1 FOR UPDATE`,
      [params.vaultId],
    );
    if (vRes.rows[0]) {
      updatedVault = {
        ...vRes.rows[0].record,
        walrusReveal: params.anchor,
      };
      await client.query(
        `UPDATE sealpack_vaults SET record = $2::jsonb, version = version + 1 WHERE vault_id = $1`,
        [params.vaultId, JSON.stringify(updatedVault)],
      );
    }

    if (params.cardInstanceIds.length > 0) {
      const anchored = params.anchor.mode === "live_walrus_morse" && Boolean(params.walrusBlobId);
      const proofStatus = anchored ? "ANCHORED" : "STAGED";
      for (const id of params.cardInstanceIds) {
        await client.query(
          `
          UPDATE sealpack_card_proofs
          SET proof_status = CASE WHEN proof_status = 'VERIFIED' THEN 'VERIFIED' ELSE $2 END,
              walrus_blob_id = COALESCE($3, walrus_blob_id),
              walrus_blob_sha256 = $4,
              walrus_url = COALESCE($5, walrus_url),
              mode = $6,
              entry_name = $7,
              collection_name = $8,
              payload = $9::jsonb,
              updated_at = NOW()
          WHERE card_instance_id = $1 AND proof_kind = 'REVEAL_RECEIPT'
          `,
          [
            id,
            proofStatus,
            params.walrusBlobId,
            params.walrusBlobSha256,
            params.anchor.walrusUrl || null,
            params.anchor.mode,
            params.anchor.entryName,
            params.anchor.collection,
            JSON.stringify(params.anchor),
          ],
        );
        await client.query(
          `
          UPDATE sealpack_card_instances
          SET walrus_blob_id = COALESCE($2, walrus_blob_id),
              updated_at = NOW()
          WHERE card_instance_id = $1
          `,
          [id, params.walrusBlobId],
        );
        const pullRes = await client.query<{ record: PullRecord }>(
          `SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`,
          [id],
        );
        if (pullRes.rows[0]) {
          const pullRec = pullRes.rows[0].record;
          pullRec.walrusPullProof = params.anchor;
          await client.query(
            `UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`,
            [id, JSON.stringify(pullRec)],
          );
          updatedPulls.push(pullRec);
        }
      }
    }
    await client.query("COMMIT");
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore
    }
    throw err;
  } finally {
    client.removeListener("error", onErr);
    client.release(clientBroken);
  }
  return { updatedPulls, updatedVault };
}

export async function rotateVaultSql(
  client: PoolClient,
  params: {
    nextActiveVault: GrailVaultState;
    actorWallet?: string;
    isAdmin?: boolean;
    cooldownMs?: number;
  },
): Promise<{ rotated: boolean; activeVault: GrailVaultState; archivedVault?: GrailVaultState }> {
  const activeRes = await client.query<{
    vault_id: string;
    status: "SEALED" | "REVEALED";
    crate_number: number;
    record: GrailVaultState;
    revealed_at: Date | string | null;
  }>(
    `
    SELECT vault_id, status, crate_number, record, revealed_at
    FROM sealpack_vaults
    WHERE is_active = TRUE
    FOR UPDATE
    `,
  );
  const activeRow = activeRes.rows[0];
  if (!activeRow) {
    await client.query(
      `
      INSERT INTO sealpack_vaults (
        vault_id, is_active, status, target_usdc, funded_usdc, crate_number, version, record, created_at, revealed_at
      )
      VALUES ($1, TRUE, $2, $3, $4, $5, 1, $6::jsonb, $7::timestamptz, $8::timestamptz)
      `,
      [
        params.nextActiveVault.vaultId,
        params.nextActiveVault.status,
        params.nextActiveVault.targetUsdc,
        params.nextActiveVault.fundedUsdc,
        params.nextActiveVault.crateNumber || 1,
        JSON.stringify(params.nextActiveVault),
        params.nextActiveVault.createdAt,
        params.nextActiveVault.revealedAt || null,
      ],
    );
    return { rotated: true, activeVault: params.nextActiveVault };
  }

  if (activeRow.status === "SEALED") {
    return { rotated: false, activeVault: activeRow.record };
  }

  const cooldownMs = params.cooldownMs ?? 15_000;
  const winnerLower = (activeRow.record.winnerWallet || "").toLowerCase();
  const actorLower = (params.actorWallet || "").trim().toLowerCase();
  const revealedAtMs = activeRow.revealed_at
    ? activeRow.revealed_at instanceof Date
      ? activeRow.revealed_at.getTime()
      : Date.parse(String(activeRow.revealed_at))
    : Date.parse(activeRow.record.revealedAt || "0");
  const elapsedMs = Date.now() - (Number.isFinite(revealedAtMs) ? revealedAtMs : 0);

  if (!params.isAdmin && actorLower !== winnerLower && elapsedMs < cooldownMs) {
    throw new Error(
      `Only the crate winner can seal the next crate immediately (public rotation unlocks in ${Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000))}s).`,
    );
  }

  const archived = activeRow.record;
  await client.query(
    `UPDATE sealpack_vaults SET is_active = FALSE, version = version + 1 WHERE vault_id = $1`,
    [activeRow.vault_id],
  );

  const nextCrateNumber = (activeRow.crate_number || archived.crateNumber || 1) + 1;
  const nextVault: GrailVaultState = {
    ...params.nextActiveVault,
    crateNumber: nextCrateNumber,
    title: `Grail Vault Crate #${nextCrateNumber}`,
  };

  await client.query(
    `
    INSERT INTO sealpack_vaults (
      vault_id, is_active, status, target_usdc, funded_usdc, crate_number, version, record, created_at, revealed_at
    )
    VALUES ($1, TRUE, $2, $3, $4, $5, 1, $6::jsonb, $7::timestamptz, NULL)
    `,
    [
      nextVault.vaultId,
      nextVault.status,
      nextVault.targetUsdc,
      nextVault.fundedUsdc,
      nextCrateNumber,
      JSON.stringify(nextVault),
      nextVault.createdAt,
    ],
  );

  return { rotated: true, activeVault: nextVault, archivedVault: archived };
}
