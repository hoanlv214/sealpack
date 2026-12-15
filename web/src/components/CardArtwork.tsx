import { useEffect, useState, type CSSProperties, type MouseEvent } from "react";
import type { CardTemplate } from "../services/api";
import { cn } from "../utils/cn";

export const RARITY_COLORS: Record<
  CardTemplate["rarity"],
  { border: string; glow: string; bg: string; labelBg: string; tag: string; shortTag: string }
> = {
  common: {
    border: "#94a3b8",
    glow: "rgba(148,163,184,0.22)",
    bg: "linear-gradient(165deg, #171e27 0%, #0d1218 55%, #161e28 100%)",
    labelBg: "#334155",
    tag: "COMMON",
    shortTag: "COMMON",
  },
  uncommon: {
    border: "#5f9c88",
    glow: "rgba(95,156,136,0.10)",
    bg: "linear-gradient(165deg, #12201c 0%, #0b1311 55%, #121f1b 100%)",
    labelBg: "#2f5a4c",
    tag: "UNCOMMON",
    shortTag: "UNCOMMON",
  },
  rare: {
    border: "#38bdf8",
    glow: "rgba(56,189,248,0.44)",
    bg: "linear-gradient(165deg, #0c223f 0%, #071121 55%, #112d54 100%)",
    labelBg: "#1d4ed8",
    tag: "RARE",
    shortTag: "RARE",
  },
  epic: {
    border: "#a855f7",
    glow: "rgba(168,85,247,0.5)",
    bg: "linear-gradient(165deg, #25103d 0%, #10071c 55%, #341357 100%)",
    labelBg: "#7e22ce",
    tag: "EPIC",
    shortTag: "EPIC",
  },
  mythic: {
    border: "#f59e0b",
    glow: "rgba(245,158,11,0.68)",
    bg: "linear-gradient(165deg, #3b2005 0%, #180c02 52%, #4a2606 100%)",
    labelBg: "#b45309",
    tag: "MYTHIC GRAIL",
    shortTag: "MYTHIC",
  },
};

/** 0 = plain, 1 = soft tint, 2+ = foil/holo. Only rare and above get colourful effects. */
export const RARITY_TIER: Record<CardTemplate["rarity"], number> = {
  common: 0,
  uncommon: 1,
  rare: 2,
  epic: 3,
  mythic: 4,
};

interface ArtworkSpec {
  src: string;
  filter?: string;
  objectPosition?: string;
}

