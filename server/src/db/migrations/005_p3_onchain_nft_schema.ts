import type { PoolClient } from "pg";

/**
 * Migration 005: P3 — On-Chain Arc ERC-721 Graded Slabs (Method B: Custodial Mint-on-Reveal)
 * - Generalizes sealpack_arc_nonces for PAYOUT + ERC721_MINT + ERC721_WITHDRAW + ERC721_BURN
 * - Adds Grading & Vault metadata columns to sealpack_card_instances
 * - Backfills deterministic vault_id, grading_id, generic_grade, and parallel_label
 * - Expands job_type, event_type, and card state transition triggers
 */
export const MIGRATION_005_DDL_SQL = `
-- 1. Generalize sealpack_arc_nonces for shared Treasury nonces (Payouts + ERC-721 ops)
ALTER TABLE sealpack_arc_nonces
  ALTER COLUMN payout_id DROP NOT NULL;

ALTER TABLE sealpack_arc_nonces
  ADD COLUMN IF NOT EXISTS tx_purpose TEXT NOT NULL DEFAULT 'PAYOUT',
  ADD COLUMN IF NOT EXISTS entity_id TEXT NULL;

DO $$
DECLARE
  r RECORD;
BEGIN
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
    CHECK (tx_purpose IN ('PAYOUT', 'ERC721_MINT', 'ERC721_WITHDRAW', 'ERC721_BURN'));
END $$;

UPDATE sealpack_arc_nonces
SET entity_id = payout_id
WHERE entity_id IS NULL AND payout_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_arc_nonces_purpose_entity
  ON sealpack_arc_nonces (tx_purpose, entity_id)
  WHERE entity_id IS NOT NULL AND status <> 'FAILED';

-- 2. Extend sealpack_card_instances with Grading, Vault & ERC-721 columns
ALTER TABLE sealpack_card_instances
  ADD COLUMN IF NOT EXISTS vault_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS grading_company TEXT NOT NULL DEFAULT 'SealPack Grading (SPG)',
  ADD COLUMN IF NOT EXISTS grading_id TEXT NULL,
  ADD COLUMN IF NOT EXISTS generic_grade INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS parallel_label TEXT NOT NULL DEFAULT 'Base',
  ADD COLUMN IF NOT EXISTS release_year INTEGER NOT NULL DEFAULT 2026,
  ADD COLUMN IF NOT EXISTS nft_standard TEXT NOT NULL DEFAULT 'ERC-721',
  ADD COLUMN IF NOT EXISTS token_uri TEXT NULL,
  ADD COLUMN IF NOT EXISTS withdraw_tx_hash TEXT NULL,
  ADD COLUMN IF NOT EXISTS burn_tx_hash TEXT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_card_instances_vault_id
  ON sealpack_card_instances (vault_id)
  WHERE vault_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_card_instances_contract_token
  ON sealpack_card_instances (erc721_contract, erc721_token_id)
  WHERE erc721_contract IS NOT NULL AND erc721_token_id IS NOT NULL;

-- Backfill deterministic Vault ID, Grading ID, Generic Grade & Parallel Label
UPDATE sealpack_card_instances ci
SET
  vault_id = COALESCE(ci.vault_id, 'SPV-' || upper(substr(md5(ci.card_instance_id), 1, 8))),
  grading_id = COALESCE(ci.grading_id, lpad(((abs(hashtext(ci.card_instance_id)) % 89999999) + 10000000)::text, 8, '0')),
  generic_grade = COALESCE(
    NULLIF(ci.generic_grade, 0),
    CASE WHEN cc.grade ILIKE '%9.5%' OR cc.grade ILIKE '% 9%' THEN 9 ELSE 10 END
  ),
  parallel_label = CASE ci.rarity
    WHEN 'common' THEN 'Base'
    WHEN 'uncommon' THEN 'Refractor'
    WHEN 'rare' THEN 'Holo Foil'
    WHEN 'epic' THEN 'Reverse Foil'
    WHEN 'mythic' THEN 'Grail Gold Foil'
    ELSE 'Base'
  END
FROM sealpack_collection_cards cc
WHERE cc.card_definition_id = ci.card_definition_id
  AND (ci.vault_id IS NULL OR ci.grading_id IS NULL);

-- Fallback for any custom/orphan instance without a collection card match
UPDATE sealpack_card_instances
SET
  vault_id = COALESCE(vault_id, 'SPV-' || upper(substr(md5(card_instance_id), 1, 8))),
  grading_id = COALESCE(grading_id, lpad(((abs(hashtext(card_instance_id)) % 89999999) + 10000000)::text, 8, '0'))
WHERE vault_id IS NULL OR grading_id IS NULL;

-- 3. Expand CHECK constraints for P3 outbox jobs & ownership events
DO $$
DECLARE
  r RECORD;
BEGIN
  -- sealpack_outbox_jobs.job_type (do not downgrade if migration 006+ already expanded it)
  IF NOT EXISTS (SELECT 1 FROM sealpack_schema_migrations WHERE version = '006') THEN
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
        'MINT_ARC_ERC721',
        'WITHDRAW_ARC_ERC721',
        'BURN_ARC_ERC721'
      ));
  END IF;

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
      'NFT_BURNED'
    ));
END $$;

-- 4. Update state machine trigger for Method B (Custodial Mint-on-Reveal + Vault Withdraw)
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

export async function applyP3OnchainNftSchemaMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_005_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('005', 'p3_onchain_erc721_slab_custody_and_withdraw_schema')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
