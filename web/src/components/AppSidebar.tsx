import { useCallback, useEffect, useMemo, useState, type FocusEvent, type MouseEvent } from "react";
import {
  Droplets,
  ExternalLink,
  PanelLeftClose,
  PanelLeftOpen,
  ShieldCheck,
  Sparkles,
  Ticket,
  X,
} from "lucide-react";
import { SIDEBAR_MODULES, type ModuleId } from "../config/navigation";
import type { LegalDocId } from "../config/legalContent";
import { useNetwork } from "../context/NetworkContext";
import { soundEngine } from "../services/sound";
import { cn } from "../utils/cn";

export interface AppSidebarProps {
  activeModule: ModuleId;
  onSelectModule: (moduleId: ModuleId) => void;
  onGoHome: () => void;
  collectionCount: number;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onOpenScout: () => void;
  isPromoSession?: boolean;
  isRealWalletConnected?: boolean;
  isAdminWallet?: boolean;
  promoRemaining?: number | null;
  onOpenPromoPass?: () => void;
  activeLegalDoc?: LegalDocId | null;
  onOpenLegal?: (doc: LegalDocId) => void;
}

interface ToolItemSpec {
  kind: "scout" | "promo" | "external";
  id: string;
  label: string;
  icon: typeof Sparkles;
  badge?: string;
  href?: string;
  active?: boolean;
  meta?: string;
}

interface TooltipState {
  label: string;
  meta?: string;
  kbd?: string;
  top: number;
  left: number;
}

/**
 * Full-height (100vh) collapsible left sidebar modeled on jup.ag:
 * - Expanded (208px): Brand header row (Logo + Collapse toggle) + Platform modules + Tools + Network footer
 * - Collapsed (56px): Icon-only logo in brand row, Expand toggle at top of menu, icon-only rail + hover tooltip
 */
