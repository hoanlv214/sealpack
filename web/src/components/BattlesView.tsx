import { useEffect, useMemo, useState } from "react";
import { Bot, CheckCircle2, Crown, Flame, Plus, ShieldCheck, Swords, Users, Wallet } from "lucide-react";
import type {
  BattleCounts,
  BattleDetail,
  BattleMode,
  BattleWinRule,
  MachineSummary,
  PaginationMeta,
  TreasuryStatus,
} from "../services/api";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";
import { CardSlab } from "./CardArtwork";
import { PaginationBar } from "./PaginationBar";
import { RulesGuideBox } from "./RulesGuideBox";
import { BattlesSkeleton } from "./SkeletonScreens";

interface BattlesViewProps {
  machines: MachineSummary[];
  battles: BattleDetail[];
  battlesPagination?: PaginationMeta | null;
  battlesCounts?: BattleCounts | null;
  statusFilter?: "ALL" | "OPEN" | "SETTLED";
  onStatusFilterChange?: (status: "ALL" | "OPEN" | "SETTLED") => void;
  onPageChange?: (page: number) => void;
  listLoading?: boolean;
  loading?: boolean;
  walletAddress: string;
  treasury: TreasuryStatus | null;
  isConnected: boolean;
  onCreateBattle: (params: {
    machineId: "spark" | "nova" | "sovereign";
    mode: BattleMode;
    winRule: BattleWinRule;
    packsPerPlayer: number;
    fillWithBot: boolean;
    entryCostUsdc: number;
  }) => Promise<BattleDetail>;
  onJoinBattle: (battle: BattleDetail) => Promise<BattleDetail>;
  onFillBots: (battleId: string) => Promise<BattleDetail>;
  onSelectCard: (cardInstanceId: string) => void;
  onOpenConnect?: () => void;
  isPromoSession?: boolean;
}

const MODE_PLAYERS: Record<BattleMode, number> = { "1V1": 2, "3P": 3, "4P": 4 };

function statusChipClass(status: BattleDetail["status"]) {
  return status === "SETTLED" ? "is-ok" : "is-warn";
}

type TieBreakInfo =
  | { kind: "NONE" }
  | { kind: "SINGLE_CARD"; tiedFmv: number; winnerBestCardFmv: number; tiedCount: number }
  | { kind: "SEED_HASH"; tiedFmv: number; tiedCount: number };

function detectBattleTieBreak(battle: BattleDetail | null): TieBreakInfo {
  if (!battle || battle.status !== "SETTLED" || battle.winnerSeat === null || battle.participants.length < 2) {
    return { kind: "NONE" };
  }
  const winner = battle.participants.find((p) => p.seatIndex === battle.winnerSeat);
  if (!winner) return { kind: "NONE" };

  const tiedOnTotal = battle.participants.filter(
    (p) => Math.abs(p.totalFmvUsdc - winner.totalFmvUsdc) < 1e-6,
  );
  if (tiedOnTotal.length <= 1) return { kind: "NONE" };

  const seatBest = (seatIdx: number): number => {
    const cards = battle.rounds.filter((r) => r.seatIndex === seatIdx).map((r) => r.cardFmvUsdc);
    if (cards.length === 0) return 0;
    return battle.winRule === "HIGHEST_FMV" ? Math.max(...cards) : Math.min(...cards);
  };

  const winnerBest = seatBest(winner.seatIndex);
  const stillTied = tiedOnTotal.filter((p) => Math.abs(seatBest(p.seatIndex) - winnerBest) < 1e-6);
  if (stillTied.length === 1) {
    return {
      kind: "SINGLE_CARD",
      tiedFmv: winner.totalFmvUsdc,
      winnerBestCardFmv: winnerBest,
      tiedCount: tiedOnTotal.length,
    };
  }
  return {
    kind: "SEED_HASH",
    tiedFmv: winner.totalFmvUsdc,
    tiedCount: stillTied.length,
  };
}

