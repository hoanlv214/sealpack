/**
 * SealPack Mainnet Catalog — Equal-N Variance & Fairness Monte Carlo Simulator (Offline)
 *
 * Imports single-source 500-slot specs from `../src/catalog/mainnetCatalogSpec.ts`.
 * Runs 1,000,000 trials for equal-N variance comparison (Fixed-Probability i.i.d. vs Finite 500-Slot Shoe)
 * with exact 95% order-statistic confidence intervals on 99.9% tail quantiles, plus 200,000 trials
 * demonstrating why state-dependent rotation rules (`auto_rotate_on_mythic_empty`) leak EV.
 *
 * Usage:
 *   bun run server/tests/economicsMonteCarlo.sim.ts
 *   MC_BANKROLL_TRIALS=1000000 MC_FAIRNESS_TRIALS=200000 bun run server/tests/economicsMonteCarlo.sim.ts
 */

import {
  evaluateMainnetTierEconomics,
  MAINNET_TIER_SPECS,
  type MainnetTierSpec,
} from "../src/catalog/mainnetCatalogSpec.js";

// Seeded xoshiro128++ state stored in a flat typed array for zero-allocation hot-loop inlining
function makeRngState(seed = 20261215): Uint32Array {
  let z = seed >>> 0;
  const splitmix = () => {
    z = (z + 0x9e3779b9) >>> 0;
    let t = z ^ (z >>> 16);
    t = Math.imul(t, 0x85ebca6b) >>> 0;
    t = t ^ (t >>> 13);
    t = Math.imul(t, 0xc2b2ae35) >>> 0;
    return (t ^ (t >>> 16)) >>> 0;
  };
  return new Uint32Array([splitmix() || 1, splitmix() || 2, splitmix() || 3, splitmix() || 4]);
}

interface PreparedDeck {
  spec: MainnetTierSpec;
  fmv: Float64Array;
  bb: Float64Array;
  isMythic: Uint8Array;
  mythicCount: number;
  baseFmvSum: number;
  baseBbSum: number;
}

function prepareDeck(spec: MainnetTierSpec): PreparedDeck {
  const n = spec.totalSlots;
  const fmv = new Float64Array(n);
  const bb = new Float64Array(n);
  const isMythic = new Uint8Array(n);
  let idx = 0;
  let mythicCount = 0;
  let baseFmvSum = 0;
  let baseBbSum = 0;

  for (const b of spec.buckets) {
    const bbVal = Math.round(b.fmvUsdc * spec.buybackRate * 10000) / 10000;
    const m = b.rarity === "mythic" ? 1 : 0;
    for (let k = 0; k < b.slots; k++) {
      fmv[idx] = b.fmvUsdc;
      bb[idx] = bbVal;
      isMythic[idx] = m;
      mythicCount += m;
      baseFmvSum += b.fmvUsdc;
      baseBbSum += bbVal;
      idx += 1;
    }
  }
  if (idx !== n) throw new Error(`Deck size mismatch for ${spec.id}: ${idx} != ${n}`);
  return { spec, fmv, bb, isMythic, mythicCount, baseFmvSum, baseBbSum };
}

interface TailSummary {
  mean: number;
  sd: number;
  negPct: number;
  p01: number;
  p001: number;
  p001Lo: number;
  p001Hi: number;
  p99: number;
  p999: number;
  p999Lo: number;
  p999Hi: number;
}

function summarize(arr: Float64Array): TailSummary {
  const n = arr.length;
  let sum = 0;
  let negCount = 0;
  for (let i = 0; i < n; i++) {
    const v = arr[i];
    sum += v;
    if (v < 0) negCount += 1;
  }
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = arr[i] - mean;
    sq += d * d;
  }
  const sd = Math.sqrt(sq / n);
  const sorted = Float64Array.from(arr).sort();
  const clampIdx = (idx: number) => Math.min(n - 1, Math.max(0, idx));

  // 95% exact normal-approx binomial order-statistic confidence interval for q=0.001 and q=0.999
  const marginIdx = Math.ceil(1.96 * Math.sqrt(n * 0.001 * 0.999));
  const idx01 = clampIdx(Math.floor(0.01 * (n - 1)));
  const idx001 = clampIdx(Math.floor(0.001 * (n - 1)));
  const idx99 = clampIdx(Math.floor(0.99 * (n - 1)));
  const idx999 = clampIdx(Math.floor(0.999 * (n - 1)));

  return {
    mean,
    sd,
    negPct: (negCount / n) * 100,
    p01: sorted[idx01],
    p001: sorted[idx001],
    p001Lo: sorted[clampIdx(idx001 - marginIdx)],
    p001Hi: sorted[clampIdx(idx001 + marginIdx)],
    p99: sorted[idx99],
    p999: sorted[idx999],
    p999Lo: sorted[clampIdx(idx999 - marginIdx)],
    p999Hi: sorted[clampIdx(idx999 + marginIdx)],
  };
}

