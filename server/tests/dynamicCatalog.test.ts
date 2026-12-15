import { afterAll, afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { resetCatalogRegistryToDefaults } from "../src/catalog/registry.js";
import { CONFIG, getNetworkConfig, type NetworkRuntimeConfig } from "../src/config.js";
import { createApp } from "../src/index.js";
import type {
  ArcPaymentProof,
  ArcPayoutReceipt,
  ArcTreasuryInfo,
  IArcUsdcService,
} from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
import { getCatalogCombatCard, resolveCombatFaction } from "../src/services/deckDuelEngine.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type {
  IMorseWalrusService,
  MorseStatus,
  WalrusReadVerification,
} from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore, type PullRecord } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

const TREASURY_ADDR = "0x9999999999999999999999999999999999999999";

function loopbackRequest(opts: {
  port: number;
  path: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; json: Record<string, unknown>; text: string }> {
  return new Promise((resolveReq, rejectReq) => {
    const method = opts.method || "GET";
    const payload = opts.body || "";
    const hdrs: Record<string, string> = {
      Host: `127.0.0.1:${opts.port}`,
      Connection: "close",
      ...(payload
        ? {
            "Content-Type": "application/json",
            "Content-Length": String(Buffer.byteLength(payload, "utf8")),
          }
        : {}),
      ...(opts.headers || {}),
    };
    const rawReq = `${method} ${opts.path} HTTP/1.1\r\n${Object.entries(hdrs)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\r\n")}\r\n\r\n${payload}`;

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
      resolveReq({ status, json: JSON.parse(text) as Record<string, unknown>, text });
    });
  });
}

