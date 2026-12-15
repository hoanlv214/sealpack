import { createHash } from "node:crypto";
import {
  getAllCollectionCardSeeds,
  P0_COLLECTIONS,
  type CollectionCardSeedRow,
  type CollectionMeta,
  type RarityTier,
} from "../catalog/cards.js";
import { getRegisteredCardByDefId, getRegisteredCollection } from "../catalog/registry.js";

export const DECK_DUEL_RULES_VERSION = "deck_duel_v2" as const;
export const DECK_DUEL_CANONICAL_VERSION = "sealpack.duel.canonical.v1" as const;
export const DECK_DUEL_HASH_ALGORITHM = "sha256" as const;

export const DECK_SIZE = 3 as const;
export const MAX_DECK_STARS = 10 as const;

export const DAILY_DUEL_MATCH_XP_CAP = 3 as const;
export const DAILY_RANKED_RATING_DUEL_CAP = 5 as const;

export const STARTING_RATING = 1000 as const;
export const MIN_RATING = 600 as const;
export const MAX_RATING = 3000 as const;
export const BOT_RATING_CAP = 1100 as const;
export const PVP_RATING_K = 24 as const;
export const BOT_RATING_K = 12 as const;

export const LOW_STAR_DUMMY_RATING_THRESHOLD = 1150 as const;
export const LOW_STAR_DUMMY_MIN_STARS = 5 as const;
export const LOW_STAR_DUMMY_MAX_GAIN = 2 as const;

export const DUEL_XP_REWARDS = {
  CHALLENGER_WIN: 15,
  DRAW: 10,
  DEFENDER_WIN: 5,
  FIRST_RANKED_WIN_BONUS: 10,
} as const;

export const STAR_COST_BY_RARITY: Record<RarityTier, number> = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  mythic: 5,
};

export const BASE_POWER_BY_RARITY: Record<RarityTier, number> = {
  common: 100,
  uncommon: 105,
  rare: 110,
  epic: 115,
  mythic: 120,
};

export const SYNERGY_BONUS_BY_KIND = {
  TRI_FACTION: 4,
  MONO_FACTION: 3,
  MIXED: 2,
} as const;

export const VANGUARD_LOW_RARITY_BONUS = 3 as const;

export const FACTION_MULTIPLIER_PCT = {
  ADV_LANE_1_3: 122,
  ADV_LANE_2: 128,
  NEUTRAL: 100,
  DISADV_LANE_1_2: 90,
  DISADV_LANE_3_ANCHOR: 95,
} as const;

export const LOW_CARD_UNDERDOG_PER_STAR = 2 as const;
export const LOW_CARD_UNDERDOG_CAP = 4 as const;

export const DUEL_VERIFICATION_LABEL = "Replay Consistency Verification" as const;
export const DUEL_VERIFICATION_DISCLAIMER =
  "Verifies that the recorded inputSnapshot, combatLog, outcome, tieBreakerUsed, and resultSha256 are mutually consistent under the specified rulesVersion. This off-chain SHA-256 check does not prove immutable storage or prevent synchronized database rewrites." as const;

export type CombatFaction = "spark" | "nova" | "sovereign";
export type DuelMode = "RANKED_PVP" | "RANKED_BOT" | "PRACTICE";
export type DuelOutcome = "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
export type DuelTieBreaker = "LANE_WINS" | "TOTAL_POWER" | "HIGHEST_LANE" | "EXACT_DRAW";
export type DuelTier = "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
export type LaneRole = "VANGUARD" | "TACTICIAN" | "ANCHOR";
export type DeckSynergyKind = "TRI_FACTION" | "MONO_FACTION" | "MIXED";

export const LANE_ROLES: readonly [LaneRole, LaneRole, LaneRole] = [
  "VANGUARD",
  "TACTICIAN",
  "ANCHOR",
];

export type DeckCardFundingSource =
  | "REAL_USDC"
  | "UNKNOWN_LEGACY"
  | "FREE_DAILY"
  | "SPONSORED_DEMO"
  | "HOUSE_BOT"
  | "LOANER_PRACTICE";

export type DeckCardOwnershipState =
  | "OWNED"
  | "BUYBACK_PENDING"
  | "BOUGHT_BACK"
  | "WITHDRAW_PENDING"
  | "WITHDRAWN"
  | "TRADE_PENDING"
  | "FROZEN";

export interface CatalogCombatCard {
  cardDefinitionId: string;
  collectionId: CollectionMeta["collectionId"];
  name: string;
  rarity: RarityTier;
  grade: string;
  artworkId: string;
  fmvUsdc: number;
  combatFaction: CombatFaction;
  stars: number;
  basePower: number;
  gradeBonus: number;
}

export interface DeckCardValidationInput {
  cardInstanceId: string;
  cardDefinitionId: string;
  collectionId: string;
  rarity: RarityTier;
  grade: string;
  ownershipState: DeckCardOwnershipState;
  fundingSource: DeckCardFundingSource;
  mintStatus?: "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";
  isLoaner?: boolean;
  binderMasteryBonus?: number;
}

export interface DeckValidationResult {
  valid: boolean;
  errors: string[];
  totalStars: number;
  combatFactions: CombatFaction[];
  synergy: { kind: DeckSynergyKind; bonusPerLane: number } | null;
}

export interface DuelDeckCardSnapshot {
  cardInstanceId: string;
  cardDefinitionId: string;
  collectionId: CollectionMeta["collectionId"];
  name: string;
  combatFaction: CombatFaction;
  rarity: RarityTier;
  stars: number;
  grade: string;
  basePower: number;
  gradeBonus: number;
  binderMasteryBonus: number;
  fundingSource: DeckCardFundingSource;
  isLoaner: boolean;
}

export interface DuelSideSnapshot {
  wallet: string;
  isBot: boolean;
  cards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
}

export interface DuelInputSnapshot {
  rulesVersion: typeof DECK_DUEL_RULES_VERSION;
  seasonId: string;
  mode: DuelMode;
  challenger: DuelSideSnapshot;
  defender: DuelSideSnapshot;
}

export interface LaneCombatBreakdown {
  laneIndex: 0 | 1 | 2;
  laneRole: LaneRole;
  challengerCardDefinitionId: string;
  defenderCardDefinitionId: string;
  challengerFaction: CombatFaction;
  defenderFaction: CombatFaction;
  factionRelation: "ADVANTAGE" | "DISADVANTAGE" | "NEUTRAL";
  challengerMultiplierPct: number;
  defenderMultiplierPct: number;
  challengerScaledBase: number;
  defenderScaledBase: number;
  challengerGradeBonus: number;
  defenderGradeBonus: number;
  challengerMasteryBonus: number;
  defenderMasteryBonus: number;
  challengerSynergyBonus: number;
  defenderSynergyBonus: number;
  challengerVanguardBonus: number;
  defenderVanguardBonus: number;
  challengerUnderdogBonus: number;
  defenderUnderdogBonus: number;
  challengerFinalPower: number;
  defenderFinalPower: number;
  laneWinner: "CHALLENGER" | "DEFENDER" | "TIE";
}