function fmtUsd(v: number, sign = false): string {
  const abs = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (v < 0) return `-$${abs}`;
  return sign ? `+$${abs}` : `$${abs}`;
}

function fmtCi(lo: number, hi: number, sign = false): string {
  return `[${fmtUsd(lo, sign)}, ${fmtUsd(hi, sign)}]`;
}

// Fast inlined-PRNG i.i.d. runner for fixed horizon N (100% gross buyback benchmark)
function runIidHorizon(
  deck: PreparedDeck,
  horizon: number,
  trials: number,
  rngState: Uint32Array,
) {
  const n = deck.spec.totalSlots;
  const price = deck.spec.packPrice;
  const bb = deck.bb;
  const endPnl = new Float64Array(trials);
  const maxDd = new Float64Array(trials);

  let s0 = rngState[0];
  let s1 = rngState[1];
  let s2 = rngState[2];
  let s3 = rngState[3];

  for (let t = 0; t < trials; t++) {
    let cum = 0;
    let worst = 0;
    for (let k = 0; k < horizon; k++) {
      const res = (s0 + s3) >>> 0;
      const rot = ((res << 7) | (res >>> 25)) >>> 0;
      const u = (rot + s0) >>> 0;
      const sh = s1 << 9;
      s2 ^= s0;
      s3 ^= s1;
      s1 ^= s2;
      s0 ^= s3;
      s2 ^= sh;
      s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;

      const idx = ((u * n) / 4294967296) | 0;
      cum += price - bb[idx];
      if (-cum > worst) worst = -cum;
    }
    endPnl[t] = cum;
    maxDd[t] = worst;
  }

  rngState[0] = s0;
  rngState[1] = s1;
  rngState[2] = s2;
  rngState[3] = s3;
  return { end: summarize(endPnl), dd: summarize(maxDd) };
}

