import { apiUrl, getActiveNetworkId } from "../config/networkConfig";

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

export type BattleFundingMode = "REAL_USDC" | "SPONSORED_DEMO" | "UNKNOWN_LEGACY";
export type CardFundingSource = "REAL_USDC" | "SPONSORED_DEMO" | "HOUSE_BOT" | "UNKNOWN_LEGACY";

export function isCardBuybackEligible(item: {
  fundingSource?: CardFundingSource;
  isDemoSponsored?: boolean;
  buybackValueUsdc?: number;
}): boolean {
  if (Number(item.buybackValueUsdc ?? 0) <= 0) return false;
  if (item.fundingSource) {
    return item.fundingSource === "REAL_USDC" && item.isDemoSponsored !== true;
  }
  if (item.isDemoSponsored) return false;
  return true;
}

export type OwnershipState =
  | "OWNED"
  | "BUYBACK_PENDING"
  | "BOUGHT_BACK"
  | "WITHDRAW_PENDING"
  | "WITHDRAWN"
  | "TRADE_PENDING";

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
  status: OwnershipState;
  ownershipState?: OwnershipState;
  isDemoSponsored?: boolean;
  fundingSource?: CardFundingSource;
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
  vaultRouterAddress?: string | null;
  routerAvailableLiquidityUsdc?: number;
  routerLockedEscrowUsdc?: number;
  routerIsSolvent?: boolean;
}

