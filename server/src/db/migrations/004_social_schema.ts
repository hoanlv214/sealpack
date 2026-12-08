import type { PoolClient } from "pg";

/**
 * Migration 004: P2 Social Economy — Gift Pack, Unified Activity Feed & P2P Card Trading.
 * Pure DDL only (zero DML / zero external Arc or Walrus calls).
 */
export const MIGRATION_004_DDL_SQL = `
-- 1. Safely expand CHECK constraints on existing P0/P1 tables via pg_constraint lookup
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
    CHECK (origin_type IN ('PACK_PULL', 'VAULT_GRAIL', 'BATTLE_PULL', 'GIFT_PULL'));

  -- sealpack_card_instances.ownership_state
  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_card_instances'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%ownership_state%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_card_instances DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_card_instances
    ADD CONSTRAINT chk_card_instances_ownership_state
    CHECK (ownership_state IN (
      'OWNED',
      'BUYBACK_PENDING',
      'BOUGHT_BACK',
      'WITHDRAW_PENDING',
      'WITHDRAWN',
      'TRADE_PENDING'
    ));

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
      'BATTLE_WON_TRANSFER',
      'TRADE_LOCKED',
      'TRADE_UNLOCKED',
      'TRADE_TRANSFERRED'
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
    CHECK (proof_kind IN (
      'POOL_SEAL',
      'REVEAL_RECEIPT',
      'BUYBACK_RECEIPT',
      'BATTLE_RECEIPT',
      'GIFT_RECEIPT',
      'TRADE_RECEIPT'
    ));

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
      'ANCHOR_WALRUS_BATTLE',
      'ANCHOR_WALRUS_GIFT',
      'ANCHOR_WALRUS_TRADE'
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
      'BATTLE_WON',
      'GIFT_SENT',
      'GIFT_CLAIMED',
      'TRADE_COMPLETED'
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
      'BATTLES_WON',
      'GIFTS_SENT',
      'TRADES_COMPLETED'
    ));
END $$;

-- 2. Gift Packs Table + State Transition Guard
CREATE TABLE IF NOT EXISTS sealpack_gifts (
  gift_id TEXT PRIMARY KEY,
  machine_id TEXT NOT NULL CHECK (machine_id IN ('spark', 'nova', 'sovereign')),
  quantity INTEGER NOT NULL CHECK (quantity IN (1, 3, 5)),
  total_cost_usdc NUMERIC(18, 6) NOT NULL CHECK (total_cost_usdc > 0),
  sender_wallet TEXT NOT NULL CHECK (sender_wallet = lower(sender_wallet)),
  recipient_wallet TEXT NOT NULL CHECK (recipient_wallet = lower(recipient_wallet) AND recipient_wallet <> sender_wallet),
  message TEXT NULL,
  arc_tx_hash TEXT NOT NULL UNIQUE,
  arc_block_hash TEXT NOT NULL,
  arc_block_number BIGINT NOT NULL DEFAULT 0,
  arc_explorer_url TEXT NOT NULL,
  sponsored BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL CHECK (status IN ('PENDING', 'CLAIMED', 'OPENED', 'CANCELLED', 'EXPIRED', 'REFUNDED')),
  claimed_by_wallet TEXT NULL CHECK (claimed_by_wallet IS NULL OR claimed_by_wallet = recipient_wallet),
  expires_at TIMESTAMPTZ NOT NULL,
  claimed_at TIMESTAMPTZ NULL,
  opened_at TIMESTAMPTZ NULL,
  cancelled_at TIMESTAMPTZ NULL,
  revealed_card_instance_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  receipt_content_sha256 TEXT NULL,
  walrus_blob_id TEXT NULL,
  walrus_blob_sha256 TEXT NULL,
  walrus_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sealpack_gifts_recipient_status
  ON sealpack_gifts (recipient_wallet, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_gifts_sender_created
  ON sealpack_gifts (sender_wallet, created_at DESC);

CREATE OR REPLACE FUNCTION sealpack_enforce_gift_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'PENDING' AND NEW.status IN ('CLAIMED', 'CANCELLED', 'EXPIRED') THEN
    IF NEW.status = 'CLAIMED' AND (NEW.claimed_by_wallet IS NULL OR NEW.claimed_by_wallet <> NEW.recipient_wallet) THEN
      RAISE EXCEPTION 'Gift % can only be claimed by recipient_wallet', NEW.gift_id;
    END IF;
    RETURN NEW;
  ELSIF OLD.status = 'CLAIMED' AND NEW.status = 'OPENED' THEN
    RETURN NEW;
  ELSIF OLD.status IN ('EXPIRED', 'CANCELLED') AND NEW.status = 'REFUNDED' THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Illegal gift status transition on %: % -> %', NEW.gift_id, OLD.status, NEW.status;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_gifts_transition ON sealpack_gifts;
CREATE TRIGGER trg_sealpack_gifts_transition
  BEFORE UPDATE ON sealpack_gifts
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_gift_transition();

-- 3. P2P Card Trading Tables + Reservation Uniqueness + Transition Guard
CREATE TABLE IF NOT EXISTS sealpack_trades (
  trade_id TEXT PRIMARY KEY,
  proposer_wallet TEXT NOT NULL CHECK (proposer_wallet = lower(proposer_wallet)),
  counterparty_wallet TEXT NOT NULL CHECK (counterparty_wallet = lower(counterparty_wallet) AND counterparty_wallet <> proposer_wallet),
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'ACCEPTED', 'CANCELLED', 'EXPIRED')),
  note TEXT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  receipt_content_sha256 TEXT NULL,
  walrus_blob_id TEXT NULL,
  walrus_blob_sha256 TEXT NULL,
  walrus_url TEXT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at TIMESTAMPTZ NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sealpack_trades_participants_status
  ON sealpack_trades (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_trades_counterparty_status
  ON sealpack_trades (counterparty_wallet, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_trades_proposer_status
  ON sealpack_trades (proposer_wallet, status, created_at DESC);

CREATE TABLE IF NOT EXISTS sealpack_trade_items (
  trade_id TEXT NOT NULL REFERENCES sealpack_trades(trade_id),
  card_instance_id TEXT NOT NULL REFERENCES sealpack_card_instances(card_instance_id),
  side TEXT NOT NULL CHECK (side IN ('OFFERED', 'REQUESTED')),
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (trade_id, card_instance_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_trade_items_one_active_per_card
  ON sealpack_trade_items (card_instance_id)
  WHERE is_active = TRUE;

CREATE OR REPLACE FUNCTION sealpack_enforce_trade_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.status = NEW.status THEN
    RETURN NEW;
  END IF;

  IF OLD.status = 'OPEN' AND NEW.status IN ('ACCEPTED', 'CANCELLED', 'EXPIRED') THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Illegal trade status transition on %: % -> %', NEW.trade_id, OLD.status, NEW.status;
END;
$$;

DROP TRIGGER IF EXISTS trg_sealpack_trades_transition ON sealpack_trades;
CREATE TRIGGER trg_sealpack_trades_transition
  BEFORE UPDATE ON sealpack_trades
  FOR EACH ROW
  EXECUTE FUNCTION sealpack_enforce_trade_transition();

-- 4. Expand sealpack_enforce_card_instance_transition() to enforce TRADE_PENDING invariants
CREATE OR REPLACE FUNCTION sealpack_enforce_card_instance_transition()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_has_active_pending BOOLEAN;
  v_has_confirmed_payout BOOLEAN;
  v_has_unsettled_active BOOLEAN;
  v_has_active_trade BOOLEAN;
BEGIN
  IF OLD.mint_status <> NEW.mint_status THEN
    IF OLD.mint_status = 'MINTED_ONCHAIN' THEN
      RAISE EXCEPTION 'Terminal mint_status MINTED_ONCHAIN cannot transition on %', NEW.card_instance_id;
    ELSIF OLD.mint_status = 'NONE' AND NEW.mint_status <> 'MINT_PENDING' THEN
      RAISE EXCEPTION 'Invalid mint_status transition on %: % -> %', NEW.card_instance_id, OLD.mint_status, NEW.mint_status;
    ELSIF OLD.mint_status = 'MINT_PENDING' AND NEW.mint_status NOT IN ('MINTED_ONCHAIN', 'NONE') THEN
      RAISE EXCEPTION 'Invalid mint_status transition on %: % -> %', NEW.card_instance_id, OLD.mint_status, NEW.mint_status;
    END IF;
  END IF;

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
      ELSIF NEW.ownership_state = 'TRADE_PENDING' THEN
        SELECT EXISTS (
          SELECT 1
          FROM sealpack_trade_items ti
          JOIN sealpack_trades t ON t.trade_id = ti.trade_id
          WHERE ti.card_instance_id = NEW.card_instance_id
            AND ti.side = 'OFFERED'
            AND ti.is_active = TRUE
            AND t.status = 'OPEN'
        ) INTO v_has_active_trade;
        IF NOT v_has_active_trade THEN
          RAISE EXCEPTION 'Transition OWNED -> TRADE_PENDING on % requires an active OPEN OFFERED trade item', NEW.card_instance_id;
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

    ELSIF OLD.ownership_state = 'TRADE_PENDING' THEN
      IF NEW.ownership_state = 'OWNED' THEN
        SELECT EXISTS (
          SELECT 1
          FROM sealpack_trade_items ti
          JOIN sealpack_trades t ON t.trade_id = ti.trade_id
          WHERE ti.card_instance_id = NEW.card_instance_id
            AND ti.is_active = TRUE
            AND t.status = 'OPEN'
        ) INTO v_has_active_trade;
        IF v_has_active_trade THEN
          RAISE EXCEPTION 'Cannot release % from TRADE_PENDING while an active OPEN trade item exists', NEW.card_instance_id;
        END IF;
      ELSE
        RAISE EXCEPTION 'Illegal ownership_state transition on %: TRADE_PENDING -> %', NEW.card_instance_id, NEW.ownership_state;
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
`;

export async function applyP2SocialSchemaMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_004_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('004', 'p2_social_gifts_activity_and_p2p_trades_schema')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
