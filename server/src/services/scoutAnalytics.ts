import type { MachineId, RarityTier } from "../catalog/cards.js";
import { CONFIG } from "../config.js";
import type {
  BinderCollectionDTO,
  CardInstanceDetailDTO,
  ProgressionResponseDTO,
} from "../db/types.js";
import { roundUsdc } from "./poolEngine.js";
import { resolvePullFundingSource } from "./provenance.js";
import { isHideLivePoolEvEnabled, type PullRecord, type SealPackStore } from "./store.js";

export interface ScoutFactMetric {
  label: string;
  value: string;
  tone?: "default" | "positive" | "warning" | "muted";
}

export interface ScoutFactCard {
  id: string;
  toolName: string;
  title: string;
  sourceType: "ONCHAIN_CRYPTOGRAPHIC" | "DETERMINISTIC_ENGINE";
  sourceLabel: string;
  summary: string;
  metrics: ScoutFactMetric[];
  verifiedAt: string;
  details?: Record<string, unknown>;
}

export interface ScoutToolOutput<T = Record<string, unknown>> {
  data: T;
  factCard: ScoutFactCard;
}

export interface MachineEvReportItem {
  machineId: MachineId;
  name: string;
  theme: string;
  poolId: string;
  batchNumber: number;
  packPriceUsdc: number;
  buybackRate: number;
  buybackRatePct: number;
  remainingCount: number;
  totalSlots: number;
  depletionPct: number;
  baseEvUsdc: number;
  liveEvUsdc: number;
  liveBuybackEvUsdc: number;
  evToPriceRatio: number;
  evDeltaVsBaseUsdc: number;
  evDeltaVsBasePct: number;
  expectedNetUsdc: number;
  expectedNetBuybackUsdc: number;
  poolTemperature: "HOT" | "NEUTRAL" | "COOLED";
  breakEvenProbabilityPct: number;
  mythicRemainingSlots: number;
  mythicProbabilityLivePct: number;
  mythicProbabilityBasePct: number;
  epicRemainingSlots: number;
  epicProbabilityLivePct: number;
  topRemainingChaseCards: Array<{
    cardId: string;
    name: string;
    rarity: RarityTier;
    fmvUsdc: number;
    remainingCopies: number;
  }>;
  oddsByRarity: Array<{
    rarity: RarityTier;
    label: string;
    remainingSlots: number;
    baseSlots: number;
    liveProbabilityPct: number;
    baseProbabilityPct: number;
    minFmvUsdc: number;
    maxFmvUsdc: number;
    avgFmvUsdc: number;
  }>;
  walrusSeal: {
    mode: string;
    blobId: string | null;
    suiTxDigest: string | null;
    merkleRoot: string;
    sealedAt: string | null;
  };
}

export interface MachineEvReportData {
  generatedAt: string;
  machines: MachineEvReportItem[];
  rankedByEvRatio: MachineId[];
  bestValueMachineId: MachineId | null;
}

function makeFactId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

function fmtUsdc(v: number): string {
  return `$${v.toFixed(2)}`;
}

function fmtPct(v: number): string {
  return `${v.toFixed(2)}%`;
}

