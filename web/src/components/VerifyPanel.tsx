import { useEffect, useState } from "react";
import { CheckCircle2, RefreshCw, ShieldCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { api, type CardInstanceDetail } from "../services/api";
import { friendlyError } from "../utils/errors";

type VerifyResult = Awaited<ReturnType<typeof api.verifyPull>>;

interface VerifyPanelProps {
  detail: CardInstanceDetail;
  viewerWallet?: string;
  /** True when this wallet already received the one-time +15 XP for this card. */
  xpClaimed: boolean;
  onVerified: () => void | Promise<void>;
}

function CheckRow({ ok, label, hint }: { ok: boolean; label: string; hint?: string }) {
  return (
    <div style={{ display: "flex", gap: 8, alignItems: "flex-start", fontSize: 11.5, minWidth: 0 }}>
      {ok ? (
        <CheckCircle2 size={13} style={{ color: "#34d399", flexShrink: 0, marginTop: 1 }} />
      ) : (
        <XCircle size={13} style={{ color: "#f87171", flexShrink: 0, marginTop: 1 }} />
      )}
      <div style={{ minWidth: 0, overflowWrap: "anywhere" }}>
        <div style={{ color: "var(--t1)", fontWeight: 600 }}>{label}</div>
        {hint && <div className="mono" style={{ color: "var(--t3)" }}>{hint}</div>}
      </div>
    </div>
  );
}

/**
 * Verify is a live, read-only audit: it recomputes the slot commitment and re-reads
 * the Walrus blob. XP (+15) is granted only once per wallet+card; re-running is free.
 */
export function VerifyPanel({ detail, viewerWallet, xpClaimed, onVerified }: VerifyPanelProps) {
  const [busy, setBusy] = useState(false);
  const [claimed, setClaimed] = useState(xpClaimed);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [usedWallet, setUsedWallet] = useState(false);

  useEffect(() => {
    setClaimed(xpClaimed);
  }, [xpClaimed, detail.cardInstanceId]);

  const viewer = (viewerWallet || "").toLowerCase();
  const eligible =
    Boolean(viewer) &&
    (detail.currentOwnerWallet?.toLowerCase() === viewer || detail.initialOwnerWallet.toLowerCase() === viewer);

  const reveal = detail.proofs.find((p) => p.proofKind === "REVEAL_RECEIPT");
  const everVerified = reveal?.proofStatus === "VERIFIED";

  const run = async () => {
    setBusy(true);
    const walletAtRun = Boolean(viewerWallet);
    try {
      const res = await api.verifyPull(detail.cardInstanceId, viewerWallet);
      setResult(res);
      setUsedWallet(walletAtRun);
      if (res.progressionUpdated) {
        setClaimed(true);
        toast.success("Proof verified — +15 XP awarded (one-time)");
      } else if (res.verified) {
        if (eligible) setClaimed(true);
        toast.success("Proof re-verified — all checks passed");
      } else {
        toast.info("Verification incomplete — see checks below");
      }
      await onVerified();
    } catch (err) {
      toast.error(friendlyError(err, "Proof verification failed"));
    } finally {
      setBusy(false);
    }
  };

  const label = busy
    ? "Verifying..."
    : claimed
      ? "Re-run verification"
      : eligible
        ? "Verify Proof (+15 XP once)"
        : "Verify Proof";

  const isOffchainPromo = detail.fundingSource === "FREE_DAILY" || detail.collectionId === "daily_capsule";
  if (isOffchainPromo) {
    return (
      <div
        data-testid="verify-offchain-promo-note"
        style={{
          padding: "8px 12px",
          borderRadius: 10,
          border: "1px solid var(--bdr)",
          background: "rgba(148, 163, 184, 0.08)",
          fontSize: 11.5,
          color: "var(--t2)",
          textAlign: "center",
          width: "100%",
        }}
      >
        Off-chain Promo Distribution · Server CSPRNG (Not Walrus Pre-Sealed)
      </div>
    );
  }

  const w = result?.walrusVerification;

  return (
    <div style={{ display: "grid", gap: 8, width: "100%", minWidth: 0 }} data-testid="verify-panel">
      <div className="ax-social-actions" style={{ justifyContent: "center" }}>
        <button
          type="button"
          data-testid="item-verify-proof-btn"
          className={`btn btn-sm ${claimed ? "" : "btn-primary"}`}
          disabled={busy}
          onClick={() => void run()}
          title="Recomputes the slot commitment and re-reads the Walrus blob live. Read-only: XP is granted only the first time per wallet."
        >
          {claimed ? <RefreshCw size={14} /> : <ShieldCheck size={14} />}
          <span>{label}</span>
        </button>
        {claimed && (
          <span className="ax-status-pill mono is-opened" data-testid="verify-xp-claimed">
            XP claimed ✓
          </span>
        )}
        {!claimed && everVerified && (
          <span className="ax-status-pill mono is-open">Proof verified</span>
        )}
      </div>

      {result && (
        <div
          data-testid="verify-result"
          style={{
            display: "grid",
            gap: 6,
            padding: "10px 12px",
            borderRadius: 12,
            border: `1px solid ${result.verified ? "rgba(16,185,129,0.38)" : "rgba(248,113,113,0.38)"}`,
            background: result.verified ? "rgba(16,185,129,0.06)" : "rgba(248,113,113,0.06)",
            minWidth: 0,
          }}
        >
          <CheckRow
            ok={result.commitmentMatch}
            label="Slot commitment recomputed"
            hint="SHA-256(pool, slot, card, salt) matches the sealed commitment"
          />
          <CheckRow
            ok={result.sealedBeforePayment}
            label="Pool sealed before payment"
            hint="Walrus seal timestamp ≤ Arc payment timestamp"
          />
          <CheckRow
            ok={Boolean(w?.sha256Match)}
            label={`Walrus blob SHA-256 (${w?.source || "n/a"})`}
            hint={w?.actualSha256 ? `${w.actualSha256.slice(0, 18)}… = expected` : "Blob not anchored live yet"}
          />
          <div style={{ fontSize: 11, color: "var(--t3)" }}>
            {result.progressionUpdated
              ? "+15 XP awarded (one-time per wallet and card)."
              : claimed
                ? "Re-check is free and read-only — XP was already claimed for this card."
                : !result.verified
                  ? "Verification did not pass, so no XP was awarded."
                  : !usedWallet
                    ? "All checks passed, but no wallet was attached to this run. Run again to claim the one-time +15 XP."
                    : eligible
                      ? "All checks passed. XP is only granted to the card owner wallet."
                      : "All checks passed. Connect the owner wallet to earn the one-time +15 XP."}
          </div>
        </div>
      )}
    </div>
  );
}
