import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { RarityTier } from "../catalog/cards.js";
import {
  buildCardSnapshotFromCatalog,
  buildDeckAdvisorHint,
  buildDuelProgressionIdempotencyKeys,
  buildHouseBotDeck,
  buildPartialIntelPreview,
  buildStarterLoanerDeck,
  computeBinderMasteryBonus,
  computeDuelMatchXp,
  computeDuelTier,
  computeSeasonalChallengerRating,
  DAILY_DUEL_MATCH_XP_CAP,
  DAILY_RANKED_RATING_DUEL_CAP,
  DECK_DUEL_RULES_VERSION,
  DECK_SIZE,
  getCatalogCombatCard,
  resolveDeckDuelV2,
  STARTING_RATING,
  validateDeckComposition,
  verifyReplayConsistency,
  type DeckCardFundingSource,
  type DeckCardOwnershipState,
  type DuelCombatLog,
  type DuelDeckCardSnapshot,
  type DuelInputSnapshot,
  type DuelMode,
  type DuelOutcome,
  type DuelResolutionResult,
  type DuelTieBreaker,
  type ReplayVerificationResult,
} from "../services/deckDuelEngine.js";
import { recordProgressionEventTx, syncAutoUnlockedCosmeticsTx } from "./progressionSqlRepo.js";
import { HOUSE_BOT_WALLET, iso } from "./sqlHelpers.js";
import type { NetworkId } from "../config.js";
import type {
  CardFundingSource,
  DuelDailySummaryDTO,
  DuelDeckDTO,
  DuelDeckSlotDTO,
  DuelOpponentOfferDTO,
  DuelRecordDTO,
  DuelStandingDTO,
  MintStatus,
  OwnershipState,
  PlayDeckDuelResultDTO,
} from "./types.js";

export { HOUSE_BOT_WALLET };
export const DEFAULT_DUEL_SEASON_ID = "S1" as const;
export const ACTIVE_DUEL_SEASONS: ReadonlySet<string> = new Set([DEFAULT_DUEL_SEASON_ID]);
export const OFFER_TOKEN_TTL_MS = 5 * 60 * 1000;
const OFFER_DOMAIN_LABEL = "sealpack:deck_duel_offer_v1" as const;

let processEphemeralOfferSecret: Buffer | null = null;
let loggedEphemeralWarning = false;

export type DeckDuelErrorCode =
  | "INVALID_DECK"
  | "INVALID_OR_EXPIRED_OFFER"
  | "SELF_DUEL_FORBIDDEN"
  | "IDEMPOTENCY_KEY_CONFLICT"
  | "OFFER_ALREADY_CONSUMED"
  | "OPPONENT_DAILY_COOLDOWN"
  | "CHALLENGER_DECK_INVALIDATED"
  | "DEFENDER_DECK_STALE"
  | "DEFENDER_DEFENSE_DISABLED"
  | "PRACTICE_REQUIRES_RANKED_FIRST";

export class DeckDuelError extends Error {
  readonly code: DeckDuelErrorCode;
  readonly httpStatus: number;

  constructor(code: DeckDuelErrorCode, httpStatus: number, message: string) {
    super(message);
    this.name = "DeckDuelError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

export function assertActiveDuelSeason(raw?: string): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  const season = clean || DEFAULT_DUEL_SEASON_ID;
  if (!ACTIVE_DUEL_SEASONS.has(season)) {
    throw new DeckDuelError(
      "INVALID_DECK",
      400,
      `Season "${season}" is not active. Only "${DEFAULT_DUEL_SEASON_ID}" is currently enabled.`,
    );
  }
  return season;
}

export function deriveBotOfferId(botSeed: string, networkId: NetworkId = "testnet"): string {
  const hex = createHash("sha256")
    .update(Buffer.from(`${networkId}:${botSeed}`, "utf8"))
    .digest("hex")
    .slice(0, 16);
  return `doff_bot_${hex}`;
}

export interface MatchOfferPayload {
  offerId: string;
  seasonId: string;
  networkId?: NetworkId;
  mode: "RANKED_PVP" | "RANKED_BOT";
  challengerWallet: string;
  defenderWallet: string;
  defenderDeckHash: string;
  defenderIsBot: boolean;
  botSeed?: string;
  botBandRating?: number;
  exp: number;
}

function deriveOfferHmacKey(secretOverride?: string, networkId: NetworkId = "testnet"): Buffer {
  const rawSecret = secretOverride ?? process.env.DECK_DUEL_OFFER_SECRET ?? "";
  const clean = String(rawSecret).trim();
  const domainLabel = `${OFFER_DOMAIN_LABEL}:${networkId}`;
  const isProd = String(process.env.NODE_ENV || "").toLowerCase() === "production";

  if (!clean) {
    if (isProd) {
      throw new Error(
        "DECK_DUEL_OFFER_SECRET must be set in production (minimum 32 chars); refusing insecure fallback.",
      );
    }
    if (!processEphemeralOfferSecret) {
      processEphemeralOfferSecret = randomBytes(32);
    }
    if (!loggedEphemeralWarning) {
      loggedEphemeralWarning = true;
      console.warn(
        "[DeckDuel] DECK_DUEL_OFFER_SECRET not configured; using ephemeral per-process dev secret.",
      );
    }
    return createHmac("sha256", processEphemeralOfferSecret).update(domainLabel, "utf8").digest();
  }

  if (isProd && !secretOverride && clean.length < 32) {
    throw new Error(
      "DECK_DUEL_OFFER_SECRET must be at least 32 characters in production.",
    );
  }

  return createHmac("sha256", Buffer.from(clean, "utf8"))
    .update(domainLabel, "utf8")
    .digest();
}

export function signMatchOfferToken(
  payload: MatchOfferPayload,
  opts?: { secretOverride?: string; networkId?: NetworkId },
): string {
  const netId: NetworkId = opts?.networkId ?? payload.networkId ?? "testnet";
  const normalized: MatchOfferPayload = {
    offerId: String(payload.offerId || "").trim(),
    seasonId: assertActiveDuelSeason(payload.seasonId),
    networkId: netId,
    mode: payload.mode,
    challengerWallet: payload.challengerWallet.trim().toLowerCase(),
    defenderWallet: payload.defenderWallet.trim().toLowerCase(),
    defenderDeckHash: String(payload.defenderDeckHash || "").trim(),
    defenderIsBot: Boolean(payload.defenderIsBot),
    ...(payload.botSeed ? { botSeed: String(payload.botSeed) } : {}),
    ...(typeof payload.botBandRating === "number"
      ? { botBandRating: Math.floor(payload.botBandRating) }
      : {}),
    exp: Math.floor(payload.exp),
  };
  const bodyB64 = Buffer.from(JSON.stringify(normalized), "utf8").toString("base64url");
  const sigB64 = createHmac("sha256", deriveOfferHmacKey(opts?.secretOverride, netId))
    .update(bodyB64, "utf8")
    .digest("base64url");
  return `${bodyB64}.${sigB64}`;
}

export function verifyMatchOfferToken(
  token: string,
  expectedChallengerWallet: string,
  opts?: { secretOverride?: string; nowMs?: number; networkId?: NetworkId },
): MatchOfferPayload {
  const netId: NetworkId = opts?.networkId ?? "testnet";
  const cleanToken = String(token || "").trim();
  const dotIdx = cleanToken.indexOf(".");
  if (dotIdx <= 0 || dotIdx === cleanToken.length - 1) {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Malformed matchOfferToken.");
  }

  const bodyB64 = cleanToken.slice(0, dotIdx);
  const sigB64 = cleanToken.slice(dotIdx + 1);
  if (sigB64.includes(".")) {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Malformed matchOfferToken signature.");
  }

  const expectedSigBuf = createHmac("sha256", deriveOfferHmacKey(opts?.secretOverride, netId))
    .update(bodyB64, "utf8")
    .digest();

  let providedSigBuf: Buffer;
  try {
    providedSigBuf = Buffer.from(sigB64, "base64url");
  } catch {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Invalid matchOfferToken encoding.");
  }

  if (
    providedSigBuf.length !== expectedSigBuf.length ||
    !timingSafeEqual(providedSigBuf, expectedSigBuf)
  ) {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Invalid matchOfferToken signature.");
  }

  let parsed: MatchOfferPayload;
  try {
    parsed = JSON.parse(Buffer.from(bodyB64, "base64url").toString("utf8")) as MatchOfferPayload;
  } catch {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Corrupt matchOfferToken payload.");
  }

  const nowMs = opts?.nowMs ?? Date.now();
  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof parsed.exp !== "number" ||
    !Number.isFinite(parsed.exp) ||
    nowMs > parsed.exp
  ) {
    throw new DeckDuelError("INVALID_OR_EXPIRED_OFFER", 400, "Match offer token has expired.");
  }

  if ((parsed.networkId ?? "testnet") !== netId) {
    throw new DeckDuelError(
      "INVALID_OR_EXPIRED_OFFER",
      400,
      "Match offer token belongs to a different SealPack network.",
    );
  }

