import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Eye,
  EyeOff,
  Lock,
  Plus,
  Search,
  Shield,
  Sparkles,
  Star,
  Wand2,
  X,
} from "lucide-react";
import type { CombatFaction, DuelDeckDTO, PullRecord } from "../services/api";
import {
  BASE_POWER_BY_RARITY,
  computeClientGradeBonus,
  computeClientSynergy,
  DECK_SIZE,
  FACTION_META,
  isPullDuelEligible,
  LANE_ROLE_META,
  MAX_DECK_STARS,
  pickAutoLegalDeck,
  resolveClientCombatFaction,
  STAR_COST_BY_RARITY,
} from "../utils/deckDuelHelpers";
import { cn } from "../utils/cn";
import { PaginationBar } from "./PaginationBar";

type PickerFilter = "all" | CombatFaction | "daily";

interface DeckBuilderPanelProps {
  ownedItems: PullRecord[];
  savedDeck: DuelDeckDTO | null;
  saving: boolean;
  togglingConsent: boolean;
  onSaveDeck: (deckName: string, cardInstanceIds: string[]) => Promise<void>;
  onToggleDefenseConsent: (enabled: boolean) => Promise<void>;
  onJumpToPractice: () => void;
}

export function DeckBuilderPanel({
  ownedItems,
  savedDeck,
  saving,
  togglingConsent,
  onSaveDeck,
  onToggleDefenseConsent,
  onJumpToPractice,
}: DeckBuilderPanelProps) {
  const [deckName, setDeckName] = useState<string>(savedDeck?.deckName || "Primary 3-Slab Deck");
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    savedDeck?.slots ? savedDeck.slots.map((s) => s.cardInstanceId) : [],
  );
  const [filter, setFilter] = useState<PickerFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [pickerPage, setPickerPage] = useState(1);
  const PICKER_PAGE_SIZE = 12;

  useEffect(() => {
    if (!savedDeck) {
      setDeckName("Primary 3-Slab Deck");
      setSelectedIds([]);
      return;
    }
    setDeckName(savedDeck.deckName);
    setSelectedIds(savedDeck.slots.map((s) => s.cardInstanceId));
  }, [savedDeck]);

  const eligiblePulls = useMemo(() => ownedItems.filter(isPullDuelEligible), [ownedItems]);

  const pullById = useMemo(() => {
    const map = new Map<string, PullRecord>();
    for (const p of eligiblePulls) map.set(p.pullId, p);
    return map;
  }, [eligiblePulls]);

  const savedSlotById = useMemo(() => {
    const map = new Map<string, DuelDeckDTO["slots"][number]>();
    for (const s of savedDeck?.slots || []) map.set(s.cardInstanceId, s);
    return map;
  }, [savedDeck]);

  const selectedEntries = useMemo(() => {
    return selectedIds.map((id, idx) => {
      const pull = pullById.get(id) || null;
      const savedSlot = savedSlotById.get(id) || null;
      const laneRole = LANE_ROLE_META[idx as 0 | 1 | 2];
      if (pull) {
        const faction = resolveClientCombatFaction(pull);
        const stars = STAR_COST_BY_RARITY[pull.card.rarity] || 1;
        const basePower = BASE_POWER_BY_RARITY[pull.card.rarity] || 100;
        const gradeBonus = computeClientGradeBonus(pull.card.grade);
        const serverInvalid = Boolean(savedSlot && !savedSlot.eligible);
        return {
          slotIndex: idx as 0 | 1 | 2,
          laneRole,
          cardInstanceId: id,
          cardDefinitionId: pull.card.id,
          name: pull.card.name,
          rarity: pull.card.rarity,
          grade: pull.card.grade,
          stars,
          basePower,
          gradeBonus,
          faction,
          isDaily: pull.machineId === "daily_capsule" || pull.fundingSource === "FREE_DAILY",
          isVault: pull.poolId?.startsWith("vault_") ?? false,
          eligible: !serverInvalid,
          invalidReason: serverInvalid
            ? savedSlot?.invalidReason || "Slab no longer owned or eligible"
            : (null as string | null),
        };
      }
      if (savedSlot) {
        return {
          slotIndex: idx as 0 | 1 | 2,
          laneRole,
          cardInstanceId: id,
          cardDefinitionId: savedSlot.cardDefinitionId,
          name: savedSlot.name,
          rarity: savedSlot.rarity,
          grade: savedSlot.grade,
          stars: savedSlot.stars,
          basePower: savedSlot.basePower,
          gradeBonus: savedSlot.gradeBonus,
          faction: savedSlot.combatFaction,
          isDaily: savedSlot.fundingSource === "FREE_DAILY",
          isVault: savedSlot.collectionId === "grail_vault",
          eligible: savedSlot.eligible,
          invalidReason: savedSlot.invalidReason || "Slab no longer owned or eligible",
        };
      }
      return null;
    });
  }, [pullById, savedSlotById, selectedIds]);

  const filledEntries = selectedEntries.filter((x): x is NonNullable<typeof x> => x !== null);
  const selectedDefIds = useMemo(
    () => new Set(filledEntries.map((e) => e.cardDefinitionId)),
    [filledEntries],
  );

  const totalStars = filledEntries.reduce((acc, e) => acc + e.stars, 0);
  const synergy = computeClientSynergy(filledEntries.map((e) => e.faction));
  const hasInvalidSlot = filledEntries.some((e) => !e.eligible);
  const hasDuplicateDefs = selectedDefIds.size !== filledEntries.length;
  const isDraftLegal =
    filledEntries.length === DECK_SIZE &&
    totalStars <= MAX_DECK_STARS &&
    !hasInvalidSlot &&
    !hasDuplicateDefs;

  const isDirty = useMemo(() => {
    if (!savedDeck) return filledEntries.length > 0;
    const savedOrder = savedDeck.slots.map((s) => s.cardInstanceId).join("|");
    const curOrder = selectedIds.join("|");
    return savedOrder !== curOrder || deckName.trim() !== savedDeck.deckName.trim();
  }, [deckName, filledEntries.length, savedDeck, selectedIds]);

  const filteredPickerPulls = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return eligiblePulls.filter((p) => {
      if (filter === "daily") {
        if (p.machineId !== "daily_capsule" && p.fundingSource !== "FREE_DAILY") return false;
      } else if (filter !== "all") {
        if (resolveClientCombatFaction(p) !== filter) return false;
      }
      if (q && !p.card.name.toLowerCase().includes(q) && !p.card.rarity.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [eligiblePulls, filter, searchQuery]);

  const pickerTotalPages = Math.ceil(filteredPickerPulls.length / PICKER_PAGE_SIZE);
  const pagedPickerPulls = useMemo(() => {
    const start = (pickerPage - 1) * PICKER_PAGE_SIZE;
    return filteredPickerPulls.slice(start, start + PICKER_PAGE_SIZE);
  }, [filteredPickerPulls, pickerPage]);

  const distinctEligibleCount = useMemo(
    () => new Set(eligiblePulls.map((p) => p.card.id)).size,
    [eligiblePulls],
  );

  const addSlabToDeck = (pull: PullRecord) => {
    if (selectedIds.includes(pull.pullId)) return;
    if (selectedDefIds.has(pull.card.id)) return;
    if (selectedIds.length >= DECK_SIZE) return;
    setSelectedIds((prev) => [...prev, pull.pullId]);
  };

  const removeSlot = (idx: number) => {
    setSelectedIds((prev) => prev.filter((_, i) => i !== idx));
  };

  const swapLanes = (a: number, b: number) => {
    setSelectedIds((prev) => {
      if (a < 0 || b < 0 || a >= prev.length || b >= prev.length) return prev;
      const next = [...prev];
      const tmp = next[a];
      next[a] = next[b];
      next[b] = tmp;
      return next;
    });
  };

  const handleAutoFill = () => {
    const auto = pickAutoLegalDeck(ownedItems);
    if (auto.length === DECK_SIZE) {
      setSelectedIds(auto.map((p) => p.pullId));
    }
  };

  const isDefenseOn = Boolean(savedDeck?.isDefenseEligible);

  return (
    <div className="grid gap-5" data-testid="deck-builder-panel">
      {/* Top Tactical Stage: 3 Lanes + Star Meter + Save */}
      <div className="panel grid gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-extrabold text-white m-0">
              Active 3-Slab Lineup
            </h2>
            <p className="text-[12.5px] text-slate-400 m-0 mt-0.5">
              Assign 3 distinct cards within the 10-Star cap. Lane positions trigger Vanguard, Tactician, and Anchor rules.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="dd-faction-triangle mono" title="Faction Triangle Advantage">
              <span style={{ color: FACTION_META.spark.color }}>Spark</span>
              <span className="text-slate-500">▶</span>
              <span style={{ color: FACTION_META.nova.color }}>Nova</span>
              <span className="text-slate-500">▶</span>
              <span style={{ color: FACTION_META.sovereign.color }}>Sovereign</span>
              <span className="text-slate-500">▶ Spark</span>
            </span>
          </div>
        </div>

        {/* Invalidated Saved Deck Alert */}
        {hasInvalidSlot && (
          <div className="dd-alert-danger" data-testid="deck-invalid-alert">
            <AlertTriangle size={16} className="shrink-0" />
            <div>
              <strong>Saved deck contains an ineligible Slab.</strong>{" "}
              One or more cards were bought back, traded, or withdrawn. Replace the marked slot(s) and click{" "}
              <strong>Save Deck</strong>.
            </div>
          </div>
        )}

        {/* 3 Lane Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {LANE_ROLE_META.map((laneMeta, idx) => {
            const entry = selectedEntries[idx] || null;
            const fac = entry ? FACTION_META[entry.faction] : null;
            return (
              <div
                key={laneMeta.index}
                data-testid={`deck-slot-${idx}`}
                className={cn(
                  "dd-lane-slot",
                  entry ? "is-filled" : "is-empty",
                  entry && !entry.eligible && "is-invalid",
                )}
                style={
                  fac
                    ? {
                        borderColor: entry && !entry.eligible ? "rgba(244, 63, 94, 0.7)" : fac.border,
                        background: `linear-gradient(160deg, ${fac.bg} 0%, rgba(17, 23, 29, 0.96) 72%)`,
                      }
                    : undefined
                }
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="mono text-[10.5px] font-bold uppercase tracking-wider text-slate-300">
                      {laneMeta.short} · {laneMeta.name}
                    </div>
                    <div className="text-[11px] text-slate-400 mt-0.5">{laneMeta.rule}</div>
                  </div>
                  {entry ? (
                    <button
                      type="button"
                      onClick={() => removeSlot(idx)}
                      className="dd-icon-btn"
                      aria-label={`Remove card from ${laneMeta.short}`}
                      title="Remove from slot"
                    >
                      <X size={13} />
                    </button>
                  ) : null}
                </div>

                {entry ? (
                  <div className="grid gap-2 mt-2">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="dd-faction-pill mono"
                        style={{
                          color: fac?.color,
                          background: fac?.bg,
                          borderColor: fac?.border,
                        }}
                      >
                        {fac?.label}
                      </span>
                      <span className="dd-star-pill mono" title={`${entry.stars} Star Cost`}>
                        <Star size={11} className="fill-amber-400 text-amber-400" />
                        <span>{entry.stars}★</span>
                      </span>
                    </div>

                    <div className="text-[14px] font-bold text-white leading-snug truncate" title={entry.name}>
                      {entry.name}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 mono text-[11px] text-slate-300">
                      <span className="uppercase">{entry.rarity}</span>
                      <span className="text-slate-600">·</span>
                      <span>{entry.grade}</span>
                      <span className="text-slate-600">·</span>
                      <span className="text-[#c7f284] font-bold">
                        {entry.basePower + entry.gradeBonus} BP
                      </span>
                      {entry.isDaily ? (
                        <span className="dd-tag-daily">FREE_DAILY</span>
                      ) : entry.isVault ? (
                        <span className="dd-tag-vault">VAULT</span>
                      ) : null}
                    </div>

                    {entry.invalidReason ? (
                      <div className="text-[11px] font-semibold text-rose-400">
                        {entry.invalidReason}
                      </div>
                    ) : null}

                    <div className="flex items-center justify-between pt-1.5 border-t border-white/10">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() => swapLanes(idx, idx - 1)}
                        className="dd-move-btn"
                        aria-label={`Move ${entry.name} left`}
                      >
                        <ArrowLeft size={12} />
                        <span>Left</span>
                      </button>
                      <button
                        type="button"
                        disabled={idx >= selectedIds.length - 1}
                        onClick={() => swapLanes(idx, idx + 1)}
                        className="dd-move-btn"
                        aria-label={`Move ${entry.name} right`}
                      >
                        <span>Right</span>
                        <ArrowRight size={12} />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="dd-empty-slot-body">
                    <Plus size={18} className="text-slate-500" />
                    <span>Pick an owned Slab below</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Budget Meter + Deck Name + Actions */}
        <div className="dd-builder-footer">
          <div className="grid gap-2 flex-1 min-w-[230px]">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-semibold text-slate-300">Star Budget Cap</span>
              <span
                data-testid="deck-star-meter"
                className={cn(
                  "mono font-bold tabular-nums",
                  totalStars > MAX_DECK_STARS ? "text-rose-400" : "text-[#c7f284]",
                )}
              >
                {totalStars} / {MAX_DECK_STARS} ★
              </span>
            </div>
            <div className="dd-star-pips" aria-hidden="true">
              {Array.from({ length: MAX_DECK_STARS }, (_, pipIdx) => {
                const active = pipIdx < totalStars;
                const over = totalStars > MAX_DECK_STARS;
                return (
                  <span
                    key={pipIdx}
                    className={cn(
                      "dd-star-pip",
                      active && (over ? "is-over" : "is-filled"),
                    )}
                  />
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-400">
              <span className="dd-synergy-chip mono">
                <Sparkles size={11} className="text-[#c7f284]" />
                <span>{synergy.label}</span>
              </span>
              {totalStars > MAX_DECK_STARS ? (
                <span className="text-rose-400 font-semibold">
                  Exceeds 10★ cap — swap a high-rarity Slab for Common/Uncommon.
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <label className="grid gap-1">
              <span className="sr-only">Deck name</span>
              <input
                type="text"
                maxLength={32}
                value={deckName}
                onChange={(e) => setDeckName(e.target.value)}
                placeholder="Deck name"
                data-testid="deck-name-input"
                className="dd-input mono"
              />
            </label>

            <button
              type="button"
              onClick={handleAutoFill}
              disabled={distinctEligibleCount < 3 || saving}
              data-testid="deck-autofill-btn"
              className="btn btn-sm min-h-[42px]"
            >
              <Wand2 size={13} />
              <span>Auto-Fill</span>
            </button>

            <button
              type="button"
              disabled={!isDraftLegal || saving}
              data-testid="save-deck-btn"
              onClick={() => void onSaveDeck(deckName, selectedIds)}
              className="btn btn-primary btn-sm min-h-[42px] px-4"
            >
              <Check size={14} />
              <span>{saving ? "Saving…" : isDirty ? "Save Deck" : "Saved"}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Explicit Defense Privacy Opt-In Card (DEFAULT FALSE) */}
      <div className="panel dd-consent-card" data-testid="defense-consent-card">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid gap-1.5 max-w-[680px]">
            <div className="flex flex-wrap items-center gap-2">
              <Shield size={16} className={isDefenseOn ? "text-emerald-400" : "text-slate-400"} />
              <h3 className="m-0 text-[14.5px] font-extrabold text-white">
                Async Ghost PvP Defense Opt-In
              </h3>
              <span
                className={cn(
                  "mono text-[10px] font-bold px-2 py-0.5 rounded-full border",
                  isDefenseOn
                    ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                    : "bg-slate-500/15 border-slate-500/30 text-slate-300",
                )}
                data-testid="defense-consent-status"
              >
                {isDefenseOn ? "ON · DEFENSE ACTIVE" : "OFF · PRIVATE (DEFAULT)"}
              </span>
            </div>
            <p className="m-0 text-[12.5px] text-slate-300 leading-relaxed">
              Independent from your Public Collector Showcase and{" "}
              <strong className="text-white">OFF by default</strong>. When enabled, other duelists only see{" "}
              <strong className="text-white">
                faction counts, total stars, and your Lane 1 Vanguard card
              </strong>
              . Lanes 2–3, FMV values, Walrus salts, Vault history, and private Showcase text stay hidden — and{" "}
              <strong className="text-emerald-300">passive defeats never drop your Seasonal Rating</strong>.
            </p>
          </div>

          <button
            type="button"
            role="switch"
            aria-checked={isDefenseOn}
            disabled={!savedDeck || (!savedDeck.isDeckValid && !isDefenseOn) || togglingConsent}
            data-testid="defense-consent-toggle"
            onClick={() => void onToggleDefenseConsent(!isDefenseOn)}
            className={cn(
              "btn btn-sm min-h-[42px] px-4 shrink-0",
              isDefenseOn ? "btn-primary" : "",
            )}
          >
            {isDefenseOn ? <Eye size={14} /> : <EyeOff size={14} />}
            <span>
              {togglingConsent
                ? "Updating…"
                : isDefenseOn
                  ? "Disable Defense PvP"
                  : "Allow Challenges"}
            </span>
          </button>
        </div>
        {!savedDeck ? (
          <div className="mono text-[11px] text-slate-400 flex items-center gap-1.5 mt-1">
            <Lock size={11} />
            <span>Save a legal 3-Slab deck first to unlock Defense Opt-In.</span>
          </div>
        ) : null}
      </div>

      {/* Vault Slab Picker */}
      <div className="panel grid gap-3.5" data-testid="deck-slab-picker">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h3 className="m-0 text-[14.5px] font-extrabold text-white">
              Eligible Owned Slabs ({eligiblePulls.length})
            </h3>
            <p className="m-0 text-[12px] text-slate-400">
              Includes verified Arc USDC Slabs and <code>FREE_DAILY</code> Capsule cards. Duplicate card definitions cannot share one deck.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500 pointer-events-none" />
              <input
                type="text"
                data-testid="deck-picker-search"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setPickerPage(1);
                }}
                placeholder="Search slab..."
                className="ax-input"
                style={{ paddingLeft: 28, height: 32, fontSize: 12, width: 168 }}
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "spark", label: "Spark" },
                  { id: "nova", label: "Nova" },
                  { id: "sovereign", label: "Sovereign" },
                  { id: "daily", label: "Daily Free" },
                ] as Array<{ id: PickerFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFilter(tab.id);
                    setPickerPage(1);
                  }}
                  className={cn("btn btn-sm", filter === tab.id && "btn-primary")}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {distinctEligibleCount < 3 ? (
          <div className="dd-onboarding-box" data-testid="deck-onboarding-callout">
            <div className="grid gap-1">
              <strong className="text-[13.5px] text-white">
                You currently have {distinctEligibleCount} of 3 distinct eligible Slabs
              </strong>
              <p className="m-0 text-[12.5px] text-slate-300">
                Collect Daily Free Capsules (1 per UTC day) or rip packs — or jump straight into{" "}
                <strong>Starter Loaner Practice</strong> right now with zero cards required.
              </p>
            </div>
            <button
              type="button"
              data-testid="jump-loaner-practice-btn"
              onClick={onJumpToPractice}
              className="btn btn-primary btn-sm min-h-[42px] shrink-0"
            >
              <span>Play Starter Loaner Practice</span>
            </button>
          </div>
        ) : null}

        {filteredPickerPulls.length === 0 ? (
          <div className="py-7 text-center text-[12.5px] text-slate-400">
            No eligible owned Slabs match this filter.
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {pagedPickerPulls.map((pull) => {
              const faction = resolveClientCombatFaction(pull);
              const fac = FACTION_META[faction];
              const stars = STAR_COST_BY_RARITY[pull.card.rarity] || 1;
              const bp = (BASE_POWER_BY_RARITY[pull.card.rarity] || 100) + computeClientGradeBonus(pull.card.grade);
              const isSelected = selectedIds.includes(pull.pullId);
              const isDupDef = !isSelected && selectedDefIds.has(pull.card.id);
              const isDeckFull = !isSelected && selectedIds.length >= DECK_SIZE;
              const disabled = isSelected || isDupDef || isDeckFull;
              const isDaily = pull.machineId === "daily_capsule" || pull.fundingSource === "FREE_DAILY";

              return (
                <button
                  key={pull.pullId}
                  type="button"
                  disabled={disabled}
                  data-testid={`picker-card-${pull.pullId}`}
                  onClick={() => addSlabToDeck(pull)}
                  className={cn(
                    "dd-picker-card text-left",
                    isSelected && "is-selected",
                    disabled && !isSelected && "is-disabled",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="dd-faction-pill mono"
                      style={{ color: fac.color, background: fac.bg, borderColor: fac.border }}
                    >
                      {fac.short}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {isDaily ? <span className="dd-tag-daily mono">DAILY</span> : null}
                      <span className="dd-star-pill mono">
                        <Star size={10} className="fill-amber-400 text-amber-400" />
                        <span>{stars}★</span>
                      </span>
                    </div>
                  </div>

                  <div className="text-[13px] font-bold text-white truncate mt-1.5">
                    {pull.card.name}
                  </div>

                  <div className="flex items-center justify-between mt-1 mono text-[11px] text-slate-400">
                    <span>
                      {pull.card.rarity.toUpperCase()} · {bp} BP
                    </span>
                    <span className={cn("font-bold", isSelected ? "text-[#c7f284]" : "text-slate-300")}>
                      {isSelected
                        ? "In Deck"
                        : isDupDef
                          ? "Duplicate Card"
                          : isDeckFull
                            ? "Deck Full"
                            : "+ Add"}
                    </span>
                  </div>
                </button>
              );
            })}
            </div>
            <PaginationBar
              variant="compact"
              page={pickerPage}
              pageSize={PICKER_PAGE_SIZE}
              total={filteredPickerPulls.length}
              totalPages={pickerTotalPages}
              itemLabel="slabs"
              testIdPrefix="deck-picker-pagination"
              onPageChange={setPickerPage}
            />
          </>
        )}
      </div>
    </div>
  );
}
