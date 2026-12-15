import { useCallback, useEffect, useRef, useState } from "react";
import { Award, BookOpen, Coins, ExternalLink, FileCheck2, Flame, Grid, Share2, ShieldCheck, Trophy, Wallet } from "lucide-react";
import { useNetwork } from "../context/NetworkContext";
import {
  api,
  isCardBuybackEligible,
  type BinderResponse,
  type CollectionSetCounts,
  type CollectionStatusCounts,
  type MachineSummary,
  type PaginationMeta,
  type ProgressionResponse,
  type PullRecord,
} from "../services/api";
import { CardSlab } from "./CardArtwork";
import { CardDetailModal } from "./CardDetailModal";
import { PaginationBar } from "./PaginationBar";
import { ProgressionView } from "./ProgressionView";
import { SetBinderView } from "./SetBinderView";
import { ShowcaseSettingsCard } from "./ShowcaseSettingsCard";
import { CollectionGridSkeleton } from "./SkeletonScreens";
import { friendlyError } from "../utils/errors";

interface CollectionViewProps {
  walletAddress: string;
  items: PullRecord[];
  machines?: MachineSummary[];
  loading?: boolean;
  totalOwned: number;
  totalFmv: number;
  totalBuyback: number;
  refreshKey?: number;
  isPromoSession?: boolean;
  onBuyback: (pullId: string) => Promise<void>;
  onOpenProof: (pullId: string) => void;
  onPortfolioChanged?: () => void;
  onEnsureSession?: () => Promise<string | void>;
  onOpenConnect?: () => void;
  onOpenPublicShowcase?: (wallet: string) => void;
  activeSubTab?: "inventory" | "binder" | "missions";
  onSubTabChange?: (next: "inventory" | "binder" | "missions") => void;
  hideInternalTabs?: boolean;
}

