import type { PoolClient } from "pg";

/**
 * Migration 010: Security & correctness audit hardening
 * - Expands sealpack_arc_nonces.tx_purpose for unified treasury nonce allocation (VAULT_SETTLE, VAULT_REFUND, SPONSORED_DEMO)
 * - Expands sealpack_outbox_jobs.job_type with SETTLE_VAULT_ORDER
 * - Adds order_id column to sealpack_gifts for on-chain VaultRouter settlement/refund tracking
 * - Enforces cross-origin pool slot uniqueness (PACK_PULL / BATTLE_PULL / GIFT_PULL)
 */
export const MIGRATION_010_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
  dup_cnt INTEGER;
BEGIN
  -- 1. Expand sealpack_arc_nonces.tx_purpose
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_arc_nonces'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%tx_purpose%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_arc_nonces DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_arc_nonces
    ADD CONSTRAINT chk_arc_nonces_tx_purpose
    CHECK (tx_purpose IN (
      'PAYOUT',
      'ERC721_MINT',
      'ERC721_WITHDRAW',
      'ERC721_BURN',
      'VAULT_SETTLE',
      'VAULT_REFUND',
      'SPONSORED_DEMO'
    ));

  -- 2. Expand sealpack_outbox_jobs.job_type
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
      'SETTLE_VAULT_ORDER'
    ));

  -- 3. Track VaultRouter escrow order_id on gifts so cancel/claim can refund or settle on-chain
  ALTER TABLE sealpack_gifts
    ADD COLUMN IF NOT EXISTS order_id TEXT NULL;

  -- 4. Enforce cross-origin uniqueness on (pool_id, slot_index) for pool-drawn cards
  SELECT COUNT(*) INTO dup_cnt
  FROM (
    SELECT pool_id, slot_index
    FROM sealpack_card_instances
    WHERE origin_type IN ('PACK_PULL', 'BATTLE_PULL', 'GIFT_PULL')
    GROUP BY pool_id, slot_index
    HAVING COUNT(*) > 1
  ) d;

  IF dup_cnt = 0 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_card_instances_pool_slot_global
      ON sealpack_card_instances (pool_id, slot_index)
      WHERE origin_type IN ('PACK_PULL', 'BATTLE_PULL', 'GIFT_PULL');
  END IF;
END $$;
`;

export async function applySecurityAuditHardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_010_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('010', 'security_audit_hardening_nonces_pool_slots_gifts')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
