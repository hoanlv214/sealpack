import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { Pool } from "pg";
import { getNetworkConfig } from "../src/config.js";
import { listGlobalPullFeedSql } from "../src/db/ledgerSqlRepo.js";
import type { IArcUsdcService } from "../src/services/arcUsdc.js";
import {
  inferWalrusAnchorNetwork,
  isMockWalrusAnchor,
  MorseWalrusService,
  WALRUS_MAINNET_PUBLICATION_ID,
  WALRUS_TESTNET_PUBLICATION_ID,
  type IMorseWalrusService,
} from "../src/services/morseWalrus.js";
import type { WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore, type PullRecord } from "../src/services/store.js";

const tempFiles: string[] = [];
afterEach(() => {
  while (tempFiles.length > 0) {
    const f = tempFiles.pop();
    if (f) {
      try {
        rmSync(f, { force: true });
      } catch {
        // ignore
      }
    }
  }
});

function makePullRecord(overrides: Partial<PullRecord>): PullRecord {
  return {
    pullId: "pull_spark_test_1",
    machineId: "spark",
    poolId: "pool_spark_b1",
    batchNumber: 1,
    slotIndex: 0,
    card: {
      id: "card_1",
      name: "Test Card",
      set: "Spark",
      grade: "PSA 10",
      edition: "1st",
      rarity: "COMMON",
      fmvUsdc: 0.25,
      artworkId: "art_1",
      tagline: "Test",
      poolCopies: 10,
    },
    salt: "salt_1",
    slotCommitment: "0xcommit",
    entropyDigest: "0xentropy",
    payerWallet: "0x1111111111111111111111111111111111111111",
    ownerWallet: "0x1111111111111111111111111111111111111111",
    packPriceUsdc: 0.1,
    buybackRate: 0.9,
    buybackValueUsdc: 0.09,
    buybackExpiresAt: "2027-01-01T00:00:00.000Z",
    status: "OWNED",
    fundingSource: "REAL_USDC",
    arcPayment: {
      txHash: "0x" + "a".repeat(64),
      payer: "0x1111111111111111111111111111111111111111",
      amountUsdc: 0.1,
      blockNumber: 100,
      explorerUrl: "https://testnet.arcscan.app/tx/0x" + "a".repeat(64),
      sponsored: false,
    },
    createdAt: "2026-12-15T00:00:00.000Z",
    ...overrides,
  };
}

describe("Walrus anchor classification & multi-network verification", () => {
  it("flags synthetic mock anchors via isMockWalrusAnchor while allowing real Mainnet/Testnet anchors", () => {
    expect(isMockWalrusAnchor({ publicationId: "0xmockpub" })).toBe(true);
    expect(isMockWalrusAnchor({ publicationId: "0xpub" })).toBe(true);
    expect(isMockWalrusAnchor({ blobId: "blob-gate-pub-12001-23ff" })).toBe(true);
    expect(isMockWalrusAnchor({ suiTxDigest: "suitx-gate-pub-12001" })).toBe(true);

    expect(
      isMockWalrusAnchor({
        publicationId: WALRUS_MAINNET_PUBLICATION_ID,
        blobId: "iEPjIQWo1z86c5wVpFnWyOLH7eV8YvKCN1M30TOLaWs",
        suiTxDigest: "8tjwrGBQqCUv1yi5RzpDDLCqVtWVYSVTmLcnfd6EGXVR",
      }),
    ).toBe(false);
    expect(
      isMockWalrusAnchor({
        publicationId: WALRUS_TESTNET_PUBLICATION_ID,
        blobId: "Pcz_DtdAzPuShQkcuESA9wHpdJ4MwXhPUy7x7Z8TKJM",
        suiTxDigest: "8EYTZ1S6EwuY67wd4sv7L5jRv5yqigU3UxQnVEFaZbcE",
      }),
    ).toBe(false);
  });

  it("infers Mainnet vs Testnet accurately from publicationId, URLs, slug, and fallback", () => {
    expect(inferWalrusAnchorNetwork({ publicationId: WALRUS_MAINNET_PUBLICATION_ID })).toBe("mainnet");
    expect(inferWalrusAnchorNetwork({ publicationId: WALRUS_TESTNET_PUBLICATION_ID })).toBe("testnet");
    expect(
      inferWalrusAnchorNetwork({
        walrusUrl: "https://aggregator.walrus-mainnet.walrus.space/v1/blobs/abc",
      }),
    ).toBe("mainnet");
    expect(
      inferWalrusAnchorNetwork({
        walrusUrl: "https://aggregator.walrus-testnet.walrus.space/v1/blobs/abc",
      }),
    ).toBe("testnet");
    expect(inferWalrusAnchorNetwork({ suiTxUrl: "https://suiscan.xyz/mainnet/tx/123" })).toBe("mainnet");
    expect(inferWalrusAnchorNetwork({ suiTxUrl: "https://suiscan.xyz/testnet/tx/123" })).toBe("testnet");
    expect(inferWalrusAnchorNetwork({ publicationSlug: "sealpack-gacha-vault-mainnet" })).toBe("mainnet");
    expect(inferWalrusAnchorNetwork({ publicationSlug: "sealpack-gacha-vault" })).toBe("testnet");
    expect(inferWalrusAnchorNetwork({ network: "testnet" }, "mainnet")).toBe("testnet");
    expect(inferWalrusAnchorNetwork(null, "mainnet")).toBe("mainnet");
  });

  it("verifyEntryLive returns source=mock_test_anchor immediately for 0xmockpub / entry 12001 without hitting RPC", async () => {
    const morse = new MorseWalrusService(getNetworkConfig("testnet"));
    const res = await morse.verifyEntryLive("pack-pulls", 12001, "cf5154ee", {
      publicationId: "0xmockpub",
      publicationSlug: "sealpack-gacha-vault",
      blobId: "blob-gate-pub-12001-23ff",
      suiTxDigest: "suitx-gate-pub-12001",
    });
    expect(res.verified).toBe(false);
    expect(res.sha256Match).toBe(false);
    expect(res.source).toBe("mock_test_anchor");
    expect(res.publicationId).toBe("0xmockpub");
  });
});