  const seasonId = assertActiveDuelSeason(parsed.seasonId);
  const cleanExpectedChallenger = expectedChallengerWallet.trim().toLowerCase();
  if (
    String(parsed.challengerWallet || "").trim().toLowerCase() !== cleanExpectedChallenger ||
    !parsed.offerId ||
    !parsed.defenderWallet ||
    !parsed.defenderDeckHash ||
    (parsed.mode !== "RANKED_PVP" && parsed.mode !== "RANKED_BOT")
  ) {
    throw new DeckDuelError(
      "INVALID_OR_EXPIRED_OFFER",
      400,
      "Match offer token does not match the authenticated challenger wallet.",
    );
  }

  return {
    offerId: String(parsed.offerId),
    seasonId,
    networkId: netId,
    mode: parsed.mode,
    challengerWallet: cleanExpectedChallenger,
    defenderWallet: String(parsed.defenderWallet).trim().toLowerCase(),
    defenderDeckHash: String(parsed.defenderDeckHash),
    defenderIsBot: Boolean(parsed.defenderIsBot),
    ...(parsed.botSeed ? { botSeed: String(parsed.botSeed) } : {}),
    ...(typeof parsed.botBandRating === "number"
      ? { botBandRating: Math.floor(parsed.botBandRating) }
      : {}),
    exp: parsed.exp,
  };
}

export function sanitizeDeckName(raw: unknown): string {
  if (typeof raw !== "string") return "Primary 3-Slab Deck";
  const clean = raw
    .replace(/[\u0000-\u001F\u007F<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 32);
  return clean || "Primary 3-Slab Deck";
}

export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim();
  if (!clean) return null;
  if (clean.length > 128 || !/^[\x21-\x7E]+$/.test(clean)) {
    throw new DeckDuelError(
      "INVALID_DECK",
      400,
      "Idempotency-Key must be 1..128 printable ASCII characters without spaces.",
    );
  }
  return clean;
}

export function computeDeckHash(slotIds: readonly [string, string, string]): string {
  return createHash("sha256")
    .update(Buffer.from(`${slotIds[0]}|${slotIds[1]}|${slotIds[2]}`, "utf8"))
    .digest("hex");
}

export function computeSnapshotDeckHash(cards: readonly [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot]): string {
  return createHash("sha256")
    .update(
      Buffer.from(
        cards.map((c) => `${c.cardInstanceId}:${c.cardDefinitionId}`).join("|"),
        "utf8",
      ),
    )
    .digest("hex");
}

interface CardInstanceRow {
  card_instance_id: string;
  card_definition_id: string;
  collection_id: string;
  current_owner_wallet: string | null;
  ownership_state: OwnershipState;
  funding_source: CardFundingSource;
  mint_status: MintStatus;
  rarity: RarityTier;
  grade: string;
  name: string;
}

interface DeckRow {
  wallet_address: string;
  deck_name: string;
  slot_1_card_id: string;
  slot_2_card_id: string;
  slot_3_card_id: string;
  deck_hash: string;
  is_defense_eligible: boolean;
  updated_at: Date | string;
}

interface StandingRow {
  season_id: string;
  wallet_address: string;
  rating: number;
  peak_rating: number;
  wins: number;
  losses: number;
  draws: number;
  defenses_won: number;
  win_streak: number;
  best_win_streak: number;
  last_duel_at: Date | string | null;
  updated_at?: Date | string;
}

interface DuelDbRow {
  duel_id: string;
  season_id: string;
  mode: DuelMode;
  rules_version: string;
  play_day_utc: Date | string;
  challenger_wallet: string;
  defender_wallet: string;
  defender_is_bot: boolean;
  uses_loaner: boolean;
  challenger_deck_hash: string;
  defender_deck_hash: string;
  offer_id: string | null;
  idempotency_key: string | null;
  outcome: DuelOutcome;
  tie_breaker_used: DuelTieBreaker;
  challenger_lane_wins: number;
  defender_lane_wins: number;
  challenger_total_power: number;
  defender_total_power: number;
  rating_before: number;
  rating_after: number;
  raw_rating_delta: number;
  rating_delta: number;
  rating_applied: boolean;
  rating_capped: boolean;
  rating_cap_reason: string | null;
  xp_awarded: number;
  input_snapshot: DuelInputSnapshot;
  combat_log: DuelCombatLog;
  result_sha256: string;
  created_at: Date | string;
}

type QueryRunner = Pool | PoolClient;

async function fetchUniqueSetCountsByWallet(
  runner: QueryRunner,
  wallets: readonly string[],
): Promise<Map<string, Map<string, number>>> {
  const uniqueWallets = Array.from(new Set(wallets.map((w) => w.trim().toLowerCase()))).sort();
  const out = new Map<string, Map<string, number>>();
  for (const w of uniqueWallets) out.set(w, new Map());
  if (uniqueWallets.length === 0) return out;

  const res = await runner.query<{
    current_owner_wallet: string;
    collection_id: string;
    unique_cnt: number;
  }>(
    `
    SELECT current_owner_wallet, collection_id, COUNT(DISTINCT card_definition_id)::int AS unique_cnt
    FROM sealpack_card_instances
    WHERE current_owner_wallet = ANY($1::text[])
      AND ownership_state = 'OWNED'
    GROUP BY current_owner_wallet, collection_id
    `,
    [uniqueWallets],
  );

  for (const row of res.rows) {
    let wMap = out.get(row.current_owner_wallet);
    if (!wMap) {
      wMap = new Map();
      out.set(row.current_owner_wallet, wMap);
    }
    wMap.set(row.collection_id, Number(row.unique_cnt || 0));
  }
  return out;
}

async function fetchDeckCardRows(
  runner: QueryRunner,
  cardIds: readonly string[],
  opts?: { forShare?: boolean },
): Promise<Map<string, CardInstanceRow>> {
  const uniqueSorted = Array.from(new Set(cardIds)).sort();
  if (uniqueSorted.length === 0) return new Map();

  const lockClause = opts?.forShare ? "FOR SHARE OF ci" : "";
  const res = await runner.query<CardInstanceRow>(
    `
    SELECT
      ci.card_instance_id,
      ci.card_definition_id,
      ci.collection_id,
      ci.current_owner_wallet,
      ci.ownership_state,
      ci.funding_source,
      ci.mint_status,
      cc.rarity,
      cc.grade,
      cc.name
    FROM sealpack_card_instances ci
    JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
    WHERE ci.card_instance_id = ANY($1::text[])
    ORDER BY ci.card_instance_id ASC
    ${lockClause}
    `,
    [uniqueSorted],
  );
  return new Map(res.rows.map((r) => [r.card_instance_id, r]));
}

function hydrateDeckDto(params: {
  deck: DeckRow;
  cardMap: Map<string, CardInstanceRow>;
  masteryCounts: Map<string, number>;
}): DuelDeckDTO {
  const walletLower = params.deck.wallet_address.toLowerCase();
  const slotIds = [
    params.deck.slot_1_card_id,
    params.deck.slot_2_card_id,
    params.deck.slot_3_card_id,
  ] as const;

  const slots: DuelDeckSlotDTO[] = [];
  const valInputs = [];
  let totalStars = 0;

  for (let i = 0; i < slotIds.length; i++) {
    const id = slotIds[i];
    const row = params.cardMap.get(id);
    if (!row) {
      throw new Error(`Missing sealpack_card_instances row ${id} referenced by saved deck.`);
    }
    const cat = getCatalogCombatCard(row.card_definition_id);
    const uniqueInSet = params.masteryCounts.get(row.collection_id) ?? 0;
    const masteryBonus = computeBinderMasteryBonus(row.collection_id, uniqueInSet);

    let invalidReason: string | null = null;
    if (row.current_owner_wallet !== walletLower) {
      invalidReason = "No longer owned by this wallet";
    } else if (row.ownership_state !== "OWNED") {
      invalidReason = `Card state is ${row.ownership_state}`;
    } else if (row.funding_source === "SPONSORED_DEMO" || row.funding_source === "HOUSE_BOT") {
      invalidReason = `Funding source ${row.funding_source} is ineligible`;
    }

    totalStars += cat.stars;
    slots.push({
      slotIndex: i as 0 | 1 | 2,
      cardInstanceId: row.card_instance_id,
      cardDefinitionId: row.card_definition_id,
      collectionId: row.collection_id,
      name: row.name || cat.name,
      combatFaction: cat.combatFaction,
      rarity: cat.rarity,
      stars: cat.stars,
      grade: cat.grade,
      basePower: cat.basePower,
      gradeBonus: cat.gradeBonus,
      binderMasteryBonus: masteryBonus,
      fundingSource: row.funding_source,
      ownershipState: row.ownership_state,
      mintStatus: row.mint_status,
      eligible: invalidReason === null,
      invalidReason,
    });

    valInputs.push({
      cardInstanceId: row.card_instance_id,
      cardDefinitionId: row.card_definition_id,
      collectionId: row.collection_id,
      rarity: cat.rarity,
      grade: cat.grade,
      ownershipState: row.current_owner_wallet === walletLower ? row.ownership_state : ("TRADE_PENDING" as DeckCardOwnershipState),
      fundingSource: row.funding_source as DeckCardFundingSource,
      mintStatus: row.mint_status,
    });
  }

  const check = validateDeckComposition(valInputs, { mode: "RANKED_PVP" });

  return {
    wallet: walletLower,
    deckName: params.deck.deck_name,
    deckHash: params.deck.deck_hash,
    isDefenseEligible: Boolean(params.deck.is_defense_eligible),
    isDeckValid: check.valid,
    validationErrors: check.errors,
    totalStars,
    synergyKind: check.synergy?.kind ?? null,
    synergyBonusPerLane: check.synergy?.bonusPerLane ?? 0,
    slots,
    updatedAt: iso(params.deck.updated_at)!,
  };
}

