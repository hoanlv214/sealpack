import type { PoolClient } from "pg";

/**
 * Migration 014: Phase 3B — 3-Slab Deck Duel (Forward-Only DDL + Constraints)
 * - Expands sealpack_progression_events.event_type & sealpack_missions.metric_type for Deck Duel progression
 * - Adds sealpack_duel_decks (is_defense_eligible DEFAULT FALSE, non-locking slab pointers)
 * - Adds sealpack_duel_standings (Seasonal Challenger Rating, separate from Collection Score v1)
 * - Adds sealpack_duels (immutable deterministic snapshot + combat_log + result_sha256 + cooldown/idempotency constraints)
 */
export const MIGRATION_014_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  -- 1. Expand sealpack_progression_events.event_type CHECK to include DUEL_PLAYED and DUEL_WON
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_progression_events'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_progression_events DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_progression_events
    ADD CONSTRAINT chk_progression_events_event_type
    CHECK (event_type IN (
      'PACK_OPENED',
      'COMBO_OPENED',
      'CARD_VERIFIED',
      'MISSION_CLAIMED',
      'COLLECTION_SCORE_MILESTONE',
      'CARD_BOUGHT_BACK',
      'BATTLE_PLAYED',
      'BATTLE_WON',
      'GIFT_SENT',
      'GIFT_CLAIMED',
      'TRADE_COMPLETED',
      'VAULT_CONTRIBUTED',
      'VAULT_WON',
      'DAILY_FREE_CLAIMED',
      'DUEL_PLAYED',
      'DUEL_WON'
    ));

  -- 2. Expand sealpack_missions.metric_type CHECK to include DUELS_PLAYED and DUELS_WON
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_missions'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%metric_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_missions DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_missions
    ADD CONSTRAINT chk_missions_metric_type
    CHECK (metric_type IN (
      'PACKS_OPENED',
      'COMBOS_OPENED',
      'DISTINCT_CARDS_VERIFIED',
      'UNIQUE_CARDS_IN_SET',
      'COLLECTION_SCORE',
      'BATTLES_PLAYED',
      'BATTLES_WON',
      'GIFTS_SENT',
      'TRADES_COMPLETED',
      'DAILY_CLAIMS',
      'DAILY_STREAK',
      'DUELS_PLAYED',
      'DUELS_WON'
    ));
END $$;

-- 3. Saved Active 3-Slab Deck per wallet (non-locking pointers, opt-in Ghost defense defaults FALSE)
CREATE TABLE IF NOT EXISTS sealpack_duel_decks (
  wallet_address TEXT PRIMARY KEY CHECK (wallet_address = lower(wallet_address)),
  deck_name TEXT NOT NULL DEFAULT 'Primary 3-Slab Deck'
    CHECK (char_length(deck_name) BETWEEN 1 AND 32),
  slot_1_card_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  slot_2_card_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  slot_3_card_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  deck_hash TEXT NOT NULL,
  is_defense_eligible BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_duel_decks_distinct_slots
    CHECK (
      slot_1_card_id <> slot_2_card_id
      AND slot_1_card_id <> slot_3_card_id
      AND slot_2_card_id <> slot_3_card_id
    )
);

CREATE INDEX IF NOT EXISTS idx_duel_decks_defense_eligible
  ON sealpack_duel_decks (is_defense_eligible, updated_at DESC)
  WHERE is_defense_eligible = TRUE;

-- 4. Seasonal Challenger Standings (separate from Collection Score v1)
CREATE TABLE IF NOT EXISTS sealpack_duel_standings (
  season_id TEXT NOT NULL DEFAULT 'S1',
  wallet_address TEXT NOT NULL CHECK (wallet_address = lower(wallet_address)),
  rating INTEGER NOT NULL DEFAULT 1000 CHECK (rating BETWEEN 600 AND 3000),
  peak_rating INTEGER NOT NULL DEFAULT 1000 CHECK (peak_rating BETWEEN 600 AND 3000),
  wins INTEGER NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses INTEGER NOT NULL DEFAULT 0 CHECK (losses >= 0),
  draws INTEGER NOT NULL DEFAULT 0 CHECK (draws >= 0),
  defenses_won INTEGER NOT NULL DEFAULT 0 CHECK (defenses_won >= 0),
  win_streak INTEGER NOT NULL DEFAULT 0 CHECK (win_streak >= 0),
  best_win_streak INTEGER NOT NULL DEFAULT 0 CHECK (best_win_streak >= 0),
  last_duel_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (season_id, wallet_address)
);

CREATE INDEX IF NOT EXISTS idx_duel_standings_season_rating
  ON sealpack_duel_standings (season_id, rating DESC, wins DESC, updated_at ASC);

