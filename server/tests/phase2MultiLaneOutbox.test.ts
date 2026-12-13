import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { keccak256, stringToBytes } from "viem";
import { JsonFileRepository, type IStateRepository } from "../src/db/repository.js";
import type { OutboxJobRecord, OutboxJobType } from "../src/db/types.js";
import type { IArcSlabNftService } from "../src/services/arcSlabNft.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import {
  ARC_OUTBOX_JOB_TYPES,
  OutboxWorker,
  WALRUS_OUTBOX_JOB_TYPES,
} from "../src/services/outboxWorker.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";

function makeTempStatePath() {
  return resolve(tmpdir(), `sealpack-phase2-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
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

const PAYER = "0x1111111111111111111111111111111111111111";
const ROUTER = "0x9999999999999999999999999999999999999999";
const TREASURY = "0x8888888888888888888888888888888888888888";

function createInMemoryOutboxRepo() {
  const jobs = new Map<string, OutboxJobRecord>();
  const priorityRank = (jobType: OutboxJobType): number => {
    switch (jobType) {
      case "SETTLE_VAULT_ORDER":
        return 1;
      case "RECONCILE_ARC_PAYOUT":
      case "REFUND_GIFT_ORDER":
        return 2;
      case "WITHDRAW_ARC_ERC721":
      case "BURN_ARC_ERC721":
        return 3;
      case "MINT_ARC_ERC721":
        return 4;
      case "ANCHOR_WALRUS_POOL_SEAL":
      case "ANCHOR_WALRUS_VAULT_SEAL":
        return 5;
      default:
        return 6;
    }
  };

  const repo = {
    jobs,
    enqueue(job: OutboxJobRecord) {
      jobs.set(job.jobId, job);
    },
    async claimNextOutboxJob(
      workerId: string,
      specificJobId?: string,
      jobTypes?: OutboxJobType[],
    ): Promise<OutboxJobRecord | null> {
      const filter = jobTypes && jobTypes.length > 0 ? new Set(jobTypes) : null;
      if (specificJobId) {
        const j = jobs.get(specificJobId);
        if (!j || j.status !== "PENDING" || j.attempts >= j.maxAttempts) return null;
        if (filter && !filter.has(j.jobType)) return null;
        j.status = "PROCESSING";
        j.attempts += 1;
        return { ...j, payload: { ...j.payload, lockedBy: workerId } };
      }
      let best: OutboxJobRecord | null = null;
      let bestRank = Number.POSITIVE_INFINITY;
      for (const j of jobs.values()) {
        if (j.status !== "PENDING" || j.attempts >= j.maxAttempts) continue;
        if (filter && !filter.has(j.jobType)) continue;
        const r = priorityRank(j.jobType);
        if (r < bestRank) {
          best = j;
          bestRank = r;
        }
      }
      if (!best) return null;
      best.status = "PROCESSING";
      best.attempts += 1;
      return { ...best, payload: { ...best.payload, lockedBy: workerId } };
    },
    async completeOutboxJob(jobId: string) {
      const j = jobs.get(jobId);
      if (j) j.status = "COMPLETED";
    },
    async retryOrFailOutboxJob(jobId: string, errorMsg: string) {
      const j = jobs.get(jobId);
      if (j) {
        j.lastError = errorMsg;
        j.status = j.attempts >= j.maxAttempts ? "DEAD_LETTER" : "PENDING";
      }
    },
    async recordWalrusProofAnchored() {
      return [];
    },
    async getPayoutById(payoutId: string) {
      return {
        payoutId,
        recipientWallet: PAYER,
        totalAmountUsdc: 1,
        valueAtomic: "1000000",
        chainId: 5042002,
        fromAddress: TREASURY,
        toAddress: PAYER,
        nonce: 5,
        txHash: `0x${"a".repeat(64)}`,
        txFingerprint: `5:0x${"a".repeat(64)}`,
        rawSignedTx: "0xraw",
        blockNumber: 100,
        explorerUrl: "https://testnet.arcscan.app/tx/0x1",
        status: "CONFIRMED" as const,
        failureReason: null,
        cardInstanceIds: [],
      };
    },
    async reserveSlabMint() {
      return {
        alreadyMinted: true as const,
        contractAddress: "0x0000000000000000000000000000000000000001",
        tokenId: "1",
        txHash: `0x${"b".repeat(64)}`,
      };
    },
    async finalizeSlabMintConfirmed() {},
    async finalizeSlabMintFailed() {},
  } as unknown as IStateRepository & { jobs: Map<string, OutboxJobRecord>; enqueue: (job: OutboxJobRecord) => void };

  return repo;
}

function makeMockArc(onSettle?: (orderId: string) => void): IArcUsdcService {
  return {
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "https://rpc.testnet.arc.network",
        explorerUrl: "https://testnet.arcscan.app",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER,
        treasuryAddress: TREASURY,
        treasuryBalanceUsdc: "1000",
        sponsoredDemoAvailable: false,
      };
    },
    getTreasuryAddress: () => TREASURY,
    getVaultRouterAddress: () => ROUTER,
    getPendingNonce: async () => 1,
    getWalletUsdcBalance: async () => "100",
    async verifyInboundPayment(txHash, minAmountUsdc, expectedSender): Promise<ArcPaymentProof> {
      const orderId = keccak256(stringToBytes(`order:${txHash.toLowerCase()}`));
      return {
        payer: (expectedSender || PAYER).toLowerCase(),
        recipient: ROUTER,
        amountUsdc: minAmountUsdc,
        txHash: txHash.toLowerCase(),
        blockNumber: 555,
        blockHash: `0x${"c".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: false,
        orderId,
      };
    },
    async getEscrowedOrderStatus() {
      return { status: 1, payer: PAYER, netAmountUsdc: 0.24, feeAmountUsdc: 0.01 };
    },
    async settleEscrowedOrder(orderId) {
      onSettle?.(orderId);
      return {
        txHash: `0x${"d".repeat(64)}`,
        explorerUrl: "https://testnet.arcscan.app/tx/settled",
        blockNumber: 556,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      return {
        payer: TREASURY,
        recipient: TREASURY,
        amountUsdc,
        txHash: `0x${"e".repeat(64)}`,
        blockNumber: 557,
        blockHash: `0x${"f".repeat(64)}`,
        explorerUrl: "https://testnet.arcscan.app/tx/demo",
        sponsored: true,
      };
    },
    async executeBuybackPayout(recipientWallet, amountUsdc): Promise<ArcPayoutReceipt> {
      return {
        recipient: recipientWallet,
        amountUsdc,
        txHash: `0x${"1".repeat(64)}`,
        blockNumber: 558,
        explorerUrl: "https://testnet.arcscan.app/tx/bb",
      };
    },
  };
}

