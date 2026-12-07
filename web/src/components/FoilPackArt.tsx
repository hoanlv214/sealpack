import type { MachineSummary } from "../services/api";
import { cn } from "../utils/cn";

type MachineId = MachineSummary["config"]["id"];

interface PackVisualTheme {
  shellBg: string;
  crimpBg: string;
  accent: string;
  secondary: string;
  label: string;
  editionTag: string;
}

const PACK_VISUALS: Record<MachineId, PackVisualTheme> = {
  spark: {
    shellBg:
      "linear-gradient(155deg, #062825 0%, #0d4b42 36%, #0c7465 56%, #08302c 78%, #041918 100%)",
    crimpBg:
      "linear-gradient(180deg, rgba(255,255,255,0.28) 0%, rgba(16,185,129,0.22) 50%, rgba(0,0,0,0.45) 100%)",
    accent: "#34d399",
    secondary: "#22d3ee",
    label: "SPARK",
    editionTag: "CYBER RELICS",
  },
  nova: {
    shellBg:
      "linear-gradient(155deg, #081c3a 0%, #153e7a 36%, #2563eb 54%, #102a56 76%, #050f24 100%)",
    crimpBg:
      "linear-gradient(180deg, rgba(255,255,255,0.32) 0%, rgba(56,189,248,0.26) 50%, rgba(0,0,0,0.48) 100%)",
    accent: "#38bdf8",
    secondary: "#a78bfa",
    label: "NOVA",
    editionTag: "MECHA SERIES",
  },
  sovereign: {
    shellBg:
      "linear-gradient(155deg, #271604 0%, #6b3f07 34%, #d97706 52%, #522d04 75%, #160c02 100%)",
    crimpBg:
      "linear-gradient(180deg, rgba(254,243,199,0.42) 0%, rgba(245,158,11,0.32) 50%, rgba(0,0,0,0.5) 100%)",
    accent: "#fbbf24",
    secondary: "#c7f284",
    label: "SOVEREIGN",
    editionTag: "GRAIL ARCHIVE",
  },
};