export async function computeMachineEvReport(
  store: SealPackStore,
  machineId?: MachineId,
): Promise<ScoutToolOutput<MachineEvReportData>> {
  const summaries = await store.getMachinesSummary();
  const filtered = machineId
    ? summaries.filter((m) => m.config.id === machineId)
    : summaries;

  if (machineId && filtered.length === 0) {
    throw new Error(`Unknown machineId: ${machineId}`);
  }

  const items: MachineEvReportItem[] = [];

  for (const entry of filtered) {
    const { config, stats, walrusSeal, merkleRoot } = entry;
    const hideLivePoolStats =
      stats.remainingCount > 0 && (isHideLivePoolEvEnabled() || stats.remainingCount <= 25);
    const distribution = hideLivePoolStats ? [] : await store.getRemainingCardDistribution(config.id);
    const totalRemainingCopies = distribution.reduce((acc, d) => acc + d.remainingCopies, 0);
    const breakEvenCopies = distribution
      .filter((d) => d.fmvUsdc >= config.packPriceUsdc)
      .reduce((acc, d) => acc + d.remainingCopies, 0);

    // G2-2 / Blind-EV: Never derive live odds from the remaining deck when blind stats apply;
    // fall back to the static base distribution so nothing about remaining slots leaks.
    const baseTotalCopies = config.cards.reduce((acc, c) => acc + c.poolCopies, 0);
    const baseBreakEvenCopies = config.cards
      .filter((c) => c.fmvUsdc >= config.packPriceUsdc)
      .reduce((acc, c) => acc + c.poolCopies, 0);
    const breakEvenProbabilityPct = hideLivePoolStats
      ? baseTotalCopies > 0
        ? roundUsdc((baseBreakEvenCopies / baseTotalCopies) * 100, 2)
        : 0
      : totalRemainingCopies > 0
        ? roundUsdc((breakEvenCopies / totalRemainingCopies) * 100, 2)
        : 0;

    const evToPriceRatio =
      config.packPriceUsdc > 0 ? roundUsdc(stats.liveEvUsdc / config.packPriceUsdc, 4) : 0;
    const evDeltaVsBaseUsdc = roundUsdc(stats.liveEvUsdc - stats.baseEvUsdc, 4);
    const evDeltaVsBasePct =
      stats.baseEvUsdc > 0 ? roundUsdc((evDeltaVsBaseUsdc / stats.baseEvUsdc) * 100, 2) : 0;

    const poolTemperature: "HOT" | "NEUTRAL" | "COOLED" =
      evDeltaVsBasePct >= 2 ? "HOT" : evDeltaVsBasePct <= -2 ? "COOLED" : "NEUTRAL";

    const mythicRow = stats.odds.find((o) => o.rarity === "mythic");
    const epicRow = stats.odds.find((o) => o.rarity === "epic");

    const topRemainingChaseCards = hideLivePoolStats
      ? []
      : distribution
          .filter((d) => (d.rarity === "mythic" || d.rarity === "epic") && d.remainingCopies > 0)
          .sort((a, b) => b.fmvUsdc - a.fmvUsdc)
          .slice(0, 6);

    const depletionPct =
      stats.totalSlots > 0
        ? roundUsdc(((stats.totalSlots - stats.remainingCount) / stats.totalSlots) * 100, 1)
        : 0;

    items.push({
      machineId: config.id,
      name: config.name,
      theme: config.theme,
      poolId: stats.poolId,
      batchNumber: stats.batchNumber,
      packPriceUsdc: config.packPriceUsdc,
      buybackRate: config.buybackRate,
      buybackRatePct: Math.round(config.buybackRate * 100),
      remainingCount: stats.remainingCount,
      totalSlots: stats.totalSlots,
      depletionPct,
      baseEvUsdc: stats.baseEvUsdc,
      liveEvUsdc: stats.liveEvUsdc,
      liveBuybackEvUsdc: stats.liveBuybackEvUsdc,
      evToPriceRatio,
      evDeltaVsBaseUsdc,
      evDeltaVsBasePct,
      expectedNetUsdc: roundUsdc(stats.liveEvUsdc - config.packPriceUsdc, 4),
      expectedNetBuybackUsdc: roundUsdc(stats.liveBuybackEvUsdc - config.packPriceUsdc, 4),
      poolTemperature,
      breakEvenProbabilityPct,
      mythicRemainingSlots: mythicRow?.remainingSlots ?? 0,
      mythicProbabilityLivePct: mythicRow?.liveProbabilityPct ?? 0,
      mythicProbabilityBasePct: mythicRow?.baseProbabilityPct ?? 0,
      epicRemainingSlots: epicRow?.remainingSlots ?? 0,
      epicProbabilityLivePct: epicRow?.liveProbabilityPct ?? 0,
      topRemainingChaseCards,
      oddsByRarity: stats.odds.map((o) => ({
        rarity: o.rarity,
        label: o.label,
        remainingSlots: o.remainingSlots,
        baseSlots: o.baseSlots,
        liveProbabilityPct: o.liveProbabilityPct,
        baseProbabilityPct: o.baseProbabilityPct,
        minFmvUsdc: o.minFmvUsdc,
        maxFmvUsdc: o.maxFmvUsdc,
        avgFmvUsdc: o.avgFmvUsdc,
      })),
      walrusSeal: {
        mode: walrusSeal?.mode || "local_staged",
        blobId: walrusSeal?.blobId || null,
        suiTxDigest: walrusSeal?.suiTxDigest || null,
        merkleRoot,
        sealedAt: walrusSeal?.sealedAt || null,
      },
    });
  }

  const ranked = [...items]
    .sort((a, b) => b.evToPriceRatio - a.evToPriceRatio)
    .map((m) => m.machineId);

  const best = items.find((m) => m.machineId === ranked[0]) || items[0] || null;
  const verifiedAt = new Date().toISOString();

  return {
    data: {
      generatedAt: verifiedAt,
      machines: items,
      rankedByEvRatio: ranked,
      bestValueMachineId: best?.machineId || null,
    },
    factCard: {
      id: makeFactId("ev"),
      toolName: "get_live_pack_odds_and_ev",
      title: best
        ? items.length === 1
          ? `${best.name} · Live Pool EV & Odds`
          : `Live Pool EV Scan · Best Ratio: ${best.name}`
        : "Live Pool EV Scan",
      sourceType: "DETERMINISTIC_ENGINE",
      sourceLabel: "SealPack Pool Engine",
      summary: best
        ? `${best.name} (${best.remainingCount}/${best.totalSlots} slots left) has live EV ${fmtUsdc(best.liveEvUsdc)} vs ${fmtUsdc(best.packPriceUsdc)} pack price (${(best.evToPriceRatio * 100).toFixed(1)}% EV/price, ${best.poolTemperature}).`
        : "No machines found.",
      metrics: best
        ? [
            {
              label: "Live EV / Pack",
              value: `${fmtUsdc(best.liveEvUsdc)} / ${fmtUsdc(best.packPriceUsdc)}`,
              tone: best.evToPriceRatio >= 1 ? "positive" : "default",
            },
            {
              label: "EV vs Base",
              value: `${best.evDeltaVsBasePct >= 0 ? "+" : ""}${best.evDeltaVsBasePct.toFixed(2)}% (${best.poolTemperature})`,
              tone:
                best.poolTemperature === "HOT"
                  ? "positive"
                  : best.poolTemperature === "COOLED"
                    ? "warning"
                    : "default",
            },
            {
              label: "Break-Even Hit",
              value: fmtPct(best.breakEvenProbabilityPct),
            },
            {
              label: "Mythic Odds",
              value: `${fmtPct(best.mythicProbabilityLivePct)} (${best.mythicRemainingSlots} left)`,
              tone: best.mythicRemainingSlots > 0 ? "positive" : "warning",
            },
          ]
        : [],
      verifiedAt,
      details: {
        rankedByEvRatio: ranked,
        machines: items.map((m) => ({
          machineId: m.machineId,
          poolId: m.poolId,
          liveEvUsdc: m.liveEvUsdc,
          packPriceUsdc: m.packPriceUsdc,
          evToPriceRatio: m.evToPriceRatio,
          breakEvenProbabilityPct: m.breakEvenProbabilityPct,
          poolTemperature: m.poolTemperature,
          remainingCount: m.remainingCount,
        })),
      },
    },
  };
}

