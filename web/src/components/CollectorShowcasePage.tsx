import { useEffect, useState } from "react";
import { ArrowLeft, Award, BookOpen, Check, Copy, Flame, Lock, Shield, ShieldCheck, Trophy } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import { api, ApiRequestError, type PublicShowcaseDTO } from "../services/api";
import { shortAddr } from "../services/wallet";
import { TIER_META } from "../utils/deckDuelHelpers";
import { CardSlab } from "./CardArtwork";
import { CardDetailSkeleton } from "./SkeletonScreens";

interface CollectorShowcasePageProps {
  walletAddress: string;
  onBack: () => void;
  onInspectCard?: (cardInstanceId: string) => void;
  onInspectDuel?: (duelId: string) => void;
}

export function CollectorShowcasePage({
  walletAddress,
  onBack,
  onInspectCard,
  onInspectDuel,
}: CollectorShowcasePageProps) {
  const { activeNetwork } = useNetwork();
  const [showcase, setShowcase] = useState<PublicShowcaseDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [isPrivate, setIsPrivate] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setShowcase(null);
    setLoading(true);
    setIsPrivate(false);
    setErrorMsg("");

    api
      .getPublicShowcase(walletAddress)
      .then((res) => {
        if (!active) return;
        setShowcase(res.showcase);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiRequestError && err.status === 404) {
          setIsPrivate(true);
        } else {
          setErrorMsg(err instanceof Error ? err.message : "Failed to load collector showcase.");
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [activeNetwork, walletAddress]);

  const handleCopyShare = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      toast.success("Showcase link copied!");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Failed to copy link.");
    }
  };

  if (loading) {
    return <CardDetailSkeleton />;
  }

  if (isPrivate || !showcase) {
    return (
      <div className="panel" data-testid="showcase-private-state" style={{ padding: 40, textAlign: "center" }}>
        <div
          style={{
            width: 48,
            height: 48,
            borderRadius: 14,
            margin: "0 auto 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(148, 163, 184, 0.14)",
            border: "1px solid var(--bdr)",
            color: "var(--t2)",
          }}
        >
          <Lock size={22} />
        </div>
        <h2 style={{ margin: "0 0 8px", fontSize: 19, fontWeight: 800 }}>
          {errorMsg ? "Showcase Unavailable" : "This Collector Showcase Is Private"}
        </h2>
        <p style={{ margin: "0 auto 18px", maxWidth: 440, fontSize: 13, color: "var(--t2)", lineHeight: 1.55 }}>
          {errorMsg ||
            "Collector Showcase profiles (display name, bio, and pinned slab gallery) are private by default until published from Collection Vault settings. Wallet holdings remain readable on the ledger for P2P trading and verification."}
        </p>
        <button type="button" className="btn btn-primary btn-sm" onClick={onBack}>
          <ArrowLeft size={14} />
          <span>Back to SealPack</span>
        </button>
      </div>
    );
  }

  const titleName = showcase.displayName || `${showcase.wallet.slice(0, 6)}...${showcase.wallet.slice(-4)}`;
  const frameClass = showcase.equippedFrame?.cssClass || null;

  return (
    <div style={{ display: "grid", gap: 18 }} data-testid="collector-showcase-page">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 10 }}>
        <button type="button" className="btn btn-sm" onClick={onBack}>
          <ArrowLeft size={14} />
          <span>Back to SealPack</span>
        </button>

        <button
          type="button"
          className="btn btn-sm"
          disabled={showcase.isOwnerPreview}
          title={showcase.isOwnerPreview ? "Enable Public Visibility in My Slabs to share this showcase link" : undefined}
          onClick={handleCopyShare}
        >
          {copied ? <Check size={14} /> : <Copy size={14} />}
          <span>{showcase.isOwnerPreview ? "Private Preview" : copied ? "Copied" : "Share Showcase"}</span>
        </button>
      </div>

      {showcase.isOwnerPreview && (
        <div
          className="panel"
          style={{
            padding: "10px 14px",
            background: "rgba(245, 158, 11, 0.10)",
            borderColor: "rgba(245, 158, 11, 0.35)",
            fontSize: 12.5,
            color: "#fcd34d",
          }}
        >
          Owner Preview — Your showcase is currently Private. Enable Public Visibility in My Slabs so others can view this link.
        </div>
      )}

      <div className="panel" style={{ display: "grid", gap: 14 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 14 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900 }}>{titleName}</h1>
              <span
                className="mono"
                style={{
                  fontSize: 10.5,
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "rgba(199, 242, 132, 0.14)",
                  border: "1px solid rgba(199, 242, 132, 0.35)",
                  color: "var(--primary)",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: 4,
                }}
              >
                <Flame size={11} /> LVL {showcase.stats.level} ({showcase.stats.totalXp} XP)
              </span>
              {showcase.equippedBadge && (
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(56, 189, 248, 0.14)",
                    border: "1px solid rgba(56, 189, 248, 0.35)",
                    color: "#38bdf8",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Award size={11} /> {showcase.equippedBadge.name}
                </span>
              )}
            </div>
            <div
              className="mono"
              style={{ fontSize: 11.5, color: "var(--t3)", marginTop: 4, wordBreak: "break-all" }}
            >
              {showcase.wallet}
            </div>
            {showcase.bio && (
              <p
                style={{
                  margin: "10px 0 0",
                  fontSize: 13.5,
                  color: "var(--t2)",
                  maxWidth: 640,
                  overflowWrap: "anywhere",
                }}
              >
                {showcase.bio}
              </p>
            )}
          </div>

          <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
            <div>
              <div style={{ fontSize: 11, color: "var(--t3)" }}>Collection Score</div>
              <strong className="mono" style={{ fontSize: 17, color: "var(--primary)" }}>
                {showcase.stats.collectionScoreV1} pts
              </strong>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--t3)" }}>Held Slabs</div>
              <strong className="mono" style={{ fontSize: 17 }}>{showcase.stats.ownedSlabsCount}</strong>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--t3)" }}>Binder Sets</div>
              <strong className="mono" style={{ fontSize: 17, color: "#38bdf8" }}>
                {showcase.stats.binderCompletionPct}%
              </strong>
            </div>
            <div>
              <div style={{ fontSize: 11, color: "var(--t3)" }}>Daily Streak</div>
              <strong className="mono" style={{ fontSize: 17, color: "#fbbf24" }}>
                {showcase.stats.currentStreak}d (best {showcase.stats.longestStreak}d)
              </strong>
            </div>
          </div>
        </div>
      </div>

      <div className="panel" style={{ display: "grid", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Trophy size={16} style={{ color: "var(--primary)" }} />
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
            Featured Vault Slabs ({showcase.featuredCards.length}/3)
          </h2>
        </div>

        {showcase.featuredCards.length === 0 ? (
          <div style={{ padding: "24px 12px", textAlign: "center", fontSize: 13, color: "var(--t3)" }}>
            This collector hasn't pinned any featured slabs yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {showcase.featuredCards.map((item) => (
              <div
                key={item.cardInstanceId}
                className="panel"
                style={{ padding: 14, display: "grid", gap: 10 }}
              >
                <div
                  className="max-w-[220px] w-full mx-auto"
                  style={{ cursor: onInspectCard ? "pointer" : "default" }}
                  onClick={() => onInspectCard?.(item.cardInstanceId)}
                >
                  <CardSlab
                    card={item.card}
                    slotIndex={item.serialNumber - 1}
                    compact
                    interactive
                    cosmeticFrame={frameClass}
                  />
                </div>
                <div className="mono" style={{ display: "flex", justifyContent: "space-between", fontSize: 11, color: "var(--t2)" }}>
                  <span>{item.card.rarity.toUpperCase()}</span>
                  <span>
                    {item.fundingSource === "FREE_DAILY"
                      ? "DAILY COLLECTIBLE"
                      : item.fundingSource === "REAL_USDC"
                        ? "VERIFIED SLAB"
                        : item.fundingSource}
                  </span>
                </div>
                {item.walrusBlobId && (
                  <div
                    className="mono"
                    style={{ fontSize: 10.5, color: "#34d399", display: "flex", alignItems: "center", gap: 5 }}
                  >
                    <ShieldCheck size={12} />
                    <span>Walrus Provenance Anchored</span>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {showcase.duelProfile ? (
        <div className="panel" data-testid="showcase-duel-profile" style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Shield size={16} style={{ color: TIER_META[showcase.duelProfile.tier].color }} />
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>
                Seasonal 3-Slab Deck Duel ({showcase.duelProfile.seasonId})
              </h2>
              <span
                className="mono"
                style={{
                  fontSize: 10.5,
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: 999,
                  color: TIER_META[showcase.duelProfile.tier].color,
                  background: TIER_META[showcase.duelProfile.tier].bg,
                  border: `1px solid ${TIER_META[showcase.duelProfile.tier].border}`,
                }}
              >
                {TIER_META[showcase.duelProfile.tier].label}
              </span>
            </div>

            <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }} className="mono">
              <div>
                <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Challenger Rating</div>
                <strong style={{ fontSize: 15, color: "var(--primary)" }}>
                  {showcase.duelProfile.rating}{" "}
                  <span style={{ fontSize: 11, color: "var(--t3)", fontWeight: 500 }}>
                    (Peak {showcase.duelProfile.peakRating})
                  </span>
                </strong>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: "var(--t3)" }}>W-L-D</div>
                <strong style={{ fontSize: 15 }}>
                  {showcase.duelProfile.wins}-{showcase.duelProfile.losses}-{showcase.duelProfile.draws}
                </strong>
              </div>
              <div>
                <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Defenses Won</div>
                <strong style={{ fontSize: 15, color: "#34d399" }}>
                  {showcase.duelProfile.defensesWon}
                </strong>
              </div>
            </div>
          </div>

          {showcase.duelProfile.recentDuels.length > 0 ? (
            <div style={{ display: "grid", gap: 8 }}>
              {showcase.duelProfile.recentDuels.map((d) => {
                const isChal = d.role === "CHALLENGER";
                const won =
                  (isChal && d.outcome === "CHALLENGER_WIN") ||
                  (!isChal && d.outcome === "DEFENDER_WIN");
                const drew = d.outcome === "DRAW";
                const viewerLanes = isChal ? d.challengerLaneWins : d.defenderLaneWins;
                const oppLanes = isChal ? d.defenderLaneWins : d.challengerLaneWins;
                const rowBody = (
                  <>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", minWidth: 0 }}>
                      <span
                        className="mono"
                        style={{
                          fontSize: 10.5,
                          fontWeight: 800,
                          color: won ? "#c7f284" : drew ? "#fbbf24" : "#fb7185",
                        }}
                      >
                        {won ? "WIN" : drew ? "DRAW" : "LOSS"}
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: "var(--t2)" }}>
                        {d.role} · {d.mode}
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: "var(--t1)" }}>
                        vs {d.opponentIsBot ? "Sentinel Bot" : shortAddr(d.opponentWallet)}
                      </span>
                      <span className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>
                        ({viewerLanes}–{oppLanes})
                      </span>
                    </div>
                    {onInspectDuel ? (
                      <span className="mono" style={{ fontSize: 11, color: "var(--primary)", flexShrink: 0 }}>
                        Replay →
                      </span>
                    ) : null}
                  </>
                );
                return onInspectDuel ? (
                  <button
                    key={d.duelId}
                    type="button"
                    className="dd-history-row text-left w-full"
                    onClick={() => onInspectDuel(d.duelId)}
                  >
                    {rowBody}
                  </button>
                ) : (
                  <div key={d.duelId} className="dd-history-row">
                    {rowBody}
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      <div
        className="mono"
        style={{
          fontSize: 11,
          color: "var(--t3)",
          display: "flex",
          alignItems: "center",
          gap: 6,
          justifyContent: "center",
        }}
      >
        <BookOpen size={12} />
        <span>
          Completed Sets: {showcase.stats.completedBindersCount} · Unique Cards Held: {showcase.stats.uniqueCardsOwned}
        </span>
      </div>
    </div>
  );
}
