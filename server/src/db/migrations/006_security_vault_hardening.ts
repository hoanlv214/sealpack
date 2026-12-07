import type { PoolClient } from "pg";

/**
 * Migration 006: Security, EIP-191 Wallet Auth & Grail Vault Hardening (DDL ONLY).
 * - Adds Postgres-backed auth nonces & wallet sessions tables for multi-instance EIP-191 verification
 * - Tracks is_demo_sponsored on sealpack_card_instances to prevent sponsored-to-USDC arbitrage
 * - Adds crate_number and optimistic version columns to sealpack_vaults
 * - Expands CHECK constraints for ANCHOR_WALRUS_VAULT_REVEAL and VAULT_CONTRIBUTED / VAULT_WON
 */
export const MIGRATION_006_DDL_SQL = `
-- 1. EIP-191 Wallet Authentication Tables
CREATE TABLE IF NOT EXISTS sealpack_auth_nonces (
  nonce TEXT PRIMARY KEY,
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  message TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_auth_nonces_wallet_expires
  ON sealpack_auth_nonces (wallet, expires_at DESC);

CREATE TABLE IF NOT EXISTS sealpack_wallet_sessions (
  token_hash TEXT PRIMARY KEY,
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wallet_sessions_wallet_expires
  ON sealpack_wallet_sessions (wallet, expires_at DESC);

-- 2. Track sponsored-demo provenance on card instances
ALTER TABLE sealpack_card_instances
  ADD COLUMN IF NOT EXISTS is_demo_sponsored BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill from legacy pull record where available
UPDATE sealpack_card_instances ci
SET is_demo_sponsored = TRUE
FROM sealpack_pulls sp
WHERE sp.pull_id = ci.legacy_pull_id
  AND COALESCE((sp.record->'arcPayment'->>'sponsored')::boolean, false) = TRUE
  AND ci.is_demo_sponsored = FALSE;

-- 3. Vault crate sequencing & concurrency version columns
ALTER TABLE sealpack_vaults
  ADD COLUMN IF NOT EXISTS crate_number INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

DO $$
DECLARE
  v_distinct_crates INTEGER;
  v_total INTEGER;
BEGIN
  SELECT COUNT(DISTINCT crate_number)::int, COUNT(*)::int
  INTO v_distinct_crates, v_total
  FROM sealpack_vaults;

  IF v_total > 1 AND v_distinct_crates <= 1 THEN
    WITH numbered AS (
      SELECT vault_id, ROW_NUMBER() OVER (ORDER BY created_at ASC, vault_id ASC)::int AS rn
      FROM sealpack_vaults
    )
    UPDATE sealpack_vaults v
    SET crate_number = n.rn
    FROM numbered n
    WHERE v.vault_id = n.vault_id;
  END IF;
END $$;

-- 4. Expand CHECK constraints on outbox jobs and progression events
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
      'MINT_ARC_ERC721',
      'WITHDRAW_ARC_ERC721',
      'BURN_ARC_ERC721'
    ));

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
      'VAULT_WON'
    ));
END $$;
`;

export async function applySecurityVaultHardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_006_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('006', 'security_wallet_auth_and_vault_hardening')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
