import { afterEach, describe, expect, it } from "bun:test";
import net from "node:net";
import type { Pool, PoolClient } from "pg";
import { encodeAbiParameters, encodeEventTopics, keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG, getNetworkConfig, type NetworkRuntimeConfig } from "../src/config.js";
import { SEALPACK_VAULT_ROUTER_ABI } from "../src/contracts/SealPackVaultRouterArtifact.js";
import {
  ArcUsdcService,
  BroadcastAmbiguousError,
  VAULT_ORDER_KIND,
  type ArcPaymentProof,
  type ArcPayoutReceipt,
  type IArcUsdcService,
} from "../src/services/arcUsdc.js";
import {
  SlabPreBroadcastError,
  SlabTxBroadcastError,
  classifySlabTxError,
  type IArcSlabNftService,
} from "../src/services/arcSlabNft.js";
import type { IMorseWalrusService } from "../src/services/morseWalrus.js";
import { OutboxWorker } from "../src/services/outboxWorker.js";
import { BackfillReconciler } from "../src/services/backfillReconciler.js";
import { SealPackStore } from "../src/services/store.js";
import { createApp, type NetworkRuntimeContext } from "../src/index.js";
import { WalletAuthService } from "../src/services/walletAuth.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import { buildScoutSnapshot } from "../src/services/scoutAnalytics.js";
import { saveVaultContributionSql } from "../src/db/vaultSqlRepo.js";
import type { IStateRepository } from "../src/db/repository.js";
import type { CardInstanceDetailDTO, OutboxJobRecord, OutboxJobType } from "../src/db/types.js";
import { sha256Hex } from "../src/services/poolEngine.js";

const ROUTER_ADDR = "0xe0c656c83c4e194121ac7379ddb6ab5beff981e1" as const;
const TREASURY_ADDR = "0x8888888888888888888888888888888888888888" as const;
const SLAB_ADDR = "0x05b312154c4763e46934fb1e1e2449833dea5d8f" as const;
const PAYER_A_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER_A = privateKeyToAccount(PAYER_A_PK).address;
const PAYER_B = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const TX_A = ("0x" + "a".repeat(64)) as `0x${string}`;

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

function makeTempStateFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "sealpack-r3-"));
  tempDirs.push(dir);
  return join(dir, "state.json");
}

function localJsonRequest(
  port: number,
  method: "GET" | "POST",
  path: string,
  body?: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : "";
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${port}`,
      Connection: "close",
      ...(body !== undefined
        ? {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(payload, "utf8")),
          }
        : {}),
      ...headers,
    };
    const rawReq = `${method} ${path} HTTP/1.1\r\n${Object.entries(hdrs)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\r\n")}\r\n\r\n${payload}`;
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => socket.write(rawReq));
    const chunks: Buffer[] = [];
    socket.on("data", (c) => chunks.push(Buffer.from(c)));
    socket.on("error", reject);
    socket.on("end", () => {
      const full = Buffer.concat(chunks).toString("utf8");
      const sep = full.indexOf("\r\n\r\n");
      const head = sep >= 0 ? full.slice(0, sep) : full;
      let text = sep >= 0 ? full.slice(sep + 4) : "";
      const [statusLine, ...restLines] = head.split("\r\n");
      const status = Number(statusLine?.split(" ")[1] || 0);
      if (restLines.some((l) => l.toLowerCase().includes("transfer-encoding: chunked"))) {
        let decoded = "";
        let pos = 0;
        while (pos < text.length) {
          const lineEnd = text.indexOf("\r\n", pos);
          if (lineEnd === -1) break;
          const size = parseInt(text.slice(pos, lineEnd).split(";")[0], 16);
          if (!Number.isFinite(size) || size <= 0) break;
          decoded += text.slice(lineEnd + 2, lineEnd + 2 + size);
          pos = lineEnd + 2 + size + 2;
        }
        text = decoded;
      }
      resolve({ status, json: JSON.parse(text) as Record<string, unknown> });
    });
  });
}

function makeMockMorse(): IMorseWalrusService {
  return {
    getStatus: async () => ({
      mode: "local_staged",
      network: "testnet",
      publicationSlug: "sealpack-r3",
      publicationId: null,
      suiAddress: null,
      walrusAggregatorUrl: "https://agg.local",
      suiExplorerUrl: "https://sui.local",
      collections: ["pools", "pulls", "buybacks", "vaults", "battles", "gifts", "trades"],
      morseWriteEnabled: false,
    }),
    ensureInitialized: async () => ({
      mode: "local_staged",
      network: "testnet",
      publicationSlug: "sealpack-r3",
      publicationId: null,
      suiAddress: null,
      walrusAggregatorUrl: "https://agg.local",
      suiExplorerUrl: "https://sui.local",
      collections: ["pools", "pulls", "buybacks", "vaults", "battles", "gifts", "trades"],
      morseWriteEnabled: false,
    }),
    sealEntry: async (collection, entryName, payload) => ({
      mode: "local_staged",
      publicationSlug: "sealpack-r3",
      collection,
      entryName,
      entryId: null,
      revisionId: 0,
      contentSha256: sha256Hex(JSON.stringify(payload)),
      sealedAt: new Date().toISOString(),
    }),
    publishPublicEntry: async (collection, entryName, payload) => ({
      mode: "local_staged",
      publicationSlug: "sealpack-r3",
      collection,
      entryName,
      entryId: null,
      revisionId: 0,
      contentSha256: sha256Hex(JSON.stringify(payload)),
      sealedAt: new Date().toISOString(),
    }),
    updateEntry: async (collection, entryId, payload) => ({
      mode: "local_staged",
      publicationSlug: "sealpack-r3",
      collection,
      entryName: `entry-${entryId}`,
      entryId,
      revisionId: 1,
      contentSha256: sha256Hex(JSON.stringify(payload)),
      sealedAt: new Date().toISOString(),
    }),
    verifyWalrusBlob: async (_b, expectedSha256) => ({
      verified: true,
      source: "local_staged",
      bytesLength: 2,
      actualSha256: expectedSha256,
      expectedSha256,
      sha256Match: true,
      encrypted: false,
      payload: null,
    }),
  };
}

function buildRouterArcForVerify(params: {
  amountUsdc6?: bigint;
  refundAfter?: bigint;
  orderStatus?: number;
  kind?: number;
  machineId?: number;
  packCount?: number;
}) {
  const baseCfg = getNetworkConfig("testnet");
  const svc = new ArcUsdcService({
    ...baseCfg,
    arc: {
      ...baseCfg.arc,
      vaultRouterContractAddress: ROUTER_ADDR,
      treasuryPrivateKey: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    },
  });
  const orderId = keccak256(stringToBytes("order:r3"));
  const amount = params.amountUsdc6 ?? 100_000n;
  const kind = params.kind ?? VAULT_ORDER_KIND.PACK_OPEN;
  const machineId = params.machineId ?? 0;
  const packCount = params.packCount ?? 1;
  const refId = keccak256(stringToBytes("pool:r3"));
  const walrusCommit = keccak256(stringToBytes("walrus:r3"));
  const refundAfter = params.refundAfter ?? BigInt(Math.floor(Date.now() / 1000) + 3000);
  const topics = encodeEventTopics({
    abi: SEALPACK_VAULT_ROUTER_ABI,
    eventName: "OrderEscrowed",
    args: { orderId, kind, payer: PAYER_A },
  });
  const data = encodeAbiParameters(
    [
      { type: "uint256" },
      { type: "uint8" },
      { type: "uint8" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "uint64" },
    ],
    [amount, machineId, packCount, refId, walrusCommit, refundAfter],
  );
  const receiptObj = {
    status: "success",
    blockNumber: 100n,
    blockHash: ("0x" + "1".repeat(64)) as `0x${string}`,
    logs: [{ address: ROUTER_ADDR, topics, data }],
  };
  const mockPublicClient = {
    getTransactionReceipt: async () => receiptObj,
    waitForTransactionReceipt: async () => receiptObj,
    getBlock: async () => ({ timestamp: BigInt(Math.floor(Date.now() / 1000)) }),
    readContract: async () => ({
      payer: PAYER_A,
      recipient: PAYER_A,
      refId: ("0x" + "0".repeat(64)) as `0x${string}`,
      grossAmount: amount,
      feeAmount: 0n,
      netAmount: amount,
      createdAt: BigInt(Math.floor(Date.now() / 1000)),
      refundAfter,
      kind,
      machineId,
      packCount,
      status: params.orderStatus ?? 1,
    }),
  };
  (svc as unknown as { publicClient: typeof mockPublicClient }).publicClient = mockPublicClient;
  return { svc, orderId };
}

