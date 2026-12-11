import type { PoolClient } from "pg";

/**
 * Migration 015: Phase 3 Deep-Review Hardening Indexes.
 * - Cross-UTC-midnight Daily Claim idempotency uniqueness per (wallet_address, idempotency_key)
 * - Fast defender_wallet / challenger_wallet history indexes for sealpack_duels
 */
export const MIGRATION_015_DDL_SQL = `
WITH dups AS (
  SELECT
    claim_id,
    ROW_NUMBER() OVER (
      PARTITION BY wallet_address, idempotency_key
      ORDER BY claim_day_utc ASC, created_at ASC
    ) AS rn
  FROM sealpack_daily_claims
  WHERE idempotency_key IS NOT NULL
)
UPDATE sealpack_daily_claims
SET idempotency_key = NULL
WHERE claim_id IN (SELECT claim_id FROM dups WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS uq_daily_claims_wallet_idem
  ON sealpack_daily_claims (wallet_address, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_duels_defender_created
  ON sealpack_duels (defender_wallet, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_duels_challenger_created
  ON sealpack_duels (challenger_wallet, created_at DESC);
`;

/**
 * Ops rollback reference SQL for Migration 015.
 */
export const MIGRATION_015_DOWN_SQL = `
DROP INDEX IF EXISTS idx_duels_challenger_created;
DROP INDEX IF EXISTS idx_duels_defender_created;
DROP INDEX IF EXISTS uq_daily_claims_wallet_idem;
DELETE FROM sealpack_schema_migrations WHERE version = '015';
`;

export async function applyPhase3HardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_015_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('015', 'phase3_hardening_indexes')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
