import type { PoolClient } from "pg";
import { applyP0Seed } from "./002_ledger_seed.js";

export async function applyP1Seed(client: PoolClient): Promise<void> {
  // Re-runs batched P0+P1 missions & cosmetics catalog seed cleanly
  await applyP0Seed(client);
  await client.query(
    `
    INSERT INTO sealpack_schema_migrations (version, name)
    VALUES ('003_seed', 'p1_battles_missions_and_cosmetics_seed')
    ON CONFLICT (version) DO NOTHING
    `,
  );
}