function renderCrestSvg(machineId: MachineId, accent: string, secondary: string) {
  if (machineId === "sovereign") {
    return (
      <svg viewBox="0 0 120 120" className="w-full h-full drop-shadow-[0_4px_14px_rgba(245,158,11,0.5)]" aria-hidden="true">
        <defs>
          <radialGradient id="crest-sov" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor={accent} stopOpacity="0.65" />
            <stop offset="100%" stopColor="transparent" />
          </radialGradient>
        </defs>
        <circle cx="60" cy="60" r="52" fill="url(#crest-sov)" />
        <polygon points="60,14 96,42 82,92 38,92 24,42" fill="rgba(12,8,2,0.72)" stroke={accent} strokeWidth="2.4" />
        <path d="M36 74 L42 42 L60 56 L78 42 L84 74 Z" fill={accent} fillOpacity="0.88" stroke="#fff7ed" strokeWidth="1.2" />
        <circle cx="60" cy="30" r="5" fill={secondary} />
      </svg>
    );
  }
  if (machineId === "nova") {
    return (
      <svg viewBox="0 0 120 120" className="w-full h-full drop-shadow-[0_4px_14px_rgba(56,189,248,0.5)]" aria-hidden="true">
        <defs>
          <radialGradient id="crest-nova" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor={accent} stopOpacity="0.6" />
            <stop offset="100%" stopColor="transparent" />
          </radialGradient>
        </defs>
        <circle cx="60" cy="60" r="52" fill="url(#crest-nova)" />
        <polygon points="60,12 94,38 84,88 60,104 36,88 26,38" fill="rgba(6,16,38,0.78)" stroke={accent} strokeWidth="2.2" />
        <polygon points="60,24 78,44 70,76 60,88 50,76 42,44" fill={secondary} fillOpacity="0.24" stroke="#e0f2fe" strokeWidth="1.3" />
        <circle cx="60" cy="56" r="10" fill="#fff" />
        <circle cx="60" cy="56" r="5" fill={accent} />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 120 120" className="w-full h-full drop-shadow-[0_4px_14px_rgba(52,211,153,0.48)]" aria-hidden="true">
      <defs>
        <radialGradient id="crest-spark" cx="50%" cy="45%" r="55%">
          <stop offset="0%" stopColor={accent} stopOpacity="0.58" />
          <stop offset="100%" stopColor="transparent" />
        </radialGradient>
      </defs>
      <circle cx="60" cy="60" r="52" fill="url(#crest-spark)" />
      <rect x="28" y="28" width="64" height="64" rx="14" transform="rotate(45 60 60)" fill="rgba(4,24,22,0.8)" stroke={accent} strokeWidth="2.4" />
      <circle cx="60" cy="60" r="20" fill="none" stroke={secondary} strokeWidth="2" />
      <path d="M64 38 L47 62 L59 62 L55 82 L74 56 L62 56 Z" fill="#ecfdf5" stroke={accent} strokeWidth="1" />
    </svg>
  );
}

export function FoilPackArt({
  machineId,
  priceUsdc,
  quantity = 1,
  size = "stage",
  shimmer = false,
  tearing = false,
  className,
}: {
  machineId: MachineId;
  priceUsdc: number;
  quantity?: number;
  size?: "thumb" | "stage" | "rip";
  shimmer?: boolean;
  tearing?: boolean;
  className?: string;
}) {
  const vis = PACK_VISUALS[machineId] || PACK_VISUALS.spark;
  const isThumb = size === "thumb";
  const isRip = size === "rip";

  const dims = isThumb
    ? "w-[74px] h-[104px] rounded-[10px]"
    : isRip
      ? "w-[216px] h-[310px] rounded-[16px]"
      : "w-[178px] h-[256px] rounded-[14px]";

  const crimpH = isThumb ? "h-[9px]" : "h-[16px]";

  return (
    <div
      className={cn(
        "relative select-none overflow-hidden flex flex-col justify-between border border-white/25",
        "shadow-[inset_0_1px_0_rgba(255,255,255,0.4),0_20px_44px_-12px_rgba(0,0,0,0.85)]",
        dims,
        className,
      )}
      style={{ background: vis.shellBg }}
    >
      {/* Vertical Metallic Foil Sheen Ribs */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            "linear-gradient(90deg, rgba(255,255,255,0.18) 0%, transparent 18%, rgba(0,0,0,0.28) 36%, rgba(255,255,255,0.22) 52%, transparent 68%, rgba(255,255,255,0.14) 88%, rgba(0,0,0,0.3) 100%)",
        }}
      />

      {/* Active Shimmer Sweep */}
      {shimmer && <div className="pack-shimmer-sweep" aria-hidden="true" />}

      {/* Glowing Tear Beam */}
      {tearing && <div className="pack-tear-beam" aria-hidden="true" />}

      {/* Top Crimp Cap (flies off when tearing) */}
      <div
        className={cn(
          "relative z-10 w-full border-b border-black/40 flex items-center justify-center",
          crimpH,
          tearing && "pack-cap-fly",
        )}
        style={{
          backgroundImage: `repeating-linear-gradient(90deg, rgba(255,255,255,0.28) 0 2px, rgba(0,0,0,0.24) 2px 5px), ${vis.crimpBg}`,
        }}
      >
        {!isThumb && (
          <span className="mono text-[8px] font-bold tracking-[0.22em] text-white/75 uppercase">
            SEALED · WALRUS
          </span>
        )}
      </div>

      {/* Center Pack Artwork & Foil Emblem */}
      <div className={cn("relative z-10 flex-1 flex flex-col items-center justify-between", isThumb ? "px-1.5 py-2" : "px-3.5 py-4")}>
        {!isThumb && (
          <div className="w-full flex items-center justify-between text-[9px] mono font-semibold tracking-wider text-white/80">
            <span>SEALPACK</span>
            <span
              className="px-1.5 py-0.5 rounded text-[8.5px] font-bold"
              style={{ background: "rgba(0,0,0,0.45)", color: vis.accent, border: `1px solid ${vis.accent}55` }}
            >
              {quantity > 1 ? `${quantity} SLABS` : "1 SLAB"}
            </span>
          </div>
        )}

        <div className={cn("flex items-center justify-center", isThumb ? "w-9 h-9" : isRip ? "w-28 h-28" : "w-24 h-24")}>
          {renderCrestSvg(machineId, vis.accent, vis.secondary)}
        </div>

        <div className="w-full text-center">
          <div
            className={cn(
              "font-black tracking-tight text-white leading-none drop-shadow-[0_2px_6px_rgba(0,0,0,0.85)]",
              isThumb ? "text-[11px]" : isRip ? "text-[24px]" : "text-[20px]",
            )}
          >
            {vis.label}
          </div>
          {!isThumb && (
            <div className="mono text-[9.5px] font-semibold tracking-[0.16em] text-white/80 mt-1">
              {vis.editionTag}
            </div>
          )}
          <div
            className={cn(
              "mono inline-flex items-center justify-center rounded-full font-bold text-white mt-1.5",
              isThumb ? "px-1.5 py-0.5 text-[9px]" : "px-2.5 py-0.5 text-[11px]",
            )}
            style={{
              background: "rgba(0,0,0,0.52)",
              border: `1px solid ${vis.accent}66`,
            }}
          >
            ${priceUsdc.toFixed(2)} USDC
          </div>
        </div>
      </div>

      {/* Bottom Metallic Crimp Seal */}
      <div
        className={cn("relative z-10 w-full border-t border-white/20", crimpH)}
        style={{
          backgroundImage:
            "repeating-linear-gradient(90deg, rgba(255,255,255,0.24) 0 2px, rgba(0,0,0,0.28) 2px 5px)",
        }}
      />
    </div>
  );
}
