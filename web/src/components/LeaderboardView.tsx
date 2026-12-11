import { useCallback, useEffect, useState } from "react";
import { Award, Bot, Crown, RefreshCw, Shield, Sparkles, Swords, Trophy } from "lucide-react";
import { useNetwork } from "../context/NetworkContext";
import { api, type LeaderboardResponse, type LeaderboardSortBy } from "../services/api";
import { shortAddr } from "../services/wallet";
import { TIER_META } from "../utils/deckDuelHelpers";
import { cn } from "../utils/cn";
import { PaginationBar } from "./PaginationBar";
import { LeaderboardRowsSkeleton } from "./SkeletonScreens";
import { friendlyError } from "../utils/errors";

interface LeaderboardViewProps {
  viewerWallet?: string;
  refreshKey?: number;
}

const SORT_TABS: Array<{ id: LeaderboardSortBy; label: string }> = [
  { id: "score", label: "Score v1" },
  { id: "xp", label: "Collector XP" },
  { id: "battles", label: "Battle wins" },
  { id: "duels", label: "Deck Duel" },
  { id: "fmv", label: "Portfolio FMV" },
];

export function LeaderboardView({ viewerWallet, refreshKey = 0 }: LeaderboardViewProps) {
  const { activeNetwork } = useNetwork();
  const [sortBy, setSortBy] = useState<LeaderboardSortBy>("score");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setPage(1);
  }, [activeNetwork]);

  const hasValidWallet = Boolean(viewerWallet && /^0x[0-9a-fA-F]{40}$/.test(viewerWallet.trim()));

  const loadLeaderboard = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await api.getLeaderboard({
        sortBy,
        page,
        pageSize,
        wallet: hasValidWallet ? viewerWallet?.trim() : undefined,
      });
      setData(res);
    } catch (err) {
      setError(friendlyError(err, "Failed to load Collector Leaderboard."));
    } finally {
      setLoading(false);
    }
  }, [activeNetwork, sortBy, page, pageSize, hasValidWallet, viewerWallet]);

  useEffect(() => {
    void loadLeaderboard();
  }, [loadLeaderboard, refreshKey]);

  const cleanViewerLower = viewerWallet?.trim().toLowerCase() || "";
  const viewer = data?.viewerEntry;

  return (
    <section className="ax-page" data-testid="leaderboard-view">
      <header className="ax-head">
        <div className="ax-head-text">
          <span className="ax-eyebrow">
            <Trophy size={12} />
            <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>P1 Global Rankings · Live Neon Ledger</span>
          </span>
          <h1 className="ax-title">Collector Leaderboard</h1>
          <p className="ax-sub">
            Ranked from authoritative <code>OWNED</code> slabs in Neon (bought-back cards excluded), deterministic
            Collection Score v1, progression XP, Pack Battle wins, and 3-Slab Deck Duel Rating.
          </p>
        </div>
        <div className="ax-kpis">
          <div className="ax-kpi">
            <span>Collectors</span>
            <strong>{data?.totalCollectors ?? 0}</strong>
          </div>
          {viewer && (
            <div className="ax-kpi is-accent">
              <span>Your rank</span>
              <strong>#{viewer.rank}</strong>
            </div>
          )}
          <button
            type="button"
            className="btn btn-sm ax-btn is-compact"
            disabled={loading}
            onClick={() => void loadLeaderboard()}
          >
            <RefreshCw size={13} />
            <span>{loading ? "Syncing…" : "Refresh"}</span>
          </button>
        </div>
      </header>

      {viewer && (
        <div className="ax-panel ax-standing" data-testid="leaderboard-viewer-standing">
          <div className="ax-standing-who">
            <div className="ax-rank-badge">#{viewer.rank}</div>
            <div>
              <div className="ax-chips-row">
                <strong className="ax-meta" style={{ color: "var(--t1)", fontSize: 13 }}>
                  {shortAddr(viewer.wallet)}
                </strong>
                {viewer.equippedBadgeName && <span className="ax-chip is-gold">{viewer.equippedBadgeName}</span>}
              </div>
              <div className="ax-meta">
                Lv {viewer.level} · {viewer.totalXp} XP · {viewer.ownedUnique} unique / {viewer.ownedSlabs} slabs
              </div>
            </div>
          </div>

          <div className="ax-standing-stats">
            <div>
              <small>Score v1</small>
              <strong style={{ color: "var(--primary)" }}>{viewer.collectionScoreV1}</strong>
            </div>
            <div>
              <small>Battles W/P</small>
              <strong>
                {viewer.battlesWon}/{viewer.battlesPlayed}
              </strong>
            </div>
            <div>
              <small>Duel Rating</small>
              <strong style={{ color: TIER_META[viewer.duelTier].color }}>
                {viewer.duelRating}
              </strong>
            </div>
            <div>
              <small>Portfolio</small>
              <strong>${viewer.totalPortfolioFmvUsdc.toFixed(2)}</strong>
            </div>
          </div>
        </div>
      )}

      <div className="ax-toolbar">
        <div className="ax-seg" role="tablist" aria-label="Leaderboard sort order">
          {SORT_TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={sortBy === t.id}
              data-testid={`leaderboard-sort-${t.id}`}
              className={cn("ax-seg-btn", sortBy === t.id && "is-active")}
              onClick={() => {
                setSortBy(t.id);
                setPage(1);
              }}
            >
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {error && <div className="ax-error">{error}</div>}

      <div className="ax-table-wrap">
        <table className="ax-table" data-testid="leaderboard-table">
          <thead>
            <tr>
              <th>RANK</th>
              <th>COLLECTOR</th>
              <th>LEVEL / XP</th>
              <th>SCORE V1</th>
              <th className="col-slabs">SLABS</th>
              <th>BATTLES W/P</th>
              <th>DECK DUEL</th>
              <th className="is-right">OWNED FMV</th>
            </tr>
          </thead>
          <tbody>
            {loading && (!data || data.entries.length === 0) && <LeaderboardRowsSkeleton />}
            {data?.entries.map((entry) => {
              const isViewer = Boolean(cleanViewerLower && entry.wallet.toLowerCase() === cleanViewerLower);
              return (
                <tr
                  key={entry.wallet}
                  data-testid={`leaderboard-row-${entry.rank}`}
                  className={cn(isViewer && "is-you")}
                >
                  <td className="cell-rank" data-label="Rank">
                    <span className={cn("ax-cell-rank", entry.rank <= 3 && "is-top")}>
                      {entry.rank === 1 && <Crown size={14} />}
                      {entry.rank === 2 && <Award size={14} />}
                      {entry.rank === 3 && <Sparkles size={14} />}#{entry.rank}
                    </span>
                  </td>
                  <td className="cell-collector" data-label="Collector">
                    <div className="ax-cell-collector">
                      <strong style={{ fontSize: 12.5 }}>{shortAddr(entry.wallet)}</strong>
                      {entry.isHouseBot && (
                        <span className="ax-chip is-bot">
                          <Bot size={10} /> HOUSE BOT
                        </span>
                      )}
                      {isViewer && <span className="ax-chip is-you">YOU</span>}
                      {entry.equippedBadgeName && <span className="ax-chip is-gold">{entry.equippedBadgeName}</span>}
                    </div>
                  </td>
                  <td data-label="Level / XP">
                    Lv.{entry.level} · {entry.totalXp} XP
                  </td>
                  <td data-label="Score v1">
                    <strong style={{ color: "var(--primary)" }}>{entry.collectionScoreV1}</strong>
                  </td>
                  <td className="col-slabs" data-label="Slabs">
                    {entry.ownedSlabs} ({entry.ownedUnique} uniq)
                  </td>
                  <td data-label="Battles W/P">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                      <Swords size={12} style={{ color: "var(--t3)", flex: "none" }} />
                      {entry.battlesWon}/{entry.battlesPlayed}
                    </span>
                  </td>
                  <td data-label="Deck Duel">
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                      <Shield size={12} style={{ color: TIER_META[entry.duelTier].color, flex: "none" }} />
                      <strong className="mono">{entry.duelRating}</strong>
                      <span className="mono" style={{ fontSize: 10.5, color: "var(--t3)" }}>
                        {entry.duelsPlayed > 0 ? `${entry.duelsWon}/${entry.duelsPlayed} W` : "Unranked"}
                      </span>
                    </span>
                  </td>
                  <td className="is-right" data-label="Owned FMV">
                    <strong>${entry.totalPortfolioFmvUsdc.toFixed(2)}</strong>
                  </td>
                </tr>
              );
            })}
            {!loading && (!data || data.entries.length === 0) && (
              <tr>
                <td colSpan={8} style={{ textAlign: "center", color: "var(--t3)" }}>
                  No collector rankings available yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {data?.pagination ? (
        <PaginationBar
          page={data.pagination.page}
          pageSize={data.pagination.pageSize}
          total={data.pagination.total}
          totalPages={data.pagination.totalPages}
          hasNext={data.pagination.hasNext}
          hasPrev={data.pagination.hasPrev}
          loading={loading}
          itemLabel="collectors"
          pageSizeOptions={[20, 50]}
          testIdPrefix="leaderboard-pagination"
          onPageChange={(next) => setPage(next)}
          onPageSizeChange={(nextSize) => {
            setPageSize(nextSize);
            setPage(1);
          }}
          extraAction={
            viewer && data.viewerPage && data.viewerPage !== page ? (
              <button
                type="button"
                className="btn btn-sm"
                data-testid="leaderboard-jump-my-rank"
                onClick={() => setPage(data.viewerPage!)}
              >
                Jump to My Rank (#{viewer.rank})
              </button>
            ) : undefined
          }
        />
      ) : null}
    </section>
  );
}
