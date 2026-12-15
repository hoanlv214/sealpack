import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { type CardTemplate, type MachineConfig, type MachineId, type RarityTier } from "../catalog/cards.js";
import { getRegisteredMachine } from "../catalog/registry.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { canonicalJson, roundUsdc, selectVerifiableSlot, sha256Hex, type MachinePool, type WalrusSealAnchor } from "../services/poolEngine.js";
import type { ArcPaymentProof } from "../services/arcUsdc.js";
import type { PullRecord } from "../services/store.js";
import type { PoolSealOutboxInput } from "./repository.js";
import { recordProgressionEventTx, syncAutoUnlockedCosmeticsTx } from "./progressionSqlRepo.js";
import {
  deriveGenericGrade,
  deriveGradingId,
  deriveParallelLabel,
  deriveVaultId,
  enqueueSlabMintJobTx,
} from "./slabNftSqlRepo.js";
import { buildCardTemplateFromRow, consumeArcTxHashTx, iso } from "./sqlHelpers.js";
import type {
  ActivityCategory,
  ActivityEventDTO,
  CardFundingSource,
  GiftPackDTO,
  GiftStatus,
  OwnershipState,
  TradeItemDTO,
  TradeOfferDTO,
  TradeStatus,
} from "./types.js";

// ============================================================================
// 1. GIFT PACKS
// ============================================================================

export async function createGiftPackSql(
  client: PoolClient,
  params: {
    giftId: string;
    machineId: MachineId;
    quantity: 1 | 3 | 5;
    totalCostUsdc: number;
    senderWallet: string;
    recipientWallet: string;
    message?: string | null;
    payment: ArcPaymentProof;
  },
): Promise<void> {
  const senderLower = params.senderWallet.trim().toLowerCase();
  const recipientLower = params.recipientWallet.trim().toLowerCase();
  if (senderLower === recipientLower) {
    throw new Error("Recipient wallet must be different from sender wallet.");
  }

  const txLower = params.payment.txHash.trim().toLowerCase();
  await consumeArcTxHashTx(client, txLower, `gift:${params.giftId}`);

  const cleanMsg = params.message ? params.message.trim().slice(0, 240) : null;
  const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

  await client.query(
    `
    INSERT INTO sealpack_gifts (
      gift_id, machine_id, quantity, total_cost_usdc,
      sender_wallet, recipient_wallet, message,
      arc_tx_hash, arc_block_hash, arc_block_number, arc_explorer_url, order_id, sponsored,
      status, expires_at
    )
    VALUES (
      $1, $2, $3, $4,
      $5, $6, $7,
      $8, $9, $10, $11, $12, $13,
      'PENDING', $14::timestamptz
    )
    `,
    [
      params.giftId,
      params.machineId,
      params.quantity,
      params.totalCostUsdc,
      senderLower,
      recipientLower,
      cleanMsg,
      txLower,
      params.payment.blockHash.toLowerCase(),
      params.payment.blockNumber,
      params.payment.explorerUrl,
      params.payment.orderId || null,
      Boolean(params.payment.sponsored),
      expiresAt,
    ],
  );

  await recordProgressionEventTx(client, {
    wallet: senderLower,
    eventType: "GIFT_SENT",
    entityType: "gift",
    entityId: params.giftId,
    xpDelta: 30,
    idempotencyKey: `gift_sent:${params.giftId}:${senderLower}`,
    payload: { machineId: params.machineId, quantity: params.quantity, recipientWallet: recipientLower },
  });
  await syncAutoUnlockedCosmeticsTx(client, senderLower);
}