export async function getCollectorPortfolioReport(
  store: SealPackStore,
  wallet: string,
): Promise<ScoutToolOutput> {
  const clean = wallet.trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
    throw new Error("A valid 0x EVM wallet address is required to inspect portfolio & binder.");
  }

  const collection = await store.getCollection(clean);
  const ownedItems = collection.items.filter((p) => p.status === "OWNED");

  let binder: { collections: BinderCollectionDTO[]; score?: { totalScore?: number } } | null = null;
  try {
    binder = await store.getBinder(clean, { includeHistorical: false });
  } catch {
    binder = null;
  }

  let progression: ProgressionResponseDTO | null = null;
  try {
    progression = (await store.getProgression(clean)) as ProgressionResponseDTO;
  } catch {
    progression = null;
  }

  const ownedByRarity: Record<RarityTier, number> = {
    common: 0,
    uncommon: 0,
    rare: 0,
    epic: 0,
    mythic: 0,
  };
  for (const item of ownedItems) {
    ownedByRarity[item.card.rarity] = (ownedByRarity[item.card.rarity] || 0) + 1;
  }

  const nowMs = Date.now();
  const expiringBuybacks = ownedItems
    .map((p) => {
      const expiresMs = Date.parse(p.buybackExpiresAt);
      const hoursRemaining = Number.isFinite(expiresMs)
        ? roundUsdc((expiresMs - nowMs) / 3_600_000, 1)
        : 0;
      return {
        pullId: p.pullId,
        cardName: p.card.name,
        rarity: p.card.rarity,
        fmvUsdc: p.card.fmvUsdc,
        buybackValueUsdc: p.buybackValueUsdc,
        hoursRemaining,
        isDemoSponsored: Boolean(p.isDemoSponsored),
      };
    })
    .filter((b) => b.hoursRemaining > 0)
    .sort((a, b) => a.hoursRemaining - b.hoursRemaining)
    .slice(0, 5);

  const setBinderSummary = (binder?.collections || []).map((col) => {
    const isFreeDailyCol = col.collectionId === "daily_capsule" || !col.countsTowardSetMilestones;
    const milestones = [25, 50, 75, 100];
    const nextMilestonePct = !isFreeDailyCol
      ? (milestones.find((m) => col.completionPct < m) ?? null)
      : null;
    const cardsNeededForNextMilestone =
      !isFreeDailyCol && nextMilestonePct !== null
        ? Math.max(0, Math.ceil((nextMilestonePct / 100) * col.totalCards) - col.uniqueOwned)
        : 0;
    const duplicateSlots = col.slots.filter((s) => s.ownedCount > 1);
    const duplicateOwnedCount = isFreeDailyCol
      ? 0
      : duplicateSlots.reduce((acc, s) => acc + (s.ownedCount - 1), 0);

    return {
      collectionId: col.collectionId,
      name: col.name,
      uniqueOwned: col.uniqueOwned,
      totalCards: col.totalCards,
      completionPct: col.completionPct,
      nextMilestonePct,
      cardsNeededForNextMilestone,
      duplicateOwnedCount,
      safeToSellDuplicates: isFreeDailyCol
        ? []
        : duplicateSlots.slice(0, 5).map((s) => ({
            cardDefinitionId: s.cardDefinitionId,
            name: s.name,
            rarity: s.rarity,
            fmvUsdc: s.fmvUsdc,
            copiesOwned: s.ownedCount,
            exampleInstanceId: s.latestInstanceId || s.primaryInstanceId,
          })),
    };
  });

  const claimableMissions = (progression?.missions || [])
    .filter((m) => m.claimable)
    .map((m) => ({ code: m.code, title: m.title, xpReward: m.xpReward }));

  const verifiedAt = new Date().toISOString();
  const data = {
    wallet: clean,
    totalOwned: collection.totalOwned,
    totalHistoryPulls: collection.items.length,
    totalPortfolioFmvUsdc: collection.totalPortfolioFmvUsdc,
    totalBuybackValueUsdc: collection.totalBuybackValueUsdc,
    ownedByRarity,
    topOwnedSlabs: [...ownedItems]
      .sort((a, b) => b.card.fmvUsdc - a.card.fmvUsdc)
      .slice(0, 8)
      .map((p) => ({
        pullId: p.pullId,
        cardId: p.card.id,
        name: p.card.name,
        machineId: p.machineId,
        rarity: p.card.rarity,
        fmvUsdc: p.card.fmvUsdc,
        buybackValueUsdc: p.buybackValueUsdc,
        buybackExpiresAt: p.buybackExpiresAt,
      })),
    expiringBuybacks,
    setBinderSummary,
    progression: progression
      ? {
          level: progression.xp.level,
          totalXp: progression.xp.totalXp,
          collectionScoreV1: progression.score.totalScore,
          claimableMissions,
        }
      : null,
  };

  const totalDuplicates = setBinderSummary.reduce((acc, s) => acc + s.duplicateOwnedCount, 0);

  return {
    data,
    factCard: {
      id: makeFactId("portfolio"),
      toolName: "get_collector_portfolio_and_binder",
      title: `Collector Portfolio · ${clean.slice(0, 6)}…${clean.slice(-4)}`,
      sourceType: "DETERMINISTIC_ENGINE",
      sourceLabel: "Vault & Binder Ledger",
      summary: `${collection.totalOwned} owned slabs worth ${fmtUsdc(collection.totalPortfolioFmvUsdc)} FMV (${fmtUsdc(collection.totalBuybackValueUsdc)} instant buyback).`,
      metrics: [
        { label: "Owned Slabs", value: String(collection.totalOwned) },
        { label: "Portfolio FMV", value: fmtUsdc(collection.totalPortfolioFmvUsdc), tone: "positive" },
        { label: "Buyback Liquidity", value: fmtUsdc(collection.totalBuybackValueUsdc) },
        {
          label: progression ? `Level ${progression.xp.level}` : "Extra Duplicates",
          value: progression ? `${progression.xp.totalXp} XP` : `${totalDuplicates} dupes`,
        },
      ],
      verifiedAt,
      details: {
        ownedByRarity,
        setBinderSummary,
      },
    },
  };
}

