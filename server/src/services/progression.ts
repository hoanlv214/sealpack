import type { CollectionMeta, RarityTier } from "../catalog/cards.js";
import { MACHINES, P0_COLLECTIONS } from "../catalog/cards.js";
import { getRegisteredCollections } from "../catalog/registry.js";

export const COLLECTION_SCORE_VERSION = "v1" as const;

export const RARITY_SCORE_POINTS: Record<RarityTier, number> = {
  common: 10,
  uncommon: 25,
  rare: 60,
  epic: 150,
  mythic: 350,
};

export const DUPLICATE_BONUS_RATIO = 0.2;
export const MAX_SCORED_DUPLICATES_PER_CARD = 3;

export const SET_MILESTONE_TIERS = [
  { pct: 25, bonus: 50 },
  { pct: 50, bonus: 125 },
  { pct: 75, bonus: 250 },
  { pct: 100, bonus: 500 },
] as const;

export interface OwnedCardForScore {
  collectionId: string;
  cardDefinitionId: string;
  rarity: RarityTier;
  ownershipState: "OWNED" | "BUYBACK_PENDING" | "BOUGHT_BACK" | "WITHDRAW_PENDING" | "WITHDRAWN" | "TRADE_PENDING" | "FROZEN";
}

export interface SetScoreBreakdown {
  collectionId: string;
  name: string;
  countsTowardMilestones: boolean;
  totalCards: number;
  uniqueOwned: number;
  totalOwnedCopies: number;
  completionPct: number;
  milestoneBonus: number;
  milestonesReached: number[];
}

export interface CollectionScoreBreakdown {
  formulaVersion: "v1";
  totalScore: number;
  uniqueCardPoints: number;
  duplicateBonusPoints: number;
  setMilestonePoints: number;
  ownedUniqueCount: number;
  ownedTotalCount: number;
  sets: SetScoreBreakdown[];
}

export const SCORE_ELIGIBLE_COLLECTION_IDS = new Set<string>(
  P0_COLLECTIONS.filter((c) => c.countsTowardCollectionScore).map((c) => c.collectionId),
);

export function computeCardIndividualScoreV1(rarity: RarityTier, isExtraDuplicate = false): number {
  const base = RARITY_SCORE_POINTS[rarity] || 0;
  return isExtraDuplicate ? Math.round(base * DUPLICATE_BONUS_RATIO) : base;
}

/**
 * Deterministic Collection Score v1:
 * - Only currently OWNED cards from score-eligible collections (excludes FREE_DAILY / daily_capsule) contribute.
 * - First owned copy of each unique card_definition_id awards full rarity points (10/25/60/150/350).
 * - Up to 3 extra owned copies of the same card_definition_id award 20% rarity points each (4th+ duplicate adds 0).
 * - Standard collections (countsTowardSetMilestones = true) award +50/+125/+250/+500 at 25%/50%/75%/100% unique set completion.
 */
