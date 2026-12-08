import { useEffect, useRef, useState } from "react";
import {
  Activity,
  Archive,
  Check,
  ChevronDown,
  Copy,
  ExternalLink,
  Gift,
  Layers,
  LogOut,
  PackageOpen,
  Settings2,
  Sparkles,
  Swords,
  Trophy,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { ARC_EXPLORER_URL } from "../config/reownAppKit";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { cn } from "../utils/cn";

export type TabId = "packs" | "battles" | "social" | "vault" | "collection" | "leaderboard" | "feed";

interface AppHeaderProps {
  tab: TabId;
  onTabChange: (tab: TabId) => void;
  collectionCount: number;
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
}

/**
 * Full-bleed sticky header. The bar (background, blur, border) spans the whole viewport,
 * while its content is aligned to the same max-width container as the page body.
 * The right side only ever holds one fixed-size wallet button, so nothing shifts around.
 */
export function AppHeader({
  tab,
  onTabChange,
  collectionCount,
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
}: AppHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const tabs: Array<{ id: TabId; label: string; icon: typeof PackageOpen; badge?: string; count?: number }> = [
    { id: "packs", label: "Packs", icon: PackageOpen },
    { id: "battles", label: "Battles", icon: Swords, badge: "P1" },
    { id: "social", label: "Social", icon: Gift, badge: "P2" },
    { id: "vault", label: "Grail Vault", icon: Archive },
    { id: "collection", label: "Collection", icon: Layers, count: isConnected ? collectionCount : undefined },
    { id: "leaderboard", label: "Leaderboard", icon: Trophy },
    { id: "feed", label: "Live Feed", icon: Activity },
  ];

  // Close the wallet menu on outside click / Escape / disconnect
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

  return (
    <header className="app-header" data-testid="app-header">
      <div className="app-header-inner">
        <a
          href="/"
          className="brand-group"
          aria-label="SealPack home"
          onClick={(e) => {
            e.preventDefault();
            soundEngine.playClick();
            onTabChange("packs");
          }}
        >
          <div className="brand-mark">SP</div>
          <div className="min-w-0">
            <div className="brand-title">SealPack</div>
            <div className="brand-sub hidden sm:block">Arc USDC × Walrus Pre-Sealed Gacha</div>
          </div>
        </a>

        <nav className="nav-tabs app-header-nav" aria-label="Main navigation">
          {tabs.map(({ id, label, icon: Icon, badge, count }) => (
            <button
              key={id}
              type="button"
              className={cn("nav-tab", tab === id && "is-active")}
              onClick={() => {
                soundEngine.playClick();
                onTabChange(id);
              }}
              data-testid={`tab-${id}`}
              aria-current={tab === id ? "page" : undefined}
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
          ))}
        </nav>

        <div className="app-header-actions gap-2" ref={menuRef}>
          {onOpenScout && (
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick();
                onOpenScout();
              }}
              data-testid="open-ai-scout-btn"
              title="Open AI Pack Scout & Collector Copilot"
              className="inline-flex h-[38px] items-center gap-1.5 rounded-full border border-[#C7F284]/35 bg-[#C7F284]/10 px-3 text-[12px] font-bold text-[#C7F284] hover:bg-[#C7F284]/20 hover:border-[#C7F284]/55 transition-colors cursor-pointer shrink-0"
            >
              <Sparkles size={14} />
              <span className="hidden sm:inline">AI Scout</span>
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
                title={isWrongNetwork ? "Click to switch to Arc Testnet" : "Wallet"}
              >
                <span
                  className={cn("net-dot", isWrongNetwork && "is-warn")}
                  aria-hidden="true"
                />
                <span className="mono">{switching ? "Switching…" : shortAddr(walletAddress)}</span>
                <ChevronDown size={13} className={cn("opacity-60 transition-transform", menuOpen && "rotate-180")} />
              </button>

              {menuOpen && (
                <div className="wallet-menu" role="menu" data-testid="wallet-menu">
                  <div className="wallet-menu-balance">
                    <span className="text-[11px] text-slate-400">USDC Balance</span>
                    <strong className="mono text-[22px] text-white" data-testid="wallet-balance">
                      ${walletBalance.toFixed(2)}
                    </strong>
                    <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
                      <span className="net-dot" />
                      Arc Testnet
                    </span>
                  </div>

                  <button type="button" role="menuitem" className="wallet-menu-item" onClick={copyAddress}>
                    {copied ? <Check size={14} className="text-[#C7F284]" /> : <Copy size={14} />}
                    <span className="mono truncate">{shortAddr(walletAddress)}</span>
                    <span className="ml-auto text-[11px] text-slate-500">{copied ? "Copied" : "Copy"}</span>
                  </button>
                  <a
                    role="menuitem"
                    className="wallet-menu-item"
                    href={`${ARC_EXPLORER_URL}/address/${walletAddress}`}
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
                    <span>Disconnect</span>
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
    </header>
  );
}
