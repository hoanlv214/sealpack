import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../src/config.js";
import { JsonFileRepository, type IStateRepository } from "../src/db/repository.js";
import type { OutboxJobRecord, OutboxJobType } from "../src/db/types.js";
import { createApp, type NetworkRuntimeContext } from "../src/index.js";
import type { IArcSlabNftService } from "../src/services/arcSlabNft.js";
import type { ArcPaymentProof, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import { BackfillReconciler } from "../src/services/backfillReconciler.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { OutboxWorker } from "../src/services/outboxWorker.js";
import { canonicalJson, generateMachinePool, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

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

const ADMIN_ACCT = privateKeyToAccount(
  "0x1111111111111111111111111111111111111111111111111111111111111111",
);
const USER_ACCT = privateKeyToAccount(
  "0x2222222222222222222222222222222222222222222222222222222222222222",
);
const TREASURY_ADDR = "0x8888888888888888888888888888888888888888";
const SLAB_CONTRACT = "0x05b312154c4763e46934fb1e1e2449833dea5d8f";

async function loopbackRequest(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; text: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const method = opts.method || "GET";
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${opts.port}`,
      Connection: "close",
      ...(opts.headers || {}),
    };
    const headerLines = Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`);
    const rawReq = `${method} ${opts.path} HTTP/1.1\r\n${headerLines.join("\r\n")}\r\n\r\n${opts.body || ""}`;

    const socket = net.createConnection({ host: "127.0.0.1", port: opts.port }, () => {
      socket.write(rawReq);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", rejectReq);
    socket.on("end", () => {
      const full = Buffer.concat(chunks).toString("utf8");
      const sep = full.indexOf("\r\n\r\n");
      const head = sep >= 0 ? full.slice(0, sep) : full;
      let body = sep >= 0 ? full.slice(sep + 4) : "";
      const [statusLine, ...restLines] = head.split("\r\n");
      const status = Number(statusLine?.split(" ")[1] || 0);
      const resHeaders: Record<string, string> = {};
      for (const line of restLines) {
        const colon = line.indexOf(":");
        if (colon > 0) {
          resHeaders[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      }
      if ((resHeaders["transfer-encoding"] || "").toLowerCase().includes("chunked")) {
        let decoded = "";
        let pos = 0;
        while (pos < body.length) {
          const lineEnd = body.indexOf("\r\n", pos);
          if (lineEnd === -1) break;
          const size = parseInt(body.slice(pos, lineEnd).split(";")[0], 16);
          if (!Number.isFinite(size) || size <= 0) break;
          decoded += body.slice(lineEnd + 2, lineEnd + 2 + size);
          pos = lineEnd + 2 + size + 2;
        }
        body = decoded;
      }
      resolveReq({ status, text: body });
    });
  });
}

function makeBaseMocks() {
  const netCfg = getNetworkConfig("testnet");
  const mockArc: IArcUsdcService = {
    getTreasuryAddress: () => TREASURY_ADDR,
    getTreasuryInfo: async (): Promise<ArcTreasuryInfo> => ({
      chainId: netCfg.arc.chainId,
      chainName: netCfg.arc.chainName,
      rpcUrl: netCfg.arc.rpcUrl,
      explorerUrl: netCfg.arc.explorerUrl,
      usdcAddress: netCfg.arc.usdcAddress,
      vaultRouterAddress: netCfg.arc.vaultRouterContractAddress,
      treasuryAddress: TREASURY_ADDR,
      treasuryBalanceUsdc: "100.00",
      sponsoredDemoAvailable: false,
    }),
    getPendingNonce: async () => 10,
    getConfirmedNonce: async () => 9,
    verifyInboundPayment: async (txHash, minAmountUsdc): Promise<ArcPaymentProof> => ({
      payer: USER_ACCT.address.toLowerCase(),
      recipient: TREASURY_ADDR,
      amountUsdc: minAmountUsdc,
      txHash,
      blockNumber: 1,
      blockHash: `0x${"a".repeat(64)}`,
      explorerUrl: "",
      sponsored: false,
    }),
    executeBuybackPayout: async () => {
      throw new Error("unused");
    },
    executeSponsoredDemoPayment: async () => {
      throw new Error("unused");
    },
  };

  const mockMorse: IMorseWalrusService = {
    isConfigured: () => false,
    getStatus: async (): Promise<MorseStatus> => ({
      network: "testnet",
      rpcUrl: "https://fullnode.testnet.sui.io:443",
      rpcConnected: false,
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
    bootstrapPublication: async () => ({
      publicationId: "0x1",
      publisherCapId: "0x2",
      collections: [],
      txDigests: [],
    }),
    sealEntry: async (col, name, payload): Promise<WalrusSealAnchor> => ({
      mode: "local_staged",
      publicationSlug: "sealpack-gacha-vault",
      collection: col,
      entryName: name,
      entryId: null,
      revisionId: 0,
      contentSha256: sha256Hex(canonicalJson(payload)),
      sealedAt: new Date().toISOString(),
    }),
    revealEntryDirect: async () => {
      throw new Error("unused");
    },
    publishPublicEntry: async () => {
      throw new Error("unused");
    },
    verifyEntryLive: async (_c, _e, expected): Promise<WalrusReadVerification> => ({
      verified: false,
      source: "mock",
      bytesLength: 0,
      actualSha256: null,
      expectedSha256: expected,
      sha256Match: false,
      encrypted: false,
      payload: null,
    }),
  };

  const mockSlabNft: IArcSlabNftService = {
    getContractInfo: () => ({
      enabled: true,
      contractAddress: SLAB_CONTRACT,
      standard: "ERC-721",
      blockchainName: "Arc Testnet",
      chainId: 5042002,
      vaultCustodian: TREASURY_ADDR,
      contractExplorerUrl: `${netCfg.arc.explorerUrl}/address/${SLAB_CONTRACT}`,
    }),
    getPendingNonce: async () => 10,
    mintVaultedSlab: async () => {
      throw new Error("unused");
    },
    withdrawSlabToWallet: async () => {
      throw new Error("unused");
    },
    burnVaultedSlab: async () => {
      throw new Error("unused");
    },
    verifyOnChainOwner: async () => {
      throw new Error("unused");
    },
  };

  return { netCfg, mockArc, mockMorse, mockSlabNft };
}

describe("Phase 3: Crash-Recovery, Nonce Gap Sweeper, BackfillReconciler & Admin Control Plane", () => {
  it("1. Reconciles stale RESERVED nonces across pending/confirmed boundaries and honors dryRun", async () => {
    const { netCfg, mockArc, mockMorse, mockSlabNft } = makeBaseMocks();
    mockArc.getPendingNonce = async () => 10;
    mockArc.getConfirmedNonce = async () => 9;

    const nonces = new Map<number, { status: string; txHash: string | null }>([
      [7, { status: "RESERVED", txHash: null }], // < confirmed (9) -> mark UNKNOWN (never reuse)
      [10, { status: "RESERVED", txHash: null }], // >= pending (10) -> release gap to FAILED
      [11, { status: "RESERVED", txHash: null }], // >= pending (10) -> release gap to FAILED
    ]);

    const repo = {
      kind: "postgres" as const,
      async reconcileStaleReservedNonces(params: {
        onChainPendingNonce: number;
        onChainConfirmedNonce: number;
        dryRun?: boolean;
      }) {
        const releasedGapNonces: number[] = [];
        const markedUnknownNonces: number[] = [];
        for (const [n, row] of nonces.entries()) {
          if (row.status !== "RESERVED" || row.txHash !== null) continue;
          if (n >= params.onChainPendingNonce) {
            releasedGapNonces.push(n);
            if (!params.dryRun) row.status = "FAILED";
          } else if (n < params.onChainConfirmedNonce) {
            markedUnknownNonces.push(n);
            if (!params.dryRun) row.status = "UNKNOWN";
          }
        }
        return { inspected: nonces.size, releasedGapNonces, markedUnknownNonces };
      },
    } as unknown as IStateRepository;

    const worker = new OutboxWorker(
      repo,
      mockArc,
      mockMorse,
      { buildBuybackPayload: () => ({} as never) },
      "w-nonce",
      mockSlabNft,
      netCfg,
    );
    const reconciler = new BackfillReconciler(repo, mockArc, mockSlabNft, worker, netCfg, {
      buildPoolSealPayload: () => ({}),
    });

    // dryRun=true inspects without modifying stored nonces
    const dryReport = await reconciler.runBackfill({ dryRun: true, scopes: ["nonces"] });
    expect(dryReport.nonces.inspected).toBe(3);
    expect(dryReport.nonces.releasedGapNonces).toEqual([10, 11]);
    expect(dryReport.nonces.markedUnknownNonces).toEqual([7]);
    expect(nonces.get(7)?.status).toBe("RESERVED");
    expect(nonces.get(10)?.status).toBe("RESERVED");

    // dryRun=false commits gap releases & unknown markings
    const liveReport = await reconciler.runBackfill({ dryRun: false, scopes: ["nonces"] });
    expect(liveReport.nonces.releasedGapNonces).toEqual([10, 11]);
    expect(liveReport.nonces.markedUnknownNonces).toEqual([7]);
    expect(nonces.get(7)?.status).toBe("UNKNOWN");
    expect(nonces.get(10)?.status).toBe("FAILED");
    expect(nonces.get(11)?.status).toBe("FAILED");
  });

  it("2. Recovers stuck MINT_PENDING cards on-chain (both in BackfillReconciler and OutboxWorker)", async () => {
    const { netCfg, mockArc, mockMorse, mockSlabNft } = makeBaseMocks();
    const cardState = new Map<string, { mintStatus: string; tokenId: string | null }>([
      ["card_minted_crash", { mintStatus: "MINT_PENDING", tokenId: null }],
      ["card_unminted_crash", { mintStatus: "MINT_PENDING", tokenId: null }],
      ["card_worker_retry", { mintStatus: "MINT_PENDING", tokenId: null }],
    ]);
    const completedJobs = new Set<string>();

    mockSlabNft.getOnChainTokenIdForCard = async (cardInstanceId) => {
      if (cardInstanceId === "card_minted_crash") {
        return { minted: true, tokenId: "42", burned: false, contractAddress: SLAB_CONTRACT };
      }
      if (cardInstanceId === "card_worker_retry") {
        return { minted: true, tokenId: "99", burned: false, contractAddress: SLAB_CONTRACT };
      }
      return { minted: false, tokenId: null, burned: false, contractAddress: SLAB_CONTRACT };
    };

    const repo = {
      kind: "postgres" as const,
      async listStuckMintPendingCards() {
        return [
          { cardInstanceId: "card_minted_crash", tokenUri: "https://api.test/nft/card_minted_crash" },
          { cardInstanceId: "card_unminted_crash", tokenUri: "https://api.test/nft/card_unminted_crash" },
        ];
      },
      async recoverStuckMintConfirmed(params: { cardInstanceId: string; tokenId: string }) {
        cardState.set(params.cardInstanceId, { mintStatus: "MINTED_ONCHAIN", tokenId: params.tokenId });
      },
      async resetStuckMintPendingToNone(params: { cardInstanceId: string }) {
        cardState.set(params.cardInstanceId, { mintStatus: "NONE", tokenId: null });
      },
      async claimNextOutboxJob(): Promise<OutboxJobRecord> {
        return {
          jobId: "job_nftmint_card_worker_retry",
          jobType: "MINT_ARC_ERC721",
          idempotencyKey: "mint_arc_erc721:card_worker_retry",
          status: "PROCESSING",
          payload: { cardInstanceId: "card_worker_retry" },
          attempts: 2,
          maxAttempts: 12,
          lastError: null,
        };
      },
      async reserveSlabMint() {
        throw new Error("Card card_worker_retry already has an ERC-721 mint in flight.");
      },
      async finalizeSlabMintConfirmed() {},
      async finalizeSlabMintFailed() {},
      async completeOutboxJob(jobId: string) {
        completedJobs.add(jobId);
      },
      async retryOrFailOutboxJob(_jobId: string, errMsg: string) {
        throw new Error(`Unexpected retryOrFail: ${errMsg}`);
      },
    } as unknown as IStateRepository;

    const worker = new OutboxWorker(
      repo,
      mockArc,
      mockMorse,
      { buildBuybackPayload: () => ({} as never) },
      "w-mint",
      mockSlabNft,
      netCfg,
    );
    const reconciler = new BackfillReconciler(repo, mockArc, mockSlabNft, worker, netCfg, {
      buildPoolSealPayload: () => ({}),
    });

    const report = await reconciler.runBackfill({ dryRun: false, scopes: ["mint"] });
    expect(report.mint.stuckScanned).toBe(2);
    expect(report.mint.recoveredOnChain).toBe(1);
    expect(report.mint.resetAndRequeued).toBe(1);
    expect(cardState.get("card_minted_crash")).toEqual({ mintStatus: "MINTED_ONCHAIN", tokenId: "42" });
    expect(cardState.get("card_unminted_crash")).toEqual({ mintStatus: "NONE", tokenId: null });

    // Also verify OutboxWorker directly recovers card_worker_retry when reserveSlabMint sees MINT_PENDING
    const didWork = await worker.processNextJob("job_nftmint_card_worker_retry");
    expect(didWork).toBe(true);
    expect(cardState.get("card_worker_retry")).toEqual({ mintStatus: "MINTED_ONCHAIN", tokenId: "99" });
    expect(completedJobs.has("job_nftmint_card_worker_retry")).toBe(true);
  });

  it("3. Executes 4-layer backfill (settlement, walrus pool seals, payouts) & safe dead-letter requeue", async () => {
    const { netCfg, mockArc, mockMorse, mockSlabNft } = makeBaseMocks();
    const settledOrder = keccak256(stringToBytes("order:already-settled"));
    const pendingOrder = keccak256(stringToBytes("order:needs-settle"));
    const pool = generateMachinePool("spark", 2);

    const completedSettlements: string[] = [];
    const enqueuedJobs: Array<{ jobId: string; jobType: OutboxJobType; idempotencyKey: string }> = [];
    const dlJobs: OutboxJobRecord[] = [
      {
        jobId: "dl_walrus_transient",
        jobType: "ANCHOR_WALRUS_REVEAL",
        idempotencyKey: "wal:1",
        status: "DEAD_LETTER",
        payload: {},
        attempts: 12,
        maxAttempts: 12,
        lastError: "Too many failures while writing blob",
      },
      {
        jobId: "dl_fail_closed_sha",
        jobType: "ANCHOR_WALRUS_REVEAL",
        idempotencyKey: "wal:bad",
        status: "DEAD_LETTER",
        payload: {},
        attempts: 12,
        maxAttempts: 12,
        lastError: "Fail-closed: receiptPayload SHA-256 mismatch",
      },
    ];

    mockArc.getEscrowedOrderStatus = async (orderId) => {
      if (orderId === settledOrder) {
        return { status: 2, payer: USER_ACCT.address, netAmountUsdc: 0.24, feeAmountUsdc: 0.01 };
      }
      return { status: 1, payer: USER_ACCT.address, netAmountUsdc: 0.24, feeAmountUsdc: 0.01 };
    };

    const repo = {
      kind: "postgres" as const,
      async listUnsettledVaultOrders() {
        return [
          { orderId: settledOrder, anchorRef: "ref1" },
          { orderId: pendingOrder, anchorRef: "ref2" },
        ];
      },
      async completeVaultSettlementJob(orderId: string) {
        completedSettlements.push(orderId);
      },
      async listLocalStagedPools() {
        return [pool];
      },
      async listOrphanPendingPayouts() {
        return ["payout_orphan_1"];
      },
      async enqueueOrRequeueBackfillJob(params: {
        jobId: string;
        jobType: OutboxJobType;
        idempotencyKey: string;
      }) {
        enqueuedJobs.push(params);
        return true;
      },
      async requeueDeadLetterJobs(params: {
        jobTypes?: OutboxJobType[];
        limit?: number;
        includeFailClosed?: boolean;
      }) {
        const out: string[] = [];
        for (const j of dlJobs) {
          if (j.status !== "DEAD_LETTER") continue;
          if (!params.includeFailClosed && (j.lastError || "").startsWith("Fail-closed:")) continue;
          j.status = "PENDING";
          j.attempts = 0;
          out.push(j.jobId);
        }
        return { requeuedJobIds: out };
      },
    } as unknown as IStateRepository;

    const worker = new OutboxWorker(
      repo,
      mockArc,
      mockMorse,
      { buildBuybackPayload: () => ({} as never) },
      "w-bf",
      mockSlabNft,
      netCfg,
    );
    const reconciler = new BackfillReconciler(repo, mockArc, mockSlabNft, worker, netCfg, {
      buildPoolSealPayload: (p) => ({ poolId: p.poolId, merkleRoot: p.merkleRoot }),
    });

    const dryReport = await reconciler.runBackfill({
      dryRun: true,
      scopes: ["settlement", "walrus", "payout"],
    });
    expect(dryReport.settlement.markedCompletedOnChain).toBe(1);
    expect(dryReport.settlement.enqueued).toBe(1);
    expect(dryReport.walrus.poolsEnqueued).toBe(1);
    expect(dryReport.payout.enqueued).toBe(1);
    expect(enqueuedJobs.length).toBe(0);

    const liveReport = await reconciler.runBackfill({
      dryRun: false,
      scopes: ["settlement", "walrus", "payout"],
    });
    expect(liveReport.settlement.markedCompletedOnChain).toBe(1);
    expect(liveReport.settlement.enqueued).toBe(1);
    expect(liveReport.walrus.poolsEnqueued).toBe(1);
    expect(liveReport.payout.enqueued).toBe(1);
    expect(completedSettlements).toEqual([settledOrder]);
    expect(enqueuedJobs.map((j) => j.jobType)).toEqual([
      "SETTLE_VAULT_ORDER",
      "ANCHOR_WALRUS_POOL_SEAL",
      "RECONCILE_ARC_PAYOUT",
    ]);

    // Dead-letter requeue skips Fail-closed errors by default
    const dlRequeued = await repo.requeueDeadLetterJobs!({ limit: 50, includeFailClosed: false });
    expect(dlRequeued.requeuedJobIds).toEqual(["dl_walrus_transient"]);
    expect(dlJobs[0].status).toBe("PENDING");
    expect(dlJobs[1].status).toBe("DEAD_LETTER");
  });

  it("4. Starts OutboxWorker & BackfillReconciler even on fresh/empty DB initialization", async () => {
    const { netCfg, mockArc, mockMorse, mockSlabNft } = makeBaseMocks();
    const stateFile = resolve(tmpdir(), `sealpack-fresh-boot-${Date.now()}.json`);
    tempFiles.push(stateFile);
    const backing = new JsonFileRepository(stateFile, netCfg);

    // Simulate a fresh empty postgres repository (loadState returns null first time)
    const freshPgRepo = new Proxy(backing, {
      get(target, prop, receiver) {
        if (prop === "kind") return "postgres";
        return Reflect.get(target, prop, receiver);
      },
    }) as IStateRepository;

    const store = new SealPackStore({
      repo: freshPgRepo,
      arc: mockArc,
      morse: mockMorse,
      slabNft: mockSlabNft,
      networkConfig: netCfg,
      disableOutboxTimer: false,
    });
    await store.ensureInitialized();
    expect(store.getOutboxWorkerStatus().running).toBe(true);
    await store.close();
    expect(store.getOutboxWorkerStatus().running).toBe(false);
  });

  it("5. Admin outbox/backfill HTTP endpoints enforce Admin auth and run diagnostics/backfill/requeue", async () => {
    const statePath = resolve(tmpdir(), `sealpack-admin-outbox-${Date.now()}.json`);
    tempFiles.push(statePath);
    const { mockArc, mockMorse, mockSlabNft } = makeBaseMocks();
    const baseCfg = getNetworkConfig("testnet");
    const netCfg: NetworkRuntimeConfig = {
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        adminWallets: [ADMIN_ACCT.address.toLowerCase()],
      },
      storage: { databaseUrl: "", databaseUrlUnpooled: "", stateFilePath: statePath },
    };

    const repo = new JsonFileRepository(statePath, netCfg);
    const store = new SealPackStore({
      repo,
      arc: mockArc,
      morse: mockMorse,
      slabNft: mockSlabNft,
      networkConfig: netCfg,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // Inject 1 DEAD_LETTER Walrus job into JsonP0StoreHelper
    await repo.enqueueOrRequeueBackfillJob({
      jobId: "job_test_dl_1",
      jobType: "ANCHOR_WALRUS_REVEAL",
      idempotencyKey: "wal_test_dl_1",
      payload: {},
    });
    await repo.claimNextOutboxJob("test", "job_test_dl_1");
    for (let i = 0; i < 12; i++) {
      await repo.claimNextOutboxJob("test", "job_test_dl_1");
      await repo.retryOrFailOutboxJob("job_test_dl_1", "Too many failures while writing blob");
    }

    const walletAuth = new WalletAuthService(() => null, netCfg.arc.chainId, {
      adminWallets: [ADMIN_ACCT.address.toLowerCase()],
    });
    const geminiScout = new GeminiScoutService({ store, apiKey: "" });
    const ctx: NetworkRuntimeContext = {
      networkId: "testnet",
      config: netCfg,
      arc: mockArc,
      morse: mockMorse,
      slabNft: mockSlabNft,
      store,
      walletAuth,
      geminiScout,
    };

    const { app } = createApp({
      requireWalletAuth: true,
      defaultNetwork: "testnet",
      networkContexts: { testnet: ctx },
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });
    try {
      const addr = server.address() as AddressInfo;

      // 1) Unauthenticated -> 401
      const unauth = await loopbackRequest({ port: addr.port, path: "/api/admin/outbox/status" });
      expect(unauth.status).toBe(401);

      // 2) Non-admin wallet -> 403
      const userNonce = await walletAuth.issueNonce(USER_ACCT.address);
      const userSig = await USER_ACCT.signMessage({ message: userNonce.message });
      const userSess = await walletAuth.verifySignature({
        wallet: USER_ACCT.address,
        nonce: userNonce.nonce,
        signature: userSig,
      });
      const nonAdmin = await loopbackRequest({
        port: addr.port,
        path: "/api/admin/outbox/status",
        headers: { Authorization: `Bearer ${userSess.token}` },
      });
      expect(nonAdmin.status).toBe(403);
      expect(JSON.parse(nonAdmin.text).code).toBe("ADMIN_WALLET_REQUIRED");

      // 3) Admin wallet -> 200 status + dryRun backfill + dead-letter requeue
      const adminNonce = await walletAuth.issueNonce(ADMIN_ACCT.address);
      const adminSig = await ADMIN_ACCT.signMessage({ message: adminNonce.message });
      const adminSess = await walletAuth.verifySignature({
        wallet: ADMIN_ACCT.address,
        nonce: adminNonce.nonce,
        signature: adminSig,
      });

      const statusRes = await loopbackRequest({
        port: addr.port,
        path: "/api/admin/outbox/status",
        headers: { Authorization: `Bearer ${adminSess.token}` },
      });
      expect(statusRes.status).toBe(200);
      const statusJson = JSON.parse(statusRes.text);
      expect(statusJson.diagnostics.lanes.walrus.deadLetter).toBe(1);

      const backfillBody = JSON.stringify({ dryRun: false, scopes: ["walrus"] });
      const backfillRes = await loopbackRequest({
        port: addr.port,
        path: "/api/admin/backfill/run",
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminSess.token}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(backfillBody)),
        },
        body: backfillBody,
      });
      expect(backfillRes.status).toBe(200);
      const backfillJson = JSON.parse(backfillRes.text);
      expect(backfillJson.report.walrus.poolsScanned).toBe(3);

      const requeueBody = JSON.stringify({ lane: "walrus", limit: 10 });
      const requeueRes = await loopbackRequest({
        port: addr.port,
        path: "/api/admin/outbox/requeue-dead-letter",
        method: "POST",
        headers: {
          Authorization: `Bearer ${adminSess.token}`,
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(requeueBody)),
        },
        body: requeueBody,
      });
      expect(requeueRes.status).toBe(200);
      const requeueJson = JSON.parse(requeueRes.text);
      expect(requeueJson.requeuedJobIds).toEqual(["job_test_dl_1"]);
    } finally {
      server.close();
      await store.close();
    }
  });
});
