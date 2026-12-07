import type { PoolClient } from "pg";

/**
 * Migration 003: P1 Pack Battles + Collector Leaderboard Schema (DDL ONLY).
 * Zero DML / zero external Arc or Walrus calls.
 */
export const MIGRATION_003_DDL_SQL = `
-- 1. Safely expand CHECK constraints on existing P0 tables via pg_constraint lookup
DO $$
DECLARE
  r RECORD;
BEGIN
  -- sealpack_card_instances.origin_type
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
    CHECK (origin_type IN ('PACK_PULL', 'VAULT_GRAIL', 'BATTLE_PULL'));

  -- sealpack_ownership_events.event_type
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_ownership_events'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%event_type%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_ownership_events DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_ownership_events
    ADD CONSTRAINT chk_ownership_events_event_type
    CHECK (event_type IN (
      'REVEALED',
      'BUYBACK_INITIATED',
      'BUYBACK_CONFIRMED',
      'BUYBACK_FAILED',
      'WITHDRAW_INITIATED',
      'WITHDRAW_CONFIRMED',
      'WITHDRAW_FAILED',
      'ONCHAIN_TRANSFER_INDEXED',
      'BATTLE_WON_TRANSFER'
    ));

  -- sealpack_card_proofs.proof_kind
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_card_proofs'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%proof_kind%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_card_proofs DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_card_proofs
    ADD CONSTRAINT chk_card_proofs_proof_kind
    CHECK (proof_kind IN ('POOL_SEAL', 'REVEAL_RECEIPT', 'BUYBACK_RECEIPT', 'BATTLE_RECEIPT'));

  -- sealpack_outbox_jobs.job_type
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
      'ANCHOR_WALRUS_BATTLE'
    ));

  -- sealpack_progression_events.event_type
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
      'BATTLE_WON'
    ));

  -- sealpack_missions.metric_type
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
      'BATTLES_WON'
    ));
END $$;

-- 2. Pack Battles Tables
CREATE TABLE IF NOT EXISTS sealpack_battles (
  battle_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL CHECK (machine_id IN ('spark', 'nova', 'sovereign')),
  mode TEXT NOT NULL CHECK (mode IN ('1V1', '3P', '4P')),
  win_rule TEXT NOT NULL DEFAULT 'HIGHEST_FMV' CHECK (win_rule IN ('HIGHEST_FMV', 'LOWEST_FMV')),
  max_players INTEGER NOT NULL CHECK (max_players IN (2, 3, 4)),
  packs_per_player INTEGER NOT NULL CHECK (packs_per_player IN (1, 2, 3)),
  entry_cost_usdc NUMERIC(18, 6) NOT NULL CHECK (entry_cost_usdc > 0),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'RESOLVING', 'SETTLED', 'CANCELLED')),
  creator_wallet TEXT NOT NULL CHECK (creator_wallet = lower(creator_wallet)),
  battle_seed TEXT NULL,
  winner_seat INTEGER NULL,
  winner_wallet TEXT NULL CHECK (winner_wallet IS NULL OR winner_wallet = lower(winner_wallet)),
  total_pot_fmv_usdc NUMERIC(18, 6) NOT NULL DEFAULT 0,
  receipt_content_sha256 TEXT NULL,
  walrus_blob_id TEXT NULL,
  walrus_blob_sha256 TEXT NULL,
  walrus_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sealpack_battles_status_created
  ON sealpack_battles (status, created_at DESC);

CREATE TABLE IF NOT EXISTS sealpack_battle_participants (
  battle_id TEXT NOT NULL REFERENCES sealpack_battles(battle_id),
  seat_index INTEGER NOT NULL CHECK (seat_index >= 0 AND seat_index < 4),
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  is_bot BOOLEAN NOT NULL DEFAULT FALSE,
  arc_tx_hash TEXT NOT NULL,
  arc_block_hash TEXT NOT NULL,
  arc_block_number BIGINT NOT NULL DEFAULT 0,
  entry_paid_usdc NUMERIC(18, 6) NOT NULL CHECK (entry_paid_usdc >= 0),
  total_fmv_usdc NUMERIC(18, 6) NOT NULL DEFAULT 0,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (battle_id, seat_index)
);

CREATE INDEX IF NOT EXISTS idx_sealpack_battle_participants_wallet
  ON sealpack_battle_participants (wallet, joined_at DESC);

CREATE TABLE IF NOT EXISTS sealpack_battle_rounds (
  battle_id TEXT NOT NULL REFERENCES sealpack_battles(battle_id),
  round_index INTEGER NOT NULL CHECK (round_index >= 0),
  seat_index INTEGER NOT NULL CHECK (seat_index >= 0 AND seat_index < 4),
  card_instance_id TEXT NOT NULL UNIQUE REFERENCES sealpack_card_instances(card_instance_id),
  card_fmv_usdc NUMERIC(18, 6) NOT NULL CHECK (card_fmv_usdc >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (battle_id, round_index, seat_index),
  FOREIGN KEY (battle_id, seat_index) REFERENCES sealpack_battle_participants(battle_id, seat_index)
);

-- 3. DB-Enforced Battle State Transition Guard
CREATE OR REPLACE FUNCTION sealpack_enforce_battle_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'OPEN' AND NEW.status IN ('RESOLVING', 'CANCELLED') THEN
    RETURN NEW;
  ELSIF OLD.status = 'RESOLVING' AND NEW.status = 'SETTLED' THEN
    IF NEW.winner_seat IS NULL OR NEW.winner_wallet IS NULL OR NEW.battle_seed IS NULL THEN
      RAISE EXCEPTION 'Cannot settle battle % without winner_seat, winner_wallet, and battle_seed', NEW.battle_id;
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Illegal battle status transition on %: % -> %', NEW.battle_id, OLD.status, NEW.status;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_battles_transition ON sealpack_battles;
CREATE TRIGGER trg_sealpack_battles_transition
  BEFORE UPDATE ON sealpack_battles
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_battle_transition();
`;

export async function applyP1BattlesSchemaMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_003_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('003', 'p1_pack_battles_and_leaderboard_schema')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