function mapStandingRow(row: StandingRow | undefined, seasonId: string, walletLower: string): DuelStandingDTO {
  const rating = row ? Number(row.rating) : STARTING_RATING;
  return {
    seasonId,
    wallet: walletLower,
    rating,
    peakRating: row ? Number(row.peak_rating) : STARTING_RATING,
    tier: computeDuelTier(rating),
    wins: row ? Number(row.wins) : 0,
    losses: row ? Number(row.losses) : 0,
    draws: row ? Number(row.draws) : 0,
    defensesWon: row ? Number(row.defenses_won) : 0,
    winStreak: row ? Number(row.win_streak) : 0,
    bestWinStreak: row ? Number(row.best_win_streak) : 0,
    lastDuelAt: iso(row?.last_duel_at) ?? null,
  };
}

function mapDuelRow(row: DuelDbRow): DuelRecordDTO {
  const playDayStr =
    row.play_day_utc instanceof Date
      ? row.play_day_utc.toISOString().slice(0, 10)
      : String(row.play_day_utc).slice(0, 10);
  return {
    duelId: row.duel_id,
    seasonId: row.season_id,
    mode: row.mode,
    rulesVersion: row.rules_version,
    playDayUtc: playDayStr,
    challengerWallet: row.challenger_wallet,
    defenderWallet: row.defender_wallet,
    defenderIsBot: Boolean(row.defender_is_bot),
    usesLoaner: Boolean(row.uses_loaner),
    challengerDeckHash: row.challenger_deck_hash,
    defenderDeckHash: row.defender_deck_hash,
    offerId: row.offer_id,
    outcome: row.outcome,
    tieBreakerUsed: row.tie_breaker_used,
    challengerLaneWins: Number(row.challenger_lane_wins),
    defenderLaneWins: Number(row.defender_lane_wins),
    challengerTotalPower: Number(row.challenger_total_power),
    defenderTotalPower: Number(row.defender_total_power),
    ratingBefore: Number(row.rating_before),
    ratingAfter: Number(row.rating_after),
    rawRatingDelta: Number(row.raw_rating_delta),
    ratingDelta: Number(row.rating_delta),
    ratingApplied: Boolean(row.rating_applied),
    ratingCapped: Boolean(row.rating_capped),
    ratingCapReason: row.rating_cap_reason,
    xpAwarded: Number(row.xp_awarded),
    inputSnapshot: row.input_snapshot as unknown as Record<string, unknown>,
    combatLog: row.combat_log as unknown as Record<string, unknown>,
    resultSha256: row.result_sha256,
    createdAt: iso(row.created_at)!,
  };
}

export async function getMyDuelDeckSql(pool: Pool, wallet: string): Promise<DuelDeckDTO | null> {
  const walletLower = wallet.trim().toLowerCase();
  const deckRes = await pool.query<DeckRow>(
    `
    SELECT wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
           deck_hash, is_defense_eligible, updated_at
    FROM sealpack_duel_decks
    WHERE wallet_address = $1
    `,
    [walletLower],
  );
  const deck = deckRes.rows[0];
  if (!deck) return null;

  const [cardMap, masteryAll] = await Promise.all([
    fetchDeckCardRows(pool, [deck.slot_1_card_id, deck.slot_2_card_id, deck.slot_3_card_id]),
    fetchUniqueSetCountsByWallet(pool, [walletLower]),
  ]);

  return hydrateDeckDto({
    deck,
    cardMap,
    masteryCounts: masteryAll.get(walletLower) ?? new Map(),
  });
}

export async function saveDuelDeckSql(
  client: PoolClient,
  params: { wallet: string; deckName?: string; cardInstanceIds: string[] },
): Promise<DuelDeckDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  const cleanName = sanitizeDeckName(params.deckName);

  if (!Array.isArray(params.cardInstanceIds) || params.cardInstanceIds.length !== DECK_SIZE) {
    throw new DeckDuelError("INVALID_DECK", 400, `Deck must contain exactly ${DECK_SIZE} Slabs.`);
  }
  const slotIds = [
    String(params.cardInstanceIds[0] || "").trim(),
    String(params.cardInstanceIds[1] || "").trim(),
    String(params.cardInstanceIds[2] || "").trim(),
  ] as [string, string, string];

  if (new Set(slotIds).size !== DECK_SIZE || slotIds.some((s) => !s)) {
    throw new DeckDuelError(
      "INVALID_DECK",
      400,
      "Deck must contain 3 distinct non-empty cardInstanceIds.",
    );
  }

  // Acquire advisory lock matching playDeckDuelSql, then existing deck row, then card instances ASC
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`duel_play:${walletLower}`]);
  await client.query(
    `SELECT wallet_address FROM sealpack_duel_decks WHERE wallet_address = $1 FOR UPDATE`,
    [walletLower],
  );

  const cardMap = await fetchDeckCardRows(client, slotIds, { forShare: true });
  const validationInputs = [];
  for (const id of slotIds) {
    const row = cardMap.get(id);
    if (!row) {
      throw new DeckDuelError("INVALID_DECK", 400, `Card ${id} does not exist.`);
    }
    if (row.current_owner_wallet !== walletLower) {
      throw new DeckDuelError("INVALID_DECK", 400, `Card ${id} is not owned by ${walletLower}.`);
    }
    const cat = getCatalogCombatCard(row.card_definition_id);
    validationInputs.push({
      cardInstanceId: row.card_instance_id,
      cardDefinitionId: row.card_definition_id,
      collectionId: row.collection_id,
      rarity: cat.rarity,
      grade: cat.grade,
      ownershipState: row.ownership_state as DeckCardOwnershipState,
      fundingSource: row.funding_source as DeckCardFundingSource,
      mintStatus: row.mint_status,
    });
  }

  const check = validateDeckComposition(validationInputs, { mode: "RANKED_PVP" });
  if (!check.valid) {
    throw new DeckDuelError("INVALID_DECK", 400, check.errors.join(" "));
  }

  const deckHash = computeDeckHash(slotIds);
  // Explicitly set is_defense_eligible = FALSE on insert and DO NOT modify it on update
  const upsertRes = await client.query<DeckRow>(
    `
    INSERT INTO sealpack_duel_decks (
      wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
      deck_hash, is_defense_eligible, updated_at
    )
    VALUES ($1, $2, $3, $4, $5, $6, FALSE, NOW())
    ON CONFLICT (wallet_address) DO UPDATE SET
      deck_name = EXCLUDED.deck_name,
      slot_1_card_id = EXCLUDED.slot_1_card_id,
      slot_2_card_id = EXCLUDED.slot_2_card_id,
      slot_3_card_id = EXCLUDED.slot_3_card_id,
      deck_hash = EXCLUDED.deck_hash,
      updated_at = NOW()
    RETURNING wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
              deck_hash, is_defense_eligible, updated_at
    `,
    [walletLower, cleanName, slotIds[0], slotIds[1], slotIds[2], deckHash],
  );

  const masteryAll = await fetchUniqueSetCountsByWallet(client, [walletLower]);
  return hydrateDeckDto({
    deck: upsertRes.rows[0],
    cardMap,
    masteryCounts: masteryAll.get(walletLower) ?? new Map(),
  });
}

export async function setDefenseConsentSql(
  client: PoolClient,
  params: { wallet: string; enabled: boolean },
): Promise<DuelDeckDTO> {
  const walletLower = params.wallet.trim().toLowerCase();
  if (typeof params.enabled !== "boolean") {
    throw new DeckDuelError("INVALID_DECK", 400, "enabled must be a boolean.");
  }

  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`duel_play:${walletLower}`]);

  const deckRes = await client.query<DeckRow>(
    `
    SELECT wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
           deck_hash, is_defense_eligible, updated_at
    FROM sealpack_duel_decks
    WHERE wallet_address = $1
    FOR UPDATE
    `,
    [walletLower],
  );
  const existing = deckRes.rows[0];
  if (!existing) {
    throw new DeckDuelError(
      "INVALID_DECK",
      400,
      "Save a valid 3-Slab Deck before changing Defense PvP consent.",
    );
  }

  const [cardMap, masteryAll] = await Promise.all([
    fetchDeckCardRows(
      client,
      [existing.slot_1_card_id, existing.slot_2_card_id, existing.slot_3_card_id],
      { forShare: true },
    ),
    fetchUniqueSetCountsByWallet(client, [walletLower]),
  ]);

  const currentDto = hydrateDeckDto({
    deck: existing,
    cardMap,
    masteryCounts: masteryAll.get(walletLower) ?? new Map(),
  });

  if (params.enabled && !currentDto.isDeckValid) {
    throw new DeckDuelError(
      "CHALLENGER_DECK_INVALIDATED",
      409,
      "Your saved deck contains an ineligible or unowned Slab. Save a legal 3-Slab Deck before enabling Defense PvP.",
    );
  }

  const updRes = await client.query<DeckRow>(
    `
    UPDATE sealpack_duel_decks
    SET is_defense_eligible = $2, updated_at = NOW()
    WHERE wallet_address = $1
    RETURNING wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
              deck_hash, is_defense_eligible, updated_at
    `,
    [walletLower, params.enabled],
  );

  return {
    ...currentDto,
    isDefenseEligible: Boolean(updRes.rows[0].is_defense_eligible),
    updatedAt: iso(updRes.rows[0].updated_at)!,
  };
}

