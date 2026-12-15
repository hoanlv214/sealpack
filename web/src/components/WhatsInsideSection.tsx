import { useMemo, useState } from "react";
import { ArrowRight, CheckCircle2, ExternalLink, ShieldCheck } from "lucide-react";
import type { MachineSummary, PaginationMeta, PullRecord, VaultState } from "../services/api";
import { shortAddr } from "../services/wallet";
import { CatalogSlabTile, CardSlab } from "./CardArtwork";
import { PaginationBar } from "./PaginationBar";
import { cn } from "../utils/cn";

interface WhatsInsideSectionProps {
  machine: MachineSummary;
  machines: MachineSummary[];
  feed: PullRecord[];
  feedPagination?: PaginationMeta | null;
  feedLoading?: boolean;
  feedWalrusNetwork?: "mainnet" | "testnet";
  onFeedWalrusNetworkChange?: (net: "mainnet" | "testnet") => void;
  onFeedPageChange?: (page: number) => void;
  vault: VaultState | null;
  onSelectMachine: (id: MachineSummary["config"]["id"]) => void;
  onOpenProof: (pullId: string) => void;
  onOpenVaultTab: () => void;
}

export function WhatsInsideSection({
  machine,
  machines,
  feed,
  feedPagination,
  feedLoading = false,
  feedWalrusNetwork = "mainnet",
  onFeedWalrusNetworkChange,
  onFeedPageChange,
  vault,
  onSelectMachine,
  onOpenProof,
  onOpenVaultTab,
}: WhatsInsideSectionProps) {
  const [innerTab, setInnerTab] = useState<"inside" | "pulls">("inside");

  const sortedCards = useMemo(() => {
    const chaseMap = new Map(machine.stats.chaseCards.map((c) => [c.card.id, c.remainingCopies]));
    return [...machine.config.cards]
      .sort((a, b) => b.fmvUsdc - a.fmvUsdc)
      .map((card) => ({
        card,
        remainingCopies: machine.stats.blindStats ? undefined : chaseMap.get(card.id),
      }));
  }, [machine]);

  // Featured Grail card spotlight (highest-FMV mythic/top slab across active machines, preferring Sovereign on tie)
  const featuredSpotlight = useMemo(() => {
    let bestMachine = machines.find((m) => m.config.id === "sovereign") || machine;
    let bestCard = [...bestMachine.config.cards].sort((a, b) => b.fmvUsdc - a.fmvUsdc)[0];
    for (const m of machines) {
      const top = [...m.config.cards].sort((a, b) => b.fmvUsdc - a.fmvUsdc)[0];
      if (top && (!bestCard || top.fmvUsdc > bestCard.fmvUsdc)) {
        bestCard = top;
        bestMachine = m;
      }
    }
    return { machine: bestMachine, card: bestCard };
  }, [machine, machines]);
  const featuredGrail = featuredSpotlight.card;
  const featuredMachine = featuredSpotlight.machine;

  return (
    <section className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_360px] gap-6 items-start mt-4">
      {/* Left: What's Inside? / Latest Pulls Showcase Grid */}
      <div className="min-w-0">
        <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setInnerTab("inside")}
              className={cn(
                "rounded-full px-4 py-2 text-[13px] font-semibold transition-colors cursor-pointer",
                innerTab === "inside"
                  ? "bg-[#C7F284]/10 text-[#C7F284]"
                  : "text-slate-400 hover:text-white hover:bg-white/[0.04]",
              )}
            >
              What&apos;s Inside?
            </button>
            <button
              type="button"
              onClick={() => setInnerTab("pulls")}
              className={cn(
                "rounded-full px-4 py-2 text-[13px] font-semibold transition-colors cursor-pointer",
                innerTab === "pulls"
                  ? "bg-[#C7F284]/10 text-[#C7F284]"
                  : "text-slate-400 hover:text-white hover:bg-white/[0.04]",
              )}
            >
              Latest Pulls ({feedPagination?.total ?? feed.length})
            </button>
          </div>

          <span className="inline-flex items-center gap-1.5 text-[12px] text-slate-400">
            <CheckCircle2 size={14} className="text-emerald-400" />
            <span>Guaranteed Authenticity · Walrus Sealed</span>
          </span>
        </div>

        {innerTab === "inside" ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
            {sortedCards.map(({ card, remainingCopies }) => (
              <CatalogSlabTile
                key={card.id}
                card={card}
                packPriceUsdc={machine.config.packPriceUsdc}
                remainingCopies={remainingCopies}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-white/[0.07] bg-[#11171D] overflow-hidden">
            {onFeedWalrusNetworkChange ? (
              <div className="flex items-center justify-between gap-2 flex-wrap px-4 py-2.5 border-b border-white/[0.06] bg-[#0B1015]">
                <span className="text-[11px] font-medium text-slate-400">
                  Walrus Proof Archive
                </span>
                <div className="inline-flex items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="feed-walrus-mainnet"
                    onClick={() => onFeedWalrusNetworkChange("mainnet")}
                    className={cn(
                      "rounded-full px-3 py-1 text-[11px] font-semibold border transition-colors cursor-pointer",
                      feedWalrusNetwork === "mainnet"
                        ? "bg-[#C7F284]/15 text-[#C7F284] border-[#C7F284]/40"
                        : "bg-transparent text-slate-400 border-white/10 hover:text-white",
                    )}
                  >
                    Walrus Mainnet
                  </button>
                  <button
                    type="button"
                    data-testid="feed-walrus-testnet"
                    onClick={() => onFeedWalrusNetworkChange("testnet")}
                    className={cn(
                      "rounded-full px-3 py-1 text-[11px] font-semibold border transition-colors cursor-pointer",
                      feedWalrusNetwork === "testnet"
                        ? "bg-amber-400/15 text-amber-300 border-amber-400/40"
                        : "bg-transparent text-slate-400 border-white/10 hover:text-white",
                    )}
                  >
                    Walrus Testnet
                  </button>
                </div>
              </div>
            ) : null}
            {feed.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-slate-400">
                {feedWalrusNetwork === "mainnet"
                  ? "No Walrus Mainnet pulls yet. Be the first to unseal a slab!"
                  : "No Walrus Testnet pulls yet."}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="odds-table">
                  <thead>
                    <tr className="bg-[#0B1015]">
                      <th className="pl-4">Collector</th>
                      <th>Slab</th>
                      <th>FMV</th>
                      <th>Arc Tx</th>
                      <th className="pr-4 text-right">Proof</th>
                    </tr>
                  </thead>
                  <tbody>
                    {feed.map((p) => (
                      <tr key={p.pullId}>
                        <td className="pl-4 mono text-slate-300">{shortAddr(p.ownerWallet)}</td>
                        <td>
                          <div className="font-semibold text-white">{p.card.name}</div>
                          <div className="mono text-[10.5px] text-slate-400">
                            {p.card.rarity.toUpperCase()}
                            {p.slotIndex >= 0 ? ` · Slot #${p.slotIndex + 1}` : " · Active Batch"}
                          </div>
                        </td>
                        <td className="mono font-bold text-[#C7F284]">
                          ${p.card.fmvUsdc.toFixed(2)}
                        </td>
                        <td className="mono">
                          <a
                            href={p.arcPayment.explorerUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="tx-link inline-flex items-center gap-1"
                          >
                            #{p.arcPayment.blockNumber} <ExternalLink size={10} />
                          </a>
                        </td>
                        <td className="pr-4 text-right">
                          <button
                            type="button"
                            className="btn btn-sm py-1 px-2.5 text-[11px]"
                            onClick={() => onOpenProof(p.pullId)}
                          >
                            <ShieldCheck size={12} className="text-emerald-400" />
                            <span>Proof</span>
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {feedPagination && onFeedPageChange ? (
              <div className="p-2.5 border-t border-white/[0.06]">
                <PaginationBar
                  variant="compact"
                  page={feedPagination.page}
                  pageSize={feedPagination.pageSize}
                  total={feedPagination.total}
                  totalPages={feedPagination.totalPages}
                  hasNext={feedPagination.hasNext}
                  hasPrev={feedPagination.hasPrev}
                  loading={feedLoading}
                  itemLabel="pulls"
                  testIdPrefix="home-feed-pagination"
                  onPageChange={onFeedPageChange}
                />
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Right: Conic-Trail Featured Grail Card Spotlight (mirrors Jupiter's right Watch spotlight) */}
      <div
        className="grail-trail-card p-6 flex flex-col items-center text-center"
        style={{ "--grail-color": "#C7F284" } as React.CSSProperties}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-44 opacity-30 rounded-t-[18px]"
          style={{
            background: "radial-gradient(circle at 50% 25%, rgba(199,242,132,0.4), transparent 75%)",
          }}
        />

        {featuredGrail && (
          <div className="relative z-10 w-[200px] mb-4">
            <CardSlab card={featuredGrail} compact interactive />
          </div>
        )}

        <div className="relative z-10">
          <div className="mono text-[26px] font-bold tracking-tight text-white">
            ${(vault?.maskedPrize?.estimatedFmvUsdc ?? featuredGrail?.fmvUsdc ?? 5.0).toFixed(2)} USDC
          </div>
          <div className="text-[13.5px] font-semibold text-slate-200 mt-1">
            {featuredGrail?.name || "Mythic Sovereign Grail"}
          </div>
          <div className="text-[12px] text-slate-400 mt-1">
            Pre-sealed 1/1 chase · {vault ? `${vault.progressPct.toFixed(0)}% vault funded` : "Walrus Morse"}
          </div>

          <div className="mt-4 flex flex-col gap-2 w-full">
            <button
              type="button"
              onClick={() => {
                onSelectMachine(featuredMachine.config.id);
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className="btn w-full justify-center bg-[#0B1015] border-white/15 hover:border-[#C7F284]/50 text-[12.5px]"
            >
              <span>Go to {featuredMachine.config.name}</span>
              <ArrowRight size={14} />
            </button>
            <button
              type="button"
              onClick={onOpenVaultTab}
              className="text-[11.5px] font-medium text-[#C7F284] hover:underline bg-transparent border-0 cursor-pointer py-1"
            >
              Or fund Crowd-Funded Grail Vault →
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
