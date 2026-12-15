import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Check, Coins, ExternalLink, FastForward, RotateCcw, ShieldCheck, Sparkles } from "lucide-react";
import type { MachineSummary, PullRecord } from "../services/api";
import { soundEngine } from "../services/sound";
import { CardSlab, RARITY_COLORS, RARITY_TIER } from "./CardArtwork";
import {
  CARD_ASPECT_RATIO,
  PACK_ASPECT_RATIO,
  PACK_TO_CARD_WIDTH_RATIO,
  ProgressiveTearPack,
  resolvePackVisual,
  SEAL_HEIGHT_RATIO,
} from "./FoilPackArt";
import { cn } from "../utils/cn";
import { friendlyError } from "../utils/errors";

/**
 * Progressive-tear booster reveal ported faithfully from Cosmo Zoo:
 *  wobble -> progressive left-to-right top tear + live sparks -> strip fling & mouth flash/rays/ring ->
 *  cards emerge straight from torn mouth -> pack drops away & cards fan -> sequential flips ->
 *  hero card finale (zoom, flip, flash, particle burst, holo tilt) -> interactive fan / click-to-zoom.
 */
export type VideoRevealStage = "animating" | "summary";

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
  spark: "#4ff4d6",
  nova: "#72d4ff",
  sovereign: "#f3c56c",
};

function SealPackCardBack({ edition }: { edition: string }) {
  return (
    <div
      className="relative w-full h-full aspect-[5/8] rounded-[15px] border border-white/25 bg-[#090E13] p-2.5 flex flex-col items-center justify-between overflow-hidden select-none shadow-[0_18px_42px_-12px_rgba(0,0,0,0.92),inset_0_1px_0_rgba(255,255,255,0.25)]"
      style={{
        backgroundImage:
          "radial-gradient(circle at 50% 44%, rgba(56,189,248,0.16), rgba(8,12,16,0.98) 70%), repeating-linear-gradient(45deg, rgba(255,255,255,0.025) 0 1px, transparent 1px 14px), repeating-linear-gradient(-45deg, rgba(255,255,255,0.025) 0 1px, transparent 1px 14px)",
      }}
    >
      <div className="pointer-events-none absolute inset-[6px] rounded-[10px] border border-[#C7F284]/25" />
      <div className="pointer-events-none absolute inset-[9px] rounded-[8px] border border-white/[0.08]" />

      <div className="relative z-10 w-full flex items-center justify-between px-1.5 pt-1 text-[8px] mono tracking-widest text-slate-400">
        <span>SEALPACK</span>
        <span className="text-[#C7F284]">WALRUS</span>
      </div>

      <div className="relative z-10 flex flex-col items-center justify-center my-auto">
        <svg viewBox="0 0 120 120" className="w-20 h-20 drop-shadow-[0_0_16px_rgba(56,189,248,0.35)]" aria-hidden="true">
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
        <div className="text-[11px] font-bold tracking-[0.22em] text-slate-100 mt-1">SEALPACK</div>
        <div className="mono text-[7.5px] tracking-[0.16em] text-sky-300/80 mt-0.5">VERIFIABLE SLAB</div>
      </div>

      <div className="relative z-10 w-full px-1.5 pb-1 pt-1.5 border-t border-white/10 text-center mono text-[7.5px] tracking-[0.14em] text-slate-400 uppercase truncate">
        {edition} · ARC USDC
      </div>
    </div>
  );
}

interface Pose {
  x: number;
  y: number;
  r: number;
  s: number;
  o: number;
}
type PoseEl = HTMLDivElement & { _t?: Pose; _a?: Animation | null };

interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  l: number;
  d: number;
  h: number;
  r: number;
}

interface StageGeometry {
  vw: number;
  vh: number;
  W: number;
  H: number;
  PW: number;
  PH: number;
  SH: number;
  PY: number;
  mouthRel: number;
  spreadFactor: number;
}

const tf = (t: Pose) => `translate3d(${t.x.toFixed(2)}px, ${t.y.toFixed(2)}px, 0px) rotate(${t.r.toFixed(2)}deg) scale(${t.s.toFixed(3)})`;

function setEl(el: PoseEl | null | undefined, t: Pose) {
  if (!el) return;
  el._a?.cancel();
  el._a = null;
  el._t = t;
  el.style.transform = tf(t);
  el.style.opacity = String(t.o);
}

function toEl(
  el: PoseEl | null | undefined,
  t: Partial<Pose>,
  ms: number,
  ease = "cubic-bezier(.2,.8,.2,1)",
  delay = 0,
): Promise<void> {
  if (!el) return Promise.resolve();
  const f = el._t ?? { x: 0, y: 0, r: 0, s: 1, o: 1 };
  const n: Pose = { ...f, ...t };
  if (typeof el.animate !== "function") {
    setEl(el, n);
    return Promise.resolve();
  }
  let from = tf(f);
  let fo = f.o;
  if (el._a && el._a.playState === "running") {
    const cs = getComputedStyle(el);
    from = cs.transform === "none" ? from : cs.transform;
    fo = Number.isFinite(+cs.opacity) ? +cs.opacity : fo;
    el._a.cancel();
  }
  el._t = n;
  const a = (el._a = el.animate(
    [
      { transform: from, opacity: fo },
      { transform: tf(n), opacity: n.o },
    ],
    { duration: Math.max(0, ms), delay: Math.max(0, delay), easing: ease, fill: "both" },
  ));
  return a.finished.then(
    () => {
      if (el._a !== a) return;
      el.style.transform = tf(n);
      el.style.opacity = String(n.o);
      a.cancel();
      el._a = null;
    },
    () => undefined,
  );
}

