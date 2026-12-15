import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { AppFooter } from "./components/AppFooter";
import { AppHeader } from "./components/AppHeader";
import { AppSidebar } from "./components/AppSidebar";
import type { LegalDocId } from "./config/legalContent";
import {
  INITIAL_SUBTABS_BY_MODULE,
  type ModuleId,
  type SubTabId,
} from "./config/navigation";
import { BattlesView } from "./components/BattlesView";
import { CardDetailModal } from "./components/CardDetailModal";
import { CardItemPage } from "./components/CardItemPage";
import { CollectionView } from "./components/CollectionView";
import { CollectorShowcasePage } from "./components/CollectorShowcasePage";
import { DailyCapsuleBanner } from "./components/DailyCapsuleBanner";
import { DeckDuelReplayModal } from "./components/DeckDuelReplayModal";
import { DeckDuelView } from "./components/DeckDuelView";
import { GachaReelMachine, type ReelPhase } from "./components/GachaReelMachine";
import { GrailVaultView } from "./components/GrailVaultView";
import { LeaderboardView } from "./components/LeaderboardView";
import { LegalDocumentPage } from "./components/LegalDocumentPage";
import { LiveFeedView } from "./components/LiveFeedView";
import { PackScoutDrawer, type ScoutAutoSubmitRequest } from "./components/PackScoutDrawer";
import { PackControlSidebar, PackStrip } from "./components/PackShelf";
import { PackConnectModal } from "./components/PackConnectModal";
import { PromoPassModal } from "./components/PromoPassModal";
import { ProofModal } from "./components/ProofModal";
import { PacksHomeSkeleton } from "./components/SkeletonScreens";
import { SocialHubView } from "./components/SocialHubView";
import { WhatsInsideSection } from "./components/WhatsInsideSection";
import { useNetwork } from "./context/NetworkContext";
import { useSealPackWallet } from "./hooks/useSealPackWallet";
import {
  api,
  ApiRequestError,
  type ActivityCategory,
  type ActivityEventDTO,
  type BattleCounts,
  type BattleDetail,
  type BattleMode,
  type BattleWinRule,
  type CategorySummary,
  type DuelRecordDTO,
  type GiftPackDTO,
  type GiftStatus,
  type MachineSummary,
  type PaginationMeta,
  type PullRecord,
  type TradeOfferDTO,
  type TradeStatus,
  type TreasuryStatus,
  type VaultState,
} from "./services/api";
import { soundEngine } from "./services/sound";
import { shortAddr } from "./services/wallet";
import { friendlyError } from "./utils/errors";


function resolveLegalDocFromLocation(): LegalDocId | null {
  if (typeof window === "undefined") return null;
  const pathname = window.location.pathname.replace(/\/+$/, "").toLowerCase();
  if (pathname === "/terms") return "terms";
  if (pathname === "/privacy") return "privacy";
  const hash = window.location.hash.replace(/\/+$/, "").toLowerCase();
  if (hash === "#/terms") return "terms";
  if (hash === "#/privacy") return "privacy";
  return null;
}

interface PendingRipTxRecord {
  txHash: string;
  machineId: string;
  quantity: 1 | 3 | 5;
  wallet: string;
  turboAutoBuyback: boolean;
  createdAt: number;
}

const PENDING_RIP_TTL_MS = 24 * 60 * 60 * 1000;

function pendingRipStorageKey(networkId: string, wallet: string): string {
  return `sealpack_pending_rip_tx:${networkId}:${wallet.trim().toLowerCase()}`;
}

function readPendingRipTx(networkId: string, wallet: string): PendingRipTxRecord | null {
  if (typeof window === "undefined" || !wallet) return null;
  try {
    const raw = window.localStorage.getItem(pendingRipStorageKey(networkId, wallet));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRipTxRecord>;
    if (
      !parsed ||
      typeof parsed.txHash !== "string" ||
      !parsed.txHash ||
      typeof parsed.machineId !== "string" ||
      typeof parsed.createdAt !== "number"
    ) {
      window.localStorage.removeItem(pendingRipStorageKey(networkId, wallet));
      return null;
    }
    if (Date.now() - parsed.createdAt > PENDING_RIP_TTL_MS) {
      window.localStorage.removeItem(pendingRipStorageKey(networkId, wallet));
      return null;
    }
    const qty = parsed.quantity === 3 || parsed.quantity === 5 ? parsed.quantity : 1;
    return {
      txHash: parsed.txHash,
      machineId: String(parsed.machineId || "spark").trim() || "spark",
      quantity: qty,
      wallet: String(parsed.wallet || wallet),
      turboAutoBuyback: Boolean(parsed.turboAutoBuyback),
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

function writePendingRipTx(networkId: string, record: PendingRipTxRecord): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      pendingRipStorageKey(networkId, record.wallet),
      JSON.stringify(record),
    );
  } catch {
    // ignore storage quota errors
  }
}

function clearPendingRipTx(networkId: string, wallet: string): void {
  if (typeof window === "undefined" || !wallet) return;
  try {
    window.localStorage.removeItem(pendingRipStorageKey(networkId, wallet));
  } catch {
    // ignore storage errors
  }
}

function isTerminalRipClientError(err: unknown): boolean {
  if (!(err instanceof ApiRequestError)) return false;
  if (err.status === 401 || err.status === 429 || err.status >= 500) return false;
  return err.status >= 400 && err.status < 500 && /already redeemed|not confirmed|mismatch|invalid|replay rejected/i.test(err.message);
}

