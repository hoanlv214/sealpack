import type { PoolClient } from "pg";

/**
 * Migration 007 (P0.1): Pack Battle Economic Isolation & Per-Card Funding Provenance.
 *
 * Design rules:
 * 1. Never blindly assign DEFAULT 'REAL_USDC' to existing legacy rows.
 * 2. Derive provenance strictly from verifiable payment + pull + participant records;
 *    mixed, missing, or inconsistent historical records are quarantined as 'UNKNOWN_LEGACY'.
 * 3. Every step (ALTER ADD COLUMN, NULL-only backfill, CHECK constraint, schema record)
 *    is idempotent on repeated execution.
 */
export const MIGRATION_007_DDL_COLUMNS_SQL = `
ALTER TABLE sealpack_battles
  ADD COLUMN IF NOT EXISTS funding_mode TEXT NULL;

ALTER TABLE sealpack_battle_participants
  ADD COLUMN IF NOT EXISTS funding_source TEXT NULL,
  ADD COLUMN IF NOT EXISTS is_sponsored BOOLEAN NULL;

ALTER TABLE sealpack_card_instances
  ADD COLUMN IF NOT EXISTS funding_source TEXT NULL;
`;

export const MIGRATION_007_CONSTRAINTS_SQL = `
DO $$
DECLARE
  r RECORD;
BEGIN
  -- 1. Enforce NOT NULL + CHECK on sealpack_battles.funding_mode
  ALTER TABLE sealpack_battles
    ALTER COLUMN funding_mode SET NOT NULL;

  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_battles'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%funding_mode%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_battles DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_battles
    ADD CONSTRAINT chk_battles_funding_mode
    CHECK (funding_mode IN ('REAL_USDC', 'SPONSORED_DEMO', 'UNKNOWN_LEGACY'));

  -- 2. Enforce NOT NULL + CHECK on sealpack_battle_participants.funding_source & is_sponsored
  ALTER TABLE sealpack_battle_participants
    ALTER COLUMN funding_source SET NOT NULL,
    ALTER COLUMN is_sponsored SET NOT NULL;

  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_battle_participants'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%funding_source%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_battle_participants DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_battle_participants
    ADD CONSTRAINT chk_battle_participants_funding_source
    CHECK (funding_source IN ('REAL_USDC', 'SPONSORED_DEMO', 'HOUSE_BOT', 'UNKNOWN_LEGACY'));

  -- 3. Enforce NOT NULL + CHECK on sealpack_card_instances.funding_source
  ALTER TABLE sealpack_card_instances
    ALTER COLUMN funding_source SET NOT NULL;

  FOR r IN
    SELECT c.conname
    FROM pg_constraint c
    WHERE c.conrelid = 'sealpack_card_instances'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%funding_source%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_card_instances DROP CONSTRAINT %I', r.conname);
  END LOOP;
  ALTER TABLE sealpack_card_instances
    ADD CONSTRAINT chk_card_instances_funding_source
    CHECK (funding_source IN ('REAL_USDC', 'SPONSORED_DEMO', 'HOUSE_BOT', 'UNKNOWN_LEGACY'));
END $$;
`;

/**
 * Conservative, fail-closed, idempotent backfill of legacy rows where funding_mode / funding_source IS NULL.
 * Note:
 * - Pre-007 battle settlement discarded payment.sponsored for human seats and hardcoded
 *   arcPayment.sponsored = is_bot (= false for all humans) with real txHash & blockNumber > 0.
 *   Therefore historical pre-007 battles & human BATTLE_PULL cards MUST NEVER be inferred as
 *   'REAL_USDC' from tx metadata or arcPayment.sponsored = false — they quarantine as 'UNKNOWN_LEGACY'.
 * - Only explicit sponsored evidence becomes 'SPONSORED_DEMO' (or 'UNKNOWN_LEGACY' if mixed).
 * - Bot participants and bot cards always map to 'HOUSE_BOT'.
 * - Non-battle origins (PACK_PULL, VAULT_GRAIL, GIFT_PULL) persisted authentic payment.sponsored
 *   / gift.sponsored from source and are checked strictly in C2.
 */
