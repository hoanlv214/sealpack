import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { DAILY_CAPSULE_CARDS, type CardTemplate, type RarityTier } from "../catalog/cards.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import { computeDuelTier } from "../services/deckDuelEngine.js";
import { computeLevelV1 } from "../services/progression.js";
import type { PullRecord } from "../services/store.js";
import { getBinderDataSql } from "./ledgerSqlRepo.js";
import {
  recordProgressionEventTx,
  syncAutoUnlockedCosmeticsTx,
} from "./progressionSqlRepo.js";
import { deriveGenericGrade, deriveGradingId, deriveParallelLabel, deriveVaultId } from "./slabNftSqlRepo.js";
import { buildCardTemplateFromRow, HOUSE_BOT_WALLET, iso } from "./sqlHelpers.js";
import type {
  CardFundingSource,
  CosmeticItemDTO,
  DailyClaimResultDTO,
  DailyStatusDTO,
  PublicShowcaseCardDTO,
  PublicShowcaseDTO,
  PublicShowcaseDuelProfileDTO,
  RetentionMetricsDTO,
  ShowcaseSettingsDTO,
} from "./types.js";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

export class DailyAlreadyClaimedError extends Error {
  readonly code = "ALREADY_CLAIMED_TODAY";
  readonly statusCode = 409;
  readonly nextResetUtcIso: string;
  readonly status?: DailyStatusDTO;

  constructor(todayUtc: string, nextResetUtcIso: string, status?: DailyStatusDTO) {
    super(`Daily Capsule already claimed for ${todayUtc} UTC. Next reset at ${nextResetUtcIso}.`);
    this.nextResetUtcIso = nextResetUtcIso;
    this.status = status;
  }
}

export function sanitizeIdempotencyKey(raw?: string | null): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim().slice(0, 128);
  return clean || null;
}

export class ShowcaseValidationError extends Error {
  readonly code = "SHOWCASE_INVALID";
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
  }
}

export function formatUtcDay(date: Date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

export function shiftUtcDay(dayUtc: string, deltaDays: number): string {
  const [y, m, d] = dayUtc.split("-").map((n) => Number.parseInt(n, 10));
  const ms = Date.UTC(y, m - 1, d + deltaDays);
  return new Date(ms).toISOString().slice(0, 10);
}

export function getNextResetUtcIso(todayUtc: string): string {
  const tomorrow = shiftUtcDay(todayUtc, 1);
  return `${tomorrow}T00:00:00.000Z`;
}

export function computeDailyClaimXp(streakDay: number): number {
  return 20 + 5 * Math.min(Math.max(0, streakDay - 1), 6);
}

export function computeNextStreakMilestone(
  currentStreak: number,
): { days: number; rewardLabel: string } | null {
  if (currentStreak < 3) {
    return { days: 3, rewardLabel: "Streak Igniter Crest + 100 XP" };
  }
  if (currentStreak < 7) {
    return { days: 7, rewardLabel: "Daily Aurora Frame + 250 XP" };
  }
  return null;
}

export function computeEffectiveCurrentStreak(
  storedStreak: { currentStreak: number; lastClaimDayUtc: string | null } | null,
  todayUtc: string,
): number {
  if (!storedStreak || !storedStreak.lastClaimDayUtc) return 0;
  const yesterdayUtc = shiftUtcDay(todayUtc, -1);
  if (storedStreak.lastClaimDayUtc === todayUtc || storedStreak.lastClaimDayUtc === yesterdayUtc) {
    return Math.max(0, storedStreak.currentStreak);
  }
  return 0;
}

export function drawDailyCapsuleCard(): CardTemplate {
  const totalWeight = DAILY_CAPSULE_CARDS.reduce((acc, c) => acc + Math.max(1, c.poolCopies), 0);
  const rand = randomBytes(4).readUInt32BE(0) % totalWeight;
  let cursor = 0;
  for (const card of DAILY_CAPSULE_CARDS) {
    cursor += Math.max(1, card.poolCopies);
    if (rand < cursor) return card;
  }
  return DAILY_CAPSULE_CARDS[0];
}

export function sanitizeShowcaseText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleaned).slice(0, maxLen).join("").trim();
}

export function normalizeFeaturedCardIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ShowcaseValidationError("featuredCardIds must be an array of up to 3 card instance IDs.");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw new ShowcaseValidationError("Each featuredCardId must be a string.");
    }
    const clean = item.trim();
    if (!clean) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  if (out.length > 3) {
    throw new ShowcaseValidationError("You can pin at most 3 featured slabs on your Public Showcase.");
  }
  return out;
}

export function buildDailyPullRecord(params: {
  claimId: string;
  pullId: string;
  walletLower: string;
  slotIndex: number;
  card: CardTemplate;
  createdAt: string;
}): PullRecord {
  const salt = randomBytes(16).toString("hex");
  const poolId = `daily:${params.walletLower}`;
  // Explicit off-chain promo labels satisfy NOT NULL schema columns without implying Walrus pre-seal commitments.
  const slotCommitment = `offchain_promo_csprng:${params.claimId}`;
  const entropyDigest = `offchain_server_csprng:${params.claimId}`;

  return {
    pullId: params.pullId,
    machineId: "daily_capsule",
    poolId,
    batchNumber: 1,
    slotIndex: params.slotIndex,
    card: params.card,
    salt,
    slotCommitment,
    entropyDigest,
    payerWallet: params.walletLower,
    ownerWallet: params.walletLower,
    packPriceUsdc: 0,
    buybackRate: 0,
    buybackValueUsdc: 0,
    buybackExpiresAt: params.createdAt,
    status: "OWNED",
    ownershipState: "OWNED",
    isDemoSponsored: false,
    fundingSource: "FREE_DAILY",
    arcPayment: {
      payer: params.walletLower,
      recipient: ZERO_ADDRESS,
      amountUsdc: 0,
      txHash: `daily_free:${params.claimId}`,
      blockNumber: 0,
      blockHash: `0x${"0".repeat(64)}`,
      explorerUrl: "",
      sponsored: false,
    },
    createdAt: params.createdAt,
  };
}

