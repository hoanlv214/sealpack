import type { CSSProperties, RefObject } from "react";
import type { MachineSummary } from "../services/api";
import { cn } from "../utils/cn";

type MachineId = MachineSummary["config"]["id"];

export type PackState = "idle" | "charge" | "tear" | "opened";

/** Shared Card -> Booster Pack proportionality constants (matching Cosmo Zoo 2.25:1 geometry). */
export const CARD_ASPECT_RATIO = 1.6; // 5 / 8 vertical graded slab ratio
export const PACK_TO_CARD_WIDTH_RATIO = 1.2; // PW = W * 1.2 (pack cleanly encloses card)
export const PACK_ASPECT_RATIO = 2.25; // PH = PW * 2.25
export const SEAL_HEIGHT_RATIO = 0.16; // SH = PW * 0.16 (~7.111% of PH)

export interface PackVisualTheme {
  art: string;
  shellBg: string;
  crimpBg: string;
  accent: string;
  secondary: string;
  glow: string;
  deep: string;
  titleGradient: string;
  sparkHue: number;
  label: string;
}

export const PACK_VISUALS: Record<string, PackVisualTheme> = {
  spark: {
    art: "/packs/spark.jpg",
    shellBg: "linear-gradient(150deg, #063834 0%, #072226 54%, #040d10 100%)",
    crimpBg: "linear-gradient(180deg, #dcfff7 0%, #5ce8c6 30%, #107668 72%, #041d1c 100%)",
    accent: "#4ff4d6",
    secondary: "#c8fff4",
    glow: "#00f0c8",
    deep: "#05332f",
    titleGradient: "linear-gradient(180deg, #ffffff 12%, #b5fff2 54%, #31cfaf 95%)",
    sparkHue: 168,
    label: "SPARK",
  },
  nova: {
    art: "/packs/nova.jpg",
    shellBg: "linear-gradient(150deg, #132c5c 0%, #111635 55%, #070a18 100%)",
    crimpBg: "linear-gradient(180deg, #eaf5ff 0%, #86beff 30%, #4b5dd6 72%, #0d1230 100%)",
    accent: "#72d4ff",
    secondary: "#dcd7ff",
    glow: "#4c7eff",
    deep: "#131c4a",
    titleGradient: "linear-gradient(180deg, #ffffff 12%, #cfe4ff 54%, #6c8bff 95%)",
    sparkHue: 222,
    label: "NOVA",
  },
  sovereign: {
    art: "/packs/sovereign.jpg",
    shellBg: "linear-gradient(150deg, #3c260a 0%, #191209 54%, #070706 100%)",
    crimpBg: "linear-gradient(180deg, #fff6da 0%, #f1c76b 30%, #98631a 72%, #1d1105 100%)",
    accent: "#f3c56c",
    secondary: "#fff0c8",
    glow: "#ffb429",
    deep: "#362006",
    titleGradient: "linear-gradient(180deg, #fffbe8 12%, #fcd887 54%, #c2801f 95%)",
    sparkHue: 42,
    label: "SOVEREIGN",
  },
};

export function resolvePackVisual(
  machineId: string,
  packConfig?: Partial<MachineSummary["config"]>,
): PackVisualTheme {
  const preset = PACK_VISUALS[machineId];
  const custom = packConfig?.packVisual;
  if (preset && !custom && !packConfig?.packArtUrl) {
    return preset;
  }
  const accent = custom?.accent || packConfig?.accentHex || preset?.accent || "#C7F284";
  const label =
    custom?.label ||
    (packConfig?.name ? packConfig.name.replace(/\s+pack$/i, "").toUpperCase() : preset?.label || machineId.toUpperCase());
  const art = custom?.artUrl || packConfig?.packArtUrl || preset?.art || "/packs/spark.jpg";
  return {
    art,
    shellBg: custom?.shellBg || preset?.shellBg || `linear-gradient(150deg, ${accent}33 0%, #0b141c 56%, #05080b 100%)`,
    crimpBg: custom?.crimpBg || preset?.crimpBg || `linear-gradient(180deg, #ffffff 0%, ${accent} 38%, #0c1720 88%)`,
    accent,
    secondary: custom?.secondary || preset?.secondary || "#e2f8ff",
    glow: custom?.glow || preset?.glow || accent,
    deep: custom?.deep || preset?.deep || "#0b141c",
    titleGradient:
      custom?.titleGradient || preset?.titleGradient || `linear-gradient(180deg, #ffffff 12%, ${accent} 78%)`,
    sparkHue: custom?.sparkHue ?? preset?.sparkHue ?? 168,
    label,
  };
}