describe("Global pull feed SQL & store filtering", () => {
  it("listGlobalPullFeedSql excludes mock rows in both COUNT and SELECT and filters Mainnet vs Testnet", async () => {
    const queries: Array<{ sql: string; params: unknown[] }> = [];
    const mockPool = {
      query: async (sql: string, params: unknown[]) => {
        queries.push({ sql, params });
        if (sql.includes("SELECT COUNT(*)::int AS cnt")) {
          return { rows: [{ cnt: 0 }] };
        }
        return { rows: [] };
      },
    } as unknown as Pool;

    await listGlobalPullFeedSql(mockPool, { walrusNetwork: "mainnet", limit: 10, offset: 0 });
    expect(queries.length).toBe(2);
    for (const q of queries) {
      expect(q.sql).toContain("JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id");
      expect(q.sql).toContain("<> '0xmockpub'");
      expect(q.sql).toContain("NOT LIKE 'blob-gate-%'");
      expect(q.sql).toContain("NOT LIKE 'suitx-%'");
      expect(q.sql).toContain("NOT LIKE 'bpull_leg_%'");
      expect(q.sql).toContain("NOT LIKE 'vaultpull_leg_%'");
      expect(q.sql).toContain(WALRUS_MAINNET_PUBLICATION_ID);
      expect(q.sql).not.toContain(`NOT (\n  COALESCE(sp.record->'walrusPullProof'->>'publicationId', '') = '${WALRUS_MAINNET_PUBLICATION_ID}'`);
    }

    queries.length = 0;
    await listGlobalPullFeedSql(mockPool, { walrusNetwork: "testnet", limit: 10, offset: 0 });
    expect(queries.length).toBe(2);
    for (const q of queries) {
      expect(q.sql).toContain("JOIN sealpack_pulls sp ON sp.pull_id = ci.legacy_pull_id");
      expect(q.sql).toContain(`NOT (\n  COALESCE(sp.record->'walrusPullProof'->>'publicationId', '') = '${WALRUS_MAINNET_PUBLICATION_ID}'`);
    }
  });

  it("SealPackStore.getFeedPage hides 0xmockpub pulls and separates Mainnet vs Testnet pulls", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-feed-filter-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    tempFiles.push(stateFile);

    const netCfg = {
      ...getNetworkConfig("testnet"),
      storage: { databaseUrl: "", databaseUrlUnpooled: "", stateFilePath: stateFile },
    };

    const mockArc = {
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        usdcAddress: "0x3600000000000000000000000000000000000000" as const,
        explorerUrl: "https://testnet.arcscan.app",
        faucetUrl: null,
        treasuryAddress: "0x9999999999999999999999999999999999999999",
        treasuryBalanceUsdc: 100,
        sponsoredDemoAvailable: false,
      }),
      verifyInboundPayment: async () => {
        throw new Error("unused");
      },
      executeSponsoredDemoPayment: async () => {
        throw new Error("unused");
      },
      executeBuybackPayout: async () => {
        throw new Error("unused");
      },
    } as unknown as IArcUsdcService;

    let seq = 1;
    const mockMorse: IMorseWalrusService = {
      isConfigured: () => false,
      getStatus: async () => ({
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: null,
        sdkVersion: "0.11.0",
        morsePackageId: "0x0",
        aggregatorUrl: "",
        suiExplorerUrl: "",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: null,
        publisherCapId: null,
        suiAddress: null,
        suiBalanceMist: "0",
        walBalance: "0",
        collections: [],
        liveReady: false,
      }),
      bootstrapPublication: async () => {
        throw new Error("unused");
      },
      sealEntry: async (collection, entryName): Promise<WalrusSealAnchor> => ({
        mode: "local_staged",
        publicationSlug: "sealpack-gacha-vault",
        collection,
        entryName,
        entryId: seq++,
        revisionId: 0,
        contentSha256: "abc",
        sealedAt: new Date().toISOString(),
      }),
      revealEntryDirect: async () => {
        throw new Error("unused");
      },
      publishPublicEntry: async () => {
        throw new Error("unused");
      },
      verifyEntryLive: async () => {
        throw new Error("unused");
      },
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      networkConfig: netCfg,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const state = (store as unknown as { state: { pulls: PullRecord[] } }).state;
    state.pulls = [
      makePullRecord({
        pullId: "pull_mainnet_real",
        createdAt: "2026-12-15T03:00:00.000Z",
        walrusPullProof: {
          mode: "live_walrus_morse",
          publicationSlug: "sealpack-gacha-vault-mainnet",
          publicationId: WALRUS_MAINNET_PUBLICATION_ID,
          collection: "pack-pulls",
          entryName: "pull_mainnet_real",
          entryId: 17,
          revisionId: 0,
          blobId: "iEPjIQWo1z86c5wVpFnWyOLH7eV8YvKCN1M30TOLaWs",
          suiTxDigest: "8tjwrGBQqCUv1yi5RzpDDLCqVtWVYSVTmLcnfd6EGXVR",
          contentSha256: "abc",
          sealedAt: "2026-12-15T03:00:01.000Z",
        },
      }),
      makePullRecord({
        pullId: "pull_mock_12001",
        createdAt: "2026-12-15T02:00:00.000Z",
        walrusPullProof: {
          mode: "live_walrus_morse",
          publicationSlug: "sealpack-gacha-vault",
          publicationId: "0xmockpub",
          collection: "pack-pulls",
          entryName: "pull_mock_12001",
          entryId: 12001,
          revisionId: 0,
          blobId: "blob-gate-pub-12001-23ff",
          suiTxDigest: "suitx-gate-pub-12001",
          contentSha256: "def",
          sealedAt: "2026-12-15T02:00:01.000Z",
        },
      }),
      makePullRecord({
        pullId: "pull_testnet_real",
        createdAt: "2026-12-15T01:00:00.000Z",
        walrusPullProof: {
          mode: "live_walrus_morse",
          publicationSlug: "sealpack-gacha-vault",
          publicationId: WALRUS_TESTNET_PUBLICATION_ID,
          collection: "pack-pulls",
          entryName: "pull_testnet_real",
          entryId: 75,
          revisionId: 0,
          blobId: "Pcz_DtdAzPuShQkcuESA9wHpdJ4MwXhPUy7x7Z8TKJM",
          suiTxDigest: "8EYTZ1S6EwuY67wd4sv7L5jRv5yqigU3UxQnVEFaZbcE",
          contentSha256: "ghi",
          sealedAt: "2026-12-15T01:00:01.000Z",
        },
      }),
    ];

    const allRes = await store.getFeedPage({ page: 1, pageSize: 10 });
    expect(allRes.items.map((p) => p.pullId)).toEqual(["pull_mainnet_real", "pull_testnet_real"]);

    const mainnetRes = await store.getFeedPage({ page: 1, pageSize: 10, walrusNetwork: "mainnet" });
    expect(mainnetRes.items.map((p) => p.pullId)).toEqual(["pull_mainnet_real"]);

    const testnetRes = await store.getFeedPage({ page: 1, pageSize: 10, walrusNetwork: "testnet" });
    expect(testnetRes.items.map((p) => p.pullId)).toEqual(["pull_testnet_real"]);
  });
});
