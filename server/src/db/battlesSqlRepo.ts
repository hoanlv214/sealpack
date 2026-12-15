import { randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { type CardTemplate, type MachineConfig, type MachineId, type RarityTier } from "../catalog/cards.js";
import { getRegisteredMachine } from "../catalog/registry.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { computeDuelTier, STARTING_RATING } from "../services/deckDuelEngine.js";
import { computeCollectionScoreV1 } from "../services/progression.js";
import { canonicalJson, roundUsdc, selectVerifiableSlot, sha256Hex, type MachinePool } from "../services/poolEngine.js";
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
import { consumeArcTxHashTx, HOUSE_BOT_WALLET, iso } from "./sqlHelpers.js";
export { HOUSE_BOT_WALLET };
import { buildPaginationMeta, parsePaginationParams } from "./pagination.js";
import type {
  BattleCountsDTO,
  BattleDetailDTO,
  BattleFundingMode,
  BattleMode,
  BattleParticipantDTO,
  BattleRoundPullDTO,
  BattleWinRule,
  CardFundingSource,
  LeaderboardEntryDTO,
  LeaderboardResponseDTO,
  LeaderboardSortBy,
  OwnershipState,
} from "./types.js";

export const MODE_MAX_PLAYERS: Record<BattleMode, number> = {
  "1V1": 2,
  "3P": 3,
  "4P": 4,
};

export async function createBattleSql(
  client: PoolClient,
  params: {
    battleId: string;
    machineId: MachineId;
    mode: BattleMode;
    winRule: BattleWinRule;
    fundingMode: "REAL_USDC" | "SPONSORED_DEMO";
    packsPerPlayer: number;
    entryCostUsdc: number;
    creatorWallet: string;
    payment: ArcPaymentProof;
    fillWithBot: boolean;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{
  settled: boolean;
  updatedPool: MachinePool | null;
  createdPulls: PullRecord[];
  battleOutboxJobId: string | null;
  overflowPoolSealJobId?: string | null;
}> {
  const creatorLower = params.creatorWallet.trim().toLowerCase();
  const maxPlayers = MODE_MAX_PLAYERS[params.mode];
  const txLower = params.payment.txHash.trim().toLowerCase();
  const expectSponsored = params.fundingMode === "SPONSORED_DEMO";
  if (Boolean(params.payment.sponsored) !== expectSponsored) {
    throw new Error(
      `Funding mode mismatch when creating battle ${params.battleId}: expected ${params.fundingMode}, payment.sponsored=${Boolean(params.payment.sponsored)}.`,
    );
  }

  await consumeArcTxHashTx(client, txLower, `battle:${params.battleId}:s0`);

  await client.query(
    `
    INSERT INTO sealpack_battles (
      battle_id, machine_id, mode, win_rule, funding_mode, max_players, packs_per_player,
      entry_cost_usdc, status, creator_wallet
    )
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN', $9)
    `,
    [
      params.battleId,
      params.machineId,
      params.mode,
      params.winRule,
      params.fundingMode,
      maxPlayers,
      params.packsPerPlayer,
      params.entryCostUsdc,
      creatorLower,
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_battle_participants (
      battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored,
      arc_tx_hash, arc_block_hash, arc_block_number, vault_order_id, entry_paid_usdc
    )
    VALUES ($1, 0, $2, FALSE, $3, $4, $5, $6, $7, $8, $9)
    `,
    [
      params.battleId,
      creatorLower,
      params.fundingMode,
      expectSponsored,
      txLower,
      params.payment.blockHash.toLowerCase(),
      params.payment.blockNumber,
      params.payment.orderId || null,
      params.payment.amountUsdc,
    ],
  );

  if (params.fillWithBot) {
    const res = await fillBotsAndResolveSql(client, {
      battleId: params.battleId,
      activePool: params.activePool,
      overflowPool: params.overflowPool,
      overflowPoolSealOutbox: params.overflowPoolSealOutbox,
    }, netCfg);
    return {
      settled: true,
      updatedPool: res.updatedPool,
      createdPulls: res.createdPulls,
      battleOutboxJobId: res.battleOutboxJobId,
      overflowPoolSealJobId: res.overflowPoolSealJobId ?? null,
    };
  }

  return { settled: false, updatedPool: null, createdPulls: [], battleOutboxJobId: null };
}

export async function joinBattleSql(
  client: PoolClient,
  params: {
    battleId: string;
    playerWallet: string;
    expectedFundingMode?: "REAL_USDC" | "SPONSORED_DEMO";
    payment: ArcPaymentProof;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{
  settled: boolean;
  updatedPool: MachinePool | null;
  createdPulls: PullRecord[];
  battleOutboxJobId: string | null;
  overflowPoolSealJobId?: string | null;
}> {
  const walletLower = params.playerWallet.trim().toLowerCase();
  const battleRes = await client.query<{
    battle_id: string;
    machine_id: MachineId;
    mode: BattleMode;
    win_rule: BattleWinRule;
    funding_mode: BattleFundingMode;
    max_players: number;
    packs_per_player: number;
    entry_cost_usdc: string;
    status: string;
  }>(`SELECT * FROM sealpack_battles WHERE battle_id = $1 FOR UPDATE`, [params.battleId]);

  const battle = battleRes.rows[0];
  if (!battle) throw new Error(`Battle ${params.battleId} not found.`);
  if (battle.status !== "OPEN") {
    throw new Error(`Battle ${params.battleId} is already ${battle.status}.`);
  }
  if (battle.funding_mode === "UNKNOWN_LEGACY") {
    throw new Error(`Battle ${params.battleId} has unverified legacy funding provenance and cannot accept joins.`);
  }
  if (params.expectedFundingMode && battle.funding_mode !== params.expectedFundingMode) {
    throw new Error(`Battle ${params.battleId} funding mode changed unexpectedly (${battle.funding_mode}).`);
  }
  const battleRequiresSponsored = battle.funding_mode === "SPONSORED_DEMO";
  if (Boolean(params.payment.sponsored) !== battleRequiresSponsored) {
    throw new Error(
      `Cannot mix funding modes in battle ${params.battleId}: battle is ${battle.funding_mode}, payment.sponsored=${Boolean(params.payment.sponsored)}.`,
    );
  }

  const partsRes = await client.query<{ seat_index: number }>(
    `SELECT seat_index FROM sealpack_battle_participants WHERE battle_id = $1 ORDER BY seat_index ASC FOR UPDATE`,
    [params.battleId],
  );
  if (partsRes.rows.length >= battle.max_players) {
    throw new Error(`Battle ${params.battleId} is already full.`);
  }

  const nextSeat = partsRes.rows.length;
  const txLower = params.payment.txHash.trim().toLowerCase();
  await consumeArcTxHashTx(client, txLower, `battle:${params.battleId}:s${nextSeat}`);

  await client.query(
    `
    INSERT INTO sealpack_battle_participants (
      battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored,
      arc_tx_hash, arc_block_hash, arc_block_number, vault_order_id, entry_paid_usdc
    )
    VALUES ($1, $2, $3, FALSE, $4, $5, $6, $7, $8, $9, $10)
    `,
    [
      params.battleId,
      nextSeat,
      walletLower,
      battle.funding_mode,
      battleRequiresSponsored,
      txLower,
      params.payment.blockHash.toLowerCase(),
      params.payment.blockNumber,
      params.payment.orderId || null,
      params.payment.amountUsdc,
    ],
  );

  if (nextSeat + 1 >= battle.max_players) {
    const resolved = await resolveBattleLockedSql(
      client,
      battle.battle_id,
      params.activePool,
      netCfg,
      params.overflowPool,
      params.overflowPoolSealOutbox,
    );
    return {
      settled: true,
      updatedPool: resolved.updatedPool,
      createdPulls: resolved.createdPulls,
      battleOutboxJobId: resolved.battleOutboxJobId,
      overflowPoolSealJobId: resolved.overflowPoolSealJobId ?? null,
    };
  }

  return { settled: false, updatedPool: null, createdPulls: [], battleOutboxJobId: null };
}

export async function fillBotsAndResolveSql(
  client: PoolClient,
  params: {
    battleId: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  },
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<{
  updatedPool: MachinePool;
  createdPulls: PullRecord[];
  battleOutboxJobId: string;
  overflowPoolSealJobId?: string | null;
}> {
  const battleRes = await client.query<{
    battle_id: string;
    funding_mode: BattleFundingMode;
    max_players: number;
    entry_cost_usdc: string;
    status: string;
  }>(`SELECT battle_id, funding_mode, max_players, entry_cost_usdc::text, status FROM sealpack_battles WHERE battle_id = $1 FOR UPDATE`, [
    params.battleId,
  ]);
  const battle = battleRes.rows[0];
  if (!battle) throw new Error(`Battle ${params.battleId} not found.`);
  if (battle.status !== "OPEN") {
    throw new Error(`Battle ${params.battleId} is already ${battle.status}.`);
  }
  if (battle.funding_mode === "UNKNOWN_LEGACY") {
    throw new Error(`Battle ${params.battleId} has unverified legacy funding provenance and cannot fill bots.`);
  }

  const partsRes = await client.query<{ seat_index: number }>(
    `SELECT seat_index FROM sealpack_battle_participants WHERE battle_id = $1 ORDER BY seat_index ASC FOR UPDATE`,
    [params.battleId],
  );
  const currentSeats = new Set(partsRes.rows.map((r) => r.seat_index));
  for (let seat = 0; seat < battle.max_players; seat++) {
    if (currentSeats.has(seat)) continue;
    const botTx = `0x${sha256Hex(`bot-entry:${params.battleId}:seat:${seat}`)}`;
    const botBlock = `0x${sha256Hex(`bot-block:${params.battleId}:seat:${seat}`)}`;
    await client.query(
      `
      INSERT INTO sealpack_battle_participants (
        battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored,
        arc_tx_hash, arc_block_hash, arc_block_number, entry_paid_usdc
      )
      VALUES ($1, $2, $3, TRUE, 'HOUSE_BOT', FALSE, $4, $5, 0, $6)
      `,
      [params.battleId, seat, HOUSE_BOT_WALLET, botTx, botBlock, Number(battle.entry_cost_usdc)],
    );
  }

  return resolveBattleLockedSql(
    client,
    params.battleId,
    params.activePool,
    netCfg,
    params.overflowPool,
    params.overflowPoolSealOutbox,
  );
}

async function resolveBattleLockedSql(
  client: PoolClient,
  battleId: string,
  activePool: MachinePool,
  netCfg: NetworkRuntimeConfig = getNetworkConfig(),
  overflowPool?: MachinePool,
  overflowPoolSealOutbox?: PoolSealOutboxInput,
): Promise<{
  updatedPool: MachinePool;
  createdPulls: PullRecord[];
  battleOutboxJobId: string;
  overflowPoolSealJobId?: string | null;
}> {
  const battleRes = await client.query<{
    battle_id: string;
    machine_id: MachineId;
    mode: BattleMode;
    win_rule: BattleWinRule;
    funding_mode: BattleFundingMode;
    max_players: number;
    packs_per_player: number;
    entry_cost_usdc: string;
    status: string;
  }>(`SELECT * FROM sealpack_battles WHERE battle_id = $1 FOR UPDATE`, [battleId]);
  const battle = battleRes.rows[0];
  if (!battle) throw new Error(`Battle ${battleId} not found.`);
  if (battle.status !== "OPEN") throw new Error(`Battle ${battleId} cannot resolve from status ${battle.status}.`);
  if (battle.funding_mode === "UNKNOWN_LEGACY") {
    throw new Error(`Battle ${battleId} has unverified legacy funding provenance and cannot be resolved.`);
  }

  const machine: MachineConfig | undefined = getRegisteredMachine(battle.machine_id);
  if (!machine) throw new Error(`Unknown machine "${battle.machine_id}" for battle ${battleId}.`);
  const partsRes = await client.query<{
    seat_index: number;
    wallet: string;
    is_bot: boolean;
    funding_source: CardFundingSource;
    is_sponsored: boolean;
    arc_tx_hash: string;
    arc_block_hash: string;
    arc_block_number: string;
    vault_order_id?: string | null;
    entry_paid_usdc: string;
  }>(
    `SELECT * FROM sealpack_battle_participants WHERE battle_id = $1 ORDER BY seat_index ASC`,
    [battleId],
  );
  const participants = partsRes.rows;
  if (participants.length !== battle.max_players) {
    throw new Error(`Battle ${battleId} requires ${battle.max_players} participants, found ${participants.length}.`);
  }

  // Enforce homogeneous human participant funding mode inside locked resolve TX (bots always remain HOUSE_BOT)
  for (const p of participants) {
    if (p.is_bot) {
      if (p.funding_source !== "HOUSE_BOT" || p.is_sponsored) {
        throw new Error(`Invalid House Bot funding_source on battle ${battleId} seat ${p.seat_index}.`);
      }
      continue;
    }
    if (p.funding_source !== battle.funding_mode || Boolean(p.is_sponsored) !== (battle.funding_mode === "SPONSORED_DEMO")) {
      throw new Error(
        `Funding provenance mismatch on battle ${battleId} seat ${p.seat_index}: battle=${battle.funding_mode}, seat=${p.funding_source}.`,
      );
    }
  }

  // Lock machine pool row inside TX so concurrent battles/rips never collide on the same slot_index
  const dbPoolRes = await client.query<{
    pool_id: string;
    batch_number: number;
    merkle_root: string;
    walrus_seal: MachinePool["walrusSeal"];
    slots: MachinePool["slots"];
    created_at: Date | string;
  }>(
    `SELECT pool_id, batch_number, merkle_root, walrus_seal, slots, created_at FROM sealpack_pools WHERE machine_id = $1 FOR UPDATE`,
    [battle.machine_id],
  );
  const workingPool: MachinePool = dbPoolRes.rows[0]
    ? {
        poolId: dbPoolRes.rows[0].pool_id,
        machineId: battle.machine_id,
        batchNumber: Number(dbPoolRes.rows[0].batch_number),
        merkleRoot: dbPoolRes.rows[0].merkle_root,
        walrusSeal: dbPoolRes.rows[0].walrus_seal ?? activePool.walrusSeal,
        slots: Array.isArray(dbPoolRes.rows[0].slots) ? dbPoolRes.rows[0].slots : activePool.slots,
        createdAt: iso(dbPoolRes.rows[0].created_at) ?? activePool.createdAt,
      }
    : activePool;

  // Exclude any slot_index already committed in sealpack_card_instances for this pool across all pool origins
  const usedSlotsRes = await client.query<{ slot_index: number }>(
    `SELECT slot_index FROM sealpack_card_instances WHERE pool_id = $1 AND origin_type IN ('PACK_PULL', 'BATTLE_PULL', 'GIFT_PULL')`,
    [workingPool.poolId],
  );
  if (usedSlotsRes.rows.length > 0) {
    const usedSet = new Set(usedSlotsRes.rows.map((r) => Number(r.slot_index)));
    for (const sl of workingPool.slots) {
      if (usedSet.has(sl.slotIndex) && !sl.opened) {
        sl.opened = true;
      }
    }
  }

  const neededSlots = battle.max_players * battle.packs_per_player;
  const remainingCount = workingPool.slots.filter((s) => !s.opened).length;
  const overflowRemaining = overflowPool ? overflowPool.slots.filter((s) => !s.opened).length : 0;
  if (remainingCount + overflowRemaining < neededSlots) {
    throw new Error(
      `Pool ${workingPool.poolId} only has ${remainingCount} remaining slots, needs ${neededSlots} for battle ${battleId}.`,
    );
  }
  let currentPool: MachinePool = workingPool;
  let rolledOverToOverflow = false;

  await client.query(`UPDATE sealpack_battles SET status = 'RESOLVING', updated_at = NOW() WHERE battle_id = $1`, [
    battleId,
  ]);

  const finalParticipant = participants[participants.length - 1];
  const battleSeed = sha256Hex(
    canonicalJson({
      battleId,
      machineId: battle.machine_id,
      mode: battle.mode,
      winRule: battle.win_rule,
      poolId: workingPool.poolId,
      participants: participants.map((p) => ({
        seatIndex: p.seat_index,
        wallet: p.wallet,
        txHash: p.arc_tx_hash,
        blockHash: p.arc_block_hash,
      })),
    }),
  );

  const now = new Date().toISOString();
  const buybackExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  const seatTotals = new Array<number>(participants.length).fill(0);
  const seatBestCard = new Array<number>(participants.length).fill(0);

  const drawnCards: Array<{
    roundIndex: number;
    seatIndex: number;
    participant: (typeof participants)[number];
    pullId: string;
    poolId: string;
    batchNumber: number;
    walrusPoolSeal?: MachinePool["walrusSeal"];
    slotIndex: number;
    salt: string;
    commitment: string;
    entropyDigest: string;
    card: CardTemplate;
    fundingSource: CardFundingSource;
    isDemoSponsored: boolean;
    buybackValueUsdc: number;
  }> = [];

  for (let r = 0; r < battle.packs_per_player; r++) {
    for (let s = 0; s < participants.length; s++) {
      let remIndices = currentPool.slots.filter((sl) => !sl.opened).map((sl) => sl.slotIndex);
      if (remIndices.length === 0 && overflowPool && !rolledOverToOverflow) {
        // M1: Draw EVERY remaining slot of currentPool before rolling into overflowPool (zero discard!)
        currentPool = overflowPool;
        rolledOverToOverflow = true;
        remIndices = currentPool.slots.filter((sl) => !sl.opened).map((sl) => sl.slotIndex);
      }
      const { slotIndex, entropyDigest } = selectVerifiableSlot(
        `0x${battleSeed}`,
        finalParticipant.arc_block_hash,
        `${battleId}:r${r}:s${s}`,
        remIndices,
      );
      const slot = currentPool.slots[slotIndex];
      const pullId = `bpull_${battleId}_r${r}_s${s}_${randomBytes(2).toString("hex")}`;
      slot.opened = true;
      slot.openedAt = now;
      slot.pullId = pullId;

      const seatParticipant = participants[s];
      // Derive per-card funding provenance strictly from the seat/participant creating the pull
      const cardFundingSource: CardFundingSource =
        seatParticipant.is_bot || seatParticipant.funding_source === "HOUSE_BOT"
          ? "HOUSE_BOT"
          : seatParticipant.funding_source === "REAL_USDC" &&
              !seatParticipant.is_sponsored &&
              battle.funding_mode === "REAL_USDC"
            ? "REAL_USDC"
            : seatParticipant.funding_source === "SPONSORED_DEMO" ||
                seatParticipant.is_sponsored ||
                battle.funding_mode === "SPONSORED_DEMO"
              ? "SPONSORED_DEMO"
              : "UNKNOWN_LEGACY";
      const cardIsDemoSponsored = cardFundingSource === "SPONSORED_DEMO";
      const fmv = slot.card.fmvUsdc;
      const cardBuybackValueUsdc =
        cardFundingSource === "REAL_USDC" ? roundUsdc(fmv * machine.buybackRate, 4) : 0;

      seatTotals[s] = roundUsdc(seatTotals[s] + fmv, 4);
      seatBestCard[s] = Math.max(seatBestCard[s], fmv);

      drawnCards.push({
        roundIndex: r,
        seatIndex: s,
        participant: seatParticipant,
        pullId,
        poolId: currentPool.poolId,
        batchNumber: currentPool.batchNumber,
        walrusPoolSeal: currentPool.walrusSeal,
        slotIndex,
        salt: slot.salt,
        commitment: slot.commitment,
        entropyDigest,
        card: slot.card,
        fundingSource: cardFundingSource,
        isDemoSponsored: cardIsDemoSponsored,
        buybackValueUsdc: cardBuybackValueUsdc,
      });
    }
  }

  // Determine Winner Seat strictly according to win_rule + deterministic tie-breaker
  let winnerSeat = 0;
  let targetScore = seatTotals[0];
  let tiedSeats: number[] = [0];
  for (let s = 1; s < participants.length; s++) {
    const score = seatTotals[s];
    const isBetter = battle.win_rule === "HIGHEST_FMV" ? score > targetScore : score < targetScore;
    if (isBetter) {
      targetScore = score;
      tiedSeats = [s];
    } else if (Math.abs(score - targetScore) < 1e-6) {
      tiedSeats.push(s);
    }
  }
  if (tiedSeats.length === 1) {
    winnerSeat = tiedSeats[0];
  } else {
    // Compare best single card, then deterministic CSPRNG hash tie-breaker
    let bestTieVal = seatBestCard[tiedSeats[0]];
    let subTied: number[] = [tiedSeats[0]];
    for (let i = 1; i < tiedSeats.length; i++) {
      const sIdx = tiedSeats[i];
      const val = seatBestCard[sIdx];
      const betterTie = battle.win_rule === "HIGHEST_FMV" ? val > bestTieVal : val < bestTieVal;
      if (betterTie) {
        bestTieVal = val;
        subTied = [sIdx];
      } else if (Math.abs(val - bestTieVal) < 1e-6) {
        subTied.push(sIdx);
      }
    }
    const pick = Number(BigInt(`0x${sha256Hex(`${battleSeed}:tie`)}`) % BigInt(subTied.length));
    winnerSeat = subTied[pick];
  }

  const winnerWallet = participants[winnerSeat].wallet;
  const totalPotFmvUsdc = roundUsdc(seatTotals.reduce((acc, v) => acc + v, 0), 4);

  const battleReceiptPayload: Record<string, unknown> = {
    schema: "sealpack.battle-receipt.v1",
    battleId,
    machineId: battle.machine_id,
    mode: battle.mode,
    winRule: battle.win_rule,
    fundingMode: battle.funding_mode,
    poolId: workingPool.poolId,
    batchNumber: workingPool.batchNumber,
    battleSeed,
    winnerSeat,
    winnerWallet,
    totalPotFmvUsdc,
    settledAt: now,
    participants: participants.map((p, idx) => ({
      seatIndex: p.seat_index,
      wallet: p.wallet,
      isBot: p.is_bot,
      fundingSource: p.funding_source,
      arcTxHash: p.arc_tx_hash,
      totalFmvUsdc: seatTotals[idx],
    })),
    rounds: drawnCards.map((d) => ({
      roundIndex: d.roundIndex,
      seatIndex: d.seatIndex,
      pullId: d.pullId,
      cardId: d.card.id,
      fmvUsdc: d.card.fmvUsdc,
      fundingSource: d.fundingSource,
      slotIndex: d.slotIndex,
      slotCommitment: d.commitment,
    })),
  };
  const receiptContentSha256 = sha256Hex(canonicalJson(battleReceiptPayload));

  // Upsert updated MachinePool with opened battle slots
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
  if (rolledOverToOverflow && overflowPoolSealOutbox) {
    overflowPoolSealJobId = overflowPoolSealOutbox.jobId;
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'ANCHOR_WALRUS_POOL_SEAL', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        overflowPoolSealOutbox.jobId,
        overflowPoolSealOutbox.idempotencyKey,
        JSON.stringify({
          machineId: overflowPoolSealOutbox.machineId,
          poolId: overflowPoolSealOutbox.poolId,
          collection: overflowPoolSealOutbox.collection,
          entryName: overflowPoolSealOutbox.entryName,
          receiptContentSha256: overflowPoolSealOutbox.receiptContentSha256,
          sealPayload: overflowPoolSealOutbox.sealPayload,
        }),
      ],
    );
  }

  // Update participant FMV totals
  for (let s = 0; s < participants.length; s++) {
    await client.query(
      `UPDATE sealpack_battle_participants SET total_fmv_usdc = $3 WHERE battle_id = $1 AND seat_index = $2`,
      [battleId, s, seatTotals[s]],
    );
  }

  const createdPulls: PullRecord[] = [];
  for (const d of drawnCards) {
    const legacyRecord: PullRecord = {
      pullId: d.pullId,
      machineId: battle.machine_id,
      poolId: d.poolId,
      batchNumber: d.batchNumber,
      slotIndex: d.slotIndex,
      card: d.card,
      salt: d.salt,
      slotCommitment: d.commitment,
      entropyDigest: d.entropyDigest,
      payerWallet: d.participant.wallet,
      ownerWallet: winnerWallet,
      packPriceUsdc: machine.packPriceUsdc,
      buybackRate: machine.buybackRate,
      buybackValueUsdc: d.buybackValueUsdc,
      buybackExpiresAt,
      status: "OWNED",
      isDemoSponsored: d.isDemoSponsored,
      fundingSource: d.fundingSource,
      arcPayment: {
        payer: d.participant.wallet,
        recipient: winnerWallet,
        amountUsdc: machine.packPriceUsdc,
        txHash: d.participant.arc_tx_hash,
        blockNumber: Number(d.participant.arc_block_number || 0),
        blockHash: d.participant.arc_block_hash,
        explorerUrl: `${netCfg.arc.explorerUrl}/tx/${d.participant.arc_tx_hash}`,
        orderId: (d.participant.vault_order_id as `0x${string}` | undefined) || undefined,
        sponsored: d.isDemoSponsored,
      },
      walrusPoolSeal: d.walrusPoolSeal,
      walrusPullProof: {
        mode: "local_staged",
        publicationSlug: netCfg.morse.publicationSlug,
        collection: netCfg.morse.collections.packPulls,
        entryName: battleId,
        entryId: null,
        revisionId: 0,
        contentSha256: receiptContentSha256,
        sealedAt: now,
      },
      createdAt: now,
    };
    createdPulls.push(legacyRecord);

    // Dual-write legacy sealpack_pulls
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
        battle.machine_id,
        d.poolId,
        d.batchNumber,
        d.slotIndex,
        d.card.id,
        d.card.rarity,
        d.card.fmvUsdc,
        winnerWallet,
        d.participant.wallet,
        d.buybackValueUsdc,
        d.participant.arc_tx_hash,
        JSON.stringify(legacyRecord),
        now,
      ],
    );

    // Insert canonical card_instance (origin_type = BATTLE_PULL)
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
        $1, $2, 'BATTLE_PULL', $3, $4,
        $5, $6, $7, $8, 1, $9,
        $10, $11, $12, $13::timestamptz,
        $14, $15, 'OWNED', 'NONE',
        $16, 'SealPack Grading (SPG)', $17, $18, $19, 2026, 'ERC-721',
        $20, $21,
        $22, $28, $23, $24, $25,
        $26, $27::timestamptz, NOW()
      )
      `,
      [
        d.pullId,
        d.pullId,
        battle.machine_id,
        d.card.id,
        battle.machine_id,
        d.poolId,
        d.batchNumber,
        d.slotIndex,
        d.card.rarity,
        d.card.fmvUsdc,
        machine.buybackRate,
        d.buybackValueUsdc,
        buybackExpiresAt,
        d.participant.wallet,
        winnerWallet,
        vaultId,
        gradingId,
        genericGrade,
        parallelLabel,
        d.isDemoSponsored,
        d.fundingSource,
        d.participant.arc_tx_hash,
        d.commitment,
        d.entropyDigest,
        d.salt,
        receiptContentSha256,
        now,
        d.participant.vault_order_id || null,
      ],
    );

    await enqueueSlabMintJobTx(client, d.pullId, netCfg);

    // Append-only ownership events: REVEALED + (if winner != drawer) BATTLE_WON_TRANSFER
    await client.query(
      `
      INSERT INTO sealpack_ownership_events (
        event_id, card_instance_id, event_type, from_state, to_state,
        from_wallet, to_wallet, arc_tx_hash, metadata, created_at
      )
      VALUES ($1, $2, 'REVEALED', NULL, 'OWNED', NULL, $3, $4, $5::jsonb, $6::timestamptz)
      `,
      [
        `evt_rev_${d.pullId}`,
        d.pullId,
        d.participant.wallet,
        d.participant.arc_tx_hash,
        JSON.stringify({ originType: "BATTLE_PULL", battleId, roundIndex: d.roundIndex, seatIndex: d.seatIndex }),
        now,
      ],
    );

    if (d.participant.wallet !== winnerWallet) {
      await client.query(
        `
        INSERT INTO sealpack_ownership_events (
          event_id, card_instance_id, event_type, from_state, to_state,
          from_wallet, to_wallet, arc_tx_hash, metadata, created_at
        )
        VALUES ($1, $2, 'BATTLE_WON_TRANSFER', 'OWNED', 'OWNED', $3, $4, $5, $6::jsonb, $7::timestamptz)
        `,
        [
          `evt_bwin_${d.pullId}`,
          d.pullId,
          d.participant.wallet,
          winnerWallet,
          d.participant.arc_tx_hash,
          JSON.stringify({ battleId, winnerSeat, winRule: battle.win_rule }),
          new Date(Date.now() + 1).toISOString(),
        ],
      );
    }

    await client.query(
      `
      INSERT INTO sealpack_battle_rounds (battle_id, round_index, seat_index, card_instance_id, card_fmv_usdc, created_at)
      VALUES ($1, $2, $3, $4, $5, $6::timestamptz)
      `,
      [battleId, d.roundIndex, d.seatIndex, d.pullId, d.card.fmvUsdc, now],
    );

    await client.query(
      `
      INSERT INTO sealpack_card_proofs (
        proof_id, card_instance_id, proof_kind, proof_status,
        receipt_content_sha256, mode, entry_name, collection_name, payload, created_at
      )
      VALUES ($1, $2, 'BATTLE_RECEIPT', 'STAGED', $3, 'local_staged', $4, $5, $6::jsonb, $7::timestamptz)
      ON CONFLICT (card_instance_id, proof_kind) DO NOTHING
      `,
      [
        `proof_bat_${d.pullId}`,
        d.pullId,
        receiptContentSha256,
        battleId,
        netCfg.morse.collections.packPulls,
        JSON.stringify(legacyRecord.walrusPullProof),
        now,
      ],
    );
  }

  // Finalize battle record (RESOLVING -> SETTLED)
  await client.query(
    `
    UPDATE sealpack_battles
    SET status = 'SETTLED',
        battle_seed = $2,
        winner_seat = $3,
        winner_wallet = $4,
        total_pot_fmv_usdc = $5,
        receipt_content_sha256 = $6,
        settled_at = $7::timestamptz,
        updated_at = NOW()
    WHERE battle_id = $1
    `,
    [battleId, battleSeed, winnerSeat, winnerWallet, totalPotFmvUsdc, receiptContentSha256, now],
  );

  // Enqueue Walrus battle proof anchoring outbox job
  const battleOutboxJobId = `job_walbat_${battleId}`;
  await client.query(
    `
    INSERT INTO sealpack_outbox_jobs (
      job_id, job_type, idempotency_key, status, payload
    )
    VALUES ($1, 'ANCHOR_WALRUS_BATTLE', $2, 'PENDING', $3::jsonb)
    ON CONFLICT (idempotency_key) DO NOTHING
    `,
    [
      battleOutboxJobId,
      `walrus_battle:${battleId}`,
      JSON.stringify({
        battleId,
        cardInstanceIds: drawnCards.map((d) => d.pullId),
        collection: netCfg.morse.collections.packPulls,
        entryName: battleId,
        receiptContentSha256,
        receiptPayload: battleReceiptPayload,
      }),
    ],
  );

  // Record battle progression events + XP for human participants (anti-self-farm via battle_played:${battleId}:${wallet})
  const humanWallets = new Set<string>();
  for (const p of participants) {
    if (p.is_bot) continue;
    humanWallets.add(p.wallet);
    await recordProgressionEventTx(client, {
      wallet: p.wallet,
      eventType: "BATTLE_PLAYED",
      entityType: "battle",
      entityId: battleId,
      xpDelta: 35,
      idempotencyKey: `battle_played:${battleId}:${p.wallet}`,
      payload: { mode: battle.mode, winRule: battle.win_rule },
      createdAt: now,
    });
  }
  if (!participants[winnerSeat].is_bot) {
    await recordProgressionEventTx(client, {
      wallet: winnerWallet,
      eventType: "BATTLE_WON",
      entityType: "battle",
      entityId: battleId,
      xpDelta: 80,
      idempotencyKey: `battle_won:${battleId}:${winnerWallet}`,
      payload: { totalPotFmvUsdc, cardsWon: drawnCards.length },
      createdAt: now,
    });
  }
  for (const hw of humanWallets) {
    await syncAutoUnlockedCosmeticsTx(client, hw);
  }

  return { updatedPool: currentPool, createdPulls, battleOutboxJobId, overflowPoolSealJobId };
}

/**
 * M3: Cancel an OPEN battle lobby and enqueue durable on-chain USDC refunds for all real-USDC human participants.
 * Creator or admin may cancel any OPEN battle immediately; another human participant may cancel after 15 minutes.
 */
export async function cancelBattleSql(
  client: PoolClient,
  params: {
    battleId: string;
    actorWallet?: string;
    isAdmin?: boolean;
  },
): Promise<{
  battleId: string;
  refundJobIds: string[];
}> {
  const battleRes = await client.query<{
    battle_id: string;
    status: string;
    creator_wallet: string;
    funding_mode: BattleFundingMode;
    created_at: Date | string;
  }>(
    `SELECT battle_id, status, creator_wallet, funding_mode, created_at FROM sealpack_battles WHERE battle_id = $1 FOR UPDATE`,
    [params.battleId.trim()],
  );
  const battle = battleRes.rows[0];
  if (!battle) throw new Error(`Battle ${params.battleId} not found.`);
  if (battle.status !== "OPEN") {
    throw new Error(`Battle ${params.battleId} cannot be cancelled from status ${battle.status}.`);
  }

  const partsRes = await client.query<{
    seat_index: number;
    wallet: string;
    is_bot: boolean;
    funding_source: CardFundingSource;
    is_sponsored: boolean;
    vault_order_id: string | null;
    entry_paid_usdc: string;
  }>(
    `SELECT seat_index, wallet, is_bot, funding_source, is_sponsored, vault_order_id, entry_paid_usdc::text
     FROM sealpack_battle_participants
     WHERE battle_id = $1
     ORDER BY seat_index ASC
     FOR UPDATE`,
    [battle.battle_id],
  );

  if (!params.isAdmin) {
    const actorLower = (params.actorWallet || "").trim().toLowerCase();
    if (!actorLower) {
      throw new Error("Authenticated wallet is required to cancel a battle.");
    }
    const isCreator = battle.creator_wallet === actorLower;
    const isParticipant = partsRes.rows.some((p) => !p.is_bot && p.wallet === actorLower);
    const createdMs = battle.created_at instanceof Date ? battle.created_at.getTime() : Date.parse(String(battle.created_at));
    const staleMs = Date.now() - (Number.isFinite(createdMs) ? createdMs : 0);
    if (!isCreator && !(isParticipant && staleMs >= 15 * 60_000)) {
      throw new Error("Only the battle creator can cancel an open battle (participants may cancel after 15 minutes).");
    }
  }

  await client.query(
    `UPDATE sealpack_battles SET status = 'CANCELLED', cancelled_at = NOW(), updated_at = NOW() WHERE battle_id = $1`,
    [battle.battle_id],
  );

  const refundJobIds: string[] = [];
  for (const p of partsRes.rows) {
    const amountUsdc = Number(p.entry_paid_usdc || 0);
    if (p.is_bot || p.is_sponsored || p.funding_source !== "REAL_USDC" || amountUsdc <= 0) {
      continue;
    }
    const jobId = `job_batref_${battle.battle_id}_s${p.seat_index}`.slice(0, 120);
    await client.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'REFUND_BATTLE_ORDER', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        jobId,
        `refund_battle:${battle.battle_id}:s${p.seat_index}`,
        JSON.stringify({
          battleId: battle.battle_id,
          seatIndex: p.seat_index,
          wallet: p.wallet,
          amountUsdc,
          orderId: p.vault_order_id || null,
        }),
      ],
    );
    refundJobIds.push(jobId);
  }

  return { battleId: battle.battle_id, refundJobIds };
}

export async function recordWalrusBattleAnchoredSql(
  client: PoolClient,
  params: {
    battleId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: { walrusUrl?: string; mode: string; entryName: string; collection: string };
  },
): Promise<PullRecord[]> {
  await client.query(
    `
    UPDATE sealpack_battles
    SET walrus_blob_id = $2,
        walrus_blob_sha256 = $3,
        walrus_url = $4,
        updated_at = NOW()
    WHERE battle_id = $1
    `,
    [params.battleId, params.walrusBlobId, params.walrusBlobSha256, params.anchor.walrusUrl || null],
  );

  const proofStatus = params.anchor.mode === "live_walrus_morse" ? "ANCHORED" : "STAGED";
  const updatedPulls: PullRecord[] = [];
  for (const cid of params.cardInstanceIds) {
    await client.query(
      `
      UPDATE sealpack_card_proofs
      SET proof_status = $7,
          walrus_blob_id = $2,
          walrus_blob_sha256 = $3,
          walrus_url = $4,
          mode = $5,
          payload = $6::jsonb,
          updated_at = NOW()
      WHERE card_instance_id = $1 AND proof_kind = 'BATTLE_RECEIPT'
      `,
      [
        cid,
        params.walrusBlobId,
        params.walrusBlobSha256,
        params.anchor.walrusUrl || null,
        params.anchor.mode,
        JSON.stringify(params.anchor),
        proofStatus,
      ],
    );

    await client.query(
      `
      UPDATE sealpack_card_instances
      SET walrus_blob_id = COALESCE(walrus_blob_id, $2),
          walrus_blob_sha256 = COALESCE(walrus_blob_sha256, $3),
          updated_at = NOW()
      WHERE card_instance_id = $1
      `,
      [cid, params.walrusBlobId, params.walrusBlobSha256],
    );

    const legRes = await client.query<{ record: PullRecord }>(`SELECT record FROM sealpack_pulls WHERE pull_id = $1 FOR UPDATE`, [cid]);
    const rec = legRes.rows[0]?.record;
    if (rec) {
      rec.walrusPullProof = {
        ...rec.walrusPullProof,
        ...(params.anchor as NonNullable<PullRecord["walrusPullProof"]>),
      };
      await client.query(`UPDATE sealpack_pulls SET record = $2::jsonb WHERE pull_id = $1`, [cid, JSON.stringify(rec)]);
      updatedPulls.push(rec);
    }
  }
  return updatedPulls;
}

async function hydrateBattles(pool: Pool, battleRows: Array<Record<string, unknown>>): Promise<BattleDetailDTO[]> {
  if (battleRows.length === 0) return [];
  const ids = battleRows.map((b) => String(b.battle_id));
  const [partsRes, roundsRes] = await Promise.all([
    pool.query<{
      battle_id: string;
      seat_index: number;
      wallet: string;
      is_bot: boolean;
      funding_source: CardFundingSource;
      is_sponsored: boolean;
      arc_tx_hash: string;
      arc_block_hash: string;
      arc_block_number: string;
      entry_paid_usdc: string;
      total_fmv_usdc: string;
      joined_at: Date | string;
    }>(
      `SELECT * FROM sealpack_battle_participants WHERE battle_id = ANY($1::text[]) ORDER BY battle_id ASC, seat_index ASC`,
      [ids],
    ),
    pool.query<{
      battle_id: string;
      round_index: number;
      seat_index: number;
      card_instance_id: string;
      card_fmv_usdc: string;
      funding_source: CardFundingSource;
      slot_index: number;
      pool_id: string;
      current_owner_wallet: string | null;
      machine_id: MachineId;
      card_definition_id: string;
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
      SELECT
        br.battle_id, br.round_index, br.seat_index, br.card_instance_id, br.card_fmv_usdc::text,
        ci.funding_source, ci.slot_index, ci.pool_id, ci.current_owner_wallet, ci.machine_id, ci.card_definition_id,
        cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
      FROM sealpack_battle_rounds br
      JOIN sealpack_card_instances ci ON ci.card_instance_id = br.card_instance_id
      JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
      WHERE br.battle_id = ANY($1::text[])
      ORDER BY br.battle_id ASC, br.round_index ASC, br.seat_index ASC
      `,
      [ids],
    ),
  ]);

  const partMap = new Map<string, BattleParticipantDTO[]>();
  for (const p of partsRes.rows) {
    if (!partMap.has(p.battle_id)) partMap.set(p.battle_id, []);
    partMap.get(p.battle_id)!.push({
      seatIndex: p.seat_index,
      wallet: p.wallet,
      isBot: p.is_bot,
      fundingSource: p.funding_source,
      isSponsored: Boolean(p.is_sponsored),
      arcTxHash: p.arc_tx_hash,
      arcBlockHash: p.arc_block_hash,
      arcBlockNumber: Number(p.arc_block_number || 0),
      entryPaidUsdc: Number(p.entry_paid_usdc),
      totalFmvUsdc: Number(p.total_fmv_usdc),
      joinedAt: iso(p.joined_at)!,
    });
  }

  const roundMap = new Map<string, BattleRoundPullDTO[]>();
  for (const r of roundsRes.rows) {
    if (!roundMap.has(r.battle_id)) roundMap.set(r.battle_id, []);
    roundMap.get(r.battle_id)!.push({
      roundIndex: r.round_index,
      seatIndex: r.seat_index,
      cardInstanceId: r.card_instance_id,
      cardFmvUsdc: Number(r.card_fmv_usdc),
      fundingSource: r.funding_source,
      slotIndex: r.slot_index,
      poolId: r.pool_id,
      ownerWalletAfterSettle: r.current_owner_wallet,
      card: {
        id: r.card_definition_id,
        machineId: r.machine_id,
        name: r.name,
        set: r.set_name,
        rarity: r.rarity,
        grade: r.grade,
        fmvUsdc: Number(r.fmv_usdc),
        edition: r.edition,
        tagline: r.tagline,
        artworkId: r.artwork_id,
        ...(r.image_url && r.image_url.trim() ? { imageUrl: r.image_url.trim() } : {}),
        poolCopies: r.pool_copies,
      },
    });
  }

  return battleRows.map((b) => ({
    battleId: String(b.battle_id),
    machineId: b.machine_id as MachineId,
    mode: b.mode as BattleMode,
    winRule: b.win_rule as BattleWinRule,
    fundingMode: (b.funding_mode as BattleFundingMode) ?? "UNKNOWN_LEGACY",
    maxPlayers: Number(b.max_players),
    packsPerPlayer: Number(b.packs_per_player),
    entryCostUsdc: Number(b.entry_cost_usdc),
    status: b.status as BattleDetailDTO["status"],
    creatorWallet: String(b.creator_wallet),
    battleSeed: (b.battle_seed as string | null) ?? null,
    winnerSeat: b.winner_seat !== null && b.winner_seat !== undefined ? Number(b.winner_seat) : null,
    winnerWallet: (b.winner_wallet as string | null) ?? null,
    totalPotFmvUsdc: Number(b.total_pot_fmv_usdc || 0),
    receiptContentSha256: (b.receipt_content_sha256 as string | null) ?? null,
    walrusBlobId: (b.walrus_blob_id as string | null) ?? null,
    walrusBlobSha256: (b.walrus_blob_sha256 as string | null) ?? null,
    walrusUrl: (b.walrus_url as string | null) ?? null,
    createdAt: iso(b.created_at as Date | string)!,
    settledAt: iso(b.settled_at as Date | string | null),
    participants: partMap.get(String(b.battle_id)) || [],
    rounds: roundMap.get(String(b.battle_id)) || [],
  }));
}

export async function listBattlesSql(pool: Pool, limit = 30): Promise<BattleDetailDTO[]> {
  const safeLimit = Math.min(100, Math.max(1, limit));
  const res = await pool.query(`SELECT * FROM sealpack_battles ORDER BY created_at DESC, battle_id DESC LIMIT $1`, [safeLimit]);
  return hydrateBattles(pool, res.rows);
}

export async function listBattlesPagedSql(
  pool: Pool,
  params: { status?: "ALL" | "OPEN" | "SETTLED"; limit: number; offset: number },
): Promise<{
  battles: BattleDetailDTO[];
  total: number;
  counts: BattleCountsDTO;
}> {
  const safeLimit = Math.min(100, Math.max(1, Math.floor(params.limit || 10)));
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));
  const statusFilter =
    params.status === "OPEN" || params.status === "SETTLED" ? params.status : "ALL";
  const whereSql = statusFilter === "ALL" ? "" : `WHERE status = $1`;
  const pageArgs = statusFilter === "ALL" ? [safeLimit, safeOffset] : [statusFilter, safeLimit, safeOffset];
  const limitParam = statusFilter === "ALL" ? "$1" : "$2";
  const offsetParam = statusFilter === "ALL" ? "$2" : "$3";

  const [countsRes, rowsRes] = await Promise.all([
    pool.query<{ all_count: number; open_count: number; settled_count: number }>(
      `
      SELECT
        COUNT(*)::int AS all_count,
        COUNT(*) FILTER (WHERE status = 'OPEN')::int AS open_count,
        COUNT(*) FILTER (WHERE status = 'SETTLED')::int AS settled_count
      FROM sealpack_battles
      `,
    ),
    pool.query(
      `
      SELECT * FROM sealpack_battles
      ${whereSql}
      ORDER BY created_at DESC, battle_id DESC
      LIMIT ${limitParam} OFFSET ${offsetParam}
      `,
      pageArgs,
    ),
  ]);

  const c = countsRes.rows[0];
  const counts: BattleCountsDTO = {
    all: Number(c?.all_count ?? 0),
    open: Number(c?.open_count ?? 0),
    settled: Number(c?.settled_count ?? 0),
  };
  const total =
    statusFilter === "OPEN" ? counts.open : statusFilter === "SETTLED" ? counts.settled : counts.all;

  return {
    battles: await hydrateBattles(pool, rowsRes.rows),
    total,
    counts,
  };
}

export async function getBattleDetailSql(pool: Pool, battleId: string): Promise<BattleDetailDTO | null> {
  const res = await pool.query(`SELECT * FROM sealpack_battles WHERE battle_id = $1`, [battleId.trim()]);
  if (res.rows.length === 0) return null;
  const list = await hydrateBattles(pool, res.rows);
  return list[0] || null;
}

export async function getLeaderboardSql(
  pool: Pool,
  params: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
    page?: number;
    pageSize?: number;
    offset?: number;
    viewerWallet?: string;
  },
): Promise<LeaderboardResponseDTO> {
  const sortBy: LeaderboardSortBy = params.sortBy || "score";
  const parsed = parsePaginationParams(
    {
      page: params.page,
      pageSize: params.pageSize,
      limit: params.limit,
      offset: params.offset,
    },
    { defaultPageSize: 20, legacyDefaultPageSize: 50, maxPageSize: 100 },
  );
  const viewerLower = params.viewerWallet ? params.viewerWallet.trim().toLowerCase() : null;

  const [ownedRes, xpRes, battleStatsRes, cosRes, duelStatsRes] = await Promise.all([
    pool.query<{
      wallet: string;
      collection_id: string;
      card_definition_id: string;
      rarity: RarityTier;
      ownership_state: OwnershipState;
      fmv_usdc: string;
    }>(
      `
      SELECT
        current_owner_wallet AS wallet,
        collection_id, card_definition_id, rarity, ownership_state, fmv_usdc::text
      FROM sealpack_card_instances
      WHERE ownership_state = 'OWNED'
        AND current_owner_wallet IS NOT NULL
        AND current_owner_wallet <> $1
        AND funding_source <> 'FREE_DAILY'
        AND collection_id <> 'daily_capsule'
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ wallet: string; total_xp: number; level: number }>(
      `SELECT wallet, total_xp, level FROM sealpack_player_xp WHERE wallet <> $1`,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ wallet: string; battles_played: number; battles_won: number }>(
      `
      SELECT
        bp.wallet,
        COUNT(DISTINCT bp.battle_id)::int AS battles_played,
        COUNT(DISTINCT CASE WHEN b.winner_wallet = bp.wallet AND b.status = 'SETTLED' THEN b.battle_id END)::int AS battles_won
      FROM sealpack_battle_participants bp
      JOIN sealpack_battles b ON b.battle_id = bp.battle_id
      WHERE bp.is_bot = FALSE AND b.status = 'SETTLED'
      GROUP BY bp.wallet
      `,
    ),
    pool.query<{ wallet: string; kind: "FRAME" | "BADGE"; name: string; css_class: string }>(
      `
      SELECT pc.wallet, c.kind, c.name, c.css_class
      FROM sealpack_player_cosmetics pc
      JOIN sealpack_cosmetics c ON c.cosmetic_id = pc.cosmetic_id
      WHERE pc.equipped = TRUE AND pc.wallet <> $1
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ wallet_address: string; rating: number; wins: number; losses: number; draws: number }>(
      `
      SELECT wallet_address, rating, wins, losses, draws
      FROM sealpack_duel_standings
      WHERE season_id = 'S1'
        AND wallet_address <> $1
        AND (wins + losses + draws + defenses_won) > 0
      `,
      [HOUSE_BOT_WALLET],
    ),
  ]);

  const cardsByWallet = new Map<
    string,
    {
      cards: Array<{ collectionId: string; cardDefinitionId: string; rarity: RarityTier; ownershipState: OwnershipState }>;
      fmv: number;
    }
  >();
  for (const r of ownedRes.rows) {
    let bucket = cardsByWallet.get(r.wallet);
    if (!bucket) {
      bucket = { cards: [], fmv: 0 };
      cardsByWallet.set(r.wallet, bucket);
    }
    bucket.cards.push({
      collectionId: r.collection_id,
      cardDefinitionId: r.card_definition_id,
      rarity: r.rarity,
      ownershipState: r.ownership_state,
    });
    bucket.fmv += Number(r.fmv_usdc);
  }

  const xpMap = new Map(xpRes.rows.map((x) => [x.wallet, x]));
  const battleMap = new Map(battleStatsRes.rows.map((b) => [b.wallet, b]));
  const duelMap = new Map(
    duelStatsRes.rows.map((d) => {
      const rating = Number(d.rating ?? STARTING_RATING);
      const wins = Number(d.wins ?? 0);
      const played = wins + Number(d.losses ?? 0) + Number(d.draws ?? 0);
      return [
        d.wallet_address,
        {
          duelRating: rating,
          duelsPlayed: played,
          duelsWon: wins,
          duelTier: computeDuelTier(rating),
        },
      ];
    }),
  );
  const badgeMap = new Map<string, string>();
  const frameMap = new Map<string, string>();
  for (const c of cosRes.rows) {
    if (c.kind === "BADGE") badgeMap.set(c.wallet, c.name);
    else frameMap.set(c.wallet, c.css_class);
  }

  const allWallets = new Set<string>([
    ...cardsByWallet.keys(),
    ...xpMap.keys(),
    ...battleMap.keys(),
    ...duelMap.keys(),
  ]);
  if (viewerLower && /^0x[0-9a-f]{40}$/.test(viewerLower) && viewerLower !== HOUSE_BOT_WALLET) {
    allWallets.add(viewerLower);
  }

  const entriesUnsorted: Omit<LeaderboardEntryDTO, "rank">[] = [];
  for (const w of allWallets) {
    const owned = cardsByWallet.get(w);
    const scoreBreak = computeCollectionScoreV1(owned?.cards || []);
    const xpRow = xpMap.get(w);
    const batRow = battleMap.get(w);
    const duelRow = duelMap.get(w);
    entriesUnsorted.push({
      wallet: w,
      isHouseBot: false,
      collectionScoreV1: scoreBreak.totalScore,
      totalXp: xpRow?.total_xp ?? 0,
      level: xpRow?.level ?? 1,
      ownedSlabs: scoreBreak.ownedTotalCount,
      ownedUnique: scoreBreak.ownedUniqueCount,
      totalPortfolioFmvUsdc: roundUsdc(owned?.fmv ?? 0, 4),
      battlesPlayed: batRow?.battles_played ?? 0,
      battlesWon: batRow?.battles_won ?? 0,
      duelRating: duelRow?.duelRating ?? STARTING_RATING,
      duelsPlayed: duelRow?.duelsPlayed ?? 0,
      duelsWon: duelRow?.duelsWon ?? 0,
      duelTier: duelRow?.duelTier ?? "BRONZE",
      equippedBadgeName: badgeMap.get(w) ?? null,
      equippedFrameClass: frameMap.get(w) ?? null,
    });
  }

  entriesUnsorted.sort((a, b) => {
    if (sortBy === "xp") {
      return b.totalXp - a.totalXp || b.collectionScoreV1 - a.collectionScoreV1;
    }
    if (sortBy === "battles") {
      return b.battlesWon - a.battlesWon || b.battlesPlayed - a.battlesPlayed || b.collectionScoreV1 - a.collectionScoreV1;
    }
    if (sortBy === "duels") {
      const aActive = a.duelsPlayed > 0 ? 1 : 0;
      const bActive = b.duelsPlayed > 0 ? 1 : 0;
      if (bActive !== aActive) return bActive - aActive;
      return (
        b.duelRating - a.duelRating ||
        b.duelsWon - a.duelsWon ||
        b.duelsPlayed - a.duelsPlayed ||
        b.collectionScoreV1 - a.collectionScoreV1
      );
    }
    if (sortBy === "fmv") {
      return b.totalPortfolioFmvUsdc - a.totalPortfolioFmvUsdc || b.collectionScoreV1 - a.collectionScoreV1;
    }
    return b.collectionScoreV1 - a.collectionScoreV1 || b.totalXp - a.totalXp || b.totalPortfolioFmvUsdc - a.totalPortfolioFmvUsdc;
  });

  const ranked: LeaderboardEntryDTO[] = entriesUnsorted.map((e, idx) => ({
    ...e,
    rank: idx + 1,
  }));

  const viewerEntry = viewerLower ? ranked.find((r) => r.wallet === viewerLower) || null : null;
  const viewerPage = viewerEntry ? Math.ceil(viewerEntry.rank / parsed.pageSize) : null;

  return {
    sortBy,
    totalCollectors: ranked.length,
    entries: ranked.slice(parsed.offset, parsed.offset + parsed.pageSize),
    viewerEntry,
    viewerPage,
    pagination: buildPaginationMeta(ranked.length, parsed.page, parsed.pageSize),
  };
}