export async function getDailyStatusSql(
  pool: Pool,
  wallet: string,
  nowOverride?: Date,
): Promise<DailyStatusDTO> {
  const walletLower = wallet.trim().toLowerCase();
  const timeRes = await pool.query<{ today_utc: string; yesterday_utc: string }>(
    `
    SELECT
      to_char((COALESCE($1::timestamptz, NOW()) AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS today_utc,
      to_char(((COALESCE($1::timestamptz, NOW()) AT TIME ZONE 'UTC')::date - INTERVAL '1 day')::date, 'YYYY-MM-DD') AS yesterday_utc
    `,
    [nowOverride ? nowOverride.toISOString() : null],
  );
  const todayUtc = timeRes.rows[0].today_utc;
  const yesterdayUtc = timeRes.rows[0].yesterday_utc;

  const [streakRes, claimRes] = await Promise.all([
    pool.query<{
      current_streak: number;
      longest_streak: number;
      total_claims: number;
      last_claim_day_utc: string | null;
    }>(
      `
      SELECT
        current_streak,
        longest_streak,
        total_claims,
        to_char(last_claim_day_utc, 'YYYY-MM-DD') AS last_claim_day_utc
      FROM sealpack_daily_streaks
      WHERE wallet_address = $1
      `,
      [walletLower],
    ),
    pool.query<{
      claim_id: string;
      card_instance_id: string;
      streak_day: number;
      xp_awarded: number;
      created_at: Date | string;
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
      image_url: string | null;
      pool_copies: number;
    }>(
      `
      SELECT
        dc.claim_id, dc.card_instance_id, dc.streak_day, dc.xp_awarded, dc.created_at,
        ci.card_definition_id, ci.machine_id,
        cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
      FROM sealpack_daily_claims dc
      JOIN sealpack_card_instances ci ON ci.card_instance_id = dc.card_instance_id
      JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
      WHERE dc.wallet_address = $1 AND dc.claim_day_utc = $2::date
      LIMIT 1
      `,
      [walletLower, todayUtc],
    ),
  ]);

  const sRow = streakRes.rows[0];
  const lastDay = sRow?.last_claim_day_utc ?? null;
  const currentStreak =
    sRow && (lastDay === todayUtc || lastDay === yesterdayUtc) ? Math.max(0, Number(sRow.current_streak || 0)) : 0;
  const longestStreak = Math.max(currentStreak, Number(sRow?.longest_streak || 0));
  const totalClaims = Number(sRow?.total_claims || 0);
  const cRow = claimRes.rows[0];

  return {
    wallet: walletLower,
    todayUtc,
    nextResetUtcIso: getNextResetUtcIso(todayUtc),
    claimedToday: Boolean(cRow),
    currentStreak,
    longestStreak,
    totalClaims,
    nextStreakMilestone: computeNextStreakMilestone(currentStreak),
    todayClaim: cRow
      ? {
          claimId: cRow.claim_id,
          cardInstanceId: cRow.card_instance_id,
          streakDay: Number(cRow.streak_day),
          xpAwarded: Number(cRow.xp_awarded),
          claimedAt: iso(cRow.created_at)!,
          card: buildCardTemplateFromRow(cRow),
        }
      : null,
  };
}

type DailyClaimRow = {
  claim_id: string;
  claim_day_utc: string;
  card_instance_id: string;
  streak_day: number;
  xp_awarded: number;
  idempotency_key: string | null;
  created_at: Date | string;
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
  image_url: string | null;
  pool_copies: number;
  legacy_record: PullRecord;
  current_streak: number | null;
  longest_streak: number | null;
  total_claims: number | null;
};

async function fetchDailyClaimRowTx(
  client: PoolClient,
  walletLower: string,
  filter: { todayUtc: string } | { idempotencyKey: string },
): Promise<DailyClaimRow | null> {
  const byIdem = "idempotencyKey" in filter;
  const res = await client.query<DailyClaimRow>(
    `
    SELECT
      dc.claim_id, to_char(dc.claim_day_utc, 'YYYY-MM-DD') AS claim_day_utc,
      dc.card_instance_id, dc.streak_day, dc.xp_awarded, dc.idempotency_key, dc.created_at,
      ci.card_definition_id, ci.machine_id,
      cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies,
      sp.record AS legacy_record,
      ds.current_streak, ds.longest_streak, ds.total_claims
    FROM sealpack_daily_claims dc
    JOIN sealpack_card_instances ci ON ci.card_instance_id = dc.card_instance_id
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
    LEFT JOIN sealpack_daily_streaks ds ON ds.wallet_address = dc.wallet_address
    WHERE dc.wallet_address = $1 AND ${byIdem ? "dc.idempotency_key = $2" : "dc.claim_day_utc = $2::date"}
    LIMIT 1
    `,
    [walletLower, byIdem ? filter.idempotencyKey : filter.todayUtc],
  );
  return res.rows[0] ?? null;
}

