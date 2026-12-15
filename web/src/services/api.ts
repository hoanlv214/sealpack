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

export type MachineId = string;

export interface PackVisualConfig {
  artUrl?: string | null;
  shellBg?: string;
  crimpBg?: string;
  accent?: string;
  secondary?: string;
  glow?: string;
  deep?: string;
  titleGradient?: string;
  sparkHue?: number;
  label?: string;
}

export interface CategorySummary {
  slug: string;
  label: string;
  machineCount: number;
  collectionCount: number;
}

export interface CatalogCollectionSummary {
  collectionId: string;
  name: string;
  subtitle: string;
  category: string;
  categoryLabel: string;
  description?: string;
  bannerUrl?: string | null;
  status: "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED";
  combatFaction: "spark" | "nova" | "sovereign";
  countsTowardSetMilestones: boolean;
  countsTowardCollectionScore: boolean;
  totalCards: number;
  sortOrder: number;
}

export interface CardTemplate {
  id: string;
  machineId: string;
  name: string;
  set: string;
  rarity: "common" | "uncommon" | "rare" | "epic" | "mythic";
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  imageUrl?: string | null;
  combatFaction?: "spark" | "nova" | "sovereign";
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
    id: string;
    onchainMachineId?: number;
    collectionId?: string;
    name: string;
    subtitle: string;
    theme: string;
    category?: string;
    categoryLabel?: string;
    status?: "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED";
    maxBatches?: number | null;
    packPriceUsdc: number;
    buybackRate: number;
    totalSlots: number;
    accentHex: string;
    foilGradient: string;
    packArtUrl?: string | null;
    packVisual?: PackVisualConfig;
    cards: CardTemplate[];
  };
  stats: {
    machineId: string;
    poolId: string;
    batchNumber: number;
    remainingCount: number;
    totalSlots: number;
    baseEvUsdc: number;
    liveEvUsdc: number;
    liveBuybackEvUsdc: number;
    odds: RarityRow[];
    chaseCards: Array<{ card: CardTemplate; remainingCopies: number }>;
    blindStats?: boolean;
  };
  walrusSeal?: WalrusAnchor;
  merkleRoot: string;
}

export type BattleFundingMode = "REAL_USDC" | "SPONSORED_DEMO" | "UNKNOWN_LEGACY";
export type CardFundingSource = "REAL_USDC" | "SPONSORED_DEMO" | "HOUSE_BOT" | "UNKNOWN_LEGACY" | "FREE_DAILY";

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
  | "TRADE_PENDING"
  | "FROZEN";