export interface DuelCombatLog {
  challengerTotalStars: number;
  defenderTotalStars: number;
  challengerSynergyKind: DeckSynergyKind;
  defenderSynergyKind: DeckSynergyKind;
  challengerSynergyBonus: number;
  defenderSynergyBonus: number;
  lanes: [LaneCombatBreakdown, LaneCombatBreakdown, LaneCombatBreakdown];
  challengerLaneWins: number;
  defenderLaneWins: number;
  challengerTotalPower: number;
  defenderTotalPower: number;
  challengerHighestLanePower: number;
  defenderHighestLanePower: number;
}

export interface DuelResolutionResult {
  canonicalVersion: typeof DECK_DUEL_CANONICAL_VERSION;
  hashAlgorithm: typeof DECK_DUEL_HASH_ALGORITHM;
  rulesVersion: typeof DECK_DUEL_RULES_VERSION;
  inputSnapshot: DuelInputSnapshot;
  combatLog: DuelCombatLog;
  outcome: DuelOutcome;
  tieBreakerUsed: DuelTieBreaker;
  resultSha256: string;
}

export interface PartialIntelPreview {
  factionCounts: Record<CombatFaction, number>;
  totalStars: number;
  revealedVanguard: {
    cardDefinitionId: string;
    name: string;
    combatFaction: CombatFaction;
    rarity: RarityTier;
    stars: number;
    grade: string;
  };
}

export interface ReplayVerificationResult {
  consistent: boolean;
  reason: string | null;
  verificationLabel: typeof DUEL_VERIFICATION_LABEL;
  disclaimer: string;
  rulesVersion: string;
  canonicalVersion: typeof DECK_DUEL_CANONICAL_VERSION;
  hashAlgorithm: typeof DECK_DUEL_HASH_ALGORITHM;
  storedSha256: string;
  recomputedSha256: string | null;
}

const DAILY_FACTION_MAP: Record<string, CombatFaction> = {
  "daily-c1": "spark",
  "daily-u1": "spark",
  "daily-c4": "nova",
  "daily-u2": "nova",
  "daily-r1": "nova",
  "daily-c2": "sovereign",
  "daily-c3": "sovereign",
  "daily-e1": "sovereign",
};

const COLLECTION_TOTAL_CARDS = new Map<string, number>(
  P0_COLLECTIONS.map((c) => [c.collectionId, c.totalCards]),
);

function assertSafeInteger(n: unknown, label: string): number {
  if (typeof n !== "number" || !Number.isSafeInteger(n)) {
    throw new Error(`${label} must be a finite safe integer (received ${String(n)}).`);
  }
  return Object.is(n, -0) ? 0 : n;
}

function clampInt(val: number, min: number, max: number): number {
  const safe = assertSafeInteger(val, "clampInt value");
  return safe < min ? min : safe > max ? max : safe;
}

const COMBAT_FACTION_CYCLE: readonly CombatFaction[] = ["spark", "nova", "sovereign"];

/**
 * Maps any SealPack catalog card to one of the 3 symmetric Combat Factions:
 * Spark (19) -> Nova (19) -> Sovereign (19) -> Spark.
 * Dynamic collections inherit card.combatFaction, collection.combatFaction, or deterministic SHA-256 mod 3.
 */
export function resolveCombatFaction(
  cardDefinitionId: string,
  collectionId: string,
  artworkId: string,
  explicitFaction?: CombatFaction | null,
): CombatFaction {
  if (explicitFaction === "spark" || explicitFaction === "nova" || explicitFaction === "sovereign") {
    return explicitFaction;
  }
  if (collectionId === "spark" || collectionId === "nova" || collectionId === "sovereign") {
    return collectionId;
  }
  if (collectionId === "grail_vault") {
    if (artworkId.startsWith("relic-")) return "spark";
    if (artworkId.startsWith("mecha-")) return "nova";
    if (artworkId.startsWith("grail-")) return "sovereign";
    throw new Error(`Unsupported grail_vault artworkId "${artworkId}" for ${cardDefinitionId}.`);
  }
  if (collectionId === "daily_capsule") {
    const mapped = DAILY_FACTION_MAP[cardDefinitionId];
    if (!mapped) {
      throw new Error(`Missing daily_capsule faction mapping for "${cardDefinitionId}".`);
    }
    return mapped;
  }
  const dynCard = getRegisteredCardByDefId(cardDefinitionId);
  if (dynCard?.combatFaction) return dynCard.combatFaction;
  const dynCol = getRegisteredCollection(collectionId);
  if (dynCol?.combatFaction) return dynCol.combatFaction;
  const digest = createHash("sha256").update(`${collectionId}:${cardDefinitionId}`).digest();
  return COMBAT_FACTION_CYCLE[digest[0] % COMBAT_FACTION_CYCLE.length];
}

export function computeGradeBonus(grade: string): number {
  const upper = String(grade || "").toUpperCase();
  if (upper.includes("10 BLACK") || upper.includes("10 PRISTINE")) return 3;
  if (upper.includes("10")) return 2;
  if (upper.includes("9.5")) return 1;
  return 0;
}

function buildCatalogCombatCards(): CatalogCombatCard[] {
  const seeds: CollectionCardSeedRow[] = getAllCollectionCardSeeds();
  return seeds.map((s) => ({
    cardDefinitionId: s.cardDefinitionId,
    collectionId: s.collectionId,
    name: s.name,
    rarity: s.rarity,
    grade: s.grade,
    artworkId: s.artworkId,
    fmvUsdc: s.fmvUsdc,
    combatFaction: resolveCombatFaction(s.cardDefinitionId, s.collectionId, s.artworkId),
    stars: STAR_COST_BY_RARITY[s.rarity],
    basePower: BASE_POWER_BY_RARITY[s.rarity],
    gradeBonus: computeGradeBonus(s.grade),
  }));
}

export const CATALOG_COMBAT_CARDS: readonly CatalogCombatCard[] = buildCatalogCombatCards();

export const CATALOG_COMBAT_CARD_MAP: ReadonlyMap<string, CatalogCombatCard> = new Map(
  CATALOG_COMBAT_CARDS.map((c) => [c.cardDefinitionId, c]),
);

export function getCatalogCombatCard(cardDefinitionId: string): CatalogCombatCard {
  const card = CATALOG_COMBAT_CARD_MAP.get(cardDefinitionId);
  if (card) return card;

  const dynCard = getRegisteredCardByDefId(cardDefinitionId);
  if (dynCard) {
    return {
      cardDefinitionId: dynCard.id,
      collectionId: dynCard.machineId,
      name: dynCard.name,
      rarity: dynCard.rarity,
      grade: dynCard.grade,
      artworkId: dynCard.artworkId,
      fmvUsdc: dynCard.fmvUsdc,
      combatFaction: resolveCombatFaction(dynCard.id, dynCard.machineId, dynCard.artworkId, dynCard.combatFaction),
      stars: STAR_COST_BY_RARITY[dynCard.rarity],
      basePower: BASE_POWER_BY_RARITY[dynCard.rarity],
      gradeBonus: computeGradeBonus(dynCard.grade),
    };
  }
  throw new Error(`Unknown cardDefinitionId "${cardDefinitionId}".`);
}

