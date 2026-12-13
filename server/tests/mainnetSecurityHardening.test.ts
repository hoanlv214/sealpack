import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { encodeAbiParameters, encodeEventTopics, keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../src/config.js";
import { SEALPACK_VAULT_ROUTER_ABI } from "../src/contracts/SealPackVaultRouterArtifact.js";
import type { IStateRepository } from "../src/db/repository.js";
import type { OutboxJobRecord } from "../src/db/types.js";
import { createApp } from "../src/index.js";
import { ArcUsdcService, VAULT_ORDER_KIND, type ArcPaymentProof, type IArcUsdcService } from "../src/services/arcUsdc.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type { IMorseWalrusService } from "../src/services/morseWalrus.js";
import { OutboxWorker } from "../src/services/outboxWorker.js";
import { canonicalJson, sha256Hex } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

const ROUTER_ADDR = "0xe0c656c83c4e194121ac7379ddb6ab5beff981e1" as const;
const PAYER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER_ACCT = privateKeyToAccount(PAYER_PK);
const PAYER_ADDR = PAYER_ACCT.address;
const TX_HASH = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;

function loopbackRequest(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: Record<string, string>; text: string }> {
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
      resolveReq({ status, headers: resHeaders, text: body });
    });
  });
}

describe("Mainnet Security & Anti-Drain Hardening", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles.splice(0, tempFiles.length)) {
      rmSync(f, { force: true });
    }
  });

  it("1. Mainnet verifyInboundPayment fails closed without VaultRouter, rejects minAmount<=0, and enforces expectedRefId", async () => {
    const baseMain = getNetworkConfig("mainnet");
    const noRouterSvc = new ArcUsdcService({
      ...baseMain,
      arc: {
        ...baseMain.arc,
        treasuryPrivateKey: PAYER_PK,
        vaultRouterContractAddress: "",
      },
    });
    await expect(noRouterSvc.verifyInboundPayment(TX_HASH, 0.1, PAYER_ADDR)).rejects.toThrow(
      /ARC_MAINNET_VAULT_ROUTER_CONTRACT|escrow/i,
    );

    const withRouterSvc = new ArcUsdcService({
      ...baseMain,
      arc: {
        ...baseMain.arc,
        treasuryPrivateKey: PAYER_PK,
        vaultRouterContractAddress: ROUTER_ADDR,
      },
    });
    await expect(withRouterSvc.verifyInboundPayment(TX_HASH, 0, PAYER_ADDR)).rejects.toThrow(/positive/i);
    await expect(withRouterSvc.verifyInboundPayment(TX_HASH, Number.NaN, PAYER_ADDR)).rejects.toThrow(/positive/i);

    const orderId = keccak256(stringToBytes("battle-order-1"));
    const actualRefId = keccak256(stringToBytes("bat_real_123"));
    const walrusCommit = keccak256(stringToBytes("walrus-seal"));
    const futureRefundAfter = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const topics = encodeEventTopics({
      abi: SEALPACK_VAULT_ROUTER_ABI,
      eventName: "OrderEscrowed",
      args: {
        orderId,
        kind: VAULT_ORDER_KIND.BATTLE_JOIN,
        payer: PAYER_ADDR,
      },
    }) as [`0x${string}`, ...`0x${string}`[]];
    const data = encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint8" },
        { type: "uint8" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint64" },
      ],
      [250_000n, 0, 1, actualRefId, walrusCommit, futureRefundAfter],
    );

    (withRouterSvc as unknown as { publicClient: unknown }).publicClient = {
      async waitForTransactionReceipt() {
        return {
          status: "success",
          from: PAYER_ADDR,
          blockNumber: 1234n,
          blockHash: `0x${"b".repeat(64)}`,
          logs: [{ address: ROUTER_ADDR, topics, data }],
        };
      },
      async readContract() {
        return {
          payer: PAYER_ADDR,
          kind: VAULT_ORDER_KIND.BATTLE_JOIN,
          status: 1,
          machineId: 0,
          packCount: 1,
          amountUsdc6: 250_000n,
          refundAfter: futureRefundAfter,
          refId: actualRefId,
          recipient: "0x0000000000000000000000000000000000000000",
        };
      },
    };

    // Wrong target battleId must be rejected
    await expect(
      withRouterSvc.verifyInboundPayment(TX_HASH, 0.25, PAYER_ADDR, {
        expectedKind: VAULT_ORDER_KIND.BATTLE_JOIN,
        expectedRefId: "bat_other_999",
      }),
    ).rejects.toThrow(/refId/i);

    // Matching target battleId passes
    const proof = await withRouterSvc.verifyInboundPayment(TX_HASH, 0.25, PAYER_ADDR, {
      expectedKind: VAULT_ORDER_KIND.BATTLE_JOIN,
      expectedRefId: "bat_real_123",
    });
    expect(proof.paymentRail).toBe("VAULT_ROUTER");
    expect(proof.amountUsdc).toBe(0.25);
  });

  it("2. Buyback helpers enforce positive finite bounds and maxSingleBuybackUsdc cap", async () => {
    const baseMain = getNetworkConfig("mainnet");
    const svc = new ArcUsdcService({
      ...baseMain,
      arc: {
        ...baseMain.arc,
        treasuryPrivateKey: PAYER_PK,
        maxSingleBuybackUsdc: 100,
      },
    });
    await expect(svc.executeBuybackPayout(PAYER_ADDR, 0)).rejects.toThrow(/safe range/i);
    await expect(svc.executeBuybackPayout(PAYER_ADDR, -5)).rejects.toThrow(/safe range/i);
    await expect(svc.executeBuybackPayout(PAYER_ADDR, Number.NaN)).rejects.toThrow(/finite/i);
    await expect(svc.executeBuybackPayout(PAYER_ADDR, 100.01)).rejects.toThrow(/safe range/i);
    await expect(
      svc.prepareSignedBuybackTransfer({ toAddress: PAYER_ADDR, amountUsdc: 150, nonce: 0 }),
    ).rejects.toThrow(/safe range/i);
  });

  it("3. OutboxWorker skips Walrus Mainnet uploads for free P2P trades and non-real payloads", async () => {
    const baseMain = getNetworkConfig("mainnet");
    const mainCfg: NetworkRuntimeConfig = {
      ...baseMain,
      enabled: true,
      morse: {
        ...baseMain.morse,
        network: "mainnet",
        privateKey: "suiprivkey1mock",
        anchorFreeTrades: false,
      },
    };

    const tradePayload = { schema: "sealpack.trade-receipt.v1", tradeId: "trd_1" };
    const freeRevealPayload = { schema: "sealpack.pull-receipt.v1", pullId: "p_free", sponsored: true };
    const freeDailyPayload = { schema: "sealpack.pull-receipt.v1", pullId: "p_daily", fundingSource: "FREE_DAILY" };

    const jobs: OutboxJobRecord[] = [
      {
        jobId: "job_trade_1",
        jobType: "ANCHOR_WALRUS_TRADE",
        idempotencyKey: "k1",
        status: "PENDING",
        attempts: 0,
        maxAttempts: 5,
        lastError: null,
        payload: {
          tradeId: "trd_1",
          cardInstanceIds: ["c1"],
          receiptContentSha256: sha256Hex(canonicalJson(tradePayload)),
          receiptPayload: tradePayload,
        },
      },
      {
        jobId: "job_reveal_sponsored",
        jobType: "ANCHOR_WALRUS_REVEAL",
        idempotencyKey: "k2",
        status: "PENDING",
        attempts: 0,
        maxAttempts: 5,
        lastError: null,
        payload: {
          cardInstanceIds: ["c2"],
          receiptContentSha256: sha256Hex(canonicalJson(freeRevealPayload)),
          receiptPayload: freeRevealPayload,
        },
      },
      {
        jobId: "job_reveal_daily",
        jobType: "ANCHOR_WALRUS_REVEAL",
        idempotencyKey: "k3",
        status: "PENDING",
        attempts: 0,
        maxAttempts: 5,
        lastError: null,
        payload: {
          cardInstanceIds: ["c3"],
          receiptContentSha256: sha256Hex(canonicalJson(freeDailyPayload)),
          receiptPayload: freeDailyPayload,
        },
      },
    ];
    const completedIds: string[] = [];
    let publishCalls = 0;

    const repo: IStateRepository = {
      getHealth: async () => ({ backend: "postgres", connected: true }),
      loadState: async () => null,
      saveFullState: async () => {},
      claimNextOutboxJob: async () => jobs.shift() || null,
      completeOutboxJob: async (jobId) => {
        completedIds.push(jobId);
      },
      retryOrFailOutboxJob: async (_jobId, errMsg) => {
        throw new Error(`Unexpected retryOrFailOutboxJob: ${errMsg}`);
      },
    };
    const mockArc = { getTreasuryInfo: async () => ({}) } as unknown as IArcUsdcService;
    const mockMorse = {
      isConfigured: () => true,
      publishPublicEntry: async () => {
        publishCalls += 1;
        throw new Error("Should not call publishPublicEntry for skipped Mainnet jobs");
      },
    } as unknown as IMorseWalrusService;

    const worker = new OutboxWorker(
      repo,
      mockArc,
      mockMorse,
      { buildBuybackPayload: () => { throw new Error("unused"); } },
      "test-worker",
      undefined,
      mainCfg,
    );

    const processed = await worker.processAllPending(10);
    expect(processed).toBe(3);
    expect(publishCalls).toBe(0);
    expect(completedIds).toEqual(["job_trade_1", "job_reveal_sponsored", "job_reveal_daily"]);
  });

  it("4. WalletAuthService embeds Domain binding when supplied and verifies EIP-191 signature", async () => {
    const auth = new WalletAuthService(() => null, 5042);
    const issued = await auth.issueNonce(PAYER_ADDR, "sealpack.vercel.app");
    expect(issued.message).toContain("Domain: sealpack.vercel.app");
    expect(issued.message).toContain(`Chain ID: 5042`);

    const signature = await PAYER_ACCT.signMessage({ message: issued.message });
    const session = await auth.verifySignature({
      wallet: PAYER_ADDR,
      nonce: issued.nonce,
      signature,
    });
    expect(session.wallet).toBe(PAYER_ADDR.toLowerCase());
    expect(session.token.length).toBe(64);
  });

  it("5. Express app attaches security headers, omits X-Powered-By, and gates Mainnet AI Scout behind real wallet auth", async () => {
    const testPath = resolve(tmpdir(), `sealpack-sec-test-${Date.now()}.json`);
    const mainPath = resolve(tmpdir(), `sealpack-sec-main-${Date.now()}.json`);
    tempFiles.push(testPath, mainPath);

    const makeCtx = (networkId: "testnet" | "mainnet") => {
      const baseCfg = getNetworkConfig(networkId);
      const netCfg: NetworkRuntimeConfig = {
        ...baseCfg,
        enabled: true,
        storage: { databaseUrl: "", databaseUrlUnpooled: "", stateFilePath: networkId === "testnet" ? testPath : mainPath },
      };
      const mockArc: IArcUsdcService = {
        getTreasuryAddress: () => PAYER_ADDR,
        getTreasuryInfo: async () => ({
          chainId: netCfg.arc.chainId,
          chainName: netCfg.arc.chainName,
          usdcAddress: netCfg.arc.usdcAddress,
          explorerUrl: netCfg.arc.explorerUrl,
          faucetUrl: "",
          treasuryAddress: PAYER_ADDR,
          treasuryBalanceUsdc: 10,
          sponsoredDemoAvailable: false,
        }),
        verifyInboundPayment: async (txHash, amountUsdc): Promise<ArcPaymentProof> => ({
          payer: PAYER_ADDR,
          recipient: PAYER_ADDR,
          amountUsdc,
          txHash,
          blockNumber: 1,
          blockHash: `0x${"a".repeat(64)}`,
          explorerUrl: "",
          sponsored: false,
        }),
        executeBuybackPayout: async () => { throw new Error("unused"); },
        executeSponsoredDemoPayment: async () => { throw new Error("unused"); },
      };
      const mockMorse = {
        getStatus: async () => ({}),
        bootstrapPublication: async () => ({ publicationId: "0x1", publisherCapId: "0x2", collections: [], txDigests: [] }),
        sealEntry: async (col: string, entryName: string, payload: unknown) => ({
          mode: "local_staged" as const,
          publicationSlug: "s",
          collection: col,
          entryName,
          entryId: null,
          revisionId: 0,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        revealEntryDirect: async () => { throw new Error("unused"); },
        publishPublicEntry: async () => { throw new Error("unused"); },
        verifyEntryLive: async () => ({ verified: false, source: "mock", bytesLength: 0, actualSha256: null, expectedSha256: "", sha256Match: false, encrypted: false, payload: null }),
      } as unknown as IMorseWalrusService;
      const store = new SealPackStore({
        arc: mockArc,
        morse: mockMorse,
        stateFilePath: netCfg.storage.stateFilePath,
        networkConfig: netCfg,
        disableOutboxTimer: true,
      });
      const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
        isMainnet: netCfg.isMainnet,
      });
      const geminiScout = new GeminiScoutService({ store, apiKey: "" });
      return { networkId, config: netCfg, arc: mockArc, morse: mockMorse, slabNft: { getContractInfo: () => ({ enabled: false, contractAddress: null, standard: "ERC-721" as const, blockchainName: netCfg.arc.chainName, chainId: netCfg.arc.chainId, vaultCustodian: null, contractExplorerUrl: null }), getPendingNonce: async () => 0, mintVaultedSlab: async () => { throw new Error("u"); }, withdrawSlabToWallet: async () => { throw new Error("u"); }, burnVaultedSlab: async () => { throw new Error("u"); }, verifyOnChainOwner: async () => { throw new Error("u"); } }, store, walletAuth, geminiScout };
    };

    const testnetCtx = makeCtx("testnet");
    const mainnetCtx = makeCtx("mainnet");
    const { app } = createApp({
      requireWalletAuth: true,
      defaultNetwork: "testnet",
      networkContexts: { testnet: testnetCtx, mainnet: mainnetCtx },
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });
    try {
      const addr = server.address() as AddressInfo;

      const cfgRes = await loopbackRequest({ port: addr.port, path: "/api/config" });
      expect(cfgRes.status).toBe(200);
      expect(cfgRes.headers["x-powered-by"]).toBeUndefined();
      expect(cfgRes.headers["x-content-type-options"]).toBe("nosniff");
      expect(cfgRes.headers["x-frame-options"]).toBe("DENY");
      expect(cfgRes.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");

      // Mainnet AI Scout requires wallet auth (401 without Bearer token)
      const body = JSON.stringify({ message: "What are Spark odds?" });
      const scoutRes = await loopbackRequest({
        port: addr.port,
        path: "/api/ai/scout/chat",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(body)),
          "X-SealPack-Network": "mainnet",
        },
        body,
      });
      expect(scoutRes.status).toBe(401);
      expect(JSON.parse(scoutRes.text).code).toBe("WALLET_AUTH_REQUIRED");
    } finally {
      server.close();
      await testnetCtx.store.close();
      await mainnetCtx.store.close();
    }
  });
});
