import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  Ban,
  Check,
  Copy,
  KeyRound,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Shuffle,
  Sparkles,
  Ticket,
  Wallet,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useNetwork } from "../context/NetworkContext";
import {
  api,
  getStoredAuthSession,
  type AdminPromoCodeDTO,
  type StoredAuthSession,
} from "../services/api";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";

interface PromoPassModalProps {
  open: boolean;
  promoSession: StoredAuthSession | null;
  isPromoSession: boolean;
  isRealWalletConnected?: boolean;
  realWalletAddress?: string;
  isAdminWallet?: boolean;
  onActivate: (code: string) => Promise<StoredAuthSession>;
  onExit: () => void;
  onOpenConnectWallet: () => void;
  onEnsureWalletSession?: () => Promise<string>;
  onSignAdminMessage?: (message: string) => Promise<string>;
  onConfigChanged?: () => void;
  onClose: () => void;
}

function generatePromoCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  if (typeof window !== "undefined" && window.crypto?.getRandomValues) {
    window.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let suffix = "";
  for (let i = 0; i < bytes.length; i++) {
    suffix += alphabet[bytes[i] % alphabet.length];
  }
  return `SEAL-${suffix}`;
}

function statusChipClass(status: AdminPromoCodeDTO["status"]) {
  if (status === "ACTIVE") return "border-emerald-400/35 bg-emerald-400/15 text-emerald-300";
  if (status === "REVOKED") return "border-rose-500/40 bg-rose-500/15 text-rose-300";
  if (status === "EXPIRED") return "border-amber-400/35 bg-amber-400/15 text-amber-300";
  return "border-slate-500/35 bg-slate-500/15 text-slate-300";
}