export function shortWalletLabel(wallet: string): string {
  return `${wallet.slice(0, 6)}...${wallet.slice(-4)}`;
}

export async function listDuelOpponentsSql(
  pool: Pool,
  params: {
    challengerWallet: string;
    seasonId?: string;
    networkId?: NetworkId;
    nowOverride?: Date;
    offerSecretOverride?: string;
  },
): Promise<DuelOpponentOfferDTO[]> {
  const challengerLower = params.challengerWallet.trim().toLowerCase();
  const seasonId = assertActiveDuelSeason(params.seasonId);
  const netId: NetworkId = params.networkId ?? "testnet";
  const nowMs = params.nowOverride ? params.nowOverride.getTime() : Date.now();
  const todayUtc = params.nowOverride
    ? params.nowOverride.toISOString().slice(0, 10)
    : (await pool.query<{ d: string }>(`SELECT (NOW() AT TIME ZONE 'UTC')::date::text AS d`)).rows[0].d;

  const [standingRes, countRes] = await Promise.all([
    pool.query<{ rating: number }>(
      `SELECT rating FROM sealpack_duel_standings WHERE season_id = $1 AND wallet_address = $2`,
      [seasonId, challengerLower],
    ),
    pool.query<{ ranked_cnt: number; bot_cnt: number }>(
      `
      SELECT
        COUNT(*) FILTER (WHERE mode IN ('RANKED_PVP', 'RANKED_BOT'))::int AS ranked_cnt,
        COUNT(*) FILTER (WHERE mode = 'RANKED_BOT')::int AS bot_cnt
      FROM sealpack_duels
      WHERE season_id = $1 AND challenger_wallet = $2
      `,
      [seasonId, challengerLower],
    ),
  ]);

  const challengerRating = Number(standingRes.rows[0]?.rating ?? STARTING_RATING);
  const totalRankedPlayed = Number(countRes.rows[0]?.ranked_cnt ?? 0);
  const totalBotPlayed = Number(countRes.rows[0]?.bot_cnt ?? 0);

  // Bounded candidate pre-filter + inline c1/c2/c3 join (eliminates redundant fetchDeckCardRows round-trip
  // and keeps candidate scanning bounded at high table scale). Never expose private Showcase displayName/bio or FMV/salt metadata!
  const pvpCandidates = await pool.query<{
    wallet_address: string;
    slot_1_card_id: string;
    slot_2_card_id: string;
    slot_3_card_id: string;
    deck_hash: string;
    defender_rating: number;
    public_display_name: string | null;
    c1_def: string;
    c1_fs: CardFundingSource;
    c2_def: string;
    c2_fs: CardFundingSource;
    c3_def: string;
    c3_fs: CardFundingSource;
  }>(
    `
    WITH candidate_pool AS (
      SELECT
        dd.wallet_address,
        dd.slot_1_card_id,
        dd.slot_2_card_id,
        dd.slot_3_card_id,
        dd.deck_hash
      FROM sealpack_duel_decks dd
      WHERE dd.is_defense_eligible = TRUE
        AND dd.wallet_address <> $2
        AND NOT EXISTS (
          SELECT 1 FROM sealpack_duels d
          WHERE d.season_id = $1
            AND d.challenger_wallet = $2
            AND d.defender_wallet = dd.wallet_address
            AND d.play_day_utc = $3::date
            AND d.mode = 'RANKED_PVP'
        )
      ORDER BY md5($2 || ':' || dd.wallet_address || ':' || $5::text) ASC
      LIMIT 120
    )
    SELECT
      cp_pool.wallet_address,
      cp_pool.slot_1_card_id,
      cp_pool.slot_2_card_id,
      cp_pool.slot_3_card_id,
      cp_pool.deck_hash,
      COALESCE(ds.rating, 1000) AS defender_rating,
      CASE WHEN cp.is_public = TRUE THEN NULLIF(cp.display_name, '') ELSE NULL END AS public_display_name,
      c1.card_definition_id AS c1_def,
      c1.funding_source AS c1_fs,
      c2.card_definition_id AS c2_def,
      c2.funding_source AS c2_fs,
      c3.card_definition_id AS c3_def,
      c3.funding_source AS c3_fs
    FROM candidate_pool cp_pool
    JOIN sealpack_card_instances c1 ON c1.card_instance_id = cp_pool.slot_1_card_id
    JOIN sealpack_card_instances c2 ON c2.card_instance_id = cp_pool.slot_2_card_id
    JOIN sealpack_card_instances c3 ON c3.card_instance_id = cp_pool.slot_3_card_id
    LEFT JOIN sealpack_duel_standings ds
      ON ds.season_id = $1 AND ds.wallet_address = cp_pool.wallet_address
    LEFT JOIN sealpack_collector_profiles cp
      ON cp.wallet_address = cp_pool.wallet_address
    WHERE c1.current_owner_wallet = cp_pool.wallet_address AND c1.ownership_state = 'OWNED'
      AND c2.current_owner_wallet = cp_pool.wallet_address AND c2.ownership_state = 'OWNED'
      AND c3.current_owner_wallet = cp_pool.wallet_address AND c3.ownership_state = 'OWNED'
      AND c1.funding_source NOT IN ('SPONSORED_DEMO', 'HOUSE_BOT')
      AND c2.funding_source NOT IN ('SPONSORED_DEMO', 'HOUSE_BOT')
      AND c3.funding_source NOT IN ('SPONSORED_DEMO', 'HOUSE_BOT')
    ORDER BY
      (ABS(COALESCE(ds.rating, 1000) - $4) > 250) ASC,
      (ABS(COALESCE(ds.rating, 1000) - $4) > 400) ASC,
      md5($2 || ':' || cp_pool.wallet_address || ':' || $5::text) ASC
    LIMIT 2
    `,
    [seasonId, challengerLower, todayUtc, challengerRating, totalRankedPlayed],
  );

  const expiresAtMs = nowMs + OFFER_TOKEN_TTL_MS;
  const expiresAtIso = new Date(expiresAtMs).toISOString();
  const offers: DuelOpponentOfferDTO[] = [];

  for (const row of pvpCandidates.rows) {
    const snapshots: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
      buildCardSnapshotFromCatalog({
        cardInstanceId: row.slot_1_card_id,
        cardDefinitionId: row.c1_def,
        binderMasteryBonus: 0,
        fundingSource: row.c1_fs as DeckCardFundingSource,
      }),
      buildCardSnapshotFromCatalog({
        cardInstanceId: row.slot_2_card_id,
        cardDefinitionId: row.c2_def,
        binderMasteryBonus: 0,
        fundingSource: row.c2_fs as DeckCardFundingSource,
      }),
      buildCardSnapshotFromCatalog({
        cardInstanceId: row.slot_3_card_id,
        cardDefinitionId: row.c3_def,
        binderMasteryBonus: 0,
        fundingSource: row.c3_fs as DeckCardFundingSource,
      }),
    ];

    const offerId = `doff_${randomBytes(8).toString("hex")}`;
    const defRating = Number(row.defender_rating);
    const token = signMatchOfferToken(
      {
        offerId,
        seasonId,
        networkId: netId,
        mode: "RANKED_PVP",
        challengerWallet: challengerLower,
        defenderWallet: row.wallet_address,
        defenderDeckHash: row.deck_hash,
        defenderIsBot: false,
        exp: expiresAtMs,
      },
      { secretOverride: params.offerSecretOverride, networkId: netId },
    );

    offers.push({
      offerId,
      seasonId,
      mode: "RANKED_PVP",
      defenderWallet: row.wallet_address,
      defenderDisplayLabel: row.public_display_name || shortWalletLabel(row.wallet_address),
      defenderIsBot: false,
      defenderRating: defRating,
      defenderTier: computeDuelTier(defRating),
      partialIntel: buildPartialIntelPreview(snapshots),
      matchOfferToken: token,
      expiresAt: expiresAtIso,
    });
  }

  // Always offer at least 1 deterministic House Bot opponent.
  // Deterministic offerId + current botCount binding blocks multi-offer Bot scouting/stacking.
  const botSeed = `${seasonId}:${challengerLower}:${todayUtc}:bot:${totalBotPlayed}`;
  const botDeck = buildHouseBotDeck(challengerRating, botSeed);
  const botDeckHash = computeSnapshotDeckHash(botDeck);
  const botOfferId = deriveBotOfferId(botSeed, netId);
  const botRating = Math.min(1250, Math.max(950, challengerRating));
  const botToken = signMatchOfferToken(
    {
      offerId: botOfferId,
      seasonId,
      networkId: netId,
      mode: "RANKED_BOT",
      challengerWallet: challengerLower,
      defenderWallet: HOUSE_BOT_WALLET,
      defenderDeckHash: botDeckHash,
      defenderIsBot: true,
      botSeed,
      botBandRating: challengerRating,
      exp: expiresAtMs,
    },
    { secretOverride: params.offerSecretOverride, networkId: netId },
  );

  offers.push({
    offerId: botOfferId,
    seasonId,
    mode: "RANKED_BOT",
    defenderWallet: HOUSE_BOT_WALLET,
    defenderDisplayLabel: "SealPack Sentinel Bot",
    defenderIsBot: true,
    defenderRating: botRating,
    defenderTier: computeDuelTier(botRating),
    partialIntel: buildPartialIntelPreview(botDeck),
    matchOfferToken: botToken,
    expiresAt: expiresAtIso,
  });

  return offers;
}

