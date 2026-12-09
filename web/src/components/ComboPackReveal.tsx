import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, Coins, ExternalLink, FastForward, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import type { MachineSummary, PullRecord } from "../services/api";
import { soundEngine } from "../services/sound";
import { CardSlab, RARITY_COLORS } from "./CardArtwork";
import { FoilPackArt } from "./FoilPackArt";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";

export type VideoRevealStage =
  | "peel"
  | "burst"
  | "fan"
  | "flip-seq"
  | "hero-charge"
  | "hero-reveal"
  | "summary";

interface ComboPackRevealProps {
  machine: MachineSummary;
  pulls: PullRecord[];
  turboMode: boolean;
  startAtSummary?: boolean;
  onHeroRevealed: () => void;
  onBuybackOne: (pullId: string) => Promise<void>;
  onBuybackBatch: (pullIds: string[]) => Promise<void>;
  onOpenProof: (pullId: string) => void;
  onResetToIdle: () => void;
}

const MACHINE_SPARK_COLORS: Record<string, string> = {
  spark: "#34d399",
  nova: "#38bdf8",
  sovereign: "#fbbf24",
};

function SealPackCardBack({ edition }: { edition: string }) {
  return (
    <div
      className="relative w-full h-full aspect-[5/7.4] rounded-[15px] border border-white/25 bg-[#090E13] p-2.5 flex flex-col items-center justify-between overflow-hidden select-none shadow-[0_18px_42px_-12px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.25)]"
      style={{
        backgroundImage:
          "radial-gradient(circle at 50% 44%, rgba(56,189,248,0.16), rgba(8,12,16,0.98) 70%), repeating-linear-gradient(45deg, rgba(255,255,255,0.025) 0 1px, transparent 1px 14px), repeating-linear-gradient(-45deg, rgba(255,255,255,0.025) 0 1px, transparent 1px 14px)",
      }}
    >
      {/* Double Hairline Metallic Filigree Inner Frame */}
      <div className="pointer-events-none absolute inset-[6px] rounded-[10px] border border-[#C7F284]/25" />
      <div className="pointer-events-none absolute inset-[9px] rounded-[8px] border border-white/[0.08]" />

      <div className="relative z-10 w-full flex items-center justify-between px-1.5 pt-1 text-[8px] mono tracking-widest text-slate-400">
        <span>SEALPACK</span>
        <span className="text-[#C7F284]">WALRUS</span>
      </div>

      {/* Central Orbital Seal Ring (echoing the video's cosmic planet card back) */}
      <div className="relative z-10 flex flex-col items-center justify-center my-auto">
        <svg viewBox="0 0 120 120" className="w-24 h-24 drop-shadow-[0_0_16px_rgba(56,189,248,0.35)]" aria-hidden="true">
          <circle cx="60" cy="60" r="24" fill="rgba(255,255,255,0.05)" stroke="rgba(199,242,132,0.62)" strokeWidth="1.6" />
          <ellipse
            cx="60"
            cy="60"
            rx="44"
            ry="13"
            fill="none"
            stroke="rgba(56,189,248,0.72)"
            strokeWidth="1.4"
            transform="rotate(-22 60 60)"
          />
          <circle cx="60" cy="60" r="5" fill="#C7F284" />
        </svg>
        <div className="text-[11.5px] font-bold tracking-[0.22em] text-slate-100 mt-1">SEALPACK</div>
        <div className="mono text-[8px] tracking-[0.16em] text-sky-300/80 mt-0.5">VERIFIABLE SLAB</div>
      </div>

      <div className="relative z-10 w-full px-1.5 pb-1 pt-1.5 border-t border-white/10 text-center mono text-[8px] tracking-[0.14em] text-slate-400 uppercase truncate">
        {edition} · ARC USDC
      </div>
    </div>
  );
}

const HERO_SPARKS = [
  { left: "16%", bottom: "18%", delay: "0s" },
  { left: "82%", bottom: "22%", delay: "0.18s" },
  { left: "26%", bottom: "65%", delay: "0.32s" },
  { left: "74%", bottom: "68%", delay: "0.12s" },
  { left: "50%", bottom: "82%", delay: "0.45s" },
  { left: "38%", bottom: "12%", delay: "0.56s" },
];

