import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { keccak256, stringToBytes } from "viem";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";

function makeTempStatePath() {
  return resolve(tmpdir(), `sealpack-phase1-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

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

const PAYER_A = "0x1111111111111111111111111111111111111111";
const PAYER_B = "0x2222222222222222222222222222222222222222";
const ROUTER_ADDR = "0x9999999999999999999999999999999999999999";
const TREASURY_ADDR = "0x8888888888888888888888888888888888888888";

function createMocks(opts?: {
  onSettleOrder?: (orderId: string, anchorRef: string) => Promise<{ txHash: string; explorerUrl: string; blockNumber: number }>;
  onSealEntry?: (col: string, name: string, payload: unknown) => Promise<WalrusSealAnchor>;
}) {
  let entryCounter = 1;
  const published = new Map<number, string>();
  const orderStates = new Map<string, number>();
  const settledCalls: Array<{ orderId: string; anchorRef: string }> = [];
  const refundedOrderIds: string[] = [];
  const buybackCalls: Array<{ to: string; amount: number }> = [];

  const mockMorse: IMorseWalrusService = {
    isConfigured: () => true,
    async getStatus(): Promise<MorseStatus> {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "test",
        sdkVersion: "0.11.0",
        morsePackageId: "0xmock",
        aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
        suiExplorerUrl: "https://suiscan.xyz/testnet",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        publisherCapId: "0xcap",
        suiAddress: "0xsui",
        suiBalanceMist: "1000000000",
        walBalance: "1000000000",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        liveReady: true,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: "0xpub",
        publisherCapId: "0xcap",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        txDigests: ["0xdig"],
      };
    },
    async sealEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      if (opts?.onSealEntry) {
        return opts.onSealEntry(collection, entryName, payload);
      }
      const eid = entryCounter++;
      const canon = canonicalJson(payload);
      published.set(eid, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pool-${eid}`,
        suiTxDigest: `sui-pool-${eid}`,
        walrusUrl: `https://agg.test/v1/blobs/blob-pool-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date(Date.now() - 5_000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
      const canon = canonicalJson(payload);
      published.set(entryId, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob-rev-${entryId}`,
        suiTxDigest: `sui-rev-${entryId}`,
        walrusUrl: `https://agg.test/v1/blobs/blob-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      const canon = canonicalJson(payload);
      published.set(eid, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pub-${eid}`,
        suiTxDigest: `sui-pub-${eid}`,
        walrusUrl: `https://agg.test/v1/blobs/blob-pub-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, entryId, expectedSha256): Promise<WalrusReadVerification> {
      const raw = entryId !== null ? published.get(entryId) : undefined;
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
      const actualSha256 = sha256Hex(raw);
      return {
        verified: actualSha256 === expectedSha256,
        source: "walrus_aggregator",
        bytesLength: raw.length,
        actualSha256,
        expectedSha256,
        sha256Match: actualSha256 === expectedSha256,
        encrypted: false,
        payload: JSON.parse(raw),
      };
    },
  };

  const mockArc: IArcUsdcService = {
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "https://rpc.testnet.arc.network",
        explorerUrl: "https://testnet.arcscan.app",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "1000.00",
        sponsoredDemoAvailable: false,
      };
    },
    getTreasuryAddress: () => TREASURY_ADDR,
    getVaultRouterAddress: () => ROUTER_ADDR,
    getPendingNonce: async () => 1,
    getWalletUsdcBalance: async () => "100.00",
    async verifyInboundPayment(txHash, minAmountUsdc, expectedSender): Promise<ArcPaymentProof> {
      const orderId = keccak256(stringToBytes(`order:${txHash.toLowerCase()}`));
      if (!orderStates.has(orderId)) {
        orderStates.set(orderId, 1); // ESCROWED
      }
      return {
        payer: (expectedSender || PAYER_A).toLowerCase(),
        recipient: ROUTER_ADDR,
        amountUsdc: minAmountUsdc,
        txHash: txHash.toLowerCase(),
        blockNumber: 12345,
        blockHash: `0x${"b".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: false,
        orderId,
      };
    },
    async getEscrowedOrderStatus(orderId) {
      return {
        status: orderStates.get(orderId) ?? 0,
        payer: PAYER_A,
        netAmountUsdc: 0.24,
        feeAmountUsdc: 0.01,
      };
    },
    async settleEscrowedOrder(orderId, anchorRef) {
      settledCalls.push({ orderId, anchorRef });
      if (opts?.onSettleOrder) {
        const res = await opts.onSettleOrder(orderId, anchorRef);
        orderStates.set(orderId, 2);
        return res;
      }
      orderStates.set(orderId, 2); // SETTLED
      return {
        txHash: `0x${"c".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/0x${"c".repeat(64)}`,
        blockNumber: 12346,
      };
    },
    async relayerRefundOrder(orderId) {
      refundedOrderIds.push(orderId);
      orderStates.set(orderId, 3); // REFUNDED
      return {
        txHash: `0x${"9".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/0x${"9".repeat(64)}`,
        blockNumber: 12346,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: `0x${"d".repeat(64)}`,
        blockNumber: 12347,
        blockHash: `0x${"e".repeat(64)}`,
        explorerUrl: "https://testnet.arcscan.app/tx/demo",
        sponsored: true,
      };
    },
    async executeBuybackPayout(recipientWallet, amountUsdc): Promise<ArcPayoutReceipt> {
      buybackCalls.push({ to: recipientWallet, amount: amountUsdc });
      return {
        recipient: recipientWallet,
        amountUsdc,
        txHash: `0x${"f".repeat(64)}`,
        blockNumber: 12348,
        explorerUrl: "https://testnet.arcscan.app/tx/bb",
      };
    },
    async reconcilePayoutTransaction(p) {
      return { outcome: "CONFIRMED", txHash: p.txHash, blockNumber: 12348, reason: "ok" };
    },
  };

  return { mockArc, mockMorse, orderStates, settledCalls, refundedOrderIds, buybackCalls };
}

