import type {
  CardTemplate,
  CombatFaction,
  DeckSynergyKind,
  DuelTier,
  PullRecord,
} from "../services/api";

export const DECK_SIZE = 3 as const;
export const MAX_DECK_STARS = 10 as const;
export const DAILY_DUEL_MATCH_XP_CAP = 3 as const;
export const DAILY_RANKED_RATING_DUEL_CAP = 5 as const;
export const BOT_RATING_CAP = 1100 as const;

export const STAR_COST_BY_RARITY: Record<CardTemplate["rarity"], number> = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  mythic: 5,
};

export const BASE_POWER_BY_RARITY: Record<CardTemplate["rarity"], number> = {
  common: 100,
  uncommon: 105,
  rare: 110,
  epic: 115,
  mythic: 120,
};

export const SYNERGY_BONUS_BY_KIND: Record<DeckSynergyKind, number> = {
  TRI_FACTION: 4,
  MONO_FACTION: 3,
  MIXED: 2,
};

export const DAILY_FACTION_MAP: Record<string, CombatFaction> = {
  "daily-c1": "spark",
  "daily-u1": "spark",
  "daily-c4": "nova",
  "daily-u2": "nova",
  "daily-r1": "nova",
  "daily-c2": "sovereign",
  "daily-c3": "sovereign",
  "daily-e1": "sovereign",
};

export const FACTION_META: Record<
  CombatFaction,
  {
    label: string;
    short: string;
    color: string;
    bg: string;
    border: string;
    beats: CombatFaction;
    beatsLabel: string;
  }
> = {
  spark: {
    label: "Spark",
    short: "SPK",
    color: "#fb7185",
    bg: "rgba(251, 113, 133, 0.14)",
    border: "rgba(251, 113, 133, 0.42)",
    beats: "nova",
    beatsLabel: "Beats Nova",
  },
  nova: {
    label: "Nova",
    short: "NOV",
    color: "#22d3ee",
    bg: "rgba(34, 211, 238, 0.14)",
    border: "rgba(34, 211, 238, 0.42)",
    beats: "sovereign",
    beatsLabel: "Beats Sovereign",
  },
  sovereign: {
    label: "Sovereign",
    short: "SOV",
    color: "#f59e0b",
    bg: "rgba(245, 158, 11, 0.14)",
    border: "rgba(245, 158, 11, 0.42)",
    beats: "spark",
    beatsLabel: "Beats Spark",
  },
};

export const LANE_ROLE_META: readonly [
  { index: 0; name: string; short: string; rule: string },
  { index: 1; name: string; short: string; rule: string },
  { index: 2; name: string; short: string; rule: string },
] = [
  {
    index: 0,
    name: "Vanguard",
    short: "Lane 1",
    rule: "+3 BP for Common / Uncommon",
  },
  {
    index: 1,
    name: "Tactician",
    short: "Lane 2",
    rule: "Advantage boosted to +28%",
  },
  {
    index: 2,
    name: "Anchor",
    short: "Lane 3",
    rule: "Disadvantage softens to -5%",
  },
];

export const TIER_META: Record<DuelTier, { label: string; color: string; bg: string; border: string }> = {
  BRONZE: {
    label: "Bronze",
    color: "#d97706",
    bg: "rgba(217, 119, 6, 0.14)",
    border: "rgba(217, 119, 6, 0.4)",
  },
  SILVER: {
    label: "Silver",
    color: "#cbd5e1",
    bg: "rgba(203, 213, 225, 0.14)",
    border: "rgba(203, 213, 225, 0.4)",
  },
  GOLD: {
    label: "Gold",
    color: "#fbbf24",
    bg: "rgba(251, 191, 36, 0.15)",
    border: "rgba(251, 191, 36, 0.45)",
  },
  OBSIDIAN: {
    label: "Obsidian",
    color: "#a855f7",
    bg: "rgba(168, 85, 247, 0.16)",
    border: "rgba(168, 85, 247, 0.45)",
  },
  SOVEREIGN: {
    label: "Sovereign",
    color: "#c7f284",
    bg: "rgba(199, 242, 132, 0.16)",
    border: "rgba(199, 242, 132, 0.5)",
  },
};

