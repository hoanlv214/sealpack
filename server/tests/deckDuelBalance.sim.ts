import type { RarityTier } from "../src/catalog/cards.js";
import {
  buildCardSnapshotFromCatalog,
  buildPartialIntelPreview,
  canonicalSerializeDuel,
  CATALOG_COMBAT_CARDS,
  DECK_DUEL_RULES_VERSION,
  FACTION_MULTIPLIER_PCT,
  getCatalogFactionSummary,
  LOW_CARD_UNDERDOG_CAP,
  LOW_CARD_UNDERDOG_PER_STAR,
  MAX_DECK_STARS,
  resolveDeckDuelV2,
  sha256Utf8Hex,
  SYNERGY_BONUS_BY_KIND,
  VANGUARD_LOW_RARITY_BONUS,
  type CombatFaction,
  type DuelDeckCardSnapshot,
} from "../src/services/deckDuelEngine.js";

const SIM_SEED = 20261210;
const FACTION_NAMES: readonly CombatFaction[] = ["spark", "nova", "sovereign"];
const FACTION_IDX: Record<CombatFaction, number> = { spark: 0, nova: 1, sovereign: 2 };
const RARITY_NAMES: readonly RarityTier[] = ["common", "uncommon", "rare", "epic", "mythic"];
const RARITY_IDX: Record<RarityTier, number> = { common: 0, uncommon: 1, rare: 2, epic: 3, mythic: 4 };
const PERMS: readonly [number, number, number][] = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];

// rel[fa * 3 + fb] => 1 (advantage), -1 (disadvantage), 0 (neutral)
const FACTION_REL = new Int8Array([
  0, 1, -1,
  -1, 0, 1,
  1, -1, 0,
]);

function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function assertCondition(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`BALANCE SIMULATION ASSERTION FAILED: ${message}`);
  }
}

const N_CARDS = CATALOG_COMBAT_CARDS.length;
const cId = CATALOG_COMBAT_CARDS.map((c) => c.cardDefinitionId);
const cFac = new Uint8Array(N_CARDS);
const cRar = new Uint8Array(N_CARDS);
const cStar = new Uint8Array(N_CARDS);
const cBase = new Int16Array(N_CARDS);
const cGrade = new Int16Array(N_CARDS);
const cFmv = new Float64Array(N_CARDS);
const cIsVault = new Uint8Array(N_CARDS);
const cIsDaily = new Uint8Array(N_CARDS);

for (let i = 0; i < N_CARDS; i++) {
  const c = CATALOG_COMBAT_CARDS[i];
  cFac[i] = FACTION_IDX[c.combatFaction];
  cRar[i] = RARITY_IDX[c.rarity];
  cStar[i] = c.stars;
  cBase[i] = c.basePower;
  cGrade[i] = c.gradeBonus;
  cFmv[i] = c.fmvUsdc;
  cIsVault[i] = c.collectionId === "grail_vault" ? 1 : 0;
  cIsDaily[i] = c.collectionId === "daily_capsule" ? 1 : 0;
}

// Enumerate ALL legal unordered 3-card triples (<= 10 stars)
const u0: number[] = [];
const u1: number[] = [];
const u2: number[] = [];
const uStars: number[] = [];
const starBudgetCounts = new Int32Array(MAX_DECK_STARS + 1);
let cntTri = 0;
let cntMono = 0;
let cntMixed = 0;
let cntDailyAny = 0;
let cntDailyPure = 0;
let cntVaultAny = 0;

for (let i = 0; i < N_CARDS; i++) {
  for (let j = i + 1; j < N_CARDS; j++) {
    for (let k = j + 1; k < N_CARDS; k++) {
      const stars = cStar[i] + cStar[j] + cStar[k];
      if (stars <= MAX_DECK_STARS) {
        u0.push(i);
        u1.push(j);
        u2.push(k);
        uStars.push(stars);
        starBudgetCounts[stars] += 1;

        const f0 = cFac[i], f1 = cFac[j], f2 = cFac[k];
        if (f0 === f1 && f1 === f2) cntMono += 1;
        else if (f0 !== f1 && f1 !== f2 && f0 !== f2) cntTri += 1;
        else cntMixed += 1;

        const dailyCnt = cIsDaily[i] + cIsDaily[j] + cIsDaily[k];
        if (dailyCnt >= 1) cntDailyAny += 1;
        if (dailyCnt === 3) cntDailyPure += 1;
        if (cIsVault[i] + cIsVault[j] + cIsVault[k] >= 1) cntVaultAny += 1;
      }
    }
  }
}

