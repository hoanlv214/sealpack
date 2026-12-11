import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { privateKeyToAccount } from "viem/accounts";
import {
  getNetworkConfig,
  parseAdminWallets,
  parsePromoPassCodes,
  type NetworkId,
  type NetworkRuntimeConfig,
  type PromoCodeConfig,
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

function makePromoContext(
  networkId: NetworkId,
  stateFilePath: string,
  opts?: { promoPassCodes?: PromoCodeConfig[]; adminWallets?: string[] },
): NetworkRuntimeContext {
  const baseCfg = getNetworkConfig(networkId);
  const promoPassCodes = baseCfg.isMainnet
    ? []
    : opts?.promoPassCodes ?? parsePromoPassCodes(`${SECRET_TEST_CODE}:4`);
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
      adminWallets: opts?.adminWallets ?? [],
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
    adminWallets: [
      ...netCfg.arc.adminWallets,
      ...(netCfg.isMainnet ? [] : ["0x9999999999999999999999999999999999999999"]),
    ],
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

  it("allows authorized Admin Wallet to create & revoke dynamic promo codes via EIP-191 signatures with zero redeploy and instant session termination", async () => {
    const adminAccount = privateKeyToAccount(
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    );
    const outsiderAccount = privateKeyToAccount(
      "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
    );

    const testnetState = resolve(tmpdir(), `sealpack-dyn-t-${Date.now()}.json`);
    const mainnetState = resolve(tmpdir(), `sealpack-dyn-m-${Date.now()}.json`);
    tempFiles.push(testnetState, mainnetState);

    const testnetCtx = makePromoContext("testnet", testnetState, {
      promoPassCodes: [],
      adminWallets: [adminAccount.address.toLowerCase()],
    });
    const mainnetCtx = makePromoContext("mainnet", mainnetState, {
      promoPassCodes: [],
      adminWallets: [adminAccount.address.toLowerCase()],
    });

    const { app } = createApp({
      defaultNetwork: "testnet",
      requireWalletAuth: true,
      networkContexts: { testnet: testnetCtx, mainnet: mainnetCtx },
    });

    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    // 1. Initially promoPassEnabled is false when zero env & zero DB codes exist
    const cfgBefore = JSON.parse((await loopbackRequest({ port, path: "/api/config" })).text);
    expect(cfgBefore.networks.testnet.ready.promoPassEnabled).toBe(false);

    // 2. Eligibility check separates admin vs non-admin without exposing list
    const adminElig = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: `/api/admin/promo-codes/eligibility?wallet=${adminAccount.address}`,
        })
      ).text,
    );
    expect(adminElig.isAdminWallet).toBe(true);

    const outsiderElig = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: `/api/admin/promo-codes/eligibility?wallet=${outsiderAccount.address}`,
        })
      ).text,
    );
    expect(outsiderElig.isAdminWallet).toBe(false);

    // 3. Non-admin wallet fails challenge with 403 ADMIN_WALLET_REQUIRED
    const outsiderChall = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes/challenge",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: outsiderAccount.address,
        action: "CREATE_PROMO_CODE",
        code: "DYNAMIC-2026",
        maxUses: 5,
      }),
    });
    expect(outsiderChall.status).toBe(403);
    expect(JSON.parse(outsiderChall.text).code).toBe("ADMIN_WALLET_REQUIRED");

    // 4. Admin wallet requests CREATE_PROMO_CODE challenge & signs EIP-191 message
    const dynamicCode = "DYN-JUDGE-2026";
    const createChallRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes/challenge",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: adminAccount.address,
        action: "CREATE_PROMO_CODE",
        code: dynamicCode,
        maxUses: 5,
        expiresInHours: 24,
      }),
    });
    expect(createChallRes.status).toBe(200);
    const createChall = JSON.parse(createChallRes.text);
    const createSig = await adminAccount.signMessage({ message: createChall.message });

    // 5. Parameter tampering (changing maxUses from 5 -> 50) after signing fails
    const tamperedRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: dynamicCode,
        maxUses: 50,
        expiresInHours: 24,
        wallet: adminAccount.address,
        nonce: createChall.nonce,
        signature: createSig,
      }),
    });
    expect(tamperedRes.status).toBe(401);

    // 6. Submitting exact signed payload creates dynamic promo code (even though nonces are single-use, request a fresh one)
    const createChall2 = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: "/api/admin/promo-codes/challenge",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wallet: adminAccount.address,
            action: "CREATE_PROMO_CODE",
            code: dynamicCode,
            maxUses: 5,
            expiresInHours: 24,
          }),
        })
      ).text,
    );
    const createSig2 = await adminAccount.signMessage({ message: createChall2.message });

    const createdRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: dynamicCode,
        maxUses: 5,
        expiresInHours: 24,
        note: "Judge pass",
        wallet: adminAccount.address,
        nonce: createChall2.nonce,
        signature: createSig2,
      }),
    });
    expect(createdRes.status).toBe(201);
    const created = JSON.parse(createdRes.text);
    expect(created.promoCode.status).toBe("ACTIVE");
    expect(created.promoCode.maxUses).toBe(5);
    expect(created.promoCode.source).toBe("database");

    // 7. Replaying same signed nonce fails (401)
    const replayRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: dynamicCode,
        maxUses: 5,
        expiresInHours: 24,
        wallet: adminAccount.address,
        nonce: createChall2.nonce,
        signature: createSig2,
      }),
    });
    expect(replayRes.status).toBe(401);

    // 8. /api/config dynamically flips promoPassEnabled -> true without server restart
    const cfgAfterCreate = JSON.parse((await loopbackRequest({ port, path: "/api/config" })).text);
    expect(cfgAfterCreate.networks.testnet.ready.promoPassEnabled).toBe(true);

    // 9. Guest redeems newly created dynamic code & opens 1 sponsored pack
    const guestSess = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: "/api/auth/promo",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: dynamicCode }),
        })
      ).text,
    );
    expect(guestSess.ok).toBe(true);
    expect(guestSess.promoRemaining).toBe(5);

    const guestRip = await loopbackRequest({
      port,
      path: "/api/packs/rip",
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${guestSess.token}`,
      },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: guestSess.wallet,
        quantity: 1,
        demoSponsored: true,
      }),
    });
    expect(guestRip.status).toBe(200);

    // 10. Admin signs REVOKE_PROMO_CODE challenge -> terminates guest's live session & disables promoPassEnabled immediately
    const revokeChall = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: "/api/admin/promo-codes/challenge",
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            wallet: adminAccount.address,
            action: "REVOKE_PROMO_CODE",
            targetCodeHash: created.promoCode.codeHash,
          }),
        })
      ).text,
    );
    const revokeSig = await adminAccount.signMessage({ message: revokeChall.message });
    const revokeRes = await loopbackRequest({
      port,
      path: `/api/admin/promo-codes/${created.promoCode.codeHash}/revoke`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: adminAccount.address,
        nonce: revokeChall.nonce,
        signature: revokeSig,
      }),
    });
    expect(revokeRes.status).toBe(200);
    expect(JSON.parse(revokeRes.text).revokedSessionsCount).toBe(1);

    // Live guest session is immediately invalidated
    const meAfterRevoke = JSON.parse(
      (
        await loopbackRequest({
          port,
          path: "/api/auth/me",
          headers: { Authorization: `Bearer ${guestSess.token}` },
        })
      ).text,
    );
    expect(meAfterRevoke.authenticated).toBe(false);

    const cfgAfterRevoke = JSON.parse((await loopbackRequest({ port, path: "/api/config" })).text);
    expect(cfgAfterRevoke.networks.testnet.ready.promoPassEnabled).toBe(false);
  });

  it("parses SEALPACK_ADMIN_WALLETS cleanly across quotes, spaces, and semicolons", () => {
    const target = "0xb40971a5d88f31c7b8d88bf93f7d044f1383bf01";
    const other = "0x1111111111111111111111111111111111111111";
    expect(parseAdminWallets(`"${target}"`)).toEqual([target]);
    expect(parseAdminWallets(` '${target.toUpperCase()}' ;  "${other}",invalid `)).toEqual([
      target,
      other,
    ]);
  });

  it("supports batch random promo code creation by quantity (CREATE_PROMO_CODES_BATCH) with tamper & bounds enforcement", async () => {
    const adminAccount = privateKeyToAccount(
      "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
    );
    const testnetState = resolve(tmpdir(), `sealpack-batch-t-${Date.now()}.json`);
    const mainnetState = resolve(tmpdir(), `sealpack-batch-m-${Date.now()}.json`);
    tempFiles.push(testnetState, mainnetState);

    const testnetCtx = makePromoContext("testnet", testnetState, {
      promoPassCodes: [],
      adminWallets: [adminAccount.address.toLowerCase()],
    });
    const mainnetCtx = makePromoContext("mainnet", mainnetState, {
      promoPassCodes: [],
      adminWallets: [adminAccount.address.toLowerCase()],
    });

    const { app } = createApp({
      defaultNetwork: "testnet",
      requireWalletAuth: true,
      networkContexts: { testnet: testnetCtx, mainnet: mainnetCtx },
    });

    const server = app.listen(0, "127.0.0.1");
    servers.push(server);
    const port = (server.address() as AddressInfo).port;

    // 1. Out-of-range batch quantity fails cleanly (0 and 101 -> 400)
    for (const badQty of [0, 101]) {
      const badRes = await loopbackRequest({
        port,
        path: "/api/admin/promo-codes/challenge",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          wallet: adminAccount.address,
          action: "CREATE_PROMO_CODES_BATCH",
          quantity: badQty,
          prefix: "ARC",
          maxUses: 5,
        }),
      });
      expect(badRes.status).toBe(400);
    }

    // 2. Request challenge for 10 random codes with prefix ARC & 5 maxUses
    const challRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes/challenge",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: adminAccount.address,
        action: "CREATE_PROMO_CODES_BATCH",
        quantity: 10,
        prefix: "ARC",
        maxUses: 5,
        expiresInHours: 48,
      }),
    });
    expect(challRes.status).toBe(200);
    const chall = JSON.parse(challRes.text);
    expect(chall.summary).toBe("BATCH_QTY=10 PREFIX=ARC MAX_USES=5 EXPIRES=48H");
    const sig = await adminAccount.signMessage({ message: chall.message });

    // 3. Tampering signed quantity (10 -> 20) fails with 401
    const tamperRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "CREATE_PROMO_CODES_BATCH",
        quantity: 20,
        prefix: "ARC",
        maxUses: 5,
        expiresInHours: 48,
        wallet: adminAccount.address,
        nonce: chall.nonce,
        signature: sig,
      }),
    });
    expect(tamperRes.status).toBe(401);

    // 4. Fresh challenge -> submit exact signed batch -> creates 10 unique random codes
    const challRes2 = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes/challenge",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        wallet: adminAccount.address,
        action: "CREATE_PROMO_CODES_BATCH",
        quantity: 10,
        prefix: "ARC",
        maxUses: 5,
        expiresInHours: 48,
      }),
    });
    const chall2 = JSON.parse(challRes2.text);
    const sig2 = await adminAccount.signMessage({ message: chall2.message });

    const createRes = await loopbackRequest({
      port,
      path: "/api/admin/promo-codes",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "CREATE_PROMO_CODES_BATCH",
        quantity: 10,
        prefix: "ARC",
        maxUses: 5,
        expiresInHours: 48,
        note: "Batch QA",
        wallet: adminAccount.address,
        nonce: chall2.nonce,
        signature: sig2,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = JSON.parse(createRes.text);
    expect(created.count).toBe(10);
    expect(Array.isArray(created.plainCodes)).toBe(true);
    expect(created.plainCodes).toHaveLength(10);
    expect(created.promoCodes).toHaveLength(10);
    expect(new Set(created.plainCodes).size).toBe(10);
    for (const c of created.plainCodes as string[]) {
      expect(c).toMatch(/^ARC-[A-Z2-9]{8}$/);
    }

    // 5. Generated code can be redeemed immediately into a Promo Pass session
    const redeemRes = await loopbackRequest({
      port,
      path: "/api/auth/promo",
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: created.plainCodes[4] }),
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = JSON.parse(redeemRes.text);
    expect(redeemed.authMode).toBe("promo");
    expect(redeemed.promoMaxUses).toBe(5);
  });
});