/* ---------------------------------------------------------------------------
 * Tall angular foil booster silhouette (exact 2.25:1 height:width):
 * sharp flared top/bottom crimped flanges (7.11%), pinched shoulder waist,
 * taut sides, and a jagged tear line aligned at TEAR_Y = 7.11%.
 * ------------------------------------------------------------------------- */
const TOP_AMP = 0.95;
const TEAR_Y = (SEAL_HEIGHT_RATIO / PACK_ASPECT_RATIO) * 100; // 7.111%
const TEETH = 24;
const JAG_TEETH = 20;
const JAG_AMP = 1.05;

const fmt = (x: number, y: number) => `${x.toFixed(2)}% ${y.toFixed(2)}%`;

function edgeInset(y: number): number {
  const clamped = Math.min(100, Math.max(0, y));
  // Crimped top & bottom seal flanges flare crisply to 0% outer corners
  if (clamped <= TEAR_Y || clamped >= 100 - TEAR_Y) return 0;
  // Crisp angular shoulder pinch below top crimp and above bottom crimp
  if (clamped < 11.2) {
    const t = (clamped - TEAR_Y) / (11.2 - TEAR_Y);
    return 2.6 * Math.pow(t, 0.72);
  }
  if (clamped > 88.8) {
    const t = (100 - TEAR_Y - clamped) / (11.2 - TEAR_Y);
    return 2.6 * Math.pow(t, 0.72);
  }
  // Taut slim waist slightly tapered at the center for sleek foil geometry
  const midFactor = 1 - Math.sin(Math.PI * ((clamped - 11.2) / 77.6));
  return 2.0 + 0.6 * midFactor;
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
  for (let y = y0; y < y1; y += 2.5) pts.push(fmt(rightX(y), y));
  pts.push(fmt(rightX(y1), y1));
  return pts;
}