export interface VaultState {
  vaultId: string;
  crateNumber?: number;
  title: string;
  subtitle: string;
  targetUsdc: number;
  fundedUsdc: number;
  remainingUsdc?: number;
  progressPct: number;
  status: "SEALED" | "REVEALED";
  hasSponsoredContributions?: boolean;
  hasRealContributions?: boolean;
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

function authSessionStorageKey(): string {
  return `sealpack_wallet_session_v1:${getActiveNetworkId()}`;
}

export interface AdminPromoCodeDTO {
  codeHash: string;
  promoLabel: string;
  maxUses: number;
  usedCount: number;
  remaining: number;
  note: string | null;
  createdByWallet: string;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedByWallet: string | null;
  createdAt: string;
  status: "ACTIVE" | "EXHAUSTED" | "EXPIRED" | "REVOKED";
  source: "database" | "env";
}

export interface PromoAuthSessionPayload {
  ok: boolean;
  token: string;
  wallet: string;
  authMode: "promo";
  promoLabel: string;
  promoRemaining: number;
  promoMaxUses: number;
  expiresAt: string;
}

export interface StoredAuthSession {
  wallet: string;
  token: string;
  expiresAt?: string;
  authMode?: "wallet" | "promo";
  promoLabel?: string;
  promoRemaining?: number;
  promoMaxUses?: number;
}

export function getStoredAuthSession(): StoredAuthSession | null {
  try {
    if (typeof window === "undefined") return null;
    const key = authSessionStorageKey();
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredAuthSession;
    if (!parsed?.wallet || !parsed?.token) return null;
    if (parsed.expiresAt && Date.parse(parsed.expiresAt) <= Date.now()) {
      window.localStorage.removeItem(key);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function setStoredAuthSession(session: StoredAuthSession): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(
      authSessionStorageKey(),
      JSON.stringify({
        wallet: session.wallet.toLowerCase(),
        token: session.token,
        expiresAt: session.expiresAt,
        authMode: session.authMode ?? "wallet",
        promoLabel: session.promoLabel,
        promoRemaining: session.promoRemaining,
        promoMaxUses: session.promoMaxUses,
      }),
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredAuthSession(): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.removeItem(authSessionStorageKey());
  } catch {
    // ignore
  }
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
  }
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const session = getStoredAuthSession();
  const authHeader: Record<string, string> = session?.token
    ? { Authorization: `Bearer ${session.token}` }
    : {};
  const res = await fetch(apiUrl(url), {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-SealPack-Network": getActiveNetworkId(),
      ...authHeader,
      ...(init?.headers || {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; code?: string };
  if (!res.ok) {
    if (res.status === 401) {
      clearStoredAuthSession();
    }
    throw new ApiRequestError(data.error || `Request failed (${res.status})`, res.status, data.code);
  }
  return data;
}

export const api = {
  requestAuthNonce: (wallet: string) =>
    reqJson<{ ok: boolean; nonce: string; wallet: string; message: string; expiresAt: string }>("/api/auth/nonce", {
      method: "POST",
      body: JSON.stringify({ wallet }),
    }),
  verifyAuthSignature: (wallet: string, nonce: string, signature: string) =>
    reqJson<{ ok: boolean; token: string; wallet: string; expiresAt: string }>("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ wallet, nonce, signature }),
    }),
  redeemPromoPass: (code: string) =>
    reqJson<PromoAuthSessionPayload>("/api/auth/promo", {
      method: "POST",
      body: JSON.stringify({ code }),
    }),
  logoutAuth: () => reqJson<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  getAuthMe: () =>
    reqJson<{
      ok: boolean;
      authenticated: boolean;
      wallet: string | null;
      authMode?: "wallet" | "promo" | null;
      isAdminWallet?: boolean;
      promoLabel?: string | null;
      promoRemaining?: number | null;
      promoMaxUses?: number | null;
      expiresAt?: string | null;
    }>("/api/auth/me"),
  checkAdminPromoEligibility: (wallet: string) =>
    reqJson<{ ok: boolean; isAdminWallet: boolean }>(
      `/api/admin/promo-codes/eligibility?wallet=${encodeURIComponent(wallet)}`,
    ),
  listAdminPromoCodes: () =>
    reqJson<{ ok: boolean; codes: AdminPromoCodeDTO[] }>("/api/admin/promo-codes"),
  requestAdminPromoChallenge: (body: {
    wallet: string;
    action: "CREATE_PROMO_CODE" | "REVOKE_PROMO_CODE";
    code?: string;
    maxUses?: number;
    expiresInHours?: number | null;
    targetCodeHash?: string;
  }) =>
    reqJson<{
      ok: boolean;
      action: "CREATE_PROMO_CODE" | "REVOKE_PROMO_CODE";
      summary: string;
      nonce: string;
      wallet: string;
      message: string;
      expiresAt: string;
    }>("/api/admin/promo-codes/challenge", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  createAdminPromoCode: (body: {
    code: string;
    maxUses: number;
    expiresInHours?: number | null;
    note?: string;
    wallet: string;
    nonce: string;
    signature: string;
  }) =>
    reqJson<{ ok: boolean; promoCode: AdminPromoCodeDTO }>("/api/admin/promo-codes", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  revokeAdminPromoCode: (
    codeHash: string,
    body: { wallet: string; nonce: string; signature: string },
  ) =>
    reqJson<{ ok: boolean; codeHash: string; revoked: boolean; revokedSessionsCount: number }>(
      `/api/admin/promo-codes/${encodeURIComponent(codeHash)}/revoke`,
      {
        method: "POST",
        body: JSON.stringify(body),
      },
    ),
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
  getCardDetail: (cardInstanceId: string, wallet?: string) =>
    reqJson<{ ok: boolean; card: CardInstanceDetail; viewerVerifyXpClaimed?: boolean }>(
      `/api/cards/${encodeURIComponent(cardInstanceId)}${wallet ? `?wallet=${encodeURIComponent(wallet)}` : ""}`,
    ),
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
  fetchGifts: (params?: { wallet?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.wallet) q.set("wallet", params.wallet);
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; gifts: GiftPackDTO[] }>(`/api/gifts${qs ? `?${qs}` : ""}`);
  },
  createGiftPack: (body: {
    machineId: "spark" | "nova" | "sovereign";
    quantity: 1 | 3 | 5;
    senderWallet: string;
    recipientWallet: string;
    message?: string;
    txHash?: string;
    demoSponsored?: boolean;
  }) =>
    reqJson<{ ok: boolean; gift: GiftPackDTO }>("/api/gifts", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  claimGiftPack: (giftId: string, claimerWallet: string) =>
    reqJson<{ ok: boolean; gift: GiftPackDTO }>(`/api/gifts/${encodeURIComponent(giftId)}/claim`, {
      method: "POST",
      body: JSON.stringify({ claimerWallet }),
    }),
  cancelGiftPack: (giftId: string, senderWallet: string) =>
    reqJson<{ ok: boolean; gift: GiftPackDTO }>(`/api/gifts/${encodeURIComponent(giftId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ senderWallet }),
    }),
  fetchTrades: (params?: { wallet?: string; status?: TradeStatus; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.wallet) q.set("wallet", params.wallet);
    if (params?.status) q.set("status", params.status);
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; trades: TradeOfferDTO[] }>(`/api/trades${qs ? `?${qs}` : ""}`);
  },
  createTradeOffer: (body: {
    proposerWallet: string;
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }) =>
    reqJson<{ ok: boolean; trade: TradeOfferDTO }>("/api/trades", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  acceptTradeOffer: (tradeId: string, counterpartyWallet: string) =>
    reqJson<{ ok: boolean; trade: TradeOfferDTO }>(`/api/trades/${encodeURIComponent(tradeId)}/accept`, {
      method: "POST",
      body: JSON.stringify({ counterpartyWallet }),
    }),
  cancelTradeOffer: (tradeId: string, actorWallet: string) =>
    reqJson<{ ok: boolean; trade: TradeOfferDTO }>(`/api/trades/${encodeURIComponent(tradeId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ actorWallet }),
    }),
  fetchActivityFeed: (params?: { category?: ActivityCategory; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.category) q.set("category", params.category);
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; events: ActivityEventDTO[] }>(`/api/activity${qs ? `?${qs}` : ""}`);
  },
  getSlabContract: () =>
    reqJson<{ ok: boolean; contract: SlabContractInfo }>("/api/nft/contract"),
  mintCardOnChain: (cardInstanceId: string) =>
    reqJson<{ ok: boolean; card: CardInstanceDetail }>(`/api/cards/${encodeURIComponent(cardInstanceId)}/mint`, {
      method: "POST",
      body: JSON.stringify({}),
    }),
  withdrawCardOnChain: (cardInstanceId: string, body: { ownerWallet: string; recipientWallet?: string }) =>
    reqJson<{ ok: boolean; card: CardInstanceDetail }>(`/api/cards/${encodeURIComponent(cardInstanceId)}/withdraw`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  verifyCardOnChain: (cardInstanceId: string) =>
    reqJson<{ ok: boolean; verification: OnChainVerificationResult }>(`/api/cards/${encodeURIComponent(cardInstanceId)}/onchain`),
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
  originType: "PACK_PULL" | "VAULT_GRAIL" | "GIFT_PULL";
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
  ownershipState: "OWNED" | "BUYBACK_PENDING" | "BOUGHT_BACK" | "WITHDRAW_PENDING" | "WITHDRAWN" | "TRADE_PENDING";
  isDemoSponsored?: boolean;
  fundingSource?: CardFundingSource;
  mintStatus: "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";
  erc721Contract: string | null;
  erc721TokenId: string | null;
  mintTxHash: string | null;
  vaultId: string;
  gradingCompany: string;
  gradingId: string;
  genericGrade: number;
  parallelLabel: string;
  releaseYear: number;
  nftStandard: string;
  blockchainName: string;
  chainId: number;
  tokenUri: string | null;
  mintExplorerUrl: string | null;
  tokenExplorerUrl: string | null;
  contractExplorerUrl: string | null;
  withdrawTxHash: string | null;
  withdrawExplorerUrl: string | null;
  burnTxHash: string | null;
  custodyMode: "VAULT_CUSTODY" | "EXTERNAL_WALLET" | "BURNED_RECLAIMED";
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
    proofKind: "POOL_SEAL" | "REVEAL_RECEIPT" | "BUYBACK_RECEIPT" | "BATTLE_RECEIPT" | "GIFT_RECEIPT" | "TRADE_RECEIPT";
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
  fundingMode?: BattleFundingMode;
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

export type GiftStatus = "PENDING" | "CLAIMED" | "OPENED" | "CANCELLED" | "EXPIRED" | "REFUNDED";

export interface GiftPackDTO {
  giftId: string;
  machineId: "spark" | "nova" | "sovereign";
  quantity: 1 | 3 | 5;
  totalCostUsdc: number;
  senderWallet: string;
  recipientWallet: string;
  message: string | null;
  arcTxHash: string;
  arcBlockNumber: number;
  arcExplorerUrl: string;
  sponsored: boolean;
  status: GiftStatus;
  claimedByWallet: string | null;
  expiresAt: string;
  claimedAt: string | null;
  openedAt: string | null;
  cancelledAt: string | null;
  revealedCards: Array<{
    cardInstanceId: string;
    card: CardTemplate;
    slotIndex: number;
    poolId: string;
  }>;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
}

export type TradeStatus = "OPEN" | "ACCEPTED" | "CANCELLED" | "EXPIRED";

export interface TradeItemDTO {
  cardInstanceId: string;
  side: "OFFERED" | "REQUESTED";
  isActive: boolean;
  ownershipState: CardInstanceDetail["ownershipState"];
  currentOwnerWallet: string | null;
  card: CardTemplate;
  slotIndex: number;
  poolId: string;
}

export interface TradeOfferDTO {
  tradeId: string;
  proposerWallet: string;
  counterpartyWallet: string;
  status: TradeStatus;
  note: string | null;
  expiresAt: string;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
  settledAt: string | null;
  offeredItems: TradeItemDTO[];
  requestedItems: TradeItemDTO[];
}

export type ActivityCategory = "all" | "pulls" | "battles" | "gifts" | "trades";

export interface ActivityEventDTO {
  activityId: string;
  kind: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_SETTLED" | "GIFT_SENT" | "GIFT_OPENED" | "TRADE_SETTLED";
  category: Exclude<ActivityCategory, "all">;
  actorWallet: string;
  counterpartyWallet: string | null;
  title: string;
  subtitle: string;
  amountUsdc: number | null;
  primaryCardInstanceId: string | null;
  referenceId: string;
  walrusBlobId: string | null;
  createdAt: string;
}

export interface SlabContractInfo {
  enabled: boolean;
  contractAddress: string | null;
  standard: "ERC-721";
  blockchainName: string;
  chainId: number;
  vaultCustodian: string | null;
  contractExplorerUrl: string | null;
}

export interface OnChainVerificationResult {
  verified: boolean;
  contractAddress: string;
  tokenId: string;
  onChainOwner: string | null;
  burned: boolean;
  tokenUri: string | null;
  vaultId: string | null;
  gradingId: string | null;
  walrusSealSha256: string | null;
  contractExplorerUrl: string;
  tokenExplorerUrl: string;
}