function makeMockMorse(opts?: {
  onPublish?: (col: string, entryName: string, payload: unknown) => Promise<WalrusSealAnchor>;
}): IMorseWalrusService {
  return {
    isConfigured: () => true,
    async getStatus(): Promise<MorseStatus> {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "test",
        sdkVersion: "0.11.0",
        morsePackageId: "0xmock",
        aggregatorUrl: "https://agg.test",
        suiExplorerUrl: "https://suiscan.xyz/testnet",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        publisherCapId: "0xcap",
        suiAddress: "0xsui",
        suiBalanceMist: "1000000",
        walBalance: "1000000",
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
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        collection,
        entryName,
        entryId: 1,
        revisionId: 0,
        blobId: `blob-${entryName}`,
        suiTxDigest: `sui-${entryName}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date(Date.now() - 2_000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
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
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      if (opts?.onPublish) {
        return opts.onPublish(collection, entryName, payload);
      }
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xpub",
        collection,
        entryName,
        entryId: 10,
        revisionId: 0,
        blobId: `blob-${entryName}`,
        suiTxDigest: `sui-${entryName}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_col, _eid, expectedSha256): Promise<WalrusReadVerification> {
      return {
        verified: true,
        source: "walrus_aggregator",
        bytesLength: 10,
        actualSha256: expectedSha256,
        expectedSha256,
        sha256Match: true,
        encrypted: false,
        payload: {},
      };
    },
  };
}

