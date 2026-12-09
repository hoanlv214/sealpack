import type { PoolClient } from "pg";

/**
 * Migration 008: Testnet Promo Code Pass sessions and atomic per-code quota tracking.
 */
export const MIGRATION_008_DDL_SQL = `
ALTER TABLE sealpack_wallet_sessions
  ADD COLUMN IF NOT EXISTS auth_mode TEXT NOT NULL DEFAULT 'wallet',
  ADD COLUMN IF NOT EXISTS promo_code_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS promo_label TEXT NULL;

CREATE TABLE IF NOT EXISTS sealpack_promo_code_usage (
  code_hash TEXT PRIMARY KEY,
  promo_label TEXT NOT NULL,
  used_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export async function applyPromoPassMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_008_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('008', 'promo_pass_sessions_and_quota')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