export function resolveClientCombatFaction(pull: PullRecord): CombatFaction {
  if (pull.machineId === "spark" || pull.machineId === "nova" || pull.machineId === "sovereign") {
    if (pull.poolId?.startsWith("vault_")) {
      if (pull.card.artworkId.startsWith("relic-")) return "spark";
      if (pull.card.artworkId.startsWith("mecha-")) return "nova";
      if (pull.card.artworkId.startsWith("grail-")) return "sovereign";
    }
    return pull.machineId;
  }
  const mapped = DAILY_FACTION_MAP[pull.card.id];
  if (mapped) return mapped;
  if (pull.card.artworkId.startsWith("relic-")) return "spark";
  if (pull.card.artworkId.startsWith("mecha-")) return "nova";
  return "sovereign";
}

export function computeClientGradeBonus(grade: string): number {
  const upper = String(grade || "").toUpperCase();
  if (upper.includes("10 BLACK") || upper.includes("10 PRISTINE")) return 3;
  if (upper.includes("10")) return 2;
  if (upper.includes("9.5")) return 1;
  return 0;
}

export function computeClientSynergy(factions: CombatFaction[]): {
  kind: DeckSynergyKind | null;
  bonusPerLane: number;
  label: string;
} {
  if (factions.length !== 3) {
    return { kind: null, bonusPerLane: 0, label: "Select 3 Slabs" };
  }
  const unique = new Set(factions).size;
  if (unique === 3) {
    return { kind: "TRI_FACTION", bonusPerLane: SYNERGY_BONUS_BY_KIND.TRI_FACTION, label: "Tri-Faction (+4/lane)" };
  }
  if (unique === 1) {
    return { kind: "MONO_FACTION", bonusPerLane: SYNERGY_BONUS_BY_KIND.MONO_FACTION, label: "Mono-Faction (+3/lane)" };
  }
  return { kind: "MIXED", bonusPerLane: SYNERGY_BONUS_BY_KIND.MIXED, label: "Mixed Squad (+2/lane)" };
}

export function isPullDuelEligible(pull: PullRecord): boolean {
  const state = pull.ownershipState ?? pull.status;
  if (state !== "OWNED") return false;
  if (pull.isDemoSponsored === true || pull.arcPayment?.sponsored === true) return false;
  if (pull.fundingSource === "SPONSORED_DEMO" || pull.fundingSource === "HOUSE_BOT") return false;
  return true;
}

/**
 * Picks a legal 3-Slab starter deck (<= 10 stars, 3 distinct card definitions),
 * preferring Tri-Faction synergy and non-overspent star budgets when possible.
 */
export function pickAutoLegalDeck(ownedItems: PullRecord[]): PullRecord[] {
  const eligible = ownedItems.filter(isPullDuelEligible);
  const byDef = new Map<string, PullRecord>();
  for (const item of eligible) {
    const existing = byDef.get(item.card.id);
    if (!existing) {
      byDef.set(item.card.id, item);
      continue;
    }
    if (computeClientGradeBonus(item.card.grade) > computeClientGradeBonus(existing.card.grade)) {
      byDef.set(item.card.id, item);
    }
  }
  const uniqueCards = Array.from(byDef.values());
  if (uniqueCards.length < 3) return [];

  let bestCombo: PullRecord[] = [];
  let bestScore = -Infinity;

  const limit = Math.min(uniqueCards.length, 30);
  const pool = uniqueCards.slice(0, limit);
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      for (let k = j + 1; k < pool.length; k++) {
        const trio = [pool[i], pool[j], pool[k]];
        const stars = trio.reduce((acc, p) => acc + (STAR_COST_BY_RARITY[p.card.rarity] || 1), 0);
        if (stars > MAX_DECK_STARS) continue;
        const factions = trio.map(resolveClientCombatFaction);
        const syn = computeClientSynergy(factions);
        const baseSum = trio.reduce(
          (acc, p) => acc + (BASE_POWER_BY_RARITY[p.card.rarity] || 100) + computeClientGradeBonus(p.card.grade),
          0,
        );
        const score = baseSum + syn.bonusPerLane * 3 + stars * 2;
        if (score > bestScore) {
          bestScore = score;
          bestCombo = trio;
        }
      }
    }
  }
  return bestCombo;
}

export function generateIdempotencyKey(prefix = "dd"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID()}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