export async function claimGiftPackSql(
  client: PoolClient,
  params: {
    giftId: string;
    claimerWallet: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{
  updatedPool: MachinePool;
  createdPulls: PullRecord[];
  giftOutboxJobId: string;
  overflowPoolSealJobId?: string | null;
}> {
  const claimerLower = params.claimerWallet.trim().toLowerCase();
  const giftRes = await client.query<{
    gift_id: string;
    machine_id: MachineId;
    quantity: number;
    total_cost_usdc: string;
    sender_wallet: string;
    recipient_wallet: string;
    message: string | null;
    arc_tx_hash: string;
    arc_block_hash: string;
    arc_block_number: string;
    arc_explorer_url: string;
    order_id?: string | null;
    sponsored: boolean;
    status: GiftStatus;
    expires_at: Date | string;
  }>(`SELECT * FROM sealpack_gifts WHERE gift_id = $1 FOR UPDATE`, [params.giftId]);

  const gift = giftRes.rows[0];
  if (!gift) throw new Error(`Gift ${params.giftId} not found.`);
  if (gift.status !== "PENDING") {
    throw new Error(`Gift ${params.giftId} is already ${gift.status}.`);
  }
  if (gift.recipient_wallet !== claimerLower) {
    throw new Error("Only the designated recipient wallet can claim and open this gift.");
  }
  const expMs = gift.expires_at instanceof Date ? gift.expires_at.getTime() : Date.parse(String(gift.expires_at));
  if (Date.now() > expMs) {
    await client.query(`UPDATE sealpack_gifts SET status = 'EXPIRED', updated_at = NOW() WHERE gift_id = $1`, [
      params.giftId,
    ]);
    throw new Error(`Gift ${params.giftId} has expired.`);
  }

  // Transition PENDING -> CLAIMED inside this atomic TX before opening
  await client.query(
    `
    UPDATE sealpack_gifts
    SET status = 'CLAIMED',
        claimed_by_wallet = $2,
        claimed_at = NOW(),
        updated_at = NOW()
    WHERE gift_id = $1
    `,
    [params.giftId, claimerLower],
  );

  const dbPoolRes = await client.query<{
    pool_id: string;
    batch_number: number;
    merkle_root: string;
    walrus_seal: MachinePool["walrusSeal"];
    slots: MachinePool["slots"];
    created_at: Date | string;
  }>(
    `SELECT pool_id, batch_number, merkle_root, walrus_seal, slots, created_at FROM sealpack_pools WHERE machine_id = $1 FOR UPDATE`,
    [gift.machine_id],
  );
  const workingPool: MachinePool = dbPoolRes.rows[0]
    ? {
        poolId: dbPoolRes.rows[0].pool_id,
        machineId: gift.machine_id,
        batchNumber: Number(dbPoolRes.rows[0].batch_number),
        merkleRoot: dbPoolRes.rows[0].merkle_root,
        walrusSeal: dbPoolRes.rows[0].walrus_seal ?? params.activePool.walrusSeal,
        slots: Array.isArray(dbPoolRes.rows[0].slots) ? dbPoolRes.rows[0].slots : params.activePool.slots,
        createdAt: iso(dbPoolRes.rows[0].created_at) ?? params.activePool.createdAt,
      }
    : params.activePool;

  const usedSlotsRes = await client.query<{ slot_index: number }>(
    `SELECT slot_index FROM sealpack_card_instances WHERE pool_id = $1 AND origin_type IN ('PACK_PULL', 'BATTLE_PULL', 'GIFT_PULL')`,
    [workingPool.poolId],
  );
  if (usedSlotsRes.rows.length > 0) {
    const usedSet = new Set(usedSlotsRes.rows.map((r) => Number(r.slot_index)));
    for (const sl of workingPool.slots) {
      if (usedSet.has(sl.slotIndex) && !sl.opened) sl.opened = true;
    }
  }

  const remaining = workingPool.slots.filter((s) => !s.opened);
  const overflowRem = params.overflowPool ? params.overflowPool.slots.filter((s) => !s.opened).length : 0;
  if (remaining.length + overflowRem < gift.quantity) {
    throw new Error(
      `Pool ${workingPool.poolId} only has ${remaining.length} remaining slots, needs ${gift.quantity} for gift ${params.giftId}.`,
    );
  }
  let currentPool: MachinePool = workingPool;
  let rolledOverToOverflow = false;

  const machine: MachineConfig | undefined = getRegisteredMachine(gift.machine_id);
  if (!machine) throw new Error(`Unknown machine "${gift.machine_id}" for gift ${params.giftId}.`);
  const now = new Date().toISOString();
  const buybackExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const drawn: Array<{
    pullId: string;
    poolId: string;
    batchNumber: number;
    walrusPoolSeal?: MachinePool["walrusSeal"];
    slotIndex: number;
    salt: string;
    commitment: string;
    entropyDigest: string;
    card: CardTemplate;
    buybackValueUsdc: number;
  }> = [];

  for (let i = 0; i < gift.quantity; i++) {
    let remIndices = currentPool.slots.filter((s) => !s.opened).map((s) => s.slotIndex);
    if (remIndices.length === 0 && params.overflowPool && !rolledOverToOverflow) {
      // M1: Draw EVERY remaining slot of currentPool before rolling into overflowPool (zero discard!)
      currentPool = params.overflowPool;
      rolledOverToOverflow = true;
      remIndices = currentPool.slots.filter((s) => !s.opened).map((s) => s.slotIndex);
    }
    const { slotIndex, entropyDigest } = selectVerifiableSlot(
      gift.arc_tx_hash,
      gift.arc_block_hash,
      `gift:${params.giftId}#${i}`,
      remIndices,
    );
    const slot = currentPool.slots[slotIndex];
    const pullId = `gpull_${params.giftId}_${i}_${randomBytes(2).toString("hex")}`;
    slot.opened = true;
    slot.openedAt = now;
    slot.pullId = pullId;

    drawn.push({
      pullId,
      poolId: currentPool.poolId,
      batchNumber: currentPool.batchNumber,
      walrusPoolSeal: currentPool.walrusSeal,
      slotIndex,
      salt: slot.salt,
      commitment: slot.commitment,
      entropyDigest,
      card: slot.card,
      buybackValueUsdc: gift.sponsored ? 0 : roundUsdc(slot.card.fmvUsdc * machine.buybackRate, 4),
    });
  }

  const giftReceiptPayload: Record<string, unknown> = {
    schema: "sealpack.gift-receipt.v1",
    giftId: params.giftId,
    machineId: gift.machine_id,
    quantity: gift.quantity,
    poolId: workingPool.poolId,
    batchNumber: workingPool.batchNumber,
    poolMerkleRoot: workingPool.merkleRoot,
    senderWallet: gift.sender_wallet,
    recipientWallet: claimerLower,
    arcTxHash: gift.arc_tx_hash,
    openedAt: now,
    items: drawn.map((d) => ({
      pullId: d.pullId,
      cardId: d.card.id,
      cardName: d.card.name,
      fmvUsdc: d.card.fmvUsdc,
      slotIndex: d.slotIndex,
      slotCommitment: d.commitment,
      entropyDigest: d.entropyDigest,
    })),
  };
  const receiptContentSha256 = sha256Hex(canonicalJson(giftReceiptPayload));

  await client.query(
    `
    INSERT INTO sealpack_pools (
      machine_id, pool_id, batch_number, merkle_root, walrus_seal, slots, created_at, updated_at
    )
    VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::timestamptz, NOW())
    ON CONFLICT (machine_id) DO UPDATE SET
      pool_id = EXCLUDED.pool_id,
      batch_number = EXCLUDED.batch_number,
      merkle_root = EXCLUDED.merkle_root,
      walrus_seal = EXCLUDED.walrus_seal,
      slots = EXCLUDED.slots,
      updated_at = NOW()
    `,
    [
      currentPool.machineId,
      currentPool.poolId,
      currentPool.batchNumber,
      currentPool.merkleRoot,
      currentPool.walrusSeal ? JSON.stringify(currentPool.walrusSeal) : null,
      JSON.stringify(currentPool.slots),
      currentPool.createdAt,
    ],
  );

  let overflowPoolSealJobId: string | null = null;
  if (rolledOverToOverflow && params.overflowPoolSealOutbox) {
    overflowPoolSealJobId = params.overflowPoolSealOutbox.jobId;
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_POOL_SEAL', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        params.overflowPoolSealOutbox.jobId,
        params.overflowPoolSealOutbox.idempotencyKey,
        JSON.stringify({
          machineId: params.overflowPoolSealOutbox.machineId,
          poolId: params.overflowPoolSealOutbox.poolId,
          collection: params.overflowPoolSealOutbox.collection,
          entryName: params.overflowPoolSealOutbox.entryName,
          receiptContentSha256: params.overflowPoolSealOutbox.receiptContentSha256,
          sealPayload: params.overflowPoolSealOutbox.sealPayload,
        }),
      ],
    );
  }

  const createdPulls: PullRecord[] = [];
  for (const d of drawn) {
    const legacyRecord: PullRecord = {
      pullId: d.pullId,
      machineId: gift.machine_id,
      poolId: d.poolId,
      batchNumber: d.batchNumber,
      slotIndex: d.slotIndex,
      card: d.card,
      salt: d.salt,
      slotCommitment: d.commitment,
      entropyDigest: d.entropyDigest,
      payerWallet: gift.sender_wallet,
      ownerWallet: claimerLower,
      packPriceUsdc: machine.packPriceUsdc,
      buybackRate: machine.buybackRate,
      buybackValueUsdc: d.buybackValueUsdc,
      buybackExpiresAt,
      status: "OWNED",
      isDemoSponsored: Boolean(gift.sponsored),
      fundingSource: gift.sponsored ? "SPONSORED_DEMO" : "REAL_USDC",
      arcPayment: {
        payer: gift.sender_wallet,
        recipient: claimerLower,
        amountUsdc: Number(gift.total_cost_usdc),
        txHash: gift.arc_tx_hash,
        blockNumber: Number(gift.arc_block_number || 0),
        blockHash: gift.arc_block_hash,
        explorerUrl: gift.arc_explorer_url,
        orderId: (gift.order_id as `0x${string}` | undefined) || undefined,
        sponsored: gift.sponsored,
      },
      walrusPoolSeal: d.walrusPoolSeal,
      walrusPullProof: {
        mode: "local_staged",
        publicationSlug: netCfg.morse.publicationSlug,
        collection: netCfg.morse.collections.packPulls,
        entryName: params.giftId,
        entryId: null,
        revisionId: 0,
        contentSha256: receiptContentSha256,
        sealedAt: now,
      },
      createdAt: now,
    };
    createdPulls.push(legacyRecord);

    await client.query(
      `
      INSERT INTO sealpack_pulls (
        pull_id, machine_id, pool_id, batch_number, slot_index,
        card_id, card_rarity, card_fmv_usdc,
        owner_wallet, payer_wallet, status, buyback_value_usdc,
        arc_tx_hash, record, created_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'OWNED', $11, $12, $13::jsonb, $14::timestamptz)
      `,
      [
        d.pullId,
        gift.machine_id,
        d.poolId,
        d.batchNumber,
        d.slotIndex,
        d.card.id,
        d.card.rarity,
        d.card.fmvUsdc,
        claimerLower,
        gift.sender_wallet,
        d.buybackValueUsdc,
        gift.arc_tx_hash,
        JSON.stringify(legacyRecord),
        now,
      ],
    );

    const vaultId = deriveVaultId(d.pullId);
    const gradingId = deriveGradingId(d.pullId);
    const genericGrade = deriveGenericGrade(d.card.grade);
    const parallelLabel = deriveParallelLabel(d.card.rarity);

    await client.query(
      `
      INSERT INTO sealpack_card_instances (
        card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
        machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
        fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
        initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
        vault_id, grading_company, grading_id, generic_grade, parallel_label, release_year, nft_standard,
        is_demo_sponsored, funding_source,
        arc_reveal_tx_hash, vault_order_id, slot_commitment, entropy_digest, salt,
        receipt_content_sha256, revealed_at, updated_at
      )
      VALUES (
        $1, $2, 'GIFT_PULL', $3, $4,
        $5, $6, $7, $8, 1, $9,
        $10, $11, $12, $13::timestamptz,
        $14, $14, 'OWNED', 'NONE',
        $15, 'SealPack Grading (SPG)', $16, $17, $18, 2026, 'ERC-721',
        $19, $20,
        $21, $27, $22, $23, $24,
        $25, $26::timestamptz, NOW()
      )
      `,
      [
        d.pullId,
        d.pullId,
        gift.machine_id,
        d.card.id,
        gift.machine_id,
        d.poolId,
        d.batchNumber,
        d.slotIndex,
        d.card.rarity,
        d.card.fmvUsdc,
        machine.buybackRate,
        d.buybackValueUsdc,
        buybackExpiresAt,
        claimerLower,
        vaultId,
        gradingId,
        genericGrade,
        parallelLabel,
        Boolean(gift.sponsored),
        gift.sponsored ? "SPONSORED_DEMO" : "REAL_USDC",
        gift.arc_tx_hash,
        d.commitment,
        d.entropyDigest,
        d.salt,
        receiptContentSha256,
        now,
        gift.order_id || null,
      ],
    );

    await enqueueSlabMintJobTx(client, d.pullId, netCfg);

    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, arc_tx_hash, metadata, created_at
      )
      VALUES ($1, $2, 'REVEALED', NULL, 'OWNED', $3, $4, $5, $6::jsonb, $7::timestamptz)
      `,
      [
        `evt_rev_${d.pullId}`,
        d.pullId,
        gift.sender_wallet,
        claimerLower,
        gift.arc_tx_hash,
        JSON.stringify({ originType: "GIFT_PULL", giftId: params.giftId, senderWallet: gift.sender_wallet }),
        now,
      ],
    );

    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'GIFT_RECEIPT', 'STAGED', $3, 'local_staged', $4, $5, $6::jsonb, $7::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_gift_${d.pullId}`,
        d.pullId,
        receiptContentSha256,
        params.giftId,
        netCfg.morse.collections.packPulls,
        JSON.stringify(legacyRecord.walrusPullProof),
        now,
      ],
    );
  }

  // CLAIMED -> OPENED
  const revealedIds = drawn.map((d) => d.pullId);
  await client.query(
    `
    UPDATE sealpack_gifts
    SET status = 'OPENED',
        opened_at = $2::timestamptz,
        revealed_card_instance_ids = $3::jsonb,
        receipt_content_sha256 = $4,
        updated_at = NOW()
    WHERE gift_id = $1
    `,
    [params.giftId, now, JSON.stringify(revealedIds), receiptContentSha256],
  );

  const giftOutboxJobId = `job_walgift_${params.giftId}`;
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload
    )
    VALUES ($1, 'ANCHOR_WALRUS_GIFT', $2, 'PENDING', $3::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [
      giftOutboxJobId,
      `walrus_gift:${params.giftId}`,
      JSON.stringify({
        giftId: params.giftId,
        cardInstanceIds: revealedIds,
        collection: netCfg.morse.collections.packPulls,
        entryName: params.giftId,
        receiptContentSha256,
        receiptPayload: giftReceiptPayload,
      }),
    ],
  );

  await recordProgressionEventTx(client, {
    wallet: claimerLower,
    eventType: "GIFT_CLAIMED",
    entityType: "gift",
    entityId: params.giftId,
    xpDelta: 25,
    idempotencyKey: `gift_claimed:${params.giftId}:${claimerLower}`,
    payload: { senderWallet: gift.sender_wallet, cardsOpened: revealedIds.length },
    createdAt: now,
  });
  await syncAutoUnlockedCosmeticsTx(client, claimerLower);

  return { updatedPool: currentPool, createdPulls, giftOutboxJobId, overflowPoolSealJobId };
}

