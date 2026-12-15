export type MainnetRarity = "common" | "uncommon" | "rare" | "epic" | "mythic";

export interface MainnetCardBucket {
  rarity: MainnetRarity;
  slots: number;
  fmvUsdc: number;
}

export interface MainnetTierSpec {
  id: "spark" | "kuro_oni" | "nova" | "sovereign";
  name: string;
  packPrice: number;
  buybackRate: number;
  totalSlots: number;
  targetEv: number;
  targetBuybackEv: number;
  /** Standard guard limits 3-sigma sample size to <= 1.0x batch (sdBB/margin <= 7.45). Sovereign explicitly uses 1.25x. */
  max3SigmaBatchMultiple: number;
  buckets: MainnetCardBucket[];
}

export interface MainnetEconomicsEvalOptions {
  availableLiquidityUsdc?: number;
  maxSingleBuybackUsdc?: number;
  maxMythicEvShare?: number;
  evTolerance?: number;
  liquidityPctLimit?: number;
}

export interface MainnetEconomicsReport {
  id: string;
  totalSlots: number;
  totalRevenue: number;
  totalFmv: number;
  evRatio: number;
  totalBuyback: number;
  buybackEvRatio: number;
  marginPerPack: number;
  sdFmv: number;
  sdBb: number;
  sdBbToMarginRatio: number;
  maxAllowedSdBbToMarginRatio: number;
  iid3SigmaBreakEvenPacks: number;
  mythicFmv: number;
  mythicEvShare: number;
  maxSingleCardFmv: number;
  maxSingleCardBuyback: number;
  checks: {
    slotsExact: boolean;
    evWithinGuard: boolean;
    buybackEvWithinGuard: boolean;
    mythicShareWithinGuard: boolean;
    varianceWithinGuard: boolean;
    singleCardWithinLiquidityCap: boolean;
    singleCardWithinMaxSingleCap: boolean;
    allPassed: boolean;
  };
  violations: string[];
}

export const DEFAULT_EV_TOLERANCE = 0.005;
export const DEFAULT_MAX_MYTHIC_EV_SHARE = 0.18;
export const DEFAULT_SINGLE_CARD_LIQUIDITY_RATIO = 0.05;

export const MAINNET_TIER_SPECS: readonly MainnetTierSpec[] = [
  {
    id: "spark",
    name: "Spark",
    packPrice: 5,
    buybackRate: 0.85,
    totalSlots: 500,
    targetEv: 0.96,
    targetBuybackEv: 0.816,
    max3SigmaBatchMultiple: 1.0,
    buckets: [
      { rarity: "common", slots: 260, fmvUsdc: 2.6 },
      { rarity: "uncommon", slots: 130, fmvUsdc: 4.3 },
      { rarity: "rare", slots: 70, fmvUsdc: 7.2 },
      { rarity: "epic", slots: 30, fmvUsdc: 13.7 },
      { rarity: "mythic", slots: 4, fmvUsdc: 18.0 },
      { rarity: "mythic", slots: 4, fmvUsdc: 27.0 },
      { rarity: "mythic", slots: 2, fmvUsdc: 35.0 },
    ],
  },
  {
    id: "kuro_oni",
    name: "Kuro Oni",
    packPrice: 10,
    buybackRate: 0.85,
    totalSlots: 500,
    targetEv: 0.96,
    targetBuybackEv: 0.816,
    max3SigmaBatchMultiple: 1.0,
    buckets: [
      { rarity: "common", slots: 270, fmvUsdc: 5.0 },
      { rarity: "uncommon", slots: 125, fmvUsdc: 8.6 },
      { rarity: "rare", slots: 65, fmvUsdc: 15.0 },
      { rarity: "epic", slots: 30, fmvUsdc: 25.0 },
      { rarity: "mythic", slots: 5, fmvUsdc: 50.0 },
      { rarity: "mythic", slots: 5, fmvUsdc: 80.0 },
    ],
  },
  {
    id: "nova",
    name: "Nova",
    packPrice: 25,
    buybackRate: 0.85,
    totalSlots: 500,
    targetEv: 0.97,
    targetBuybackEv: 0.8245,
    max3SigmaBatchMultiple: 1.0,
    buckets: [
      { rarity: "common", slots: 270, fmvUsdc: 12.0 },
      { rarity: "uncommon", slots: 125, fmvUsdc: 20.6 },
      { rarity: "rare", slots: 65, fmvUsdc: 34.0 },
      { rarity: "epic", slots: 30, fmvUsdc: 70.0 },
      { rarity: "mythic", slots: 5, fmvUsdc: 150.0 },
      { rarity: "mythic", slots: 5, fmvUsdc: 250.0 },
    ],
  },
  {
    id: "sovereign",
    name: "Sovereign",
    packPrice: 50,
    buybackRate: 0.88,
    totalSlots: 500,
    targetEv: 0.98,
    targetBuybackEv: 0.8624,
    max3SigmaBatchMultiple: 1.25,
    buckets: [
      { rarity: "common", slots: 280, fmvUsdc: 23.5 },
      { rarity: "uncommon", slots: 125, fmvUsdc: 41.6 },
      { rarity: "rare", slots: 60, fmvUsdc: 82.0 },
      { rarity: "epic", slots: 30, fmvUsdc: 170.0 },
      { rarity: "mythic", slots: 4, fmvUsdc: 500.0 },
      { rarity: "mythic", slots: 1, fmvUsdc: 700.0 },
    ],
  },
];

