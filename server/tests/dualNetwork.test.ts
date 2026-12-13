import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { getNetworkConfig, toPublicNetworkConfig, type NetworkId, type NetworkRuntimeConfig } from "../src/config.js";
import { createApp, type NetworkRuntimeContext } from "../src/index.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

function loopbackRequest(opts: {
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
      const headers: Record<string, string> = {};
      for (const line of restLines) {
        const colon = line.indexOf(":");
        if (colon > 0) {
          headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
        }
      }
      if ((headers["transfer-encoding"] || "").toLowerCase().includes("chunked")) {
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

function makeTempStatePath(netId: NetworkId) {
  return resolve(tmpdir(), `sealpack-dual-${netId}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

function makeIsolatedNetworkContext(
  networkId: NetworkId,
  stateFilePath: string,
  enabledOverride?: boolean,
): NetworkRuntimeContext {
  const baseCfg = getNetworkConfig(networkId);
  const netCfg: NetworkRuntimeConfig = {
    ...baseCfg,
    enabled: enabledOverride ?? baseCfg.enabled,
    statusLabel:
      (enabledOverride ?? baseCfg.enabled) ? "Live" : "Coming Soon · Security Audit",
    arc: {
      ...baseCfg.arc,
      treasuryPrivateKey: "",
      slabContractAddress: "",
      allowPublicSponsoredDemo: !baseCfg.isMainnet,
    },
    morse: {
      ...baseCfg.morse,
      network: networkId,
      aggregatorUrl:
        networkId === "mainnet"
          ? "https://aggregator.walrus-mainnet.walrus.space"
          : "https://aggregator.walrus-testnet.walrus.space",
      suiExplorerUrl:
        networkId === "mainnet" ? "https://suiscan.xyz/mainnet" : "https://suiscan.xyz/testnet",
      privateKey: "",
    },
    storage: {
      databaseUrl: "",
      databaseUrlUnpooled: "",
      stateFilePath,
    },
  };

  let entryCounter = 0;
  const treasuryAddress =
    networkId === "mainnet"
      ? "0x1111111111111111111111111111111111111111"
      : "0x2222222222222222222222222222222222222222";

  const mockArc: IArcUsdcService = {
    getTreasuryAddress: () => treasuryAddress,
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: netCfg.arc.chainId,
        chainName: netCfg.arc.chainName,
        usdcAddress: netCfg.arc.usdcAddress,
        explorerUrl: netCfg.arc.explorerUrl,
        faucetUrl: netCfg.arc.faucetUrl || "",
        treasuryAddress,
        treasuryBalanceUsdc: networkId === "mainnet" ? 5 : 25,
        sponsoredDemoAvailable: !netCfg.isMainnet,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> {
      return {
        payer: expectedPayer || "0x3333333333333333333333333333333333333333",
        recipient: treasuryAddress,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: networkId === "mainnet" ? 9001 : 1001,
        blockHash: `0x${networkId === "mainnet" ? "aa" : "bb"}${"0".repeat(62)}`,
        explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc): Promise<ArcPayoutReceipt> {
      const txHash = `0x${networkId === "mainnet" ? "cc" : "dd"}${"0".repeat(62)}`;
      return {
        txHash,
        explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 1,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc): Promise<ArcPaymentProof> {
      if (netCfg.isMainnet) {
        throw new Error("Sponsored demo disabled on mainnet");
      }
      const txHash = `0x${sha256Hex(`${networkId}:${amountUsdc}:${Date.now()}`)}`;
      return {
        payer: treasuryAddress,
        recipient: treasuryAddress,
        amountUsdc,
        txHash,
        blockNumber: 1002,
        blockHash: `0x${sha256Hex(txHash)}`,
        explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
        sponsored: true,
      };
    },
  };

  const mockMorse: IMorseWalrusService = {
    async getStatus(): Promise<MorseStatus> {
      return {
        network: netCfg.morse.network,
        rpcUrl: `https://fullnode.${netCfg.morse.network}.sui.io:443`,
        rpcConnected: true,
        chainIdentifier: `${netCfg.morse.network}-chain`,
        sdkVersion: "0.11.0",
        morsePackageId: `0xmockpkg_${networkId}`,
        aggregatorUrl: netCfg.morse.aggregatorUrl,
        suiExplorerUrl: netCfg.morse.suiExplorerUrl,
        publicationSlug: netCfg.morse.publicationSlug,
        publicationId: `0xmockpub_${networkId}`,
        publisherCapId: `0xmockcap_${networkId}`,
        suiAddress: `0xmocksui_${networkId}`,
        suiBalanceMist: "1000000000",
        walBalance: "1000000000",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        liveReady: true,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: `0xmockpub_${networkId}`,
        publisherCapId: `0xmockcap_${networkId}`,
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        txDigests: [`mock-digest-${networkId}`],
      };
    },
    async sealEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      return {
        mode: "live_walrus_morse",
        publicationSlug: netCfg.morse.publicationSlug,
        publicationId: `0xmockpub_${networkId}`,
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob_${networkId}_${eid}`,
        walrusUrl: `${netCfg.morse.aggregatorUrl}/v1/blobs/blob_${networkId}_${eid}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
      return {
        mode: "live_walrus_morse",
        publicationSlug: netCfg.morse.publicationSlug,
        publicationId: `0xmockpub_${networkId}`,
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob_${networkId}_${entryId}_rev`,
        walrusUrl: `${netCfg.morse.aggregatorUrl}/v1/blobs/blob_${networkId}_${entryId}_rev`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      return {
        mode: "live_walrus_morse",
        publicationSlug: netCfg.morse.publicationSlug,
        publicationId: `0xmockpub_${networkId}`,
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob_${networkId}_${eid}`,
        walrusUrl: `${netCfg.morse.aggregatorUrl}/v1/blobs/blob_${networkId}_${eid}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(): Promise<WalrusReadVerification> {
      return {
        verified: false,
        source: "mock",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256: "",
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    },
  };

  const mockSlabNft: IArcSlabNftService = {
    getContractInfo(): SlabContractInfo {
      return {
        enabled: false,
        contractAddress: null,
        standard: "ERC-721",
        blockchainName: netCfg.arc.chainName,
        chainId: netCfg.arc.chainId,
        vaultCustodian: null,
        contractExplorerUrl: null,
      };
    },
    getPendingNonce: async () => 0,
    mintVaultedSlab: async () => {
      throw new Error("Mock disabled");
    },
    withdrawSlabToWallet: async () => {
      throw new Error("Mock disabled");
    },
    burnVaultedSlab: async () => {
      throw new Error("Mock disabled");
    },
    verifyOnChainOwner: async () => {
      throw new Error("Mock disabled");
    },
  };

  const store = new SealPackStore({
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlabNft,
    stateFilePath,
    networkConfig: netCfg,
    disableOutboxTimer: true,
  });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId);
  const geminiScout = new GeminiScoutService({ store });

  return {
    networkId,
    config: netCfg,
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlabNft,
    store,
    walletAuth,
    geminiScout,
  };
}

describe("Parallel Dual-Network Configuration & Isolation", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles.splice(0, tempFiles.length)) {
      rmSync(f, { force: true });
    }
  });

  it("enforces fail-closed 503 MAINNET_COMING_SOON when mainnet is disabled by default", async () => {
    const testPath = makeTempStatePath("testnet");
    const mainPath = makeTempStatePath("mainnet");
    tempFiles.push(testPath, mainPath);

    const testnetCtx = makeIsolatedNetworkContext("testnet", testPath, true);
    const mainnetCtx = makeIsolatedNetworkContext("mainnet", mainPath, false);

    const { app } = createApp({
      requireWalletAuth: false,
      defaultNetwork: "testnet",
      networkContexts: {
        testnet: testnetCtx,
        mainnet: mainnetCtx,
      },
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });

    try {
      const addr = server.address() as AddressInfo;
      const cfgRes = await loopbackRequest({ port: addr.port, path: "/api/config" });
      expect(cfgRes.status).toBe(200);
      const cfgJson = JSON.parse(cfgRes.text) as Record<string, any>;
      expect(cfgJson.networks.testnet.enabled).toBe(true);
      expect(cfgJson.networks.mainnet.enabled).toBe(false);
      expect(cfgJson.networks.mainnet.statusLabel).toContain("Coming Soon");

      const mainnetHealth = await loopbackRequest({
        port: addr.port,
        path: "/api/health",
        headers: { "X-SealPack-Network": "mainnet" },
      });
      expect(mainnetHealth.status).toBe(503);
      expect(JSON.parse(mainnetHealth.text).code).toBe("MAINNET_COMING_SOON");
    } finally {
      server.close();
      await testnetCtx.store.close();
      await mainnetCtx.store.close();
    }
  });

  it("serves both testnet and mainnet via /api/config without secret leakage and isolates state when enabled", async () => {
    const testPath = makeTempStatePath("testnet");
    const mainPath = makeTempStatePath("mainnet");
    tempFiles.push(testPath, mainPath);

    const testnetCtx = makeIsolatedNetworkContext("testnet", testPath, true);
    const mainnetCtx = makeIsolatedNetworkContext("mainnet", mainPath, true);

    const { app } = createApp({
      requireWalletAuth: false,
      defaultNetwork: "testnet",
      networkContexts: {
        testnet: testnetCtx,
        mainnet: mainnetCtx,
      },
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });

    try {
      const addr = server.address() as AddressInfo;

      // 1. /api/config returns both networks and zero secret fields
      const cfgRes = await loopbackRequest({ port: addr.port, path: "/api/config" });
      expect(cfgRes.status).toBe(200);
      const cfgJson = JSON.parse(cfgRes.text) as Record<string, any>;
      expect(cfgJson.ok).toBe(true);
      expect(cfgJson.defaultNetwork).toBe("testnet");
      expect(cfgJson.networks.testnet.arc.chainId).toBe(5042002);
      expect(cfgJson.networks.testnet.arc.faucetUrl).toBe("https://faucet.circle.com");
      expect(cfgJson.networks.testnet.walrus.network).toBe(
        getNetworkConfig("testnet").morse.network,
      );
      expect(cfgJson.networks.mainnet.arc.chainId).toBe(5042);
      expect(cfgJson.networks.mainnet.arc.faucetUrl).toBeNull();
      expect(cfgJson.networks.mainnet.walrus.network).toBe("mainnet");
      expect(cfgRes.text).not.toContain("treasuryPrivateKey");
      expect(cfgRes.text).not.toContain("databaseUrl");
      expect(cfgRes.text).not.toContain("sealApiKey");

      // 2. X-SealPack-Network routes cleanly to testnet vs mainnet
      const healthTest = await loopbackRequest({
        port: addr.port,
        path: "/api/health",
        headers: { "X-SealPack-Network": "testnet" },
      });
      expect(healthTest.status).toBe(200);
      const healthTestJson = JSON.parse(healthTest.text) as Record<string, any>;
      expect(healthTestJson.network).toBe("testnet");
      expect(healthTestJson.treasury.chainId).toBe(5042002);
      expect(healthTestJson.morse.network).toBe("testnet");

      const healthMain = await loopbackRequest({
        port: addr.port,
        path: "/api/health",
        headers: { "X-SealPack-Network": "mainnet" },
      });
      expect(healthMain.status).toBe(200);
      const healthMainJson = JSON.parse(healthMain.text) as Record<string, any>;
      expect(healthMainJson.network).toBe("mainnet");
      expect(healthMainJson.treasury.chainId).toBe(5042);
      expect(healthMainJson.morse.network).toBe("mainnet");

      // 3. Invalid X-SealPack-Network returns 400
      const invalidRes = await loopbackRequest({
        port: addr.port,
        path: "/api/health",
        headers: { "X-SealPack-Network": "devnet" },
      });
      expect(invalidRes.status).toBe(400);
      expect(JSON.parse(invalidRes.text).code).toBe("INVALID_NETWORK");

      // 4. Sponsored demo mutations are hard-blocked on mainnet (403)
      const sponsoredBody = JSON.stringify({
        machineId: "spark",
        playerWallet: "0x4444444444444444444444444444444444444444",
        quantity: 1,
        demoSponsored: true,
      });
      const mainnetSponsoredRes = await loopbackRequest({
        port: addr.port,
        path: "/api/packs/rip",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(sponsoredBody)),
          "X-SealPack-Network": "mainnet",
        },
        body: sponsoredBody,
      });
      expect(mainnetSponsoredRes.status).toBe(403);
      expect(JSON.parse(mainnetSponsoredRes.text).code).toBe("MAINNET_SPONSORED_DISABLED");

      // 5. Mutations on testnet never mutate mainnet state
      const ripTestRes = await loopbackRequest({
        port: addr.port,
        path: "/api/packs/rip",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(Buffer.byteLength(sponsoredBody)),
          "X-SealPack-Network": "testnet",
        },
        body: sponsoredBody,
      });
      expect(ripTestRes.status).toBe(200);

      const testFeed = JSON.parse(
        (await loopbackRequest({ port: addr.port, path: "/api/feed", headers: { "X-SealPack-Network": "testnet" } })).text,
      ) as Record<string, any>;
      const mainFeed = JSON.parse(
        (await loopbackRequest({ port: addr.port, path: "/api/feed", headers: { "X-SealPack-Network": "mainnet" } })).text,
      ) as Record<string, any>;
      expect(testFeed.items.length).toBe(1);
      expect(mainFeed.items.length).toBe(0);
    } finally {
      server.close();
      await testnetCtx.store.close();
      await mainnetCtx.store.close();
    }
  });

  it("supports hybrid Arc Testnet (5042002) + Walrus Mainnet in /api/config and /api/health", async () => {
    const testPath = makeTempStatePath("testnet");
    const mainPath = makeTempStatePath("mainnet");
    tempFiles.push(testPath, mainPath);

    const baseCtx = makeIsolatedNetworkContext("testnet", testPath, true);
    const hybridCfg: NetworkRuntimeConfig = {
      ...baseCtx.config,
      displayName: "Arc Testnet + Walrus Mainnet",
      morse: {
        ...baseCtx.config.morse,
        network: "mainnet",
        publicationSlug: "sealpack-gacha-vault-mainnet",
        publicationId: "0xmockpub_walrus_mainnet",
        publisherCapId: "0xmockcap_walrus_mainnet",
        aggregatorUrl: "https://aggregator.walrus-mainnet.walrus.space",
        suiExplorerUrl: "https://suiscan.xyz/mainnet",
      },
    };
    const hybridMorse: IMorseWalrusService = {
      ...baseCtx.morse,
      async getStatus(): Promise<MorseStatus> {
        return {
          network: "mainnet",
          rpcUrl: "https://fullnode.mainnet.sui.io:443",
          rpcConnected: true,
          chainIdentifier: "mainnet-chain",
          sdkVersion: "0.11.0",
          morsePackageId: "0x4fc7af5d1e19f96e5fab4e677948214eec35e238b252a106c7d5036dcebdcae2",
          aggregatorUrl: hybridCfg.morse.aggregatorUrl,
          suiExplorerUrl: hybridCfg.morse.suiExplorerUrl,
          publicationSlug: hybridCfg.morse.publicationSlug,
          publicationId: hybridCfg.morse.publicationId,
          publisherCapId: hybridCfg.morse.publisherCapId,
          suiAddress: "0x0a82b5c413e7727449f1753858ade5520de060352d6fe15b94c607c29d6424ee",
          suiBalanceMist: "6000000000",
          walBalance: "0",
          collections: ["pack-pools", "pack-pulls", "grail-vaults"],
          liveReady: false,
        };
      },
    };
    const hybridStore = new SealPackStore({
      arc: baseCtx.arc,
      morse: hybridMorse,
      slabNft: baseCtx.slabNft,
      stateFilePath: testPath,
      networkConfig: hybridCfg,
      disableOutboxTimer: true,
    });
    const hybridCtx: NetworkRuntimeContext = {
      ...baseCtx,
      config: hybridCfg,
      morse: hybridMorse,
      store: hybridStore,
      walletAuth: new WalletAuthService(() => hybridStore.getRawPool(), hybridCfg.arc.chainId),
      geminiScout: new GeminiScoutService({ store: hybridStore }),
    };
    const mainnetCtx = makeIsolatedNetworkContext("mainnet", mainPath, false);

    const { app } = createApp({
      requireWalletAuth: false,
      defaultNetwork: "testnet",
      networkContexts: {
        testnet: hybridCtx,
        mainnet: mainnetCtx,
      },
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });

    try {
      const pubHybrid = toPublicNetworkConfig(hybridCfg);
      expect(pubHybrid.displayName).toBe("Arc Testnet + Walrus Mainnet");
      expect(pubHybrid.arc.chainId).toBe(5042002);
      expect(pubHybrid.walrus.network).toBe("mainnet");
      expect(pubHybrid.walrus.aggregatorUrl).toBe("https://aggregator.walrus-mainnet.walrus.space");

      const addr = server.address() as AddressInfo;
      const cfgRes = await loopbackRequest({ port: addr.port, path: "/api/config" });
      expect(cfgRes.status).toBe(200);
      const cfgJson = JSON.parse(cfgRes.text) as Record<string, any>;
      expect(cfgJson.networks.testnet.arc.chainId).toBe(5042002);

      const healthRes = await loopbackRequest({
        port: addr.port,
        path: "/api/health",
        headers: { "X-SealPack-Network": "testnet" },
      });
      expect(healthRes.status).toBe(200);
      const healthJson = JSON.parse(healthRes.text) as Record<string, any>;
      expect(healthJson.treasury.chainId).toBe(5042002);
      expect(healthJson.morse.network).toBe("mainnet");
    } finally {
      server.close();
      await hybridStore.close();
      await mainnetCtx.store.close();
    }
  });
});
