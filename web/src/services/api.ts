export interface RarityRow {
  rarity: "common" | "uncommon" | "rare" | "epic" | "mythic";
  label: string;
  color: string;
  baseSlots: number;
  remainingSlots: number;
  baseProbabilityPct: number;
  liveProbabilityPct: number;
  minFmvUsdc: number;
  maxFmvUsdc: number;
  avgFmvUsdc: number;
}

export interface CardTemplate {
  id: string;
  machineId: "spark" | "nova" | "sovereign";
  name: string;
  set: string;
  rarity: "common" | "uncommon" | "rare" | "epic" | "mythic";
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  poolCopies: number;
}

export interface WalrusAnchor {
  mode: "live_walrus_morse" | "local_staged";
  publicationSlug: string;
  publicationId?: string;
  collection: string;
  entryName: string;
  entryId: number | null;
  revisionId: number;
  blobId?: string;
  suiTxDigest?: string;
  suiTxUrl?: string;
  walrusUrl?: string;
  contentSha256: string;
  cliVerifyCommand?: string;
  sealedAt: string;
}

export interface MachineSummary {
  config: {
    id: "spark" | "nova" | "sovereign";
    name: string;
    subtitle: string;
    theme: string;
    packPriceUsdc: number;
    buybackRate: number;
    totalSlots: number;
    accentHex: string;
    foilGradient: string;
    cards: CardTemplate[];
  };
  stats: {
    machineId: "spark" | "nova" | "sovereign";
    poolId: string;
    batchNumber: number;
    remainingCount: number;
    totalSlots: number;
    baseEvUsdc: number;
    liveEvUsdc: number;
    liveBuybackEvUsdc: number;
    odds: RarityRow[];
    chaseCards: Array<{ card: CardTemplate; remainingCopies: number }>;
  };
  walrusSeal?: WalrusAnchor;
  merkleRoot: string;
}

export interface PullRecord {
  pullId: string;
  machineId: "spark" | "nova" | "sovereign";
  poolId: string;
  batchNumber: number;
  slotIndex: number;
  card: CardTemplate;
  salt: string;
  slotCommitment: string;
  entropyDigest: string;
  payerWallet: string;
  ownerWallet: string;
  packPriceUsdc: number;
  buybackRate: number;
  buybackValueUsdc: number;
  buybackExpiresAt: string;
  status: "OWNED" | "BOUGHT_BACK";
  arcPayment: {
    payer: string;
    recipient: string;
    amountUsdc: number;
    txHash: string;
    blockNumber: number;
    blockHash: string;
    explorerUrl: string;
    sponsored: boolean;
  };
  arcBuyback?: {
    txHash: string;
    explorerUrl: string;
    amountUsdc: number;
    recipient: string;
    blockNumber: number;
  };
  walrusPoolSeal?: WalrusAnchor;
  walrusPullProof?: WalrusAnchor;
  walrusBuybackProof?: WalrusAnchor;
  createdAt: string;
  boughtBackAt?: string;
}

export interface TreasuryStatus {
  chainId: number;
  chainName: string;
  usdcAddress: string;
  explorerUrl: string;
  faucetUrl: string;
  treasuryAddress: string;
  treasuryBalanceUsdc: number;
  sponsoredDemoAvailable: boolean;
}