export function getCatalogFactionSummary(): {
  totalCards: number;
  factionCounts: Record<CombatFaction, number>;
  highStarCounts: Record<CombatFaction, number>;
} {
  const factionCounts: Record<CombatFaction, number> = { spark: 0, nova: 0, sovereign: 0 };
  const highStarCounts: Record<CombatFaction, number> = { spark: 0, nova: 0, sovereign: 0 };
  for (const c of CATALOG_COMBAT_CARDS) {
    factionCounts[c.combatFaction] += 1;
    if (c.stars >= 4) {
      highStarCounts[c.combatFaction] += 1;
    }
  }
  return {
    totalCards: CATALOG_COMBAT_CARDS.length,
    factionCounts,
    highStarCounts,
  };
}

/**
 * Pure integer Binder Set Mastery bonus (+0 / +3 / +6 BP).
 * Grail Vault cards never receive set mastery (+0).
 */
export function computeBinderMasteryBonus(
  collectionId: string,
  uniqueOwnedInSet: number,
  totalCardsInSet = COLLECTION_TOTAL_CARDS.get(collectionId) ?? getRegisteredCollection(collectionId)?.totalCards ?? 0,
): number {
  const owned = assertSafeInteger(uniqueOwnedInSet, "uniqueOwnedInSet");
  const total = assertSafeInteger(totalCardsInSet, "totalCardsInSet");
  if (owned < 0 || total < 0) {
    throw new Error("Binder counts must be non-negative integers.");
  }
  if (collectionId === "grail_vault") {
    return 0;
  }
  if (collectionId === "daily_capsule") {
    if (owned >= 8) return 6;
    if (owned >= 4) return 3;
    return 0;
  }
  if (total <= 0) return 0;
  if (owned * 100 >= total * 50) return 6;
  if (owned * 100 >= total * 25) return 3;
  return 0;
}

export function getFactionRelation(attacker: CombatFaction, defender: CombatFaction): 1 | 0 | -1 {
  if (
    (attacker === "spark" && defender === "nova") ||
    (attacker === "nova" && defender === "sovereign") ||
    (attacker === "sovereign" && defender === "spark")
  ) {
    return 1;
  }
  if (
    (defender === "spark" && attacker === "nova") ||
    (defender === "nova" && attacker === "sovereign") ||
    (defender === "sovereign" && attacker === "spark")
  ) {
    return -1;
  }
  return 0;
}

export function computeDeckSynergy(
  factions: readonly [CombatFaction, CombatFaction, CombatFaction],
): { kind: DeckSynergyKind; bonusPerLane: number } {
  const uniqueCount = new Set(factions).size;
  if (uniqueCount === 3) {
    return { kind: "TRI_FACTION", bonusPerLane: SYNERGY_BONUS_BY_KIND.TRI_FACTION };
  }
  if (uniqueCount === 1) {
    return { kind: "MONO_FACTION", bonusPerLane: SYNERGY_BONUS_BY_KIND.MONO_FACTION };
  }
  return { kind: "MIXED", bonusPerLane: SYNERGY_BONUS_BY_KIND.MIXED };
}

/**
 * Low-Card-Only Matchup-Relative Underdog Bonus:
 * - Applies ONLY to Common (1*) and Uncommon (2*) cards.
 * - Applies ONLY when myTotalStars < opponentTotalStars.
 * - Grants min(2 * (opponentTotalStars - myTotalStars), 4) BP on that card's lane.
 */
export function computeLowCardUnderdogBonus(
  myTotalStars: number,
  opponentTotalStars: number,
  cardRarity: RarityTier,
): number {
  const myStars = assertSafeInteger(myTotalStars, "myTotalStars");
  const oppStars = assertSafeInteger(opponentTotalStars, "opponentTotalStars");
  if (oppStars <= myStars) return 0;
  if (cardRarity !== "common" && cardRarity !== "uncommon") return 0;
  return Math.min(LOW_CARD_UNDERDOG_CAP, (oppStars - myStars) * LOW_CARD_UNDERDOG_PER_STAR);
}

export function buildCardSnapshotFromCatalog(params: {
  cardInstanceId: string;
  cardDefinitionId: string;
  binderMasteryBonus: number;
  fundingSource: DeckCardFundingSource;
  isLoaner?: boolean;
}): DuelDeckCardSnapshot {
  const cleanInstanceId = String(params.cardInstanceId || "").trim();
  if (!cleanInstanceId) {
    throw new Error("cardInstanceId must be a non-empty string.");
  }
  const cat = getCatalogCombatCard(params.cardDefinitionId);
  const mastery = assertSafeInteger(params.binderMasteryBonus, "binderMasteryBonus");
  if (mastery < 0 || mastery > 6) {
    throw new Error(`binderMasteryBonus must be between 0 and 6 (received ${mastery}).`);
  }
  const effectiveMastery = cat.collectionId === "grail_vault" || params.isLoaner ? 0 : mastery;
  return {
    cardInstanceId: cleanInstanceId,
    cardDefinitionId: cat.cardDefinitionId,
    collectionId: cat.collectionId,
    name: cat.name,
    combatFaction: cat.combatFaction,
    rarity: cat.rarity,
    stars: cat.stars,
    grade: cat.grade,
    basePower: cat.basePower,
    gradeBonus: cat.gradeBonus,
    binderMasteryBonus: effectiveMastery,
    fundingSource: params.fundingSource,
    isLoaner: Boolean(params.isLoaner),
  };
}