export async function getGrailVaultReport(store: SealPackStore): Promise<ScoutToolOutput> {
  const { activeVault, archivedVaults } = await store.getVaults();
  const remainingToFundUsdc = roundUsdc(
    Math.max(0, activeVault.targetUsdc - activeVault.fundedUsdc),
    4,
  );
  const fundedPct =
    activeVault.targetUsdc > 0
      ? roundUsdc(Math.min(100, (activeVault.fundedUsdc / activeVault.targetUsdc) * 100), 2)
      : 0;

  const exampleSharePctForOneDollar =
    activeVault.targetUsdc > 0 ? roundUsdc((1 / activeVault.targetUsdc) * 100, 2) : 0;
  const exampleSharePctForQuarter =
    activeVault.targetUsdc > 0 ? roundUsdc((0.25 / activeVault.targetUsdc) * 100, 2) : 0;

  const verifiedAt = new Date().toISOString();
  const data = {
    vaultId: activeVault.vaultId,
    crateNumber: activeVault.crateNumber ?? null,
    title: activeVault.title,
    subtitle: activeVault.subtitle,
    status: activeVault.status,
    targetUsdc: activeVault.targetUsdc,
    fundedUsdc: activeVault.fundedUsdc,
    remainingToFundUsdc,
    fundedPct,
    contributorCount: activeVault.contributions.length,
    exampleSharePctForOneDollar,
    exampleSharePctForQuarter,
    prizeCard: activeVault.prizeCard, // Redacted to null by store.redactVault when SEALED
    maskedPrize: activeVault.maskedPrize ?? null,
    walrusSeal: activeVault.walrusSeal || null,
    walrusReveal: activeVault.walrusReveal || null,
    archivedVaultsCount: archivedVaults.length,
  };

  return {
    data,
    factCard: {
      id: makeFactId("vault"),
      toolName: "get_grail_vault_status",
      title: `Grail Vault · ${activeVault.title}`,
      sourceType: "ONCHAIN_CRYPTOGRAPHIC",
      sourceLabel: "Arc + Walrus Vault",
      summary: `${activeVault.status}: ${fmtUsdc(activeVault.fundedUsdc)} / ${fmtUsdc(activeVault.targetUsdc)} funded (${fundedPct.toFixed(1)}%), ${fmtUsdc(remainingToFundUsdc)} remaining across ${activeVault.contributions.length} contributions.`,
      metrics: [
        {
          label: "Funding Progress",
          value: `${fundedPct.toFixed(1)}%`,
          tone: fundedPct >= 75 ? "positive" : "default",
        },
        { label: "Remaining", value: fmtUsdc(remainingToFundUsdc) },
        { label: "$0.25 Win Odds", value: fmtPct(exampleSharePctForQuarter) },
        { label: "Seal Mode", value: activeVault.walrusSeal?.mode || "local_staged", tone: "muted" },
      ],
      verifiedAt,
      details: {
        vaultId: activeVault.vaultId,
        secretCommitment: activeVault.secretCommitment,
        archivedVaultsCount: archivedVaults.length,
      },
    },
  };
}