/** Deterministic pseudo-random (stable between renders, no Math.random in render). */
function seeded(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** Glitter that shoots out of the torn pouch mouth during the burst stage. */
const BURST_SPARKS = Array.from({ length: 26 }, (_, i) => {
  const angle = Math.PI * (1.1 + 0.8 * seeded(i + 1));
  const dist = 110 + seeded(i + 31) * 210;
  return {
    sx: Math.cos(angle) * dist,
    sy: Math.sin(angle) * dist * 0.92 + 24,
    delay: Math.round(seeded(i + 61) * 240),
    dur: 720 + Math.round(seeded(i + 91) * 520),
    size: 3 + seeded(i + 7) * 5,
  };
});

/** Vertical offset (px) of the torn mouth from the centre of the 330px stage (pack = 310px tall). */
const MOUTH_OFFSET_PX = -116;

export function ComboPackReveal({
  machine,
  pulls,
  turboMode,
  startAtSummary = false,
  onHeroRevealed,
  onBuybackOne,
  onBuybackBatch,
  onOpenProof,
  onResetToIdle,
}: ComboPackRevealProps) {
  const count = pulls.length;
  const heroIndex = Math.max(0, count - 1);
  const heroPull = pulls[heroIndex];

  const [stage, setStage] = useState<VideoRevealStage>(() => (startAtSummary ? "summary" : "peel"));
  const [flippedCount, setFlippedCount] = useState<number>(() => (startAtSummary ? count : 0));
  const [selectedIndex, setSelectedIndex] = useState<number>(heroIndex);
  const [busyAction, setBusyAction] = useState<"one" | "batch" | null>(null);
  const [errMsg, setErrMsg] = useState("");
  const [flashKey, setFlashKey] = useState(0);

  const onHeroDoneRef = useRef(onHeroRevealed);
  onHeroDoneRef.current = onHeroRevealed;

  // Run the video choreography automatically:
  // tear strip -> cards burst out of the pouch -> settle in a fan -> flip L→R -> hero charge -> hero reveal
  useEffect(() => {
    if (startAtSummary) {
      setStage("summary");
      setFlippedCount(count);
      return;
    }

    let cancelled = false;
    const timers: number[] = [];
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const id = window.setTimeout(resolve, ms);
        timers.push(id);
      });

    const runSequence = async () => {
      // Stage 1: pouch squeezes, a glowing tear line cuts across, the top strip peels off
      setStage("peel");
      setFlippedCount(0);
      soundEngine.playPackTear();
      await wait(turboMode ? 470 : 1000);
      if (cancelled) return;

      // Stage 2: cards blast out of the mouth, tumble in the air and land in a fan
      setStage("burst");
      soundEngine.playPackBurst();
      const stagger = turboMode ? 40 : 85;
      for (let i = 0; i < count; i++) {
        timers.push(window.setTimeout(() => soundEngine.playReelTick(0.45 + i * 0.12), 140 + i * stagger));
      }
      await wait(turboMode ? 740 : 1320);
      if (cancelled) return;

      if (count > 1) {
        // Stage 3: short settle beat on the face-down fan
        setStage("fan");
        await wait(turboMode ? 90 : 220);
        if (cancelled) return;

        // Stage 4: Flip cards 0 .. N-2 sequentially left to right
        setStage("flip-seq");
        for (let i = 0; i < count - 1; i++) {
          setFlippedCount(i + 1);
          soundEngine.playCardChime(i);
          await wait(turboMode ? 140 : 320);
          if (cancelled) return;
        }
      } else {
        await wait(turboMode ? 60 : 160);
        if (cancelled) return;
      }

      // Stage 5: Hero card (still face-down) zooms to center + electric rim charge
      setStage("hero-charge");
      soundEngine.playHeroCharge();
      await wait(turboMode ? 430 : 960);
      if (cancelled) return;

      // Stage 6: Boom! Flash burst + 3D 180° Hero reveal flip
      setStage("hero-reveal");
      setFlashKey((k) => k + 1);
      setFlippedCount(count);
      soundEngine.playCardFlip();
      if (heroPull) {
        soundEngine.playStatReveal(heroPull.card.rarity);
      }
      await wait(turboMode ? 580 : 1250);
      if (cancelled) return;

      setStage("summary");
      onHeroDoneRef.current();
    };

    void runSequence();

    return () => {
      cancelled = true;
      for (const id of timers) window.clearTimeout(id);
    };
  }, [count, heroPull, startAtSummary, turboMode]);

  const handleSkip = () => {
    soundEngine.playClick();
    setFlippedCount(count);
    setStage("summary");
    onHeroDoneRef.current();
  };

  const selectedPull = pulls[Math.min(selectedIndex, pulls.length - 1)] || heroPull;
  const ownedPulls = useMemo(() => pulls.filter((p) => p.status === "OWNED"), [pulls]);
  const totalFmv = useMemo(() => pulls.reduce((acc, p) => acc + p.card.fmvUsdc, 0), [pulls]);
  const totalOwnedBuyback = useMemo(
    () => ownedPulls.reduce((acc, p) => acc + p.buybackValueUsdc, 0),
    [ownedPulls],
  );
  const boughtBackPulls = useMemo(() => pulls.filter((p) => p.status === "BOUGHT_BACK"), [pulls]);
  const totalSettledBuyback = useMemo(
    () => boughtBackPulls.reduce((acc, p) => acc + p.buybackValueUsdc, 0),
    [boughtBackPulls],
  );

  const heroColor = heroPull ? RARITY_COLORS[heroPull.card.rarity].border : "#C7F284";
  const sparkColor = MACHINE_SPARK_COLORS[machine.config.id] || "#C7F284";

  const handleBuybackSelected = async () => {
    if (!selectedPull) return;
    setBusyAction("one");
    setErrMsg("");
    try {
      await onBuybackOne(selectedPull.pullId);
      soundEngine.playBuybackCoin();
    } catch (err) {
      setErrMsg(friendlyError(err, "Buyback failed"));
    } finally {
      setBusyAction(null);
    }
  };

  const handleBuybackAll = async () => {
    if (ownedPulls.length === 0) return;
    setBusyAction("batch");
    setErrMsg("");
    try {
      await onBuybackBatch(ownedPulls.map((p) => p.pullId));
      soundEngine.playBuybackCoin();
    } catch (err) {
      setErrMsg(friendlyError(err, "Batch buyback failed"));
    } finally {
      setBusyAction(null);
    }
  };

  // Compute fan geometry per card index for fan / flip-seq / hero-charge / summary
  const getFanTransform = (idx: number, compactSummary: boolean) => {
    const mid = (count - 1) / 2;
    const delta = idx - mid;
    if (count === 1) {
      return { x: 0, y: 0, rot: 0, scale: compactSummary ? 1 : 1.05, z: 30 };
    }
    const spacing = count >= 5 ? (compactSummary ? 114 : 110) : compactSummary ? 136 : 132;
    const rotStep = count >= 5 ? 5.2 : 6.5;
    const x = delta * spacing;
    const y = Math.abs(delta) * Math.abs(delta) * 5.0;
    const rot = delta * rotStep;
    const scale = count >= 5 ? 0.88 : 0.94;
    const z = 20 + idx * 4;
    return { x, y, rot, scale, z };
  };

  /** CSS variables that drive the "blast out of the pouch, tumble, land in the fan" keyframes. */
  const getFlyVars = (idx: number): CSSProperties => {
    const { x, y, rot, scale } = getFanTransform(idx, false);
    const side = count === 1 ? 0 : (idx - (count - 1) / 2) / Math.max(1, (count - 1) / 2);
    const vars: Record<string, string> = {
      "--fx": `${x.toFixed(1)}px`,
      "--fy": `${y.toFixed(1)}px`,
      "--frot": `${rot.toFixed(1)}deg`,
      "--fs": scale.toFixed(3),
      "--ax": `${(x * 0.5 + side * 46).toFixed(1)}px`,
      "--ay": `${(-(98 + (idx % 2) * 28) - Math.abs(side) * 10).toFixed(1)}px`,
      "--arot": `${(rot * 2.2 + side * 26).toFixed(1)}deg`,
      "--arx": `${16 + (idx % 2) * 10}deg`,
      "--ary": `${(side * 24).toFixed(1)}deg`,
      "--fly-delay": `${idx * (turboMode ? 40 : 85)}ms`,
      "--fly-dur": turboMode ? "520ms" : "900ms",
    };
    return vars as CSSProperties;
  };

  const showPouch = stage === "peel" || stage === "burst";
  const showFan = stage !== "peel";
  const isHeroStage = stage === "hero-charge" || stage === "hero-reveal";

  return (
    <div
      className="relative w-full min-h-[340px] flex flex-col items-center justify-center"
      data-turbo={turboMode ? "true" : "false"}
      style={{ "--hero-glow": heroColor, "--pack-accent": sparkColor } as React.CSSProperties}
    >
      {/* Top-right Skip button during video choreography */}
      {stage !== "summary" && (
        <button
          type="button"
          onClick={handleSkip}
          data-testid="skip-reveal-btn"
          className="absolute -top-2 right-0 z-[70] inline-flex items-center gap-1.5 rounded-full border border-white/15 bg-[#11171D]/90 px-3 py-1 text-[11.5px] font-semibold text-slate-300 hover:text-white hover:border-[#C7F284]/50 cursor-pointer"
        >
          <span>Skip</span>
          <FastForward size={12} />
        </button>
      )}

      <div className="relative w-full flex flex-col items-center">
        {/* Card Fan Stage (also hosts the pouch overlay + burst effects) */}
        <div
          data-testid="combo-card-fan"
          className={cn(
            "combo-fan-stage relative w-full flex items-center justify-center",
            isHeroStage ? "h-[365px]" : "h-[330px]",
            stage === "burst" && "combo-impact-shake",
          )}
        >
          {showFan &&
            pulls.map((pull, idx) => {
              const isHero = idx === heroIndex;
              const isFlipped = idx < flippedCount;
              const isSelected = idx === selectedIndex && stage === "summary";
              const isHeroSpotlight = isHero && isHeroStage;
              const dimmedForHero = !isHero && isHeroStage;
              const isFlying = stage === "burst";

              const { x, y, rot, scale, z } = getFanTransform(idx, stage === "summary");

              const transform = isHeroSpotlight
                ? "translate3d(0px, -6px, 90px) rotate(0deg) scale(1.12)"
                : dimmedForHero
                  ? `translate3d(${(x * 1.05).toFixed(1)}px, ${(y + 14).toFixed(1)}px, -80px) rotate(${rot.toFixed(1)}deg) scale(${(scale * 0.88).toFixed(3)})`
                  : isSelected && count > 1
                    ? `translate3d(${x.toFixed(1)}px, ${(y - 16).toFixed(1)}px, 40px) rotate(0deg) scale(${(scale + 0.09).toFixed(3)})`
                    : `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0px) rotate(${rot.toFixed(1)}deg) scale(${scale.toFixed(3)})`;

              return (
                <div
                  key={pull.pullId}
                  data-testid={`combo-card-${idx}`}
                  onClick={() => {
                    if (stage === "summary") {
                      soundEngine.playClick();
                      setSelectedIndex(idx);
                    }
                  }}
                  className={cn(
                    "absolute transition-[transform,opacity,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
                    count === 1 ? "w-[200px]" : "w-[172px]",
                    stage === "summary" && "cursor-pointer",
                    isFlying && "combo-card-fly",
                  )}
                  style={{
                    transform,
                    zIndex: isHeroSpotlight ? 90 : isSelected ? 70 : z,
                    opacity: dimmedForHero ? 0.28 : 1,
                    filter: dimmedForHero ? "blur(1.8px) brightness(0.65)" : undefined,
                    ...(isFlying ? getFlyVars(idx) : null),
                  }}
                >
                  {/* Dramatic Hero Explosion Flash */}
                  {isHero && stage === "hero-reveal" && (
                    <div key={flashKey} className="hero-flash-burst" aria-hidden="true" />
                  )}

                  {/* Electric Sparks around Face-Down Hero Charge */}
                  {isHero && stage === "hero-charge" && (
                    <div className="pointer-events-none absolute -inset-4 z-30" aria-hidden="true">
                      {HERO_SPARKS.map((sp, sIdx) => (
                        <span
                          key={sIdx}
                          className="hero-spark"
                          style={{ left: sp.left, bottom: sp.bottom, animationDelay: sp.delay }}
                        />
                      ))}
                    </div>
                  )}

                  <div className="flip-card-3d w-full">
                    <div
                      className={cn(
                        "flip-card-inner",
                        isFlipped && "is-flipped",
                        isHero && stage === "hero-charge" && "hero-charge-rim rounded-[16px]",
                      )}
                    >
                      {/* Back Face (Hidden when flipped 180deg) */}
                      <div className="flip-face-back">
                        <SealPackCardBack edition={machine.config.theme} />
                      </div>

                      {/* Front Face (Revealed Collector Slab) */}
                      <div className="flip-face-front">
                        <CardSlab
                          card={pull.card}
                          slotIndex={pull.slotIndex}
                          compact={count > 1 && !isHeroSpotlight}
                          interactive={isHeroSpotlight || (stage === "summary" && (count === 1 || isSelected))}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

          {/* Burst FX: light beam + glitter shooting out of the torn mouth */}
          {stage === "burst" && (
            <div className="pointer-events-none absolute inset-0 z-[55]" aria-hidden="true">
              <div className="combo-mouth-beam" style={{ top: `calc(50% + ${MOUTH_OFFSET_PX}px)` }} />
              <div
                className="combo-ray-burst absolute left-1/2 w-[460px] h-[460px] rounded-full"
                style={{ top: `calc(50% + ${MOUTH_OFFSET_PX}px)`, marginLeft: -230, marginTop: -230 }}
              />
              {BURST_SPARKS.map((sp, i) => (
                <span
                  key={i}
                  className="combo-spark"
                  style={
                    {
                      left: "50%",
                      top: `calc(50% + ${MOUTH_OFFSET_PX}px)`,
                      width: sp.size,
                      height: sp.size,
                      "--sx": `${sp.sx.toFixed(1)}px`,
                      "--sy": `${sp.sy.toFixed(1)}px`,
                      "--sd": `${turboMode ? Math.round(sp.dur * 0.6) : sp.dur}ms`,
                      "--sdelay": `${turboMode ? Math.round(sp.delay * 0.5) : sp.delay}ms`,
                      "--spark-color": sparkColor,
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          )}

          {/* Candy-wrapper pouch: squeezes, tears open, then collapses away while the cards fly out */}
          {showPouch && (
            <div
              className="pointer-events-none absolute inset-0 z-[60] flex items-center justify-center"
              data-testid="combo-stage-pouch"
            >
              <div
                className={cn(stage === "burst" && "combo-pouch-collapse")}
                style={
                  {
                    "--collapse-delay": turboMode ? "170ms" : "380ms",
                    "--collapse-dur": turboMode ? "380ms" : "640ms",
                  } as CSSProperties
                }
              >
                <FoilPackArt
                  machineId={machine.config.id}
                  priceUsdc={machine.config.packPriceUsdc * count}
                  quantity={count}
                  size="rip"
                  state={stage === "peel" ? "tear" : "opened"}
                />
              </div>
            </div>
          )}
        </div>

        {/* Summary Bar & Batch Actions (Visible once choreography finishes or Skipped) */}
        {stage === "summary" && selectedPull && (
          <div
            data-testid="reel-revealed-spotlight"
            className="stat-reveal relative z-30 mt-3 w-full rounded-2xl border border-white/10 bg-[#0C1116]/92 p-4 backdrop-blur-md"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="mono text-[10.5px] font-semibold tracking-wider text-sky-400 uppercase">
                  {count > 1 ? `CARD ${selectedIndex + 1} OF ${count} · ` : ""}
                  ARC TX #{selectedPull.arcPayment.blockNumber} →{" "}
                  {selectedPull.walrusPullProof?.mode === "live_walrus_morse"
                    ? "WALRUS REVEAL VERIFIED"
                    : "ANCHORING WALRUS PROOF"}
                </div>
                <div className="mt-0.5 flex items-baseline gap-2.5 flex-wrap">
                  <h3 className="m-0 text-[18px] font-bold text-white">{selectedPull.card.name}</h3>
                  <span className="mono text-[12px] text-[#C7F284] font-semibold">
                    ${selectedPull.card.fmvUsdc.toFixed(2)} FMV
                  </span>
                  <span className="mono text-[11.5px] text-amber-400">
                    (Buyback ${selectedPull.buybackValueUsdc.toFixed(4)})
                  </span>
                </div>
              </div>

              {count > 1 && (
                <div className="flex items-center gap-3 rounded-xl border border-white/[0.07] bg-[#090D10] px-3.5 py-2">
                  <div>
                    <div className="text-[10px] text-slate-400">Combo Value</div>
                    <div className="mono text-[13.5px] font-bold text-white">
                      ${totalFmv.toFixed(2)} USDC
                    </div>
                  </div>
                  <div className="h-6 w-px bg-white/10" />
                  <div>
                    <div className="text-[10px] text-slate-400">All Buyback</div>
                    <div className="mono text-[13.5px] font-bold text-amber-400">
                      ${ownedPulls.length > 0 ? totalOwnedBuyback.toFixed(4) : totalSettledBuyback.toFixed(4)}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Buyback Settled Banner (when selected OR whole combo bought back) */}
            {(selectedPull.status === "BOUGHT_BACK" || (count > 1 && ownedPulls.length === 0)) &&
            (selectedPull.arcBuyback || boughtBackPulls[0]?.arcBuyback) ? (
              <div
                data-testid="buyback-settled-banner"
                className="mt-3 rounded-xl border border-emerald-500/40 bg-emerald-500/12 px-3.5 py-2.5 text-[12px] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-1.5 font-bold text-emerald-300">
                  <Check size={14} />
                  <span>
                    Instant Buyback Settled: +$
                    {(
                      (selectedPull.arcBuyback?.amountUsdc && count === 1
                        ? selectedPull.arcBuyback.amountUsdc
                        : boughtBackPulls.length > 1
                          ? boughtBackPulls[0].arcBuyback?.amountUsdc || totalSettledBuyback
                          : selectedPull.arcBuyback?.amountUsdc) ?? totalSettledBuyback
                    ).toFixed(4)}{" "}
                    USDC on Arc
                  </span>
                </div>
                <a
                  href={(selectedPull.arcBuyback || boughtBackPulls[0]?.arcBuyback)?.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tx-link inline-flex items-center gap-1"
                >
                  ArcScan Buyback Tx <ExternalLink size={11} />
                </a>
              </div>
            ) : null}

            {errMsg ? <div className="mt-2 text-[12px] text-rose-300">{errMsg}</div> : null}

            <div className="mt-3 flex flex-wrap items-center gap-2">
              {count > 1 && ownedPulls.length > 1 && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleBuybackAll}
                  data-testid="instant-buyback-all-btn"
                  className="btn btn-gold btn-sm"
                >
                  <Sparkles size={14} />
                  <span>
                    {busyAction === "batch"
                      ? "Settling Combo Payout..."
                      : `Instant Buyback All (${ownedPulls.length}) · $${totalOwnedBuyback.toFixed(4)}`}
                  </span>
                </button>
              )}

              {selectedPull.status === "OWNED" && (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={handleBuybackSelected}
                  data-testid="instant-buyback-btn"
                  className={cn("btn btn-sm", count === 1 || ownedPulls.length === 1 ? "btn-gold" : "")}
                >
                  <Coins size={14} />
                  <span>
                    {busyAction === "one"
                      ? "Settling..."
                      : `Instant Buyback · $${selectedPull.buybackValueUsdc.toFixed(4)}`}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => onOpenProof(selectedPull.pullId)}
                data-testid="verify-pull-proof-btn"
                className="btn btn-sm"
              >
                <ShieldCheck size={14} className="text-emerald-400" />
                <span>Verify Unrigged Proof</span>
              </button>

              <button type="button" onClick={onResetToIdle} className="btn btn-primary btn-sm ml-auto">
                <RotateCcw size={13} />
                <span>{count > 1 ? "Rip Another Combo" : "Rip Another Pack"}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
