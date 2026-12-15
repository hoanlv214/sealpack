import type { Pool, PoolClient } from "pg";
import { SCHEMA_SQL } from "../schema.js";
import { applyBaselineMigration, MIGRATION_001_SQL } from "./001_baseline.js";
import { applyP0SchemaMigration } from "./002_ledger_schema.js";
import { applyP0Seed } from "./002_ledger_seed.js";
import { applyP1BattlesSchemaMigration } from "./003_battles_schema.js";
import { applyP2SocialSchemaMigration } from "./004_social_schema.js";
import { applyP3OnchainNftSchemaMigration } from "./005_onchain_nft_schema.js";
import { applySecurityVaultHardeningMigration } from "./006_security_vault_hardening.js";
import { applyP01EconomicIsolationMigration } from "./007_economic_isolation.js";
import { applyPromoPassMigration } from "./008_promo_pass_sessions.js";
import { applyDynamicPromoCodesMigration } from "./009_dynamic_promo_codes.js";
import { applySecurityAuditHardeningMigration } from "./010_security_audit_hardening.js";
import { applyAuditRound2HardeningMigration } from "./011_audit_round2_hardening.js";
import { applyRetentionFoundationMigration } from "./012_retention_foundation.js";
import { applyRetentionHardeningMigration } from "./013_retention_hardening.js";
import { applyDeckDuelMigration } from "./014_deck_duel.js";
import { applyPhase3HardeningMigration } from "./015_phase3_hardening.js";
import { applyPaginationIndexesMigration } from "./016_pagination_indexes.js";
import { applyOutboxPoolSealAndLanesMigration } from "./017_outbox_pool_seal_and_lanes.js";
import { applySecurityAuditRound3HardeningMigration } from "./018_security_audit_round3_hardening.js";
import { applyCardImageUrlMigration } from "./019_card_image_url.js";
import { applyDynamicCatalogMigration } from "./020_dynamic_catalog.js";

const DDL_ADVISORY_LOCK_KEY = 904200201;

export async function withDdlTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let clientBroken = false;
  const onErr = (err: Error) => {
    clientBroken = true;
    console.warn("[Migrations] DDL client socket error:", err.message);
  };
  client.on("error", onErr);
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
    client.removeListener("error", onErr);
    client.release(clientBroken);
  }
}

export async function ensureSchemaAndSeedFast(pool: Pool): Promise<void> {
  try {
    const check = await pool.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_schema_migrations WHERE version IN ('001', '002', '002_seed', '003', '003_seed', '004', '004_seed', '005', '006', '007', '008', '009', '010', '011', '012', '013', '013_seed', '014', '014_seed', '015', '016', '017', '018', '019', '020')`,
    );
    if ((check.rows[0]?.cnt ?? 0) >= 25) {
      return;
    }
  } catch {
    // Table does not exist yet — run full migrations below
  }
  await runSchemaAndSeedMigrations(pool);
}

export async function runSchemaAndSeedMigrations(pool: Pool): Promise<void> {
  // Read applied versions AFTER acquiring DDL_ADVISORY_LOCK_KEY inside withDdlTx so concurrent
  // cold boots never replay earlier DDL (e.g. 012) after another instance already applied 014.
  await withDdlTx(pool, async (client) => {
    await client.query(SCHEMA_SQL);
    await client.query(MIGRATION_001_SQL);
    const res = await client.query<{ version: string }>(`SELECT version FROM sealpack_schema_migrations`);
    const applied = new Set(res.rows.map((r) => r.version));

    if (!applied.has("001")) await applyBaselineMigration(client);
    if (!applied.has("002")) await applyP0SchemaMigration(client);
    if (!applied.has("003")) await applyP1BattlesSchemaMigration(client);
    if (!applied.has("004")) await applyP2SocialSchemaMigration(client);
    if (!applied.has("005")) await applyP3OnchainNftSchemaMigration(client);
    if (!applied.has("006")) await applySecurityVaultHardeningMigration(client);
    if (!applied.has("007")) await applyP01EconomicIsolationMigration(client);
    if (!applied.has("008")) await applyPromoPassMigration(client);
    if (!applied.has("009")) await applyDynamicPromoCodesMigration(client);
    if (!applied.has("010")) await applySecurityAuditHardeningMigration(client);
    if (!applied.has("011")) await applyAuditRound2HardeningMigration(client);
    if (!applied.has("012")) await applyRetentionFoundationMigration(client);
    if (!applied.has("013")) await applyRetentionHardeningMigration(client);
    if (!applied.has("014")) await applyDeckDuelMigration(client);
    if (!applied.has("015")) await applyPhase3HardeningMigration(client);
    if (!applied.has("016")) await applyPaginationIndexesMigration(client);
    if (!applied.has("017")) await applyOutboxPoolSealAndLanesMigration(client);
    if (!applied.has("018")) await applySecurityAuditRound3HardeningMigration(client);
    if (!applied.has("019")) await applyCardImageUrlMigration(client);
    if (!applied.has("020")) await applyDynamicCatalogMigration(client);

    await applyP0Seed(client);
    await client.query(
      `
      INSERT INTO sealpack_schema_migrations (version, name)
      VALUES
        ('003_seed', 'p1_battles_missions_and_cosmetics_seed'),
        ('004_seed', 'p2_social_missions_and_cosmetics_seed'),
        ('013_seed', 'retention_hardening_catalog_missions_cosmetics_seed'),
        ('014_seed', 'deck_duel_v2_missions_and_cosmetics_seed')
      ON CONFLICT (version) DO NOTHING
      `,
    );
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