const CARD_ARTWORK_MAP: Record<string, ArtworkSpec> = {
  // Spark — Arc Cyber Relics
  "relic-relay": { src: "/cards/spark-common-relay.webp", objectPosition: "50% 42%" },
  "relic-chip": { src: "/cards/spark-common-relay.webp", filter: "hue-rotate(16deg) saturate(1.16)", objectPosition: "50% 45%" },
  "relic-cell": { src: "/cards/spark-common-cell.webp", objectPosition: "50% 42%" },
  "relic-sigil": { src: "/cards/spark-common-cell.webp", filter: "hue-rotate(-14deg) brightness(1.06)", objectPosition: "50% 40%" },
  "relic-key": { src: "/cards/spark-uncommon-turbine.webp", filter: "hue-rotate(18deg) saturate(1.12)", objectPosition: "50% 44%" },
  "relic-prism": { src: "/cards/spark-uncommon-turbine.webp", filter: "hue-rotate(-12deg) contrast(1.08)", objectPosition: "50% 38%" },
  "relic-turbine": { src: "/cards/spark-uncommon-turbine.webp", objectPosition: "50% 42%" },
  "relic-mirror": { src: "/cards/spark-rare-engine.webp", filter: "hue-rotate(-16deg) brightness(1.06)", objectPosition: "50% 42%" },
  "relic-beacon": { src: "/cards/spark-rare-engine.webp", filter: "hue-rotate(16deg) saturate(1.14)", objectPosition: "50% 38%" },
  "relic-engine": { src: "/cards/spark-rare-engine.webp", objectPosition: "50% 42%" },
  "relic-amethyst": { src: "/cards/spark-epic-hypercore.webp", filter: "hue-rotate(-14deg) contrast(1.06)", objectPosition: "50% 42%" },
  "relic-matrix": { src: "/cards/spark-epic-matrix.webp", objectPosition: "50% 42%" },
  "relic-hypercore": { src: "/cards/spark-epic-hypercore.webp", objectPosition: "50% 40%" },
  "relic-genesis": { src: "/cards/spark-mythic-genesis.webp", objectPosition: "50% 42%" },
  "relic-crown": { src: "/cards/spark-mythic-crown.webp", objectPosition: "50% 36%" },

  // Nova — Mecha Guardian Slabs
  "mecha-scout": { src: "/cards/nova-common-scout.webp", objectPosition: "50% 25%" },
  "mecha-striker": { src: "/cards/nova-common-scout.webp", filter: "hue-rotate(18deg) contrast(1.08)", objectPosition: "50% 22%" },
  "mecha-drone": { src: "/cards/nova-common-scout.webp", filter: "hue-rotate(-16deg) brightness(1.06)", objectPosition: "50% 28%" },
  "mecha-tusk": { src: "/cards/nova-uncommon-lancer.webp", filter: "hue-rotate(-16deg) saturate(1.12)", objectPosition: "50% 25%" },
  "mecha-vanguard": { src: "/cards/nova-uncommon-lancer.webp", filter: "hue-rotate(18deg) brightness(1.05)", objectPosition: "50% 22%" },
  "mecha-lancer": { src: "/cards/nova-uncommon-lancer.webp", objectPosition: "50% 24%" },
  "mecha-titan": { src: "/cards/nova-rare-valkyrie.webp", filter: "hue-rotate(-18deg) contrast(1.08)", objectPosition: "50% 28%" },
  "mecha-prime": { src: "/cards/nova-rare-valkyrie.webp", filter: "hue-rotate(16deg) saturate(1.15)", objectPosition: "50% 24%" },
  "mecha-valkyrie": { src: "/cards/nova-rare-valkyrie.webp", objectPosition: "50% 26%" },
  "mecha-paladin": { src: "/cards/nova-epic-colossus.webp", filter: "hue-rotate(-15deg) saturate(1.1)", objectPosition: "50% 24%" },
  "mecha-colossus": { src: "/cards/nova-epic-colossus.webp", objectPosition: "50% 22%" },
  "mecha-seraph": { src: "/cards/nova-epic-colossus.webp", filter: "hue-rotate(18deg) contrast(1.08)", objectPosition: "50% 26%" },
  "mecha-hyperion": { src: "/cards/nova-mythic-hyperion.webp", objectPosition: "50% 28%" },
  "mecha-emperor": { src: "/cards/nova-mythic-emperor.webp", objectPosition: "50% 22%" },

  // Sovereign — Mythic Walrus & Arc Grails
  "grail-tablet": { src: "/cards/sov-common-astrolabe.webp", filter: "hue-rotate(-14deg) contrast(1.08)", objectPosition: "50% 40%" },
  "grail-astrolabe": { src: "/cards/sov-common-astrolabe.webp", objectPosition: "50% 38%" },
  "grail-medallion": { src: "/cards/sov-common-medallion.webp", objectPosition: "50% 42%" },
  "grail-signet": { src: "/cards/sov-common-medallion.webp", filter: "hue-rotate(16deg) contrast(1.08)", objectPosition: "50% 40%" },
  "grail-codex": { src: "/cards/sov-uncommon-codex.webp", objectPosition: "50% 42%" },
  "grail-vial": { src: "/cards/sov-uncommon-codex.webp", filter: "hue-rotate(20deg) saturate(1.12)", objectPosition: "50% 40%" },
  "grail-halo": { src: "/cards/sov-uncommon-codex.webp", filter: "hue-rotate(-18deg) brightness(1.06)", objectPosition: "50% 38%" },
  "grail-chalice": { src: "/cards/sov-rare-chalice.webp", objectPosition: "50% 40%" },
  "grail-compass": { src: "/cards/sov-rare-chalice.webp", filter: "hue-rotate(18deg) contrast(1.08)", objectPosition: "50% 38%" },
  "grail-monolith": { src: "/cards/sov-rare-chalice.webp", filter: "hue-rotate(-18deg) saturate(1.12)", objectPosition: "50% 42%" },
  "grail-diadem": { src: "/cards/sov-epic-scepter.webp", filter: "hue-rotate(-16deg) saturate(1.1)", objectPosition: "50% 40%" },
  "grail-scepter": { src: "/cards/sov-epic-scepter.webp", objectPosition: "50% 38%" },
  "grail-ark": { src: "/cards/sov-epic-scepter.webp", filter: "hue-rotate(18deg) contrast(1.08)", objectPosition: "50% 42%" },
  "grail-immortal": { src: "/cards/sov-mythic-immortal.webp", objectPosition: "50% 32%" },

  // Daily Capsule — Collectible-Only Check-In Relics
  "daily-spark-shard": { src: "/cards/spark-common-cell.webp", filter: "hue-rotate(36deg) saturate(1.15)", objectPosition: "50% 42%" },
  "daily-walrus-pebble": { src: "/cards/spark-common-relay.webp", filter: "hue-rotate(-28deg) brightness(1.06)", objectPosition: "50% 42%" },
  "daily-arc-token": { src: "/cards/sov-common-medallion.webp", filter: "hue-rotate(42deg) saturate(1.12)", objectPosition: "50% 40%" },
  "daily-cipher-tag": { src: "/cards/nova-common-scout.webp", filter: "hue-rotate(32deg) contrast(1.06)", objectPosition: "50% 24%" },
  "daily-prism-key": { src: "/cards/spark-uncommon-turbine.webp", filter: "hue-rotate(48deg) saturate(1.18)", objectPosition: "50% 42%" },
  "daily-mecha-emblem": { src: "/cards/nova-uncommon-lancer.webp", filter: "hue-rotate(-36deg) saturate(1.14)", objectPosition: "50% 24%" },
  "daily-aurora-crest": { src: "/cards/spark-rare-engine.webp", filter: "hue-rotate(55deg) saturate(1.22)", objectPosition: "50% 42%" },
  "daily-chronicle-seal": { src: "/cards/sov-epic-scepter.webp", filter: "hue-rotate(-40deg) saturate(1.25)", objectPosition: "50% 38%" },
};