export async function cancelGiftPackSql(
  client: PoolClient,
  params: { giftId: string; senderWallet: string },
): Promise<{ orderId: string | null; sponsored: boolean }> {
  const senderLower = params.senderWallet.trim().toLowerCase();
  const giftRes = await client.query<{
    gift_id: string;
    sender_wallet: string;
    status: GiftStatus;
    order_id: string | null;
    sponsored: boolean;
  }>(
    `SELECT gift_id, sender_wallet, status, order_id, sponsored FROM sealpack_gifts WHERE gift_id = $1 FOR UPDATE`,
    [params.giftId],
  );
  const gift = giftRes.rows[0];
  if (!gift) throw new Error(`Gift ${params.giftId} not found.`);
  if (gift.sender_wallet !== senderLower) {
    throw new Error("Only the gift sender can cancel a pending gift.");
  }
  if (gift.status !== "PENDING") {
    throw new Error(`Gift ${params.giftId} cannot be cancelled from status ${gift.status}.`);
  }

  await client.query(
    `UPDATE sealpack_gifts SET status = 'CANCELLED', cancelled_at = NOW(), updated_at = NOW() WHERE gift_id = $1`,
    [params.giftId],
  );
  return { orderId: gift.order_id || null, sponsored: Boolean(gift.sponsored) };
}