export async function backfillEconomicProvenanceSql(client: PoolClient): Promise<void> {
  // A. Backfill sealpack_battles.funding_mode ONLY where NULL (never infer historical battles as REAL_USDC)
  await client.query(`
    WITH per_human_seat AS (
      SELECT
        bp.battle_id,
        bp.seat_index,
        BOOL_OR(
          COALESCE(ci.is_demo_sponsored, FALSE) = TRUE
          OR LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'true'
          OR LOWER(COALESCE(sp.record->>'isDemoSponsored', '')) = 'true'
        ) AS has_sponsored_evidence
      FROM sealpack_battle_participants bp
      LEFT JOIN sealpack_battle_rounds br
        ON br.battle_id = bp.battle_id AND br.seat_index = bp.seat_index
      LEFT JOIN sealpack_card_instances ci
        ON ci.card_instance_id = br.card_instance_id
      LEFT JOIN sealpack_pulls sp
        ON sp.pull_id = ci.legacy_pull_id
      WHERE bp.is_bot = FALSE
      GROUP BY bp.battle_id, bp.seat_index
    ),
    battle_summary AS (
      SELECT
        b.battle_id,
        COUNT(h.seat_index)::int AS human_seats,
        COUNT(*) FILTER (WHERE h.has_sponsored_evidence)::int AS sponsored_humans
      FROM sealpack_battles b
      LEFT JOIN per_human_seat h ON h.battle_id = b.battle_id
      WHERE b.funding_mode IS NULL
      GROUP BY b.battle_id
    )
    UPDATE sealpack_battles b
    SET funding_mode = CASE
      -- Only when every human seat carries explicit sponsored evidence -> SPONSORED_DEMO
      WHEN bs.human_seats > 0 AND bs.sponsored_humans = bs.human_seats THEN 'SPONSORED_DEMO'
      -- All other pre-007 historical battles (including settled txHash/blockNumber>0 human rows) -> fail-closed
      ELSE 'UNKNOWN_LEGACY'
    END
    FROM battle_summary bs
    WHERE b.battle_id = bs.battle_id
      AND b.funding_mode IS NULL;
  `);

  // B. Backfill sealpack_battle_participants (funding_source, is_sponsored) ONLY where NULL
  await client.query(`
    WITH seat_evidence AS (
      SELECT
        bp.battle_id,
        bp.seat_index,
        bp.is_bot,
        BOOL_OR(
          COALESCE(ci.is_demo_sponsored, FALSE) = TRUE
          OR LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'true'
          OR LOWER(COALESCE(sp.record->>'isDemoSponsored', '')) = 'true'
        ) AS has_sponsored_evidence
      FROM sealpack_battle_participants bp
      LEFT JOIN sealpack_battle_rounds br
        ON br.battle_id = bp.battle_id AND br.seat_index = bp.seat_index
      LEFT JOIN sealpack_card_instances ci
        ON ci.card_instance_id = br.card_instance_id
      LEFT JOIN sealpack_pulls sp
        ON sp.pull_id = ci.legacy_pull_id
      WHERE bp.funding_source IS NULL OR bp.is_sponsored IS NULL
      GROUP BY bp.battle_id, bp.seat_index, bp.is_bot
    )
    UPDATE sealpack_battle_participants bp
    SET
      funding_source = COALESCE(
        bp.funding_source,
        CASE
          WHEN se.is_bot = TRUE THEN 'HOUSE_BOT'
          WHEN se.has_sponsored_evidence THEN 'SPONSORED_DEMO'
          ELSE 'UNKNOWN_LEGACY'
        END
      ),
      is_sponsored = COALESCE(
        bp.is_sponsored,
        CASE
          WHEN se.is_bot = TRUE THEN FALSE
          WHEN se.has_sponsored_evidence THEN TRUE
          ELSE FALSE
        END
      )
    FROM seat_evidence se
    WHERE bp.battle_id = se.battle_id
      AND bp.seat_index = se.seat_index
      AND (bp.funding_source IS NULL OR bp.is_sponsored IS NULL);
  `);

  // C1. Backfill BATTLE_PULL card instances fail-closed (NEVER promote pre-007 human battle cards to REAL_USDC)
  await client.query(`
    WITH battle_card_source AS (
      SELECT
        ci.card_instance_id,
        CASE
          WHEN bp.battle_id IS NULL THEN 'UNKNOWN_LEGACY'
          WHEN bp.is_bot = TRUE OR bp.funding_source = 'HOUSE_BOT' THEN 'HOUSE_BOT'
          WHEN bp.funding_source = 'SPONSORED_DEMO'
            OR bp.is_sponsored = TRUE
            OR ci.is_demo_sponsored = TRUE
            OR LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'true'
            OR LOWER(COALESCE(sp.record->>'isDemoSponsored', '')) = 'true'
            THEN 'SPONSORED_DEMO'
          ELSE 'UNKNOWN_LEGACY'
        END AS derived_source
      FROM sealpack_card_instances ci
      LEFT JOIN sealpack_battle_rounds br ON br.card_instance_id = ci.card_instance_id
      LEFT JOIN sealpack_battle_participants bp
        ON bp.battle_id = br.battle_id AND bp.seat_index = br.seat_index
      LEFT JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ci.origin_type = 'BATTLE_PULL'
        AND ci.funding_source IS NULL
    )
    UPDATE sealpack_card_instances ci
    SET
      funding_source = bcs.derived_source,
      is_demo_sponsored = CASE
        WHEN bcs.derived_source = 'SPONSORED_DEMO' THEN TRUE
        ELSE ci.is_demo_sponsored
      END
    FROM battle_card_source bcs
    WHERE ci.card_instance_id = bcs.card_instance_id
      AND ci.funding_source IS NULL;
  `);

  // C2a. Backfill PACK_PULL and GIFT_PULL card instances conservatively ONLY where NULL
  await client.query(`
    WITH non_battle_source AS (
      SELECT
        ci.card_instance_id,
        CASE
          WHEN ci.is_demo_sponsored = TRUE
            OR LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'true'
            OR LOWER(COALESCE(sp.record->>'isDemoSponsored', '')) = 'true'
            THEN 'SPONSORED_DEMO'
          WHEN sp.pull_id IS NOT NULL
            AND ci.is_demo_sponsored = FALSE
            AND LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'false'
            AND LOWER(COALESCE(sp.record->>'isDemoSponsored', 'false')) = 'false'
            AND (
              CASE
                WHEN (sp.record->'arcPayment'->>'blockNumber') ~ '^[0-9]+$' THEN (sp.record->'arcPayment'->>'blockNumber')::bigint
                ELSE 0
              END
            ) > 0
            AND ci.arc_reveal_tx_hash ~ '^0x[0-9a-fA-F]{64}$'
            THEN 'REAL_USDC'
          ELSE 'UNKNOWN_LEGACY'
        END AS derived_source
      FROM sealpack_card_instances ci
      LEFT JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      WHERE ci.origin_type IN ('PACK_PULL', 'GIFT_PULL')
        AND ci.funding_source IS NULL
    )
    UPDATE sealpack_card_instances ci
    SET
      funding_source = nbs.derived_source,
      is_demo_sponsored = CASE
        WHEN nbs.derived_source = 'SPONSORED_DEMO' THEN TRUE
        ELSE ci.is_demo_sponsored
      END
    FROM non_battle_source nbs
    WHERE ci.card_instance_id = nbs.card_instance_id
      AND ci.funding_source IS NULL;
  `);

  // C2b. Backfill VAULT_GRAIL card instances strictly from ALL sealpack_vaults contributions + pull proof ONLY where NULL
  await client.query(`
    WITH vault_source AS (
      SELECT
        ci.card_instance_id,
        CASE
          WHEN cs.sponsored_contribs > 0 AND cs.verified_real_contribs > 0 THEN 'UNKNOWN_LEGACY'
          WHEN (
            ci.is_demo_sponsored = TRUE
            OR LOWER(COALESCE(v.record->>'hasSponsoredContributions', '')) = 'true'
            OR cs.sponsored_contribs > 0
            OR LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'true'
            OR LOWER(COALESCE(sp.record->>'isDemoSponsored', '')) = 'true'
          ) AND cs.verified_real_contribs = 0
            THEN 'SPONSORED_DEMO'
          WHEN v.vault_id IS NOT NULL
            AND cs.total_contribs > 0
            AND cs.sponsored_contribs = 0
            AND cs.verified_real_contribs = cs.total_contribs
            AND LOWER(COALESCE(v.record->>'hasSponsoredContributions', 'false')) = 'false'
            AND ci.is_demo_sponsored = FALSE
            AND sp.pull_id IS NOT NULL
            AND LOWER(COALESCE(sp.record->'arcPayment'->>'sponsored', '')) = 'false'
            AND LOWER(COALESCE(sp.record->>'isDemoSponsored', 'false')) = 'false'
            AND (
              CASE
                WHEN (sp.record->'arcPayment'->>'blockNumber') ~ '^[0-9]+$' THEN (sp.record->'arcPayment'->>'blockNumber')::bigint
                ELSE 0
              END
            ) > 0
            AND ci.arc_reveal_tx_hash ~ '^0x[0-9a-fA-F]{64}$'
            THEN 'REAL_USDC'
          ELSE 'UNKNOWN_LEGACY'
        END AS derived_source
      FROM sealpack_card_instances ci
      LEFT JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id
      LEFT JOIN sealpack_vaults v ON v.vault_id = ci.pool_id
      LEFT JOIN LATERAL (
        SELECT
          COUNT(*)::int AS total_contribs,
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(c->'arcPayment'->>'sponsored', '')) = 'true'
          )::int AS sponsored_contribs,
          COUNT(*) FILTER (
            WHERE LOWER(COALESCE(c->'arcPayment'->>'sponsored', '')) = 'false'
              AND (c->'arcPayment'->>'txHash') ~ '^0x[0-9a-fA-F]{64}$'
              AND (
                CASE
                  WHEN (c->'arcPayment'->>'blockNumber') ~ '^[0-9]+$' THEN (c->'arcPayment'->>'blockNumber')::bigint
                  ELSE 0
                END
              ) > 0
          )::int AS verified_real_contribs
        FROM jsonb_array_elements(
          CASE WHEN jsonb_typeof(v.record->'contributions') = 'array' THEN v.record->'contributions' ELSE '[]'::jsonb END
        ) AS c
      ) cs ON TRUE
      WHERE ci.origin_type = 'VAULT_GRAIL'
        AND ci.funding_source IS NULL
    )
    UPDATE sealpack_card_instances ci
    SET
      funding_source = vs.derived_source,
      is_demo_sponsored = CASE
        WHEN vs.derived_source = 'SPONSORED_DEMO' THEN TRUE
        ELSE ci.is_demo_sponsored
      END
    FROM vault_source vs
    WHERE ci.card_instance_id = vs.card_instance_id
      AND ci.funding_source IS NULL;
  `);

  // Safety net if any row still slipped through with NULL (assign fail-closed UNKNOWN_LEGACY)
  await client.query(`UPDATE sealpack_battles SET funding_mode = 'UNKNOWN_LEGACY' WHERE funding_mode IS NULL`);
  await client.query(`
    UPDATE sealpack_battle_participants
    SET
      funding_source = COALESCE(funding_source, CASE WHEN is_bot THEN 'HOUSE_BOT' ELSE 'UNKNOWN_LEGACY' END),
      is_sponsored = COALESCE(is_sponsored, FALSE)
    WHERE funding_source IS NULL OR is_sponsored IS NULL
  `);
  await client.query(`UPDATE sealpack_card_instances SET funding_source = 'UNKNOWN_LEGACY' WHERE funding_source IS NULL`);
}

export async function applyP01EconomicIsolationMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_007_DDL_COLUMNS_SQL);
  await backfillEconomicProvenanceSql(client);
  await client.query(MIGRATION_007_CONSTRAINTS_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('007', 'p0_1_economic_isolation_and_funding_provenance')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