const N_UNORDERED = u0.length;
const N_ORDERED = N_UNORDERED * 6;
const oA = new Uint8Array(N_ORDERED);
const oB = new Uint8Array(N_ORDERED);
const oC = new Uint8Array(N_ORDERED);
const oStars = new Uint8Array(N_ORDERED);
const oSynType = new Uint8Array(N_ORDERED); // 0=mixed, 1=mono, 2=tri
const SYN_VALUES = [
  SYNERGY_BONUS_BY_KIND.MIXED,
  SYNERGY_BONUS_BY_KIND.MONO_FACTION,
  SYNERGY_BONUS_BY_KIND.TRI_FACTION,
];

for (let d = 0; d < N_UNORDERED; d++) {
  const tri = [u0[d], u1[d], u2[d]];
  const st = uStars[d];
  const f0 = cFac[tri[0]], f1 = cFac[tri[1]], f2 = cFac[tri[2]];
  const syn = f0 === f1 && f1 === f2 ? 1 : f0 !== f1 && f1 !== f2 && f0 !== f2 ? 2 : 0;
  for (let p = 0; p < 6; p++) {
    const idx = d * 6 + p;
    oA[idx] = tri[PERMS[p][0]];
    oB[idx] = tri[PERMS[p][1]];
    oC[idx] = tri[PERMS[p][2]];
    oStars[idx] = st;
    oSynType[idx] = syn;
  }
}

function fastFightDetailed(
  i: number,
  j: number,
  masteryA: number,
  masteryB: number,
): { score2: number; aLanes: number; bLanes: number; aTotal: number; bTotal: number } {
  const a0 = oA[i], a1 = oB[i], a2 = oC[i], aSt = oStars[i], aSyn = SYN_VALUES[oSynType[i]];
  const b0 = oA[j], b1 = oB[j], b2 = oC[j], bSt = oStars[j], bSyn = SYN_VALUES[oSynType[j]];

  const uA =
    bSt > aSt
      ? Math.min(LOW_CARD_UNDERDOG_CAP, (bSt - aSt) * LOW_CARD_UNDERDOG_PER_STAR)
      : 0;
  const uB =
    aSt > bSt
      ? Math.min(LOW_CARD_UNDERDOG_CAP, (aSt - bSt) * LOW_CARD_UNDERDOG_PER_STAR)
      : 0;

  // Lane 0 (Vanguard)
  const r0 = FACTION_REL[cFac[a0] * 3 + cFac[b0]];
  const mA0 =
    r0 === 1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_1_3
      : r0 === -1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_1_2
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const mB0 =
    r0 === -1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_1_3
      : r0 === 1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_1_2
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const pA0 =
    Math.floor((cBase[a0] * mA0) / 100) +
    cGrade[a0] +
    (cIsVault[a0] ? 0 : masteryA) +
    aSyn +
    (cRar[a0] <= 1 ? VANGUARD_LOW_RARITY_BONUS + uA : 0);
  const pB0 =
    Math.floor((cBase[b0] * mB0) / 100) +
    cGrade[b0] +
    (cIsVault[b0] ? 0 : masteryB) +
    bSyn +
    (cRar[b0] <= 1 ? VANGUARD_LOW_RARITY_BONUS + uB : 0);

  // Lane 1 (Tactician)
  const r1 = FACTION_REL[cFac[a1] * 3 + cFac[b1]];
  const mA1 =
    r1 === 1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_2
      : r1 === -1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_1_2
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const mB1 =
    r1 === -1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_2
      : r1 === 1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_1_2
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const pA1 =
    Math.floor((cBase[a1] * mA1) / 100) +
    cGrade[a1] +
    (cIsVault[a1] ? 0 : masteryA) +
    aSyn +
    (cRar[a1] <= 1 ? uA : 0);
  const pB1 =
    Math.floor((cBase[b1] * mB1) / 100) +
    cGrade[b1] +
    (cIsVault[b1] ? 0 : masteryB) +
    bSyn +
    (cRar[b1] <= 1 ? uB : 0);

  // Lane 2 (Anchor)
  const r2 = FACTION_REL[cFac[a2] * 3 + cFac[b2]];
  const mA2 =
    r2 === 1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_1_3
      : r2 === -1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_3_ANCHOR
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const mB2 =
    r2 === -1
      ? FACTION_MULTIPLIER_PCT.ADV_LANE_1_3
      : r2 === 1
        ? FACTION_MULTIPLIER_PCT.DISADV_LANE_3_ANCHOR
        : FACTION_MULTIPLIER_PCT.NEUTRAL;
  const pA2 =
    Math.floor((cBase[a2] * mA2) / 100) +
    cGrade[a2] +
    (cIsVault[a2] ? 0 : masteryA) +
    aSyn +
    (cRar[a2] <= 1 ? uA : 0);
  const pB2 =
    Math.floor((cBase[b2] * mB2) / 100) +
    cGrade[b2] +
    (cIsVault[b2] ? 0 : masteryB) +
    bSyn +
    (cRar[b2] <= 1 ? uB : 0);

  let aL = 0, bL = 0;
  if (pA0 > pB0) aL += 1;
  else if (pB0 > pA0) bL += 1;
  if (pA1 > pB1) aL += 1;
  else if (pB1 > pA1) bL += 1;
  if (pA2 > pB2) aL += 1;
  else if (pB2 > pA2) bL += 1;

  const aTot = pA0 + pA1 + pA2;
  const bTot = pB0 + pB1 + pB2;

  let score2 = 1;
  if (aL !== bL) {
    score2 = aL > bL ? 2 : 0;
  } else if (aTot !== bTot) {
    score2 = aTot > bTot ? 2 : 0;
  } else {
    const maxA = pA0 > pA1 ? (pA0 > pA2 ? pA0 : pA2) : pA1 > pA2 ? pA1 : pA2;
    const maxB = pB0 > pB1 ? (pB0 > pB2 ? pB0 : pB2) : pB1 > pB2 ? pB1 : pB2;
    if (maxA !== maxB) score2 = maxA > maxB ? 2 : 0;
  }

  return { score2, aLanes: aL, bLanes: bL, aTotal: aTot, bTotal: bTot };
}

