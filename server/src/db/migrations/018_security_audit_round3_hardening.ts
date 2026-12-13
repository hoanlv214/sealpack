import type { PoolClient } from "pg";

/**
 * Migration 018: Security Audit Round-3 Hardening (H1-H4, M2-M3).
 * - Adds FROZEN ownership_state and ESCROW_REFUNDED_FREEZE event_type + trigger support (H1).
 * - Adds vault_order_ids JSONB on sealpack_card_instances for multi-order Grail Vault verification (H2).
 * - Expands sealpack_outbox_jobs.job_type with REFUND_BATTLE_ORDER, REFUND_REJECTED_ORDER, RECONCILE_ARC_WITHDRAW (H3, M3, L3).
 * - Adds cancelled_at timestamp on sealpack_battles for battle cancel auditing (M3).
 */
export const MIGRATION_018_DDL_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  -- 1. Expand sealpack_card_instances.ownership_state to include FROZEN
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
      'TRADE_PENDING',
      'FROZEN'
    ));

  -- 2. Add multi-order vault_order_ids column for Grail Vault prizes (H2)
  ALTER TABLE sealpack_card_instances
    ADD COLUMN IF NOT EXISTS vault_order_ids JSONB NOT NULL DEFAULT '[]'::jsonb;

  -- 3. Add cancelled_at column on sealpack_battles (M3)
  ALTER TABLE sealpack_battles
    ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ NULL;

  -- 4. Expand sealpack_ownership_events.event_type with ESCROW_REFUNDED_FREEZE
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
      'WITHDRAW_REQUESTED',
      'WITHDRAW_CONFIRMED',
      'WITHDRAW_FAILED',
      'ONCHAIN_TRANSFER_INDEXED',
      'BATTLE_WON_TRANSFER',
      'TRADE_LOCKED',
      'TRADE_UNLOCKED',
      'TRADE_TRANSFERRED',
      'NFT_MINT_QUEUED',
      'NFT_MINTED',
      'NFT_MINT_FAILED',
      'NFT_BURNED',
      'ESCROW_REFUNDED_FREEZE'
    ));

  -- 5. Expand sealpack_outbox_jobs.job_type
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
      'REFUND_GIFT_ORDER',
      'REFUND_BATTLE_ORDER',
      'REFUND_REJECTED_ORDER',
      'RECONCILE_ARC_WITHDRAW'
    ));
END $$;

-- 6. Update card instance state machine trigger to enforce FROZEN security lock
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
    ELSIF OLD.mint_status = 'MINT_PENDING' THEN
      IF NEW.mint_status = 'MINTED_ONCHAIN' THEN
        IF NEW.erc721_contract IS NULL OR NEW.erc721_token_id IS NULL OR NEW.mint_tx_hash IS NULL THEN
          RAISE EXCEPTION 'Transition MINT_PENDING -> MINTED_ONCHAIN on % requires erc721_contract, erc721_token_id, and mint_tx_hash', NEW.card_instance_id;
        END IF;
      ELSIF NEW.mint_status = 'NONE' THEN
        IF NEW.mint_tx_hash IS NOT NULL THEN
          RAISE EXCEPTION 'Cannot revert MINT_PENDING -> NONE on % after mint_tx_hash % exists', NEW.card_instance_id, NEW.mint_tx_hash;
        END IF;
      ELSE
        RAISE EXCEPTION 'Invalid mint_status transition on %: % -> %', NEW.card_instance_id, OLD.mint_status, NEW.mint_status;
      END IF;
    END IF;
  END IF;

  IF OLD.ownership_state <> NEW.ownership_state THEN
    IF OLD.ownership_state IN ('BOUGHT_BACK', 'WITHDRAWN', 'FROZEN') THEN
      RAISE EXCEPTION 'Terminal ownership_state % cannot transition to % on %', OLD.ownership_state, NEW.ownership_state, NEW.card_instance_id;
    END IF;

    -- Emergency freeze allowed from any non-terminal state when backing escrow was refunded on-chain
    IF NEW.ownership_state = 'FROZEN' THEN
      RETURN NEW;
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
        IF NEW.mint_status NOT IN ('NONE', 'MINT_PENDING', 'MINTED_ONCHAIN') THEN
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
        IF NEW.withdraw_tx_hash IS NOT NULL THEN
          RAISE EXCEPTION 'Cannot revert WITHDRAW_PENDING -> OWNED on % while withdraw_tx_hash=%', NEW.card_instance_id, NEW.withdraw_tx_hash;
        END IF;
      ELSIF NEW.ownership_state = 'WITHDRAWN' THEN
        IF NEW.mint_status <> 'MINTED_ONCHAIN' OR NEW.erc721_contract IS NULL OR NEW.erc721_token_id IS NULL OR NEW.withdraw_tx_hash IS NULL THEN
          RAISE EXCEPTION 'Transition WITHDRAW_PENDING -> WITHDRAWN on % requires MINTED_ONCHAIN + erc721_contract + erc721_token_id + withdraw_tx_hash', NEW.card_instance_id;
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

export async function applySecurityAuditRound3HardeningMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_018_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('018', 'security_audit_round3_freeze_multiorder_battle_cancel')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
