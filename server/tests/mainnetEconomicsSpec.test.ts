import { describe, expect, test } from "bun:test";
import { MACHINES } from "../src/catalog/cards.js";
import {
  DEFAULT_SINGLE_CARD_LIQUIDITY_RATIO,
  evaluateMainnetTierEconomics,
  MAINNET_TIER_SPECS,
  type MainnetTierSpec,
} from "../src/catalog/mainnetCatalogSpec.js";

describe("Mainnet Single-Source Economics Spec & Guardrails", () => {
  test("all 4 Mainnet tier specs satisfy exact EV, Cash RTP, Mythic share, variance, and liquidity guards", () => {
    const byId = Object.fromEntries(MAINNET_TIER_SPECS.map((s) => [s.id, s]));
    expect(Object.keys(byId)).toEqual(["spark", "kuro_oni", "nova", "sovereign"]);

    for (const spec of MAINNET_TIER_SPECS) {
      const report = evaluateMainnetTierEconomics(spec, {
        availableLiquidityUsdc: 1_000_000,
        maxSingleBuybackUsdc: 100_000,
      });
      expect(report.totalSlots).toBe(500);
      expect(report.violations).toEqual([]);
      expect(report.checks.allPassed).toBe(true);
      expect(report.evRatio).toBeCloseTo(spec.targetEv, 4);
      expect(report.buybackEvRatio).toBeCloseTo(spec.targetBuybackEv, 4);
      expect(report.mythicEvShare).toBeLessThanOrEqual(0.18);
    }

    const spark = evaluateMainnetTierEconomics(byId.spark);
    const kuro = evaluateMainnetTierEconomics(byId.kuro_oni);
    const nova = evaluateMainnetTierEconomics(byId.nova);
    const sov = evaluateMainnetTierEconomics(byId.sovereign);

    expect(spark.iid3SigmaBreakEvenPacks).toBe(132);
    expect(kuro.iid3SigmaBreakEvenPacks).toBe(184);
    expect(nova.iid3SigmaBreakEvenPacks).toBe(301);
    expect(sov.iid3SigmaBreakEvenPacks).toBe(569);

    expect(spark.mythicEvShare).toBeCloseTo(250 / 2400, 4);
    expect(kuro.mythicEvShare).toBeCloseTo(650 / 4800, 4);
    expect(nova.mythicEvShare).toBeCloseTo(2000 / 12125, 4);
    expect(sov.mythicEvShare).toBeCloseTo(2700 / 24500, 4);
  });

  test("Nova rounding check passes at 0.8245 and rejects above 0.8295", () => {
    const nova = MAINNET_TIER_SPECS.find((s) => s.id === "nova")!;
    const ok = evaluateMainnetTierEconomics(nova);
    expect(ok.buybackEvRatio).toBeCloseTo(0.8245, 5);
    expect(ok.checks.buybackEvWithinGuard).toBe(true);

    // Raise common FMV slightly so buybackEvRatio reaches ~0.831 > 0.8245 + 0.005 (0.8295)
    const tooHigh: MainnetTierSpec = {
      ...nova,
      buckets: nova.buckets.map((b) =>
        b.rarity === "common" ? { ...b, fmvUsdc: 12.36 } : b,
      ),
    };
    const bad = evaluateMainnetTierEconomics(tooHigh);
    expect(bad.buybackEvRatio).toBeGreaterThan(0.8295);
    expect(bad.checks.buybackEvWithinGuard).toBe(false);
    expect(bad.checks.allPassed).toBe(false);
  });

  test("rejects skewed catalog with evRatio <= 0.96 that concentrates > 18% EV into Mythic", () => {
    const skewed: MainnetTierSpec = {
      id: "spark",
      name: "Skewed Spark",
      packPrice: 5,
      buybackRate: 0.85,
      totalSlots: 500,
      targetEv: 0.96,
      targetBuybackEv: 0.816,
      max3SigmaBatchMultiple: 1.0,
      buckets: [
        { rarity: "common", slots: 498, fmvUsdc: 3.4 }, // $1,693.20
        { rarity: "mythic", slots: 2, fmvUsdc: 353.4 }, // $706.80 -> total $2,400 (96% EV), mythic share 29.45%
      ],
    };
    const res = evaluateMainnetTierEconomics(skewed, {
      availableLiquidityUsdc: 1_000_000,
      maxSingleBuybackUsdc: 100_000,
    });
    expect(res.evRatio).toBeCloseTo(0.96, 4);
    expect(res.checks.evWithinGuard).toBe(true);
    expect(res.mythicEvShare).toBeGreaterThan(0.18);
    expect(res.checks.mythicShareWithinGuard).toBe(false);
    expect(res.checks.varianceWithinGuard).toBe(false);
    expect(res.checks.allPassed).toBe(false);
  });

  test("enforces single-card payout <= configured liquidity ratio", () => {
    const sov = MAINNET_TIER_SPECS.find((s) => s.id === "sovereign")!;
    const base = evaluateMainnetTierEconomics(sov);
    const exactBoundary = base.maxSingleCardBuyback / DEFAULT_SINGLE_CARD_LIQUIDITY_RATIO;
    const below = evaluateMainnetTierEconomics(sov, { availableLiquidityUsdc: exactBoundary * 0.9 });
    expect(below.checks.singleCardWithinLiquidityCap).toBe(false);
    const above = evaluateMainnetTierEconomics(sov, { availableLiquidityUsdc: exactBoundary * 1.1 });
    expect(above.checks.singleCardWithinLiquidityCap).toBe(true);
  });

  test("Testnet MACHINES catalog prices remain unchanged ($0.10 / $0.25 / $0.50)", () => {
    const prices = Object.fromEntries(MACHINES.map((m) => [m.id, m.packPriceUsdc]));
    expect(prices.spark).toBe(0.1);
    expect(prices.nova).toBe(0.25);
    expect(prices.sovereign).toBe(0.5);
  });
});
