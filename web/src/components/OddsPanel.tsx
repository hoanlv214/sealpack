import { useState } from "react";
import { BarChart3, ShieldCheck, X } from "lucide-react";
import { api, type MachineSummary } from "../services/api";
import { CardSlab } from "./CardArtwork";
import { cn } from "../utils/cn";

export function OddsPanel({
  machine,
  embedded = false,
}: {
  machine: MachineSummary;
  embedded?: boolean;
}) {
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifestData, setManifestData] = useState<{
    poolId: string;
    merkleRoot: string;
    walrusSeal?: MachineSummary["walrusSeal"];
    slots: Array<{ slotIndex: number; opened: boolean; commitment: string }>;
  } | null>(null);

  const openManifest = async () => {
    setManifestOpen(true);
    try {
      const res = await api.getManifest(machine.config.id);
      setManifestData(res.manifest);
    } catch {
      setManifestData(null);
    }
  };

  return (
    <div className={cn(!embedded && "panel")}>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <BarChart3 size={15} className="text-[#C7F284]" />
          <span className="text-[13px] font-semibold text-slate-100">
            {machine.stats.blindStats ? "Pool Odds" : "Live Pool Odds"} ({machine.stats.remainingCount}/{machine.stats.totalSlots})
          </span>
        </div>

        <button type="button" className="btn btn-sm py-1 px-2.5 text-[11px]" onClick={openManifest}>
          <ShieldCheck size={13} className="text-emerald-400" />
          <span>100 Commitments</span>
        </button>
      </div>

      {/* Stacked Live Probability Bar */}
      <div className="odds-bar-track" aria-label="Live rarity distribution bar">
        {machine.stats.odds.map((row) => (
          <div
            key={row.rarity}
            title={`${row.label}: ${row.liveProbabilityPct}% live (${row.remainingSlots} left)`}
            style={{
              width: `${row.liveProbabilityPct}%`,
              background: row.color,
              transition: "width 0.3s ease",
            }}
          />
        ))}
      </div>

      {/* EV Summary Strip */}
      <div className="grid grid-cols-3 gap-2 mb-3">
        <div className="rounded-xl border border-white/[0.06] bg-[#0B1015] p-2.5">
          <div className="text-[10px] text-slate-400">Base EV</div>
          <strong className="mono text-[12.5px] text-white">${machine.stats.baseEvUsdc.toFixed(4)}</strong>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-[#0B1015] p-2.5">
          <div className="text-[10px] text-slate-400">
            {machine.stats.blindStats ? "Pool EV" : "Live EV"}
          </div>
          <strong className="mono text-[12.5px] text-[#C7F284]">${machine.stats.liveEvUsdc.toFixed(4)}</strong>
        </div>
        <div className="rounded-xl border border-white/[0.06] bg-[#0B1015] p-2.5">
          <div className="text-[10px] text-slate-400">Buyback EV</div>
          <strong className="mono text-[12.5px] text-slate-200">
            ${machine.stats.liveBuybackEvUsdc.toFixed(4)}
          </strong>
        </div>
      </div>

      {/* Detailed Odds Table */}
      <div className="overflow-x-auto">
        <table className="odds-table">
          <thead>
            <tr>
              <th>Tier</th>
              <th>Base %</th>
              <th>Live %</th>
              <th>Left</th>
              <th>Range</th>
            </tr>
          </thead>
          <tbody>
            {machine.stats.odds.map((row) => (
              <tr key={row.rarity}>
                <td className="font-semibold text-slate-200">
                  <span className="rarity-dot" style={{ background: row.color }} />
                  {row.label}
                </td>
                <td className="mono text-slate-500">{row.baseProbabilityPct.toFixed(1)}%</td>
                <td className="mono font-bold" style={{ color: row.color }}>
                  {row.liveProbabilityPct.toFixed(1)}%
                </td>
                <td className="mono text-slate-300">
                  {row.remainingSlots}/{row.baseSlots}
                </td>
                <td className="mono text-slate-300">
                  ${row.minFmvUsdc.toFixed(2)}–${row.maxFmvUsdc.toFixed(2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {!embedded && (
        <div className="mt-4 grid grid-cols-3 gap-2.5">
          {machine.stats.chaseCards.slice(0, 3).map((entry) => (
            <div key={entry.card.id} className="flex flex-col gap-1.5">
              <CardSlab card={entry.card} compact />
              <div
                className={cn(
                  "mono text-center py-1 px-2 rounded-lg border border-white/[0.07] bg-[#0B1015] text-[10.5px]",
                  machine.stats.blindStats
                    ? "text-slate-300"
                    : entry.remainingCopies > 0
                      ? "text-emerald-400"
                      : "text-rose-400",
                )}
              >
                {machine.stats.blindStats
                  ? `${entry.card.poolCopies} per batch`
                  : `${entry.remainingCopies} left in pool`}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 100-Slot Pre-Sealed Commitments Modal */}
      {manifestOpen && (
        <div className="modal-backdrop" onClick={() => setManifestOpen(false)}>
          <div className="modal-card w-[min(680px,100%)]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between gap-3 mb-3">
              <div>
                <h3 className="m-0 text-[16px] font-bold text-white">
                  Pre-Sealed Pool Commitments (100 Slots)
                </h3>
                <div className="mono text-[11px] text-slate-400 mt-1">
                  Unopened slots expose only SHA-256 commitments; full deck is Seal-encrypted on Walrus rev 0.
                </div>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setManifestOpen(false)}>
                <X size={14} />
              </button>
            </div>

            {manifestData ? (
              <>
                <div className="mono text-[11.5px] p-3 rounded-xl bg-[#0B1015] border border-white/[0.07] mb-3 break-all space-y-1 text-slate-300">
                  <div>Pool: {manifestData.poolId}</div>
                  <div>Merkle Root: {manifestData.merkleRoot}</div>
                  {manifestData.walrusSeal?.suiTxUrl && (
                    <div className="pt-1">
                      <a
                        href={manifestData.walrusSeal.suiTxUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="tx-link"
                      >
                        Inspect Seal rev 0 on SuiScan ↗
                      </a>
                    </div>
                  )}
                </div>

                <div className="max-h-[320px] overflow-y-auto border border-white/[0.07] rounded-xl">
                  <table className="odds-table text-[11.5px]">
                    <thead>
                      <tr>
                        <th>Slot</th>
                        <th>Status</th>
                        <th>Leaf SHA-256 Commitment</th>
                      </tr>
                    </thead>
                    <tbody>
                      {manifestData.slots.map((s) => (
                        <tr key={s.slotIndex}>
                          <td className="mono">#{String(s.slotIndex + 1).padStart(3, "0")}</td>
                          <td
                            className={cn(
                              "mono",
                              s.opened ? "text-emerald-400 font-semibold" : "text-slate-500",
                            )}
                          >
                            {s.opened ? "UNSEALED" : "SEALED"}
                          </td>
                          <td className="mono text-slate-400">{s.commitment.slice(0, 34)}…</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="py-5 text-center text-[13px] text-slate-400">
                Loading commitment tree...
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