export function AppSidebar({
  activeModule,
  onSelectModule,
  onGoHome,
  collectionCount,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  onOpenScout,
  isPromoSession = false,
  isRealWalletConnected = false,
  isAdminWallet = false,
  promoRemaining = null,
  onOpenPromoPass,
  activeLegalDoc = null,
  onOpenLegal,
}: AppSidebarProps) {
  const [tooltip, setTooltip] = useState<TooltipState | null>(null);
  const { activeNetwork, networkConfig, selectNetwork, switchingNetwork } = useNetwork();
  const showDesktopCollapsed = collapsed && !mobileOpen;

  const sidebarTools = useMemo<ToolItemSpec[]>(() => {
    const tools: ToolItemSpec[] = [
      {
        kind: "scout",
        id: "ai-scout",
        label: "AI Pack Scout",
        icon: Sparkles,
        badge: "AI",
      },
    ];
    if (!networkConfig.isMainnet && onOpenPromoPass) {
      tools.push({
        kind: "promo",
        id: "promo-pass",
        label: "Promo Pass",
        icon: Ticket,
        active: isPromoSession,
        badge:
          isPromoSession && promoRemaining !== null
            ? `${promoRemaining} left`
            : isAdminWallet
              ? "ADMIN"
              : "PASS",
        meta:
          isPromoSession && promoRemaining !== null
            ? `Active · ${promoRemaining} left`
            : isAdminWallet
              ? "Admin · Create / Revoke"
              : isRealWalletConnected
                ? "Sandbox Pass · Wallet Connected"
                : "Testnet · No Wallet",
      });
    }
    if (networkConfig.arc.faucetUrl) {
      tools.push({
        kind: "external",
        id: "arc-faucet",
        label: "Arc Faucet",
        icon: Droplets,
        href: networkConfig.arc.faucetUrl,
      });
    }
    tools.push({
      kind: "external",
      id: "arcscan",
      label: networkConfig.isMainnet ? "ArcScan" : "ArcScan Testnet",
      icon: ShieldCheck,
      href: networkConfig.arc.explorerUrl,
    });
    return tools;
  }, [isAdminWallet, isPromoSession, isRealWalletConnected, networkConfig, onOpenPromoPass, promoRemaining]);

  const hideTooltip = useCallback(() => {
    setTooltip(null);
  }, []);

  useEffect(() => {
    if (!showDesktopCollapsed) {
      setTooltip(null);
    }
  }, [showDesktopCollapsed]);

  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseMobile();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [mobileOpen, onCloseMobile]);

  const showTooltipFor = useCallback(
    (
      el: HTMLElement,
      opts: { label: string; meta?: string; kbd?: string },
    ) => {
      if (!showDesktopCollapsed) return;
      const rect = el.getBoundingClientRect();
      setTooltip({
        label: opts.label,
        meta: opts.meta,
        kbd: opts.kbd,
        top: rect.top + rect.height / 2,
        left: rect.right + 10,
      });
    },
    [showDesktopCollapsed],
  );

  const handleHoverEnter = (
    e: MouseEvent<HTMLElement>,
    opts: { label: string; meta?: string; kbd?: string },
  ) => {
    showTooltipFor(e.currentTarget, opts);
  };

  const handleFocusIn = (
    e: FocusEvent<HTMLElement>,
    opts: { label: string; meta?: string; kbd?: string },
  ) => {
    showTooltipFor(e.currentTarget, opts);
  };

  return (
    <>
      {mobileOpen && (
        <div
          className="app-sidebar-backdrop"
          onClick={onCloseMobile}
          aria-hidden="true"
          data-testid="sidebar-mobile-backdrop"
        />
      )}

      <aside
        role="complementary"
        aria-label="Primary platform sidebar"
        data-testid="sidebar-nav"
        data-state={showDesktopCollapsed ? "collapsed" : "expanded"}
        className={cn(
          "app-sidebar",
          showDesktopCollapsed && "is-collapsed",
          mobileOpen && "is-mobile-open",
        )}
      >
        {/* Top 56px Brand Row inside Sidebar (authentic jup.ag layout) */}
        <div className="app-sidebar-brand-row">
          <a
            href="/"
            className={cn("app-sidebar-brand-link", showDesktopCollapsed && "is-icon-only")}
            aria-label="SealPack home"
            onClick={(e) => {
              e.preventDefault();
              soundEngine.playClick();
              onGoHome();
              onCloseMobile();
            }}
            onMouseEnter={(e) => handleHoverEnter(e, { label: "SealPack Home" })}
            onMouseLeave={hideTooltip}
            onFocus={(e) => handleFocusIn(e, { label: "SealPack Home" })}
            onBlur={hideTooltip}
          >
            <div className="brand-mark">
              <img src="/logo.png" alt="SealPack" className="brand-mark-img" />
            </div>
            {!showDesktopCollapsed && (
              <div className="min-w-0">
                <div className="brand-title">SealPack</div>
                <div className="brand-sub">Arc × Walrus</div>
              </div>
            )}
          </a>

          {mobileOpen ? (
            <button
              type="button"
              onClick={onCloseMobile}
              aria-label="Close navigation menu"
              className="app-sidebar-header-toggle"
            >
              <X size={16} />
            </button>
          ) : !showDesktopCollapsed ? (
            <button
              type="button"
              className="app-sidebar-header-toggle"
              onClick={() => {
                soundEngine.playClick();
                hideTooltip();
                onToggleCollapse();
              }}
              aria-expanded="true"
              aria-label="Collapse sidebar"
              title="Collapse sidebar (Ctrl \\)"
              data-testid="sidebar-toggle-btn"
            >
              <PanelLeftClose size={17} />
            </button>
          ) : null}
        </div>

        {/* Scrollable Modules & Tools */}
        <div className="app-sidebar-scroll" onScroll={hideTooltip}>
          {/* When collapsed on desktop, Expand button sits at top of menu (matches jup.ag) */}
          {showDesktopCollapsed && (
            <div className="app-sidebar-expand-row">
              <button
                type="button"
                className="app-sidebar-item"
                onClick={() => {
                  soundEngine.playClick();
                  hideTooltip();
                  onToggleCollapse();
                }}
                aria-expanded="false"
                aria-label="Expand sidebar"
                data-testid="sidebar-toggle-btn"
                onMouseEnter={(e) =>
                  handleHoverEnter(e, { label: "Expand sidebar", kbd: "Ctrl \\" })
                }
                onMouseLeave={hideTooltip}
                onFocus={(e) =>
                  handleFocusIn(e, { label: "Expand sidebar", kbd: "Ctrl \\" })
                }
                onBlur={hideTooltip}
              >
                <span className="app-sidebar-icon-wrap">
                  <PanelLeftOpen size={17} />
                </span>
              </button>
            </div>
          )}

          {/* Level 1: Platform Modules */}
          <section aria-label="Platform" className="app-sidebar-group">
            {!showDesktopCollapsed && (
              <div className="app-sidebar-group-label">Platform</div>
            )}
            <div className="app-sidebar-items">
              {SIDEBAR_MODULES.map((mod) => {
                const Icon = mod.icon;
                const active = activeModule === mod.id;
                const countVal = mod.showCollectionCount ? collectionCount : undefined;
                const metaText = countVal !== undefined ? String(countVal) : mod.badge;
                const hasDot = Boolean(mod.badge);

                return (
                  <button
                    key={mod.id}
                    type="button"
                    className={cn("app-sidebar-item", active && "is-active")}
                    aria-current={active ? "page" : undefined}
                    aria-label={metaText ? `${mod.label} (${metaText})` : mod.label}
                    data-testid={`sidebar-module-${mod.id}`}
                    onClick={() => {
                      soundEngine.playClick();
                      onSelectModule(mod.id);
                      onCloseMobile();
                    }}
                    onMouseEnter={(e) =>
                      handleHoverEnter(e, { label: mod.label, meta: metaText })
                    }
                    onMouseLeave={hideTooltip}
                    onFocus={(e) =>
                      handleFocusIn(e, { label: mod.label, meta: metaText })
                    }
                    onBlur={hideTooltip}
                  >
                    <span className="app-sidebar-icon-wrap">
                      <Icon size={17} />
                      {showDesktopCollapsed && hasDot && (
                        <span className="app-sidebar-dot" aria-hidden="true" />
                      )}
                    </span>
                    {!showDesktopCollapsed && (
                      <>
                        <span className="app-sidebar-label">{mod.label}</span>
                        {countVal !== undefined ? (
                          <span className="app-sidebar-count">{countVal}</span>
                        ) : mod.badge ? (
                          <span className="app-sidebar-badge">{mod.badge}</span>
                        ) : null}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Tools & Utilities */}
          <section aria-label="Tools" className="app-sidebar-group">
            {showDesktopCollapsed ? (
              <div className="app-sidebar-divider" aria-hidden="true" />
            ) : (
              <div className="app-sidebar-group-label">Tools</div>
            )}
            <div className="app-sidebar-items">
              {sidebarTools.map((item) => {
                const Icon = item.icon;
                if (item.kind === "external" && item.href) {
                  return (
                    <a
                      key={item.id}
                      href={item.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="app-sidebar-item"
                      aria-label={item.label}
                      data-testid={`sidebar-link-${item.id}`}
                      onClick={() => {
                        soundEngine.playClick();
                        onCloseMobile();
                      }}
                      onMouseEnter={(e) =>
                        handleHoverEnter(e, { label: item.label, meta: "External" })
                      }
                      onMouseLeave={hideTooltip}
                      onFocus={(e) =>
                        handleFocusIn(e, { label: item.label, meta: "External" })
                      }
                      onBlur={hideTooltip}
                    >
                      <span className="app-sidebar-icon-wrap">
                        <Icon size={17} />
                      </span>
                      {!showDesktopCollapsed && (
                        <>
                          <span className="app-sidebar-label">{item.label}</span>
                          <ExternalLink size={12} className="app-sidebar-ext-icon" />
                        </>
                      )}
                    </a>
                  );
                }

                if (item.kind === "promo") {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={cn("app-sidebar-item", item.active && "is-active")}
                      aria-label={item.meta ? `${item.label} (${item.meta})` : item.label}
                      data-testid="sidebar-promo-pass-btn"
                      onClick={() => {
                        soundEngine.playClick();
                        hideTooltip();
                        onOpenPromoPass?.();
                        onCloseMobile();
                      }}
                      onMouseEnter={(e) =>
                        handleHoverEnter(e, { label: item.label, meta: item.meta || item.badge })
                      }
                      onMouseLeave={hideTooltip}
                      onFocus={(e) =>
                        handleFocusIn(e, { label: item.label, meta: item.meta || item.badge })
                      }
                      onBlur={hideTooltip}
                    >
                      <span className="app-sidebar-icon-wrap">
                        <Icon size={17} />
                        {showDesktopCollapsed && item.active && (
                          <span className="app-sidebar-dot" aria-hidden="true" />
                        )}
                      </span>
                      {!showDesktopCollapsed && (
                        <>
                          <span className="app-sidebar-label">{item.label}</span>
                          {item.badge && (
                            <span
                              className={cn(
                                "app-sidebar-badge",
                                item.active && "!bg-emerald-400/20 !text-emerald-300",
                              )}
                            >
                              {item.badge}
                            </span>
                          )}
                        </>
                      )}
                    </button>
                  );
                }

                return (
                  <button
                    key={item.id}
                    type="button"
                    className="app-sidebar-item"
                    aria-label={item.label}
                    data-testid="sidebar-ai-scout-btn"
                    onClick={() => {
                      soundEngine.playClick();
                      hideTooltip();
                      onOpenScout();
                      onCloseMobile();
                    }}
                    onMouseEnter={(e) =>
                      handleHoverEnter(e, { label: item.label, meta: item.badge })
                    }
                    onMouseLeave={hideTooltip}
                    onFocus={(e) =>
                      handleFocusIn(e, { label: item.label, meta: item.badge })
                    }
                    onBlur={hideTooltip}
                  >
                    <span className="app-sidebar-icon-wrap">
                      <Icon size={17} />
                      {showDesktopCollapsed && item.badge && (
                        <span className="app-sidebar-dot" aria-hidden="true" />
                      )}
                    </span>
                    {!showDesktopCollapsed && (
                      <>
                        <span className="app-sidebar-label">{item.label}</span>
                        {item.badge && (
                          <span className="app-sidebar-badge">{item.badge}</span>
                        )}
                      </>
                    )}
                  </button>
                );
              })}
            </div>
          </section>
        </div>

        {/* Network Status Footer */}
        <div className="app-sidebar-footer">
          <button
            type="button"
            disabled={switchingNetwork}
            className={cn("app-sidebar-status w-full cursor-pointer border-0", showDesktopCollapsed && "is-collapsed")}
            aria-label={`${networkConfig.displayName} — click to inspect network switch`}
            data-testid="sidebar-network-toggle"
            onClick={() => {
              soundEngine.playClick();
              void selectNetwork(activeNetwork === "testnet" ? "mainnet" : "testnet");
            }}
            onMouseEnter={(e) =>
              handleHoverEnter(e, {
                label: networkConfig.displayName,
                meta: activeNetwork === "testnet" ? "Mainnet Soon (Audit)" : "Switch to Testnet",
              })
            }
            onMouseLeave={hideTooltip}
            onFocus={(e) =>
              handleFocusIn(e, {
                label: networkConfig.displayName,
                meta: activeNetwork === "testnet" ? "Mainnet Soon (Audit)" : "Switch to Testnet",
              })
            }
            onBlur={hideTooltip}
          >
            <span className={cn("net-dot shrink-0", networkConfig.isMainnet && "is-mainnet")} aria-hidden="true" />
            {!showDesktopCollapsed && (
              <span className="mono text-[11px] text-slate-300 truncate">
                {networkConfig.displayName}
              </span>
            )}
          </button>

          {!showDesktopCollapsed && onOpenLegal && (
            <div className="mt-2 px-1 flex items-center justify-center gap-2 text-[11px] text-slate-500">
              <a
                href="/terms"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  soundEngine.playClick();
                  onOpenLegal("terms");
                  onCloseMobile();
                }}
                className={cn(
                  "no-underline transition-colors",
                  activeLegalDoc === "terms"
                    ? "text-[#C7F284] font-semibold"
                    : "text-slate-400 hover:text-slate-200",
                )}
              >
                Terms
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="/privacy"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
                  e.preventDefault();
                  soundEngine.playClick();
                  onOpenLegal("privacy");
                  onCloseMobile();
                }}
                className={cn(
                  "no-underline transition-colors",
                  activeLegalDoc === "privacy"
                    ? "text-[#C7F284] font-semibold"
                    : "text-slate-400 hover:text-slate-200",
                )}
              >
                Privacy
              </a>
            </div>
          )}
        </div>
      </aside>

      {showDesktopCollapsed && tooltip && (
        <div
          role="tooltip"
          data-testid="sidebar-tooltip"
          className="app-sidebar-tooltip"
          style={{ top: tooltip.top, left: tooltip.left }}
        >
          <span>{tooltip.label}</span>
          {tooltip.meta && (
            <span className="app-sidebar-tooltip-meta">{tooltip.meta}</span>
          )}
          {tooltip.kbd && <kbd className="app-sidebar-kbd">{tooltip.kbd}</kbd>}
        </div>
      )}
    </>
  );
}