function isSafeCardImageUrl(url?: string | null): string | null {
  if (!url) return null;
  const clean = url.trim();
  if (!clean || clean.startsWith("//")) return null;
  if (/^https?:\/\//i.test(clean) || clean.startsWith("/")) {
    return clean;
  }
  return null;
}

function resolveCardArtwork(artworkId: string, imageUrl?: string | null): ArtworkSpec {
  const safeCustom = isSafeCardImageUrl(imageUrl);
  if (safeCustom) {
    return { src: safeCustom, objectPosition: "50% 35%" };
  }
  const mapped = CARD_ARTWORK_MAP[artworkId];
  if (mapped) return mapped;
  if (artworkId.startsWith("mecha-")) return { src: "/cards/nova-rare-valkyrie.webp", objectPosition: "50% 26%" };
  if (artworkId.startsWith("grail-")) return { src: "/cards/sov-rare-chalice.webp", objectPosition: "50% 40%" };
  return { src: "/cards/spark-rare-engine.webp", objectPosition: "50% 42%" };
}

function parseGradeBadge(grade: string): { agency: string; score: string; tier: string; accent: string } {
  const tokens = grade.trim().split(/\s+/);
  const agency = (tokens[0] || "PSA").toUpperCase();
  const score = tokens[1] || "10";
  const rawTier = tokens.slice(2).join(" ").toUpperCase() || "GEM";
  const tier = rawTier.includes("BLACK")
    ? "BLACK"
    : rawTier.includes("GEM")
      ? "GEM"
      : rawTier.includes("PRISTINE")
        ? "PRISTINE"
        : rawTier;
  if (agency === "BGS") {
    return {
      agency,
      score,
      tier,
      accent: tier === "BLACK" ? "#f59e0b" : "#94a3b8",
    };
  }
  if (agency === "CGC") {
    return { agency, score, tier, accent: "#38bdf8" };
  }
  return { agency, score, tier, accent: "#fb7185" };
}

