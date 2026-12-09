import type { CSSProperties } from "react";
import type { MachineSummary } from "../services/api";
import { cn } from "../utils/cn";

type MachineId = MachineSummary["config"]["id"];

export type PackState = "idle" | "charge" | "tear" | "opened";

interface PackVisualTheme {
  art: string;
  shellBg: string;
  crimpBg: string;
  accent: string;
  secondary: string;
  light: string;
  deep: string;
  label: string;
  editionTag: string;
}

const PACK_VISUALS: Record<MachineId, PackVisualTheme> = {
  spark: {
    art: "/packs/spark.jpg",
    shellBg: "linear-gradient(155deg, #062825 0%, #0d4b42 36%, #0c7465 56%, #08302c 78%, #041918 100%)",
    crimpBg:
      "linear-gradient(180deg, #d9fff1 0%, #5ee9b5 38%, #0f766e 74%, #04302b 100%)",
    accent: "#34d399",
    secondary: "#22d3ee",
    light: "#b6fbe3",
    deep: "#0f9d78",
    label: "SPARK",
    editionTag: "CYBER RELICS",
  },
  nova: {
    art: "/packs/nova.jpg",
    shellBg: "linear-gradient(155deg, #081c3a 0%, #153e7a 36%, #2563eb 54%, #102a56 76%, #050f24 100%)",
    crimpBg:
      "linear-gradient(180deg, #e8f4ff 0%, #7cc4ff 38%, #1d4ed8 74%, #0a1840 100%)",
    accent: "#38bdf8",
    secondary: "#a78bfa",
    light: "#d4ecff",
    deep: "#2563eb",
    label: "NOVA",
    editionTag: "MECHA SERIES",
  },
  sovereign: {
    art: "/packs/sovereign.jpg",
    shellBg: "linear-gradient(155deg, #271604 0%, #6b3f07 34%, #d97706 52%, #522d04 75%, #160c02 100%)",
    crimpBg:
      "linear-gradient(180deg, #fff6d6 0%, #fcd34d 38%, #b45309 74%, #2c1604 100%)",
    accent: "#fbbf24",
    secondary: "#fde68a",
    light: "#fff1b8",
    deep: "#c2750a",
    label: "SOVEREIGN",
    editionTag: "GRAIL ARCHIVE",
  },
};

/* ---------------------------------------------------------------------------
 * Candy-sachet silhouette: serrated crimped teeth on the top & bottom, puffy
 * pillow sides, and a jagged tear line (TEAR_Y) used to split the pouch into a
 * flying "strip" and the open "body" when the pack is ripped.
 * ------------------------------------------------------------------------- */
const TOP_AMP = 2.0;
const TEAR_Y = 12.5;
const TEETH = 18;
const JAG_TEETH = 22;
const JAG_AMP = 1.15;

const fmt = (x: number, y: number) => `${x.toFixed(2)}% ${y.toFixed(2)}%`;

function edgeInset(y: number): number {
  const k = Math.sin(Math.PI * Math.min(1, Math.max(0, y / 100)));
  return 3.6 * (1 - Math.pow(k, 0.5));
}
const leftX = (y: number) => edgeInset(y);
const rightX = (y: number) => 100 - edgeInset(y);

function topTeeth(): string[] {
  const xl = leftX(0);
  const xr = rightX(0);
  const pts: string[] = [];
  for (let i = 0; i <= TEETH; i++) {
    pts.push(fmt(xl + ((xr - xl) * i) / TEETH, i % 2 === 0 ? 0 : TOP_AMP));
  }
  return pts;
}

function bottomTeeth(): string[] {
  const xl = leftX(100);
  const xr = rightX(100);
  const pts: string[] = [];
  for (let i = 0; i <= TEETH; i++) {
    pts.push(fmt(xr - ((xr - xl) * i) / TEETH, i % 2 === 0 ? 100 : 100 - TOP_AMP));
  }
  return pts;
}

function rightSide(y0: number, y1: number): string[] {
  const pts: string[] = [];
  for (let y = y0; y < y1; y += 3) pts.push(fmt(rightX(y), y));
  pts.push(fmt(rightX(y1), y1));
  return pts;
}

function leftSide(y1: number, y0: number): string[] {
  const pts: string[] = [];
  for (let y = y1; y > y0; y -= 3) pts.push(fmt(leftX(y), y));
  pts.push(fmt(leftX(y0), y0));
  return pts;
}

function jagEdge(): string[] {
  const xl = leftX(TEAR_Y);
  const xr = rightX(TEAR_Y);
  const pts: string[] = [];
  for (let i = 0; i <= JAG_TEETH; i++) {
    pts.push(fmt(xl + ((xr - xl) * i) / JAG_TEETH, TEAR_Y + (i % 2 === 0 ? -JAG_AMP : JAG_AMP)));
  }
  return pts;
}

const CLIP_FULL = `polygon(${[
  ...topTeeth(),
  ...rightSide(TOP_AMP, 100 - TOP_AMP),
  ...bottomTeeth(),
  ...leftSide(100 - TOP_AMP, TOP_AMP),
].join(", ")})`;

