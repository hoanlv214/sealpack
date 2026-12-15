import type { PoolClient } from "pg";
import { MACHINES, P0_COLLECTIONS } from "../../catalog/cards.js";

/**
 * Migration 020: DB-Driven Dynamic Collections, Categories & Pack Machines Catalog.
 * Idempotent DDL + initial backfill/seed without overwriting existing rows on conflict.
 */
export const MIGRATION_020_DDL_SQL = `
-- 1. Extend sealpack_collections with category, banner, status, collection-score eligibility & faction
ALTER TABLE sealpack_collections
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'core',
  ADD COLUMN IF NOT EXISTS category_label TEXT NOT NULL DEFAULT 'Core Series',
  ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS banner_url TEXT NULL,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN IF NOT EXISTS counts_toward_collection_score BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS combat_faction TEXT NOT NULL DEFAULT 'spark',
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sealpack_collections'::regclass
      AND conname = 'chk_sealpack_collections_status'
  ) THEN
    ALTER TABLE sealpack_collections
      ADD CONSTRAINT chk_sealpack_collections_status
      CHECK (status IN ('DRAFT', 'ACTIVE', 'SOLD_OUT', 'ARCHIVED'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sealpack_collections'::regclass
      AND conname = 'chk_sealpack_collections_combat_faction'
  ) THEN
    ALTER TABLE sealpack_collections
      ADD CONSTRAINT chk_sealpack_collections_combat_faction
      CHECK (combat_faction IN ('spark', 'nova', 'sovereign'));
  END IF;
END $$;

-- 2. Extend sealpack_collection_cards with optional explicit combat_faction & metadata_json
ALTER TABLE sealpack_collection_cards
  ADD COLUMN IF NOT EXISTS combat_faction TEXT NULL,
  ADD COLUMN IF NOT EXISTS metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sealpack_collection_cards'::regclass
      AND conname = 'chk_sealpack_collection_cards_combat_faction'
  ) THEN
    ALTER TABLE sealpack_collection_cards
      ADD CONSTRAINT chk_sealpack_collection_cards_combat_faction
      CHECK (combat_faction IS NULL OR combat_faction IN ('spark', 'nova', 'sovereign'));
  END IF;
END $$;

-- 3. Dynamic Pack Machines Table
CREATE TABLE IF NOT EXISTS sealpack_machines (
  machine_id TEXT PRIMARY KEY,
  onchain_machine_id INTEGER NOT NULL UNIQUE CHECK (onchain_machine_id >= 0 AND onchain_machine_id <= 255),
  collection_id TEXT NOT NULL REFERENCES sealpack_collections(collection_id),
  name TEXT NOT NULL,
  subtitle TEXT NOT NULL,
  theme TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'core',
  category_label TEXT NOT NULL DEFAULT 'Core Series',
  pack_price_usdc NUMERIC(18, 6) NOT NULL CHECK (pack_price_usdc > 0),
  buyback_rate NUMERIC(6, 4) NOT NULL CHECK (buyback_rate >= 0 AND buyback_rate <= 1),
  total_slots INTEGER NOT NULL CHECK (total_slots > 0 AND total_slots <= 10000),
  max_batches INTEGER NULL CHECK (max_batches IS NULL OR max_batches > 0),
  accent_hex TEXT NOT NULL DEFAULT '#10b981',
  foil_gradient TEXT NOT NULL DEFAULT 'linear-gradient(135deg, #0b2924 0%, #10b981 48%, #064e3b 100%)',
  pack_art_url TEXT NULL,
  theme_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  rarities_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'SOLD_OUT', 'ARCHIVED')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sealpack_machines_status_sort
  ON sealpack_machines (status, sort_order ASC);

-- 4. Relax hardcoded machine_id IN ('spark', 'nova', 'sovereign') constraints on battles & gifts
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'sealpack_battles'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%machine_id%'
      AND pg_get_constraintdef(oid) ILIKE '%sovereign%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_battles DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sealpack_battles'::regclass
      AND conname = 'chk_sealpack_battles_machine_nonempty'
  ) THEN
    ALTER TABLE sealpack_battles
      ADD CONSTRAINT chk_sealpack_battles_machine_nonempty CHECK (length(trim(machine_id)) > 0);
  END IF;

  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'sealpack_gifts'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%machine_id%'
      AND pg_get_constraintdef(oid) ILIKE '%sovereign%'
  LOOP
    EXECUTE format('ALTER TABLE sealpack_gifts DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'sealpack_gifts'::regclass
      AND conname = 'chk_sealpack_gifts_machine_nonempty'
  ) THEN
    ALTER TABLE sealpack_gifts
      ADD CONSTRAINT chk_sealpack_gifts_machine_nonempty CHECK (length(trim(machine_id)) > 0);
  END IF;
END $$;
`;

export async function applyDynamicCatalogMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_020_DDL_SQL);

  // Ensure core P0_COLLECTIONS exist before inserting into sealpack_machines (fresh DB FK safety)
  for (const col of P0_COLLECTIONS) {
    await client.query(
      `
      INSERT INTO sealpack_collections (
        collection_id, name, subtitle, counts_toward_set_milestones, total_cards, sort_order,
        category, category_label, status, combat_faction, counts_toward_collection_score, updated_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, NOW())
      ON CONFLICT (collection_id) DO UPDATE SET
        category = EXCLUDED.category,
        category_label = EXCLUDED.category_label,
        combat_faction = EXCLUDED.combat_faction,
        counts_toward_collection_score = EXCLUDED.counts_toward_collection_score,
        updated_at = NOW()
      `,
      [
        col.collectionId,
        col.name,
        col.subtitle,
        col.countsTowardSetMilestones,
        col.totalCards,
        col.sortOrder,
        col.category,
        col.categoryLabel,
        col.status,
        col.combatFaction,
        col.countsTowardCollectionScore,
      ],
    );
  }

  // Seed default 3 pack machines into sealpack_machines (DO NOTHING on conflict to preserve admin edits)
  for (const m of MACHINES) {
    await client.query(
      `
      INSERT INTO sealpack_machines (
        machine_id, onchain_machine_id, collection_id, name, subtitle, theme,
        category, category_label, pack_price_usdc, buyback_rate, total_slots, max_batches,
        accent_hex, foil_gradient, pack_art_url, theme_json, rarities_json, status, sort_order
      )
      VALUES (
        $1, $2, $3, $4, $5, $6,
        $7, $8, $9, $10, $11, $12,
        $13, $14, $15, $16::jsonb, $17::jsonb, $18, $19
      )
      ON CONFLICT (machine_id) DO NOTHING
      `,
      [
        m.id,
        m.onchainMachineId,
        m.collectionId,
        m.name,
        m.subtitle,
        m.theme,
        m.category,
        m.categoryLabel,
        m.packPriceUsdc,
        m.buybackRate,
        m.totalSlots,
        m.maxBatches ?? null,
        m.accentHex,
        m.foilGradient,
        m.packArtUrl ?? null,
        JSON.stringify(m.packVisual ?? {}),
        JSON.stringify(m.rarities),
        m.status,
        m.sortOrder,
      ],
    );
  }

  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('020', 'dynamic_collections_and_machines_catalog')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
