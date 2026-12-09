import { useEffect, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, LogOut, ShieldCheck, Sparkles, Ticket, Wallet, X } from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import type { StoredAuthSession } from "../services/api";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { friendlyError } from "../utils/errors";

interface PromoPassModalProps {
  open: boolean;
  promoSession: StoredAuthSession | null;
  isPromoSession: boolean;
  onActivate: (code: string) => Promise<StoredAuthSession>;
  onExit: () => void;
  onOpenConnectWallet: () => void;
  onClose: () => void;
}

export function PromoPassModal({
  open,
  promoSession,
  isPromoSession,
  onActivate,
  onExit,
  onOpenConnectWallet,
  onClose,
}: PromoPassModalProps) {
  const { networkConfig } = useNetwork();
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const promoEnabled = Boolean(networkConfig.ready.promoPassEnabled);
  const remaining = promoSession?.promoRemaining ?? 0;
  const maxUses = promoSession?.promoMaxUses ?? 0;
  const pct = maxUses > 0 ? Math.min(100, Math.round((remaining / maxUses) * 100)) : 0;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim() || submitting) return;
    setErrorMsg("");
    setSubmitting(true);
    try {
      soundEngine.playClick();
      await onActivate(code.trim());
      setCode("");
      onClose();
    } catch (err) {
      setErrorMsg(friendlyError(err, "Could not activate Promo Pass"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async () => {
    if (!promoSession?.wallet) return;
    try {
      await navigator.clipboard.writeText(promoSession.wallet);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy sandbox address");
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: "min(440px, 100%)" }}
        data-testid="promo-pass-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Testnet Promo Pass"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-4">
          <span className="mono inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-300">
            <Ticket size={11} />
            <span>TESTNET PROMO PASS · NO WALLET NEEDED</span>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={onClose}
            aria-label="Close Promo Pass modal"
          >
            <X size={15} />
          </button>
        </div>

        {isPromoSession && promoSession ? (
          <div className="flex flex-col gap-3.5">
            <div className="rounded-2xl border border-emerald-400/25 bg-[#0B1015] p-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[11px] uppercase tracking-wider text-emerald-300 font-semibold">
                    Active Sandbox Session
                  </div>
                  <div className="mono text-[15px] font-bold text-white mt-0.5">
                    {promoSession.promoLabel || "TESTNET-PASS"}
                  </div>
                </div>
                <span className="rounded-full bg-emerald-400/15 border border-emerald-400/30 px-2.5 py-1 text-[11px] font-bold text-emerald-300 mono">
                  {remaining}/{maxUses} left
                </span>
              </div>

              <div className="mt-3 h-2 w-full rounded-full bg-white/[0.06] overflow-hidden">
                <div
                  className="h-full rounded-full bg-[#C7F284] transition-all"
                  style={{ width: `${pct}%` }}
                />
              </div>

              <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-white/[0.06] bg-[#131922] px-3 py-2">
                <div className="min-w-0">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">
                    Sandbox Address
                  </div>
                  <div className="mono text-[12px] text-slate-200 truncate">
                    {shortAddr(promoSession.wallet)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="btn btn-sm"
                  aria-label="Copy sandbox address"
                >
                  {copied ? <Check size={13} className="text-[#C7F284]" /> : <Copy size={13} />}
                  <span>{copied ? "Copied" : "Copy"}</span>
                </button>
              </div>

              {promoSession.expiresAt && (
                <div className="mt-2.5 text-[11px] text-slate-400">
                  Expires at{" "}
                  <span className="mono text-slate-300">
                    {new Date(promoSession.expiresAt).toLocaleTimeString()}
                  </span>
                </div>
              )}
            </div>

            <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] px-3 py-2.5 text-[11.5px] text-slate-400 leading-relaxed">
              Supports sponsored Pack Rips, Grail Vault funding, Pack Battles (with Bot fill), and Gift Packs on{" "}
              <span className="text-slate-200 font-medium">{networkConfig.arc.chainName}</span>. Collectible-only:
              USDC buybacks, P2P swaps, and on-chain slab withdrawals require connecting a real wallet.
            </div>

            <div className="flex flex-col gap-2">
              <button
                type="button"
                className="btn btn-primary w-full py-2.5 text-[13px] font-bold"
                onClick={() => {
                  onClose();
                  onOpenConnectWallet();
                }}
              >
                <Wallet size={14} />
                <span>Connect Real Wallet Instead</span>
              </button>
              <button
                type="button"
                data-testid="promo-pass-exit-btn"
                className="btn w-full py-2.5 text-[12.5px] font-semibold bg-[#0B1015] border-rose-500/30 text-rose-300 hover:border-rose-400/60"
                onClick={() => {
                  soundEngine.playClick();
                  onExit();
                  onClose();
                }}
              >
                <LogOut size={14} />
                <span>Exit Promo Pass</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-3.5">
            <div>
              <h3 className="m-0 text-[18px] font-bold tracking-tight text-white">
                Try SealPack without a Wallet
              </h3>
              <p className="mt-1 mb-0 text-[12.5px] text-slate-400 leading-relaxed">
                Enter an admin or judge Promo Code to unlock a sponsored sandbox session on{" "}
                <span className="text-slate-200 font-medium">{networkConfig.arc.chainName}</span>.
              </p>
            </div>

            {!promoEnabled && (
              <div
                role="status"
                className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3 py-2.5 text-[12px] text-amber-200"
              >
                Promo Pass codes are not configured on this server yet (`TESTNET_PROMO_CODES`). You can still enter a
                code once enabled in backend environment settings.
              </div>
            )}

            <label className="flex flex-col gap-1.5">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Promo Code
              </span>
              <div className="relative">
                <KeyRound
                  size={15}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none"
                />
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="Enter code (e.g. ARC-JUDGE-2026)"
                  autoComplete="off"
                  autoFocus
                  data-testid="promo-pass-input"
                  className="w-full rounded-xl border border-white/10 bg-[#0B1015] pl-9 pr-3 py-2.5 text-[13px] mono uppercase text-white placeholder:text-slate-500 placeholder:normal-case focus:border-[#C7F284]/60 focus:outline-none"
                />
              </div>
            </label>

            {errorMsg && (
              <div
                role="alert"
                data-testid="promo-pass-error"
                className="rounded-xl border border-rose-500/40 bg-rose-500/12 px-3 py-2 text-[12px] text-rose-300"
              >
                {errorMsg}
              </div>
            )}

            <div className="rounded-xl border border-white/[0.06] bg-[#0B1015] px-3 py-2.5 flex items-start gap-2 text-[11.5px] text-slate-400">
              <ShieldCheck size={15} className="text-emerald-400 shrink-0 mt-0.5" />
              <span>
                Pulls opened with Promo Pass are strictly isolated from real USDC buybacks and Mainnet.
              </span>
            </div>

            <button
              type="submit"
              disabled={!code.trim() || submitting || networkConfig.isMainnet}
              data-testid="promo-pass-submit-btn"
              className="btn btn-primary w-full py-2.5 text-[13.5px] font-bold"
            >
              <Sparkles size={14} />
              <span>{submitting ? "Verifying Code..." : "Activate Promo Pass"}</span>
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