export async function verifyPullProofReport(
  store: SealPackStore,
  pullId: string,
  viewerWallet?: string,
): Promise<ScoutToolOutput> {
  const cleanId = pullId.trim();
  if (!cleanId) {
    throw new Error("pullId is required to verify a pull proof.");
  }

  const verification = await store.verifyPull(cleanId, viewerWallet);
  let onChainVerification: Awaited<ReturnType<SealPackStore["verifyCardOnChain"]>> | null = null;
  if (verification.evidenceBoundary.onChainNftOwnership.mintStatus === "MINTED_ONCHAIN") {
    try {
      onChainVerification = await store.verifyCardOnChain(cleanId);
    } catch {
      onChainVerification = null;
    }
  }

  const verifiedAt = new Date().toISOString();
  const isOffchainPromo = Boolean(verification.offchainPromo);
  const data = {
    pullId: verification.pullId,
    verified: verification.verified,
    offchainPromo: isOffchainPromo,
    commitmentMatch: verification.commitmentMatch,
    sealedBeforePayment: verification.sealedBeforePayment,
    walrusSha256Match: verification.walrusVerification.sha256Match,
    walrusVerifiedLive: verification.walrusVerification.verified,
    walrusSource: verification.walrusVerification.source,
    walrusBlobId: verification.evidenceBoundary.revealEvidence.walrusBlobId,
    actualSha256: verification.walrusVerification.actualSha256,
    expectedSha256: verification.walrusVerification.expectedSha256,
    arcTxHash: verification.pull.arcPayment.txHash,
    arcBlockNumber: verification.pull.arcPayment.blockNumber,
    arcAmountUsdc: verification.pull.arcPayment.amountUsdc,
    slotNumber: verification.pull.slotIndex + 1,
    slotCommitment: verification.pull.slotCommitment,
    entropyDigest: verification.pull.entropyDigest,
    card: verification.pull.card,
    status: verification.pull.status,
    evidenceBoundary: verification.evidenceBoundary,
    onChainVerification,
  };

  return {
    data,
    factCard: {
      id: makeFactId("proof"),
      toolName: "verify_pull_proof",
      title: isOffchainPromo
        ? `Promo Distribution Audit · ${verification.pull.card.name}`
        : `Cryptographic Audit · ${verification.pull.card.name}`,
      sourceType: isOffchainPromo ? "DETERMINISTIC_ENGINE" : "ONCHAIN_CRYPTOGRAPHIC",
      sourceLabel: isOffchainPromo ? "Off-chain Promo CSPRNG" : "Arc RPC + Walrus SHA-256",
      summary: isOffchainPromo
        ? "Off-chain Promo Distribution (Server CSPRNG) — Daily Capsule collectibles are $0 check-in rewards and are not pre-sealed on Walrus or eligible for USDC buyback or ERC-721 withdrawal."
        : verification.verified
          ? `VERIFIED UNRIGGED: Slot #${verification.pull.slotIndex + 1} SHA-256 commitment matched, pre-sealed before Arc block #${verification.pull.arcPayment.blockNumber} payment.`
          : `PARTIAL / UNVERIFIED: Commitment ${verification.commitmentMatch ? "matched" : "mismatched"}, pre-seal ${verification.sealedBeforePayment ? "ok" : "missing"}, Walrus read ${verification.walrusVerification.source}.`,
      metrics: isOffchainPromo
        ? [
            { label: "Distribution", value: "OFF-CHAIN PROMO", tone: "muted" },
            { label: "Pre-Sealed Pool", value: "N/A ($0 Daily)", tone: "muted" },
            { label: "Walrus Storage", value: verification.walrusVerification.source, tone: "muted" },
          ]
        : [
            {
              label: "Overall Proof",
              value: verification.verified ? "VERIFIED" : "PARTIAL",
              tone: verification.verified ? "positive" : "warning",
            },
            {
              label: "Slot Commitment",
              value: verification.commitmentMatch ? "EXACT MATCH" : "MISMATCH",
              tone: verification.commitmentMatch ? "positive" : "warning",
            },
            {
              label: "Sealed Pre-Pay",
              value: verification.sealedBeforePayment ? "YES" : "NO",
              tone: verification.sealedBeforePayment ? "positive" : "warning",
            },
            {
              label: "Walrus Storage",
              value: verification.walrusVerification.sha256Match
                ? "SHA-256 MATCH"
                : verification.walrusVerification.source,
              tone: verification.walrusVerification.sha256Match ? "positive" : "muted",
            },
          ],
      verifiedAt,
      details: {
        pullId: verification.pullId,
        slotNumber: verification.pull.slotIndex + 1,
        arcTxHash: verification.pull.arcPayment.txHash,
        walrusBlobId: verification.evidenceBoundary.revealEvidence.walrusBlobId,
      },
    },
  };
}