export function BattlesView({
  machines,
  battles,
  battlesPagination,
  battlesCounts,
  statusFilter = "ALL",
  onStatusFilterChange,
  onPageChange,
  listLoading = false,
  loading = false,
  walletAddress,
  treasury: _treasury,
  isConnected,
  onCreateBattle,
  onJoinBattle,
  onFillBots,
  onSelectCard,
  onOpenConnect,
  isPromoSession = false,
}: BattlesViewProps) {
  const [machineId, setMachineId] = useState<"spark" | "nova" | "sovereign">("spark");
  const [mode, setMode] = useState<BattleMode>("1V1");
  const [winRule, setWinRule] = useState<BattleWinRule>("HIGHEST_FMV");
  const [packsPerPlayer, setPacksPerPlayer] = useState<number>(1);
  const [selectedBattleId, setSelectedBattleId] = useState<string | null>(null);
  const [pinnedBattle, setPinnedBattle] = useState<BattleDetail | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const activeMachine = useMemo(
    () => machines.find((m) => m.config.id === machineId) || machines[0],
    [machines, machineId],
  );

  const entryCostUsdc = useMemo(() => {
    const price = activeMachine?.config.packPriceUsdc ?? 0.05;
    return Number((price * packsPerPlayer).toFixed(4));
  }, [activeMachine, packsPerPlayer]);

  const activeBattle = useMemo(() => {
    if (selectedBattleId) {
      const found = battles.find((b) => b.battleId === selectedBattleId);
      if (found) return found;
      if (pinnedBattle && pinnedBattle.battleId === selectedBattleId) return pinnedBattle;
    }
    return battles[0] || pinnedBattle || null;
  }, [battles, pinnedBattle, selectedBattleId]);

  const tieBreakInfo = useMemo(() => detectBattleTieBreak(activeBattle), [activeBattle]);

  useEffect(() => {
    if (!selectedBattleId && battles.length > 0) {
      setSelectedBattleId(battles[0].battleId);
      setPinnedBattle(battles[0]);
      return;
    }
    if (selectedBattleId) {
      const latest = battles.find((b) => b.battleId === selectedBattleId);
      if (latest) setPinnedBattle(latest);
    }
  }, [battles, selectedBattleId]);

  const hasWallet = Boolean(isConnected && walletAddress);
  const cleanWalletLower = walletAddress.trim().toLowerCase();

  const run = async (key: string, fn: () => Promise<BattleDetail>, fallback: string) => {
    setErrorMsg("");
    setBusyAction(key);
    try {
      const res = await fn();
      setSelectedBattleId(res.battleId);
      setPinnedBattle(res);
    } catch (err) {
      setErrorMsg(friendlyError(err, fallback));
    } finally {
      setBusyAction(null);
    }
  };

  const handleCreate = (fillWithBot: boolean) =>
    run(
      fillWithBot ? "create-bot" : "create-pvp",
      () =>
        onCreateBattle({ machineId, mode, winRule, packsPerPlayer, fillWithBot, entryCostUsdc }),
      "Could not create battle.",
    );

  const handleJoin = (battle: BattleDetail) =>
    run(`join:${battle.battleId}`, () => onJoinBattle(battle), "Could not join battle.");

  const handleFill = (battleId: string) =>
    run(`fill:${battleId}`, () => onFillBots(battleId), "Could not fill battle with House Bot.");

  const openCount = battlesCounts?.open ?? battles.filter((b) => b.status === "OPEN").length;
  const settledCount = battlesCounts?.settled ?? battles.filter((b) => b.status === "SETTLED").length;

  if (loading && machines.length === 0 && battles.length === 0) {
    return <BattlesSkeleton />;
  }

  return (
    <section className="ax-page" data-testid="battles-view">
      <header className="ax-head">
        <div className="ax-head-text">
          <span className="ax-eyebrow">
            <Swords size={12} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>P1 Pack Battles · Winner Takes All</span>
          </span>
          <h1 className="ax-title">SealPack Arena</h1>
          <p className="ax-sub">
            Duel collectors or challenge the House Bot on Walrus-sealed pools. Every battle writes append-only{" "}
            <code>REVEALED</code> and <code>BATTLE_WON_TRANSFER</code> custody events in Neon.
          </p>
        </div>
        <div className="ax-kpis">
          <div className="ax-kpi">
            <span>Open</span>
            <strong>{openCount}</strong>
          </div>
          <div className="ax-kpi">
            <span>Settled</span>
            <strong>{settledCount}</strong>
          </div>
          <div className="ax-kpi">
            <span>Pay mode</span>
            <strong>{isPromoSession ? "Promo Pass (Demo)" : hasWallet ? "Arc Wallet" : "Wallet Required"}</strong>
          </div>
        </div>
      </header>

      <RulesGuideBox
        testId="battles-rules-guide"
        title="Pack Battles Rules & Tie-Breaker"
        summary="Winner takes all pulled cards. Ties break by best single card, then deterministic SHA-256(battleSeed:tie)."
        rules={[
          {
            label: "Mode, Packs & Isolation",
            detail:
              "Choose 1V1 (2 seats), 3P, or 4P and 1–3 packs per seat. Every seat pays the same entry; Real USDC and Sponsored Demo lobbies never mix.",
          },
          {
            label: "Highest FMV vs Lowest FMV",
            detail:
              "Highest FMV awards the win to the seat with the highest total pulled card value. Lowest FMV flips it: the lowest total FMV wins.",
          },
          {
            label: "Winner Takes All",
            detail:
              "All cards drawn across every seat transfer to the winner's Collection Vault. Only cards funded by paid Real USDC human seats remain eligible for Instant Buyback.",
          },
          {
            label: "3-Step Deterministic Tie-Breaker",
            detail:
              "1) Total FMV → 2) Best single card FMV (or lowest single card in Lowest FMV) → 3) BigInt(0x + SHA-256(battleSeed + ':tie')) % tiedSeats picks cleanly with zero bias.",
          },
        ]}
        tip="Every battleSeed and pulled slot is anchored on Walrus so anyone can independently verify how ties are broken."
      />

      {/* Create Battle */}
      <div className="ax-panel" data-testid="battle-create-panel">
        <div className="ax-panel-head">
          <div className="ax-panel-title">
            <Plus size={16} style={{ color: "var(--primary)", flex: "none" }} />
            <span>Launch New Pack Battle</span>
          </div>
          <div className="ax-meta">
            Entry <strong style={{ color: "var(--primary)" }}>${entryCostUsdc.toFixed(2)}</strong> / seat ·{" "}
            {MODE_PLAYERS[mode]} seats · {MODE_PLAYERS[mode] * packsPerPlayer} cards in pot
          </div>
        </div>

        <div className="ax-config">
          <div>
            <div className="ax-label">1 · Machine</div>
            <div className="ax-seg">
              {(["spark", "nova", "sovereign"] as const).map((id) => {
                const m = machines.find((x) => x.config.id === id);
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`battle-machine-${id}`}
                    className={cn("ax-seg-btn", machineId === id && "is-active")}
                    onClick={() => setMachineId(id)}
                  >
                    <span>
                      {id.charAt(0).toUpperCase() + id.slice(1)}
                      {m ? ` · $${m.config.packPriceUsdc.toFixed(2)}` : ""}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="ax-label">2 · Players</div>
            <div className="ax-seg">
              {(["1V1", "3P", "4P"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  data-testid={`battle-mode-${m}`}
                  className={cn("ax-seg-btn", mode === m && "is-active")}
                  onClick={() => setMode(m)}
                >
                  <span>{m === "1V1" ? "1v1" : m}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="ax-label">3 · Packs / seat</div>
            <div className="ax-seg">
              {[1, 3].map((n) => (
                <button
                  key={n}
                  type="button"
                  data-testid={`battle-packs-${n}`}
                  className={cn("ax-seg-btn", packsPerPlayer === n && "is-active")}
                  onClick={() => setPacksPerPlayer(n)}
                >
                  <span>{n === 1 ? "1 pack" : `${n} packs`}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="ax-label">4 · Win rule</div>
            <div className="ax-seg">
              <button
                type="button"
                data-testid="battle-rule-highest"
                className={cn("ax-seg-btn", winRule === "HIGHEST_FMV" && "is-active")}
                onClick={() => setWinRule("HIGHEST_FMV")}
              >
                <span>Highest FMV</span>
              </button>
              <button
                type="button"
                data-testid="battle-rule-lowest"
                className={cn("ax-seg-btn", winRule === "LOWEST_FMV" && "is-active")}
                onClick={() => setWinRule("LOWEST_FMV")}
              >
                <Flame size={12} style={{ flex: "none" }} />
                <span>Lowest · Crazy</span>
              </button>
            </div>
          </div>
        </div>

        <div className="ax-actions">
          <button
            type="button"
            data-testid="btn-instant-bot-battle"
            className="btn btn-gold ax-btn"
            disabled={busyAction !== null}
            onClick={() => (hasWallet ? void handleCreate(true) : onOpenConnect?.())}
          >
            {hasWallet ? <Bot size={15} /> : <Wallet size={15} />}
            <span>
              {busyAction === "create-bot"
                ? "Resolving battle…"
                : hasWallet
                  ? `Instant Battle vs House Bot · $${entryCostUsdc.toFixed(2)}`
                  : "Connect Wallet to Battle"}
            </span>
          </button>
          <button
            type="button"
            data-testid="btn-create-pvp-lobby"
            className="btn ax-btn"
            disabled={busyAction !== null}
            onClick={() => (hasWallet ? void handleCreate(false) : onOpenConnect?.())}
          >
            {hasWallet ? <Users size={15} /> : <Wallet size={15} />}
            <span>
              {busyAction === "create-pvp"
                ? "Creating lobby…"
                : hasWallet
                  ? "Create Open PvP Lobby"
                  : "Connect Wallet to Create"}
            </span>
          </button>
        </div>

        {errorMsg && <div className="ax-error">{errorMsg}</div>}
      </div>

      <div className="ax-split">
        {/* Arena */}
        <div className="ax-panel" data-testid="battle-arena-panel">
          {!activeBattle ? (
            <div className="ax-empty">
              <Swords size={30} />
              <h3>No battles yet</h3>
              <p>Launch an Instant Battle vs House Bot above to crack packs in the Arena.</p>
            </div>
          ) : (
            <>
              <div className="ax-battle-head">
                <div>
                  <div className="ax-chips-row">
                    <span className={cn("ax-chip", statusChipClass(activeBattle.status))}>{activeBattle.status}</span>
                    <span
                      className={cn(
                        "ax-chip",
                        activeBattle.fundingMode === "REAL_USDC"
                          ? "is-gold"
                          : activeBattle.fundingMode === "SPONSORED_DEMO"
                            ? "is-bot"
                            : "",
                      )}
                    >
                      {activeBattle.fundingMode === "REAL_USDC"
                        ? "REAL USDC"
                        : activeBattle.fundingMode === "SPONSORED_DEMO"
                          ? "SPONSORED DEMO"
                          : "LEGACY"}
                    </span>
                    <span className="ax-chip">{activeBattle.machineId.toUpperCase()}</span>
                    <span className="ax-chip">{activeBattle.mode}</span>
                    <span className="ax-chip">{activeBattle.packsPerPlayer}x pack</span>
                    <span className={cn("ax-chip", activeBattle.winRule === "LOWEST_FMV" && "is-gold")}>
                      {activeBattle.winRule === "LOWEST_FMV" ? "Lowest FMV" : "Highest FMV"}
                    </span>
                  </div>
                  <h2 className="ax-battle-title">Battle #{activeBattle.battleId}</h2>
                  <div className="ax-meta">
                    Entry ${activeBattle.entryCostUsdc.toFixed(2)} · {activeBattle.participants.length}/
                    {activeBattle.maxPlayers} seats filled
                  </div>
                </div>

                {activeBattle.status === "SETTLED" && activeBattle.winnerWallet ? (
                  <div className="ax-winner" data-testid="battle-winner-banner">
                    <Crown size={18} />
                    <div>
                      <small>
                        WINNER TAKES ALL · {activeBattle.rounds.length} CARDS
                        {tieBreakInfo.kind === "SEED_HASH"
                          ? " · TIE-BREAK: SHA-256(battleSeed:tie)"
                          : tieBreakInfo.kind === "SINGLE_CARD"
                            ? " · TIE-BREAK: BEST SINGLE CARD"
                            : ""}
                      </small>
                      <strong>
                        Seat #{(activeBattle.winnerSeat ?? 0) + 1} · {shortAddr(activeBattle.winnerWallet)} · Pot $
                        {activeBattle.totalPotFmvUsdc.toFixed(2)}
                      </strong>
                    </div>
                  </div>
                ) : (
                  <div className="ax-lobby-actions">
                    <button
                      type="button"
                      data-testid="btn-join-open-battle"
                      className="btn btn-gold ax-btn is-compact"
                      disabled={
                        busyAction !== null ||
                        (activeBattle.fundingMode ?? "UNKNOWN_LEGACY") === "UNKNOWN_LEGACY" ||
                        (isPromoSession && (activeBattle.fundingMode ?? "UNKNOWN_LEGACY") !== "SPONSORED_DEMO")
                      }
                      title={
                        isPromoSession && (activeBattle.fundingMode ?? "UNKNOWN_LEGACY") !== "SPONSORED_DEMO"
                          ? "Promo Pass · Connect a real wallet for real USDC battles"
                          : undefined
                      }
                      onClick={() => (hasWallet ? void handleJoin(activeBattle) : onOpenConnect?.())}
                    >
                      {hasWallet ? <Users size={13} /> : <Wallet size={13} />}
                      <span>
                        {(activeBattle.fundingMode ?? "UNKNOWN_LEGACY") === "UNKNOWN_LEGACY"
                          ? "Legacy Lobby Locked"
                          : busyAction === `join:${activeBattle.battleId}`
                            ? "Joining…"
                            : hasWallet
                              ? activeBattle.fundingMode === "SPONSORED_DEMO"
                                ? "Join seat · Sponsored Demo"
                                : `Join seat · $${activeBattle.entryCostUsdc.toFixed(2)}`
                              : "Connect Wallet to Join"}
                      </span>
                    </button>
                    {(!hasWallet || activeBattle.creatorWallet.toLowerCase() === cleanWalletLower) && (
                      <button
                        type="button"
                        data-testid="btn-fill-bot-battle"
                        className="btn ax-btn is-compact"
                        disabled={busyAction !== null}
                        onClick={() => (hasWallet ? void handleFill(activeBattle.battleId) : onOpenConnect?.())}
                      >
                        <Bot size={13} />
                        <span>{busyAction === `fill:${activeBattle.battleId}` ? "Filling…" : "Fill with House Bot"}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div className="ax-seats">
                {Array.from({ length: activeBattle.maxPlayers }).map((_, seatIdx) => {
                  const p = activeBattle.participants.find((x) => x.seatIndex === seatIdx);
                  const isWinner = activeBattle.status === "SETTLED" && activeBattle.winnerSeat === seatIdx;
                  const seatPulls = activeBattle.rounds
                    .filter((r) => r.seatIndex === seatIdx)
                    .sort((a, b) => a.roundIndex - b.roundIndex);
                  const isViewer = Boolean(p && p.wallet.toLowerCase() === cleanWalletLower);

                  return (
                    <div
                      key={seatIdx}
                      data-testid={`battle-seat-${seatIdx}`}
                      className={cn("ax-seat", isWinner && "is-winner")}
                    >
                      <div className="ax-seat-top">
                        <div className="ax-chips-row">
                          <span className="ax-chip">SEAT #{seatIdx + 1}</span>
                          {p?.isBot && <span className="ax-chip is-bot">BOT</span>}
                          {isViewer && <span className="ax-chip is-you">YOU</span>}
                        </div>
                        {isWinner && <span className="ax-chip is-gold">WINNER</span>}
                      </div>

                      {p ? (
                        <>
                          <div className="ax-seat-who">
                            <strong>{shortAddr(p.wallet)}</strong>
                            <em>${p.totalFmvUsdc.toFixed(2)}</em>
                          </div>

                          {seatPulls.length > 0 ? (
                            seatPulls.map((pull) => (
                              <div
                                key={pull.cardInstanceId}
                                className="ax-pull"
                                onClick={() => onSelectCard(pull.cardInstanceId)}
                                title="Inspect card provenance"
                              >
                                <CardSlab card={pull.card} compact slotIndex={pull.slotIndex} />
                                <div className="ax-pull-meta">
                                  <span>
                                    R{pull.roundIndex + 1} · Slot #{pull.slotIndex + 1}
                                  </span>
                                  <span>${pull.cardFmvUsdc.toFixed(2)}</span>
                                </div>
                              </div>
                            ))
                          ) : (
                            <div className="ax-seat-empty">Waiting for battle start…</div>
                          )}
                        </>
                      ) : (
                        <div className="ax-seat-empty">Open seat · ${activeBattle.entryCostUsdc.toFixed(2)} USDC</div>
                      )}
                    </div>
                  );
                })}
              </div>

              {activeBattle.status === "SETTLED" && (
                <div className="ax-receipt">
                  <div className="ax-receipt-title">
                    <ShieldCheck size={13} />
                    <span>VERIFIABLE BATTLE RECEIPT · TAP ANY CARD FOR PROVENANCE</span>
                  </div>
                  <p>• Battle seed: {activeBattle.battleSeed}</p>
                  {tieBreakInfo.kind === "SEED_HASH" && (
                    <p data-testid="battle-tiebreak-note">
                      • Tie-break applied: {tieBreakInfo.tiedCount} seats tied at ${tieBreakInfo.tiedFmv.toFixed(2)} FMV (identical best card) → resolved deterministically via SHA-256(battleSeed:tie) % {tieBreakInfo.tiedCount} → Seat #{(activeBattle.winnerSeat ?? 0) + 1} won.
                    </p>
                  )}
                  {tieBreakInfo.kind === "SINGLE_CARD" && (
                    <p data-testid="battle-tiebreak-note">
                      • Tie-break applied: {tieBreakInfo.tiedCount} seats tied at ${tieBreakInfo.tiedFmv.toFixed(2)} total FMV → Seat #{(activeBattle.winnerSeat ?? 0) + 1} won via best single card (${tieBreakInfo.winnerBestCardFmv.toFixed(2)}).
                    </p>
                  )}
                  <p>• Receipt SHA-256: {activeBattle.receiptContentSha256}</p>
                  <p>• Walrus blob: {activeBattle.walrusBlobId || "Staged in outbox (anchoring to Walrus)"}</p>
                </div>
              )}
            </>
          )}
        </div>

        {/* Lobbies & history */}
        <aside className="ax-panel ax-split-side" data-testid="battle-list-panel">
          <div className="ax-panel-head" style={{ marginBottom: 10 }}>
            <div className="ax-panel-title">
              <span>Lobbies &amp; Recent Duels</span>
            </div>
            <span className="ax-meta">{battlesPagination?.total ?? battles.length} total</span>
          </div>

          {onStatusFilterChange ? (
            <div className="flex flex-wrap gap-1.5 mb-3" role="tablist" aria-label="Battle status filter">
              {(
                [
                  { id: "ALL", label: `All${battlesCounts ? ` (${battlesCounts.all})` : ""}` },
                  { id: "OPEN", label: `Open${battlesCounts ? ` (${battlesCounts.open})` : ""}` },
                  { id: "SETTLED", label: `Settled${battlesCounts ? ` (${battlesCounts.settled})` : ""}` },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  data-testid={`battle-status-${tab.id.toLowerCase()}`}
                  onClick={() => onStatusFilterChange(tab.id)}
                  className={`btn btn-sm ${statusFilter === tab.id ? "btn-primary" : ""}`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          ) : null}

          <div
            className="ax-list"
            style={listLoading ? { opacity: 0.65, transition: "opacity 150ms ease" } : undefined}
          >
            {battles.map((b) => (
              <button
                key={b.battleId}
                type="button"
                data-testid={`battle-list-item-${b.battleId}`}
                className={cn("ax-list-item", activeBattle?.battleId === b.battleId && "is-active")}
                onClick={() => {
                  setSelectedBattleId(b.battleId);
                  setPinnedBattle(b);
                }}
              >
                <div className="ax-list-row">
                  <span className="is-title">
                    {b.machineId.toUpperCase()} · {b.mode} · {b.packsPerPlayer}x
                  </span>
                  <span className={cn("ax-chip", statusChipClass(b.status))}>
                    {b.status === "SETTLED" && <CheckCircle2 size={11} />}
                    {b.status}
                  </span>
                </div>
                <div className="ax-list-row is-sub">
                  <span>
                    {b.winRule === "LOWEST_FMV" ? "Lowest FMV" : "Highest FMV"} · {b.participants.length}/
                    {b.maxPlayers} seats
                  </span>
                  <span className="ax-meta">
                    {b.status === "SETTLED" ? `Pot $${b.totalPotFmvUsdc.toFixed(2)}` : `$${b.entryCostUsdc.toFixed(2)}`}
                  </span>
                </div>
              </button>
            ))}
            {battles.length === 0 && <div className="ax-meta">No battles match this status.</div>}
          </div>

          {battlesPagination && onPageChange ? (
            <div className="mt-3">
              <PaginationBar
                variant="compact"
                page={battlesPagination.page}
                pageSize={battlesPagination.pageSize}
                total={battlesPagination.total}
                totalPages={battlesPagination.totalPages}
                hasNext={battlesPagination.hasNext}
                hasPrev={battlesPagination.hasPrev}
                loading={listLoading}
                itemLabel="battles"
                testIdPrefix="battles-pagination"
                onPageChange={onPageChange}
              />
            </div>
          ) : null}
        </aside>
      </div>
    </section>
  );
}
