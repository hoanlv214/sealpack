import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, parsePromoPassCodes, type NetworkRuntimeConfig } from "../src/config.js";
import { createApp } from "../src/index.js";
import type {
  ArcPaymentProof,
  ArcPayoutReceipt,
  ArcTreasuryInfo,
  IArcUsdcService,
} from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
import { DUEL_VERIFICATION_LABEL } from "../src/services/deckDuelEngine.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type {
  IMorseWalrusService,
  MorseStatus,
  WalrusReadVerification,
} from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore, type PullRecord } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

const TEST_PROMO_CODE = "DUEL-PROMO-2026";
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
      promoPassCodes: parsePromoPassCodes(`${TEST_PROMO_CODE}:5`),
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
      treasuryBalanceUsdc: 50,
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

const STAR_BY_RARITY: Record<string, number> = {
  common: 1,
  uncommon: 2,
  rare: 3,
  epic: 4,
  mythic: 5,
};

let txCounter = 1;
async function seedPaidDeckCards(port: number, wallet: string, token: string): Promise<PullRecord[]> {
  const picked: PullRecord[] = [];
  const seenDef = new Set<string>();
  let stars = 0;

  for (const machineId of ["spark", "nova", "sovereign", "spark", "nova"] as const) {
    if (picked.length >= 3) break;
    const txHash = `0x${(txCounter++).toString(16).padStart(64, "d")}`;
    const res = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/packs/rip",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ machineId, playerWallet: wallet, txHash, quantity: 1 }),
    });
    expect(res.status).toBe(200);
    const pulls = res.json.pulls as PullRecord[];
    const pull = pulls[0];
    if (seenDef.has(pull.card.id)) continue;
    const st = STAR_BY_RARITY[pull.card.rarity] || 1;
    const rem = 3 - (picked.length + 1);
    if (stars + st + rem > 10) continue;
    seenDef.add(pull.card.id);
    stars += st;
    picked.push(pull);
  }
  expect(picked.length).toBe(3);
  return picked;
}

async function seedThreeDailyCards(
  port: number,
  wallet: string,
  token: string,
  setClock: (d: Date) => void,
  startDayIndex = 1,
): Promise<PullRecord[]> {
  const picked: PullRecord[] = [];
  const seenDef = new Set<string>();
  for (let d = 0; d < 24 && picked.length < 3; d++) {
    setClock(new Date(Date.UTC(2026, 11, startDayIndex + d, 12, 0, 0)));
    const res = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ wallet }),
    });
    expect(res.status).toBe(200);
    const claim = res.json.claim as { pull: PullRecord };
    if (!seenDef.has(claim.pull.card.id)) {
      seenDef.add(claim.pull.card.id);
      picked.push(claim.pull);
    }
  }
  expect(picked.length).toBe(3);
  return picked;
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

