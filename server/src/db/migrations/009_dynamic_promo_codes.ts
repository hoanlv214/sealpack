import type { PoolClient } from "pg";

/**
 * Migration 009: DB-backed dynamic Testnet Promo Codes managed by Admin Wallets (EIP-191 signed).
 */
export const MIGRATION_009_DDL_SQL = `
CREATE TABLE IF NOT EXISTS sealpack_promo_codes (
  code_hash TEXT PRIMARY KEY,
  promo_label TEXT NOT NULL,
  max_uses INTEGER NOT NULL CHECK (max_uses >= 1 AND max_uses <= 10000),
  used_count INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0),
  note TEXT NULL,
  created_by_wallet TEXT NOT NULL CHECK (created_by_wallet = lower(created_by_wallet)),
  expires_at TIMESTAMPTZ NULL,
  revoked_at TIMESTAMPTZ NULL,
  revoked_by_wallet TEXT NULL CHECK (revoked_by_wallet IS NULL OR revoked_by_wallet = lower(revoked_by_wallet)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_promo_codes_active
  ON sealpack_promo_codes (revoked_at, expires_at, created_at DESC);
`;

export async function applyDynamicPromoCodesMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_009_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('009', 'dynamic_promo_codes_and_wallet_admin')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
