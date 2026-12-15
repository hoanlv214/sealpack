import { useState } from "react";
import { CheckCircle2, ChevronDown, Coins, Lock, Sparkles, X, Zap } from "lucide-react";
import { useNetwork } from "../context/NetworkContext";
import type { CategorySummary, MachineSummary, TreasuryStatus, VaultState } from "../services/api";
import { FoilPackArt } from "./FoilPackArt";
import { OddsPanel } from "./OddsPanel";
import { cn } from "../utils/cn";

interface PackStripProps {
  machines: MachineSummary[];
  selectedId: MachineSummary["config"]["id"];
  categories?: CategorySummary[];
  selectedCategory?: string;
  onSelectCategory?: (slug: string) => void;
  disabled?: boolean;
  onSelect: (id: MachineSummary["config"]["id"]) => void;
}

/**
 * Jupiter Gacha top compact booster pack selector strip:
 * Optional category filter pills + vertical booster thumbnail, Pack name, $price, and subtle theme pill underneath.
 */
export function PackStrip({
  machines,
  selectedId,
  categories,
  selectedCategory = "all",
  onSelectCategory,
  disabled = false,
  onSelect,
}: PackStripProps) {
  const showCategoryPills = Boolean(categories && categories.length >= 2 && onSelectCategory);
  return (
    <div className="flex flex-col gap-2.5">
      {showCategoryPills && categories && (
        <div
          className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
          role="group"
          aria-label="Collection categories"
          data-testid="pack-category-filters"
        >
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelectCategory?.("all")}
            className={cn(
              "rounded-full px-3 py-1 text-[11.5px] font-semibold border transition-colors whitespace-nowrap cursor-pointer",
              selectedCategory === "all"
                ? "border-[#C7F284]/60 bg-[#C7F284]/15 text-[#C7F284]"
                : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white hover:border-white/20",
            )}
          >
            All Collections
          </button>
          {categories.map((cat) => (
            <button
              key={cat.slug}
              type="button"
              disabled={disabled}
              onClick={() => onSelectCategory?.(cat.slug)}
              className={cn(
                "rounded-full px-3 py-1 text-[11.5px] font-semibold border transition-colors whitespace-nowrap cursor-pointer",
                selectedCategory === cat.slug
                  ? "border-[#C7F284]/60 bg-[#C7F284]/15 text-[#C7F284]"
                  : "border-white/10 bg-white/[0.03] text-slate-400 hover:text-white hover:border-white/20",
              )}
            >
              {cat.label} ({cat.machineCount})
            </button>
          ))}
        </div>
      )}
      <div
        role="tablist"
        aria-label="Pack machines"
        className="flex items-start gap-5 overflow-x-auto pb-2 pt-1"
      >
        {machines.map((m) => {
          const active = m.config.id === selectedId;
          return (
            <button
              key={m.config.id}
              type="button"
              role="tab"
              aria-selected={active}
              disabled={disabled}
              onClick={() => onSelect(m.config.id)}
              data-testid={`machine-tab-${m.config.id}`}
              className={cn(
                "group flex shrink-0 flex-col items-center text-center w-[132px] rounded-2xl p-2.5 border transition-[transform,border-color,background-color] duration-150 cursor-pointer",
                active
                  ? "border-[#C7F284]/55 bg-[#11171D] shadow-[0_12px_28px_-10px_rgba(199,242,132,0.22)] -translate-y-0.5"
                  : "border-transparent bg-transparent hover:bg-[#11171D]/60 hover:border-white/10",
              )}
            >
              <div className="transition-transform duration-150 group-hover:scale-105">
                <FoilPackArt
                  machineId={m.config.id}
                  packConfig={m.config}
                  priceUsdc={m.config.packPriceUsdc}
                  size="thumb"
                />
              </div>

              <div className="mt-2.5 text-[13px] font-semibold text-slate-100 leading-tight">
                {m.config.name.replace(" Pack", "")}
              </div>
              <div className="mono text-[12.5px] font-bold text-white mt-0.5">
                ${m.config.packPriceUsdc.toFixed(2)}
              </div>
              <span className="mt-1.5 inline-flex items-center rounded-full border border-white/[0.08] bg-white/[0.04] px-2.5 py-0.5 text-[10px] font-medium text-slate-300">
                {m.config.theme}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

interface PackControlSidebarProps {
  machine: MachineSummary;
  treasury: TreasuryStatus | null;
  vault: VaultState | null;
  walletAddress: string;
  quantity: 1 | 3 | 5;
  onChangeQuantity: (qty: 1 | 3 | 5) => void;
  turboMode: boolean;
  onToggleTurbo: (next: boolean) => void;
  busy: boolean;
  error: string;
  onRipWithWallet: () => void;
  onRipSponsored: () => void;
  onOpenVaultTab: () => void;
  onAskScout?: (prompt: string) => void;
  isPromoSession?: boolean;
  onOpenPromoPass?: () => void;
}

/**
 * Right-hand 360px Jupiter Gacha Control Card:
 * Vault Promo Banner + Pack Price/EV + Combo Quantity (1x/3x/5x) + Primary Lime CTA + Turbo + Instant Buyback.
 */
export function PackControlSidebar({
  machine,
  treasury,
  vault,
  walletAddress,
  quantity,
  onChangeQuantity,
  turboMode,
  onToggleTurbo,
  busy,
  error,
  onRipWithWallet,
  onRipSponsored,
  onOpenVaultTab,
  onAskScout,
  isPromoSession = false,
  onOpenPromoPass,
}: PackControlSidebarProps) {
  const { networkConfig, isMainnet } = useNetwork();
  const [promoVisible, setPromoVisible] = useState(true);
  const [oddsOpen, setOddsOpen] = useState(false);

  const sealedLive = machine.walrusSeal?.mode === "live_walrus_morse";
  const totalPrice = machine.config.packPriceUsdc * quantity;
  const totalLiveEv = machine.stats.liveEvUsdc * quantity;

  return (
    <aside className="flex flex-col gap-3.5 min-w-0">
      {/* Dismissible Vault Promo Banner (mirroring Jupiter's Pack Battles promo card) */}
      {promoVisible && vault && (
        <div className="relative rounded-2xl border border-white/[0.08] bg-[#11171D] p-3.5 pr-9 hover:border-[#C7F284]/35 transition-colors">
          <button
            type="button"
            onClick={() => setPromoVisible(false)}
            aria-label="Dismiss promo"
            className="absolute top-2.5 right-2.5 flex h-6 w-6 items-center justify-center rounded-full text-slate-400 hover:bg-white/10 hover:text-white cursor-pointer"
          >
            <X size={13} />
          </button>

          <button
            type="button"
            onClick={onOpenVaultTab}
            className="flex items-center gap-3 text-left w-full bg-transparent border-0 p-0 cursor-pointer"
          >
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-[#C7F284]/25 to-amber-500/25 border border-[#C7F284]/40 text-[#C7F284]">
              <Sparkles size={20} />
            </div>
            <div className="min-w-0">
              <div className="text-[13px] font-semibold text-white truncate">
                Grail Vault Is Live!
              </div>
              <div className="text-[11.5px] text-slate-400 leading-snug mt-0.5">
                Pooled on Arc:{" "}
                <strong className="mono text-[#C7F284]">
                  ${vault.fundedUsdc.toFixed(2)} / ${vault.targetUsdc.toFixed(2)}
                </strong>{" "}
                ({vault.progressPct.toFixed(0)}%)
              </div>
            </div>
          </button>
        </div>
      )}

      {/* Main Control Card */}
      <div className="rounded-2xl border border-white/[0.08] bg-[#11171D] p-5 flex flex-col gap-4">
        {/* Title + USDC Coin Price Pill */}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="m-0 text-[18px] font-bold tracking-tight text-white leading-snug">
              {machine.config.name}
            </h2>
            <p className="mt-0.5 text-[12.5px] text-slate-400">
              {machine.config.subtitle}
            </p>
          </div>
          <div className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#0B1015] px-2.5 py-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-sky-500/20 border border-sky-400/50 text-[9px] font-bold text-sky-300">
              $
            </span>
            <span className="mono text-[13px] font-bold text-white">
              {totalPrice.toFixed(2)}
            </span>
          </div>
        </div>

        {/* Expected Value & Sealed Pool Info */}
        <div className="space-y-2 border-y border-white/[0.06] py-3 text-[12.5px]">
          <div className="flex items-center justify-between">
            <span className="text-[#C7F284] font-medium">Expected value</span>
            <strong className="mono text-[14px] text-white">
              ${totalLiveEv.toFixed(3)}
            </strong>
          </div>
          <div className="flex items-center justify-between text-[12px]">
            <span className="text-slate-400 inline-flex items-center gap-1.5">
              <Lock size={12} className="text-emerald-400" />
              Pre-sealed pool
            </span>
            <span className="mono text-slate-200">
              {machine.stats.remainingCount}/{machine.stats.totalSlots} left ·{" "}
              <span className="text-emerald-400">
                {sealedLive ? "Walrus rev 0" : `Batch #${machine.stats.batchNumber}`}
              </span>
            </span>
          </div>
        </div>

        {/* Combo Pack Selector (1x Single | 3x Triple | 5x Combo) */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between text-[11.5px] text-slate-400">
            <span>Cards per open</span>
            <span className="mono text-[#C7F284] font-medium">
              {quantity === 1 ? "Single Slab" : `${quantity}-Card Fan Combo`}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {([
              { q: 1 as const, label: "1x Single", sub: `$${machine.config.packPriceUsdc.toFixed(2)}` },
              { q: 3 as const, label: "3x Triple", sub: `$${(machine.config.packPriceUsdc * 3).toFixed(2)}` },
              { q: 5 as const, label: "5x Combo", sub: `$${(machine.config.packPriceUsdc * 5).toFixed(2)}` },
            ]).map((opt) => {
              const active = quantity === opt.q;
              return (
                <button
                  key={opt.q}
                  type="button"
                  disabled={busy}
                  onClick={() => onChangeQuantity(opt.q)}
                  data-testid={`qty-${opt.q}`}
                  className={cn(
                    "rounded-xl border px-2 py-2 text-center transition-colors cursor-pointer",
                    active
                      ? "border-[#C7F284]/60 bg-[#C7F284]/12 text-[#C7F284]"
                      : "border-white/[0.08] bg-[#0B1015] text-slate-300 hover:border-white/20 hover:text-white",
                  )}
                >
                  <div className="text-[12px] font-bold leading-tight">{opt.label}</div>
                  <div className="mono text-[10.5px] opacity-80 mt-0.5">{opt.sub}</div>
                </button>
              );
            })}
          </div>
        </div>

        {error ? (
          <div
            role="alert"
            data-testid="rip-error-banner"
            className="rounded-xl border border-rose-500/40 bg-rose-500/12 px-3 py-2.5 text-[12px] text-rose-300"
          >
            {error}
          </div>
        ) : null}

        {/* Primary Jupiter Lime Pill CTA */}
        <div className="flex flex-col gap-2">
          <button
            type="button"
            onClick={isPromoSession ? onRipSponsored : onRipWithWallet}
            disabled={busy}
            data-testid="rip-wallet-btn"
            className="btn btn-primary w-full py-3 text-[14px] font-bold"
          >
            {busy
              ? `Confirming on ${networkConfig.arc.chainName}...`
              : isPromoSession
                ? `Rip ${quantity > 1 ? `${quantity}x Combo` : "Pack"} · Promo Pass`
                : walletAddress
                  ? `Rip ${quantity > 1 ? `${quantity}x Combo` : "Pack"} · $${totalPrice.toFixed(2)} USDC`
                  : "Connect wallet to open"}
          </button>

          {!isMainnet && !walletAddress && onOpenPromoPass ? (
            <button
              type="button"
              onClick={onOpenPromoPass}
              disabled={busy}
              data-testid="rip-promo-pass-btn"
              className="btn w-full py-2.5 text-[12.5px] font-semibold bg-[#0B1015] border-white/10 hover:border-emerald-400/45 text-slate-200"
            >
              <CheckCircle2 size={14} className="text-emerald-400" />
              <span>Use Testnet Promo Pass (No Wallet)</span>
            </button>
          ) : null}

          {isPromoSession ? (
            <div className="text-[11px] text-emerald-300/90 text-center">
              Promo Pass active · Sponsored Testnet demo (collectible only)
            </div>
          ) : null}

          {Boolean(!isMainnet && !isPromoSession && walletAddress && treasury?.sponsoredDemoAvailable) ? (
            <button
              type="button"
              onClick={onRipSponsored}
              disabled={busy}
              data-testid="rip-sponsored-btn"
              className="btn w-full py-2.5 text-[12.5px] font-semibold bg-[#0B1015] border-white/10 hover:border-emerald-400/45 text-slate-200"
            >
              <CheckCircle2 size={14} className="text-emerald-400" />
              <span>
                {busy
                  ? "Opening Sponsored Pack..."
                  : `Quick Testnet ${quantity > 1 ? `${quantity}x Combo` : "Rip"} ($${totalPrice.toFixed(2)} Sponsored)`}
              </span>
            </button>
          ) : null}
        </div>

        {/* Turbo Toggle Row (Sunken Surface) */}
        <label className="flex items-center justify-between gap-3 rounded-xl bg-[#0B1015] border border-white/[0.06] px-3.5 py-3 cursor-pointer">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-white">
              <Zap size={14} className={turboMode ? "text-[#C7F284]" : "text-slate-400"} />
              <span>Turbo</span>
            </div>
            <div className="text-[11.5px] text-slate-400 mt-0.5">
              Auto-sell common/uncommon pulls for USDC
            </div>
          </div>

          <input
            type="checkbox"
            checked={turboMode}
            onChange={(e) => onToggleTurbo(e.target.checked)}
            data-testid="turbo-mode-toggle"
            className="sr-only"
          />
          <span
            aria-hidden="true"
            className={cn(
              "relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors duration-150",
              turboMode ? "bg-[#C7F284]" : "bg-slate-700",
            )}
          >
            <span
              className={cn(
                "inline-block h-4 w-4 rounded-full bg-[#090D10] shadow transition-transform duration-150 mt-0.5",
                turboMode ? "translate-x-4.5" : "translate-x-0.5",
              )}
            />
          </span>
        </label>

        {/* Instant Buyback Row */}
        <div className="flex items-center justify-between gap-3 rounded-xl bg-[#0B1015] border border-white/[0.06] px-3.5 py-3">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-white">
              <Coins size={14} className="text-emerald-400" />
              <span>Instant buyback</span>
            </div>
            <div className="text-[11.5px] text-slate-400 mt-0.5">
              Sell any pull back for Arc USDC within 7 days
            </div>
          </div>
          <span className="mono text-[14px] font-bold text-[#C7F284] shrink-0">
            {Math.round(machine.config.buybackRate * 100)}%
          </span>
        </div>

        {/* Collapsible Statistics & Odds Drawer */}
        <div className="border-t border-white/[0.06] pt-2">
          <button
            type="button"
            onClick={() => setOddsOpen((v) => !v)}
            aria-expanded={oddsOpen}
            className="flex w-full items-center justify-between py-2 text-[13px] font-semibold text-slate-200 hover:text-white bg-transparent border-0 cursor-pointer"
          >
            <span>Statistics &amp; Odds</span>
            <ChevronDown
              size={16}
              className={cn(
                "text-slate-400 transition-transform duration-150",
                oddsOpen && "rotate-180 text-[#C7F284]",
              )}
            />
          </button>

          {oddsOpen && (
            <div className="pt-2">
              <OddsPanel machine={machine} embedded />
            </div>
          )}

          {onAskScout && (
            <button
              type="button"
              onClick={() =>
                onAskScout(
                  `Analyze live pool EV, break-even hit rate, and remaining chase cards for ${machine.config.name} (${machine.config.id}) compared to all other machines.`,
                )
              }
              data-testid="pack-sidebar-ask-scout-btn"
              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#C7F284]/25 bg-[#C7F284]/8 px-3 py-2 text-[12px] font-semibold text-[#C7F284] hover:bg-[#C7F284]/16 hover:border-[#C7F284]/45 transition-colors cursor-pointer"
            >
              <Sparkles size={13} />
              <span>Ask AI Scout about {machine.config.name.replace(" Pack", "")} EV &amp; Odds</span>
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