export function computeCollectionScoreV1(
  instances: OwnedCardForScore[],
  collectionsOverride?: CollectionMeta[],
): CollectionScoreBreakdown {
  const collections =
    collectionsOverride && collectionsOverride.length > 0
      ? collectionsOverride
      : getRegisteredCollections({ includeDraft: true, includeArchived: true });
  const scoreEligibleIds = new Set<string>(
    collections.filter((c) => c.countsTowardCollectionScore).map((c) => c.collectionId),
  );
  const owned = instances.filter((c) => c.ownershipState === "OWNED");

  const countsByCardDef = new Map<string, { collectionId: string; rarity: RarityTier; count: number }>();
  for (const inst of owned) {
    const existing = countsByCardDef.get(inst.cardDefinitionId);
    if (existing) {
      existing.count += 1;
    } else {
      countsByCardDef.set(inst.cardDefinitionId, {
        collectionId: inst.collectionId,
        rarity: inst.rarity,
        count: 1,
      });
    }
  }

  let uniqueCardPoints = 0;
  let duplicateBonusPoints = 0;
  const uniqueByCollection = new Map<string, Set<string>>();
  const copiesByCollection = new Map<string, number>();

  for (const [cardDefId, info] of countsByCardDef.entries()) {
    if (scoreEligibleIds.has(info.collectionId)) {
      const basePts = RARITY_SCORE_POINTS[info.rarity] || 0;
      uniqueCardPoints += basePts;

      const scoredDupes = Math.min(MAX_SCORED_DUPLICATES_PER_CARD, Math.max(0, info.count - 1));
      if (scoredDupes > 0) {
        duplicateBonusPoints += scoredDupes * Math.round(basePts * DUPLICATE_BONUS_RATIO);
      }
    }

    if (!uniqueByCollection.has(info.collectionId)) {
      uniqueByCollection.set(info.collectionId, new Set());
    }
    uniqueByCollection.get(info.collectionId)!.add(cardDefId);
    copiesByCollection.set(info.collectionId, (copiesByCollection.get(info.collectionId) || 0) + info.count);
  }

  let setMilestonePoints = 0;
  const sets: SetScoreBreakdown[] = collections.map((col) => {
    const uniqueOwned = uniqueByCollection.get(col.collectionId)?.size || 0;
    const totalOwnedCopies = copiesByCollection.get(col.collectionId) || 0;
    const completionPct = col.totalCards > 0 ? Math.round((uniqueOwned / col.totalCards) * 1000) / 10 : 0;

    let milestoneBonus = 0;
    const milestonesReached: number[] = [];
    if (col.countsTowardSetMilestones) {
      for (const tier of SET_MILESTONE_TIERS) {
        if (completionPct >= tier.pct) {
          milestoneBonus += tier.bonus;
          milestonesReached.push(tier.pct);
        }
      }
      setMilestonePoints += milestoneBonus;
    }

    return {
      collectionId: col.collectionId,
      name: col.name,
      countsTowardMilestones: col.countsTowardSetMilestones,
      totalCards: col.totalCards,
      uniqueOwned,
      totalOwnedCopies,
      completionPct,
      milestoneBonus,
      milestonesReached,
    };
  });

  const totalScore = uniqueCardPoints + duplicateBonusPoints + setMilestonePoints;

  return {
    formulaVersion: COLLECTION_SCORE_VERSION,
    totalScore,
    uniqueCardPoints,
    duplicateBonusPoints,
    setMilestonePoints,
    ownedUniqueCount: countsByCardDef.size,
    ownedTotalCount: owned.length,
    sets,
  };
}

export interface LevelProgressInfo {
  level: number;
  totalXp: number;
  currentLevelMinXp: number;
  nextLevelMinXp: number;
  xpInCurrentLevel: number;
  xpNeededForNext: number;
  progressPct: number;
}

export function computeLevelV1(totalXp: number): LevelProgressInfo {
  const safeXp = Math.max(0, Math.floor(totalXp));
  const level = Math.floor(Math.sqrt(safeXp / 50)) + 1;
  const currentLevelMinXp = 50 * (level - 1) * (level - 1);
  const nextLevelMinXp = 50 * level * level;
  const xpInCurrentLevel = safeXp - currentLevelMinXp;
  const xpNeededForNext = Math.max(1, nextLevelMinXp - currentLevelMinXp);
  const progressPct = Math.min(100, Math.round((xpInCurrentLevel / xpNeededForNext) * 100));
  return {
    level,
    totalXp: safeXp,
    currentLevelMinXp,
    nextLevelMinXp,
    xpInCurrentLevel,
    xpNeededForNext,
    progressPct,
  };
}

export function getIsoWeekKeyUtc(date: Date): string {
  const tmp = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

export function getPeriodKey(cadence: "DAILY" | "WEEKLY" | "MILESTONE", now = new Date()): string {
  if (cadence === "MILESTONE") return "lifetime";
  if (cadence === "DAILY") return `daily:${now.toISOString().slice(0, 10)}`;
  return `weekly:${getIsoWeekKeyUtc(now)}`;
}

export function getPeriodBoundsUtc(
  cadence: "DAILY" | "WEEKLY" | "MILESTONE",
  now = new Date(),
): { start: Date | null; end: Date | null } {
  if (cadence === "MILESTONE") {
    return { start: null, end: null };
  }
  if (cadence === "DAILY") {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
    const end = new Date(start.getTime() + 86400000);
    return { start, end };
  }
  const utcDay = now.getUTCDay() || 7; // Mon=1..Sun=7
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - (utcDay - 1), 0, 0, 0, 0));
  const end = new Date(start.getTime() + 7 * 86400000);
  return { start, end };
}

