import type { PoolClient } from "pg";

/**
 * Migration 002: P0 Hybrid Vault Ledger + Collection & Progression Schema (DDL ONLY).
 * Zero DML / zero external Arc or Walrus calls.
 */
export const MIGRATION_002_DDL_SQL = `
-- 1. Collections & Card Catalog Reference Tables
CREATE TABLE IF NOT EXISTS sealpack_collections (
  collection_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  counts_toward_set_milestones BOOLEAN NOT NULL DEFAULT TRUE,
  total_cards INTEGER NOT NULL CHECK (total_cards > 0),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sealpack_collection_cards (
  card_definition_id TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES sealpack_collections(collection_id),
  name TEXT NOT NULL,
  set_name TEXT NOT NULL,
  rarity TEXT NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'epic', 'mythic')),
  grade TEXT NOT NULL,
  fmv_usdc NUMERIC(18, 6) NOT NULL CHECK (fmv_usdc >= 0),
  edition TEXT NOT NULL,
  tagline TEXT NOT NULL,
  artwork_id TEXT NOT NULL,
  pool_copies INTEGER NOT NULL DEFAULT 1 CHECK (pool_copies > 0),
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sealpack_collection_cards_col
  ON sealpack_collection_cards (collection_id, sort_order ASC);

-- 2. Hardened Arc Payouts & Persisted Nonce Reservation Ledger
CREATE TABLE IF NOT EXISTS sealpack_payouts (
  payout_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  recipient_wallet TEXT NOT NULL CHECK (recipient_wallet = lower(recipient_wallet)),
  total_amount_usdc NUMERIC(18, 6) NOT NULL CHECK (total_amount_usdc > 0),
  value_atomic TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  from_address TEXT NOT NULL CHECK (from_address = lower(from_address)),
  to_address TEXT NOT NULL CHECK (to_address = lower(to_address)),
  nonce BIGINT NULL CHECK (nonce IS NULL OR nonce >= 0),
  tx_hash TEXT NULL UNIQUE,
  tx_fingerprint TEXT NULL,
  raw_signed_tx TEXT NULL,
  block_number BIGINT NULL,
  explorer_url TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'BROADCAST', 'CONFIRMED', 'FAILED', 'UNKNOWN')),
  failure_reason TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  broadcast_at TIMESTAMPTZ NULL,
  confirmed_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sealpack_payouts_status_created
  ON sealpack_payouts (status, created_at ASC);

CREATE TABLE IF NOT EXISTS sealpack_arc_nonces (
  chain_id INTEGER NOT NULL,
  from_address TEXT NOT NULL CHECK (from_address = lower(from_address)),
  nonce BIGINT NOT NULL CHECK (nonce >= 0),
  payout_id TEXT NOT NULL UNIQUE REFERENCES sealpack_payouts(payout_id),
  to_address TEXT NOT NULL CHECK (to_address = lower(to_address)),
  value_atomic TEXT NOT NULL,
  tx_hash TEXT NULL,
  tx_fingerprint TEXT NULL,
  raw_signed_tx TEXT NULL,
  status TEXT NOT NULL CHECK (status IN ('RESERVED', 'BROADCAST', 'CONFIRMED', 'FAILED', 'UNKNOWN')),
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (chain_id, from_address, nonce)
);

-- 3. Canonical Card Instances with Separated Ownership & Mint State Machines
CREATE TABLE IF NOT EXISTS sealpack_card_instances (
  card_instance_id TEXT PRIMARY KEY,
  legacy_pull_id TEXT NOT NULL UNIQUE,
  origin_type TEXT NOT NULL CHECK (origin_type IN ('PACK_PULL', 'VAULT_GRAIL')),
  collection_id TEXT NOT NULL REFERENCES sealpack_collections(collection_id),
  card_definition_id TEXT NOT NULL REFERENCES sealpack_collection_cards(card_definition_id),
  machine_id TEXT NOT NULL,
  pool_id TEXT NOT NULL,
  batch_number INTEGER NOT NULL CHECK (batch_number >= 1),
  slot_index INTEGER NOT NULL CHECK (slot_index >= 0),
  serial_number INTEGER NOT NULL DEFAULT 1 CHECK (serial_number >= 1),
  rarity TEXT NOT NULL CHECK (rarity IN ('common', 'uncommon', 'rare', 'epic', 'mythic')),
  fmv_usdc NUMERIC(18, 6) NOT NULL CHECK (fmv_usdc >= 0),
  buyback_rate NUMERIC(6, 4) NOT NULL CHECK (buyback_rate >= 0 AND buyback_rate <= 1),
  buyback_value_usdc NUMERIC(18, 6) NOT NULL CHECK (buyback_value_usdc >= 0),
  buyback_expires_at TIMESTAMPTZ NOT NULL,
  initial_owner_wallet TEXT NOT NULL CHECK (initial_owner_wallet = lower(initial_owner_wallet)),
  current_owner_wallet TEXT NULL CHECK (current_owner_wallet IS NULL OR current_owner_wallet = lower(current_owner_wallet)),
  ownership_state TEXT NOT NULL CHECK (ownership_state IN ('OWNED', 'BUYBACK_PENDING', 'BOUGHT_BACK', 'WITHDRAW_PENDING', 'WITHDRAWN')),
  mint_status TEXT NOT NULL DEFAULT 'NONE' CHECK (mint_status IN ('NONE', 'MINT_PENDING', 'MINTED_ONCHAIN')),
  erc721_contract TEXT NULL,
  erc721_token_id TEXT NULL,
  mint_tx_hash TEXT NULL,
  arc_reveal_tx_hash TEXT NOT NULL,
  slot_commitment TEXT NOT NULL,
  entropy_digest TEXT NOT NULL,
  salt TEXT NOT NULL,
  receipt_content_sha256 TEXT NOT NULL,
  walrus_blob_id TEXT NULL,
  walrus_blob_sha256 TEXT NULL,
  revealed_at TIMESTAMPTZ NOT NULL,
  bought_back_at TIMESTAMPTZ NULL,
  withdrawn_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_card_instances_origin_pool_slot UNIQUE (origin_type, pool_id, slot_index),
  CONSTRAINT chk_owner_presence CHECK (
    (ownership_state IN ('OWNED', 'BUYBACK_PENDING', 'WITHDRAW_PENDING') AND current_owner_wallet IS NOT NULL)
    OR (ownership_state = 'BOUGHT_BACK' AND current_owner_wallet IS NULL)
    OR (ownership_state = 'WITHDRAWN')
  ),
  CONSTRAINT chk_ownership_mint_coupling CHECK (
    (mint_status = 'NONE' AND ownership_state IN ('OWNED', 'BUYBACK_PENDING', 'BOUGHT_BACK', 'WITHDRAW_PENDING'))
    OR (mint_status = 'MINT_PENDING' AND ownership_state = 'WITHDRAW_PENDING')
    OR (mint_status = 'MINTED_ONCHAIN' AND ownership_state = 'WITHDRAWN')
  )
);

CREATE INDEX IF NOT EXISTS idx_card_instances_owner_state
  ON sealpack_card_instances (current_owner_wallet, ownership_state);

CREATE INDEX IF NOT EXISTS idx_card_instances_initial_owner_col
  ON sealpack_card_instances (initial_owner_wallet, collection_id);

CREATE INDEX IF NOT EXISTS idx_card_instances_col_def
  ON sealpack_card_instances (collection_id, card_definition_id);

CREATE INDEX IF NOT EXISTS idx_card_instances_reveal_tx
  ON sealpack_card_instances (arc_reveal_tx_hash);

-- 4. Payout Items (DB-Enforced Active Lock per Card Instance)
CREATE TABLE IF NOT EXISTS sealpack_payout_items (
  item_id BIGSERIAL PRIMARY KEY,
  payout_id TEXT NOT NULL REFERENCES sealpack_payouts(payout_id),
  card_instance_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  buyback_value_usdc NUMERIC(18, 6) NOT NULL CHECK (buyback_value_usdc >= 0),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (payout_id, card_instance_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_sealpack_payout_items_active_card
  ON sealpack_payout_items (card_instance_id)
  WHERE is_active = TRUE;

-- 5. Append-Only Ownership Event Log
CREATE TABLE IF NOT EXISTS sealpack_ownership_events (
  event_id TEXT PRIMARY KEY,
  card_instance_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'REVEALED',
    'BUYBACK_INITIATED',
    'BUYBACK_CONFIRMED',
    'BUYBACK_FAILED',
    'WITHDRAW_INITIATED',
    'WITHDRAW_CONFIRMED',
    'WITHDRAW_FAILED',
    'ONCHAIN_TRANSFER_INDEXED'
  )),
  from_state TEXT NULL,
  to_state TEXT NOT NULL,
  from_wallet TEXT NULL CHECK (from_wallet IS NULL OR from_wallet = lower(from_wallet)),
  to_wallet TEXT NULL CHECK (to_wallet IS NULL OR to_wallet = lower(to_wallet)),
  payout_id TEXT NULL REFERENCES sealpack_payouts(payout_id),
  arc_tx_hash TEXT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ownership_events_card_created
  ON sealpack_ownership_events (card_instance_id, created_at ASC);

-- 6. Card Evidence / Walrus Proofs (Separated from Current Ownership)
CREATE TABLE IF NOT EXISTS sealpack_card_proofs (
  proof_id TEXT PRIMARY KEY,
  card_instance_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  proof_kind TEXT NOT NULL CHECK (proof_kind IN ('POOL_SEAL', 'REVEAL_RECEIPT', 'BUYBACK_RECEIPT')),
  proof_status TEXT NOT NULL CHECK (proof_status IN ('STAGED', 'ANCHORED', 'VERIFIED', 'FAILED')),
  receipt_content_sha256 TEXT NOT NULL,
  walrus_blob_id TEXT NULL,
  walrus_blob_sha256 TEXT NULL,
  walrus_object_id TEXT NULL,
  walrus_quilt_id TEXT NULL,
  walrus_url TEXT NULL,
  mode TEXT NOT NULL,
  entry_name TEXT NOT NULL,
  collection_name TEXT NOT NULL,
  payload JSONB NULL,
  verified_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (card_instance_id, proof_kind)
);

CREATE INDEX IF NOT EXISTS idx_card_proofs_status
  ON sealpack_card_proofs (proof_status, proof_kind);

-- 7. Transactional Outbox Queue
CREATE TABLE IF NOT EXISTS sealpack_outbox_jobs (
  job_id TEXT PRIMARY KEY,
  job_type TEXT NOT NULL CHECK (job_type IN ('ANCHOR_WALRUS_REVEAL', 'ANCHOR_WALRUS_BUYBACK', 'RECONCILE_ARC_PAYOUT')),
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD_LETTER')),
  payload JSONB NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 12 CHECK (max_attempts > 0),
  last_error TEXT NULL,
  locked_by TEXT NULL,
  locked_at TIMESTAMPTZ NULL,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_outbox_jobs_pending
  ON sealpack_outbox_jobs (status, next_attempt_at)
  WHERE status IN ('PENDING', 'PROCESSING');

-- 8. Progression Events, XP, Missions & Cosmetics
CREATE TABLE IF NOT EXISTS sealpack_progression_events (
  event_id TEXT PRIMARY KEY,
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  event_type TEXT NOT NULL CHECK (event_type IN (
    'PACK_OPENED',
    'COMBO_OPENED',
    'CARD_VERIFIED',
    'MISSION_CLAIMED',
    'COLLECTION_SCORE_MILESTONE',
    'CARD_BOUGHT_BACK'
  )),
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  xp_delta INTEGER NOT NULL DEFAULT 0,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_progression_events_wallet_type
  ON sealpack_progression_events (wallet, event_type, entity_id);

CREATE TABLE IF NOT EXISTS sealpack_player_xp (
  wallet TEXT PRIMARY KEY CHECK (wallet = lower(wallet)),
  total_xp INTEGER NOT NULL DEFAULT 0 CHECK (total_xp >= 0),
  level INTEGER NOT NULL DEFAULT 1 CHECK (level >= 1),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sealpack_missions (
  mission_id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  cadence TEXT NOT NULL CHECK (cadence IN ('DAILY', 'WEEKLY', 'MILESTONE')),
  metric_type TEXT NOT NULL CHECK (metric_type IN (
    'PACKS_OPENED',
    'COMBOS_OPENED',
    'DISTINCT_CARDS_VERIFIED',
    'UNIQUE_CARDS_IN_SET',
    'COLLECTION_SCORE'
  )),
  target_value INTEGER NOT NULL CHECK (target_value > 0),
  target_collection_id TEXT NULL REFERENCES sealpack_collections(collection_id),
  xp_reward INTEGER NOT NULL CHECK (xp_reward >= 0),
  cosmetic_reward_id TEXT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS sealpack_player_missions (
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  mission_id TEXT NOT NULL REFERENCES sealpack_missions(mission_id),
  period_key TEXT NOT NULL,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  xp_awarded INTEGER NOT NULL CHECK (xp_awarded >= 0),
  PRIMARY KEY (wallet, mission_id, period_key)
);

CREATE TABLE IF NOT EXISTS sealpack_cosmetics (
  cosmetic_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('FRAME', 'BADGE')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  css_class TEXT NOT NULL,
  unlock_rule_type TEXT NOT NULL CHECK (unlock_rule_type IN ('DEFAULT', 'LEVEL', 'COLLECTION_SCORE', 'MISSION', 'SET_COMPLETION')),
  unlock_threshold INTEGER NOT NULL DEFAULT 0,
  unlock_ref TEXT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sealpack_player_cosmetics (
  wallet TEXT NOT NULL CHECK (wallet = lower(wallet)),
  cosmetic_id TEXT NOT NULL REFERENCES sealpack_cosmetics(cosmetic_id),
  unlocked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  equipped BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (wallet, cosmetic_id)
);

-- 9. Database-Enforced Triggers

-- 9A: Append-only immutability on sealpack_ownership_events
CREATE OR REPLACE FUNCTION sealpack_enforce_ownership_events_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'sealpack_ownership_events is append-only and immutable (% rejected)', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_ownership_events_immutable ON sealpack_ownership_events;
CREATE TRIGGER trg_sealpack_ownership_events_immutable
  BEFORE UPDATE OR DELETE ON sealpack_ownership_events
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_ownership_events_immutable();

-- 9B: Payout state machine transition guard
CREATE OR REPLACE FUNCTION sealpack_enforce_payout_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    IF NEW.status = 'CONFIRMED' AND NEW.tx_hash IS NULL THEN
      RAISE EXCEPTION 'Confirmed payout % requires non-null tx_hash', NEW.payout_id;
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.status = 'PENDING' AND NEW.status IN ('BROADCAST', 'FAILED', 'UNKNOWN') THEN
    RETURN NEW;
  ELSIF OLD.status = 'BROADCAST' AND NEW.status IN ('CONFIRMED', 'FAILED', 'UNKNOWN') THEN
    IF NEW.status = 'CONFIRMED' AND NEW.tx_hash IS NULL THEN
      RAISE EXCEPTION 'Cannot confirm payout % without tx_hash', NEW.payout_id;
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'UNKNOWN' AND NEW.status IN ('CONFIRMED', 'FAILED') THEN
    IF NEW.status = 'CONFIRMED' AND NEW.tx_hash IS NULL THEN
      RAISE EXCEPTION 'Cannot confirm payout % without tx_hash', NEW.payout_id;
    END IF;
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Illegal payout status transition for %: % -> %', NEW.payout_id, OLD.status, NEW.status;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_payouts_transition ON sealpack_payouts;
CREATE TRIGGER trg_sealpack_payouts_transition
  BEFORE UPDATE ON sealpack_payouts
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_payout_transition();

-- 9C: Card instance ownership & mint state machine transition guard
CREATE OR REPLACE FUNCTION sealpack_enforce_card_instance_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_has_active_pending BOOLEAN;
  v_has_confirmed_payout BOOLEAN;
  v_has_unsettled_active BOOLEAN;
BEGIN
  -- Validate mint_status transition independently
  IF OLD.mint_status <> NEW.mint_status THEN
    IF OLD.mint_status = 'MINTED_ONCHAIN' THEN
      RAISE EXCEPTION 'Terminal mint_status MINTED_ONCHAIN cannot transition on %', NEW.card_instance_id;
    ELSIF OLD.mint_status = 'NONE' AND NEW.mint_status <> 'MINT_PENDING' THEN
      RAISE EXCEPTION 'Invalid mint_status transition on %: % -> %', NEW.card_instance_id, OLD.mint_status, NEW.mint_status;
    ELSIF OLD.mint_status = 'MINT_PENDING' AND NEW.mint_status NOT IN ('MINTED_ONCHAIN', 'NONE') THEN
      RAISE EXCEPTION 'Invalid mint_status transition on %: % -> %', NEW.card_instance_id, OLD.mint_status, NEW.mint_status;
    END IF;
  END IF;

  -- Validate ownership_state transition & supporting payout/mint evidence
  IF OLD.ownership_state <> NEW.ownership_state THEN
    IF OLD.ownership_state IN ('BOUGHT_BACK', 'WITHDRAWN') THEN
      RAISE EXCEPTION 'Terminal ownership_state % cannot transition to % on %', OLD.ownership_state, NEW.ownership_state, NEW.card_instance_id;
    END IF;

    IF OLD.ownership_state = 'OWNED' THEN
      IF NEW.ownership_state = 'BUYBACK_PENDING' THEN
        SELECT EXISTS (
          SELECT 1
          FROM sealpack_payout_items pi
          JOIN sealpack_payouts p ON p.payout_id = pi.payout_id
          WHERE pi.card_instance_id = NEW.card_instance_id
            AND pi.is_active = TRUE
            AND p.status IN ('PENDING', 'BROADCAST', 'UNKNOWN')
        ) INTO v_has_active_pending;
        IF NOT v_has_active_pending THEN
          RAISE EXCEPTION 'Transition OWNED -> BUYBACK_PENDING on % requires an active pending/broadcast/unknown payout item', NEW.card_instance_id;
        END IF;
      ELSIF NEW.ownership_state = 'WITHDRAW_PENDING' THEN
        IF NEW.mint_status NOT IN ('NONE', 'MINT_PENDING') THEN
          RAISE EXCEPTION 'Transition OWNED -> WITHDRAW_PENDING on % invalid for mint_status %', NEW.card_instance_id, NEW.mint_status;
        END IF;
      ELSE
        RAISE EXCEPTION 'Illegal ownership_state transition on %: OWNED -> %', NEW.card_instance_id, NEW.ownership_state;
      END IF;

    ELSIF OLD.ownership_state = 'BUYBACK_PENDING' THEN
      IF NEW.ownership_state = 'BOUGHT_BACK' THEN
        SELECT EXISTS (
          SELECT 1
          FROM sealpack_payout_items pi
          JOIN sealpack_payouts p ON p.payout_id = pi.payout_id
          WHERE pi.card_instance_id = NEW.card_instance_id
            AND p.status = 'CONFIRMED'
        ) INTO v_has_confirmed_payout;
        IF NOT v_has_confirmed_payout THEN
          RAISE EXCEPTION 'Transition BUYBACK_PENDING -> BOUGHT_BACK on % requires a CONFIRMED payout', NEW.card_instance_id;
        END IF;
      ELSIF NEW.ownership_state = 'OWNED' THEN
        SELECT EXISTS (
          SELECT 1
          FROM sealpack_payout_items pi
          JOIN sealpack_payouts p ON p.payout_id = pi.payout_id
          WHERE pi.card_instance_id = NEW.card_instance_id
            AND pi.is_active = TRUE
            AND p.status IN ('PENDING', 'BROADCAST', 'UNKNOWN', 'CONFIRMED')
        ) INTO v_has_unsettled_active;
        IF v_has_unsettled_active THEN
          RAISE EXCEPTION 'Cannot revert % from BUYBACK_PENDING to OWNED while an active non-FAILED payout item exists', NEW.card_instance_id;
        END IF;
      ELSE
        RAISE EXCEPTION 'Illegal ownership_state transition on %: BUYBACK_PENDING -> %', NEW.card_instance_id, NEW.ownership_state;
      END IF;

    ELSIF OLD.ownership_state = 'WITHDRAW_PENDING' THEN
      IF NEW.ownership_state = 'OWNED' THEN
        IF NEW.mint_status <> 'NONE' THEN
          RAISE EXCEPTION 'Cannot revert WITHDRAW_PENDING -> OWNED on % while mint_status=%', NEW.card_instance_id, NEW.mint_status;
        END IF;
      ELSIF NEW.ownership_state = 'WITHDRAWN' THEN
        IF NEW.mint_status <> 'MINTED_ONCHAIN' OR NEW.erc721_contract IS NULL OR NEW.erc721_token_id IS NULL THEN
          RAISE EXCEPTION 'Transition WITHDRAW_PENDING -> WITHDRAWN on % requires MINTED_ONCHAIN + erc721_contract + erc721_token_id', NEW.card_instance_id;
        END IF;
      ELSE
        RAISE EXCEPTION 'Illegal ownership_state transition on %: WITHDRAW_PENDING -> %', NEW.card_instance_id, NEW.ownership_state;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_card_instances_transition ON sealpack_card_instances;
CREATE TRIGGER trg_sealpack_card_instances_transition
  BEFORE UPDATE ON sealpack_card_instances
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_card_instance_transition();
`;

export async function applyP0SchemaMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_002_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('002', 'p0_hybrid_vault_ledger_and_progression_schema')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
