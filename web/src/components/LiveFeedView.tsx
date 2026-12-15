import { Activity, ArrowLeftRight, ExternalLink, Gift, Layers, PackageOpen, RefreshCw, Shield, Swords } from "lucide-react";
import { useNetwork } from "../context/NetworkContext";
import type { ActivityCategory, ActivityEventDTO, PaginationMeta, PullRecord } from "../services/api";
import { soundEngine } from "../services/sound";
import { shortAddr } from "../services/wallet";
import { PaginationBar } from "./PaginationBar";
import { ActivityFeedSkeleton } from "./SkeletonScreens";

interface LiveFeedViewProps {
  items: PullRecord[];
  feedPagination?: PaginationMeta | null;
  feedWalrusNetwork?: "mainnet" | "testnet";
  onFeedWalrusNetworkChange?: (net: "mainnet" | "testnet") => void;
  onFeedPageChange?: (page: number) => void;
  activityEvents?: ActivityEventDTO[];
  activityPagination?: PaginationMeta | null;
  loading?: boolean;
  activeCategory?: ActivityCategory;
  onCategoryChange?: (category: ActivityCategory) => void;
  onActivityPageChange?: (page: number) => void;
  onActivityPageSizeChange?: (pageSize: number) => void;
  onRefreshActivity?: () => void;
  onOpenProof: (pullId: string) => void;
  onSelectCard?: (cardInstanceId: string) => void;
  onInspectDuel?: (duelId: string) => void;
}

const CATEGORIES: Array<{ id: ActivityCategory; label: string }> = [
  { id: "all", label: "All Events" },
  { id: "pulls", label: "Packs & Vault" },
  { id: "battles", label: "Battles" },
  { id: "duels", label: "Deck Duels" },
  { id: "gifts", label: "Gifts" },
  { id: "trades", label: "Trades" },
];

const EVENT_KIND_LABELS: Record<string, string> = {
  PACK_PULL: "Pack Opened",
  BATTLE_SETTLED: "Battle Settled",
  DUEL_SETTLED: "Deck Duel",
  BATTLE_CREATED: "Battle Created",
  BATTLE_JOINED: "Battle Joined",
  GIFT_CREATED: "Gift Sent",
  GIFT_CLAIMED: "Gift Opened",
  GIFT_CANCELLED: "Gift Cancelled",
  GIFT_REFUNDED: "Gift Refunded",
  TRADE_CREATED: "Swap Proposed",
  TRADE_ACCEPTED: "Swap Completed",
  TRADE_CANCELLED: "Swap Cancelled",
  VAULT_CONTRIBUTION: "Vault Funded",
  VAULT_REVEALED: "Grail Unsealed",
  BUYBACK: "Instant Buyback",
  SLAB_MINTED: "Slab Minted",
  SLAB_WITHDRAWN: "Slab Withdrawn",
};

