-- SealPack PostgreSQL Schema (Neon-ready)

CREATE TABLE IF NOT EXISTS sealpack_pools (
  machine_id TEXT PRIMARY KEY,
  pool_id TEXT NOT NULL UNIQUE,
  batch_number INTEGER NOT NULL,
  merkle_root TEXT NOT NULL,
  walrus_seal JSONB,
  slots JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sealpack_pulls (
  pull_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  batch_number INTEGER NOT NULL,
  slot_index INTEGER NOT NULL,
  card_id TEXT NOT NULL,
  card_rarity TEXT NOT NULL,
  card_fmv_usdc NUMERIC(14, 6) NOT NULL,
  owner_wallet TEXT NOT NULL,
  payer_wallet TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OWNED', 'BOUGHT_BACK')),
  buyback_value_usdc NUMERIC(14, 6) NOT NULL,
  arc_tx_hash TEXT NOT NULL,
  record JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  bought_back_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_sealpack_pulls_owner_created
  ON sealpack_pulls (owner_wallet, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_pulls_created
  ON sealpack_pulls (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_pulls_machine_status
  ON sealpack_pulls (machine_id, status);

CREATE TABLE IF NOT EXISTS sealpack_used_tx_hashes (
  tx_hash TEXT PRIMARY KEY,
  consumed_for TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sealpack_vaults (
  vault_id TEXT PRIMARY KEY,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('SEALED', 'REVEALED')),
  target_usdc NUMERIC(14, 6) NOT NULL,
  funded_usdc NUMERIC(14, 6) NOT NULL,
  record JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  revealed_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sealpack_vaults_one_active
  ON sealpack_vaults (is_active)
  WHERE is_active = TRUE;
