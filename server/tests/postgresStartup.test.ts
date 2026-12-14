import { describe, expect, it } from "bun:test";
import type { MachineId } from "../src/catalog/cards.js";
import { normalizePgConnectionConfig, PostgresRepository } from "../src/db/repository.js";
import type { MachinePool } from "../src/services/poolEngine.js";
import type { GrailVaultState } from "../src/services/store.js";

function makeMinimalPool(machineId: MachineId, poolId: string, batchNumber = 1): MachinePool {
  return {
    poolId,
    machineId,
    batchNumber,
    merkleRoot: `0x${machineId}_root`,
    slots: [
      {
        slotIndex: 0,
        card: {
          id: "card_1",
          name: "Test Card",
          set: "Test Set",
          grade: "PSA 10",
          edition: "1st",
          rarity: "COMMON",
          fmvUsdc: 1.5,
          artworkId: "art_1",
          tagline: "Test",
          poolCopies: 10,
        },
        salt: "salt_0",
        commitment: "comm_0",
        opened: false,
      },
      {
        slotIndex: 1,
        card: {
          id: "card_2",
          name: "Test Card 2",
          set: "Test Set",
          grade: "PSA 10",
          edition: "1st",
          rarity: "RARE",
          fmvUsdc: 5,
          artworkId: "art_2",
          tagline: "Test 2",
          poolCopies: 4,
        },
        salt: "salt_1",
        commitment: "comm_1",
        opened: false,
      },
    ],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function makeMinimalVault(vaultId = "vault_active_1"): GrailVaultState {
  return {
    vaultId,
    title: "Test Vault",
    subtitle: "Test Subtitle",
    targetUsdc: 100,
    fundedUsdc: 25,
    status: "SEALED",
    secretCommitment: "0xsecret",
    salt: "vault_salt",
    prizeCard: {
      id: "grail_1",
      name: "Grail Card",
      set: "Grail Set",
      grade: "PSA 10",
      edition: "1st",
      rarity: "MYTHIC",
      fmvUsdc: 100,
      artworkId: "art_grail",
      tagline: "Grail",
      poolCopies: 1,
    },
    contributions: [],
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("normalizePgConnectionConfig", () => {
  it("normalizes Neon sslmode=require&channel_binding=require to verify-full", () => {
    const res = normalizePgConnectionConfig(
      "postgresql://user:pass@ep-test-pooler.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require",
    );
    const parsed = new URL(res.connectionString);
    expect(parsed.searchParams.get("sslmode")).toBe("verify-full");
    expect(parsed.searchParams.get("channel_binding")).toBe("require");
    expect(res.ssl).toBeUndefined();
  });

  it("sets sslmode=verify-full for Neon URLs without sslmode", () => {
    const res = normalizePgConnectionConfig(
      "postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/neondb",
    );
    const parsed = new URL(res.connectionString);
    expect(parsed.searchParams.get("sslmode")).toBe("verify-full");
    expect(res.ssl).toBeUndefined();
  });

  it("preserves Neon URLs that already specify sslmode=verify-full", () => {
    const res = normalizePgConnectionConfig(
      "postgresql://user:pass@ep-test.us-east-2.aws.neon.tech/neondb?sslmode=verify-full",
    );
    const parsed = new URL(res.connectionString);
    expect(parsed.searchParams.get("sslmode")).toBe("verify-full");
    expect(res.ssl).toBeUndefined();
  });

  it("normalizes Supabase sslmode=prefer to verify-full", () => {
    const res = normalizePgConnectionConfig(
      "postgresql://postgres:pass@db.proj.supabase.co:5432/postgres?sslmode=prefer",
    );
    const parsed = new URL(res.connectionString);
    expect(parsed.searchParams.get("sslmode")).toBe("verify-full");
    expect(res.ssl).toBeUndefined();
  });

  it("adds uselibpqcompat=true and permissive ssl for non-managed hosts with sslmode=require", () => {
    const res = normalizePgConnectionConfig(
      "postgresql://user:pass@pg.internal.local:5432/app?sslmode=require",
    );
    const parsed = new URL(res.connectionString);
    expect(parsed.searchParams.get("sslmode")).toBe("require");
    expect(parsed.searchParams.get("uselibpqcompat")).toBe("true");
    expect(res.ssl).toEqual({ rejectUnauthorized: false });
  });

  it("leaves plain localhost URLs unchanged without ssl options", () => {
    const res = normalizePgConnectionConfig("postgresql://postgres:postgres@127.0.0.1:5432/sealpack");
    expect(res.connectionString).toBe("postgresql://postgres:postgres@127.0.0.1:5432/sealpack");
    expect(res.ssl).toBeUndefined();
  });
});

describe("PostgresRepository.loadState (lean startup)", () => {
  function createRepoWithMockPool(
    handler: (sql: string, params?: unknown[]) => { rows: unknown[] },
  ): { repo: PostgresRepository; calls: Array<{ sql: string; params?: unknown[] }> } {
    const repo = new PostgresRepository("postgresql://postgres:postgres@127.0.0.1:5432/sealpack");
    const calls: Array<{ sql: string; params?: unknown[] }> = [];
    const internal = repo as unknown as {
      initialized: boolean;
      pool: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> };
    };
    internal.initialized = true;
    internal.pool = {
      query: async (sql: string, params?: unknown[]) => {
        calls.push({ sql, params });
        return handler(sql, params);
      },
    };
    return { repo, calls };
  }

  it("queries per-machine pools, scalar active pull slots, tx hashes (LIMIT 500), and active vault only", async () => {
    const poolsByMachine: Record<string, MachinePool> = {
      spark: makeMinimalPool("spark", "pool_spark_b2", 2),
      nova: makeMinimalPool("nova", "pool_nova_b1", 1),
      sovereign: makeMinimalPool("sovereign", "pool_sov_b3", 3),
    };
    const vault = makeMinimalVault("vault_99");

    const { repo, calls } = createRepoWithMockPool((sql, params) => {
      if (sql.includes("FROM sealpack_pools WHERE machine_id = $1")) {
        const mid = String(params?.[0] || "");
        const p = poolsByMachine[mid];
        return {
          rows: p
            ? [
                {
                  machine_id: p.machineId,
                  pool_id: p.poolId,
                  batch_number: p.batchNumber,
                  merkle_root: p.merkleRoot,
                  walrus_seal: null,
                  slots: p.slots,
                  created_at: p.createdAt,
                },
              ]
            : [],
        };
      }
      if (sql.includes("FROM sealpack_pulls sp") && sql.includes("INNER JOIN sealpack_pools pl")) {
        return {
          rows: [
            {
              pull_id: "pull_spark_0",
              machine_id: "spark",
              pool_id: "pool_spark_b2",
              slot_index: 0,
              created_at: new Date("2026-02-01T12:00:00.000Z"),
            },
          ],
        };
      }
      if (sql.includes("FROM sealpack_used_tx_hashes")) {
        return {
          rows: [{ tx_hash: "0xabc", consumed_for: "rip:spark:1" }],
        };
      }
      if (sql.includes("FROM sealpack_vaults")) {
        return {
          rows: [{ is_active: true, crate_number: 7, record: vault }],
        };
      }
      throw new Error(`Unexpected query: ${sql}`);
    });

    const state = await repo.loadState();
    expect(state).not.toBeNull();

    // Assert exact lean query set
    const poolQueries = calls.filter((c) => c.sql.includes("FROM sealpack_pools WHERE machine_id = $1"));
    expect(poolQueries.map((c) => c.params?.[0])).toEqual(["spark", "nova", "sovereign"]);

    expect(calls.some((c) => c.sql.includes("INNER JOIN sealpack_pools pl"))).toBe(true);
    expect(calls.some((c) => /SELECT\s+record\s+FROM\s+sealpack_pulls/i.test(c.sql))).toBe(false);
    expect(calls.some((c) => c.sql.includes("FROM sealpack_used_tx_hashes") && c.sql.includes("LIMIT 500"))).toBe(true);
    expect(calls.some((c) => c.sql.includes("FROM sealpack_vaults WHERE is_active = TRUE") && c.sql.includes("LIMIT 1"))).toBe(true);

    // Assert slot reconciliation, empty pulls/archivedVaults, hydrated activeVault, and tx hash cache
    expect(state!.pools.spark.slots[0].opened).toBe(true);
    expect(state!.pools.spark.slots[0].pullId).toBe("pull_spark_0");
    expect(state!.pools.spark.slots[0].openedAt).toBe("2026-02-01T12:00:00.000Z");
    expect(state!.pools.spark.slots[1].opened).toBe(false);

    expect(state!.batchCounters).toEqual({ spark: 2, nova: 1, sovereign: 3 });
    expect(state!.pulls).toEqual([]);
    expect(state!.archivedVaults).toEqual([]);
    expect(state!.activeVault.vaultId).toBe("vault_99");
    expect(state!.activeVault.crateNumber).toBe(7);
    expect(state!.usedTxHashes).toEqual({ "0xabc": "rip:spark:1" });
  });

  it("returns null when any required machine pool is missing", async () => {
    const spark = makeMinimalPool("spark", "pool_spark_b1", 1);
    const nova = makeMinimalPool("nova", "pool_nova_b1", 1);
    const vault = makeMinimalVault();

    const { repo } = createRepoWithMockPool((sql, params) => {
      if (sql.includes("FROM sealpack_pools WHERE machine_id = $1")) {
        const mid = String(params?.[0] || "");
        const p = mid === "spark" ? spark : mid === "nova" ? nova : null;
        return {
          rows: p
            ? [
                {
                  machine_id: p.machineId,
                  pool_id: p.poolId,
                  batch_number: p.batchNumber,
                  merkle_root: p.merkleRoot,
                  walrus_seal: null,
                  slots: p.slots,
                  created_at: p.createdAt,
                },
              ]
            : [],
        };
      }
      if (sql.includes("FROM sealpack_vaults")) {
        return { rows: [{ is_active: true, crate_number: 1, record: vault }] };
      }
      return { rows: [] };
    });

    const state = await repo.loadState();
    expect(state).toBeNull();
  });

  it("returns null when no active vault row exists", async () => {
    const poolsByMachine: Record<string, MachinePool> = {
      spark: makeMinimalPool("spark", "pool_spark_b1", 1),
      nova: makeMinimalPool("nova", "pool_nova_b1", 1),
      sovereign: makeMinimalPool("sovereign", "pool_sov_b1", 1),
    };

    const { repo } = createRepoWithMockPool((sql, params) => {
      if (sql.includes("FROM sealpack_pools WHERE machine_id = $1")) {
        const p = poolsByMachine[String(params?.[0] || "")];
        return {
          rows: p
            ? [
                {
                  machine_id: p.machineId,
                  pool_id: p.poolId,
                  batch_number: p.batchNumber,
                  merkle_root: p.merkleRoot,
                  walrus_seal: null,
                  slots: p.slots,
                  created_at: p.createdAt,
                },
              ]
            : [],
        };
      }
      return { rows: [] };
    });

    const state = await repo.loadState();
    expect(state).toBeNull();
  });
});