// Fast inlined-PRNG Finite 500-Slot Shoe runner (100% gross buyback benchmark)
function runFiniteShoe(
  deck: PreparedDeck,
  mode: "fixed_n" | "cutcard" | "buggy_mythic_empty",
  fixedN: number,
  trials: number,
  rngState: Uint32Array,
) {
  const n = deck.spec.totalSlots;
  const price = deck.spec.packPrice;
  const bb = deck.bb;
  const fmv = deck.fmv;
  const isMythic = deck.isMythic;
  const mythicTotal = deck.mythicCount;

  const order = new Uint16Array(n);
  for (let i = 0; i < n; i++) order[i] = i;

  const endPnl = new Float64Array(trials);
  const maxDd = new Float64Array(trials);
  let sumDrawn = 0;
  let sumFmvDrawn = 0;
  let sumBbDrawn = 0;

  let s0 = rngState[0];
  let s1 = rngState[1];
  let s2 = rngState[2];
  let s3 = rngState[3];

  for (let t = 0; t < trials; t++) {
    let stopAt = fixedN;
    if (mode === "cutcard") {
      const res = (s0 + s3) >>> 0;
      const rot = ((res << 7) | (res >>> 25)) >>> 0;
      const u = (rot + s0) >>> 0;
      const sh = s1 << 9;
      s2 ^= s0;
      s3 ^= s1;
      s1 ^= s2;
      s0 ^= s3;
      s2 ^= sh;
      s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;
      stopAt = 325 + (((u * 76) / 4294967296) | 0); // U[325, 400] inclusive
    } else if (mode === "buggy_mythic_empty") {
      stopAt = n;
    }

    let cum = 0;
    let worst = 0;
    let mythicSeen = 0;
    let drawn = 0;
    let fmvAcc = 0;
    let bbAcc = 0;

    for (let k = 0; k < stopAt; k++) {
      const res = (s0 + s3) >>> 0;
      const rot = ((res << 7) | (res >>> 25)) >>> 0;
      const u = (rot + s0) >>> 0;
      const sh = s1 << 9;
      s2 ^= s0;
      s3 ^= s1;
      s1 ^= s2;
      s0 ^= s3;
      s2 ^= sh;
      s3 = ((s3 << 11) | (s3 >>> 21)) >>> 0;

      const swapIdx = k + (((u * (n - k)) / 4294967296) | 0);
      const picked = order[swapIdx];
      order[swapIdx] = order[k];
      order[k] = picked;

      drawn += 1;
      fmvAcc += fmv[picked];
      const cardBb = bb[picked];
      bbAcc += cardBb;
      cum += price - cardBb;
      if (-cum > worst) worst = -cum;

      if (mode === "buggy_mythic_empty") {
        mythicSeen += isMythic[picked];
        if (mythicSeen >= mythicTotal) break;
      }
    }

    endPnl[t] = cum;
    maxDd[t] = worst;
    sumDrawn += drawn;
    sumFmvDrawn += fmvAcc;
    sumBbDrawn += bbAcc;
  }

  rngState[0] = s0;
  rngState[1] = s1;
  rngState[2] = s2;
  rngState[3] = s3;

  return {
    end: summarize(endPnl),
    dd: summarize(maxDd),
    avgDrawn: sumDrawn / trials,
    effectiveEvPct: (sumFmvDrawn / (sumDrawn * price)) * 100,
    effectiveBbRtpPct: (sumBbDrawn / (sumDrawn * price)) * 100,
  };
}

