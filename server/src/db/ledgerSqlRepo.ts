import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getAllCollectionCardSeeds, P0_COLLECTIONS, type MachineId, type RarityTier } from "../catalog/cards.js";
import { CONFIG, getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { WALRUS_MAINNET_PUBLICATION_ID } from "../services/morseWalrus.js";
import { computeCardIndividualScoreV1, computeCollectionScoreV1 } from "../services/progression.js";
import { canonicalJson, roundUsdc, sha256Hex, type MachinePool, type WalrusSealAnchor } from "../services/poolEngine.js";
import { resolvePullFundingSource } from "../services/provenance.js";
import type { PullRecord } from "../services/store.js";
import type {
  BinderCollectionDTO,
  BinderResponseDTO,
  CardFundingSource,
  CardInstanceDetailDTO,
  CardProofDTO,
  CollectionFilterStatus,
  CollectionSetCountsDTO,
  CollectionSetFilter,
  CollectionSortBy,
  CollectionStatusCountsDTO,
  MintStatus,
  OwnershipEventDTO,
  OwnershipState,
  PayoutRecordSummary,
  ReservedBuybackBatch,
  StagedBuybackAnchorPayload,
} from "./types.js";
import {
  allocateTreasuryNonceTx,
  deriveCustodyMode,
  deriveGenericGrade,
  deriveGradingId,
  deriveParallelLabel,
  deriveVaultId,
  enqueueSlabMintJobTx,
} from "./slabNftSqlRepo.js";
import { recordProgressionEventTx, syncAutoUnlockedCosmeticsTx } from "./progressionSqlRepo.js";
import { buildCardTemplateFromRow, iso } from "./sqlHelpers.js";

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
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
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

    const resolvedIsSponsored = pull.isDemoSponsored === true || pull.arcPayment?.sponsored === true;
    const resolvedFundingSource: CardFundingSource = resolvePullFundingSource(pull);

    await client.query(
      `
      INSERT INTO sealpack_card_instances (
        card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
        machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
        fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
        initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
        vault_id, grading_company, grading_id, generic_grade, parallel_label, release_year, nft_standard,
        is_demo_sponsored, funding_source,
        arc_reveal_tx_hash, vault_order_id, vault_order_ids, slot_commitment, entropy_digest, salt,
        receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
        revealed_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, 1, $10,
        $11, $12, $13, $14::timestamptz,
        $15, $16, 'OWNED', 'NONE',
        $17, 'SealPack Grading (SPG)', $18, $19, $20, 2026, 'ERC-721',
        $21, $22,
        $23, $30, $31::jsonb, $24, $25, $26,
        $27, $28, NULL,
        $29::timestamptz, NOW()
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
        resolvedIsSponsored,
        resolvedFundingSource,
        pull.arcPayment.txHash.toLowerCase(),
        pull.slotCommitment,
        pull.entropyDigest,
        pull.salt,
        receiptSha,
        pull.walrusPullProof?.blobId || null,
        pull.createdAt,
        pull.arcPayment?.orderId || null,
        JSON.stringify(
          Array.from(
            new Set(
              [
                ...(Array.isArray(pull.vaultOrderIds) ? pull.vaultOrderIds : []),
                ...(pull.arcPayment?.orderId ? [pull.arcPayment.orderId] : []),
              ]
                .map((id) => String(id || "").trim().toLowerCase())
                .filter((id) => /^0x[0-9a-f]{64}$/.test(id)),
            ),
          ),
        ),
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

    const pullPoolSeal = pull.walrusPoolSeal || params.walrusPoolSeal;
    if (pullPoolSeal) {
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
          pullPoolSeal.mode === "live_walrus_morse" && pullPoolSeal.blobId ? "ANCHORED" : "STAGED",
          pullPoolSeal.contentSha256,
          pullPoolSeal.blobId || null,
          pullPoolSeal.walrusUrl || null,
          pullPoolSeal.mode,
          pullPoolSeal.entryName,
          pullPoolSeal.collection,
          JSON.stringify(pullPoolSeal),
          pullPoolSeal.sealedAt || pull.createdAt,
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
        pull.walrusPullProof?.collection || netCfg.morse.collections.packPulls,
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

    await enqueueSlabMintJobTx(client, pull.pullId, netCfg);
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
    origin_type: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL" | "DAILY_FREE";
    is_demo_sponsored: boolean;
    funding_source: CardFundingSource;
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
      ci.funding_source,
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
    if (row.ownership_state === "FROZEN") {
      throw new Error(`Card ${id} is frozen due to refunded escrow payment; buyback is permanently locked.`);
    }
    if (row.ownership_state === "WITHDRAW_PENDING" || row.ownership_state === "WITHDRAWN") {
      throw new Error(`Card ${id} is withdrawn (${row.ownership_state}/${row.mint_status}); internal buyback is locked.`);
    }
    if (!row.current_owner_wallet || row.current_owner_wallet !== walletLower) {
      throw new Error("Only the card owner wallet can claim Instant Buyback.");
    }
    if (row.funding_source !== "REAL_USDC") {
      throw new Error(`Card ${id} (funding_source=${row.funding_source}) is ineligible for real USDC buyback.`);
    }
    if (row.is_demo_sponsored || Number(row.buyback_value_usdc) <= 0) {
      throw new Error(`Card ${id} is collectible-only and ineligible for real USDC buyback.`);
    }
    if (row.mint_status === "MINT_PENDING") {
      throw new Error(`Card ${id} is actively minting on-chain (${row.ownership_state}/${row.mint_status}); internal buyback is locked.`);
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

  const payoutId = `payout_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;

  const allocatedNonce = await allocateTreasuryNonceTx(client, {
    chainId: params.chainId,
    fromAddress: fromLower,
    txPurpose: "PAYOUT",
    entityId: payoutId,
    payoutId,
    toAddress: walletLower,
    valueAtomic,
    onChainPendingNonce: params.onChainPendingNonce,
    beforeInsertNonce: async (nonce) => {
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
          nonce,
        ],
      );
    },
  });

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

  // Always schedule a safety-net reconciliation job inside the reservation TX (#9)
  // Delayed 45s so the normal inline broadcast/confirm path completes first without contention.
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload, next_attempt_at
    )
    VALUES ($1, 'RECONCILE_ARC_PAYOUT', $2, 'PENDING', $3::jsonb, NOW() + INTERVAL '45 seconds')
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [
      `job_rec_${payoutId}`,
      `reconcile_payout:${payoutId}`,
      JSON.stringify({ payoutId }),
    ],
  );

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
  const updRes = await client.query<{ payout_id: string }>(
    `
    UPDATE sealpack_payouts
    SET tx_hash = $2,
        tx_fingerprint = $3,
        raw_signed_tx = $4,
        explorer_url = $5,
        updated_at = NOW()
    WHERE payout_id = $1
      AND status = 'PENDING'
    RETURNING payout_id
    `,
    [params.payoutId, cleanHash, params.txFingerprint, params.rawSignedTx, params.explorerUrl],
  );
  if ((updRes.rowCount ?? 0) === 0) {
    throw new Error(`Payout ${params.payoutId} is no longer PENDING; aborting broadcast to prevent double payout.`);
  }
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
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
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
    erc721_contract: string | null;
    erc721_token_id: string | null;
    record: PullRecord;
  }>(
    `
    SELECT pi.card_instance_id, ci.ownership_state, ci.mint_status, ci.erc721_contract, ci.erc721_token_id, sp.record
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

  const staged: StagedBuybackAnchorPayload =
    rawPulls.length > 0
      ? params.buildBuybackPayload({
          payoutId: params.payoutId,
          recipientWallet: payout.recipient_wallet,
          totalAmountUsdc,
          txHash: cleanHash,
          blockNumber: params.blockNumber,
          boughtBackAt: params.boughtBackAt,
          pulls: rawPulls,
        })
      : {
          anchor: {
            mode: "local_staged",
            publicationSlug: netCfg.morse.publicationSlug,
            collection: netCfg.morse.collections.packPulls,
            entryName: `refund-${params.payoutId}`,
            entryId: null,
            revisionId: 0,
            contentSha256: sha256Hex(params.payoutId),
            sealedAt: params.boughtBackAt,
          },
          collection: netCfg.morse.collections.packPulls,
          entryName: `refund-${params.payoutId}`,
          receiptContentSha256: sha256Hex(params.payoutId),
          receiptPayload: { payoutId: params.payoutId, txHash: cleanHash },
        };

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

    if (row.mint_status === "MINTED_ONCHAIN" && row.erc721_token_id && (row.erc721_contract || netCfg.arc.slabContractAddress)) {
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

  if (updatedPulls.length > 0) {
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
  }

  await client.query(
    `UPDATE sealpack_outbox_jobs SET status = 'COMPLETED', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE idempotency_key = $1 AND status <> 'COMPLETED'`,
    [`reconcile_payout:${params.payoutId}`],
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
  await client.query(
    `UPDATE sealpack_outbox_jobs SET status = 'COMPLETED', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE idempotency_key = $1 AND status <> 'COMPLETED'`,
    [`reconcile_payout:${params.payoutId}`],
  );

  return { restoredCardInstanceIds: restored };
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
    created_at: Date | string;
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
    createdAt: iso(p.created_at) ?? undefined,
    cardInstanceIds: itemsRes.rows.map((r) => r.card_instance_id),
  };
}

export async function getBinderDataSql(
  pool: Pool,
  wallet: string,
  opts: { includeHistorical?: boolean } = {},
): Promise<BinderResponseDTO> {
  const walletLower = wallet.trim().toLowerCase();
  const includeHistorical = opts.includeHistorical !== false;
  const [colsRes, cardsRes, instRes] = await Promise.all([
    pool.query<{
      collection_id: string;
      name: string;
      subtitle: string;
      category?: string | null;
      category_label?: string | null;
      banner_url?: string | null;
      status?: string | null;
      combat_faction?: string | null;
      counts_toward_set_milestones: boolean;
      counts_toward_collection_score?: boolean | null;
      total_cards: number;
      sort_order: number;
    }>(`SELECT * FROM sealpack_collections ORDER BY sort_order ASC, collection_id ASC`),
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
      image_url: string | null;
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
      WHERE ${
        includeHistorical
          ? "current_owner_wallet = $1 OR initial_owner_wallet = $1"
          : "current_owner_wallet = $1 AND ownership_state = 'OWNED'"
      }
      ORDER BY revealed_at DESC
      `,
      [walletLower],
    ),
  ]);

  const ownedInstances = instRes.rows.filter(
    (r) => r.current_owner_wallet === walletLower && r.ownership_state === "OWNED",
  );
  const collectionOverrides = colsRes.rows.map((col) => ({
    collectionId: col.collection_id,
    name: col.name,
    subtitle: col.subtitle,
    category: col.category || "core",
    categoryLabel: col.category_label || col.category || "Core Series",
    bannerUrl: col.banner_url ?? null,
    status: (col.status === "DRAFT" || col.status === "SOLD_OUT" || col.status === "ARCHIVED"
      ? col.status
      : "ACTIVE") as "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED",
    combatFaction: (col.combat_faction === "nova" || col.combat_faction === "sovereign"
      ? col.combat_faction
      : "spark") as "spark" | "nova" | "sovereign",
    countsTowardSetMilestones: Boolean(col.counts_toward_set_milestones),
    countsTowardCollectionScore:
      col.counts_toward_collection_score !== null && col.counts_toward_collection_score !== undefined
        ? Boolean(col.counts_toward_collection_score)
        : col.collection_id !== "daily_capsule",
    totalCards: Number(col.total_cards || 1),
    sortOrder: Number(col.sort_order || 0),
  }));
  const score = computeCollectionScoreV1(
    ownedInstances.map((r) => ({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    })),
    collectionOverrides,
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
      const histIds = includeHistorical ? historicalByDef.get(c.card_definition_id) || [] : [];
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
        imageUrl: c.image_url ?? null,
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
      category: col.category || "core",
      categoryLabel: col.category_label || col.category || "Core Series",
      bannerUrl: col.banner_url ?? null,
      status: (col.status === "DRAFT" || col.status === "SOLD_OUT" || col.status === "ARCHIVED"
        ? col.status
        : "ACTIVE") as "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED",
      countsTowardSetMilestones: col.counts_toward_set_milestones,
      countsTowardCollectionScore:
        col.counts_toward_collection_score !== null && col.counts_toward_collection_score !== undefined
          ? Boolean(col.counts_toward_collection_score)
          : col.collection_id !== "daily_capsule",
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

export async function getCardDetailSql(
  pool: Pool,
  cardInstanceId: string,
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<CardInstanceDetailDTO | null> {
  const res = await pool.query<{
    card_instance_id: string;
    legacy_pull_id: string;
    origin_type: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL" | "DAILY_FREE";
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
    funding_source: CardFundingSource;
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
    image_url: string | null;
    pool_copies: number;
    legacy_record: PullRecord | null;
  }>(
    `
    SELECT
      ci.*,
      cc.name, cc.set_name, cc.grade, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies,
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

  const scoreEligible =
    row.ownership_state === "OWNED" &&
    row.funding_source !== "FREE_DAILY" &&
    row.collection_id !== "daily_capsule";
  const basePts = scoreEligible ? computeCardIndividualScoreV1(row.rarity, false) : 0;
  const dupePts = scoreEligible ? computeCardIndividualScoreV1(row.rarity, true) : 0;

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
    card: buildCardTemplateFromRow(row),
    buybackRate: Number(row.buyback_rate),
    buybackValueUsdc: Number(row.buyback_value_usdc),
    buybackExpiresAt: iso(row.buyback_expires_at)!,
    initialOwnerWallet: row.initial_owner_wallet,
    currentOwnerWallet: row.current_owner_wallet,
    ownershipState: row.ownership_state,
    isDemoSponsored: Boolean(row.is_demo_sponsored),
    fundingSource: row.funding_source,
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
    blockchainName: netCfg.arc.chainName,
    chainId: netCfg.arc.chainId,
    tokenUri: row.token_uri || `${CONFIG.publicApiBaseUrl}/api/nft/metadata/${encodeURIComponent(row.card_instance_id)}`,
    mintExplorerUrl: row.mint_tx_hash ? `${netCfg.arc.explorerUrl}/tx/${row.mint_tx_hash}` : null,
    tokenExplorerUrl:
      row.erc721_contract && row.erc721_token_id
        ? `${netCfg.arc.explorerUrl}/token/${row.erc721_contract}/instance/${row.erc721_token_id}`
        : null,
    contractExplorerUrl: row.erc721_contract
      ? `${netCfg.arc.explorerUrl}/address/${row.erc721_contract}`
      : netCfg.arc.slabContractAddress
        ? `${netCfg.arc.explorerUrl}/address/${netCfg.arc.slabContractAddress.toLowerCase()}`
        : null,
    withdrawTxHash: row.withdraw_tx_hash,
    withdrawExplorerUrl: row.withdraw_tx_hash ? `${netCfg.arc.explorerUrl}/tx/${row.withdraw_tx_hash}` : null,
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
      eligible: scoreEligible,
      basePoints: basePts,
      maxWithDuplicateBonus: dupePts,
      formulaVersion: "v1",
    },
    evidenceBoundaryNote:
      row.funding_source === "FREE_DAILY" || row.collection_id === "daily_capsule"
        ? "Off-chain Promo Distribution (Server CSPRNG). Daily Capsule collectibles are $0 check-in rewards and are not pre-sealed on Walrus or eligible for USDC buyback or ERC-721 withdrawal."
        : "Walrus proves reveal & commitment authenticity only; current ownership is authoritative in Neon Vault Ledger (or Arc ERC-721 once withdrawn).",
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

interface WalletCardJoinRow {
  card_instance_id: string;
  current_owner_wallet: string | null;
  ownership_state: OwnershipState;
  mint_status: MintStatus;
  buyback_value_usdc: string;
  is_demo_sponsored: boolean;
  funding_source: CardFundingSource;
  bought_back_at: Date | string | null;
  legacy_record: PullRecord;
}

function mapWalletCardRow(r: WalletCardJoinRow): PullRecord {
  const mappedStatus: PullRecord["status"] =
    r.ownership_state === "OWNED"
      ? "OWNED"
      : r.ownership_state === "BOUGHT_BACK"
        ? "BOUGHT_BACK"
        : r.ownership_state;
  return {
    ...r.legacy_record,
    pullId: r.card_instance_id,
    ownerWallet: r.current_owner_wallet || r.legacy_record.ownerWallet,
    status: mappedStatus,
    ownershipState: r.ownership_state,
    mintStatus: r.mint_status,
    buybackValueUsdc: Number(r.buyback_value_usdc),
    isDemoSponsored: r.is_demo_sponsored,
    fundingSource: r.funding_source,
    boughtBackAt: iso(r.bought_back_at) ?? r.legacy_record.boughtBackAt,
  };
}

/**
 * Authoritative wallet collection reader from sealpack_card_instances (#13).
 * Never suffers from the 500-row in-memory startup truncation.
 */
export async function getWalletCollectionSql(pool: Pool, wallet: string): Promise<PullRecord[]> {
  const walletLower = wallet.trim().toLowerCase();
  const res = await pool.query<WalletCardJoinRow>(
    `
    SELECT
      ci.card_instance_id,
      ci.current_owner_wallet,
      ci.ownership_state,
      ci.mint_status,
      ci.buyback_value_usdc::text,
      COALESCE(ci.is_demo_sponsored, FALSE) AS is_demo_sponsored,
      ci.funding_source,
      ci.bought_back_at,
      sp.record AS legacy_record
    FROM sealpack_card_instances ci
    JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    WHERE ci.current_owner_wallet = $1
       OR (ci.ownership_state = 'BOUGHT_BACK' AND LOWER(sp.owner_wallet) = $1)
    ORDER BY ci.revealed_at DESC, ci.card_instance_id DESC
    LIMIT 1000
    `,
    [walletLower],
  );

  return res.rows.map(mapWalletCardRow);
}

export async function getWalletCollectionPagedSql(
  pool: Pool,
  params: {
    wallet: string;
    includeHistorical: boolean;
    status?: CollectionFilterStatus;
    set?: CollectionSetFilter;
    rarity?: "all" | RarityTier;
    sortBy?: CollectionSortBy;
    limit: number;
    offset: number;
  },
): Promise<{
  wallet: string;
  totalOwned: number;
  totalItems: number;
  totalPortfolioFmvUsdc: number;
  totalBuybackValueUsdc: number;
  setCounts: CollectionSetCountsDTO;
  statusCounts: CollectionStatusCountsDTO;
  filteredTotal: number;
  items: PullRecord[];
}> {
  const walletLower = params.wallet.trim().toLowerCase();
  const includeHistorical = params.includeHistorical;
  const effectiveStatus: CollectionFilterStatus = !includeHistorical
    ? "OWNED"
    : params.status === "OWNED" || params.status === "BOUGHT_BACK"
      ? params.status
      : "ALL";
  const setFilter: CollectionSetFilter =
    params.set && params.set !== "all" ? params.set : "all";
  const rarityFilter: "all" | RarityTier =
    params.rarity && params.rarity !== "all" ? params.rarity : "all";
  const safeLimit = Math.min(1000, Math.max(1, Math.floor(params.limit || 12)));
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));

  const baseScopeSql = includeHistorical
    ? `(ci.current_owner_wallet = $1 OR (ci.ownership_state = 'BOUGHT_BACK' AND LOWER(sp.owner_wallet) = $1))`
    : `(ci.current_owner_wallet = $1 AND ci.ownership_state = 'OWNED')`;

  const filterConds: string[] = [baseScopeSql];
  const filterArgs: unknown[] = [walletLower];

  if (effectiveStatus === "OWNED") {
    filterConds.push(`(ci.current_owner_wallet = $1 AND ci.ownership_state = 'OWNED')`);
  } else if (effectiveStatus === "BOUGHT_BACK") {
    filterConds.push(`ci.ownership_state = 'BOUGHT_BACK'`);
  }
  if (setFilter !== "all") {
    filterArgs.push(setFilter);
    filterConds.push(`ci.machine_id = $${filterArgs.length}`);
  }
  if (rarityFilter !== "all") {
    filterArgs.push(rarityFilter);
    filterConds.push(`ci.rarity = $${filterArgs.length}`);
  }

  const filterWhere = filterConds.join(" AND ");
  const orderSql =
    params.sortBy === "fmv-desc"
      ? "ci.fmv_usdc DESC, ci.revealed_at DESC, ci.card_instance_id DESC"
      : params.sortBy === "fmv-asc"
        ? "ci.fmv_usdc ASC, ci.revealed_at DESC, ci.card_instance_id DESC"
        : "ci.revealed_at DESC, ci.card_instance_id DESC";

  const pageArgs = [...filterArgs, safeLimit, safeOffset];
  const limitParam = `$${filterArgs.length + 1}`;
  const offsetParam = `$${filterArgs.length + 2}`;

  const [summaryRes, setCountsRes, filteredCountRes, pageRes] = await Promise.all([
    pool.query<{
      total_items: number;
      total_owned: number;
      total_bought_back: number;
      total_portfolio_fmv_usdc: string | null;
      total_buyback_value_usdc: string | null;
    }>(
      `
      SELECT
        COUNT(*)::int AS total_items,
        COUNT(*) FILTER (WHERE ci.current_owner_wallet = $1 AND ci.ownership_state = 'OWNED')::int AS total_owned,
        COUNT(*) FILTER (WHERE ci.ownership_state = 'BOUGHT_BACK')::int AS total_bought_back,
        COALESCE(SUM(ci.fmv_usdc) FILTER (WHERE ci.current_owner_wallet = $1 AND ci.ownership_state = 'OWNED'), 0)::text AS total_portfolio_fmv_usdc,
        ${
          includeHistorical
            ? `COALESCE(SUM(ci.buyback_value_usdc) FILTER (
                WHERE ci.current_owner_wallet = $1
                  AND ci.ownership_state = 'OWNED'
                  AND ci.funding_source = 'REAL_USDC'
                  AND COALESCE(ci.is_demo_sponsored, FALSE) = FALSE
                  AND ci.buyback_value_usdc > 0
              ), 0)::text`
            : `'0'::text`
        } AS total_buyback_value_usdc
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${baseScopeSql}
      `,
      [walletLower],
    ),
    pool.query<{ machine_id: string; cnt: number }>(
      `
      SELECT ci.machine_id, COUNT(*)::int AS cnt
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${baseScopeSql}
      GROUP BY ci.machine_id
      `,
      [walletLower],
    ),
    pool.query<{ cnt: number }>(
      `
      SELECT COUNT(*)::int AS cnt
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${filterWhere}
      `,
      filterArgs,
    ),
    pool.query<WalletCardJoinRow>(
      `
      SELECT
        ci.card_instance_id,
        ci.current_owner_wallet,
        ci.ownership_state,
        ci.mint_status,
        ci.buyback_value_usdc::text,
        COALESCE(ci.is_demo_sponsored, FALSE) AS is_demo_sponsored,
        ci.funding_source,
        ci.bought_back_at,
        sp.record AS legacy_record
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${filterWhere}
      ORDER BY ${orderSql}
      LIMIT ${limitParam} OFFSET ${offsetParam}
      `,
      pageArgs,
    ),
  ]);

  const s = summaryRes.rows[0];
  const totalItems = Number(s?.total_items ?? 0);
  const totalOwned = Number(s?.total_owned ?? 0);
  const totalBoughtBack = includeHistorical ? Number(s?.total_bought_back ?? 0) : 0;

  const setCounts: CollectionSetCountsDTO = {
    all: totalItems,
    spark: 0,
    nova: 0,
    sovereign: 0,
    daily_capsule: 0,
  };
  for (const row of setCountsRes.rows) {
    if (row.machine_id) {
      setCounts[row.machine_id] = Number(row.cnt ?? 0);
    }
  }

  return {
    wallet: walletLower,
    totalOwned,
    totalItems,
    totalPortfolioFmvUsdc: roundUsdc(Number(s?.total_portfolio_fmv_usdc ?? 0), 4),
    totalBuybackValueUsdc: includeHistorical
      ? roundUsdc(Number(s?.total_buyback_value_usdc ?? 0), 4)
      : 0,
    setCounts,
    statusCounts: {
      all: totalItems,
      owned: totalOwned,
      boughtBack: totalBoughtBack,
    },
    filteredTotal: Number(filteredCountRes.rows[0]?.cnt ?? 0),
    items: pageRes.rows.map(mapWalletCardRow),
  };
}

const IS_MAINNET_WALRUS_SQL = `(
  COALESCE(sp.record->'walrusPullProof'->>'publicationId', '') = '${WALRUS_MAINNET_PUBLICATION_ID}'
  OR COALESCE(sp.record->'walrusPullProof'->>'walrusUrl', '') LIKE '%walrus-mainnet%'
  OR COALESCE(sp.record->'walrusPullProof'->>'suiTxUrl', '') LIKE '%/mainnet/%'
  OR LOWER(COALESCE(sp.record->'walrusPullProof'->>'publicationSlug', '')) LIKE '%mainnet%'
  OR (
    COALESCE(sp.record->'walrusPullProof'->>'mode', '') = 'local_staged'
    AND (
      COALESCE(sp.record->'walrusPoolSeal'->>'publicationId', '') = '${WALRUS_MAINNET_PUBLICATION_ID}'
      OR LOWER(COALESCE(sp.record->'walrusPoolSeal'->>'publicationSlug', '')) LIKE '%mainnet%'
    )
  )
)`;

export async function listGlobalPullFeedSql(
  pool: Pool,
  params: {
    machineId?: MachineId;
    walrusNetwork?: "mainnet" | "testnet" | "all";
    limit: number;
    offset: number;
  },
): Promise<{ items: PullRecord[]; total: number }> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit || 20)));
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));
  const conds = [
    `ci.funding_source <> 'FREE_DAILY'`,
    `ci.collection_id <> 'daily_capsule'`,
    `ci.machine_id <> 'daily_capsule'`,
    `COALESCE(sp.record->'walrusPullProof'->>'publicationId', '') <> '0xmockpub'`,
    `NOT (COALESCE(sp.record->'walrusPullProof'->>'mode', '') IN ('', 'local_staged') AND COALESCE(sp.record->'walrusPoolSeal'->>'publicationId', '') = '0xmockpub')`,
    `COALESCE(sp.record->'walrusPullProof'->>'blobId', '') NOT LIKE 'blob-gate-%'`,
    `COALESCE(sp.record->'walrusPullProof'->>'suiTxDigest', '') NOT LIKE 'suitx-%'`,
    `sp.pull_id NOT LIKE 'bpull_leg_%'`,
    `sp.pull_id NOT LIKE 'vaultpull_leg_%'`,
  ];
  const args: unknown[] = [];
  if (params.machineId) {
    args.push(params.machineId);
    conds.push(`ci.machine_id = $${args.length}`);
  }
  if (params.walrusNetwork === "mainnet") {
    conds.push(IS_MAINNET_WALRUS_SQL);
  } else if (params.walrusNetwork === "testnet") {
    conds.push(`NOT ${IS_MAINNET_WALRUS_SQL}`);
  }
  const where = conds.join(" AND ");
  const pageArgs = [...args, safeLimit, safeOffset];

  const [countRes, pageRes] = await Promise.all([
    pool.query<{ cnt: number }>(
      `
      SELECT COUNT(*)::int AS cnt
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${where}
      `,
      args,
    ),
    pool.query<WalletCardJoinRow>(
      `
      SELECT
        ci.card_instance_id,
        ci.current_owner_wallet,
        ci.ownership_state,
        ci.mint_status,
        ci.buyback_value_usdc::text,
        COALESCE(ci.is_demo_sponsored, FALSE) AS is_demo_sponsored,
        ci.funding_source,
        ci.bought_back_at,
        sp.record AS legacy_record
      FROM sealpack_card_instances ci
      JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ${where}
      ORDER BY ci.revealed_at DESC, ci.card_instance_id DESC
      LIMIT $${args.length + 1} OFFSET $${args.length + 2}
      `,
      pageArgs,
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.cnt ?? 0),
    items: pageRes.rows.map(mapWalletCardRow),
  };
}

export async function getVaultOrderIdsForCardsSql(pool: Pool, cardInstanceIds: string[]): Promise<string[]> {
  if (cardInstanceIds.length === 0) return [];
  const res = await pool.query<{ order_id: string }>(
    `
    SELECT DISTINCT lower(order_id) AS order_id
    FROM (
      SELECT ci.vault_order_id AS order_id
      FROM sealpack_card_instances ci
      WHERE ci.card_instance_id = ANY($1::text[])
        AND ci.vault_order_id IS NOT NULL
      UNION
      SELECT jsonb_array_elements_text(ci.vault_order_ids) AS order_id
      FROM sealpack_card_instances ci
      WHERE ci.card_instance_id = ANY($1::text[])
        AND jsonb_typeof(ci.vault_order_ids) = 'array'
      UNION
      SELECT contrib->'arcPayment'->>'orderId' AS order_id
      FROM sealpack_card_instances ci
      JOIN sealpack_vaults v ON v.vault_id = ci.pool_id
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(v.record->'contributions', '[]'::jsonb)) AS contrib
      WHERE ci.card_instance_id = ANY($1::text[])
        AND ci.origin_type = 'VAULT_GRAIL'
    ) all_orders
    WHERE order_id IS NOT NULL AND order_id ~ '^0x[0-9a-fA-F]{64}$'
    `,
    [cardInstanceIds],
  );
  return res.rows.map((r) => r.order_id);
}

export async function getSlabCustodyInfoForCardsSql(
  pool: Pool,
  cardInstanceIds: string[],
): Promise<
  Array<{
    cardInstanceId: string;
    mintStatus: MintStatus;
    erc721Contract: string | null;
    erc721TokenId: string | null;
    ownershipState: OwnershipState;
  }>
> {
  if (cardInstanceIds.length === 0) return [];
  const res = await pool.query<{
    card_instance_id: string;
    mint_status: MintStatus;
    erc721_contract: string | null;
    erc721_token_id: string | null;
    ownership_state: OwnershipState;
  }>(
    `
    SELECT card_instance_id, mint_status, erc721_contract, erc721_token_id, ownership_state
    FROM sealpack_card_instances
    WHERE card_instance_id = ANY($1::text[])
    `,
    [cardInstanceIds],
  );
  return res.rows.map((r) => ({
    cardInstanceId: r.card_instance_id,
    mintStatus: r.mint_status,
    erc721Contract: r.erc721_contract,
    erc721TokenId: r.erc721_token_id,
    ownershipState: r.ownership_state,
  }));
}

export async function reserveRefundPayoutSql(
  client: PoolClient,
  params: {
    idempotencyKey: string;
    recipientWallet: string;
    amountUsdc: number;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  },
): Promise<
  | { existing: true; payout: PayoutRecordSummary }
  | {
      existing: false;
      payoutId: string;
      nonce: number;
      chainId: number;
      fromAddress: string;
      toAddress: string;
      totalAmountUsdc: number;
      valueAtomic: string;
    }
> {
  const recipientLower = params.recipientWallet.trim().toLowerCase();
  const fromLower = params.fromAddress.trim().toLowerCase();
  const cleanAmount = Math.round(params.amountUsdc * 1_000_000) / 1_000_000;
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error(`Invalid refund payout amount: ${params.amountUsdc}`);
  }
  const valueAtomic = BigInt(Math.round(cleanAmount * 1_000_000)).toString();

  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`arc_nonce:${params.chainId}:${fromLower}`]);

  const existingRes = await client.query<{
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
    status: "PENDING" | "BROADCAST" | "CONFIRMED" | "FAILED" | "UNKNOWN";
    failure_reason: string | null;
    created_at: Date | string;
  }>(
    `SELECT * FROM sealpack_payouts WHERE idempotency_key = $1 FOR UPDATE`,
    [params.idempotencyKey],
  );
  const existing = existingRes.rows[0];
  if (existing && existing.status !== "FAILED") {
    return {
      existing: true,
      payout: {
        payoutId: existing.payout_id,
        recipientWallet: existing.recipient_wallet,
        totalAmountUsdc: Number(existing.total_amount_usdc),
        valueAtomic: existing.value_atomic,
        chainId: existing.chain_id,
        fromAddress: existing.from_address,
        toAddress: existing.to_address,
        nonce: existing.nonce !== null ? Number(existing.nonce) : null,
        txHash: existing.tx_hash,
        txFingerprint: existing.tx_fingerprint,
        rawSignedTx: existing.raw_signed_tx,
        blockNumber: existing.block_number !== null ? Number(existing.block_number) : null,
        explorerUrl: existing.explorer_url,
        status: existing.status,
        failureReason: existing.failure_reason,
        createdAt: iso(existing.created_at) ?? undefined,
        cardInstanceIds: [],
      },
    };
  }
  if (existing && existing.status === "FAILED") {
    await client.query(
      `UPDATE sealpack_payouts SET idempotency_key = $2, updated_at = NOW() WHERE payout_id = $1`,
      [existing.payout_id, `${params.idempotencyKey}:failed:${existing.payout_id}`.slice(0, 200)],
    );
  }

  const payoutId = `refund_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const allocatedNonce = await allocateTreasuryNonceTx(client, {
    chainId: params.chainId,
    fromAddress: fromLower,
    txPurpose: "VAULT_REFUND",
    entityId: payoutId,
    payoutId,
    toAddress: recipientLower,
    valueAtomic,
    onChainPendingNonce: params.onChainPendingNonce,
    beforeInsertNonce: async (nonce) => {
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
          recipientLower,
          cleanAmount,
          valueAtomic,
          params.chainId,
          fromLower,
          recipientLower,
          nonce,
        ],
      );
    },
  });

  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload, next_attempt_at
    )
    VALUES ($1, 'RECONCILE_ARC_PAYOUT', $2, 'PENDING', $3::jsonb, NOW() + INTERVAL '45 seconds')
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [`job_rec_${payoutId}`, `reconcile_payout:${payoutId}`, JSON.stringify({ payoutId })],
  );

  return {
    existing: false,
    payoutId,
    nonce: allocatedNonce,
    chainId: params.chainId,
    fromAddress: fromLower,
    toAddress: recipientLower,
    totalAmountUsdc: cleanAmount,
    valueAtomic,
  };
}
