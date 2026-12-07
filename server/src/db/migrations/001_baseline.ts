import type { PoolClient } from "pg";

export const MIGRATION_001_SQL = `
CREATE TABLE IF NOT EXISTS sealpack_schema_migrations (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`;

export async function applyBaselineMigration(client: PoolClient): Promise<void> {
  await client.query(MIGRATION_001_SQL);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('001', 'baseline_legacy_schema')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
