import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Check, Coins, ExternalLink, FastForward, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import type { MachineSummary, PullRecord } from "../services/api";
import { soundEngine } from "../services/sound";
import { CardSlab, RARITY_COLORS, RARITY_TIER } from "./CardArtwork";
import { FoilPackArt } from "./FoilPackArt";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";

/**
 * Opening choreography (modelled on the Cosmo Zoo reference):
 *  peel        pack wobbles, flap lifts ~9deg
 *  rise        flap is flung away, rays + ring + sparks, ALL cards rise out of the mouth and hover above
 *              the pack while the pouch drops away
 *  fan         cards settle into the fan with an overshoot ease
 *  flip-seq    cards lift + flip + shine one after another (left to right)
 *  hero-charge last card zooms to the centre while the others dim
 *  hero-reveal flip + flash + sparks, holo tilt follows the pointer
 *  summary     interactive fan (hover lifts, click selects) + actions
 */
export type VideoRevealStage =
  | "peel"
  | "rise"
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

/** Glitter that shoots out of the torn pouch mouth when the flap is flung away. */
const MOUTH_SPARKS = Array.from({ length: 30 }, (_, i) => {
  const angle = Math.PI * (1.08 + 0.84 * seeded(i + 1));
  const dist = 110 + seeded(i + 31) * 230;
  return {
    sx: Math.cos(angle) * dist,
    sy: Math.sin(angle) * dist * 0.92 + 24,
    delay: Math.round(seeded(i + 61) * 240),
    dur: 760 + Math.round(seeded(i + 91) * 560),
    size: 2.5 + seeded(i + 7) * 5,
  };
});

/** Omni-directional glitter for the hero reveal flash. */
const HERO_BURST_SPARKS = Array.from({ length: 32 }, (_, i) => {
  const angle = seeded(i + 201) * Math.PI * 2;
  const dist = 90 + seeded(i + 241) * 220;
  return {
    sx: Math.cos(angle) * dist,
    sy: Math.sin(angle) * dist,
    delay: Math.round(seeded(i + 281) * 180),
    dur: 700 + Math.round(seeded(i + 321) * 600),
    size: 2.5 + seeded(i + 361) * 5,
    gold: i % 3 === 0,
  };
});

/** Vertical offset (px) of the torn mouth from the centre of the 330px stage (pack = 310px tall). */
const MOUTH_OFFSET_PX = -116;
/** Height (px) cards hover at above the pouch once they have risen out of it. */
const RISE_Y_PX = -132;

/**
 * Card choreography is driven imperatively with the Web Animations API (like the Cosmo Zoo reference):
 * every move starts from the card's *current* computed pose, so interrupting / chaining moves never snaps,
 * and transform + opacity run on the compositor instead of re-rendering React per frame.
 */
interface Pose {
  x: number;
  y: number;
  z: number;
  r: number;
  s: number;
  o: number;
}
type PoseEl = HTMLDivElement & { __pose?: Pose; __anim?: Animation | null };

const START_POSE: Pose = { x: 0, y: 0, z: 0, r: 0, s: 0.9, o: 0 };
const HERO_POSE: Pose = { x: 0, y: -6, z: 90, r: 0, s: 1.12, o: 1 };
const EASE_RISE = "cubic-bezier(0.3, 0.7, 0.2, 1)";
const EASE_SETTLE = "cubic-bezier(0.2, 0.9, 0.3, 1.15)";
const EASE_HERO = "cubic-bezier(0.3, 0.8, 0.2, 1)";
const EASE_SOFT = "cubic-bezier(0.2, 0.8, 0.2, 1)";

const poseCss = (p: Pose) => `translate3d(${p.x}px, ${p.y}px, ${p.z}px) rotate(${p.r}deg) scale(${p.s})`;

function setPose(el: PoseEl, pose: Pose) {
  el.__anim?.cancel();
  el.__anim = null;
  el.__pose = pose;
  el.style.transform = poseCss(pose);
  el.style.opacity = String(pose.o);
}

