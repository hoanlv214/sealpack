import { describe, expect, it } from "bun:test";
import net from "node:net";
import { encodeAbiParameters, encodeEventTopics, keccak256, stringToBytes } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getNetworkConfig } from "../src/config.js";
import { SEALPACK_VAULT_ROUTER_ABI } from "../src/contracts/SealPackVaultRouterArtifact.js";
import {
  ArcUsdcService,
  VAULT_ORDER_KIND,
  type ArcPaymentProof,
  type IArcUsdcService,
} from "../src/services/arcUsdc.js";
import type { IMorseWalrusService } from "../src/services/morseWalrus.js";
import { OutboxWorker } from "../src/services/outboxWorker.js";
import { SealPackStore } from "../src/services/store.js";
import { createApp } from "../src/index.js";
import type { IStateRepository } from "../src/db/repository.js";
import type { OutboxJobRecord } from "../src/db/types.js";
import { canonicalJson, sha256Hex } from "../src/services/poolEngine.js";

const ROUTER_ADDR = "0xe0c656c83c4e194121ac7379ddb6ab5beff981e1" as const;
const PAYER_PK = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as const;
const PAYER_ACCT = privateKeyToAccount(PAYER_PK);
const PAYER_ADDR = PAYER_ACCT.address;
const OTHER_ADDR = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const TX_HASH = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;