export interface PullRecord {
  pullId: string;
  machineId: string;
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
  mintStatus?: "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";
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

const authClearedListeners = new Set<() => void>();

export function onAuthSessionCleared(cb: () => void): () => void {
  authClearedListeners.add(cb);
  return () => {
    authClearedListeners.delete(cb);
  };
}

export function clearStoredAuthSession(): void {
  try {
    if (typeof window === "undefined") return;
    const key = authSessionStorageKey();
    const hadSession = Boolean(window.localStorage.getItem(key));
    window.localStorage.removeItem(key);
    if (hadSession) {
      for (const listener of authClearedListeners) {
        try {
          listener();
        } catch {
          // ignore subscriber errors
        }
      }
    }
  } catch {
    // ignore
  }
}

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly data?: Record<string, unknown>;
  constructor(message: string, status: number, code?: string, data?: Record<string, unknown>) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.code = code;
    this.data = data;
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
    throw new ApiRequestError(
      data.error || `Request failed (${res.status})`,
      res.status,
      data.code,
      data as unknown as Record<string, unknown>,
    );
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
    action: "CREATE_PROMO_CODE" | "CREATE_PROMO_CODES_BATCH" | "REVOKE_PROMO_CODE";
    code?: string;
    quantity?: number;
    prefix?: string;
    maxUses?: number;
    expiresInHours?: number | null;
    targetCodeHash?: string;
  }) =>
    reqJson<{
      ok: boolean;
      action: "CREATE_PROMO_CODE" | "CREATE_PROMO_CODES_BATCH" | "REVOKE_PROMO_CODE";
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
    action?: "CREATE_PROMO_CODE" | "CREATE_PROMO_CODES_BATCH";
    code?: string;
    quantity?: number;
    prefix?: string;
    maxUses: number;
    expiresInHours?: number | null;
    note?: string;
    wallet: string;
    nonce: string;
    signature: string;
  }) =>
    reqJson<{
      ok: boolean;
      promoCode: AdminPromoCodeDTO;
      count?: number;
      promoCodes?: AdminPromoCodeDTO[];
      plainCodes?: string[];
    }>("/api/admin/promo-codes", {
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
  getMachines: (category?: string) => {
    const qs = category && category !== "all" ? `?category=${encodeURIComponent(category)}` : "";
    return reqJson<{ ok: boolean; machines: MachineSummary[]; categories?: CategorySummary[] }>(
      `/api/machines${qs}`,
    );
  },
  getCollections: (category?: string) => {
    const qs = category && category !== "all" ? `?category=${encodeURIComponent(category)}` : "";
    return reqJson<{
      ok: boolean;
      collections: CatalogCollectionSummary[];
      categories: CategorySummary[];
    }>(`/api/collections${qs}`);
  },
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
    allowIdempotentRecovery?: boolean;
  }) =>
    reqJson<{
      ok: boolean;
      pull: PullRecord;
      pulls: PullRecord[];
      bestPull: PullRecord;
      machineStats: MachineSummary["stats"];
      recovered?: boolean;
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
  getCollection: (
    wallet: string,
    params?: {
      page?: number;
      pageSize?: number;
      status?: CollectionFilterStatus;
      set?: CollectionSetFilter;
      rarity?: string;
      sortBy?: CollectionSortBy;
    },
  ) => {
    const q = new URLSearchParams();
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.status && params.status !== "ALL") q.set("status", params.status);
    if (params?.set && params.set !== "all") q.set("set", params.set);
    if (params?.rarity && params.rarity !== "all") q.set("rarity", params.rarity);
    if (params?.sortBy && params.sortBy !== "newest") q.set("sortBy", params.sortBy);
    const qs = q.toString();
    return reqJson<{
      ok: boolean;
      wallet: string;
      totalOwned: number;
      totalItems?: number;
      totalPortfolioFmvUsdc: number;
      totalBuybackValueUsdc: number;
      setCounts?: CollectionSetCounts;
      statusCounts?: CollectionStatusCounts;
      items: PullRecord[];
      pagination?: PaginationMeta;
    }>(`/api/collection/${encodeURIComponent(wallet)}${qs ? `?${qs}` : ""}`);
  },
  getFeed: (params?: {
    page?: number;
    pageSize?: number;
    machineId?: string;
    walrusNetwork?: "mainnet" | "testnet" | "all";
  }) => {
    const q = new URLSearchParams();
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.machineId) q.set("machineId", params.machineId);
    if (params?.walrusNetwork) q.set("walrusNetwork", params.walrusNetwork);
    const qs = q.toString();
    return reqJson<{ ok: boolean; items: PullRecord[]; pagination?: PaginationMeta }>(
      `/api/feed${qs ? `?${qs}` : ""}`,
    );
  },
  verifyPull: (pullId: string, wallet?: string) =>
    reqJson<{
      ok: boolean;
      verified: boolean;
      offchainPromo?: boolean;
      pullId: string;
      commitmentMatch: boolean;
      sealedBeforePayment: boolean;
      walrusVerification: {
        verified: boolean;
        source: string;
        walrusNetwork?: "mainnet" | "testnet";
        publicationId?: string | null;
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
  getVaults: (params?: { archivedPage?: number; archivedPageSize?: number }) => {
    const q = new URLSearchParams();
    if (params?.archivedPage) q.set("archivedPage", String(params.archivedPage));
    if (params?.archivedPageSize) q.set("archivedPageSize", String(params.archivedPageSize));
    const qs = q.toString();
    return reqJson<{
      ok: boolean;
      activeVault: VaultState;
      archivedVaults: VaultState[];
      archivedPagination?: PaginationMeta;
    }>(`/api/vaults${qs ? `?${qs}` : ""}`);
  },
  contributeVault: (
    vaultId: string,
    body: { contributorWallet: string; txHash?: string; amountUsdc?: number; demoSponsored?: boolean },
  ) =>
    reqJson<{ ok: boolean; vault: VaultState }>(`/api/vaults/${encodeURIComponent(vaultId)}/contribute`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  resetVault: () => reqJson<{ ok: boolean; vault: VaultState }>("/api/vaults/reset", { method: "POST" }),
  getBattles: (params?: number | { page?: number; pageSize?: number; status?: "ALL" | "OPEN" | "SETTLED" }) => {
    const opts = typeof params === "number" ? { pageSize: params } : params || {};
    const q = new URLSearchParams();
    if (opts.page) q.set("page", String(opts.page));
    if (opts.pageSize) q.set("pageSize", String(opts.pageSize));
    if (opts.status && opts.status !== "ALL") q.set("status", opts.status);
    const qs = q.toString();
    return reqJson<{
      ok: boolean;
      battles: BattleDetail[];
      counts?: BattleCounts;
      pagination?: PaginationMeta;
    }>(`/api/battles${qs ? `?${qs}` : ""}`);
  },
  getBattleDetail: (battleId: string) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>(`/api/battles/${encodeURIComponent(battleId)}`),
  createBattle: (body: {
    machineId: string;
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
  cancelBattle: (battleId: string, actorWallet?: string) =>
    reqJson<{ ok: boolean; battle: BattleDetail }>(`/api/battles/${encodeURIComponent(battleId)}/cancel`, {
      method: "POST",
      body: JSON.stringify(actorWallet ? { actorWallet } : {}),
    }),
  getLeaderboard: (params?: {
    sortBy?: LeaderboardSortBy;
    page?: number;
    pageSize?: number;
    limit?: number;
    wallet?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.sortBy) q.set("sortBy", params.sortBy);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    if (params?.wallet) q.set("wallet", params.wallet);
    const qs = q.toString();
    return reqJson<{ ok: boolean } & LeaderboardResponse>(`/api/leaderboard${qs ? `?${qs}` : ""}`);
  },
  fetchGifts: (params?: { wallet?: string; status?: GiftStatus; page?: number; pageSize?: number; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.wallet) q.set("wallet", params.wallet);
    if (params?.status) q.set("status", params.status);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; gifts: GiftPackDTO[]; pagination?: PaginationMeta }>(
      `/api/gifts${qs ? `?${qs}` : ""}`,
    );
  },
  createGiftPack: (body: {
    machineId: string;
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
  fetchTrades: (params?: { wallet?: string; status?: TradeStatus; page?: number; pageSize?: number; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.wallet) q.set("wallet", params.wallet);
    if (params?.status) q.set("status", params.status);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; trades: TradeOfferDTO[]; pagination?: PaginationMeta }>(
      `/api/trades${qs ? `?${qs}` : ""}`,
    );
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
  fetchActivityFeed: (params?: { category?: ActivityCategory; page?: number; pageSize?: number; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.category) q.set("category", params.category);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{ ok: boolean; events: ActivityEventDTO[]; pagination?: PaginationMeta }>(
      `/api/activity${qs ? `?${qs}` : ""}`,
    );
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
  getDailyStatus: (wallet: string) =>
    reqJson<{ ok: boolean; daily: DailyStatusDTO }>(`/api/daily/status?wallet=${encodeURIComponent(wallet)}`),
  claimDailyPack: (wallet: string, idempotencyKey?: string) =>
    reqJson<{ ok: boolean; claim: DailyClaimResultDTO }>("/api/daily/claim", {
      method: "POST",
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
      body: JSON.stringify({ wallet }),
    }),
  getMyShowcase: (wallet: string) =>
    reqJson<{ ok: boolean; settings: ShowcaseSettingsDTO }>(`/api/showcase/me?wallet=${encodeURIComponent(wallet)}`),
  updateMyShowcase: (body: {
    wallet: string;
    isPublic: boolean;
    displayName: string;
    bio: string;
    featuredCardIds: string[];
  }) =>
    reqJson<{ ok: boolean; settings: ShowcaseSettingsDTO }>("/api/showcase/me", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  getPublicShowcase: (wallet: string) =>
    reqJson<{ ok: boolean; showcase: PublicShowcaseDTO }>(`/api/showcase/${encodeURIComponent(wallet)}`),
  getMyDuelDeck: (wallet: string) =>
    reqJson<{ ok: boolean; deck: DuelDeckDTO | null }>(`/api/duels/deck?wallet=${encodeURIComponent(wallet)}`),
  saveDuelDeck: (body: { wallet: string; deckName?: string; cardInstanceIds: string[] }) =>
    reqJson<{ ok: boolean; deck: DuelDeckDTO }>("/api/duels/deck", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  setDefenseConsent: (body: { wallet: string; enabled: boolean }) =>
    reqJson<{ ok: boolean; deck: DuelDeckDTO }>("/api/duels/defense-consent", {
      method: "PUT",
      body: JSON.stringify(body),
    }),
  listDuelOpponents: (params: { wallet: string; seasonId?: string }) => {
    const q = new URLSearchParams();
    q.set("wallet", params.wallet);
    if (params.seasonId) q.set("seasonId", params.seasonId);
    return reqJson<{ ok: boolean; opponents: DuelOpponentOfferDTO[] }>(`/api/duels/opponents?${q.toString()}`);
  },
  playDeckDuel: (
    body: {
      wallet: string;
      mode: "RANKED" | "PRACTICE";
      matchOfferToken?: string;
      defenderWallet?: string;
      usesLoaner?: boolean;
      seasonId?: string;
    },
    idempotencyKey: string,
  ) =>
    reqJson<{ ok: boolean } & PlayDeckDuelResultDTO>("/api/duels/play", {
      method: "POST",
      headers: idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
      body: JSON.stringify(body),
    }),
  getDuelDetail: (duelId: string) =>
    reqJson<{ ok: boolean; duel: DuelRecordDTO }>(`/api/duels/${encodeURIComponent(duelId)}`),
  listDuels: (params?: { wallet?: string; mode?: "ALL" | "RANKED" | "PRACTICE"; page?: number; pageSize?: number; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.wallet) q.set("wallet", params.wallet);
    if (params?.mode && params.mode !== "ALL") q.set("mode", params.mode);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    const qs = q.toString();
    return reqJson<{
      ok: boolean;
      duels: DuelRecordDTO[];
      pagination?: PaginationMeta;
      dailySummary?: DuelDailySummary;
    }>(`/api/duels${qs ? `?${qs}` : ""}`);
  },
  verifyDuelById: (duelId: string) =>
    reqJson<{ ok: boolean; duelId: string; verification: ReplayVerificationResult }>(
      `/api/duels/${encodeURIComponent(duelId)}/verify`,
    ),
  getDuelStandings: (params?: { seasonId?: string; page?: number; pageSize?: number; limit?: number; wallet?: string }) => {
    const q = new URLSearchParams();
    if (params?.seasonId) q.set("seasonId", params.seasonId);
    if (params?.page) q.set("page", String(params.page));
    if (params?.pageSize) q.set("pageSize", String(params.pageSize));
    if (params?.limit) q.set("limit", String(params.limit));
    if (params?.wallet) q.set("wallet", params.wallet);
    const qs = q.toString();
    return reqJson<{
      ok: boolean;
      seasonId: string;
      standings: DuelStandingDTO[];
      viewerStanding?: DuelStandingDTO | null;
      pagination?: PaginationMeta;
      cached?: boolean;
    }>(`/api/duels/standings${qs ? `?${qs}` : ""}`);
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
  imageUrl?: string | null;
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
  originType: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL" | "DAILY_FREE";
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
  ownershipState: OwnershipState;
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
  machineId: string;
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

export type LeaderboardSortBy = "score" | "xp" | "battles" | "duels" | "fmv";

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
  duelRating: number;
  duelsPlayed: number;
  duelsWon: number;
  duelTier: DuelTier;
  equippedBadgeName: string | null;
  equippedFrameClass: string | null;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export type CollectionFilterStatus = "ALL" | "OWNED" | "BOUGHT_BACK";
export type CollectionSetFilter = string;
export type CollectionSortBy = "newest" | "fmv-desc" | "fmv-asc";

export interface CollectionSetCounts {
  all: number;
  spark: number;
  nova: number;
  sovereign: number;
  daily_capsule: number;
  [collectionId: string]: number;
}

export interface CollectionStatusCounts {
  all: number;
  owned: number;
  boughtBack: number;
}

export interface BattleCounts {
  all: number;
  open: number;
  settled: number;
}

export interface DuelDailySummary {
  playDayUtc: string;
  rankedSettledToday: number;
  dailyXpDuelsRemaining: number;
  dailyRatingDuelsRemaining: number;
}

export interface LeaderboardResponse {
  sortBy: LeaderboardSortBy;
  totalCollectors: number;
  entries: LeaderboardEntry[];
  viewerEntry: LeaderboardEntry | null;
  viewerPage?: number | null;
  pagination?: PaginationMeta;
}

export type GiftStatus = "PENDING" | "CLAIMED" | "OPENED" | "CANCELLED" | "EXPIRED" | "REFUNDED";

export interface GiftPackDTO {
  giftId: string;
  machineId: string;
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

export type ActivityCategory = "all" | "pulls" | "battles" | "duels" | "gifts" | "trades";

export interface ActivityEventDTO {
  activityId: string;
  kind:
    | "PACK_PULL"
    | "VAULT_GRAIL"
    | "BATTLE_SETTLED"
    | "GIFT_SENT"
    | "GIFT_OPENED"
    | "TRADE_SETTLED"
    | "DUEL_SETTLED";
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

export interface DailyStatusDTO {
  wallet: string;
  todayUtc: string;
  nextResetUtcIso: string;
  claimedToday: boolean;
  currentStreak: number;
  longestStreak: number;
  totalClaims: number;
  nextStreakMilestone: { days: number; rewardLabel: string } | null;
  todayClaim: {
    claimId: string;
    cardInstanceId: string;
    streakDay: number;
    xpAwarded: number;
    claimedAt: string;
    card: CardTemplate;
  } | null;
}

export interface DailyClaimResultDTO {
  claimId: string;
  claimDayUtc: string;
  streakDay: number;
  longestStreak: number;
  totalClaims: number;
  xpAwarded: number;
  idempotentReplay?: boolean;
  pull: PullRecord;
  status: DailyStatusDTO;
}

export interface ShowcaseSettingsDTO {
  wallet: string;
  isPublic: boolean;
  displayName: string;
  bio: string;
  featuredCardIds: string[];
  updatedAt: string | null;
}

export interface PublicShowcaseCardDTO {
  cardInstanceId: string;
  collectionId: string;
  card: CardTemplate;
  serialNumber: number;
  fundingSource: CardFundingSource;
  revealedAt: string;
  walrusBlobId: string | null;
}

export interface PublicShowcaseDuelSummaryDTO {
  duelId: string;
  mode: "RANKED_PVP" | "RANKED_BOT";
  outcome: "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
  role: "CHALLENGER" | "DEFENDER";
  opponentWallet: string;
  opponentIsBot: boolean;
  ratingDelta: number;
  challengerLaneWins: number;
  defenderLaneWins: number;
  createdAt: string;
}

export interface PublicShowcaseDuelProfileDTO {
  seasonId: string;
  rating: number;
  peakRating: number;
  tier: DuelTier;
  wins: number;
  losses: number;
  draws: number;
  defensesWon: number;
  winStreak: number;
  bestWinStreak: number;
  recentDuels: PublicShowcaseDuelSummaryDTO[];
}

export interface PublicShowcaseDTO {
  wallet: string;
  displayName: string;
  bio: string;
  isPublic: boolean;
  isOwnerPreview: boolean;
  updatedAt: string | null;
  stats: {
    level: number;
    totalXp: number;
    collectionScoreV1: number;
    ownedSlabsCount: number;
    uniqueCardsOwned: number;
    binderCompletionPct: number;
    completedBindersCount: number;
    currentStreak: number;
    longestStreak: number;
  };
  equippedFrame: CosmeticItem | null;
  equippedBadge: CosmeticItem | null;
  featuredCards: PublicShowcaseCardDTO[];
  duelProfile?: PublicShowcaseDuelProfileDTO | null;
}

export type CombatFaction = "spark" | "nova" | "sovereign";
export type DuelMode = "RANKED_PVP" | "RANKED_BOT" | "PRACTICE";
export type DuelOutcome = "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
export type DuelTieBreaker = "LANE_WINS" | "TOTAL_POWER" | "HIGHEST_LANE" | "EXACT_DRAW";
export type DuelTier = "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
export type LaneRole = "VANGUARD" | "TACTICIAN" | "ANCHOR";
export type DeckSynergyKind = "TRI_FACTION" | "MONO_FACTION" | "MIXED";

export interface DuelDeckSlotDTO {
  slotIndex: 0 | 1 | 2;
  cardInstanceId: string;
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  combatFaction: CombatFaction;
  rarity: CardTemplate["rarity"];
  stars: number;
  grade: string;
  basePower: number;
  gradeBonus: number;
  binderMasteryBonus: number;
  fundingSource: CardFundingSource;
  ownershipState: OwnershipState;
  mintStatus: "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";
  eligible: boolean;
  invalidReason: string | null;
}

export interface DuelDeckDTO {
  wallet: string;
  deckName: string;
  deckHash: string;
  isDefenseEligible: boolean;
  isDeckValid: boolean;
  validationErrors: string[];
  totalStars: number;
  synergyKind: DeckSynergyKind | null;
  synergyBonusPerLane: number;
  slots: DuelDeckSlotDTO[];
  updatedAt: string;
}

export interface DuelStandingDTO {
  seasonId: string;
  wallet: string;
  rank?: number;
  rating: number;
  peakRating: number;
  tier: DuelTier;
  wins: number;
  losses: number;
  draws: number;
  defensesWon: number;
  winStreak: number;
  bestWinStreak: number;
  lastDuelAt: string | null;
}

export interface DuelOpponentOfferDTO {
  offerId: string;
  seasonId: string;
  mode: "RANKED_PVP" | "RANKED_BOT";
  defenderWallet: string;
  defenderDisplayLabel: string;
  defenderIsBot: boolean;
  defenderRating: number;
  defenderTier: DuelTier;
  partialIntel: {
    factionCounts: Record<CombatFaction, number>;
    totalStars: number;
    revealedVanguard: {
      cardDefinitionId: string;
      name: string;
      combatFaction: CombatFaction;
      rarity: CardTemplate["rarity"];
      stars: number;
      grade: string;
    };
  };
  matchOfferToken: string;
  expiresAt: string;
}

export interface DuelDeckCardSnapshot {
  cardInstanceId: string;
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  combatFaction: CombatFaction;
  rarity: CardTemplate["rarity"];
  stars: number;
  grade: string;
  basePower: number;
  gradeBonus: number;
  binderMasteryBonus: number;
  fundingSource: string;
  isLoaner: boolean;
}

export interface DuelSideSnapshot {
  wallet: string;
  isBot: boolean;
  cards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
}

export interface DuelInputSnapshot {
  rulesVersion: string;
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

export interface DuelRecordDTO {
  duelId: string;
  seasonId: string;
  mode: DuelMode;
  rulesVersion: string;
  playDayUtc: string;
  challengerWallet: string;
  defenderWallet: string;
  defenderIsBot: boolean;
  usesLoaner: boolean;
  challengerDeckHash: string;
  defenderDeckHash: string;
  offerId: string | null;
  outcome: DuelOutcome;
  tieBreakerUsed: DuelTieBreaker;
  challengerLaneWins: number;
  defenderLaneWins: number;
  challengerTotalPower: number;
  defenderTotalPower: number;
  ratingBefore: number;
  ratingAfter: number;
  rawRatingDelta: number;
  ratingDelta: number;
  ratingApplied: boolean;
  ratingCapped: boolean;
  ratingCapReason: string | null;
  xpAwarded: number;
  inputSnapshot: DuelInputSnapshot;
  combatLog: DuelCombatLog;
  resultSha256: string;
  createdAt: string;
}

export interface PlayDeckDuelResultDTO {
  duel: DuelRecordDTO;
  idempotentReplay: boolean;
  standing: DuelStandingDTO;
  dailyXpDuelsRemaining: number;
  dailyRatingDuelsRemaining: number;
  deckAdvisorHint: string;
}

export interface ReplayVerificationResult {
  consistent: boolean;
  reason: string | null;
  verificationLabel: string;
  disclaimer: string;
  rulesVersion: string;
  canonicalVersion: string;
  hashAlgorithm: string;
  storedSha256: string;
  recomputedSha256: string | null;
}
