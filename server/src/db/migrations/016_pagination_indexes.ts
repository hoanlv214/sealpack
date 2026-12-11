import type { PoolClient } from "pg";

/**
 * Migration 016: Composite & partial indexes for offset/page queries across long lists.
 */
export const MIGRATION_016_DDL_SQL = `
CREATE INDEX IF NOT EXISTS idx_card_instances_owner_revealed
  ON sealpack_card_instances (current_owner_wallet, revealed_at DESC, card_instance_id DESC);

CREATE INDEX IF NOT EXISTS idx_card_instances_owner_fmv
  ON sealpack_card_instances (current_owner_wallet, fmv_usdc DESC, revealed_at DESC);

CREATE INDEX IF NOT EXISTS idx_card_instances_revealed_feed
  ON sealpack_card_instances (revealed_at DESC, card_instance_id DESC)
  WHERE funding_source <> 'FREE_DAILY' AND collection_id <> 'daily_capsule';

CREATE INDEX IF NOT EXISTS idx_sealpack_battles_created_desc
  ON sealpack_battles (created_at DESC, battle_id DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_gifts_created_desc
  ON sealpack_gifts (created_at DESC, gift_id DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_trades_created_desc
  ON sealpack_trades (created_at DESC, trade_id DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_trades_status_created
  ON sealpack_trades (status, created_at DESC, trade_id DESC);

CREATE INDEX IF NOT EXISTS idx_sealpack_vaults_archived_created
  ON sealpack_vaults (created_at DESC)
  WHERE is_active = FALSE;

CREATE INDEX IF NOT EXISTS idx_duels_ranked_created_desc
  ON sealpack_duels (created_at DESC, duel_id DESC)
  WHERE mode IN ('RANKED_PVP', 'RANKED_BOT');
`;

/**
 * Rollback SQL for Migration 016.
 */
export const MIGRATION_016_DOWN_SQL = `
DROP INDEX IF EXISTS idx_duels_ranked_created_desc;
DROP INDEX IF EXISTS idx_sealpack_vaults_archived_created;
DROP INDEX IF EXISTS idx_sealpack_trades_status_created;
DROP INDEX IF EXISTS idx_sealpack_trades_created_desc;
DROP INDEX IF EXISTS idx_sealpack_gifts_created_desc;
DROP INDEX IF EXISTS idx_sealpack_battles_created_desc;
DROP INDEX IF EXISTS idx_card_instances_revealed_feed;
DROP INDEX IF EXISTS idx_card_instances_owner_fmv;
DROP INDEX IF EXISTS idx_card_instances_owner_revealed;
DELETE FROM sealpack_schema_migrations WHERE version = '016';
`;

export async function applyPaginationIndexesMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_016_DDL_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('016', 'pagination_composite_indexes')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