function buildExistingClaimResult(
  walletLower: string,
  row: DailyClaimRow,
  todayUtc: string,
  nextResetUtcIso: string,
  todayRow: DailyClaimRow | null,
): { result: DailyClaimResultDTO; idempotencyKey: string | null } {
  const streakDay = Number(row.streak_day);
  const currentStreak = Math.max(
    todayRow ? Number(todayRow.streak_day) : streakDay,
    Number(row.current_streak ?? streakDay),
  );
  const longestStreak = Math.max(currentStreak, Number(row.longest_streak ?? streakDay));
  const totalClaims = Math.max(1, Number(row.total_claims ?? 1));
  const todayStatusSource = row.claim_day_utc === todayUtc ? row : todayRow;

  const status: DailyStatusDTO = {
    wallet: walletLower,
    todayUtc,
    nextResetUtcIso,
    claimedToday: Boolean(todayStatusSource),
    currentStreak,
    longestStreak,
    totalClaims,
    nextStreakMilestone: computeNextStreakMilestone(currentStreak),
    todayClaim: todayStatusSource
      ? {
          claimId: todayStatusSource.claim_id,
          cardInstanceId: todayStatusSource.card_instance_id,
          streakDay: Number(todayStatusSource.streak_day),
          xpAwarded: Number(todayStatusSource.xp_awarded),
          claimedAt: iso(todayStatusSource.created_at)!,
          card: buildCardTemplateFromRow(todayStatusSource),
        }
      : null,
  };

  return {
    idempotencyKey: row.idempotency_key ?? null,
    result: {
      claimId: row.claim_id,
      claimDayUtc: row.claim_day_utc,
      streakDay,
      longestStreak,
      totalClaims,
      xpAwarded: Number(row.xp_awarded),
      idempotentReplay: true,
      pull: row.legacy_record,
      status,
    },
  };
}

async function resolveExistingDailyClaimTx(
  client: PoolClient,
  walletLower: string,
  todayUtc: string,
  nextResetUtcIso: string,
  cleanIdemKey: string | null,
): Promise<{ result: DailyClaimResultDTO; idempotencyKey: string | null; matchedByIdem: boolean } | null> {
  if (cleanIdemKey) {
    const byIdemRow = await fetchDailyClaimRowTx(client, walletLower, { idempotencyKey: cleanIdemKey });
    if (byIdemRow) {
      const todayRow =
        byIdemRow.claim_day_utc === todayUtc
          ? byIdemRow
          : await fetchDailyClaimRowTx(client, walletLower, { todayUtc });
      return {
        ...buildExistingClaimResult(walletLower, byIdemRow, todayUtc, nextResetUtcIso, todayRow),
        matchedByIdem: true,
      };
    }
  }

  const todayRow = await fetchDailyClaimRowTx(client, walletLower, { todayUtc });
  if (!todayRow) return null;
  return {
    ...buildExistingClaimResult(walletLower, todayRow, todayUtc, nextResetUtcIso, todayRow),
    matchedByIdem: false,
  };
}

