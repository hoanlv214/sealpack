import { useState } from "react";
import { Award, CheckCircle2, Flame, Gift, Layers, Sparkles, Trophy } from "lucide-react";
import { toast } from "sonner";
import type { ProgressionResponse } from "../services/api";
import { RulesGuideBox } from "./RulesGuideBox";
import { ProgressionSkeleton } from "./SkeletonScreens";
import { friendlyError } from "../utils/errors";

interface ProgressionViewProps {
  progression: ProgressionResponse | null;
  loading: boolean;
  onClaimMission: (missionId: string) => Promise<void>;
  onEquipCosmetic: (cosmeticId: string) => Promise<void>;
}

export function ProgressionView({
  progression,
  loading,
  onClaimMission,
  onEquipCosmetic,
}: ProgressionViewProps) {
  const [busyMission, setBusyMission] = useState<string | null>(null);
  const [busyCosmetic, setBusyCosmetic] = useState<string | null>(null);

  if (loading && !progression) {
    return <ProgressionSkeleton />;
  }

  if (!progression) {
    return (
      <div className="panel" style={{ textAlign: "center", padding: 36, color: "var(--t2)" }}>
        Connect a wallet to track Missions, XP &amp; Collector Rewards.
      </div>
    );
  }

  const handleClaim = async (missionId: string) => {
    setBusyMission(missionId);
    try {
      await onClaimMission(missionId);
      toast.success("Mission reward claimed!");
    } catch (e) {
      toast.error(friendlyError(e, "Failed to claim mission"));
    } finally {
      setBusyMission(null);
    }
  };

  const handleEquip = async (cosmeticId: string) => {
    setBusyCosmetic(cosmeticId);
    try {
      await onEquipCosmetic(cosmeticId);
      toast.success("Cosmetic equipped!");
    } catch (e) {
      toast.error(friendlyError(e, "Failed to equip cosmetic"));
    } finally {
      setBusyCosmetic(null);
    }
  };

  const frames = progression.cosmetics.filter((c) => c.kind === "FRAME");
  const badges = progression.cosmetics.filter((c) => c.kind === "BADGE");

  return (
    <div style={{ display: "grid", gap: 18 }} data-testid="progression-view">
      <RulesGuideBox
        testId="missions-rules-guide"
        title="How Daily Streaks, Missions & Cosmetics Work"
        summary="Check in daily for free XP & collectible slabs, claim missions to level up, and unlock frames/crests for your Showcase."
        rules={[
          {
            label: "Daily Free Capsule & Streaks",
            detail:
              "Claim 1 free Daily Capsule per UTC calendar day (resets 00:00 UTC) for +20 to +50 XP and a collectible-only slab. Missing a UTC day resets your current streak to 1.",
          },
          {
            label: "Daily, Weekly & Milestone Missions",
            detail:
              "Daily tasks reset at 00:00 UTC and Weekly tasks reset Monday 00:00 UTC. Click Claim when a bar hits 100% to bank Collector XP.",
          },
          {
            label: "Unlock & Equip Cosmetics",
            detail:
              "Hit 3-day / 7-day Daily Streaks, verify proofs, win Pack Battles, or reach Collection Score milestones to unlock custom slab frames and crests.",
          },
          {
            label: "Opt-In Public Showcase",
            detail:
              "Publish your profile in My Slabs → Share Showcase to show off your Level, Streaks, Equipped Crest/Frame, and top 3 held slabs.",
          },
        ]}
      />
      {/* Top Row: Collector Level & XP + Collection Score v1 Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="panel" style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Flame size={18} style={{ color: "#fbbf24" }} />
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>Collector Rank</h3>
            </div>
            <span
              className="mono"
              data-testid="collector-level-badge"
              style={{
                fontSize: 12,
                fontWeight: 800,
                padding: "4px 10px",
                borderRadius: 999,
                background: "rgba(199, 242, 132, 0.14)",
                border: "1px solid rgba(199, 242, 132, 0.4)",
                color: "var(--primary)",
              }}
            >
              LEVEL {progression.xp.level}
            </span>
          </div>

          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }} className="mono">
            <span>Total XP: <strong>{progression.xp.totalXp}</strong></span>
            <span style={{ color: "var(--t3)" }}>
              Next level at {progression.xp.nextLevelMinXp} XP ({progression.xp.progressPct}%)
            </span>
          </div>

          <div style={{ height: 10, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden", border: "1px solid var(--bdr)" }}>
            <div
              style={{
                height: "100%",
                width: `${progression.xp.progressPct}%`,
                background: "linear-gradient(90deg, #f59e0b 0%, #c7f284 100%)",
              }}
            />
          </div>

          {progression.equippedBadge && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--t2)" }}>
              <Award size={14} style={{ color: "#38bdf8" }} />
              <span>Equipped Crest: <strong style={{ color: "#fff" }}>{progression.equippedBadge.name}</strong></span>
            </div>
          )}
        </div>

        <div className="panel" style={{ display: "grid", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Trophy size={18} style={{ color: "var(--primary)" }} />
              <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>Collection Score {progression.score.formulaVersion}</h3>
            </div>
            <strong className="mono" data-testid="collection-score-total" style={{ fontSize: 22, color: "var(--primary)" }}>
              {progression.score.totalScore} pts
            </strong>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div style={{ padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,0.03)", border: "1px solid var(--bdr)" }}>
              <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Unique Cards</div>
              <strong className="mono" style={{ fontSize: 14 }}>+{progression.score.uniqueCardPoints}</strong>
            </div>
            <div style={{ padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,0.03)", border: "1px solid var(--bdr)" }}>
              <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Duplicate Bonus</div>
              <strong className="mono" style={{ fontSize: 14 }}>+{progression.score.duplicateBonusPoints}</strong>
            </div>
            <div style={{ padding: "8px 10px", borderRadius: 10, background: "rgba(255,255,255,0.03)", border: "1px solid var(--bdr)" }}>
              <div style={{ fontSize: 10.5, color: "var(--t3)" }}>Set Milestones</div>
              <strong className="mono" style={{ fontSize: 14 }}>+{progression.score.setMilestonePoints}</strong>
            </div>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--t3)" }}>
            Deterministic {progression.score.formulaVersion}: {progression.score.ownedUniqueCount} unique held ({progression.score.ownedTotalCount} slabs). Sold-back cards are strictly excluded.
          </div>
        </div>
      </div>

      {/* Missions Panel */}
      <div className="panel" style={{ display: "grid", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Gift size={18} style={{ color: "#38bdf8" }} />
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>Collector Missions &amp; Bounties</h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {progression.missions.map((m) => {
            const pct = Math.min(100, Math.round((m.progressValue / Math.max(1, m.targetValue)) * 100));
            return (
              <div
                key={m.missionId}
                data-testid={`mission-card-${m.missionId}`}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  border: `1px solid ${m.claimable ? "rgba(199, 242, 132, 0.5)" : "var(--bdr)"}`,
                  background: "rgba(255,255,255,0.025)",
                  display: "grid",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                    <span
                      className="mono"
                      style={{
                        fontSize: 9.5,
                        padding: "2px 7px",
                        borderRadius: 999,
                        background:
                          m.cadence === "DAILY"
                            ? "rgba(56, 189, 248, 0.16)"
                            : m.cadence === "WEEKLY"
                              ? "rgba(168, 85, 247, 0.16)"
                              : "rgba(245, 158, 11, 0.16)",
                        color: m.cadence === "DAILY" ? "#38bdf8" : m.cadence === "WEEKLY" ? "#c084fc" : "#fbbf24",
                      }}
                    >
                      {m.cadence}
                    </span>
                    <strong style={{ fontSize: 13.5 }}>{m.title}</strong>
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: "var(--primary)", fontWeight: 700 }}>
                    +{m.xpReward} XP
                  </span>
                </div>
                <div style={{ fontSize: 12, color: "var(--t2)" }}>{m.description}</div>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div className="mono" style={{ fontSize: 11, color: "var(--t3)", marginBottom: 4 }}>
                      Progress: {m.progressValue} / {m.targetValue}
                    </div>
                    <div style={{ height: 6, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                      <div style={{ height: "100%", width: `${pct}%`, background: m.completed ? "#34d399" : "#38bdf8" }} />
                    </div>
                  </div>
                  {m.claimed ? (
                    <span className="mono" style={{ fontSize: 11, color: "#34d399", display: "inline-flex", alignItems: "center", gap: 4 }}>
                      <CheckCircle2 size={13} /> Claimed
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-testid={`claim-mission-${m.missionId}`}
                      className={`btn btn-sm ${m.claimable ? "btn-primary" : ""}`}
                      disabled={!m.claimable || busyMission === m.missionId}
                      onClick={() => handleClaim(m.missionId)}
                    >
                      {busyMission === m.missionId ? "Claiming..." : m.claimable ? "Claim Reward" : "In Progress"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Cosmetics Locker */}
      <div className="panel" style={{ display: "grid", gap: 14 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Layers size={18} style={{ color: "var(--primary)" }} />
          <h3 style={{ margin: 0, fontSize: 16, fontWeight: 800 }}>Slab Frames &amp; Collector Badges</h3>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div style={{ display: "grid", gap: 8 }}>
            <div className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>SLAB COSMETIC FRAMES</div>
            {frames.map((c) => (
              <div
                key={c.cosmeticId}
                data-testid={`cosmetic-${c.cosmeticId}`}
                style={{
                  padding: 10,
                  borderRadius: 10,
                  border: `1px solid ${c.equipped ? "rgba(199, 242, 132, 0.55)" : "var(--bdr)"}`,
                  background: "rgba(255,255,255,0.025)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
                    <Sparkles size={13} style={{ color: c.unlocked ? "var(--primary)" : "var(--t3)" }} />
                    <span>{c.name}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--t3)", marginTop: 2 }}>{c.description}</div>
                </div>
                <button
                  type="button"
                  data-testid={`equip-${c.cosmeticId}`}
                  className={`btn btn-sm ${c.equipped ? "btn-primary" : ""}`}
                  disabled={!c.unlocked || c.equipped || busyCosmetic === c.cosmeticId}
                  onClick={() => handleEquip(c.cosmeticId)}
                >
                  {c.equipped ? "Equipped" : c.unlocked ? "Equip" : "Locked"}
                </button>
              </div>
            ))}
          </div>

          <div style={{ display: "grid", gap: 8 }}>
            <div className="mono" style={{ fontSize: 11, color: "var(--t3)" }}>COLLECTOR BADGES</div>
            {badges.map((c) => (
              <div
                key={c.cosmeticId}
                data-testid={`cosmetic-${c.cosmeticId}`}
                style={{
                  padding: 10,
                  borderRadius: 10,
                  border: `1px solid ${c.equipped ? "rgba(56, 189, 248, 0.55)" : "var(--bdr)"}`,
                  background: "rgba(255,255,255,0.025)",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
                    <Award size={13} style={{ color: c.unlocked ? "#38bdf8" : "var(--t3)" }} />
                    <span>{c.name}</span>
                  </div>
                  <div style={{ fontSize: 11.5, color: "var(--t3)", marginTop: 2 }}>{c.description}</div>
                </div>
                <button
                  type="button"
                  data-testid={`equip-${c.cosmeticId}`}
                  className={`btn btn-sm ${c.equipped ? "btn-primary" : ""}`}
                  disabled={!c.unlocked || c.equipped || busyCosmetic === c.cosmeticId}
                  onClick={() => handleEquip(c.cosmeticId)}
                >
                  {c.equipped ? "Equipped" : c.unlocked ? "Equip" : "Locked"}
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