function flipInnerEl(innerEl: HTMLDivElement | null | undefined, ms: number): Promise<void> {
  if (!innerEl || typeof innerEl.animate !== "function") {
    if (innerEl) innerEl.style.transform = "rotateY(0deg)";
    return Promise.resolve();
  }
  const anim = innerEl.animate([{ transform: "rotateY(180deg)" }, { transform: "rotateY(0deg)" }], {
    duration: Math.max(0, ms),
    easing: "cubic-bezier(.3,.7,.2,1)",
    fill: "forwards",
  });
  return anim.finished.then(
    () => {
      innerEl.style.transform = "rotateY(0deg)";
      anim.cancel();
    },
    () => undefined,
  );
}

function shineSweepEl(shineEl: HTMLDivElement | null | undefined, ms: number): void {
  if (!shineEl || typeof shineEl.animate !== "function") return;
  shineEl.animate([{ transform: "translateX(-120%)" }, { transform: "translateX(120%)" }], {
    duration: Math.max(0, ms),
    easing: "ease-out",
  });
}

function computeGeometry(vw: number, vh: number, cardCount: number): StageGeometry {
  const safeVw = Math.max(300, vw);
  const safeVh = Math.max(360, vh);
  const W = Math.max(
    88,
    Math.min(
      safeVw * 0.34,
      (safeVh * 0.94) / (CARD_ASPECT_RATIO + PACK_ASPECT_RATIO * PACK_TO_CARD_WIDTH_RATIO - 0.192),
      190,
    ),
  );
  const H = W * CARD_ASPECT_RATIO;
  const PW = W * PACK_TO_CARD_WIDTH_RATIO;
  const PH = PW * PACK_ASPECT_RATIO;
  const SH = PW * SEAL_HEIGHT_RATIO;
  const PY = (H - SH) / 2;
  const mouthRel = PY - PH / 2 + SH;
  const spreadFactor =
    cardCount <= 1
      ? 0
      : Math.min(cardCount >= 5 ? 0.46 : 0.58, Math.max(0.3, (safeVw * 0.78) / ((cardCount - 1) * W)));
  return { vw: safeVw, vh: safeVh, W, H, PW, PH, SH, PY, mouthRel, spreadFactor };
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

  const [stage, setStage] = useState<VideoRevealStage>(() => (startAtSummary ? "summary" : "animating"));
  const [selectedIndex, setSelectedIndex] = useState<number>(heroIndex);
  const [zoomedIdx, setZoomedIdx] = useState<number>(-1);
  const [heroShowcaseActive, setHeroShowcaseActive] = useState(false);
  const [busyAction, setBusyAction] = useState<"one" | "batch" | null>(null);
  const [errMsg, setErrMsg] = useState("");
  const [stageBox, setStageBox] = useState({ vw: 760, vh: 520 });
  const [measured, setMeasured] = useState(false);

  const geom = useMemo(() => computeGeometry(stageBox.vw, stageBox.vh, count), [stageBox.vw, stageBox.vh, count]);
  const geomRef = useRef<StageGeometry>(geom);
  geomRef.current = geom;

  const onHeroDoneRef = useRef(onHeroRevealed);
  onHeroDoneRef.current = onHeroRevealed;

  const reducedMotion = useMemo(
    () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true,
    [],
  );
  const kFactor = (turboMode ? 0.42 : 1) * (reducedMotion ? 0.4 : 1);
  const kRef = useRef(kFactor);
  kRef.current = kFactor;

  // Always read pulls through a ref inside the choreography so a new `pulls` array identity
  // (parent refetch / buyback / onHeroRevealed) never restarts the animation.
  const pullsRef = useRef(pulls);
  pullsRef.current = pulls;
  const pullsKey = useMemo(() => pulls.map((p) => p.pullId).join("|"), [pulls]);

  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const packRef = useRef<PoseEl>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const stayWRef = useRef<HTMLDivElement>(null);
  const tornWRef = useRef<HTMLDivElement>(null);
  const stayStripRef = useRef<HTMLDivElement>(null);
  const tornStripRef = useRef<HTMLDivElement>(null);
  const mouthRef = useRef<HTMLDivElement>(null);
  const sparkRef = useRef<HTMLDivElement>(null);
  const raysRef = useRef<HTMLDivElement>(null);
  const ringRef = useRef<HTMLDivElement>(null);
  const flashRef = useRef<HTMLDivElement>(null);

  const cardEls = useRef<Array<PoseEl | null>>([]);
  const tiltRefs = useRef<Array<HTMLDivElement | null>>([]);
  const innerRefs = useRef<Array<HTMLDivElement | null>>([]);
  const holoRefs = useRef<Array<HTMLDivElement | null>>([]);
  const shineRefs = useRef<Array<HTMLDivElement | null>>([]);

  const genRef = useRef(0);
  const liveRef = useRef(false);
  const busyRef = useRef(false);
  const selRef = useRef(-1);
  const tiltStateRef = useRef<{
    active: boolean;
    idx: number;
    px: number | null;
    py: number | null;
    raf: number;
  }>({ active: false, idx: -1, px: null, py: null, raf: 0 });
  const particlesRef = useRef<SparkParticle[]>([]);
  const particlesActiveRef = useRef(false);
  const particleRafRef = useRef(0);

  const zb = useCallback((i: number) => 11 + i, []);

  const fanPose = useCallback((i: number, g: StageGeometry = geomRef.current): Pose => {
    const mid = (count - 1) / 2;
    const delta = i - mid;
    if (count === 1) return { x: 0, y: 0, r: 0, s: 1.05, o: 1 };
    const dx = g.W * g.spreadFactor;
    return {
      x: delta * dx,
      y: Math.abs(delta) * g.W * 0.05,
      r: delta * (count >= 5 ? 6.2 : 7),
      s: 1,
      o: 1,
    };
  }, [count]);

  // Measure container dynamically & apply Cosmo Zoo's exact n=16 tear polygon clipPaths
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setMeasured(true);
        setStageBox((prev) =>
          Math.abs(prev.vw - rect.width) < 1 && Math.abs(prev.vh - rect.height) < 1
            ? prev
            : { vw: rect.width, vh: rect.height },
        );
      }
    };
    updateSize();
    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => ro.disconnect();
    }
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  useLayoutEffect(() => {
    const { vw, vh, PW, PH, SH, mouthRel } = geom;
    const cv = canvasRef.current;
    if (cv) {
      const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
      cv.width = Math.round(vw * dpr);
      cv.height = Math.round(vh * dpr);
    }
    const n = 16;
    const j = PW * 0.014;
    const pl: string[] = [];
    for (let i = 0; i <= n; i++) {
      pl.push(`${((PW * i) / n).toFixed(2)}px ${(SH + (i % 2 ? j : -j)).toFixed(2)}px`);
    }
    const bodyClip = `polygon(${pl.join(",")},${PW.toFixed(2)}px ${PH.toFixed(2)}px,0px ${PH.toFixed(2)}px)`;
    const revClip = `polygon(0px 0px,${PW.toFixed(2)}px 0px,${pl.slice().reverse().join(",")})`;
    if (bodyRef.current) bodyRef.current.style.clipPath = bodyClip;
    if (stayStripRef.current) stayStripRef.current.style.clipPath = revClip;
    if (tornStripRef.current) tornStripRef.current.style.clipPath = revClip;

    const my = vh / 2 + mouthRel;
    if (raysRef.current) raysRef.current.style.top = `${my.toFixed(1)}px`;
    if (ringRef.current) {
      ringRef.current.style.top = `${my.toFixed(1)}px`;
      ringRef.current.style.width = `${PW}px`;
      ringRef.current.style.height = `${PW}px`;
      ringRef.current.style.margin = `${(-PW / 2).toFixed(1)}px 0 0 ${(-PW / 2).toFixed(1)}px`;
    }
  }, [geom]);

  // 2D canvas particle burst system
  const spawnSparks = useCallback((x: number, y: number, n: number, hue: number, speedScale = 1) => {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283;
      const v = speedScale * (2 + Math.random() * 8);
      particlesRef.current.push({
        x,
        y,
        vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 1,
        l: 1,
        d: 0.01 + Math.random() * 0.02,
        h: hue + Math.random() * 70,
        r: 1 + Math.random() * 2.6,
      });
    }
    if (!particlesActiveRef.current) {
      particlesActiveRef.current = true;
      const tick = () => {
        const cv = canvasRef.current;
        const ctx = cv?.getContext("2d");
        if (!cv || !ctx) {
          particlesActiveRef.current = false;
          return;
        }
        const dpr = typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1;
        ctx.clearRect(0, 0, cv.width, cv.height);
        particlesRef.current = particlesRef.current.filter((p) => p.l > 0);
        for (const p of particlesRef.current) {
          p.x += p.vx;
          p.y += p.vy;
          p.vx *= 0.97;
          p.vy = p.vy * 0.97 + 0.05;
          p.l -= p.d;
          ctx.globalAlpha = Math.max(p.l, 0);
          ctx.fillStyle = `hsl(${p.h} 100% 75%)`;
          ctx.beginPath();
          ctx.arc(p.x * dpr, p.y * dpr, p.r * dpr, 0, 6.283);
          ctx.fill();
        }
        if (particlesRef.current.length > 0) {
          particleRafRef.current = requestAnimationFrame(tick);
        } else {
          particlesActiveRef.current = false;
        }
      };
      particleRafRef.current = requestAnimationFrame(tick);
    }
  }, []);

  // Interactive 3D tilt loop driven by pointermove (rare+ cards during finale or zoom)
  const stopTilt = useCallback(() => {
    const ts = tiltStateRef.current;
    ts.active = false;
    if (ts.raf) cancelAnimationFrame(ts.raf);
    ts.raf = 0;
    if (ts.idx >= 0) {
      const tiltEl = tiltRefs.current[ts.idx];
      const holoEl = holoRefs.current[ts.idx];
      if (tiltEl) tiltEl.style.transform = "";
      holoEl?.style.removeProperty("--hx");
    }
    ts.idx = -1;
  }, []);

  const startTilt = useCallback(
    (idx: number) => {
      if (reducedMotion || idx < 0) return;
      stopTilt();
      const ts = tiltStateRef.current;
      ts.active = true;
      ts.idx = idx;
      ts.px = null;
      ts.py = null;
      const loop = (t: number) => {
        if (!ts.active) return;
        const tiltEl = tiltRefs.current[idx];
        const holoEl = holoRefs.current[idx];
        if (!tiltEl) return;
        const x = ts.px === null ? Math.sin(t / 700) * 0.18 : ts.px;
        const y = ts.py === null ? Math.cos(t / 900) * 0.12 : ts.py;
        tiltEl.style.transform = `rotateY(${(x * 26).toFixed(2)}deg) rotateX(${(-y * 26).toFixed(2)}deg)`;
        holoEl?.style.setProperty("--hx", `${(50 + x * 110).toFixed(1)}%`);
        ts.raf = requestAnimationFrame(loop);
      };
      ts.raf = requestAnimationFrame(loop);
    },
    [reducedMotion, stopTilt],
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (tiltStateRef.current.active) {
        tiltStateRef.current.px = e.clientX / window.innerWidth - 0.5;
        tiltStateRef.current.py = e.clientY / window.innerHeight - 0.5;
      }
    };
    window.addEventListener("pointermove", onMove);
    return () => {
      window.removeEventListener("pointermove", onMove);
      stopTilt();
      if (particleRafRef.current) cancelAnimationFrame(particleRafRef.current);
    };
  }, [stopTilt]);

  const applyFan = useCallback(
    (hv: number, ms = 300) => {
      const g = geomRef.current;
      for (let i = 0; i < count; i++) {
        const cardEl = cardEls.current[i];
        if (!cardEl) continue;
        const f = fanPose(i, g);
        let dx = 0;
        let dy = 0;
        if (hv >= 0 && count > 1) {
          if (i === hv) dy = -g.H * 0.1;
          else dx = (i < hv ? -1 : 1) * g.W * 0.12;
        }
        void toEl(cardEl, { x: f.x + dx, y: f.y + dy, r: f.r, s: i === hv ? 1.06 : f.s, o: 1 }, ms);
      }
    },
    [count, fanPose],
  );

  const deselectCard = useCallback(() => {
    if (selRef.current < 0) return;
    const prevIdx = selRef.current;
    const prevCard = cardEls.current[prevIdx];
    selRef.current = -1;
    setZoomedIdx(-1);
    busyRef.current = true;
    stopTilt();
    applyFan(-1, 700 * kRef.current);
    window.setTimeout(() => {
      if (prevCard) prevCard.style.zIndex = String(zb(prevIdx));
      busyRef.current = false;
    }, Math.round(700 * kRef.current));
  }, [applyFan, stopTilt, zb]);

  const selectCard = useCallback(
    (i: number) => {
      if (selRef.current >= 0 && selRef.current !== i) {
        const prevIdx = selRef.current;
        const prevCard = cardEls.current[prevIdx];
        if (prevCard) prevCard.style.zIndex = String(zb(prevIdx));
        stopTilt();
      }
      const g = geomRef.current;
      selRef.current = i;
      setSelectedIndex(i);
      setZoomedIdx(i);
      busyRef.current = true;
      const cEl = cardEls.current[i];
      if (cEl) cEl.style.zIndex = "30";

      for (let j = 0; j < count; j++) {
        if (j === i) continue;
        const oEl = cardEls.current[j];
        if (!oEl) continue;
        const f = fanPose(j, g);
        const d = Math.abs(j - i);
        const dir = j < i ? -1 : 1;
        oEl.style.zIndex = String(zb(j));
        void toEl(
          oEl,
          { x: dir * (g.W * 0.8 + d * g.W * 0.14), y: f.y * 0.4, r: dir * 6, s: 0.8, o: 0.4 },
          650,
        );
      }
      void toEl(cEl, { x: 0, y: 0, r: 0, s: 1.48, o: 1 }, 750).then(() => {
        busyRef.current = false;
      });
      startTilt(i);
    },
    [count, fanPose, startTilt, stopTilt, zb],
  );

  // Escape & backdrop click deselect zoomed card cleanly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busyRef.current) deselectCard();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [deselectCard]);

  // Core Cosmo Zoo sequence runner
  useEffect(() => {
    if (!measured) return; // wait for the real stage size, otherwise the sequence uses the 760x520 placeholder geometry
    const my = ++genRef.current;
    const K = kRef.current;
    const g = geomRef.current;
    const heroNow = pullsRef.current[heroIndex];
    const packMeta = resolvePackVisual(machine.config.id, machine.config);
    const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, Math.max(0, ms * K)));

    const cancelAllAnimNodes = () => {
      const nodes: Array<Element | null | undefined> = [
        packRef.current,
        tornWRef.current,
        stayWRef.current,
        mouthRef.current,
        sparkRef.current,
        raysRef.current,
        ringRef.current,
        flashRef.current,
      ];
      for (const n of nodes) {
        n?.getAnimations?.().forEach((a) => a.cancel());
      }
      for (let i = 0; i < count; i++) {
        cardEls.current[i]?.getAnimations?.().forEach((a) => a.cancel());
        innerRefs.current[i]?.getAnimations?.().forEach((a) => a.cancel());
        shineRefs.current[i]?.getAnimations?.().forEach((a) => a.cancel());
      }
    };

    const resetVisuals = () => {
      cancelAllAnimNodes();
      stopTilt();
      particlesRef.current = [];
      liveRef.current = false;
      busyRef.current = false;
      selRef.current = -1;
      setZoomedIdx(-1);
      setHeroShowcaseActive(false);

      if (packRef.current) {
        setEl(packRef.current, { x: 0, y: 0, r: 0, s: 1, o: 1 });
        packRef.current._a = null;
        packRef.current.style.visibility = "";
      }
      if (stayWRef.current) stayWRef.current.style.clipPath = "inset(0 0 0 0px)";
      if (tornWRef.current) {
        tornWRef.current.style.clipPath = "inset(0 100% 0 0)";
        tornWRef.current.style.transform = "";
        tornWRef.current.style.opacity = "1";
        tornWRef.current.style.transformOrigin = "0 0";
      }
      if (mouthRef.current) mouthRef.current.style.opacity = "0";
      if (sparkRef.current) sparkRef.current.style.opacity = "0";
      if (raysRef.current) raysRef.current.style.opacity = "0";
      if (ringRef.current) ringRef.current.style.opacity = "0";
      if (flashRef.current) flashRef.current.style.opacity = "0";

      for (let i = 0; i < count; i++) {
        const cEl = cardEls.current[i];
        const iEl = innerRefs.current[i];
        if (cEl) {
          cEl.style.zIndex = String(i + 1);
          setEl(cEl, { x: 0, y: g.PY, r: 0, s: 1, o: 0 });
        }
        if (iEl) {
          iEl.style.transform = "rotateY(180deg)";
        }
      }
    };

    resetVisuals();

    if (startAtSummary) {
      if (packRef.current) {
        setEl(packRef.current, { x: 0, y: g.PH, r: 0, s: 1, o: 0 });
        packRef.current.style.visibility = "hidden";
      }
      for (let i = 0; i < count; i++) {
        const cEl = cardEls.current[i];
        const iEl = innerRefs.current[i];
        if (cEl) cEl.style.zIndex = String(zb(i));
        if (iEl) iEl.style.transform = "rotateY(0deg)";
        setEl(cEl, fanPose(i, g));
      }
      setSelectedIndex(heroIndex);
      setStage("summary");
      liveRef.current = true;
      return;
    }

    setStage("animating");

    const tornT = (t: number) =>
      `translateY(${(-geomRef.current.SH * 0.55 * t).toFixed(2)}px) rotate(${(30 * Math.pow(t, 0.6)).toFixed(2)}deg)`;

    const tearTo = (t: number, cx: number, cy: number) => {
      const g = geomRef.current;
      const f = t * g.PW;
      if (stayWRef.current) stayWRef.current.style.clipPath = `inset(0 0 0 ${f.toFixed(2)}px)`;
      if (tornWRef.current) {
        tornWRef.current.style.clipPath = `inset(0 ${(g.PW - f).toFixed(2)}px 0 0)`;
        tornWRef.current.style.transformOrigin = `${f.toFixed(2)}px ${g.SH.toFixed(2)}px`;
        tornWRef.current.style.transform = tornT(t);
      }
      if (sparkRef.current) {
        sparkRef.current.style.opacity = t > 0 && t < 1 ? "1" : "0";
        sparkRef.current.style.transform = `translate(${f.toFixed(2)}px, ${g.SH.toFixed(2)}px)`;
      }
      if (mouthRef.current) {
        mouthRef.current.style.opacity = String(Math.min(0.85, t * 1.1));
      }
      if (Math.random() < 0.8) {
        spawnSparks(cx - g.PW / 2 + f, cy + g.PY - g.PH / 2 + g.SH, 2, packMeta.sparkHue, 0.5);
      }
    };

    const runSequence = async () => {
      const gg = geomRef.current;
      const cx = gg.vw / 2;
      const cy = gg.vh / 2;
      const mouthRel = gg.mouthRel;

      // 1. Short poise + Pack wobble
      await wait(260);
      if (my !== genRef.current) return;

      soundEngine.playPackTear();
      if (packRef.current?.animate) {
        await packRef.current.animate(
          [
            { transform: tf(packRef.current._t ?? { x: 0, y: 0, r: 0, s: 1, o: 1 }) },
            { transform: "rotate(-2.2deg)" },
            { transform: "rotate(2.2deg)" },
            { transform: "rotate(-2.6deg) scale(1.01)" },
            { transform: "rotate(2.6deg) scale(1.015)" },
            { transform: "rotate(0deg) scale(1.02)" },
          ],
          { duration: Math.max(0, 800 * K) },
        ).finished.catch(() => undefined);
      }
      if (my !== genRef.current) return;
      setEl(packRef.current, { x: 0, y: 0, r: 0, s: 1.02, o: 1 });

      // 2. Progressive left-to-right tear across the top foil strip
      const tearDur = 1100 * K;
      await new Promise<void>((res) => {
        const s0 = performance.now();
        const frame = (now: number) => {
          if (my !== genRef.current) return res();
          const p = tearDur <= 0 ? 1 : Math.min(1, (now - s0) / tearDur);
          const ease = p * p * (3 - 2 * p);
          tearTo(ease, cx, cy);
          if (p < 1) requestAnimationFrame(frame);
          else res();
        };
        requestAnimationFrame(frame);
      });
      if (my !== genRef.current) return;

      // 3. Fling torn strip right + burst FX + sound
      if (tornWRef.current?.animate) {
        tornWRef.current.animate(
          [
            { transform: tornT(1), opacity: 1 },
            {
              transform: `translate(${(gg.PW * 1.3).toFixed(1)}px, ${(-gg.PH * 0.12).toFixed(1)}px) rotate(75deg) scale(0.5)`,
              opacity: 0,
            },
          ],
          { duration: Math.max(0, 520 * K), easing: "cubic-bezier(.5,0,.9,.6)", fill: "forwards" },
        );
      }
      if (sparkRef.current) sparkRef.current.style.opacity = "0";
      mouthRef.current?.animate?.(
        [{ opacity: 0.85 }, { opacity: 1, offset: 0.2 }, { opacity: 0 }],
        { duration: Math.max(0, 1100 * K), fill: "forwards", easing: "ease-out" },
      );
      raysRef.current?.animate?.(
        [
          { opacity: 0, transform: "scale(0.3) rotate(0deg)" },
          { opacity: 1, transform: "scale(0.8) rotate(10deg)", offset: 0.3 },
          { opacity: 0, transform: "scale(1.3) rotate(24deg)" },
        ],
        { duration: Math.max(0, 1500 * K), easing: "ease-out" },
      );
      ringRef.current?.animate?.(
        [
          { opacity: 0.9, transform: "scale(0.6)" },
          { opacity: 0, transform: "scale(2.6)" },
        ],
        { duration: Math.max(0, 900 * K), easing: "ease-out" },
      );
      soundEngine.playPackBurst();
      spawnSparks(cx, cy + mouthRel, 100, packMeta.sparkHue);
      await wait(250);
      if (my !== genRef.current) return;

      // 4. Cards slide straight out of torn mouth
      const yOut = mouthRel - 0.5 * gg.H - 8;
      const mid = (count - 1) / 2;
      for (let i = 0; i < count; i++) {
        const delta = i - mid;
        void toEl(
          cardEls.current[i],
          { x: delta * gg.PW * 0.015, y: yOut, r: delta * 2, s: 1, o: 1 },
          760 * K,
          "cubic-bezier(.25,.8,.3,1)",
          i * 90 * K,
        );
        window.setTimeout(() => {
          if (my === genRef.current) soundEngine.playReelTick(0.45 + i * 0.12);
        }, Math.round(i * 90 * K));
      }
      await wait(760 + Math.max(0, count - 1) * 90 + 120);
      if (my !== genRef.current) return;

      // 5. Pack drops away while cards fan out smoothly
      for (let i = 0; i < count; i++) {
        const cEl = cardEls.current[i];
        if (cEl) cEl.style.zIndex = String(zb(i));
      }
      void toEl(packRef.current, { y: gg.PH * 0.95, o: 0 }, 850 * K, "cubic-bezier(.5,0,.85,.35)").then(() => {
        if (my === genRef.current && packRef.current) packRef.current.style.visibility = "hidden";
      });
      await Promise.all(
        Array.from({ length: count }, (_, i) =>
          toEl(cardEls.current[i], fanPose(i, gg), 900 * K, "cubic-bezier(.2,.9,.3,1.15)", (150 + i * 70) * K),
        ),
      );
      if (my !== genRef.current) return;

      await wait(450);
      if (my !== genRef.current) return;

      // 6. Sequential reveal of cards 0 .. count - 2
      for (let i = 0; i < count - 1; i++) {
        if (my !== genRef.current) return;
        const cEl = cardEls.current[i];
        const f = fanPose(i, gg);
        void toEl(cEl, { y: f.y - gg.H * 0.1, s: 1.08 }, 240 * K);
        await wait(120);
        if (my !== genRef.current) return;
        soundEngine.playCardChime(i);
        void flipInnerEl(innerRefs.current[i], 620 * K);
        await wait(330);
        if (my !== genRef.current) return;
        shineSweepEl(shineRefs.current[i], 700 * K);
        await toEl(cEl, { y: f.y, s: f.s }, 320 * K);
        await wait(180);
      }

      if (count > 1) {
        await wait(450);
        if (my !== genRef.current) return;
      }

      // 7. Hero Finale (final/highest card — always executes even for 1-card pack!)
      const heroEl = cardEls.current[heroIndex];
      const hTier = heroNow ? RARITY_TIER[heroNow.card.rarity] : 0;
      if (heroEl) heroEl.style.zIndex = "30";
      for (let i = 0; i < count - 1; i++) {
        void toEl(cardEls.current[i], { o: 0.28, s: 0.9 }, 700 * K);
      }
      soundEngine.playHeroCharge();
      await toEl(heroEl, { x: 0, y: 0, r: 0, s: 1.48, o: 1 }, 1000 * K, "cubic-bezier(.3,.8,.2,1)");
      if (my !== genRef.current) return;

      await wait(500);
      if (my !== genRef.current) return;

      setHeroShowcaseActive(true);
      soundEngine.playCardFlip();
      void flipInnerEl(innerRefs.current[heroIndex], 800 * K);
      await wait(430);
      if (my !== genRef.current) return;

      if (flashRef.current?.animate) {
        const peakOpacity = hTier >= 2 ? 1 : 0.28;
        flashRef.current.animate(
          [{ opacity: 0 }, { opacity: peakOpacity, offset: 0.25 }, { opacity: 0 }],
          { duration: Math.max(0, 1000 * K), easing: "ease-out" },
        );
      }
      if (hTier >= 2) {
        spawnSparks(cx, cy, 160, 40);
        spawnSparks(cx, cy, 100, 280);
      } else {
        spawnSparks(cx, cy, 35, packMeta.sparkHue, 0.7);
      }
      if (heroNow) {
        soundEngine.playStatReveal(heroNow.card.rarity);
      }
      await wait(500);
      if (my !== genRef.current) return;
      shineSweepEl(shineRefs.current[heroIndex], 700 * K);
      startTilt(heroIndex);

      await wait(2400);
      if (my !== genRef.current) return;

      // Settle back into interactive fan
      stopTilt();
      setHeroShowcaseActive(false);
      for (let i = 0; i < count - 1; i++) {
        void toEl(cardEls.current[i], { o: 1, s: 1 }, 700 * K);
      }
      await toEl(heroEl, fanPose(heroIndex, gg), 900 * K, "cubic-bezier(.3,.8,.2,1)");
      if (my !== genRef.current) return;
      if (heroEl) heroEl.style.zIndex = String(zb(heroIndex));

      liveRef.current = true;
      setSelectedIndex(heroIndex);
      setStage("summary");
      onHeroDoneRef.current();
    };

    void runSequence();

    return () => {
      genRef.current++;
      cancelAllAnimNodes();
      stopTilt();
    };
  }, [measured, count, fanPose, heroIndex, pullsKey, machine.config.id, spawnSparks, startAtSummary, startTilt, stopTilt, turboMode, zb]);

  const handleSkip = () => {
    soundEngine.playClick();
    genRef.current++;
    stopTilt();
    setHeroShowcaseActive(false);
    particlesRef.current = [];
    const g = geomRef.current;

    if (packRef.current) {
      packRef.current.getAnimations?.().forEach((a) => a.cancel());
      setEl(packRef.current, { x: 0, y: g.PH, r: 0, s: 1, o: 0 });
      packRef.current.style.visibility = "hidden";
    }
    [tornWRef.current, stayWRef.current, mouthRef.current, sparkRef.current, raysRef.current, ringRef.current, flashRef.current]
      .forEach((n) => n?.getAnimations?.().forEach((a) => a.cancel()));
    if (sparkRef.current) sparkRef.current.style.opacity = "0";
    if (mouthRef.current) mouthRef.current.style.opacity = "0";

    for (let i = 0; i < count; i++) {
      const cEl = cardEls.current[i];
      const iEl = innerRefs.current[i];
      cEl?.getAnimations?.().forEach((a) => a.cancel());
      iEl?.getAnimations?.().forEach((a) => a.cancel());
      if (cEl) cEl.style.zIndex = String(zb(i));
      if (iEl) iEl.style.transform = "rotateY(0deg)";
      setEl(cEl, fanPose(i, g));
    }
    liveRef.current = true;
    busyRef.current = false;
    selRef.current = -1;
    setZoomedIdx(-1);
    setSelectedIndex(heroIndex);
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
    const sparkColor = machine.config.accentHex || MACHINE_SPARK_COLORS[machine.config.id] || "#C7F284";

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

  return (
    <div
      className="relative w-full flex flex-col items-center justify-center"
      data-turbo={turboMode ? "true" : "false"}
      style={{ "--hero-glow": heroColor, "--pack-accent": sparkColor } as CSSProperties}
    >
      {/* Top-right Skip button during progressive tear & reveal */}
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
        {/* Progressive Tear & Fan Stage */}
        <div
          ref={stageRef}
          data-testid="combo-card-fan"
          onClick={(e) => {
            if (selRef.current >= 0 && !busyRef.current && !(e.target as HTMLElement).closest(".combo-card-node")) {
              deselectCard();
            }
          }}
          className="relative w-full overflow-visible select-none"
          style={{ height: "clamp(490px, 76vh, 760px)" }}
        >
          {/* Clipped FX Layer for rays / ring / flash so burst stays clean inside stage card */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden rounded-2xl">
            <div ref={raysRef} className="cz-rays" aria-hidden="true" />
            <div ref={ringRef} className="cz-ring" aria-hidden="true" />
            <div ref={flashRef} className="cz-flash" aria-hidden="true" />
          </div>

          {/* Progressive-Tear 2.25:1 Foil Booster Pack */}
          <ProgressiveTearPack
            machineId={machine.config.id}
            packConfig={machine.config}
            priceUsdc={machine.config.packPriceUsdc * count}
            quantity={count}
            widthPx={geom.PW}
            heightPx={geom.PH}
            sealPx={geom.SH}
            offsetYPx={geom.PY}
            packRef={packRef}
            bodyRef={bodyRef}
            stayWRef={stayWRef}
            tornWRef={tornWRef}
            stayStripRef={stayStripRef}
            tornStripRef={tornStripRef}
            mouthRef={mouthRef}
            sparkRef={sparkRef}
          />

          {/* Emerging & Fanned Collector Cards */}
          {pulls.map((pull, idx) => {
            const isHero = idx === heroIndex;
            const isZoomed = zoomedIdx === idx;
            const isTiltActive =
              ((isHero && heroShowcaseActive) || isZoomed) && RARITY_TIER[pull.card.rarity] >= 2;
            const isRareActive = (isHero && heroShowcaseActive && RARITY_TIER[pull.card.rarity] >= 2) || isZoomed;

            return (
              <div
                key={pull.pullId}
                data-testid={`combo-card-${idx}`}
                ref={(el) => {
                  cardEls.current[idx] = el as PoseEl | null;
                }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!liveRef.current || busyRef.current) return;
                  soundEngine.playClick();
                  if (selRef.current === idx) deselectCard();
                  else selectCard(idx);
                }}
                onPointerEnter={() => {
                  if (liveRef.current && selRef.current < 0 && !busyRef.current) {
                    const node = cardEls.current[idx];
                    if (node) node.style.zIndex = "20";
                    applyFan(idx, 260);
                  }
                }}
                onPointerLeave={() => {
                  if (liveRef.current && selRef.current < 0 && !busyRef.current) {
                    const node = cardEls.current[idx];
                    if (node) node.style.zIndex = String(zb(idx));
                    applyFan(-1, 320);
                  }
                }}
                className={cn(
                  "combo-card-node absolute will-change-transform",
                  stage === "summary" && "cursor-pointer",
                )}
                style={{
                  left: `calc(50% - ${geom.W / 2}px)`,
                  top: `calc(50% - ${geom.H / 2}px)`,
                  width: `${geom.W}px`,
                  height: `${geom.H}px`,
                  perspective: "1000px",
                  opacity: startAtSummary ? 1 : 0,
                  zIndex: zb(idx),
                }}
              >
                <div
                  className="combo-tilt w-full h-full"
                  ref={(el) => {
                    tiltRefs.current[idx] = el;
                  }}
                >
                  <div className="flip-card-3d w-full h-full">
                    <div
                      className="flip-card-inner"
                      ref={(el) => {
                        innerRefs.current[idx] = el;
                      }}
                    >
                      {/* Back Face (Hidden once rotated to 0deg) */}
                      <div className="flip-face-back">
                        <SealPackCardBack edition={machine.config.theme} />
                      </div>

                      {/* Front Face */}
                      <div className="flip-face-front">
                        <CardSlab
                          card={pull.card}
                          slotIndex={pull.slotIndex}
                          compact={geom.W < 150}
                          interactive={false}
                        />
                        {RARITY_TIER[pull.card.rarity] >= 2 && (
                          <div
                            aria-hidden="true"
                            className={cn("combo-holo", `holo-${pull.card.rarity}`, (isTiltActive || isRareActive) && "is-active")}
                            style={{ opacity: isRareActive ? 0.5 : isZoomed ? 0.35 : undefined }}
                            ref={(el) => {
                              holoRefs.current[idx] = el;
                            }}
                          />
                        )}
                        <div
                          aria-hidden="true"
                          className="pointer-events-none absolute inset-0 z-30 overflow-hidden rounded-[15px]"
                        >
                          <div
                            className="cz-shine"
                            ref={(el) => {
                              shineRefs.current[idx] = el;
                            }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}

          {/* Canvas Particle Burst Layer */}
          <canvas
            ref={canvasRef}
            className="pointer-events-none absolute inset-0 z-40 h-full w-full"
          />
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