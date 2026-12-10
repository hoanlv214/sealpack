import { useEffect, type MouseEvent } from "react";
import { Lock, Sparkles, Wallet, X } from "lucide-react";
import type { LegalDocId } from "../config/legalContent";
import { useNetwork } from "../context/NetworkContext";
import type { MachineSummary } from "../services/api";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";
import { FoilPackArt } from "./FoilPackArt";

interface PackConnectModalProps {
  machine: MachineSummary;
  quantity: 1 | 3 | 5;
  onChangeQuantity: (q: 1 | 3 | 5) => void;
  isConnected: boolean;
  walletAddress: string;
  busy: boolean;
  onOpenConnect: () => void;
  onConfirmBuy: () => void;
  onOpenLegal?: (doc: LegalDocId) => void;
  onClose: () => void;
}

export function PackConnectModal({
  machine,
  quantity,
  onChangeQuantity,
  isConnected,
  walletAddress,
  busy,
  onOpenConnect,
  onConfirmBuy,
  onOpenLegal,
  onClose,
}: PackConnectModalProps) {
  const { networkConfig } = useNetwork();
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const totalPrice = machine.config.packPriceUsdc * quantity;
  const totalEv = machine.stats.liveEvUsdc * quantity;
  const hasConnectedWallet = Boolean(isConnected && walletAddress);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: "min(440px, 100%)" }}
        data-testid="pack-connect-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${machine.config.name} preview`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2 mb-4">
          <span className="mono inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-[#0B1015] px-2.5 py-1 text-[10.5px] font-semibold text-emerald-300">
            <Lock size={11} />
            <span>WALRUS PRE-SEALED · {networkConfig.arc.chainName.toUpperCase()}</span>
          </span>
          <button
            type="button"
            className="btn btn-sm btn-icon"
            onClick={onClose}
            aria-label="Close pack preview"
          >
            <X size={15} />
          </button>
        </div>

        {/* Pack Artwork Showcase */}
        <div
          className="relative flex items-center justify-center rounded-2xl border border-white/[0.08] bg-[#0B1015] py-6 px-4 mb-4 overflow-hidden"
          style={{
            backgroundImage: `radial-gradient(circle at 50% 45%, ${machine.config.accentHex}26 0%, transparent 68%)`,
          }}
        >
          <FoilPackArt
            machineId={machine.config.id}
            priceUsdc={totalPrice}
            quantity={quantity}
            size="stage"
            shimmer
          />
        </div>

        {/* Pack Metadata */}
        <div className="mb-4">
          <h3 className="m-0 text-[18px] font-bold tracking-tight text-white">
            {machine.config.name}
          </h3>
          <p className="mt-1 mb-0 text-[12.5px] text-slate-400">
            {machine.config.subtitle}
          </p>

          <div className="grid grid-cols-3 gap-2 mt-3">
            <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] px-2.5 py-2">
              <div className="mono text-[10px] uppercase tracking-wider text-slate-400">Price</div>
              <div className="mono text-[13px] font-bold text-white mt-0.5">
                ${totalPrice.toFixed(2)} USDC
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] px-2.5 py-2">
              <div className="mono text-[10px] uppercase tracking-wider text-slate-400">Live EV</div>
              <div className="mono text-[13px] font-bold text-[#C7F284] mt-0.5">
                ${totalEv.toFixed(3)}
              </div>
            </div>
            <div className="rounded-xl border border-white/[0.07] bg-[#0B1015] px-2.5 py-2">
              <div className="mono text-[10px] uppercase tracking-wider text-slate-400">Pool Left</div>
              <div className="mono text-[13px] font-bold text-slate-100 mt-0.5">
                {machine.stats.remainingCount}/{machine.stats.totalSlots}
              </div>
            </div>
          </div>
        </div>

        {/* Compact Quantity Selector */}
        <div className="grid grid-cols-3 gap-2 mb-4">
          {([
            { q: 1 as const, label: "1x Single" },
            { q: 3 as const, label: "3x Triple" },
            { q: 5 as const, label: "5x Combo" },
          ]).map((opt) => {
            const active = quantity === opt.q;
            return (
              <button
                key={opt.q}
                type="button"
                disabled={busy}
                onClick={() => onChangeQuantity(opt.q)}
                className={cn(
                  "rounded-xl border px-2 py-2 text-center text-[12px] font-bold transition-colors cursor-pointer",
                  active
                    ? "border-[#C7F284]/60 bg-[#C7F284]/12 text-[#C7F284]"
                    : "border-white/[0.08] bg-[#0B1015] text-slate-300 hover:border-white/20 hover:text-white",
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Footer CTA */}
        {!hasConnectedWallet ? (
          <div className="flex flex-col gap-2.5">
            <p className="m-0 text-[12px] text-slate-400 leading-relaxed text-center">
              Connect your wallet to buy and unseal this pack directly into your Arc collection.
            </p>
            <button
              type="button"
              onClick={onOpenConnect}
              data-testid="pack-modal-connect-btn"
              className="btn btn-primary w-full py-3 text-[14px] font-bold"
            >
              <Wallet size={15} />
              <span>Connect Wallet</span>
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-2.5">
            <div className="flex items-center justify-center">
              <span className="mono inline-flex items-center gap-1.5 rounded-full border border-[#C7F284]/35 bg-[#C7F284]/10 px-2.5 py-1 text-[11px] font-semibold text-[#C7F284]">
                <Wallet size={12} />
                <span>Connected: {shortAddr(walletAddress)}</span>
              </span>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={onConfirmBuy}
              data-testid="pack-modal-buy-btn"
              className="btn btn-primary w-full py-3 text-[14px] font-bold"
            >
              <Sparkles size={15} />
              <span>
                {busy
                  ? `Confirming on ${networkConfig.arc.chainName}...`
                  : `Buy & Open ${quantity > 1 ? `${quantity}x Combo` : "Pack"} · $${totalPrice.toFixed(2)} USDC`}
              </span>
            </button>
          </div>
        )}

        <p className="mt-3 mb-0 text-[11px] text-slate-400 text-center leading-relaxed">
          By connecting or opening packs, you agree to our{" "}
          <a
            href="/terms"
            onClick={(e: MouseEvent<HTMLAnchorElement>) => {
              if (!onOpenLegal || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onOpenLegal("terms");
            }}
            className="text-slate-200 underline hover:text-[#C7F284]"
          >
            Terms of Use
          </a>{" "}
          and{" "}
          <a
            href="/privacy"
            onClick={(e: MouseEvent<HTMLAnchorElement>) => {
              if (!onOpenLegal || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
              e.preventDefault();
              onOpenLegal("privacy");
            }}
            className="text-slate-200 underline hover:text-[#C7F284]"
          >
            Privacy Policy
          </a>
          .
        </p>
      </div>
    </div>
  );
}