export function CardSlab({
  card,
  slotIndex,
  compact = false,
  interactive = false,
  cosmeticFrame,
  silhouette = false,
}: {
  card: CardTemplate;
  slotIndex?: number;
  compact?: boolean;
  interactive?: boolean;
  cosmeticFrame?: string | null;
  silhouette?: boolean;
}) {
  const meta = RARITY_COLORS[card.rarity];
  const [customImgFailed, setCustomImgFailed] = useState(false);
  useEffect(() => {
    setCustomImgFailed(false);
  }, [card.imageUrl, card.artworkId]);
  const art = resolveCardArtwork(card.artworkId, customImgFailed ? null : card.imageUrl);
  const gradeInfo = parseGradeBadge(card.grade);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0, gx: 50, gy: 50, hovering: false });

  const handleMove = (e: MouseEvent<HTMLDivElement>) => {
    if (!interactive) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const xPct = (e.clientX - rect.left) / rect.width;
    const yPct = (e.clientY - rect.top) / rect.height;
    setTilt({
      rx: (0.5 - yPct) * 16,
      ry: (xPct - 0.5) * 18,
      gx: xPct * 100,
      gy: yPct * 100,
      hovering: true,
    });
  };

  const handleLeave = () => {
    if (!interactive) return;
    setTilt({ rx: 0, ry: 0, gx: 50, gy: 50, hovering: false });
  };

  const serialLabel = slotIndex !== undefined ? `#${String(slotIndex + 1).padStart(3, "0")}` : card.edition;

  return (
    <div
      className={cn(
        "collector-slab",
        compact && "is-compact",
        `rarity-${card.rarity}`,
        cosmeticFrame && cosmeticFrame !== "frame-default" && cosmeticFrame,
        silhouette && "slab-silhouette",
      )}
      onMouseMove={handleMove}
      onMouseLeave={handleLeave}
      style={{
        borderColor: `${meta.border}99`,
        boxShadow: `0 18px 42px -12px ${meta.glow}, inset 0 1px 0 rgba(255,255,255,0.28), inset 0 -1px 0 rgba(0,0,0,0.6)`,
        background: meta.bg,
        "--trail-color": meta.border,
        transform:
          interactive && tilt.hovering
            ? `perspective(900px) rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg) scale(1.03)`
            : undefined,
      } as CSSProperties}
    >
      {/* Light that travels around the edge — epic & mythic only, tinted by the card's own rarity */}
      {(card.rarity === "epic" || card.rarity === "mythic") && (
        <div className="slab-trail" aria-hidden="true" />
      )}
      {/* Interactive Acrylic Case Specular Glare */}
      <div
        className="slab-holo-glare"
        aria-hidden="true"
        style={
          interactive && tilt.hovering
            ? {
                background: `radial-gradient(circle at ${tilt.gx}% ${tilt.gy}%, rgba(255,255,255,0.32) 0%, rgba(255,255,255,0.08) 38%, transparent 70%)`,
              }
            : undefined
        }
      />

      {/* Archival PSA / BGS / CGC Vertical Slab Top Label */}
      <div
        className="slab-label-header"
        style={{
          borderColor: `${gradeInfo.accent}55`,
          boxShadow: `inset 0 1px 0 rgba(255,255,255,0.12)`,
        }}
      >
        <div className="min-w-0 flex-1 flex flex-col justify-between gap-0.5">
          <div className="flex items-center gap-1 min-w-0">
            <span
              className="mono px-1 py-[1px] rounded-[3px] text-[7.5px] font-black tracking-wider shrink-0"
              style={{ background: `${gradeInfo.accent}24`, color: gradeInfo.accent, border: `1px solid ${gradeInfo.accent}66` }}
            >
              {gradeInfo.agency}
            </span>
            <span className="mono text-[8px] font-semibold text-slate-300 truncate uppercase">{card.set}</span>
          </div>
          <div className="flex items-center justify-between gap-1.5">
            <span className="slab-barcode" aria-hidden="true" />
            <span className="mono text-[8px] font-bold text-slate-400 shrink-0">{serialLabel}</span>
          </div>
        </div>

        {/* Numeric Slab Score Badge */}
        <div
          className="slab-score-box shrink-0"
          style={{
            borderColor: `${gradeInfo.accent}88`,
            background: "rgba(5, 8, 12, 0.92)",
          }}
        >
          <span className="mono text-[12px] font-black leading-none text-white">{gradeInfo.score}</span>
          <span
            className="mono text-[6.5px] font-extrabold tracking-wider uppercase leading-none mt-0.5"
            style={{ color: gradeInfo.accent }}
          >
            {gradeInfo.tier}
          </span>
        </div>
      </div>

      {/* Inner Full-Bleed Recessed Trading Card */}
      <div
        className="slab-card-well"
        style={{
          borderColor: `${meta.border}88`,
          boxShadow: `inset 0 0 0 1px rgba(255,255,255,0.12), 0 0 18px -6px ${meta.glow}`,
        }}
      >
        <img
          src={art.src}
          alt={card.name}
          loading="lazy"
          draggable={false}
          onError={() => {
            if (card.imageUrl && !customImgFailed) {
              setCustomImgFailed(true);
            }
          }}
          className="slab-art-img"
          style={
            {
              filter: art.filter,
              objectPosition: art.objectPosition || "50% 35%",
            } as CSSProperties
          }
        />

        {/* Prism foil that matches the card's rarity — rare / epic / mythic only, never on common or uncommon */}
        {(card.rarity === "rare" || card.rarity === "epic" || card.rarity === "mythic") && (
          <div className="slab-foil-sheen" aria-hidden="true" />
        )}

        {/* Top Floating Rarity & Serial Pills */}
        <div className="pointer-events-none absolute top-2 inset-x-2 z-10 flex items-center justify-between gap-1">
          <span
            className="mono rounded-full px-2 py-[2px] text-[8px] font-black tracking-wider shadow-sm whitespace-nowrap shrink-0"
            style={{ background: meta.border, color: "#090d10" }}
          >
            {compact ? meta.shortTag : meta.tag}
          </span>
          <span className="mono rounded-full px-1.5 py-[2px] text-[7.5px] font-semibold bg-black/65 text-slate-200 border border-white/15 backdrop-blur-xs whitespace-nowrap truncate max-w-[56%]">
            {card.edition}
          </span>
        </div>

        {/* Dark Lower Scrim + Crisp Card Typography */}
        <div className="slab-card-caption">
          <div className={cn("font-bold text-white leading-tight truncate", compact ? "text-[11.5px]" : "text-[13px]")}>
            {card.name}
          </div>
          {!compact && (
            <p className="mt-1 mb-0 text-[10px] leading-snug text-slate-300/90 line-clamp-2">{card.tagline}</p>
          )}
          <div className="mt-1.5 pt-1.5 border-t border-white/15 flex items-center justify-between gap-1.5">
            <span className="text-[9px] font-medium uppercase tracking-wider text-slate-400">FMV</span>
            <strong className={cn("mono font-extrabold text-[#C7F284]", compact ? "text-[11px]" : "text-[12px]")}>
              ${card.fmvUsdc.toFixed(2)} USDC
            </strong>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Jupiter Gacha "What's Inside?" showcase tile:
 * Dark showcase frame showcasing a sleek tall rectangular graded slab + clean metadata below.
 */
export function CatalogSlabTile({
  card,
  packPriceUsdc,
  remainingCopies,
}: {
  card: CardTemplate;
  packPriceUsdc: number;
  remainingCopies?: number;
}) {
  const meta = RARITY_COLORS[card.rarity];
  const roiPct = packPriceUsdc > 0 ? Math.round(((card.fmvUsdc - packPriceUsdc) / packPriceUsdc) * 100) : 0;

  return (
    <div className="group flex flex-col gap-3 text-left min-w-0">
      {/* Dark Showcase Frame highlighting the vertical rectangular slab */}
      <div className="relative rounded-2xl border border-white/[0.07] bg-[#0B1015] pt-8 pb-5 px-4 transition-[border-color,transform] duration-150 group-hover:border-white/[0.16] group-hover:-translate-y-0.5 overflow-hidden">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-28 opacity-40"
          style={{ background: `radial-gradient(circle at 50% 0%, ${meta.glow}, transparent 75%)` }}
        />

        {remainingCopies !== undefined && (
          <span
            className={cn(
              "mono absolute top-2.5 right-3 z-20 rounded-full px-2.5 py-0.5 text-[10px] font-semibold border whitespace-nowrap",
              remainingCopies > 0
                ? "border-emerald-500/35 bg-[#091815] text-emerald-300"
                : "border-rose-500/35 bg-[#1b0b10] text-rose-300",
            )}
          >
            {remainingCopies > 0 ? `${remainingCopies} left` : "Pulled out"}
          </span>
        )}

        <div className="max-w-[186px] mx-auto relative z-10 transition-transform duration-200 group-hover:scale-[1.02]">
          <CardSlab card={card} compact />
        </div>
      </div>

      {/* Title & Clean Jupiter-Style Price / Gain / Grade Row */}
      <div className="px-0.5 min-w-0">
        <div className="text-[13.5px] font-semibold text-slate-100 truncate">{card.name}</div>
        <div className="mt-1.5 flex items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-sky-500/20 border border-sky-400/50 text-[9px] font-bold text-sky-300">
              $
            </span>
            <span className="mono font-bold text-white">${card.fmvUsdc.toFixed(2)}</span>
            {roiPct > 0 ? (
              <span className="mono font-semibold text-[#C7F284] text-[11px]">+{roiPct.toLocaleString()}%</span>
            ) : (
              <span className="mono font-medium text-slate-400 text-[11px]">{roiPct}%</span>
            )}
          </div>
          <span className="mono text-[10.5px] uppercase text-slate-400 truncate">{card.grade}</span>
        </div>
      </div>
    </div>
  );
}
