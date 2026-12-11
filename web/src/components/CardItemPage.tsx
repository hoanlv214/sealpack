import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  Coins,
  Copy,
  ExternalLink,
  Layers,
  Send,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import { api, isCardBuybackEligible, type CardInstanceDetail, type OnChainVerificationResult } from "../services/api";
import { isValidEvmAddress, shortAddr } from "../services/wallet";
import { CardSlab } from "./CardArtwork";
import { CardDetailSkeleton } from "./SkeletonScreens";
import { VerifyPanel } from "./VerifyPanel";
import { friendlyError } from "../utils/errors";

interface CardItemPageProps {
  cardInstanceId: string;
  viewerWallet?: string;
  equippedFrameClass?: string | null;
  onBack: () => void;
  onBuyback?: (pullId: string) => Promise<void>;
  onUpdated?: () => void;
  onEnsureSession?: () => Promise<string | void>;
  onAskScout?: (pullId: string, prompt: string) => void;
  isPromoSession?: boolean;
}

function custodyLabel(detail: CardInstanceDetail): string {
  if (detail.custodyMode === "EXTERNAL_WALLET") return "Withdrawn to External Wallet";
  if (detail.custodyMode === "BURNED_RECLAIMED") return "Burned / Treasury Buyback";
  return "SealPack Vault Custody";
}