export async function evaluateSlabHoldVsBuyback(
  store: SealPackStore,
  pullId: string,
): Promise<ScoutToolOutput> {
  const cleanId = pullId.trim();
  if (!cleanId) {
    throw new Error("pullId is required to evaluate a slab hold vs buyback decision.");
  }

  let detail: CardInstanceDetailDTO | null = null;
  try {
    detail = await store.getCardDetail(cleanId);
  } catch {
    detail = null;
  }

  let fallbackPull: PullRecord | null = null;
  if (!detail) {
    const v = await store.verifyPull(cleanId);
    fallbackPull = v.pull;
  }

  const card = detail?.card || fallbackPull?.card;
  if (!card) {
    throw new Error(`Card instance ${cleanId} not found.`);
  }

  const ownerWallet = detail ? detail.currentOwnerWallet : fallbackPull?.ownerWallet || null;
  const ownershipState = detail?.ownershipState || fallbackPull?.status || "OWNED";
  const buybackRate = detail?.buybackRate ?? fallbackPull?.buybackRate ?? 0.9;
  const buybackValueUsdc = detail?.buybackValueUsdc ?? fallbackPull?.buybackValueUsdc ?? 0;
  const buybackExpiresAt = detail?.buybackExpiresAt || fallbackPull?.buybackExpiresAt || "";
  const isDemoSponsored = Boolean(detail?.isDemoSponsored ?? fallbackPull?.isDemoSponsored);
  const fundingSource =
    detail?.fundingSource ??
    (fallbackPull ? resolvePullFundingSource(fallbackPull) : isDemoSponsored ? "SPONSORED_DEMO" : "UNKNOWN_LEGACY");
  const packPriceUsdc = fallbackPull?.packPriceUsdc ?? detail?.legacyPull?.packPriceUsdc ?? 0;

  const expiresMs = Date.parse(buybackExpiresAt);
  const hoursUntilBuybackExpiry = Number.isFinite(expiresMs)
    ? roundUsdc((expiresMs - Date.now()) / 3_600_000, 1)
    : 0;
  const buybackWindowActive = hoursUntilBuybackExpiry > 0;
  const buybackEligible =
    ownershipState === "OWNED" &&
    buybackWindowActive &&
    fundingSource === "REAL_USDC" &&
    !isDemoSponsored &&
    buybackValueUsdc > 0;

  let ownedCopiesOfCard: number | null = null;
  let isDuplicateInBinder: boolean | null = null;
  let wouldDropSetCompletion: boolean | null = null;
  let setCompletionPct: number | null = null;

  if (ownerWallet && /^0x[0-9a-fA-F]{40}$/.test(ownerWallet)) {
    try {
      const binder = await store.getBinder(ownerWallet, { includeHistorical: false });
      for (const col of binder.collections) {
        const slot = col.slots.find((s) => s.cardDefinitionId === card.id);
        if (slot) {
          ownedCopiesOfCard = slot.ownedCount;
          isDuplicateInBinder = slot.ownedCount > 1;
          wouldDropSetCompletion =
            fundingSource === "FREE_DAILY" ||
            col.collectionId === "daily_capsule" ||
            !col.countsTowardSetMilestones
              ? false
              : slot.ownedCount === 1;
          setCompletionPct = col.completionPct;
          break;
        }
      }
    } catch {
      // Binder optional on minimal JSON repositories
    }
  }

  const fmvUsdc = card.fmvUsdc;
  const buybackDiscountUsdc = roundUsdc(fmvUsdc - buybackValueUsdc, 4);
  const netVsPackIfBuybackUsdc =
    packPriceUsdc > 0 ? roundUsdc(buybackValueUsdc - packPriceUsdc, 4) : null;
  const netVsPackIfHoldFmvUsdc =
    packPriceUsdc > 0 ? roundUsdc(fmvUsdc - packPriceUsdc, 4) : null;

  const verifiedAt = new Date().toISOString();
  const data = {
    pullId: cleanId,
    card: {
      id: card.id,
      name: card.name,
      set: card.set,
      rarity: card.rarity,
      grade: card.grade,
      fmvUsdc,
    },
    ownershipState,
    ownerWallet,
    packPriceUsdc: packPriceUsdc || null,
    buybackRatePct: Math.round(buybackRate * 100),
    buybackValueUsdc,
    buybackDiscountUsdc,
    netVsPackIfBuybackUsdc,
    netVsPackIfHoldFmvUsdc,
    buybackExpiresAt,
    buybackWindowActive,
    hoursUntilBuybackExpiry,
    isDemoSponsored,
    fundingSource,
    buybackEligible,
    ownedCopiesOfCard,
    isDuplicateInBinder,
    wouldDropSetCompletion,
    setCompletionPct,
    scorePointsBase: detail?.scoreContributionV1?.basePoints ?? null,
    mintStatus: detail?.mintStatus ?? "NONE",
    custodyMode: detail?.custodyMode ?? "VAULT_CUSTODY",
  };

  return {
    data,
    factCard: {
      id: makeFactId("slab"),
      toolName: "evaluate_slab_decision",
      title: `Slab Economics · ${card.name}`,
      sourceType: "DETERMINISTIC_ENGINE",
      sourceLabel: "FMV & Binder Math",
      summary: `${card.rarity.toUpperCase()} (${card.grade}): ${fmtUsdc(fmvUsdc)} FMV vs ${fmtUsdc(buybackValueUsdc)} instant buyback (${Math.round(buybackRate * 100)}%). ${isDuplicateInBinder === true ? "Extra duplicate in binder." : isDuplicateInBinder === false ? "Only copy in binder." : ""}`.trim(),
      metrics: [
        { label: "Card FMV", value: fmtUsdc(fmvUsdc), tone: "positive" },
        { label: "Instant Buyback", value: fmtUsdc(buybackValueUsdc) },
        {
          label: "Buyback Status",
          value: buybackEligible
            ? `ELIGIBLE (${hoursUntilBuybackExpiry}h left)`
            : ownershipState !== "OWNED"
              ? ownershipState
              : "INELIGIBLE",
          tone: buybackEligible ? "positive" : "warning",
        },
        {
          label: "Binder Impact",
          value:
            ownedCopiesOfCard === null
              ? "N/A"
              : isDuplicateInBinder
                ? `Duplicate (${ownedCopiesOfCard} owned)`
                : "Unique (1/1 owned)",
          tone: isDuplicateInBinder ? "default" : "warning",
        },
      ],
      verifiedAt,
      details: {
        pullId: cleanId,
        netVsPackIfBuybackUsdc,
        netVsPackIfHoldFmvUsdc,
      },
    },
  };
}