export function validateDeckComposition(
  cards: readonly DeckCardValidationInput[],
  opts: { mode: DuelMode; allowHouseBotFunding?: boolean },
): DeckValidationResult {
  const errors: string[] = [];
  if (!Array.isArray(cards) || cards.length !== DECK_SIZE) {
    errors.push(`Deck must contain exactly ${DECK_SIZE} Slabs.`);
    return { valid: false, errors, totalStars: 0, combatFactions: [], synergy: null };
  }

  const seenInstances = new Set<string>();
  const seenDefinitions = new Set<string>();
  const combatFactions: CombatFaction[] = [];
  let totalStars = 0;

  for (let i = 0; i < cards.length; i++) {
    const c = cards[i];
    const cleanInst = String(c.cardInstanceId || "").trim();
    const cleanDef = String(c.cardDefinitionId || "").trim();

    if (!cleanInst) {
      errors.push(`Slot ${i + 1}: missing cardInstanceId.`);
    } else if (seenInstances.has(cleanInst)) {
      errors.push(`Duplicate cardInstanceId "${cleanInst}" in deck.`);
    } else {
      seenInstances.add(cleanInst);
    }

    if (!cleanDef) {
      errors.push(`Slot ${i + 1}: missing cardDefinitionId.`);
      continue;
    }

    if (seenDefinitions.has(cleanDef)) {
      errors.push(`Duplicate cardDefinitionId "${cleanDef}" is not allowed within a single deck.`);
    } else {
      seenDefinitions.add(cleanDef);
    }

    const cat = CATALOG_COMBAT_CARD_MAP.get(cleanDef);
    if (!cat) {
      errors.push(`Slot ${i + 1}: unknown cardDefinitionId "${cleanDef}".`);
      continue;
    }

    if (cat.collectionId !== c.collectionId) {
      errors.push(`Slot ${i + 1}: collectionId mismatch for "${cleanDef}".`);
    }
    if (cat.rarity !== c.rarity) {
      errors.push(`Slot ${i + 1}: rarity mismatch for "${cleanDef}".`);
    }

    totalStars += cat.stars;
    combatFactions.push(cat.combatFaction);

    const isLoaner = Boolean(c.isLoaner) || c.fundingSource === "LOANER_PRACTICE";
    if (isLoaner) {
      if (opts.mode !== "PRACTICE") {
        errors.push(`Slot ${i + 1}: Starter Loaner Slabs are restricted to PRACTICE mode.`);
      }
      continue;
    }

    if (c.ownershipState !== "OWNED") {
      errors.push(`Slot ${i + 1} (${cleanDef}): card ownershipState "${c.ownershipState}" is not OWNED.`);
    }

    if (c.fundingSource === "SPONSORED_DEMO") {
      errors.push(`Slot ${i + 1} (${cleanDef}): SPONSORED_DEMO cards cannot enter Deck Duel.`);
    } else if (c.fundingSource === "HOUSE_BOT" && !opts.allowHouseBotFunding) {
      errors.push(`Slot ${i + 1} (${cleanDef}): HOUSE_BOT cards cannot be used by player wallets.`);
    } else if (
      c.fundingSource !== "REAL_USDC" &&
      c.fundingSource !== "UNKNOWN_LEGACY" &&
      c.fundingSource !== "FREE_DAILY" &&
      !(c.fundingSource === "HOUSE_BOT" && opts.allowHouseBotFunding)
    ) {
      errors.push(`Slot ${i + 1} (${cleanDef}): unsupported fundingSource "${String(c.fundingSource)}".`);
    }
  }

  if (totalStars > MAX_DECK_STARS) {
    errors.push(`Deck total star cost ${totalStars} exceeds maximum budget of ${MAX_DECK_STARS} stars.`);
  }

  const synergy =
    combatFactions.length === DECK_SIZE
      ? computeDeckSynergy([combatFactions[0], combatFactions[1], combatFactions[2]])
      : null;

  return {
    valid: errors.length === 0,
    errors,
    totalStars,
    combatFactions,
    synergy,
  };
}

const STARTER_LOANER_CANDIDATES = [
  "spark-c1",
  "nova-c1",
  "sov-c1",
  "spark-c2",
  "nova-c2",
  "sov-c2",
] as const;

/**
 * Builds a Practice-only 3-Slab deck by keeping up to 3 eligible owned Slabs
 * and filling any empty slots with 1-star Starter Loaner Slabs (zero XP/Rating/Mission).
 */
export function buildStarterLoanerDeck(
  ownedEligibleCards: readonly DeckCardValidationInput[],
): [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] {
  const chosen: DuelDeckCardSnapshot[] = [];
  const usedInstances = new Set<string>();
  const usedDefinitions = new Set<string>();
  let starsUsed = 0;

  for (const card of ownedEligibleCards) {
    if (chosen.length >= DECK_SIZE) break;
    if (card.ownershipState !== "OWNED") continue;
    if (card.fundingSource === "SPONSORED_DEMO" || card.fundingSource === "HOUSE_BOT") continue;
    if (card.isLoaner || card.fundingSource === "LOANER_PRACTICE") continue;
    if (usedInstances.has(card.cardInstanceId) || usedDefinitions.has(card.cardDefinitionId)) continue;
    const cat = CATALOG_COMBAT_CARD_MAP.get(card.cardDefinitionId);
    if (!cat) continue;
    // Leave at least 1 star per remaining slot so loaners fit within <= 10 stars
    const remainingSlotsAfter = DECK_SIZE - (chosen.length + 1);
    if (starsUsed + cat.stars + remainingSlotsAfter > MAX_DECK_STARS) continue;

    usedInstances.add(card.cardInstanceId);
    usedDefinitions.add(card.cardDefinitionId);
    starsUsed += cat.stars;
    chosen.push(
      buildCardSnapshotFromCatalog({
        cardInstanceId: card.cardInstanceId,
        cardDefinitionId: cat.cardDefinitionId,
        binderMasteryBonus: card.binderMasteryBonus ?? 0,
        fundingSource: card.fundingSource,
        isLoaner: false,
      }),
    );
  }

  let loanerIdx = 1;
  for (const defId of STARTER_LOANER_CANDIDATES) {
    if (chosen.length >= DECK_SIZE) break;
    if (usedDefinitions.has(defId)) continue;
    usedDefinitions.add(defId);
    chosen.push(
      buildCardSnapshotFromCatalog({
        cardInstanceId: `loaner_${loanerIdx}_${defId}`,
        cardDefinitionId: defId,
        binderMasteryBonus: 0,
        fundingSource: "LOANER_PRACTICE",
        isLoaner: true,
      }),
    );
    loanerIdx += 1;
  }

  if (chosen.length !== DECK_SIZE) {
    throw new Error("Failed to construct 3-Slab Starter Loaner Deck.");
  }
  return [chosen[0], chosen[1], chosen[2]];
}

const ALL_LEGAL_UNORDERED_TRIPLES: ReadonlyArray<readonly [number, number, number, number]> = (() => {
  const triples: Array<[number, number, number, number]> = [];
  const n = CATALOG_COMBAT_CARDS.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      for (let k = j + 1; k < n; k++) {
        const stars =
          CATALOG_COMBAT_CARDS[i].stars +
          CATALOG_COMBAT_CARDS[j].stars +
          CATALOG_COMBAT_CARDS[k].stars;
        if (stars <= MAX_DECK_STARS) {
          triples.push([i, j, k, stars]);
        }
      }
    }
  }
  return triples;
})();

const BOT_STAR_BAND_LOW = ALL_LEGAL_UNORDERED_TRIPLES.filter(([, , , stars]) => stars >= 5 && stars <= 7);
const BOT_STAR_BAND_MID = ALL_LEGAL_UNORDERED_TRIPLES.filter(([, , , stars]) => stars >= 7 && stars <= 9);
const BOT_STAR_BAND_HIGH = ALL_LEGAL_UNORDERED_TRIPLES.filter(([, , , stars]) => stars >= 8 && stars <= 10);

const PERMUTATIONS_3: readonly [number, number, number][] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

/**
 * Deterministically picks a legal <= 10-star House Bot deck scaled to the player's rating band.
 */
export function buildHouseBotDeck(
  bandRating: number,
  seedKey: string,
): [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] {
  const safeRating = assertSafeInteger(bandRating, "bandRating");
  const cleanSeed = String(seedKey || "").trim();
  if (!cleanSeed) {
    throw new Error("seedKey is required for buildHouseBotDeck.");
  }

  const bandTriples =
    safeRating < 1000 ? BOT_STAR_BAND_LOW : safeRating < BOT_RATING_CAP ? BOT_STAR_BAND_MID : BOT_STAR_BAND_HIGH;
  const mastery = safeRating >= BOT_RATING_CAP ? 3 : 0;
  const digest = createHash(DECK_DUEL_HASH_ALGORITHM)
    .update(Buffer.from(`sealpack:house_bot_deck:${cleanSeed}`, "utf8"))
    .digest();

  const pickIdx = digest.readUInt32BE(0) % bandTriples.length;
  const permIdx = digest.readUInt32BE(4) % PERMUTATIONS_3.length;
  const triple = bandTriples[pickIdx];
  const perm = PERMUTATIONS_3[permIdx];

  const slotCards = perm.map((pos, lane) => {
    const cat = CATALOG_COMBAT_CARDS[triple[pos]];
    return buildCardSnapshotFromCatalog({
      cardInstanceId: `bot_deck_${cleanSeed}_${lane}_${cat.cardDefinitionId}`,
      cardDefinitionId: cat.cardDefinitionId,
      binderMasteryBonus: mastery,
      fundingSource: "HOUSE_BOT",
      isLoaner: false,
    });
  });

  return [slotCards[0], slotCards[1], slotCards[2]];
}