describe("Phase 3C — 3-Slab Deck Duel HTTP Integration", () => {
  it("enforces wallet auth (401) and rejects Promo Pass (403 PROMO_SESSION_RESTRICTED) on protected Deck Duel routes", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-auth-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app } = makeTestHarness(stateFile);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    // Unauthenticated -> 401 WALLET_AUTH_REQUIRED
    for (const reqSpec of [
      { method: "GET", path: "/api/duels/deck" },
      { method: "PUT", path: "/api/duels/deck", body: JSON.stringify({ cardInstanceIds: ["a", "b", "c"] }) },
      { method: "PUT", path: "/api/duels/defense-consent", body: JSON.stringify({ enabled: true }) },
      { method: "GET", path: "/api/duels/opponents" },
      { method: "POST", path: "/api/duels/play", body: JSON.stringify({ mode: "PRACTICE", usesLoaner: true }) },
    ]) {
      const r = await loopbackRequest({ port, ...reqSpec });
      expect(r.status).toBe(401);
      expect(r.json.code).toBe("WALLET_AUTH_REQUIRED");
    }

    // Redeem Promo Pass -> 403 PROMO_SESSION_RESTRICTED on all 5 routes
    const redeemRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/auth/promo",
      body: JSON.stringify({ code: TEST_PROMO_CODE }),
    });
    expect(redeemRes.status).toBe(200);
    const promoWallet = String(redeemRes.json.wallet);
    const promoToken = String(redeemRes.json.token);

    for (const reqSpec of [
      { method: "GET", path: "/api/duels/deck" },
      {
        method: "PUT",
        path: "/api/duels/deck",
        body: JSON.stringify({ wallet: promoWallet, cardInstanceIds: ["a", "b", "c"] }),
      },
      {
        method: "PUT",
        path: "/api/duels/defense-consent",
        body: JSON.stringify({ wallet: promoWallet, enabled: true }),
      },
      { method: "GET", path: "/api/duels/opponents" },
      {
        method: "POST",
        path: "/api/duels/play",
        body: JSON.stringify({ wallet: promoWallet, mode: "PRACTICE", usesLoaner: true }),
      },
    ]) {
      const r = await loopbackRequest({
        port,
        headers: { Authorization: `Bearer ${promoToken}` },
        ...reqSpec,
      });
      expect(r.status).toBe(403);
      expect(r.json.code).toBe("PROMO_SESSION_RESTRICTED");
    }

    // Cross-wallet mutation attempt rejected with 403 WALLET_MISMATCH
    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const crossRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: bob.address, enabled: true }),
    });
    expect(crossRes.status).toBe(403);
    expect(crossRes.json.code).toBe("WALLET_MISMATCH");
  });

  it("enforces Defense opt-in DEFAULT FALSE, Partial Intel privacy, immediate consent revocation, and FREE_DAILY 3/3 Ranked eligibility", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-consent-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    let currentNow = new Date("2026-12-01T12:00:00.000Z");
    store.setClockForTests(() => currentNow);

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);

    // Bob uses 3/3 FREE_DAILY cards
    const bobDaily = await seedThreeDailyCards(port, bob.address, bobToken, (d) => {
      currentNow = d;
    }, 1);
    const aliceCards = await seedPaidDeckCards(port, alice.address, aliceToken);

    // Bob sets Showcase to private with a secret bio that must NEVER leak in Partial Intel
    const showPrivRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        wallet: bob.address,
        isPublic: false,
        displayName: "SecretBobHandle",
        bio: "TOP SECRET VAULT NOTE",
        featuredCardIds: [],
      }),
    });
    expect(showPrivRes.status).toBe(200);

    // Duplicate card definition fails with 400 INVALID_DECK
    const dupSave = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        wallet: alice.address,
        cardInstanceIds: [aliceCards[0].pullId, aliceCards[0].pullId, aliceCards[1].pullId],
      }),
    });
    expect(dupSave.status).toBe(400);
    expect(dupSave.json.code).toBe("INVALID_DECK");

    // Save Bob's FREE_DAILY deck -> isDefenseEligible defaults FALSE
    const bobSave = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        wallet: bob.address,
        deckName: "Free Starter Trio",
        cardInstanceIds: bobDaily.map((p) => p.pullId),
      }),
    });
    expect(bobSave.status).toBe(200);
    const bobDeck = bobSave.json.deck as { isDefenseEligible: boolean; isDeckValid: boolean };
    expect(bobDeck.isDeckValid).toBe(true);
    expect(bobDeck.isDefenseEligible).toBe(false);

    // Save Alice's deck & list opponents -> Bob must NOT appear before opting in
    const aliceSave = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        wallet: alice.address,
        cardInstanceIds: aliceCards.map((p) => p.pullId),
      }),
    });
    expect(aliceSave.status).toBe(200);

    const oppBefore = await loopbackRequest({
      port,
      method: "GET",
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(oppBefore.status).toBe(200);
    const listBefore = oppBefore.json.opponents as Array<{ defenderWallet: string }>;
    expect(listBefore.some((o) => o.defenderWallet === bob.address.toLowerCase())).toBe(false);

    // Bob explicitly opts in
    const consentOn = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, enabled: true }),
    });
    expect(consentOn.status).toBe(200);
    expect((consentOn.json.deck as { isDefenseEligible: boolean }).isDefenseEligible).toBe(true);

    // Alice scouts opponents -> Bob now appears, strictly Partial Intel only
    const oppAfter = await loopbackRequest({
      port,
      method: "GET",
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(oppAfter.status).toBe(200);
    const listAfter = oppAfter.json.opponents as Array<{
      defenderWallet: string;
      defenderDisplayLabel: string;
      matchOfferToken: string;
      partialIntel: {
        totalStars: number;
        revealedVanguard: { cardDefinitionId: string };
      };
    }>;
    const bobOffer = listAfter.find((o) => o.defenderWallet === bob.address.toLowerCase());
    expect(bobOffer).toBeTruthy();
    const rawOffer = JSON.stringify(bobOffer);
    expect(rawOffer.includes("SecretBobHandle")).toBe(false);
    expect(rawOffer.includes("TOP SECRET VAULT NOTE")).toBe(false);
    expect(rawOffer.includes(bobDaily[1].pullId)).toBe(false);
    expect(rawOffer.includes(bobDaily[2].pullId)).toBe(false);
    expect(rawOffer.toLowerCase().includes("fmv")).toBe(false);
    expect(bobOffer!.partialIntel.revealedVanguard.cardDefinitionId).toBe(bobDaily[0].card.id);

    // Bob revokes defense consent -> issued token fails immediately with 409 DEFENDER_DEFENSE_DISABLED
    const consentOff = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, enabled: false }),
    });
    expect(consentOff.status).toBe(200);

    const revokedPlay = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "Idempotency-Key": "idem-revoked-001",
      },
      body: JSON.stringify({
        wallet: alice.address,
        mode: "RANKED",
        matchOfferToken: bobOffer!.matchOfferToken,
      }),
    });
    expect(revokedPlay.status).toBe(409);
    expect(revokedPlay.json.code).toBe("DEFENDER_DEFENSE_DISABLED");
  });

  it("supports Starter Loaner PRACTICE (0 XP/Rating/Mission) while isolating Practice privacy & blocking Loaner in Ranked", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-practice-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app } = makeTestHarness(stateFile);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const carol = privateKeyToAccount(generatePrivateKey());
    const alice = privateKeyToAccount(generatePrivateKey());
    const carolToken = await signWalletSession(port, carol);
    const aliceToken = await signWalletSession(port, alice);

    // Loaner rejected in Ranked
    const rankedLoaner = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${carolToken}` },
      body: JSON.stringify({ wallet: carol.address, mode: "RANKED", usesLoaner: true }),
    });
    expect(rankedLoaner.status).toBe(400);
    expect(rankedLoaner.json.code).toBe("INVALID_DECK");

    // Practice with Loaner succeeds with 0 XP/Rating
    const practiceRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: {
        Authorization: `Bearer ${carolToken}`,
        "Idempotency-Key": "idem-practice-1",
      },
      body: JSON.stringify({ wallet: carol.address, mode: "PRACTICE", usesLoaner: true }),
    });
    expect(practiceRes.status).toBe(200);
    const duel = practiceRes.json.duel as {
      duelId: string;
      mode: string;
      usesLoaner: boolean;
      xpAwarded: number;
      ratingApplied: boolean;
      ratingDelta: number;
    };
    expect(duel.mode).toBe("PRACTICE");
    expect(duel.usesLoaner).toBe(true);
    expect(duel.xpAwarded).toBe(0);
    expect(duel.ratingApplied).toBe(false);
    expect(duel.ratingDelta).toBe(0);

    // Progression XP remains 0 and Duel missions stay at 0
    const progRes = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/progression/${carol.address}`,
    });
    expect(progRes.status).toBe(200);
    const progXp = progRes.json.xp as { totalXp: number };
    const progMissions = progRes.json.missions as Array<{ code: string; progressValue: number }>;
    expect(progXp.totalXp).toBe(0);
    const dailyDuelMission = progMissions.find((m) => m.code === "DAILY_PLAY_1_DUEL");
    expect(dailyDuelMission).toBeDefined();
    expect(dailyDuelMission!.progressValue).toBe(0);

    // Practice duel detail & verify are private to participant (403 DUEL_PRIVATE for Alice/anon)
    const anonDetail = await loopbackRequest({ port, path: `/api/duels/${duel.duelId}` });
    expect(anonDetail.status).toBe(403);
    expect(anonDetail.json.code).toBe("DUEL_PRIVATE");

    const aliceVerify = await loopbackRequest({
      port,
      path: `/api/duels/${duel.duelId}/verify`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(aliceVerify.status).toBe(403);
    expect(aliceVerify.json.code).toBe("DUEL_PRIVATE");

    // Carol (participant) can read her Practice duel and verify it
    const carolDetail = await loopbackRequest({
      port,
      path: `/api/duels/${duel.duelId}`,
      headers: { Authorization: `Bearer ${carolToken}` },
    });
    expect(carolDetail.status).toBe(200);

    const carolVerify = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/duels/${duel.duelId}/verify`,
      headers: { Authorization: `Bearer ${carolToken}` },
    });
    expect(carolVerify.status).toBe(200);
    const verification = carolVerify.json.verification as { consistent: boolean; verificationLabel: string };
    expect(verification.consistent).toBe(true);
    expect(verification.verificationLabel).toBe(DUEL_VERIFICATION_LABEL);
  });

  it("handles Ranked idempotency replay/conflict, offer consumption, pair cooldown, ownership invalidation, privacy, cache, Leaderboard & Activity Feed", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-ranked-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    let currentNow = new Date("2026-12-05T10:00:00.000Z");
    store.setClockForTests(() => currentNow);

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);

    const aliceCards = await seedPaidDeckCards(port, alice.address, aliceToken);
    const bobDailyCards = await seedThreeDailyCards(port, bob.address, bobToken, (d) => {
      currentNow = d;
    }, 5);

    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, cardInstanceIds: aliceCards.map((p) => p.pullId) }),
    });
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, cardInstanceIds: bobDailyCards.map((p) => p.pullId) }),
    });
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, enabled: true }),
    });

    // Also run one Practice match for Alice to ensure Practice NEVER leaks into Showcase, Public Feed, or Anon History
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "alice-prac-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE" }),
    });

    const oppsRes = await loopbackRequest({
      port,
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(oppsRes.status).toBe(200);
    const opponents = oppsRes.json.opponents as Array<{ mode: string; defenderWallet: string; matchOfferToken: string }>;
    const pvpOffer = opponents.find((o) => o.mode === "RANKED_PVP");
    const botOffer = opponents.find((o) => o.mode === "RANKED_BOT");
    expect(pvpOffer).toBeTruthy();
    expect(botOffer).toBeTruthy();

    // Ranked PvP play
    const play1 = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-pvp-01" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: pvpOffer!.matchOfferToken }),
    });
    expect(play1.status).toBe(200);
    expect(play1.json.idempotentReplay).toBe(false);
    expect(play1.json.dailyXpDuelsRemaining).toBe(2);
    expect(play1.json.dailyRatingDuelsRemaining).toBe(4);
    const duel1 = play1.json.duel as { duelId: string; mode: string };
    expect(duel1.mode).toBe("RANKED_PVP");

    // Idempotent replay with same key & payload -> 200 idempotentReplay=true
    const replay1 = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-pvp-01" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: pvpOffer!.matchOfferToken }),
    });
    expect(replay1.status).toBe(200);
    expect(replay1.json.idempotentReplay).toBe(true);
    expect((replay1.json.duel as { duelId: string }).duelId).toBe(duel1.duelId);

    // Idempotency key conflict with different payload -> 409 IDEMPOTENCY_KEY_CONFLICT
    const conflict1 = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-pvp-01" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE" }),
    });
    expect(conflict1.status).toBe(409);
    expect(conflict1.json.code).toBe("IDEMPOTENCY_KEY_CONFLICT");

    // Consumed offer token with DIFFERENT idempotency key -> 409 OFFER_ALREADY_CONSUMED
    const reusedOffer = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-pvp-02" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: pvpOffer!.matchOfferToken }),
    });
    expect(reusedOffer.status).toBe(409);
    expect(reusedOffer.json.code).toBe("OFFER_ALREADY_CONSUMED");

    // Bob reorders his deck -> Bob still excluded by deck-hash-independent pair cooldown!
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({
        wallet: bob.address,
        cardInstanceIds: [bobDailyCards[1].pullId, bobDailyCards[0].pullId, bobDailyCards[2].pullId],
      }),
    });
    const oppsAfterCooldown = await loopbackRequest({
      port,
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(
      (oppsAfterCooldown.json.opponents as Array<{ defenderWallet: string }>).some(
        (o) => o.defenderWallet === bob.address.toLowerCase(),
      ),
    ).toBe(false);

    // Replay Consistency Verification check + honest disclaimer wording
    const verifyRes = await loopbackRequest({ port, path: `/api/duels/${duel1.duelId}/verify` });
    expect(verifyRes.status).toBe(200);
    const ver = verifyRes.json.verification as {
      consistent: boolean;
      verificationLabel: string;
      disclaimer: string;
    };
    expect(ver.consistent).toBe(true);
    expect(ver.verificationLabel).toBe("Replay Consistency Verification");
    expect(ver.disclaimer.toLowerCase().includes("provably fair")).toBe(false);

    // Wallet duel history privacy: Alice's Showcase is PRIVATE -> anon gets 403 DUEL_HISTORY_PRIVATE; Alice gets 200
    const privHistAnon = await loopbackRequest({ port, path: `/api/duels?wallet=${alice.address}` });
    expect(privHistAnon.status).toBe(403);
    expect(privHistAnon.json.code).toBe("DUEL_HISTORY_PRIVATE");

    const privHistOwner = await loopbackRequest({
      port,
      path: `/api/duels?wallet=${alice.address}`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(privHistOwner.status).toBe(200);
    expect((privHistOwner.json.duels as Array<{ mode: string }>).some((d) => d.mode === "PRACTICE")).toBe(true);

    // Publish Alice's Showcase -> anon can read /api/duels?wallet=Alice (Ranked only) and Showcase includes duelProfile
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, isPublic: true, displayName: "AliceDuelist" }),
    });
    const pubHistAnon = await loopbackRequest({ port, path: `/api/duels?wallet=${alice.address}` });
    expect(pubHistAnon.status).toBe(200);
    const anonDuels = pubHistAnon.json.duels as Array<{ mode: string }>;
    expect(anonDuels.length).toBe(1);
    expect(anonDuels[0].mode).toBe("RANKED_PVP");

    const showcaseRes = await loopbackRequest({ port, path: `/api/showcase/${alice.address}` });
    expect(showcaseRes.status).toBe(200);
    const duelProfile = (showcaseRes.json.showcase as { duelProfile: { rating: number; recentDuels: unknown[] } | null })
      .duelProfile;
    expect(duelProfile).toBeTruthy();
    expect(duelProfile!.recentDuels.length).toBe(1);

    // Standings 30s cache hit & invalidation on Ranked Bot match
    const st1 = await loopbackRequest({ port, path: "/api/duels/standings?seasonId=S1" });
    expect(st1.status).toBe(200);
    expect(st1.json.cached).toBeUndefined();
    const st2 = await loopbackRequest({ port, path: "/api/duels/standings?seasonId=S1" });
    expect(st2.status).toBe(200);
    expect(st2.json.cached).toBe(true);

    // Ranked Bot match invalidates cache
    const botPlay = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-bot-01" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: botOffer!.matchOfferToken }),
    });
    expect(botPlay.status).toBe(200);

    const st3 = await loopbackRequest({ port, path: "/api/duels/standings?seasonId=S1" });
    expect(st3.status).toBe(200);
    expect(st3.json.cached).toBeUndefined();

    // Leaderboard sortBy=duels + ZERO FREE_DAILY score inflation
    const lbRes = await loopbackRequest({ port, path: "/api/leaderboard?sortBy=duels" });
    expect(lbRes.status).toBe(200);
    const entries = lbRes.json.entries as Array<{
      wallet: string;
      collectionScoreV1: number;
      duelsPlayed: number;
      duelRating: number;
    }>;
    const bobEntry = entries.find((e) => e.wallet === bob.address.toLowerCase());
    const aliceEntry = entries.find((e) => e.wallet === alice.address.toLowerCase());
    expect(aliceEntry).toBeTruthy();
    expect(aliceEntry!.duelsPlayed).toBe(2);
    expect(bobEntry?.collectionScoreV1 ?? 0).toBe(0);

    // Unified Activity Feed category=duels includes Ranked duels and NEVER Practice duels
    const feedRes = await loopbackRequest({ port, path: "/api/activity?category=duels" });
    expect(feedRes.status).toBe(200);
    const events = feedRes.json.events as Array<{ kind: string; category: string; amountUsdc: number | null; walrusBlobId: string | null }>;
    expect(events.length).toBe(2);
    expect(events.every((e) => e.kind === "DUEL_SETTLED" && e.category === "duels")).toBe(true);
    expect(events.every((e) => e.amountUsdc === null && e.walrusBlobId === null)).toBe(true);

    // Ownership invalidation: Alice buys back card[0] of her deck -> GET deck invalid + play returns 409 CHALLENGER_DECK_INVALIDATED
    const buybackRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/pulls/buyback-batch",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ pullIds: [aliceCards[0].pullId], playerWallet: alice.address }),
    });
    expect(buybackRes.status).toBe(200);

    const deckAfterBb = await loopbackRequest({
      port,
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(deckAfterBb.status).toBe(200);
    expect((deckAfterBb.json.deck as { isDeckValid: boolean }).isDeckValid).toBe(false);

    const oppsAfterBb = await loopbackRequest({
      port,
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const nextBotOffer = (oppsAfterBb.json.opponents as Array<{ mode: string; matchOfferToken: string }>).find(
      (o) => o.mode === "RANKED_BOT",
    )!;
    const playInvalidated = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "idem-invalid-deck" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: nextBotOffer.matchOfferToken }),
    });
    expect(playInvalidated.status).toBe(409);
    expect(playInvalidated.json.code).toBe("CHALLENGER_DECK_INVALIDATED");
  });

  it("enforces season allowlist, PRACTICE prerequisites, stale botSeed rejection, consent on invalid decks, and zero-stat standings exclusion", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-hardening-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    let currentNow = new Date("2026-12-06T10:00:00.000Z");
    store.setClockForTests(() => currentNow);

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const carol = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);
    const carolToken = await signWalletSession(port, carol);

    const aliceCards = await seedPaidDeckCards(port, alice.address, aliceToken);
    const bobCards = await seedThreeDailyCards(port, bob.address, bobToken, (d) => {
      currentNow = d;
    }, 3);

    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, cardInstanceIds: aliceCards.map((p) => p.pullId) }),
    });
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/deck",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, cardInstanceIds: bobCards.map((p) => p.pullId) }),
    });

    // 1. Inactive season rejected on opponents & play
    const badSeasonOpps = await loopbackRequest({
      port,
      path: "/api/duels/opponents?seasonId=S99",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(badSeasonOpps.status).toBe(400);

    const badSeasonPlay = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "bad-season-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE", usesLoaner: true, seasonId: "S99" }),
    });
    expect(badSeasonPlay.status).toBe(400);

    // 2. PRACTICE vs human without defense consent OR without prior same-day RANKED_PVP fails with unified 403
    const pracNonConsented = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "prac-nonconsent-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE", defenderWallet: bob.address }),
    });
    const pracMissingWallet = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "prac-missing-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE", defenderWallet: carol.address }),
    });
    expect(pracNonConsented.status).toBe(403);
    expect(pracMissingWallet.status).toBe(403);
    expect(pracNonConsented.json.code).toBe(pracMissingWallet.json.code);

    // Even once Bob opts in, Alice still gets 403 PRACTICE_REQUIRES_RANKED_FIRST until she plays RANKED_PVP first
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${bobToken}` },
      body: JSON.stringify({ wallet: bob.address, enabled: true }),
    });
    const pracBeforeRanked = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "prac-before-ranked-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "PRACTICE", defenderWallet: bob.address }),
    });
    expect(pracBeforeRanked.status).toBe(403);
    expect(pracBeforeRanked.json.code).toBe("PRACTICE_REQUIRES_RANKED_FIRST");

    // 3. Stale Ranked Bot offer rejection after playing a Bot duel
    const oppsBefore = await loopbackRequest({
      port,
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const staleBotOffer = (oppsBefore.json.opponents as Array<{ mode: string; matchOfferToken: string }>).find(
      (o) => o.mode === "RANKED_BOT",
    )!;
    const oppsFresh = await loopbackRequest({
      port,
      path: "/api/duels/opponents",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const freshBotOffer = (oppsFresh.json.opponents as Array<{ mode: string; matchOfferToken: string }>).find(
      (o) => o.mode === "RANKED_BOT",
    )!;
    const botPlay1 = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "bot-seq-1" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: freshBotOffer.matchOfferToken }),
    });
    expect(botPlay1.status).toBe(200);

    const botPlayStale = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "bot-seq-stale" },
      body: JSON.stringify({ wallet: alice.address, mode: "RANKED", matchOfferToken: staleBotOffer.matchOfferToken }),
    });
    expect(botPlayStale.status).toBe(409);

    // 4. Practice-only participant Carol NEVER appears in Ranked standings
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${carolToken}`, "Idempotency-Key": "carol-prac-only" },
      body: JSON.stringify({ wallet: carol.address, mode: "PRACTICE", usesLoaner: true }),
    });
    const stRes = await loopbackRequest({ port, path: "/api/duels/standings?seasonId=S1" });
    expect(stRes.status).toBe(200);
    const stWallets = (stRes.json.standings as Array<{ wallet: string }>).map((s) => s.wallet);
    expect(stWallets).toContain(alice.address.toLowerCase());
    expect(stWallets).not.toContain(carol.address.toLowerCase());

    // 5. Enabling defense-consent after deck invalidation (buyback) is rejected
    await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, enabled: false }),
    });
    await loopbackRequest({
      port,
      method: "POST",
      path: "/api/pulls/buyback-batch",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ pullIds: [aliceCards[0].pullId], playerWallet: alice.address }),
    });
    const badConsent = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/duels/defense-consent",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, enabled: true }),
    });
    expect(badConsent.status).toBe(409);
    expect(badConsent.json.code).toBe("CHALLENGER_DECK_INVALIDATED");
  });

  it("enforces rateLimitDuelPlay (429 after 15 requests/min on POST /api/duels/play)", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-dd-rl-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app } = makeTestHarness(stateFile);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const player = privateKeyToAccount(generatePrivateKey());
    const token = await signWalletSession(port, player);

    for (let i = 1; i <= 15; i++) {
      const r = await loopbackRequest({
        port,
        method: "POST",
        path: "/api/duels/play",
        headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": `rl-${i}` },
        body: JSON.stringify({ wallet: player.address, mode: "PRACTICE", usesLoaner: true }),
      });
      expect(r.status).toBe(200);
    }

    const blocked = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/duels/play",
      headers: { Authorization: `Bearer ${token}`, "Idempotency-Key": "rl-16" },
      body: JSON.stringify({ wallet: player.address, mode: "PRACTICE", usesLoaner: true }),
    });
    expect(blocked.status).toBe(429);
  });
});
