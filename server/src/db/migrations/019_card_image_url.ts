import type { PoolClient } from "pg";

/**
 * Migration 019: Add optional dynamic image_url to sealpack_collection_cards.
 */
export const MIGRATION_019_SQL = `
ALTER TABLE sealpack_collection_cards
  ADD COLUMN IF NOT EXISTS image_url TEXT NULL;
`;

export async function applyCardImageUrlMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_019_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('019', 'card_image_url_column')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
