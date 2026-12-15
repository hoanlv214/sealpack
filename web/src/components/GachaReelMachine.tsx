import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Dices, Sparkles } from "lucide-react";
import type { MachineSummary, PullRecord } from "../services/api";
import { soundEngine } from "../services/sound";
import { RARITY_COLORS } from "./CardArtwork";
import { ComboPackReveal } from "./ComboPackReveal";
import { FoilPackArt, PACK_SILHOUETTE_CLIP } from "./FoilPackArt";
import { cn } from "../utils/cn";

export type ReelPhase = "idle" | "spinning" | "landing" | "revealed";

interface GachaReelMachineProps {
  machine: MachineSummary;
  phase: ReelPhase;
  landedPulls: PullRecord[];
  quantity: 1 | 3 | 5;
  turboMode: boolean;
  onLandingComplete: () => void;
  onBuyback: (pullId: string) => Promise<void>;
  onBuybackBatch: (pullIds: string[]) => Promise<void>;
  onOpenProof: (pullId: string) => void;
  onResetToIdle: () => void;
  onTapPackToOpen: () => void;
}

const PACK_COUNT = 8;
const PACK_INDICES = Array.from({ length: PACK_COUNT }, (_, i) => i);
const STEP_ANGLE = (Math.PI * 2) / PACK_COUNT;