-- 5. Immutable Settled Duel Ledger & Deterministic Replay Consistency Record
CREATE TABLE IF NOT EXISTS sealpack_duels (
  duel_id TEXT PRIMARY KEY,
  season_id TEXT NOT NULL DEFAULT 'S1',
  mode TEXT NOT NULL CHECK (mode IN ('RANKED_PVP', 'RANKED_BOT', 'PRACTICE')),
  rules_version TEXT NOT NULL DEFAULT 'deck_duel_v2',
  play_day_utc DATE NOT NULL,
  challenger_wallet TEXT NOT NULL CHECK (challenger_wallet = lower(challenger_wallet)),
  defender_wallet TEXT NOT NULL CHECK (defender_wallet = lower(defender_wallet)),
  defender_is_bot BOOLEAN NOT NULL DEFAULT FALSE,
  uses_loaner BOOLEAN NOT NULL DEFAULT FALSE,
  challenger_deck_hash TEXT NOT NULL,
  defender_deck_hash TEXT NOT NULL,
  offer_id TEXT NULL,
  idempotency_key TEXT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('CHALLENGER_WIN', 'DEFENDER_WIN', 'DRAW')),
  tie_breaker_used TEXT NOT NULL
    CHECK (tie_breaker_used IN ('LANE_WINS', 'TOTAL_POWER', 'HIGHEST_LANE', 'EXACT_DRAW')),
  challenger_lane_wins SMALLINT NOT NULL CHECK (challenger_lane_wins BETWEEN 0 AND 3),
  defender_lane_wins SMALLINT NOT NULL CHECK (defender_lane_wins BETWEEN 0 AND 3),
  challenger_total_power INTEGER NOT NULL CHECK (challenger_total_power >= 0),
  defender_total_power INTEGER NOT NULL CHECK (defender_total_power >= 0),
  rating_before INTEGER NOT NULL CHECK (rating_before BETWEEN 600 AND 3000),
  rating_after INTEGER NOT NULL CHECK (rating_after BETWEEN 600 AND 3000),
  raw_rating_delta INTEGER NOT NULL DEFAULT 0,
  rating_delta INTEGER NOT NULL DEFAULT 0,
  rating_applied BOOLEAN NOT NULL DEFAULT FALSE,
  rating_capped BOOLEAN NOT NULL DEFAULT FALSE,
  rating_cap_reason TEXT NULL,
  xp_awarded INTEGER NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  input_snapshot JSONB NOT NULL,
  combat_log JSONB NOT NULL,
  result_sha256 TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_duels_no_self_play CHECK (challenger_wallet <> defender_wallet),
  CONSTRAINT chk_duels_loaner_practice_only CHECK (NOT (uses_loaner = TRUE AND mode <> 'PRACTICE')),
  CONSTRAINT chk_duels_actual_delta_consistent CHECK (rating_after - rating_before = rating_delta),
  CONSTRAINT chk_duels_bot_cap CHECK (NOT (mode = 'RANKED_BOT' AND rating_applied = TRUE AND rating_after > 1100))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_duels_challenger_idem
  ON sealpack_duels (challenger_wallet, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_duels_offer_id
  ON sealpack_duels (offer_id)
  WHERE offer_id IS NOT NULL;

-- Pair cooldown identity strictly excludes deck hashes: (season_id, challenger_wallet, defender_wallet, play_day_utc)
CREATE UNIQUE INDEX IF NOT EXISTS uq_duels_ranked_pair_day
  ON sealpack_duels (season_id, challenger_wallet, defender_wallet, play_day_utc)
  WHERE mode = 'RANKED_PVP';

CREATE INDEX IF NOT EXISTS idx_duels_challenger_day
  ON sealpack_duels (challenger_wallet, play_day_utc DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_duels_created_at
  ON sealpack_duels (created_at DESC);
`;

/**
 * Ops rollback reference SQL (never executed automatically during startup).
 */
export const MIGRATION_014_DOWN_SQL = `
DROP TABLE IF EXISTS sealpack_duels CASCADE;
DROP TABLE IF EXISTS sealpack_duel_standings CASCADE;
DROP TABLE IF EXISTS sealpack_duel_decks CASCADE;

DELETE FROM sealpack_player_missions
WHERE mission_id IN ('daily_play_1_duel', 'daily_win_1_duel', 'milestone_win_5_duels', 'milestone_win_15_duels');

DELETE FROM sealpack_missions
WHERE mission_id IN ('daily_play_1_duel', 'daily_win_1_duel', 'milestone_win_5_duels', 'milestone_win_15_duels');

DELETE FROM sealpack_player_cosmetics
WHERE cosmetic_id IN ('frame_tactician_prism', 'badge_duel_tactician');

DELETE FROM sealpack_cosmetics
WHERE cosmetic_id IN ('frame_tactician_prism', 'badge_duel_tactician');

DELETE FROM sealpack_progression_events
WHERE event_type IN ('DUEL_PLAYED', 'DUEL_WON');

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_progression_events'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_progression_events DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_progression_events
    ADD CONSTRAINT chk_progression_events_event_type
    CHECK (event_type IN (
      'PACK_OPENED',
      'COMBO_OPENED',
      'CARD_VERIFIED',
      'MISSION_CLAIMED',
      'COLLECTION_SCORE_MILESTONE',
      'CARD_BOUGHT_BACK',
      'BATTLE_PLAYED',
      'BATTLE_WON',
      'GIFT_SENT',
      'GIFT_CLAIMED',
      'TRADE_COMPLETED',
      'VAULT_CONTRIBUTED',
      'VAULT_WON',
      'DAILY_FREE_CLAIMED'
    ));

  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_missions'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%metric_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_missions DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_missions
    ADD CONSTRAINT chk_missions_metric_type
    CHECK (metric_type IN (
      'PACKS_OPENED',
      'COMBOS_OPENED',
      'DISTINCT_CARDS_VERIFIED',
      'UNIQUE_CARDS_IN_SET',
      'COLLECTION_SCORE',
      'BATTLES_PLAYED',
      'BATTLES_WON',
      'GIFTS_SENT',
      'TRADES_COMPLETED',
      'DAILY_CLAIMS',
      'DAILY_STREAK'
    ));
END $$;

DELETE FROM sealpack_schema_migrations WHERE version IN ('014', '014_seed');
`;

export async function applyDeckDuelMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_014_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('014', 'deck_duel_v2_tables_constraints_indexes')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