const CLIP_STRIP = `polygon(${[
  ...topTeeth(),
  ...rightSide(TOP_AMP, TEAR_Y),
  ...jagEdge().reverse(),
  ...leftSide(TEAR_Y, TOP_AMP),
].join(", ")})`;

const CLIP_BODY = `polygon(${[
  ...jagEdge(),
  ...rightSide(TEAR_Y, 100 - TOP_AMP),
  ...bottomTeeth(),
  ...leftSide(100 - TOP_AMP, TEAR_Y),
].join(", ")})`;

/** Same silhouette as the pouch; used to mask overlays (e.g. carousel depth shade). */
export const PACK_SILHOUETTE_CLIP = CLIP_FULL;

function PackFace({
  vis,
  machineId,
  priceUsdc,
  quantity,
  size,
  shimmer,
}: {
  vis: PackVisualTheme;
  machineId: MachineId;
  priceUsdc: number;
  quantity: number;
  size: "thumb" | "stage" | "rip";
  shimmer: boolean;
}) {
  const isThumb = size === "thumb";
  const isRip = size === "rip";

  const titleSize = isThumb ? "text-[11px]" : isRip ? "text-[35px]" : "text-[29px]";
  const subSize = isRip ? "text-[13px]" : "text-[11px]";

  const titleStyle: CSSProperties = {
    backgroundImage: `linear-gradient(180deg, #ffffff 0%, ${vis.light} 40%, ${vis.deep} 56%, ${vis.light} 100%)`,
    WebkitBackgroundClip: "text",
    backgroundClip: "text",
    color: "transparent",
    WebkitTextStroke: isThumb ? "0.4px rgba(0,0,0,0.7)" : "1.1px rgba(2,6,12,0.78)",
    filter: `drop-shadow(0 2px 0 rgba(0,0,0,0.65)) drop-shadow(0 0 10px ${vis.accent}88)`,
    transform: "skewX(-8deg)",
  };

  return (
    <div className="absolute inset-0 overflow-hidden" style={{ background: vis.shellBg }}>
      {/* Key art */}
      <img
        src={vis.art}
        alt=""
        draggable={false}
        className="absolute inset-0 h-full w-full object-cover select-none pointer-events-none"
        style={{ objectPosition: "50% 28%" }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "linear-gradient(180deg, rgba(0,0,0,0.22) 0%, transparent 26%, transparent 50%, rgba(2,6,10,0.82) 88%, rgba(2,6,10,0.92) 100%)",
        }}
      />

      {/* Crinkled mylar foil */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          mixBlendMode: "overlay",
          opacity: 0.95,
          backgroundImage: [
            "linear-gradient(104deg, transparent 0 8%, rgba(255,255,255,0.26) 11%, transparent 15% 31%, rgba(0,0,0,0.3) 36%, transparent 41% 58%, rgba(255,255,255,0.2) 63%, transparent 68% 84%, rgba(0,0,0,0.28) 90%, transparent 95%)",
            "linear-gradient(84deg, transparent 0 20%, rgba(255,255,255,0.14) 24%, transparent 29% 70%, rgba(255,255,255,0.16) 76%, transparent 80%)",
            "repeating-linear-gradient(0deg, rgba(255,255,255,0.04) 0 1px, transparent 1px 5px)",
          ].join(", "),
        }}
      />

      {/* Iridescent holo wash */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          mixBlendMode: "screen",
          opacity: 0.22,
          backgroundImage: `linear-gradient(118deg, transparent 18%, ${vis.accent} 36%, ${vis.secondary} 50%, #ffffff 56%, transparent 78%)`,
        }}
      />

      {/* Pillow puff shading on the sides */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "linear-gradient(90deg, rgba(0,0,0,0.62) 0%, rgba(0,0,0,0) 13%, rgba(0,0,0,0) 87%, rgba(0,0,0,0.62) 100%)",
        }}
      />

      {/* Top crimp */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-0"
        style={{
          height: "7.5%",
          backgroundImage: `repeating-linear-gradient(90deg, rgba(255,255,255,0.6) 0 1.3px, rgba(0,0,0,0.38) 1.3px 3.4px), ${vis.crimpBg}`,
          boxShadow: "inset 0 -1px 0 rgba(0,0,0,0.45)",
        }}
      />

      {/* Bottom crimp */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0"
        style={{
          height: "7.5%",
          backgroundImage: `repeating-linear-gradient(90deg, rgba(255,255,255,0.6) 0 1.3px, rgba(0,0,0,0.38) 1.3px 3.4px), ${vis.crimpBg}`,
          boxShadow: "inset 0 1px 0 rgba(0,0,0,0.45)",
        }}
      />

      {/* Brand row */}
      {!isThumb && (
        <div className="absolute inset-x-[9%] flex items-center justify-between" style={{ top: "9.2%" }}>
          <span className="mono text-[8.5px] font-bold tracking-[0.2em] text-white/85 drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)]">
            SEALPACK
          </span>
          <span
            className="mono rounded-[5px] px-1.5 py-[1px] text-[8px] font-bold tracking-wider"
            style={{
              background: "rgba(0,0,0,0.55)",
              color: vis.accent,
              border: `1px solid ${vis.accent}66`,
            }}
          >
            {quantity > 1 ? `${quantity} SLABS` : "1 SLAB"}
          </span>
        </div>
      )}

      {/* Title plaque */}
      <div
        className="absolute inset-x-[8%] flex flex-col items-center"
        style={{ bottom: isThumb ? "10%" : "10.5%" }}
      >
        <div
          className={cn("font-black italic uppercase leading-[0.92] tracking-[-0.02em]", titleSize)}
          style={titleStyle}
        >
          {vis.label}
        </div>
        {!isThumb && (
          <div
            className={cn("mt-0.5 flex items-center gap-1.5 font-black italic tracking-[0.34em] text-white", subSize)}
            style={{ textShadow: `0 1px 0 rgba(0,0,0,0.8), 0 0 8px ${vis.accent}` }}
          >
            <span style={{ color: vis.accent }}>◆</span>
            <span>PACK</span>
            <span style={{ color: vis.accent }}>◆</span>
          </div>
        )}
        {!isThumb && (
          <div
            className="mono mt-1.5 w-full rounded-[3px] py-[2.5px] text-center text-[8px] font-bold tracking-[0.08em] text-white/90 uppercase whitespace-nowrap"
            style={{
              background: "linear-gradient(180deg, rgba(8,16,36,0.92), rgba(2,6,14,0.95))",
              border: `1px solid ${vis.accent}55`,
              boxShadow: `inset 0 1px 0 rgba(255,255,255,0.14), 0 0 10px ${vis.accent}33`,
            }}
          >
            {quantity > 1 ? `${quantity} graded cards` : "1 graded card"} · ${priceUsdc.toFixed(2)}
          </div>
        )}
      </div>

      {/* Glossy specular streak */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          mixBlendMode: "screen",
          opacity: 0.62,
          background:
            "linear-gradient(112deg, rgba(255,255,255,0.42) 0%, rgba(255,255,255,0.1) 18%, transparent 34%, transparent 70%, rgba(255,255,255,0.12) 92%)",
        }}
      />

      {shimmer && <div className="pack-shimmer-sweep" aria-hidden="true" data-machine={machineId} />}
    </div>
  );
}

