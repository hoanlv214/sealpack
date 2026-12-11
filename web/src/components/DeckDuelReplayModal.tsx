import { useEffect, useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  FastForward,
  Info,
  ShieldCheck,
  Sparkles,
  Trophy,
  Wrench,
  X,
} from "lucide-react";
import { toast } from "sonner";
import {
  api,
  type DuelRecordDTO,
  type ReplayVerificationResult,
} from "../services/api";
import { shortAddr } from "../services/wallet";
import { FACTION_META, LANE_ROLE_META } from "../utils/deckDuelHelpers";
import { cn } from "../utils/cn";

interface DeckDuelReplayModalProps {
  duel: DuelRecordDTO;
  viewerWallet?: string;
  deckAdvisorHint?: string | null;
  isFreshSettlement?: boolean;
  onClose: () => void;
  onEditDeck?: () => void;
  onRematchPractice?: () => void;
}

const TIE_BREAKER_LABELS: Record<DuelRecordDTO["tieBreakerUsed"], string> = {
  LANE_WINS: "Lane Majority",
  TOTAL_POWER: "Tie-Break: Total Power",
  HIGHEST_LANE: "Tie-Break: Highest Lane",
  EXACT_DRAW: "Exact Tie Draw",
};

export function DeckDuelReplayModal({
  duel,
  viewerWallet,
  deckAdvisorHint = null,
  isFreshSettlement = false,
  onClose,
  onEditDeck,
  onRematchPractice,
}: DeckDuelReplayModalProps) {
  const prefersReduced =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const [revealedLanes, setRevealedLanes] = useState<number>(() =>
    isFreshSettlement && !prefersReduced ? 1 : 3,
  );
  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<ReplayVerificationResult | null>(null);
  const [verifyError, setVerifyError] = useState("");
  const [copiedHash, setCopiedHash] = useState(false);

  useEffect(() => {
    setVerification(null);
    setVerifyError("");
    setRevealedLanes(isFreshSettlement && !prefersReduced ? 1 : 3);
  }, [duel.duelId, isFreshSettlement, prefersReduced]);

  useEffect(() => {
    if (revealedLanes >= 3) return;
    const t = window.setTimeout(() => {
      setRevealedLanes((prev) => Math.min(3, prev + 1));
    }, 320);
    return () => window.clearTimeout(t);
  }, [revealedLanes]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const handleVerify = async () => {
    setVerifying(true);
    setVerifyError("");
    try {
      const res = await api.verifyDuelById(duel.duelId);
      setVerification(res.verification);
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Failed to verify replay consistency.");
    } finally {
      setVerifying(false);
    }
  };

  const handleCopySha = async (sha: string) => {
    try {
      await navigator.clipboard.writeText(sha);
      setCopiedHash(true);
      toast.success("Replay SHA-256 hash copied!");
      window.setTimeout(() => setCopiedHash(false), 1800);
    } catch {
      toast.error("Failed to copy hash.");
    }
  };

  const cleanViewer = viewerWallet ? viewerWallet.trim().toLowerCase() : "";
  const perspective: "challenger" | "defender" | "spectator" =
    cleanViewer && cleanViewer === duel.challengerWallet.toLowerCase()
      ? "challenger"
      : cleanViewer && cleanViewer === duel.defenderWallet.toLowerCase()
        ? "defender"
        : "spectator";

  const isWin =
    perspective === "challenger"
      ? duel.outcome === "CHALLENGER_WIN"
      : perspective === "defender"
        ? duel.outcome === "DEFENDER_WIN"
        : duel.outcome === "CHALLENGER_WIN";
  const isLoss =
    perspective === "challenger"
      ? duel.outcome === "DEFENDER_WIN"
      : perspective === "defender"
        ? duel.outcome === "CHALLENGER_WIN"
        : duel.outcome === "DEFENDER_WIN";
  const outcomeTitle =
    perspective === "spectator"
      ? duel.outcome === "CHALLENGER_WIN"
        ? "CHALLENGER WIN"
        : duel.outcome === "DEFENDER_WIN"
          ? "DEFENDER WIN"
          : "DRAW"
      : isWin
        ? "VICTORY"
        : isLoss
          ? "DEFEAT"
          : "DRAW";
  const outcomeToneClass = isWin ? "is-win" : isLoss ? "is-loss" : "is-draw";
  const ratingSign = duel.ratingDelta > 0 ? `+${duel.ratingDelta}` : String(duel.ratingDelta);

  return (
    <div
      className="dd-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="duel-replay-title"
      data-testid="duel-replay-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="dd-modal-card">
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cn("dd-outcome-badge mono", outcomeToneClass)} id="duel-replay-title">
                <Trophy size={13} />
                <span>{outcomeTitle}</span>
              </span>
              <span className="mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-slate-300">
                {duel.mode}
                {duel.usesLoaner ? " · LOANER" : ""}
              </span>
              <span className="mono text-[11px] text-slate-400">
                {TIE_BREAKER_LABELS[duel.tieBreakerUsed]}
              </span>
            </div>

            <div className="text-[13px] text-slate-300 flex flex-wrap items-center gap-2 mt-1">
              <span className="mono text-white font-semibold">{shortAddr(duel.challengerWallet)}</span>
              <span className="text-slate-500">vs</span>
              <span className="mono text-white font-semibold">
                {duel.defenderIsBot ? "Sentinel Bot" : shortAddr(duel.defenderWallet)}
              </span>
              <span className="text-slate-600">·</span>
              <span className="mono text-[12px] text-[#c7f284] font-bold tabular-nums">
                Lanes {duel.challengerLaneWins}–{duel.defenderLaneWins}
              </span>
              <span className="text-slate-600">·</span>
              <span className="mono text-[12px] text-slate-300 tabular-nums">
                Power {duel.challengerTotalPower}–{duel.defenderTotalPower} BP
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {revealedLanes < 3 ? (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setRevealedLanes(3)}
                data-testid="skip-clash-animation-btn"
              >
                <FastForward size={12} />
                <span>Skip</span>
              </button>
            ) : null}
            <button
              type="button"
              onClick={onClose}
              className="dd-icon-btn"
              aria-label="Close replay modal"
              data-testid="close-replay-modal-btn"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Reward Summary Strip */}
        <div className="dd-reward-strip">
          {perspective === "challenger" ? (
            <>
              <div>
                <small className="text-[11px] text-slate-400 block">Seasonal Challenger Rating</small>
                {duel.ratingApplied ? (
                  <div className="mono text-[14px] font-bold text-white flex items-center gap-1.5 tabular-nums">
                    <span>
                      {duel.ratingBefore} → {duel.ratingAfter}
                    </span>
                    <span
                      className={cn(
                        duel.ratingDelta > 0
                          ? "text-[#c7f284]"
                          : duel.ratingDelta < 0
                            ? "text-rose-400"
                            : "text-slate-300",
                      )}
                    >
                      ({ratingSign})
                    </span>
                    {duel.ratingCapped && duel.ratingCapReason ? (
                      <span className="text-[10.5px] text-amber-300 font-normal">
                        [{duel.ratingCapReason}]
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <strong className="mono text-[13px] text-amber-300">
                    {duel.mode === "PRACTICE" ? "0 (Practice Sandbox)" : duel.ratingCapReason || "0 (Cap Reached)"}
                  </strong>
                )}
              </div>

              <div>
                <small className="text-[11px] text-slate-400 block">Collector XP Earned</small>
                <strong className="mono text-[14px] text-[#c7f284] tabular-nums">
                  +{duel.xpAwarded} XP
                </strong>
              </div>
            </>
          ) : perspective === "defender" ? (
            <>
              <div>
                <small className="text-[11px] text-slate-400 block">Async Ghost Defense</small>
                <strong
                  className={cn(
                    "mono text-[13px]",
                    duel.outcome === "DEFENDER_WIN" ? "text-[#c7f284]" : "text-slate-200",
                  )}
                >
                  {duel.outcome === "DEFENDER_WIN"
                    ? "Defense Hold (0 Rating Risk)"
                    : "Passive Defense (0 Rating Lost)"}
                </strong>
              </div>

              <div>
                <small className="text-[11px] text-slate-400 block">Defender XP</small>
                <strong className="mono text-[13px] text-slate-300">0 XP (Offline Defense)</strong>
              </div>
            </>
          ) : (
            <>
              <div>
                <small className="text-[11px] text-slate-400 block">Challenger Rating Delta</small>
                <strong className="mono text-[13px] text-slate-200 tabular-nums">
                  {duel.ratingApplied ? `${ratingSign} Rating` : "Unrated / Practice"}
                </strong>
              </div>

              <div>
                <small className="text-[11px] text-slate-400 block">Replay Mode</small>
                <strong className="mono text-[13px] text-slate-300">Spectator View</strong>
              </div>
            </>
          )}

          <div>
            <small className="text-[11px] text-slate-400 block">Synergy</small>
            <span className="mono text-[12px] text-slate-200">
              {perspective === "defender"
                ? `You +${duel.combatLog.defenderSynergyBonus} / Chal +${duel.combatLog.challengerSynergyBonus} BP`
                : perspective === "spectator"
                  ? `Chal +${duel.combatLog.challengerSynergyBonus} / Def +${duel.combatLog.defenderSynergyBonus} BP`
                  : `You +${duel.combatLog.challengerSynergyBonus} / Opp +${duel.combatLog.defenderSynergyBonus} BP`}
            </span>
          </div>
        </div>

        {/* Deck Advisor Coaching Tip */}
        {deckAdvisorHint ? (
          <div className="dd-advisor-banner">
            <Sparkles size={14} className="text-[#c7f284] shrink-0" />
            <span>{deckAdvisorHint}</span>
          </div>
        ) : null}

        {/* 3-Lane Deterministic Clash Breakdown */}
        <div className="grid gap-2.5">
          {duel.combatLog.lanes.map((lane, idx) => {
            if (idx >= revealedLanes) {
              return (
                <div key={lane.laneIndex} className="dd-clash-lane is-pending">
                  <span className="mono text-[12px] text-slate-400">
                    Resolving {LANE_ROLE_META[idx].short} · {LANE_ROLE_META[idx].name}…
                  </span>
                </div>
              );
            }
            const chalCard = duel.inputSnapshot.challenger.cards[idx];
            const defCard = duel.inputSnapshot.defender.cards[idx];
            const chalFac = FACTION_META[lane.challengerFaction];
            const defFac = FACTION_META[lane.defenderFaction];

            return (
              <div
                key={lane.laneIndex}
                data-testid={`replay-lane-${idx}`}
                className={cn(
                  "dd-clash-lane",
                  lane.laneWinner === "CHALLENGER" && "is-chal-win",
                  lane.laneWinner === "DEFENDER" && "is-def-win",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-white/10">
                  <div className="flex items-center gap-2">
                    <span className="mono text-[11px] font-bold text-slate-200 uppercase">
                      {LANE_ROLE_META[idx].short} · {LANE_ROLE_META[idx].name}
                    </span>
                    <span
                      className={cn(
                        "mono text-[10px] font-bold px-2 py-0.5 rounded-full",
                        lane.factionRelation === "ADVANTAGE"
                          ? "bg-lime-400/15 text-[#c7f284]"
                          : lane.factionRelation === "DISADVANTAGE"
                            ? "bg-rose-500/15 text-rose-300"
                            : "bg-slate-500/15 text-slate-300",
                      )}
                    >
                      {lane.factionRelation} ({lane.challengerMultiplierPct}% vs {lane.defenderMultiplierPct}%)
                    </span>
                  </div>
                  <span
                    className={cn(
                      "mono text-[11px] font-extrabold",
                      lane.laneWinner === "TIE"
                        ? "text-amber-300"
                        : perspective === "defender"
                          ? lane.laneWinner === "DEFENDER"
                            ? "text-[#c7f284]"
                            : "text-rose-400"
                          : perspective === "spectator"
                            ? lane.laneWinner === "CHALLENGER"
                              ? "text-[#c7f284]"
                              : "text-cyan-300"
                            : lane.laneWinner === "CHALLENGER"
                              ? "text-[#c7f284]"
                              : "text-rose-400",
                    )}
                  >
                    {lane.laneWinner === "TIE"
                      ? "LANE TIED"
                      : perspective === "defender"
                        ? lane.laneWinner === "DEFENDER"
                          ? "LANE WON"
                          : "LANE LOST"
                        : perspective === "spectator"
                          ? lane.laneWinner === "CHALLENGER"
                            ? "CHALLENGER LANE"
                            : "DEFENDER LANE"
                          : lane.laneWinner === "CHALLENGER"
                            ? "LANE WON"
                            : "LANE LOST"}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 items-center pt-2">
                  {/* Challenger Side */}
                  <div className="grid gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="dd-faction-pill mono"
                        style={{ color: chalFac.color, background: chalFac.bg, borderColor: chalFac.border }}
                      >
                        {chalFac.short} · {chalCard.stars}★
                      </span>
                      <strong className="mono text-[17px] font-black text-white tabular-nums">
                        {lane.challengerFinalPower} BP
                      </strong>
                    </div>
                    <div className="text-[13px] font-bold text-white truncate">{chalCard.name}</div>
                    <div className="mono text-[10.5px] text-slate-400">
                      Base×{lane.challengerMultiplierPct}%={lane.challengerScaledBase}
                      {lane.challengerGradeBonus > 0 ? ` +G${lane.challengerGradeBonus}` : ""}
                      {lane.challengerMasteryBonus > 0 ? ` +M${lane.challengerMasteryBonus}` : ""}
                      {` +S${lane.challengerSynergyBonus}`}
                      {lane.challengerVanguardBonus > 0 ? ` +V${lane.challengerVanguardBonus}` : ""}
                      {lane.challengerUnderdogBonus > 0 ? ` +U${lane.challengerUnderdogBonus}` : ""}
                    </div>
                  </div>

                  <div className="mono text-[11px] font-bold text-slate-500 text-center">VS</div>

                  {/* Defender Side */}
                  <div className="grid gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="dd-faction-pill mono"
                        style={{ color: defFac.color, background: defFac.bg, borderColor: defFac.border }}
                      >
                        {defFac.short} · {defCard.stars}★
                      </span>
                      <strong className="mono text-[17px] font-black text-white tabular-nums">
                        {lane.defenderFinalPower} BP
                      </strong>
                    </div>
                    <div className="text-[13px] font-bold text-white truncate">{defCard.name}</div>
                    <div className="mono text-[10.5px] text-slate-400">
                      Base×{lane.defenderMultiplierPct}%={lane.defenderScaledBase}
                      {lane.defenderGradeBonus > 0 ? ` +G${lane.defenderGradeBonus}` : ""}
                      {lane.defenderMasteryBonus > 0 ? ` +M${lane.defenderMasteryBonus}` : ""}
                      {` +S${lane.defenderSynergyBonus}`}
                      {lane.defenderVanguardBonus > 0 ? ` +V${lane.defenderVanguardBonus}` : ""}
                      {lane.defenderUnderdogBonus > 0 ? ` +U${lane.defenderUnderdogBonus}` : ""}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Replay Consistency Verification Section */}
        <div className="dd-verify-box" data-testid="duel-verify-section">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} className="text-cyan-300" />
              <strong className="text-[13px] text-white">Replay Consistency Verification</strong>
              <span className="mono text-[10.5px] text-slate-400">{duel.rulesVersion}</span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopySha(duel.resultSha256)}
                className="btn btn-sm"
                title={duel.resultSha256}
              >
                {copiedHash ? <Check size={12} /> : <Copy size={12} />}
                <span className="mono">{duel.resultSha256.slice(0, 12)}…</span>
              </button>

              <button
                type="button"
                disabled={verifying}
                onClick={() => void handleVerify()}
                data-testid="duel-verify-btn"
                className="btn btn-sm btn-primary"
              >
                <ShieldCheck size={13} />
                <span>{verifying ? "Verifying…" : "Verify Replay Consistency"}</span>
              </button>
            </div>
          </div>

          {verifyError ? (
            <div className="text-[12px] text-rose-400 mt-2">{verifyError}</div>
          ) : null}

          {verification ? (
            <div className="grid gap-1.5 mt-2.5 pt-2.5 border-t border-white/10" data-testid="duel-verify-result">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    "mono text-[11px] font-bold inline-flex items-center gap-1 px-2 py-0.5 rounded-full border",
                    verification.consistent
                      ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                      : "bg-rose-500/15 border-rose-400/40 text-rose-300",
                  )}
                >
                  <CheckCircle2 size={12} />
                  <span>
                    {verification.consistent ? "CONSISTENT" : "MISMATCH"} · {verification.verificationLabel}
                  </span>
                </span>
                <span className="mono text-[11px] text-slate-400">
                  {verification.canonicalVersion} · {verification.hashAlgorithm.toUpperCase()}
                </span>
              </div>
              <div className="flex items-start gap-1.5 text-[11.5px] text-slate-300 leading-relaxed">
                <Info size={13} className="text-slate-400 shrink-0 mt-0.5" />
                <span>{verification.disclaimer}</span>
              </div>
            </div>
          ) : null}
        </div>

        {/* Modal Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2.5">
          {onEditDeck ? (
            <button type="button" className="btn btn-sm" onClick={onEditDeck}>
              <Wrench size={13} />
              <span>Edit Deck</span>
            </button>
          ) : null}
          {onRematchPractice ? (
            <button type="button" className="btn btn-sm" onClick={onRematchPractice}>
              <Sparkles size={13} />
              <span>Practice Again</span>
            </button>
          ) : null}
          <button type="button" className="btn btn-primary btn-sm px-4" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
