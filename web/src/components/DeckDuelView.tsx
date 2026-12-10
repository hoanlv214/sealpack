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
import {
  api,
  ApiRequestError,
  type DuelDeckDTO,
  type DuelOpponentOfferDTO,
  type DuelRecordDTO,
  type DuelStandingDTO,
  type PullRecord,
} from "../services/api";
import { shortAddr } from "../services/wallet";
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
  const [subTab, setSubTab] = useState<DuelSubTab>("arena");
  const [savedDeck, setSavedDeck] = useState<DuelDeckDTO | null>(null);
  const [opponents, setOpponents] = useState<DuelOpponentOfferDTO[]>([]);
  const [standings, setStandings] = useState<DuelStandingDTO[]>([]);
  const [myDuels, setMyDuels] = useState<DuelRecordDTO[]>([]);
  const [dailyXpRemaining, setDailyXpRemaining] = useState<number>(DAILY_DUEL_MATCH_XP_CAP);
  const [dailyRatingRemaining, setDailyRatingRemaining] = useState<number>(
    DAILY_RANKED_RATING_DUEL_CAP,
  );
  const [loadingOpponents, setLoadingOpponents] = useState(false);
  const [savingDeck, setSavingDeck] = useState(false);
  const [togglingConsent, setTogglingConsent] = useState(false);
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [activeReplay, setActiveReplay] = useState<{
    duel: DuelRecordDTO;
    hint: string | null;
    isFresh: boolean;
  } | null>(null);

  const activeIdemKeyRef = useRef<{ actionKey: string; key: string } | null>(null);
  const hasRealWallet = Boolean(isConnected && !isPromoSession && /^0x[0-9a-fA-F]{40}$/.test(walletAddress));
  const cleanLower = walletAddress.trim().toLowerCase();

  const myStanding =
    standings.find((s) => s.wallet.toLowerCase() === cleanLower) || null;

  const loadPublicStandings = useCallback(async () => {
    try {
      const res = await api.getDuelStandings({ seasonId: "S1", limit: 50 });
      setStandings(res.standings || []);
    } catch {
      // ignore read failure cleanly
    }
  }, []);

  const loadAllDuelData = useCallback(async () => {
    setLoadingOpponents(true);
    try {
      if (!hasRealWallet) {
        setSavedDeck(null);
        setOpponents([]);
        setMyDuels([]);
        await loadPublicStandings();
        return;
      }
      await onEnsureSession();
      const [deckRes, oppsRes, duelsRes, standingsRes] = await Promise.all([
        api.getMyDuelDeck(walletAddress),
        api.listDuelOpponents({ wallet: walletAddress, seasonId: "S1" }),
        api.listDuels({ wallet: walletAddress, limit: 25 }),
        api.getDuelStandings({ seasonId: "S1", limit: 50 }),
      ]);
      setSavedDeck(deckRes.deck);
      setOpponents(oppsRes.opponents || []);
      setMyDuels(duelsRes.duels || []);
      setStandings(standingsRes.standings || []);
    } catch (err) {
      await loadPublicStandings();
      if (err instanceof ApiRequestError && err.status === 401) return;
      toast.error(friendlyError(err, "Failed to sync Deck Duel arena"));
    } finally {
      setLoadingOpponents(false);
    }
  }, [hasRealWallet, loadPublicStandings, onEnsureSession, walletAddress]);

  useEffect(() => {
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

      await loadAllDuelData();
      onDuelSettled?.();
    } catch (err) {
      activeIdemKeyRef.current = null;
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

      {/* Promo Pass or Disconnected Onboarding Banner */}
      {!hasRealWallet ? (
        <div className="panel dd-auth-banner" data-testid="deck-duel-auth-banner">
          <div className="grid gap-1">
            <strong className="text-[14.5px] text-white">
              {isPromoSession
                ? "Promo Pass is Demo-Only — Connect a Real Wallet for Deck Duel"
                : "Connect Your Wallet to Build a 3-Slab Deck"}
            </strong>
            <p className="m-0 text-[12.5px] text-slate-300">
              {isPromoSession
                ? "Deck Duel uses real Vault ownership & Daily Capsules and requires a signed wallet session ($0 gas, $0 USDC)."
                : "Sign in cleanly with your wallet to equip Slabs from your Binder, try Starter Loaner Practice, or challenge Ranked Ghost Decks."}
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenConnect}
            className="btn btn-primary btn-sm min-h-[42px]"
            data-testid="duel-connect-wallet-btn"
          >
            <Wallet size={14} />
            <span>{isPromoSession ? "Connect Real Wallet" : "Connect Wallet"}</span>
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
            <div className="panel grid gap-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="m-0 text-[14.5px] font-extrabold text-white flex items-center gap-2">
                  <History size={15} className="text-[#c7f284]" />
                  <span>My Recent Duels ({myDuels.length})</span>
                </h3>
              </div>
              {myDuels.length === 0 ? (
                <div className="py-6 text-center text-[12.5px] text-slate-400">
                  No duels played yet. Start a Ranked match or Practice Loaner duel in the Arena!
                </div>
              ) : (
                <div className="grid gap-2">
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
            </div>
          ) : null}

          {/* Season S1 Standings */}
          <div className={cn("panel grid gap-3", !hasRealWallet && "lg:col-span-2")}>
            <div className="flex items-center justify-between gap-2">
              <h3 className="m-0 text-[14.5px] font-extrabold text-white flex items-center gap-2">
                <Trophy size={15} className="text-amber-400" />
                <span>Season S1 Standings ({standings.length})</span>
              </h3>
              <span className="mono text-[10.5px] text-slate-400">Seasonal Challenger Rating</span>
            </div>

            {standings.length === 0 ? (
              <div className="py-6 text-center text-[12.5px] text-slate-400">
                No Ranked Deck Duels settled yet this season. Be the first on the ladder!
              </div>
            ) : (
              <div className="overflow-x-auto">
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
                      return (
                        <tr key={st.wallet} className={cn(isYou && "is-you")}>
                          <td className="mono font-bold">#{i + 1}</td>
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
          </div>
        </div>
      ) : null}

      {activeReplay ? (
        <DeckDuelReplayModal
          duel={activeReplay.duel}
          deckAdvisorHint={activeReplay.hint}
          isFreshSettlement={activeReplay.isFresh}
          onClose={() => setActiveReplay(null)}
          onEditDeck={() => {
            setActiveReplay(null);
            setSubTab("builder");
          }}
          onRematchPractice={
            hasRealWallet
              ? () => {
                  const wasLoaner = activeReplay.duel.usesLoaner;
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