export async function recordWalrusGiftAnchoredSql(
  client: PoolClient,
  params: {
    giftId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<PullRecord[]> {
  await client.query(
    `
    UPDATE sealpack_gifts
    SET receipt_content_sha256 = $2,
        walrus_blob_id = COALESCE(walrus_blob_id, $3),
        walrus_blob_sha256 = COALESCE(walrus_blob_sha256, $4),
        walrus_url = COALESCE(walrus_url, $5),
        updated_at = NOW()
    WHERE gift_id = $1
    `,
    [
      params.giftId,
      params.receiptContentSha256,
      params.walrusBlobId,
      params.walrusBlobSha256,
      params.anchor.walrusUrl || null,
    ],
  );

  const proofStatus = params.anchor.mode === "live_walrus_morse" ? "ANCHORED" : "STAGED";
  const updatedPulls: PullRecord[] = [];
  for (const id of params.cardInstanceIds) {
    const upd = await client.query<{ proof_id: string }>(
      `
      UPDATE sealpack_card_proofs
      SET proof_status = $10,
          receipt_content_sha256 = $2,
          walrus_blob_id = $3,
          walrus_blob_sha256 = $4,
          walrus_url = $5,
          mode = $6,
          entry_name = $7,
          collection_name = $8,
          payload = $9::jsonb,
          updated_at = NOW()
      WHERE card_instance_id = $1
        AND proof_kind = 'GIFT_RECEIPT'
        AND (proof_status IN ('STAGED', 'FAILED') OR walrus_blob_id IS NULL)
      RETURNING proof_id
      `,
      [
        id,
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
    if ((upd.rowCount ?? 0) === 0) continue;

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

    const legacyRes = await client.query<{ record: PullRecord }>(
      `SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`,
      [id],
    );
    const rec = legacyRes.rows[0]?.record;
    if (rec) {
      rec.walrusPullProof = params.anchor;
      await client.query(`UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`, [id, JSON.stringify(rec)]);
      updatedPulls.push(rec);
    }
  }
  return updatedPulls;
}

interface GiftDbRow {
  gift_id: string;
  machine_id: MachineId;
  quantity: number;
  total_cost_usdc: string;
  sender_wallet: string;
  recipient_wallet: string;
  message: string | null;
  arc_tx_hash: string;
  arc_block_number: string;
  arc_explorer_url: string;
  order_id?: string | null;
  sponsored: boolean;
  status: GiftStatus;
  claimed_by_wallet: string | null;
  expires_at: Date | string;
  claimed_at: Date | string | null;
  opened_at: Date | string | null;
  cancelled_at: Date | string | null;
  revealed_card_instance_ids: string[];
  receipt_content_sha256: string | null;
  walrus_blob_id: string | null;
  walrus_blob_sha256: string | null;
  walrus_url: string | null;
  created_at: Date | string;
}

interface GiftRevealedCardRow {
  card_instance_id: string;
  pool_id: string;
  slot_index: number;
  card_definition_id: string;
  machine_id: MachineId;
  name: string;
  set_name: string;
  rarity: RarityTier;
  grade: string;
  fmv_usdc: string;
  edition: string;
  tagline: string;
  artwork_id: string;
  image_url: string | null;
  pool_copies: number;
}

async function fetchRevealedGiftCardsMap(
  pool: Pool,
  cardIds: string[],
): Promise<Map<string, GiftPackDTO["revealedCards"][number]>> {
  const map = new Map<string, GiftPackDTO["revealedCards"][number]>();
  if (cardIds.length === 0) return map;

  const uniqueIds = Array.from(new Set(cardIds));
  const cardsRes = await pool.query<GiftRevealedCardRow>(
    `
    SELECT ci.card_instance_id, ci.pool_id, ci.slot_index, ci.card_definition_id,
           ci.machine_id, cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text,
           cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
    FROM sealpack_card_instances ci
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    WHERE ci.card_instance_id = ANY($1::text[])
    ORDER BY ci.revealed_at ASC, ci.card_instance_id ASC
    `,
    [uniqueIds],
  );
  for (const r of cardsRes.rows) {
    map.set(r.card_instance_id, {
      cardInstanceId: r.card_instance_id,
      card: buildCardTemplateFromRow(r),
      slotIndex: Number(r.slot_index),
      poolId: r.pool_id,
    });
  }
  return map;
}

function mapGiftRowToDto(
  g: GiftDbRow,
  revealedCardsMap: Map<string, GiftPackDTO["revealedCards"][number]>,
): GiftPackDTO {
  const idSet = new Set(Array.isArray(g.revealed_card_instance_ids) ? g.revealed_card_instance_ids.map(String) : []);
  const revealedCards: GiftPackDTO["revealedCards"] = [];
  for (const [cardId, entry] of revealedCardsMap.entries()) {
    if (idSet.has(cardId)) {
      revealedCards.push(entry);
    }
  }
  return {
    giftId: g.gift_id,
    machineId: g.machine_id,
    quantity: g.quantity as 1 | 3 | 5,
    totalCostUsdc: Number(g.total_cost_usdc),
    senderWallet: g.sender_wallet,
    recipientWallet: g.recipient_wallet,
    message: g.message,
    arcTxHash: g.arc_tx_hash,
    arcBlockNumber: Number(g.arc_block_number || 0),
    arcExplorerUrl: g.arc_explorer_url,
    orderId: g.order_id ?? null,
    sponsored: g.sponsored,
    status: g.status,
    claimedByWallet: g.claimed_by_wallet,
    expiresAt: iso(g.expires_at)!,
    claimedAt: iso(g.claimed_at),
    openedAt: iso(g.opened_at),
    cancelledAt: iso(g.cancelled_at),
    revealedCards,
    receiptContentSha256: g.receipt_content_sha256,
    walrusBlobId: g.walrus_blob_id,
    walrusBlobSha256: g.walrus_blob_sha256,
    walrusUrl: g.walrus_url,
    createdAt: iso(g.created_at)!,
  };
}

export async function getGiftDetailSql(pool: Pool, giftId: string): Promise<GiftPackDTO | null> {
  const res = await pool.query<GiftDbRow>(`SELECT * FROM sealpack_gifts WHERE gift_id = $1`, [giftId]);
  const g = res.rows[0];
  if (!g) return null;

  const ids = Array.isArray(g.revealed_card_instance_ids) ? g.revealed_card_instance_ids.map(String) : [];
  const revealedCardsMap = await fetchRevealedGiftCardsMap(pool, ids);
  return mapGiftRowToDto(g, revealedCardsMap);
}

export async function listGiftsSql(pool: Pool, params: { wallet?: string; limit?: number }): Promise<GiftPackDTO[]> {
  const safeLimit = Math.min(Math.max(1, Number(params.limit) || 30), 100);
  const cleanWallet = params.wallet ? params.wallet.trim().toLowerCase() : null;
  const rowsRes = await pool.query<GiftDbRow>(
    cleanWallet
      ? `SELECT * FROM sealpack_gifts WHERE sender_wallet = $1 OR recipient_wallet = $1 ORDER BY created_at DESC, gift_id DESC LIMIT $2`
      : `SELECT * FROM sealpack_gifts ORDER BY created_at DESC, gift_id DESC LIMIT $1`,
    cleanWallet ? [cleanWallet, safeLimit] : [safeLimit],
  );
  if (rowsRes.rows.length === 0) return [];

  const allCardIds: string[] = [];
  for (const g of rowsRes.rows) {
    if (Array.isArray(g.revealed_card_instance_ids)) {
      for (const id of g.revealed_card_instance_ids) {
        allCardIds.push(String(id));
      }
    }
  }
  const revealedCardsMap = await fetchRevealedGiftCardsMap(pool, allCardIds);
  return rowsRes.rows.map((g) => mapGiftRowToDto(g, revealedCardsMap));
}

export async function listGiftsPagedSql(
  pool: Pool,
  params: { wallet?: string; status?: GiftStatus; limit: number; offset: number },
): Promise<{ gifts: GiftPackDTO[]; total: number }> {
  const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 8)), 100);
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));
  const cleanWallet = params.wallet ? params.wallet.trim().toLowerCase() : null;
  const conditions: string[] = [];
  const args: unknown[] = [];
  if (cleanWallet) {
    args.push(cleanWallet);
    conditions.push(`(sender_wallet = $${args.length} OR recipient_wallet = $${args.length})`);
  }
  if (params.status) {
    args.push(params.status);
    conditions.push(`status = $${args.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const pageArgs = [...args, safeLimit, safeOffset];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sealpack_gifts ${where}`, args),
    pool.query<GiftDbRow>(
      `SELECT * FROM sealpack_gifts ${where} ORDER BY created_at DESC, gift_id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      pageArgs,
    ),
  ]);
  const total = Number(countRes.rows[0]?.cnt ?? 0);
  if (rowsRes.rows.length === 0) return { gifts: [], total };

  const allCardIds: string[] = [];
  for (const g of rowsRes.rows) {
    if (Array.isArray(g.revealed_card_instance_ids)) {
      for (const id of g.revealed_card_instance_ids) {
        allCardIds.push(String(id));
      }
    }
  }
  const revealedCardsMap = await fetchRevealedGiftCardsMap(pool, allCardIds);
  return {
    gifts: rowsRes.rows.map((g) => mapGiftRowToDto(g, revealedCardsMap)),
    total,
  };
}

// ============================================================================
// 2. P2P CARD TRADING (Atomic Swap + TRADE_PENDING Reservation)
// ============================================================================

export async function createTradeOfferSql(
  client: PoolClient,
  params: {
    tradeId: string;
    proposerWallet: string;
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string | null;
  },
): Promise<void> {
  const proposerLower = params.proposerWallet.trim().toLowerCase();
  const counterpartyLower = params.counterpartyWallet.trim().toLowerCase();
  if (proposerLower === counterpartyLower) {
    throw new Error("Counterparty wallet must be different from proposer wallet.");
  }

  const offered = Array.from(new Set(params.offeredCardIds.map((id) => id.trim()).filter(Boolean)));
  const requested = Array.from(new Set(params.requestedCardIds.map((id) => id.trim()).filter(Boolean)));
  if (offered.length === 0 || offered.length > 6) {
    throw new Error("Select 1 to 6 offered cards.");
  }
  if (requested.length === 0 || requested.length > 6) {
    throw new Error("Select 1 to 6 requested cards from counterparty.");
  }
  const offeredSet = new Set(offered);
  for (const r of requested) {
    if (offeredSet.has(r)) {
      throw new Error(`Card ${r} cannot be both offered and requested.`);
    }
  }

  // Canonical sorted lock order across ALL involved cards prevents deadlocks
  const allSortedIds = [...offered, ...requested].sort();
  const cardsRes = await client.query<{
    card_instance_id: string;
    ownership_state: OwnershipState;
    mint_status: string;
    current_owner_wallet: string | null;
    funding_source: CardFundingSource;
    collection_id: string;
  }>(
    `
    SELECT card_instance_id, ownership_state, mint_status, current_owner_wallet, funding_source, collection_id
    FROM sealpack_card_instances
    WHERE card_instance_id = ANY($1::text[])
    ORDER BY card_instance_id ASC
    FOR UPDATE
    `,
    [allSortedIds],
  );
  const byId = new Map(cardsRes.rows.map((r) => [r.card_instance_id, r]));

  for (const id of offered) {
    const c = byId.get(id);
    if (!c) throw new Error(`Offered card ${id} not found.`);
    if (c.funding_source === "FREE_DAILY" || c.collection_id === "daily_capsule") {
      throw new Error(`Daily Capsule collectible ${id} is soulbound and cannot be traded P2P.`);
    }
    if (c.ownership_state !== "OWNED" || c.mint_status !== "NONE") {
      throw new Error(`Offered card ${id} is not available (state: ${c.ownership_state}/${c.mint_status}).`);
    }
    if (c.current_owner_wallet !== proposerLower) {
      throw new Error(`Offered card ${id} is not owned by proposer wallet.`);
    }
  }

  for (const id of requested) {
    const c = byId.get(id);
    if (!c) throw new Error(`Requested card ${id} not found.`);
    if (c.funding_source === "FREE_DAILY" || c.collection_id === "daily_capsule") {
      throw new Error(`Daily Capsule collectible ${id} is soulbound and cannot be traded P2P.`);
    }
    if (c.ownership_state !== "OWNED" || c.mint_status !== "NONE") {
      throw new Error(`Requested card ${id} is not eligible for trade (state: ${c.ownership_state}/${c.mint_status}).`);
    }
    if (c.current_owner_wallet !== counterpartyLower) {
      throw new Error(`Requested card ${id} is not owned by counterparty wallet.`);
    }
  }

  const cleanNote = params.note ? params.note.trim().slice(0, 240) : null;
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();

  await client.query(
    `
    INSERT INTO sealpack_trades (
      trade_id, proposer_wallet, counterparty_wallet, status, note, expires_at
    )
    VALUES ($1, $2, $3, 'OPEN', $4, $5::timestamptz)
    `,
    [params.tradeId, proposerLower, counterpartyLower, cleanNote, expiresAt],
  );

  try {
    for (const id of offered) {
      await client.query(
        `INSERT INTO sealpack_trade_items (trade_id, card_instance_id, side, is_active) VALUES ($1, $2, 'OFFERED', TRUE)`,
        [params.tradeId, id],
      );
    }
    for (const id of requested) {
      await client.query(
        `INSERT INTO sealpack_trade_items (trade_id, card_instance_id, side, is_active) VALUES ($1, $2, 'REQUESTED', FALSE)`,
        [params.tradeId, id],
      );
    }
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "23505") {
      throw new Error("One or more offered cards are already reserved in another open trade.");
    }
    throw err;
  }

  const now = new Date().toISOString();
  for (const id of offered) {
    await client.query(
      `UPDATE sealpack_card_instances SET ownership_state = 'TRADE_PENDING', updated_at = NOW() WHERE card_instance_id = $1`,
      [id],
    );
    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, metadata, created_at
      )
      VALUES ($1, $2, 'TRADE_LOCKED', 'OWNED', 'TRADE_PENDING', $3, $4, $5::jsonb, $6::timestamptz)
      `,
      [
        `evt_trlock_${params.tradeId}_${id}`.slice(0, 120),
        id,
        proposerLower,
        counterpartyLower,
        JSON.stringify({ tradeId: params.tradeId, side: "OFFERED" }),
        now,
      ],
    );
  }
}