function toSnapshots(orderedIdx: number, prefix: string, mastery: number): [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] {
  const ids = [oA[orderedIdx], oB[orderedIdx], oC[orderedIdx]];
  return ids.map((cardIdx, slot) => {
    const col = CATALOG_COMBAT_CARDS[cardIdx].collectionId;
    return buildCardSnapshotFromCatalog({
      cardInstanceId: `${prefix}_${orderedIdx}_${slot}`,
      cardDefinitionId: cId[cardIdx],
      binderMasteryBonus: mastery,
      fundingSource: col === "daily_capsule" ? "FREE_DAILY" : "REAL_USDC",
    });
  }) as [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
}

// 1. Mandatory 1,000-Match Equivalence Check: Fast Kernel === resolveDeckDuelV2()
const eqRng = mulberry32(SIM_SEED ^ 0x9e3779b9);
for (let m = 0; m < 1000; m++) {
  const i = Math.floor(eqRng() * N_ORDERED);
  const j = Math.floor(eqRng() * N_ORDERED);
  const mA = [0, 3, 6][m % 3];
  const mB = [0, 3, 6][(m + 1) % 3];

  const fast = fastFightDetailed(i, j, mA, mB);
  const engineRes = resolveDeckDuelV2({
    rulesVersion: DECK_DUEL_RULES_VERSION,
    seasonId: "S1",
    mode: "RANKED_PVP",
    challenger: {
      wallet: "0x1111111111111111111111111111111111111111",
      isBot: false,
      cards: toSnapshots(i, "eq_c", mA),
    },
    defender: {
      wallet: "0x2222222222222222222222222222222222222222",
      isBot: false,
      cards: toSnapshots(j, "eq_d", mB),
    },
  });

  const engineScore2 =
    engineRes.outcome === "CHALLENGER_WIN" ? 2 : engineRes.outcome === "DEFENDER_WIN" ? 0 : 1;
  assertCondition(
    fast.score2 === engineScore2 &&
      fast.aLanes === engineRes.combatLog.challengerLaneWins &&
      fast.bLanes === engineRes.combatLog.defenderLaneWins &&
      fast.aTotal === engineRes.combatLog.challengerTotalPower &&
      fast.bTotal === engineRes.combatLog.defenderTotalPower,
    `Kernel mismatch at equivalence test #${m} (ordered ${i} vs ${j})`,
  );
}

// 2. Construct Exact-27-Pattern Symmetric-405 Benchmark (15 decks of 8*-10* per each of 27 lane-faction triples)
const benchRng = mulberry32(SIM_SEED);
const by27: number[][] = Array.from({ length: 27 }, () => []);
for (let i = 0; i < N_ORDERED; i++) {
  if (oStars[i] >= 8) {
    const key = cFac[oA[i]] * 9 + cFac[oB[i]] * 3 + cFac[oC[i]];
    by27[key].push(i);
  }
}
const symBench: number[] = [];
for (let k = 0; k < 27; k++) {
  const bucket = by27[k];
  for (let r = 0; r < 15; r++) {
    symBench.push(bucket[Math.floor(benchRng() * bucket.length)]);
  }
}
const symLaneFactionCounts = [
  [0, 0, 0],
  [0, 0, 0],
  [0, 0, 0],
];
for (const idx of symBench) {
  symLaneFactionCounts[0][cFac[oA[idx]]] += 1;
  symLaneFactionCounts[1][cFac[oB[idx]]] += 1;
  symLaneFactionCounts[2][cFac[oC[idx]]] += 1;
}

// 3. Exhaustive Evaluation of ALL 136,170 Ordered Decks against Symmetric-405 (55,148,850 matches)
const wrAll = new Float64Array(N_ORDERED);
const starSum = new Float64Array(MAX_DECK_STARS + 1);
const starCnt = new Int32Array(MAX_DECK_STARS + 1);
const starPeak = new Float64Array(MAX_DECK_STARS + 1);
const facSum = new Float64Array(3);
const facCnt = new Int32Array(3);
const synSum = new Float64Array(3);
const synCnt = new Int32Array(3);
const cardSum = new Float64Array(N_CARDS);
const cardCnt = new Int32Array(N_CARDS);
const pairSum = new Float64Array(N_CARDS * N_CARDS);
const pairCnt = new Int32Array(N_CARDS * N_CARDS);
const dailyPure = { sum: 0, cnt: 0, peak: 0 };
const vaultPool = { sum: 0, cnt: 0, peak: 0 };
const fmvBuckets = new Map<string, { sum: number; cnt: number }>([
  ["$0 (Free)", { sum: 0, cnt: 0 }],
  ["$0.01-$0.50", { sum: 0, cnt: 0 }],
  ["$0.51-$2.00", { sum: 0, cnt: 0 }],
  [">$2.00", { sum: 0, cnt: 0 }],
]);

let over60 = 0;
let over60_5 = 0;
let over62 = 0;
let maxWR = -1;
let maxIdx = 0;
const M = symBench.length; // 405

for (let i = 0; i < N_ORDERED; i++) {
  let s2 = 0;
  for (let j = 0; j < M; j++) {
    s2 += fastFightDetailed(i, symBench[j], 3, 3).score2;
  }
  const wr = (s2 / (2 * M)) * 100;
  wrAll[i] = wr;

  const st = oStars[i];
  starSum[st] += wr;
  starCnt[st] += 1;
  if (wr > starPeak[st]) starPeak[st] = wr;
  synSum[oSynType[i]] += wr;
  synCnt[oSynType[i]] += 1;

  const cardsI = [oA[i], oB[i], oC[i]];
  for (const c of cardsI) {
    facSum[cFac[c]] += wr;
    facCnt[cFac[c]] += 1;
    cardSum[c] += wr;
    cardCnt[c] += 1;
  }

  if (cIsDaily[cardsI[0]] && cIsDaily[cardsI[1]] && cIsDaily[cardsI[2]]) {
    dailyPure.sum += wr;
    dailyPure.cnt += 1;
    if (wr > dailyPure.peak) dailyPure.peak = wr;
  }
  if (cIsVault[cardsI[0]] || cIsVault[cardsI[1]] || cIsVault[cardsI[2]]) {
    vaultPool.sum += wr;
    vaultPool.cnt += 1;
    if (wr > vaultPool.peak) vaultPool.peak = wr;
  }

  const fmv = cFmv[cardsI[0]] + cFmv[cardsI[1]] + cFmv[cardsI[2]];
  const fk = fmv === 0 ? "$0 (Free)" : fmv <= 0.5 ? "$0.01-$0.50" : fmv <= 2.0 ? "$0.51-$2.00" : ">$2.00";
  const fb = fmvBuckets.get(fk)!;
  fb.sum += wr;
  fb.cnt += 1;

  if (i % 6 === 0) {
    for (const [x, y] of [
      [cardsI[0], cardsI[1]],
      [cardsI[0], cardsI[2]],
      [cardsI[1], cardsI[2]],
    ]) {
      const lo = x < y ? x : y;
      const hi = x < y ? y : x;
      pairSum[lo * N_CARDS + hi] += wr;
      pairCnt[lo * N_CARDS + hi] += 1;
    }
  }

  if (wr > 60.0) over60 += 1;
  if (wr > 60.5) over60_5 += 1;
  if (wr > 62.0) over62 += 1;
  if (wr > maxWR) {
    maxWR = wr;
    maxIdx = i;
  }
}

const sortedWR = Float64Array.from(wrAll).sort();
const p50 = sortedWR[Math.floor(N_ORDERED * 0.5)];
const p95 = sortedWR[Math.floor(N_ORDERED * 0.95)];
const p99 = sortedWR[Math.floor(N_ORDERED * 0.99)];

const cardWRs = Array.from({ length: N_CARDS }, (_, c) => ({
  id: cId[c],
  faction: FACTION_NAMES[cFac[c]],
  rarity: RARITY_NAMES[cRar[c]],
  fmv: cFmv[c],
  wr: cardSum[c] / cardCnt[c],
})).sort((a, b) => b.wr - a.wr);

const pairWRs: Array<{ a: string; b: string; wr: number; n: number }> = [];
for (let x = 0; x < N_CARDS; x++) {
  for (let y = x + 1; y < N_CARDS; y++) {
    const n = pairCnt[x * N_CARDS + y];
    if (n > 0) {
      pairWRs.push({ a: cId[x], b: cId[y], wr: pairSum[x * N_CARDS + y] / n, n });
    }
  }
}
pairWRs.sort((a, b) => b.wr - a.wr);

// 4. Exact Apex-270 Round-Robin (Top 10 ordered decks from each of the 27 faction patterns = 72,630 matches)
const apex270: number[] = [];
for (let k = 0; k < 27; k++) {
  const sortedBucket = by27[k].slice().sort((a, b) => wrAll[b] - wrAll[a]);
  for (let r = 0; r < 10; r++) {
    apex270.push(sortedBucket[r]);
  }
}
let apexMin = 100;
let apexMax = -1;
let apexMaxIdx = 0;
let apexOver60 = 0;
for (let a = 0; a < apex270.length; a++) {
  let s2 = 0;
  for (let b = 0; b < apex270.length; b++) {
    if (a !== b) s2 += fastFightDetailed(apex270[a], apex270[b], 3, 3).score2;
  }
  const wr = (s2 / (2 * (apex270.length - 1))) * 100;
  if (wr < apexMin) apexMin = wr;
  if (wr > apexMax) {
    apexMax = wr;
    apexMaxIdx = apex270[a];
  }
  if (wr > 60) apexOver60 += 1;
}

// 5. 6-Permutation Lane Variance Audit across 4 representative archetypes
function findUnorderedIdx(defA: string, defB: string, defC: string): number {
  const set = new Set([cId.indexOf(defA), cId.indexOf(defB), cId.indexOf(defC)]);
  for (let d = 0; d < N_UNORDERED; d++) {
    if (set.has(u0[d]) && set.has(u1[d]) && set.has(u2[d])) return d;
  }
  throw new Error(`Triple ${defA}, ${defB}, ${defC} not found in legal <=10* space.`);
}

const permAuditDecks = [
  { label: "Tri-Faction (9*)", defs: ["spark-u2", "nova-r2", "sov-e1"] as const },
  { label: "Mono-Spark (9*)", defs: ["spark-c1", "spark-r3", "spark-m2"] as const },
  { label: "Mythic-Boss (8*)", defs: ["nova-u1", "sov-c2", "spark-m2"] as const },
  { label: "Pure-Daily (8*)", defs: ["daily-c1", "daily-r1", "daily-e1"] as const },
];

const permAuditResults = permAuditDecks.map((item) => {
  const dIdx = findUnorderedIdx(item.defs[0], item.defs[1], item.defs[2]);
  const wrs: number[] = [];
  for (let p = 0; p < 6; p++) {
    const ord = dIdx * 6 + p;
    wrs.push(wrAll[ord]);
  }
  const minP = Math.min(...wrs);
  const maxP = Math.max(...wrs);
  return {
    label: item.label,
    minBp: Math.round(minP * 100),
    maxBp: Math.round(maxP * 100),
    spreadBp: Math.round((maxP - minP) * 100),
  };
});

// 6. Partial-Intel Lane-1 Counter Sensitivity Audit (1,000 deterministic matchups)
const piRng = mulberry32(SIM_SEED ^ 0x517cc1b7);
let blindScore2 = 0;
let scoutedScore2 = 0;
for (let m = 0; m < 1000; m++) {
  const chalUnordered = Math.floor(piRng() * N_UNORDERED);
  const defOrdered = Math.floor(piRng() * N_ORDERED);
  const defSnaps = toSnapshots(defOrdered, "pi_d", 3);
  const intel = buildPartialIntelPreview(defSnaps);
  const targetL1Faction = FACTION_IDX[intel.revealedVanguard.combatFaction];

  // Blind pick = perm 0
  const chalBlindOrdered = chalUnordered * 6;
  blindScore2 += fastFightDetailed(chalBlindOrdered, defOrdered, 3, 3).score2;

  // Scouted pick = pick permutation whose Lane 0 best counters defender Vanguard, then max WR
  let bestOrd = chalBlindOrdered;
  let bestHeuristic = -999;
  for (let p = 0; p < 6; p++) {
    const cand = chalUnordered * 6 + p;
    const rel = FACTION_REL[cFac[oA[cand]] * 3 + targetL1Faction];
    const h = rel * 1000 + wrAll[cand];
    if (h > bestHeuristic) {
      bestHeuristic = h;
      bestOrd = cand;
    }
  }
  scoutedScore2 += fastFightDetailed(bestOrd, defOrdered, 3, 3).score2;
}

// 7. Mastery Sensitivity (0v0, 3v3, 6v0) over 500 sampled pairs + Mirror Anti-Punt Check
const mastRng = mulberry32(SIM_SEED ^ 0x243f6a88);
let mast0v0 = 0;
let mast6v0 = 0;
for (let m = 0; m < 500; m++) {
  const i = Math.floor(mastRng() * N_ORDERED);
  const j = Math.floor(mastRng() * N_ORDERED);
  mast0v0 += fastFightDetailed(i, j, 0, 0).score2;
  mast6v0 += fastFightDetailed(i, j, 6, 0).score2;
}

const mirror10vs8 = resolveDeckDuelV2({
  rulesVersion: DECK_DUEL_RULES_VERSION,
  seasonId: "S1",
  mode: "RANKED_PVP",
  challenger: {
    wallet: "0x1111111111111111111111111111111111111111",
    isBot: false,
    cards: [
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp10_1", cardDefinitionId: "sov-c2", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp10_2", cardDefinitionId: "nova-e1", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp10_3", cardDefinitionId: "spark-m2", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
    ],
  },
  defender: {
    wallet: "0x2222222222222222222222222222222222222222",
    isBot: false,
    cards: [
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp8_1", cardDefinitionId: "sov-c2", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp8_2", cardDefinitionId: "nova-u1", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
      buildCardSnapshotFromCatalog({ cardInstanceId: "mp8_3", cardDefinitionId: "spark-m2", binderMasteryBonus: 0, fundingSource: "REAL_USDC" }),
    ],
  },
});

const catalogSummary = getCatalogFactionSummary();
const starAvgBp = Array.from({ length: 8 }, (_, k) =>
  Math.round((starSum[k + 3] / starCnt[k + 3]) * 100),
);
const starPeakBp = Array.from({ length: 8 }, (_, k) => Math.round(starPeak[k + 3] * 100));
const facAvgBp = [
  Math.round((facSum[0] / facCnt[0]) * 100),
  Math.round((facSum[1] / facCnt[1]) * 100),
  Math.round((facSum[2] / facCnt[2]) * 100),
];
const minFacBp = Math.min(...facAvgBp);
const maxFacBp = Math.max(...facAvgBp);

const summaryForDigest = {
  rulesVersion: DECK_DUEL_RULES_VERSION,
  seed: SIM_SEED,
  totalCards: catalogSummary.totalCards,
  factionCounts: catalogSummary.factionCounts,
  legalUnordered: N_UNORDERED,
  legalOrdered: N_ORDERED,
  p50Bp: Math.round(p50 * 100),
  p95Bp: Math.round(p95 * 100),
  p99Bp: Math.round(p99 * 100),
  maxDeckBp: Math.round(maxWR * 100),
  over60Count: over60,
  over60_5Count: over60_5,
  over62Count: over62,
  starAvgBp,
  starPeakBp,
  facAvgBp,
  synAvgBp: [
    Math.round((synSum[0] / synCnt[0]) * 100),
    Math.round((synSum[1] / synCnt[1]) * 100),
    Math.round((synSum[2] / synCnt[2]) * 100),
  ],
  cardMinBp: Math.round(cardWRs[N_CARDS - 1].wr * 100),
  cardMaxBp: Math.round(cardWRs[0].wr * 100),
  maxPairBp: Math.round(pairWRs[0].wr * 100),
  apexMinBp: Math.round(apexMin * 100),
  apexMaxBp: Math.round(apexMax * 100),
  apexOver60,
  blindWrBp: Math.round((blindScore2 / 2000) * 10000),
  scoutedWrBp: Math.round((scoutedScore2 / 2000) * 10000),
  mast0v0WrBp: Math.round((mast0v0 / 1000) * 10000),
  mast6v0WrBp: Math.round((mast6v0 / 1000) * 10000),
  mirror10vs8Outcome: mirror10vs8.outcome,
  permAuditResults,
};

const reproducibilityDigest = sha256Utf8Hex(canonicalSerializeDuel(summaryForDigest));

// Print deterministic report
console.log(`=== SealPack ${DECK_DUEL_RULES_VERSION} Full-Catalog Reproducible Balance Report (seed=${SIM_SEED}) ===`);
console.log(`Catalog: ${catalogSummary.totalCards} cards (spark=${catalogSummary.factionCounts.spark}, nova=${catalogSummary.factionCounts.nova}, sovereign=${catalogSummary.factionCounts.sovereign}; highStar=${catalogSummary.highStarCounts.spark}/${catalogSummary.highStarCounts.nova}/${catalogSummary.highStarCounts.sovereign})`);
console.log(`Legal Space (<= ${MAX_DECK_STARS}*): ${N_UNORDERED} unordered triples / ${N_ORDERED} ordered decks`);
console.log(`  Star Budgets: ${Array.from({ length: 8 }, (_, k) => `${k + 3}*=${starBudgetCounts[k + 3]}`).join(", ")}`);
console.log(`  Archetypes: Tri=${cntTri}, Mono=${cntMono}, Mixed=${cntMixed} | With >=1 FREE_DAILY=${cntDailyAny} (Pure 3x=${cntDailyPure}) | With Grail Vault=${cntVaultAny}`);
console.log(`Equivalence Check: 1,000/1,000 fast kernel matches bit-identical to resolveDeckDuelV2()`);
console.log(`Exact-27-Pattern Symmetric-405 Lane Factions [S,N,Sov]: ${JSON.stringify(symLaneFactionCounts)}`);
console.log(`\n[1] Exhaustive ${N_ORDERED} Ordered Decks vs Symmetric-405 (55,148,850 matches, mastery 3v3):`);
console.log(`  Percentiles: p50=${p50.toFixed(2)}% | p95=${p95.toFixed(2)}% | p99=${p99.toFixed(2)}% | MAX=${maxWR.toFixed(2)}%`);
console.log(`  Alert Thresholds: >60.0%=${over60} (${((over60 / N_ORDERED) * 100).toFixed(3)}%) | >60.5%=${over60_5} | >62.0%=${over62}`);
console.log(`  Stars (avg / peak): ${Array.from({ length: 8 }, (_, k) => `${k + 3}*=${(starAvgBp[k] / 100).toFixed(2)}%(pk ${(starPeakBp[k] / 100).toFixed(1)}%)`).join(" | ")}`);
console.log(`  Factions: spark=${(facAvgBp[0] / 100).toFixed(2)}% | nova=${(facAvgBp[1] / 100).toFixed(2)}% | sovereign=${(facAvgBp[2] / 100).toFixed(2)}% (spread=${((maxFacBp - minFacBp) / 100).toFixed(2)}%)`);
console.log(`  Synergy: Mixed=${(summaryForDigest.synAvgBp[0] / 100).toFixed(2)}% | Mono=${(summaryForDigest.synAvgBp[1] / 100).toFixed(2)}% | Tri=${(summaryForDigest.synAvgBp[2] / 100).toFixed(2)}%`);
console.log(`  Special Pools: Pure-Daily(336 ordered) avg=${(dailyPure.sum / dailyPure.cnt).toFixed(2)}% (pk ${dailyPure.peak.toFixed(1)}%) | Grail-Vault(26,460) avg=${(vaultPool.sum / vaultPool.cnt).toFixed(2)}% (pk ${vaultPool.peak.toFixed(1)}%)`);
console.log(`  FMV Buckets: ${[...fmvBuckets.entries()].map(([k, v]) => `${k}=${(v.sum / v.cnt).toFixed(2)}%`).join(" | ")}`);
console.log(`  Top 5 Cards: ${cardWRs.slice(0, 5).map((c) => `${c.id}(${c.wr.toFixed(2)}%)`).join(", ")}`);
console.log(`  Bottom 5 Cards: ${cardWRs.slice(-5).map((c) => `${c.id}(${c.wr.toFixed(2)}%)`).join(", ")}`);
console.log(`  Top 3 Pairs: ${pairWRs.slice(0, 3).map((p) => `${p.a}+${p.b}(${p.wr.toFixed(2)}%)`).join(", ")}`);
console.log(`  Global #1 Deck (${maxWR.toFixed(2)}%): [${oStars[maxIdx]}*] ${cId[oA[maxIdx]]} | ${cId[oB[maxIdx]]} | ${cId[oC[maxIdx]]}`);
console.log(`\n[2] Exact Apex-270 Round-Robin (72,630 matches among Top 10 x 27 faction patterns):`);
console.log(`  Range: min=${apexMin.toFixed(2)}% .. MAX=${apexMax.toFixed(2)}% | >60.0%=${apexOver60}/270 | Apex #1=[${oStars[apexMaxIdx]}*] ${cId[oA[apexMaxIdx]]} | ${cId[oB[apexMaxIdx]]} | ${cId[oC[apexMaxIdx]]}`);
console.log(`\n[3] 6-Permutation Lane Variance Audit (vs Symmetric-405):`);
for (const pr of permAuditResults) {
  console.log(`  ${pr.label.padEnd(20)} min=${(pr.minBp / 100).toFixed(2)}% max=${(pr.maxBp / 100).toFixed(2)}% (spread=${(pr.spreadBp / 100).toFixed(2)}%)`);
}
console.log(`\n[4] Partial-Intel Lane-1 Sensitivity (1,000 matchups): blind=${(summaryForDigest.blindWrBp / 100).toFixed(2)}% -> scouted=${(summaryForDigest.scoutedWrBp / 100).toFixed(2)}%`);
console.log(`[5] Binder Mastery Sensitivity (500 matchups): 0v0=${(summaryForDigest.mast0v0WrBp / 100).toFixed(2)}% -> 6v0=${(summaryForDigest.mast6v0WrBp / 100).toFixed(2)}%`);
console.log(`[6] Mirror Anti-Punt Check (10* [sov-c2|nova-e1|spark-m2] vs 8* [sov-c2|nova-u1|spark-m2]): ${mirror10vs8.outcome} (${mirror10vs8.combatLog.challengerTotalPower} vs ${mirror10vs8.combatLog.defenderTotalPower})`);
console.log(`\nReproducibility Digest (SHA-256): ${reproducibilityDigest}`);

// 8. Hard Balance & Correctness Gates
assertCondition(catalogSummary.totalCards === 57, "Expected 57 cards");
assertCondition(
  catalogSummary.factionCounts.spark === 19 &&
    catalogSummary.factionCounts.nova === 19 &&
    catalogSummary.factionCounts.sovereign === 19,
  "Expected exact 19/19/19 faction split",
);
assertCondition(N_UNORDERED === 22695 && N_ORDERED === 136170, "Expected 22,695 unordered / 136,170 ordered legal decks");
assertCondition((maxFacBp - minFacBp) / 100 <= 1.5, `Faction spread ${(maxFacBp - minFacBp) / 100}% exceeds 1.5%`);
assertCondition(
  cardWRs[N_CARDS - 1].wr >= 40.0 && cardWRs[0].wr <= 58.0,
  `Card WR out of [40%, 58%] bounds: min=${cardWRs[N_CARDS - 1].wr.toFixed(2)}%, max=${cardWRs[0].wr.toFixed(2)}%`,
);
assertCondition(pairWRs[0].wr <= 58.0, `Top pair WR ${pairWRs[0].wr.toFixed(2)}% exceeds 58.0%`);
assertCondition(over60_5 === 0 && maxWR <= 60.5, `Found ${over60_5} decks >60.5% (max=${maxWR.toFixed(2)}%)`);
assertCondition(apexMax <= 62.5, `Apex-270 max WR ${apexMax.toFixed(2)}% exceeds 62.5%`);
for (let k = 0; k < 7; k++) {
  assertCondition(
    starAvgBp[k] < starAvgBp[k + 1],
    `Expected monotonic star curve: ${k + 3}*(${starAvgBp[k]}) < ${k + 4}*(${starAvgBp[k + 1]})`,
  );
}
assertCondition(mirror10vs8.outcome === "CHALLENGER_WIN", "Mirror Anti-Punt check failed: 10* must win");
console.log("ALL HARD BALANCE GATES PASSED (0 violations).");