export async function claimDailyFreePackSql(
  client: PoolClient,
  params: { wallet: string; nowOverride?: Date; idempotencyKey?: string | null },
  _netCfg: NetworkRuntimeConfig = getNetworkConfig(),
): Promise<DailyClaimResultDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  const cleanIdemKey = sanitizeIdempotencyKey(params.idempotencyKey);
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`daily_claim:${walletLower}`]);

  const timeRes = await client.query<{
    today_utc: string;
    yesterday_utc: string;
    now_iso: string;
  }>(
    `
    SELECT
      to_char((COALESCE($1::timestamptz, NOW()) AT TIME ZONE 'UTC')::date, 'YYYY-MM-DD') AS today_utc,
      to_char(((COALESCE($1::timestamptz, NOW()) AT TIME ZONE 'UTC')::date - INTERVAL '1 day')::date, 'YYYY-MM-DD') AS yesterday_utc,
      to_char(COALESCE($1::timestamptz, NOW()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS now_iso
    `,
    [params.nowOverride ? params.nowOverride.toISOString() : null],
  );
  const todayUtc = timeRes.rows[0].today_utc;
  const yesterdayUtc = timeRes.rows[0].yesterday_utc;
  const nowIso = timeRes.rows[0].now_iso;
  const nextResetUtcIso = getNextResetUtcIso(todayUtc);

  const existing = await resolveExistingDailyClaimTx(client, walletLower, todayUtc, nextResetUtcIso, cleanIdemKey);
  if (existing) {
    if (existing.matchedByIdem && cleanIdemKey && existing.idempotencyKey === cleanIdemKey) {
      return existing.result;
    }
    throw new DailyAlreadyClaimedError(todayUtc, nextResetUtcIso, existing.result.status);
  }

  const streakRes = await client.query<{
    current_streak: number;
    longest_streak: number;
    total_claims: number;
    last_claim_day_utc: string | null;
  }>(
    `
    SELECT
      current_streak,
      longest_streak,
      total_claims,
      to_char(last_claim_day_utc, 'YYYY-MM-DD') AS last_claim_day_utc
    FROM sealpack_daily_streaks
    WHERE wallet_address = $1
    FOR UPDATE
    `,
    [walletLower],
  );
  const prev = streakRes.rows[0];
  const streakDay =
    prev && prev.last_claim_day_utc === yesterdayUtc ? Math.max(1, Number(prev.current_streak || 0) + 1) : 1;
  const longestStreak = Math.max(streakDay, Number(prev?.longest_streak || 0));
  const totalClaims = Number(prev?.total_claims || 0) + 1;
  const xpAwarded = computeDailyClaimXp(streakDay);

  const card = drawDailyCapsuleCard();
  const compactDay = todayUtc.replace(/-/g, "");
  const suffix = randomBytes(4).toString("hex");
  const claimId = `dclaim_${compactDay}_${suffix}`;
  const pullId = `dpull_${compactDay}_${suffix}`;

  const pull = buildDailyPullRecord({
    claimId,
    pullId,
    walletLower,
    slotIndex: totalClaims,
    card,
    createdAt: nowIso,
  });

  const receiptSha = createHash("sha256")
    .update(
      JSON.stringify({
        schema: "sealpack.daily-free.v1",
        claimId,
        pullId,
        wallet: walletLower,
        claimDayUtc: todayUtc,
        cardId: card.id,
        slotCommitment: pull.slotCommitment,
      }),
    )
    .digest("hex");

  await client.query(
    `
    INSERT INTO sealpack_pulls (
      pull_id, machine_id, pool_id, batch_number, slot_index,
      card_id, card_rarity, card_fmv_usdc,
      owner_wallet, payer_wallet, status, buyback_value_usdc,
      arc_tx_hash, record, created_at, bought_back_at
    )
    VALUES ($1, $2, $3, 1, $4, $5, $6, 0, $7, $7, 'OWNED', 0, $8, $9::jsonb, $10::timestamptz, NULL)
    `,
    [
      pull.pullId,
      "daily_capsule",
      pull.poolId,
      pull.slotIndex,
      card.id,
      card.rarity,
      walletLower,
      pull.arcPayment.txHash,
      JSON.stringify(pull),
      nowIso,
    ],
  );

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
      receipt_content_sha256, walrus_blob_id, walrus_blob_sha256,
      revealed_at, updated_at
    )
    VALUES (
      $1, $1, 'DAILY_FREE', 'daily_capsule', $2,
      'daily_capsule', $3, 1, $4, $4, $5,
      0, 0, 0, $6::timestamptz,
      $7, $7, 'OWNED', 'NONE',
      $8, 'SealPack Grading (SPG)', $9, $10, $11, 2026, 'OFFCHAIN_COLLECTIBLE',
      FALSE, 'FREE_DAILY',
      $12, NULL, $13, $14, $15,
      $16, NULL, NULL,
      $6::timestamptz, NOW()
    )
    `,
    [
      pull.pullId,
      card.id,
      pull.poolId,
      pull.slotIndex,
      card.rarity,
      nowIso,
      walletLower,
      deriveVaultId(pull.pullId),
      deriveGradingId(pull.pullId),
      deriveGenericGrade(card.grade),
      deriveParallelLabel(card.rarity),
      pull.arcPayment.txHash,
      pull.slotCommitment,
      pull.entropyDigest,
      pull.salt,
      receiptSha,
    ],
  );

  await client.query(
    `
    INSERT INTO sealpack_ownership_events (
      event_id, card_instance_id, event_type, from_state, to_state,
      from_wallet, to_wallet, arc_tx_hash, metadata, created_at
    )
    VALUES ($1, $2, 'REVEALED', NULL, 'OWNED', NULL, $3, $4, $5::jsonb, $6::timestamptz)
    ON CONFLICT (event_id) DO NOTHING
    `,
    [
      `evt_rev_${pull.pullId}`,
      pull.pullId,
      walletLower,
      pull.arcPayment.txHash,
      JSON.stringify({ originType: "DAILY_FREE", claimDayUtc: todayUtc, streakDay }),
      nowIso,
    ],
  );

  try {
    await client.query(
      `
      INSERT INTO sealpack_daily_claims (
        claim_id, wallet_address, claim_day_utc, card_instance_id, streak_day, xp_awarded, idempotency_key, created_at
      )
      VALUES ($1, $2, $3::date, $4, $5, $6, $7, $8::timestamptz)
      `,
      [claimId, walletLower, todayUtc, pull.pullId, streakDay, xpAwarded, cleanIdemKey, nowIso],
    );
  } catch (err: unknown) {
    if ((err as { code?: string })?.code === "23505") {
      throw new DailyAlreadyClaimedError(todayUtc, nextResetUtcIso);
    }
    throw err;
  }

  await client.query(
    `
    INSERT INTO sealpack_daily_streaks (
      wallet_address, current_streak, longest_streak, total_claims, last_claim_day_utc, updated_at
    )
    VALUES ($1, $2, $3, $4, $5::date, NOW())
    ON CONFLICT (wallet_address) DO UPDATE SET
      current_streak = EXCLUDED.current_streak,
      longest_streak = GREATEST(sealpack_daily_streaks.longest_streak, EXCLUDED.longest_streak),
      total_claims = sealpack_daily_streaks.total_claims + 1,
      last_claim_day_utc = EXCLUDED.last_claim_day_utc,
      updated_at = NOW()
    `,
    [walletLower, streakDay, longestStreak, totalClaims, todayUtc],
  );

  await recordProgressionEventTx(client, {
    wallet: walletLower,
    eventType: "DAILY_FREE_CLAIMED",
    entityType: "daily_claim",
    entityId: todayUtc,
    xpDelta: xpAwarded,
    idempotencyKey: `daily_free_claim:${walletLower}:${todayUtc}`,
    payload: { claimId, streakDay, cardId: card.id, cardInstanceId: pull.pullId },
    createdAt: nowIso,
  });

  await syncAutoUnlockedCosmeticsTx(client, walletLower);

  const status: DailyStatusDTO = {
    wallet: walletLower,
    todayUtc,
    nextResetUtcIso,
    claimedToday: true,
    currentStreak: streakDay,
    longestStreak,
    totalClaims,
    nextStreakMilestone: computeNextStreakMilestone(streakDay),
    todayClaim: {
      claimId,
      cardInstanceId: pull.pullId,
      streakDay,
      xpAwarded,
      claimedAt: nowIso,
      card,
    },
  };

  return {
    claimId,
    claimDayUtc: todayUtc,
    streakDay,
    longestStreak,
    totalClaims,
    xpAwarded,
    pull,
    status,
  };
}

export async function getMyShowcaseSettingsSql(pool: Pool, wallet: string): Promise<ShowcaseSettingsDTO> {
  const walletLower = wallet.trim().toLowerCase();
  const res = await pool.query<{
    is_public: boolean;
    display_name: string | null;
    bio: string | null;
    featured_card_ids: string[];
    updated_at: Date | string;
  }>(
    `
    SELECT is_public, display_name, bio, featured_card_ids, updated_at
    FROM sealpack_collector_profiles
    WHERE wallet_address = $1
    `,
    [walletLower],
  );
  const row = res.rows[0];
  return {
    wallet: walletLower,
    isPublic: Boolean(row?.is_public ?? false),
    displayName: row?.display_name ?? "",
    bio: row?.bio ?? "",
    featuredCardIds: Array.isArray(row?.featured_card_ids) ? row.featured_card_ids.map(String) : [],
    updatedAt: iso(row?.updated_at) ?? null,
  };
}

export async function updateMyShowcaseSettingsSql(
  client: PoolClient,
  params: {
    wallet: string;
    isPublic: boolean;
    displayName?: string;
    bio?: string;
    featuredCardIds?: string[];
  },
): Promise<ShowcaseSettingsDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  if (typeof params.isPublic !== "boolean") {
    throw new ShowcaseValidationError("isPublic must be a boolean.");
  }

  const featuredCardIds = normalizeFeaturedCardIds(params.featuredCardIds);
  const displayName = sanitizeShowcaseText(params.displayName, 32);
  const bio = sanitizeShowcaseText(params.bio, 160);

  if (featuredCardIds.length > 0) {
    const ownedRes = await client.query<{
      card_instance_id: string;
      current_owner_wallet: string | null;
      ownership_state: string;
    }>(
      `
      SELECT card_instance_id, current_owner_wallet, ownership_state
      FROM sealpack_card_instances
      WHERE card_instance_id = ANY($1::text[])
      ORDER BY card_instance_id ASC
      FOR SHARE
      `,
      [featuredCardIds],
    );
    const byId = new Map(ownedRes.rows.map((r) => [r.card_instance_id, r]));
    for (const id of featuredCardIds) {
      const row = byId.get(id);
      if (!row || row.current_owner_wallet !== walletLower || row.ownership_state !== "OWNED") {
        throw new ShowcaseValidationError(
          `Featured slab ${id} is not currently OWNED by wallet ${walletLower}.`,
        );
      }
    }
  }

  const upsertRes = await client.query<{ updated_at: Date | string }>(
    `
    INSERT INTO sealpack_collector_profiles (
      wallet_address, is_public, display_name, bio, featured_card_ids, updated_at
    )
    VALUES ($1, $2, $3, $4, $5::jsonb, NOW())
    ON CONFLICT (wallet_address) DO UPDATE SET
      is_public = EXCLUDED.is_public,
      display_name = EXCLUDED.display_name,
      bio = EXCLUDED.bio,
      featured_card_ids = EXCLUDED.featured_card_ids,
      updated_at = NOW()
    RETURNING updated_at
    `,
    [walletLower, params.isPublic, displayName, bio, JSON.stringify(featuredCardIds)],
  );

  return {
    wallet: walletLower,
    isPublic: params.isPublic,
    displayName,
    bio,
    featuredCardIds,
    updatedAt: iso(upsertRes.rows[0]?.updated_at) ?? new Date().toISOString(),
  };
}

export async function getPublicShowcaseSql(
  pool: Pool,
  _withTx: <T>(fn: (c: PoolClient) => Promise<T>) => Promise<T>,
  params: { targetWallet: string; viewerWallet?: string | null },
): Promise<PublicShowcaseDTO | null> {
  const targetLower = params.targetWallet.trim().toLowerCase();
  const viewerLower = params.viewerWallet ? params.viewerWallet.trim().toLowerCase() : null;

  const profileRes = await pool.query<{
    is_public: boolean;
    display_name: string | null;
    bio: string | null;
    featured_card_ids: string[];
    updated_at: Date | string;
  }>(
    `
    SELECT is_public, display_name, bio, featured_card_ids, updated_at
    FROM sealpack_collector_profiles
    WHERE wallet_address = $1
    `,
    [targetLower],
  );
  const profile = profileRes.rows[0];
  const isOwner = viewerLower === targetLower;
  const isPublic = Boolean(profile?.is_public);
  if (!isPublic && !isOwner) {
    return null;
  }

  const pinnedIds = Array.isArray(profile?.featured_card_ids) ? profile.featured_card_ids.map(String) : [];

  const [xpRes, cosmeticsRes, binder, dailyStatus, featuredRows, duelStandingRes, recentDuelsRes] = await Promise.all([
    pool.query<{ total_xp: number }>(`SELECT total_xp FROM sealpack_player_xp WHERE wallet = $1`, [targetLower]),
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
      [targetLower],
    ),
    getBinderDataSql(pool, targetLower, { includeHistorical: isOwner }),
    getDailyStatusSql(pool, targetLower),
    pinnedIds.length > 0
      ? pool.query<{
          card_instance_id: string;
          collection_id: string;
          card_definition_id: string;
          machine_id: string;
          serial_number: number;
          funding_source: CardFundingSource;
          revealed_at: Date | string;
          walrus_blob_id: string | null;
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
            ci.card_instance_id, ci.collection_id, ci.card_definition_id, ci.machine_id,
            ci.serial_number, ci.funding_source, ci.revealed_at, ci.walrus_blob_id,
            cc.name, cc.set_name, cc.rarity, cc.grade, cc.fmv_usdc::text, cc.edition, cc.tagline, cc.artwork_id, cc.image_url, cc.pool_copies
          FROM sealpack_card_instances ci
          JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
          WHERE ci.card_instance_id = ANY($1::text[])
            AND ci.current_owner_wallet = $2
            AND ci.ownership_state = 'OWNED'
          `,
          [pinnedIds, targetLower],
        )
      : Promise.resolve({ rows: [] }),
    pool.query<{
      season_id: string;
      rating: number;
      peak_rating: number;
      wins: number;
      losses: number;
      draws: number;
      defenses_won: number;
      win_streak: number;
      best_win_streak: number;
    }>(
      `
      SELECT season_id, rating, peak_rating, wins, losses, draws, defenses_won, win_streak, best_win_streak
      FROM sealpack_duel_standings
      WHERE season_id = 'S1'
        AND wallet_address = $1
        AND (wins + losses + draws + defenses_won) > 0
      `,
      [targetLower],
    ),
    pool.query<{
      duel_id: string;
      mode: "RANKED_PVP" | "RANKED_BOT";
      outcome: "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
      challenger_wallet: string;
      defender_wallet: string;
      defender_is_bot: boolean;
      rating_delta: number;
      challenger_lane_wins: number;
      defender_lane_wins: number;
      created_at: Date | string;
    }>(
      `
      SELECT
        duel_id, mode, outcome, challenger_wallet, defender_wallet, defender_is_bot,
        rating_delta, challenger_lane_wins, defender_lane_wins, created_at
      FROM sealpack_duels
      WHERE mode IN ('RANKED_PVP', 'RANKED_BOT')
        AND (challenger_wallet = $1 OR defender_wallet = $1)
      ORDER BY created_at DESC
      LIMIT 5
      `,
      [targetLower],
    ),
  ]);

  const xp = computeLevelV1(xpRes.rows[0]?.total_xp ?? 0);
  const score = binder.score;
  const hasEquippedFrame = cosmeticsRes.rows.some((c) => c.kind === "FRAME" && c.equipped);
  const hasEquippedBadge = cosmeticsRes.rows.some((c) => c.kind === "BADGE" && c.equipped);
  const cosmetics: CosmeticItemDTO[] = cosmeticsRes.rows.map((c) => ({
    cosmeticId: c.cosmetic_id,
    kind: c.kind,
    name: c.name,
    description: c.description,
    cssClass: c.css_class,
    unlockRuleType: c.unlock_rule_type,
    unlockThreshold: c.unlock_threshold,
    unlockRef: c.unlock_ref,
    unlocked:
      c.unlocked ||
      c.unlock_rule_type === "DEFAULT" ||
      (c.unlock_rule_type === "LEVEL" && xp.level >= c.unlock_threshold) ||
      (c.unlock_rule_type === "COLLECTION_SCORE" && score.totalScore >= c.unlock_threshold),
    equipped:
      c.equipped ||
      (!hasEquippedFrame && c.cosmetic_id === "frame_default") ||
      (!hasEquippedBadge && c.cosmetic_id === "badge_genesis_collector"),
  }));
  const equippedFrame = cosmetics.find((c) => c.kind === "FRAME" && c.equipped) || null;
  const equippedBadge = cosmetics.find((c) => c.kind === "BADGE" && c.equipped) || null;

  const rowMap = new Map(featuredRows.rows.map((r) => [r.card_instance_id, r]));
  const featuredCards: PublicShowcaseCardDTO[] = [];
  for (const id of pinnedIds) {
    const r = rowMap.get(id);
    if (!r) continue;
    featuredCards.push({
      cardInstanceId: r.card_instance_id,
      collectionId: r.collection_id,
      card: buildCardTemplateFromRow(r),
      serialNumber: Number(r.serial_number || 1),
      fundingSource: r.funding_source,
      revealedAt: iso(r.revealed_at)!,
      walrusBlobId: r.walrus_blob_id,
    });
  }

  const milestoneSets = binder.collections.filter((c) => c.countsTowardSetMilestones);
  const totalMilestoneTarget = milestoneSets.reduce((acc, s) => acc + s.totalCards, 0);
  const totalMilestoneOwned = milestoneSets.reduce((acc, s) => acc + s.uniqueOwned, 0);
  const binderCompletionPct =
    totalMilestoneTarget > 0 ? Math.round((totalMilestoneOwned / totalMilestoneTarget) * 1000) / 10 : 0;
  const completedBindersCount = milestoneSets.filter((s) => s.uniqueOwned >= s.totalCards && s.totalCards > 0).length;

  const stRow = duelStandingRes.rows[0];
  const duelProfile: PublicShowcaseDuelProfileDTO | null =
    stRow || recentDuelsRes.rows.length > 0
      ? {
          seasonId: stRow?.season_id || "S1",
          rating: Number(stRow?.rating ?? 1000),
          peakRating: Number(stRow?.peak_rating ?? 1000),
          tier: computeDuelTier(Number(stRow?.rating ?? 1000)),
          wins: Number(stRow?.wins ?? 0),
          losses: Number(stRow?.losses ?? 0),
          draws: Number(stRow?.draws ?? 0),
          defensesWon: Number(stRow?.defenses_won ?? 0),
          winStreak: Number(stRow?.win_streak ?? 0),
          bestWinStreak: Number(stRow?.best_win_streak ?? 0),
          recentDuels: recentDuelsRes.rows.map((d) => {
            const isChallenger = d.challenger_wallet === targetLower;
            return {
              duelId: d.duel_id,
              mode: d.mode,
              outcome: d.outcome,
              role: isChallenger ? "CHALLENGER" : "DEFENDER",
              opponentWallet: isChallenger ? d.defender_wallet : d.challenger_wallet,
              opponentIsBot: Boolean(d.defender_is_bot),
              ratingDelta: isChallenger ? Number(d.rating_delta) : 0,
              challengerLaneWins: Number(d.challenger_lane_wins),
              defenderLaneWins: Number(d.defender_lane_wins),
              createdAt: iso(d.created_at)!,
            };
          }),
        }
      : null;

  return {
    wallet: targetLower,
    displayName: profile?.display_name || "",
    bio: profile?.bio || "",
    isPublic,
    isOwnerPreview: !isPublic && isOwner,
    updatedAt: iso(profile?.updated_at) ?? null,
    stats: {
      level: xp.level,
      totalXp: xp.totalXp,
      collectionScoreV1: score.totalScore,
      ownedSlabsCount: score.ownedTotalCount,
      uniqueCardsOwned: score.ownedUniqueCount,
      binderCompletionPct,
      completedBindersCount,
      currentStreak: dailyStatus.currentStreak,
      longestStreak: dailyStatus.longestStreak,
    },
    equippedFrame,
    equippedBadge,
    featuredCards,
    duelProfile,
  };
}

