import type { PoolClient } from "pg";

/**
 * Migration 012: Retention Foundation (Bước 1)
 * - Isolated FREE_DAILY funding_source + DAILY_FREE origin_type (strictly collectible-only, never buyback-eligible)
 * - Expands progression events & mission metrics for Daily Free Pull + Streak progression
 * - Adds sealpack_daily_claims (with DB-enforced UNIQUE(wallet_address, claim_day_utc)) & sealpack_daily_streaks
 * - Adds opt-in sealpack_collector_profiles (is_public DEFAULT FALSE) for Public Collector Showcase
 */
export const MIGRATION_012_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  -- 1. Expand sealpack_card_instances.funding_source CHECK to include FREE_DAILY
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_card_instances'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%funding_source%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_card_instances DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_card_instances
    ADD CONSTRAINT chk_card_instances_funding_source
    CHECK (funding_source IN ('REAL_USDC', 'SPONSORED_DEMO', 'HOUSE_BOT', 'UNKNOWN_LEGACY', 'FREE_DAILY'));

  -- 2. Expand sealpack_card_instances.origin_type CHECK to include DAILY_FREE
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_card_instances'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%origin_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_card_instances DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_card_instances
    ADD CONSTRAINT chk_card_instances_origin_type
    CHECK (origin_type IN ('PACK_PULL', 'VAULT_GRAIL', 'BATTLE_PULL', 'GIFT_PULL', 'DAILY_FREE'));

  -- 3. Expand sealpack_progression_events.event_type CHECK to include DAILY_FREE_CLAIMED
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

  -- 4. Expand sealpack_missions.metric_type CHECK to include DAILY_CLAIMS and DAILY_STREAK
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

-- 5. Daily Free Pull Claims (DB-enforced 1 claim per wallet per UTC calendar day)
CREATE TABLE IF NOT EXISTS sealpack_daily_claims (
  claim_id TEXT PRIMARY KEY,
  wallet_address TEXT NOT NULL CHECK (wallet_address = lower(wallet_address)),
  claim_day_utc DATE NOT NULL,
  card_instance_id TEXT NOT NULL UNIQUE REFERENCES sealpack_card_instances(card_instance_id),
  streak_day INTEGER NOT NULL CHECK (streak_day >= 1),
  xp_awarded INTEGER NOT NULL DEFAULT 0 CHECK (xp_awarded >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_daily_claims_wallet_day UNIQUE (wallet_address, claim_day_utc)
);

CREATE INDEX IF NOT EXISTS idx_daily_claims_day
  ON sealpack_daily_claims (claim_day_utc DESC);

CREATE INDEX IF NOT EXISTS idx_daily_claims_wallet_created
  ON sealpack_daily_claims (wallet_address, created_at DESC);

-- 6. Daily Streak State Table
CREATE TABLE IF NOT EXISTS sealpack_daily_streaks (
  wallet_address TEXT PRIMARY KEY CHECK (wallet_address = lower(wallet_address)),
  current_streak INTEGER NOT NULL DEFAULT 0 CHECK (current_streak >= 0),
  longest_streak INTEGER NOT NULL DEFAULT 0 CHECK (longest_streak >= 0),
  total_claims INTEGER NOT NULL DEFAULT 0 CHECK (total_claims >= 0),
  last_claim_day_utc DATE NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Opt-in Public Collector Showcase Profiles (fail-closed: is_public DEFAULT FALSE)
CREATE TABLE IF NOT EXISTS sealpack_collector_profiles (
  wallet_address TEXT PRIMARY KEY CHECK (wallet_address = lower(wallet_address)),
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  display_name TEXT NULL,
  bio TEXT NULL,
  featured_card_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_collector_profiles_public
  ON sealpack_collector_profiles (is_public)
  WHERE is_public = TRUE;
`;

export async function applyRetentionFoundationMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_012_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('012', 'retention_foundation_daily_showcase_telemetry')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