/**
 * Returns ONLY Partial Intel for opponent scouting (faction counts + total stars + Vanguard Lane 0).
 * Explicitly omits Lanes 1 & 2, cardInstanceId, FMV, salt, or Vault/payment metadata.
 */
export function buildPartialIntelPreview(
  defenderDeck: readonly [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot],
): PartialIntelPreview {
  const factionCounts: Record<CombatFaction, number> = { spark: 0, nova: 0, sovereign: 0 };
  let totalStars = 0;
  for (const card of defenderDeck) {
    factionCounts[card.combatFaction] += 1;
    totalStars += assertSafeInteger(card.stars, "card.stars");
  }
  const vanguard = defenderDeck[0];
  return {
    factionCounts,
    totalStars,
    revealedVanguard: {
      cardDefinitionId: vanguard.cardDefinitionId,
      name: vanguard.name,
      combatFaction: vanguard.combatFaction,
      rarity: vanguard.rarity,
      stars: assertSafeInteger(vanguard.stars, "vanguard.stars"),
      grade: vanguard.grade,
    },
  };
}

/**
 * Canonical serializer (`sealpack.duel.canonical.v1`):
 * - UTF-8 JSON with zero whitespace.
 * - Object keys recursively sorted in Unicode code-point order; `undefined` keys omitted.
 * - Arrays preserve exact positional ordering (`undefined` or non-plain elements throw).
 * - Explicit `null` preserved; numbers must be finite safe integers (`-0` normalized to `0`).
 * - Rejects Date, RegExp, Map, Set, class instances, floats, NaN, Infinity, bigint, symbols, functions.
 */
export function canonicalSerializeDuel(value: unknown): string {
  return encodeCanonicalValue(value, "$");
}

function encodeCanonicalValue(value: unknown, path: string): string {
  if (value === null) {
    return "null";
  }
  if (typeof value === "boolean") {
    return value ? "true" : "false";
  }
  if (typeof value === "number") {
    const safe = assertSafeInteger(value, path);
    return String(safe);
  }
  if (typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "undefined") {
    throw new Error(`Cannot canonical-serialize undefined at ${path}.`);
  }
  if (typeof value !== "object") {
    throw new Error(`Unsupported value type "${typeof value}" at ${path}.`);
  }

  if (Array.isArray(value)) {
    const parts: string[] = [];
    for (let i = 0; i < value.length; i++) {
      parts.push(encodeCanonicalValue(value[i], `${path}[${i}]`));
    }
    return `[${parts.join(",")}]`;
  }

  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`Non-plain object prototype is not permitted at ${path}.`);
  }

  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const entries: string[] = [];
  for (const k of keys) {
    entries.push(`${JSON.stringify(k)}:${encodeCanonicalValue(obj[k], `${path}.${k}`)}`);
  }
  return `{${entries.join(",")}}`;
}

export function sha256Utf8Hex(canonicalPayload: string): string {
  return createHash(DECK_DUEL_HASH_ALGORITHM)
    .update(Buffer.from(canonicalPayload, "utf8"))
    .digest("hex");
}

function normalizeValidatedSideSnapshot(side: DuelSideSnapshot, mode: DuelMode, label: string): DuelSideSnapshot {
  const cleanWallet = String(side.wallet || "").trim().toLowerCase();
  if (!cleanWallet) {
    throw new Error(`${label}.wallet is required.`);
  }
  const allowHouseBotFunding = Boolean(side.isBot);
  const validationInputs: DeckCardValidationInput[] = side.cards.map((c) => {
    const cat = getCatalogCombatCard(c.cardDefinitionId);
    return {
      cardInstanceId: c.cardInstanceId,
      cardDefinitionId: cat.cardDefinitionId,
      collectionId: cat.collectionId,
      rarity: cat.rarity,
      grade: cat.grade,
      ownershipState: "OWNED",
      fundingSource: c.fundingSource,
      isLoaner: c.isLoaner,
      binderMasteryBonus: c.binderMasteryBonus,
    };
  });
  const check = validateDeckComposition(validationInputs, { mode, allowHouseBotFunding });
  if (!check.valid) {
    throw new Error(`${label} deck invalid: ${check.errors.join(" ")}`);
  }

  const normalizedCards = side.cards.map((c) =>
    buildCardSnapshotFromCatalog({
      cardInstanceId: c.cardInstanceId,
      cardDefinitionId: c.cardDefinitionId,
      binderMasteryBonus: assertSafeInteger(c.binderMasteryBonus, `${label}.${c.cardDefinitionId}.binderMasteryBonus`),
      fundingSource: c.fundingSource,
      isLoaner: c.isLoaner,
    }),
  ) as [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];

  return {
    wallet: cleanWallet,
    isBot: Boolean(side.isBot),
    cards: normalizedCards,
  };
}

/**
 * Pure integer deterministic battle engine (`rulesVersion = "deck_duel_v2"`).
 */