describe("Phase 1: Fast pack opening hot path, non-blocking restock, and idempotent tx recovery", () => {
  it("1. ripPack settles escrow synchronously BEFORE revealing cards, and refunds without consuming slots on settle failure (H1)", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);

    let failFirst = true;
    const { mockArc, mockMorse, orderStates, settledCalls, refundedOrderIds } = createMocks({
      onSettleOrder: async () => {
        if (failFirst) {
          failFirst = false;
          throw new Error("RPC settlement timeout");
        }
        await new Promise((r) => setTimeout(r, 25));
        return {
          txHash: `0x${"c".repeat(64)}`,
          explorerUrl: "https://testnet.arcscan.app/tx/settled",
          blockNumber: 12349,
        };
      },
    });

    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const remainingBefore = (await store.getMachinesSummary()).find((m) => m.config.id === "spark")!.stats.remainingCount;

    // First attempt: settleEscrowedOrder fails -> must reject, consume 0 pool slots, and refund escrow
    const failTxHash = `0x${"0".repeat(64)}`;
    await expect(
      store.ripPack({ machineId: "spark", playerWallet: PAYER_A, txHash: failTxHash }),
    ).rejects.toThrow(/escrow settlement failed|RPC settlement timeout/i);

    const remainingAfterFail = (await store.getMachinesSummary()).find((m) => m.config.id === "spark")!.stats.remainingCount;
    expect(remainingAfterFail).toBe(remainingBefore);
    expect(refundedOrderIds.length).toBe(1);

    // Second attempt: settleEscrowedOrder succeeds BEFORE ripPack returns revealed pull
    const txHash = `0x${"1".repeat(64)}`;
    const res = await store.ripPack({ machineId: "spark", playerWallet: PAYER_A, txHash });
    expect(res.pull.status).toBe("OWNED");

    const orderId = res.pull.arcPayment.orderId!;
    expect(settledCalls.some((c) => c.orderId === orderId)).toBe(true);
    expect(orderStates.get(orderId)).toBe(2);
    await store.close();
  });

  it("2. Turbo Auto-Buyback awaits escrow settlement before executing payout", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);

    let settleFinished = false;
    let settledBeforeBuyback = false;
    const { mockArc, mockMorse, orderStates } = createMocks({
      onSettleOrder: async () => {
        await new Promise((r) => setTimeout(r, 30));
        settleFinished = true;
        return {
          txHash: `0x${"c".repeat(64)}`,
          explorerUrl: "https://testnet.arcscan.app/tx/settled",
          blockNumber: 12349,
        };
      },
    });

    const origBuyback = mockArc.executeBuybackPayout.bind(mockArc);
    mockArc.executeBuybackPayout = async (to, amount, extra) => {
      settledBeforeBuyback = settleFinished;
      return origBuyback(to, amount, extra);
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // Force a common card pool slot by running 5-pack combo (very high chance of common/uncommon)
    const txHash = `0x${"2".repeat(64)}`;
    const res = await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER_A,
      txHash,
      quantity: 5,
      turboAutoBuyback: true,
    });

    const hasCommonOrUncommon = res.pulls.some((p) => p.card.rarity === "common" || p.card.rarity === "uncommon");
    expect(hasCommonOrUncommon).toBe(true);
    expect(orderStates.get(res.pulls[0].arcPayment.orderId!)).toBe(2);
    expect(settledBeforeBuyback).toBe(true);
    await store.close();
  });

  it("3. Pool exhaustion restock does not block on Walrus sealEntry and seals asynchronously via outbox", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);

    let sealInitializedDone = false;
    let failNextSeal = false;
    const { mockArc, mockMorse } = createMocks({
      onSealEntry: async (col, name, payload) => {
        if (sealInitializedDone && failNextSeal) {
          return {
            mode: "local_staged",
            publicationSlug: "sealpack-gacha-vault",
            collection: col,
            entryName: name,
            entryId: null,
            revisionId: 0,
            contentSha256: sha256Hex(canonicalJson(payload)),
            sealedAt: new Date().toISOString(),
          };
        }
        const canon = canonicalJson(payload);
        return {
          mode: "live_walrus_morse",
          publicationSlug: "sealpack-gacha-vault",
          publicationId: "0xpub",
          collection: col,
          entryName: name,
          entryId: 77,
          revisionId: 0,
          blobId: "blob-restocked-77",
          suiTxDigest: "sui-restocked-77",
          walrusUrl: "https://agg.test/v1/blobs/blob-restocked-77",
          contentSha256: sha256Hex(canon),
          sealedAt: new Date(Date.now() - 2_000).toISOString(),
        };
      },
    });

    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();
    sealInitializedDone = true;

    // Drain batch #1 down to 1 remaining slot, then force next Walrus seal to initially degrade
    const state = (store as unknown as { state: { pools: { spark: { slots: Array<{ opened: boolean }> } } } }).state;
    for (let i = 0; i < state.pools.spark.slots.length; i++) {
      state.pools.spark.slots[i].opened = true;
    }

    failNextSeal = true;
    const txHash = `0x${"3".repeat(64)}`;
    // Must succeed immediately without waiting or throwing despite Walrus returning local_staged
    const res = await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER_A,
      txHash,
      quantity: 1,
    });
    expect(res.pull.batchNumber).toBe(2);

    // Wait for background kick attempt #1 (which retries because live morse degraded to local_staged)
    await store.flushPendingAnchors();

    // Now heal Walrus and process the outbox: ANCHOR_WALRUS_POOL_SEAL should upgrade the pool to live_walrus_morse
    failNextSeal = false;
    await store.processOutboxOnce();

    const machines = await store.getMachinesSummary();
    const spark = machines.find((m) => m.config.id === "spark")!;
    expect(spark.walrusSeal?.mode).toBe("live_walrus_morse");
    expect(spark.walrusSeal?.blobId).toBe("blob-restocked-77");

    // Verify sealedBeforePayment remains valid even though pool was sealed async after draw
    const ver = await store.verifyPull(res.pull.pullId);
    expect(ver.commitmentMatch).toBe(true);
    expect(ver.sealedBeforePayment).toBe(true);
    expect(ver.verified).toBe(true);

    await store.close();
  });

  it("4. Idempotent ripPack recovery restores original pulls for same payer, blocks replay without flag or cross-wallet", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = createMocks();

    const store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const txHash = `0x${"4".repeat(64)}`;
    const first = await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER_A,
      txHash,
      quantity: 3,
      allowIdempotentRecovery: true,
    });
    expect(first.pulls.length).toBe(3);
    expect(first.machineStats.remainingCount).toBe(97);

    // Without allowIdempotentRecovery -> must still reject with already redeemed
    await expect(
      store.ripPack({
        machineId: "spark",
        playerWallet: PAYER_A,
        txHash,
        quantity: 3,
      }),
    ).rejects.toThrow(/already redeemed/i);

    // Cross-wallet with allowIdempotentRecovery -> must reject (never leak or assign to another wallet)
    await expect(
      store.ripPack({
        machineId: "spark",
        playerWallet: PAYER_B,
        txHash,
        quantity: 3,
        allowIdempotentRecovery: true,
      }),
    ).rejects.toThrow(/already redeemed/i);

    // Same wallet with allowIdempotentRecovery -> returns exact same pulls cleanly without drawing more slots
    const recovered = await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER_A,
      txHash,
      quantity: 3,
      allowIdempotentRecovery: true,
    });
    expect(recovered.recovered).toBe(true);
    expect(recovered.pulls.map((p) => p.pullId)).toEqual(first.pulls.map((p) => p.pullId));
    expect(recovered.bestPull.pullId).toBe(first.bestPull.pullId);
    expect(recovered.machineStats.remainingCount).toBe(97);

    await store.close();
  });
});
