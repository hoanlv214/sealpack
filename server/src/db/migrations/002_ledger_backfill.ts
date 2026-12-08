import { createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { getAllCollectionCardSeeds, type RarityTier } from "../../catalog/cards.js";
import { CONFIG } from "../../config.js";
import { P0_COSMETICS_SEED, computeCollectionScoreV1, computeLevelV1 } from "../../services/progression.js";
import { canonicalJson, sha256Hex } from "../../services/poolEngine.js";
import type { PullRecord } from "../../services/store.js";

export interface BackfillRowMapping {
  rowIndex: number;
  pullId: string;
  originType: "PACK_PULL" | "VAULT_GRAIL";
  machineId: string;
  poolId: string;
  collectionId: "spark" | "nova" | "sovereign" | "grail_vault";
  cardDefinitionId: string;
  rarity: RarityTier;
  batchNumber: number;
  slotIndex: number;
  ownershipState: "OWNED" | "BOUGHT_BACK";
  initialOwnerWallet: string;
  currentOwnerWallet: string | null;
  receiptContentSha256: string;
  walrusMode: string;
  walrusBlobId: string | null;
  needsWalrusOutbox: boolean;
  arcTxHash: string;
  payoutId: string | null;
  buybackTxHash: string | null;
  buybackValueUsdc: number;
  revealedAt: string;
  boughtBackAt: string | null;
  anomalies: string[];
}

export interface BackfillDryRunReport {
  totalPulls: number;
  ownedCount: number;
  boughtBackCount: number;
  vaultGrailCount: number;
  stagedWalrusCount: number;
  distinctPayouts: number;
  distinctOwners: number;
  duplicatePoolSlotPairs: number;
  unmappedCardIds: string[];
  validationErrors: string[];
  mappings: BackfillRowMapping[];
}

function deterministicPayoutIdFromTx(buybackTxHash: string): string {
  const digest = createHash("sha256").update(`backfill-payout:${buybackTxHash.toLowerCase()}`).digest("hex").slice(0, 16);
  return `payout_bf_${digest}`;
}

export function deriveCollectionId(machineId: string, poolId: string): "spark" | "nova" | "sovereign" | "grail_vault" {
  if (poolId.startsWith("vault_")) return "grail_vault";
  if (machineId === "spark" || machineId === "nova" || machineId === "sovereign") {
    return machineId;
  }
  throw new Error(`Unknown collection mapping for machineId=${machineId}, poolId=${poolId}`);
}

export async function analyzeBackfillDryRun(client: PoolClient): Promise<BackfillDryRunReport> {
  const validCards = new Map(getAllCollectionCardSeeds().map((c) => [c.cardDefinitionId, c]));
  const res = await client.query<{
    pull_id: string;
    machine_id: string;
    pool_id: string;
    batch_number: number;
    slot_index: number;
    card_id: string;
    card_rarity: RarityTier;
    owner_wallet: string;
    status: "OWNED" | "BOUGHT_BACK";
    buyback_value_usdc: string;
    arc_tx_hash: string;
    record: PullRecord;
    created_at: Date | string;
    bought_back_at: Date | string | null;
  }>(
    `
    SELECT
      pull_id, machine_id, pool_id, batch_number, slot_index,
      card_id, card_rarity, owner_wallet, status,
      buyback_value_usdc::text, arc_tx_hash, record, created_at, bought_back_at
    FROM sealpack_pulls
    ORDER BY created_at ASC, pull_id ASC
    `,
  );

  const mappings: BackfillRowMapping[] = [];
  const seenPoolSlots = new Set<string>();
  const payoutSet = new Set<string>();
  const ownerSet = new Set<string>();
  const unmappedCardSet = new Set<string>();
  const validationErrors: string[] = [];
  let duplicatePoolSlotPairs = 0;
  let ownedCount = 0;
  let boughtBackCount = 0;
  let vaultGrailCount = 0;
  let stagedWalrusCount = 0;

  res.rows.forEach((row, idx) => {
    const anomalies: string[] = [];
    const rec = row.record;
    const isVault = row.pool_id.startsWith("vault_") || row.pull_id.startsWith("vaultpull_");
    const originType: "PACK_PULL" | "VAULT_GRAIL" = isVault ? "VAULT_GRAIL" : "PACK_PULL";
    if (isVault) vaultGrailCount += 1;

    const collectionId = deriveCollectionId(row.machine_id, row.pool_id);
    const catalogCard = validCards.get(row.card_id);
    if (!catalogCard) {
      unmappedCardSet.add(row.card_id);
      validationErrors.push(`Unmapped card_id=${row.card_id} on pull=${row.pull_id}`);
      anomalies.push("UNMAPPED_CARD");
    } else if (isVault) {
      anomalies.push("VAULT_GRAIL_COLLECTION");
    }

    const poolSlotKey = `${originType}:${row.pool_id}:${row.slot_index}`;
    if (seenPoolSlots.has(poolSlotKey)) {
      duplicatePoolSlotPairs += 1;
      validationErrors.push(`Duplicate (origin_type, pool_id, slot_index) key ${poolSlotKey} on ${row.pull_id}`);
      anomalies.push("DUPLICATE_SLOT");
    }
    seenPoolSlots.add(poolSlotKey);

    const initialOwnerWallet = (rec.payerWallet && row.status === "BOUGHT_BACK"
      ? (rec.ownerWallet || row.owner_wallet)
      : (rec.ownerWallet || row.owner_wallet)
    ).toLowerCase();
    ownerSet.add(initialOwnerWallet);

    const currentOwnerWallet = row.status === "OWNED" ? initialOwnerWallet : null;
    if (row.status === "OWNED") {
      ownedCount += 1;
    } else {
      boughtBackCount += 1;
    }

    if (rec.ownerWallet && rec.ownerWallet !== rec.ownerWallet.toLowerCase()) {
      anomalies.push("EIP55_WALLET_NORMALIZED");
    }

    const revealAnchor = rec.walrusPullProof;
    const receiptContentSha256 =
      revealAnchor?.contentSha256 ||
      sha256Hex(
        canonicalJson({
          pullId: row.pull_id,
          poolId: row.pool_id,
          slotIndex: row.slot_index,
          cardId: row.card_id,
          arcTxHash: row.arc_tx_hash,
        }),
      );
    const walrusMode = revealAnchor?.mode || "local_staged";
    const walrusBlobId = revealAnchor?.blobId || null;
    const needsWalrusOutbox = walrusMode !== "live_walrus_morse" || !walrusBlobId;
    if (needsWalrusOutbox) {
      stagedWalrusCount += 1;
      anomalies.push("STAGED_WALRUS_PROOF_NEEDS_OUTBOX");
    }

    const buybackTxHash = rec.arcBuyback?.txHash ? rec.arcBuyback.txHash.toLowerCase() : null;
    const payoutId = row.status === "BOUGHT_BACK" && buybackTxHash ? deterministicPayoutIdFromTx(buybackTxHash) : null;
    if (row.status === "BOUGHT_BACK") {
      if (!buybackTxHash) {
        validationErrors.push(`BOUGHT_BACK pull ${row.pull_id} missing arcBuyback.txHash`);
        anomalies.push("MISSING_BUYBACK_TX");
      } else {
        payoutSet.add(payoutId!);
      }
    }

    const revealedAt = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
    const boughtBackAt =
      row.bought_back_at instanceof Date
        ? row.bought_back_at.toISOString()
        : row.bought_back_at
          ? String(row.bought_back_at)
          : null;

    mappings.push({
      rowIndex: idx + 1,
      pullId: row.pull_id,
      originType,
      machineId: row.machine_id,
      poolId: row.pool_id,
      collectionId,
      cardDefinitionId: row.card_id,
      rarity: row.card_rarity,
      batchNumber: row.batch_number,
      slotIndex: row.slot_index,
      ownershipState: row.status,
      initialOwnerWallet,
      currentOwnerWallet,
      receiptContentSha256,
      walrusMode,
      walrusBlobId,
      needsWalrusOutbox,
      arcTxHash: row.arc_tx_hash.toLowerCase(),
      payoutId,
      buybackTxHash,
      buybackValueUsdc: Number(row.buyback_value_usdc),
      revealedAt,
      boughtBackAt,
      anomalies,
    });
  });

  return {
    totalPulls: res.rows.length,
    ownedCount,
    boughtBackCount,
    vaultGrailCount,
    stagedWalrusCount,
    distinctPayouts: payoutSet.size,
    distinctOwners: ownerSet.size,
    duplicatePoolSlotPairs,
    unmappedCardIds: Array.from(unmappedCardSet),
    validationErrors,
    mappings,
  };
}

export async function applyP0Backfill(
  client: PoolClient,
  treasuryAddress: string,
): Promise<BackfillDryRunReport> {
  const report = await analyzeBackfillDryRun(client);
  if (report.validationErrors.length > 0) {
    throw new Error(`Backfill validation aborted (${report.validationErrors.length} errors): ${report.validationErrors.join("; ")}`);
  }

  // Pull raw JSON records again by pull_id for proof insertion + check already-persisted payouts by tx_hash
  const [rawRes, existingPayoutsRes] = await Promise.all([
    client.query<{ pull_id: string; record: PullRecord }>(`SELECT pull_id, record FROM sealpack_pulls`),
    client.query<{ payout_id: string; tx_hash: string | null }>(`SELECT payout_id, tx_hash FROM sealpack_payouts WHERE tx_hash IS NOT NULL`),
  ]);
  const rawMap = new Map(rawRes.rows.map((r) => [r.pull_id, r.record]));
  const existingPayoutByTx = new Map(
    existingPayoutsRes.rows
      .filter((r): r is { payout_id: string; tx_hash: string } => Boolean(r.tx_hash))
      .map((r) => [r.tx_hash.toLowerCase(), r.payout_id]),
  );

  const cleanTreasury = (treasuryAddress || "0x0000000000000000000000000000000000000000").toLowerCase();

  // Group BOUGHT_BACK records by payout_id (reusing any live payout_id that already settled that tx_hash)
  const payoutGroups = new Map<
    string,
    {
      payoutId: string;
      txHash: string;
      recipientWallet: string;
      totalAmountUsdc: number;
      blockNumber: number | null;
      explorerUrl: string | null;
      boughtBackAt: string;
      items: BackfillRowMapping[];
    }
  >();

  for (const row of report.mappings) {
    if (row.ownershipState === "BOUGHT_BACK" && row.payoutId && row.buybackTxHash) {
      const resolvedPayoutId = existingPayoutByTx.get(row.buybackTxHash.toLowerCase()) || row.payoutId;
      row.payoutId = resolvedPayoutId;
      const rec = rawMap.get(row.pullId)!;
      const grp = payoutGroups.get(resolvedPayoutId);
      if (grp) {
        grp.items.push(row);
      } else {
        payoutGroups.set(resolvedPayoutId, {
          payoutId: resolvedPayoutId,
          txHash: row.buybackTxHash,
          recipientWallet: row.initialOwnerWallet,
          totalAmountUsdc: rec.arcBuyback?.amountUsdc ?? row.buybackValueUsdc,
          blockNumber: rec.arcBuyback?.blockNumber ?? null,
          explorerUrl: rec.arcBuyback?.explorerUrl ?? `${CONFIG.arcExplorerUrl}/tx/${row.buybackTxHash}`,
          boughtBackAt: row.boughtBackAt || row.revealedAt,
          items: [row],
        });
      }
    }
  }

  // 1. Insert backfilled confirmed payouts (zero external Arc calls)
  for (const grp of payoutGroups.values()) {
    const sumItems = Math.round(grp.items.reduce((s, it) => s + it.buybackValueUsdc, 0) * 1_000_000) / 1_000_000;
    const finalTotal = grp.totalAmountUsdc > 0 ? grp.totalAmountUsdc : sumItems;
    const valueAtomic = BigInt(Math.round(finalTotal * 1_000_000)).toString();
    await client.query(
      `
      INSERT INTO sealpack_payouts (
        payout_id, idempotency_key, recipient_wallet, total_amount_usdc, value_atomic,
        chain_id, from_address, to_address, nonce, tx_hash, block_number, explorer_url,
        status, created_at, broadcast_at, confirmed_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, NULL, $9, $10, $11,
        'CONFIRMED', $12::timestamptz, $12::timestamptz, $12::timestamptz, NOW()
      )
      ON CONFLICT DO NOTHING
      `,
      [
        grp.payoutId,
        `backfill:${grp.txHash}`,
        grp.recipientWallet,
        finalTotal,
        valueAtomic,
        CONFIG.arcChainId,
        cleanTreasury,
        grp.recipientWallet,
        grp.txHash,
        grp.blockNumber,
        grp.explorerUrl,
        grp.boughtBackAt,
      ],
    );
  }

  // 2. Insert canonical card instances, payout items, ownership events, proofs, outbox jobs
  const poolRowsRes = await client.query<{ pool_id: string; merkle_root: string }>(
    `SELECT pool_id, merkle_root FROM sealpack_pools`,
  );
  const poolMerkleMap = new Map<string, string>(poolRowsRes.rows.map((r) => [r.pool_id, r.merkle_root]));
  const revealTxGroups = new Map<string, { wallet: string; revealedAt: string; pulls: BackfillRowMapping[] }>();

  for (const row of report.mappings) {
    const rec = rawMap.get(row.pullId)!;
    await client.query(
      `
      INSERT INTO sealpack_card_instances (
        card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
        machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
        fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
        initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
        arc_reveal_tx_hash, slot_commitment, entropy_digest, salt,
        receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
        revealed_at, bought_back_at, updated_at
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8, $9, 1, $10,
        $11, $12, $13, $14::timestamptz,
        $15, $16, $17, 'NONE',
        $18, $19, $20, $21,
        $22, $23, NULL,
        $24::timestamptz, $25::timestamptz, NOW()
      )
      ON CONFLICT (card_instance_id) DO NOTHING
      `,
      [
        row.pullId,
        row.pullId,
        row.originType,
        row.collectionId,
        row.cardDefinitionId,
        row.machineId,
        row.poolId,
        row.batchNumber,
        row.slotIndex,
        row.rarity,
        rec.card.fmvUsdc,
        rec.buybackRate,
        row.buybackValueUsdc,
        rec.buybackExpiresAt,
        row.initialOwnerWallet,
        row.currentOwnerWallet,
        row.ownershipState,
        row.arcTxHash,
        rec.slotCommitment,
        rec.entropyDigest,
        rec.salt,
        row.receiptContentSha256,
        row.walrusBlobId,
        row.revealedAt,
        row.boughtBackAt,
      ],
    );

    if (row.payoutId) {
      await client.query(
        `
        INSERT INTO sealpack_payout_items (payout_id, card_instance_id, buyback_value_usdc, is_active)
        VALUES ($1, $2, $3, TRUE)
        ON CONFLICT (payout_id, card_instance_id) DO NOTHING
        `,
        [row.payoutId, row.pullId, row.buybackValueUsdc],
      );
    }

    // Append-only ownership event: REVEALED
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
        `evt_rev_${row.pullId}`,
        row.pullId,
        row.initialOwnerWallet,
        row.arcTxHash,
        JSON.stringify({ originType: row.originType, poolId: row.poolId, slotIndex: row.slotIndex, backfilled: true }),
        row.revealedAt,
      ],
    );

    if (row.ownershipState === "BOUGHT_BACK" && row.payoutId && row.buybackTxHash) {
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
          `evt_bb_${row.pullId}`,
          row.pullId,
          row.initialOwnerWallet,
          row.payoutId,
          row.buybackTxHash,
          JSON.stringify({ buybackValueUsdc: row.buybackValueUsdc, backfilled: true }),
          row.boughtBackAt || row.revealedAt,
        ],
      );
    }

    // Card Proofs (POOL_SEAL, REVEAL_RECEIPT, BUYBACK_RECEIPT)
    if (rec.walrusPoolSeal) {
      await client.query(
        `
        INSERT INTO sealpack_card_proofs (
          proof_id, card_instance_id, proof_kind, proof_status,
          receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
          walrus_url, mode, entry_name, collection_name, payload, created_at
        )
        VALUES ($1, $2, 'POOL_SEAL', $3, $4, $5, NULL, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
        ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
        `,
        [
          `proof_pool_${row.pullId}`,
          row.pullId,
          rec.walrusPoolSeal.mode === "live_walrus_morse" && rec.walrusPoolSeal.blobId ? "ANCHORED" : "STAGED",
          rec.walrusPoolSeal.contentSha256,
          rec.walrusPoolSeal.blobId || null,
          rec.walrusPoolSeal.walrusUrl || null,
          rec.walrusPoolSeal.mode,
          rec.walrusPoolSeal.entryName,
          rec.walrusPoolSeal.collection,
          JSON.stringify(rec.walrusPoolSeal),
          rec.walrusPoolSeal.sealedAt || row.revealedAt,
        ],
      );
    }

    const revProofStatus = row.needsWalrusOutbox ? "STAGED" : "ANCHORED";
    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
        walrus_url, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'REVEAL_RECEIPT', $3, $4, $5, NULL, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_rev_${row.pullId}`,
        row.pullId,
        revProofStatus,
        row.receiptContentSha256,
        row.walrusBlobId,
        rec.walrusPullProof?.walrusUrl || null,
        row.walrusMode,
        rec.walrusPullProof?.entryName || row.pullId,
        rec.walrusPullProof?.collection || CONFIG.morseCollections.packPulls,
        JSON.stringify(rec.walrusPullProof || { pullId: row.pullId, contentSha256: row.receiptContentSha256 }),
        row.revealedAt,
      ],
    );

    if (row.needsWalrusOutbox) {
      const stagedPayload = {
        schema: "sealpack.pull-receipt.v1",
        pullId: rec.pullId,
        machineId: rec.machineId,
        poolId: rec.poolId,
        batchNumber: rec.batchNumber,
        poolMerkleRoot: poolMerkleMap.get(rec.poolId) ?? null,
        poolWalrusBlobId: rec.walrusPoolSeal?.blobId || null,
        slotIndex: rec.slotIndex,
        slotCommitment: rec.slotCommitment,
        salt: rec.salt,
        card: rec.card,
        entropyDigest: rec.entropyDigest,
        payerWallet: rec.payerWallet,
        arcTxHash: rec.arcPayment.txHash,
        arcBlockHash: rec.arcPayment.blockHash,
        arcBlockNumber: rec.arcPayment.blockNumber,
        packPriceUsdc: rec.packPriceUsdc,
        buybackValueUsdc: rec.buybackValueUsdc,
        revealedAt: rec.createdAt,
      };
      const recomputedSha = sha256Hex(canonicalJson(stagedPayload));
      if (recomputedSha !== row.receiptContentSha256) {
        await client.query(
          `UPDATE sealpack_card_proofs SET proof_status = 'FAILED', updated_at = NOW() WHERE proof_id = $1`,
          [`proof_rev_${row.pullId}`],
        );
      } else {
        await client.query(
          `
          INSERT INTO sealpack_outbox_jobs (
            job_id, job_type, idempotency_key, status, payload, created_at
          )
          VALUES ($1, 'ANCHOR_WALRUS_REVEAL', $2, 'PENDING', $3::jsonb, NOW())
          ON CONFLICT (idempotency_key) DO NOTHING
          `,
          [
            `job_walrev_${row.pullId}`,
            `walrus_reveal:${row.pullId}`,
            JSON.stringify({
              cardInstanceIds: [row.pullId],
              collection: rec.walrusPullProof?.collection || CONFIG.morseCollections.packPulls,
              entryName: rec.walrusPullProof?.entryName || row.pullId,
              receiptContentSha256: row.receiptContentSha256,
              receiptPayload: stagedPayload,
            }),
          ],
        );
      }
    }

    if (rec.walrusBuybackProof) {
      await client.query(
        `
        INSERT INTO sealpack_card_proofs (
          proof_id, card_instance_id, proof_kind, proof_status,
          receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
          walrus_url, mode, entry_name, collection_name, payload, created_at
        )
        VALUES ($1, $2, 'BUYBACK_RECEIPT', $3, $4, $5, NULL, $6, $7, $8, $9, $10::jsonb, $11::timestamptz)
        ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
        `,
        [
          `proof_bb_${row.pullId}`,
          row.pullId,
          rec.walrusBuybackProof.mode === "live_walrus_morse" && rec.walrusBuybackProof.blobId ? "ANCHORED" : "STAGED",
          rec.walrusBuybackProof.contentSha256,
          rec.walrusBuybackProof.blobId || null,
          rec.walrusBuybackProof.walrusUrl || null,
          rec.walrusBuybackProof.mode,
          rec.walrusBuybackProof.entryName,
          rec.walrusBuybackProof.collection,
          JSON.stringify(rec.walrusBuybackProof),
          row.boughtBackAt || row.revealedAt,
        ],
      );
    }

    // Track progression group by reveal tx
    const txGroup = revealTxGroups.get(row.arcTxHash);
    if (txGroup) {
      txGroup.pulls.push(row);
    } else {
      revealTxGroups.set(row.arcTxHash, {
        wallet: row.initialOwnerWallet,
        revealedAt: row.revealedAt,
        pulls: [row],
      });
    }
  }

  // 3. Backfill historical progression events (idempotent) + XP & cosmetic unlocks
  const touchedWallets = new Set<string>();
  for (const [txHash, grp] of revealTxGroups.entries()) {
    touchedWallets.add(grp.wallet);
    for (const row of grp.pulls) {
      await client.query(
        `
        INSERT INTO sealpack_progression_events (
          event_id, wallet, event_type, entity_type, entity_id, xp_delta, idempotency_key, payload, created_at
        )
        VALUES ($1, $2, 'PACK_OPENED', 'card_instance', $3, 25, $4, $5::jsonb, $6::timestamptz)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          `pevt_pack_${row.pullId}`,
          grp.wallet,
          row.pullId,
          `pack_opened:${row.pullId}`,
          JSON.stringify({ arcTxHash: txHash, collectionId: row.collectionId, backfilled: true }),
          row.revealedAt,
        ],
      );
    }
    if (grp.pulls.length > 1) {
      await client.query(
        `
        INSERT INTO sealpack_progression_events (
          event_id, wallet, event_type, entity_type, entity_id, xp_delta, idempotency_key, payload, created_at
        )
        VALUES ($1, $2, 'COMBO_OPENED', 'arc_tx', $3, 30, $4, $5::jsonb, $6::timestamptz)
        ON CONFLICT (idempotency_key) DO NOTHING
        `,
        [
          `pevt_combo_${txHash.slice(2, 18)}`,
          grp.wallet,
          txHash,
          `combo_opened:${txHash}`,
          JSON.stringify({ quantity: grp.pulls.length, backfilled: true }),
          grp.revealedAt,
        ],
      );
    }
  }

  // Recompute XP and cosmetic unlocks deterministically for every wallet present
  for (const wallet of touchedWallets) {
    const xpRes = await client.query<{ total_xp: number }>(
      `SELECT COALESCE(SUM(xp_delta), 0)::int AS total_xp FROM sealpack_progression_events WHERE wallet = $1`,
      [wallet],
    );
    const totalXp = xpRes.rows[0]?.total_xp ?? 0;
    const lvl = computeLevelV1(totalXp).level;
    await client.query(
      `
      INSERT INTO sealpack_player_xp (wallet, total_xp, level, updated_at)
      VALUES ($1, $2, $3, NOW())
      ON CONFLICT (wallet) DO UPDATE SET
        total_xp = EXCLUDED.total_xp,
        level = EXCLUDED.level,
        updated_at = NOW()
      `,
      [wallet, totalXp, lvl],
    );

    const cardRows = await client.query<{
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: "OWNED" | "BUYBACK_PENDING" | "BOUGHT_BACK" | "WITHDRAW_PENDING" | "WITHDRAWN";
    }>(
      `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
      [wallet],
    );
    const score = computeCollectionScoreV1(
      cardRows.rows.map((r) => ({
        collectionId: r.collection_id,
        cardDefinitionId: r.card_definition_id,
        rarity: r.rarity,
        ownershipState: r.ownership_state,
      })),
    ).totalScore;

    for (const cos of P0_COSMETICS_SEED) {
      const unlocked =
        cos.unlockRuleType === "DEFAULT" ||
        (cos.unlockRuleType === "LEVEL" && lvl >= cos.unlockThreshold) ||
        (cos.unlockRuleType === "COLLECTION_SCORE" && score >= cos.unlockThreshold);
      if (unlocked) {
        const defaultEquip = cos.cosmeticId === "frame_default" || cos.cosmeticId === "badge_genesis_collector";
        await client.query(
          `
          INSERT INTO sealpack_player_cosmetics (wallet, cosmetic_id, equipped)
          VALUES ($1, $2, $3)
          ON CONFLICT (wallet, cosmetic_id) DO NOTHING
          `,
          [wallet, cos.cosmeticId, defaultEquip],
        );
      }
    }
  }

  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('002_backfill', 'p0_backfill_68_historical_pulls')
    ON CONFLICT (version) DO NOTHING
    `,
  );

  return report;
}