export function PromoPassModal({
  open,
  promoSession,
  isPromoSession,
  isRealWalletConnected = false,
  realWalletAddress = "",
  isAdminWallet = false,
  onActivate,
  onExit,
  onOpenConnectWallet,
  onEnsureWalletSession,
  onSignAdminMessage,
  onConfigChanged,
  onClose,
}: PromoPassModalProps) {
  const { networkConfig } = useNetwork();
  const canManageAsAdmin = Boolean(!networkConfig.isMainnet && isRealWalletConnected && isAdminWallet);

  const [tab, setTab] = useState<"redeem" | "admin">("redeem");
  const [code, setCode] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");
  const [copied, setCopied] = useState(false);

  // Admin Console State
  const [newCode, setNewCode] = useState("");
  const [newMaxUses, setNewMaxUses] = useState<number>(25);
  const [newExpiryHours, setNewExpiryHours] = useState<number | null>(72);
  const [newNote, setNewNote] = useState("");
  const [adminCodes, setAdminCodes] = useState<AdminPromoCodeDTO[]>([]);
  const [loadingAdminCodes, setLoadingAdminCodes] = useState(false);
  const [adminSessionReady, setAdminSessionReady] = useState(false);
  const [creatingCode, setCreatingCode] = useState(false);
  const [revokingHash, setRevokingHash] = useState<string | null>(null);
  const [adminError, setAdminError] = useState("");
  const [lastCreatedPlainCode, setLastCreatedPlainCode] = useState<string | null>(null);
  const [copiedPlain, setCopiedPlain] = useState(false);

  const loadAdminCodes = useCallback(async () => {
    if (!canManageAsAdmin) return;
    setLoadingAdminCodes(true);
    setAdminError("");
    try {
      const res = await api.listAdminPromoCodes();
      setAdminCodes(res.codes || []);
      setAdminSessionReady(true);
    } catch (err) {
      const msg = friendlyError(err, "Sign in with Admin Wallet to view Promo Codes");
      setAdminSessionReady(false);
      if (!/session required|sign in/i.test(msg)) {
        setAdminError(msg);
      }
    } finally {
      setLoadingAdminCodes(false);
    }
  }, [canManageAsAdmin]);

  useEffect(() => {
    if (!open) return;
    setErrorMsg("");
    setAdminError("");
    if (canManageAsAdmin && !isPromoSession) {
      setTab("admin");
    } else {
      setTab("redeem");
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, canManageAsAdmin, isPromoSession, onClose]);

  useEffect(() => {
    if (!open || tab !== "admin" || !canManageAsAdmin) return;
    const sess = getStoredAuthSession();
    if (sess?.token && sess.authMode !== "promo" && sess.wallet === realWalletAddress.toLowerCase()) {
      void loadAdminCodes();
    } else {
      setAdminSessionReady(false);
    }
  }, [open, tab, canManageAsAdmin, realWalletAddress, loadAdminCodes]);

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

  const handleUnlockAdminList = async () => {
    if (!onEnsureWalletSession) return;
    setAdminError("");
    setLoadingAdminCodes(true);
    try {
      await onEnsureWalletSession();
      await loadAdminCodes();
    } catch (err) {
      setAdminError(friendlyError(err, "Admin wallet sign-in failed"));
      setLoadingAdminCodes(false);
    }
  };

  const handleCreatePromoCode = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageAsAdmin || !realWalletAddress || !onSignAdminMessage || creatingCode) return;
    const candidate = (newCode.trim() || generatePromoCode()).toUpperCase();
    setNewCode(candidate);
    setAdminError("");
    setCreatingCode(true);
    const toastId = toast.loading("Preparing EIP-191 Admin authorization...");
    try {
      const challenge = await api.requestAdminPromoChallenge({
        wallet: realWalletAddress,
        action: "CREATE_PROMO_CODE",
        code: candidate,
        maxUses: newMaxUses,
        expiresInHours: newExpiryHours,
      });
      toast.loading("Sign Admin authorization in your wallet...", { id: toastId });
      const signature = await onSignAdminMessage(challenge.message);
      const created = await api.createAdminPromoCode({
        code: candidate,
        maxUses: newMaxUses,
        expiresInHours: newExpiryHours,
        note: newNote.trim() || undefined,
        wallet: realWalletAddress,
        nonce: challenge.nonce,
        signature,
      });
      setLastCreatedPlainCode(candidate);
      setNewCode("");
      setNewNote("");
      toast.success(`Promo Code created (${created.promoCode.maxUses} uses)`, { id: toastId });
      onConfigChanged?.();
      if (adminSessionReady) {
        await loadAdminCodes();
      } else if (getStoredAuthSession()?.authMode !== "promo" && getStoredAuthSession()?.token) {
        await loadAdminCodes();
      }
    } catch (err) {
      const msg = friendlyError(err, "Failed to create Promo Code");
      setAdminError(msg);
      toast.error(msg, { id: toastId });
    } finally {
      setCreatingCode(false);
    }
  };

  const handleRevokePromoCode = async (item: AdminPromoCodeDTO) => {
    if (!canManageAsAdmin || !realWalletAddress || !onSignAdminMessage || revokingHash) return;
    setAdminError("");
    setRevokingHash(item.codeHash);
    const toastId = toast.loading(`Requesting revocation challenge for ${item.promoLabel}...`);
    try {
      const challenge = await api.requestAdminPromoChallenge({
        wallet: realWalletAddress,
        action: "REVOKE_PROMO_CODE",
        targetCodeHash: item.codeHash,
      });
      toast.loading(`Sign wallet to revoke ${item.promoLabel}...`, { id: toastId });
      const signature = await onSignAdminMessage(challenge.message);
      const res = await api.revokeAdminPromoCode(item.codeHash, {
        wallet: realWalletAddress,
        nonce: challenge.nonce,
        signature,
      });
      toast.success(
        `Revoked ${item.promoLabel} (${res.revokedSessionsCount} live session(s) terminated)`,
        { id: toastId },
      );
      onConfigChanged?.();
      await loadAdminCodes();
    } catch (err) {
      const msg = friendlyError(err, "Failed to revoke Promo Code");
      setAdminError(msg);
      toast.error(msg, { id: toastId });
    } finally {
      setRevokingHash(null);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: tab === "admin" && canManageAsAdmin ? "min(540px, 100%)" : "min(440px, 100%)" }}
        data-testid="promo-pass-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Testnet Promo Pass"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-3.5">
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

        {canManageAsAdmin && (
          <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-white/[0.08] bg-[#0B1015] p-1 mb-4">
            <button
              type="button"
              data-testid="promo-tab-redeem"
              onClick={() => setTab("redeem")}
              className={cn(
                "rounded-lg py-1.5 px-3 text-[12px] font-semibold transition-colors cursor-pointer",
                tab === "redeem"
                  ? "bg-[#1A2330] text-white border border-white/10"
                  : "text-slate-400 hover:text-white",
              )}
            >
              Redeem Code
            </button>
            <button
              type="button"
              data-testid="promo-tab-admin"
              onClick={() => setTab("admin")}
              className={cn(
                "rounded-lg py-1.5 px-3 text-[12px] font-semibold transition-colors cursor-pointer inline-flex items-center justify-center gap-1.5",
                tab === "admin"
                  ? "bg-[#C7F284]/15 text-[#C7F284] border border-[#C7F284]/35"
                  : "text-slate-400 hover:text-white",
              )}
            >
              <ShieldCheck size={13} />
              <span>Admin Manage</span>
            </button>
          </div>
        )}

        {tab === "admin" && canManageAsAdmin ? (
          <div className="flex flex-col gap-3.5 max-h-[75vh] overflow-y-auto pr-1">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#C7F284]/25 bg-[#0B1015] px-3 py-2">
              <div className="min-w-0">
                <div className="text-[10.5px] uppercase tracking-wider text-[#C7F284] font-semibold">
                  Signed Wallet Admin
                </div>
                <div className="mono text-[12px] text-slate-200 truncate">
                  {shortAddr(realWalletAddress)} · Zero-redeploy Neon DB
                </div>
              </div>
              {adminSessionReady ? (
                <button
                  type="button"
                  onClick={() => void loadAdminCodes()}
                  disabled={loadingAdminCodes}
                  className="btn btn-sm"
                  title="Refresh Promo Codes"
                >
                  <RefreshCw size={12} className={loadingAdminCodes ? "animate-spin" : ""} />
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="admin-promo-unlock-btn"
                  onClick={() => void handleUnlockAdminList()}
                  disabled={loadingAdminCodes}
                  className="btn btn-sm"
                >
                  <KeyRound size={12} />
                  <span>{loadingAdminCodes ? "Signing..." : "Load List"}</span>
                </button>
              )}
            </div>

            {lastCreatedPlainCode && (
              <div
                data-testid="admin-promo-created-banner"
                className="rounded-xl border border-emerald-400/40 bg-emerald-400/12 px-3 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[11px] font-semibold text-emerald-300">
                    Active immediately (copy now — only SHA-256 hash stored on server)
                  </div>
                  <div className="mono text-[14px] font-bold text-white mt-0.5">
                    {lastCreatedPlainCode}
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-sm shrink-0"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(lastCreatedPlainCode);
                      setCopiedPlain(true);
                      window.setTimeout(() => setCopiedPlain(false), 1500);
                    } catch {
                      toast.error("Copy failed");
                    }
                  }}
                >
                  {copiedPlain ? <Check size={12} className="text-[#C7F284]" /> : <Copy size={12} />}
                  <span>{copiedPlain ? "Copied" : "Copy Code"}</span>
                </button>
              </div>
            )}

            <form
              onSubmit={handleCreatePromoCode}
              className="rounded-2xl border border-white/[0.08] bg-[#0B1015] p-3.5 flex flex-col gap-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-bold text-white flex items-center gap-1.5">
                  <Plus size={14} className="text-[#C7F284]" />
                  <span>Create Dynamic Promo Code</span>
                </span>
                <button
                  type="button"
                  onClick={() => setNewCode(generatePromoCode())}
                  className="text-[11px] text-[#C7F284] hover:underline inline-flex items-center gap-1 cursor-pointer bg-transparent border-0"
                >
                  <Shuffle size={11} />
                  <span>Random</span>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-slate-400 uppercase tracking-wider">Code</span>
                  <input
                    type="text"
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value.toUpperCase())}
                    placeholder="ARC-JUDGE-2026"
                    data-testid="admin-promo-code-input"
                    className="w-full rounded-xl border border-white/10 bg-[#131922] px-3 py-2 text-[12.5px] mono uppercase text-white placeholder:text-slate-500 focus:border-[#C7F284]/60 focus:outline-none"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-slate-400 uppercase tracking-wider">
                    Max Quota (uses)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={1000}
                      value={newMaxUses}
                      onChange={(e) => setNewMaxUses(Math.max(1, Math.min(1000, Number(e.target.value) || 1)))}
                      data-testid="admin-promo-max-input"
                      className="w-full rounded-xl border border-white/10 bg-[#131922] px-3 py-2 text-[12.5px] mono text-white focus:border-[#C7F284]/60 focus:outline-none"
                    />
                    {[10, 25, 50].map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setNewMaxUses(preset)}
                        className={cn(
                          "rounded-lg border px-2 py-1.5 text-[11px] mono cursor-pointer",
                          newMaxUses === preset
                            ? "border-[#C7F284]/60 bg-[#C7F284]/15 text-[#C7F284]"
                            : "border-white/10 bg-[#131922] text-slate-300",
                        )}
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-slate-400 uppercase tracking-wider">Expiry</span>
                  <div className="grid grid-cols-4 gap-1">
                    {[
                      { label: "24h", val: 24 },
                      { label: "72h", val: 72 },
                      { label: "7d", val: 168 },
                      { label: "Never", val: null },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setNewExpiryHours(opt.val)}
                        className={cn(
                          "rounded-lg border py-1.5 text-[11px] font-medium cursor-pointer",
                          newExpiryHours === opt.val
                            ? "border-[#C7F284]/60 bg-[#C7F284]/15 text-[#C7F284]"
                            : "border-white/10 bg-[#131922] text-slate-300",
                        )}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex flex-col gap-1">
                  <span className="text-[10.5px] text-slate-400 uppercase tracking-wider">
                    Note (optional)
                  </span>
                  <input
                    type="text"
                    maxLength={120}
                    value={newNote}
                    onChange={(e) => setNewNote(e.target.value)}
                    placeholder="Hackathon judge pass"
                    className="w-full rounded-xl border border-white/10 bg-[#131922] px-3 py-1.5 text-[12px] text-white placeholder:text-slate-500 focus:border-[#C7F284]/60 focus:outline-none"
                  />
                </label>
              </div>

              {adminError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/12 px-3 py-2 text-[11.5px] text-rose-300"
                >
                  {adminError}
                </div>
              )}

              <button
                type="submit"
                disabled={creatingCode}
                data-testid="admin-promo-create-btn"
                className="btn btn-primary w-full py-2.5 text-[13px] font-bold"
              >
                <Sparkles size={14} />
                <span>{creatingCode ? "Waiting for Wallet Signature..." : "Sign with Wallet & Create Code"}</span>
              </button>
            </form>

            <div className="flex flex-col gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Issued Codes ({adminCodes.length})
              </div>
              {!adminSessionReady ? (
                <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] p-3 text-[12px] text-slate-400 text-center">
                  Click <strong className="text-slate-200">Load List</strong> above to inspect active codes and revoke them anytime.
                </div>
              ) : adminCodes.length === 0 ? (
                <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] p-3 text-[12px] text-slate-400 text-center">
                  No dynamic promo codes created yet.
                </div>
              ) : (
                <div className="flex flex-col gap-2">
                  {adminCodes.map((item) => (
                    <div
                      key={item.codeHash}
                      data-testid={`admin-promo-row-${item.promoLabel}`}
                      className="rounded-xl border border-white/[0.08] bg-[#0B1015] px-3 py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="mono text-[12.5px] font-bold text-white">
                            {item.promoLabel}
                          </span>
                          <span
                            className={cn(
                              "rounded-full border px-2 py-0.5 text-[10px] font-bold mono",
                              statusChipClass(item.status),
                            )}
                          >
                            {item.status}
                          </span>
                          <span className="mono text-[11px] text-slate-400">
                            {item.usedCount}/{item.maxUses} used
                          </span>
                        </div>
                        {item.note && (
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{item.note}</div>
                        )}
                      </div>

                      {item.source === "database" && item.status !== "REVOKED" ? (
                        <button
                          type="button"
                          disabled={revokingHash === item.codeHash}
                          data-testid={`admin-promo-revoke-${item.promoLabel}`}
                          onClick={() => void handleRevokePromoCode(item)}
                          className="btn btn-sm shrink-0 border-rose-500/35 text-rose-300 hover:border-rose-400/60"
                        >
                          <Ban size={12} />
                          <span>{revokingHash === item.codeHash ? "Signing..." : "Sign & Revoke"}</span>
                        </button>
                      ) : (
                        <span className="mono text-[10px] uppercase text-slate-500 shrink-0">
                          {item.source}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : isPromoSession && promoSession ? (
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
                className="rounded-xl border border-amber-400/35 bg-amber-400/10 px-3.5 py-3 text-[12px] text-amber-100 space-y-2"
              >
                <div className="font-semibold text-amber-200">
                  No public Promo Codes are active right now.
                </div>
                <p className="m-0 text-slate-300 leading-relaxed">
                  Want to try SealPack right away? Connect any EVM wallet (MetaMask, Rabby, or Coinbase Wallet) and claim free test USDC from the Circle Faucet.
                </p>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => {
                      onClose();
                      onOpenConnectWallet();
                    }}
                  >
                    <Wallet size={12} />
                    <span>Connect Wallet</span>
                  </button>
                  {networkConfig.arc.faucetUrl && (
                    <a
                      href={networkConfig.arc.faucetUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      style={{ textDecoration: "none" }}
                    >
                      <span>Get Free Test USDC</span>
                    </a>
                  )}
                </div>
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