function makeWalrusRevealJob(jobId: string, extra?: { receiptContentSha256?: string }): OutboxJobRecord {
  const payload = { card: "test", id: jobId };
  const sha = extra?.receiptContentSha256 ?? sha256Hex(canonicalJson(payload));
  return {
    jobId,
    jobType: "ANCHOR_WALRUS_REVEAL",
    idempotencyKey: `walrus_reveal:${jobId}`,
    status: "PENDING",
    payload: {
      cardInstanceIds: [jobId],
      collection: "pack-pulls",
      entryName: jobId,
      receiptContentSha256: sha,
      receiptPayload: payload,
    },
    attempts: 0,
    maxAttempts: 12,
    lastError: null,
  };
}

const mockSlabNft: IArcSlabNftService = {
  getContractInfo: () => ({
    enabled: true,
    contractAddress: "0x0000000000000000000000000000000000000001",
    vaultCustodian: TREASURY,
    chainId: 5042002,
    chainName: "Arc Testnet",
    nftStandard: "ERC-721",
    explorerUrl: "https://testnet.arcscan.app",
  }),
  getPendingNonce: async () => 1,
  mintVaultedSlab: async () => {
    throw new Error("already minted in mock");
  },
  withdrawVaultedSlab: async () => {
    throw new Error("not used");
  },
  burnVaultedSlab: async () => {
    throw new Error("not used");
  },
};