export interface MissionSeedRow {
  missionId: string;
  code: string;
  title: string;
  description: string;
  cadence: "DAILY" | "WEEKLY" | "MILESTONE";
  metricType:
    | "PACKS_OPENED"
    | "COMBOS_OPENED"
    | "DISTINCT_CARDS_VERIFIED"
    | "UNIQUE_CARDS_IN_SET"
    | "COLLECTION_SCORE"
    | "BATTLES_PLAYED"
    | "BATTLES_WON"
    | "GIFTS_SENT"
    | "TRADES_COMPLETED"
    | "DAILY_CLAIMS"
    | "DAILY_STREAK"
    | "DUELS_PLAYED"
    | "DUELS_WON";
  targetValue: number;
  targetCollectionId: string | null;
  xpReward: number;
  cosmeticRewardId: string | null;
  sortOrder: number;
}

export const P0_MISSIONS_SEED: MissionSeedRow[] = [
  {
    missionId: "daily_open_1_pack",
    code: "DAILY_OPEN_1_PACK",
    title: "Crack Today's Seal",
    description: "Open 1 pack on Arc Testnet today.",
    cadence: "DAILY",
    metricType: "PACKS_OPENED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 40,
    cosmeticRewardId: null,
    sortOrder: 1,
  },
  {
    missionId: "daily_verify_1_card",
    code: "DAILY_VERIFY_1_CARD",
    title: "Proof Check-In",
    description: "Verify 1 distinct card's Walrus + slot commitment proof today.",
    cadence: "DAILY",
    metricType: "DISTINCT_CARDS_VERIFIED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 30,
    cosmeticRewardId: null,
    sortOrder: 2,
  },
  {
    missionId: "weekly_open_3_packs",
    code: "WEEKLY_OPEN_3_PACKS",
    title: "Weekly Breaker",
    description: "Open 3 packs this week across Spark, Nova, or Sovereign.",
    cadence: "WEEKLY",
    metricType: "PACKS_OPENED",
    targetValue: 3,
    targetCollectionId: null,
    xpReward: 120,
    cosmeticRewardId: null,
    sortOrder: 3,
  },
  {
    missionId: "weekly_open_1_combo",
    code: "WEEKLY_OPEN_1_COMBO",
    title: "Combo Ripper",
    description: "Rip at least 1 multi-card Combo Pack (3x or 5x) this week.",
    cadence: "WEEKLY",
    metricType: "COMBOS_OPENED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 100,
    cosmeticRewardId: null,
    sortOrder: 4,
  },
  {
    missionId: "milestone_verify_3_cards",
    code: "MILESTONE_VERIFY_3_CARDS",
    title: "Proof Auditor",
    description: "Verify 3 distinct eligible cards on Walrus to unlock the Proof Auditor badge.",
    cadence: "MILESTONE",
    metricType: "DISTINCT_CARDS_VERIFIED",
    targetValue: 3,
    targetCollectionId: null,
    xpReward: 150,
    cosmeticRewardId: "badge_proof_auditor",
    sortOrder: 5,
  },
  {
    missionId: "milestone_spark_5_unique",
    code: "MILESTONE_SPARK_5_UNIQUE",
    title: "Spark Binder Explorer",
    description: "Hold 5 unique Spark · Cyber Relics cards concurrently to unlock Holo Prism Frame.",
    cadence: "MILESTONE",
    metricType: "UNIQUE_CARDS_IN_SET",
    targetValue: 5,
    targetCollectionId: "spark",
    xpReward: 200,
    cosmeticRewardId: "frame_holo_prism",
    sortOrder: 6,
  },
  {
    missionId: "milestone_score_250",
    code: "MILESTONE_SCORE_250",
    title: "Obsidian Vault Threshold",
    description: "Reach 250 Collection Score v1 with held slabs to unlock Obsidian Gold Frame.",
    cadence: "MILESTONE",
    metricType: "COLLECTION_SCORE",
    targetValue: 250,
    targetCollectionId: null,
    xpReward: 250,
    cosmeticRewardId: "frame_obsidian_gold",
    sortOrder: 7,
  },
  {
    missionId: "milestone_score_600",
    code: "MILESTONE_SCORE_600",
    title: "Arc Neon Sovereign",
    description: "Reach 600 Collection Score v1 with held slabs to unlock Arc Neon Frame.",
    cadence: "MILESTONE",
    metricType: "COLLECTION_SCORE",
    targetValue: 600,
    targetCollectionId: null,
    xpReward: 400,
    cosmeticRewardId: "frame_arc_neon",
    sortOrder: 8,
  },
  {
    missionId: "milestone_play_1_battle",
    code: "MILESTONE_PLAY_1_BATTLE",
    title: "Arena Challenger",
    description: "Complete 1 Pack Battle (PvP or House Bot) to unlock Crimson Arena Frame.",
    cadence: "MILESTONE",
    metricType: "BATTLES_PLAYED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 100,
    cosmeticRewardId: "frame_crimson_arena",
    sortOrder: 9,
  },
  {
    missionId: "milestone_win_3_battles",
    code: "MILESTONE_WIN_3_BATTLES",
    title: "Arena Champion",
    description: "Win 3 Pack Battles to unlock the exclusive Arena Champion crest.",
    cadence: "MILESTONE",
    metricType: "BATTLES_WON",
    targetValue: 3,
    targetCollectionId: null,
    xpReward: 300,
    cosmeticRewardId: "badge_arena_champion",
    sortOrder: 10,
  },
  {
    missionId: "milestone_gift_1_pack",
    code: "MILESTONE_GIFT_1_PACK",
    title: "Pack Patron",
    description: "Send 1 Gift Pack to another collector on Arc Testnet to unlock the Generous Breaker crest.",
    cadence: "MILESTONE",
    metricType: "GIFTS_SENT",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 100,
    cosmeticRewardId: "badge_generous_breaker",
    sortOrder: 11,
  },
  {
    missionId: "milestone_complete_1_trade",
    code: "MILESTONE_COMPLETE_1_TRADE",
    title: "Vault Negotiator",
    description: "Complete 1 atomic P2P Card Trade to unlock the Emerald Exchange frame.",
    cadence: "MILESTONE",
    metricType: "TRADES_COMPLETED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 150,
    cosmeticRewardId: "frame_emerald_exchange",
    sortOrder: 12,
  },
  {
    missionId: "daily_claim_free_capsule",
    code: "DAILY_CLAIM_FREE_CAPSULE",
    title: "Daily Collector Check-In",
    description: "Claim your free Daily Capsule check-in pack today (collectible-only).",
    cadence: "DAILY",
    metricType: "DAILY_CLAIMS",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 25,
    cosmeticRewardId: null,
    sortOrder: 0,
  },
  {
    missionId: "milestone_streak_3_days",
    code: "MILESTONE_STREAK_3_DAYS",
    title: "3-Day Spark Streak",
    description: "Build a 3-day consecutive Daily Capsule streak to unlock the Streak Igniter crest.",
    cadence: "MILESTONE",
    metricType: "DAILY_STREAK",
    targetValue: 3,
    targetCollectionId: null,
    xpReward: 100,
    cosmeticRewardId: "badge_streak_spark",
    sortOrder: 13,
  },
  {
    missionId: "milestone_streak_7_days",
    code: "MILESTONE_STREAK_7_DAYS",
    title: "7-Day Solstice Streak",
    description: "Maintain a 7-day Daily Capsule streak to unlock the Daily Aurora Frame.",
    cadence: "MILESTONE",
    metricType: "DAILY_STREAK",
    targetValue: 7,
    targetCollectionId: null,
    xpReward: 250,
    cosmeticRewardId: "frame_daily_aurora",
    sortOrder: 14,
  },
  {
    missionId: "daily_play_1_duel",
    code: "DAILY_PLAY_1_DUEL",
    title: "Daily Arena Tactical Check-In",
    description: "Complete 1 Ranked 3-Slab Deck Duel today using owned Slabs.",
    cadence: "DAILY",
    metricType: "DUELS_PLAYED",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 15,
    cosmeticRewardId: null,
    sortOrder: 15,
  },
  {
    missionId: "daily_win_1_duel",
    code: "DAILY_WIN_1_DUEL",
    title: "Daily Tactician Victory",
    description: "Win 1 Ranked 3-Slab Deck Duel today to claim bonus Collector XP.",
    cadence: "DAILY",
    metricType: "DUELS_WON",
    targetValue: 1,
    targetCollectionId: null,
    xpReward: 20,
    cosmeticRewardId: null,
    sortOrder: 16,
  },
  {
    missionId: "milestone_win_5_duels",
    code: "MILESTONE_WIN_5_DUELS",
    title: "Deck Tactician",
    description: "Win 5 Ranked 3-Slab Deck Duels to unlock the Deck Tactician crest.",
    cadence: "MILESTONE",
    metricType: "DUELS_WON",
    targetValue: 5,
    targetCollectionId: null,
    xpReward: 150,
    cosmeticRewardId: "badge_duel_tactician",
    sortOrder: 17,
  },
  {
    missionId: "milestone_win_15_duels",
    code: "MILESTONE_WIN_15_DUELS",
    title: "Tactician Grandmaster",
    description: "Win 15 Ranked 3-Slab Deck Duels to unlock the Tactician Prism Frame.",
    cadence: "MILESTONE",
    metricType: "DUELS_WON",
    targetValue: 15,
    targetCollectionId: null,
    xpReward: 300,
    cosmeticRewardId: "frame_tactician_prism",
    sortOrder: 18,
  },
];