export interface PlayDeckDuelParams {
  challengerWallet: string;
  mode: "RANKED" | "PRACTICE";
  matchOfferToken?: string;
  defenderWallet?: string;
  usesLoaner?: boolean;
  seasonId?: string;
  networkId?: NetworkId;
  idempotencyKey?: string | null;
  nowOverride?: Date;
  offerSecretOverride?: string;
}

export async function playDeckDuelSql(
  client: PoolClient,
  params: PlayDeckDuelParams,
): Promise<PlayDeckDuelResultDTO> {
  const challengerLower = params.challengerWallet.trim().toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(challengerLower)) {
    throw new DeckDuelError("INVALID_DECK", 400, "Valid challengerWallet address is required.");
  }

  const netId: NetworkId = params.networkId ?? "testnet";
  const cleanIdemKey = normalizeIdempotencyKey(params.idempotencyKey);
  const usesLoaner = Boolean(params.usesLoaner);
  const nowMs = params.nowOverride ? params.nowOverride.getTime() : Date.now();

  let seasonId = assertActiveDuelSeason(params.seasonId);
  let resolvedMode: DuelMode;
  let defenderLower: string;
  let defenderIsBot = false;
  let offerId: string | null = null;
  let expectedDefenderDeckHash: string | null = null;
  let offeredBotSeed: string | null = null;
  let offeredBotBandRating: number | null = null;

  if (params.mode === "RANKED") {
    if (usesLoaner) {
      throw new DeckDuelError(
        "INVALID_DECK",
        400,
        "Starter Loaner Slabs are restricted to PRACTICE mode.",
      );
    }
    if (!params.matchOfferToken) {
      throw new DeckDuelError(
        "INVALID_OR_EXPIRED_OFFER",
        400,
        "matchOfferToken is required for RANKED duels.",
      );
    }
    const verifiedOffer = verifyMatchOfferToken(params.matchOfferToken, challengerLower, {
      secretOverride: params.offerSecretOverride,
      networkId: netId,
      nowMs,
    });
    seasonId = verifiedOffer.seasonId;
    resolvedMode = verifiedOffer.mode;
    defenderLower = verifiedOffer.defenderWallet;
    defenderIsBot = verifiedOffer.defenderIsBot;
    offerId = verifiedOffer.offerId;
    expectedDefenderDeckHash = verifiedOffer.defenderDeckHash;
    offeredBotSeed = verifiedOffer.botSeed ?? null;
    offeredBotBandRating =
      typeof verifiedOffer.botBandRating === "number" ? verifiedOffer.botBandRating : null;
  } else {
    resolvedMode = "PRACTICE";
    const rawDef = String(params.defenderWallet || HOUSE_BOT_WALLET).trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(rawDef)) {
      throw new DeckDuelError("INVALID_DECK", 400, "Invalid practice defenderWallet address.");
    }
    defenderLower = rawDef;
    defenderIsBot = defenderLower === HOUSE_BOT_WALLET;
  }

  if (challengerLower === defenderLower) {
    throw new DeckDuelError("SELF_DUEL_FORBIDDEN", 400, "You cannot duel your own wallet.");
  }

  // 1. Serialize per challenger wallet on real PostgreSQL
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`duel_play:${challengerLower}`]);

  // 2. Idempotency-Key replay check BEFORE offerId / cooldown checks
  if (cleanIdemKey) {
    const existingRes = await client.query<DuelDbRow>(
      `
      SELECT * FROM sealpack_duels
      WHERE challenger_wallet = $1 AND idempotency_key = $2
      `,
      [challengerLower, cleanIdemKey],
    );
    const existing = existingRes.rows[0];
    if (existing) {
      const sameOffer = (existing.offer_id || "") === (offerId || "");
      const sameRequest =
        existing.mode === resolvedMode &&
        existing.defender_wallet === defenderLower &&
        Boolean(existing.uses_loaner) === usesLoaner &&
        sameOffer;
      if (!sameRequest) {
        throw new DeckDuelError(
          "IDEMPOTENCY_KEY_CONFLICT",
          409,
          "Idempotency-Key was already used for a different duel request.",
        );
      }

      const [standingRes, countsRes] = await Promise.all([
        client.query<StandingRow>(
          `SELECT * FROM sealpack_duel_standings WHERE season_id = $1 AND wallet_address = $2`,
          [existing.season_id, challengerLower],
        ),
        client.query<{ ranked_settled_today: number }>(
          `
          SELECT COUNT(*) FILTER (WHERE mode IN ('RANKED_PVP', 'RANKED_BOT'))::int AS ranked_settled_today
          FROM sealpack_duels
          WHERE challenger_wallet = $1 AND play_day_utc = $2::date
          `,
          [challengerLower, existing.play_day_utc],
        ),
      ]);
      const settledToday = Number(countsRes.rows[0]?.ranked_settled_today ?? 0);
      const duelDto = mapDuelRow(existing);
      const replayRes: DuelResolutionResult = {
        canonicalVersion: "sealpack.duel.canonical.v1",
        hashAlgorithm: "sha256",
        rulesVersion: DECK_DUEL_RULES_VERSION,
        inputSnapshot: existing.input_snapshot,
        combatLog: existing.combat_log,
        outcome: existing.outcome,
        tieBreakerUsed: existing.tie_breaker_used,
        resultSha256: existing.result_sha256,
      };
      return {
        duel: duelDto,
        idempotentReplay: true,
        standing: mapStandingRow(standingRes.rows[0], existing.season_id, challengerLower),
        dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - settledToday),
        dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - settledToday),
        deckAdvisorHint: buildDeckAdvisorHint(replayRes),
      };
    }
  }

  // 3. Single-use matchOfferToken consumption guard
  if (offerId) {
    const offerUsed = await client.query<{ duel_id: string }>(
      `SELECT duel_id FROM sealpack_duels WHERE offer_id = $1 LIMIT 1`,
      [offerId],
    );
    if (offerUsed.rows.length > 0) {
      throw new DeckDuelError(
        "OFFER_ALREADY_CONSUMED",
        409,
        "This matchOfferToken has already been consumed by a settled duel.",
      );
    }
  }

  // 4. Authoritative UTC play day (test harness may inject nowOverride; production always uses Postgres UTC)
  const todayUtc = params.nowOverride
    ? params.nowOverride.toISOString().slice(0, 10)
    : (await client.query<{ d: string }>(`SELECT (NOW() AT TIME ZONE 'UTC')::date::text AS d`)).rows[0].d;

  // 5. Ranked PvP pair cooldown (strictly independent of deck hashes!)
  if (resolvedMode === "RANKED_PVP") {
    const cooldownRes = await client.query<{ duel_id: string }>(
      `
      SELECT duel_id FROM sealpack_duels
      WHERE season_id = $1
        AND challenger_wallet = $2
        AND defender_wallet = $3
        AND play_day_utc = $4::date
        AND mode = 'RANKED_PVP'
      LIMIT 1
      `,
      [seasonId, challengerLower, defenderLower, todayUtc],
    );
    if (cooldownRes.rows.length > 0) {
      throw new DeckDuelError(
        "OPPONENT_DAILY_COOLDOWN",
        409,
        `Ranked daily cooldown active for (${challengerLower} vs ${defenderLower}) on ${todayUtc}. Practice mode remains available.`,
      );
    }
  }

  // 6. Lock sealpack_duel_decks in strict wallet_address ASC order FOR SHARE
  const deckWalletsNeeded: string[] = [];
  if (!usesLoaner) deckWalletsNeeded.push(challengerLower);
  if (!defenderIsBot) deckWalletsNeeded.push(defenderLower);
  const sortedDeckWallets = Array.from(new Set(deckWalletsNeeded)).sort();

  const lockedDecksRes =
    sortedDeckWallets.length > 0
      ? await client.query<DeckRow>(
          `
          SELECT wallet_address, deck_name, slot_1_card_id, slot_2_card_id, slot_3_card_id,
                 deck_hash, is_defense_eligible, updated_at
          FROM sealpack_duel_decks
          WHERE wallet_address = ANY($1::text[])
          ORDER BY wallet_address ASC
          FOR SHARE
          `,
          [sortedDeckWallets],
        )
      : { rows: [] as DeckRow[] };
  const deckMap = new Map(lockedDecksRes.rows.map((r) => [r.wallet_address, r]));

  const challengerDeckRow = deckMap.get(challengerLower);
  if (!usesLoaner && !challengerDeckRow) {
    throw new DeckDuelError(
      "CHALLENGER_DECK_INVALIDATED",
      409,
      "Save a valid 3-Slab Deck before entering a duel.",
    );
  }

  const defenderDeckRow = !defenderIsBot ? deckMap.get(defenderLower) : undefined;
  if (!defenderIsBot) {
    if (!defenderDeckRow) {
      throw new DeckDuelError("DEFENDER_DECK_STALE", 409, "Defender no longer has an active deck.");
    }
    if (!defenderDeckRow.is_defense_eligible) {
      throw new DeckDuelError(
        "DEFENDER_DEFENSE_DISABLED",
        409,
        "Defender disabled Defense PvP eligibility.",
      );
    }
    if (expectedDefenderDeckHash && defenderDeckRow.deck_hash !== expectedDefenderDeckHash) {
      throw new DeckDuelError(
        "DEFENDER_DECK_STALE",
        409,
        "Defender modified their active deck after the offer was issued; refresh opponents.",
      );
    }
  }

  // 7. Collect ALL involved card_instance_ids and lock in canonical card_instance_id ASC FOR SHARE
  let challengerOwnedIdsForLoaner: CardInstanceRow[] = [];
  if (usesLoaner) {
    const ownedLoanerRes = await client.query<CardInstanceRow>(
      `
      SELECT
        ci.card_instance_id, ci.card_definition_id, ci.collection_id,
        ci.current_owner_wallet, ci.ownership_state, ci.funding_source, ci.mint_status,
        cc.rarity, cc.grade, cc.name
      FROM sealpack_card_instances ci
      JOIN sealpack_collection_cards cc ON cc.card_definition_id = ci.card_definition_id
      WHERE ci.current_owner_wallet = $1
        AND ci.ownership_state = 'OWNED'
        AND ci.funding_source IN ('REAL_USDC', 'UNKNOWN_LEGACY', 'FREE_DAILY')
      ORDER BY ci.card_instance_id ASC
      FOR SHARE OF ci
      `,
      [challengerLower],
    );
    challengerOwnedIdsForLoaner = ownedLoanerRes.rows;
  }

  const cardIdsToLock: string[] = [];
  if (challengerDeckRow) {
    cardIdsToLock.push(
      challengerDeckRow.slot_1_card_id,
      challengerDeckRow.slot_2_card_id,
      challengerDeckRow.slot_3_card_id,
    );
  }
  if (defenderDeckRow) {
    cardIdsToLock.push(
      defenderDeckRow.slot_1_card_id,
      defenderDeckRow.slot_2_card_id,
      defenderDeckRow.slot_3_card_id,
    );
  }

  const cardMap = await fetchDeckCardRows(client, cardIdsToLock, { forShare: true });

  // 8. Live ownership/eligibility revalidation inside the SAME transaction + Binder Mastery counts
  const humanWalletsForMastery = [challengerLower];
  if (!defenderIsBot) humanWalletsForMastery.push(defenderLower);
  const masteryByWallet = await fetchUniqueSetCountsByWallet(client, humanWalletsForMastery);

  let challengerCards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
  let challengerDeckHash: string;

  if (usesLoaner) {
    const chalMastery = masteryByWallet.get(challengerLower) ?? new Map();
    const eligibleOwnedInputs = challengerOwnedIdsForLoaner.map((r) => ({
      cardInstanceId: r.card_instance_id,
      cardDefinitionId: r.card_definition_id,
      collectionId: r.collection_id,
      rarity: r.rarity,
      grade: r.grade,
      ownershipState: r.ownership_state as DeckCardOwnershipState,
      fundingSource: r.funding_source as DeckCardFundingSource,
      mintStatus: r.mint_status,
      binderMasteryBonus: computeBinderMasteryBonus(
        r.collection_id,
        chalMastery.get(r.collection_id) ?? 0,
      ),
    }));
    challengerCards = buildStarterLoanerDeck(eligibleOwnedInputs);
    challengerDeckHash = computeSnapshotDeckHash(challengerCards);
  } else {
    const slotIds: [string, string, string] = [
      challengerDeckRow!.slot_1_card_id,
      challengerDeckRow!.slot_2_card_id,
      challengerDeckRow!.slot_3_card_id,
    ];
    const chalMastery = masteryByWallet.get(challengerLower) ?? new Map();
    const valInputs = [];
    const snaps: DuelDeckCardSnapshot[] = [];

    for (const id of slotIds) {
      const row = cardMap.get(id);
      if (!row || row.current_owner_wallet !== challengerLower || row.ownership_state !== "OWNED") {
        throw new DeckDuelError(
          "CHALLENGER_DECK_INVALIDATED",
          409,
          `Challenger Slab ${id} is no longer OWNED by ${challengerLower}.`,
        );
      }
      const cat = getCatalogCombatCard(row.card_definition_id);
      valInputs.push({
        cardInstanceId: row.card_instance_id,
        cardDefinitionId: row.card_definition_id,
        collectionId: row.collection_id,
        rarity: cat.rarity,
        grade: cat.grade,
        ownershipState: row.ownership_state as DeckCardOwnershipState,
        fundingSource: row.funding_source as DeckCardFundingSource,
        mintStatus: row.mint_status,
      });
      snaps.push(
        buildCardSnapshotFromCatalog({
          cardInstanceId: row.card_instance_id,
          cardDefinitionId: row.card_definition_id,
          binderMasteryBonus: computeBinderMasteryBonus(
            row.collection_id,
            chalMastery.get(row.collection_id) ?? 0,
          ),
          fundingSource: row.funding_source as DeckCardFundingSource,
        }),
      );
    }

    const chalCheck = validateDeckComposition(valInputs, { mode: resolvedMode });
    if (!chalCheck.valid) {
      throw new DeckDuelError(
        "CHALLENGER_DECK_INVALIDATED",
        409,
        `Challenger deck invalid: ${chalCheck.errors.join(" ")}`,
      );
    }
    challengerCards = [snaps[0], snaps[1], snaps[2]];
    challengerDeckHash = challengerDeckRow!.deck_hash;
  }

  // 9. Lock sealpack_duel_standings in STRICT wallet_address ASC order BEFORE reading ratings!
  const standingWallets = Array.from(
    new Set(defenderIsBot ? [challengerLower] : [challengerLower, defenderLower]),
  ).sort();
  for (const w of standingWallets) {
    await client.query(
      `
      INSERT INTO sealpack_duel_standings (season_id, wallet_address)
      VALUES ($1, $2)
      ON CONFLICT (season_id, wallet_address) DO NOTHING
      `,
      [seasonId, w],
    );
  }
  const lockedStandingsRes = await client.query<StandingRow>(
    `
    SELECT * FROM sealpack_duel_standings
    WHERE season_id = $1 AND wallet_address = ANY($2::text[])
    ORDER BY wallet_address ASC
    FOR UPDATE
    `,
    [seasonId, standingWallets],
  );
  const standingsMap = new Map(lockedStandingsRes.rows.map((r) => [r.wallet_address, r]));
  const chalStanding = standingsMap.get(challengerLower)!;
  const ratingBefore = Number(chalStanding.rating);

  // Build Defender deck snapshot (PvP live revalidated, or deterministic Bot deck)
  let defenderCards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
  let defenderDeckHash: string;
  let defenderRating: number;

  if (defenderIsBot) {
    let botSeed = offeredBotSeed;
    let botBand = offeredBotBandRating ?? ratingBefore;
    if (!botSeed) {
      const countRes = await client.query<{ cnt: number }>(
        `SELECT COUNT(*)::int AS cnt FROM sealpack_duels WHERE season_id = $1 AND challenger_wallet = $2`,
        [seasonId, challengerLower],
      );
      botSeed = `${seasonId}:${challengerLower}:${todayUtc}:${Number(countRes.rows[0]?.cnt ?? 0)}`;
      botBand = ratingBefore;
    }
    defenderCards = buildHouseBotDeck(botBand, botSeed);
    defenderDeckHash = computeSnapshotDeckHash(defenderCards);
    if (expectedDefenderDeckHash && defenderDeckHash !== expectedDefenderDeckHash) {
      throw new DeckDuelError(
        "DEFENDER_DECK_STALE",
        409,
        "Bot match offer payload mismatch; refresh opponents.",
      );
    }
    defenderRating = Math.min(1250, Math.max(950, botBand));
  } else {
    const defSlotIds: [string, string, string] = [
      defenderDeckRow!.slot_1_card_id,
      defenderDeckRow!.slot_2_card_id,
      defenderDeckRow!.slot_3_card_id,
    ];
    const defMastery = masteryByWallet.get(defenderLower) ?? new Map();
    const defValInputs = [];
    const defSnaps: DuelDeckCardSnapshot[] = [];

    for (const id of defSlotIds) {
      const row = cardMap.get(id);
      if (!row || row.current_owner_wallet !== defenderLower || row.ownership_state !== "OWNED") {
        throw new DeckDuelError(
          "DEFENDER_DECK_STALE",
          409,
          `Defender Slab ${id} is no longer OWNED by ${defenderLower}; refresh opponents.`,
        );
      }
      const cat = getCatalogCombatCard(row.card_definition_id);
      defValInputs.push({
        cardInstanceId: row.card_instance_id,
        cardDefinitionId: row.card_definition_id,
        collectionId: row.collection_id,
        rarity: cat.rarity,
        grade: cat.grade,
        ownershipState: row.ownership_state as DeckCardOwnershipState,
        fundingSource: row.funding_source as DeckCardFundingSource,
        mintStatus: row.mint_status,
      });
      defSnaps.push(
        buildCardSnapshotFromCatalog({
          cardInstanceId: row.card_instance_id,
          cardDefinitionId: row.card_definition_id,
          binderMasteryBonus: computeBinderMasteryBonus(
            row.collection_id,
            defMastery.get(row.collection_id) ?? 0,
          ),
          fundingSource: row.funding_source as DeckCardFundingSource,
        }),
      );
    }

    const defCheck = validateDeckComposition(defValInputs, { mode: resolvedMode });
    if (!defCheck.valid) {
      throw new DeckDuelError(
        "DEFENDER_DECK_STALE",
        409,
        `Defender deck invalidated: ${defCheck.errors.join(" ")}`,
      );
    }
    defenderCards = [defSnaps[0], defSnaps[1], defSnaps[2]];
    defenderDeckHash = defenderDeckRow!.deck_hash;
    defenderRating = Number(standingsMap.get(defenderLower)!.rating);
  }

  // 10. Query settled Ranked match counts (NEVER counts xp_awarded > 0!)
  const dailyCountsRes = await client.query<{
    ranked_settled_today: number;
    has_ranked_win_today: boolean;
  }>(
    `
    SELECT
      COUNT(*) FILTER (WHERE mode IN ('RANKED_PVP', 'RANKED_BOT'))::int AS ranked_settled_today,
      COALESCE(BOOL_OR(mode IN ('RANKED_PVP', 'RANKED_BOT') AND outcome = 'CHALLENGER_WIN'), FALSE) AS has_ranked_win_today
    FROM sealpack_duels
    WHERE challenger_wallet = $1
      AND play_day_utc = $2::date
    `,
    [challengerLower, todayUtc],
  );
  const rankedSettledToday = Number(dailyCountsRes.rows[0]?.ranked_settled_today ?? 0);
  const hasRankedWinToday = Boolean(dailyCountsRes.rows[0]?.has_ranked_win_today);

  // 11. Deterministic Battle Resolution
  const resolution = resolveDeckDuelV2({
    rulesVersion: DECK_DUEL_RULES_VERSION,
    seasonId,
    mode: resolvedMode,
    challenger: {
      wallet: challengerLower,
      isBot: false,
      cards: challengerCards,
    },
    defender: {
      wallet: defenderLower,
      isBot: defenderIsBot,
      cards: defenderCards,
    },
  });

  // 12. Rating & XP Calculations
  const ratingCalc = computeSeasonalChallengerRating({
    mode: resolvedMode,
    outcome: resolution.outcome,
    ratingBefore,
    defenderRating,
    defenderTotalStars: resolution.combatLog.defenderTotalStars,
    rankedMatchesSettledToday: rankedSettledToday,
    usesLoaner,
  });

  const xpCalc = computeDuelMatchXp({
    mode: resolvedMode,
    outcome: resolution.outcome,
    rankedMatchesSettledToday: rankedSettledToday,
    hasRankedWinToday,
    usesLoaner,
  });

  const compactDay = todayUtc.replace(/-/g, "");
  const duelId = `duel_${compactDay}_${randomBytes(6).toString("hex")}`;
  const nowIso = new Date(nowMs).toISOString();

  // 13. Persist Immutable Duel Record
  let insertedRow: DuelDbRow;
  try {
    const insRes = await client.query<DuelDbRow>(
      `
      INSERT INTO sealpack_duels (
        duel_id, season_id, mode, rules_version, play_day_utc,
        challenger_wallet, defender_wallet, defender_is_bot, uses_loaner,
        challenger_deck_hash, defender_deck_hash, offer_id, idempotency_key,
        outcome, tie_breaker_used,
        challenger_lane_wins, defender_lane_wins,
        challenger_total_power, defender_total_power,
        rating_before, rating_after, raw_rating_delta, rating_delta,
        rating_applied, rating_capped, rating_cap_reason,
        xp_awarded, input_snapshot, combat_log, result_sha256, created_at
      )
      VALUES (
        $1, $2, $3, $4, $5::date,
        $6, $7, $8, $9,
        $10, $11, $12, $13,
        $14, $15,
        $16, $17,
        $18, $19,
        $20, $21, $22, $23,
        $24, $25, $26,
        $27, $28::jsonb, $29::jsonb, $30, $31::timestamptz
      )
      RETURNING *
      `,
      [
        duelId,
        seasonId,
        resolvedMode,
        resolution.rulesVersion,
        todayUtc,
        challengerLower,
        defenderLower,
        defenderIsBot,
        usesLoaner,
        challengerDeckHash,
        defenderDeckHash,
        offerId,
        cleanIdemKey,
        resolution.outcome,
        resolution.tieBreakerUsed,
        resolution.combatLog.challengerLaneWins,
        resolution.combatLog.defenderLaneWins,
        resolution.combatLog.challengerTotalPower,
        resolution.combatLog.defenderTotalPower,
        ratingCalc.ratingBefore,
        ratingCalc.ratingAfter,
        ratingCalc.rawDelta,
        ratingCalc.actualDelta,
        ratingCalc.ratingApplied,
        ratingCalc.ratingCapped,
        ratingCalc.capReason,
        xpCalc.xpAwarded,
        JSON.stringify(resolution.inputSnapshot),
        JSON.stringify(resolution.combatLog),
        resolution.resultSha256,
        nowIso,
      ],
    );
    insertedRow = insRes.rows[0];
  } catch (err: unknown) {
    const pgErr = err as { code?: string; constraint?: string; detail?: string };
    if (pgErr?.code === "23505") {
      const cname = String(pgErr.constraint || "");
      if (cname.includes("offer_id")) {
        throw new DeckDuelError("OFFER_ALREADY_CONSUMED", 409, "Match offer token already consumed.");
      }
      if (cname.includes("ranked_pair_day")) {
        throw new DeckDuelError(
          "OPPONENT_DAILY_COOLDOWN",
          409,
          "Ranked daily pair cooldown is active.",
        );
      }
      if (cname.includes("challenger_idem")) {
        throw new DeckDuelError(
          "IDEMPOTENCY_KEY_CONFLICT",
          409,
          "Duplicate Idempotency-Key conflict.",
        );
      }
    }
    throw err;
  }

  // 14. Update Standings in canonical ASC wallet order (only Ranked non-loaner matches mutate standings)
  let updatedStanding = mapStandingRow(chalStanding, seasonId, challengerLower);
  if ((resolvedMode === "RANKED_PVP" || resolvedMode === "RANKED_BOT") && !usesLoaner) {
    for (const w of standingWallets) {
      if (w === challengerLower) {
        const winInc = resolution.outcome === "CHALLENGER_WIN" ? 1 : 0;
        const lossInc = resolution.outcome === "DEFENDER_WIN" ? 1 : 0;
        const drawInc = resolution.outcome === "DRAW" ? 1 : 0;
        const nextStreak =
          resolution.outcome === "CHALLENGER_WIN" ? Number(chalStanding.win_streak) + 1 : 0;
        const updChal = await client.query<StandingRow>(
          `
          UPDATE sealpack_duel_standings
          SET rating = $3,
              peak_rating = GREATEST(peak_rating, $3),
              wins = wins + $4,
              losses = losses + $5,
              draws = draws + $6,
              win_streak = $7,
              best_win_streak = GREATEST(best_win_streak, $7),
              last_duel_at = $8::timestamptz,
              updated_at = NOW()
          WHERE season_id = $1 AND wallet_address = $2
          RETURNING *
          `,
          [
            seasonId,
            challengerLower,
            ratingCalc.ratingAfter,
            winInc,
            lossInc,
            drawInc,
            nextStreak,
            nowIso,
          ],
        );
        updatedStanding = mapStandingRow(updChal.rows[0], seasonId, challengerLower);
      } else if (
        w === defenderLower &&
        resolvedMode === "RANKED_PVP" &&
        resolution.outcome === "DEFENDER_WIN"
      ) {
        // Passive Defender rating NEVER drops; successful defenses increment prestige count only
        await client.query(
          `
          UPDATE sealpack_duel_standings
          SET defenses_won = defenses_won + 1,
              updated_at = NOW()
          WHERE season_id = $1 AND wallet_address = $2
          `,
          [seasonId, defenderLower],
        );
      }
    }
  }

  // 15. Atomic Progression Events + Cosmetics (strictly skipped for PRACTICE / usesLoaner!)
  const isRankedCounted = (resolvedMode === "RANKED_PVP" || resolvedMode === "RANKED_BOT") && !usesLoaner;
  if (isRankedCounted) {
    const keys = buildDuelProgressionIdempotencyKeys(duelId);
    await recordProgressionEventTx(client, {
      wallet: challengerLower,
      eventType: "DUEL_PLAYED",
      entityType: "duel",
      entityId: duelId,
      xpDelta: xpCalc.xpAwarded,
      idempotencyKey: keys.playedKey,
      payload: {
        mode: resolvedMode,
        outcome: resolution.outcome,
        defenderWallet: defenderLower,
        xpCapped: xpCalc.xpCapped,
      },
      createdAt: nowIso,
    });
    if (resolution.outcome === "CHALLENGER_WIN") {
      await recordProgressionEventTx(client, {
        wallet: challengerLower,
        eventType: "DUEL_WON",
        entityType: "duel",
        entityId: duelId,
        xpDelta: 0,
        idempotencyKey: keys.wonKey,
        payload: {
          mode: resolvedMode,
          defenderWallet: defenderLower,
        },
        createdAt: nowIso,
      });
    }
    await syncAutoUnlockedCosmeticsTx(client, challengerLower);
  }

  const nextSettledCount = isRankedCounted ? rankedSettledToday + 1 : rankedSettledToday;

  return {
    duel: mapDuelRow(insertedRow),
    idempotentReplay: false,
    standing: updatedStanding,
    dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - nextSettledCount),
    dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - nextSettledCount),
    deckAdvisorHint: buildDeckAdvisorHint(resolution),
  };
}