export function App() {
  const { activeNetwork, networkConfig, isMainnet, refreshRuntimeConfig } = useNetwork();
  const [activeModule, setActiveModule] = useState<ModuleId>("gacha");
  const [subTabsByModule, setSubTabsByModule] = useState<Record<ModuleId, SubTabId>>(
    () => ({ ...INITIAL_SUBTABS_BY_MODULE }),
  );
  const activeSubTab = subTabsByModule[activeModule];

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  }, [activeModule, activeSubTab]);
  const [machines, setMachines] = useState<MachineSummary[]>([]);
  const [categories, setCategories] = useState<CategorySummary[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [initialLoading, setInitialLoading] = useState(true);
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [selectedMachineId, setSelectedMachineId] = useState<string>("spark");
  const [treasury, setTreasury] = useState<TreasuryStatus | null>(null);
  const [vault, setVault] = useState<VaultState | null>(null);
  const [archivedVaults, setArchivedVaults] = useState<VaultState[]>([]);
  const [archivedVaultsPage, setArchivedVaultsPage] = useState(1);
  const archivedVaultsPageRef = useRef(archivedVaultsPage);
  archivedVaultsPageRef.current = archivedVaultsPage;
  const [archivedVaultsPagination, setArchivedVaultsPagination] = useState<PaginationMeta | null>(null);
  const [archivedVaultsLoading, setArchivedVaultsLoading] = useState(false);
  const vaultsReqIdRef = useRef(0);

  const [feed, setFeed] = useState<PullRecord[]>([]);
  const [feedPage, setFeedPage] = useState(1);
  const feedPageRef = useRef(feedPage);
  feedPageRef.current = feedPage;
  const [feedWalrusNetwork, setFeedWalrusNetwork] = useState<"mainnet" | "testnet">(
    () => (networkConfig.walrus.network === "testnet" ? "testnet" : "mainnet"),
  );
  const feedWalrusNetworkRef = useRef(feedWalrusNetwork);
  feedWalrusNetworkRef.current = feedWalrusNetwork;
  const [feedPagination, setFeedPagination] = useState<PaginationMeta | null>(null);
  const [feedLoading, setFeedLoading] = useState(false);
  const feedReqIdRef = useRef(0);

  const [battles, setBattles] = useState<BattleDetail[]>([]);
  const [battlesPage, setBattlesPage] = useState(1);
  const battlesPageRef = useRef(battlesPage);
  battlesPageRef.current = battlesPage;
  const [battlesStatus, setBattlesStatus] = useState<"ALL" | "OPEN" | "SETTLED">("ALL");
  const battlesStatusRef = useRef(battlesStatus);
  battlesStatusRef.current = battlesStatus;
  const [battlesCounts, setBattlesCounts] = useState<BattleCounts | null>(null);
  const [battlesPagination, setBattlesPagination] = useState<PaginationMeta | null>(null);
  const [battlesLoading, setBattlesLoading] = useState(false);
  const battlesReqIdRef = useRef(0);

  const [gifts, setGifts] = useState<GiftPackDTO[]>([]);
  const [giftsPage, setGiftsPage] = useState(1);
  const giftsPageRef = useRef(giftsPage);
  giftsPageRef.current = giftsPage;
  const [giftsStatus, setGiftsStatus] = useState<"ALL" | GiftStatus>("ALL");
  const giftsStatusRef = useRef(giftsStatus);
  giftsStatusRef.current = giftsStatus;
  const [giftsPagination, setGiftsPagination] = useState<PaginationMeta | null>(null);
  const [giftsLoading, setGiftsLoading] = useState(false);
  const giftsReqIdRef = useRef(0);

  const [trades, setTrades] = useState<TradeOfferDTO[]>([]);
  const [tradesPage, setTradesPage] = useState(1);
  const tradesPageRef = useRef(tradesPage);
  tradesPageRef.current = tradesPage;
  const [tradesStatus, setTradesStatus] = useState<"ALL" | TradeStatus>("ALL");
  const tradesStatusRef = useRef(tradesStatus);
  tradesStatusRef.current = tradesStatus;
  const [tradesPagination, setTradesPagination] = useState<PaginationMeta | null>(null);
  const [tradesLoading, setTradesLoading] = useState(false);
  const tradesReqIdRef = useRef(0);

  const [activityEvents, setActivityEvents] = useState<ActivityEventDTO[]>([]);
  const [activityCategory, setActivityCategory] = useState<ActivityCategory>("all");
  const activityCategoryRef = useRef<ActivityCategory>(activityCategory);
  activityCategoryRef.current = activityCategory;
  const [activityPage, setActivityPage] = useState(1);
  const activityPageRef = useRef(activityPage);
  activityPageRef.current = activityPage;
  const [activityPageSize, setActivityPageSize] = useState(20);
  const activityPageSizeRef = useRef(activityPageSize);
  activityPageSizeRef.current = activityPageSize;
  const [activityPagination, setActivityPagination] = useState<PaginationMeta | null>(null);
  const activityReqIdRef = useRef(0);

  const [collectionTick, setCollectionTick] = useState(0);
  const [battleCardId, setBattleCardId] = useState<string | null>(null);
  const [itemPageId, setItemPageId] = useState<string | null>(() => {
    const m = window.location.hash.match(/^#\/items\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  });
  const [showcaseWallet, setShowcaseWallet] = useState<string | null>(() => {
    const m = window.location.hash.match(/^#\/collector\/([^/?#]+)/);
    return m ? decodeURIComponent(m[1]) : null;
  });
  const [legalDoc, setLegalDoc] = useState<LegalDocId | null>(() => resolveLegalDocFromLocation());
  const [leaderboardTick, setLeaderboardTick] = useState(0);
  const [inspectedDuel, setInspectedDuel] = useState<DuelRecordDTO | null>(null);

  useEffect(() => {
    const syncRoute = () => {
      const mItem = window.location.hash.match(/^#\/items\/([^/?#]+)/);
      setItemPageId(mItem ? decodeURIComponent(mItem[1]) : null);
      const mCol = window.location.hash.match(/^#\/collector\/([^/?#]+)/);
      setShowcaseWallet(mCol ? decodeURIComponent(mCol[1]) : null);
      setLegalDoc(resolveLegalDocFromLocation());
    };
    window.addEventListener("hashchange", syncRoute);
    window.addEventListener("popstate", syncRoute);
    return () => {
      window.removeEventListener("hashchange", syncRoute);
      window.removeEventListener("popstate", syncRoute);
    };
  }, []);

  useEffect(() => {
    if (legalDoc === "terms") {
      document.title = "Terms of Use — SealPack";
    } else if (legalDoc === "privacy") {
      document.title = "Privacy Policy — SealPack";
    } else {
      document.title = "SealPack — Provably Fair Sealed Gacha on Arc & Walrus";
    }
    if (legalDoc) {
      window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    }
  }, [legalDoc]);

  const openLegalPage = useCallback((doc: LegalDocId) => {
    setBattleCardId(null);
    setInspectedDuel(null);
    setItemPageId(null);
    setShowcaseWallet(null);
    const targetPath = doc === "terms" ? "/terms" : "/privacy";
    window.history.pushState(null, "", `${targetPath}${window.location.search}`);
    setLegalDoc(doc);
  }, []);

  const openFullItemPage = useCallback((id: string) => {
    setBattleCardId(null);
    setShowcaseWallet(null);
    setLegalDoc(null);
    const basePath =
      window.location.pathname.replace(/\/+$/, "").toLowerCase() === "/terms" ||
      window.location.pathname.replace(/\/+$/, "").toLowerCase() === "/privacy"
        ? "/"
        : window.location.pathname;
    window.history.pushState(
      null,
      "",
      `${basePath}${window.location.search}#/items/${encodeURIComponent(id)}`,
    );
    setItemPageId(id);
  }, []);

  const closeFullItemPage = useCallback(() => {
    const path = window.location.pathname.replace(/\/+$/, "").toLowerCase();
    const isLegalPath = path === "/terms" || path === "/privacy";
    const isSpecialHash =
      window.location.hash.startsWith("#/items/") ||
      window.location.hash.startsWith("#/collector/") ||
      window.location.hash.toLowerCase() === "#/terms" ||
      window.location.hash.toLowerCase() === "#/privacy";

    if (isLegalPath || isSpecialHash) {
      window.history.pushState(null, "", `/${window.location.search}`);
    }
    setItemPageId(null);
    setShowcaseWallet(null);
    setLegalDoc(null);
  }, []);

  const openPublicShowcase = useCallback((wallet: string) => {
    setBattleCardId(null);
    setItemPageId(null);
    setLegalDoc(null);
    const clean = wallet.trim().toLowerCase();
    const basePath =
      window.location.pathname.replace(/\/+$/, "").toLowerCase() === "/terms" ||
      window.location.pathname.replace(/\/+$/, "").toLowerCase() === "/privacy"
        ? "/"
        : window.location.pathname;
    window.history.pushState(
      null,
      "",
      `${basePath}${window.location.search}#/collector/${encodeURIComponent(clean)}`,
    );
    setShowcaseWallet(clean);
  }, []);

  const {
    address: walletAddress,
    isConnected,
    isRealWalletConnected,
    isAdminWallet,
    isPromoSession,
    promoSession,
    isWrongNetwork,
    usdcBalance: walletBalance,
    refetchBalance,
    openConnectModal,
    openAccountModal,
    switchToArc,
    disconnectWallet,
    activatePromoPass,
    refreshPromoStatus,
    refreshAdminEligibility,
    exitPromoPass,
    ensureWalletSession,
    signAdminMessage,
    openPackViaRouter,
    contributeVaultViaRouter,
    createBattleViaRouter,
    joinBattleViaRouter,
    createGiftPackViaRouter,
  } = useSealPackWallet();

  const [collection, setCollection] = useState<{
    totalOwned: number;
    totalPortfolioFmvUsdc: number;
    totalBuybackValueUsdc: number;
    items: PullRecord[];
  }>({ totalOwned: 0, totalPortfolioFmvUsdc: 0, totalBuybackValueUsdc: 0, items: [] });

  const [packQuantity, setPackQuantity] = useState<1 | 3 | 5>(1);
  const [turboMode, setTurboMode] = useState(false);
  const [reelPhase, setReelPhase] = useState<ReelPhase>("idle");
  const [landedPulls, setLandedPulls] = useState<PullRecord[]>([]);
  const [ripError, setRipError] = useState("");
  const [proofPullId, setProofPullId] = useState<string | null>(null);
  const [packModalOpen, setPackModalOpen] = useState(false);
  const [promoModalOpen, setPromoModalOpen] = useState(false);
  const [scoutOpen, setScoutOpen] = useState(false);
  const [scoutFocusPullId, setScoutFocusPullId] = useState<string | undefined>(undefined);
  const [scoutTrigger, setScoutTrigger] = useState<ScoutAutoSubmitRequest | null>(null);
  const scoutTriggerSeqRef = useRef(0);

  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    try {
      const saved = window.localStorage.getItem("sealpack.sidebar.collapsed");
      if (saved === "true") return true;
      if (saved === "false") return false;
      return window.innerWidth < 1280;
    } catch {
      return false;
    }
  });
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  useEffect(() => {
    try {
      window.localStorage.setItem("sealpack.sidebar.collapsed", String(sidebarCollapsed));
    } catch {
      // ignore storage errors
    }
  }, [sidebarCollapsed]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "\\") {
        const target = e.target as HTMLElement | null;
        if (
          target &&
          (target.tagName === "INPUT" ||
            target.tagName === "TEXTAREA" ||
            target.isContentEditable)
        ) {
          return;
        }
        e.preventDefault();
        setSidebarCollapsed((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const openScoutWithPrompt = useCallback((prompt: string, pullId?: string) => {
    setScoutFocusPullId(pullId);
    setScoutTrigger({
      id: ++scoutTriggerSeqRef.current,
      prompt,
      pullId,
    });
    setScoutOpen(true);
  }, []);

  const activeWallet = isConnected && walletAddress ? walletAddress : "";
  const ripBusy = reelPhase === "spinning" || reelPhase === "landing";

  const refreshActivity = useCallback(
    async (category: ActivityCategory, page = 1, pageSize = activityPageSizeRef.current) => {
      const reqId = ++activityReqIdRef.current;
      setActivityLoading(true);
      try {
        const actRes = await api.fetchActivityFeed({ category, page, pageSize });
        if (reqId === activityReqIdRef.current) {
          setActivityEvents(actRes.events || []);
          setActivityPagination(actRes.pagination ?? null);
        }
      } catch (err) {
        console.warn("Activity refresh error:", err);
      } finally {
        if (reqId === activityReqIdRef.current) {
          setActivityLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshFeed = useCallback(
    async (page = feedPageRef.current, walrusNetwork = feedWalrusNetworkRef.current) => {
      const reqId = ++feedReqIdRef.current;
      setFeedLoading(true);
      try {
        const feedRes = await api.getFeed({ page, pageSize: 10, walrusNetwork });
        if (reqId === feedReqIdRef.current) {
          setFeed(feedRes.items || []);
          setFeedPagination(feedRes.pagination ?? null);
        }
      } catch (err) {
        console.warn("Feed refresh error:", err);
      } finally {
        if (reqId === feedReqIdRef.current) {
          setFeedLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshVaults = useCallback(
    async (archivedPage = archivedVaultsPageRef.current) => {
      const reqId = ++vaultsReqIdRef.current;
      setArchivedVaultsLoading(true);
      try {
        const vaultRes = await api.getVaults({ archivedPage, archivedPageSize: 6 });
        if (reqId === vaultsReqIdRef.current) {
          setVault(vaultRes.activeVault);
          setArchivedVaults(vaultRes.archivedVaults || []);
          setArchivedVaultsPagination(vaultRes.archivedPagination ?? null);
        }
      } catch (err) {
        console.warn("Vaults refresh error:", err);
      } finally {
        if (reqId === vaultsReqIdRef.current) {
          setArchivedVaultsLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshBattles = useCallback(
    async (page = battlesPageRef.current, status = battlesStatusRef.current) => {
      const reqId = ++battlesReqIdRef.current;
      setBattlesLoading(true);
      try {
        const res = await api.getBattles({ page, pageSize: 10, status });
        if (reqId === battlesReqIdRef.current) {
          setBattles(res.battles || []);
          setBattlesCounts(res.counts ?? null);
          setBattlesPagination(res.pagination ?? null);
        }
      } catch {
        // non-blocking
      } finally {
        if (reqId === battlesReqIdRef.current) {
          setBattlesLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshGifts = useCallback(
    async (page = giftsPageRef.current, status = giftsStatusRef.current) => {
      const reqId = ++giftsReqIdRef.current;
      setGiftsLoading(true);
      try {
        const res = await api.fetchGifts({
          page,
          pageSize: 8,
          status: status === "ALL" ? undefined : status,
        });
        if (reqId === giftsReqIdRef.current) {
          setGifts(res.gifts || []);
          setGiftsPagination(res.pagination ?? null);
        }
      } catch {
        // non-blocking
      } finally {
        if (reqId === giftsReqIdRef.current) {
          setGiftsLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshTrades = useCallback(
    async (page = tradesPageRef.current, status = tradesStatusRef.current) => {
      const reqId = ++tradesReqIdRef.current;
      setTradesLoading(true);
      try {
        const res = await api.fetchTrades({
          page,
          pageSize: 6,
          status: status === "ALL" ? undefined : status,
        });
        if (reqId === tradesReqIdRef.current) {
          setTrades(res.trades || []);
          setTradesPagination(res.pagination ?? null);
        }
      } catch {
        // non-blocking
      } finally {
        if (reqId === tradesReqIdRef.current) {
          setTradesLoading(false);
        }
      }
    },
    [activeNetwork],
  );

  const refreshAll = useCallback(async () => {
    if (isConnected && walletAddress) {
      setCollectionLoading(true);
    }
    try {
      const [healthRes, machRes, feedRes, vaultRes, battlesRes, giftsRes, tradesRes] = await Promise.all([
        api.getHealth(),
        api.getMachines(),
        api.getFeed({ page: feedPageRef.current, pageSize: 10, walrusNetwork: feedWalrusNetworkRef.current }),
        api.getVaults({ archivedPage: archivedVaultsPageRef.current, archivedPageSize: 6 }),
        api.getBattles({ page: battlesPageRef.current, pageSize: 10, status: battlesStatusRef.current }).catch(() => ({
          ok: true,
          battles: [] as BattleDetail[],
          counts: undefined,
          pagination: undefined,
        })),
        api.fetchGifts({
          page: giftsPageRef.current,
          pageSize: 8,
          status: giftsStatusRef.current === "ALL" ? undefined : giftsStatusRef.current,
        }).catch(() => ({ ok: true, gifts: [] as GiftPackDTO[], pagination: undefined })),
        api.fetchTrades({
          page: tradesPageRef.current,
          pageSize: 6,
          status: tradesStatusRef.current === "ALL" ? undefined : tradesStatusRef.current,
        }).catch(() => ({ ok: true, trades: [] as TradeOfferDTO[], pagination: undefined })),
      ]);
      setTreasury(healthRes.treasury);
      setMachines(machRes.machines);
      setCategories(machRes.categories || []);
      setFeed(feedRes.items);
      setFeedPagination(feedRes.pagination ?? null);
      setVault(vaultRes.activeVault);
      setArchivedVaults(vaultRes.archivedVaults || []);
      setArchivedVaultsPagination(vaultRes.archivedPagination ?? null);
      setBattles(battlesRes.battles || []);
      setBattlesCounts(battlesRes.counts ?? null);
      setBattlesPagination(battlesRes.pagination ?? null);
      setGifts(giftsRes.gifts || []);
      setGiftsPagination(giftsRes.pagination ?? null);
      setTrades(tradesRes.trades || []);
      setTradesPagination(tradesRes.pagination ?? null);
      setInitialLoading(false);
      setLeaderboardTick((n) => n + 1);
      setCollectionTick((n) => n + 1);
      void refreshActivity(
        activityCategoryRef.current,
        activityPageRef.current,
        activityPageSizeRef.current,
      );

      if (isConnected && walletAddress) {
        const col = await api.getCollection(walletAddress);
        setCollection(col);
        void refetchBalance();
      } else {
        setCollection({ totalOwned: 0, totalPortfolioFmvUsdc: 0, totalBuybackValueUsdc: 0, items: [] });
      }
    } catch (err) {
      console.warn("Refresh error:", err);
    } finally {
      setInitialLoading(false);
      setCollectionLoading(false);
    }
  }, [activeNetwork, isConnected, refetchBalance, refreshActivity, walletAddress]);

  const prevNetRef = useRef(activeNetwork);
  useEffect(() => {
    if (prevNetRef.current !== activeNetwork) {
      prevNetRef.current = activeNetwork;
      const defaultWalrus = networkConfig.walrus.network === "testnet" ? "testnet" : "mainnet";
      setFeedWalrusNetwork(defaultWalrus);
      feedWalrusNetworkRef.current = defaultWalrus;
      setLandedPulls([]);
      setReelPhase("idle");
      setRipError("");
      setProofPullId(null);
      setBattleCardId(null);
      setPackModalOpen(false);
      setFeedPage(1);
      setArchivedVaultsPage(1);
      setBattlesPage(1);
      setGiftsPage(1);
      setTradesPage(1);
      setActivityPage(1);
    }
  }, [activeNetwork, networkConfig.walrus.network]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    void refreshActivity(activityCategory, activityPage, activityPageSize);
  }, [activityCategory, activityPage, activityPageSize, refreshActivity]);

  const handleOpenConnect = async () => {
    setRipError("");
    soundEngine.playClick();
    try {
      await openConnectModal();
    } catch (err) {
      const msg = friendlyError(err, "Failed to open wallet modal");
      setRipError(msg);
      toast.error(msg);
    }
  };

  const handleOpenAccount = async () => {
    soundEngine.playClick();
    try {
      await openAccountModal();
    } catch (err) {
      toast.error(friendlyError(err, "Failed to open wallet account"));
    }
  };

  const handleSwitchArc = async (): Promise<boolean> => {
    try {
      await switchToArc();
      return true;
    } catch (err) {
      toast.error(friendlyError(err, `Failed to switch to ${networkConfig.arc.chainName}`));
      return false;
    }
  };

  const visibleMachines =
    selectedCategory === "all"
      ? machines
      : machines.filter((m) => (m.config.category || "core") === selectedCategory);
  const selectedMachine =
    visibleMachines.find((m) => m.config.id === selectedMachineId) ||
    visibleMachines[0] ||
    machines[0];

  useEffect(() => {
    if (visibleMachines.length > 0 && !visibleMachines.some((m) => m.config.id === selectedMachineId)) {
      setSelectedMachineId(visibleMachines[0].config.id);
    }
  }, [visibleMachines, selectedMachineId]);

  const submitPaidActionWithAuthRetry = useCallback(
    async <T,>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 401) {
          await ensureWalletSession({ verifyServer: true });
          return fn();
        }
        throw err;
      }
    },
    [ensureWalletSession],
  );

  const handleCreateBattle = async (params: {
    machineId: string;
    mode: BattleMode;
    winRule: BattleWinRule;
    packsPerPlayer: number;
    fillWithBot: boolean;
    entryCostUsdc: number;
  }): Promise<BattleDetail> => {
    if (!isConnected || !walletAddress || (!isPromoSession && !treasury)) {
      toast.info("Connect your wallet to launch Pack Battles");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    soundEngine.playPackTear();
    const toastId = toast.loading(
      params.fillWithBot ? "Launching Battle vs House Bot on Arc + Walrus..." : "Creating Open Battle Lobby...",
    );
    try {
      let res: { ok: boolean; battle: BattleDetail };
      if (isPromoSession) {
        await ensureWalletSession();
        res = await api.createBattle({
          machineId: params.machineId,
          mode: params.mode,
          winRule: params.winRule,
          packsPerPlayer: params.packsPerPlayer,
          fillWithBot: params.fillWithBot,
          playerWallet: walletAddress,
          demoSponsored: true,
        });
      } else {
        await ensureWalletSession({ verifyServer: true });
        const targetMachine = machines.find((m) => m.config.id === params.machineId);
        const txHash = await createBattleViaRouter({
          battleRef: `${params.machineId}:${params.mode}:${params.packsPerPlayer}:${walletAddress}:${Date.now()}`,
          machineId: params.machineId,
          onchainMachineId: targetMachine?.config.onchainMachineId,
          packCount: params.packsPerPlayer as 1 | 3 | 5,
          entryCostUsdc: params.entryCostUsdc,
          fallbackTreasury: treasury!.treasuryAddress,
        });
        res = await submitPaidActionWithAuthRetry(() =>
          api.createBattle({
            machineId: params.machineId,
            mode: params.mode,
            winRule: params.winRule,
            packsPerPlayer: params.packsPerPlayer,
            fillWithBot: params.fillWithBot,
            playerWallet: walletAddress,
            txHash,
          }),
        );
      }
      toast.success(
        res.battle.status === "SETTLED"
          ? `Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")} (+$${res.battle.totalPotFmvUsdc.toFixed(2)})`
          : `Lobby ${res.battle.battleId} Open`,
        { id: toastId },
      );
      if (isPromoSession) void refreshPromoStatus();
      battlesPageRef.current = 1;
      setBattlesPage(1);
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Battle creation failed"), { id: toastId });
      throw err;
    }
  };

  const handleJoinBattle = async (battle: BattleDetail): Promise<BattleDetail> => {
    const fundingMode = battle.fundingMode ?? "UNKNOWN_LEGACY";
    if (fundingMode === "UNKNOWN_LEGACY") {
      const err = new Error("Legacy battle lobby cannot be joined with real USDC or sponsored demo.");
      toast.error(err.message);
      throw err;
    }
    if (!isConnected || !walletAddress || (fundingMode === "REAL_USDC" && !treasury)) {
      toast.info("Connect your wallet to join Pack Battles");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    if (isPromoSession && fundingMode !== "SPONSORED_DEMO") {
      const err = new Error("Promo Pass only supports Sponsored Demo battles. Connect a real wallet for USDC battles.");
      toast.error(err.message);
      throw err;
    }
    const toastId = toast.loading(
      fundingMode === "SPONSORED_DEMO" ? "Joining Sponsored Battle seat..." : "Joining Battle seat...",
    );
    try {
      let res: { ok: boolean; battle: BattleDetail };
      if (fundingMode === "SPONSORED_DEMO") {
        await ensureWalletSession();
        res = await api.joinBattle(battle.battleId, { playerWallet: walletAddress, demoSponsored: true });
      } else {
        await ensureWalletSession({ verifyServer: true });
        const txHash = await joinBattleViaRouter({
          battleId: battle.battleId,
          entryCostUsdc: battle.entryCostUsdc,
          fallbackTreasury: treasury!.treasuryAddress,
        });
        res = await submitPaidActionWithAuthRetry(() =>
          api.joinBattle(battle.battleId, { playerWallet: walletAddress, txHash }),
        );
      }
      toast.success(
        res.battle.status === "SETTLED"
          ? `Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")}!`
          : "Joined Battle seat",
        { id: toastId },
      );
      if (isPromoSession) void refreshPromoStatus();
      battlesPageRef.current = 1;
      setBattlesPage(1);
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to join battle"), { id: toastId });
      throw err;
    }
  };

  const handleFillBattleBots = async (battleId: string): Promise<BattleDetail> => {
    if (!isConnected || !walletAddress) {
      toast.info("Connect the battle creator wallet first.");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    const toastId = toast.loading("Filling remaining seats with House Bot & resolving...");
    try {
      await ensureWalletSession();
      const res = await api.fillBattleBots(battleId);
      toast.success(`Battle Settled · Winner ${shortAddr(res.battle.winnerWallet || "")}!`, { id: toastId });
      void refreshAll();
      return res.battle;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to fill with bots"), { id: toastId });
      throw err;
    }
  };

  const handleCreateGift = async (params: {
    machineId: string;
    quantity: 1 | 3 | 5;
    recipientWallet: string;
    message?: string;
    totalCostUsdc: number;
    useSponsored: boolean;
  }): Promise<GiftPackDTO> => {
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet to send Gift Packs");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    soundEngine.playPackTear();
    const toastId = toast.loading(
      params.useSponsored ? "Sponsoring sealed Gift Pack on Arc..." : "Confirm Gift Pack USDC payment...",
    );
    try {
      let res: { ok: boolean; gift: GiftPackDTO };
      if (isPromoSession && !params.useSponsored) {
        const err = new Error("Promo Pass only supports Sponsored Gifts. Connect a real wallet for USDC gifts.");
        toast.error(err.message, { id: toastId });
        throw err;
      }
      if (!params.useSponsored && treasury) {
        await ensureWalletSession({ verifyServer: true });
        const targetMachine = machines.find((m) => m.config.id === params.machineId);
        const txHash = await createGiftPackViaRouter({
          giftRef: `${params.machineId}:${params.quantity}:${walletAddress}:${params.recipientWallet}:${Date.now()}`,
          recipient: params.recipientWallet,
          machineId: params.machineId,
          onchainMachineId: targetMachine?.config.onchainMachineId,
          packCount: params.quantity,
          totalCostUsdc: params.totalCostUsdc,
          fallbackTreasury: treasury.treasuryAddress,
        });
        res = await submitPaidActionWithAuthRetry(() =>
          api.createGiftPack({
            machineId: params.machineId,
            quantity: params.quantity,
            senderWallet: walletAddress,
            recipientWallet: params.recipientWallet,
            message: params.message,
            txHash,
          }),
        );
      } else {
        await ensureWalletSession();
        res = await api.createGiftPack({
          machineId: params.machineId,
          quantity: params.quantity,
          senderWallet: walletAddress,
          recipientWallet: params.recipientWallet,
          message: params.message,
          demoSponsored: true,
        });
      }
      if (isPromoSession) void refreshPromoStatus();
      toast.success(`Gift Pack sent to ${shortAddr(res.gift.recipientWallet)} (+30 XP)!`, { id: toastId });
      giftsPageRef.current = 1;
      setGiftsPage(1);
      void refreshAll();
      return res.gift;
    } catch (err) {
      toast.error(friendlyError(err, "Gift creation failed"), { id: toastId });
      throw err;
    }
  };

  const handleClaimGift = async (giftId: string): Promise<GiftPackDTO> => {
    if (!activeWallet) {
      toast.info("Connect your wallet first");
      await handleOpenConnect();
      throw new Error("Connect wallet first.");
    }
    const toastId = toast.loading("Claiming & opening sealed Gift Pack...");
    try {
      await ensureWalletSession();
      const res = await api.claimGiftPack(giftId, activeWallet);
      soundEngine.playCardFlip();
      toast.success(`Gift Pack opened (${res.gift.revealedCards.length} cards, +25 XP)!`, { id: toastId });
      void refreshAll();
      return res.gift;
    } catch (err) {
      toast.error(friendlyError(err, "Gift claim failed"), { id: toastId });
      throw err;
    }
  };

  const handleCancelGift = async (giftId: string): Promise<GiftPackDTO> => {
    if (!activeWallet) {
      toast.info("Connect your wallet first");
      await handleOpenConnect();
      throw new Error("Connect wallet first.");
    }
    const toastId = toast.loading("Cancelling unclaimed Gift Pack...");
    try {
      await ensureWalletSession();
      const res = await api.cancelGiftPack(giftId, activeWallet);
      toast.success("Gift Pack cancelled.", { id: toastId });
      void refreshAll();
      return res.gift;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to cancel gift"), { id: toastId });
      throw err;
    }
  };

  const handleCreateTrade = async (params: {
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }): Promise<TradeOfferDTO> => {
    if (!activeWallet) {
      toast.info("Connect your wallet first");
      await handleOpenConnect();
      throw new Error("Connect wallet first.");
    }
    const toastId = toast.loading("Escrowing offered cards & creating P2P trade...");
    try {
      await ensureWalletSession();
      const res = await api.createTradeOffer({
        proposerWallet: activeWallet,
        counterpartyWallet: params.counterpartyWallet,
        offeredCardIds: params.offeredCardIds,
        requestedCardIds: params.requestedCardIds,
        note: params.note,
      });
      toast.success(`Trade offer sent to ${shortAddr(params.counterpartyWallet)}!`, { id: toastId });
      tradesPageRef.current = 1;
      setTradesPage(1);
      void refreshAll();
      return res.trade;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to propose trade"), { id: toastId });
      throw err;
    }
  };

  const handleAcceptTrade = async (tradeId: string): Promise<TradeOfferDTO> => {
    if (!activeWallet) {
      toast.info("Connect your wallet first");
      await handleOpenConnect();
      throw new Error("Connect wallet first.");
    }
    const toastId = toast.loading("Settling atomic P2P card swap & anchoring to Walrus...");
    try {
      await ensureWalletSession();
      const res = await api.acceptTradeOffer(tradeId, activeWallet);
      soundEngine.playBuybackCoin();
      toast.success("P2P swap settled (+50 XP)!", { id: toastId });
      void refreshAll();
      return res.trade;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to accept trade"), { id: toastId });
      throw err;
    }
  };

  const handleCancelTrade = async (tradeId: string): Promise<TradeOfferDTO> => {
    if (!activeWallet) {
      toast.info("Connect your wallet first");
      await handleOpenConnect();
      throw new Error("Connect wallet first.");
    }
    const toastId = toast.loading("Cancelling trade offer & unlocking escrowed cards...");
    try {
      await ensureWalletSession();
      const res = await api.cancelTradeOffer(tradeId, activeWallet);
      toast.success("Trade offer cancelled and cards returned to OWNED.", { id: toastId });
      void refreshAll();
      return res.trade;
    } catch (err) {
      toast.error(friendlyError(err, "Failed to cancel trade"), { id: toastId });
      throw err;
    }
  };

  const handleRipWithWallet = async () => {
    if (!selectedMachine || !treasury) return;
    setRipError("");
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet via Reown to rip with Arc USDC");
      await handleOpenConnect();
      return;
    }
    const totalCost = Math.round(selectedMachine.config.packPriceUsdc * packQuantity * 1e6) / 1e6;
    soundEngine.playPackTear();
    setLandedPulls([]);
    setReelPhase("spinning");
    const toastId = toast.loading("Verifying wallet session...");
    let submittedTxHash = "";
    try {
      await ensureWalletSession({ verifyServer: true });
      toast.loading("Confirm SealPackVaultRouter escrow tx in your wallet...", { id: toastId });
      const txHash = await openPackViaRouter({
        machineId: selectedMachine.config.id,
        onchainMachineId: selectedMachine.config.onchainMachineId,
        packCount: packQuantity,
        poolId: selectedMachine.stats.poolId,
        walrusCommitHash: selectedMachine.walrusSeal?.contentSha256 || selectedMachine.merkleRoot,
        totalCostUsdc: totalCost,
        fallbackTreasury: treasury.treasuryAddress,
      });
      submittedTxHash = txHash;
      writePendingRipTx(activeNetwork, {
        txHash,
        machineId: selectedMachine.config.id,
        quantity: packQuantity,
        wallet: walletAddress,
        turboAutoBuyback: turboMode,
        createdAt: Date.now(),
      });
      toast.loading(`Confirming on ${networkConfig.arc.chainName}...`, { id: toastId });
      const res = await submitPaidActionWithAuthRetry(() =>
        api.ripPack({
          machineId: selectedMachine.config.id,
          playerWallet: walletAddress,
          txHash,
          quantity: packQuantity,
          turboAutoBuyback: turboMode,
          allowIdempotentRecovery: true,
        }),
      );
      clearPendingRipTx(activeNetwork, walletAddress);
      const pulledList = res.pulls?.length ? res.pulls : [res.pull];
      const topCard = res.bestPull || pulledList[pulledList.length - 1];
      setLandedPulls(pulledList);
      setReelPhase("landing");
      toast.success(
        pulledList.length > 1
          ? `Opened ${pulledList.length}x Combo · Top pull ${topCard.card.name}!`
          : `Pulled ${topCard.card.name} (${topCard.card.rarity.toUpperCase()})`,
        {
          id: toastId,
          description: `Slot #${topCard.slotIndex + 1} · FMV $${topCard.card.fmvUsdc.toFixed(2)} · Arc Block #${topCard.arcPayment.blockNumber}`,
          action: {
            label: "Inspect Proof",
            onClick: () => setProofPullId(topCard.pullId),
          },
        },
      );
      void refreshAll();
    } catch (err) {
      if (submittedTxHash && isTerminalRipClientError(err)) {
        clearPendingRipTx(activeNetwork, walletAddress);
      }
      setReelPhase("idle");
      const msg = friendlyError(err, "Pack rip failed");
      setRipError(msg);
      toast.error(msg, { id: toastId });
    }
  };

  const pendingRecoveryInFlightRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isConnected || !walletAddress || isPromoSession || initialLoading || machines.length === 0) {
      return;
    }
    if (reelPhase !== "idle") return;
    const pending = readPendingRipTx(activeNetwork, walletAddress);
    if (!pending) return;

    const recoveryKey = `${activeNetwork}:${walletAddress.toLowerCase()}:${pending.txHash.toLowerCase()}`;
    if (pendingRecoveryInFlightRef.current === recoveryKey) return;
    pendingRecoveryInFlightRef.current = recoveryKey;

    let cancelled = false;
    const toastId = toast.loading("Recovering pending Arc pack transaction...");
    void (async () => {
      try {
        const res = await submitPaidActionWithAuthRetry(() =>
          api.ripPack({
            machineId: pending.machineId,
            playerWallet: walletAddress,
            txHash: pending.txHash,
            quantity: pending.quantity,
            turboAutoBuyback: pending.turboAutoBuyback,
            allowIdempotentRecovery: true,
          }),
        );
        clearPendingRipTx(activeNetwork, walletAddress);
        if (cancelled) return;
        const pulledList = res.pulls?.length ? res.pulls : [res.pull];
        const topCard = res.bestPull || pulledList[pulledList.length - 1];
        setSelectedMachineId(pending.machineId);
        setLandedPulls(pulledList);
        setReelPhase("landing");
        toast.success(
          res.recovered
            ? `Recovered pending pull: ${topCard.card.name}`
            : `Completed pending pull: ${topCard.card.name}`,
          {
            id: toastId,
            description: `Slot #${topCard.slotIndex + 1} · FMV $${topCard.card.fmvUsdc.toFixed(2)} · Arc Block #${topCard.arcPayment.blockNumber}`,
            action: {
              label: "Inspect Proof",
              onClick: () => setProofPullId(topCard.pullId),
            },
          },
        );
        void refreshAll();
      } catch (err) {
        if (isTerminalRipClientError(err)) {
          clearPendingRipTx(activeNetwork, walletAddress);
        }
        toast.dismiss(toastId);
      } finally {
        if (pendingRecoveryInFlightRef.current === recoveryKey) {
          pendingRecoveryInFlightRef.current = null;
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    activeNetwork,
    initialLoading,
    isConnected,
    isPromoSession,
    machines.length,
    reelPhase,
    refreshAll,
    submitPaidActionWithAuthRetry,
    walletAddress,
  ]);

  const handleRipSponsored = async () => {
    if (!selectedMachine) return;
    if (!isConnected || !walletAddress) {
      setPackModalOpen(true);
      return;
    }
    setRipError("");
    soundEngine.playClick();
    setLandedPulls([]);
    setReelPhase("spinning");
    const toastId = toast.loading(
      `Ripping ${packQuantity > 1 ? `${packQuantity}x ` : ""}${selectedMachine.config.name} on Arc Testnet...`,
    );
    try {
      await ensureWalletSession();
      const res = await api.ripPack({
        machineId: selectedMachine.config.id,
        playerWallet: walletAddress,
        quantity: packQuantity,
        turboAutoBuyback: turboMode,
        demoSponsored: true,
      });
      const pulledList = res.pulls?.length ? res.pulls : [res.pull];
      const topCard = res.bestPull || pulledList[pulledList.length - 1];
      setLandedPulls(pulledList);
      setReelPhase("landing");
      toast.success(
        pulledList.length > 1
          ? `Opened ${pulledList.length}x Combo · Top pull ${topCard.card.name}!`
          : `Pulled ${topCard.card.name} (${topCard.card.rarity.toUpperCase()})`,
        {
          id: toastId,
          description: `Slot #${topCard.slotIndex + 1} · FMV $${topCard.card.fmvUsdc.toFixed(2)} · Arc Block #${topCard.arcPayment.blockNumber}`,
          action: {
            label: "Inspect Proof",
            onClick: () => setProofPullId(topCard.pullId),
          },
        },
      );
      if (isPromoSession) void refreshPromoStatus();
      void refreshAll();
    } catch (err) {
      setReelPhase("idle");
      const msg = friendlyError(err, "Sponsored pack rip failed");
      setRipError(msg);
      toast.error(msg, { id: toastId });
    }
  };

  const handleTapCenterPack = () => {
    if (isPromoSession) {
      void handleRipSponsored();
    } else if (isConnected && walletAddress) {
      void handleRipWithWallet();
    } else {
      soundEngine.playClick();
      setPackModalOpen(true);
    }
  };

  const handleBuyback = async (pullId: string) => {
    const owner = activeWallet;
    if (!owner) {
      await handleOpenConnect();
      const err = new Error("Connect a wallet first.");
      toast.error(err.message);
      throw err;
    }
    const toastId = toast.loading("Executing Instant Buyback on Arc Testnet...");
    try {
      await ensureWalletSession();
      const res = await api.buybackPull(pullId, owner);
      setLandedPulls((prev) => prev.map((p) => (p.pullId === pullId ? res.pull : p)));
      const payout = res.pull.arcBuyback?.amountUsdc ?? res.pull.buybackValueUsdc;
      const explorerUrl = res.pull.arcBuyback?.explorerUrl;
      toast.success(`Instant Buyback settled: +$${payout.toFixed(4)} USDC`, {
        id: toastId,
        description: explorerUrl
          ? "Payout confirmed on Arc Testnet & returned to pool"
          : "Returned to treasury pool",
        action: explorerUrl
          ? {
            label: "ArcScan",
            onClick: () => window.open(explorerUrl, "_blank", "noopener,noreferrer"),
          }
          : undefined,
      });
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Instant Buyback failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleBuybackBatch = async (pullIds: string[]) => {
    const owner = activeWallet;
    if (!owner) {
      await handleOpenConnect();
      const err = new Error("Connect a wallet first.");
      toast.error(err.message);
      throw err;
    }
    const toastId = toast.loading(`Settling ${pullIds.length}x Combo Buyback on Arc Testnet...`);
    try {
      await ensureWalletSession();
      const res = await api.buybackBatch(pullIds, owner);
      const updatedMap = new Map(res.pulls.map((p) => [p.pullId, p]));
      setLandedPulls((prev) => prev.map((p) => updatedMap.get(p.pullId) || p));
      const explorerUrl = res.arcBuyback?.explorerUrl;
      toast.success(
        `Instant Buyback settled: +$${res.totalPayoutUsdc.toFixed(4)} USDC (${res.pulls.length} cards)`,
        {
          id: toastId,
          description: "Combined payout confirmed in 1 Arc Testnet transaction",
          action: explorerUrl
            ? {
              label: "ArcScan",
              onClick: () => window.open(explorerUrl, "_blank", "noopener,noreferrer"),
            }
            : undefined,
        },
      );
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Combo Buyback failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleContributeWallet = async (vaultId: string, amountUsdc: number) => {
    if (!treasury) return;
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet via Reown to contribute Arc USDC");
      await openConnectModal();
      return;
    }
    const toastId = toast.loading(`Contributing $${amountUsdc.toFixed(2)} USDC to Grail Vault...`);
    try {
      await ensureWalletSession({ verifyServer: true });
      const txHash = await contributeVaultViaRouter({
        vaultId,
        walrusCommitHash: vault?.walrusSeal?.contentSha256 || vault?.secretCommitment,
        amountUsdc,
        fallbackTreasury: treasury.treasuryAddress,
      });
      const res = await submitPaidActionWithAuthRetry(() =>
        api.contributeVault(vaultId, {
          contributorWallet: walletAddress,
          txHash,
          amountUsdc,
        }),
      );
      setVault(res.vault);
      if (res.vault.status === "REVEALED") {
        toast.success(`Grail Vault Unsealed! Winner: ${shortAddr(res.vault.winnerWallet)}`, {
          id: toastId,
          description: res.vault.prizeCard
            ? `Unlocked ${res.vault.prizeCard.name} ($${res.vault.prizeCard.fmvUsdc.toFixed(2)} FMV)`
            : "Walrus rev 1 reveal finalized",
        });
      } else {
        toast.success(`Contributed +$${amountUsdc.toFixed(2)} USDC to Grail Vault`, {
          id: toastId,
          description: `${res.vault.progressPct.toFixed(1)}% funded ($${res.vault.fundedUsdc.toFixed(2)} / $${res.vault.targetUsdc.toFixed(2)})`,
        });
      }
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Vault contribution failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleContributeSponsored = async (vaultId: string, amountUsdc: number) => {
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet first.");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    const toastId = toast.loading(`Sponsoring +$${amountUsdc.toFixed(2)} USDC to Grail Vault...`);
    try {
      await ensureWalletSession();
      const res = await api.contributeVault(vaultId, {
        contributorWallet: walletAddress,
        amountUsdc,
        demoSponsored: true,
      });
      setVault(res.vault);
      if (res.vault.status === "REVEALED") {
        toast.success(`Grail Vault Unsealed! Winner: ${shortAddr(res.vault.winnerWallet)}`, {
          id: toastId,
          description: res.vault.prizeCard
            ? `Unlocked ${res.vault.prizeCard.name} ($${res.vault.prizeCard.fmvUsdc.toFixed(2)} FMV)`
            : "Walrus rev 1 reveal finalized",
        });
      } else {
        toast.success(`Sponsored +$${amountUsdc.toFixed(2)} USDC to Grail Vault`, {
          id: toastId,
          description: `${res.vault.progressPct.toFixed(1)}% funded ($${res.vault.fundedUsdc.toFixed(2)} / $${res.vault.targetUsdc.toFixed(2)})`,
        });
      }
      if (isPromoSession) void refreshPromoStatus();
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Sponsored vault contribution failed");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const handleResetVault = async () => {
    if (!isConnected || !walletAddress) {
      toast.info("Connect your wallet to rotate the Grail Crate.");
      await handleOpenConnect();
      throw new Error("Connect your wallet first.");
    }
    const toastId = toast.loading("Sealing fresh Mystery Grail crate on Walrus...");
    try {
      await ensureWalletSession();
      const res = await api.resetVault();
      setVault(res.vault);
      toast.success("Fresh Mystery Grail Vault pre-sealed on Walrus rev 0", { id: toastId });
      await refreshAll();
    } catch (err) {
      const msg = friendlyError(err, "Failed to reset vault");
      toast.error(msg, { id: toastId });
      throw err;
    }
  };

  const selectModule = useCallback(
    (nextModule: ModuleId) => {
      closeFullItemPage();
      setActiveModule(nextModule);
    },
    [closeFullItemPage],
  );

  const selectSubTab = useCallback(
    (nextSubTab: SubTabId) => {
      closeFullItemPage();
      setSubTabsByModule((prev) => ({
        ...prev,
        [activeModule]: nextSubTab,
      }));
    },
    [activeModule, closeFullItemPage],
  );

  const navigateTo = useCallback(
    (mod: ModuleId, sub: SubTabId) => {
      closeFullItemPage();
      setActiveModule(mod);
      setSubTabsByModule((prev) => ({
        ...prev,
        [mod]: sub,
      }));
    },
    [closeFullItemPage],
  );

  const openDuelReplayById = useCallback(async (duelId: string) => {
    try {
      const res = await api.getDuelDetail(duelId);
      setInspectedDuel(res.duel);
    } catch (err) {
      toast.error(friendlyError(err, "Unable to open duel replay."));
    }
  }, []);

  const handleDuelSettled = useCallback(async () => {
    setLeaderboardTick((n) => n + 1);
    setCollectionTick((n) => n + 1);
    if (isConnected && walletAddress) {
      try {
        const col = await api.getCollection(walletAddress);
        setCollection(col);
      } catch {
        // non-blocking collection sync
      }
    }
  }, [isConnected, walletAddress]);

  return (
    <div
      className="app-workspace"
      data-sidebar-state={sidebarCollapsed ? "collapsed" : "expanded"}
    >
      <AppSidebar
        activeModule={activeModule}
        onSelectModule={selectModule}
        onGoHome={() => navigateTo("gacha", "packs")}
        collectionCount={collection.totalOwned}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        mobileOpen={mobileSidebarOpen}
        onCloseMobile={() => setMobileSidebarOpen(false)}
        onOpenScout={() => {
          setScoutFocusPullId(undefined);
          setScoutOpen(true);
        }}
        isPromoSession={isPromoSession}
        isRealWalletConnected={isRealWalletConnected}
        isAdminWallet={isAdminWallet}
        promoRemaining={promoSession?.promoRemaining ?? null}
        onOpenPromoPass={() => setPromoModalOpen(true)}
        activeLegalDoc={legalDoc}
        onOpenLegal={openLegalPage}
      />

      <div className="app-shell-right">
        <AppHeader
          activeModule={activeModule}
          activeSubTab={activeSubTab}
          onSelectSubTab={selectSubTab}
          onGoHome={() => navigateTo("gacha", "packs")}
          collectionCount={collection.totalOwned}
          tradesCount={tradesPagination?.total ?? trades.length}
          giftsCount={giftsPagination?.total ?? gifts.length}
          isWrongNetwork={isWrongNetwork}
          onSwitchArc={handleSwitchArc}
          isConnected={isConnected}
          walletAddress={walletAddress}
          walletBalance={walletBalance}
          onRefreshBalance={() => void refetchBalance()}
          onOpenAccount={handleOpenAccount}
          onOpenConnect={handleOpenConnect}
          onDisconnect={disconnectWallet}
          onOpenScout={() => {
            setScoutFocusPullId(undefined);
            setScoutOpen(true);
          }}
          onOpenMobileMenu={() => setMobileSidebarOpen((prev) => !prev)}
          isPromoSession={isPromoSession}
          promoRemaining={promoSession?.promoRemaining ?? null}
          promoMaxUses={promoSession?.promoMaxUses ?? null}
          onOpenPromoPass={() => setPromoModalOpen(true)}
        />

        <main className="app-main-content">
          <div className="app-shell">

            {itemPageId ? (
              <CardItemPage
                cardInstanceId={itemPageId}
                viewerWallet={activeWallet}
                onBack={closeFullItemPage}
                onBuyback={handleBuyback}
                onUpdated={() => void refreshAll()}
                onEnsureSession={ensureWalletSession}
                onAskScout={(id, prompt) => openScoutWithPrompt(prompt, id)}
                isPromoSession={isPromoSession}
              />
            ) : showcaseWallet ? (
              <CollectorShowcasePage
                walletAddress={showcaseWallet}
                onBack={closeFullItemPage}
                onInspectCard={(id) => openFullItemPage(id)}
                onInspectDuel={(duelId) => void openDuelReplayById(duelId)}
              />
            ) : legalDoc ? (
              <LegalDocumentPage
                activeDoc={legalDoc}
                onSelectDoc={openLegalPage}
                onBack={closeFullItemPage}
              />
            ) : (
              <>
                {activeModule === "gacha" && activeSubTab === "packs" && (
                  selectedMachine ? (
                  <div className="flex flex-col gap-5">
                    <DailyCapsuleBanner
                      walletAddress={activeWallet}
                      isConnected={isConnected}
                      isPromoSession={isPromoSession}
                      onOpenConnect={() => void handleOpenConnect()}
                      onEnsureSession={ensureWalletSession}
                      onClaimed={() => void refreshAll()}
                    />
                    {/* Top Compact Booster Pack Selector Row */}
                    <PackStrip
                      machines={visibleMachines}
                      selectedId={selectedMachine.config.id}
                      categories={categories}
                      selectedCategory={selectedCategory}
                      onSelectCategory={(nextCat) => {
                        soundEngine.playClick();
                        setSelectedCategory(nextCat);
                        const filtered =
                          nextCat === "all"
                            ? machines
                            : machines.filter((m) => (m.config.category || "core") === nextCat);
                        if (filtered.length > 0 && !filtered.some((m) => m.config.id === selectedMachineId)) {
                          setSelectedMachineId(filtered[0].config.id);
                          setLandedPulls([]);
                          setReelPhase("idle");
                          setRipError("");
                        }
                      }}
                      disabled={ripBusy}
                      onSelect={(id) => {
                        soundEngine.playClick();
                        setSelectedMachineId(id);
                        setLandedPulls([]);
                        setReelPhase("idle");
                        setRipError("");
                      }}
                    />

                    {/* Main 2-Column Hero Stage (Left: 3D Pack Carousel & Video Reveal | Right: Control Sidebar) */}
                    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start">
                      <GachaReelMachine
                        machine={selectedMachine}
                        phase={reelPhase}
                        landedPulls={landedPulls}
                        quantity={packQuantity}
                        turboMode={turboMode}
                        onLandingComplete={() => setReelPhase("revealed")}
                        onBuyback={handleBuyback}
                        onBuybackBatch={handleBuybackBatch}
                        onOpenProof={(id) => setProofPullId(id)}
                        onResetToIdle={() => {
                          setLandedPulls([]);
                          setReelPhase("idle");
                        }}
                        onTapPackToOpen={handleTapCenterPack}
                      />

                      <PackControlSidebar
                        machine={selectedMachine}
                        treasury={treasury}
                        vault={vault}
                        walletAddress={walletAddress}
                        quantity={packQuantity}
                        onChangeQuantity={(q) => {
                          soundEngine.playClick();
                          setPackQuantity(q);
                        }}
                        turboMode={turboMode}
                        onToggleTurbo={(v) => {
                          soundEngine.playClick();
                          setTurboMode(v);
                        }}
                        busy={ripBusy}
                        error={ripError}
                        onRipWithWallet={handleRipWithWallet}
                        onRipSponsored={handleRipSponsored}
                        onOpenVaultTab={() => {
                          soundEngine.playClick();
                          navigateTo("gacha", "vault");
                        }}
                        onAskScout={(prompt) => openScoutWithPrompt(prompt)}
                        isPromoSession={isPromoSession}
                        onOpenPromoPass={() => setPromoModalOpen(true)}
                      />
                    </div>

                    {/* Below-the-Fold What's Inside / Latest Pulls Showcase + Conic Trail Grail Card */}
                    <WhatsInsideSection
                      machine={selectedMachine}
                      machines={machines}
                      feed={feed}
                      feedPagination={feedPagination}
                      feedLoading={feedLoading}
                      feedWalrusNetwork={feedWalrusNetwork}
                      onFeedWalrusNetworkChange={(nextNet) => {
                        setFeedWalrusNetwork(nextNet);
                        feedWalrusNetworkRef.current = nextNet;
                        setFeedPage(1);
                        void refreshFeed(1, nextNet);
                      }}
                      onFeedPageChange={(nextPage) => {
                        setFeedPage(nextPage);
                        void refreshFeed(nextPage);
                      }}
                      vault={vault}
                      onSelectMachine={(id) => {
                        soundEngine.playClick();
                        setSelectedMachineId(id);
                        setLandedPulls([]);
                        setReelPhase("idle");
                        setRipError("");
                      }}
                      onOpenProof={(id) => setProofPullId(id)}
                      onOpenVaultTab={() => {
                        soundEngine.playClick();
                        navigateTo("gacha", "vault");
                      }}
                    />
                  </div>
                  ) : initialLoading ? (
                    <PacksHomeSkeleton />
                  ) : (
                    <div className="panel flex flex-col items-center justify-center gap-3 py-12 text-center">
                      <div className="text-[15px] font-bold text-white">Unable to load sealed pack machines</div>
                      <p className="text-[12.5px] text-slate-400 m-0 max-w-md">
                        Backend pools did not respond yet. Retry to load Spark, Nova, and Sovereign machines.
                      </p>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setInitialLoading(true);
                          void refreshAll();
                        }}
                      >
                        Retry Loading Pools
                      </button>
                    </div>
                  )
                )}

                {activeModule === "gacha" && activeSubTab === "vault" && (
                  <GrailVaultView
                    vault={vault}
                    archivedVaults={archivedVaults}
                    archivedPagination={archivedVaultsPagination}
                    archivedLoading={archivedVaultsLoading}
                    onArchivedPageChange={(nextPage) => {
                      setArchivedVaultsPage(nextPage);
                      void refreshVaults(nextPage);
                    }}
                    treasury={treasury}
                    walletAddress={walletAddress}
                    onContributeWallet={handleContributeWallet}
                    onContributeSponsored={handleContributeSponsored}
                    onResetVault={handleResetVault}
                    isPromoSession={isPromoSession}
                  />
                )}

                {activeModule === "vault" && (
                  <CollectionView
                    walletAddress={activeWallet}
                    items={collection.items}
                    machines={machines}
                    loading={collectionLoading}
                    totalOwned={collection.totalOwned}
                    totalFmv={collection.totalPortfolioFmvUsdc}
                    totalBuyback={collection.totalBuybackValueUsdc}
                    refreshKey={collectionTick}
                    isPromoSession={isPromoSession}
                    onBuyback={handleBuyback}
                    onOpenProof={(id) => setProofPullId(id)}
                    onPortfolioChanged={() => void refreshAll()}
                    onEnsureSession={ensureWalletSession}
                    onOpenConnect={() => void handleOpenConnect()}
                    onOpenPublicShowcase={openPublicShowcase}
                    activeSubTab={
                      activeSubTab === "slabs"
                        ? "inventory"
                        : activeSubTab === "binder"
                          ? "binder"
                          : "missions"
                    }
                    onSubTabChange={(sub) =>
                      selectSubTab(
                        sub === "inventory" ? "slabs" : sub === "binder" ? "binder" : "missions",
                      )
                    }
                    hideInternalTabs
                  />
                )}

                {activeModule === "gacha" && activeSubTab === "deck-duel" && (
                  <DeckDuelView
                    walletAddress={activeWallet}
                    isConnected={isConnected}
                    isPromoSession={isPromoSession}
                    ownedItems={collection.items}
                    onOpenConnect={() => void handleOpenConnect()}
                    onEnsureSession={ensureWalletSession}
                    onDuelSettled={() => {
                      void handleDuelSettled();
                    }}
                  />
                )}

                {activeModule === "gacha" && activeSubTab === "battles" && (
                  <BattlesView
                    machines={machines}
                    battles={battles}
                    battlesPagination={battlesPagination}
                    battlesCounts={battlesCounts}
                    statusFilter={battlesStatus}
                    onStatusFilterChange={(nextStatus) => {
                      setBattlesStatus(nextStatus);
                      setBattlesPage(1);
                      void refreshBattles(1, nextStatus);
                    }}
                    onPageChange={(nextPage) => {
                      setBattlesPage(nextPage);
                      void refreshBattles(nextPage, battlesStatus);
                    }}
                    listLoading={battlesLoading}
                    loading={initialLoading}
                    walletAddress={activeWallet}
                    treasury={treasury}
                    isConnected={isConnected}
                    onCreateBattle={handleCreateBattle}
                    onJoinBattle={handleJoinBattle}
                    onFillBots={handleFillBattleBots}
                    onSelectCard={(id) => setBattleCardId(id)}
                    onOpenConnect={() => void handleOpenConnect()}
                    isPromoSession={isPromoSession}
                  />
                )}

                {activeModule === "exchange" && (
                  <SocialHubView
                    machines={machines}
                    gifts={gifts}
                    giftsPagination={giftsPagination}
                    giftsStatusFilter={giftsStatus}
                    onGiftsStatusFilterChange={(nextStatus) => {
                      setGiftsStatus(nextStatus);
                      setGiftsPage(1);
                      void refreshGifts(1, nextStatus);
                    }}
                    onGiftsPageChange={(nextPage) => {
                      setGiftsPage(nextPage);
                      void refreshGifts(nextPage, giftsStatus);
                    }}
                    giftsLoading={giftsLoading}
                    trades={trades}
                    tradesPagination={tradesPagination}
                    tradesStatusFilter={tradesStatus}
                    onTradesStatusFilterChange={(nextStatus) => {
                      setTradesStatus(nextStatus);
                      setTradesPage(1);
                      void refreshTrades(1, nextStatus);
                    }}
                    onTradesPageChange={(nextPage) => {
                      setTradesPage(nextPage);
                      void refreshTrades(nextPage, tradesStatus);
                    }}
                    tradesLoading={tradesLoading}
                    ownedItems={collection.items}
                    walletAddress={activeWallet}
                    treasury={treasury}
                    isConnected={isConnected}
                    onCreateGift={handleCreateGift}
                    onClaimGift={handleClaimGift}
                    onCancelGift={handleCancelGift}
                    onCreateTrade={handleCreateTrade}
                    onAcceptTrade={handleAcceptTrade}
                    onCancelTrade={handleCancelTrade}
                    onSelectCard={(id) => setBattleCardId(id)}
                    onRefresh={() => void refreshAll()}
                    onOpenConnect={() => void handleOpenConnect()}
                    activeSubTab={activeSubTab === "gifts" ? "gifts" : "trades"}
                    onSubTabChange={(sub) => selectSubTab(sub === "gifts" ? "gifts" : "trades")}
                    hideInternalTabs
                    isPromoSession={isPromoSession}
                  />
                )}

                {activeModule === "explorer" && activeSubTab === "leaderboard" && (
                  <LeaderboardView viewerWallet={activeWallet} refreshKey={leaderboardTick} />
                )}

                {activeModule === "explorer" && activeSubTab === "feed" && (
                  <LiveFeedView
                    items={feed}
                    feedPagination={feedPagination}
                    feedWalrusNetwork={feedWalrusNetwork}
                    onFeedWalrusNetworkChange={(nextNet) => {
                      setFeedWalrusNetwork(nextNet);
                      feedWalrusNetworkRef.current = nextNet;
                      setFeedPage(1);
                      void refreshFeed(1, nextNet);
                    }}
                    onFeedPageChange={(nextPage) => {
                      setFeedPage(nextPage);
                      void refreshFeed(nextPage);
                    }}
                    activityEvents={activityEvents}
                    activityPagination={activityPagination}
                    loading={initialLoading || activityLoading}
                    activeCategory={activityCategory}
                    onCategoryChange={(cat) => {
                      setActivityCategory(cat);
                      setActivityPage(1);
                    }}
                    onActivityPageChange={(nextPage) => setActivityPage(nextPage)}
                    onActivityPageSizeChange={(nextSize) => {
                      setActivityPageSize(nextSize);
                      setActivityPage(1);
                    }}
                    onRefreshActivity={() =>
                      void refreshActivity(activityCategory, activityPage, activityPageSize)
                    }
                    onOpenProof={(id) => setProofPullId(id)}
                    onSelectCard={(id) => setBattleCardId(id)}
                    onInspectDuel={(duelId) => void openDuelReplayById(duelId)}
                  />
                )}
              </>
            )}

            {battleCardId && (
              <CardDetailModal
                cardInstanceId={battleCardId}
                viewerWallet={activeWallet}
                onClose={() => {
                  setBattleCardId(null);
                  void refreshAll();
                }}
                onBuyback={handleBuyback}
                onUpdated={() => void refreshAll()}
                onOpenFullPage={openFullItemPage}
              />
            )}

            {packModalOpen && selectedMachine && (
              <PackConnectModal
                machine={selectedMachine}
                quantity={packQuantity}
                onChangeQuantity={(q) => {
                  soundEngine.playClick();
                  setPackQuantity(q);
                }}
                isConnected={isConnected}
                walletAddress={walletAddress}
                busy={ripBusy}
                onOpenConnect={() => void handleOpenConnect()}
                onConfirmBuy={() => {
                  setPackModalOpen(false);
                  void handleRipWithWallet();
                }}
                onOpenLegal={(doc) => {
                  setPackModalOpen(false);
                  openLegalPage(doc);
                }}
                onClose={() => setPackModalOpen(false)}
              />
            )}

            {proofPullId && (
              <ProofModal
                pullId={proofPullId}
                onClose={() => {
                  setProofPullId(null);
                  void refreshAll();
                }}
                onAskScout={(id, prompt) => {
                  setProofPullId(null);
                  openScoutWithPrompt(prompt, id);
                }}
              />
            )}

            {inspectedDuel && (
              <DeckDuelReplayModal
                duel={inspectedDuel}
                viewerWallet={walletAddress}
                isFreshSettlement={false}
                onClose={() => setInspectedDuel(null)}
              />
            )}

            <PromoPassModal
              open={promoModalOpen}
              promoSession={promoSession}
              isPromoSession={isPromoSession}
              isRealWalletConnected={isRealWalletConnected}
              realWalletAddress={walletAddress}
              isAdminWallet={isAdminWallet}
              onActivate={activatePromoPass}
              onExit={exitPromoPass}
              onOpenConnectWallet={() => void handleOpenConnect()}
              onOpenAccountModal={() => void handleOpenAccount()}
              onEnsureWalletSession={ensureWalletSession}
              onSignAdminMessage={signAdminMessage}
              onRefreshAdminEligibility={refreshAdminEligibility}
              onConfigChanged={() => void refreshRuntimeConfig()}
              onClose={() => setPromoModalOpen(false)}
            />

            <PackScoutDrawer
              open={scoutOpen}
              onClose={() => setScoutOpen(false)}
              context={{
                tab: activeSubTab,
                machineId: selectedMachineId,
                wallet: activeWallet || undefined,
                pullId: scoutFocusPullId || proofPullId || itemPageId || undefined,
              }}
              autoSubmitRequest={scoutTrigger}
            />
          </div>
        </main>

        <AppFooter activeLegalDoc={legalDoc} onOpenLegal={openLegalPage} />
      </div>
    </div>
  );
}

export default App;