describe("Phase 2: Multi-lane OutboxWorker & Walrus circuit breaker", () => {
  it("1. Isolates Arc lane from a slow/stalled Walrus lane job", async () => {
    const repo = createInMemoryOutboxRepo();
    let releaseWalrus!: () => void;
    const walrusBlocked = new Promise<void>((r) => {
      releaseWalrus = r;
    });

    const orderId = keccak256(stringToBytes("order:lane-isolation"));
    const settledOrders: string[] = [];

    repo.enqueue(makeWalrusRevealJob("wal_slow_1"));
    repo.enqueue({
      jobId: "arc_settle_1",
      jobType: "SETTLE_VAULT_ORDER",
      idempotencyKey: `settle_vault_order:${orderId}`,
      status: "PENDING",
      payload: { orderId, anchorRef: "ref1" },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });

    const morse = makeMockMorse({
      onPublish: async (col, name, payload) => {
        await walrusBlocked;
        return {
          mode: "live_walrus_morse",
          publicationSlug: "sealpack-gacha-vault",
          publicationId: "0xpub",
          collection: col,
          entryName: name,
          entryId: 99,
          revisionId: 0,
          blobId: "blob-slow",
          suiTxDigest: "sui-slow",
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        };
      },
    });

    const worker = new OutboxWorker(
      repo,
      makeMockArc((oid) => settledOrders.push(oid)),
      morse,
      { buildBuybackPayload: () => ({} as never) },
      "w-isolation",
      mockSlabNft,
    );

    // Start slow Walrus lane in flight
    const walrusRun = worker.processLanePending("walrus", 1);
    await new Promise((r) => setTimeout(r, 15));

    // Arc lane runs completely unblocked while Walrus is still awaiting walrusBlocked
    const arcCount = await worker.processLanePending("arc", 5);
    expect(arcCount).toBe(1);
    expect(settledOrders).toEqual([orderId]);
    expect(repo.jobs.get("arc_settle_1")?.status).toBe("COMPLETED");
    expect(repo.jobs.get("wal_slow_1")?.status).toBe("PROCESSING");

    releaseWalrus();
    const walCount = await walrusRun;
    expect(walCount).toBe(1);
    expect(repo.jobs.get("wal_slow_1")?.status).toBe("COMPLETED");
  });

  it("2. Processes Arc lane strictly by priority order (SETTLE -> RECONCILE -> MINT)", async () => {
    const repo = createInMemoryOutboxRepo();
    const claimedOrder: OutboxJobType[] = [];

    const origClaim = repo.claimNextOutboxJob.bind(repo);
    repo.claimNextOutboxJob = async (workerId, specificJobId, jobTypes) => {
      const job = await origClaim(workerId, specificJobId, jobTypes);
      if (job) claimedOrder.push(job.jobType);
      return job;
    };

    // Enqueue lowest-priority Mint first, Reconcile second, Settle last
    repo.enqueue({
      jobId: "job_mint_first",
      jobType: "MINT_ARC_ERC721",
      idempotencyKey: "mint:first",
      status: "PENDING",
      payload: { cardInstanceId: "card_1" },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });
    repo.enqueue({
      jobId: "job_rec_second",
      jobType: "RECONCILE_ARC_PAYOUT",
      idempotencyKey: "rec:second",
      status: "PENDING",
      payload: { payoutId: "payout_1" },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });
    repo.enqueue({
      jobId: "job_settle_last",
      jobType: "SETTLE_VAULT_ORDER",
      idempotencyKey: "settle:last",
      status: "PENDING",
      payload: { orderId: keccak256(stringToBytes("priority-order")), anchorRef: "ref" },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });

    const worker = new OutboxWorker(
      repo,
      makeMockArc(),
      makeMockMorse(),
      { buildBuybackPayload: () => ({} as never) },
      "w-priority",
      mockSlabNft,
    );

    const processed = await worker.processLanePending("arc", 5);
    expect(processed).toBe(3);
    expect(claimedOrder).toEqual(["SETTLE_VAULT_ORDER", "RECONCILE_ARC_PAYOUT", "MINT_ARC_ERC721"]);
    expect(ARC_OUTBOX_JOB_TYPES).toContain("SETTLE_VAULT_ORDER");
    expect(WALRUS_OUTBOX_JOB_TYPES).toContain("ANCHOR_WALRUS_POOL_SEAL");
  });

  it("3. Walrus circuit breaker opens after 3 failures, protects other jobs & Arc lane, probes HALF_OPEN after cooldown, and recovers", async () => {
    const repo = createInMemoryOutboxRepo();
    let clockMs = 1_000_000;
    let shouldFailWalrus = true;

    const orderId = keccak256(stringToBytes("order:cb-arc"));
    repo.enqueue(makeWalrusRevealJob("wal_1"));
    repo.enqueue(makeWalrusRevealJob("wal_2"));
    repo.enqueue(makeWalrusRevealJob("wal_3"));
    repo.enqueue(makeWalrusRevealJob("wal_4_unclaimed"));
    repo.enqueue({
      jobId: "arc_settle_cb",
      jobType: "SETTLE_VAULT_ORDER",
      idempotencyKey: `settle_vault_order:${orderId}`,
      status: "PENDING",
      payload: { orderId, anchorRef: "cb" },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });

    const worker = new OutboxWorker(
      repo,
      makeMockArc(),
      makeMockMorse({
        onPublish: async (col, name, payload) => {
          if (shouldFailWalrus) {
            throw new Error("Too many failures while writing blob to nodes");
          }
          return {
            mode: "live_walrus_morse",
            publicationSlug: "sealpack-gacha-vault",
            publicationId: "0xpub",
            collection: col,
            entryName: name,
            entryId: 50,
            revisionId: 0,
            blobId: `blob-${name}`,
            suiTxDigest: `sui-${name}`,
            contentSha256: sha256Hex(canonicalJson(payload)),
            sealedAt: new Date(clockMs).toISOString(),
          };
        },
      }),
      { buildBuybackPayload: () => ({} as never) },
      "w-cb",
      mockSlabNft,
      undefined,
      {
        nowMs: () => clockMs,
        walrusFailureThreshold: 3,
        walrusBaseCooldownMs: 60_000,
        walrusMaxCooldownMs: 300_000,
      },
    );

    // Cycle 1: runs up to 3 failing Walrus jobs and immediately opens circuit (OPEN for 60s)
    const wal1 = await worker.processLanePending("walrus", 5);
    expect(wal1).toBe(3);
    let st = worker.getStatus();
    expect(st.walrusCircuit.state).toBe("OPEN");
    expect(st.walrusCircuit.consecutiveFailures).toBe(3);
    expect(st.walrusCircuit.openStreak).toBe(1);
    expect(worker.isWalrusCircuitOpen()).toBe(true);
    // Job 4 was NOT claimed or burned while open
    expect(repo.jobs.get("wal_4_unclaimed")?.attempts).toBe(0);

    // While OPEN (even 30s later), Walrus lane skips completely while Arc lane still settles normally
    clockMs += 30_000;
    expect(await worker.processLanePending("walrus", 5)).toBe(0);
    expect(repo.jobs.get("wal_4_unclaimed")?.attempts).toBe(0);
    expect(await worker.processLanePending("arc", 5)).toBe(1);
    expect(repo.jobs.get("arc_settle_cb")?.status).toBe("COMPLETED");

    // Advance past 60s -> HALF_OPEN probes exactly 1 job; failing again doubles cooldown to 120s
    clockMs += 31_000;
    const probeFailCount = await worker.processLanePending("walrus", 5);
    expect(probeFailCount).toBe(1);
    st = worker.getStatus();
    expect(st.walrusCircuit.state).toBe("OPEN");
    expect(st.walrusCircuit.openStreak).toBe(2);

    // Must still be blocked at +90s (needs 120s)
    clockMs += 90_000;
    expect(worker.isWalrusCircuitOpen()).toBe(true);
    expect(await worker.processLanePending("walrus", 5)).toBe(0);

    // Advance past 120s and heal Walrus -> HALF_OPEN probes 1 job, succeeds -> CLOSED -> drains rest
    clockMs += 31_000;
    shouldFailWalrus = false;
    const probeOk = await worker.processLanePending("walrus", 5);
    expect(probeOk).toBe(1); // HALF_OPEN caps probe cycle to 1
    st = worker.getStatus();
    expect(st.walrusCircuit.state).toBe("CLOSED");
    expect(st.walrusCircuit.consecutiveFailures).toBe(0);

    const drainRest = await worker.processLanePending("walrus", 10);
    expect(drainRest).toBe(3); // remaining 3 PENDING jobs
    for (const id of ["wal_1", "wal_2", "wal_3", "wal_4_unclaimed"]) {
      expect(repo.jobs.get(id)?.status).toBe("COMPLETED");
    }
  });

  it("4. Deterministic Fail-closed SHA mismatch does NOT trip Walrus circuit breaker", async () => {
    const repo = createInMemoryOutboxRepo();
    const j1 = makeWalrusRevealJob("wal_bad_sha_1", { receiptContentSha256: "deadbeef" });
    const j2 = makeWalrusRevealJob("wal_bad_sha_2", { receiptContentSha256: "deadbeef" });
    const j3 = makeWalrusRevealJob("wal_bad_sha_3", { receiptContentSha256: "deadbeef" });
    j1.maxAttempts = 1;
    j2.maxAttempts = 1;
    j3.maxAttempts = 1;
    repo.enqueue(j1);
    repo.enqueue(j2);
    repo.enqueue(j3);

    const worker = new OutboxWorker(
      repo,
      makeMockArc(),
      makeMockMorse(),
      { buildBuybackPayload: () => ({} as never) },
      "w-sha",
      mockSlabNft,
      undefined,
      { walrusFailureThreshold: 3 },
    );

    const processed = await worker.processLanePending("walrus", 5);
    expect(processed).toBe(3);
    expect(worker.isWalrusCircuitOpen()).toBe(false);
    expect(worker.getStatus().walrusCircuit.state).toBe("CLOSED");
    expect(worker.getStatus().walrusCircuit.consecutiveFailures).toBe(0);
  });

  it("5. Store kickOutboxAnchor skips hot-path kick when Walrus circuit is already OPEN", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const repo = new JsonFileRepository(stateFile);

    let walrusPublishCalls = 0;
    const store = new SealPackStore({
      repo,
      arc: makeMockArc(),
      morse: makeMockMorse({
        onPublish: async () => {
          walrusPublishCalls += 1;
          throw new Error("Walrus storage nodes unreachable");
        },
      }),
      disableOutboxTimer: true,
      outboxWorkerOptions: {
        walrusFailureThreshold: 1,
        walrusBaseCooldownMs: 60_000,
      },
    });
    await store.ensureInitialized();

    // Trigger 1 failing rip -> immediate kick trips threshold=1 and opens Walrus circuit
    await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER,
      txHash: `0x${"5".repeat(64)}`,
    });
    await store.flushPendingAnchors();
    expect(walrusPublishCalls).toBe(1);
    expect(store.getOutboxWorkerStatus().walrusCircuit.state).toBe("OPEN");

    // Trigger a 2nd rip while circuit is OPEN -> hot-path should NOT kick Walrus upload immediately
    await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER,
      txHash: `0x${"6".repeat(64)}`,
    });
    await store.flushPendingAnchors();
    expect(walrusPublishCalls).toBe(1);

    await store.close();
  });
});