export interface CosmeticSeedRow {
  cosmeticId: string;
  kind: "FRAME" | "BADGE";
  name: string;
  description: string;
  cssClass: string;
  unlockRuleType: "DEFAULT" | "LEVEL" | "COLLECTION_SCORE" | "MISSION" | "SET_COMPLETION";
  unlockThreshold: number;
  unlockRef: string | null;
  sortOrder: number;
}

export const P0_COSMETICS_SEED: CosmeticSeedRow[] = [
  {
    cosmeticId: "frame_default",
    kind: "FRAME",
    name: "Standard Slab",
    description: "Factory-sealed dark acrylic graded slab casing.",
    cssClass: "frame-default",
    unlockRuleType: "DEFAULT",
    unlockThreshold: 0,
    unlockRef: null,
    sortOrder: 1,
  },
  {
    cosmeticId: "frame_holo_prism",
    kind: "FRAME",
    name: "Holo Prism Frame",
    description: "Refractive prism edge foil unlocked via Spark Binder Explorer or Level 2.",
    cssClass: "frame-holo-prism",
    unlockRuleType: "LEVEL",
    unlockThreshold: 2,
    unlockRef: "milestone_spark_5_unique",
    sortOrder: 2,
  },
  {
    cosmeticId: "frame_obsidian_gold",
    kind: "FRAME",
    name: "Obsidian Gold Frame",
    description: "24k Sovereign gold trim unlocked at 250 Collection Score v1.",
    cssClass: "frame-obsidian-gold",
    unlockRuleType: "COLLECTION_SCORE",
    unlockThreshold: 250,
    unlockRef: "milestone_score_250",
    sortOrder: 3,
  },
  {
    cosmeticId: "frame_arc_neon",
    kind: "FRAME",
    name: "Arc Neon Frame",
    description: "High-voltage cyan Arc aura unlocked at 600 Collection Score v1.",
    cssClass: "frame-arc-neon",
    unlockRuleType: "COLLECTION_SCORE",
    unlockThreshold: 600,
    unlockRef: "milestone_score_600",
    sortOrder: 4,
  },
  {
    cosmeticId: "frame_crimson_arena",
    kind: "FRAME",
    name: "Crimson Arena Frame",
    description: "Battle-forged crimson border unlocked after completing 1 Pack Battle.",
    cssClass: "frame-crimson-arena",
    unlockRuleType: "MISSION",
    unlockThreshold: 1,
    unlockRef: "milestone_play_1_battle",
    sortOrder: 5,
  },
  {
    cosmeticId: "frame_emerald_exchange",
    kind: "FRAME",
    name: "Emerald Exchange Frame",
    description: "Luminous emerald border unlocked after completing 1 atomic P2P card trade.",
    cssClass: "frame-emerald-exchange",
    unlockRuleType: "MISSION",
    unlockThreshold: 1,
    unlockRef: "milestone_complete_1_trade",
    sortOrder: 6,
  },
  {
    cosmeticId: "frame_daily_aurora",
    kind: "FRAME",
    name: "Daily Aurora Frame",
    description: "Iridescent dawn-aurora slab casing unlocked via a 7-day Daily Capsule streak.",
    cssClass: "frame-daily-aurora",
    unlockRuleType: "MISSION",
    unlockThreshold: 7,
    unlockRef: "milestone_streak_7_days",
    sortOrder: 7,
  },
  {
    cosmeticId: "frame_tactician_prism",
    kind: "FRAME",
    name: "Tactician Prism Frame",
    description: "Harmonic tri-faction border unlocked after winning 15 Ranked 3-Slab Deck Duels.",
    cssClass: "frame-tactician-prism",
    unlockRuleType: "MISSION",
    unlockThreshold: 15,
    unlockRef: "milestone_win_15_duels",
    sortOrder: 8,
  },
  {
    cosmeticId: "badge_genesis_collector",
    kind: "BADGE",
    name: "Genesis Collector",
    description: "Founding SealPack collector crest.",
    cssClass: "badge-genesis",
    unlockRuleType: "DEFAULT",
    unlockThreshold: 0,
    unlockRef: null,
    sortOrder: 10,
  },
  {
    cosmeticId: "badge_proof_auditor",
    kind: "BADGE",
    name: "Proof Auditor",
    description: "Awarded for verifying 3 distinct cards against Walrus proofs.",
    cssClass: "badge-auditor",
    unlockRuleType: "MISSION",
    unlockThreshold: 3,
    unlockRef: "milestone_verify_3_cards",
    sortOrder: 11,
  },
  {
    cosmeticId: "badge_set_hunter",
    kind: "BADGE",
    name: "Set Hunter",
    description: "Awarded at 150 Collection Score v1.",
    cssClass: "badge-hunter",
    unlockRuleType: "COLLECTION_SCORE",
    unlockThreshold: 150,
    unlockRef: null,
    sortOrder: 12,
  },
  {
    cosmeticId: "badge_vault_keeper",
    kind: "BADGE",
    name: "Vault Keeper",
    description: "Awarded at 400 Collection Score v1.",
    cssClass: "badge-keeper",
    unlockRuleType: "COLLECTION_SCORE",
    unlockThreshold: 400,
    unlockRef: null,
    sortOrder: 13,
  },
  {
    cosmeticId: "badge_arc_sovereign",
    kind: "BADGE",
    name: "Arc Sovereign",
    description: "Awarded upon reaching Collector Level 5.",
    cssClass: "badge-sovereign",
    unlockRuleType: "LEVEL",
    unlockThreshold: 5,
    unlockRef: null,
    sortOrder: 14,
  },
  {
    cosmeticId: "badge_arena_champion",
    kind: "BADGE",
    name: "Arena Champion",
    description: "Awarded for winning 3 Pack Battles in the Arena.",
    cssClass: "badge-champion",
    unlockRuleType: "MISSION",
    unlockThreshold: 3,
    unlockRef: "milestone_win_3_battles",
    sortOrder: 15,
  },
  {
    cosmeticId: "badge_generous_breaker",
    kind: "BADGE",
    name: "Generous Breaker",
    description: "Awarded for gifting a sealed pack to another collector on Arc Testnet.",
    cssClass: "badge-generous",
    unlockRuleType: "MISSION",
    unlockThreshold: 1,
    unlockRef: "milestone_gift_1_pack",
    sortOrder: 16,
  },
  {
    cosmeticId: "badge_streak_spark",
    kind: "BADGE",
    name: "Streak Igniter",
    description: "Awarded for reaching a 3-day consecutive Daily Capsule check-in streak.",
    cssClass: "badge-streak-spark",
    unlockRuleType: "MISSION",
    unlockThreshold: 3,
    unlockRef: "milestone_streak_3_days",
    sortOrder: 17,
  },
  {
    cosmeticId: "badge_duel_tactician",
    kind: "BADGE",
    name: "Deck Tactician",
    description: "Awarded for winning 5 Ranked 3-Slab Deck Duels.",
    cssClass: "badge-duel-tactician",
    unlockRuleType: "MISSION",
    unlockThreshold: 5,
    unlockRef: "milestone_win_5_duels",
    sortOrder: 18,
  },
];

export const MACHINE_TOTAL_CARDS_MAP = new Map<string, number>(
  MACHINES.map((m) => [m.id, m.cards.length]),
);