export function CardItemPage({
  cardInstanceId,
  viewerWallet,
  equippedFrameClass,
  onBack,
  onBuyback,
  onUpdated,
  onEnsureSession,
  onAskScout,
  isPromoSession = false,
}: CardItemPageProps) {
  const { activeNetwork, networkConfig } = useNetwork();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [detail, setDetail] = useState<CardInstanceDetail | null>(null);
  const [verifyingChain, setVerifyingChain] = useState(false);
  const [xpClaimed, setXpClaimed] = useState(false);
  const [minting, setMinting] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [buyingBack, setBuyingBack] = useState(false);
  const [recipientInput, setRecipientInput] = useState(viewerWallet || "");
  const [chainResult, setChainResult] = useState<OnChainVerificationResult | null>(null);
  const lastViewerWalletRef = useRef(viewerWallet || "");
  const reqIdRef = useRef(0);

  useEffect(() => {
    const next = viewerWallet || "";
    const prev = lastViewerWalletRef.current;
    if (next !== prev) {
      setRecipientInput((cur) => (!cur || cur === prev ? next : cur));
      lastViewerWalletRef.current = next;
    }
  }, [viewerWallet]);

  useEffect(() => {
    setChainResult(null);
  }, [cardInstanceId, activeNetwork]);

  const loadedKeyRef = useRef<string | null>(null);

  const loadDetail = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    const loadKey = `${activeNetwork}:${cardInstanceId}`;
    // Only show the full-page loader on first load of a card/network; silent refresh keeps child state.
    if (loadedKeyRef.current !== loadKey) setLoading(true);
    setError("");
    try {
      const res = await api.getCardDetail(cardInstanceId, viewerWallet);
      if (reqId !== reqIdRef.current) return;
      setDetail(res.card);
      setXpClaimed(Boolean(res.viewerVerifyXpClaimed));
      loadedKeyRef.current = loadKey;
    } catch (err) {
      if (reqId !== reqIdRef.current) return;
      setError(friendlyError(err, "Failed to load graded slab details"));
    } finally {
      if (reqId === reqIdRef.current) {
        setLoading(false);
      }
    }
  }, [activeNetwork, cardInstanceId, viewerWallet]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const copyText = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      toast.success(`Copied ${label}`);
    } catch {
      toast.error(`Unable to copy ${label}`);
    }
  };

  const handleMintOnChain = async () => {
    if (!detail) return;
    setMinting(true);
    const toastId = toast.loading(`Minting SealPackSlab ERC-721 on ${networkConfig.arc.chainName}...`);
    try {
      await onEnsureSession?.();
      const res = await api.mintCardOnChain(detail.cardInstanceId);
      setDetail(res.card);
      toast.success(`Minted ERC-721 Token #${res.card.erc721TokenId} on ${networkConfig.arc.chainName}`, { id: toastId });
      onUpdated?.();
    } catch (err) {
      toast.error(friendlyError(err, "ERC-721 mint failed"), { id: toastId });
    } finally {
      setMinting(false);
    }
  };

  const handleWithdraw = async () => {
    if (!detail) return;
    const owner = (detail.currentOwnerWallet || viewerWallet || "").trim();
    const recipient = (recipientInput || owner).trim();
    if (!isValidEvmAddress(owner) || !isValidEvmAddress(recipient)) {
      toast.error("Valid EVM owner and recipient wallet addresses (0x...) are required.");
      return;
    }
    setWithdrawing(true);
    const toastId = toast.loading("Authorizing wallet & withdrawing ERC-721 Slab...");
    try {
      if (onEnsureSession) {
        await onEnsureSession();
      }
      const res = await api.withdrawCardOnChain(detail.cardInstanceId, {
        ownerWallet: owner,
        recipientWallet: recipient,
      });
      setDetail(res.card);
      toast.success(`Slab withdrawn on-chain to ${shortAddr(recipient)}`, { id: toastId });
      onUpdated?.();
    } catch (err) {
      toast.error(friendlyError(err, "On-chain withdraw failed"), { id: toastId });
    } finally {
      setWithdrawing(false);
    }
  };

  const handleVerifyOnChain = async () => {
    if (!detail) return;
    setVerifyingChain(true);
    try {
      const res = await api.verifyCardOnChain(detail.cardInstanceId);
      setChainResult(res.verification);
      if (res.verification.verified) {
        toast.success(`Live Arc RPC confirmed Token #${res.verification.tokenId}`);
      }
    } catch (err) {
      toast.error(friendlyError(err, "Live on-chain verification failed"));
    } finally {
      setVerifyingChain(false);
    }
  };

  const handleBuyback = async () => {
    if (!detail || !onBuyback) return;
    setBuyingBack(true);
    try {
      await onBuyback(detail.cardInstanceId);
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      toast.error(friendlyError(err, "Instant Buyback failed"));
    } finally {
      setBuyingBack(false);
    }
  };

  const isFreeDaily = Boolean(
    detail && (detail.fundingSource === "FREE_DAILY" || detail.collectionId === "daily_capsule"),
  );
  const isViewerOwner = Boolean(
    viewerWallet &&
      detail?.currentOwnerWallet &&
      viewerWallet.toLowerCase() === detail.currentOwnerWallet.toLowerCase(),
  );

  return (
    <div className="ax-item-page" data-testid="card-item-page">
      <div className="panel ax-toolbar-card">
        <div className="ax-item-topbar">
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              data-testid="item-page-back-btn"
              className="btn btn-sm"
              onClick={onBack}
            >
              <ArrowLeft size={14} />
              <span>Back</span>
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => void copyText("Item URL", window.location.href)}
            >
              <Copy size={13} />
              <span>Copy Item Link</span>
            </button>
          </div>
          {detail && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span className="ax-status-pill mono is-open">
                {isFreeDaily
                  ? `${detail.blockchainName} · Off-chain Promo Collectible`
                  : `${detail.blockchainName} · ${detail.nftStandard}`}
              </span>
              <span
                className={`ax-status-pill mono ${
                  detail.ownershipState === "OWNED"
                    ? "is-opened"
                    : detail.ownershipState === "WITHDRAWN"
                      ? "is-open"
                      : "is-cancelled"
                }`}
              >
                {detail.ownershipState}
              </span>
            </div>
          )}
        </div>
      </div>

      {loading ? (
        <CardDetailSkeleton />
      ) : error || !detail ? (
        <div className="panel" style={{ padding: 28, color: "#fca5a5" }}>
          {error || "Card instance not found."}
        </div>
      ) : (
        <div className="ax-item-grid">
          {/* Left Hero Column */}
          <div className="ax-item-left">
            <div className="panel" style={{ padding: 18, display: "grid", gap: 14, justifyItems: "center" }}>
              <CardSlab
                card={detail.card}
                slotIndex={detail.slotIndex}
                cosmeticFrame={equippedFrameClass}
                silhouette={detail.ownershipState === "BOUGHT_BACK"}
                interactive
              />

              <VerifyPanel
                detail={detail}
                viewerWallet={viewerWallet}
                xpClaimed={xpClaimed}
                onVerified={async () => {
                  await loadDetail();
                  onUpdated?.();
                }}
              />

              <div className="ax-social-actions" style={{ width: "100%", justifyContent: "center" }}>
                {detail.mintStatus === "MINTED_ONCHAIN" && (
                  <button
                    type="button"
                    data-testid="item-verify-onchain-btn"
                    className="btn btn-sm"
                    disabled={verifyingChain}
                    onClick={() => void handleVerifyOnChain()}
                  >
                    <Layers size={14} />
                    <span>{verifyingChain ? "Checking Arc RPC..." : "Verify On-Chain Owner"}</span>
                  </button>
                )}
              </div>

              {chainResult && (
                <div
                  data-testid="item-onchain-result"
                  className="mono"
                  style={{
                    width: "100%",
                    fontSize: 11.5,
                    padding: "10px 12px",
                    borderRadius: 12,
                    border: "1px solid rgba(16, 185, 129, 0.38)",
                    background: "rgba(16, 185, 129, 0.08)",
                    color: "#a7f3d0",
                    wordBreak: "break-all",
                    display: "grid",
                    gap: 4,
                  }}
                >
                  <div>Live Arc RPC Owner: {chainResult.onChainOwner || (chainResult.burned ? "0x0000... (Burned on Buyback)" : "None")}</div>
                  <div>On-Chain Vault ID: {chainResult.vaultId || "-"} · Grading ID: {chainResult.gradingId || "-"}</div>
                  <div>Token ID: #{chainResult.tokenId} · Burned: {String(chainResult.burned)}</div>
                </div>
              )}
            </div>
          </div>

          {/* Right Specification Column (4 Jupiter-Style Sections + Actions) */}
          <div className="ax-item-right">
            <div className="panel" style={{ padding: 18, display: "grid", gap: 14 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: 12 }}>
                <div style={{ minWidth: 0 }}>
                  <h1 style={{ margin: 0, fontSize: 22, fontWeight: 900, lineHeight: 1.2 }}>
                    {detail.releaseYear} #{detail.serialNumber} {detail.card.name}
                  </h1>
                  <div className="ax-social-meta-row" style={{ marginTop: 6 }}>
                    <span>Owned by <strong className="mono">{detail.currentOwnerWallet ? shortAddr(detail.currentOwnerWallet) : "Treasury Reclaimed"}</strong></span>
                    <span>Year <strong>{detail.releaseYear}</strong></span>
                    <span>Origin <strong className="mono">{detail.originType}</strong></span>
                  </div>
                </div>

                <div style={{ textAlign: "right" }}>
                  <div style={{ fontSize: 11, color: "var(--t3)", textTransform: "uppercase", letterSpacing: "0.06em" }}>
                    Est. value
                  </div>
                  <div className="mono" style={{ fontSize: 20, fontWeight: 900, color: "var(--gold)" }}>
                    ${detail.card.fmvUsdc.toFixed(4)}
                  </div>
                </div>
              </div>

              {/* Action Strip */}
              <div className="ax-social-actions">
                {isViewerOwner && detail.ownershipState === "OWNED" && detail.mintStatus === "NONE" && !isFreeDaily && (
                  <button
                    type="button"
                    data-testid="item-mint-btn"
                    className="btn btn-primary btn-sm"
                    disabled={minting || isPromoSession}
                    title={
                      isPromoSession
                        ? "Promo Pass · Connect a real wallet to mint ERC-721 slabs on-chain"
                        : undefined
                    }
                    onClick={() => void handleMintOnChain()}
                  >
                    <Sparkles size={14} />
                    <span>
                      {isPromoSession
                        ? "Real Wallet Required"
                        : minting
                          ? "Minting on Arc..."
                          : "Mint ERC-721 On-Chain"}
                    </span>
                  </button>
                )}

                {isViewerOwner && detail.ownershipState === "OWNED" && !isFreeDaily && onAskScout && (
                  <button
                    type="button"
                    data-testid="item-ask-scout-btn"
                    className="btn btn-sm"
                    style={{
                      borderColor: "rgba(199, 242, 132, 0.35)",
                      background: "rgba(199, 242, 132, 0.1)",
                      color: "#C7F284",
                    }}
                    onClick={() =>
                      onAskScout(
                        detail.cardInstanceId,
                        `Evaluate Hold vs Instant Buyback economics and binder impact for pullId ${detail.cardInstanceId} (${detail.card.name}), and verify its pull proof.`,
                      )
                    }
                  >
                    <Sparkles size={14} />
                    <span>AI Hold vs Buyback</span>
                  </button>
                )}

                {isViewerOwner && detail.ownershipState === "OWNED" && onBuyback && (
                  isCardBuybackEligible(detail) ? (
                    <button
                      type="button"
                      data-testid="item-buyback-btn"
                      className="btn btn-gold btn-sm"
                      disabled={buyingBack}
                      onClick={() => void handleBuyback()}
                    >
                      <Coins size={14} />
                      <span>{buyingBack ? "Settling..." : `Instant Buyback ($${detail.buybackValueUsdc.toFixed(4)})`}</span>
                    </button>
                  ) : (
                    <span
                      className="mono"
                      data-testid="item-buyback-na-badge"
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
                    <span>Arc Reveal Tx</span>
                    <ExternalLink size={12} />
                  </a>
                )}

                {detail.withdrawExplorerUrl && (
                  <a
                    href={detail.withdrawExplorerUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-sm"
                    style={{ textDecoration: "none" }}
                  >
                    <span>Arc Withdraw Tx</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>

              {/* Withdraw to External Wallet Box (hidden for non-owners and off-chain FREE_DAILY collectibles) */}
              {isViewerOwner && detail.ownershipState === "OWNED" && !isFreeDaily && (
                <div
                  style={{
                    padding: 12,
                    borderRadius: 12,
                    border: "1px solid var(--bdr)",
                    background: "rgba(15, 23, 42, 0.55)",
                    display: "grid",
                    gap: 8,
                  }}
                >
                  <div style={{ fontSize: 12, fontWeight: 700, color: "var(--t1)" }}>
                    Withdraw ERC-721 Slab to External Arc Wallet
                  </div>
                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                    <input
                      data-testid="item-withdraw-recipient-input"
                      className="ax-input mono"
                      style={{ flex: "1 1 240px" }}
                      value={recipientInput}
                      onChange={(e) => setRecipientInput(e.target.value)}
                      placeholder="Recipient 0x... Arc address"
                    />
                    <button
                      type="button"
                      data-testid="item-withdraw-btn"
                      className="btn btn-primary btn-sm"
                      disabled={withdrawing || isPromoSession}
                      title={
                        isPromoSession
                          ? "Promo Pass · Connect a real wallet to withdraw slabs on-chain"
                          : undefined
                      }
                      onClick={() => void handleWithdraw()}
                    >
                      <Send size={13} />
                      <span>
                        {isPromoSession
                          ? "Real Wallet Required"
                          : withdrawing
                            ? "Withdrawing..."
                            : "Withdraw NFT"}
                      </span>
                    </button>
                  </div>
                  <div style={{ fontSize: 11, color: "var(--t3)" }}>
                    Withdrawing moves the ERC-721 token out of Vault Custody to your personal address and locks internal 90% buyback.
                  </div>
                </div>
              )}
            </div>

            {/* 4 Specification Cards */}
            <div className="ax-spec-grid">
              {/* 1. Grading */}
              <div className="ax-spec-card" data-testid="spec-grading">
                <h3 className="ax-spec-title">Grading</h3>
                <div className="ax-spec-rows">
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Grading company</span>
                    <span className="ax-spec-val">{detail.gradingCompany}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Grading ID</span>
                    <span className="ax-spec-val mono">{detail.gradingId}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Grade</span>
                    <span className="ax-spec-val">{detail.card.grade}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Generic Grade</span>
                    <span className="ax-spec-val mono">{detail.genericGrade}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Est. value</span>
                    <span className="ax-spec-val mono" style={{ color: "var(--gold)" }}>
                      ${detail.card.fmvUsdc.toFixed(4)}
                    </span>
                  </div>
                </div>
              </div>

              {/* 2. Metadata */}
              <div className="ax-spec-card" data-testid="spec-metadata">
                <h3 className="ax-spec-title">Metadata</h3>
                <div className="ax-spec-rows">
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Set</span>
                    <span className="ax-spec-val">{detail.card.set}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Card Name</span>
                    <span className="ax-spec-val">{detail.card.name}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Parallel</span>
                    <span className="ax-spec-val">{detail.parallelLabel}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Collectible</span>
                    <span className="ax-spec-val">{detail.card.rarity.toUpperCase()} · {detail.card.edition}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Owner</span>
                    <span className="ax-spec-val mono">
                      {detail.currentOwnerWallet ? shortAddr(detail.currentOwnerWallet) : "Treasury"}
                    </span>
                  </div>
                </div>
              </div>

              {/* 3. Contract Info */}
              <div className="ax-spec-card" data-testid="spec-contract">
                <h3 className="ax-spec-title">Contract Info</h3>
                <div className="ax-spec-rows">
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Token ID</span>
                    <span className="ax-spec-val mono">
                      {detail.erc721TokenId ? (
                        detail.tokenExplorerUrl ? (
                          <a href={detail.tokenExplorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary)", textDecoration: "none" }}>
                            #{detail.erc721TokenId} <ExternalLink size={11} style={{ display: "inline" }} />
                          </a>
                        ) : (
                          `#${detail.erc721TokenId}`
                        )
                      ) : (
                        detail.mintStatus
                      )}
                    </span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Blockchain</span>
                    <span className="ax-spec-val">{detail.blockchainName} ({detail.chainId})</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Collection</span>
                    <span className="ax-spec-val mono">
                      {detail.erc721Contract ? (
                        detail.contractExplorerUrl ? (
                          <a href={detail.contractExplorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary)", textDecoration: "none" }}>
                            {shortAddr(detail.erc721Contract)} <ExternalLink size={11} style={{ display: "inline" }} />
                          </a>
                        ) : (
                          shortAddr(detail.erc721Contract)
                        )
                      ) : detail.fundingSource === "FREE_DAILY" ? (
                        "Off-chain Collectible (Not ERC-721)"
                      ) : (
                        "Pending Deploy/Mint"
                      )}
                    </span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Standard</span>
                    <span className="ax-spec-val">{detail.nftStandard}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Mint Tx</span>
                    <span className="ax-spec-val mono">
                      {detail.mintTxHash && detail.mintExplorerUrl ? (
                        <a href={detail.mintExplorerUrl} target="_blank" rel="noopener noreferrer" style={{ color: "var(--primary)", textDecoration: "none" }}>
                          {shortAddr(detail.mintTxHash)} <ExternalLink size={11} style={{ display: "inline" }} />
                        </a>
                      ) : (
                        "-"
                      )}
                    </span>
                  </div>
                </div>
              </div>

              {/* 4. Vault Details */}
              <div className="ax-spec-card" data-testid="spec-vault">
                <h3 className="ax-spec-title">Vault Details</h3>
                <div className="ax-spec-rows">
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Vault ID</span>
                    <span className="ax-spec-val mono">{detail.vaultId}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Custody Mode</span>
                    <span className="ax-spec-val">{custodyLabel(detail)}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Slot / Pool</span>
                    <span className="ax-spec-val mono">#{detail.slotIndex + 1} · {detail.machineId}</span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Walrus Blob</span>
                    <span className="ax-spec-val mono" title={detail.walrusBlobId || ""}>
                      {detail.fundingSource === "FREE_DAILY"
                        ? "N/A (Off-chain Promo)"
                        : detail.walrusBlobId
                          ? `${detail.walrusBlobId.slice(0, 14)}...`
                          : "Pending"}
                    </span>
                  </div>
                  <div className="ax-spec-row">
                    <span className="ax-spec-label">Proof SHA-256</span>
                    <span className="ax-spec-val mono" title={detail.receiptContentSha256}>
                      {detail.receiptContentSha256.slice(0, 14)}...
                    </span>
                  </div>
                </div>
              </div>
            </div>

            {/* Ownership Timeline */}
            <div className="ax-spec-card">
              <h3 className="ax-spec-title" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Clock size={12} />
                <span>Append-Only Ownership Timeline ({detail.ownershipTimeline.length})</span>
              </h3>
              <div className="ax-spec-rows">
                {detail.ownershipTimeline.map((evt) => (
                  <div key={evt.eventId} className="ax-spec-row" style={{ flexWrap: "wrap" }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                      <CheckCircle2 size={12} style={{ color: "var(--primary)", flexShrink: 0 }} />
                      <strong className="mono">{evt.eventType}</strong>
                      <span style={{ color: "var(--t3)" }}>
                        {evt.fromState ? `${evt.fromState} → ` : ""}
                        {evt.toState}
                      </span>
                    </span>
                    <span className="mono" style={{ fontSize: 11.5, color: "var(--t3)" }}>
                      {evt.toWallet ? `${shortAddr(evt.toWallet)} · ` : ""}
                      {new Date(evt.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