export async function acceptTradeOfferSql(
  client: PoolClient,
  params: { tradeId: string; counterpartyWallet: string },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{ updatedPulls: PullRecord[]; tradeOutboxJobId: string }> {
  const actorLower = params.counterpartyWallet.trim().toLowerCase();
  const tradeRes = await client.query<{
    trade_id: string;
    proposer_wallet: string;
    counterparty_wallet: string;
    status: TradeStatus;
    expires_at: Date | string;
  }>(`SELECT trade_id, proposer_wallet, counterparty_wallet, status, expires_at FROM sealpack_trades WHERE trade_id = $1 FOR UPDATE`, [
    params.tradeId,
  ]);
  const trade = tradeRes.rows[0];
  if (!trade) throw new Error(`Trade ${params.tradeId} not found.`);
  if (trade.status !== "OPEN") {
    throw new Error(`Trade ${params.tradeId} is already ${trade.status}.`);
  }
  if (trade.counterparty_wallet !== actorLower) {
    throw new Error("Only the counterparty wallet can accept this trade offer.");
  }

  const itemsRes = await client.query<{ card_instance_id: string; side: "OFFERED" | "REQUESTED"; is_active: boolean }>(
    `SELECT card_instance_id, side, is_active FROM sealpack_trade_items WHERE trade_id = $1 ORDER BY card_instance_id ASC FOR UPDATE`,
    [params.tradeId],
  );
  const offeredIds = itemsRes.rows.filter((r) => r.side === "OFFERED").map((r) => r.card_instance_id);
  const requestedIds = itemsRes.rows.filter((r) => r.side === "REQUESTED").map((r) => r.card_instance_id);
  const allSortedIds = itemsRes.rows.map((r) => r.card_instance_id).sort();

  const expMs = trade.expires_at instanceof Date ? trade.expires_at.getTime() : Date.parse(String(trade.expires_at));
  if (Date.now() > expMs) {
    throw new Error(`Trade ${params.tradeId} has expired; cancel to unlock offered cards.`);
  }

  const cardsRes = await client.query<{
    card_instance_id: string;
    collection_id: string;
    funding_source: CardFundingSource;
    ownership_state: OwnershipState;
    mint_status: string;
    current_owner_wallet: string | null;
    legacy_record: PullRecord;
  }>(
    `
    SELECT ci.card_instance_id, ci.collection_id, ci.funding_source, ci.ownership_state, ci.mint_status, ci.current_owner_wallet, sp.record AS legacy_record
    FROM sealpack_card_instances ci
    JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    WHERE ci.card_instance_id = ANY($1::text[])
    ORDER BY ci.card_instance_id ASC
    FOR UPDATE OF ci, sp
    `,
    [allSortedIds],
  );
  const byId = new Map(cardsRes.rows.map((r) => [r.card_instance_id, r]));

  for (const id of offeredIds) {
    const c = byId.get(id);
    if (
      !c ||
      c.ownership_state !== "TRADE_PENDING" ||
      c.mint_status !== "NONE" ||
      c.current_owner_wallet !== trade.proposer_wallet ||
      c.funding_source === "FREE_DAILY" ||
      c.collection_id === "daily_capsule"
    ) {
      throw new Error(`Offered card ${id} failed lock verification for trade settlement.`);
    }
  }
  for (const id of requestedIds) {
    const c = byId.get(id);
    if (
      !c ||
      c.ownership_state !== "OWNED" ||
      c.mint_status !== "NONE" ||
      c.current_owner_wallet !== trade.counterparty_wallet ||
      c.funding_source === "FREE_DAILY" ||
      c.collection_id === "daily_capsule"
    ) {
      throw new Error(`Requested card ${id} is no longer available from counterparty (${c?.ownership_state ?? "missing"}).`);
    }
  }

  const now = new Date().toISOString();
  const tradeReceiptPayload: Record<string, unknown> = {
    schema: "sealpack.trade-receipt.v1",
    tradeId: params.tradeId,
    proposerWallet: trade.proposer_wallet,
    counterpartyWallet: trade.counterparty_wallet,
    offeredCardIds: offeredIds,
    requestedCardIds: requestedIds,
    settledAt: now,
  };
  const receiptContentSha256 = sha256Hex(canonicalJson(tradeReceiptPayload));

  // Deactivate reservations BEFORE transitioning OFFERED cards TRADE_PENDING -> OWNED (trigger invariant)
  await client.query(`UPDATE sealpack_trade_items SET is_active = FALSE WHERE trade_id = $1`, [params.tradeId]);
  await client.query(
    `
    UPDATE sealpack_trades
    SET status = 'ACCEPTED',
        receipt_content_sha256 = $2,
        settled_at = $3::timestamptz,
        updated_at = NOW()
    WHERE trade_id = $1
    `,
    [params.tradeId, receiptContentSha256, now],
  );

  const updatedPulls: PullRecord[] = [];
  for (const item of itemsRes.rows) {
    const row = byId.get(item.card_instance_id)!;
    const isOffered = item.side === "OFFERED";
    const fromWallet = isOffered ? trade.proposer_wallet : trade.counterparty_wallet;
    const toWallet = isOffered ? trade.counterparty_wallet : trade.proposer_wallet;
    const fromState: OwnershipState = isOffered ? "TRADE_PENDING" : "OWNED";

    await client.query(
      `
      UPDATE sealpack_card_instances
      SET ownership_state = 'OWNED',
          current_owner_wallet = $2,
          updated_at = NOW()
      WHERE card_instance_id = $1
      `,
      [item.card_instance_id, toWallet],
    );

    const updatedRec: PullRecord = {
      ...row.legacy_record,
      ownerWallet: toWallet,
      status: "OWNED",
    };
    await client.query(
      `UPDATE sealpack_pulls SET owner_wallet = $2, record = $3::jsonb WHERE pull_id = $1`,
      [item.card_instance_id, toWallet, JSON.stringify(updatedRec)],
    );
    updatedPulls.push(updatedRec);

    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, metadata, created_at
      )
      VALUES ($1, $2, 'TRADE_TRANSFERRED', $3, 'OWNED', $4, $5, $6::jsonb, $7::timestamptz)
      `,
      [
        `evt_trx_${params.tradeId}_${item.card_instance_id}`.slice(0, 120),
        item.card_instance_id,
        fromState,
        fromWallet,
        toWallet,
        JSON.stringify({ tradeId: params.tradeId, side: item.side }),
        now,
      ],
    );

    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'TRADE_RECEIPT', 'STAGED', $3, 'local_staged', $4, $5, $6::jsonb, $7::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_tr_${params.tradeId}_${item.card_instance_id}`.slice(0, 120),
        item.card_instance_id,
        receiptContentSha256,
        params.tradeId,
        netCfg.morse.collections.packPulls,
        JSON.stringify({
          mode: "local_staged",
          collection: netCfg.morse.collections.packPulls,
          entryName: params.tradeId,
          contentSha256: receiptContentSha256,
          sealedAt: now,
        }),
        now,
      ],
    );
  }

  let tradeOutboxJobId = "";
  if (netCfg.morse.anchorFreeTrades) {
    tradeOutboxJobId = `job_waltrade_${params.tradeId}`;
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_TRADE', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        tradeOutboxJobId,
        `walrus_trade:${params.tradeId}`,
        JSON.stringify({
          tradeId: params.tradeId,
          cardInstanceIds: allSortedIds,
          collection: netCfg.morse.collections.packPulls,
          entryName: params.tradeId,
          receiptContentSha256,
          receiptPayload: tradeReceiptPayload,
        }),
      ],
    );
  }

  for (const w of [trade.proposer_wallet, trade.counterparty_wallet]) {
    await recordProgressionEventTx(client, {
      wallet: w,
      eventType: "TRADE_COMPLETED",
      entityType: "trade",
      entityId: params.tradeId,
      xpDelta: 50,
      idempotencyKey: `trade_completed:${params.tradeId}:${w}`,
      payload: { offeredCount: offeredIds.length, requestedCount: requestedIds.length },
      createdAt: now,
    });
    await syncAutoUnlockedCosmeticsTx(client, w);
  }

  return { updatedPulls, tradeOutboxJobId };
}

