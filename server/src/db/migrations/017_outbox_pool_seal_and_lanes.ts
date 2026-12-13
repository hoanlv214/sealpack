import type { PoolClient } from "pg";

/**
 * Migration 017: Non-blocking pool/vault Walrus sealing outbox types + lane composite index.
 * - Expands sealpack_outbox_jobs.job_type CHECK constraint with ANCHOR_WALRUS_POOL_SEAL & ANCHOR_WALRUS_VAULT_SEAL.
 * - Adds idx_outbox_jobs_lane_pending for lane-isolated claiming (Arc vs Walrus).
 */
export const MIGRATION_017_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_outbox_jobs'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%job_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_outbox_jobs DROP CONSTRAINT %I', r.conname);
  END LOOP;

  ALTER TABLE sealpack_outbox_jobs
    ADD CONSTRAINT chk_outbox_jobs_job_type
    CHECK (job_type IN (
      'ANCHOR_WALRUS_REVEAL',
      'ANCHOR_WALRUS_BUYBACK',
      'RECONCILE_ARC_PAYOUT',
      'ANCHOR_WALRUS_BATTLE',
      'ANCHOR_WALRUS_GIFT',
      'ANCHOR_WALRUS_TRADE',
      'ANCHOR_WALRUS_VAULT_REVEAL',
      'ANCHOR_WALRUS_POOL_SEAL',
      'ANCHOR_WALRUS_VAULT_SEAL',
      'MINT_ARC_ERC721',
      'WITHDRAW_ARC_ERC721',
      'BURN_ARC_ERC721',
      'SETTLE_VAULT_ORDER',
      'REFUND_GIFT_ORDER'
    ));

  CREATE INDEX IF NOT EXISTS idx_outbox_jobs_lane_pending
    ON sealpack_outbox_jobs (status, job_type, next_attempt_at, created_at)
    WHERE status IN ('PENDING', 'PROCESSING');
END $$;
`;

export async function applyOutboxPoolSealAndLanesMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_017_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('017', 'outbox_pool_seal_and_lane_indexes')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