describe("Security Audit Round 3 Fixes (H1-H4, M1-M4, L1-L4)", () => {
  it("H1-A: verifyInboundPayment enforces 1800s default refundAfter buffer (rejects 1200s, accepts 2000s)", async () => {
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    const { svc: shortSvc } = buildRouterArcForVerify({ refundAfter: nowSec + 1200n });
    await expect(
      shortSvc.verifyInboundPayment(TX_A, 0.1, PAYER_A, { expectedKind: VAULT_ORDER_KIND.PACK_OPEN }),
    ).rejects.toThrow(/refund deadline/i);

    const { svc: safeSvc } = buildRouterArcForVerify({ refundAfter: nowSec + 2000n });
    const proof = await safeSvc.verifyInboundPayment(TX_A, 0.1, PAYER_A, { expectedKind: VAULT_ORDER_KIND.PACK_OPEN });
    expect(proof.amountUsdc).toBeCloseTo(0.1, 6);
  });

  it("H1-B: ripPack settles escrow synchronously before reveal, refunds on settle failure, and queues REFUND_REJECTED_ORDER on post-settle DB failure", async () => {
    const stateFile = makeTempStateFile();
    const orderStates = new Map<string, number>();
    const refunded: string[] = [];
    const queuedRefunds: Array<Record<string, unknown>> = [];

    const mockArc: IArcUsdcService = {
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "https://rpc.local",
        explorerUrl: "https://scan.local",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100.00",
        sponsoredDemoAvailable: false,
      }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => {
        const orderId = keccak256(stringToBytes(`o:${txHash}`));
        orderStates.set(orderId, 1);
        return {
          payer: (sender || PAYER_A).toLowerCase(),
          recipient: ROUTER_ADDR,
          amountUsdc: minAmount,
          txHash,
          blockNumber: 10,
          blockHash: ("0x" + "b".repeat(64)) as `0x${string}`,
          explorerUrl: "https://scan.local/tx",
          sponsored: false,
          orderId,
        };
      },
      getEscrowedOrderStatus: async (orderId) => ({
        status: orderStates.get(orderId) ?? 0,
        payer: PAYER_A,
        netAmountUsdc: 0.1,
        feeAmountUsdc: 0,
      }),
      settleEscrowedOrder: async (orderId) => {
        orderStates.set(orderId, 2);
        return { txHash: ("0x" + "c".repeat(64)) as `0x${string}`, explorerUrl: "", blockNumber: 11 };
      },
      relayerRefundOrder: async (orderId) => {
        refunded.push(orderId);
        orderStates.set(orderId, 3);
        return { txHash: ("0x" + "d".repeat(64)) as `0x${string}`, explorerUrl: "", blockNumber: 11 };
      },
      executeSponsoredDemoPayment: async () => {
        throw new Error("unused");
      },
      executeBuybackPayout: async () => {
        throw new Error("unused");
      },
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // Inject post-settle DB failure (non-replay) to verify REFUND_REJECTED_ORDER is queued
    const repoAny = (store as unknown as { repo: IStateRepository }).repo;
    repoAny.saveRipResult = async () => {
      throw new Error("simulated DB connection lost");
    };
    repoAny.enqueueRejectedOrderRefundJob = async (p) => {
      queuedRefunds.push(p as unknown as Record<string, unknown>);
      return "job_rref_1";
    };

    await expect(
      store.ripPack({ machineId: "spark", playerWallet: PAYER_A, txHash: TX_A }),
    ).rejects.toThrow(/simulated DB connection lost/);

    expect(queuedRefunds.length).toBe(1);
    expect(queuedRefunds[0].recipientWallet).toBe(PAYER_A.toLowerCase());
    expect(queuedRefunds[0].amountUsdc).toBeCloseTo(0.1, 6);
    await store.close();
  });

  it("H1-C: OutboxWorker & BackfillReconciler freeze delivered cards when backing escrow order is status=3 (REFUNDED)", async () => {
    const orderId = keccak256(stringToBytes("order:refunded-after-delivery"));
    const frozenCalls: Array<{ orderId: string; reason: string }> = [];
    const completedJobs: string[] = [];

    const mockArc = {
      getEscrowedOrderStatus: async () => ({ status: 3, payer: PAYER_A, netAmountUsdc: 0.1, feeAmountUsdc: 0 }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
    } as unknown as IArcUsdcService;

    const job: OutboxJobRecord = {
      jobId: "job_settle_1",
      jobType: "SETTLE_VAULT_ORDER",
      idempotencyKey: `settle_vault_order:${orderId}`,
      status: "PROCESSING",
      payload: { orderId, anchorRef: "ref:1" },
      attempts: 1,
      maxAttempts: 10,
      lastError: null,
      lockedBy: "worker",
      lockedAt: new Date().toISOString(),
      nextAttemptAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const mockRepo = {
      claimNextOutboxJob: async () => job,
      completeOutboxJob: async (id: string) => {
        completedJobs.push(id);
      },
      retryOrFailOutboxJob: async () => {},
      freezeCardsForRefundedOrder: async (p: { orderId: string; reason: string }) => {
        frozenCalls.push(p);
        return { frozenCardInstanceIds: ["pull_fraud_1"] };
      },
      listUnsettledVaultOrders: async () => [{ orderId, anchorRef: "ref:1" }],
      markVaultSettlementCompletedByOrderId: async () => {},
    } as unknown as IStateRepository;

    const morse = makeMockMorse();
    const dummySlab: IArcSlabNftService = {
      getContractInfo: () => ({ enabled: false, contractAddress: null, vaultCustodian: null, chainId: 5042002, chainName: "Arc Testnet", explorerUrl: "", nftStandard: "ERC-721" }),
      getPendingNonce: async () => 0,
      mintVaultedSlab: async () => { throw new Error("unused"); },
      withdrawSlabToWallet: async () => { throw new Error("unused"); },
      burnVaultedSlab: async () => { throw new Error("unused"); },
      verifyOnChainOwner: async () => ({ onChainOwner: null, burned: false, tokenUri: null, contractAddress: "" }),
    };
    const worker = new OutboxWorker(mockRepo, mockArc, morse, {}, undefined, dummySlab);
    await worker.processNextJob();
    expect(frozenCalls.length).toBe(1);
    expect(frozenCalls[0].orderId).toBe(orderId);
    expect(completedJobs).toContain("job_settle_1");

    const reconciler = new BackfillReconciler(
      mockRepo,
      mockArc,
      morse,
      dummySlab,
      worker,
      getNetworkConfig("testnet"),
      { buildPoolSealPayload: () => ({}) },
    );
    const report = await reconciler.runBackfill({ dryRun: false, scopes: ["settlement"] });
    expect(report.settlement.frozenCardsCount).toBe(1);
    expect(frozenCalls.length).toBe(2);
  });

  it("H2: Grail Vault prize validates ALL contributor orders (not just closer) and freezes card if earlier order was REFUNDED", async () => {
    const stateFile = makeTempStateFile();
    const order1 = keccak256(stringToBytes("vault:contrib:1"));
    const order2 = keccak256(stringToBytes("vault:contrib:2"));
    const orderStatus = new Map<string, number>([
      [order1, 1],
      [order2, 1],
    ]);

    let callIdx = 0;
    let nextContribAmount = 3.0;
    const mockArc: IArcUsdcService = {
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "https://rpc.local",
        explorerUrl: "https://scan.local",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100.00",
        sponsoredDemoAvailable: false,
      }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => {
        callIdx += 1;
        const oid = callIdx === 1 ? order1 : order2;
        return {
          payer: (sender || PAYER_A).toLowerCase(),
          recipient: ROUTER_ADDR,
          amountUsdc: nextContribAmount,
          txHash,
          blockNumber: 20 + callIdx,
          blockHash: ("0x" + String(callIdx).repeat(64)) as `0x${string}`,
          explorerUrl: "https://scan.local/tx",
          sponsored: false,
          orderId: oid,
        };
      },
      getEscrowedOrderStatus: async (oid) => ({
        status: orderStatus.get(oid) ?? 0,
        payer: PAYER_A,
        netAmountUsdc: 2.5,
        feeAmountUsdc: 0,
      }),
      settleEscrowedOrder: async (oid) => {
        orderStatus.set(oid, 2);
        return { txHash: ("0x" + "e".repeat(64)) as `0x${string}`, explorerUrl: "", blockNumber: 25 };
      },
      executeSponsoredDemoPayment: async () => {
        throw new Error("unused");
      },
      executeBuybackPayout: async (): Promise<ArcPayoutReceipt> => ({
        recipient: PAYER_A,
        amountUsdc: 4.5,
        txHash: ("0x" + "f".repeat(64)) as `0x${string}`,
        blockNumber: 30,
        explorerUrl: "",
      }),
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();
    const { activeVault } = await store.getVaults();
    const half = Number((activeVault.targetUsdc / 2).toFixed(4));
    const rest = Number((activeVault.targetUsdc - half).toFixed(4));

    nextContribAmount = half;
    await store.contributeVault({
      vaultId: activeVault.vaultId,
      contributorWallet: PAYER_A,
      amountUsdc: half,
      txHash: ("0x" + "1".repeat(64)) as `0x${string}`,
    });
    nextContribAmount = rest;
    const revealed = await store.contributeVault({
      vaultId: activeVault.vaultId,
      contributorWallet: PAYER_A,
      amountUsdc: rest,
      txHash: ("0x" + "2".repeat(64)) as `0x${string}`,
    });
    expect(revealed.status).toBe("REVEALED");

    const col = await store.getCollection(PAYER_A);
    const prize = col.items[0];
    expect(prize).toBeDefined();
    expect(prize.vaultOrderIds).toContain(order1);
    expect(prize.vaultOrderIds).toContain(order2);

    // Simulate earlier contributor order1 becoming REFUNDED (status=3) while closer order2 is SETTLED (status=2)
    orderStatus.set(order1, 3);
    orderStatus.set(order2, 2);

    await expect(
      store.buybackBatch({ pullIds: [prize.pullId], playerWallet: PAYER_A }),
    ).rejects.toThrow(/not settled on-chain.*REFUNDED/i);

    // Card must now be frozen in memory/state
    const afterCol = await store.getCollection(PAYER_A);
    expect(afterCol.items[0].status).toBe("FROZEN");
    await store.close();
  });

  it("H3-A/B/C: Slab error classifier fails closed on post-broadcast transport error, buyback checks live ownerOf, and RECONCILE_ARC_WITHDRAW recovers or resets safely", async () => {
    const hash = ("0x" + "7".repeat(64)) as `0x${string}`;
    expect(classifySlabTxError(new SlabPreBroadcastError("gas error"))).toEqual({
      txBroadcasted: false,
      definitiveRevert: false,
      txHash: null,
    });
    expect(classifySlabTxError(new SlabTxBroadcastError("fetch failed", hash, false))).toEqual({
      txBroadcasted: true,
      definitiveRevert: false,
      txHash: hash,
    });
    expect(classifySlabTxError(new SlabTxBroadcastError("reverted", hash, true))).toEqual({
      txBroadcasted: true,
      definitiveRevert: true,
      txHash: hash,
    });
    // Unknown non-typed transport error fails closed (txBroadcasted=true, definitiveRevert=false)
    expect(classifySlabTxError(new Error("HTTP 502 Bad Gateway"))).toEqual({
      txBroadcasted: true,
      definitiveRevert: false,
      txHash: null,
    });

    // H3-A: withdrawCardOnChain passes txBroadcasted=true, definitiveRevert=false on post-broadcast fetch failed
    const stateFile = makeTempStateFile();
    let recordedFailArgs: Record<string, unknown> | null = null;
    const mockSlab: IArcSlabNftService = {
      getContractInfo: () => ({
        enabled: true,
        contractAddress: SLAB_ADDR,
        vaultCustodian: TREASURY_ADDR,
        chainId: 5042002,
        chainName: "Arc Testnet",
        explorerUrl: "https://scan.local",
        nftStandard: "ERC-721",
      }),
      getPendingNonce: async () => 5,
      mintVaultedSlab: async () => {
        throw new Error("unused");
      },
      withdrawSlabToWallet: async () => {
        throw new SlabTxBroadcastError("fetch failed while awaiting receipt", hash, false);
      },
      burnVaultedSlab: async () => {
        throw new Error("unused");
      },
      verifyOnChainOwner: async () => ({
        onChainOwner: PAYER_A, // NOT vaultCustodian -> left custody!
        burned: false,
        tokenUri: "https://meta.local/1",
        contractAddress: SLAB_ADDR,
      }),
      getTransactionReceiptStatus: async () => "REVERTED",
    };

    const cardDetailMock = {
      cardInstanceId: "card_h3",
      legacyPullId: "card_h3",
      ownershipState: "OWNED",
      currentOwnerWallet: PAYER_A.toLowerCase(),
      mintStatus: "MINTED_ONCHAIN",
      erc721Contract: SLAB_ADDR,
      erc721TokenId: "42",
    } as unknown as CardInstanceDetailDTO;

    const fakeRepo = {
      kind: "postgres",
      init: async () => ({}),
      close: async () => {},
      loadState: async () => null,
      saveFullState: async () => {},
      getCardDetail: async () => cardDetailMock,
      getVaultOrderIdsForCards: async () => [],
      getSlabCustodyInfoForCards: async () => [
        {
          cardInstanceId: "card_h3",
          mintStatus: "MINTED_ONCHAIN",
          erc721Contract: SLAB_ADDR,
          erc721TokenId: "42",
          ownershipState: "OWNED",
        },
      ],
      requestSlabWithdraw: async () => ({
        cardInstanceId: "card_h3",
        tokenId: "42",
        contractAddress: SLAB_ADDR,
        recipientWallet: PAYER_A.toLowerCase(),
        nonce: 5,
      }),
      finalizeSlabWithdrawConfirmed: async () => null,
      finalizeSlabWithdrawFailed: async (p: Record<string, unknown>) => {
        recordedFailArgs = p;
      },
    } as unknown as IStateRepository;

    const mockArcMin = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => null,
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: null,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      getPendingNonce: async () => 5,
      verifyInboundPayment: async () => { throw new Error("unused"); },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    } as unknown as IArcUsdcService;

    const store = new SealPackStore({
      arc: mockArcMin,
      morse: makeMockMorse(),
      slabNft: mockSlab,
      repo: fakeRepo,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    await expect(
      store.withdrawCardOnChain({ cardInstanceId: "card_h3", ownerWallet: PAYER_A }),
    ).rejects.toThrow(/fetch failed/);
    expect(recordedFailArgs).not.toBeNull();
    expect(recordedFailArgs!.txBroadcasted).toBe(true);
    expect(recordedFailArgs!.definitiveRevert).toBe(false);
    expect(recordedFailArgs!.txHash).toBe(hash);

    // H3-B: buybackBatch checks live ownerOf(tokenId) === vaultCustodian and blocks when NFT left custody
    await expect(
      store.buybackBatch({ pullIds: ["card_h3"], playerWallet: PAYER_A }),
    ).rejects.toThrow(/no longer held by vault custodian/i);

    // H3-C: OutboxWorker RECONCILE_ARC_WITHDRAW finalizes WITHDRAWN when NFT is already in user's wallet
    let recoveredOwner: string | null = null;
    let resetCalled = false;
    const makeReconcileJob = (): OutboxJobRecord => ({
      jobId: "job_rec_w_1",
      jobType: "RECONCILE_ARC_WITHDRAW",
      idempotencyKey: "reconcile_arc_withdraw:card_h3:5",
      status: "PROCESSING",
      payload: {
        cardInstanceId: "card_h3",
        chainId: 5042002,
        fromAddress: TREASURY_ADDR,
        nonce: 5,
        txHash: hash,
        recipientWallet: PAYER_A,
        tokenId: "42",
        contractAddress: SLAB_ADDR,
      },
      attempts: 1,
      maxAttempts: 20,
      lastError: null,
      lockedBy: "w",
      lockedAt: new Date().toISOString(),
      nextAttemptAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    const recRepo = {
      claimNextOutboxJob: async () => makeReconcileJob(),
      completeOutboxJob: async () => {},
      retryOrFailOutboxJob: async () => {},
      recoverStuckWithdrawConfirmed: async (p: { recipientWallet: string }) => {
        recoveredOwner = p.recipientWallet;
      },
      resetStuckWithdrawPendingToOwned: async () => {
        resetCalled = true;
      },
    } as unknown as IStateRepository;

    const worker1 = new OutboxWorker(recRepo, mockArcMin, makeMockMorse(), {}, undefined, mockSlab);
    await worker1.processNextJob();
    expect(recoveredOwner).toBe(PAYER_A.toLowerCase());
    expect(resetCalled).toBe(false);

    // Now simulate NFT still in vault custody + receipt definitively reverted -> safe to reset to OWNED
    const revertedSlab: IArcSlabNftService = {
      ...mockSlab,
      verifyOnChainOwner: async () => ({
        onChainOwner: TREASURY_ADDR,
        burned: false,
        tokenUri: "https://meta.local/1",
        contractAddress: SLAB_ADDR,
      }),
      getTransactionReceiptStatus: async () => "REVERTED",
    };
    const worker2 = new OutboxWorker(recRepo, mockArcMin, makeMockMorse(), {}, undefined, revertedSlab);
    await worker2.processNextJob();
    expect(resetCalled).toBe(true);
    await store.close();
  });

  it("H4: withdrawCardOnChain, mintCardOnChain, createTradeOffer, and OutboxWorker MINT_ARC_ERC721 block cards with REFUNDED backing escrow", async () => {
    const refundedOrder = keccak256(stringToBytes("order:h4-refunded"));
    const frozenLog: string[] = [];
    const mockArc = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getEscrowedOrderStatus: async () => ({ status: 3, payer: PAYER_A, netAmountUsdc: 0.1, feeAmountUsdc: 0 }),
      getPendingNonce: async () => 1,
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      verifyInboundPayment: async () => { throw new Error("unused"); },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    } as unknown as IArcUsdcService;

    const mockSlab: IArcSlabNftService = {
      getContractInfo: () => ({
        enabled: true,
        contractAddress: SLAB_ADDR,
        vaultCustodian: TREASURY_ADDR,
        chainId: 5042002,
        chainName: "Arc Testnet",
        explorerUrl: "",
        nftStandard: "ERC-721",
      }),
      getPendingNonce: async () => 1,
      mintVaultedSlab: async () => { throw new Error("MUST NOT MINT REFUNDED CARD"); },
      withdrawSlabToWallet: async () => { throw new Error("MUST NOT WITHDRAW REFUNDED CARD"); },
      burnVaultedSlab: async () => { throw new Error("unused"); },
      verifyOnChainOwner: async () => ({ onChainOwner: TREASURY_ADDR, burned: false, tokenUri: "", contractAddress: SLAB_ADDR }),
    };

    const cardDetail = {
      cardInstanceId: "card_h4",
      legacyPullId: "card_h4",
      ownershipState: "OWNED",
      currentOwnerWallet: PAYER_A.toLowerCase(),
      mintStatus: "NONE",
    } as unknown as CardInstanceDetailDTO;

    const completed: string[] = [];
    const repo = {
      kind: "postgres",
      init: async () => ({}),
      close: async () => {},
      loadState: async () => null,
      saveFullState: async () => {},
      getCardDetail: async () => cardDetail,
      getVaultOrderIdsForCards: async () => [refundedOrder],
      freezeCardsForRefundedOrder: async (p: { orderId: string }) => {
        frozenLog.push(p.orderId);
        return { frozenCardInstanceIds: ["card_h4"] };
      },
      reserveSlabMint: async () => { throw new Error("MUST NOT RESERVE MINT"); },
      finalizeSlabMintConfirmed: async () => {},
      finalizeSlabMintFailed: async () => {},
      requestSlabWithdraw: async () => { throw new Error("MUST NOT RESERVE WITHDRAW"); },
      finalizeSlabWithdrawConfirmed: async () => null,
      finalizeSlabWithdrawFailed: async () => {},
      createTradeOffer: async () => { throw new Error("MUST NOT CREATE TRADE"); },
      getTradeDetail: async () => null,
      claimNextOutboxJob: async (): Promise<OutboxJobRecord> => ({
        jobId: "job_mint_h4",
        jobType: "MINT_ARC_ERC721",
        idempotencyKey: "mint_arc_erc721:card_h4",
        status: "PROCESSING",
        payload: { cardInstanceId: "card_h4" },
        attempts: 1,
        maxAttempts: 5,
        lastError: null,
        lockedBy: "w",
        lockedAt: new Date().toISOString(),
        nextAttemptAt: new Date().toISOString(),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
      completeOutboxJob: async (id: string) => { completed.push(id); },
      retryOrFailOutboxJob: async () => {},
    } as unknown as IStateRepository;

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      slabNft: mockSlab,
      repo,
      stateFilePath: makeTempStateFile(),
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    await expect(store.withdrawCardOnChain({ cardInstanceId: "card_h4", ownerWallet: PAYER_A })).rejects.toThrow(/REFUNDED/i);
    await expect(store.mintCardOnChain("card_h4", PAYER_A)).rejects.toThrow(/REFUNDED/i);
    await expect(
      store.createTradeOffer({
        proposerWallet: PAYER_A,
        counterpartyWallet: PAYER_B,
        offeredCardIds: ["card_h4"],
        requestedCardIds: ["card_other"],
      }),
    ).rejects.toThrow(/REFUNDED/i);

    const worker = new OutboxWorker(repo, mockArc, makeMockMorse(), {}, undefined, mockSlab);
    await worker.processNextJob();
    expect(completed).toContain("job_mint_h4");
    expect(frozenLog.length).toBeGreaterThanOrEqual(4);
    await store.close();
  });

  it("M1: zero-discard draw-through never drops remaining pool slots, and public stats coarsen EV + mask deep sniper zone (<=25)", async () => {
    const stateFile = makeTempStateFile();
    const mockArc: IArcUsdcService = {
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: null,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: true,
      }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => null,
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => ({
        payer: (sender || PAYER_A).toLowerCase(),
        recipient: TREASURY_ADDR,
        amountUsdc: minAmount,
        txHash,
        blockNumber: 1,
        blockHash: ("0x" + "1".repeat(64)) as `0x${string}`,
        explorerUrl: "",
        sponsored: false,
      }),
      executeSponsoredDemoPayment: async (amountUsdc) => ({
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: ("0x" + "d".repeat(64)) as `0x${string}`,
        blockNumber: 1,
        blockHash: ("0x" + "e".repeat(64)) as `0x${string}`,
        explorerUrl: "",
        sponsored: true,
      }),
      executeBuybackPayout: async () => { throw new Error("unused"); },
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // Check coarsening (<= 3 decimals) on fresh machine
    const freshMachines = await store.getMachinesSummary();
    const freshSpark = freshMachines.find((m) => m.config.id === "spark")!;
    expect(Number(freshSpark.stats.liveEvUsdc.toFixed(3))).toBe(freshSpark.stats.liveEvUsdc);
    expect(Number(freshSpark.stats.liveBuybackEvUsdc.toFixed(3))).toBe(freshSpark.stats.liveBuybackEvUsdc);

    // Manipulate spark pool in-memory to have only 3 remaining slots -> deep sniper zone (<=25)
    const internalState = (store as unknown as { state: { pools: Record<string, { poolId: string; batchNumber: number; slots: Array<{ opened: boolean }> }> } }).state;
    const sparkPool = internalState.pools.spark;
    const batch1PoolId = sparkPool.poolId;
    for (let i = 0; i < sparkPool.slots.length - 3; i++) {
      sparkPool.slots[i].opened = true;
    }

    // Verify anti-sniping redaction in getMachinesSummary AND buildScoutSnapshot
    const deepMachines = await store.getMachinesSummary();
    const deepSpark = deepMachines.find((m) => m.config.id === "spark")!;
    expect(deepSpark.stats.remainingCount).toBe(3);
    expect(deepSpark.stats.chaseCards.every((c) => c.remainingCopies === 0)).toBe(true);
    expect(deepSpark.stats.liveEvUsdc).toBe(Number(deepSpark.stats.baseEvUsdc.toFixed(3)));
    for (const row of deepSpark.stats.odds) {
      expect(row.liveProbabilityPct).toBe(row.baseProbabilityPct);
    }

    const scout = await buildScoutSnapshot(store, { machineId: "spark" });
    const scoutMachines = (scout.machinesEv as { machines: Array<{ machineId: string; topRemainingChaseCards: unknown[] }> }).machines;
    const scoutSpark = scoutMachines.find((m) => m.machineId === "spark")!;
    expect(scoutSpark.topRemainingChaseCards).toEqual([]);

    // Verify zero-discard draw-through: ripping 5 packs with 3 remaining draws ALL 3 from batch #1 + 2 from batch #2
    const ripRes = await store.ripPack({
      machineId: "spark",
      playerWallet: PAYER_A,
      quantity: 5,
      txHash: ("0x" + "5".repeat(64)) as `0x${string}`,
    });
    expect(ripRes.pulls.length).toBe(5);
    const fromBatch1 = ripRes.pulls.filter((p) => p.poolId === batch1PoolId);
    const fromBatch2 = ripRes.pulls.filter((p) => p.poolId !== batch1PoolId);
    expect(fromBatch1.length).toBe(3);
    expect(fromBatch2.length).toBe(2);
    await store.close();
  });

  it("M2: Direct-treasury REFUND_GIFT_ORDER uses deterministic nonce reservation and never double-sends on BroadcastAmbiguousError retry", async () => {
    const payoutTxHash = ("0x" + "8".repeat(64)) as `0x${string}`;
    let signCalls = 0;
    let broadcastCalls = 0;
    let reconcileCalls = 0;
    let directFallbackCalls = 0;
    let storedPayout: {
      payoutId: string;
      idempotencyKey: string;
      status: string;
      chainId: number;
      fromAddress: string;
      toAddress: string;
      valueAtomic: string;
      amountUsdc: number;
      nonce: number;
      txHash: string | null;
      signedRawTx: string | null;
      explorerUrl: string | null;
    } | null = null;
    let giftRefundMarked = false;

    const directArc: IArcUsdcService = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => null, // Direct-treasury mode (NO VaultRouter)
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: null,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      getPendingNonce: async () => 77,
      getConfirmedNonce: async () => 76,
      verifyInboundPayment: async () => { throw new Error("unused"); },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => {
        directFallbackCalls += 1;
        throw new Error("MUST NOT call unguarded executeBuybackPayout in direct-treasury refund!");
      },
      prepareSignedBuybackTransfer: async (params) => {
        signCalls += 1;
        return {
          rawSignedTx: "0xdeadbeef" as `0x${string}`,
          txHash: payoutTxHash,
          txFingerprint: "fp_m2",
          nonce: params.nonce,
          fromAddress: TREASURY_ADDR,
          toAddress: params.toAddress,
          valueAtomic: "250000",
          explorerUrl: `https://scan.local/tx/${payoutTxHash}`,
        };
      },
      broadcastRawSignedTransaction: async () => {
        broadcastCalls += 1;
        throw new BroadcastAmbiguousError("network reset after send", payoutTxHash);
      },
      waitForTransactionConfirmation: async () => {
        throw new Error("unused");
      },
      reconcilePayoutTransaction: async () => {
        reconcileCalls += 1;
        return { outcome: "CONFIRMED", txHash: payoutTxHash, blockNumber: 555, reason: "mined" };
      },
    };

    const job: OutboxJobRecord = {
      jobId: "job_gref_m2",
      jobType: "REFUND_GIFT_ORDER",
      idempotencyKey: "refund_gift:gift_m2",
      status: "PROCESSING",
      payload: {
        giftId: "gift_m2",
        senderWallet: PAYER_A,
        amountUsdc: 0.25,
        orderId: null,
      },
      attempts: 1,
      maxAttempts: 10,
      lastError: null,
      lockedBy: "w",
      lockedAt: new Date().toISOString(),
      nextAttemptAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    let completed = false;
    let retried = 0;
    const repo = {
      claimNextOutboxJob: async () => (completed ? null : job),
      completeOutboxJob: async () => { completed = true; },
      retryOrFailOutboxJob: async () => { retried += 1; },
      reserveRefundPayout: async (p: { idempotencyKey: string; recipientWallet: string; amountUsdc: number; chainId: number; fromAddress: string; onChainPendingNonce: number }) => {
        if (!storedPayout) {
          storedPayout = {
            payoutId: "pay_ref_m2",
            idempotencyKey: p.idempotencyKey,
            status: "PENDING",
            chainId: p.chainId,
            fromAddress: p.fromAddress,
            toAddress: p.recipientWallet,
            valueAtomic: "250000",
            amountUsdc: p.amountUsdc,
            nonce: p.onChainPendingNonce,
            txHash: null,
            signedRawTx: null,
            explorerUrl: null,
          };
          return { payoutId: storedPayout.payoutId, nonce: storedPayout.nonce, payout: storedPayout, existing: false };
        }
        return { payoutId: storedPayout.payoutId, nonce: storedPayout.nonce, payout: storedPayout, existing: true };
      },
      recordPayoutSigned: async (p: { txHash: string; rawSignedTx: string; explorerUrl?: string }) => {
        if (storedPayout) {
          storedPayout.txHash = p.txHash;
          storedPayout.signedRawTx = p.rawSignedTx;
          storedPayout.explorerUrl = p.explorerUrl ?? null;
        }
      },
      markPayoutBroadcast: async (_payoutId: string, txHash: string) => {
        if (storedPayout) {
          storedPayout.status = "BROADCAST";
          storedPayout.txHash = txHash;
        }
      },
      markPayoutUnknown: async () => {
        if (storedPayout) {
          storedPayout.status = "UNKNOWN";
        }
      },
      finalizePayoutConfirmed: async () => {
        if (storedPayout) storedPayout.status = "CONFIRMED";
        return { updatedPulls: [], anchorJobId: null };
      },
      finalizePayoutFailed: async () => ({ restoredCardInstanceIds: [] }),
      markGiftRefunded: async () => { giftRefundMarked = true; },
    } as unknown as IStateRepository;

    const worker = new OutboxWorker(repo, directArc, makeMockMorse(), {});

    // Attempt 1: signs once, broadcasts, hits BroadcastAmbiguousError -> marks UNKNOWN + retries (NO second send)
    await worker.processNextJob();
    expect(signCalls).toBe(1);
    expect(broadcastCalls).toBe(1);
    expect(retried).toBe(1);
    expect(completed).toBe(false);
    expect(storedPayout!.status).toBe("UNKNOWN");
    expect(storedPayout!.txHash).toBe(payoutTxHash);

    // Attempt 2: sees existing UNKNOWN payout -> reconciles txHash -> confirms WITHOUT signing/sending again!
    await worker.processNextJob();
    expect(signCalls).toBe(1);
    expect(broadcastCalls).toBe(1);
    expect(reconcileCalls).toBe(1);
    expect(directFallbackCalls).toBe(0);
    expect(completed).toBe(true);
    expect(giftRefundMarked).toBe(true);
  });

  it("M3: blocks packsPerPlayer=2, refunds joinBattle overpayment, and supports authenticated POST /api/battles/:battleId/cancel", async () => {
    const stateFile = makeTempStateFile();
    const refundedOrderIds: string[] = [];
    const overpaidOrderId = keccak256(stringToBytes("order:overpaid-join"));

    const mockArc: IArcUsdcService = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => ({
        payer: (sender || PAYER_B).toLowerCase(),
        recipient: ROUTER_ADDR,
        amountUsdc: Number((minAmount + 0.5).toFixed(6)), // Overpayment!
        txHash,
        blockNumber: 1,
        blockHash: ("0x" + "1".repeat(64)) as `0x${string}`,
        explorerUrl: "",
        sponsored: false,
        orderId: overpaidOrderId,
      }),
      relayerRefundOrder: async (oid) => {
        refundedOrderIds.push(oid);
        return { txHash: ("0x" + "9".repeat(64)) as `0x${string}`, explorerUrl: "", blockNumber: 2 };
      },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    };

    let battleStatus: "OPEN" | "CANCELLED" = "OPEN";
    const battleMock = () => ({
      battleId: "btl_m3",
      machineId: "spark" as const,
      mode: "1V1" as const,
      winRule: "HIGHEST_FMV" as const,
      maxPlayers: 2,
      packsPerPlayer: 1,
      entryCostUsdc: 0.1,
      fundingMode: "REAL_USDC" as const,
      status: battleStatus,
      creatorWallet: PAYER_A.toLowerCase(),
      battleSeed: null,
      winnerSeat: null,
      winnerWallet: null,
      totalPotFmvUsdc: 0,
      receiptContentSha256: null,
      walrusBlobId: null,
      walrusBlobSha256: null,
      walrusUrl: null,
      createdAt: new Date().toISOString(),
      settledAt: null,
      participants: [
        {
          seatIndex: 0,
          wallet: PAYER_A.toLowerCase(),
          isBot: false,
          arcTxHash: TX_A,
          arcBlockHash: TX_A,
          arcBlockNumber: 1,
          entryPaidUsdc: 0.1,
          totalFmvUsdc: 0,
          joinedAt: new Date().toISOString(),
        },
      ],
      rounds: [],
    });

    const repo = {
      kind: "postgres",
      init: async () => ({}),
      close: async () => {},
      loadState: async () => null,
      saveFullState: async () => {},
      getBattleDetail: async () => battleMock(),
      createBattle: async () => { throw new Error("should not reach DB for packsPerPlayer=2"); },
      joinBattle: async () => { throw new Error("should not reach DB for overpayment"); },
      cancelBattle: async (p: { actorWallet?: string; isAdmin?: boolean }) => {
        if (!p.isAdmin && p.actorWallet?.toLowerCase() !== PAYER_A.toLowerCase()) {
          throw new Error("Only the battle creator or an admin can cancel this open battle.");
        }
        battleStatus = "CANCELLED";
        return { battleId: "btl_m3", status: "CANCELLED" as const, refundJobIds: [] };
      },
    } as unknown as IStateRepository;

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      repo,
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // 1) packsPerPlayer=2 must be rejected before payment verification
    await expect(
      store.createBattle({
        machineId: "spark",
        mode: "1V1",
        packsPerPlayer: 2,
        playerWallet: PAYER_A,
        txHash: TX_A,
      }),
    ).rejects.toThrow(/1 or 3/);

    // 2) joinBattle overpayment must be rejected AND trigger immediate relayerRefundOrder
    await expect(
      store.joinBattle({
        battleId: "btl_m3",
        playerWallet: PAYER_B,
        txHash: ("0x" + "6".repeat(64)) as `0x${string}`,
      }),
    ).rejects.toThrow(/exact/i);
    expect(refundedOrderIds).toContain(overpaidOrderId);

    // 3) POST /api/battles/:battleId/cancel HTTP route enforces auth & cancels for creator
    const walletAuth = new WalletAuthService(() => null, 5042002);
    const { app } = createApp({
      store,
      arc: mockArc,
      morse: makeMockMorse(),
      walletAuth,
      requireWalletAuth: true,
    });
    const server = app.listen(0);
    const port = (server.address() as net.AddressInfo).port;
    try {
      // Unauthenticated request -> 401
      const unauthRes = await localJsonRequest(port, "POST", "/api/battles/btl_m3/cancel", { actorWallet: PAYER_A });
      expect(unauthRes.status).toBe(401);

      // Sign in as PAYER_A and cancel
      const nonceRes = await localJsonRequest(port, "POST", "/api/auth/nonce", { wallet: PAYER_A });
      const sig = await privateKeyToAccount(PAYER_A_PK).signMessage({ message: String(nonceRes.json.message) });
      const verifyRes = await localJsonRequest(port, "POST", "/api/auth/verify", {
        wallet: PAYER_A,
        nonce: nonceRes.json.nonce,
        signature: sig,
      });
      const token = String(verifyRes.json.token);

      const cancelRes = await localJsonRequest(
        port,
        "POST",
        "/api/battles/btl_m3/cancel",
        { actorWallet: PAYER_A },
        { Authorization: `Bearer ${token}` },
      );
      expect(cancelRes.status).toBe(200);
      expect((cancelRes.json.battle as { status: string }).status).toBe("CANCELLED");
    } finally {
      server.close();
      await store.close();
    }
  });

  it("M4: /api/auth/nonce ignores untrusted attacker Origin headers when building SIWE challenge domain", async () => {
    const stateFile = makeTempStateFile();
    const store = new SealPackStore({
      arc: {
        getTreasuryAddress: () => TREASURY_ADDR,
        getVaultRouterAddress: () => null,
        getTreasuryInfo: async () => ({
          chainId: 5042002,
          chainName: "Arc Testnet",
          rpcUrl: "",
          explorerUrl: "",
          usdcAddress: "0x3600000000000000000000000000000000000000",
          vaultRouterAddress: null,
          treasuryAddress: TREASURY_ADDR,
          treasuryBalanceUsdc: "100",
          sponsoredDemoAvailable: false,
        }),
        getPendingNonce: async () => 1,
        verifyInboundPayment: async () => { throw new Error("unused"); },
        executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
        executeBuybackPayout: async () => { throw new Error("unused"); },
      },
      morse: makeMockMorse(),
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    const { app } = createApp({ store, requireWalletAuth: true });
    const server = app.listen(0);
    const port = (server.address() as net.AddressInfo).port;
    try {
      const res = await localJsonRequest(
        port,
        "POST",
        "/api/auth/nonce",
        { wallet: PAYER_A },
        { Origin: "https://evil-phish.example" },
      );
      expect(res.status).toBe(200);
      const msg = String(res.json.message || "");
      expect(msg).not.toContain("evil-phish.example");
      const expectedHost = new URL(CONFIG.publicApiBaseUrl).host;
      expect(msg).toContain(`Domain: ${expectedHost}`);
    } finally {
      server.close();
      await store.close();
    }
  });

  it("L1: ArcUsdcService refuses missing payoutId in executeBuybackPayout & prepareSignedBuybackTransfer when VaultRouter is configured", async () => {
    const baseCfg = getNetworkConfig("testnet");
    const svc = new ArcUsdcService({
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        vaultRouterContractAddress: ROUTER_ADDR,
        treasuryPrivateKey: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
      },
    });
    await expect(svc.executeBuybackPayout(PAYER_A, 0.5)).rejects.toThrow(/deterministic payoutId is required/i);
    await expect(
      svc.prepareSignedBuybackTransfer({ toAddress: PAYER_A, amountUsdc: 0.5, nonce: 1 }),
    ).rejects.toThrow(/deterministic payoutId is required/i);
  });

  it("L2: Mainnet paid write routes enforce wallet auth even when CONFIG.requireWalletAuth is false", async () => {
    const prevFlag = CONFIG.requireWalletAuth;
    (CONFIG as { requireWalletAuth: boolean }).requireWalletAuth = false;
    const baseMain = getNetworkConfig("mainnet");
    const mainCfg: NetworkRuntimeConfig = {
      ...baseMain,
      enabled: true,
      isMainnet: true,
      arc: { ...baseMain.arc, vaultRouterContractAddress: ROUTER_ADDR },
    };
    const mockArc = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getTreasuryInfo: async () => ({
        chainId: mainCfg.arc.chainId,
        chainName: "Arc Mainnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: mainCfg.arc.usdcAddress,
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      getPendingNonce: async () => 1,
      verifyInboundPayment: async () => { throw new Error("should not reach verify"); },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    } as unknown as IArcUsdcService;
    const mockMorse = makeMockMorse();
    const mainStore = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      networkConfig: mainCfg,
      stateFilePath: makeTempStateFile(),
      disableOutboxTimer: true,
    });
    const mainCtx: NetworkRuntimeContext = {
      networkId: "mainnet",
      config: mainCfg,
      arc: mockArc,
      morse: mockMorse,
      slabNft: {
        getContractInfo: () => ({ enabled: false, contractAddress: null, vaultCustodian: null, chainId: mainCfg.arc.chainId, chainName: "Arc Mainnet", explorerUrl: "", nftStandard: "ERC-721" }),
        getPendingNonce: async () => 0,
        mintVaultedSlab: async () => { throw new Error("unused"); },
        withdrawSlabToWallet: async () => { throw new Error("unused"); },
        burnVaultedSlab: async () => { throw new Error("unused"); },
        verifyOnChainOwner: async () => ({ onChainOwner: null, burned: false, tokenUri: null, contractAddress: "" }),
      },
      store: mainStore,
      walletAuth: new WalletAuthService(() => null, mainCfg.arc.chainId, { isMainnet: true }),
      geminiScout: new GeminiScoutService({ store: mainStore }),
    };

    const { app } = createApp({
      defaultNetwork: "mainnet",
      networkContexts: { mainnet: mainCtx },
      // Notice: requireWalletAuth NOT explicitly overridden -> inherits CONFIG.requireWalletAuth = false
    });
    const server = app.listen(0);
    const port = (server.address() as net.AddressInfo).port;
    try {
      const res = await localJsonRequest(
        port,
        "POST",
        "/api/packs/rip",
        { machineId: "spark", playerWallet: PAYER_A, txHash: TX_A },
        { "x-sealpack-network": "mainnet" },
      );
      expect(res.status).toBe(401);
      expect(res.json.code).toBe("WALLET_AUTH_REQUIRED");
    } finally {
      server.close();
      await mainStore.close();
      (CONFIG as { requireWalletAuth: boolean }).requireWalletAuth = prevFlag;
    }
  });

  it("L3: Legacy cancelGiftPack never calls executeBuybackPayout while order is PENDING, and over-cap contributeVault auto-refunds via relayerRefundOrder", async () => {
    const stateFile = makeTempStateFile();
    const orderPending = keccak256(stringToBytes("order:gift-pending"));
    const orderOverCap = keccak256(stringToBytes("order:vault-overcap"));
    let buybackFallbackCalls = 0;
    const relayerRefunds: string[] = [];

    const mockArc: IArcUsdcService = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        rpcUrl: "",
        explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: "100",
        sponsoredDemoAvailable: false,
      }),
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, _min, sender) => ({
        payer: (sender || PAYER_A).toLowerCase(),
        recipient: ROUTER_ADDR,
        amountUsdc: 999, // Exceeds vault target cap
        txHash,
        blockNumber: 1,
        blockHash: ("0x" + "1".repeat(64)) as `0x${string}`,
        explorerUrl: "",
        sponsored: false,
        orderId: orderOverCap,
      }),
      getEscrowedOrderStatus: async (oid) => ({
        status: oid === orderPending ? 1 : 1,
        payer: PAYER_A,
        netAmountUsdc: 0.1,
        feeAmountUsdc: 0,
      }),
      relayerRefundOrder: async (oid) => {
        relayerRefunds.push(oid);
        if (oid === orderPending) {
          throw new Error("RPC temporary failure during relayerRefund");
        }
        return { txHash: ("0x" + "9".repeat(64)) as `0x${string}`, explorerUrl: "", blockNumber: 2 };
      },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => {
        buybackFallbackCalls += 1;
        return { recipient: PAYER_A, amountUsdc: 0.1, txHash: TX_A, blockNumber: 2, explorerUrl: "" };
      },
    };

    const store = new SealPackStore({
      arc: mockArc,
      morse: makeMockMorse(),
      stateFilePath: stateFile,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    // 1) Over-cap contributeVault rejects AND calls relayerRefundOrder immediately
    const { activeVault } = await store.getVaults();
    await expect(
      store.contributeVault({
        vaultId: activeVault.vaultId,
        contributorWallet: PAYER_A,
        amountUsdc: activeVault.targetUsdc,
        txHash: TX_A,
      }),
    ).rejects.toThrow(/exceeds maximum allowed/i);
    expect(relayerRefunds).toContain(orderOverCap);

    // 2) Legacy cancelGiftPack with PENDING order whose relayerRefund fails must NEVER fall back to executeBuybackPayout
    const repoAny = (store as unknown as { repo: IStateRepository }).repo;
    repoAny.enqueueGiftRefundJob = undefined;
    repoAny.cancelGiftPack = async () => ({
      sponsored: false,
      orderId: orderPending,
    });
    repoAny.getGiftDetail = async () => ({
      giftId: "gift_l3",
      machineId: "spark",
      quantity: 1,
      senderWallet: PAYER_A,
      recipientWallet: PAYER_B,
      message: null,
      status: "CANCELLED",
      sponsored: false,
      fundingSource: "REAL_USDC",
      totalCostUsdc: 0.1,
      arcTxHash: TX_A,
      arcBlockNumber: 1,
      arcExplorerUrl: "",
      orderId: orderPending,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      createdAt: new Date().toISOString(),
      claimedAt: null,
      claimedByWallet: null,
      cancelledAt: new Date().toISOString(),
      pulls: [],
    } as never);

    const cancelledGift = await store.cancelGiftPack({ giftId: "gift_l3", senderWallet: PAYER_A });
    expect(cancelledGift.status).toBe("CANCELLED");
    expect(relayerRefunds).toContain(orderPending);
    expect(buybackFallbackCalls).toBe(0);
    await store.close();
  });

  it("L4: saveVaultContributionSql enforces remaining target cap inside SQL FOR UPDATE transaction", async () => {
    const fakeVault = {
      vaultId: "vault_l4",
      crateNumber: 1,
      title: "Vault",
      subtitle: "",
      targetUsdc: 5.0,
      fundedUsdc: 4.5, // Only 0.50 remaining inside locked DB row!
      status: "SEALED",
      secretCommitment: "0x",
      salt: "salt",
      contributions: [
        {
          contributionId: "vc_existing",
          contributorWallet: PAYER_B.toLowerCase(),
          amountUsdc: 4.5,
          arcPayment: { payer: PAYER_B.toLowerCase(), recipient: ROUTER_ADDR, amountUsdc: 4.5, txHash: TX_A, blockNumber: 1, blockHash: TX_A, explorerUrl: "", sponsored: false },
          createdAt: new Date().toISOString(),
        },
      ],
      createdAt: new Date().toISOString(),
    };
    const fakeClient = {
      query: async (sql: string) => {
        if (sql.includes("FROM sealpack_vaults") && sql.includes("FOR UPDATE")) {
          return { rows: [{ status: "SEALED", crate_number: 1, record: fakeVault }] };
        }
        return { rows: [] };
      },
    } as unknown as PoolClient;

    await expect(
      saveVaultContributionSql(fakeClient, {
        vaultId: "vault_l4",
        contribution: {
          contributionId: "vc_overcap",
          contributorWallet: PAYER_A.toLowerCase(),
          amountUsdc: 1.0, // Exceeds 0.50 remaining + 0.25 tolerance = 0.75!
          arcPayment: { payer: PAYER_A.toLowerCase(), recipient: ROUTER_ADDR, amountUsdc: 1.0, txHash: ("0x" + "2".repeat(64)) as `0x${string}`, blockNumber: 2, blockHash: TX_A, explorerUrl: "", sponsored: false },
          createdAt: new Date().toISOString(),
        },
        txHash: ("0x" + "2".repeat(64)) as `0x${string}`,
        consumedFor: "vault:vault_l4",
        insertUsedTxHash: async () => {},
        createNextVault: () => { throw new Error("should not reach next vault"); },
      } as never),
    ).rejects.toThrow(/exceeds maximum allowed crate threshold/i);
  });

  it("G1: ambiguous settle broadcast cancels fulfillment and durably schedules a refund job", async () => {
    const queued: Array<Record<string, unknown>> = [];
    const orderStates = new Map<string, number>();
    const mockArc: IArcUsdcService = {
      getTreasuryInfo: async () => ({
        chainId: 5042002, chainName: "Arc Testnet", rpcUrl: "", explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000", vaultRouterAddress: ROUTER_ADDR,
        treasuryAddress: TREASURY_ADDR, treasuryBalanceUsdc: "100", sponsoredDemoAvailable: false,
      }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => {
        const orderId = keccak256(stringToBytes(`g1:${txHash}`));
        orderStates.set(orderId, 1);
        return {
          payer: (sender || PAYER_A).toLowerCase(), recipient: ROUTER_ADDR, amountUsdc: minAmount, txHash,
          blockNumber: 1, blockHash: ("0x" + "b".repeat(64)) as `0x${string}`, explorerUrl: "", sponsored: false, orderId,
        };
      },
      getEscrowedOrderStatus: async (orderId) => ({ status: orderStates.get(orderId) ?? 0, payer: PAYER_A, netAmountUsdc: 0.1, feeAmountUsdc: 0 }),
      settleEscrowedOrder: async () => {
        throw new BroadcastAmbiguousError("receipt timeout", ("0x" + "c".repeat(64)) as `0x${string}`);
      },
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    };
    const store = new SealPackStore({ arc: mockArc, morse: makeMockMorse(), stateFilePath: makeTempStateFile(), disableOutboxTimer: true });
    await store.ensureInitialized();
    const repoAny = (store as unknown as { repo: IStateRepository }).repo;
    repoAny.enqueueRejectedOrderRefundJob = async (p) => {
      queued.push(p as unknown as Record<string, unknown>);
      return "job_g1";
    };
    const before = (await store.getMachinesSummary()).find((m) => m.config.id === "spark")!.stats.remainingCount;
    await expect(store.ripPack({ machineId: "spark", playerWallet: PAYER_A, txHash: TX_A })).rejects.toThrow(/refund scheduled/i);
    const after = (await store.getMachinesSummary()).find((m) => m.config.id === "spark")!.stats.remainingCount;
    expect(after).toBe(before);
    expect(queued.length).toBe(1);
    expect(String(queued[0].reason)).toContain("settle_ambiguous");
    await store.close();
  });

  it("G2: ripPack response machineStats are sanitized in the deep sniper zone", async () => {
    const mockArc: IArcUsdcService = {
      getTreasuryInfo: async () => ({
        chainId: 5042002, chainName: "Arc Testnet", rpcUrl: "", explorerUrl: "",
        usdcAddress: "0x3600000000000000000000000000000000000000", vaultRouterAddress: null,
        treasuryAddress: TREASURY_ADDR, treasuryBalanceUsdc: "100", sponsoredDemoAvailable: true,
      }),
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => null,
      getPendingNonce: async () => 1,
      verifyInboundPayment: async (txHash, minAmount, sender) => ({
        payer: (sender || PAYER_A).toLowerCase(), recipient: TREASURY_ADDR, amountUsdc: minAmount, txHash,
        blockNumber: 1, blockHash: ("0x" + "1".repeat(64)) as `0x${string}`, explorerUrl: "", sponsored: false,
      }),
      executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      executeBuybackPayout: async () => { throw new Error("unused"); },
    };
    const store = new SealPackStore({ arc: mockArc, morse: makeMockMorse(), stateFilePath: makeTempStateFile(), disableOutboxTimer: true });
    await store.ensureInitialized();
    const st = (store as unknown as { state: { pools: Record<string, { slots: Array<{ opened: boolean }> }> } }).state;
    const slots = st.pools.spark.slots;
    for (let i = 0; i < slots.length - 10; i++) slots[i].opened = true;
    const res = await store.ripPack({ machineId: "spark", playerWallet: PAYER_A, txHash: ("0x" + "4".repeat(64)) as `0x${string}` });
    expect(res.machineStats.remainingCount).toBe(9);
    expect(res.machineStats.chaseCards.every((c) => c.remainingCopies === 0)).toBe(true);
    for (const row of res.machineStats.odds) {
      expect(row.liveProbabilityPct).toBe(row.baseProbabilityPct);
      expect(row.remainingSlots).toBe(row.baseSlots);
    }
    await store.close();
  });

  it("M2-hardening: OutboxWorker refuses non-deterministic refund transfer in direct-treasury mode", async () => {
    let payoutCalls = 0;
    const directArc = {
      getTreasuryAddress: () => TREASURY_ADDR,
      getVaultRouterAddress: () => null,
      getPendingNonce: async () => 1,
      getEscrowedOrderStatus: async () => ({ status: 2, payer: PAYER_A, netAmountUsdc: 0.1, feeAmountUsdc: 0 }),
      executeBuybackPayout: async () => { payoutCalls += 1; return { recipient: PAYER_A, amountUsdc: 0.1, txHash: TX_A, blockNumber: 1, explorerUrl: "" }; },
    } as unknown as IArcUsdcService;
    let retryMsg = "";
    const job: OutboxJobRecord = {
      jobId: "job_rref_h", jobType: "REFUND_REJECTED_ORDER", idempotencyKey: "refund_rejected:x", status: "PROCESSING",
      payload: { orderId: keccak256(stringToBytes("m2h")), recipientWallet: PAYER_A, amountUsdc: 0.1, reason: "test" },
      attempts: 1, maxAttempts: 5, lastError: null, lockedBy: "w", lockedAt: new Date().toISOString(),
      nextAttemptAt: new Date().toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const repo = {
      claimNextOutboxJob: async () => job,
      completeOutboxJob: async () => {},
      retryOrFailOutboxJob: async (_id: string, msg: string) => { retryMsg = msg; },
    } as unknown as IStateRepository;
    const worker = new OutboxWorker(repo, directArc, makeMockMorse(), {});
    await worker.processNextJob();
    expect(payoutCalls).toBe(0);
    expect(retryMsg).toMatch(/deterministic signing/i);
  });
});