export async function cancelTradeOfferSql(
  client: PoolClient,
  params: { tradeId: string; actorWallet: string },
): Promise<void> {
  const actorLower = params.actorWallet.trim().toLowerCase();
  const tradeRes = await client.query<{
    trade_id: string;
    proposer_wallet: string;
    counterparty_wallet: string;
    status: TradeStatus;
  }>(`SELECT trade_id, proposer_wallet, counterparty_wallet, status FROM sealpack_trades WHERE trade_id = $1 FOR UPDATE`, [
    params.tradeId,
  ]);
  const trade = tradeRes.rows[0];
  if (!trade) throw new Error(`Trade ${params.tradeId} not found.`);
  if (trade.status !== "OPEN") {
    throw new Error(`Trade ${params.tradeId} cannot be cancelled from status ${trade.status}.`);
  }
  if (actorLower !== trade.proposer_wallet && actorLower !== trade.counterparty_wallet) {
    throw new Error("Only the trade proposer or counterparty can cancel/decline this trade.");
  }

  const offeredRes = await client.query<{ card_instance_id: string }>(
    `SELECT card_instance_id FROM sealpack_trade_items WHERE trade_id = $1 AND side = 'OFFERED' ORDER BY card_instance_id ASC FOR UPDATE`,
    [params.tradeId],
  );
  const offeredIds = offeredRes.rows.map((r) => r.card_instance_id);

  await client.query(`UPDATE sealpack_trade_items SET is_active = FALSE WHERE trade_id = $1`, [params.tradeId]);
  await client.query(`UPDATE sealpack_trades SET status = 'CANCELLED', updated_at = NOW() WHERE trade_id = $1`, [
    params.tradeId,
  ]);

  const now = new Date().toISOString();
  for (const id of offeredIds) {
    await client.query(
      `UPDATE sealpack_card_instances SET ownership_state = 'OWNED', updated_at = NOW() WHERE card_instance_id = $1 AND ownership_state = 'TRADE_PENDING'`,
      [id],
    );
    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, metadata, created_at
      )
      VALUES ($1, $2, 'TRADE_UNLOCKED', 'TRADE_PENDING', 'OWNED', $3, $3, $4::jsonb, $5::timestamptz)
      `,
      [
        `evt_trunl_${params.tradeId}_${id}`.slice(0, 120),
        id,
        trade.proposer_wallet,
        JSON.stringify({ tradeId: params.tradeId, cancelledBy: actorLower }),
        now,
      ],
    );
  }
}

export async function recordWalrusTradeAnchoredSql(
  client: PoolClient,
  params: {
    tradeId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  },
): Promise<void> {
  await client.query(
    `
    UPDATE sealpack_trades
    SET receipt_content_sha256 = $2,
        walrus_blob_id = COALESCE(walrus_blob_id, $3),
        walrus_blob_sha256 = COALESCE(walrus_blob_sha256, $4),
        walrus_url = COALESCE(walrus_url, $5),
        updated_at = NOW()
    WHERE trade_id = $1
    `,
    [
      params.tradeId,
      params.receiptContentSha256,
      params.walrusBlobId,
      params.walrusBlobSha256,
      params.anchor.walrusUrl || null,
    ],
  );

  const proofStatus = params.anchor.mode === "live_walrus_morse" ? "ANCHORED" : "STAGED";
  for (const id of params.cardInstanceIds) {
    await client.query(
      `
      UPDATE sealpack_card_proofs
      SET proof_status = $10,
          receipt_content_sha256 = $2,
          walrus_blob_id = $3,
          walrus_blob_sha256 = $4,
          walrus_url = $5,
          mode = $6,
          entry_name = $7,
          collection_name = $8,
          payload = $9::jsonb,
          updated_at = NOW()
      WHERE card_instance_id = $1
        AND proof_kind = 'TRADE_RECEIPT'
        AND entry_name = $7
        AND (proof_status IN ('STAGED', 'FAILED') OR walrus_blob_id IS NULL)
      `,
      [
        id,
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
  }
}

export async function getTradeDetailSql(pool: Pool, tradeId: string): Promise<TradeOfferDTO | null> {
  const tRes = await pool.query<{
    trade_id: string;
    proposer_wallet: string;
    counterparty_wallet: string;
    status: TradeStatus;
    note: string | null;
    expires_at: Date | string;
    receipt_content_sha256: string | null;
    walrus_blob_id: string | null;
    walrus_blob_sha256: string | null;
    walrus_url: string | null;
    created_at: Date | string;
    settled_at: Date | string | null;
  }>(`SELECT * FROM sealpack_trades WHERE trade_id = $1`, [tradeId]);
  const t = tRes.rows[0];
  if (!t) return null;

  const itemsRes = await pool.query<{
    card_instance_id: string;
    side: "OFFERED" | "REQUESTED";
    is_active: boolean;
    ownership_state: OwnershipState;
    current_owner_wallet: string | null;
    pool_id: string;
    slot_index: number;
    card_definition_id: string;
    machine_id: MachineId;
    name: string;
    set_name: string;
    rarity: RarityTier;
    grade: string;
    fmv_usdc: string;
    edition: string;
    tagline: string;
    artwork_id: string;
    image_url: string | null;
    pool_copies: number;
  }>(
    `
    SELECT ti.card_instance_id, ti.side, ti.is_active, ci.ownership_state, ci.current_owner_wallet,
           ci.pool_id, ci.slot_index, ci.card_definition_id, ci.machine_id,
           cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
    FROM sealpack_trade_items ti
    JOIN sealpack_card_instances ci ON ci.card_instance_id = ti.card_instance_id
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    WHERE ti.trade_id = $1
    ORDER BY ti.side ASC, ci.fmv_usdc DESC
    `,
    [tradeId],
  );

  const mapItem = (r: (typeof itemsRes.rows)[number]): TradeItemDTO => ({
    cardInstanceId: r.card_instance_id,
    side: r.side,
    isActive: r.is_active,
    ownershipState: r.ownership_state,
    currentOwnerWallet: r.current_owner_wallet,
    card: buildCardTemplateFromRow(r),
    slotIndex: Number(r.slot_index),
    poolId: r.pool_id,
  });

  return {
    tradeId: t.trade_id,
    proposerWallet: t.proposer_wallet,
    counterpartyWallet: t.counterparty_wallet,
    status: t.status,
    note: t.note,
    expiresAt: iso(t.expires_at)!,
    receiptContentSha256: t.receipt_content_sha256,
    walrusBlobId: t.walrus_blob_id,
    walrusBlobSha256: t.walrus_blob_sha256,
    walrusUrl: t.walrus_url,
    createdAt: iso(t.created_at)!,
    settledAt: iso(t.settled_at),
    offeredItems: itemsRes.rows.filter((r) => r.side === "OFFERED").map(mapItem),
    requestedItems: itemsRes.rows.filter((r) => r.side === "REQUESTED").map(mapItem),
  };
}

export async function listTradesSql(
  pool: Pool,
  params: { wallet?: string; status?: TradeStatus; limit?: number },
): Promise<TradeOfferDTO[]> {
  const paged = await listTradesPagedSql(pool, {
    wallet: params.wallet,
    status: params.status,
    limit: Math.min(Math.max(1, Number(params.limit) || 30), 100),
    offset: 0,
  });
  return paged.trades;
}

export async function listTradesPagedSql(
  pool: Pool,
  params: { wallet?: string; status?: TradeStatus; limit: number; offset: number },
): Promise<{ trades: TradeOfferDTO[]; total: number }> {
  const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 6)), 100);
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));
  const cleanWallet = params.wallet ? params.wallet.trim().toLowerCase() : null;
  const conditions: string[] = [];
  const args: unknown[] = [];
  if (cleanWallet) {
    args.push(cleanWallet);
    conditions.push(`(proposer_wallet = $${args.length} OR counterparty_wallet = $${args.length})`);
  }
  if (params.status) {
    args.push(params.status);
    conditions.push(`status = $${args.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const pageArgs = [...args, safeLimit, safeOffset];

  const [countRes, rowsRes] = await Promise.all([
    pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sealpack_trades ${where}`, args),
    pool.query<{
      trade_id: string;
      proposer_wallet: string;
      counterparty_wallet: string;
      status: TradeStatus;
      note: string | null;
      expires_at: Date | string;
      receipt_content_sha256: string | null;
      walrus_blob_id: string | null;
      walrus_blob_sha256: string | null;
      walrus_url: string | null;
      created_at: Date | string;
      settled_at: Date | string | null;
    }>(
      `SELECT * FROM sealpack_trades ${where} ORDER BY created_at DESC, trade_id DESC LIMIT $${args.length + 1} OFFSET $${args.length + 2}`,
      pageArgs,
    ),
  ]);
  const total = Number(countRes.rows[0]?.cnt ?? 0);
  if (rowsRes.rows.length === 0) return { trades: [], total };

  const tradeIds = rowsRes.rows.map((t) => t.trade_id);
  const itemsRes = await pool.query<{
    trade_id: string;
    card_instance_id: string;
    side: "OFFERED" | "REQUESTED";
    is_active: boolean;
    ownership_state: OwnershipState;
    current_owner_wallet: string | null;
    pool_id: string;
    slot_index: number;
    card_definition_id: string;
    machine_id: MachineId;
    name: string;
    set_name: string;
    rarity: RarityTier;
    grade: string;
    fmv_usdc: string;
    edition: string;
    tagline: string;
    artwork_id: string;
    image_url: string | null;
    pool_copies: number;
  }>(
    `
    SELECT ti.trade_id, ti.card_instance_id, ti.side, ti.is_active, ci.ownership_state, ci.current_owner_wallet,
           ci.pool_id, ci.slot_index, ci.card_definition_id, ci.machine_id,
           cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
    FROM sealpack_trade_items ti
    JOIN sealpack_card_instances ci ON ci.card_instance_id = ti.card_instance_id
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    WHERE ti.trade_id = ANY($1::text[])
    ORDER BY ti.trade_id ASC, ti.side ASC, ci.fmv_usdc DESC
    `,
    [tradeIds],
  );

  const itemsByTrade = new Map<string, typeof itemsRes.rows>();
  for (const item of itemsRes.rows) {
    let list = itemsByTrade.get(item.trade_id);
    if (!list) {
      list = [];
      itemsByTrade.set(item.trade_id, list);
    }
    list.push(item);
  }

  return {
    total,
    trades: rowsRes.rows.map((t): TradeOfferDTO => {
      const tradeItems = itemsByTrade.get(t.trade_id) || [];
      const mapItem = (r: (typeof itemsRes.rows)[number]): TradeItemDTO => ({
        cardInstanceId: r.card_instance_id,
        side: r.side,
        isActive: r.is_active,
        ownershipState: r.ownership_state,
        currentOwnerWallet: r.current_owner_wallet,
        card: buildCardTemplateFromRow(r),
        slotIndex: Number(r.slot_index),
        poolId: r.pool_id,
      });
      return {
        tradeId: t.trade_id,
        proposerWallet: t.proposer_wallet,
        counterpartyWallet: t.counterparty_wallet,
        status: t.status,
        note: t.note,
        expiresAt: iso(t.expires_at)!,
        receiptContentSha256: t.receipt_content_sha256,
        walrusBlobId: t.walrus_blob_id,
        walrusBlobSha256: t.walrus_blob_sha256,
        walrusUrl: t.walrus_url,
        createdAt: iso(t.created_at)!,
        settledAt: iso(t.settled_at),
        offeredItems: tradeItems.filter((r) => r.side === "OFFERED").map(mapItem),
        requestedItems: tradeItems.filter((r) => r.side === "REQUESTED").map(mapItem),
      };
    }),
  };
}

// ============================================================================
// 3. UNIFIED ACTIVITY FEED PROJECTION (Event-Ledger Read Projection)
// ============================================================================

export async function getUnifiedActivityFeedSql(
  pool: Pool,
  params: { category?: ActivityCategory; limit?: number },
): Promise<ActivityEventDTO[]> {
  const res = await getUnifiedActivityFeedPagedSql(pool, {
    category: params.category,
    limit: Math.min(Math.max(1, Number(params.limit) || 40), 100),
    offset: 0,
  });
  return res.events;
}

export async function getUnifiedActivityFeedPagedSql(
  pool: Pool,
  params: { category?: ActivityCategory; limit: number; offset: number },
): Promise<{ events: ActivityEventDTO[]; total: number }> {
  const category: ActivityCategory = params.category || "all";
  const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 20)), 100);
  const safeOffset = Math.min(Math.max(0, Math.floor(params.offset || 0)), 2000);
  const branchLimit = safeOffset + safeLimit;

  const [countRes, res] = await Promise.all([
    pool.query<{ total: number }>(
      `
      SELECT (
        CASE WHEN ($1 = 'all' OR $1 = 'pulls') THEN (
          SELECT COUNT(*)::int FROM sealpack_card_instances ci
          WHERE ci.origin_type IN ('PACK_PULL', 'VAULT_GRAIL')
        ) ELSE 0 END
        +
        CASE WHEN ($1 = 'all' OR $1 = 'battles') THEN (
          SELECT COUNT(*)::int FROM sealpack_battles b
          WHERE b.status = 'SETTLED' AND b.winner_wallet IS NOT NULL
        ) ELSE 0 END
        +
        CASE WHEN ($1 = 'all' OR $1 = 'gifts') THEN (
          SELECT COUNT(*)::int FROM sealpack_gifts
        ) ELSE 0 END
        +
        CASE WHEN ($1 = 'all' OR $1 = 'trades') THEN (
          SELECT COUNT(*)::int FROM sealpack_trades t
          WHERE t.status = 'ACCEPTED'
        ) ELSE 0 END
        +
        CASE WHEN ($1 = 'all' OR $1 = 'duels') THEN (
          SELECT COUNT(*)::int FROM sealpack_duels d
          WHERE d.mode IN ('RANKED_PVP', 'RANKED_BOT')
        ) ELSE 0 END
      )::int AS total
      `,
      [category],
    ),
    pool.query<{
      activity_id: string;
      kind: ActivityEventDTO["kind"];
      category: ActivityEventDTO["category"];
      actor_wallet: string;
      counterparty_wallet: string | null;
      title: string;
      subtitle: string;
      amount_usdc: string | null;
      primary_card_instance_id: string | null;
      reference_id: string;
      walrus_blob_id: string | null;
      created_at: Date | string;
    }>(
      `
      SELECT * FROM (
        SELECT * FROM (
          SELECT
            'act_pull_' || ci.card_instance_id AS activity_id,
            CASE WHEN ci.origin_type = 'VAULT_GRAIL' THEN 'VAULT_GRAIL' ELSE 'PACK_PULL' END AS kind,
            'pulls' AS category,
            ci.initial_owner_wallet AS actor_wallet,
            NULL::text AS counterparty_wallet,
            cc.name AS title,
            UPPER(ci.machine_id) || ' · ' || UPPER(ci.rarity) || ' · Slot #' || (ci.slot_index + 1)::text AS subtitle,
            ci.fmv_usdc::text AS amount_usdc,
            ci.card_instance_id AS primary_card_instance_id,
            ci.card_instance_id AS reference_id,
            ci.walrus_blob_id,
            ci.revealed_at AS created_at
          FROM sealpack_card_instances ci
          JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
          WHERE ($1 = 'all' OR $1 = 'pulls')
            AND ci.origin_type IN ('PACK_PULL', 'VAULT_GRAIL')
          ORDER BY ci.revealed_at DESC, ci.card_instance_id DESC
          LIMIT $2
        ) p_branch

        UNION ALL

        SELECT * FROM (
          SELECT
            'act_bat_' || b.battle_id AS activity_id,
            'BATTLE_SETTLED' AS kind,
            'battles' AS category,
            b.winner_wallet AS actor_wallet,
            b.creator_wallet AS counterparty_wallet,
            UPPER(b.machine_id) || ' ' || b.mode || ' Battle Won' AS title,
            b.win_rule || ' · ' || b.packs_per_player::text || 'x pack · ' || b.max_players::text || ' seats' AS subtitle,
            b.total_pot_fmv_usdc::text AS amount_usdc,
            (SELECT br.card_instance_id FROM sealpack_battle_rounds br WHERE br.battle_id = b.battle_id ORDER BY br.card_fmv_usdc DESC LIMIT 1) AS primary_card_instance_id,
            b.battle_id AS reference_id,
            b.walrus_blob_id,
            COALESCE(b.settled_at, b.created_at) AS created_at
          FROM sealpack_battles b
          WHERE ($1 = 'all' OR $1 = 'battles')
            AND b.status = 'SETTLED' AND b.winner_wallet IS NOT NULL
          ORDER BY COALESCE(b.settled_at, b.created_at) DESC, b.battle_id DESC
          LIMIT $2
        ) b_branch

        UNION ALL

        SELECT * FROM (
          SELECT
            'act_gift_' || g.gift_id AS activity_id,
            CASE WHEN g.status = 'OPENED' THEN 'GIFT_OPENED' ELSE 'GIFT_SENT' END AS kind,
            'gifts' AS category,
            CASE WHEN g.status = 'OPENED' THEN g.recipient_wallet ELSE g.sender_wallet END AS actor_wallet,
            CASE WHEN g.status = 'OPENED' THEN g.sender_wallet ELSE g.recipient_wallet END AS counterparty_wallet,
            UPPER(g.machine_id) || ' ' || g.quantity::text || 'x Gift Pack (' || g.status || ')' AS title,
            'Arc USDC Sealed Gift' AS subtitle,
            g.total_cost_usdc::text AS amount_usdc,
            CASE WHEN jsonb_array_length(g.revealed_card_instance_ids) > 0 THEN g.revealed_card_instance_ids->>0 ELSE NULL END AS primary_card_instance_id,
            g.gift_id AS reference_id,
            g.walrus_blob_id,
            COALESCE(g.opened_at, g.created_at) AS created_at
          FROM sealpack_gifts g
          WHERE ($1 = 'all' OR $1 = 'gifts')
          ORDER BY COALESCE(g.opened_at, g.created_at) DESC, g.gift_id DESC
          LIMIT $2
        ) g_branch

        UNION ALL

        SELECT * FROM (
          SELECT
            'act_trade_' || t.trade_id AS activity_id,
            'TRADE_SETTLED' AS kind,
            'trades' AS category,
            t.proposer_wallet AS actor_wallet,
            t.counterparty_wallet AS counterparty_wallet,
            'Atomic P2P Card Swap Settled' AS title,
            (SELECT COUNT(*)::text FROM sealpack_trade_items ti WHERE ti.trade_id = t.trade_id AND ti.side = 'OFFERED')
              || ' offered ↔ '
              || (SELECT COUNT(*)::text FROM sealpack_trade_items ti WHERE ti.trade_id = t.trade_id AND ti.side = 'REQUESTED')
              || ' requested' AS subtitle,
            NULL::text AS amount_usdc,
            (SELECT ti.card_instance_id FROM sealpack_trade_items ti WHERE ti.trade_id = t.trade_id ORDER BY ti.side ASC, ti.card_instance_id ASC LIMIT 1) AS primary_card_instance_id,
            t.trade_id AS reference_id,
            t.walrus_blob_id,
            COALESCE(t.settled_at, t.created_at) AS created_at
          FROM sealpack_trades t
          WHERE ($1 = 'all' OR $1 = 'trades')
            AND t.status = 'ACCEPTED'
          ORDER BY COALESCE(t.settled_at, t.created_at) DESC, t.trade_id DESC
          LIMIT $2
        ) t_branch

        UNION ALL

        SELECT * FROM (
          SELECT
            'act_duel_' || d.duel_id AS activity_id,
            'DUEL_SETTLED' AS kind,
            'duels' AS category,
            d.challenger_wallet AS actor_wallet,
            d.defender_wallet AS counterparty_wallet,
            CASE
              WHEN d.outcome = 'CHALLENGER_WIN' THEN 'Won 3-Slab Deck Duel (' || d.challenger_lane_wins::text || '–' || d.defender_lane_wins::text || ')'
              WHEN d.outcome = 'DEFENDER_WIN' THEN 'Lost 3-Slab Deck Duel (' || d.challenger_lane_wins::text || '–' || d.defender_lane_wins::text || ')'
              ELSE 'Drew 3-Slab Deck Duel (' || d.challenger_lane_wins::text || '–' || d.defender_lane_wins::text || ')'
            END AS title,
            CASE WHEN d.defender_is_bot THEN 'Ranked vs House Bot' ELSE 'Ranked PvP' END
              || ' • Rating '
              || CASE WHEN d.rating_delta > 0 THEN '+' || d.rating_delta::text ELSE d.rating_delta::text END
              || ' • ' || d.rules_version AS subtitle,
            NULL::text AS amount_usdc,
            NULL::text AS primary_card_instance_id,
            d.duel_id AS reference_id,
            NULL::text AS walrus_blob_id,
            d.created_at AS created_at
          FROM sealpack_duels d
          WHERE ($1 = 'all' OR $1 = 'duels')
            AND d.mode IN ('RANKED_PVP', 'RANKED_BOT')
          ORDER BY d.created_at DESC, d.duel_id DESC
          LIMIT $2
        ) d_branch
      ) feed
      ORDER BY created_at DESC, activity_id DESC
      LIMIT $3 OFFSET $4
      `,
      [category, branchLimit, safeLimit, safeOffset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.total ?? 0),
    events: res.rows.map((r) => ({
      activityId: r.activity_id,
      kind: r.kind,
      category: r.category,
      actorWallet: r.actor_wallet,
      counterpartyWallet: r.counterparty_wallet,
      title: r.title,
      subtitle: r.subtitle,
      amountUsdc: r.amount_usdc !== null ? Number(r.amount_usdc) : null,
      primaryCardInstanceId: r.primary_card_instance_id,
      referenceId: r.reference_id,
      walrusBlobId: r.walrus_blob_id,
      createdAt: iso(r.created_at)!,
    })),
  };
}

