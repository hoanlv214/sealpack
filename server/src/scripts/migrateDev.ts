import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Pool } from "pg";
import { privateKeyToAccount } from "viem/accounts";
import { CONFIG } from "../config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations, withDdlTx } from "../db/migrations/index.js";
import { analyzeBackfillDryRun, applyP0Backfill, type BackfillDryRunReport } from "../db/migrations/002_ledger_backfill.js";
import { normalizePgConnectionConfig } from "../db/repository.js";

const DEFAULT_REPORT_PATH = resolve(
  "C:/Users/Admin/.gemini/antigravity/brain/ae3d2940-4b5e-45cb-8cbb-259ffc8d65c2/p0_backfill_dryrun_68.md",
);

function getMaskedHost(url: string): string {
  try {
    return new URL(url.trim()).hostname;
  } catch {
    return "postgres";
  }
}

function getTreasuryAddressFromEnv(): string {
  if (!CONFIG.arcTreasuryPrivateKey) return "0x0000000000000000000000000000000000000000";
  const norm = (
    CONFIG.arcTreasuryPrivateKey.startsWith("0x")
      ? CONFIG.arcTreasuryPrivateKey
      : `0x${CONFIG.arcTreasuryPrivateKey}`
  ) as `0x${string}`;
  return privateKeyToAccount(norm).address.toLowerCase();
}