function leftSide(y1: number, y0: number): string[] {
  const pts: string[] = [];
  for (let y = y1; y > y0; y -= 2.5) pts.push(fmt(leftX(y), y));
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

/** Foil crimp ridges, shared by the sealed flange and the separately torn strip. */
const topCrimpImage = (vis: PackVisualTheme) =>
  `linear-gradient(180deg, rgba(255,255,255,0.35) 0%, transparent 45%, rgba(0,0,0,0.45) 100%), repeating-linear-gradient(90deg, rgba(255,255,255,0.48) 0 1px, rgba(0,0,0,0.38) 1px 3.2px), ${vis.crimpBg}`;

/** PackFace is authored at this width (text sizes are fixed px); ProgressiveTearPack scales it to the stage. */
const FACE_DESIGN_W = 156;

const BADGE_CHAMFER =
  "polygon(4px 0, calc(100% - 4px) 0, 100% 4px, 100% calc(100% - 4px), calc(100% - 4px) 100%, 4px 100%, 0 calc(100% - 4px), 0 4px)";

const SPEC_BEVEL =
  "polygon(6px 0, calc(100% - 6px) 0, 100% 50%, calc(100% - 6px) 100%, 6px 100%, 0 50%)";

/** Same silhouette as the pouch; used to mask overlays (e.g. carousel depth shade). */
export const PACK_SILHOUETTE_CLIP = CLIP_FULL;

export function PackFace({
  vis,
  machineId,
  priceUsdc,
  quantity,
  size,
  shimmer,
  hideTopFlange = false,
}: {
  vis: PackVisualTheme;
  machineId: MachineId;
  priceUsdc: number;
  quantity: number;
  size: "thumb" | "stage" | "rip";
  shimmer: boolean;
  /** Progressive-tear body: the top crimp is a separate strip, so the body must not draw it (else silver teeth remain at the torn edge). */
  hideTopFlange?: boolean;
}) {
  const isThumb = size === "thumb";
  const isRip = size === "rip";
  const isLongLabel = vis.label.length > 7;

  const titleSize = isThumb
    ? isLongLabel
      ? "text-[7.5px]"
      : "text-[9px]"
    : isRip
      ? isLongLabel
        ? "text-[17.5px]"
        : "text-[22px]"
      : isLongLabel
        ? "text-[15.5px]"
        : "text-[20px]";
  const specSize = isRip ? "text-[7.5px]" : "text-[6.5px]";

  return (
    <div className="absolute inset-0 overflow-hidden" style={{ background: vis.shellBg }}>
      {/* Key art */}
      <img
        src={vis.art}
        alt=""
        draggable={false}
        className="absolute inset-0 h-full w-full object-cover select-none pointer-events-none"
        style={{ objectPosition: "50% 34%" }}
      />

      {/* Contrast vignette + tier ambient glow */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          background: `linear-gradient(180deg, rgba(2,5,10,0.44) 0%, transparent 22%, transparent 56%, rgba(2,6,12,0.82) 86%, rgba(2,5,10,0.94) 100%), radial-gradient(ellipse at 50% 45%, color-mix(in srgb, ${vis.glow} 18%, transparent), transparent 62%)`,
        }}
      />

      {/* Crisp vertical foil edge creases & shoulder tension highlights */}
      <div
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[10%] pointer-events-none"
        style={{
          background: `linear-gradient(90deg, color-mix(in srgb, ${vis.accent} 24%, rgba(255,255,255,0.22)), rgba(0,0,0,0.34) 48%, transparent 100%)`,
          mixBlendMode: "screen",
          opacity: 0.72,
        }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-y-0 right-0 w-[10%] pointer-events-none"
        style={{
          background: `linear-gradient(270deg, color-mix(in srgb, ${vis.accent} 24%, rgba(255,255,255,0.22)), rgba(0,0,0,0.34) 48%, transparent 100%)`,
          mixBlendMode: "screen",
          opacity: 0.72,
        }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          mixBlendMode: "overlay",
          opacity: 0.55,
          backgroundImage:
            "linear-gradient(114deg, transparent 10%, rgba(255,255,255,0.22) 13%, transparent 18% 44%, rgba(0,0,0,0.2) 48%, transparent 54% 83%, rgba(255,255,255,0.16) 87%, transparent 92%)",
        }}
      />

      {/* Angular chamfered SVG hairline frame & sharp corner brackets */}
      <svg
        aria-hidden="true"
        viewBox="0 0 100 225"
        preserveAspectRatio="none"
        className="pointer-events-none absolute inset-[3.5%] z-10 h-[93%] w-[93%]"
        fill="none"
      >
        <polygon
          points="7,17 93,17 96,24 96,201 93,208 7,208 4,201 4,24"
          stroke={vis.accent}
          strokeOpacity="0.48"
          strokeWidth="0.9"
        />
        <path
          d="M4 32 L4 24 L7 17 L17 17 M83 17 L93 17 L96 24 L96 32 M4 193 L4 201 L7 208 L17 208 M83 208 L93 208 L96 201 L96 193"
          stroke={vis.secondary}
          strokeOpacity="0.9"
          strokeWidth="1.5"
        />
      </svg>

      {/* Top crimped seal flange (exact 7.11% = SH height) */}
      {!hideTopFlange && (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 top-0"
          style={{
            height: `${TEAR_Y}%`,
            backgroundImage: topCrimpImage(vis),
            borderBottom: "1px solid rgba(0,0,0,0.72)",
            boxShadow: "inset 0 -1px 0 rgba(255,255,255,0.25)",
          }}
        />
      )}

      {/* Bottom crimped seal flange */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-0"
        style={{
          height: `${TEAR_Y}%`,
          backgroundImage: `linear-gradient(0deg, rgba(255,255,255,0.3) 0%, transparent 45%, rgba(0,0,0,0.45) 100%), repeating-linear-gradient(90deg, rgba(255,255,255,0.48) 0 1px, rgba(0,0,0,0.38) 1px 3.2px), ${vis.crimpBg}`,
          borderTop: "1px solid rgba(0,0,0,0.72)",
          boxShadow: "inset 0 1px 0 rgba(255,255,255,0.25)",
        }}
      />

      {/* Top header bar: crisp hex-S logo + chamfered 1 SLAB badge */}
      {!isThumb && (
        <div className="absolute inset-x-[8.5%] z-20 flex items-center justify-between gap-1" style={{ top: "9.2%" }}>
          <span className="inline-flex items-center gap-1 text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
            <svg viewBox="0 0 24 24" className={isRip ? "h-3 w-3" : "h-2.5 w-2.5"} fill="none">
              <polygon
                points="12,1.5 21.5,6.8 21.5,17.2 12,22.5 2.5,17.2 2.5,6.8"
                stroke={vis.secondary}
                strokeWidth="2.1"
                fill="rgba(4,9,14,0.8)"
              />
              <path
                d="M15.2 8.2H9.6L8.2 10.6H14.8L15.8 13.4H9.2L10.4 15.8H15.2"
                stroke={vis.accent}
                strokeWidth="2"
                strokeLinecap="square"
                strokeLinejoin="miter"
              />
            </svg>
            <span
              className={cn(
                "mono font-black tracking-[0.12em] text-white/95",
                isRip ? "text-[7.5px]" : "text-[6.5px]",
              )}
            >
              SEALPACK
            </span>
          </span>

          <div
            className="relative p-[1px]"
            style={{
              background: `${vis.accent}99`,
              clipPath: BADGE_CHAMFER,
              boxShadow: `0 0 10px ${vis.glow}30`,
            }}
          >
            <div
              className={cn(
                "mono px-1.5 py-[1.5px] font-extrabold tracking-[0.08em] uppercase whitespace-nowrap",
                isRip ? "text-[7px]" : "text-[6px]",
              )}
              style={{
                background: "rgba(3,8,14,0.9)",
                color: vis.secondary,
                clipPath: BADGE_CHAMFER,
              }}
            >
              {quantity > 1 ? `${quantity} SLABS` : "1 SLAB"}
            </div>
          </div>
        </div>
      )}

      {/* Bottom metallic chrome tier title, star filigree divider, and beveled spec plaque */}
      <div
        className="absolute inset-x-[7.5%] z-20 flex flex-col items-center"
        style={{ bottom: isThumb ? "11.5%" : "9.0%" }}
      >
        <div
          className={cn(
            "px-1 font-black italic uppercase leading-[0.95] tracking-[-0.04em] bg-clip-text text-transparent select-none whitespace-nowrap",
            titleSize,
          )}
          style={{
            backgroundImage: vis.titleGradient,
            WebkitBackgroundClip: "text",
            filter: `drop-shadow(0 2px 1px rgba(0,0,0,0.96)) drop-shadow(0 0 10px ${vis.glow}aa)`,
          }}
        >
          {vis.label}
        </div>

        {!isThumb && (
          <>
            {/* Sharp 4-point star filigree divider */}
            <svg aria-hidden="true" viewBox="0 0 120 14" className="my-1 w-[82%] h-[8px]" fill="none">
              <line x1="6" y1="7" x2="49" y2="7" stroke={vis.accent} strokeOpacity="0.65" strokeWidth="1" />
              <line x1="71" y1="7" x2="114" y2="7" stroke={vis.accent} strokeOpacity="0.65" strokeWidth="1" />
              <polygon
                points="60,0.5 62.6,4.8 68,7 62.6,9.2 60,13.5 57.4,9.2 52,7 57.4,4.8"
                fill={vis.secondary}
              />
            </svg>

            {/* Chamfered beveled obsidian product spec strip */}
            <div
              className="w-full p-[1px]"
              style={{
                background: `linear-gradient(90deg, ${vis.accent}44, ${vis.secondary}cc, ${vis.accent}44)`,
                clipPath: SPEC_BEVEL,
              }}
            >
              <div
                className={cn(
                  "mono w-full py-[3px] px-1.5 text-center font-bold tracking-[0.04em] text-white/95 uppercase whitespace-nowrap",
                  specSize,
                )}
                style={{
                  background: "rgba(3,7,12,0.92)",
                  clipPath: SPEC_BEVEL,
                }}
              >
                {quantity > 1 ? `${quantity} GRADED CARDS` : "1 GRADED CARD"} · ${priceUsdc.toFixed(2)}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Sharp angled specular foil streak */}
      <div
        aria-hidden="true"
        className="absolute inset-0 pointer-events-none"
        style={{
          mixBlendMode: "screen",
          opacity: 0.38,
          background:
            "linear-gradient(112deg, transparent 7%, rgba(255,255,255,0.28) 14%, transparent 21% 76%, rgba(255,255,255,0.12) 84%, transparent 91%)",
        }}
      />

      {shimmer && <div className="pack-shimmer-sweep" aria-hidden="true" data-machine={machineId} />}
    </div>
  );
}

/**
 * Progressive left-to-right tearable foil pack wrapper ported directly from the
 * Cosmo Zoo reference DOM structure (`stayW`, `tornW`, `mouth`, `spark`).
 */
export function ProgressiveTearPack({
  machineId,
  packConfig,
  priceUsdc,
  quantity = 1,
  widthPx,
  heightPx,
  sealPx,
  offsetYPx,
  packRef,
  bodyRef,
  stayWRef,
  tornWRef,
  stayStripRef,
  tornStripRef,
  mouthRef,
  sparkRef,
}: {
  machineId: MachineId;
  packConfig?: Partial<MachineSummary["config"]>;
  priceUsdc: number;
  quantity?: number;
  widthPx: number;
  heightPx: number;
  sealPx: number;
  offsetYPx: number;
  packRef: RefObject<HTMLDivElement>;
  bodyRef: RefObject<HTMLDivElement>;
  stayWRef: RefObject<HTMLDivElement>;
  tornWRef: RefObject<HTMLDivElement>;
  stayStripRef: RefObject<HTMLDivElement>;
  tornStripRef: RefObject<HTMLDivElement>;
  mouthRef: RefObject<HTMLDivElement>;
  sparkRef: RefObject<HTMLDivElement>;
}) {
  const vis = resolvePackVisual(machineId, packConfig);
  const stripH = sealPx + widthPx * 0.04;
  const sparkSize = Math.max(6, widthPx * 0.07);
  const faceScale = widthPx / FACE_DESIGN_W;
  const crimpStripStyle: CSSProperties = {
    backgroundImage: topCrimpImage(vis),
    boxShadow: "inset 0 -1px 0 rgba(255,255,255,0.25)",
  };

  return (
    <div
      ref={packRef}
      data-testid="combo-stage-pouch"
      className="pointer-events-none absolute select-none will-change-transform"
      style={{
        left: `calc(50% - ${widthPx / 2}px)`,
        top: `calc(50% - ${heightPx / 2}px + ${offsetYPx}px)`,
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        zIndex: 10,
      }}
    >
      {/* Lower body below the serrated tear seam */}
      <div
        className="absolute inset-0"
        style={{
          filter: "drop-shadow(0 -1px 0 rgba(255,255,255,0.65)) drop-shadow(0 26px 34px rgba(0,0,0,0.74))",
        }}
      >
        <div ref={bodyRef} className="absolute inset-0 overflow-hidden">
          <div
            className="absolute left-0 top-0"
            style={{
              width: `${FACE_DESIGN_W}px`,
              height: `${FACE_DESIGN_W * PACK_ASPECT_RATIO}px`,
              transform: `scale(${faceScale})`,
              transformOrigin: "0 0",
            }}
          >
            <PackFace
              vis={vis}
              machineId={machineId}
              priceUsdc={priceUsdc}
              quantity={quantity}
              size="rip"
              shimmer
              hideTopFlange
            />
          </div>
        </div>
      </div>

      {/* Uncut right remainder of the top foil strip */}
      <div
        ref={stayWRef}
        className="absolute left-0 top-0 z-[5] will-change-transform"
        style={{
          width: `${widthPx}px`,
          height: `${stripH}px`,
          clipPath: "inset(0 0 0 0px)",
        }}
      >
        <div ref={stayStripRef} className="absolute inset-0" style={crimpStripStyle} />
      </div>

      {/* Torn & peeling left-to-right portion of the top foil strip */}
      <div
        ref={tornWRef}
        className="absolute left-0 top-0 z-[5] will-change-transform"
        style={{
          width: `${widthPx}px`,
          height: `${stripH}px`,
          clipPath: "inset(0 100% 0 0)",
          filter: "drop-shadow(0 6px 6px rgba(0,0,0,0.58))",
          transformOrigin: "0 0",
        }}
      >
        <div ref={tornStripRef} className="absolute inset-0" style={crimpStripStyle} />
      </div>

      {/* Glow spilling from freshly torn pouch mouth */}
      <div
        ref={mouthRef}
        aria-hidden="true"
        className="pointer-events-none absolute z-[6]"
        style={{
          left: "-14%",
          width: "128%",
          top: `${sealPx - widthPx * 0.24}px`,
          height: `${widthPx * 0.48}px`,
          opacity: 0,
          mixBlendMode: "screen",
          background: `radial-gradient(ellipse at 50% 50%, #ffffff 0%, ${vis.secondary} 22%, ${vis.accent} 44%, transparent 72%)`,
        }}
      />

      {/* Glowing rip spark point */}
      <div
        ref={sparkRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 z-[7] rounded-full"
        style={{
          width: `${sparkSize}px`,
          height: `${sparkSize}px`,
          margin: `${-sparkSize / 2}px 0 0 ${-sparkSize / 2}px`,
          background: "#ffffff",
          boxShadow: `0 0 14px 6px ${vis.secondary}, 0 0 34px 12px ${vis.glow}`,
          opacity: 0,
        }}
      />
    </div>
  );
}

export function FoilPackArt({
  machineId,
  packConfig,
  priceUsdc,
  quantity = 1,
  size = "stage",
  shimmer = false,
  tearing = false,
  state,
  className,
}: {
  machineId: MachineId;
  packConfig?: Partial<MachineSummary["config"]>;
  priceUsdc: number;
  quantity?: number;
  size?: "thumb" | "stage" | "rip";
  shimmer?: boolean;
  /** @deprecated use state="tear" */
  tearing?: boolean;
  state?: PackState;
  className?: string;
}) {
  const vis = resolvePackVisual(machineId, packConfig);
  const resolvedState: PackState = state ?? (tearing ? "tear" : "idle");
  const isThumb = size === "thumb";
  const isRip = size === "rip";

  // Exact 2.25:1 booster pouch dimensions across every slot
  const dims = isThumb
    ? "w-[52px] h-[117px]"
    : isRip
      ? "w-[156px] h-[351px]"
      : "w-[140px] h-[315px]";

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
          <div
            aria-hidden="true"
            className="pack-mouth-glow absolute z-[4]"
            style={{ top: `${TEAR_Y - 3}%`, left: "7%", right: "7%", height: "10%" }}
          />

          <div className="absolute inset-0 z-[2]" style={{ clipPath: CLIP_BODY }}>
            {face}
          </div>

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
              style={{ top: `${TEAR_Y - 0.5}%`, left: "-5%", right: "-5%" }}
            />
          )}
        </>
      )}
    </div>
  );
}