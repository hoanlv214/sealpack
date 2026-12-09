import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  HelpCircle,
  LogOut,
  Menu,
  Settings2,
  Sparkles,
  Ticket,
  Wallet,
} from "lucide-react";
import { HowItWorksModal } from "./HowItWorksModal";
import { toast } from "sonner";
import {
  MODULE_SUBTABS,
  SIDEBAR_MODULES,
  type ModuleId,
  type SubTabId,
} from "../config/navigation";
import { useNetwork } from "../context/NetworkContext";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";

export type { ModuleId, SubTabId };

interface AppHeaderProps {
  activeModule: ModuleId;
  activeSubTab: SubTabId;
  onSelectSubTab: (subTab: SubTabId) => void;
  onGoHome: () => void;
  collectionCount: number;
  tradesCount: number;
  giftsCount: number;
  isWrongNetwork: boolean;
  /** Resolves true when the wallet is (now) on the Arc network. */
  onSwitchArc: () => Promise<boolean>;
  isConnected: boolean;
  walletAddress: string;
  walletBalance: number;
  onRefreshBalance: () => void;
  onOpenAccount: () => void;
  onOpenConnect: () => void;
  onDisconnect: () => void;
  onOpenScout?: () => void;
  onOpenMobileMenu?: () => void;
  isPromoSession?: boolean;
  promoRemaining?: number | null;
  promoMaxUses?: number | null;
  onOpenPromoPass?: () => void;
}

/**
 * Sticky 56px top bar inside the right app column (.app-shell-right), modeled on jup.ag:
 * Left: active module context pill on desktop (or hamburger + logo on mobile)
 * Center: dynamic Level-2 pill sub-tabs for the active Sidebar module (zero duplication)
 * Right: AI Scout + Wallet Connect
 */
