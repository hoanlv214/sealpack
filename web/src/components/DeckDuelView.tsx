import { useCallback, useEffect, useRef, useState } from "react";
import {
  History,
  Layers,
  Shield,
  Sparkles,
  Swords,
  Trophy,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import {
  api,
  ApiRequestError,
  type DuelDeckDTO,
  type DuelOpponentOfferDTO,
  type DuelRecordDTO,
  type DuelStandingDTO,
  type PaginationMeta,
  type PullRecord,
} from "../services/api";
import { isValidEvmAddress, shortAddr } from "../services/wallet";
import {
  DAILY_DUEL_MATCH_XP_CAP,
  DAILY_RANKED_RATING_DUEL_CAP,
  generateIdempotencyKey,
  TIER_META,
} from "../utils/deckDuelHelpers";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";
import { DeckBuilderPanel } from "./DeckBuilderPanel";
import { DeckDuelArenaPanel } from "./DeckDuelArenaPanel";
import { DeckDuelReplayModal } from "./DeckDuelReplayModal";
import { PaginationBar } from "./PaginationBar";
import { RulesGuideBox, type RulesGuideItem } from "./RulesGuideBox";

type DuelSubTab = "arena" | "builder" | "history";

interface DeckDuelViewProps {
  walletAddress: string;
  isConnected: boolean;
  isPromoSession?: boolean;
  ownedItems: PullRecord[];
  onOpenConnect: () => void;
  onEnsureSession: () => Promise<string | void>;
  onDuelSettled?: () => void;
}

const DECK_DUEL_RULES: RulesGuideItem[] = [
  {
    label: "Deck Rules (Free, Zero USDC)",
    detail:
      "3 distinct Slab cards within a 10-Star budget (Common 1★, Uncommon 2★, Rare 3★, Epic 4★, Mythic 5★). Verified Arc Slabs AND FREE_DAILY Capsules are both 100% eligible.",
  },
  {
    label: "Faction Triangle & Lane Roles",
    detail:
      "Spark ▶ Nova ▶ Sovereign ▶ Spark (+22% in Lanes 1 & 3, +28% in Lane 2 Tactician; -10% disadvantage softened to -5% in Lane 3 Anchor). Common/Uncommon in Lane 1 Vanguard gain +3 BP.",
  },
  {
    label: "Low-Card Underdog Balance",
    detail:
      "Common and Uncommon cards facing a higher-Star opponent deck gain +2 BP per star gap (up to +4 BP), keeping budget & Daily decks competitive without punishing fair mirrors.",
  },
  {
    label: "Seasonal Challenger Rating & Caps",
    detail:
      "Match XP caps at 3 Ranked duels/UTC day (+First Win bonus); Ranked Rating adjusts up to 5 duels/UTC day and House Bot caps at 1100. Passive Defense losses never deduct Rating.",
  },
  {
    label: "Defense Opt-In Privacy & Replay Verification",
    detail:
      "Async PvP defense is OFF by default. SHA-256 Replay Consistency Verification confirms snapshot, combat log, and hash match deck_duel_v2 rules deterministically (not on-chain/trustless).",
  },
];

export function DeckDuelView({
  walletAddress,
  isConnected,
  isPromoSession = false,
  ownedItems,
  onOpenConnect,
  onEnsureSession,
  onDuelSettled,
}: DeckDuelViewProps) {
  const { activeNetwork } = useNetwork();
  const [subTab, setSubTab] = useState<DuelSubTab>("arena");
  const [savedDeck, setSavedDeck] = useState<DuelDeckDTO | null>(null);
  const [opponents, setOpponents] = useState<DuelOpponentOfferDTO[]>([]);
  const [standings, setStandings] = useState<DuelStandingDTO[]>([]);
  const [viewerStanding, setViewerStanding] = useState<DuelStandingDTO | null>(null);
  const [standingsPage, setStandingsPage] = useState(1);
  const [standingsPagination, setStandingsPagination] = useState<PaginationMeta | null>(null);
  const [standingsLoading, setStandingsLoading] = useState(false);
  const [myDuels, setMyDuels] = useState<DuelRecordDTO[]>([]);
  const [historyPage, setHistoryPage] = useState(1);
  const [historyMode, setHistoryMode] = useState<"ALL" | "RANKED" | "PRACTICE">("ALL");
  const [historyPagination, setHistoryPagination] = useState<PaginationMeta | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [dailyXpRemaining, setDailyXpRemaining] = useState<number>(DAILY_DUEL_MATCH_XP_CAP);
  const [dailyRatingRemaining, setDailyRatingRemaining] = useState<number>(
    DAILY_RANKED_RATING_DUEL_CAP,
  );
  const [loadingOpponents, setLoadingOpponents] = useState(false);
  const [savingDeck, setSavingDeck] = useState(false);
  const [togglingConsent, setTogglingConsent] = useState(false);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [authPromptDeclined, setAuthPromptDeclined] = useState(false);
  const [activeReplay, setActiveReplay] = useState<{
    duel: DuelRecordDTO;
    hint: string | null;
    isFresh: boolean;
  } | null>(null);

  const activeIdemKeyRef = useRef<{ actionKey: string; key: string } | null>(null);
  const reqIdRef = useRef(0);
  const historyReqIdRef = useRef(0);
  const standingsReqIdRef = useRef(0);
  const hasRealWallet = Boolean(isConnected && !isPromoSession && isValidEvmAddress(walletAddress));
  const cleanLower = walletAddress.trim().toLowerCase();

  const myStanding =
    viewerStanding || standings.find((s) => s.wallet.toLowerCase() === cleanLower) || null;

  useEffect(() => {
    setHistoryPage(1);
    setStandingsPage(1);
  }, [activeNetwork, walletAddress]);

  const loadStandingsPage = useCallback(
    async (pageNum: number, expectedReqId?: number) => {
      const stReqId = ++standingsReqIdRef.current;
      setStandingsLoading(true);
      try {
        const res = await api.getDuelStandings({
          seasonId: "S1",
          page: pageNum,
          pageSize: 10,
          wallet: hasRealWallet ? walletAddress : undefined,
        });
        if (stReqId !== standingsReqIdRef.current) return;
        if (expectedReqId !== undefined && expectedReqId !== reqIdRef.current) return;
        setStandings(res.standings || []);
        setStandingsPagination(res.pagination ?? null);
        if (hasRealWallet) {
          setViewerStanding(res.viewerStanding ?? null);
        } else {
          setViewerStanding(null);
        }
      } catch {
        // ignore read failure cleanly
      } finally {
        if (stReqId === standingsReqIdRef.current) {
          setStandingsLoading(false);
        }
      }
    },
    [hasRealWallet, walletAddress],
  );

  const loadHistoryPage = useCallback(
    async (pageNum: number, modeFilter: "ALL" | "RANKED" | "PRACTICE", expectedReqId?: number) => {
      if (!hasRealWallet) {
        setMyDuels([]);
        setHistoryPagination(null);
        return;
      }
      const hReqId = ++historyReqIdRef.current;
      setHistoryLoading(true);
      try {
        const duelsRes = await api.listDuels({
          wallet: walletAddress,
          mode: modeFilter,
          page: pageNum,
          pageSize: 10,
        });
        if (hReqId !== historyReqIdRef.current) return;
        if (expectedReqId !== undefined && expectedReqId !== reqIdRef.current) return;
        const loadedDuels = duelsRes.duels || [];
        setMyDuels(loadedDuels);
        setHistoryPagination(duelsRes.pagination ?? null);
        if (duelsRes.dailySummary) {
          setDailyXpRemaining(duelsRes.dailySummary.dailyXpDuelsRemaining);
          setDailyRatingRemaining(duelsRes.dailySummary.dailyRatingDuelsRemaining);
        } else {
          const todayUtc = new Date().toISOString().slice(0, 10);
          const todayRankedCount = loadedDuels.filter(
            (d) =>
              d.challengerWallet.toLowerCase() === cleanLower &&
              (d.mode === "RANKED_PVP" || d.mode === "RANKED_BOT") &&
              d.playDayUtc === todayUtc,
          ).length;
          setDailyXpRemaining(Math.max(0, DAILY_DUEL_MATCH_XP_CAP - todayRankedCount));
          setDailyRatingRemaining(Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - todayRankedCount));
        }
      } catch {
        // non-blocking
      } finally {
        if (hReqId === historyReqIdRef.current) {
          setHistoryLoading(false);
        }
      }
    },
    [cleanLower, hasRealWallet, walletAddress],
  );

  const loadAllDuelData = useCallback(async (opts?: { hPage?: number; sPage?: number; hMode?: "ALL" | "RANKED" | "PRACTICE" }) => {
    const reqId = ++reqIdRef.current;
    const targetHPage = opts?.hPage ?? historyPage;
    const targetSPage = opts?.sPage ?? standingsPage;
    const targetHMode = opts?.hMode ?? historyMode;
    setLoadingOpponents(true);
    setAuthPromptDeclined(false);
    try {
      if (!hasRealWallet) {
        setSavedDeck(null);
        setOpponents([]);
        setMyDuels([]);
        setHistoryPagination(null);
        setViewerStanding(null);
        setDailyXpRemaining(DAILY_DUEL_MATCH_XP_CAP);
        setDailyRatingRemaining(DAILY_RANKED_RATING_DUEL_CAP);
        await loadStandingsPage(targetSPage, reqId);
        return;
      }
      try {
        await onEnsureSession();
      } catch {
        if (reqId === reqIdRef.current) {
          setAuthPromptDeclined(true);
          setSavedDeck(null);
          setOpponents([]);
          setMyDuels([]);
          setHistoryPagination(null);
          await loadStandingsPage(targetSPage, reqId);
        }
        return;
      }
      if (reqId !== reqIdRef.current) return;
      const [deckRes, oppsRes] = await Promise.all([
        api.getMyDuelDeck(walletAddress),
        api.listDuelOpponents({ wallet: walletAddress, seasonId: "S1" }),
        loadHistoryPage(targetHPage, targetHMode, reqId),
        loadStandingsPage(targetSPage, reqId),
      ]);
      if (reqId !== reqIdRef.current) return;
      setSavedDeck(deckRes.deck);
      setOpponents(oppsRes.opponents || []);
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      await loadStandingsPage(targetSPage, reqId);
      if (err instanceof ApiRequestError && err.status === 401) {
        setAuthPromptDeclined(true);
        return;
      }
      toast.error(friendlyError(err, "Failed to sync Deck Duel arena"));
    } finally {
      if (reqId === reqIdRef.current) {
        setLoadingOpponents(false);
      }
    }
  }, [activeNetwork, hasRealWallet, historyMode, historyPage, loadHistoryPage, loadStandingsPage, onEnsureSession, standingsPage, walletAddress]);

  useEffect(() => {
    activeIdemKeyRef.current = null;
    void loadAllDuelData();
  }, [loadAllDuelData]);

  const handleRefreshOpponents = async () => {
    if (!hasRealWallet) {
      onOpenConnect();
      return;
    }
    setLoadingOpponents(true);
    try {
      await onEnsureSession();
      const res = await api.listDuelOpponents({ wallet: walletAddress, seasonId: "S1" });
      setOpponents(res.opponents || []);
    } catch (err) {
      toast.error(friendlyError(err, "Failed to refresh opponents"));
    } finally {
      setLoadingOpponents(false);
    }
  };

  const handleSaveDeck = async (deckName: string, cardInstanceIds: string[]) => {
    if (!hasRealWallet) {
      onOpenConnect();
      return;
    }
    setSavingDeck(true);
    const toastId = toast.loading("Saving 3-Slab Deck...");
    try {
      await onEnsureSession();
      const res = await api.saveDuelDeck({
        wallet: walletAddress,
        deckName,
        cardInstanceIds,
      });
      setSavedDeck(res.deck);
      toast.success(`Saved "${res.deck.deckName}" (${res.deck.totalStars}★)!`, { id: toastId });
      setSubTab("arena");
      const oppsRes = await api.listDuelOpponents({ wallet: walletAddress, seasonId: "S1" });
      setOpponents(oppsRes.opponents || []);
    } catch (err) {
      toast.error(friendlyError(err, "Could not save deck"), { id: toastId });
    } finally {
      setSavingDeck(false);
    }
  };

  const handleToggleDefenseConsent = async (enabled: boolean) => {
    if (!hasRealWallet) {
      onOpenConnect();
      return;
    }
    setTogglingConsent(true);
    try {
      await onEnsureSession();
      const res = await api.setDefenseConsent({ wallet: walletAddress, enabled });
      setSavedDeck(res.deck);
      toast.success(
        res.deck.isDefenseEligible
          ? "Defense PvP Opt-In enabled. Other collectors can challenge your Ghost Deck."
          : "Defense PvP Opt-In disabled immediately.",
      );
    } catch (err) {
      toast.error(friendlyError(err, "Failed to update Defense Opt-In"));
    } finally {
      setTogglingConsent(false);
    }
  };

  const executePlay = async (
    actionKey: string,
    payload: {
      mode: "RANKED" | "PRACTICE";
      matchOfferToken?: string;
      usesLoaner?: boolean;
    },
  ) => {
    if (!hasRealWallet) {
      onOpenConnect();
      return;
    }
    if (!activeIdemKeyRef.current || activeIdemKeyRef.current.actionKey !== actionKey) {
      activeIdemKeyRef.current = { actionKey, key: generateIdempotencyKey() };
    }
    const idemKey = activeIdemKeyRef.current.key;
    setPlayingKey(actionKey);
    const toastId = toast.loading("Resolving 3-Lane Deck Duel...");
    try {
      await onEnsureSession();
      const res = await api.playDeckDuel(
        {
          wallet: walletAddress,
          mode: payload.mode,
          matchOfferToken: payload.matchOfferToken,
          usesLoaner: payload.usesLoaner,
          seasonId: "S1",
        },
        idemKey,
      );
      activeIdemKeyRef.current = null;
      setDailyXpRemaining(res.dailyXpDuelsRemaining);
      setDailyRatingRemaining(res.dailyRatingDuelsRemaining);
      setActiveReplay({
        duel: res.duel,
        hint: res.deckAdvisorHint || null,
        isFresh: !res.idempotentReplay,
      });

      const outcomeLabel =
        res.duel.outcome === "CHALLENGER_WIN"
          ? "Victory"
          : res.duel.outcome === "DEFENDER_WIN"
            ? "Defeat"
            : "Draw";
      toast.success(
        `${outcomeLabel} (${res.duel.challengerLaneWins}–${res.duel.defenderLaneWins}) · +${res.duel.xpAwarded} XP`,
        { id: toastId },
      );

      setHistoryPage(1);
      await loadAllDuelData({ hPage: 1, sPage: standingsPage, hMode: historyMode });
      onDuelSettled?.();
    } catch (err) {
      // Preserve idempotency key on transient network/5xx errors so retry safely returns or completes the same duel;
      // clear only when the server returned a terminal 4xx validation/cooldown error.
      if (err instanceof ApiRequestError && err.status >= 400 && err.status < 500) {
        activeIdemKeyRef.current = null;
      }
      if (err instanceof ApiRequestError) {
        if (err.code === "CHALLENGER_DECK_INVALIDATED") {
          toast.error("Your active deck has an ineligible Slab. Please update your lineup.", {
            id: toastId,
          });
          await loadAllDuelData();
          onDuelSettled?.();
          setSubTab("builder");
          return;
        }
        if (
          err.code === "DEFENDER_DECK_STALE" ||
          err.code === "DEFENDER_DEFENSE_DISABLED" ||
          err.code === "OPPONENT_DAILY_COOLDOWN"
        ) {
          toast.error(err.message, { id: toastId });
          await handleRefreshOpponents();
          return;
        }
      }
      toast.error(friendlyError(err, "Deck Duel failed"), { id: toastId });
    } finally {
      setPlayingKey(null);
    }
  };

  return (
    <section className="ax-page" data-testid="deck-duel-view">
      {/* Page Header */}
      <header className="ax-head">
        <div className="ax-head-text">
          <span className="ax-eyebrow">
            <Shield size={12} />
            <span>FREE COLLECTIBLE STRATEGY · $0 USDC · DECK DUEL V2</span>
          </span>
          <h1 className="ax-title">3-Slab Deck Duel</h1>
          <p className="ax-sub">
            Put your vaulted Slabs &amp; Daily Capsule pulls to work in deterministic 3-lane async duels.
            Zero entry fee — climb Seasonal Challenger Rating and earn daily Collector XP.
          </p>
        </div>

        <div className="ax-kpis">
          <div className="ax-kpi is-accent">
            <span>Rating (S1)</span>
            <strong>{myStanding?.rating ?? 1000}</strong>
          </div>
          <div className="ax-kpi">
            <span>Daily XP Duels</span>
            <strong>
              {dailyXpRemaining}/{DAILY_DUEL_MATCH_XP_CAP}
            </strong>
          </div>
          <div className="ax-kpi">
            <span>Rating Duels</span>
            <strong>
              {dailyRatingRemaining}/{DAILY_RANKED_RATING_DUEL_CAP}
            </strong>
          </div>
        </div>
      </header>

      <RulesGuideBox
        title="How 3-Slab Deck Duel Works"
        summary="3 Slabs (<=10★ cap) battle across Vanguard, Tactician & Anchor lanes using faction multipliers + Binder Mastery."
        rules={DECK_DUEL_RULES}
        tip="New players with fewer than 3 Slabs can try Starter Loaner Practice immediately at $0."
        testId="deck-duel-rules-box"
      />

      {/* Promo Pass, Disconnected, or Declined Signature Banner */}
      {(!hasRealWallet || authPromptDeclined) ? (
        <div className="panel dd-auth-banner" data-testid="deck-duel-auth-banner">
          <div className="grid gap-1">
            <strong className="text-[14.5px] text-white">
              {isPromoSession
                ? "Promo Pass is Demo-Only — Connect a Real Wallet for Deck Duel"
                : authPromptDeclined
                  ? "Wallet Signature Session Required for Arena & Deck Builder"
                  : "Connect Your Wallet to Build a 3-Slab Deck"}
            </strong>
            <p className="m-0 text-[12.5px] text-slate-300">
              {isPromoSession
                ? "Deck Duel uses real Vault ownership & Daily Capsules and requires a signed wallet session ($0 gas, $0 USDC)."
                : authPromptDeclined
                  ? "Authorize the free off-chain wallet signature ($0 gas) to load your deck, challenge opponents, and earn Collector XP."
                  : "Sign in cleanly with your wallet to equip Slabs from your Binder, try Starter Loaner Practice, or challenge Ranked Ghost Decks."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (authPromptDeclined && hasRealWallet) {
                void loadAllDuelData();
              } else {
                onOpenConnect();
              }
            }}
            className="btn btn-primary btn-sm min-h-[42px]"
            data-testid="duel-connect-wallet-btn"
          >
            <Wallet size={14} />
            <span>
              {isPromoSession
                ? "Connect Real Wallet"
                : authPromptDeclined && hasRealWallet
                  ? "Sign In & Retry"
                  : "Connect Wallet"}
            </span>
          </button>
        </div>
      ) : null}

      {/* Internal Segmented Tabs */}
      <div className="ax-toolbar">
        <div className="ax-seg" role="tablist" aria-label="Deck Duel sections">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "arena"}
            data-testid="duel-subtab-arena"
            className={cn("ax-seg-btn", subTab === "arena" && "is-active")}
            onClick={() => setSubTab("arena")}
          >
            <Swords size={13} />
            <span>Arena</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "builder"}
            data-testid="duel-subtab-builder"
            className={cn("ax-seg-btn", subTab === "builder" && "is-active")}
            onClick={() => setSubTab("builder")}
          >
            <Layers size={13} />
            <span>Deck Builder</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "history"}
            data-testid="duel-subtab-history"
            className={cn("ax-seg-btn", subTab === "history" && "is-active")}
            onClick={() => setSubTab("history")}
          >
            <History size={13} />
            <span>History &amp; Standings</span>
          </button>
        </div>
      </div>

      {/* Main Active Panel */}
      {subTab === "arena" && !hasRealWallet ? (
        <div className="panel grid gap-3" data-testid="duel-arena-disconnected">
          <h3 className="m-0 text-[15px] font-extrabold text-white flex items-center gap-2">
            <Swords size={16} className="text-[#c7f284]" />
            <span>Arena · Instant Async Ghost PvP &amp; Practice</span>
          </h3>
          <p className="m-0 text-[13px] text-slate-300">
            Connect a real wallet to scout daily Ranked opponents (using Partial Intel on Lane 1), challenge the Sentinel Bot, or test any faction combination with free Starter Loaner Slabs in Practice mode.
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onOpenConnect} className="btn btn-primary btn-sm">
              <Wallet size={14} />
              <span>{isPromoSession ? "Connect Real Wallet" : "Connect Wallet to Enter Arena"}</span>
            </button>
            <button type="button" onClick={() => setSubTab("history")} className="btn btn-sm">
              <Trophy size={14} />
              <span>View Season S1 Ladder</span>
            </button>
          </div>
        </div>
      ) : null}

      {subTab === "builder" && !hasRealWallet ? (
        <div className="panel grid gap-3" data-testid="duel-builder-disconnected">
          <h3 className="m-0 text-[15px] font-extrabold text-white flex items-center gap-2">
            <Layers size={16} className="text-[#c7f284]" />
            <span>3-Slab Deck Builder (10★ Budget)</span>
          </h3>
          <p className="m-0 text-[13px] text-slate-300">
            Equip 3 distinct Slabs from your Vault or Daily Capsule pulls into Vanguard (Lane 1), Tactician (Lane 2), and Anchor (Lane 3). Connect a real wallet to save your deck and configure Defense PvP opt-in.
          </p>
          <div>
            <button type="button" onClick={onOpenConnect} className="btn btn-primary btn-sm">
              <Wallet size={14} />
              <span>{isPromoSession ? "Connect Real Wallet" : "Connect Wallet to Build Deck"}</span>
            </button>
          </div>
        </div>
      ) : null}

      {subTab === "arena" && hasRealWallet ? (
        <DeckDuelArenaPanel
          savedDeck={savedDeck}
          opponents={opponents}
          standing={myStanding}
          dailyXpRemaining={dailyXpRemaining}
          dailyRatingRemaining={dailyRatingRemaining}
          loadingOpponents={loadingOpponents}
          playingKey={playingKey}
          onRefreshOpponents={() => void handleRefreshOpponents()}
          onPlayRanked={(offer) =>
            void executePlay(offer.offerId, {
              mode: "RANKED",
              matchOfferToken: offer.matchOfferToken,
            })
          }
          onPlayPractice={(usesLoaner) =>
            void executePlay(usesLoaner ? "practice-loaner" : "practice-deck", {
              mode: "PRACTICE",
              usesLoaner,
            })
          }
          onEditDeck={() => setSubTab("builder")}
        />
      ) : null}

      {subTab === "builder" && hasRealWallet ? (
        <DeckBuilderPanel
          ownedItems={ownedItems}
          savedDeck={savedDeck}
          saving={savingDeck}
          togglingConsent={togglingConsent}
          onSaveDeck={handleSaveDeck}
          onToggleDefenseConsent={handleToggleDefenseConsent}
          onJumpToPractice={() => setSubTab("arena")}
        />
      ) : null}

      {(subTab === "history" || !hasRealWallet) ? (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5" data-testid="duel-history-and-standings">
          {/* Player Duel History */}
          {hasRealWallet ? (
            <div className="panel grid gap-3 content-start">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="m-0 text-[14.5px] font-extrabold text-white flex items-center gap-2">
                  <History size={15} className="text-[#c7f284]" />
                  <span>My Recent Duels ({historyPagination?.total ?? myDuels.length})</span>
                </h3>
                <div className="flex flex-wrap gap-1">
                  {(["ALL", "RANKED", "PRACTICE"] as const).map((m) => (
                    <button
                      key={m}
                      type="button"
                      data-testid={`duel-history-mode-${m.toLowerCase()}`}
                      onClick={() => {
                        setHistoryMode(m);
                        setHistoryPage(1);
                      }}
                      className={cn("btn btn-sm", historyMode === m && "btn-primary")}
                    >
                      {m === "ALL" ? "All" : m === "RANKED" ? "Ranked" : "Practice"}
                    </button>
                  ))}
                </div>
              </div>
              {myDuels.length === 0 ? (
                <div className="py-6 text-center text-[12.5px] text-slate-400">
                  {historyMode === "ALL"
                    ? "No duels played yet. Start a Ranked match or Practice Loaner duel in the Arena!"
                    : `No ${historyMode.toLowerCase()} duels recorded yet.`}
                </div>
              ) : (
                <div
                  className="grid gap-2"
                  style={historyLoading ? { opacity: 0.65, transition: "opacity 150ms ease" } : undefined}
                >
                  {myDuels.map((d) => {
                    const isChal = d.challengerWallet.toLowerCase() === cleanLower;
                    const youWon =
                      (isChal && d.outcome === "CHALLENGER_WIN") ||
                      (!isChal && d.outcome === "DEFENDER_WIN");
                    const isDraw = d.outcome === "DRAW";
                    const opp = isChal ? d.defenderWallet : d.challengerWallet;
                    return (
                      <button
                        key={d.duelId}
                        type="button"
                        data-testid={`duel-history-row-${d.duelId}`}
                        onClick={() =>
                          setActiveReplay({ duel: d, hint: null, isFresh: false })
                        }
                        className="dd-history-row text-left"
                      >
                        <div className="grid gap-0.5 min-w-0">
                          <div className="flex items-center gap-2">
                            <span
                              className={cn(
                                "mono text-[10.5px] font-extrabold",
                                youWon
                                  ? "text-[#c7f284]"
                                  : isDraw
                                    ? "text-amber-300"
                                    : "text-rose-400",
                              )}
                            >
                              {youWon ? "WIN" : isDraw ? "DRAW" : "LOSS"}
                            </span>
                            <span className="mono text-[11px] text-slate-300">
                              {d.mode}
                              {d.usesLoaner ? " · LOANER" : ""}
                            </span>
                            <span className="mono text-[11px] text-white">
                              vs {d.defenderIsBot ? "Sentinel Bot" : shortAddr(opp)}
                            </span>
                          </div>
                          <div className="mono text-[10.5px] text-slate-400">
                            Lanes {d.challengerLaneWins}–{d.defenderLaneWins} ·{" "}
                            {new Date(d.createdAt).toLocaleString()}
                          </div>
                        </div>

                        <div className="mono text-[11.5px] font-bold text-right shrink-0">
                          {d.ratingApplied ? (
                            <span
                              className={
                                d.ratingDelta > 0
                                  ? "text-[#c7f284]"
                                  : d.ratingDelta < 0
                                    ? "text-rose-400"
                                    : "text-slate-300"
                              }
                            >
                              {d.ratingDelta > 0 ? `+${d.ratingDelta}` : d.ratingDelta} Rtg
                            </span>
                          ) : (
                            <span className="text-slate-400">Replay</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}

              {historyPagination ? (
                <PaginationBar
                  variant="compact"
                  page={historyPagination.page}
                  pageSize={historyPagination.pageSize}
                  total={historyPagination.total}
                  totalPages={historyPagination.totalPages}
                  hasNext={historyPagination.hasNext}
                  hasPrev={historyPagination.hasPrev}
                  loading={historyLoading}
                  itemLabel="duels"
                  testIdPrefix="duel-history-pagination"
                  onPageChange={(next) => setHistoryPage(next)}
                />
              ) : null}
            </div>
          ) : null}

          {/* Season S1 Standings */}
          <div className={cn("panel grid gap-3 content-start", !hasRealWallet && "lg:col-span-2")}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="m-0 text-[14.5px] font-extrabold text-white flex items-center gap-2">
                <Trophy size={15} className="text-amber-400" />
                <span>Season S1 Standings ({standingsPagination?.total ?? standings.length})</span>
              </h3>
              <span className="mono text-[10.5px] text-slate-400">Seasonal Challenger Rating</span>
            </div>

            {standings.length === 0 ? (
              <div className="py-6 text-center text-[12.5px] text-slate-400">
                No Ranked Deck Duels settled yet this season. Be the first on the ladder!
              </div>
            ) : (
              <div
                className="overflow-x-auto"
                style={standingsLoading ? { opacity: 0.65, transition: "opacity 150ms ease" } : undefined}
              >
                <table className="ax-table" data-testid="duel-standings-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>DUELIST</th>
                      <th>TIER</th>
                      <th>RATING</th>
                      <th>W / L / D</th>
                      <th className="is-right">DEFENSES</th>
                    </tr>
                  </thead>
                  <tbody>
                    {standings.map((st, i) => {
                      const tier = TIER_META[st.tier];
                      const isYou = hasRealWallet && st.wallet.toLowerCase() === cleanLower;
                      const displayRank = st.rank ?? (standingsPage - 1) * 10 + i + 1;
                      return (
                        <tr key={st.wallet} className={cn(isYou && "is-you")}>
                          <td className="mono font-bold">#{displayRank}</td>
                          <td className="mono">
                            {shortAddr(st.wallet)}{" "}
                            {isYou ? <span className="ax-chip is-you">YOU</span> : null}
                          </td>
                          <td>
                            <span
                              className="mono text-[10px] font-bold px-2 py-0.5 rounded-full border"
                              style={{
                                color: tier.color,
                                background: tier.bg,
                                borderColor: tier.border,
                              }}
                            >
                              {tier.label}
                            </span>
                          </td>
                          <td className="mono font-extrabold text-[#c7f284] tabular-nums">
                            {st.rating}
                          </td>
                          <td className="mono tabular-nums">
                            {st.wins}/{st.losses}/{st.draws}
                          </td>
                          <td className="mono is-right tabular-nums">{st.defensesWon}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {standingsPagination ? (
              <PaginationBar
                variant="compact"
                page={standingsPagination.page}
                pageSize={standingsPagination.pageSize}
                total={standingsPagination.total}
                totalPages={standingsPagination.totalPages}
                hasNext={standingsPagination.hasNext}
                hasPrev={standingsPagination.hasPrev}
                loading={standingsLoading}
                itemLabel="duelists"
                testIdPrefix="duel-standings-pagination"
                onPageChange={(next) => setStandingsPage(next)}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      {activeReplay ? (
        <DeckDuelReplayModal
          duel={activeReplay.duel}
          viewerWallet={walletAddress}
          deckAdvisorHint={activeReplay.hint}
          isFreshSettlement={activeReplay.isFresh}
          onClose={() => setActiveReplay(null)}
          onEditDeck={
            hasRealWallet
              ? () => {
                  setActiveReplay(null);
                  setSubTab("builder");
                }
              : undefined
          }
          onRematchPractice={
            hasRealWallet
              ? () => {
                  const wasLoaner =
                    activeReplay.duel.usesLoaner &&
                    activeReplay.duel.challengerWallet.toLowerCase() === cleanLower;
                  setActiveReplay(null);
                  void executePlay(
                    wasLoaner ? "practice-loaner" : "practice-deck",
                    { mode: "PRACTICE", usesLoaner: wasLoaner },
                  );
                }
              : undefined
          }
        />
      ) : null}
    </section>
  );
}