export function FoilPackArt({
  machineId,
  priceUsdc,
  quantity = 1,
  size = "stage",
  shimmer = false,
  tearing = false,
  state,
  className,
}: {
  machineId: MachineId;
  priceUsdc: number;
  quantity?: number;
  size?: "thumb" | "stage" | "rip";
  shimmer?: boolean;
  /** @deprecated use state="tear" */
  tearing?: boolean;
  state?: PackState;
  className?: string;
}) {
  const vis = PACK_VISUALS[machineId] || PACK_VISUALS.spark;
  const resolvedState: PackState = state ?? (tearing ? "tear" : "idle");
  const isThumb = size === "thumb";
  const isRip = size === "rip";

  const dims = isThumb
    ? "w-[74px] h-[104px]"
    : isRip
      ? "w-[216px] h-[310px]"
      : "w-[178px] h-[256px]";

  const split = resolvedState === "tear" || resolvedState === "opened";
  const face = (
    <PackFace
      vis={vis}
      machineId={machineId}
      priceUsdc={priceUsdc}
      quantity={quantity}
      size={size}
      shimmer={shimmer && !split}
    />
  );

  return (
    <div
      className={cn(
        "pack-sachet relative select-none",
        resolvedState === "tear" && "is-tearing",
        resolvedState === "opened" && "is-opened",
        resolvedState === "charge" && "is-charging",
        dims,
        className,
      )}
      style={{ "--pack-accent": vis.accent, "--pack-secondary": vis.secondary } as CSSProperties}
    >
      {!split && (
        <div className="absolute inset-0" style={{ clipPath: CLIP_FULL }}>
          {face}
        </div>
      )}

      {split && (
        <>
          {/* Light spilling out of the freshly torn mouth */}
          <div
            aria-hidden="true"
            className="pack-mouth-glow absolute z-[4]"
            style={{ top: `${TEAR_Y - 5}%`, left: "7%", right: "7%", height: "12%" }}
          />

          <div className="absolute inset-0 z-[2]" style={{ clipPath: CLIP_BODY }}>
            {face}
          </div>

          {/* Flap: lifts ~9deg during the tear, then is flung away when the pack is opened */}
          <div
            className={cn(
              "absolute inset-0 z-[5]",
              resolvedState === "tear" ? "pack-strip-lift" : "pack-strip-fly",
            )}
            style={{ clipPath: CLIP_STRIP, transformOrigin: `100% ${TEAR_Y}%` }}
          >
            {face}
          </div>

          {resolvedState === "tear" && (
            <div
              aria-hidden="true"
              className="pack-tear-line absolute z-[6]"
              style={{ top: `${TEAR_Y - 0.6}%`, left: "-5%", right: "-5%" }}
            />
          )}
        </>
      )}
    </div>
  );
}