function makeHarness(stateFilePath: string) {
  const baseCfg = getNetworkConfig("testnet");
  const netCfg: NetworkRuntimeConfig = {
    ...baseCfg,
    enabled: true,
    statusLabel: "Live",
    arc: {
      ...baseCfg.arc,
      treasuryPrivateKey: "",
      vaultRouterAddress: null,
      allowPublicSponsoredDemo: true,
    },
  };

  let txCounter = 0;
  const mockArc: IArcUsdcService = {
    getTreasuryAddress: () => TREASURY_ADDR,
    getVaultRouterAddress: () => null,
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: netCfg.arc.chainId,
        chainName: netCfg.arc.chainName,
        usdcAddress: netCfg.arc.usdcAddress,
        explorerUrl: netCfg.arc.explorerUrl,
        faucetUrl: netCfg.arc.faucetUrl || "https://faucet.circle.com",
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: 250,
        sponsoredDemoAvailable: true,
        vaultRouterAddress: null,
      };
    },
    async verifyInboundPayment(): Promise<ArcPaymentProof> {
      throw new Error("Mock does not expect raw txHash");
    },
    async executeSponsoredDemoPayment(amountUsdc: number): Promise<ArcPaymentProof> {
      txCounter += 1;
      const txHash = `0x${txCounter.toString(16).padStart(64, "0")}`;
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash,
        blockNumber: 500 + txCounter,
        blockHash: `0x${txCounter.toString(16).padStart(64, "a")}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: true,
        paymentRail: "DIRECT_TREASURY",
      };
    },
    async executeBuybackPayout(recipientWallet: string, amountUsdc: number): Promise<ArcPayoutReceipt> {
      txCounter += 1;
      const txHash = `0x${txCounter.toString(16).padStart(64, "b")}`;
      return {
        txHash,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        amountUsdc,
        recipient: recipientWallet,
        blockNumber: 600 + txCounter,
      };
    },
    async getTransactionStatus() {
      return "CONFIRMED" as const;
    },
  };

  let entrySeq = 1;
  const anchoredPayloads = new Map<string, { payload: Record<string, unknown>; sha256: string }>();
  const mockMorse: IMorseWalrusService = {
    async getStatus(): Promise<MorseStatus> {
      return {
        network: netCfg.id,
        rpcUrl: "http://mock-sui",
        rpcConnected: false,
        chainIdentifier: null,
        sdkVersion: "0.11.0",
        morsePackageId: "0x0",
        aggregatorUrl: netCfg.morse.aggregatorUrl,
        suiExplorerUrl: netCfg.morse.suiExplorerUrl,
        publicationSlug: netCfg.morse.publicationSlug,
        publicationId: "0xpub",
        publisherCapId: "0xcap",
        suiAddress: "0xmock",
        suiBalanceMist: "0",
        walBalance: "0",
        collections: [],
        liveReady: false,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: "0xpub",
        publisherCapId: "0xcap",
        txDigest: "tx_boot",
      };
    },
    async sealEntry(collection: string, entryName: string, payload: Record<string, unknown>): Promise<WalrusSealAnchor> {
      const jsonStr = canonicalJson(payload);
      const contentSha256 = sha256Hex(jsonStr);
      anchoredPayloads.set(`${collection}:${entryName}`, { payload, sha256: contentSha256 });
      const seq = entrySeq++;
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-mock",
        publicationId: "0xpub",
        collection,
        entryName,
        entryId: seq,
        revisionId: 1,
        blobId: `blob_${entryName}`,
        suiTxDigest: `sui_${entryName}`,
        contentSha256,
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(
      collection: string,
      entryName: string,
      expectedSha256: string,
    ): Promise<WalrusReadVerification> {
      const rec = anchoredPayloads.get(`${collection}:${entryName}`);
      return {
        verified: Boolean(rec && rec.sha256 === expectedSha256),
        source: "walrus_live_read",
        publicationId: "0xpub",
        walrusNetwork: "testnet",
        bytesLength: 128,
        actualSha256: rec?.sha256 ?? null,
        expectedSha256,
        sha256Match: Boolean(rec && rec.sha256 === expectedSha256),
        cliVerifyCommand: "",
      };
    },
  };

  const mockSlabNft: IArcSlabNftService = {
    getContractInfo: (): SlabContractInfo => ({
      enabled: false,
      contractAddress: null,
      standard: "ERC-721",
      blockchainName: netCfg.arc.chainName,
      chainId: netCfg.arc.chainId,
      vaultCustodian: TREASURY_ADDR,
      contractExplorerUrl: null,
    }),
    mintSlabMetadata: async () => {
      throw new Error("not used");
    },
    withdrawSlabToWallet: async () => {
      throw new Error("not used");
    },
    burnSlab: async () => {
      throw new Error("not used");
    },
    verifyOnChainOwner: async () => {
      throw new Error("not used");
    },
  };

  const store = new SealPackStore({
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlabNft,
    stateFilePath,
    disableOutboxTimer: true,
    networkConfig: netCfg,
  });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
    isMainnet: false,
    promoCodes: netCfg.arc.promoPassCodes,
    adminWallets: [],
  });
  const geminiScout = new GeminiScoutService({ store });
  return { netCfg, store, walletAuth, geminiScout, mockArc, mockMorse, mockSlabNft };
}

async function signWalletSession(port: number, pk: `0x${string}`) {
  const account = privateKeyToAccount(pk);
  const nonceRes = await loopbackRequest({
    port,
    method: "POST",
    path: "/api/auth/nonce",
    body: JSON.stringify({ wallet: account.address }),
  });
  const signature = await account.signMessage({ message: String(nonceRes.json.message) });
  const verifyRes = await loopbackRequest({
    port,
    method: "POST",
    path: "/api/auth/verify",
    body: JSON.stringify({
      wallet: account.address,
      nonce: String(nonceRes.json.nonce),
      signature,
    }),
  });
  return { wallet: account.address, token: String(verifyRes.json.token) };
}

const tempFiles: string[] = [];
const openServers: http.Server[] = [];
const ORIG_ADMIN_KEY = CONFIG.adminApiKey;

afterEach(async () => {
  while (openServers.length > 0) {
    const s = openServers.pop()!;
    await new Promise<void>((r) => s.close(() => r()));
  }
  while (tempFiles.length > 0) {
    const f = tempFiles.pop()!;
    rmSync(f, { force: true });
    rmSync(`${f}.tmp`, { force: true });
  }
  resetCatalogRegistryToDefaults();
});

afterAll(() => {
  CONFIG.adminApiKey = ORIG_ADMIN_KEY;
  resetCatalogRegistryToDefaults();
});

describe("Dynamic Collections, Categories & Machines Catalog (Phase 2)", () => {
  it("enforces admin RBAC, creates a dynamic 4th collection & machine, filters by category, rips cards with custom imageUrl, updates Binder/Duel, and archives cleanly", async () => {
    const testAdminKey = "sealpack-test-admin-key-020";
    CONFIG.adminApiKey = testAdminKey;

    const statePath = resolve(tmpdir(), `sealpack-dyncat-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    tempFiles.push(statePath);
    const harness = makeHarness(statePath);
    const { app } = createApp({
      arc: harness.mockArc,
      morse: harness.mockMorse,
      slabNft: harness.mockSlabNft,
      store: harness.store,
      walletAuth: harness.walletAuth,
      geminiScout: harness.geminiScout,
      defaultNetwork: "testnet",
      requireWalletAuth: true,
      rateLimitMultiplier: 50,
    });

    const server = await new Promise<http.Server>((resolveSrv) => {
      const s = app.listen(0, "127.0.0.1", () => resolveSrv(s));
    });
    openServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = await signWalletSession(port, generatePrivateKey());

    // 1. Unauthenticated / non-admin RBAC checks on /api/admin/catalog/*
    const unauthCatalog = await loopbackRequest({ port, path: "/api/admin/catalog" });
    expect(unauthCatalog.status).toBe(401);

    const nonAdminPost = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/admin/catalog/collections",
      headers: { Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({ collectionId: "blocked", name: "Blocked", subtitle: "No", category: "anime", cards: [] }),
    });
    expect(nonAdminPost.status).toBe(403);

    // 2. Create 4th dynamic collection + pack machine via admin endpoint
    const payload = {
      collectionId: "neon_samurai",
      name: "Neon Samurai · Cyber Edo",
      subtitle: "Limited Anime Drop · 10 Slots",
      category: "anime",
      categoryLabel: "Anime Slabs",
      status: "ACTIVE",
      combatFaction: "nova",
      sortOrder: 4,
      machine: {
        id: "neon_samurai",
        onchainMachineId: 3,
        name: "Neon Samurai",
        subtitle: "Anime Katana Slabs",
        theme: "Cyber Edo Anime",
        category: "anime",
        categoryLabel: "Anime Slabs",
        packPriceUsdc: 0.35,
        buybackRate: 0.9,
        totalSlots: 10,
        maxBatches: 1,
        accentHex: "#ec4899",
        packArtUrl: "https://cdn.example.com/packs/neon-samurai.webp",
      },
      cards: [
        {
          id: "samurai-c1",
          name: "Ronin Wakizashi",
          rarity: "common",
          grade: "PSA 9 MINT",
          fmvUsdc: 0.15,
          edition: "EDO BASE · #1",
          tagline: "Laser-honed blade shard from Neo-Kyoto.",
          artworkId: "samurai-c1",
          imageUrl: "https://cdn.example.com/cards/neon-samurai/samurai-c1.webp",
          poolCopies: 6,
        },
        {
          id: "samurai-r1",
          name: "Oni Mask Holo",
          rarity: "rare",
          grade: "PSA 10 GEM",
          fmvUsdc: 0.5,
          edition: "HOLO RARE · #2",
          tagline: "Iridescent oni crest forged for midnight duels.",
          artworkId: "samurai-r1",
          imageUrl: "https://cdn.example.com/cards/neon-samurai/samurai-r1.webp",
          poolCopies: 3,
        },
        {
          id: "samurai-m1",
          name: "Shogun Eclipse 1/1",
          rarity: "mythic",
          grade: "BGS 10 BLACK LABEL",
          fmvUsdc: 3.5,
          edition: "1/1 SHOGUN GRAIL",
          tagline: "Apex cyber-samurai slab anchored on Walrus.",
          artworkId: "samurai-m1",
          imageUrl: "https://cdn.example.com/cards/neon-samurai/samurai-m1.webp",
          poolCopies: 1,
        },
      ],
    };

    const createRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/admin/catalog/collections",
      headers: { "x-admin-key": testAdminKey },
      body: JSON.stringify(payload),
    });
    expect(createRes.status).toBe(200);
    expect(createRes.json.ok).toBe(true);
    expect(createRes.json.poolInitialized).toBe(true);
    expect(String(createRes.json.onchainSetupHint || "")).toContain("setMachinePrice(3");

    // 3. Public /api/machines & /api/collections reflect 4th machine & "anime" category
    const machinesRes = await loopbackRequest({ port, path: "/api/machines" });
    expect(machinesRes.status).toBe(200);
    const machinesList = machinesRes.json.machines as Array<{ config: { id: string; onchainMachineId: number; category: string } }>;
    const categories = machinesRes.json.categories as Array<{ slug: string; label: string; machineCount: number }>;
    expect(machinesList.length).toBe(4);
    expect(machinesList.some((m) => m.config.id === "neon_samurai" && m.config.onchainMachineId === 3)).toBe(true);
    expect(categories.some((c) => c.slug === "anime" && c.machineCount === 1)).toBe(true);

    const filteredMachines = await loopbackRequest({ port, path: "/api/machines?category=anime" });
    expect(filteredMachines.status).toBe(200);
    expect((filteredMachines.json.machines as Array<{ config: { id: string } }>).map((m) => m.config.id)).toEqual([
      "neon_samurai",
    ]);

    const colsRes = await loopbackRequest({ port, path: "/api/collections" });
    expect(colsRes.status).toBe(200);
    expect((colsRes.json.collections as Array<{ collectionId: string }>).some((c) => c.collectionId === "neon_samurai")).toBe(
      true,
    );

    // 4. Open a pack on the dynamic machine, verify custom imageUrl, proof, collection counts, and Binder
    const ripRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/packs/rip",
      headers: { Authorization: `Bearer ${alice.token}` },
      body: JSON.stringify({
        machineId: "neon_samurai",
        playerWallet: alice.wallet,
        demoSponsored: true,
        quantity: 1,
      }),
    });
    expect(ripRes.status).toBe(200);
    const pull = ripRes.json.pull as PullRecord;
    expect(pull.machineId).toBe("neon_samurai");
    expect(pull.card.imageUrl).toContain("https://cdn.example.com/cards/neon-samurai/");

    const verifyRes = await loopbackRequest({ port, path: `/api/verify/${encodeURIComponent(pull.pullId)}` });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.json.verified).toBe(true);

    const colRes = await loopbackRequest({
      port,
      path: `/api/collection/${alice.wallet}?set=neon_samurai`,
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    expect(colRes.status).toBe(200);
    expect((colRes.json.setCounts as Record<string, number>).neon_samurai).toBe(1);
    expect((colRes.json.items as PullRecord[]).length).toBe(1);

    const binderRes = await loopbackRequest({
      port,
      path: `/api/collection/${alice.wallet}/binder`,
      headers: { Authorization: `Bearer ${alice.token}` },
    });
    expect(binderRes.status).toBe(200);
    const binderCols = binderRes.json.collections as Array<{
      collectionId: string;
      uniqueOwned: number;
      totalCards: number;
      slots: Array<{ imageUrl?: string | null }>;
    }>;
    const samuraiBinder = binderCols.find((c) => c.collectionId === "neon_samurai")!;
    expect(samuraiBinder).toBeDefined();
    expect(samuraiBinder.totalCards).toBe(3);
    expect(samuraiBinder.uniqueOwned).toBe(1);
    expect(samuraiBinder.slots.every((s) => typeof s.imageUrl === "string" && s.imageUrl.startsWith("https://cdn.example.com/"))).toBe(true);

    // 5. Deck Duel v2 seamlessly handles dynamic collections
    expect(resolveCombatFaction("samurai-m1", "neon_samurai", "samurai-m1")).toBe("nova");
    const combatCard = getCatalogCombatCard("samurai-m1");
    expect(combatCard.combatFaction).toBe("nova");
    expect(combatCard.stars).toBe(5);

    // 6. Archive machine via PATCH status -> hidden from public /api/machines
    const archiveRes = await loopbackRequest({
      port,
      method: "PATCH",
      path: "/api/admin/catalog/machines/neon_samurai/status",
      headers: { "x-admin-key": testAdminKey },
      body: JSON.stringify({ status: "ARCHIVED" }),
    });
    expect(archiveRes.status).toBe(200);

    const afterArchiveMachines = await loopbackRequest({ port, path: "/api/machines" });
    expect((afterArchiveMachines.json.machines as Array<{ config: { id: string } }>).map((m) => m.config.id)).toEqual([
      "spark",
      "nova",
      "sovereign",
    ]);
  });
});
