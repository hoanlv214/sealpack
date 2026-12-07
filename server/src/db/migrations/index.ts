import type { Pool, PoolClient } from "pg";
import { SCHEMA_SQL } from "../schema.js";
import { applyBaselineMigration } from "./001_baseline.js";
import { applyP0SchemaMigration } from "./002_p0_schema.js";
import { applyP0Seed } from "./002_p0_seed.js";
import { applyP1BattlesSchemaMigration } from "./003_p1_battles_schema.js";
import { applyP1Seed } from "./003_p1_seed.js";

const DDL_ADVISORY_LOCK_KEY = 904200201;

export async function withDdlTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1)", [DDL_ADVISORY_LOCK_KEY]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // ignore rollback failure
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function ensureSchemaAndSeedFast(pool: Pool): Promise<void> {
  try {
    const check = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_schema_migrations WHERE version IN ('001', '002', '002_seed', '003', '003_seed')`,
    );
    if ((check.rows[0]?.cnt ?? 0) >= 5) {
      return;
    }
  } catch {
    // Table does not exist yet — run full migrations below
  }
  await runSchemaAndSeedMigrations(pool);
}

export async function runSchemaAndSeedMigrations(pool: Pool): Promise<void> {
  await withDdlTx(pool, async (client) => {
    await client.query(SCHEMA_SQL);
    await applyBaselineMigration(client);
    await applyP0SchemaMigration(client);
    await applyP1BattlesSchemaMigration(client);
  });
  await withDdlTx(pool, async (client) => {
    await applyP0Seed(client);
    await applyP1Seed(client);
  });
}

export function assertDevBranchSafety(): { branch: string } {
  const branch = String(process.env.NEON_BRANCH || "").trim();
  if (!branch) {
    throw new Error("NEON_BRANCH env var is missing. Aborting to prevent accidental write to an unverified branch.");
  }
  if (branch === "production") {
    throw new Error("SAFETY BLOCK: Migration/script refused because NEON_BRANCH=production!");
  }
  return { branch };
}