export interface VaultState {
  vaultId: string;
  title: string;
  subtitle: string;
  targetUsdc: number;
  fundedUsdc: number;
  progressPct: number;
  status: "SEALED" | "REVEALED";
  secretCommitment: string;
  walrusSeal?: WalrusAnchor;
  walrusReveal?: WalrusAnchor;
  contributions: Array<{
    contributionId: string;
    contributorWallet: string;
    amountUsdc: number;
    arcPayment: { txHash: string; explorerUrl: string; sponsored: boolean };
    createdAt: string;
  }>;
  winnerWallet?: string;
  winningTxHash?: string;
  createdAt: string;
  revealedAt?: string;
  prizeCard: CardTemplate | null;
  maskedPrize: { rarity: string; grade: string; estimatedFmvUsdc: number } | null;
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const api = {
  getHealth: () =>
    reqJson<{ ok: boolean; treasury: TreasuryStatus; morse: Record<string, unknown> }>("/api/health"),
  getMachines: () => reqJson<{ ok: boolean; machines: MachineSummary[] }>("/api/machines"),
  getManifest: (id: string) =>
    reqJson<{
      ok: boolean;
      manifest: {
        poolId: string;
        batchNumber: number;
        merkleRoot: string;
        createdAt: string;
        walrusSeal?: WalrusAnchor;
        slots: Array<{ slotIndex: number; opened: boolean; commitment: string; pullId?: string }>;
      };
    }>(`/api/machines/${encodeURIComponent(id)}/manifest`),
  ripPack: (body: {
    machineId: string;
    playerWallet: string;
    txHash?: string;
    quantity?: 1 | 3 | 5;
    turboAutoBuyback?: boolean;
    demoSponsored?: boolean;
  }) =>
    reqJson<{
      ok: boolean;
      pull: PullRecord;
      pulls: PullRecord[];
      bestPull: PullRecord;
      machineStats: MachineSummary["stats"];
    }>("/api/packs/rip", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  buybackPull: (pullId: string, playerWallet: string) =>
    reqJson<{ ok: boolean; pull: PullRecord }>(`/api/pulls/${encodeURIComponent(pullId)}/buyback`, {
      method: "POST",
      body: JSON.stringify({ playerWallet }),
    }),
  buybackBatch: (pullIds: string[], playerWallet: string) =>
    reqJson<{
      ok: boolean;
      pulls: PullRecord[];
      totalPayoutUsdc: number;
      arcBuyback: { txHash: string; explorerUrl: string; amountUsdc: number; recipient: string; blockNumber: number };
    }>("/api/pulls/buyback-batch", {
      method: "POST",
      body: JSON.stringify({ pullIds, playerWallet }),
    }),
  getCollection: (wallet: string) =>
    reqJson<{
      ok: boolean;
      wallet: string;
      totalOwned: number;
      totalPortfolioFmvUsdc: number;
      totalBuybackValueUsdc: number;
      items: PullRecord[];
    }>(`/api/collection/${encodeURIComponent(wallet)}`),
  getFeed: () => reqJson<{ ok: boolean; items: PullRecord[] }>("/api/feed"),
  verifyPull: (pullId: string, wallet?: string) =>
    reqJson<{
      ok: boolean;
      verified: boolean;
      pullId: string;
      commitmentMatch: boolean;
      sealedBeforePayment: boolean;
      walrusVerification: {
        verified: boolean;
        source: string;
        bytesLength: number;
        actualSha256: string | null;
        expectedSha256: string;
        sha256Match: boolean;
        cliVerifyCommand?: string;
      };
      pull: PullRecord;
      evidenceBoundary?: {
        evidenceDisclaimer: string;
        revealEvidence: {
          receiptContentSha256: string;
          walrusBlobId: string | null;
          walrusBlobSha256: string | null;
        };
        currentOwnership: {
          source: string;
          ownershipState: string;
          ownerWallet: string | null;
        };
        onChainNftOwnership: {
          mintStatus: string;
          erc721Contract: string | null;
          erc721TokenId: string | null;
        };
      };
      progressionUpdated?: boolean;
    }>(`/api/verify/${encodeURIComponent(pullId)}${wallet ? `?wallet=${encodeURIComponent(wallet)}` : ""}`),
  getBinder: (wallet: string) =>
    reqJson<{ ok: boolean } & BinderResponse>(`/api/collection/${encodeURIComponent(wallet)}/binder`),
  getCardDetail: (cardInstanceId: string) =>
    reqJson<{ ok: boolean; card: CardInstanceDetail }>(`/api/cards/${encodeURIComponent(cardInstanceId)}`),
  getProgression: (wallet: string) =>
    reqJson<{ ok: boolean } & ProgressionResponse>(`/api/progression/${encodeURIComponent(wallet)}`),
  claimMission: (missionId: string, playerWallet: string) =>
    reqJson<{
      ok: boolean;
      missionId: string;
      periodKey: string;
      xpAwarded: number;
      cosmeticUnlocked: string | null;
      progression: ProgressionResponse;
    }>(`/api/missions/${encodeURIComponent(missionId)}/claim`, {
      method: "POST",
      body: JSON.stringify({ playerWallet }),
    }),
  equipCosmetic: (cosmeticId: string, playerWallet: string) =>
    reqJson<{ ok: boolean } & ProgressionResponse>("/api/cosmetics/equip", {
      method: "POST",
      body: JSON.stringify({ cosmeticId, playerWallet }),
    }),
  getVaults: () =>
    reqJson<{ ok: boolean; activeVault: VaultState; archivedVaults: VaultState[] }>("/api/vaults"),
  contributeVault: (
    vaultId: string,
    body: { contributorWallet: string; txHash?: string; amountUsdc?: number; demoSponsored?: boolean },
  ) =>
    reqJson<{ ok: boolean; vault: VaultState }>(`/api/vaults/${encodeURIComponent(vaultId)}/contribute`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resetVault: () => reqJson<{ ok: boolean; vault: VaultState }>("/api/vaults/reset", { method: "POST" }),
  getBattles: (limit = 30) =>
    reqJson<{ ok: boolean; battles: BattleDetail[] }>(`/api/battles?limit=${encodeURIComponent(limit)}`),
  getBattleDetail: (battleId: string) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>(`/api/battles/${encodeURIComponent(battleId)}`),
  createBattle: (body: {
    machineId: "spark" | "nova" | "sovereign";
    mode: BattleMode;
    winRule?: BattleWinRule;
    packsPerPlayer?: number;
    playerWallet: string;
    txHash?: string;
    demoSponsored?: boolean;
    fillWithBot?: boolean;
  }) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>("/api/battles", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  joinBattle: (
    battleId: string,
    body: { playerWallet: string; txHash?: string; demoSponsored?: boolean },
  ) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>(`/api/battles/${encodeURIComponent(battleId)}/join`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  fillBattleBots: (battleId: string) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>(`/api/battles/${encodeURIComponent(battleId)}/fill-bots`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  getLeaderboard: (params?: { sortBy?: LeaderboardSortBy; limit?: number; wallet?: string }) => {
    const q = new URLSearchParams();
    if (params?.sortBy) q.set("sortBy", params.sortBy);
    if (params?.limit) q.set("limit", String(params.limit));
    if (params?.wallet) q.set("wallet", params.wallet);
    const qs = q.toString();
    return reqJson<{ ok: boolean } & LeaderboardResponse>(`/api/leaderboard${qs ? `?${qs}` : ""}`);
  },
};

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

export interface BinderCardSlot {
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  setName: string;
  rarity: CardTemplate["rarity"];
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  sortOrder: number;
  ownedCount: number;
  historicalCount: number;
  status: "OWNED" | "PREVIOUSLY_OWNED" | "MISSING";
  primaryInstanceId: string | null;
  latestInstanceId: string | null;
}

export interface BinderCollection {
  collectionId: string;
  name: string;
  subtitle: string;
  countsTowardSetMilestones: boolean;
  totalCards: number;
  uniqueOwned: number;
  uniqueHistorical: number;
  totalOwnedCopies: number;
  completionPct: number;
  milestoneBonus: number;
  milestonesReached: number[];
  slots: BinderCardSlot[];
}

export interface BinderResponse {
  wallet: string;
  score: CollectionScoreBreakdown;
  collections: BinderCollection[];
}

export interface CardInstanceDetail {
  cardInstanceId: string;
  legacyPullId: string;
  originType: "PACK_PULL" | "VAULT_GRAIL";
  collectionId: string;
  cardDefinitionId: string;
  machineId: string;
  poolId: string;
  batchNumber: number;
  slotIndex: number;
  serialNumber: number;
  card: CardTemplate;
  buybackRate: number;
  buybackValueUsdc: number;
  buybackExpiresAt: string;
  initialOwnerWallet: string;
  currentOwnerWallet: string | null;
  ownershipState: "OWNED" | "BUYBACK_PENDING" | "BOUGHT_BACK" | "WITHDRAW_PENDING" | "WITHDRAWN";
  mintStatus: "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";
  erc721Contract: string | null;
  erc721TokenId: string | null;
  mintTxHash: string | null;
  arcRevealTxHash: string;
  slotCommitment: string;
  entropyDigest: string;
  salt: string;
  receiptContentSha256: string;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  revealedAt: string;
  boughtBackAt: string | null;
  withdrawnAt: string | null;
  scoreContributionV1: {
    eligible: boolean;
    basePoints: number;
    maxWithDuplicateBonus: number;
    formulaVersion: "v1";
  };
  evidenceBoundaryNote: string;
  ownershipTimeline: Array<{
    eventId: string;
    cardInstanceId: string;
    eventType: string;
    fromState: string | null;
    toState: string;
    fromWallet: string | null;
    toWallet: string | null;
    payoutId: string | null;
    arcTxHash: string | null;
    metadata: Record<string, unknown>;
    createdAt: string;
  }>;
  proofs: Array<{
    proofId: string;
    proofKind: "POOL_SEAL" | "REVEAL_RECEIPT" | "BUYBACK_RECEIPT" | "BATTLE_RECEIPT";
    proofStatus: "STAGED" | "ANCHORED" | "VERIFIED" | "FAILED";
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string | null;
    walrusUrl: string | null;
    mode: string;
    entryName: string;
    collectionName: string;
    verifiedAt: string | null;
    createdAt: string;
  }>;
  legacyPull: PullRecord | null;
}

export interface MissionProgress {
  missionId: string;
  code: string;
  title: string;
  description: string;
  cadence: "DAILY" | "WEEKLY" | "MILESTONE";
  metricType: string;
  periodKey: string;
  progressValue: number;
  targetValue: number;
  completed: boolean;
  claimed: boolean;
  claimable: boolean;
  xpReward: number;
  cosmeticRewardId: string | null;
}

export interface CosmeticItem {
  cosmeticId: string;
  kind: "FRAME" | "BADGE";
  name: string;
  description: string;
  cssClass: string;
  unlockRuleType: string;
  unlockThreshold: number;
  unlockRef: string | null;
  unlocked: boolean;
  equipped: boolean;
}

export interface ProgressionResponse {
  wallet: string;
  xp: {
    level: number;
    totalXp: number;
    currentLevelMinXp: number;
    nextLevelMinXp: number;
    xpInCurrentLevel: number;
    xpNeededForNext: number;
    progressPct: number;
  };
  score: CollectionScoreBreakdown;
  missions: MissionProgress[];
  cosmetics: CosmeticItem[];
  equippedFrame: CosmeticItem | null;
  equippedBadge: CosmeticItem | null;
}

export type BattleMode = "1V1" | "3P" | "4P";
export type BattleWinRule = "HIGHEST_FMV" | "LOWEST_FMV";
export type BattleStatus = "OPEN" | "RESOLVING" | "SETTLED" | "CANCELLED";

export interface BattleParticipant {
  seatIndex: number;
  wallet: string;
  isBot: boolean;
  arcTxHash: string;
  arcBlockHash: string;
  arcBlockNumber: number;
  entryPaidUsdc: number;
  totalFmvUsdc: number;
  joinedAt: string;
}

export interface BattleRoundPull {
  roundIndex: number;
  seatIndex: number;
  cardInstanceId: string;
  cardFmvUsdc: number;
  card: CardTemplate;
  slotIndex: number;
  poolId: string;
  ownerWalletAfterSettle: string | null;
}

export interface BattleDetail {
  battleId: string;
  machineId: "spark" | "nova" | "sovereign";
  mode: BattleMode;
  winRule: BattleWinRule;
  maxPlayers: number;
  packsPerPlayer: number;
  entryCostUsdc: number;
  status: BattleStatus;
  creatorWallet: string;
  battleSeed: string | null;
  winnerSeat: number | null;
  winnerWallet: string | null;
  totalPotFmvUsdc: number;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
  settledAt: string | null;
  participants: BattleParticipant[];
  rounds: BattleRoundPull[];
}

export type LeaderboardSortBy = "score" | "xp" | "battles" | "fmv";

export interface LeaderboardEntry {
  rank: number;
  wallet: string;
  isHouseBot: boolean;
  collectionScoreV1: number;
  totalXp: number;
  level: number;
  ownedSlabs: number;
  ownedUnique: number;
  totalPortfolioFmvUsdc: number;
  battlesPlayed: number;
  battlesWon: number;
  equippedBadgeName: string | null;
  equippedFrameClass: string | null;
}

export interface LeaderboardResponse {
  sortBy: LeaderboardSortBy;
  totalCollectors: number;
  entries: LeaderboardEntry[];
  viewerEntry: LeaderboardEntry | null;
}
