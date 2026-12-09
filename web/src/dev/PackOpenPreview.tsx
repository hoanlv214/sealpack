import { useMemo, useState } from "react";
import { ComboPackReveal } from "../components/ComboPackReveal";
import { FoilPackArt } from "../components/FoilPackArt";
import type { MachineSummary, PullRecord } from "../services/api";
import { cn } from "../utils/cn";

/**
 * DEV-ONLY playground (`/?preview=pack-open`) to iterate on the pack design and the
 * tear -> burst -> fan -> flip -> hero reveal choreography without spending any USDC.
 */
type MachineId = MachineSummary["config"]["id"];

const MOCK_CARDS = [
  { rarity: "common", name: "Relay Core", artworkId: "relic-relay", fmv: 0.04 },
  { rarity: "uncommon", name: "Turbine Seed", artworkId: "relic-turbine", fmv: 0.09 },
  { rarity: "rare", name: "Resonance Engine", artworkId: "relic-engine", fmv: 0.31 },
  { rarity: "epic", name: "Matrix Heart", artworkId: "relic-matrix", fmv: 1.2 },
  { rarity: "mythic", name: "Genesis Crown", artworkId: "relic-hypercore", fmv: 12.5 },
] as const;

function buildMachine(id: MachineId, qty: number): MachineSummary {
  const names: Record<MachineId, string> = { spark: "Spark Pack", nova: "Nova Pack", sovereign: "Sovereign Pack" };
  const themes: Record<MachineId, string> = {
    spark: "Cyber Relics",
    nova: "Mecha Series",
    sovereign: "Grail Archive",
  };
  return {
    config: {
      id,
      name: names[id],
      subtitle: "Preview",
      theme: themes[id],
      packPriceUsdc: 0.05,
      buybackRate: 0.9,
      totalSlots: 100,
      accentHex: "#c7f284",
      foilGradient: "",
      cards: [],
    },
    stats: {
      machineId: id,
      poolId: "preview",
      batchNumber: 1,
      remainingCount: 97 - qty,
      totalSlots: 100,
      baseEvUsdc: 0.05,
      liveEvUsdc: 0.05,
      liveBuybackEvUsdc: 0.045,
      odds: [],
      chaseCards: [],
    },
    merkleRoot: "0xpreview",
  } as unknown as MachineSummary;
}

function buildPulls(id: MachineId, qty: number): PullRecord[] {
  const picks = qty === 1 ? [MOCK_CARDS[4]] : qty === 3 ? [MOCK_CARDS[0], MOCK_CARDS[2], MOCK_CARDS[4]] : MOCK_CARDS;
  return picks.map(
    (c, i) =>
      ({
        pullId: `preview_${id}_${qty}_${i}`,
        machineId: id,
        poolId: "preview",
        batchNumber: 1,
        slotIndex: 10 + i * 7,
        status: "OWNED",
        buybackValueUsdc: c.fmv * 0.9,
        createdAt: new Date().toISOString(),
        card: {
          id: `mock-${i}`,
          machineId: id,
          name: c.name,
          set: "Preview Set",
          rarity: c.rarity,
          grade: "PSA 10",
          fmvUsdc: c.fmv,
          edition: "1st Edition",
          tagline: "Preview card",
          artworkId: c.artworkId,
          poolCopies: 1,
        },
        arcPayment: { txHash: "0xpreview", blockNumber: 76400400, explorerUrl: "#", sponsored: true },
        walrusPullProof: { mode: "local_staged" },
      }) as unknown as PullRecord,
  );
}

export function PackOpenPreview() {
  const [machineId, setMachineId] = useState<MachineId>("spark");
  const [qty, setQty] = useState<1 | 3 | 5>(5);
  const [turbo, setTurbo] = useState(false);
  const [runKey, setRunKey] = useState(0);

  const machine = useMemo(() => buildMachine(machineId, qty), [machineId, qty]);
  const pulls = useMemo(() => buildPulls(machineId, qty), [machineId, qty]);

  return (
    <div className="min-h-screen bg-[#05080b] text-slate-200 p-5 flex flex-col gap-5" data-testid="pack-open-preview">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mono text-[12px] text-[#C7F284] font-bold mr-2">PACK OPEN PREVIEW</span>
        {(["spark", "nova", "sovereign"] as const).map((id) => (
          <button
            key={id}
            type="button"
            data-testid={`preview-machine-${id}`}
            onClick={() => {
              setMachineId(id);
              setRunKey((k) => k + 1);
            }}
            className={cn("btn btn-sm", machineId === id && "btn-primary")}
          >
            {id}
          </button>
        ))}
        {([1, 3, 5] as const).map((q) => (
          <button
            key={q}
            type="button"
            data-testid={`preview-qty-${q}`}
            onClick={() => {
              setQty(q);
              setRunKey((k) => k + 1);
            }}
            className={cn("btn btn-sm", qty === q && "btn-primary")}
          >
            {q}x
          </button>
        ))}
        <label className="inline-flex items-center gap-1.5 text-[12px] ml-2">
          <input type="checkbox" checked={turbo} onChange={(e) => setTurbo(e.target.checked)} />
          Turbo
        </label>
        <button
          type="button"
          data-testid="preview-replay"
          onClick={() => setRunKey((k) => k + 1)}
          className="btn btn-gold btn-sm ml-auto"
        >
          Replay
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-6">
        {(["spark", "nova", "sovereign"] as const).map((id) => (
          <div key={id} className="flex flex-col items-center gap-1.5">
            <FoilPackArt machineId={id} priceUsdc={0.05 * qty} quantity={qty} size="stage" shimmer />
            <span className="mono text-[10px] text-slate-500">{id} · stage</span>
          </div>
        ))}
        <div className="flex items-end gap-3">
          {(["spark", "nova", "sovereign"] as const).map((id) => (
            <FoilPackArt key={id} machineId={id} priceUsdc={0.05} size="thumb" />
          ))}
        </div>
        <FoilPackArt machineId={machineId} priceUsdc={0.05 * qty} quantity={qty} size="rip" state="charge" shimmer />
      </div>

      <section className="stage-room" style={{ "--key-color": "#c7f284" } as React.CSSProperties}>
        <div className="stage-perspective-layer" aria-hidden="true">
          <div className="stage-glow" />
          <div className="stage-grid-floor" />
          <div className="stage-vignette" />
        </div>
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 py-6">
          <ComboPackReveal
            key={`${runKey}-${machineId}-${qty}-${turbo}`}
            machine={machine}
            pulls={pulls}
            turboMode={turbo}
            onHeroRevealed={() => undefined}
            onBuybackOne={async () => undefined}
            onBuybackBatch={async () => undefined}
            onOpenProof={() => undefined}
            onResetToIdle={() => setRunKey((k) => k + 1)}
          />
        </div>
      </section>
    </div>
  );
}