export function AppHeader({
  activeModule,
  activeSubTab,
  onSelectSubTab,
  onGoHome,
  collectionCount,
  tradesCount,
  giftsCount,
  isWrongNetwork,
  onSwitchArc,
  isConnected,
  walletAddress,
  walletBalance,
  onRefreshBalance,
  onOpenAccount,
  onOpenConnect,
  onDisconnect,
  onOpenScout,
  onOpenMobileMenu,
  isPromoSession = false,
  promoRemaining = null,
  promoMaxUses = null,
  onOpenPromoPass,
}: AppHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const { activeNetwork, allNetworks, networkConfig, selectNetwork, switchingNetwork } = useNetwork();

  const moduleMeta =
    SIDEBAR_MODULES.find((m) => m.id === activeModule) || SIDEBAR_MODULES[0];
  const ModuleIcon = moduleMeta.icon;
  const subTabs = MODULE_SUBTABS[activeModule] || [];

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  useEffect(() => {
    if (!isConnected) setMenuOpen(false);
  }, [isConnected]);

  const handleWalletClick = async () => {
    soundEngine.playClick();
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    if (isWrongNetwork) {
      setSwitching(true);
      const ok = await onSwitchArc();
      setSwitching(false);
      if (!ok) return;
    }
    onRefreshBalance();
    setMenuOpen(true);
  };

  const copyAddress = async () => {
    try {
      await navigator.clipboard.writeText(walletAddress);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Could not copy address");
    }
  };

  const resolveCount = (countKey?: "collection" | "trades" | "gifts") => {
    if (countKey === "collection") return collectionCount;
    if (countKey === "trades") return tradesCount;
    if (countKey === "gifts") return giftsCount;
    return undefined;
  };

  return (
    <header className="app-header" data-testid="app-header">
      <div className="app-header-inner">
        {/* Left: Active module context on desktop; mobile menu + compact logo on <768px */}
        <div className="app-header-left">
          {onOpenMobileMenu && (
            <button
              type="button"
              className="header-mobile-menu"
              onClick={() => {
                soundEngine.playClick();
                onOpenMobileMenu();
              }}
              aria-label="Open navigation menu"
              data-testid="header-mobile-menu-btn"
            >
              <Menu size={17} />
            </button>
          )}

          <a
            href="/"
            className="header-mobile-brand"
            aria-label="SealPack home"
            onClick={(e) => {
              e.preventDefault();
              soundEngine.playClick();
              onGoHome();
            }}
          >
            <div className="brand-mark">
              <img src="/logo.png" alt="SealPack" className="brand-mark-img" />
            </div>
            <span className="brand-title">SealPack</span>
          </a>

          <div className="header-module-crumb" data-testid="header-module-crumb">
            <ModuleIcon size={14} className="text-[#C7F284] shrink-0" />
            <span className="font-semibold text-slate-200">{moduleMeta.label}</span>
          </div>
        </div>

        {/* Center: Dynamic Level-2 Pill Tabs for Active Sidebar Module */}
        <nav className="nav-tabs app-header-nav" aria-label={`${moduleMeta.label} sections`}>
          {subTabs.map(({ id, label, icon: Icon, badge, countKey }) => {
            const count = resolveCount(countKey);
            const active = activeSubTab === id;
            return (
              <button
                key={id}
                type="button"
                className={cn("nav-tab", active && "is-active")}
                onClick={() => {
                  soundEngine.playClick();
                  onSelectSubTab(id);
                }}
                data-testid={`tab-${id}`}
                aria-current={active ? "page" : undefined}
                aria-label={count !== undefined ? `${label} (${count})` : label}
                title={count !== undefined ? `${label} (${count})` : label}
              >
                <Icon size={15} />
                <span className="nav-tab-label">{label}</span>
                {count !== undefined && <span className="nav-tab-count">{count}</span>}
                {badge && (
                  <span className="nav-tab-badge rounded-full bg-[#C7F284]/15 px-1.5 py-0.5 text-[10px] font-bold text-[#C7F284]">
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Network Switcher + AI Scout + Wallet Connect */}
        <div className="app-header-actions" ref={menuRef}>
          <div
            className="network-switcher"
            role="group"
            aria-label="Network switcher"
            data-testid="network-switcher"
          >
            {allNetworks.map((net) => {
              const active = activeNetwork === net.id;
              const disabledSoon = !net.enabled;
              return (
                <button
                  key={net.id}
                  type="button"
                  disabled={switchingNetwork}
                  onClick={() => {
                    if (active) return;
                    soundEngine.playClick();
                    void selectNetwork(net.id);
                  }}
                  aria-pressed={active}
                  aria-disabled={disabledSoon || undefined}
                  data-testid={`network-btn-${net.id}`}
                  title={
                    disabledSoon
                      ? `${net.displayName} (${net.statusLabel})`
                      : `Switch to ${net.displayName} (Chain ID ${net.arc.chainId})`
                  }
                  className={cn(
                    "network-switcher-btn",
                    active && "is-active",
                    net.isMainnet && "is-mainnet",
                    disabledSoon && "is-soon",
                  )}
                >
                  <span
                    className={cn(
                      "network-switcher-dot",
                      net.isMainnet ? "is-mainnet" : "is-testnet",
                      disabledSoon && "is-soon",
                    )}
                    aria-hidden="true"
                  />
                  <span>{net.label}</span>
                  {disabledSoon && <span className="network-soon-tag">Soon</span>}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              setHelpOpen(true);
            }}
            data-testid="open-help-btn"
            aria-label="How SealPack works"
            title="How SealPack works & glossary"
            className="header-help-btn"
          >
            <HelpCircle size={15} />
          </button>
          {onOpenScout && (
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onOpenScout();
              }}
              data-testid="open-ai-scout-btn"
              title="Open AI Pack Scout & Collector Copilot"
              className="scout-header-btn"
            >
              <Sparkles size={14} />
              <span className="scout-header-label">AI Scout</span>
            </button>
          )}
          {isConnected && walletAddress ? (
            <>
              <button
                type="button"
                className="wallet-btn"
                onClick={handleWalletClick}
                disabled={switching}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                data-testid="wallet-account-btn"
                title={
                  isPromoSession
                    ? "Testnet Promo Pass sandbox session"
                    : isWrongNetwork
                      ? `Click to switch to ${networkConfig.arc.chainName}`
                      : "Wallet"
                }
              >
                {isPromoSession ? (
                  <Ticket size={13} className="text-emerald-400 shrink-0" />
                ) : (
                  <span
                    className={cn("net-dot", isWrongNetwork && "is-warn")}
                    aria-hidden="true"
                  />
                )}
                <span className="mono">
                  {switching
                    ? "Switching…"
                    : isPromoSession
                      ? `Promo · ${shortAddr(walletAddress)}`
                      : shortAddr(walletAddress)}
                </span>
                <ChevronDown size={13} className={cn("opacity-60 transition-transform", menuOpen && "rotate-180")} />
              </button>

              {menuOpen && (
                <div className="wallet-menu" role="menu" data-testid="wallet-menu">
                  <div className="wallet-menu-balance">
                    <span className="text-[11px] text-slate-400">
                      {isPromoSession ? "Promo Pass Quota" : "USDC Balance"}
                    </span>
                    <strong className="mono text-[22px] text-white" data-testid="wallet-balance">
                      {isPromoSession && promoRemaining !== null
                        ? `${promoRemaining}/${promoMaxUses ?? promoRemaining} left`
                        : `$${walletBalance.toFixed(2)}`}
                    </strong>
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className={cn("net-dot", networkConfig.isMainnet && "is-mainnet")} />
                      {networkConfig.arc.chainName}
                    </span>
                  </div>

                  <button type="button" role="menuitem" className="wallet-menu-item" onClick={copyAddress}>
                    {copied ? <Check size={14} className="text-[#C7F284]" /> : <Copy size={14} />}
                    <span className="mono truncate">{shortAddr(walletAddress)}</span>
                    <span className="ml-auto text-[11px] text-slate-500">{copied ? "Copied" : "Copy"}</span>
                  </button>
                  {isPromoSession ? (
                    <>
                      {onOpenPromoPass && (
                        <button
                          type="button"
                          role="menuitem"
                          className="wallet-menu-item"
                          onClick={() => {
                            setMenuOpen(false);
                            onOpenPromoPass();
                          }}
                        >
                          <Ticket size={14} />
                          <span>Promo Pass details</span>
                        </button>
                      )}
                      <button
                        type="button"
                        role="menuitem"
                        className="wallet-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenConnect();
                        }}
                      >
                        <Wallet size={14} />
                        <span>Connect Real Wallet</span>
                      </button>
                    </>
                  ) : (
                    <>
                      <a
                        role="menuitem"
                        className="wallet-menu-item"
                        href={`${networkConfig.arc.explorerUrl}/address/${walletAddress}`}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <ExternalLink size={14} />
                        <span>View on ArcScan</span>
                      </a>
                      <button
                        type="button"
                        role="menuitem"
                        className="wallet-menu-item"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenAccount();
                        }}
                      >
                        <Settings2 size={14} />
                        <span>Wallet settings</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="wallet-menu-item text-rose-300"
                    data-testid="wallet-disconnect-btn"
                    onClick={() => {
                      setMenuOpen(false);
                      onDisconnect();
                    }}
                  >
                    <LogOut size={14} />
                    <span>{isPromoSession ? "Exit Promo Pass" : "Disconnect"}</span>
                  </button>
                </div>
              )}
            </>
          ) : (
            <button
              type="button"
              onClick={onOpenConnect}
              data-testid="connect-wallet-btn"
              className="wallet-btn is-connect"
            >
              <Wallet size={14} />
              <span>Connect</span>
            </button>
          )}
        </div>
      </div>
      {helpOpen && <HowItWorksModal onClose={() => setHelpOpen(false)} />}
    </header>
  );
}