export function resolveDeckDuelV2(rawInput: DuelInputSnapshot): DuelResolutionResult {
  if (rawInput.rulesVersion !== DECK_DUEL_RULES_VERSION) {
    throw new Error(
      `Unsupported rulesVersion "${String(rawInput.rulesVersion)}"; expected "${DECK_DUEL_RULES_VERSION}".`,
    );
  }
  const cleanSeasonId = String(rawInput.seasonId || "").trim();
  if (!cleanSeasonId) {
    throw new Error("seasonId is required.");
  }

  const challenger = normalizeValidatedSideSnapshot(rawInput.challenger, rawInput.mode, "challenger");
  const defender = normalizeValidatedSideSnapshot(rawInput.defender, rawInput.mode, "defender");
  if (challenger.wallet === defender.wallet) {
    throw new Error("Self-duel is not permitted (challenger and defender wallets must differ).");
  }

  const inputSnapshot: DuelInputSnapshot = {
    rulesVersion: DECK_DUEL_RULES_VERSION,
    seasonId: cleanSeasonId,
    mode: rawInput.mode,
    challenger,
    defender,
  };

  const challengerTotalStars = challenger.cards.reduce((sum, c) => sum + c.stars, 0);
  const defenderTotalStars = defender.cards.reduce((sum, c) => sum + c.stars, 0);

  const challengerSynergy = computeDeckSynergy([
    challenger.cards[0].combatFaction,
    challenger.cards[1].combatFaction,
    challenger.cards[2].combatFaction,
  ]);
  const defenderSynergy = computeDeckSynergy([
    defender.cards[0].combatFaction,
    defender.cards[1].combatFaction,
    defender.cards[2].combatFaction,
  ]);

  const lanes: LaneCombatBreakdown[] = [];
  let challengerLaneWins = 0;
  let defenderLaneWins = 0;
  let challengerTotalPower = 0;
  let defenderTotalPower = 0;
  let challengerHighestLanePower = 0;
  let defenderHighestLanePower = 0;

  for (let i = 0; i < 3; i++) {
    const laneIndex = i as 0 | 1 | 2;
    const laneRole = LANE_ROLES[laneIndex];
    const ca = challenger.cards[laneIndex];
    const cd = defender.cards[laneIndex];

    const rel = getFactionRelation(ca.combatFaction, cd.combatFaction);
    const factionRelation =
      rel === 1 ? "ADVANTAGE" : rel === -1 ? "DISADVANTAGE" : "NEUTRAL";

    const advPct =
      laneIndex === 1 ? FACTION_MULTIPLIER_PCT.ADV_LANE_2 : FACTION_MULTIPLIER_PCT.ADV_LANE_1_3;
    const disadvPct =
      laneIndex === 2
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_3_ANCHOR
        : FACTION_MULTIPLIER_PCT.DISADV_LANE_1_2;

    const challengerMultiplierPct =
      rel === 1 ? advPct : rel === -1 ? disadvPct : FACTION_MULTIPLIER_PCT.NEUTRAL;
    const defenderMultiplierPct =
      rel === -1 ? advPct : rel === 1 ? disadvPct : FACTION_MULTIPLIER_PCT.NEUTRAL;

    const challengerScaledBase = Math.floor((ca.basePower * challengerMultiplierPct) / 100);
    const defenderScaledBase = Math.floor((cd.basePower * defenderMultiplierPct) / 100);

    const challengerVanguardBonus =
      laneIndex === 0 && (ca.rarity === "common" || ca.rarity === "uncommon")
        ? VANGUARD_LOW_RARITY_BONUS
        : 0;
    const defenderVanguardBonus =
      laneIndex === 0 && (cd.rarity === "common" || cd.rarity === "uncommon")
        ? VANGUARD_LOW_RARITY_BONUS
        : 0;

    const challengerUnderdogBonus = computeLowCardUnderdogBonus(
      challengerTotalStars,
      defenderTotalStars,
      ca.rarity,
    );
    const defenderUnderdogBonus = computeLowCardUnderdogBonus(
      defenderTotalStars,
      challengerTotalStars,
      cd.rarity,
    );

    const challengerFinalPower =
      challengerScaledBase +
      ca.gradeBonus +
      ca.binderMasteryBonus +
      challengerSynergy.bonusPerLane +
      challengerVanguardBonus +
      challengerUnderdogBonus;

    const defenderFinalPower =
      defenderScaledBase +
      cd.gradeBonus +
      cd.binderMasteryBonus +
      defenderSynergy.bonusPerLane +
      defenderVanguardBonus +
      defenderUnderdogBonus;

    let laneWinner: "CHALLENGER" | "DEFENDER" | "TIE" = "TIE";
    if (challengerFinalPower > defenderFinalPower) {
      laneWinner = "CHALLENGER";
      challengerLaneWins += 1;
    } else if (defenderFinalPower > challengerFinalPower) {
      laneWinner = "DEFENDER";
      defenderLaneWins += 1;
    }

    challengerTotalPower += challengerFinalPower;
    defenderTotalPower += defenderFinalPower;
    if (challengerFinalPower > challengerHighestLanePower) {
      challengerHighestLanePower = challengerFinalPower;
    }
    if (defenderFinalPower > defenderHighestLanePower) {
      defenderHighestLanePower = defenderFinalPower;
    }

    lanes.push({
      laneIndex,
      laneRole,
      challengerCardDefinitionId: ca.cardDefinitionId,
      defenderCardDefinitionId: cd.cardDefinitionId,
      challengerFaction: ca.combatFaction,
      defenderFaction: cd.combatFaction,
      factionRelation,
      challengerMultiplierPct,
      defenderMultiplierPct,
      challengerScaledBase,
      defenderScaledBase,
      challengerGradeBonus: ca.gradeBonus,
      defenderGradeBonus: cd.gradeBonus,
      challengerMasteryBonus: ca.binderMasteryBonus,
      defenderMasteryBonus: cd.binderMasteryBonus,
      challengerSynergyBonus: challengerSynergy.bonusPerLane,
      defenderSynergyBonus: defenderSynergy.bonusPerLane,
      challengerVanguardBonus,
      defenderVanguardBonus,
      challengerUnderdogBonus,
      defenderUnderdogBonus,
      challengerFinalPower,
      defenderFinalPower,
      laneWinner,
    });
  }

  let outcome: DuelOutcome = "DRAW";
  let tieBreakerUsed: DuelTieBreaker = "EXACT_DRAW";

  if (challengerLaneWins !== defenderLaneWins) {
    outcome = challengerLaneWins > defenderLaneWins ? "CHALLENGER_WIN" : "DEFENDER_WIN";
    tieBreakerUsed = "LANE_WINS";
  } else if (challengerTotalPower !== defenderTotalPower) {
    outcome = challengerTotalPower > defenderTotalPower ? "CHALLENGER_WIN" : "DEFENDER_WIN";
    tieBreakerUsed = "TOTAL_POWER";
  } else if (challengerHighestLanePower !== defenderHighestLanePower) {
    outcome = challengerHighestLanePower > defenderHighestLanePower ? "CHALLENGER_WIN" : "DEFENDER_WIN";
    tieBreakerUsed = "HIGHEST_LANE";
  }

  const combatLog: DuelCombatLog = {
    challengerTotalStars,
    defenderTotalStars,
    challengerSynergyKind: challengerSynergy.kind,
    defenderSynergyKind: defenderSynergy.kind,
    challengerSynergyBonus: challengerSynergy.bonusPerLane,
    defenderSynergyBonus: defenderSynergy.bonusPerLane,
    lanes: [lanes[0], lanes[1], lanes[2]],
    challengerLaneWins,
    defenderLaneWins,
    challengerTotalPower,
    defenderTotalPower,
    challengerHighestLanePower,
    defenderHighestLanePower,
  };

  const resultSha256 = computeDuelResultSha256({
    rulesVersion: DECK_DUEL_RULES_VERSION,
    inputSnapshot,
    combatLog,
    outcome,
    tieBreakerUsed,
  });

  return {
    canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
    hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
    rulesVersion: DECK_DUEL_RULES_VERSION,
    inputSnapshot,
    combatLog,
    outcome,
    tieBreakerUsed,
    resultSha256,
  };
}

export function computeDuelResultSha256(params: {
  rulesVersion: string;
  inputSnapshot: DuelInputSnapshot;
  combatLog: DuelCombatLog;
  outcome: DuelOutcome;
  tieBreakerUsed: DuelTieBreaker;
}): string {
  const canonical = canonicalSerializeDuel({
    canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
    hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
    rulesVersion: params.rulesVersion,
    inputSnapshot: params.inputSnapshot,
    combatLog: params.combatLog,
    outcome: params.outcome,
    tieBreakerUsed: params.tieBreakerUsed,
  });
  return sha256Utf8Hex(canonical);
}