export function CollectionView({
  walletAddress,
  items,
  machines = [],
  loading = false,
  totalOwned,
  totalFmv,
  totalBuyback,
  refreshKey = 0,
  isPromoSession = false,
  onBuyback,
  onOpenProof,
  onPortfolioChanged,
  onEnsureSession,
  onOpenConnect,
  onOpenPublicShowcase,
  activeSubTab,
  onSubTabChange,
  hideInternalTabs = false,
}: CollectionViewProps) {
  const [internalSubTab, setInternalSubTab] = useState<"inventory" | "binder" | "missions">("inventory");
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (next: "inventory" | "binder" | "missions") => {
    if (onSubTabChange) onSubTabChange(next);
    setInternalSubTab(next);
  };
  const [filter, setFilter] = useState<"ALL" | "OWNED" | "BOUGHT_BACK">("ALL");
  const [setFilterId, setSetFilterId] = useState<string>("all");
  const [rarityFilter, setRarityFilter] = useState<"all" | PullRecord["card"]["rarity"]>("all");
  const [sortBy, setSortBy] = useState<"newest" | "fmv-desc" | "fmv-asc">("newest");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(12);
  const [pagedItems, setPagedItems] = useState<PullRecord[] | null>(null);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [setCounts, setSetCounts] = useState<CollectionSetCounts | null>(null);
  const [statusCounts, setStatusCounts] = useState<CollectionStatusCounts | null>(null);
  const [summaryTotals, setSummaryTotals] = useState<{
    totalOwned: number;
    totalItems: number;
    totalFmv: number;
    totalBuyback: number;
  } | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const colReqIdRef = useRef(0);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [showcaseOpen, setShowcaseOpen] = useState(false);

  const [binder, setBinder] = useState<BinderResponse | null>(null);
  const [progression, setProgression] = useState<ProgressionResponse | null>(null);
  const [p0Loading, setP0Loading] = useState(false);
  const [detailCardId, setDetailCardId] = useState<string | null>(null);

  const hasValidWallet = /^0x[0-9a-fA-F]{40}$/.test(walletAddress);
  const { activeNetwork } = useNetwork();

  useEffect(() => {
    setPage(1);
    setPagedItems(null);
    setPagination(null);
    setSetCounts(null);
    setStatusCounts(null);
    setSummaryTotals(null);
  }, [activeNetwork, walletAddress]);

  const loadCollectionPage = useCallback(async () => {
    if (!hasValidWallet) {
      setPagedItems(null);
      setPagination(null);
      setSetCounts(null);
      setStatusCounts(null);
      setSummaryTotals(null);
      return;
    }
    const reqId = ++colReqIdRef.current;
    setPageLoading(true);
    try {
      const res = await api.getCollection(walletAddress, {
        page,
        pageSize,
        status: filter,
        set: setFilterId,
        rarity: rarityFilter,
        sortBy,
      });
      if (reqId !== colReqIdRef.current) return;
      if (res.pagination && res.pagination.totalPages > 0 && page > res.pagination.totalPages) {
        setPage(res.pagination.totalPages);
        return;
      }
      setPagedItems(res.items || []);
      setPagination(res.pagination ?? null);
      setSetCounts(res.setCounts ?? null);
      setStatusCounts(res.statusCounts ?? null);
      setSummaryTotals({
        totalOwned: res.totalOwned,
        totalItems: res.totalItems ?? res.pagination?.total ?? items.length,
        totalFmv: res.totalPortfolioFmvUsdc,
        totalBuyback: res.totalBuybackValueUsdc,
      });
    } catch {
      // Keep fallback prop view on transient failure
    } finally {
      if (reqId === colReqIdRef.current) {
        setPageLoading(false);
      }
    }
  }, [activeNetwork, filter, hasValidWallet, items.length, page, pageSize, rarityFilter, setFilterId, sortBy, walletAddress]);

  useEffect(() => {
    void loadCollectionPage();
  }, [loadCollectionPage, refreshKey, items.length, totalOwned]);

  const loadP0Data = useCallback(async () => {
    if (!hasValidWallet) {
      setBinder(null);
      setProgression(null);
      return;
    }
    setP0Loading(true);
    try {
      const [binderRes, progRes] = await Promise.all([
        api.getBinder(walletAddress),
        api.getProgression(walletAddress),
      ]);
      setBinder(binderRes);
      setProgression(progRes);
    } catch {
      // Leave fallback state if wallet not yet initialized
    } finally {
      setP0Loading(false);
    }
  }, [activeNetwork, hasValidWallet, walletAddress]);

  useEffect(() => {
    void loadP0Data();
  }, [loadP0Data, refreshKey, items.length, totalOwned]);

  const equippedFrameClass = progression?.equippedFrame?.cssClass || null;

  const dynamicSetTabs: Array<{ id: string; label: string }> = [
    { id: "all", label: "All Sets" },
    ...(machines.length > 0
      ? machines.map((m) => ({
          id: m.config.id,
          label: `${m.config.name.replace(/\s+pack$/i, "")} · ${m.config.theme}`,
        }))
      : [
          { id: "spark", label: "Spark · Cyber Relics" },
          { id: "nova", label: "Nova · Mecha Guardians" },
          { id: "sovereign", label: "Sovereign · Grails" },
        ]),
  ];
  for (const col of binder?.collections || []) {
    if (
      col.collectionId !== "grail_vault" &&
      !dynamicSetTabs.some((t) => t.id === col.collectionId)
    ) {
      dynamicSetTabs.push({ id: col.collectionId, label: col.name });
    }
  }
  if (!dynamicSetTabs.some((t) => t.id === "daily_capsule")) {
    dynamicSetTabs.push({ id: "daily_capsule", label: "Daily Capsule" });
  }
  const SET_TABS = dynamicSetTabs;
  const RARITY_TABS = ["all", "common", "uncommon", "rare", "epic", "mythic"] as const;

  const fallbackVisible = items
    .filter((i) => (filter === "ALL" ? true : i.status === filter))
    .filter((i) => (setFilterId === "all" ? true : i.machineId === setFilterId))
    .filter((i) => (rarityFilter === "all" ? true : i.card.rarity === rarityFilter))
    .sort((a, b) =>
      sortBy === "fmv-desc"
        ? b.card.fmvUsdc - a.card.fmvUsdc
        : sortBy === "fmv-asc"
          ? a.card.fmvUsdc - b.card.fmvUsdc
          : Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
  const visible = pagedItems ?? fallbackVisible;
  const displayOwnedCount = summaryTotals?.totalOwned ?? totalOwned;
  const displayAllCount = summaryTotals?.totalItems ?? statusCounts?.all ?? items.length;
  const displayFmv = summaryTotals?.totalFmv ?? totalFmv;
  const displayBuyback = summaryTotals?.totalBuyback ?? totalBuyback;
  const countBySet = (id: string) =>
    setCounts ? (setCounts[id] ?? 0) : items.filter((i) => id === "all" || i.machineId === id).length;

  const triggerBuyback = async (pullId: string) => {
    setBusyId(pullId);
    setErr("");
    try {
      await onBuyback(pullId);
      await Promise.all([loadCollectionPage(), loadP0Data()]);
    } catch (e) {
      setErr(friendlyError(e, "Buyback failed"));
    } finally {
      setBusyId(null);
    }
  };

  const handleClaimMission = async (missionId: string) => {
    if (!hasValidWallet) return;
    if (onEnsureSession) await onEnsureSession();
    const res = await api.claimMission(missionId, walletAddress);
    setProgression(res.progression);
    onPortfolioChanged?.();
  };

  const handleEquipCosmetic = async (cosmeticId: string) => {
    if (!hasValidWallet) return;
    if (onEnsureSession) await onEnsureSession();
    const res = await api.equipCosmetic(cosmeticId, walletAddress);
    setProgression(res);
  };

  if (!hasValidWallet) {
    return (
      <div className="panel" data-testid="collection-connect-empty" style={{ padding: "48px 24px", textAlign: "center" }}>
        <div
          style={{
            width: 52,
            height: 52,
            borderRadius: 16,
            margin: "0 auto 14px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "rgba(199, 242, 132, 0.12)",
            border: "1px solid rgba(199, 242, 132, 0.35)",
            color: "var(--primary)",
          }}
        >
          <Wallet size={24} />
        </div>
        <h2 style={{ margin: "0 0 6px", fontSize: 19, fontWeight: 800 }}>Connect Your Arc Wallet</h2>
        <p style={{ margin: "0 auto 18px", maxWidth: 420, fontSize: 13, color: "var(--t2)", lineHeight: 1.5 }}>
          Connect your wallet to inspect your unsealed slabs, Set Binder progress, Collector XP, and Instant Buyback liquidations.
        </p>
        <button
          type="button"
          className="btn btn-primary"
          data-testid="collection-connect-btn"
          onClick={() => onOpenConnect?.()}
        >
          <Wallet size={15} />
          <span>Connect Wallet</span>
        </button>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 18 }}>
      {/* Header Summary */}
      <div className="panel" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 14 }}>
        <div>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <h2 style={{ margin: 0, fontSize: 19, fontWeight: 800 }}>My Collector Vault</h2>
            {progression && (
              <>
                <span
                  className="mono"
                  style={{
                    fontSize: 10.5,
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "rgba(199, 242, 132, 0.14)",
                    border: "1px solid rgba(199, 242, 132, 0.35)",
                    color: "var(--primary)",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <Flame size={11} /> LVL {progression.xp.level} ({progression.xp.totalXp} XP)
                </span>
                {progression.equippedBadge && (
                  <span
                    className="mono"
                    style={{
                      fontSize: 10.5,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "rgba(56, 189, 248, 0.14)",
                      border: "1px solid rgba(56, 189, 248, 0.35)",
                      color: "#38bdf8",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 4,
                    }}
                  >
                    <Award size={11} /> {progression.equippedBadge.name}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="mono" style={{ fontSize: 12, color: "var(--t3)", marginTop: 4 }}>
            Wallet: {walletAddress}
          </div>
        </div>

        <div style={{ display: "flex", gap: 18, flexWrap: "wrap" }}>
          <div>
            <div style={{ fontSize: 11, color: "var(--t3)" }}>Held Slabs</div>
            <strong className="mono" style={{ fontSize: 17 }}>{displayOwnedCount}</strong>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--t3)" }}>Collection Score v1</div>
            <strong className="mono" style={{ fontSize: 17, color: "var(--primary)" }} data-testid="header-collection-score">
              {progression?.score.totalScore ?? binder?.score.totalScore ?? 0} pts
            </strong>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--t3)" }}>Portfolio FMV</div>
            <strong className="mono" style={{ fontSize: 17, color: "var(--accent-2)" }}>${displayFmv.toFixed(4)}</strong>
          </div>
          <div>
            <div style={{ fontSize: 11, color: "var(--t3)" }}>Instant Buyback Liquid</div>
            <strong className="mono" style={{ fontSize: 17, color: "var(--gold)" }}>${displayBuyback.toFixed(4)}</strong>
          </div>
          <div style={{ display: "flex", alignItems: "center" }}>
            <button
              type="button"
              className={`btn btn-sm ${showcaseOpen ? "btn-primary" : ""}`}
              data-testid="toggle-showcase-settings-btn"
              onClick={() => setShowcaseOpen((v) => !v)}
            >
              <Share2 size={13} />
              <span>Share Showcase</span>
            </button>
          </div>
        </div>
      </div>

      {showcaseOpen && (
        <ShowcaseSettingsCard
          walletAddress={walletAddress}
          ownedItems={items}
          isPromoSession={isPromoSession}
          onEnsureSession={onEnsureSession}
          onOpenPublicShowcase={onOpenPublicShowcase}
        />
      )}

      {/* P0 Sub-Navigation Tabs (hidden when hosted under 2-level Header) */}
      {!hideInternalTabs && (
        <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Collector Vault sections">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "inventory"}
            data-testid="collection-subtab-inventory"
            className={`nav-tab ${subTab === "inventory" ? "is-active" : ""}`}
            onClick={() => setSubTab("inventory")}
          >
            <Grid size={14} />
            <span>Inventory ({displayAllCount})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "binder"}
            data-testid="collection-subtab-binder"
            className={`nav-tab ${subTab === "binder" ? "is-active" : ""}`}
            onClick={() => setSubTab("binder")}
          >
            <BookOpen size={14} />
            <span>Set Binder</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "missions"}
            data-testid="collection-subtab-missions"
            className={`nav-tab ${subTab === "missions" ? "is-active" : ""}`}
            onClick={() => setSubTab("missions")}
          >
            <Trophy size={14} />
            <span>
              Missions &amp; Rewards
              {progression && progression.missions.some((m) => m.claimable)
                ? ` (${progression.missions.filter((m) => m.claimable).length} Ready)`
                : ""}
            </span>
          </button>
        </div>
      )}

      {subTab === "inventory" && (
        <>
          <div className="collection-filter-bar" data-testid="collection-filter-bar">
            {/* Set / collection nav */}
            <div className="flex items-center gap-1 overflow-x-auto pb-1" role="tablist" aria-label="Collection sets">
              {SET_TABS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="tab"
                  aria-selected={setFilterId === t.id}
                  data-testid={`collection-set-${t.id}`}
                  onClick={() => {
                    setSetFilterId(t.id);
                    setPage(1);
                  }}
                  className={`nav-tab whitespace-nowrap ${setFilterId === t.id ? "is-active" : ""}`}
                >
                  <span>{t.label}</span>
                  <span className="mono text-[10.5px] opacity-70">{countBySet(t.id)}</span>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Rarity chips */}
              <div className="flex flex-wrap items-center gap-1.5">
                {RARITY_TABS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    data-testid={`collection-rarity-${r}`}
                    onClick={() => {
                      setRarityFilter(r);
                      setPage(1);
                    }}
                    className={`btn btn-sm capitalize ${rarityFilter === r ? "btn-primary" : ""}`}
                  >
                    {r === "all" ? "All Rarities" : r}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {/* Status */}
                {(["ALL", "OWNED", "BOUGHT_BACK"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    data-testid={`collection-status-${tab.toLowerCase()}`}
                    className={`btn btn-sm ${filter === tab ? "btn-primary" : ""}`}
                    onClick={() => {
                      setFilter(tab);
                      setPage(1);
                    }}
                  >
                    {tab === "ALL"
                      ? `All (${displayAllCount})`
                      : tab === "OWNED"
                        ? `Held (${displayOwnedCount})`
                        : `Sold Back${statusCounts ? ` (${statusCounts.boughtBack})` : ""}`}
                  </button>
                ))}
                {/* Sort */}
                <select
                  value={sortBy}
                  onChange={(e) => {
                    setSortBy(e.target.value as typeof sortBy);
                    setPage(1);
                  }}
                  data-testid="collection-sort"
                  aria-label="Sort collection"
                  className="btn btn-sm"
                  style={{ appearance: "auto" }}
                >
                  <option value="newest">Newest</option>
                  <option value="fmv-desc">FMV: High to Low</option>
                  <option value="fmv-asc">FMV: Low to High</option>
                </select>
              </div>
            </div>
          </div>

          {err ? <div style={{ color: "#fda4af", fontSize: 13 }}>{err}</div> : null}

          {pagedItems === null && (loading || pageLoading) ? (
            <CollectionGridSkeleton />
          ) : visible.length === 0 ? (
            <div className="panel" style={{ textAlign: "center", color: "var(--t2)", padding: 40 }}>
              No slabs match your current filters. Open a Spark, Nova, or Sovereign pack or clear filters to inspect your vault.
            </div>
          ) : (
            <div
              className="collection-grid"
              style={pageLoading ? { opacity: 0.65, transition: "opacity 150ms ease" } : undefined}
            >
              {visible.map((pull) => (
                <div
                  key={pull.pullId}
                  data-testid={`inventory-card-${pull.pullId}`}
                  className="panel"
                  style={{ padding: 12, display: "flex", flexDirection: "column", gap: 10, overflow: "hidden" }}
                >
                  <div
                    className="max-w-[200px] w-full mx-auto"
                    style={{ cursor: "pointer" }}
                    onClick={() => setDetailCardId(pull.pullId)}
                    title="Inspect Card Provenance & Timeline"
                  >
                    <CardSlab
                      card={pull.card}
                      slotIndex={pull.slotIndex}
                      compact
                      interactive={pull.status === "OWNED"}
                      cosmeticFrame={pull.status === "OWNED" ? equippedFrameClass : null}
                      silhouette={pull.status !== "OWNED"}
                    />
                  </div>
                  <div className="mono card-meta-row" style={{ fontSize: 11.5 }}>
                    <span
                      className="shrink-0"
                      style={{
                        color:
                          pull.status === "OWNED"
                            ? "#34d399"
                            : pull.status === "BUYBACK_PENDING" || pull.status === "WITHDRAW_PENDING"
                              ? "#fbbf24"
                              : pull.status === "TRADE_PENDING"
                                ? "#38bdf8"
                                : "var(--t3)",
                      }}
                    >
                      {pull.status === "OWNED"
                        ? "HELD"
                        : pull.status === "BUYBACK_PENDING"
                          ? "PAYOUT PENDING"
                          : pull.status === "TRADE_PENDING"
                            ? "IN TRADE"
                            : pull.status === "WITHDRAW_PENDING"
                              ? "WITHDRAWING"
                              : pull.status === "WITHDRAWN"
                                ? "WITHDRAWN"
                                : "SOLD"}
                    </span>
                    <span className="truncate" style={{ color: "var(--t2)" }}>
                      {isCardBuybackEligible(pull)
                        ? `Buyback $${pull.buybackValueUsdc.toFixed(4)}`
                        : "Collectible"}
                    </span>
                  </div>

                  <div className="card-action-row">
                    {pull.status === "OWNED" ? (
                      isCardBuybackEligible(pull) ? (
                        <button
                          type="button"
                          className="btn btn-gold btn-sm"
                          style={{ flex: 1 }}
                          title={`Instant Buyback for $${pull.buybackValueUsdc.toFixed(4)} USDC`}
                          disabled={busyId === pull.pullId}
                          onClick={() => triggerBuyback(pull.pullId)}
                        >
                          <Coins size={13} />
                          <span>{busyId === pull.pullId ? "Paying..." : "Sell"}</span>
                        </button>
                      ) : (
                        <span
                          className="mono"
                          title={
                            pull.fundingSource === "FREE_DAILY" || pull.machineId === "daily_capsule"
                              ? "Daily Capsule collectible — Excluded from USDC buyback"
                              : "Sponsored testnet slab — Collectible only (no USDC buyback)"
                          }
                          style={{
                            flex: 1,
                            height: 32,
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            fontSize: 10.5,
                            padding: "0 8px",
                            borderRadius: 999,
                            border: "1px solid var(--bdr)",
                            color: "var(--t3)",
                            minWidth: 0,
                            overflow: "hidden",
                            textOverflow: "ellipsis",
                            whiteSpace: "nowrap",
                          }}
                        >
                          Collectible Only
                        </span>
                      )
                    ) : pull.arcBuyback ? (
                      <a
                        href={pull.arcBuyback.explorerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="btn btn-sm"
                        style={{ flex: 1, textDecoration: "none" }}
                        title="View Arc Buyback Payout Transaction"
                      >
                        <ExternalLink size={12} />
                        <span>Arc Tx</span>
                      </a>
                    ) : null}

                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => setDetailCardId(pull.pullId)}
                      title="Card Detail, Provenance & Walrus Verify"
                      aria-label="Card Detail"
                    >
                      <ShieldCheck size={14} style={{ color: "var(--accent-2)" }} />
                    </button>

                    <button
                      type="button"
                      className="btn btn-sm btn-icon"
                      onClick={() => onOpenProof(pull.pullId)}
                      title="Open Quick Proof Modal"
                      aria-label="Open Proof"
                    >
                      <FileCheck2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}

          {pagination ? (
            <PaginationBar
              page={pagination.page}
              pageSize={pagination.pageSize}
              total={pagination.total}
              totalPages={pagination.totalPages}
              hasNext={pagination.hasNext}
              hasPrev={pagination.hasPrev}
              loading={pageLoading}
              itemLabel="slabs"
              pageSizeOptions={[12, 24, 48]}
              testIdPrefix="collection-pagination"
              onPageChange={(next) => setPage(next)}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          ) : null}
        </>
      )}

      {subTab === "binder" && (
        <SetBinderView
          binder={binder}
          loading={p0Loading}
          equippedFrameClass={equippedFrameClass}
          onSelectCardInstance={(id) => setDetailCardId(id)}
        />
      )}

      {subTab === "missions" && (
        <ProgressionView
          progression={progression}
          loading={p0Loading}
          onClaimMission={handleClaimMission}
          onEquipCosmetic={handleEquipCosmetic}
        />
      )}

      {detailCardId && (
        <CardDetailModal
          cardInstanceId={detailCardId}
          viewerWallet={hasValidWallet ? walletAddress : undefined}
          equippedFrameClass={equippedFrameClass}
          onClose={() => setDetailCardId(null)}
          onBuyback={triggerBuyback}
          onUpdated={() => {
            void loadCollectionPage();
            void loadP0Data();
            onPortfolioChanged?.();
          }}
        />
      )}
    </div>
  );
}
