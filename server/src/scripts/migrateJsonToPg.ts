import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CONFIG } from "../config.js";
import { PostgresRepository, extractMaskedDbHost } from "../db/repository.js";
import type { PersistedState } from "../services/store.js";

async function main() {
  const migrationUrl = CONFIG.databaseUrlUnpooled || CONFIG.databaseUrl;
  if (!migrationUrl) {
    console.error(
      "[migrate:pg] DATABASE_URL is missing. Add your Neon PostgreSQL connection string to sealpack/.env first:\n" +
        '  DATABASE_URL="postgresql://user:pass@ep-xxx-pooler.region.aws.neon.tech/neondb?sslmode=require"',
    );
    process.exit(1);
  }

  const inputPath = process.argv[2] ? resolve(process.argv[2]) : resolve(CONFIG.dataDir, "state.json");
  if (!existsSync(inputPath)) {
    console.error(`[migrate:pg] Source state file not found: ${inputPath}`);
    process.exit(1);
  }

  const parsed = JSON.parse(readFileSync(inputPath, "utf8")) as PersistedState;
  if (!parsed?.pools?.spark || !parsed.pools.nova || !parsed.pools.sovereign) {
    console.error("[migrate:pg] Source JSON does not contain valid spark/nova/sovereign pools.");
    process.exit(1);
  }

  const expectedPools = Object.keys(parsed.pools).length;
  const expectedPulls = parsed.pulls?.length ?? 0;
  const expectedTxHashes = Object.keys(parsed.usedTxHashes || {}).length;
  const expectedVaults = (parsed.activeVault ? 1 : 0) + (parsed.archivedVaults?.length ?? 0);

  const host = extractMaskedDbHost(migrationUrl) || "postgres";
  console.log(`[migrate:pg] Connecting to Neon/Postgres host: ${host}`);
  console.log(
    `[migrate:pg] Source JSON counts -> pools=${expectedPools}, pulls=${expectedPulls}, usedTxHashes=${expectedTxHashes}, vaults=${expectedVaults}`,
  );

  const repo = new PostgresRepository(migrationUrl);
  try {
    await repo.init();
    const counts = await repo.importFullState(parsed);

    const verified =
      counts.pools >= expectedPools &&
      counts.pulls >= expectedPulls &&
      counts.usedTxHashes >= expectedTxHashes &&
      counts.vaults >= expectedVaults;

    console.log(
      `[migrate:pg] Postgres counts    -> pools=${counts.pools}, pulls=${counts.pulls}, usedTxHashes=${counts.usedTxHashes}, vaults=${counts.vaults}`,
    );

    if (!verified) {
      throw new Error("Verification failed: target table counts are smaller than source JSON.");
    }
    console.log("[migrate:pg] Migration and verification completed cleanly.");
  } finally {
    await repo.close();
  }
}

main().catch((err) => {
  console.error("[migrate:pg] Failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