function main() {
  const bankrollTrials = Math.max(10_000, Number(process.env.MC_BANKROLL_TRIALS || 1_000_000));
  const fairnessTrials = Math.max(
    10_000,
    Number(process.env.MC_FAIRNESS_TRIALS || process.env.MC_AUX_TRIALS || 200_000),
  );
  const t0 = performance.now();
  const rngState = makeRngState(20261215);
  const decks = MAINNET_TIER_SPECS.map(prepareDeck);

  console.log(
    `=== SealPack Mainnet Catalog Variance & Fairness Simulator (EqualN=${bankrollTrials.toLocaleString()} trials, Fairness=${fairnessTrials.toLocaleString()} trials) ===\n`,
  );

  // 1. Single-source Spec Invariant Check
  console.log("--- 1. SINGLE-SOURCE CATALOG SPEC & GUARDRAIL INVARIANTS ---");
  for (const spec of MAINNET_TIER_SPECS) {
    const r = evaluateMainnetTierEconomics(spec);
    if (!r.checks.allPassed) throw new Error(`Spec invariant failed for ${spec.id}: ${r.violations.join("; ")}`);
    console.log(
      `${spec.name.padEnd(10)} | Price=${fmtUsd(spec.packPrice)} | EV=${(r.evRatio * 100).toFixed(2)}% | CashRTP=${(r.buybackEvRatio * 100).toFixed(2)}% | MythicShare=${(r.mythicEvShare * 100).toFixed(2)}% | sdBB=${fmtUsd(r.sdBb)} | sdBB/margin=${r.sdBbToMarginRatio.toFixed(2)} (cap ${r.maxAllowedSdBbToMarginRatio.toFixed(2)}) | 3σN=${r.iid3SigmaBreakEvenPacks}p | MaxCardBB=${fmtUsd(r.maxSingleCardBuyback)}`,
    );
  }

  // 2. Fair Equal-N Comparison (1,000,000 trials) across N = 150, 250, 350, 500 + Cut-Card B2
  console.log(
    `\n--- 2. EQUAL-N FAIR COMPARISON (${bankrollTrials.toLocaleString()} trials, 100% Gross Buyback Benchmark) ---`,
  );
  let sumMaxDd999Iid2k = 0;
  let sumMaxDd999CutCard = 0;
  for (const d of decks) {
    console.log(`\n[${d.spec.name} | $${d.spec.packPrice} | BB ${(d.spec.buybackRate * 100).toFixed(0)}%]`);
    for (const N of [150, 250, 350, 500]) {
      const a = runIidHorizon(d, N, bankrollTrials, rngState);
      const b = runFiniteShoe(d, "fixed_n", N, bankrollTrials, rngState);
      console.log(
        `  N=${String(N).padStart(3)} | (A) i.i.d. : Mean=${fmtUsd(a.end.mean, true)} P(Loss)=${a.end.negPct.toFixed(2)}% End99.9=${fmtUsd(a.end.p001, true)} ${fmtCi(a.end.p001Lo, a.end.p001Hi, true)} | MaxDD99=${fmtUsd(a.dd.p99)} MaxDD99.9=${fmtUsd(a.dd.p999)} ${fmtCi(a.dd.p999Lo, a.dd.p999Hi)}`,
      );
      console.log(
        `  N=${String(N).padStart(3)} | (B) Shoe   : Mean=${fmtUsd(b.end.mean, true)} P(Loss)=${b.end.negPct.toFixed(2)}% End99.9=${fmtUsd(b.end.p001, true)} ${fmtCi(b.end.p001Lo, b.end.p001Hi, true)} | MaxDD99=${fmtUsd(b.dd.p99)} MaxDD99.9=${fmtUsd(b.dd.p999)} ${fmtCi(b.dd.p999Lo, b.dd.p999Hi)}`,
      );
    }
    const bCut = runFiniteShoe(d, "cutcard", 400, bankrollTrials, rngState);
    const a2k = runIidHorizon(d, 2000, bankrollTrials, rngState);
    sumMaxDd999CutCard += bCut.dd.p999;
    sumMaxDd999Iid2k += a2k.dd.p999;
    console.log(
      `  CutCard 65-80% : Avg=${bCut.avgDrawn.toFixed(1)}p Mean=${fmtUsd(bCut.end.mean, true)} EffEV=${bCut.effectiveEvPct.toFixed(2)}% P(Loss)=${bCut.end.negPct.toFixed(2)}% | MaxDD99=${fmtUsd(bCut.dd.p99)} MaxDD99.9=${fmtUsd(bCut.dd.p999)} ${fmtCi(bCut.dd.p999Lo, bCut.dd.p999Hi)}`,
    );
    console.log(
      `  (A) i.i.d. 2000p: Mean=${fmtUsd(a2k.end.mean, true)} P(Loss)=${a2k.end.negPct.toFixed(2)}% End99.9=${fmtUsd(a2k.end.p001, true)} | MaxDD99=${fmtUsd(a2k.dd.p99)} MaxDD99.9=${fmtUsd(a2k.dd.p999)} ${fmtCi(a2k.dd.p999Lo, a2k.dd.p999Hi)}`,
    );
  }
  console.log(
    `\n  [4-Tier Sum of 99.9% MaxDD] (A) i.i.d. 2000p = ${fmtUsd(sumMaxDd999Iid2k)} | (B2) Cut-Card 65-80% = ${fmtUsd(sumMaxDd999CutCard)}`,
  );

  // 3. Buggy auto_rotate_on_mythic_empty Fairness Proof (200k trials)
  console.log(`\n--- 3. STATE-DEPENDENT ROTATION ('auto_rotate_on_mythic_empty') EV LEAKAGE (${fairnessTrials.toLocaleString()} trials) ---`);
  for (const d of decks) {
    const buggy = runFiniteShoe(d, "buggy_mythic_empty", 500, fairnessTrials, rngState);
    const advEv = d.spec.targetEv * 100;
    console.log(
      `${d.spec.name.padEnd(10)} | AvgDrawn=${buggy.avgDrawn.toFixed(2)}/500 | AdvEV=${advEv.toFixed(2)}% -> Actual=${buggy.effectiveEvPct.toFixed(2)}% (+${(buggy.effectiveEvPct - advEv).toFixed(2)}pp) | ActualCashRTP=${buggy.effectiveBbRtpPct.toFixed(2)}%`,
    );
  }

  const elapsedSec = ((performance.now() - t0) / 1000).toFixed(2);
  console.log(`\nCompleted in ${elapsedSec}s.`);
}

main();
