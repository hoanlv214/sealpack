import type { PoolClient } from "pg";

/**
 * Migration 011: Independent audit round-2 hardening
 * - Persists vault_order_id on sealpack_card_instances & sealpack_battle_participants
 *   so buyback settlement verification works across restarts, >500 pulls, battles, and gifts (#3).
 * - Expands sealpack_outbox_jobs.job_type with REFUND_GIFT_ORDER for durable gift cancel refunds (#4).
 */
export const MIGRATION_011_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  ALTER TABLE sealpack_card_instances
    ADD COLUMN IF NOT EXISTS vault_order_id TEXT NULL;

  ALTER TABLE sealpack_battle_participants
    ADD COLUMN IF NOT EXISTS vault_order_id TEXT NULL;

  CREATE INDEX IF NOT EXISTS idx_card_instances_vault_order_id
    ON sealpack_card_instances (vault_order_id)
    WHERE vault_order_id IS NOT NULL;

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
      'MINT_ARC_ERC721',
      'WITHDRAW_ARC_ERC721',
      'BURN_ARC_ERC721',
      'SETTLE_VAULT_ORDER',
      'REFUND_GIFT_ORDER'
    ));
END $$;
`;

export async function applyAuditRound2HardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_011_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('011', 'audit_round2_vault_order_id_and_gift_refund_outbox')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