function formatActivityKind(raw: string): string {
  const key = raw.trim().toUpperCase();
  return EVENT_KIND_LABELS[key] || raw.replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function humanizeActivityText(text: string): string {
  return text
    .replace(/\bHIGHEST_FMV\b/g, "Highest Value")
    .replace(/\bLOWEST_FMV\b/g, "Lowest Value (Crazy)")
    .replace(/\bREAL_USDC\b/g, "Arc USDC")
    .replace(/\bSPONSORED_DEMO\b/g, "Promo Sandbox");
}

function CategoryIcon({ category }: { category: ActivityEventDTO["category"] }) {
  if (category === "battles") return <Swords size={15} style={{ color: "#fb7185", flexShrink: 0 }} />;
  if (category === "duels") return <Shield size={15} style={{ color: "#c7f284", flexShrink: 0 }} />;
  if (category === "gifts") return <Gift size={15} style={{ color: "#38bdf8", flexShrink: 0 }} />;
  if (category === "trades") return <ArrowLeftRight size={15} style={{ color: "#34d399", flexShrink: 0 }} />;
  return <PackageOpen size={15} style={{ color: "var(--primary)", flexShrink: 0 }} />;
}

export function LiveFeedView({
  items,
  feedPagination,
  feedWalrusNetwork = "mainnet",
  onFeedWalrusNetworkChange,
  onFeedPageChange,
  activityEvents = [],
  activityPagination,
  loading = false,
  activeCategory = "all",
  onCategoryChange,
  onActivityPageChange,
  onActivityPageSizeChange,
  onRefreshActivity,
  onOpenProof,
  onSelectCard,
  onInspectDuel,
}: LiveFeedViewProps) {
  const { networkConfig } = useNetwork();
  const showUnified = activityEvents.length > 0 || activeCategory !== "all";
  const showSkeleton = loading && activityEvents.length === 0 && (activeCategory !== "all" || items.length === 0);

  return (
    <div className="ax-social-shell" data-testid="activity-feed-view">
      <div className="panel ax-toolbar-card">
        <div className="ax-toolbar-head">
          <div style={{ minWidth: 0 }}>
            <h2 className="ax-title" style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Activity size={18} style={{ color: "var(--primary)", flexShrink: 0 }} />
              <span>Unified Activity Feed</span>
            </h2>
            <p className="ax-subtitle" style={{ margin: "4px 0 0" }}>
              Live on-chain Arc settlements + Walrus verification trail across Packs, Grail Vault, Battles, Gift Packs, and P2P Swaps.
            </p>
          </div>

          <div className="ax-social-tabs">
            {CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                data-testid={`activity-filter-${cat.id}`}
                className={`btn btn-sm ${activeCategory === cat.id ? "btn-primary" : ""}`}
                onClick={() => {
                  soundEngine.playClick();
                  onCategoryChange?.(cat.id);
                }}
              >
                {cat.label}
              </button>
            ))}
            {onRefreshActivity && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  soundEngine.playClick();
                  onRefreshActivity();
                }}
                aria-label="Refresh activity feed"
              >
                <RefreshCw size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      {showSkeleton ? (
        <ActivityFeedSkeleton />
      ) : showUnified ? (
        <div className="ax-activity-list" data-testid="unified-activity-list">
          {activityEvents.length === 0 ? (
            <div className="panel" style={{ padding: 28, textAlign: "center", color: "var(--t3)" }}>
              No activity events found for this category yet.
            </div>
          ) : (
            activityEvents.map((ev) => (
              <div key={ev.activityId} className="ax-activity-row" data-testid={`activity-row-${ev.category}`}>
                <div className="ax-activity-main">
                  <CategoryIcon category={ev.category} />
                  <div className="ax-activity-text">
                    <div className="ax-activity-summary" title={`${humanizeActivityText(ev.title)} — ${humanizeActivityText(ev.subtitle)}`}>
                      {humanizeActivityText(ev.title)} · <span style={{ fontWeight: 400, color: "var(--t2)" }}>{humanizeActivityText(ev.subtitle)}</span>
                    </div>
                    <div className="ax-social-meta-row">
                      <span className="mono" style={{ color: "var(--t3)" }}>
                        {formatActivityKind(ev.kind)}
                      </span>
                      <span className="mono">{shortAddr(ev.actorWallet)}</span>
                      {ev.counterpartyWallet && (
                        <span className="mono">→ {shortAddr(ev.counterpartyWallet)}</span>
                      )}
                      <span>{new Date(ev.createdAt).toLocaleString()}</span>
                    </div>
                  </div>
                </div>

                <div className="ax-activity-right">
                  {typeof ev.amountUsdc === "number" && ev.amountUsdc > 0 && (
                    <span className="mono" style={{ fontSize: 12, fontWeight: 700, color: "var(--gold)" }}>
                      ${ev.amountUsdc.toFixed(2)} USDC
                    </span>
                  )}

                  {ev.kind === "DUEL_SETTLED" && onInspectDuel && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onInspectDuel(ev.referenceId)}
                    >
                      <Shield size={12} />
                      <span>Watch Replay</span>
                    </button>
                  )}

                  {ev.primaryCardInstanceId && onSelectCard && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => onSelectCard(ev.primaryCardInstanceId!)}
                    >
                      <Layers size={12} />
                      <span>Inspect Card</span>
                    </button>
                  )}

                  {ev.walrusBlobId && (
                    <a
                      href={`${networkConfig.walrus.aggregatorUrl}/v1/blobs/${encodeURIComponent(ev.walrusBlobId)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm"
                      style={{ textDecoration: "none" }}
                    >
                      <span>Walrus</span>
                      <ExternalLink size={12} />
                    </a>
                  )}
                </div>
              </div>
            ))
          )}

          {activityPagination && onActivityPageChange ? (
            <PaginationBar
              page={activityPagination.page}
              pageSize={activityPagination.pageSize}
              total={activityPagination.total}
              totalPages={activityPagination.totalPages}
              hasNext={activityPagination.hasNext}
              hasPrev={activityPagination.hasPrev}
              loading={loading}
              itemLabel="events"
              pageSizeOptions={[20, 50]}
              testIdPrefix="activity-pagination"
              onPageChange={onActivityPageChange}
              onPageSizeChange={onActivityPageSizeChange}
            />
          ) : null}
        </div>
      ) : (
        <div className="panel" style={{ padding: 20, display: "grid", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <h3 style={{ margin: 0, fontSize: 15, fontWeight: 700 }}>Global Pulls &amp; Instant Buybacks</h3>
            {onFeedWalrusNetworkChange && (
              <div style={{ display: "inline-flex", gap: 6 }}>
                <button
                  type="button"
                  className={`btn btn-sm ${feedWalrusNetwork === "mainnet" ? "btn-primary" : ""}`}
                  onClick={() => onFeedWalrusNetworkChange("mainnet")}
                >
                  Walrus Mainnet
                </button>
                <button
                  type="button"
                  className={`btn btn-sm ${feedWalrusNetwork === "testnet" ? "btn-primary" : ""}`}
                  onClick={() => onFeedWalrusNetworkChange("testnet")}
                >
                  Walrus Testnet
                </button>
              </div>
            )}
          </div>
          <div style={{ overflowX: "auto" }}>
            <table className="odds-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Machine / Slot</th>
                  <th>Card</th>
                  <th>FMV</th>
                  <th>Owner</th>
                  <th>Status</th>
                  <th>Arc / Walrus</th>
                </tr>
              </thead>
              <tbody>
                {items.map((p) => (
                  <tr key={p.pullId}>
                    <td style={{ fontSize: 11, color: "var(--t3)" }}>
                      {new Date(p.createdAt).toLocaleTimeString()}
                    </td>
                    <td>
                      <strong style={{ textTransform: "uppercase" }}>{p.machineId}</strong>
                      <div style={{ fontSize: 10, color: "var(--t3)" }}>Slot #{p.slotIndex + 1}</div>
                    </td>
                    <td>
                      <strong>{p.card.name}</strong>
                      <div style={{ fontSize: 11, color: "var(--t3)" }}>
                        {p.card.rarity.toUpperCase()} · {p.card.grade}
                      </div>
                    </td>
                    <td className="mono" style={{ fontWeight: 700 }}>${p.card.fmvUsdc.toFixed(2)}</td>
                    <td className="mono">{shortAddr(p.ownerWallet)}</td>
                    <td>
                      <span
                        className="mono"
                        style={{
                          color: p.status === "OWNED" ? "var(--primary)" : "var(--gold)",
                          fontWeight: 700,
                        }}
                      >
                        {p.status}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        <a
                          className="tx-link"
                          href={p.arcPayment.explorerUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          Arc
                        </a>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ padding: "3px 8px", fontSize: 10 }}
                          onClick={() => onOpenProof(p.pullId)}
                        >
                          Proof
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
                {items.length === 0 && (
                  <tr>
                    <td colSpan={7} style={{ textAlign: "center", padding: 28, color: "var(--t3)" }}>
                      No activity recorded yet. Rip a pack to see live verification telemetry.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          {feedPagination && onFeedPageChange ? (
            <PaginationBar
              variant="compact"
              page={feedPagination.page}
              pageSize={feedPagination.pageSize}
              total={feedPagination.total}
              totalPages={feedPagination.totalPages}
              hasNext={feedPagination.hasNext}
              hasPrev={feedPagination.hasPrev}
              loading={loading}
              itemLabel="pulls"
              testIdPrefix="activity-feed-fallback-pagination"
              onPageChange={onFeedPageChange}
            />
          ) : null}
        </div>
      )}
    </div>
  );
}
