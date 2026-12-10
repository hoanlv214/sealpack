import {
  Bot,
  Clock,
  Lock,
  RefreshCw,
  Shield,
  Sparkles,
  Star,
  Swords,
  Trophy,
  Wrench,
} from "lucide-react";
import type {
  DuelDeckDTO,
  DuelOpponentOfferDTO,
  DuelStandingDTO,
} from "../services/api";
import {
  BOT_RATING_CAP,
  DAILY_DUEL_MATCH_XP_CAP,
  DAILY_RANKED_RATING_DUEL_CAP,
  FACTION_META,
  TIER_META,
} from "../utils/deckDuelHelpers";
import { cn } from "../utils/cn";

interface DeckDuelArenaPanelProps {
  savedDeck: DuelDeckDTO | null;
  opponents: DuelOpponentOfferDTO[];
  standing: DuelStandingDTO | null;
  dailyXpRemaining: number;
  dailyRatingRemaining: number;
  loadingOpponents: boolean;
  playingKey: string | null;
  onRefreshOpponents: () => void;
  onPlayRanked: (offer: DuelOpponentOfferDTO) => void;
  onPlayPractice: (usesLoaner: boolean) => void;
  onEditDeck: () => void;
}

export function DeckDuelArenaPanel({
  savedDeck,
  opponents,
  standing,
  dailyXpRemaining,
  dailyRatingRemaining,
  loadingOpponents,
  playingKey,
  onRefreshOpponents,
  onPlayRanked,
  onPlayPractice,
  onEditDeck,
}: DeckDuelArenaPanelProps) {
  const tierInfo = TIER_META[standing?.tier || "BRONZE"];
  const rating = standing?.rating ?? 1000;
  const deckValid = Boolean(savedDeck?.isDeckValid);
  const busy = playingKey !== null;

  return (
    <div className="grid gap-5" data-testid="deck-duel-arena">
      {/* Standing HUD + Daily Reward Caps */}
      <div className="dd-hud-grid">
        <div className="panel dd-standing-card">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div
                className="dd-tier-crest mono"
                style={{
                  color: tierInfo.color,
                  background: tierInfo.bg,
                  borderColor: tierInfo.border,
                }}
              >
                <Trophy size={18} />
              </div>
              <div>
                <div className="mono text-[10.5px] uppercase tracking-wider text-slate-400">
                  Seasonal Challenger Rating (S1)
                </div>
                <div className="flex items-center gap-2 mt-0.5">
                  <strong className="mono text-[22px] font-black text-white tabular-nums" data-testid="arena-rating-value">
                    {rating}
                  </strong>
                  <span
                    className="mono text-[10.5px] font-bold px-2 py-0.5 rounded-full border"
                    style={{
                      color: tierInfo.color,
                      background: tierInfo.bg,
                      borderColor: tierInfo.border,
                    }}
                  >
                    {tierInfo.label}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-5 mono text-[12px]">
              <div>
                <div className="text-[10.5px] text-slate-400">W / L / D</div>
                <strong className="text-white tabular-nums">
                  {standing?.wins ?? 0} / {standing?.losses ?? 0} / {standing?.draws ?? 0}
                </strong>
              </div>
              <div>
                <div className="text-[10.5px] text-slate-400">Defenses Won</div>
                <strong className="text-emerald-300 tabular-nums">{standing?.defensesWon ?? 0}</strong>
              </div>
              <div>
                <div className="text-[10.5px] text-slate-400">Streak</div>
                <strong className="text-[#c7f284] tabular-nums">{standing?.winStreak ?? 0}</strong>
              </div>
            </div>
          </div>
        </div>

        <div className="panel dd-caps-card">
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="text-slate-300 font-semibold">Daily Ranked XP Duels</span>
            <span className="mono font-bold text-[#c7f284] tabular-nums">
              {dailyXpRemaining} / {DAILY_DUEL_MATCH_XP_CAP} left
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-[12px]">
            <span className="text-slate-300 font-semibold">Daily Rating Duels</span>
            <span className="mono font-bold text-cyan-300 tabular-nums">
              {dailyRatingRemaining} / {DAILY_RANKED_RATING_DUEL_CAP} left
            </span>
          </div>
          <div className="text-[11px] text-slate-400">
            Bot Rating rewards cap at {BOT_RATING_CAP}. Cooldown applies once per PvP wallet per UTC day.
          </div>
        </div>
      </div>

      {/* Active Deck Strip */}
      <div className="panel flex flex-wrap items-center justify-between gap-3 py-3 px-4" data-testid="arena-active-deck-strip">
        {deckValid && savedDeck ? (
          <>
            <div className="flex flex-wrap items-center gap-2.5 min-w-0">
              <span className="mono text-[11px] font-bold text-[#c7f284]">READY LINEUP:</span>
              <strong className="text-[13.5px] text-white truncate">{savedDeck.deckName}</strong>
              <span className="mono text-[11px] text-slate-300">
                ({savedDeck.totalStars}★ · {savedDeck.synergyKind?.replace("_", " ") || "MIXED"})
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {savedDeck.slots.map((s, idx) => {
                  const fac = FACTION_META[s.combatFaction];
                  return (
                    <span
                      key={s.cardInstanceId}
                      className="dd-mini-slot mono"
                      style={{ borderColor: fac.border, background: fac.bg }}
                    >
                      <span className="text-slate-400">L{idx + 1}:</span>
                      <span className="text-white truncate max-w-[110px]">{s.name}</span>
                    </span>
                  );
                })}
              </div>
            </div>
            <button
              type="button"
              onClick={onEditDeck}
              className="btn btn-sm"
              data-testid="arena-edit-deck-btn"
            >
              <Wrench size={13} />
              <span>Edit / Reorder</span>
            </button>
          </>
        ) : (
          <>
            <div className="text-[12.5px] text-amber-300">
              <strong>No valid Ranked deck equipped.</strong>{" "}
              Save a 3-Slab Deck to unlock Ranked duels — or play Starter Loaner Practice below right now.
            </div>
            <button
              type="button"
              onClick={onEditDeck}
              className="btn btn-primary btn-sm"
              data-testid="arena-build-deck-btn"
            >
              <Wrench size={13} />
              <span>Build Deck</span>
            </button>
          </>
        )}
      </div>

      {/* Matchmaking Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0 text-[16px] font-extrabold text-white">
            Scouted Opponents &amp; Practice
          </h2>
          <p className="m-0 text-[12px] text-slate-400">
            Partial Intel exposes Lane 1 Vanguard and faction distribution while keeping Lanes 2–3 sealed until clash.
          </p>
        </div>
        <button
          type="button"
          disabled={loadingOpponents || busy}
          onClick={onRefreshOpponents}
          data-testid="refresh-opponents-btn"
          className="btn btn-sm"
        >
          <RefreshCw size={13} className={loadingOpponents ? "animate-spin" : ""} />
          <span>{loadingOpponents ? "Scouting…" : "Refresh Offers"}</span>
        </button>
      </div>

      {/* Opponent Cards + Practice Sandbox Card */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {opponents.map((offer) => {
          const van = offer.partialIntel.revealedVanguard;
          const vanFac = FACTION_META[van.combatFaction];
          const oppTier = TIER_META[offer.defenderTier];
          const isThisPlaying = playingKey === offer.offerId;
          return (
            <div
              key={offer.offerId}
              data-testid={`opponent-card-${offer.mode.toLowerCase()}`}
              className="panel dd-opponent-card"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    {offer.defenderIsBot ? (
                      <Bot size={15} className="text-cyan-400 shrink-0" />
                    ) : (
                      <Shield size={15} className="text-[#c7f284] shrink-0" />
                    )}
                    <strong className="text-[14.5px] text-white">{offer.defenderDisplayLabel}</strong>
                    <span
                      className={cn(
                        "mono text-[10px] font-bold px-2 py-0.5 rounded-full border",
                        offer.defenderIsBot
                          ? "bg-cyan-500/15 border-cyan-400/40 text-cyan-300"
                          : "bg-lime-400/15 border-lime-400/40 text-[#c7f284]",
                      )}
                    >
                      {offer.defenderIsBot ? "RANKED BOT" : "RANKED PVP"}
                    </span>
                  </div>
                  <div className="mono text-[11px] text-slate-400 mt-1 flex flex-wrap items-center gap-2">
                    <span>
                      Rating: <strong className="text-white">{offer.defenderRating}</strong>
                    </span>
                    <span style={{ color: oppTier.color }}>{oppTier.label}</span>
                    <span className="flex items-center gap-1">
                      <Clock size={10} /> Offer valid 5m
                    </span>
                  </div>
                </div>

                <span className="dd-star-pill mono">
                  <Star size={11} className="fill-amber-400 text-amber-400" />
                  <span>{offer.partialIntel.totalStars}★</span>
                </span>
              </div>

              {/* Partial Intel Display */}
              <div className="dd-intel-box">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="mono uppercase text-slate-400 font-bold">Partial Intel</span>
                  <div className="flex items-center gap-2 mono">
                    {(["spark", "nova", "sovereign"] as const).map((f) => (
                      <span key={f} style={{ color: FACTION_META[f].color }}>
                        {FACTION_META[f].short}:{offer.partialIntel.factionCounts[f]}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 mt-2">
                  {/* Revealed Lane 1 Vanguard */}
                  <div
                    className="dd-intel-slot is-revealed"
                    style={{ borderColor: vanFac.border, background: vanFac.bg }}
                  >
                    <div className="mono text-[9.5px] text-slate-300 font-bold">L1 VANGUARD</div>
                    <div className="text-[12px] font-bold text-white truncate mt-0.5" title={van.name}>
                      {van.name}
                    </div>
                    <div className="mono text-[10px] text-slate-300 mt-0.5">
                      {vanFac.short} · {van.stars}★
                    </div>
                  </div>

                  {/* Sealed Lanes 2 & 3 */}
                  <div className="dd-intel-slot is-sealed">
                    <Lock size={12} className="text-slate-500" />
                    <span className="mono text-[10px] text-slate-400">L2 TACTICIAN</span>
                    <span className="text-[10.5px] text-slate-500">Hidden</span>
                  </div>
                  <div className="dd-intel-slot is-sealed">
                    <Lock size={12} className="text-slate-500" />
                    <span className="mono text-[10px] text-slate-400">L3 ANCHOR</span>
                    <span className="text-[10.5px] text-slate-500">Hidden</span>
                  </div>
                </div>
              </div>

              <button
                type="button"
                disabled={!deckValid || busy}
                data-testid={`challenge-offer-${offer.mode.toLowerCase()}`}
                onClick={() => onPlayRanked(offer)}
                className="btn btn-primary btn-sm min-h-[44px] w-full justify-center"
              >
                <Swords size={14} />
                <span>
                  {isThisPlaying
                    ? "Resolving Duel…"
                    : deckValid
                      ? "Challenge (Free · $0 USDC)"
                      : "Equip Legal Deck First"}
                </span>
              </button>
            </div>
          );
        })}

        {/* Starter Loaner Practice Card (Always available!) */}
        <div className="panel dd-opponent-card dd-practice-card" data-testid="practice-loaner-card">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles size={15} className="text-amber-300" />
                <strong className="text-[14.5px] text-white">Starter Loaner Practice</strong>
                <span className="mono text-[10px] font-bold px-2 py-0.5 rounded-full border bg-amber-500/15 border-amber-400/40 text-amber-300">
                  PRACTICE SANDBOX
                </span>
              </div>
              <p className="m-0 mt-1 text-[12px] text-slate-300 leading-relaxed">
                Test the 3-Lane engine instantly with Loaner Slabs (zero cards required) or rehearse matchups using your saved deck.{" "}
                <strong>FREE SANDBOX · 0 XP · 0 RATING · NO COOLDOWN.</strong>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2.5 mt-auto pt-2">
            <button
              type="button"
              disabled={busy}
              data-testid="play-loaner-practice-btn"
              onClick={() => onPlayPractice(true)}
              className="btn btn-sm min-h-[44px] flex-1 justify-center"
            >
              <Sparkles size={14} />
              <span>
                {playingKey === "practice-loaner" ? "Simulating…" : "Play Loaner Practice"}
              </span>
            </button>

            {deckValid ? (
              <button
                type="button"
                disabled={busy}
                data-testid="play-deck-practice-btn"
                onClick={() => onPlayPractice(false)}
                className="btn btn-sm min-h-[44px] flex-1 justify-center"
              >
                <Swords size={14} />
                <span>
                  {playingKey === "practice-deck" ? "Simulating…" : "Practice My Deck"}
                </span>
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
