import { ExternalLink, ShieldCheck } from "lucide-react";
import type { PullRecord } from "../services/api";
import { shortAddr } from "../services/wallet";

const RARITY_COLOR: Record<string, string> = {
  common: "#94a3b8",
  uncommon: "#10b981",
  rare: "#3b82f6",
  epic: "#a855f7",
  mythic: "#f59e0b",
};

export function LiveFeedView({
  items,
  onOpenProof,
}: {
  items: PullRecord[];
  onOpenProof: (pullId: string) => void;
}) {
  return (
    <div className="panel">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 14 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 18, fontWeight: 800 }}>Live Global Pull Feed</h2>
          <p style={{ margin: "3px 0 0", fontSize: 12.5, color: "var(--t2)" }}>
            Every rip is verified against pre-sealed Walrus pool commitments and Arc block entropy.
          </p>
        </div>
        <span className="mono" style={{ fontSize: 12, color: "var(--t3)" }}>{items.length} recent pulls</span>
      </div>

      {items.length === 0 ? (
        <div style={{ padding: 32, textAlign: "center", color: "var(--t2)" }}>
          No pulls recorded yet. Rip the first pack!
        </div>
      ) : (
        <div style={{ overflowX: "auto" }}>
          <table className="odds-table">
            <thead>
              <tr>
                <th>Time</th>
                <th>Collector</th>
                <th>Slab Pulled</th>
                <th>Rarity</th>
                <th>FMV</th>
                <th>Settlement</th>
                <th>Audit</th>
              </tr>
            </thead>
            <tbody>
              {items.map((p) => (
                <tr key={p.pullId}>
                  <td className="mono" style={{ fontSize: 11.5, color: "var(--t3)" }}>
                    {new Date(p.createdAt).toLocaleTimeString()}
                  </td>
                  <td className="mono">{shortAddr(p.ownerWallet)}</td>
                  <td>
                    <div style={{ fontWeight: 700 }}>{p.card.name}</div>
                    <div className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>
                      {p.machineId.toUpperCase()} · Slot #{p.slotIndex + 1}
                    </div>
                  </td>
                  <td>
                    <span className="mono" style={{ fontWeight: 700, color: RARITY_COLOR[p.card.rarity] || "#fff" }}>
                      {p.card.rarity.toUpperCase()}
                    </span>
                  </td>
                  <td className="mono" style={{ fontWeight: 700 }}>${p.card.fmvUsdc.toFixed(2)}</td>
                  <td className="mono" style={{ fontSize: 11.5 }}>
                    <a href={p.arcPayment.explorerUrl} target="_blank" rel="noopener noreferrer" className="tx-link">
                      Arc Pay <ExternalLink size={10} style={{ display: "inline" }} />
                    </a>
                    {p.arcBuyback && (
                      <>
                        {" · "}
                        <a href={p.arcBuyback.explorerUrl} target="_blank" rel="noopener noreferrer" className="tx-link" style={{ color: "#fbbf24" }}>
                          Buyback <ExternalLink size={10} style={{ display: "inline" }} />
                        </a>
                      </>
                    )}
                  </td>
                  <td>
                    <button type="button" className="btn btn-sm" onClick={() => onOpenProof(p.pullId)}>
                      <ShieldCheck size={12} style={{ color: "var(--accent-2)" }} />
                      <span>Verify</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