function formatDryRunMarkdown(report: BackfillDryRunReport, branch: string, host: string): string {
  const lines: string[] = [
    "# SealPack P0 Dry-Run Backfill Mapping Report (All 68 Pulls)",
    "",
    `- **Neon Branch:** \`${branch}\` (host: \`${host}\`)`,
    `- **Total Legacy Pulls Analyzed:** ${report.totalPulls}`,
    `- **Projected Ownership Split:** ${report.ownedCount} \`OWNED\`, ${report.boughtBackCount} \`BOUGHT_BACK\``,
    `- **Vault Grail Records Mapped to \`grail_vault\`:** ${report.vaultGrailCount}`,
    `- **Staged Walrus Proofs Enqueued for Outbox Anchor:** ${report.stagedWalrusCount}`,
    `- **Distinct Confirmed Buyback Payouts:** ${report.distinctPayouts}`,
    `- **Distinct Owners Normalized to Lowercase:** ${report.distinctOwners}`,
    `- **Duplicate \`(origin_type, pool_id, slot_index)\` Pairs:** ${report.duplicatePoolSlotPairs}`,
    `- **Unmapped Catalog Card IDs:** ${report.unmappedCardIds.length === 0 ? "0 (none)" : report.unmappedCardIds.join(", ")}`,
    `- **Validation Errors:** ${report.validationErrors.length === 0 ? "0 (PASS)" : report.validationErrors.join("; ")}`,
    "",
    "## Per-Record Mapping Table (68 Rows)",
    "",
    "| # | `pull_id` | Origin | `collection_id` | `card_definition_id` | `pool_id` | Slot | Batch | State | `receipt_content_sha256` | `walrus_blob_id` | `payout_id` | `arc_tx_hash` | Anomalies / Notes |",
    "|---:|---|---|---|---|---|---:|---:|---|---|---|---|---|---|",
  ];

  for (const r of report.mappings) {
    const shortSha = `${r.receiptContentSha256.slice(0, 12)}...`;
    const shortBlob = r.walrusBlobId ? `\`${r.walrusBlobId.slice(0, 14)}...\`` : "_NULL (staged → outbox)_";
    const payoutCol = r.payoutId ? `\`${r.payoutId}\`` : "-";
    const txCol = `\`${r.arcTxHash.slice(0, 12)}...\``;
    const notes = r.anomalies.length > 0 ? r.anomalies.join(", ") : "-";
    lines.push(
      `| ${r.rowIndex} | \`${r.pullId}\` | ${r.originType} | \`${r.collectionId}\` | \`${r.cardDefinitionId}\` | \`${r.poolId}\` | ${r.slotIndex} | ${r.batchNumber} | \`${r.ownershipState}\` | \`${shortSha}\` | ${shortBlob} | ${payoutCol} | ${txCol} | ${notes} |`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

async function queryDevTableCounts(pool: Pool) {
  const res = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM sealpack_collections) AS collections,
      (SELECT COUNT(*)::int FROM sealpack_collection_cards) AS collection_cards,
      (SELECT COUNT(*)::int FROM sealpack_card_instances) AS card_instances,
      (SELECT COUNT(*)::int FROM sealpack_card_instances WHERE ownership_state = 'OWNED') AS owned_instances,
      (SELECT COUNT(*)::int FROM sealpack_card_instances WHERE ownership_state = 'BOUGHT_BACK') AS bought_back_instances,
      (SELECT COUNT(*)::int FROM sealpack_payouts) AS payouts,
      (SELECT COUNT(*)::int FROM sealpack_payout_items) AS payout_items,
      (SELECT COUNT(*)::int FROM sealpack_ownership_events) AS ownership_events,
      (SELECT COUNT(*)::int FROM sealpack_card_proofs) AS card_proofs,
      (SELECT COUNT(*)::int FROM sealpack_card_proofs WHERE proof_status = 'STAGED') AS staged_proofs,
      (SELECT COUNT(*)::int FROM sealpack_outbox_jobs WHERE status = 'PENDING') AS pending_outbox_jobs,
      (SELECT COUNT(*)::int FROM sealpack_progression_events) AS progression_events,
      (SELECT COUNT(*)::int FROM sealpack_player_xp) AS player_xp_rows,
      (SELECT COUNT(*)::int FROM sealpack_missions) AS missions,
      (SELECT COUNT(*)::int FROM sealpack_cosmetics) AS cosmetics,
      (SELECT COUNT(*)::int FROM sealpack_player_cosmetics) AS player_cosmetics
  `);
  return res.rows[0];
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has("--dry-run") || !args.has("--apply");
  const apply = args.has("--apply");

  const { branch } = assertDevBranchSafety();
  const connStr = CONFIG.databaseUrlUnpooled || CONFIG.databaseUrl;
  if (!connStr) {
    throw new Error("DATABASE_URL_UNPOOLED / DATABASE_URL not configured.");
  }
  const maskedHost = getMaskedHost(connStr);

  const pgConn = normalizePgConnectionConfig(connStr);
  const pool = new Pool({
    connectionString: pgConn.connectionString,
    max: 4,
    ...(pgConn.ssl !== undefined ? { ssl: pgConn.ssl } : {}),
  });

  try {
    if (dryRun) {
      const client = await pool.connect();
      try {
        const report = await analyzeBackfillDryRun(client);
        const md = formatDryRunMarkdown(report, branch, maskedHost);
        writeFileSync(DEFAULT_REPORT_PATH, md, "utf8");
        console.log(`[migrateDev] Dry-run complete on branch=${branch} host=${maskedHost}`);
        console.log(
          JSON.stringify(
            {
              branch,
              host: maskedHost,
              totalPulls: report.totalPulls,
              ownedCount: report.ownedCount,
              boughtBackCount: report.boughtBackCount,
              vaultGrailCount: report.vaultGrailCount,
              stagedWalrusCount: report.stagedWalrusCount,
              distinctPayouts: report.distinctPayouts,
              distinctOwners: report.distinctOwners,
              duplicatePoolSlotPairs: report.duplicatePoolSlotPairs,
              unmappedCardIds: report.unmappedCardIds,
              validationErrors: report.validationErrors,
              reportPath: DEFAULT_REPORT_PATH,
            },
            null,
            2,
          ),
        );
        if (report.validationErrors.length > 0) {
          process.exitCode = 1;
          return;
        }
      } finally {
        client.release();
      }
    }

    if (apply) {
      console.log(`[migrateDev] Applying P0 TX1+TX2 (schema + seed) on branch=${branch} host=${maskedHost}...`);
      await runSchemaAndSeedMigrations(pool);

      console.log(`[migrateDev] Applying P0 TX3 (idempotent backfill, DB-only) on branch=${branch}...`);
      const treasuryAddr = getTreasuryAddressFromEnv();
      const backfillSummary = await withDdlTx(pool, async (client) => applyP0Backfill(client, treasuryAddr));

      const counts = await queryDevTableCounts(pool);
      console.log(
        JSON.stringify(
          {
            branch,
            host: maskedHost,
            backfillTotalPulls: backfillSummary.totalPulls,
            counts,
          },
          null,
          2,
        ),
      );
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("[migrateDev] Fatal:", err);
  process.exit(1);
});
