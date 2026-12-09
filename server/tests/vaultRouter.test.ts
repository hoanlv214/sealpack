import { afterEach, describe, expect, it } from "bun:test";
import net, { type AddressInfo } from "node:net";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  keccak256,
  stringToBytes,
} from "viem";
import { getNetworkConfig } from "../src/config.js";
import { SEALPACK_VAULT_ROUTER_ABI } from "../src/contracts/SealPackVaultRouterArtifact.js";
import { createApp } from "../src/index.js";
import { ArcUsdcService } from "../src/services/arcUsdc.js";

const ROUTER_ADDR = "0xe0c656c83c4e194121ac7379ddb6ab5beff981e1" as const;
const PAYER_ADDR = "0x1111111111111111111111111111111111111111" as const;
const RECIPIENT_ADDR = "0x2222222222222222222222222222222222222222" as const;
const TEST_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as const;
const TX_HASH =
  "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" as const;

function loopbackGet(port: number, path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const req = `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`;
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => socket.write(req));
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
      const isChunked = restLines.some((l) => l.toLowerCase().includes("transfer-encoding: chunked"));
      if (isChunked) {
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

describe("SealPackVaultRouter backend integration", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles.splice(0)) {
      rmSync(f, { force: true });
    }
  });

  it("verifyInboundPayment parses OrderEscrowed from vaultRouterAddress and rejects plain EOA transfers when router is configured", async () => {
    const baseCfg = getNetworkConfig("testnet");
    const svc = new ArcUsdcService({
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        treasuryPrivateKey: TEST_PK,
        vaultRouterContractAddress: ROUTER_ADDR,
      },
    });

    const orderId = keccak256(stringToBytes("order-1"));
    const refId = keccak256(stringToBytes("pool-spark-1"));
    const walrusCommit = keccak256(stringToBytes("walrus-seal-0"));
    const topics = encodeEventTopics({
      abi: SEALPACK_VAULT_ROUTER_ABI,
      eventName: "OrderEscrowed",
      args: {
        orderId,
        kind: 0,
        payer: PAYER_ADDR,
      },
    }) as [`0x${string}`, ...`0x${string}`[]];
    const futureRefundAfter = BigInt(Math.floor(Date.now() / 1000) + 3600);
    const data = encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "uint8" },
        { type: "uint8" },
        { type: "bytes32" },
        { type: "bytes32" },
        { type: "uint64" },
      ],
      [300_000n, 0, 3, refId, walrusCommit, futureRefundAfter],
    );

    // Stub RPC receipt + live getOrder() returning PENDING status
    (svc as unknown as { publicClient: unknown }).publicClient = {
      async waitForTransactionReceipt() {
        return {
          status: "success",
          from: PAYER_ADDR,
          blockNumber: 76400400n,
          blockHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          logs: [
            {
              address: ROUTER_ADDR,
              topics,
              data,
            },
          ],
        };
      },
      async readContract() {
        return {
          payer: PAYER_ADDR,
          kind: 0,
          status: 1, // PENDING
          paidNative: true,
          machineId: 0,
          packCount: 3,
          amountUsdc6: 300_000n,
          refundAfter: futureRefundAfter,
          refId,
          walrusCommitHash: walrusCommit,
          recipient: "0x0000000000000000000000000000000000000000",
        };
      },
    };

    const proof = await svc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR);
    expect(proof.paymentRail).toBe("VAULT_ROUTER");
    expect(proof.recipient).toBe(ROUTER_ADDR);
    expect(proof.payer).toBe(PAYER_ADDR);
    expect(proof.amountUsdc).toBe(0.3);
    expect(proof.orderId).toBe(orderId);
    expect(proof.orderKind).toBe(0);

    // Direct ERC-20 transfer to treasury without OrderEscrowed must fail closed when router is enabled
    (svc as unknown as { publicClient: unknown }).publicClient = {
      async waitForTransactionReceipt() {
        return {
          status: "success",
          from: PAYER_ADDR,
          blockNumber: 76400401n,
          blockHash: "0xcccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
          logs: [
            {
              address: baseCfg.arc.usdcAddress,
              topics: [],
              data: "0x",
            },
          ],
        };
      },
    };

    await expect(svc.verifyInboundPayment(TX_HASH, 0.3, PAYER_ADDR)).rejects.toThrow(
      /did not emit a valid SealPackVaultRouter OrderEscrowed/i,
    );
  });

  it("prepareSignedBuybackTransfer encodes SealPackVaultRouter.executeBuyback targeting vaultRouterAddress", async () => {
    const baseCfg = getNetworkConfig("testnet");
    const svc = new ArcUsdcService({
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        treasuryPrivateKey: TEST_PK,
        vaultRouterContractAddress: ROUTER_ADDR,
      },
    });

    let capturedTo = "";
    let capturedData = "0x" as `0x${string}`;
    (svc as unknown as { publicClient: unknown }).publicClient = {
      async prepareTransactionRequest(req: {
        account: { address: `0x${string}` };
        to: `0x${string}`;
        data: `0x${string}`;
        nonce: number;
      }) {
        capturedTo = req.to;
        capturedData = req.data;
        return {
          to: req.to,
          data: req.data,
          value: 0n,
          nonce: req.nonce,
          chainId: baseCfg.arc.chainId,
          gas: 180_000n,
          maxFeePerGas: 1_000_000_000n,
          maxPriorityFeePerGas: 1_000_000_000n,
          type: "eip1559" as const,
        };
      },
    };

    const payoutId = "payout_unit_123";
    const walrusDigest = "deadbeef".repeat(8);
    const signed = await svc.prepareSignedBuybackTransfer({
      toAddress: RECIPIENT_ADDR,
      amountUsdc: 0.45,
      nonce: 7,
      payoutId,
      walrusRevealSha256: walrusDigest,
    });

    expect(capturedTo.toLowerCase()).toBe(ROUTER_ADDR.toLowerCase());
    expect(signed.valueAtomic).toBe("450000");

    const decoded = decodeFunctionData({
      abi: SEALPACK_VAULT_ROUTER_ABI,
      data: capturedData,
    });
    expect(decoded.functionName).toBe("executeBuyback");
    expect(decoded.args[0]).toBe(keccak256(stringToBytes(payoutId)));
    expect((decoded.args[1] as string).toLowerCase()).toBe(RECIPIENT_ADDR.toLowerCase());
    expect(decoded.args[2]).toBe(450_000n);
    expect(decoded.args[3]).toBe(`0x${walrusDigest}`);
  });

  it("GET /api/config exposes testnet vaultRouterAddress while keeping mainnet null", async () => {
    const tmpTestnet = resolve(tmpdir(), `sealpack-vr-test-${Date.now()}.json`);
    const tmpMainnet = resolve(tmpdir(), `sealpack-vr-main-${Date.now()}.json`);
    tempFiles.push(tmpTestnet, tmpMainnet);

    const testCfg = getNetworkConfig("testnet");
    const mainCfg = getNetworkConfig("mainnet");
    const { app } = createApp({
      networkContexts: {
        testnet: {
          ...({} as never),
          networkId: "testnet",
          config: { ...testCfg, storage: { ...testCfg.storage, stateFilePath: tmpTestnet } },
          arc: {
            getTreasuryAddress: () => "0xf5987818EBBEe812EB730B6a395d66e664412cf5",
            getTreasuryInfo: async () => ({
              chainId: testCfg.arc.chainId,
              chainName: testCfg.arc.chainName,
              usdcAddress: testCfg.arc.usdcAddress,
              explorerUrl: testCfg.arc.explorerUrl,
              faucetUrl: testCfg.arc.faucetUrl || "",
              treasuryAddress: "0xf5987818EBBEe812EB730B6a395d66e664412cf5",
              treasuryBalanceUsdc: 20,
              sponsoredDemoAvailable: false,
            }),
            verifyInboundPayment: async () => {
              throw new Error("unused");
            },
            executeBuybackPayout: async () => {
              throw new Error("unused");
            },
            executeSponsoredDemoPayment: async () => {
              throw new Error("unused");
            },
          },
          morse: {
            getStatus: async () => ({} as never),
            bootstrapPublication: async () => ({} as never),
            sealEntry: async () => ({} as never),
            revealEntryDirect: async () => ({} as never),
            publishPublicEntry: async () => ({} as never),
            verifyEntryBlob: async () => ({} as never),
          },
          slabNft: {
            getContractInfo: () => ({
              enabled: true,
              contractAddress: "0x05b312154c4763e46934fb1e1e2449833dea5d8f",
              standard: "ERC-721",
              blockchainName: testCfg.arc.chainName,
              chainId: testCfg.arc.chainId,
              vaultCustodian: "0xf5987818ebbee812eb730b6a395d66e664412cf5",
              contractExplorerUrl: null,
            }),
            getPendingNonce: async () => 0,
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
          },
          store: {} as never,
          walletAuth: {} as never,
          geminiScout: {} as never,
        },
        mainnet: {
          ...({} as never),
          networkId: "mainnet",
          config: { ...mainCfg, storage: { ...mainCfg.storage, stateFilePath: tmpMainnet } },
          arc: {
            getTreasuryAddress: () => "0x0000000000000000000000000000000000000000",
            getTreasuryInfo: async () => ({} as never),
            verifyInboundPayment: async () => {
              throw new Error("unused");
            },
            executeBuybackPayout: async () => {
              throw new Error("unused");
            },
            executeSponsoredDemoPayment: async () => {
              throw new Error("unused");
            },
          },
          morse: {} as never,
          slabNft: {
            getContractInfo: () => ({
              enabled: false,
              contractAddress: null,
              standard: "ERC-721",
              blockchainName: mainCfg.arc.chainName,
              chainId: mainCfg.arc.chainId,
              vaultCustodian: null,
              contractExplorerUrl: null,
            }),
            getPendingNonce: async () => 0,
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
          },
          store: {} as never,
          walletAuth: {} as never,
          geminiScout: {} as never,
        },
      },
    });

    const srv = app.listen(0, "127.0.0.1");
    try {
      const addr = srv.address() as AddressInfo;
      const res = await loopbackGet(addr.port, "/api/config");
      expect(res.status).toBe(200);
      const parsed = JSON.parse(res.text);
      expect(parsed.networks.testnet.arc.vaultRouterAddress).toBe(ROUTER_ADDR);
      expect(parsed.networks.testnet.ready.vaultRouterConfigured).toBe(true);
      expect(parsed.networks.mainnet.arc.vaultRouterAddress).toBeNull();
      expect(parsed.networks.mainnet.ready.vaultRouterConfigured).toBe(false);
    } finally {
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });
});