export function evaluateMainnetTierEconomics(
  spec: MainnetTierSpec,
  opts: MainnetEconomicsEvalOptions = {},
): MainnetEconomicsReport {
  const evTol = opts.evTolerance ?? DEFAULT_EV_TOLERANCE;
  const maxMythicShare = opts.maxMythicEvShare ?? DEFAULT_MAX_MYTHIC_EV_SHARE;
  const liqPct = opts.liquidityPctLimit ?? DEFAULT_SINGLE_CARD_LIQUIDITY_RATIO;

  let slotSum = 0;
  let totalFmv = 0;
  let totalBuyback = 0;
  let mythicFmv = 0;
  let maxSingleCardFmv = 0;
  let maxSingleCardBuyback = 0;

  for (const b of spec.buckets) {
    slotSum += b.slots;
    totalFmv += b.slots * b.fmvUsdc;
    const cardBb = Math.round(b.fmvUsdc * spec.buybackRate * 10000) / 10000;
    totalBuyback += b.slots * cardBb;
    if (b.rarity === "mythic") mythicFmv += b.slots * b.fmvUsdc;
    if (b.fmvUsdc > maxSingleCardFmv) maxSingleCardFmv = b.fmvUsdc;
    if (cardBb > maxSingleCardBuyback) maxSingleCardBuyback = cardBb;
  }

  const totalRevenue = spec.packPrice * spec.totalSlots;
  const evRatio = totalRevenue > 0 ? totalFmv / totalRevenue : 0;
  const buybackEvRatio = totalRevenue > 0 ? totalBuyback / totalRevenue : 0;

  const meanFmv = slotSum > 0 ? totalFmv / slotSum : 0;
  const meanBb = slotSum > 0 ? totalBuyback / slotSum : 0;
  const marginPerPack = spec.packPrice - meanBb;

  let varFmv = 0;
  let varBb = 0;
  for (const b of spec.buckets) {
    const cardBb = Math.round(b.fmvUsdc * spec.buybackRate * 10000) / 10000;
    varFmv += b.slots * (b.fmvUsdc - meanFmv) ** 2;
    varBb += b.slots * (cardBb - meanBb) ** 2;
  }
  const sdFmv = slotSum > 0 ? Math.sqrt(varFmv / slotSum) : 0;
  const sdBb = slotSum > 0 ? Math.sqrt(varBb / slotSum) : 0;
  const sdBbToMarginRatio = marginPerPack > 0 ? sdBb / marginPerPack : Number.POSITIVE_INFINITY;
  const maxAllowedSdBbToMarginRatio = Math.sqrt(spec.max3SigmaBatchMultiple * spec.totalSlots) / 3;
  const iid3SigmaBreakEvenPacks =
    marginPerPack > 0 ? Math.ceil(((3 * sdBb) / marginPerPack) ** 2) : Number.POSITIVE_INFINITY;
  const mythicEvShare = totalFmv > 0 ? mythicFmv / totalFmv : 0;

  const slotsExact = slotSum === spec.totalSlots && slotSum > 0;
  const evWithinGuard = evRatio <= spec.targetEv + evTol;
  const buybackEvWithinGuard = buybackEvRatio <= spec.targetBuybackEv + evTol;
  const mythicShareWithinGuard = mythicEvShare <= maxMythicShare;
  const varianceWithinGuard = sdBbToMarginRatio <= maxAllowedSdBbToMarginRatio;
  const singleCardWithinLiquidityCap =
    opts.availableLiquidityUsdc === undefined || maxSingleCardBuyback <= opts.availableLiquidityUsdc * liqPct;
  const singleCardWithinMaxSingleCap =
    opts.maxSingleBuybackUsdc === undefined || maxSingleCardBuyback <= opts.maxSingleBuybackUsdc;

  const violations: string[] = [];
  if (!slotsExact) violations.push(`slotSum (${slotSum}) !== totalSlots (${spec.totalSlots})`);
  if (!evWithinGuard) {
    violations.push(`evRatio (${evRatio.toFixed(4)}) > ${(spec.targetEv + evTol).toFixed(4)}`);
  }
  if (!buybackEvWithinGuard) {
    violations.push(
      `buybackEvRatio (${buybackEvRatio.toFixed(4)}) > ${(spec.targetBuybackEv + evTol).toFixed(4)}`,
    );
  }
  if (!mythicShareWithinGuard) {
    violations.push(`mythicEvShare (${mythicEvShare.toFixed(4)}) > ${maxMythicShare.toFixed(4)}`);
  }
  if (!varianceWithinGuard) {
    violations.push(
      `sdBB/margin (${sdBbToMarginRatio.toFixed(2)}) > ${maxAllowedSdBbToMarginRatio.toFixed(2)}`,
    );
  }
  if (!singleCardWithinLiquidityCap) {
    violations.push(
      `maxSingleCardBuyback ($${maxSingleCardBuyback}) > ${(liqPct * 100).toFixed(1)}% of liquidity ($${opts.availableLiquidityUsdc})`,
    );
  }
  if (!singleCardWithinMaxSingleCap) {
    violations.push(
      `maxSingleCardBuyback ($${maxSingleCardBuyback}) > maxSingleBuybackUsdc ($${opts.maxSingleBuybackUsdc})`,
    );
  }

  return {
    id: spec.id,
    totalSlots: slotSum,
    totalRevenue,
    totalFmv,
    evRatio,
    totalBuyback,
    buybackEvRatio,
    marginPerPack,
    sdFmv,
    sdBb,
    sdBbToMarginRatio,
    maxAllowedSdBbToMarginRatio,
    iid3SigmaBreakEvenPacks,
    mythicFmv,
    mythicEvShare,
    maxSingleCardFmv,
    maxSingleCardBuyback,
    checks: {
      slotsExact,
      evWithinGuard,
      buybackEvWithinGuard,
      mythicShareWithinGuard,
      varianceWithinGuard,
      singleCardWithinLiquidityCap,
      singleCardWithinMaxSingleCap,
      allPassed: violations.length === 0,
    },
    violations,
  };
}