function moveTo(el: PoseEl, to: Partial<Pose>, ms: number, easing: string, delay = 0): Promise<void> {
  const prev = el.__pose ?? START_POSE;
  const next: Pose = { ...prev, ...to };
  if (typeof el.animate !== "function") {
    setPose(el, next);
    return Promise.resolve();
  }
  let from = poseCss(prev);
  let fromOpacity = prev.o;
  if (el.__anim && el.__anim.playState === "running") {
    const cs = getComputedStyle(el);
    from = cs.transform === "none" ? from : cs.transform;
    fromOpacity = Number.parseFloat(cs.opacity);
    el.__anim.cancel();
  }
  el.__pose = next;
  const anim = el.animate(
    [
      { transform: from, opacity: fromOpacity },
      { transform: poseCss(next), opacity: next.o },
    ],
    { duration: Math.max(0, ms), delay: Math.max(0, delay), easing, fill: "both" },
  );
  el.__anim = anim;
  return anim.finished.then(
    () => {
      if (el.__anim !== anim) return;
      el.style.transform = poseCss(next);
      el.style.opacity = String(next.o);
      anim.cancel();
      el.__anim = null;
    },
    () => undefined,
  );
}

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
  const [hoverIdx, setHoverIdx] = useState(-1);
  const [selectedIndex, setSelectedIndex] = useState<number>(heroIndex);
  const [busyAction, setBusyAction] = useState<"one" | "batch" | null>(null);
  const [errMsg, setErrMsg] = useState("");
  const [flashKey, setFlashKey] = useState(0);

  const onHeroDoneRef = useRef(onHeroRevealed);
  onHeroDoneRef.current = onHeroRevealed;

  const reducedMotion = useMemo(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
    [],
  );
  /** Time scaler: Turbo ≈ 0.42x, reduced-motion = 0.4x (same factor the reference uses). */
  const T = (ms: number) => Math.round(ms * (turboMode ? 0.42 : 1) * (reducedMotion ? 0.4 : 1));

  const tiltRefs = useRef<Array<HTMLDivElement | null>>([]);
  const holoRefs = useRef<Array<HTMLDivElement | null>>([]);
  const cardEls = useRef<Array<PoseEl | null>>([]);
  const abortRef = useRef<(() => void) | null>(null);
  const summaryEnteredRef = useRef(false);

  // Run the choreography automatically
  useEffect(() => {
    if (startAtSummary) {
      setStage("summary");
      setFlippedCount(count);
      return;
    }

    let cancelled = false;
    const timers: number[] = [];
    abortRef.current = () => {
      cancelled = true;
      for (const id of timers) window.clearTimeout(id);
    };
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const id = window.setTimeout(resolve, ms);
        timers.push(id);
      });
    const each = (fn: (el: PoseEl, i: number) => void) =>
      cardEls.current.forEach((el, i) => {
        if (el && i < count) fn(el, i);
      });

    const runSequence = async () => {
      // Stage 1 — wobble (±3deg, swelling to 1.04x) then the flap lifts ~9deg; cards wait hidden under the pouch
      setStage("peel");
      setFlippedCount(0);
      each((el) => setPose(el, START_POSE));
      soundEngine.playPackTear();
      await wait(T(1000));
      if (cancelled) return;

      // Stage 2 — flap flung away + rays/ring/sparks, cards rise out of the mouth one after another,
      // the pouch drops away underneath them
      setStage("rise");
      soundEngine.playPackBurst();
      each((el, i) => {
        void moveTo(el, { x: 0, y: RISE_Y_PX, z: 0, r: 0, s: 0.82, o: 1 }, T(560), EASE_RISE, T(300) + i * T(90));
        timers.push(window.setTimeout(() => soundEngine.playReelTick(0.45 + i * 0.12), T(300) + i * T(90)));
      });
      await wait(T(1250));
      if (cancelled) return;

      // Stage 3 — settle into the fan with an overshoot ease
      setStage("fan");
      each((el, i) => void moveTo(el, fanPose(i), T(850), EASE_SETTLE, i * T(70)));
      await wait(T(850) + Math.max(0, count - 1) * T(70) + T(320));
      if (cancelled) return;

      // Stage 4 — lift + flip + shine, left to right (all but the hero)
      if (count > 1) {
        setStage("flip-seq");
        for (let i = 0; i < count - 1; i++) {
          const el = cardEls.current[i];
          if (el) void moveTo(el, liftPose(i), T(240), EASE_SOFT);
          timers.push(
            window.setTimeout(() => {
              setFlippedCount(i + 1);
              soundEngine.playCardChime(i);
            }, T(120)),
          );
          timers.push(
            window.setTimeout(() => {
              if (el) void moveTo(el, fanPose(i), T(320), EASE_SOFT);
            }, T(330)),
          );
          await wait(T(480));
          if (cancelled) return;
        }
        await wait(T(260));
        if (cancelled) return;
      }

      // Stage 5 — hero card (still face-down) zooms to the centre + electric rim charge, the rest dim back
      setStage("hero-charge");
      soundEngine.playHeroCharge();
      each((el, i) => {
        if (i === heroIndex) void moveTo(el, HERO_POSE, T(900), EASE_HERO);
        else void moveTo(el, dimPose(i), T(700), EASE_HERO);
      });
      await wait(T(960));
      if (cancelled) return;

      // Stage 6 — flip + flash burst, holo tilt takes over
      setStage("hero-reveal");
      setFlashKey((k) => k + 1);
      setFlippedCount(count);
      soundEngine.playCardFlip();
      if (heroPull) {
        soundEngine.playStatReveal(heroPull.card.rarity);
      }
      await wait(T(1250));
      if (cancelled) return;

      setStage("summary");
      onHeroDoneRef.current();
    };

    void runSequence();

    return () => {
      cancelled = true;
      abortRef.current = null;
      for (const id of timers) window.clearTimeout(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [count, heroPull, startAtSummary, turboMode]);

  const handleSkip = () => {
    soundEngine.playClick();
    abortRef.current?.();
    setFlippedCount(count);
    setStage("summary");
    onHeroDoneRef.current();
  };

  // Summary: hover lifts, click selects. Every change is one smooth move from wherever each card currently is.
  useEffect(() => {
    if (stage !== "summary") {
      summaryEnteredRef.current = false;
      return;
    }
    const ms = summaryEnteredRef.current ? 300 : T(700);
    summaryEnteredRef.current = true;
    cardEls.current.forEach((el, i) => {
      if (el && i < count) void moveTo(el, summaryPose(i), ms, EASE_SOFT);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, hoverIdx, selectedIndex, count, turboMode]);

  // Holographic tilt that follows the pointer — only for rare+ cards (hero after the reveal, selected card afterwards)
  const tiltCandidate =
    stage === "hero-reveal" ? heroIndex : stage === "summary" ? (count === 1 ? 0 : selectedIndex) : -1;
  const tiltIdx =
    tiltCandidate >= 0 && pulls[tiltCandidate] && RARITY_TIER[pulls[tiltCandidate].card.rarity] >= 2
      ? tiltCandidate
      : -1;

  useEffect(() => {
    if (tiltIdx < 0 || reducedMotion) return;
    const el = tiltRefs.current[tiltIdx];
    const holo = holoRefs.current[tiltIdx];
    if (!el) return;

    let px: number | null = null;
    let py: number | null = null;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      px = e.clientX / window.innerWidth - 0.5;
      py = e.clientY / window.innerHeight - 0.5;
    };
    window.addEventListener("pointermove", onMove);
    const loop = (t: number) => {
      const x = px === null ? Math.sin(t / 700) * 0.18 : px;
      const y = py === null ? Math.cos(t / 900) * 0.12 : py;
      el.style.transform = `rotateY(${(x * 24).toFixed(2)}deg) rotateX(${(-y * 24).toFixed(2)}deg)`;
      holo?.style.setProperty("--hx", `${(50 + x * 110).toFixed(1)}%`);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      el.style.transform = "";
      holo?.style.removeProperty("--hx");
    };
  }, [tiltIdx, reducedMotion]);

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
  /** Celebration scales with rarity: common/uncommon stay calm, rare+ get colour, epic/mythic get the full show. */
  const heroTier = heroPull ? RARITY_TIER[heroPull.card.rarity] : 0;
  const heroIsMythic = heroPull?.card.rarity === "mythic";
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

  const fanPose = (idx: number): Pose => {
    const f = getFanTransform(idx, false);
    return { x: f.x, y: f.y, z: 0, r: f.rot, s: f.scale, o: 1 };
  };
  const liftPose = (idx: number): Pose => {
    const p = fanPose(idx);
    return { ...p, y: p.y - 26, s: p.s * 1.08 };
  };
  const dimPose = (idx: number): Pose => {
    const f = getFanTransform(idx, false);
    return { x: f.x * 1.05, y: f.y + 14, z: -80, r: f.rot, s: f.scale * 0.88, o: 0.28 };
  };
  /** Resting / hover / selected pose once the opening is finished. */
  const summaryPose = (idx: number): Pose => {
    const { x, y, rot, scale } = getFanTransform(idx, true);
    const multi = count > 1;
    const isSelected = idx === selectedIndex;
    const isHover = multi && hoverIdx >= 0 && idx === hoverIdx && !isSelected;
    const shift = multi && hoverIdx >= 0 && !isHover && !isSelected ? (idx < hoverIdx ? -1 : 1) * 16 : 0;
    if (isSelected && multi) return { x, y: y - 16, z: 40, r: 0, s: scale + 0.09, o: 1 };
    if (isHover) return { x, y: y - 18, z: 24, r: rot * 0.5, s: scale + 0.05, o: 1 };
    return { x: x + shift, y, z: 0, r: rot, s: scale, o: 1 };
  };

  const showPouch = stage === "peel" || stage === "rise";
  const isHeroStage = stage === "hero-charge" || stage === "hero-reveal";
  const hoverActive = stage === "summary" && hoverIdx >= 0 && count > 1;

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
            "combo-fan-stage relative w-full flex items-center justify-center h-[365px]",
          )}
        >
          {pulls.map((pull, idx) => {
              const isHero = idx === heroIndex;
              const isFlipped = idx < flippedCount;
              const isSelected = idx === selectedIndex && stage === "summary";
              const isHeroSpotlight = isHero && isHeroStage;
              const isHover = hoverActive && idx === hoverIdx && !isSelected;
              const isTilt = idx === tiltIdx;
              const { z } = getFanTransform(idx, stage === "summary");

              return (
                <div
                  key={pull.pullId}
                  data-testid={`combo-card-${idx}`}
                  ref={(el) => {
                    const node = el as PoseEl | null;
                    cardEls.current[idx] = node;
                    // First mount: park the card hidden under the pouch (or at its resting pose when resuming at summary)
                    if (node && !node.__pose) setPose(node, startAtSummary ? summaryPose(idx) : START_POSE);
                  }}
                  onClick={() => {
                    if (stage === "summary") {
                      soundEngine.playClick();
                      setSelectedIndex(idx);
                    }
                  }}
                  onPointerEnter={() => {
                    if (stage === "summary") setHoverIdx(idx);
                  }}
                  onPointerLeave={() => setHoverIdx((h) => (h === idx ? -1 : h))}
                  className={cn(
                    "absolute will-change-transform",
                    count === 1 ? "w-[200px]" : "w-[172px]",
                    stage === "summary" && "cursor-pointer",
                  )}
                  style={{
                    perspective: 1100,
                    zIndex: isHeroSpotlight ? 90 : isSelected ? 70 : isHover ? 60 : z,
                  }}
                >
                  {/* Dramatic Hero Explosion Flash (muted for common / uncommon) */}
                  {isHero && stage === "hero-reveal" && (
                    <div
                      key={flashKey}
                      className={cn("hero-flash-burst", heroTier < 2 && "is-soft")}
                      aria-hidden="true"
                    />
                  )}

                  {/* Electric Sparks around Face-Down Hero Charge (rare+ only) */}
                  {isHero && stage === "hero-charge" && heroTier >= 2 && (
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

                  <div
                    className="combo-tilt"
                    ref={(el) => {
                      tiltRefs.current[idx] = el;
                    }}
                  >
                    {/* The charge pulse lives on the OUTER wrapper: an animation on .flip-card-inner would override its rotateY flip */}
                    <div
                      className={cn(
                        "flip-card-3d w-full",
                        isHero &&
                          stage === "hero-charge" &&
                          (heroTier >= 2 ? "hero-charge-rim rounded-[16px]" : "hero-charge-soft rounded-[16px]"),
                      )}
                    >
                      <div className={cn("flip-card-inner", isFlipped && "is-flipped")}>
                        {/* Back Face (Hidden when flipped 180deg) */}
                        <div className="flip-face-back">
                          <SealPackCardBack edition={machine.config.theme} />
                        </div>

                        {/* Front Face (Revealed Collector Slab) */}
                        <div className="flip-face-front">
                          <CardSlab
                            card={pull.card}
                            slotIndex={pull.slotIndex}
                            compact={count > 1}
                            interactive={false}
                          />
                          {/* Holographic foil — rare+ only, tinted to match the card's rarity */}
                          {RARITY_TIER[pull.card.rarity] >= 2 && (
                            <div
                              aria-hidden="true"
                              className={cn("combo-holo", `holo-${pull.card.rarity}`, isTilt && "is-active")}
                              ref={(el) => {
                                holoRefs.current[idx] = el;
                              }}
                            />
                          )}
                          {/* One-shot shine sweep right after the flip */}
                          <div
                            aria-hidden="true"
                            className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-[15px]"
                          >
                            <div
                              key={isFlipped ? "shine-on" : "shine-off"}
                              className={cn("combo-shine", isFlipped && "is-on")}
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

          {/* Hero reveal burst: omni-directional glitter, rare+ only (gold accents on mythic) */}
          {stage === "hero-reveal" && heroTier >= 2 && (
            <div key={`hero-fx-${flashKey}`} className="pointer-events-none absolute inset-0 z-[80]" aria-hidden="true">
              {HERO_BURST_SPARKS.map((sp, i) => (
                <span
                  key={i}
                  className="combo-spark"
                  style={
                    {
                      left: "50%",
                      top: "50%",
                      width: sp.size,
                      height: sp.size,
                      "--sx": `${sp.sx.toFixed(1)}px`,
                      "--sy": `${sp.sy.toFixed(1)}px`,
                      "--sd": `${T(sp.dur)}ms`,
                      "--sdelay": `${T(sp.delay)}ms`,
                      "--spark-color": sp.gold && heroIsMythic ? "#ffd36a" : heroColor,
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          )}

          {/* Mouth FX when the flap is flung away: rays + expanding ring + light beam + glitter */}
          {stage === "rise" && (
            <div className="pointer-events-none absolute inset-0 z-[55]" aria-hidden="true">
              <div className="combo-mouth-beam" style={{ top: `calc(50% + ${MOUTH_OFFSET_PX}px)` }} />
              <div
                className="combo-ray-burst absolute left-1/2 w-[460px] h-[460px] rounded-full"
                style={{ top: `calc(50% + ${MOUTH_OFFSET_PX}px)`, marginLeft: -230, marginTop: -230 }}
              />
              <div className="combo-ring" style={{ top: `calc(50% + ${MOUTH_OFFSET_PX}px)` }} />
              {MOUTH_SPARKS.map((sp, i) => (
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
                      "--sd": `${T(sp.dur)}ms`,
                      "--sdelay": `${T(sp.delay)}ms`,
                      "--spark-color": sparkColor,
                    } as CSSProperties
                  }
                />
              ))}
            </div>
          )}

          {/* Candy-wrapper pouch: wobbles, flap lifts, flap is flung away, then the pouch drops while the cards hover above */}
          {showPouch && (
            <div
              className="pointer-events-none absolute inset-0 z-[60] flex items-center justify-center"
              data-testid="combo-stage-pouch"
            >
              <div
                className={cn(stage === "rise" && "combo-pouch-collapse")}
                style={
                  {
                    "--collapse-delay": `${T(520)}ms`,
                    "--collapse-dur": `${T(1000)}ms`,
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
            className="stat-reveal relative z-30 mt-3 w-full rounded-2xl border border-white/10 bg-[#0C1116]/95 p-4"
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
