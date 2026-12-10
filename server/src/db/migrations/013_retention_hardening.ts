import type { PoolClient } from "pg";

/**
 * Migration 013: Retention Foundation Hardening (Forward-Only DDL + Constraints)
 * - Enforces DB-level length/size CHECK constraints on sealpack_collector_profiles
 * - Adds idempotency_key + partial unique index on sealpack_daily_claims for safe retry recovery
 */
export const MIGRATION_013_DDL_SQL = `
-- 1. Pre-sanitize any legacy profile values before adding strict CHECK constraints
UPDATE sealpack_collector_profiles
SET display_name = LEFT(display_name, 32)
WHERE display_name IS NOT NULL AND char_length(display_name) > 32;

UPDATE sealpack_collector_profiles
SET bio = LEFT(bio, 160)
WHERE bio IS NOT NULL AND char_length(bio) > 160;

UPDATE sealpack_collector_profiles
SET featured_card_ids = '[]'::jsonb
WHERE jsonb_typeof(featured_card_ids) <> 'array';

UPDATE sealpack_collector_profiles
SET featured_card_ids = COALESCE(
  (
    SELECT jsonb_agg(elem ORDER BY ord)
    FROM jsonb_array_elements(featured_card_ids) WITH ORDINALITY AS t(elem, ord)
    WHERE ord <= 3
  ),
  '[]'::jsonb
)
WHERE jsonb_typeof(featured_card_ids) = 'array' AND jsonb_array_length(featured_card_ids) > 3;

DO $$
BEGIN
  ALTER TABLE sealpack_collector_profiles
    DROP CONSTRAINT IF EXISTS chk_collector_profiles_display_name_len;
  ALTER TABLE sealpack_collector_profiles
    ADD CONSTRAINT chk_collector_profiles_display_name_len
    CHECK (display_name IS NULL OR char_length(display_name) <= 32);

  ALTER TABLE sealpack_collector_profiles
    DROP CONSTRAINT IF EXISTS chk_collector_profiles_bio_len;
  ALTER TABLE sealpack_collector_profiles
    ADD CONSTRAINT chk_collector_profiles_bio_len
    CHECK (bio IS NULL OR char_length(bio) <= 160);

  ALTER TABLE sealpack_collector_profiles
    DROP CONSTRAINT IF EXISTS chk_collector_profiles_featured_card_ids;
  ALTER TABLE sealpack_collector_profiles
    ADD CONSTRAINT chk_collector_profiles_featured_card_ids
    CHECK (jsonb_typeof(featured_card_ids) = 'array' AND jsonb_array_length(featured_card_ids) <= 3);
END $$;

-- 2. Add idempotency_key for safe network-retry replay on POST /api/daily/claim
ALTER TABLE sealpack_daily_claims
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_claims_wallet_day_idem
  ON sealpack_daily_claims (wallet_address, claim_day_utc, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
`;

/**
 * Ops rollback reference SQL (never executed automatically during startup).
 */
export const MIGRATION_013_DOWN_SQL = `
DROP INDEX IF EXISTS uq_daily_claims_wallet_day_idem;
ALTER TABLE sealpack_daily_claims DROP COLUMN IF EXISTS idempotency_key;
ALTER TABLE sealpack_collector_profiles DROP CONSTRAINT IF EXISTS chk_collector_profiles_featured_card_ids;
ALTER TABLE sealpack_collector_profiles DROP CONSTRAINT IF EXISTS chk_collector_profiles_bio_len;
ALTER TABLE sealpack_collector_profiles DROP CONSTRAINT IF EXISTS chk_collector_profiles_display_name_len;
DELETE FROM sealpack_schema_migrations WHERE version IN ('013', '013_seed');
`;

export async function applyRetentionHardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_013_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('013', 'retention_hardening_constraints_and_idempotency')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
