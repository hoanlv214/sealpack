import { useEffect, useState } from "react";
import { Check, Copy, ExternalLink, ShieldCheck, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import { api, type PullRecord } from "../services/api";
import { ProofModalSkeleton } from "./SkeletonScreens";
import { friendlyError } from "../utils/errors";

interface ProofModalProps {
  pullId: string;
  onClose: () => void;
  onAskScout?: (pullId: string, prompt: string) => void;
}

export function ProofModal({ pullId, onClose, onAskScout }: ProofModalProps) {
  const { networkConfig } = useNetwork();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [data, setData] = useState<{
    verified: boolean;
    offchainPromo?: boolean;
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
  } | null>(null);
  const [copiedCli, setCopiedCli] = useState(false);

  const runVerify = async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.verifyPull(pullId);
      setData(res);
    } catch (e) {
      setError(friendlyError(e, "Failed to verify pull"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void runVerify();
  }, [pullId]);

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

  const cliCmd = data?.walrusVerification.cliVerifyCommand || data?.pull.walrusPullProof?.cliVerifyCommand;
  const walrusNet =
    data?.walrusVerification.walrusNetwork ||
    (data?.pull.walrusPullProof?.walrusUrl?.includes("walrus-mainnet") ||
    data?.pull.walrusPullProof?.publicationSlug?.includes("mainnet")
      ? "mainnet"
      : data?.pull.walrusPullProof?.walrusUrl?.includes("walrus-testnet") ||
          data?.pull.walrusPullProof?.publicationSlug === "sealpack-gacha-vault"
        ? "testnet"
        : networkConfig.walrus.network);
  const walrusStatusLabel = (() => {
    if (!data) return "STAGED";
    if (data.walrusVerification.sha256Match) return "MATCH ✓";
    switch (data.walrusVerification.source) {
      case "mock_test_anchor":
        return "MOCK TEST DATA";
      case "entry_not_found":
        return "ENTRY NOT FOUND";
      case "walrus_blob_unavailable":
        return "BLOB EXPIRED / UNAVAILABLE";
      default:
        return "STAGED";
    }
  })();

  const copyCli = async () => {
    if (!cliCmd) return;
    try {
      await navigator.clipboard.writeText(cliCmd);
      setCopiedCli(true);
      toast.success("Copied Morse verify CLI command");
      window.setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      toast.error("Failed to copy CLI command");
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Unrigged Pull Proof"
      data-testid="proof-modal"
      onClick={onClose}
    >
      <div className="modal-card" style={{ width: "min(620px, 100%)" }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ShieldCheck size={20} style={{ color: "var(--accent-2)" }} />
            <h3 style={{ margin: 0, fontSize: 17, fontWeight: 800 }}>Unrigged Pull Proof</h3>
          </div>
          <button type="button" className="btn btn-sm" onClick={onClose} aria-label="Close proof modal">
            <X size={15} />
          </button>
        </div>

        {loading ? (
          <ProofModalSkeleton />
        ) : error ? (
          <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10, alignItems: "flex-start" }}>
            <div style={{ color: "#fda4af", fontSize: 13 }}>{error}</div>
            <button type="button" className="btn btn-sm" onClick={() => void runVerify()}>
              Retry Verification
            </button>
          </div>
        ) : data?.offchainPromo ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div
              style={{
                padding: 12,
                borderRadius: 12,
                border: "1px solid var(--bdr)",
                background: "rgba(148, 163, 184, 0.08)",
              }}
            >
              <strong style={{ fontSize: 13.5 }}>OFF-CHAIN PROMO DISTRIBUTION (SERVER CSPRNG)</strong>
              <p style={{ margin: "6px 0 0", fontSize: 12.5, color: "var(--t2)" }}>
                Daily Capsule collectibles are $0 check-in rewards distributed via server CSPRNG. They are not
                pre-sealed on Walrus and are not eligible for USDC buyback or ERC-721 withdrawal.
              </p>
            </div>
          </div>
        ) : data ? (
          <div style={{ display: "grid", gap: 12 }}>
            <div
              style={{
                padding: 12,
                borderRadius: 12,
                border: `1px solid ${data.verified ? "rgba(16,185,129,0.4)" : "rgba(245,158,11,0.4)"}`,
                background: data.verified ? "rgba(16,185,129,0.1)" : "rgba(245,158,11,0.1)",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <strong style={{ color: data.verified ? "#34d399" : "#fbbf24", fontSize: 13.5 }}>
                {data.verified ? "CRYPTOGRAPHICALLY VERIFIED · UNRIGGED" : "LOCAL / PARTIAL VERIFICATION"}
              </strong>
              <span className="mono" style={{ fontSize: 11.5, color: "var(--t2)" }}>
                Slot #{data.pull.slotIndex + 1} · {data.pull.card.name}
              </span>
            </div>

            {/* Step 1: Sealed Pool before sale */}
            <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--bdr)", background: "rgba(255,255,255,0.02)" }}>
              <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginBottom: 4 }}>
                1 · PRE-SEALED MACHINE POOL (WALRUS MORSE SEAL REV 0)
              </div>
              <div style={{ fontSize: 12.5 }}>
                Sealed Before Payment: <strong style={{ color: "#34d399" }}>{data.sealedBeforePayment ? "YES ✓" : "NO"}</strong> ·{" "}
                Leaf SHA-256 Commitment: <strong style={{ color: "#34d399" }}>{data.commitmentMatch ? "EXACT MATCH ✓" : "MISMATCH"}</strong>
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginTop: 6, wordBreak: "break-all" }}>
                Leaf Commitment: {data.pull.slotCommitment}
              </div>
              {data.pull.walrusPoolSeal?.suiTxUrl && (
                <div style={{ marginTop: 6, display: "flex", gap: 12, flexWrap: "wrap" }}>
                  <a href={data.pull.walrusPoolSeal.suiTxUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                    Pool Seal SuiScan <ExternalLink size={11} style={{ display: "inline" }} />
                  </a>
                  {data.pull.walrusPoolSeal.walrusUrl && (
                    <a href={data.pull.walrusPoolSeal.walrusUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                      Encrypted Blob <ExternalLink size={11} style={{ display: "inline" }} />
                    </a>
                  )}
                </div>
              )}
            </div>

            {/* Step 2: Arc USDC Payment */}
            <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--bdr)", background: "rgba(255,255,255,0.02)" }}>
              <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginBottom: 4 }}>
                2 · {networkConfig.arc.chainName.toUpperCase()} USDC SETTLEMENT &amp; SLOT ENTROPY
              </div>
              <div style={{ fontSize: 12.5 }}>
                Amount: <strong className="mono">${data.pull.arcPayment.amountUsdc.toFixed(4)} USDC</strong> · Block #{data.pull.arcPayment.blockNumber}
              </div>
              <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginTop: 6, wordBreak: "break-all" }}>
                Entropy Digest: {data.pull.entropyDigest}
              </div>
              <div style={{ marginTop: 6 }}>
                <a href={data.pull.arcPayment.explorerUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                  Inspect ArcScan Tx {data.pull.arcPayment.txHash.slice(0, 12)}… <ExternalLink size={11} style={{ display: "inline" }} />
                </a>
              </div>
            </div>

            {/* Step 3: Walrus Public Pull Receipt */}
            <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--bdr)", background: "rgba(255,255,255,0.02)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <div className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>
                  3 · IMMUTABLE REVEAL RECEIPT (WALRUS STORAGE NODES)
                </div>
                <span
                  className="mono"
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    padding: "2px 7px",
                    borderRadius: 999,
                    border: `1px solid ${walrusNet === "mainnet" ? "rgba(199,242,132,0.35)" : "rgba(251,191,36,0.35)"}`,
                    color: walrusNet === "mainnet" ? "#C7F284" : "#fbbf24",
                  }}
                >
                  {walrusNet === "mainnet" ? "WALRUS MAINNET" : "WALRUS TESTNET"}
                </span>
              </div>
              <div style={{ fontSize: 12.5 }}>
                Read Source: <strong className="mono">{data.walrusVerification.source}</strong> ·{" "}
                Live SHA-256: <strong style={{ color: data.walrusVerification.sha256Match ? "#34d399" : "#fbbf24" }}>
                  {walrusStatusLabel}
                </strong>
              </div>
              {data.walrusVerification.actualSha256 && (
                <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginTop: 6, wordBreak: "break-all" }}>
                  Walrus Bytes SHA-256: {data.walrusVerification.actualSha256}
                </div>
              )}
              <div style={{ marginTop: 8, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
                {data.pull.walrusPullProof?.suiTxUrl && (
                  <a href={data.pull.walrusPullProof.suiTxUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                    Reveal SuiScan <ExternalLink size={11} style={{ display: "inline" }} />
                  </a>
                )}
                {data.pull.walrusPullProof?.walrusUrl && (
                  <a href={data.pull.walrusPullProof.walrusUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                    Walrus Blob JSON <ExternalLink size={11} style={{ display: "inline" }} />
                  </a>
                )}
                {cliCmd && (
                  <button type="button" className="btn btn-sm" onClick={copyCli}>
                    {copiedCli ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedCli ? "Copied CLI" : "Copy Morse CLI"}</span>
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={runVerify}>
                Re-Verify Live on Arc &amp; Walrus
              </button>
              {onAskScout && (
                <button
                  type="button"
                  data-testid="proof-ask-scout-btn"
                  className="btn"
                  style={{
                    borderColor: "rgba(199, 242, 132, 0.35)",
                    background: "rgba(199, 242, 132, 0.1)",
                    color: "#C7F284",
                  }}
                  onClick={() =>
                    onAskScout(
                      data.pull.pullId,
                      `Verify pull proof and evaluate Hold vs Instant Buyback economics for pullId ${data.pull.pullId} (${data.pull.card.name}). Explain each cryptographic check clearly.`,
                    )
                  }
                >
                  <Sparkles size={14} />
                  <span>Audit &amp; Explain with AI Scout</span>
                </button>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
