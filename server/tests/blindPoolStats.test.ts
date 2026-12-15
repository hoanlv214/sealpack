import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { computeMachineEvReport } from "../src/services/scoutAnalytics.js";
import { SealPackStore } from "../src/services/store.js";

function makeTempStatePath() {
  return resolve(tmpdir(), `sealpack-blind-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

function makeMockServices() {
  let entryCounter = 100;
  const publishedPayloads = new Map<number, string>();
  const pubId = "0xpub1234567890abcdef";
  const treasuryAddr = "0x9999999999999999999999999999999999999999";

  const mockMorse: IMorseWalrusService = {
    async getStatus(): Promise<MorseStatus> {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "test-chain",
        sdkVersion: "0.11.0",
        morsePackageId: "0xpackage1234",
        aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
        suiExplorerUrl: "https://suiscan.xyz/testnet",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: pubId,
        publisherCapId: "0xcap1234",
        suiAddress: "0xsui1234",
        suiBalanceMist: "1000000000",
        walBalance: "1000000000",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        liveReady: true,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: pubId,
        publisherCapId: "0xcap1234",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        txDigests: ["digest-1"],
      };
    },
    async sealEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      publishedPayloads.set(eid, canonicalJson(payload));
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: pubId,
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `walrus-seal-${eid}`,
        suiTxDigest: `sui-digest-seal-${eid}`,
        suiTxUrl: `https://suiscan.xyz/testnet/tx/sui-digest-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/walrus-seal-${eid}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        cliVerifyCommand: `morse entry read ${eid}`,
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
      const canonical = canonicalJson(payload);
      publishedPayloads.set(entryId, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: pubId,
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `walrus-rev-${entryId}`,
        suiTxDigest: `sui-digest-rev-${entryId}`,
        suiTxUrl: `https://suiscan.xyz/testnet/tx/sui-digest-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/walrus-rev-${entryId}`,
        contentSha256: sha256Hex(canonical),
        cliVerifyCommand: `morse entry read ${entryId}`,
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      const canonical = canonicalJson(payload);
      publishedPayloads.set(eid, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: pubId,
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `walrus-pub-${eid}`,
        suiTxDigest: `sui-digest-pub-${eid}`,
        suiTxUrl: `https://suiscan.xyz/testnet/tx/sui-digest-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/walrus-pub-${eid}`,
        contentSha256: sha256Hex(canonical),
        cliVerifyCommand: `morse entry read ${eid}`,
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, entryId, expectedSha256): Promise<WalrusReadVerification> {
      const raw = entryId !== null ? publishedPayloads.get(entryId) : undefined;
      if (!raw) {
        return {
          verified: false,
          source: "not_found",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
        };
      }
      const actual = sha256Hex(raw);
      return {
        verified: actual === expectedSha256,
        source: "direct_storage_nodes",
        bytesLength: raw.length,
        actualSha256: actual,
        expectedSha256,
        sha256Match: actual === expectedSha256,
        encrypted: false,
        payload: JSON.parse(raw),
      };
    },
  };

  let blockSeq = 500;
  let txSeq = 0;
  const mockArc: IArcUsdcService = {
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: 5042002,
        chainName: "Arc Testnet",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        explorerUrl: "https://testnet.arcscan.app",
        faucetUrl: "https://faucet.circle.com",
        treasuryAddress: treasuryAddr,
        treasuryBalanceUsdc: 1000,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> {
      blockSeq += 1;
      return {
        payer: expectedPayer || "0x1111111111111111111111111111111111111111",
        recipient: treasuryAddr,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: blockSeq,
        blockHash: `0x${"b".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc): Promise<ArcPayoutReceipt> {
      txSeq += 1;
      const hash = `0x${txSeq.toString(16).padStart(64, "c")}`;
      return {
        txHash: hash,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 123500 + txSeq,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc): Promise<ArcPaymentProof> {
      txSeq += 1;
      const hash = `0x${txSeq.toString(16).padStart(64, "d")}`;
      return {
        payer: treasuryAddr,
        recipient: treasuryAddr,
        amountUsdc,
        txHash: hash,
        blockNumber: 123600 + txSeq,
        blockHash: `0x${"d".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        sponsored: true,
      };
    },
  };

  return { mockMorse, mockArc };
}

const tempFiles: string[] = [];
const prevEnv = process.env.SEALPACK_HIDE_LIVE_POOL_EV;

afterEach(() => {
  if (prevEnv === undefined) {
    delete process.env.SEALPACK_HIDE_LIVE_POOL_EV;
  } else {
    process.env.SEALPACK_HIDE_LIVE_POOL_EV = prevEnv;
  }
  while (tempFiles.length > 0) {
    const f = tempFiles.pop()!;
    try {
      rmSync(f, { force: true });
    } catch {
      // ignore cleanup errors
    }
  }
});

describe("Full-Batch Blind-EV, Manifest & Feed Redaction", () => {
  it("hides live EV, odds deviation, chase remaining counts, and Scout live distribution early in batch by default", async () => {
    delete process.env.SEALPACK_HIDE_LIVE_POOL_EV;
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // Open 10 slots early in batch (leaving 90/100 remaining, including removing a mythic slot)
    const internalState = (
      store as unknown as {
        state: {
          pools: Record<
            string,
            {
              poolId: string;
              batchNumber: number;
              slots: Array<{ opened: boolean; card: { rarity: string } }>;
            }
          >;
        };
      }
    ).state;
    const sparkPool = internalState.pools.spark;
    let mythicOpened = 0;
    let commonOpened = 0;
    for (const slot of sparkPool.slots) {
      if (slot.card.rarity === "mythic" && mythicOpened < 1) {
        slot.opened = true;
        mythicOpened += 1;
      } else if (slot.card.rarity === "common" && commonOpened < 9) {
        slot.opened = true;
        commonOpened += 1;
      }
    }

    const machines = await store.getMachinesSummary();
    const spark = machines.find((m) => m.config.id === "spark")!;
    expect(spark.stats.remainingCount).toBe(90);
    expect(spark.stats.blindStats).toBe(true);
    expect(spark.stats.liveEvUsdc).toBe(Number(spark.stats.baseEvUsdc.toFixed(3)));
    expect(spark.stats.liveBuybackEvUsdc).toBe(
      Number((spark.stats.baseEvUsdc * spark.config.buybackRate).toFixed(3)),
    );
    expect(spark.stats.chaseCards.every((c) => c.remainingCopies === 0)).toBe(true);
    for (const row of spark.stats.odds) {
      expect(row.liveProbabilityPct).toBe(row.baseProbabilityPct);
      expect(row.remainingSlots).toBe(row.baseSlots);
    }

    const scout = await computeMachineEvReport(store, "spark");
    const scoutSpark = scout.data.machines[0];
    expect(scoutSpark.topRemainingChaseCards).toEqual([]);
    expect(scoutSpark.poolTemperature).toBe("NEUTRAL");
    // Static base Spark distribution has 31/100 cards >= $0.10 pack price
    expect(scoutSpark.breakEvenProbabilityPct).toBe(31);
    await store.close();
  });

  it("redacts poolId/batchNumber/slotIndex in active batch /api/feed, omits manifest pullId/openedAt & activity Slot #, and keeps verifyPull working", async () => {
    delete process.env.SEALPACK_HIDE_LIVE_POOL_EV;
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const player = "0x1111111111111111111111111111111111111111";
    const rip = await store.ripPack({
      machineId: "spark",
      playerWallet: player,
      txHash: `0x${"1".repeat(64)}`,
      quantity: 1,
    });
    await store.flushPendingAnchors();

    // 1. /api/feed redacts active-batch pool metadata while preserving pullId for proof verification
    const feedActive = await store.getFeedPage({ page: 1, pageSize: 10 });
    expect(feedActive.items.length).toBe(1);
    const item = feedActive.items[0];
    expect(item.pullId).toBe(rip.pull.pullId);
    expect(item.poolId).toBe("");
    expect(item.batchNumber).toBe(0);
    expect(item.slotIndex).toBe(-1);
    expect(item.salt).toBe("");

    // Clicking Proof via verifyPull still resolves & verifies cryptographically
    const verified = await store.verifyPull(item.pullId);
    expect(verified.verified).toBe(true);
    expect(verified.commitmentMatch).toBe(true);

    // 2. Manifest preserves commitment rows while hiding pullId & openedAt on active batches
    const manifest = await store.getMachineManifest("spark");
    const openedSlots = manifest.slots.filter((s) => s.opened);
    expect(openedSlots.length).toBe(1);
    expect(openedSlots[0].commitment).toBeTruthy();
    expect(openedSlots[0].pullId).toBeUndefined();
    expect(openedSlots[0].openedAt).toBeUndefined();

    // 3. /api/activity omits "Slot #" from pull subtitles
    const activity = await store.getActivityFeed({ category: "pulls", limit: 10 });
    expect(activity.length).toBe(1);
    expect(activity[0].subtitle.includes("Slot #")).toBe(false);

    // 4. Drain batch #1 cleanly via a combo rip so batch #1 rotates to batch #2;
    // historical closed-batch metadata becomes visible again (without salt)
    const internalState = (
      store as unknown as {
        state: {
          pools: Record<string, { slots: Array<{ opened: boolean }> }>;
        };
      }
    ).state;
    const sparkPool = internalState.pools.spark;
    let remainingUnopened = 0;
    for (const slot of sparkPool.slots) {
      if (!slot.opened) {
        if (remainingUnopened === 0) {
          remainingUnopened += 1;
        } else {
          slot.opened = true;
        }
      }
    }
    await store.ripPack({
      machineId: "spark",
      playerWallet: player,
      txHash: `0x${"2".repeat(64)}`,
      quantity: 3,
    });
    await store.flushPendingAnchors();
    const feedAfterRotate = await store.getFeedPage({ page: 1, pageSize: 10 });
    const historicalItem = feedAfterRotate.items.find((p) => p.pullId === rip.pull.pullId)!;
    expect(historicalItem.poolId).toBe(rip.pull.poolId);
    expect(historicalItem.batchNumber).toBe(rip.pull.batchNumber);
    expect(historicalItem.slotIndex).toBe(rip.pull.slotIndex);
    expect(historicalItem.salt).toBe("");

    await store.close();
  });

  it("allows live EV above 25 slots when SEALPACK_HIDE_LIVE_POOL_EV=false while preserving <=25 sniper guard", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const internalState = (
      store as unknown as {
        state: {
          pools: Record<string, { slots: Array<{ opened: boolean; card: { rarity: string } }> }>;
        };
      }
    ).state;
    const sparkPool = internalState.pools.spark;
    let commonOpened = 0;
    for (const slot of sparkPool.slots) {
      if (slot.card.rarity === "common" && commonOpened < 10) {
        slot.opened = true;
        commonOpened += 1;
      }
    }

    try {
      process.env.SEALPACK_HIDE_LIVE_POOL_EV = "false";
      const liveMachines = await store.getMachinesSummary();
      const spark90 = liveMachines.find((m) => m.config.id === "spark")!;
      expect(spark90.stats.remainingCount).toBe(90);
      expect(spark90.stats.blindStats).toBe(false);
      expect(spark90.stats.liveEvUsdc).toBeGreaterThan(spark90.stats.baseEvUsdc);

      // Even with SEALPACK_HIDE_LIVE_POOL_EV=false, <=25 slots still forces redaction
      let extra = 0;
      for (const slot of sparkPool.slots) {
        if (!slot.opened && extra < 70) {
          slot.opened = true;
          extra += 1;
        }
      }
      const deepMachines = await store.getMachinesSummary();
      const spark20 = deepMachines.find((m) => m.config.id === "spark")!;
      expect(spark20.stats.remainingCount).toBe(20);
      expect(spark20.stats.blindStats).toBe(true);
      expect(spark20.stats.liveEvUsdc).toBe(Number(spark20.stats.baseEvUsdc.toFixed(3)));
    } finally {
      if (prevEnv === undefined) {
        delete process.env.SEALPACK_HIDE_LIVE_POOL_EV;
      } else {
        process.env.SEALPACK_HIDE_LIVE_POOL_EV = prevEnv;
      }
      await store.close();
    }
  });
});
