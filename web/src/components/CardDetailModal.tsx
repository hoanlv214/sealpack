import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Clock, Coins, ExternalLink, ShieldAlert, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { api, isCardBuybackEligible, type CardInstanceDetail } from "../services/api";
import { CardSlab } from "./CardArtwork";
import { CardDetailSkeleton } from "./SkeletonScreens";
import { VerifyPanel } from "./VerifyPanel";
import { friendlyError } from "../utils/errors";

interface CardDetailModalProps {
  cardInstanceId: string;
  viewerWallet?: string;
  equippedFrameClass?: string | null;
  onClose: () => void;
  onBuyback?: (pullId: string) => Promise<void>;
  onUpdated?: () => void;
  onOpenFullPage?: (cardInstanceId: string) => void;
}

export function CardDetailModal({
  cardInstanceId,
  viewerWallet,
  equippedFrameClass,
  onClose,
  onBuyback,
  onUpdated,
  onOpenFullPage,
}: CardDetailModalProps) {
  const [loading, setLoading] = useState(true);
  const [buyingBack, setBuyingBack] = useState(false);
  const [detail, setDetail] = useState<CardInstanceDetail | null>(null);
  const [xpClaimed, setXpClaimed] = useState(false);
  const [error, setError] = useState("");

  const loadDetail = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.getCardDetail(cardInstanceId, viewerWallet);
      setDetail(res.card);
      setXpClaimed(Boolean(res.viewerVerifyXpClaimed));
    } catch (e) {
      setError(friendlyError(e, "Failed to load card provenance details"));
    } finally {
      setLoading(false);
    }
  }, [cardInstanceId, viewerWallet]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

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

  const isViewerOwner = Boolean(
    viewerWallet &&
      detail?.currentOwnerWallet &&
      viewerWallet.trim().toLowerCase() === detail.currentOwnerWallet.trim().toLowerCase(),
  );

  const handleTriggerBuyback = async () => {
    if (!detail || !onBuyback) return;
    setBuyingBack(true);
    try {
      await onBuyback(detail.cardInstanceId);
      await loadDetail();
      onUpdated?.();
    } catch {
      /* error toast handled by parent */
    } finally {
      setBuyingBack(false);
    }
  };

  const revealProof = detail?.proofs.find((p) => p.proofKind === "REVEAL_RECEIPT");

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Card Detail and Provenance"
      onClick={onClose}
      data-testid="card-detail-modal"
    >
      <div
        className="modal-card"
        style={{ width: "min(780px, 100%)", maxHeight: "90vh", overflowY: "auto" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Sparkles size={19} style={{ color: "var(--primary)" }} />
            <h3 style={{ margin: 0, fontSize: 17.5, fontWeight: 800 }}>Card Detail &amp; Provenance</h3>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close card detail modal">
            <X size={15} />
          </button>
        </div>

        {loading && !detail ? (
          <CardDetailSkeleton />
        ) : error ? (
          <div style={{ padding: 14, color: "#fda4af", fontSize: 13 }}>{error}</div>
        ) : detail ? (
          <div style={{ display: "grid", gap: 16 }}>
            <div className="grid grid-cols-1 sm:grid-cols-[210px_minmax(0,1fr)] gap-4 items-start">
              <div className="max-w-[210px] w-full mx-auto">
                <CardSlab
                  card={detail.card}
                  slotIndex={detail.slotIndex}
                  interactive={detail.ownershipState === "OWNED"}
                  cosmeticFrame={detail.ownershipState === "OWNED" ? equippedFrameClass : null}
                  silhouette={detail.ownershipState !== "OWNED"}
                />
              </div>

              <div style={{ display: "grid", gap: 10 }}>
                <div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 6 }}>
                    <span
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        border: "1px solid var(--bdr)",
                        background:
                          detail.ownershipState === "OWNED"
                            ? "rgba(16, 185, 129, 0.14)"
                            : detail.ownershipState === "BUYBACK_PENDING"
                              ? "rgba(245, 158, 11, 0.16)"
                              : detail.ownershipState === "TRADE_PENDING"
                                ? "rgba(56, 189, 248, 0.16)"
                                : "rgba(148, 163, 184, 0.12)",
                        color:
                          detail.ownershipState === "OWNED"
                            ? "#34d399"
                            : detail.ownershipState === "BUYBACK_PENDING"
                              ? "#fbbf24"
                              : detail.ownershipState === "TRADE_PENDING"
                                ? "#38bdf8"
                                : "var(--t2)",
                      }}
                    >
                      Ownership: {detail.ownershipState}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        border: "1px solid var(--bdr)",
                        background: detail.mintStatus === "MINTED_ONCHAIN" ? "rgba(199, 242, 132, 0.14)" : "rgba(255,255,255,0.04)",
                        color: detail.mintStatus === "MINTED_ONCHAIN" ? "var(--primary)" : "var(--t2)",
                      }}
                    >
                      {detail.fundingSource === "FREE_DAILY" || detail.collectionId === "daily_capsule"
                        ? "Off-chain Daily Collectible"
                        : detail.mintStatus === "MINTED_ONCHAIN" && detail.erc721TokenId
                          ? `ERC-721 #${detail.erc721TokenId}`
                          : `Mint: ${detail.mintStatus === "NONE" ? "Vaulted (Pre-Mint)" : detail.mintStatus}`}
                    </span>
                    <span
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        border: "1px solid var(--bdr)",
                        background: "rgba(255,255,255,0.04)",
                        color: "var(--t3)",
                      }}
                    >
                      Vault: {detail.vaultId}
                    </span>
                  </div>
                  <h4 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>{detail.card.name}</h4>
                  <div style={{ fontSize: 12.5, color: "var(--t2)", marginTop: 3 }}>
                    {detail.card.set} · {detail.card.grade} · Slot #{detail.slotIndex + 1} · Serial #{detail.serialNumber}
                  </div>
                </div>

                <div className="panel" style={{ padding: 10, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
                  <div>
                    <div style={{ fontSize: 10.5, color: "var(--t3)" }}>FMV</div>
                    <strong className="mono">${detail.card.fmvUsdc.toFixed(4)}</strong>
                  </div>
                  <div>
                    <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Buyback Value</div>
                    <strong className="mono" style={{ color: "var(--gold)" }}>${detail.buybackValueUsdc.toFixed(4)}</strong>
                  </div>
                  <div>
                    <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Score v1</div>
                    <strong className="mono" style={{ color: detail.scoreContributionV1.eligible ? "var(--primary)" : "var(--t3)" }}>
                      {detail.scoreContributionV1.eligible
                        ? `+${detail.scoreContributionV1.basePoints} (+${detail.scoreContributionV1.maxWithDuplicateBonus} dup)`
                        : detail.fundingSource === "FREE_DAILY" || detail.collectionId === "daily_capsule"
                          ? "0 (Daily Collectible)"
                          : "0 (Not Held)"}
                    </strong>
                  </div>
                </div>

                {/* Action buttons */}
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  {detail.ownershipState === "TRADE_PENDING" && (
                    <div
                      className="mono"
                      data-testid="detail-trade-lock-note"
                      style={{
                        fontSize: 11.5,
                        padding: "6px 10px",
                        borderRadius: 10,
                        border: "1px solid rgba(56, 189, 248, 0.35)",
                        background: "rgba(56, 189, 248, 0.08)",
                        color: "#7dd3fc",
                      }}
                    >
                      Escrowed in an open P2P trade offer. Instant buyback is locked until the swap settles or cancels.
                    </div>
                  )}

                  {detail.ownershipState === "OWNED" && isViewerOwner && onBuyback && (
                    isCardBuybackEligible(detail) ? (
                      <button
                        type="button"
                        className="btn btn-gold btn-sm"
                        disabled={buyingBack}
                        onClick={handleTriggerBuyback}
                      >
                        <Coins size={14} />
                        <span>{buyingBack ? "Settling..." : `Instant Buyback ($${detail.buybackValueUsdc.toFixed(4)})`}</span>
                      </button>
                    ) : (
                      <span
                        className="mono"
                        style={{
                          fontSize: 11,
                          padding: "6px 10px",
                          borderRadius: 8,
                          border: "1px solid var(--bdr)",
                          color: "var(--t3)",
                        }}
                      >
                        Collectible Only · Buyback N/A
                      </span>
                    )
                  )}

                  {detail.legacyPull?.arcPayment.explorerUrl && (
                    <a
                      href={detail.legacyPull.arcPayment.explorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      style={{ textDecoration: "none" }}
                    >
                      Arc Reveal Tx <ExternalLink size={12} />
                    </a>
                  )}

                  {detail.tokenExplorerUrl && (
                    <a
                      href={detail.tokenExplorerUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      style={{ textDecoration: "none" }}
                    >
                      ArcScan NFT #{detail.erc721TokenId} <ExternalLink size={12} />
                    </a>
                  )}

                  <button
                    type="button"
                    data-testid="detail-view-full-page-btn"
                    className="btn btn-sm"
                    onClick={() => {
                      onClose();
                      if (onOpenFullPage) {
                        onOpenFullPage(detail.cardInstanceId);
                      } else {
                        window.location.hash = `#/items/${encodeURIComponent(detail.cardInstanceId)}`;
                      }
                    }}
                  >
                    View full page <ExternalLink size={12} />
                  </button>
                </div>

                <VerifyPanel
                  detail={detail}
                  viewerWallet={viewerWallet}
                  xpClaimed={xpClaimed}
                  onVerified={async () => {
                    await loadDetail();
                    onUpdated?.();
                  }}
                />
              </div>
            </div>

            {/* Proof & Ownership Details */}
            <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--bdr)", background: "rgba(34, 211, 238, 0.05)" }}>
              <div className="mono" style={{ fontSize: 11, color: "#67e8f9", display: "flex", alignItems: "center", gap: 6, marginBottom: 6 }}>
                <ShieldAlert size={13} />
                HOW PROOF &amp; OWNERSHIP WORK
              </div>
              <p style={{ margin: "0 0 8px 0", fontSize: 12, color: "var(--t2)" }}>{detail.evidenceBoundaryNote}</p>
              <div className="mono" style={{ display: "grid", gap: 4, fontSize: 11, color: "var(--t3)", wordBreak: "break-all" }}>
                <div>• Current Owner (Vault Ledger): {detail.currentOwnerWallet || "Returned to Treasury (Bought Back)"}</div>
                {detail.fundingSource === "FREE_DAILY" ? (
                  <>
                    <div>• Distribution Mode: Off-chain Promo (Server CSPRNG · Not Walrus Pre-Sealed)</div>
                    <div>• Claim Receipt SHA-256: {detail.receiptContentSha256}</div>
                    <div>• Distribution Ref: {detail.slotCommitment}</div>
                  </>
                ) : (
                  <>
                    <div>• Reveal Receipt SHA-256: {detail.receiptContentSha256}</div>
                    <div>• Walrus Proof Blob: {detail.walrusBlobId || "Anchoring to Walrus..."}</div>
                    <div>• Walrus Verified Hash: {detail.walrusBlobSha256 || (revealProof?.walrusBlobSha256 || "Click Verify Proof above to confirm")}</div>
                    <div>• Pre-Seal Commitment: {detail.slotCommitment}</div>
                  </>
                )}
              </div>
            </div>

            {/* Append-Only Ownership Timeline */}
            <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--bdr)", background: "rgba(255,255,255,0.02)" }}>
              <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginBottom: 8, display: "flex", alignItems: "center", gap: 6 }}>
                <Clock size={12} />
                APPEND-ONLY OWNERSHIP TIMELINE ({detail.ownershipTimeline.length} EVENTS)
              </div>
              <div style={{ display: "grid", gap: 8 }}>
                {detail.ownershipTimeline.map((evt) => (
                  <div
                    key={evt.eventId}
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 8,
                      padding: "6px 10px",
                      borderRadius: 8,
                      background: "rgba(255,255,255,0.03)",
                      fontSize: 12,
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                      <CheckCircle2 size={13} style={{ color: "#34d399" }} />
                      <strong className="mono" style={{ fontSize: 11.5 }}>{evt.eventType}</strong>
                      <span className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>
                        {evt.fromState ? `${evt.fromState} → ${evt.toState}` : `→ ${evt.toState}`}
                      </span>
                    </div>
                    <span className="mono" style={{ fontSize: 10.5, color: "var(--t3)" }}>
                      {new Date(evt.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
