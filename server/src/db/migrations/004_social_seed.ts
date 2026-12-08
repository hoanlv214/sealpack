import type { PoolClient } from "pg";
import { applyP0Seed } from "./002_ledger_seed.js";

export async function applyP2Seed(client: PoolClient): Promise<void> {
  // Re-runs cumulative P0+P1+P2 missions & cosmetics catalog seed idempotently
  await applyP0Seed(client);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('004_seed', 'p2_social_missions_and_cosmetics_seed')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
