import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import {
  getNetworkConfig,
  parsePromoPassCodes,
  type NetworkId,
  type NetworkRuntimeConfig,
} from "../src/config.js";
import { createApp, type NetworkRuntimeContext } from "../src/index.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

const SECRET_TEST_CODE = "JUDGE-SECRET-2026";

function loopbackRequest(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; text: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const method = opts.method || "GET";
    const payload = opts.body || "";
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${opts.port}`,
      Connection: "close",
      ...(payload ? { "Content-Length": String(Buffer.byteLength(payload, "utf8")) } : {}),
      ...(opts.headers || {}),
    };
    const headerLines = Object.entries(hdrs).map(([k, v]) => `${k}: ${v}`);
    const rawReq = `${method} ${opts.path} HTTP/1.1\r\n${headerLines.join("\r\n")}\r\n\r\n${payload}`;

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

function makePromoContext(networkId: NetworkId, stateFilePath: string): NetworkRuntimeContext {
  const baseCfg = getNetworkConfig(networkId);
  const promoPassCodes = baseCfg.isMainnet
    ? []
    : parsePromoPassCodes(`${SECRET_TEST_CODE}:4`);
  const netCfg: NetworkRuntimeConfig = {
    ...baseCfg,
    enabled: true,
    statusLabel: "Live",
    arc: {
      ...baseCfg.arc,
      treasuryPrivateKey: "",
      slabContractAddress: "",
      allowPublicSponsoredDemo: false,
      promoPassCodes,
    },
    morse: {
      ...baseCfg.morse,
      privateKey: "",
    },
    storage: {
      databaseUrl: "",
      databaseUrlUnpooled: "",
      stateFilePath,
    },
  };

  let seq = 1;
  const mockArc: IArcUsdcService = {
    getTreasuryAddress: () => "0x9999999999999999999999999999999999999999",
    getTreasuryInfo: async (): Promise<ArcTreasuryInfo> => ({
      chainId: netCfg.arc.chainId,
      chainName: netCfg.arc.chainName,
      usdcAddress: netCfg.arc.usdcAddress,
      explorerUrl: netCfg.arc.explorerUrl,
      faucetUrl: netCfg.arc.faucetUrl || "",
      treasuryAddress: "0x9999999999999999999999999999999999999999",
      treasuryBalanceUsdc: 20,
      sponsoredDemoAvailable: false,
    }),
    verifyInboundPayment: async () => {
      throw new Error("Should not call real USDC verification on promo test");
    },
    executeSponsoredDemoPayment: async (amountUsdc): Promise<ArcPaymentProof> => ({
      txHash: `0x${(seq++).toString(16).padStart(64, "0")}`,
      blockNumber: 100 + seq,
      blockHash: `0x${(seq + 1000).toString(16).padStart(64, "b")}`,
      explorerUrl: `${netCfg.arc.explorerUrl}/tx/0x1`,
      payer: "0x9999999999999999999999999999999999999999",
      recipient: "0x9999999999999999999999999999999999999999",
      amountUsdc,
      timestamp: new Date().toISOString(),
      sponsored: true,
    }),
    getPendingNonce: async () => 0,
    prepareSignedBuybackTransfer: async () => {
      throw new Error("Should never execute buyback in promo test");
    },
    broadcastPreparedBuybackTransfer: async () => {
      throw new Error("Should never execute buyback in promo test");
    },
    executeBuybackPayout: async (): Promise<ArcPayoutReceipt> => {
      throw new Error("Should never execute buyback in promo test");
    },
    getTransactionStatus: async () => "NOT_FOUND",
  };

  let entrySeq = 1;
  const mockMorse: IMorseWalrusService = {
    getStatus: async (): Promise<MorseStatus> => ({
      network: netCfg.id,
      rpcUrl: "http://mock-sui",
      rpcConnected: false,
      chainIdentifier: null,
      sdkVersion: "0.11.0",
      morsePackageId: "0x0",
      aggregatorUrl: netCfg.morse.aggregatorUrl,
      suiExplorerUrl: netCfg.morse.suiExplorerUrl,
      publicationSlug: netCfg.morse.publicationSlug,
      publicationId: null,
      publisherCapId: null,
      suiAddress: null,
      suiBalanceMist: "0",
      walBalance: "0",
      collections: [],
      liveReady: false,
    }),
    bootstrapPublication: async () => ({
      publicationId: "0xpub",
      publisherCapId: "0xcap",
      collections: [],
      txDigests: [],
    }),
    sealEntry: async (collection, entryName, payload): Promise<WalrusSealAnchor> => ({
      mode: "local_staged",
      publicationSlug: netCfg.morse.publicationSlug,
      collection,
      entryName,
      entryId: entrySeq++,
      revisionId: 0,
      contentSha256: sha256Hex(canonicalJson(payload)),
      sealedAt: new Date().toISOString(),
    }),
    revealEntryDirect: async (collection, entryId, payload): Promise<WalrusSealAnchor> => ({
      mode: "local_staged",
      publicationSlug: netCfg.morse.publicationSlug,
      collection,
      entryName: "revealed",
      entryId,
      revisionId: 1,
      contentSha256: sha256Hex(canonicalJson(payload)),
      sealedAt: new Date().toISOString(),
    }),
    publishPublicEntry: async (collection, entryName, payload): Promise<WalrusSealAnchor> => ({
      mode: "local_staged",
      publicationSlug: netCfg.morse.publicationSlug,
      collection,
      entryName,
      entryId: entrySeq++,
      revisionId: 0,
      contentSha256: sha256Hex(canonicalJson(payload)),
      sealedAt: new Date().toISOString(),
    }),
    verifyEntryLive: async (): Promise<WalrusReadVerification> => ({
      verified: true,
      source: "mock",
      bytesLength: 10,
      actualSha256: "abc",
      expectedSha256: "abc",
      sha256Match: true,
      encrypted: false,
      payload: {},
    }),
  };

  const mockSlab: IArcSlabNftService = {
    getContractInfo: (): SlabContractInfo => ({
      enabled: false,
      contractAddress: null,
      standard: "ERC-721",
      blockchainName: netCfg.arc.chainName,
      chainId: netCfg.arc.chainId,
      vaultCustodian: null,
      contractExplorerUrl: null,
    }),
    getPendingNonce: async () => 0,
    mintVaultedSlab: async () => {
      throw new Error("not configured");
    },
    withdrawSlabToWallet: async () => {
      throw new Error("not configured");
    },
    burnVaultedSlab: async () => {
      throw new Error("not configured");
    },
    verifyOnChainOwner: async () => {
      throw new Error("not configured");
    },
  };

  const store = new SealPackStore({
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlab,
    networkConfig: netCfg,
  });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
    isMainnet: netCfg.isMainnet,
    promoCodes: netCfg.arc.promoPassCodes,
  });
  return {
    networkId,
    config: netCfg,
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlab,
    store,
    walletAuth,
    geminiScout: new GeminiScoutService({ store }),
  };
}

describe("Testnet Promo Code Pass Auth & Isolation Suite", () => {
  const tempFiles: string[] = [];
  const servers: http.Server[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((res) => s.close(() => res()));
    }
    for (const f of tempFiles.splice(0)) {
      rmSync(f, { force: true });
    }
  });

  it("issues scoped Testnet promo session, enforces quota, hides raw codes, and blocks Mainnet/buybacks/withdraws", async () => {
    const testnetState = resolve(tmpdir(), `sealpack-promo-t-${Date.now()}.json`);
    const mainnetState = resolve(tmpdir(), `sealpack-promo-m-${Date.now()}.json`);
    tempFiles.push(testnetState, mainnetState);

    const testnetCtx = makePromoContext("testnet", testnetState);
    const mainnetCtx = makePromoContext("mainnet", mainnetState);

    const { app } = createApp({
      defaultNetwork: "testnet",
      requireWalletAuth: true,
      networkContexts: { testnet: testnetCtx, mainnet: mainnetCtx },
    });

    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    // 1. /api/config must report promoPassEnabled=false/true without leaking raw codes or hashes
    const cfgRes = await loopbackRequest({ port, path: "/api/config" });
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.text).not.toContain(SECRET_TEST_CODE);
    expect(cfgRes.text).not.toContain(sha256Hex(SECRET_TEST_CODE));

    // 2. Mainnet rejects promo code redemption even when enabled
    const mainnetRes = await loopbackRequest({
      port,
      path: "/api/auth/promo",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-SealPack-Network": "mainnet",
      },
      body: JSON.stringify({ code: SECRET_TEST_CODE }),
    });
    expect(mainnetRes.status).toBe(403);
    expect(JSON.parse(mainnetRes.text).code).toBe("MAINNET_PROMO_DISABLED");

    // 3. Invalid code returns 401
    const badRes = await loopbackRequest({
      port,
      path: "/api/auth/promo",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "WRONG-CODE" }),
    });
    expect(badRes.status).toBe(401);

    // 4. Valid code returns Bearer token + ephemeral sandbox 0x address + quota=4
    const okRes = await loopbackRequest({
      port,
      path: "/api/auth/promo",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: ` ${SECRET_TEST_CODE.toLowerCase()} ` }),
    });
    expect(okRes.status).toBe(200);
    const session = JSON.parse(okRes.text);
    expect(session.ok).toBe(true);
    expect(session.authMode).toBe("promo");
    expect(session.wallet).toMatch(/^0x[0-9a-f]{40}$/);
    expect(session.promoRemaining).toBe(4);
    expect(session.promoMaxUses).toBe(4);
    expect(okRes.text).not.toContain(SECRET_TEST_CODE);

    // 5. GET /api/auth/me exposes live quota & authMode
    const meRes = await loopbackRequest({
      port,
      path: "/api/auth/me",
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(meRes.status).toBe(200);
    const me = JSON.parse(meRes.text);
    expect(me.authenticated).toBe(true);
    expect(me.authMode).toBe("promo");
    expect(me.promoRemaining).toBe(4);

    // 6. Promo session CANNOT open a non-sponsored pack
    const nonSponsoredRes = await loopbackRequest({
      port,
      path: "/api/packs/rip",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: session.wallet,
        txHash: "0x" + "1".repeat(64),
        demoSponsored: false,
      }),
    });
    expect(nonSponsoredRes.status).toBe(403);
    expect(JSON.parse(nonSponsoredRes.text).code).toBe("PROMO_SPONSORED_ONLY");

    // 7. Promo session CAN open sponsored packs (uses quota 4 -> 3 via 1-pack, then 3 -> 0 via 3x combo) even with ALLOW_PUBLIC_SPONSORED_DEMO=false
    const rip1Res = await loopbackRequest({
      port,
      path: "/api/packs/rip",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: session.wallet,
        quantity: 1,
        demoSponsored: true,
      }),
    });
    expect(rip1Res.status).toBe(200);
    const rip1 = JSON.parse(rip1Res.text);
    expect(rip1.pulls.length).toBe(1);
    const pulledId = rip1.pull.pullId;

    const meAfter1 = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: "/api/auth/me",
          headers: { Authorization: `Bearer ${session.token}` },
        })
      ).text,
    );
    expect(meAfter1.promoRemaining).toBe(3);

    const ripComboRes = await loopbackRequest({
      port,
      path: "/api/packs/rip",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: session.wallet,
        quantity: 3,
        demoSponsored: true,
      }),
    });
    expect(ripComboRes.status).toBe(200);
    expect(JSON.parse(ripComboRes.text).pulls.length).toBe(3);

    // 8. Next pack rip fails cleanly with 429 PROMO_QUOTA_EXHAUSTED
    const rip2Res = await loopbackRequest({
      port,
      path: "/api/packs/rip",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: session.wallet,
        quantity: 1,
        demoSponsored: true,
      }),
    });
    expect(rip2Res.status).toBe(429);
    expect(JSON.parse(rip2Res.text).code).toBe("PROMO_QUOTA_EXHAUSTED");

    // 9. Promo session is blocked from USDC buybacks & on-chain withdrawals
    const buybackRes = await loopbackRequest({
      port,
      path: `/api/pulls/${encodeURIComponent(pulledId)}/buyback`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ playerWallet: session.wallet }),
    });
    expect(buybackRes.status).toBe(403);
    expect(JSON.parse(buybackRes.text).code).toBe("PROMO_SESSION_RESTRICTED");

    const withdrawRes = await loopbackRequest({
      port,
      path: `/api/cards/${encodeURIComponent(pulledId)}/withdraw`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${session.token}`,
      },
      body: JSON.stringify({ ownerWallet: session.wallet, recipientWallet: session.wallet }),
    });
    expect(withdrawRes.status).toBe(403);
    expect(JSON.parse(withdrawRes.text).code).toBe("PROMO_SESSION_RESTRICTED");
  });
});