function wrapAngle(rad: number): number {
  let a = rad % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function GachaReelMachine({
  machine,
  phase,
  landedPulls,
  quantity,
  turboMode,
  onLandingComplete,
  onBuyback,
  onBuybackBatch,
  onOpenProof,
  onResetToIdle,
  onTapPackToOpen,
}: GachaReelMachineProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const rafRef = useRef<number | null>(null);
  const onTapOpenRef = useRef(onTapPackToOpen);
  onTapOpenRef.current = onTapPackToOpen;

  const physRef = useRef({
    angle: 0,
    velocity: 0,
    targetAngle: null as number | null,
    dragging: false,
    pointerId: null as number | null,
    captured: false,
    wasDrag: false,
    interacted: false,
    hovered: false,
    lastX: 0,
    lastMoveTs: 0,
    totalDragPx: 0,
    resumeIdleAt: 0,
    lastTickSlot: 0,
    lastTickMs: 0,
  });

  const [isDraggingUi, setIsDraggingUi] = useState(false);

  const playCrossingTick = useCallback((now: number, speedRadPerSec: number) => {
    const p = physRef.current;
    const slot = Math.round(p.angle / STEP_ANGLE);
    if (slot !== p.lastTickSlot && now - p.lastTickMs >= 42) {
      p.lastTickSlot = slot;
      p.lastTickMs = now;
      const ratio = Math.min(1, Math.abs(speedRadPerSec) / 10);
      soundEngine.playReelTick(0.3 + ratio * 0.7);
    }
  }, []);

  // Zero-rerender 60-120fps 3D cylindrical carousel physics loop
  useEffect(() => {
    if (phase !== "idle") {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (trackRef.current) {
        trackRef.current.style.transform = "translate3d(0px, 0px, 0px)";
      }
      return;
    }

    const renderCylinder = () => {
      const p = physRef.current;

      for (let i = 0; i < PACK_COUNT; i++) {
        const el = itemRefs.current[i];
        if (!el) continue;

        const theta = i * STEP_ANGLE + p.angle;
        const wrapped = wrapAngle(theta);
        const s = Math.sin(theta);
        const c = Math.cos(theta);
        const frontness = (c + 1) / 2;

        const x = s * 272;
        const z = (c - 1) * 190;
        const y = (1 - c) * 10;
        const rotY = -s * 28;
        const scale = 0.68 + frontness * 0.34;
        const opacity = c < -0.35 ? 0 : Math.min(1, Math.max(0, (c + 0.35) / 0.85));
        const isFront = Math.abs(wrapped) < STEP_ANGLE * 0.48;

        el.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, ${z.toFixed(2)}px) rotateY(${rotY.toFixed(2)}deg) scale(${scale.toFixed(3)})`;
        el.style.opacity = opacity.toFixed(3);
        el.style.zIndex = String(Math.round(frontness * 100));
        el.style.pointerEvents = c > -0.1 ? "auto" : "none";
        el.dataset.packFront = isFront ? "true" : "false";
        const shadeEl = el.querySelector("[data-pack-shade]") as HTMLElement | null;
        if (shadeEl) {
          shadeEl.style.opacity = ((1 - frontness) * 0.62).toFixed(3);
        }
      }
    };

    let prevTs = performance.now();
    renderCylinder();

    const stepFrame = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - prevTs) / 1000));
      prevTs = now;
      const p = physRef.current;

      if (!p.dragging) {
        if (p.targetAngle !== null) {
          const diff = p.targetAngle - p.angle;
          if (Math.abs(diff) < 0.0015) {
            p.angle = p.targetAngle;
            p.targetAngle = null;
            p.velocity = 0;
          } else {
            const step = diff * (1 - Math.exp(-14 * dt));
            p.angle += step;
            playCrossingTick(now, step / dt);
          }
        } else if (Math.abs(p.velocity) > 0.06) {
          p.angle += p.velocity * dt;
          p.velocity *= Math.exp(-2.8 * dt);
          playCrossingTick(now, p.velocity);
          if (Math.abs(p.velocity) <= 0.16) {
            p.targetAngle = Math.round(p.angle / STEP_ANGLE) * STEP_ANGLE;
            p.velocity = 0;
            p.resumeIdleAt = now + 2200;
          }
        } else if (!p.interacted && !p.hovered && now >= p.resumeIdleAt) {
          p.angle += 0.22 * dt;
          p.lastTickSlot = Math.round(p.angle / STEP_ANGLE);
        }
      }

      renderCylinder();
      rafRef.current = requestAnimationFrame(stepFrame);
    };

    rafRef.current = requestAnimationFrame(stepFrame);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [phase, playCrossingTick]);

  // Reset drag state cleanly when entering spinning phase
  useEffect(() => {
    if (phase === "spinning") {
      physRef.current.dragging = false;
      physRef.current.velocity = 0;
      physRef.current.targetAngle = null;
      setIsDraggingUi(false);
    }
  }, [phase]);

  const stepCarousel = (deltaSlots: number) => {
    const p = physRef.current;
    p.interacted = true;
    const base = p.targetAngle !== null ? p.targetAngle : p.angle;
    p.velocity = 0;
    p.targetAngle = (Math.round(base / STEP_ANGLE) + deltaSlots) * STEP_ANGLE;
    soundEngine.playReelTick(0.75);
  };

  const handleRandomSpin = () => {
    const p = physRef.current;
    p.interacted = true;
    p.targetAngle = null;
    p.velocity = (Math.random() > 0.5 ? 1 : -1) * (9.5 + Math.random() * 4.5);
    soundEngine.playReelTick(0.95);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (phase !== "idle" || e.button !== 0) return;
    const p = physRef.current;
    p.dragging = true;
    p.pointerId = e.pointerId;
    p.captured = false;
    p.wasDrag = false;
    p.velocity = 0;
    p.targetAngle = null;
    p.lastX = e.clientX;
    p.lastMoveTs = performance.now();
    p.totalDragPx = 0;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = physRef.current;
    if (!p.dragging || phase !== "idle") return;
    const now = performance.now();
    const dx = e.clientX - p.lastX;
    const dt = Math.max(0.004, (now - p.lastMoveTs) / 1000);
    p.lastX = e.clientX;
    p.lastMoveTs = now;
    p.totalDragPx += Math.abs(dx);

    if (!p.wasDrag && p.totalDragPx > 6) {
      p.wasDrag = true;
      p.interacted = true;
      setIsDraggingUi(true);
      if (p.pointerId !== null && !p.captured) {
        try {
          e.currentTarget.setPointerCapture(p.pointerId);
          p.captured = true;
        } catch {
          // ignore
        }
      }
    }

    if (p.wasDrag) {
      const dAngle = dx / 155;
      p.angle += dAngle;
      const instVel = dAngle / dt;
      p.velocity = Math.max(-18, Math.min(18, p.velocity * 0.65 + instVel * 0.35));
      playCrossingTick(now, p.velocity);
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const p = physRef.current;
    if (!p.dragging) return;
    p.dragging = false;
    setIsDraggingUi(false);
    if (p.captured) {
      try {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
      } catch {
        // ignore
      }
      p.captured = false;
    }
    p.pointerId = null;

    if (!p.wasDrag) return;
    const now = performance.now();
    if (now - p.lastMoveTs > 90) {
      p.velocity *= 0.2;
    }
    if (Math.abs(p.velocity) < 0.7) {
      p.velocity = 0;
      p.targetAngle = Math.round(p.angle / STEP_ANGLE) * STEP_ANGLE;
    }
  };

  const handlePackClick = (idx: number) => {
    const p = physRef.current;
    if (p.wasDrag || phase !== "idle") {
      p.wasDrag = false;
      return;
    }
    p.interacted = true;
    const wrapped = wrapAngle(idx * STEP_ANGLE + p.angle);
    if (Math.abs(wrapped) < STEP_ANGLE * 0.48) {
      p.velocity = 0;
      p.targetAngle = p.angle - wrapped;
      onTapOpenRef.current();
    } else {
      p.velocity = 0;
      p.targetAngle = p.angle - wrapped;
      soundEngine.playReelTick(0.65);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (phase !== "idle") return;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepCarousel(1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepCarousel(-1);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onTapOpenRef.current();
    }
  };

  const bestPull = landedPulls[landedPulls.length - 1];
  const winningColor =
    phase === "revealed" && bestPull
      ? RARITY_COLORS[bestPull.card.rarity].border
      : machine.config.accentHex;
  const revealKey = landedPulls[0]?.pullId || "none";

  return (
    <section
      className="stage-room"
      data-testid="gacha-reel-stage"
      style={{ "--key-color": winningColor } as React.CSSProperties}
    >
      {/* 3D Perspective Stage Backdrop */}
      <div className="stage-perspective-layer" aria-hidden="true">
        <div className="stage-glow" />
        <div className="stage-grid-floor" />
        <div className="stage-vignette" />
      </div>

      {/* Top Subtle Floating Overlay Bar */}
      <div className="relative z-20 flex items-center justify-between px-4 pt-3.5">
        <div className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-[#11171D]/80 px-3 py-1.5 backdrop-blur">
          <span
            className="h-2 w-2 rounded-full"
            style={{
              backgroundColor: phase === "idle" ? "#10b981" : "#c7f284",
              boxShadow: `0 0 8px ${phase === "idle" ? "#10b981" : "#c7f284"}`,
            }}
          />
          <span className="mono text-[11px] font-semibold text-slate-200">
            {phase === "idle"
              ? `${machine.config.name} · Batch #${machine.stats.batchNumber} Pre-Sealed (${quantity}x)`
              : phase === "spinning"
                ? `Confirming ${quantity > 1 ? `${quantity}x Combo ` : ""}Arc USDC (~0.5s)...`
                : phase === "landing"
                  ? `Unsealing ${landedPulls.length > 1 ? `${landedPulls.length}-Card Fan` : "Verifiable Slot"}...`
                  : `${landedPulls.length > 1 ? `${landedPulls.length} Cards Unsealed` : `Slot #${String((bestPull?.slotIndex ?? 0) + 1).padStart(3, "0")} Unsealed`}`}
          </span>
        </div>

        {phase === "idle" && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => stepCarousel(1)}
              aria-label="Spin left"
              data-testid="carousel-prev-btn"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-[#11171D]/85 text-slate-300 backdrop-blur transition-colors hover:border-white/25 hover:text-white cursor-pointer"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              onClick={handleRandomSpin}
              aria-label="Randomize pack carousel"
              data-testid="carousel-random-btn"
              title="Spin pack carousel"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-[#11171D]/85 text-slate-300 backdrop-blur transition-colors hover:border-[#C7F284]/50 hover:text-[#C7F284] cursor-pointer"
            >
              <Dices size={14} />
            </button>
            <button
              type="button"
              onClick={() => stepCarousel(-1)}
              aria-label="Spin right"
              data-testid="carousel-next-btn"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-white/10 bg-[#11171D]/85 text-slate-300 backdrop-blur transition-colors hover:border-white/25 hover:text-white cursor-pointer"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        )}
      </div>

      {/* Stage Center Area */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-center px-5 py-6">
        {phase === "idle" && (
          <div
            tabIndex={0}
            role="group"
            aria-label="3D Pack carousel. Drag to spin, arrow keys to browse, tap center pack to open."
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishDrag}
            onPointerCancel={finishDrag}
            onPointerEnter={() => {
              physRef.current.hovered = true;
            }}
            onPointerLeave={() => {
              physRef.current.hovered = false;
              physRef.current.resumeIdleAt = performance.now() + 800;
            }}
            onKeyDown={handleKeyDown}
            className={cn(
              "relative w-full h-[358px] flex items-center justify-center select-none touch-none outline-none focus-visible:ring-1 focus-visible:ring-[#C7F284]/40 rounded-2xl",
              isDraggingUi ? "cursor-grabbing" : "cursor-grab",
            )}
          >
            <div className="stage-contact-shadow" />
            <div
              ref={trackRef}
              data-testid="gacha-reel-track"
              className="relative w-full h-full flex items-center justify-center"
              style={{
                perspective: "1150px",
                transformStyle: "preserve-3d",
                willChange: "transform",
              }}
            >
              {PACK_INDICES.map((idx) => (
                <button
                  key={idx}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                  type="button"
                  tabIndex={-1}
                  draggable={false}
                  onClick={() => handlePackClick(idx)}
                  data-pack-index={idx}
                  data-pack-front={idx === 0 ? "true" : "false"}
                  aria-label={`Pack ${idx + 1} in ${machine.config.name}`}
                  className="carousel-pack-item absolute border-0 bg-transparent p-0 cursor-pointer focus:outline-none select-none"
                  style={{ willChange: "transform, opacity" }}
                >
                  <div className="carousel-pack-inner relative">
                    <FoilPackArt
                      machineId={machine.config.id}
                      packConfig={machine.config}
                      priceUsdc={machine.config.packPriceUsdc * quantity}
                      quantity={quantity}
                      size="stage"
                      shimmer={idx === 0}
                    />
                    <div
                      data-pack-shade
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 bg-[#05080b]"
                      style={{ opacity: 0, clipPath: PACK_SILHOUETTE_CLIP }}
                    />
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {phase === "spinning" && (
          <div className="relative flex flex-col items-center justify-center h-[380px]">
            <div className="stage-contact-shadow" />
            <div ref={trackRef} data-testid="gacha-reel-track">
              <FoilPackArt
                machineId={machine.config.id}
                packConfig={machine.config}
                priceUsdc={machine.config.packPriceUsdc * quantity}
                quantity={quantity}
                size="rip"
                state="charge"
                shimmer
              />
            </div>
          </div>
        )}

        {(phase === "landing" || phase === "revealed") && landedPulls.length > 0 && (
          <ComboPackReveal
            key={revealKey}
            machine={machine}
            pulls={landedPulls}
            turboMode={turboMode}
            onHeroRevealed={onLandingComplete}
            onBuybackOne={onBuyback}
            onBuybackBatch={onBuybackBatch}
            onOpenProof={onOpenProof}
            onResetToIdle={onResetToIdle}
          />
        )}
      </div>

      {/* Bottom Stage Instruction Bar */}
      <div className="relative z-20 flex items-center justify-between px-4 pb-3.5 text-[11.5px] text-slate-400">
        <div className="flex items-center gap-2">
          {phase === "idle" ? (
            <span className="inline-flex items-center gap-1.5 text-[#C7F284]/90 font-medium">
              <Sparkles size={13} />
              <span>
                Drag to spin and tap the center pack to open{" "}
                {quantity > 1 ? `(${quantity}x Combo)` : ""}
              </span>
            </span>
          ) : (
            <span className="mono">
              Remaining:{" "}
              <strong className="text-slate-200">
                {machine.stats.remainingCount}/{machine.stats.totalSlots}
              </strong>{" "}
              · Live EV <strong className="text-[#C7F284]">${machine.stats.liveEvUsdc.toFixed(4)}</strong>
            </span>
          )}
        </div>
        <span className="mono hidden sm:inline text-slate-500">
          Merkle Root: {machine.merkleRoot.slice(0, 14)}…
        </span>
      </div>
    </section>
  );
}