function localJsonPost(
  port: number,
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${port}`,
      Connection: "close",
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload, "utf8")),
      ...headers,
    };
    const rawReq = `POST ${path} HTTP/1.1\r\n${Object.entries(hdrs)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\r\n")}\r\n\r\n${payload}`;
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
      socket.write(rawReq);
    });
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
      const isChunked = restLines.some((l) => l.toLowerCase().includes("transfer-encoding: chunked"));
      if (isChunked) {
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

function buildRouterArcService(params: {
  amountUsdc6?: bigint;
  kind?: number;
  machineId?: number;
  packCount?: number;
  orderStatus?: number;
  refundAfter?: bigint;
  giftRecipient?: `0x${string}`;
}) {
  const baseCfg = getNetworkConfig("testnet");
  const svc = new ArcUsdcService({
    ...baseCfg,
    arc: {
      ...baseCfg.arc,
      treasuryPrivateKey: PAYER_PK,
      vaultRouterContractAddress: ROUTER_ADDR,
    },
  });

  const orderId = keccak256(stringToBytes("audit-order-1"));
  const refId = keccak256(stringToBytes("pool-spark-1"));
  const walrusCommit = keccak256(stringToBytes("walrus-seal-0"));
  const kind = params.kind ?? VAULT_ORDER_KIND.PACK_OPEN;
  const machineId = params.machineId ?? 0;
  const packCount = params.packCount ?? 3;
  const amountUsdc6 = params.amountUsdc6 ?? 300_000n;
  const refundAfter = params.refundAfter ?? BigInt(Math.floor(Date.now() / 1000) + 3600);
  const orderStatus = params.orderStatus ?? 1;

  const orderTopics = encodeEventTopics({
    abi: SEALPACK_VAULT_ROUTER_ABI,
    eventName: "OrderEscrowed",
    args: { orderId, kind, payer: PAYER_ADDR },
  }) as [`0x${string}`, ...`0x${string}`[]];
  const orderData = encodeAbiParameters(
    [
      { type: "uint256" },
      { type: "uint8" },
      { type: "uint8" },
      { type: "bytes32" },
      { type: "bytes32" },
      { type: "uint64" },
    ],
    [amountUsdc6, machineId, packCount, refId, walrusCommit, refundAfter],
  );

  const logs: Array<{ address: `0x${string}`; topics: [`0x${string}`, ...`0x${string}`[]]; data: `0x${string}` }> = [
    { address: ROUTER_ADDR, topics: orderTopics, data: orderData },
  ];

  if (params.giftRecipient) {
    const giftTopics = encodeEventTopics({
      abi: SEALPACK_VAULT_ROUTER_ABI,
      eventName: "GiftPackEscrowed",
      args: { orderId, giftIdHash: refId, recipient: params.giftRecipient },
    }) as [`0x${string}`, ...`0x${string}`[]];
    logs.push({ address: ROUTER_ADDR, topics: giftTopics, data: "0x" });
  }

  (svc as unknown as { publicClient: unknown }).publicClient = {
    async waitForTransactionReceipt() {
      return {
        status: "success",
        from: PAYER_ADDR,
        blockNumber: 76400900n,
        blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        logs,
      };
    },
    async readContract() {
      return {
        payer: PAYER_ADDR,
        kind,
        status: orderStatus,
        paidNative: true,
        machineId,
        packCount,
        amountUsdc6,
        refundAfter,
        refId,
        walrusCommitHash: walrusCommit,
        recipient: params.giftRecipient ?? "0x0000000000000000000000000000000000000000",
      };
    },
  };

  return { svc, orderId };
}

describe("Security & Logic Audit Fixes", () => {
  it("#1: rejects REFUNDED, SETTLED, and near-expired VaultRouter escrow orders", async () => {
    // Refunded order (status=3) after claimRefund() -> MUST reject
    const { svc: refundedSvc } = buildRouterArcService({ orderStatus: 3 });
    await expect(refundedSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR)).rejects.toThrow(/not PENDING/i);

    // Already settled order (status=2) -> MUST reject
    const { svc: settledSvc } = buildRouterArcService({ orderStatus: 2 });
    await expect(settledSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR)).rejects.toThrow(/not PENDING/i);

    // Order within 120s refund window -> MUST reject
    const soon = BigInt(Math.floor(Date.now() / 1000) + 30);
    const { svc: expiredSvc } = buildRouterArcService({ orderStatus: 1, refundAfter: soon });
    await expect(expiredSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR)).rejects.toThrow(/refund deadline/i);
  });

  it("#2 + #11: enforces order kind, machineId, packCount, gift recipient, and exact bigint USDC amount", async () => {
    // Underpayment by 1 atomic unit (0.299999 vs 0.300000) -> MUST reject (#11)
    const { svc: underpaySvc } = buildRouterArcService({ amountUsdc6: 299_999n });
    await expect(underpaySvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR)).rejects.toThrow(/escrowed 0\.299999/i);

    // PACK_OPEN order submitted to GIFT_PACK route -> MUST reject (#2)
    const { svc: kindSvc } = buildRouterArcService({ kind: VAULT_ORDER_KIND.PACK_OPEN });
    await expect(
      kindSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR, {
        expectedKind: VAULT_ORDER_KIND.GIFT_PACK,
      }),
    ).rejects.toThrow(/expected kind=4/i);

    // Machine / packCount mismatch -> MUST reject (#2)
    await expect(
      kindSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR, {
        expectedKind: VAULT_ORDER_KIND.PACK_OPEN,
        expectedMachineId: 2,
      }),
    ).rejects.toThrow(/targets machineId=0/i);

    await expect(
      kindSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR, {
        expectedKind: VAULT_ORDER_KIND.PACK_OPEN,
        expectedPackCount: 5,
      }),
    ).rejects.toThrow(/packCount=3/i);

    // Gift recipient mismatch -> MUST reject (#2)
    const { svc: giftSvc } = buildRouterArcService({
      kind: VAULT_ORDER_KIND.GIFT_PACK,
      giftRecipient: OTHER_ADDR,
    });
    await expect(
      giftSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR, {
        expectedKind: VAULT_ORDER_KIND.GIFT_PACK,
        expectedRecipient: "0x90F79bf6EB2c4f870365E785982E1f101E93b906",
      }),
    ).rejects.toThrow(/does not match requested recipient/i);

    // Matching gift recipient succeeds
    const okProof = await giftSvc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR, {
      expectedKind: VAULT_ORDER_KIND.GIFT_PACK,
      expectedRecipient: OTHER_ADDR,
    });
    expect(okProof.orderRecipient?.toLowerCase()).toBe(OTHER_ADDR.toLowerCase());
  });

  it("#2: paid write routes require authenticated wallet session matching payer when wallet auth is enabled", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "sealpack-audit-auth-"));
    try {
      const fakeArc: IArcUsdcService = {
        getTreasuryAddress: () => PAYER_ADDR,
        getTreasuryInfo: async () => ({
          chainId: 5042002,
          chainName: "Arc Testnet",
          usdcAddress: "0x3600000000000000000000000000000000000000",
          explorerUrl: "https://testnet.arcscan.app",
          faucetUrl: "https://faucet.circle.com",
          treasuryAddress: PAYER_ADDR,
          treasuryBalanceUsdc: 100,
          sponsoredDemoAvailable: true,
        }),
        verifyInboundPayment: async (txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> => ({
          payer: expectedPayer || PAYER_ADDR,
          recipient: ROUTER_ADDR,
          amountUsdc: minAmountUsdc,
          txHash,
          blockNumber: 123,
          blockHash: "0x" + "1".repeat(64),
          explorerUrl: "https://testnet.arcscan.app/tx/" + txHash,
          sponsored: false,
        }),
        executeBuybackPayout: async () => ({
          txHash: TX_HASH,
          explorerUrl: "https://testnet.arcscan.app/tx/" + TX_HASH,
          amountUsdc: 0.1,
          recipient: PAYER_ADDR,
          blockNumber: 124,
        }),
        executeSponsoredDemoPayment: async (amountUsdc): Promise<ArcPaymentProof> => ({
          payer: PAYER_ADDR,
          recipient: PAYER_ADDR,
          amountUsdc,
          txHash: "0x" + "9".repeat(64),
          blockNumber: 125,
          blockHash: "0x" + "2".repeat(64),
          explorerUrl: "https://testnet.arcscan.app/tx/0x" + "9".repeat(64),
          sponsored: true,
        }),
      };
      const fakeMorse: IMorseWalrusService = {
        isConfigured: () => false,
        getStatus: async () => ({
          configured: false,
          mode: "local_staged",
          network: "testnet",
          publicationId: null,
          publisherCapId: null,
          suiAddress: null,
          collections: ["pools", "pulls", "vaults"],
        }),
        bootstrapPublication: async () => ({
          publicationId: "0x1",
          publisherCapId: "0x2",
          collections: [],
          txDigests: [],
        }),
        sealEntry: async (col, name, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: name,
          entryId: null,
          revision: 0,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        revealEntryDirect: async (col, _id, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: "reveal",
          entryId: null,
          revision: 1,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        publishPublicEntry: async (col, name, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: name,
          entryId: null,
          revision: 0,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        verifyEntryLive: async (_c, _i, expectedSha256) => ({
          verified: false,
          source: "local_staged",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
        }),
      };

      const store = new SealPackStore({
        arc: fakeArc,
        morse: fakeMorse,
        stateFilePath: join(tmp, "state.json"),
        disableOutboxTimer: true,
      });
      const { app } = createApp({ store, requireWalletAuth: true });
      const server = app.listen(0, "127.0.0.1");
      const port = (server.address() as { port: number }).port;
      try {
        // Unauthenticated paid rip MUST return 401 WALLET_AUTH_REQUIRED
        const unauthRes = await localJsonPost(port, "/api/packs/rip", {
          machineId: "spark",
          playerWallet: PAYER_ADDR,
          txHash: TX_HASH,
          quantity: 1,
        });
        expect(unauthRes.status).toBe(401);
        expect(unauthRes.json.code).toBe("WALLET_AUTH_REQUIRED");

        // Unauthenticated paid gift MUST return 401 WALLET_AUTH_REQUIRED
        const unauthGift = await localJsonPost(port, "/api/gifts", {
          machineId: "spark",
          quantity: 1,
          senderWallet: PAYER_ADDR,
          recipientWallet: OTHER_ADDR,
          txHash: TX_HASH,
        });
        expect(unauthGift.status).toBe(401);
        expect(unauthGift.json.code).toBe("WALLET_AUTH_REQUIRED");

        // Sign in as PAYER_ADDR via /api/auth/nonce + /api/auth/verify
        const nonceRes = await localJsonPost(port, "/api/auth/nonce", { wallet: PAYER_ADDR });
        const nonceJson = nonceRes.json as { nonce: string; message: string };
        const sig = await PAYER_ACCT.signMessage({ message: nonceJson.message });
        const verifyRes = await localJsonPost(port, "/api/auth/verify", {
          wallet: PAYER_ADDR,
          nonce: nonceJson.nonce,
          signature: sig,
        });
        const { token } = verifyRes.json as { token: string };

        // Authenticated as PAYER_ADDR trying to spoof OTHER_ADDR -> 403 WALLET_MISMATCH
        const mismatchRes = await localJsonPost(
          port,
          "/api/packs/rip",
          {
            machineId: "spark",
            playerWallet: OTHER_ADDR,
            txHash: TX_HASH,
            quantity: 1,
          },
          { authorization: `Bearer ${token}` },
        );
        expect(mismatchRes.status).toBe(403);
        expect(mismatchRes.json.code).toBe("WALLET_MISMATCH");

        // Authenticated as PAYER_ADDR with matching playerWallet -> 200 OK
        const okRes = await localJsonPost(
          port,
          "/api/packs/rip",
          {
            machineId: "spark",
            playerWallet: PAYER_ADDR,
            txHash: TX_HASH,
            quantity: 1,
          },
          { authorization: `Bearer ${token}` },
        );
        expect(okRes.status).toBe(200);
      } finally {
        server.close();
        await store.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("#3: Grail Vault winner entropy mixes secret vault.salt so closer cannot precompute outcome", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "sealpack-audit-vault-"));
    try {
      const fixedBlockHash = "0x" + "5".repeat(64);
      let vaultTargetAmount = 4.5;
      const fakeArc: IArcUsdcService = {
        getTreasuryAddress: () => PAYER_ADDR,
        getTreasuryInfo: async () => ({
          chainId: 5042002,
          chainName: "Arc Testnet",
          usdcAddress: "0x3600000000000000000000000000000000000000",
          explorerUrl: "https://testnet.arcscan.app",
          faucetUrl: "https://faucet.circle.com",
          treasuryAddress: PAYER_ADDR,
          treasuryBalanceUsdc: 100,
          sponsoredDemoAvailable: false,
        }),
        verifyInboundPayment: async (txHash, _min, expectedPayer): Promise<ArcPaymentProof> => ({
          payer: expectedPayer || PAYER_ADDR,
          recipient: ROUTER_ADDR,
          amountUsdc: vaultTargetAmount,
          txHash,
          blockNumber: 200,
          blockHash: fixedBlockHash,
          explorerUrl: "https://testnet.arcscan.app/tx/" + txHash,
          sponsored: false,
        }),
        executeBuybackPayout: async () => ({
          txHash: TX_HASH,
          explorerUrl: "",
          amountUsdc: 1,
          recipient: PAYER_ADDR,
          blockNumber: 201,
        }),
        executeSponsoredDemoPayment: async () => {
          throw new Error("not used");
        },
      };
      const fakeMorse: IMorseWalrusService = {
        isConfigured: () => false,
        getStatus: async () => ({
          configured: false,
          mode: "local_staged",
          network: "testnet",
          publicationId: null,
          publisherCapId: null,
          suiAddress: null,
          collections: [],
        }),
        bootstrapPublication: async () => ({ publicationId: "0x1", publisherCapId: "0x2", collections: [], txDigests: [] }),
        sealEntry: async (col, name, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: name,
          entryId: null,
          revision: 0,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        revealEntryDirect: async (col, _id, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: "reveal",
          entryId: null,
          revision: 1,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        publishPublicEntry: async (col, name, payload) => ({
          mode: "local_staged",
          collection: col,
          entryName: name,
          entryId: null,
          revision: 0,
          blobId: null,
          contentSha256: sha256Hex(canonicalJson(payload)),
          sealedAt: new Date().toISOString(),
        }),
        verifyEntryLive: async (_c, _i, expectedSha256) => ({
          verified: false,
          source: "local_staged",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
        }),
      };

      const store = new SealPackStore({
        arc: fakeArc,
        morse: fakeMorse,
        stateFilePath: join(tmp, "state.json"),
        disableOutboxTimer: true,
      });
      await store.ensureInitialized();
      const vaults = await store.getVaults();
      const vaultId = vaults.activeVault.vaultId;
      vaultTargetAmount = vaults.activeVault.targetUsdc;
      const revealed = await store.contributeVault({
        vaultId,
        contributorWallet: PAYER_ADDR,
        txHash: TX_HASH,
        amountUsdc: vaults.activeVault.targetUsdc,
      });
      expect(revealed.status).toBe("REVEALED");

      const col = await store.getCollection(PAYER_ADDR);
      const prizePull = col.items.find((p) => p.poolId === vaultId);
      expect(prizePull).toBeTruthy();
      expect(prizePull!.salt).toBeTruthy();
      const totalScaled = Math.round(revealed.fundedUsdc * 10000);
      const publicOnlyEntropy = sha256Hex(`${TX_HASH}:${fixedBlockHash}:${vaultId}:${totalScaled}`);
      const saltedEntropy = sha256Hex(`${prizePull!.salt}:${TX_HASH}:${fixedBlockHash}:${vaultId}:${totalScaled}`);
      expect(prizePull!.entropyDigest).toBe(saltedEntropy);
      expect(prizePull!.entropyDigest).not.toBe(publicOnlyEntropy);
      await store.close();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("#4: reconcilePayoutTransaction returns FAILED when confirmed nonce passed tx nonce with no receipt, UNKNOWN otherwise", async () => {
    const baseCfg = getNetworkConfig("testnet");
    const svc = new ArcUsdcService({
      ...baseCfg,
      arc: { ...baseCfg.arc, treasuryPrivateKey: PAYER_PK },
    });

    // Case A: no receipt AND confirmed latest nonce (11) > tx nonce (10) -> FAILED (superseded!)
    (svc as unknown as { publicClient: unknown }).publicClient = {
      async getTransactionReceipt() {
        throw new Error("Transaction receipt could not be found");
      },
      async getTransactionCount() {
        return 11;
      },
    };
    const resFailed = await svc.reconcilePayoutTransaction({
      txHash: TX_HASH,
      toAddress: OTHER_ADDR,
      valueAtomic: "100000",
      nonce: 10,
      fromAddress: PAYER_ADDR,
    });
    expect(resFailed.outcome).toBe("FAILED");
    expect(resFailed.reason).toMatch(/passed tx nonce/i);

    // Case B: no receipt AND confirmed latest nonce (10) <= tx nonce (10) -> UNKNOWN (still pending!)
    (svc as unknown as { publicClient: unknown }).publicClient = {
      async getTransactionReceipt() {
        throw new Error("Transaction receipt could not be found");
      },
      async getTransactionCount() {
        return 10;
      },
    };
    const resUnknown = await svc.reconcilePayoutTransaction({
      txHash: TX_HASH,
      toAddress: OTHER_ADDR,
      valueAtomic: "100000",
      nonce: 10,
      fromAddress: PAYER_ADDR,
    });
    expect(resUnknown.outcome).toBe("UNKNOWN");
  });

  it("#6: OutboxWorker retries instead of completing when live Morse degrades to local_staged", async () => {
    const payload = { pullId: "pull_1", ok: true };
    const sha = sha256Hex(canonicalJson(payload));
    const job: OutboxJobRecord = {
      jobId: "job_test_walrus_1",
      jobType: "ANCHOR_WALRUS_REVEAL",
      idempotencyKey: "test:1",
      status: "PROCESSING",
      payload: {
        cardInstanceIds: ["pull_1"],
        collection: "pulls",
        entryName: "pull_1",
        receiptContentSha256: sha,
        receiptPayload: payload,
      },
      attempts: 1,
      maxAttempts: 5,
      lastError: null,
    };

    let completed = false;
    let retriedError = "";

    const mockRepo = {
      kind: "postgres" as const,
      claimNextOutboxJob: async () => job,
      completeOutboxJob: async () => {
        completed = true;
      },
      retryOrFailOutboxJob: async (_id: string, err: string) => {
        retriedError = err;
      },
      recordWalrusProofAnchored: async () => [],
    } as unknown as IStateRepository;

    const degradedLiveMorse: IMorseWalrusService = {
      isConfigured: () => true,
      getStatus: async () => ({
        configured: true,
        mode: "live_walrus_morse",
        network: "testnet",
        publicationId: "0x1",
        publisherCapId: "0x2",
        suiAddress: "0x3",
        collections: [],
      }),
      bootstrapPublication: async () => ({ publicationId: "0x1", publisherCapId: "0x2", collections: [], txDigests: [] }),
      sealEntry: async (col, name) => ({
        mode: "local_staged",
        collection: col,
        entryName: name,
        entryId: null,
        revision: 0,
        blobId: null,
        contentSha256: sha,
        sealedAt: new Date().toISOString(),
      }),
      revealEntryDirect: async (col) => ({
        mode: "local_staged",
        collection: col,
        entryName: "x",
        entryId: null,
        revision: 1,
        blobId: null,
        contentSha256: sha,
        sealedAt: new Date().toISOString(),
      }),
      publishPublicEntry: async (col, name) => ({
        mode: "local_staged",
        collection: col,
        entryName: name,
        entryId: null,
        revision: 0,
        blobId: null,
        contentSha256: sha,
        sealedAt: new Date().toISOString(),
      }),
      verifyEntryLive: async () => ({
        verified: false,
        source: "local_staged",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256: sha,
        sha256Match: false,
        encrypted: false,
        payload: null,
      }),
    };

    const worker = new OutboxWorker(
      mockRepo,
      {} as IArcUsdcService,
      degradedLiveMorse,
      { buildBuybackPayload: () => { throw new Error("unused"); } },
    );

    await worker.processNextJob();
    expect(completed).toBe(false);
    expect(retriedError).toMatch(/degraded to local_staged/i);
  });

  it("#8: cancelling a real-USDC gift refunds the sender on-chain, while cancelling a sponsored gift never pays real USDC", async () => {
    let refundCalledWith: { orderId: string; reason: string } | null = null;
    let buybackRefundCalled = false;

    const realOrderId = keccak256(stringToBytes("gift-order-real"));
    let currentGift = {
      giftId: "gift_real_1",
      machineId: "spark" as const,
      quantity: 3 as const,
      totalCostUsdc: 0.3,
      senderWallet: PAYER_ADDR.toLowerCase(),
      recipientWallet: OTHER_ADDR.toLowerCase(),
      message: null,
      arcTxHash: TX_HASH,
      arcBlockNumber: 1,
      arcExplorerUrl: "https://testnet.arcscan.app/tx/" + TX_HASH,
      orderId: realOrderId,
      sponsored: false,
      status: "PENDING" as const,
      claimedByWallet: null,
      expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      claimedAt: null,
      openedAt: null,
      cancelledAt: null,
      revealedCards: [],
      receiptContentSha256: null,
      walrusBlobId: null,
      walrusBlobSha256: null,
      walrusUrl: null,
      createdAt: new Date().toISOString(),
    };

    const mockRepo = {
      kind: "postgres" as const,
      init: async () => {},
      loadState: async () => null,
      saveFullState: async () => {},
      saveState: async () => {},
      savePool: async () => {},
      saveRipResult: async () => {},
      updatePulls: async () => {},
      saveVaultContribution: async () => {},
      rotateVault: async () => {},
      getHealth: async () => ({ backend: "postgres" as const, ok: true, counts: { pools: 3, pulls: 0, usedTxHashes: 0, vaults: 1 } }),
      close: async () => {},
      getGiftDetail: async () => currentGift,
      cancelGiftPack: async () => {
        currentGift = { ...currentGift, status: "CANCELLED" as unknown as "PENDING" };
        return { orderId: currentGift.orderId, sponsored: currentGift.sponsored };
      },
      completeVaultSettlementJob: async () => {},
    } as unknown as IStateRepository;

    const mockArc: IArcUsdcService = {
      getTreasuryAddress: () => PAYER_ADDR,
      getVaultRouterAddress: () => ROUTER_ADDR,
      getTreasuryInfo: async () => ({
        chainId: 5042002,
        chainName: "Arc Testnet",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        explorerUrl: "https://testnet.arcscan.app",
        faucetUrl: "https://faucet.circle.com",
        treasuryAddress: PAYER_ADDR,
        treasuryBalanceUsdc: 100,
        sponsoredDemoAvailable: true,
      }),
      verifyInboundPayment: async () => {
        throw new Error("unused");
      },
      getEscrowedOrderStatus: async () => ({ status: 1, refundAfter: Math.floor(Date.now() / 1000) + 3000, payer: PAYER_ADDR }),
      relayerRefundOrder: async (orderId, reason) => {
        refundCalledWith = { orderId, reason };
        return { txHash: "0x" + "7".repeat(64) };
      },
      executeBuybackPayout: async () => {
        buybackRefundCalled = true;
        return { txHash: TX_HASH, explorerUrl: "", amountUsdc: 0.3, recipient: PAYER_ADDR, blockNumber: 2 };
      },
      executeSponsoredDemoPayment: async () => {
        throw new Error("unused");
      },
    };
    const fakeMorse: IMorseWalrusService = {
      isConfigured: () => false,
      getStatus: async () => ({
        configured: false,
        mode: "local_staged",
        network: "testnet",
        publicationId: null,
        publisherCapId: null,
        suiAddress: null,
        collections: [],
      }),
      bootstrapPublication: async () => ({ publicationId: "0x1", publisherCapId: "0x2", collections: [], txDigests: [] }),
      sealEntry: async (col, name, payload) => ({
        mode: "local_staged",
        collection: col,
        entryName: name,
        entryId: null,
        revision: 0,
        blobId: null,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      }),
      revealEntryDirect: async (col, _id, payload) => ({
        mode: "local_staged",
        collection: col,
        entryName: "r",
        entryId: null,
        revision: 1,
        blobId: null,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      }),
      publishPublicEntry: async (col, name, payload) => ({
        mode: "local_staged",
        collection: col,
        entryName: name,
        entryId: null,
        revision: 0,
        blobId: null,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      }),
      verifyEntryLive: async () => ({
        verified: false,
        source: "local_staged",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256: "",
        sha256Match: false,
        encrypted: false,
        payload: null,
      }),
    };

    const store = new SealPackStore({ arc: mockArc, morse: fakeMorse, repo: mockRepo, disableOutboxTimer: true });
    await store.cancelGiftPack({ giftId: "gift_real_1", senderWallet: PAYER_ADDR });
    expect(refundCalledWith).not.toBeNull();
    expect(refundCalledWith!.orderId).toBe(realOrderId);
    expect(buybackRefundCalled).toBe(false);

    // Sponsored gift cancel must NOT call relayerRefundOrder or executeBuybackPayout
    refundCalledWith = null;
    currentGift = { ...currentGift, giftId: "gift_spon_1", sponsored: true, orderId: null as unknown as `0x${string}`, status: "PENDING" };
    await store.cancelGiftPack({ giftId: "gift_spon_1", senderWallet: PAYER_ADDR });
    expect(refundCalledWith).toBeNull();
    expect(buybackRefundCalled).toBe(false);
    await store.close();
  });
});