export async function getDuelDetailSql(pool: Pool, duelId: string): Promise<DuelRecordDTO | null> {
  const res = await pool.query<DuelDbRow>(
    `SELECT * FROM sealpack_duels WHERE duel_id = $1`,
    [String(duelId || "").trim()],
  );
  return res.rows[0] ? mapDuelRow(res.rows[0]) : null;
}

export async function listDuelsSql(
  pool: Pool,
  params: { wallet?: string; limit?: number; includePractice?: boolean },
): Promise<DuelRecordDTO[]> {
  const res = await listDuelsPagedSql(pool, {
    wallet: params.wallet,
    limit: Math.min(Math.max(1, Number(params.limit) || 20), 50),
    offset: 0,
    includePractice: params.includePractice,
  });
  return res.duels;
}

export async function listDuelsPagedSql(
  pool: Pool,
  params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  },
): Promise<{
  duels: DuelRecordDTO[];
  total: number;
  dailySummary?: DuelDailySummaryDTO;
}> {
  const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 10)), 50);
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));
  const cleanWallet = params.wallet ? params.wallet.trim().toLowerCase() : null;
  const includePractice = Boolean(params.includePractice);
  const modeFilter = params.mode === "RANKED" || params.mode === "PRACTICE" ? params.mode : "ALL";

  const conds: string[] = [];
  const args: unknown[] = [];
  if (cleanWallet) {
    args.push(cleanWallet);
    conds.push(`(challenger_wallet = $${args.length} OR defender_wallet = $${args.length})`);
  }
  if (!includePractice || modeFilter === "RANKED") {
    conds.push(`mode IN ('RANKED_PVP', 'RANKED_BOT')`);
  } else if (modeFilter === "PRACTICE") {
    conds.push(`mode = 'PRACTICE'`);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(" AND ")}` : "";
  const pageArgs = [...args, safeLimit, safeOffset];

  const [countRes, rowsRes, dailyRes] = await Promise.all([
    pool.query<{ cnt: number }>(`SELECT COUNT(*)::int AS cnt FROM sealpack_duels ${where}`, args),
    pool.query<DuelDbRow>(
      `
      SELECT * FROM sealpack_duels
      ${where}
      ORDER BY created_at DESC, duel_id DESC
      LIMIT $${args.length + 1} OFFSET $${args.length + 2}
      `,
      pageArgs,
    ),
    cleanWallet && includePractice
      ? pool.query<{ play_day_utc: string; ranked_settled_today: number }>(
          `
          SELECT
            (NOW() AT TIME ZONE 'UTC')::date::text AS play_day_utc,
            COUNT(*)::int AS ranked_settled_today
          FROM sealpack_duels
          WHERE challenger_wallet = $1
            AND play_day_utc = (NOW() AT TIME ZONE 'UTC')::date
            AND mode IN ('RANKED_PVP', 'RANKED_BOT')
          `,
          [cleanWallet],
        )
      : Promise.resolve(null),
  ]);

  let dailySummary: DuelDailySummaryDTO | undefined;
  if (dailyRes) {
    const dRow = dailyRes.rows[0];
    const rankedSettledToday = Number(dRow?.ranked_settled_today ?? 0);
    dailySummary = {
      playDayUtc: dRow?.play_day_utc || new Date().toISOString().slice(0, 10),
      rankedSettledToday,
      dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - rankedSettledToday),
      dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - rankedSettledToday),
    };
  }

  return {
    duels: rowsRes.rows.map(mapDuelRow),
    total: Number(countRes.rows[0]?.cnt ?? 0),
    ...(dailySummary ? { dailySummary } : {}),
  };
}

export async function verifyDuelByIdSql(
  pool: Pool,
  duelId: string,
): Promise<ReplayVerificationResult | null> {
  const row = await getDuelDetailSql(pool, duelId);
  if (!row) return null;
  return verifyReplayConsistency({
    rulesVersion: row.rulesVersion,
    inputSnapshot: row.inputSnapshot as unknown as DuelInputSnapshot,
    combatLog: row.combatLog as unknown as DuelCombatLog,
    outcome: row.outcome,
    tieBreakerUsed: row.tieBreakerUsed,
    resultSha256: row.resultSha256,
  });
}

export async function getDuelStandingsSql(
  pool: Pool,
  params?: { seasonId?: string; limit?: number },
): Promise<DuelStandingDTO[]> {
  const res = await getDuelStandingsPagedSql(pool, {
    seasonId: params?.seasonId,
    limit: Math.min(Math.max(1, Number(params?.limit) || 50), 100),
    offset: 0,
  });
  return res.standings;
}

export async function getDuelStandingsPagedSql(
  pool: Pool,
  params: { seasonId?: string; limit: number; offset: number },
): Promise<{ standings: DuelStandingDTO[]; total: number }> {
  const seasonId = String(params.seasonId || DEFAULT_DUEL_SEASON_ID).trim() || DEFAULT_DUEL_SEASON_ID;
  const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 10)), 100);
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));

  const [countRes, res] = await Promise.all([
    pool.query<{ cnt: number }>(
      `
      SELECT COUNT(*)::int AS cnt
      FROM sealpack_duel_standings
      WHERE season_id = $1
        AND (wins + losses + draws + defenses_won) > 0
      `,
      [seasonId],
    ),
    pool.query<StandingRow>(
      `
      SELECT * FROM sealpack_duel_standings
      WHERE season_id = $1
        AND (wins + losses + draws + defenses_won) > 0
      ORDER BY rating DESC, wins DESC, updated_at ASC, wallet_address ASC
      LIMIT $2 OFFSET $3
      `,
      [seasonId, safeLimit, safeOffset],
    ),
  ]);

  return {
    total: Number(countRes.rows[0]?.cnt ?? 0),
    standings: res.rows.map((r, idx) => ({
      ...mapStandingRow(r, r.season_id, r.wallet_address),
      rank: safeOffset + idx + 1,
    })),
  };
}

export async function getDuelStandingForWalletSql(
  pool: Pool,
  params: { seasonId?: string; wallet: string },
): Promise<DuelStandingDTO | null> {
  const seasonId = String(params.seasonId || DEFAULT_DUEL_SEASON_ID).trim() || DEFAULT_DUEL_SEASON_ID;
  const walletLower = params.wallet.trim().toLowerCase();
  const res = await pool.query<StandingRow & { global_rank: number }>(
    `
    WITH me AS (
      SELECT *
      FROM sealpack_duel_standings
      WHERE season_id = $1
        AND wallet_address = $2
        AND (wins + losses + draws + defenses_won) > 0
      LIMIT 1
    )
    SELECT
      me.*,
      (
        SELECT (COUNT(*) + 1)::int
        FROM sealpack_duel_standings s
        WHERE s.season_id = $1
          AND (s.wins + s.losses + s.draws + s.defenses_won) > 0
          AND (
            s.rating > me.rating
            OR (s.rating = me.rating AND s.wins > me.wins)
            OR (s.rating = me.rating AND s.wins = me.wins AND s.updated_at < me.updated_at)
            OR (s.rating = me.rating AND s.wins = me.wins AND s.updated_at = me.updated_at AND s.wallet_address < me.wallet_address)
          )
      ) AS global_rank
    FROM me
    `,
    [seasonId, walletLower],
  );
  const row = res.rows[0];
  if (!row) return null;
  return {
    ...mapStandingRow(row, row.season_id, row.wallet_address),
    rank: Number(row.global_rank ?? 1),
  };
}
