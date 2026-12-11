import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, parsePromoPassCodes, type NetworkRuntimeConfig } from "../src/config.js";
import { buildPaginationMeta, parsePaginationParams } from "../src/db/pagination.js";
import { createApp } from "../src/index.js";
import type {
  ArcPaymentProof,
  ArcPayoutReceipt,
  ArcTreasuryInfo,
  IArcUsdcService,
} from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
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

function makeTestHarness(stateFilePath: string) {
  const baseCfg = getNetworkConfig("testnet");
  const netCfg: NetworkRuntimeConfig = {
    ...baseCfg,
    enabled: true,
    statusLabel: "Live",
    arc: {
      ...baseCfg.arc,
      treasuryPrivateKey: "",
      slabContractAddress: "",
      allowPublicSponsoredDemo: false,
      promoPassCodes: parsePromoPassCodes("PAGE-PROMO-2026:10"),
      adminWallets: [],
    },
    morse: { ...baseCfg.morse, privateKey: "" },
    storage: { databaseUrl: "", databaseUrlUnpooled: "", stateFilePath },
  };

  let seq = 1;
  const mockArc: IArcUsdcService = {
    getTreasuryAddress: () => TREASURY_ADDR,
    getTreasuryInfo: async (): Promise<ArcTreasuryInfo> => ({
      chainId: netCfg.arc.chainId,
      chainName: netCfg.arc.chainName,
      usdcAddress: netCfg.arc.usdcAddress,
      explorerUrl: netCfg.arc.explorerUrl,
      faucetUrl: netCfg.arc.faucetUrl || "",
      treasuryAddress: TREASURY_ADDR,
      treasuryBalanceUsdc: 100,
      sponsoredDemoAvailable: false,
    }),
    verifyInboundPayment: async (txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> => ({
      txHash: txHash.toLowerCase(),
      blockNumber: 500 + seq++,
      blockHash: `0x${(seq + 2000).toString(16).padStart(64, "a")}`,
      explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
      payer: (expectedPayer || TREASURY_ADDR).toLowerCase(),
      recipient: TREASURY_ADDR,
      amountUsdc: minAmountUsdc,
      timestamp: new Date().toISOString(),
      sponsored: false,
    }),
    executeSponsoredDemoPayment: async (amountUsdc): Promise<ArcPaymentProof> => ({
      txHash: `0x${(seq++).toString(16).padStart(64, "0")}`,
      blockNumber: 100 + seq,
      blockHash: `0x${(seq + 1000).toString(16).padStart(64, "b")}`,
      explorerUrl: `${netCfg.arc.explorerUrl}/tx/0x1`,
      payer: TREASURY_ADDR,
      recipient: TREASURY_ADDR,
      amountUsdc,
      timestamp: new Date().toISOString(),
      sponsored: true,
    }),
    getPendingNonce: async () => seq,
    executeBuybackPayout: async (recipient, amountUsdc): Promise<ArcPayoutReceipt> => {
      const txHash = `0x${(9000 + seq++).toString(16).padStart(64, "c")}`;
      return {
        txHash,
        explorerUrl: `${netCfg.arc.explorerUrl}/tx/${txHash}`,
        amountUsdc,
        recipient: recipient.toLowerCase(),
        blockNumber: 900 + seq,
      };
    },
    getTransactionStatus: async () => "CONFIRMED",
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
    revealEntryDirect: async () => {
      throw new Error("not used offline");
    },
    verifyBlobOnWalrus: async (): Promise<WalrusReadVerification> => ({
      ok: false,
      blobId: "",
      aggregatorUrl: netCfg.morse.aggregatorUrl,
      httpStatus: 0,
      byteLength: 0,
      actualSha256: "",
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
    mintSlabOnChain: async () => {
      throw new Error("not used offline");
    },
    withdrawSlabOnChain: async () => {
      throw new Error("not used offline");
    },
    burnSlabOnChain: async () => {
      throw new Error("not used offline");
    },
    verifySlabOnChain: async () => {
      throw new Error("not used offline");
    },
  };

  const store = new SealPackStore({
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlab,
    networkConfig: netCfg,
    disableOutboxTimer: true,
  });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
    isMainnet: false,
    promoCodes: netCfg.arc.promoPassCodes,
    adminWallets: [],
  });
  const geminiScout = new GeminiScoutService({ store });

  const { app } = createApp({
    arc: mockArc,
    morse: mockMorse,
    slabNft: mockSlab,
    store,
    walletAuth,
    geminiScout,
    requireWalletAuth: true,
    defaultNetwork: "testnet",
    rateLimitMultiplier: 50,
  });

  return { app, store };
}

async function signWalletSession(port: number, account: ReturnType<typeof privateKeyToAccount>): Promise<string> {
  const nonceRes = await loopbackRequest({
    port,
    method: "POST",
    path: "/api/auth/nonce",
    body: JSON.stringify({ wallet: account.address }),
  });
  expect(nonceRes.status).toBe(200);
  const signature = await account.signMessage({ message: String(nonceRes.json.message) });
  const verifyRes = await loopbackRequest({
    port,
    method: "POST",
    path: "/api/auth/verify",
    body: JSON.stringify({
      wallet: account.address,
      nonce: nonceRes.json.nonce,
      signature,
    }),
  });
  expect(verifyRes.status).toBe(200);
  return String(verifyRes.json.token);
}

const cleanupPaths: string[] = [];
const cleanupServers: http.Server[] = [];

afterEach(async () => {
  for (const s of cleanupServers.splice(0)) {
    await new Promise<void>((res) => s.close(() => res()));
  }
  for (const p of cleanupPaths.splice(0)) {
    try {
      rmSync(p, { force: true });
    } catch {
      // ignore cleanup
    }
  }
});

describe("Pagination Contract & HTTP Endpoints", () => {
  it("parsePaginationParams and buildPaginationMeta handle defaults, legacy mode, clamping, and empty totals", () => {
    const legacy = parsePaginationParams({}, { defaultPageSize: 12, legacyDefaultPageSize: 1000, maxPageSize: 100 });
    expect(legacy).toEqual({ page: 1, pageSize: 1000, offset: 0, explicitPagination: false });

    const explicit = parsePaginationParams(
      { page: "3", pageSize: "24" },
      { defaultPageSize: 12, legacyDefaultPageSize: 1000, maxPageSize: 100 },
    );
    expect(explicit).toEqual({ page: 3, pageSize: 24, offset: 48, explicitPagination: true });

    const invalid = parsePaginationParams(
      { page: "-5", pageSize: "99999", offset: "NaN" },
      { defaultPageSize: 20, maxPageSize: 100 },
    );
    expect(invalid).toEqual({ page: 1, pageSize: 100, offset: 0, explicitPagination: true });

    const byOffset = parsePaginationParams({ offset: 40, limit: 20 }, { defaultPageSize: 20, maxPageSize: 100 });
    expect(byOffset).toEqual({ page: 3, pageSize: 20, offset: 40, explicitPagination: true });

    const clampedOffset = parsePaginationParams(
      { page: 99999, pageSize: 50 },
      { defaultPageSize: 20, maxPageSize: 100, maxOffset: 500 },
    );
    expect(clampedOffset.offset).toBeLessThanOrEqual(500);

    expect(buildPaginationMeta(0, 1, 12)).toEqual({
      page: 1,
      pageSize: 12,
      total: 0,
      totalPages: 0,
      hasNext: false,
      hasPrev: false,
    });
    expect(buildPaginationMeta(25, 2, 12)).toEqual({
      page: 2,
      pageSize: 12,
      total: 25,
      totalPages: 3,
      hasNext: true,
      hasPrev: true,
    });
    expect(buildPaginationMeta(25, 5, 12)).toEqual({
      page: 5,
      pageSize: 12,
      total: 25,
      totalPages: 3,
      hasNext: false,
      hasPrev: true,
    });
  });

  it("paginates /api/collection/:wallet, /api/feed, /api/leaderboard, /api/activity, /api/duels, /api/duels/standings, and /api/vaults", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-pagination-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const carol = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);
    const carolToken = await signWalletSession(port, carol);

    // Seed Alice with 10 paid Spark + Nova pulls, 2 Daily pulls, and 1 buyback
    let txSeq = 1;
    for (let i = 0; i < 2; i++) {
      const res = await loopbackRequest({
        port,
        method: "POST",
        path: "/api/packs/rip",
        headers: { Authorization: `Bearer ${aliceToken}` },
        body: JSON.stringify({
          machineId: i === 0 ? "spark" : "nova",
          playerWallet: alice.address,
          txHash: `0x${(txSeq++).toString(16).padStart(64, "a")}`,
          quantity: 5,
        }),
      });
      expect(res.status).toBe(200);
    }

    // Buy back 1 pull of Alice
    const firstCol = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?page=1&pageSize=4`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(firstCol.status).toBe(200);
    const buybackTargetId = String(((firstCol.json.items as PullRecord[])[0]).pullId);
    const bbRes = await loopbackRequest({
      port,
      method: "POST",
      path: `/api/pulls/${encodeURIComponent(buybackTargetId)}/buyback`,
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ playerWallet: alice.address }),
    });
    expect(bbRes.status).toBe(200);

    // Seed Bob & Carol so leaderboard spans >= 3 wallets
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/packs/rip",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        machineId: "sovereign",
        playerWallet: bob.address,
        txHash: `0x${(txSeq++).toString(16).padStart(64, "b")}`,
        quantity: 3,
      }),
    });
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/packs/rip",
      headers: { Authorization: `Bearer ${carolToken}` },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: carol.address,
        txHash: `0x${(txSeq++).toString(16).padStart(64, "c")}`,
        quantity: 1,
      }),
    });

    // Claim 2 Daily pulls for Alice across different days
    store.setClockForTests(() => new Date(Date.UTC(2026, 11, 20, 12, 0, 0)));
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });
    store.setClockForTests(() => new Date(Date.UTC(2026, 11, 21, 12, 0, 0)));
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });

    // 1. /api/collection/:wallet owner paged + setCounts + statusCounts + disjoint pages + FMV sort
    const colP1 = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?page=1&pageSize=4&sortBy=fmv-desc`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const colP2 = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?page=2&pageSize=4&sortBy=fmv-desc`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const colP3 = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?page=3&pageSize=4&sortBy=fmv-desc`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(colP1.json.totalOwned).toBe(11);
    expect(colP1.json.totalItems).toBe(12);
    expect(colP1.json.setCounts).toEqual({
      all: 12,
      spark: 5,
      nova: 5,
      sovereign: 0,
      daily_capsule: 2,
    });
    expect(colP1.json.statusCounts).toEqual({
      all: 12,
      owned: 11,
      boughtBack: 1,
    });
    expect(colP1.json.pagination).toEqual({
      page: 1,
      pageSize: 4,
      total: 12,
      totalPages: 3,
      hasNext: true,
      hasPrev: false,
    });
    const p1Items = colP1.json.items as PullRecord[];
    const p2Items = colP2.json.items as PullRecord[];
    const p3Items = colP3.json.items as PullRecord[];
    expect(p1Items.length).toBe(4);
    expect(p2Items.length).toBe(4);
    expect(p3Items.length).toBe(4);
    const allIds = [...p1Items, ...p2Items, ...p3Items].map((x) => x.pullId);
    expect(new Set(allIds).size).toBe(12);
    // Verify descending FMV order across page boundary
    expect(p1Items[3].card.fmvUsdc).toBeGreaterThanOrEqual(p2Items[0].card.fmvUsdc);

    // Filter status=BOUGHT_BACK as owner returns 1; as non-owner privacy forces OWNED (excludes BOUGHT_BACK & redacts)
    const ownerBb = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?status=BOUGHT_BACK&page=1&pageSize=4`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect((ownerBb.json.items as PullRecord[]).length).toBe(1);
    const anonCol = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}?status=BOUGHT_BACK&page=1&pageSize=4`,
    });
    expect(anonCol.json.totalOwned).toBe(11);
    expect(anonCol.json.totalBuybackValueUsdc).toBe(0);
    const anonItems = anonCol.json.items as PullRecord[];
    expect(anonItems.every((i) => i.status === "OWNED" && i.salt === "" && i.buybackValueUsdc === 0)).toBe(true);

    // 2. /api/feed excludes FREE_DAILY and returns disjoint pages
    const feed1 = await loopbackRequest({ port, path: "/api/feed?page=1&pageSize=5" });
    const feed2 = await loopbackRequest({ port, path: "/api/feed?page=2&pageSize=5" });
    expect(feed1.status).toBe(200);
    expect((feed1.json.pagination as Record<string, unknown>).total).toBe(14);
    expect((feed1.json.pagination as Record<string, unknown>).totalPages).toBe(3);
    const f1Ids = (feed1.json.items as PullRecord[]).map((x) => x.pullId);
    const f2Ids = (feed2.json.items as PullRecord[]).map((x) => x.pullId);
    expect(f1Ids.length).toBe(5);
    expect(f2Ids.length).toBe(5);
    expect(new Set([...f1Ids, ...f2Ids]).size).toBe(10);

    // 3. /api/leaderboard paged with viewerPage calculation
    const lbP1 = await loopbackRequest({
      port,
      path: `/api/leaderboard?sortBy=score&page=1&pageSize=1&wallet=${carol.address}`,
    });
    expect(lbP1.status).toBe(200);
    expect((lbP1.json.entries as Array<Record<string, unknown>>).length).toBe(1);
    expect(lbP1.json.pagination).toEqual({
      page: 1,
      pageSize: 1,
      total: 3,
      totalPages: 3,
      hasNext: true,
      hasPrev: false,
    });
    const viewerEntry = lbP1.json.viewerEntry as { rank: number };
    expect(viewerEntry.rank).toBe(lbP1.json.viewerPage as number);

    // 4. Play 3 Deck Duels (2 Practice + 1 Ranked Bot) to verify /api/duels, /api/duels/standings & /api/activity pagination
    for (let i = 0; i < 2; i++) {
      const dRes = await loopbackRequest({
        port,
        method: "POST",
        path: "/api/duels/play",
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "Idempotency-Key": `idem-prac-${i}`,
        },
        body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE", usesLoaner: true }),
      });
      expect(dRes.status).toBe(200);
    }
    const opps = await loopbackRequest({
      port,
      path: `/api/duels/opponents?wallet=${alice.address}&seasonId=S1`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const botOffer = (opps.json.opponents as Array<{ defenderIsBot: boolean; matchOfferToken: string }>).find(
      (o) => o.defenderIsBot,
    )!;
    // Save Alice deck from her 3 Spark cards first
    const sparkIds = (
      await loopbackRequest({
        port,
        path: `/api/collection/${alice.address}?set=spark&status=OWNED&page=1&pageSize=10`,
        headers: { Authorization: `Bearer ${aliceToken}` },
      })
    ).json.items as PullRecord[];
    // Pick 3 distinct card definitions within 10 stars
    const chosen: string[] = [];
    const seenDefs = new Set<string>();
    const STAR: Record<string, number> = { common: 1, uncommon: 2, rare: 3, epic: 4, mythic: 5 };
    let usedStars = 0;
    for (const c of p1Items.concat(p2Items, p3Items)) {
      if (c.status !== "OWNED") continue;
      if (seenDefs.has(c.card.id)) continue;
      const st = STAR[c.card.rarity] || 1;
      if (usedStars + st + (2 - chosen.length) > 10) continue;
      seenDefs.add(c.card.id);
      chosen.push(c.pullId);
      usedStars += st;
      if (chosen.length === 3) break;
    }
    expect(chosen.length).toBe(3);
    const saveDeckRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, deckName: "Paged Trio", cardInstanceIds: chosen }),
    });
    expect(saveDeckRes.status).toBe(200);

    const rankedPlay = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Idempotency-Key": "idem-ranked-1",
      },
      body: JSON.stringify({
        wallet: alice.address,
        mode: "RANKED",
        matchOfferToken: botOffer.matchOfferToken,
        seasonId: "S1",
      }),
    });
    expect(rankedPlay.status).toBe(200);

    // Owner /api/duels with page=1&pageSize=2 returns dailySummary + pagination; PRACTICE filter shows 2
    const duelsPage1 = await loopbackRequest({
      port,
      path: `/api/duels?wallet=${alice.address}&page=1&pageSize=2`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(duelsPage1.status).toBe(200);
    expect((duelsPage1.json.duels as unknown[]).length).toBe(2);
    expect(duelsPage1.json.pagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 3,
      totalPages: 2,
      hasNext: true,
      hasPrev: false,
    });
    expect((duelsPage1.json.dailySummary as Record<string, unknown>).rankedSettledToday).toBe(1);

    const practiceOnly = await loopbackRequest({
      port,
      path: `/api/duels?wallet=${alice.address}&mode=PRACTICE&page=1&pageSize=10`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect((practiceOnly.json.duels as unknown[]).length).toBe(2);

    // /api/duels/standings paged returns rank + viewerStanding + pagination
    const standingsRes = await loopbackRequest({
      port,
      path: `/api/duels/standings?seasonId=S1&page=1&pageSize=1&wallet=${alice.address}`,
    });
    expect(standingsRes.status).toBe(200);
    expect((standingsRes.json.standings as Array<{ rank: number }>)[0].rank).toBe(1);
    expect((standingsRes.json.viewerStanding as { wallet: string }).wallet).toBe(
      alice.address.toLowerCase(),
    );
    expect((standingsRes.json.pagination as Record<string, unknown>).total).toBeGreaterThanOrEqual(1);

    // /api/activity paged across page 1 and page 2 with zero overlap
    const act1 = await loopbackRequest({ port, path: "/api/activity?category=all&page=1&pageSize=5" });
    const act2 = await loopbackRequest({ port, path: "/api/activity?category=all&page=2&pageSize=5" });
    expect(act1.status).toBe(200);
    expect(act2.status).toBe(200);
    const a1Ids = (act1.json.events as Array<{ activityId: string }>).map((e) => e.activityId);
    const a2Ids = (act2.json.events as Array<{ activityId: string }>).map((e) => e.activityId);
    expect(a1Ids.length).toBe(5);
    expect(a2Ids.length).toBe(5);
    expect(new Set([...a1Ids, ...a2Ids]).size).toBe(10);
    expect(sparkIds.length).toBeGreaterThanOrEqual(1);

    // 5. /api/vaults archivedPagination shape check
    const vaultsRes = await loopbackRequest({
      port,
      path: "/api/vaults?archivedPage=1&archivedPageSize=2",
    });
    expect(vaultsRes.status).toBe(200);
    expect(vaultsRes.json.archivedPagination).toEqual({
      page: 1,
      pageSize: 2,
      total: 0,
      totalPages: 0,
      hasNext: false,
      hasPrev: false,
    });
  });
});