export const DUEL_ENGINE_REGISTRY: Readonly<
  Record<string, (input: DuelInputSnapshot) => DuelResolutionResult>
> = {
  [DECK_DUEL_RULES_VERSION]: resolveDeckDuelV2,
};

/**
 * Verifies Replay Consistency Verification of a stored duel record under its recorded rulesVersion.
 */
export function verifyReplayConsistency(record: {
  rulesVersion: string;
  inputSnapshot: DuelInputSnapshot;
  combatLog: DuelCombatLog;
  outcome: DuelOutcome;
  tieBreakerUsed: DuelTieBreaker;
  resultSha256: string;
}): ReplayVerificationResult {
  const runner = Object.hasOwn(DUEL_ENGINE_REGISTRY, record.rulesVersion)
    ? DUEL_ENGINE_REGISTRY[record.rulesVersion]
    : undefined;
  if (!runner) {
    return {
      consistent: false,
      reason: `UNKNOWN_RULES_VERSION: "${record.rulesVersion}".`,
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: null,
    };
  }

  let storedCanonicalInput: string;
  let recomputed: DuelResolutionResult;
  try {
    storedCanonicalInput = canonicalSerializeDuel(record.inputSnapshot);
    recomputed = runner(record.inputSnapshot);
  } catch (err) {
    return {
      consistent: false,
      reason: `INVALID_INPUT_SNAPSHOT: ${err instanceof Error ? err.message : String(err)}`,
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: null,
    };
  }

  let storedCanonicalLog: string;
  try {
    storedCanonicalLog = canonicalSerializeDuel(record.combatLog);
  } catch (err) {
    return {
      consistent: false,
      reason: `INVALID_COMBAT_LOG: ${err instanceof Error ? err.message : String(err)}`,
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  const recomputedCanonicalInput = canonicalSerializeDuel(recomputed.inputSnapshot);
  if (storedCanonicalInput !== recomputedCanonicalInput) {
    return {
      consistent: false,
      reason:
        "INPUT_SNAPSHOT_MISMATCH: stored inputSnapshot contains modified or non-canonical fields.",
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  const recomputedCanonicalLog = canonicalSerializeDuel(recomputed.combatLog);

  if (record.outcome !== recomputed.outcome) {
    return {
      consistent: false,
      reason: `OUTCOME_MISMATCH: expected ${recomputed.outcome}, found ${record.outcome}.`,
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  if (record.tieBreakerUsed !== recomputed.tieBreakerUsed) {
    return {
      consistent: false,
      reason: `TIE_BREAKER_MISMATCH: expected ${recomputed.tieBreakerUsed}, found ${record.tieBreakerUsed}.`,
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  if (storedCanonicalLog !== recomputedCanonicalLog) {
    return {
      consistent: false,
      reason: "COMBAT_LOG_MISMATCH: stored combatLog does not match deterministic engine output.",
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  if (record.resultSha256 !== recomputed.resultSha256) {
    return {
      consistent: false,
      reason: "HASH_MISMATCH: stored resultSha256 does not match canonical digest.",
      verificationLabel: DUEL_VERIFICATION_LABEL,
      disclaimer: DUEL_VERIFICATION_DISCLAIMER,
      rulesVersion: record.rulesVersion,
      canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
      hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
      storedSha256: record.resultSha256,
      recomputedSha256: recomputed.resultSha256,
    };
  }

  return {
    consistent: true,
    reason: null,
    verificationLabel: DUEL_VERIFICATION_LABEL,
    disclaimer: DUEL_VERIFICATION_DISCLAIMER,
    rulesVersion: record.rulesVersion,
    canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
    hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
    storedSha256: record.resultSha256,
    recomputedSha256: recomputed.resultSha256,
  };
}

export function computeDuelTier(rating: number): DuelTier {
  const r = assertSafeInteger(rating, "rating");
  if (r >= 1500) return "SOVEREIGN";
  if (r >= 1300) return "OBSIDIAN";
  if (r >= 1150) return "GOLD";
  if (r >= 1050) return "SILVER";
  return "BRONZE";
}

export type RatingCapReason =
  | "PRACTICE_MODE"
  | "DAILY_RATING_CAP"
  | "BOT_RATING_CAP"
  | "LOW_STAR_OPPONENT_CAP"
  | "GLOBAL_BOUNDS"
  | null;

export interface ChallengerRatingCalculation {
  ratingBefore: number;
  ratingAfter: number;
  rawDelta: number;
  actualDelta: number;
  expectedWinBp: number;
  kFactor: number;
  ratingApplied: boolean;
  ratingCapped: boolean;
  capReason: RatingCapReason;
  tierBefore: DuelTier;
  tierAfter: DuelTier;
}

/**
 * Seasonal Challenger Rating (asymmetric: passive offline defenders are never penalized).
 * Eligibility MUST pass `rankedMatchesSettledToday` (by mode/settlement, NEVER `xp_awarded > 0`).
 */
export function computeSeasonalChallengerRating(params: {
  mode: DuelMode;
  outcome: DuelOutcome;
  ratingBefore: number;
  defenderRating: number;
  defenderTotalStars: number;
  rankedMatchesSettledToday: number;
  usesLoaner?: boolean;
}): ChallengerRatingCalculation {
  const ratingBefore = clampInt(params.ratingBefore, MIN_RATING, MAX_RATING);
  const defenderRating = clampInt(params.defenderRating, MIN_RATING, MAX_RATING);
  const defenderStars = assertSafeInteger(params.defenderTotalStars, "defenderTotalStars");
  const settledCount = assertSafeInteger(params.rankedMatchesSettledToday, "rankedMatchesSettledToday");
  if (settledCount < 0) {
    throw new Error("rankedMatchesSettledToday must be non-negative.");
  }

  const tierBefore = computeDuelTier(ratingBefore);
  const makeUnapplied = (ratingCapped: boolean, capReason: RatingCapReason): ChallengerRatingCalculation => ({
    ratingBefore,
    ratingAfter: ratingBefore,
    rawDelta: 0,
    actualDelta: 0,
    expectedWinBp: 5000,
    kFactor: 0,
    ratingApplied: false,
    ratingCapped,
    capReason,
    tierBefore,
    tierAfter: tierBefore,
  });

  if (params.mode === "PRACTICE" || params.usesLoaner) {
    return makeUnapplied(false, "PRACTICE_MODE");
  }
  if (settledCount >= DAILY_RANKED_RATING_DUEL_CAP) {
    return makeUnapplied(true, "DAILY_RATING_CAP");
  }
  if (params.mode === "RANKED_BOT" && ratingBefore >= BOT_RATING_CAP) {
    return makeUnapplied(true, "BOT_RATING_CAP");
  }

  const diff = clampInt(defenderRating - ratingBefore, -400, 400);
  const expectedWinBp = clampInt(5000 - diff * 10, 1000, 9000);
  const actualScoreBp =
    params.outcome === "CHALLENGER_WIN" ? 10000 : params.outcome === "DRAW" ? 5000 : 0;
  const kFactor = params.mode === "RANKED_PVP" ? PVP_RATING_K : BOT_RATING_K;
  const rawDelta = Math.floor((kFactor * (actualScoreBp - expectedWinBp)) / 10000);

  let effectiveTarget = ratingBefore + rawDelta;
  let ratingCapped = false;
  let capReason: RatingCapReason = null;

  if (
    params.mode === "RANKED_PVP" &&
    params.outcome === "CHALLENGER_WIN" &&
    ratingBefore >= LOW_STAR_DUMMY_RATING_THRESHOLD &&
    defenderStars < LOW_STAR_DUMMY_MIN_STARS &&
    rawDelta > LOW_STAR_DUMMY_MAX_GAIN
  ) {
    effectiveTarget = ratingBefore + LOW_STAR_DUMMY_MAX_GAIN;
    ratingCapped = true;
    capReason = "LOW_STAR_OPPONENT_CAP";
  }

  if (params.mode === "RANKED_BOT" && effectiveTarget > BOT_RATING_CAP) {
    effectiveTarget = BOT_RATING_CAP;
    ratingCapped = true;
    capReason = "BOT_RATING_CAP";
  }

  const clampedTarget = clampInt(effectiveTarget, MIN_RATING, MAX_RATING);
  if (clampedTarget !== effectiveTarget && !ratingCapped) {
    ratingCapped = true;
    capReason = "GLOBAL_BOUNDS";
  }

  const actualDelta = clampedTarget - ratingBefore;
  return {
    ratingBefore,
    ratingAfter: clampedTarget,
    rawDelta,
    actualDelta,
    expectedWinBp,
    kFactor,
    ratingApplied: true,
    ratingCapped,
    capReason,
    tierBefore,
    tierAfter: computeDuelTier(clampedTarget),
  };
}

export interface DuelMatchXpCalculation {
  baseXp: number;
  firstWinBonusXp: number;
  xpAwarded: number;
  xpCapped: boolean;
  countsTowardDailyCaps: boolean;
  countsTowardMissions: boolean;
}

/**
 * Computes Challenger XP for a settled duel.
 * Eligibility MUST use `rankedMatchesSettledToday` (by settled Ranked mode, NEVER `xp_awarded > 0`).
 */
export function computeDuelMatchXp(params: {
  mode: DuelMode;
  outcome: DuelOutcome;
  rankedMatchesSettledToday: number;
  hasRankedWinToday: boolean;
  usesLoaner?: boolean;
}): DuelMatchXpCalculation {
  const settledCount = assertSafeInteger(params.rankedMatchesSettledToday, "rankedMatchesSettledToday");
  if (settledCount < 0) {
    throw new Error("rankedMatchesSettledToday must be non-negative.");
  }

  if (params.mode === "PRACTICE" || params.usesLoaner) {
    return {
      baseXp: 0,
      firstWinBonusXp: 0,
      xpAwarded: 0,
      xpCapped: false,
      countsTowardDailyCaps: false,
      countsTowardMissions: false,
    };
  }

  if (settledCount >= DAILY_DUEL_MATCH_XP_CAP) {
    return {
      baseXp: 0,
      firstWinBonusXp: 0,
      xpAwarded: 0,
      xpCapped: true,
      countsTowardDailyCaps: true,
      countsTowardMissions: true,
    };
  }

  const baseXp = DUEL_XP_REWARDS[params.outcome];
  const firstWinBonusXp =
    params.outcome === "CHALLENGER_WIN" && !params.hasRankedWinToday
      ? DUEL_XP_REWARDS.FIRST_RANKED_WIN_BONUS
      : 0;

  return {
    baseXp,
    firstWinBonusXp,
    xpAwarded: baseXp + firstWinBonusXp,
    xpCapped: false,
    countsTowardDailyCaps: true,
    countsTowardMissions: true,
  };
}

/**
 * Ranked PvP pair cooldown key — intentionally excludes challenger & defender deck hashes
 * so editing a deck cannot reset the daily ranked cooldown between two wallets.
 */
export function computeRankedPairCooldownKey(
  seasonId: string,
  challengerWallet: string,
  defenderWallet: string,
  playDayUtc: string,
): string {
  const s = String(seasonId || "").trim();
  const c = String(challengerWallet || "").trim().toLowerCase();
  const d = String(defenderWallet || "").trim().toLowerCase();
  const day = String(playDayUtc || "").trim();
  if (!s || !c || !d || !day) {
    throw new Error("seasonId, challengerWallet, defenderWallet, and playDayUtc are required.");
  }
  return `${s}:${c}:${d}:${day}`;
}

export function buildDuelProgressionIdempotencyKeys(duelId: string): {
  playedKey: string;
  wonKey: string;
} {
  const cleanId = String(duelId || "").trim();
  if (!cleanId) {
    throw new Error("duelId is required.");
  }
  return {
    playedKey: `duel_played:${cleanId}`,
    wonKey: `duel_won:${cleanId}`,
  };
}

const COUNTER_BY_FACTION: Record<CombatFaction, string> = {
  spark: "Sovereign",
  nova: "Spark",
  sovereign: "Nova",
};

const CAPITALIZED_FACTION: Record<CombatFaction, string> = {
  spark: "Spark",
  nova: "Nova",
  sovereign: "Sovereign",
};

/**
 * Deterministic 1-line post-match suggestion derived solely from combatLog.
 */
export function buildDeckAdvisorHint(result: DuelResolutionResult): string {
  const { combatLog, outcome } = result;
  const disadvantagedLanes = combatLog.lanes.filter((l) => l.factionRelation === "DISADVANTAGE");

  if (outcome === "CHALLENGER_WIN") {
    if (combatLog.challengerSynergyKind === "TRI_FACTION") {
      return "Tri-Faction synergy and lane counters secured the win; keep flexing Slot 2 around opponent Vanguard intel.";
    }
    return `Won ${combatLog.challengerLaneWins}-${combatLog.defenderLaneWins}; mixing all three factions unlocks +4 BP Tri-Faction synergy.`;
  }

  const tacticianLane = combatLog.lanes[1];
  if (tacticianLane.laneWinner === "DEFENDER" && tacticianLane.factionRelation === "DISADVANTAGE") {
    return `Tactician Lane 2 took a faction disadvantage (${CAPITALIZED_FACTION[tacticianLane.challengerFaction]} vs ${CAPITALIZED_FACTION[tacticianLane.defenderFaction]}); swapping a ${COUNTER_BY_FACTION[tacticianLane.defenderFaction]} card into Slot 2 flips that +28% lane multiplier.`;
  }

  if (disadvantagedLanes.length > 0) {
    const worst = disadvantagedLanes[0];
    return `Lane ${worst.laneIndex + 1} (${worst.laneRole}) faced a counter (${CAPITALIZED_FACTION[worst.challengerFaction]} vs ${CAPITALIZED_FACTION[worst.defenderFaction]}); placing a ${COUNTER_BY_FACTION[worst.defenderFaction]} Slab in Slot ${worst.laneIndex + 1} improves the matchup.`;
  }

  if (combatLog.challengerSynergyKind !== "TRI_FACTION") {
    return "Consider pairing Spark, Nova, and Sovereign in one deck to gain +4 BP/lane Tri-Faction synergy and full counter flexibility.";
  }

  return "Hold 25%+ unique Slabs in a core set to add +3 to +6 Binder Mastery BP across matching deck lanes.";
}
