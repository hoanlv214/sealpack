import { useCallback, useEffect, useRef, useState } from "react";
import { CalendarCheck2, Clock, Flame, Gift, ShieldAlert, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import { api, ApiRequestError, type DailyClaimResultDTO, type DailyStatusDTO } from "../services/api";
import { isValidEvmAddress } from "../services/wallet";
import { generateIdempotencyKey } from "../utils/deckDuelHelpers";
import { friendlyError } from "../utils/errors";
import { CardSlab } from "./CardArtwork";

interface DailyCapsuleBannerProps {
  walletAddress: string;
  isConnected: boolean;
  isPromoSession?: boolean;
  onOpenConnect: () => void;
  onEnsureSession: () => Promise<string | void>;
  onClaimed?: () => void;
}

function formatCountdown(targetIso: string | null | undefined, nowMs: number): string {
  if (!targetIso) return "00:00:00 UTC";
  const diffSec = Math.max(0, Math.floor((Date.parse(targetIso) - nowMs) / 1000));
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")} UTC`;
}

export function DailyCapsuleBanner({
  walletAddress,
  isConnected,
  isPromoSession = false,
  onOpenConnect,
  onEnsureSession,
  onClaimed,
}: DailyCapsuleBannerProps) {
  const { activeNetwork } = useNetwork();
  const [status, setStatus] = useState<DailyStatusDTO | null>(null);
  const [loading, setLoading] = useState(false);
  const [claiming, setClaiming] = useState(false);
  const [revealedClaim, setRevealedClaim] = useState<DailyClaimResultDTO | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const attemptKeyRef = useRef<{ dayUtc: string; key: string } | null>(null);
  const reqIdRef = useRef(0);

  const hasValidWallet = isValidEvmAddress(walletAddress);

  const loadStatus = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    if (!hasValidWallet || isPromoSession) {
      setStatus(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api.getDailyStatus(walletAddress);
      if (reqId !== reqIdRef.current) return;
      setStatus(res.daily);
    } catch {
      // ignore initial read errors cleanly
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [activeNetwork, hasValidWallet, isPromoSession, walletAddress]);

  useEffect(() => {
    attemptKeyRef.current = null;
    setRevealedClaim(null);
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!status?.claimedToday) return;
    setNowMs(Date.now());
    const resetAtMs = Date.parse(status.nextResetUtcIso);
    let rolloverTriggered = false;
    const timer = window.setInterval(() => {
      const tick = Date.now();
      setNowMs(tick);
      if (!rolloverTriggered && Number.isFinite(resetAtMs) && tick >= resetAtMs + 250) {
        rolloverTriggered = true;
        attemptKeyRef.current = null;
        void loadStatus();
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [loadStatus, status?.claimedToday, status?.nextResetUtcIso]);

  useEffect(() => {
    if (!revealedClaim) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setRevealedClaim(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [revealedClaim]);

  const handleClaim = async () => {
    if (!isConnected || !hasValidWallet) {
      onOpenConnect();
      return;
    }
    if (isPromoSession) {
      toast.info("Promo Pass is demo-only. Connect a real wallet to claim Daily Capsules.");
      return;
    }
    const dayKey = status?.todayUtc || new Date().toISOString().slice(0, 10);
    if (!attemptKeyRef.current || attemptKeyRef.current.dayUtc !== dayKey) {
      attemptKeyRef.current = { dayUtc: dayKey, key: generateIdempotencyKey("daily") };
    }
    const idempotencyKey = attemptKeyRef.current.key;
    setClaiming(true);
    const toastId = toast.loading("Claiming today's Free Daily Capsule...");
    try {
      await onEnsureSession();
      const res = await api.claimDailyPack(walletAddress, idempotencyKey);
      attemptKeyRef.current = null;
      setNowMs(Date.now());
      setStatus(res.claim.status);
      setRevealedClaim(res.claim);
      toast.success(
        `Day ${res.claim.streakDay} Streak! +${res.claim.xpAwarded} XP · Pulled ${res.claim.pull.card.name}`,
        { id: toastId },
      );
      onClaimed?.();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409 && err.code === "ALREADY_CLAIMED_TODAY") {
        attemptKeyRef.current = null;
        setNowMs(Date.now());
        const recovered = err.data?.status as DailyStatusDTO | undefined;
        if (recovered && typeof recovered === "object") {
          setStatus(recovered);
        } else {
          void loadStatus();
        }
        toast.info("Today's Daily Capsule was already claimed.", { id: toastId });
      } else {
        const msg = friendlyError(err, "Failed to claim Daily Capsule");
        toast.error(msg, { id: toastId });
        void loadStatus();
      }
    } finally {
      setClaiming(false);
    }
  };

  const claimedToday = Boolean(status?.claimedToday);
  const currentStreak = status?.currentStreak ?? 0;

  return (
    <>
      <div
        className="panel"
        data-testid="daily-capsule-banner"
        style={{
          padding: "12px 16px",
          background:
            "linear-gradient(125deg, rgba(16, 185, 129, 0.10) 0%, rgba(15, 23, 42, 0.85) 55%, rgba(56, 189, 248, 0.08) 100%)",
          borderColor: claimedToday ? "rgba(148, 163, 184, 0.25)" : "rgba(16, 185, 129, 0.35)",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0, flex: "1 1 280px" }}>
          <div
            style={{
              width: 40,
              height: 40,
              borderRadius: 12,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              background: claimedToday ? "rgba(148, 163, 184, 0.14)" : "rgba(16, 185, 129, 0.18)",
              border: `1px solid ${claimedToday ? "rgba(148, 163, 184, 0.3)" : "rgba(16, 185, 129, 0.45)"}`,
              color: claimedToday ? "var(--t2)" : "#34d399",
            }}
          >
            {claimedToday ? <CalendarCheck2 size={18} /> : <Gift size={18} />}
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <strong style={{ fontSize: 13.5, fontWeight: 800 }}>Daily Free Capsule</strong>
              <span
                className="mono"
                style={{
                  fontSize: 10,
                  padding: "2px 7px",
                  borderRadius: 999,
                  background: "rgba(255,255,255,0.06)",
                  border: "1px solid var(--bdr)",
                  color: "var(--t2)",
                }}
              >
                COLLECTIBLE-ONLY · $0 USDC
              </span>
              {hasValidWallet && (
                <span
                  className="mono"
                  data-testid="daily-streak-badge"
                  style={{
                    fontSize: 10.5,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(245, 158, 11, 0.14)",
                    border: "1px solid rgba(245, 158, 11, 0.35)",
                    color: "#fbbf24",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Flame size={11} />
                  {currentStreak}d Streak
                </span>
              )}
            </div>
            <div style={{ fontSize: 12, color: "var(--t2)", marginTop: 2 }}>
              {!hasValidWallet
                ? "Check in once per UTC day for a free collectible slab, Collector XP & streak cosmetics."
                : isPromoSession
                  ? "Promo Pass is demo-only — connect a real wallet to claim Daily Capsules."
                  : claimedToday
                    ? `Pulled ${status?.todayClaim?.card.name || "today's slab"} (+${status?.todayClaim?.xpAwarded ?? 20} XP).${
                        status?.nextStreakMilestone
                          ? ` Next reward: ${status.nextStreakMilestone.rewardLabel} at ${status.nextStreakMilestone.days}d.`
                          : ""
                      }`
                    : status?.nextStreakMilestone
                      ? `Claim today's free slab (+XP toward ${status.nextStreakMilestone.days}-day milestone: ${status.nextStreakMilestone.rewardLabel}).`
                      : "Claim today's free Daily Capsule to keep your collector streak alive!"}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
          {hasValidWallet && claimedToday && status ? (
            <div
              className="mono"
              data-testid="daily-countdown"
              style={{
                fontSize: 11.5,
                padding: "7px 12px",
                borderRadius: 10,
                background: "rgba(255, 255, 255, 0.04)",
                border: "1px solid var(--bdr)",
                color: "var(--t2)",
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Clock size={13} />
              <span>Resets {formatCountdown(status.nextResetUtcIso, nowMs)}</span>
            </div>
          ) : isPromoSession ? (
            <span
              className="mono"
              style={{
                fontSize: 11,
                color: "#fbbf24",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <ShieldAlert size={13} />
              <span>Real wallet required</span>
            </span>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="daily-claim-btn"
              disabled={claiming || loading}
              onClick={handleClaim}
            >
              <Sparkles size={13} />
              <span>
                {!hasValidWallet
                  ? "Connect to Claim"
                  : claiming
                    ? "Unsealing..."
                    : "Claim Free Capsule"}
              </span>
            </button>
          )}
        </div>
      </div>

      {revealedClaim && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Daily Capsule Reveal"
          onClick={() => setRevealedClaim(null)}
        >
          <div
            className="modal-card"
            data-testid="daily-reveal-modal"
            style={{ maxWidth: 400, width: "92vw", padding: 20, position: "relative" }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="btn btn-sm btn-icon"
              onClick={() => setRevealedClaim(null)}
              aria-label="Close Daily Capsule reveal"
              style={{ position: "absolute", top: 14, right: 14 }}
            >
              <X size={14} />
            </button>

            <div style={{ textAlign: "center", marginBottom: 14 }}>
              <div
                className="mono"
                style={{ fontSize: 10.5, color: "#34d399", fontWeight: 700, letterSpacing: "0.08em" }}
              >
                DAILY CAPSULE · {revealedClaim.claimDayUtc} UTC
              </div>
              <h3 style={{ margin: "4px 0 4px", fontSize: 18, fontWeight: 800 }}>
                {revealedClaim.pull.card.name}
              </h3>
              <div style={{ fontSize: 12, color: "var(--t2)" }}>
                Day {revealedClaim.streakDay} Streak · +{revealedClaim.xpAwarded} Collector XP
              </div>
            </div>

            <div style={{ maxWidth: 230, margin: "0 auto 14px" }}>
              <CardSlab card={revealedClaim.pull.card} slotIndex={revealedClaim.pull.slotIndex} compact interactive />
            </div>

            <div
              className="mono"
              style={{
                fontSize: 11,
                textAlign: "center",
                padding: "8px 10px",
                borderRadius: 10,
                background: "rgba(255,255,255,0.04)",
                border: "1px solid var(--bdr)",
                color: "var(--t2)",
                marginBottom: 14,
              }}
            >
              Collectible-Only Daily Pool · Excluded from Instant USDC Buyback
            </div>

            <button
              type="button"
              className="btn btn-primary w-full"
              onClick={() => setRevealedClaim(null)}
            >
              Add to Collection
            </button>
          </div>
        </div>
      )}
    </>
  );
}
