import { Award, CheckCircle2, History, Lock } from "lucide-react";
import type { BinderResponse, CardTemplate } from "../services/api";
import { CardSlab } from "./CardArtwork";
import { RulesGuideBox } from "./RulesGuideBox";
import { SetBinderSkeleton } from "./SkeletonScreens";

interface SetBinderViewProps {
  binder: BinderResponse | null;
  loading: boolean;
  equippedFrameClass?: string | null;
  onSelectCardInstance: (cardInstanceId: string) => void;
}

export function SetBinderView({
  binder,
  loading,
  equippedFrameClass,
  onSelectCardInstance,
}: SetBinderViewProps) {
  if (loading && !binder) {
    return <SetBinderSkeleton />;
  }

  if (!binder) {
    return (
      <div className="panel" style={{ textAlign: "center", padding: 36, color: "var(--t2)" }}>
        Connect a wallet to inspect Set Binder completion.
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: 18 }} data-testid="set-binder-view">
      <RulesGuideBox
        testId="binder-rules-guide"
        title="How Set Binder & Collection Score v1 Work"
        summary="Hold unique slabs across Spark, Nova & Sovereign to earn rarity points and 25%–100% set completion bonuses."
        rules={[
          {
            label: "Only Held Slabs Count",
            detail:
              "Bought-back, trade-locked, or withdrawn slabs stay tracked in your history ('Discovered') as dimmed silhouettes, but only currently HELD slabs earn points.",
          },
          {
            label: "Rarity Points + Duplicate Cap",
            detail:
              "First held copy awards 10 (Common), 25 (Uncommon), 60 (Rare), 150 (Epic), or 350 (Mythic) pts. Up to 3 extra copies add +20% each.",
          },
          {
            label: "Set Completion Milestones",
            detail:
              "Reaching 25%, 50%, 75%, or 100% unique cards in Spark, Nova, or Sovereign grants +50 / +125 / +250 / +500 bonus points automatically.",
          },
          {
            label: "Bonus Vault Sets",
            detail:
              "Grail Vault 1/1s and Daily Capsule free check-in slabs are tracked cleanly in their own Binders without diluting core set milestone percentages.",
          },
        ]}
      />
      {binder.collections.map((col) => (
        <div key={col.collectionId} className="panel" style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12 }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <h3 style={{ margin: 0, fontSize: 16.5, fontWeight: 800 }}>{col.name}</h3>
                {!col.countsTowardSetMilestones ? (
                  <span
                    className="mono"
                    style={{
                      fontSize: 10,
                      padding: "2px 8px",
                      borderRadius: 999,
                      background: "rgba(245, 158, 11, 0.14)",
                      border: "1px solid rgba(245, 158, 11, 0.35)",
                      color: "#fbbf24",
                    }}
                  >
                    BONUS VAULT · NON-MILESTONE
                  </span>
                ) : (
                  <span className="mono" style={{ fontSize: 11.5, color: "var(--primary)", fontWeight: 700 }}>
                    {col.uniqueOwned}/{col.totalCards} Unique Held ({col.completionPct.toFixed(1)}%)
                  </span>
                )}
              </div>
              <div style={{ fontSize: 12, color: "var(--t3)", marginTop: 3 }}>
                {col.subtitle} · {col.totalOwnedCopies} active copies held · {col.uniqueHistorical}/{col.totalCards} ever discovered
              </div>
            </div>

            {col.countsTowardSetMilestones && (
              <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                {[25, 50, 75, 100].map((pct) => {
                  const hit = col.milestonesReached.includes(pct);
                  return (
                    <span
                      key={pct}
                      className="mono"
                      style={{
                        fontSize: 10.5,
                        padding: "3px 8px",
                        borderRadius: 999,
                        border: `1px solid ${hit ? "rgba(199, 242, 132, 0.55)" : "var(--bdr)"}`,
                        background: hit ? "rgba(199, 242, 132, 0.12)" : "rgba(255, 255, 255, 0.03)",
                        color: hit ? "var(--primary)" : "var(--t3)",
                      }}
                    >
                      {hit ? "✓ " : ""}
                      {pct}%
                    </span>
                  );
                })}
                {col.milestoneBonus > 0 && (
                  <span className="mono" style={{ fontSize: 11.5, color: "#fbbf24", fontWeight: 700, marginLeft: 4 }}>
                    +{col.milestoneBonus} pts
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Progress Bar */}
          <div
            style={{
              height: 8,
              borderRadius: 999,
              background: "rgba(255,255,255,0.06)",
              overflow: "hidden",
              border: "1px solid var(--bdr)",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${Math.min(100, col.completionPct)}%`,
                background: col.countsTowardSetMilestones
                  ? "linear-gradient(90deg, #22d3ee 0%, #c7f284 100%)"
                  : "linear-gradient(90deg, #f59e0b 0%, #fde68a 100%)",
                transition: "width 280ms ease-out",
              }}
            />
          </div>

          {/* Binder Grid */}
          <div className="collection-grid">
            {col.slots.map((slot) => {
              const isOwned = slot.status === "OWNED";
              const isPrev = slot.status === "PREVIOUSLY_OWNED";
              const clickableId = slot.primaryInstanceId || slot.latestInstanceId;
              const machineId: CardTemplate["machineId"] =
                slot.collectionId === "spark" || slot.collectionId === "nova" || slot.collectionId === "sovereign"
                  ? slot.collectionId
                  : "sovereign";

              const cardObj: CardTemplate = {
                id: slot.cardDefinitionId,
                machineId,
                name: slot.name,
                set: slot.setName,
                rarity: slot.rarity,
                grade: slot.grade,
                fmvUsdc: slot.fmvUsdc,
                edition: slot.edition,
                tagline: slot.tagline,
                artworkId: slot.artworkId,
                imageUrl: slot.imageUrl ?? undefined,
                poolCopies: 1,
              };

              return (
                <div
                  key={slot.cardDefinitionId}
                  data-testid={`binder-slot-${slot.cardDefinitionId}`}
                  className="panel"
                  style={{
                    padding: 10,
                    display: "flex",
                    flexDirection: "column",
                    gap: 8,
                    overflow: "hidden",
                    cursor: clickableId ? "pointer" : "default",
                    borderColor: isOwned
                      ? "rgba(199, 242, 132, 0.35)"
                      : isPrev
                        ? "rgba(148, 163, 184, 0.25)"
                        : "var(--bdr)",
                  }}
                  onClick={() => {
                    if (clickableId) onSelectCardInstance(clickableId);
                  }}
                >
                  <div className="max-w-[180px] w-full mx-auto relative">
                    <CardSlab
                      card={cardObj}
                      compact
                      interactive={isOwned}
                      cosmeticFrame={isOwned ? equippedFrameClass : null}
                      silhouette={!isOwned}
                    />
                  </div>
                  <div className="mono card-meta-row" style={{ fontSize: 10.5 }}>
                    {isOwned ? (
                      <span className="inline-flex items-center gap-1 min-w-0 truncate" style={{ color: "#34d399" }}>
                        <CheckCircle2 size={12} className="shrink-0" />
                        <span className="truncate">Owned ×{slot.ownedCount}</span>
                      </span>
                    ) : isPrev ? (
                      <span className="inline-flex items-center gap-1 min-w-0 truncate" style={{ color: "#fbbf24" }}>
                        <History size={12} className="shrink-0" />
                        <span className="truncate">Past Owned</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 min-w-0 truncate" style={{ color: "var(--t3)" }}>
                        <Lock size={11} className="shrink-0" />
                        <span className="truncate">Missing</span>
                      </span>
                    )}
                    {clickableId ? (
                      <span className="shrink-0" style={{ color: "var(--accent-2)", fontWeight: 700 }}>Inspect →</span>
                    ) : (
                      <span className="shrink-0 inline-flex items-center gap-1" style={{ color: "var(--t3)" }}>
                        <Award size={11} /> #{slot.sortOrder}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