export async function getRecentMarketPulse(
  store: SealPackStore,
  limit = 10,
): Promise<ScoutToolOutput> {
  const safeLimit = Math.min(20, Math.max(1, Math.floor(Number(limit) || 10)));
  const feed = await store.getFeed(safeLimit);

  let battles: Awaited<ReturnType<SealPackStore["listBattles"]>> = [];
  try {
    battles = await store.listBattles(6);
  } catch {
    battles = [];
  }

  let openTrades: Awaited<ReturnType<SealPackStore["listTrades"]>> = [];
  try {
    openTrades = await store.listTrades({ status: "OPEN", limit: 6 });
  } catch {
    openTrades = [];
  }

  const openBattles = battles.filter((b) => b.status === "OPEN");
  const topPull = [...feed].sort((a, b) => b.card.fmvUsdc - a.card.fmvUsdc)[0] || null;
  const rareOrBetterCount = feed.filter((p) =>
    ["rare", "epic", "mythic"].includes(p.card.rarity),
  ).length;

  const verifiedAt = new Date().toISOString();
  const data = {
    recentPullsCount: feed.length,
    rareOrBetterInWindow: rareOrBetterCount,
    topRecentPull: topPull
      ? {
          pullId: topPull.pullId,
          cardName: topPull.card.name,
          rarity: topPull.card.rarity,
          fmvUsdc: topPull.card.fmvUsdc,
          machineId: topPull.machineId,
          createdAt: topPull.createdAt,
        }
      : null,
    recentPulls: feed.slice(0, 8).map((p) => ({
      pullId: p.pullId,
      machineId: p.machineId,
      cardName: p.card.name,
      rarity: p.card.rarity,
      fmvUsdc: p.card.fmvUsdc,
      status: p.status,
      createdAt: p.createdAt,
    })),
    openBattlesCount: openBattles.length,
    openBattles: openBattles.map((b) => ({
      battleId: b.battleId,
      machineId: b.machineId,
      mode: b.mode,
      winRule: b.winRule,
      entryCostUsdc: b.entryCostUsdc,
      seatsFilled: b.participants.length,
      maxPlayers: b.maxPlayers,
    })),
    openTradesCount: openTrades.length,
    openTrades: openTrades.map((t) => ({
      tradeId: t.tradeId,
      proposerWallet: t.proposerWallet,
      offeredCount: t.offeredItems.length,
      requestedCount: t.requestedItems.length,
      expiresAt: t.expiresAt,
    })),
  };

  return {
    data,
    factCard: {
      id: makeFactId("pulse"),
      toolName: "get_live_market_pulse",
      title: "Live Market Pulse · Feed, Battles & Trades",
      sourceType: "DETERMINISTIC_ENGINE",
      sourceLabel: "Live SealPack Activity",
      summary: `Last ${feed.length} pulls (${rareOrBetterCount} Rare+), ${openBattles.length} open battle lobbies, and ${openTrades.length} open P2P trade offers.`,
      metrics: [
        { label: "Recent Pulls", value: `${feed.length} (${rareOrBetterCount} Rare+)` },
        {
          label: "Top Recent Hit",
          value: topPull ? `${topPull.card.name} (${fmtUsdc(topPull.card.fmvUsdc)})` : "None",
          tone: topPull ? "positive" : "muted",
        },
        { label: "Open Battles", value: String(openBattles.length) },
        { label: "Open Trades", value: String(openTrades.length) },
      ],
      verifiedAt,
    },
  };
}

export async function buildScoutSnapshot(
  store: SealPackStore,
  params: { wallet?: string; machineId?: MachineId; pullId?: string },
) {
  const machinesEv = await computeMachineEvReport(store, params.machineId);
  const vault = await getGrailVaultReport(store);

  let portfolio: ScoutToolOutput | null = null;
  if (params.wallet && /^0x[0-9a-fA-F]{40}$/.test(params.wallet.trim())) {
    try {
      portfolio = await getCollectorPortfolioReport(store, params.wallet.trim());
    } catch {
      portfolio = null;
    }
  }

  let pullVerification: ScoutToolOutput | null = null;
  if (params.pullId && params.pullId.trim()) {
    try {
      pullVerification = await verifyPullProofReport(
        store,
        params.pullId.trim(),
        params.wallet?.trim(),
      );
    } catch {
      pullVerification = null;
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    machinesEv: machinesEv.data,
    machinesFactCard: machinesEv.factCard,
    vault: vault.data,
    vaultFactCard: vault.factCard,
    portfolio: portfolio?.data ?? null,
    portfolioFactCard: portfolio?.factCard ?? null,
    pullVerification: pullVerification?.data ?? null,
    pullVerificationFactCard: pullVerification?.factCard ?? null,
  };
}