export async function getRetentionMetricsSql(pool: Pool): Promise<RetentionMetricsDTO> {
  const [activityRes, dailyRes, paidRes, binderRes, tradesRes] = await Promise.all([
    pool.query<{
      active_wallets_total: number;
      d1_eligible: number;
      d1_retained: number;
      d7_eligible: number;
      d7_retained: number;
      returning_any_day: number;
      returning_no_spend_wallets: number;
    }>(
      `
      WITH promo_only_wallets AS (
        SELECT DISTINCT wallet
        FROM sealpack_wallet_sessions
        WHERE auth_mode = 'promo'
          AND wallet NOT IN (
            SELECT wallet FROM sealpack_wallet_sessions WHERE auth_mode = 'wallet'
          )
      ),
      activity_days AS (
        SELECT initial_owner_wallet AS wallet, (revealed_at AT TIME ZONE 'UTC')::date AS day_utc
        FROM sealpack_card_instances
        WHERE initial_owner_wallet <> $1
          AND initial_owner_wallet NOT IN (SELECT wallet FROM promo_only_wallets)
        UNION
        SELECT wallet_address AS wallet, claim_day_utc AS day_utc
        FROM sealpack_daily_claims
        WHERE wallet_address <> $1
          AND wallet_address NOT IN (SELECT wallet FROM promo_only_wallets)
        UNION
        SELECT wallet, (created_at AT TIME ZONE 'UTC')::date AS day_utc
        FROM sealpack_progression_events
        WHERE wallet <> $1
          AND wallet NOT IN (SELECT wallet FROM promo_only_wallets)
        UNION
        SELECT proposer_wallet AS wallet, (created_at AT TIME ZONE 'UTC')::date AS day_utc
        FROM sealpack_trades
        WHERE proposer_wallet <> $1
          AND proposer_wallet NOT IN (SELECT wallet FROM promo_only_wallets)
        UNION
        SELECT counterparty_wallet AS wallet, (COALESCE(settled_at, created_at) AT TIME ZONE 'UTC')::date AS day_utc
        FROM sealpack_trades
        WHERE status = 'ACCEPTED'
          AND counterparty_wallet <> $1
          AND counterparty_wallet NOT IN (SELECT wallet FROM promo_only_wallets)
      ),
      paid_wallets AS (
        SELECT DISTINCT LOWER(sp.payer_wallet) AS wallet
        FROM sealpack_card_instances ci
        JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
        WHERE ci.funding_source = 'REAL_USDC' AND LOWER(sp.payer_wallet) <> $1
        UNION
        SELECT DISTINCT wallet
        FROM sealpack_battle_participants
        WHERE is_bot = FALSE AND funding_source = 'REAL_USDC' AND wallet <> $1
        UNION
        SELECT DISTINCT wallet
        FROM sealpack_progression_events
        WHERE event_type = 'VAULT_CONTRIBUTED'
          AND COALESCE((payload->>'sponsored')::boolean, FALSE) = FALSE
          AND wallet <> $1
        UNION
        SELECT DISTINCT sender_wallet AS wallet
        FROM sealpack_gifts
        WHERE sponsored = FALSE
          AND status NOT IN ('CANCELLED', 'EXPIRED', 'REFUNDED')
          AND sender_wallet <> $1
      ),
      wallet_span AS (
        SELECT
          ad.wallet,
          ad.day_utc,
          MIN(ad.day_utc) OVER (PARTITION BY ad.wallet) AS first_day
        FROM activity_days ad
      ),
      wallet_first AS (
        SELECT
          ws.wallet,
          MIN(ws.first_day) AS first_day,
          MAX(ws.day_utc) AS last_day,
          COUNT(DISTINCT ws.day_utc)::int AS active_days,
          BOOL_OR(ws.day_utc = ws.first_day + 1) AS hit_d1,
          BOOL_OR(ws.day_utc = ws.first_day + 7) AS hit_d7,
          (pw.wallet IS NOT NULL) AS has_real_spend
        FROM wallet_span ws
        LEFT JOIN paid_wallets pw ON pw.wallet = ws.wallet
        GROUP BY ws.wallet, pw.wallet
      )
      SELECT
        COUNT(*)::int AS active_wallets_total,
        COUNT(*) FILTER (WHERE ((NOW() AT TIME ZONE 'UTC')::date - wf.first_day) >= 2)::int AS d1_eligible,
        COUNT(*) FILTER (
          WHERE ((NOW() AT TIME ZONE 'UTC')::date - wf.first_day) >= 2
            AND wf.hit_d1
        )::int AS d1_retained,
        COUNT(*) FILTER (WHERE ((NOW() AT TIME ZONE 'UTC')::date - wf.first_day) >= 8)::int AS d7_eligible,
        COUNT(*) FILTER (
          WHERE ((NOW() AT TIME ZONE 'UTC')::date - wf.first_day) >= 8
            AND wf.hit_d7
        )::int AS d7_retained,
        COUNT(*) FILTER (
          WHERE ((NOW() AT TIME ZONE 'UTC')::date - wf.first_day) >= 2
            AND wf.last_day > wf.first_day
        )::int AS returning_any_day,
        COUNT(*) FILTER (WHERE wf.active_days >= 2 AND wf.has_real_spend = FALSE)::int AS returning_no_spend_wallets
      FROM wallet_first wf
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ daily_wallets: number; total_claims: number }>(
      `
      SELECT COUNT(DISTINCT wallet_address)::int AS daily_wallets, COUNT(*)::int AS total_claims
      FROM sealpack_daily_claims
      WHERE wallet_address <> $1
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{
      held_count: number;
      withdrawn_count: number;
      bought_back_count: number;
      pack_held_count: number;
      pack_bb_count: number;
      matured_held_count: number;
      matured_bb_count: number;
    }>(
      `
      SELECT
        COUNT(*) FILTER (WHERE ownership_state IN ('OWNED', 'TRADE_PENDING', 'WITHDRAW_PENDING', 'WITHDRAWN'))::int AS held_count,
        COUNT(*) FILTER (WHERE ownership_state = 'WITHDRAWN')::int AS withdrawn_count,
        COUNT(*) FILTER (WHERE ownership_state IN ('BOUGHT_BACK', 'BUYBACK_PENDING'))::int AS bought_back_count,
        COUNT(*) FILTER (WHERE origin_type = 'PACK_PULL' AND ownership_state IN ('OWNED', 'TRADE_PENDING', 'WITHDRAW_PENDING', 'WITHDRAWN'))::int AS pack_held_count,
        COUNT(*) FILTER (WHERE origin_type = 'PACK_PULL' AND ownership_state IN ('BOUGHT_BACK', 'BUYBACK_PENDING'))::int AS pack_bb_count,
        COUNT(*) FILTER (WHERE buyback_expires_at < NOW() AND ownership_state IN ('OWNED', 'TRADE_PENDING', 'WITHDRAW_PENDING', 'WITHDRAWN'))::int AS matured_held_count,
        COUNT(*) FILTER (WHERE buyback_expires_at < NOW() AND ownership_state IN ('BOUGHT_BACK', 'BUYBACK_PENDING'))::int AS matured_bb_count
      FROM sealpack_card_instances
      WHERE funding_source = 'REAL_USDC'
        AND COALESCE(current_owner_wallet, '') <> $1
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ completed_binders: number }>(
      `
      SELECT COUNT(*)::int AS completed_binders
      FROM (
        SELECT ci.current_owner_wallet, ci.collection_id
        FROM sealpack_card_instances ci
        JOIN sealpack_collections c ON c.collection_id = ci.collection_id
        WHERE ci.ownership_state = 'OWNED'
          AND ci.current_owner_wallet IS NOT NULL
          AND ci.current_owner_wallet <> $1
          AND c.counts_toward_set_milestones = TRUE
        GROUP BY ci.current_owner_wallet, ci.collection_id, c.total_cards
        HAVING COUNT(DISTINCT ci.card_definition_id) >= c.total_cards
      ) completed
      `,
      [HOUSE_BOT_WALLET],
    ),
    pool.query<{ accepted_trades: number }>(
      `SELECT COUNT(*)::int AS accepted_trades FROM sealpack_trades WHERE status = 'ACCEPTED'`,
    ),
  ]);

  const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
  const act = activityRes.rows[0];
  const activeWalletsTotal = Number(act?.active_wallets_total ?? 0);
  const d1Elig = Number(act?.d1_eligible ?? 0);
  const d1Ret = Number(act?.d1_retained ?? 0);
  const d7Elig = Number(act?.d7_eligible ?? 0);
  const d7Ret = Number(act?.d7_retained ?? 0);
  const retAny = Number(act?.returning_any_day ?? 0);

  const p = paidRes.rows[0];
  const paidHeld = Number(p?.held_count ?? 0);
  const paidWithdrawn = Number(p?.withdrawn_count ?? 0);
  const paidBb = Number(p?.bought_back_count ?? 0);
  const packHeld = Number(p?.pack_held_count ?? 0);
  const packBb = Number(p?.pack_bb_count ?? 0);
  const maturedHeld = Number(p?.matured_held_count ?? 0);
  const maturedBb = Number(p?.matured_bb_count ?? 0);
  const maturedTotal = maturedHeld + maturedBb;
  const acceptedTrades = Number(tradesRes.rows[0]?.accepted_trades ?? 0);

  return {
    generatedAt: new Date().toISOString(),
    activeWalletsTotal,
    dailyClaimWalletsTotal: Number(dailyRes.rows[0]?.daily_wallets ?? 0),
    totalDailyClaims: Number(dailyRes.rows[0]?.total_claims ?? 0),
    d1EligibleWallets: d1Elig,
    d1RetentionPct: pct(d1Ret, d1Elig),
    d7EligibleWallets: d7Elig,
    d7RetentionPct: pct(d7Ret, d7Elig),
    returningAnyDayPct: pct(retAny, d1Elig),
    returningNoSpendWallets: Number(act?.returning_no_spend_wallets ?? 0),
    paidCardsHeldCount: paidHeld,
    paidCardsWithdrawnCount: paidWithdrawn,
    paidCardsBoughtBackCount: paidBb,
    holdRatioPct: pct(paidHeld, paidHeld + paidBb),
    packPullHoldRatioPct: pct(packHeld, packHeld + packBb),
    maturedPaidCardsCount: maturedTotal,
    maturedHoldRatioPct: pct(maturedHeld, maturedTotal),
    completedBindersCount: Number(binderRes.rows[0]?.completed_binders ?? 0),
    acceptedP2pTradesCount: acceptedTrades,
    p2pSwapsPerActiveUser:
      activeWalletsTotal > 0 ? Math.round((acceptedTrades / activeWalletsTotal) * 100) / 100 : 0,
  };
}
