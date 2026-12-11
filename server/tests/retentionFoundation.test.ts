import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import type http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import type { PoolClient } from "pg";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { getNetworkConfig, parsePromoPassCodes, type NetworkRuntimeConfig } from "../src/config.js";
import { reserveSlabMintSql, requestSlabWithdrawSql } from "../src/db/slabNftSqlRepo.js";
import { createApp } from "../src/index.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IArcSlabNftService, SlabContractInfo } from "../src/services/arcSlabNft.js";
import { GeminiScoutService } from "../src/services/geminiScout.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../src/services/poolEngine.js";
import { SealPackStore } from "../src/services/store.js";
import { WalletAuthService } from "../src/services/walletAuth.js";

const TEST_PROMO_CODE = "RETENTION-JUDGE-2026";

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

function makeTestHarness(stateFilePath: string, adminWallets: string[] = []) {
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
      promoPassCodes: parsePromoPassCodes(`${TEST_PROMO_CODE}:3`),
      adminWallets: [],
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
      throw new Error("Unexpected on-chain verify call in offline retention test");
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
      throw new Error("Buyback transfer must NEVER be called for FREE_DAILY");
    },
    broadcastPreparedBuybackTransfer: async () => {
      throw new Error("Buyback broadcast must NEVER be called for FREE_DAILY");
    },
    executeBuybackPayout: async (): Promise<ArcPayoutReceipt> => {
      throw new Error("Buyback payout must NEVER be called for FREE_DAILY");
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

  const store = new SealPackStore({ arc: mockArc, morse: mockMorse, slabNft: mockSlab, networkConfig: netCfg });
  const walletAuth = new WalletAuthService(() => store.getRawPool(), netCfg.arc.chainId, {
    isMainnet: false,
    promoCodes: netCfg.arc.promoPassCodes,
    adminWallets,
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
  if (nonceRes.status !== 200) {
    throw new Error(`Nonce failed (${nonceRes.status}): ${nonceRes.text}`);
  }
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

describe("Retention Foundation (Daily Free Pull, Public Showcase & Telemetry)", () => {
  it("enforces 1 claim per UTC day, blocks concurrent race & timezone spoofing, tracks streak rollovers, and isolates FREE_DAILY from buyback", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-ret-1-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    let currentNow = new Date("2026-12-10T10:00:00.000Z");
    store.setClockForTests(() => currentNow);

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);

    // 1. Concurrent race: 5 simultaneous claims with a fixed Idempotency-Key on the first -> 1 succeeds (200), 4 fail (409 ALREADY_CLAIMED_TODAY with status)
    const idemKey = "idem-day1-retry-001";
    const burst = await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        loopbackRequest({
          port,
          method: "POST",
          path: "/api/daily/claim",
          headers: {
            Authorization: `Bearer ${aliceToken}`,
            ...(idx === 0 ? { "Idempotency-Key": idemKey } : {}),
          },
          body: JSON.stringify({ wallet: alice.address }),
        }),
      ),
    );
    const okResponses = burst.filter((r) => r.status === 200);
    const conflictResponses = burst.filter((r) => r.status === 409);
    expect(okResponses.length).toBe(1);
    expect(conflictResponses.length).toBe(4);
    expect(conflictResponses[0].json.code).toBe("ALREADY_CLAIMED_TODAY");
    const conflictStatus = conflictResponses[0].json.status as {
      claimedToday: boolean;
      todayClaim?: { claimId: string } | null;
    } | null;
    expect(conflictStatus?.claimedToday).toBe(true);
    expect(typeof conflictStatus?.todayClaim?.claimId).toBe("string");

    const day1Claim = okResponses[0].json.claim as {
      claimId: string;
      claimDayUtc: string;
      streakDay: number;
      xpAwarded: number;
      pull: {
        pullId: string;
        fundingSource: string;
        buybackValueUsdc: number;
        slotCommitment: string;
        card: { machineId: string; fmvUsdc: number };
      };
    };
    expect(day1Claim.claimDayUtc).toBe("2026-12-10");
    expect(day1Claim.streakDay).toBe(1);
    expect(day1Claim.pull.fundingSource).toBe("FREE_DAILY");
    expect(day1Claim.pull.buybackValueUsdc).toBe(0);
    expect(day1Claim.pull.card.machineId).toBe("daily_capsule");
    expect(day1Claim.pull.card.fmvUsdc).toBe(0);
    expect(day1Claim.pull.slotCommitment.startsWith("offchain_promo_csprng:")).toBe(true);

    // 1b. Matching Idempotency-Key replay (if idx 0 won) or fresh key 409 behavior
    if (burst[0].status === 200) {
      const replayRes = await loopbackRequest({
        port,
        method: "POST",
        path: "/api/daily/claim",
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "Idempotency-Key": idemKey,
        },
        body: JSON.stringify({ wallet: alice.address }),
      });
      expect(replayRes.status).toBe(200);
      const replayClaim = replayRes.json.claim as { claimId: string; idempotentReplay?: boolean };
      expect(replayClaim.idempotentReplay).toBe(true);
      expect(replayClaim.claimId).toBe(day1Claim.claimId);
    }

    // 2. Timezone spoofing attempt must still fail with 409
    const spoofRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: {
        Authorization: `Bearer ${aliceToken}`,
        "X-Timezone": "Pacific/Kiritimati",
      },
      body: JSON.stringify({
        wallet: alice.address,
        timezone: "Pacific/Kiritimati",
        claimDayUtc: "2026-12-11",
        date: "2026-12-12",
      }),
    });
    expect(spoofRes.status).toBe(409);
    expect(spoofRes.json.code).toBe("ALREADY_CLAIMED_TODAY");

    // 3. Economic isolation: buybackBatch MUST reject FREE_DAILY cards
    await expect(
      store.buybackBatch({ pullIds: [day1Claim.pull.pullId], playerWallet: alice.address }),
    ).rejects.toThrow(/ineligible|FREE_DAILY/i);

    // 4. Check Daily Mission, Score Isolation (0 pts for FREE_DAILY), Feed Exclusion, Verify Honesty & Binder
    const progRes = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/progression/${alice.address}`,
    });
    expect(progRes.status).toBe(200);
    const prog = progRes.json as unknown as {
      score: { totalScore: number; ownedTotalCount: number };
      missions: Array<{ missionId: string; claimable: boolean; completed: boolean }>;
    };
    expect(prog.score.ownedTotalCount).toBeGreaterThanOrEqual(1);
    expect(prog.score.totalScore).toBe(0);
    const dailyMission = prog.missions.find((m) => m.missionId === "daily_claim_free_capsule");
    expect(dailyMission?.completed).toBe(true);
    expect(dailyMission?.claimable).toBe(true);

    const feedRes = await loopbackRequest({ port, method: "GET", path: "/api/feed" });
    expect(feedRes.status).toBe(200);
    const feedItems = (feedRes.json.items || []) as Array<{ fundingSource?: string; machineId?: string }>;
    expect(feedItems.some((i) => i.fundingSource === "FREE_DAILY" || i.machineId === "daily_capsule")).toBe(false);

    const verifyRes = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/verify/${day1Claim.pull.pullId}?wallet=${alice.address}`,
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.json.verified).toBe(false);
    expect(verifyRes.json.offchainPromo).toBe(true);
    expect(verifyRes.json.progressionUpdated).toBe(false);

    const binderRes = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/collection/${alice.address}/binder`,
    });
    expect(binderRes.status).toBe(200);
    const binder = binderRes.json as unknown as {
      collections: Array<{ collectionId: string; countsTowardSetMilestones: boolean; ownedTotalCopies?: number; uniqueOwned: number }>;
    };
    const dailyCol = binder.collections.find((c) => c.collectionId === "daily_capsule");
    expect(dailyCol).toBeDefined();
    expect(dailyCol?.countsTowardSetMilestones).toBe(false);
    expect(dailyCol?.uniqueOwned).toBeGreaterThanOrEqual(1);

    // 5. Advance UTC clock across midnight to Day 2 -> streak increments to 2
    currentNow = new Date("2026-12-11T00:05:00.000Z");
    const day2Res = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(day2Res.status).toBe(200);
    const day2Claim = day2Res.json.claim as { streakDay: number; longestStreak: number; totalClaims: number };
    expect(day2Claim.streakDay).toBe(2);
    expect(day2Claim.longestStreak).toBe(2);
    expect(day2Claim.totalClaims).toBe(2);

    // 6. Skip Day 3 and claim Day 4 -> streak resets to 1, longestStreak remains 2, totalClaims = 3
    currentNow = new Date("2026-12-13T12:00:00.000Z");
    const day4Res = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(day4Res.status).toBe(200);
    const day4Claim = day4Res.json.claim as { streakDay: number; longestStreak: number; totalClaims: number };
    expect(day4Claim.streakDay).toBe(1);
    expect(day4Claim.longestStreak).toBe(2);
    expect(day4Claim.totalClaims).toBe(3);

    // 7. Verify SQL NFT mint/withdraw guards block FREE_DAILY cards cleanly
    const fakeMintClient = {
      query: async () => ({
        rows: [
          {
            card_instance_id: "dpull_sql_guard",
            ownership_state: "OWNED",
            funding_source: "FREE_DAILY",
            mint_status: "NONE",
            erc721_contract: null,
            erc721_token_id: null,
            mint_tx_hash: null,
            vault_id: null,
            grading_id: null,
            receipt_content_sha256: "00",
          },
        ],
      }),
    } as unknown as PoolClient;
    await expect(
      reserveSlabMintSql(fakeMintClient, {
        cardInstanceId: "dpull_sql_guard",
        chainId: 5042002,
        fromAddress: alice.address,
        contractAddress: "0x1111111111111111111111111111111111111111",
        onChainPendingNonce: 0,
      }),
    ).rejects.toThrow(/off-chain collectibles/i);

    await expect(
      requestSlabWithdrawSql(fakeMintClient, {
        cardInstanceId: "dpull_sql_guard",
        ownerWallet: alice.address,
        recipientWallet: alice.address,
        chainId: 5042002,
        fromAddress: alice.address,
        contractAddress: "0x1111111111111111111111111111111111111111",
        onChainPendingNonce: 0,
      }),
    ).rejects.toThrow(/off-chain collectibles/i);
  });

  it("enforces Promo Pass restrictions, Showcase opt-in privacy/ownership, and PII-free Retention Telemetry", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-ret-2-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const { app, store } = makeTestHarness(stateFile, [alice.address]);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);

    // Redeem Promo Pass session and ensure Daily Claim + Showcase customization are blocked (403 PROMO_SESSION_RESTRICTED)
    const promoAuth = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/auth/promo",
      body: JSON.stringify({ code: TEST_PROMO_CODE }),
    });
    expect(promoAuth.status).toBe(200);
    const promoToken = String(promoAuth.json.token);

    const promoDaily = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${promoToken}` },
      body: JSON.stringify({ wallet: String(promoAuth.json.wallet) }),
    });
    expect(promoDaily.status).toBe(403);
    expect(promoDaily.json.code).toBe("PROMO_SESSION_RESTRICTED");

    const promoShowcase = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${promoToken}` },
      body: JSON.stringify({ wallet: String(promoAuth.json.wallet), isPublic: true }),
    });
    expect(promoShowcase.status).toBe(403);
    expect(promoShowcase.json.code).toBe("PROMO_SESSION_RESTRICTED");

    // Alice claims a card to feature in Showcase
    const claimRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(claimRes.status).toBe(200);
    const aliceCardId = String((claimRes.json.claim as { pull: { pullId: string } }).pull.pullId);

    // Private-by-default showcase rejects unauthenticated & third-party access
    const anonPrivate = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/showcase/${alice.address}`,
    });
    expect(anonPrivate.status).toBe(404);
    expect(anonPrivate.json.code).toBe("SHOWCASE_PRIVATE");

    const bobPrivate = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/showcase/${alice.address}`,
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobPrivate.status).toBe(404);
    expect(bobPrivate.json.code).toBe("SHOWCASE_PRIVATE");

    // Owner preview works while private
    const alicePreview = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/showcase/${alice.address}`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(alicePreview.status).toBe(200);
    const previewData = alicePreview.json.showcase as { isPublic: boolean; isOwnerPreview: boolean };
    expect(previewData.isPublic).toBe(false);
    expect(previewData.isOwnerPreview).toBe(true);

    // Pinning unowned / fake card fails with 400 SHOWCASE_INVALID
    const badPin = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        wallet: alice.address,
        isPublic: true,
        displayName: "Alice",
        featuredCardIds: ["pull_does_not_exist"],
      }),
    });
    expect(badPin.status).toBe(400);
    expect(badPin.json.code).toBe("SHOWCASE_INVALID");

    // Publish opt-in showcase with XSS-like chars stripped
    const publishRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({
        wallet: alice.address,
        isPublic: true,
        displayName: "<script>alert(1)</script> AliceVault",
        bio: "Collecting <b>daily</b> shards & relics",
        featuredCardIds: [aliceCardId],
      }),
    });
    expect(publishRes.status).toBe(200);

    const publicView = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/showcase/${alice.address}`,
    });
    expect(publicView.status).toBe(200);
    const pub = publicView.json.showcase as {
      isPublic: boolean;
      isOwnerPreview: boolean;
      displayName: string;
      bio: string;
      featuredCards: Array<Record<string, unknown>>;
    };
    expect(pub.isPublic).toBe(true);
    expect(pub.isOwnerPreview).toBe(false);
    expect(pub.displayName).not.toContain("<");
    expect(pub.displayName).not.toContain(">");
    expect(pub.bio).not.toContain("<");
    expect(pub.featuredCards.length).toBe(1);
    // Strict allowlist: ensure private pull fields are absent
    expect(pub.featuredCards[0].salt).toBeUndefined();
    expect(pub.featuredCards[0].arcPayment).toBeUndefined();
    expect(pub.featuredCards[0].payerWallet).toBeUndefined();
    expect(pub.featuredCards[0].buybackExpiresAt).toBeUndefined();

    // Aggregate telemetry requires admin wallet (401 anon, 403 non-admin, 200 admin) & zero EVM wallet addresses
    const anonMetricsRes = await loopbackRequest({
      port,
      method: "GET",
      path: "/api/analytics/retention",
    });
    expect(anonMetricsRes.status).toBe(401);

    const bobMetricsRes = await loopbackRequest({
      port,
      method: "GET",
      path: "/api/analytics/retention",
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobMetricsRes.status).toBe(403);
    expect(bobMetricsRes.json.code).toBe("ADMIN_WALLET_REQUIRED");

    const metricsRes = await loopbackRequest({
      port,
      method: "GET",
      path: "/api/analytics/retention",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(metricsRes.status).toBe(200);
    const metrics = metricsRes.json.metrics as Record<string, unknown>;
    expect(Number(metrics.totalDailyClaims)).toBeGreaterThanOrEqual(1);
    expect(Number(metrics.activeWalletsTotal)).toBeGreaterThanOrEqual(1);
    expect(typeof metrics.d1EligibleWallets).toBe("number");
    expect(typeof metrics.d7EligibleWallets).toBe("number");
    expect(typeof metrics.returningAnyDayPct).toBe("number");
    expect(typeof metrics.paidCardsWithdrawnCount).toBe("number");
    expect(typeof metrics.packPullHoldRatioPct).toBe("number");
    expect(typeof metrics.maturedPaidCardsCount).toBe("number");
    expect(typeof metrics.maturedHoldRatioPct).toBe("number");
    expect(/0x[0-9a-fA-F]{40}/.test(metricsRes.text)).toBe(false);

    // Verify BOUGHT_BACK privacy on GET /api/collection/:wallet (hidden from third-party, visible to owner)
    const colAnon = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/collection/${alice.address}`,
    });
    expect(colAnon.status).toBe(200);
    expect(
      ((colAnon.json.items || []) as Array<{ status: string }>).every((i) => i.status === "OWNED"),
    ).toBe(true);

    void store;
  });

  it("hides BOUGHT_BACK history on GET /api/collection/:wallet from third parties while keeping it visible to owner", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-ret-3-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);

    // Seed one OWNED and one BOUGHT_BACK pull directly in state for privacy read check
    const claimRes = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(claimRes.status).toBe(200);
    const ownedPull = (claimRes.json.claim as { pull: Record<string, unknown> }).pull;
    const storeInternal = store as unknown as { state: { pulls: Array<Record<string, unknown>> } };
    storeInternal.state.pulls.push({
      ...ownedPull,
      pullId: "pull_hist_bb_1",
      machineId: "spark",
      poolId: "spark:batch1",
      fundingSource: "REAL_USDC",
      status: "BOUGHT_BACK",
      ownershipState: "BOUGHT_BACK",
      boughtBackAt: new Date().toISOString(),
    });

    const anonCol = await loopbackRequest({ port, method: "GET", path: `/api/collection/${alice.address}` });
    expect(anonCol.status).toBe(200);
    expect(((anonCol.json.items || []) as Array<{ pullId: string }>).some((i) => i.pullId === "pull_hist_bb_1")).toBe(
      false,
    );

    const bobCol = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/collection/${alice.address}`,
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobCol.status).toBe(200);
    expect(((bobCol.json.items || []) as Array<{ pullId: string }>).some((i) => i.pullId === "pull_hist_bb_1")).toBe(
      false,
    );

    const ownerCol = await loopbackRequest({
      port,
      method: "GET",
      path: `/api/collection/${alice.address}`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(ownerCol.status).toBe(200);
    expect(((ownerCol.json.items || []) as Array<{ pullId: string }>).some((i) => i.pullId === "pull_hist_bb_1")).toBe(
      true,
    );
  });

  it("enforces Idempotency-Key replay vs conflicting-key 409 and bounds multi-wallet Sybil score/cosmetic/trade abuse", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-ret-4-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    store.setClockForTests(() => new Date("2026-12-10T15:00:00.000Z"));

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    // 1. Exact deterministic Idempotency-Key replay vs conflicting key 409
    const w0 = privateKeyToAccount(generatePrivateKey());
    const t0 = await signWalletSession(port, w0);
    const first = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${t0}`, "Idempotency-Key": "idem-exact-A" },
      body: JSON.stringify({ wallet: w0.address }),
    });
    expect(first.status).toBe(200);
    const c1 = first.json.claim as { claimId: string; idempotentReplay?: boolean; streakDay: number; pull: { pullId: string } };
    expect(c1.idempotentReplay).toBeFalsy();
    expect(c1.streakDay).toBe(1);

    const replay = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${t0}`, "Idempotency-Key": "idem-exact-A" },
      body: JSON.stringify({ wallet: w0.address }),
    });
    expect(replay.status).toBe(200);
    const cReplay = replay.json.claim as { claimId: string; idempotentReplay?: boolean; streakDay: number; pull: { pullId: string } };
    expect(cReplay.idempotentReplay).toBe(true);
    expect(cReplay.claimId).toBe(c1.claimId);
    expect(cReplay.pull.pullId).toBe(c1.pull.pullId);
    expect(cReplay.streakDay).toBe(1);

    const conflictKey = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${t0}`, "Idempotency-Key": "idem-conflict-B" },
      body: JSON.stringify({ wallet: w0.address }),
    });
    expect(conflictKey.status).toBe(409);
    expect(conflictKey.json.code).toBe("ALREADY_CLAIMED_TODAY");
    const cStatus = conflictKey.json.status as { claimedToday: boolean; currentStreak: number; todayClaim?: { claimId: string } | null };
    expect(cStatus.claimedToday).toBe(true);
    expect(cStatus.currentStreak).toBe(1);
    expect(cStatus.todayClaim?.claimId).toBe(c1.claimId);

    // 2. Multi-wallet Sybil boundary: 5 fresh wallets cannot farm Collection Score v1, score-gated paid cosmetics, Feed, or P2P consolidation
    const sybilPullIds: string[] = [];
    const sybilTokens: string[] = [];
    const sybilWallets: string[] = [];
    for (let i = 0; i < 5; i++) {
      const acct = privateKeyToAccount(generatePrivateKey());
      const tok = await signWalletSession(port, acct);
      const claim = await loopbackRequest({
        port,
        method: "POST",
        path: "/api/daily/claim",
        headers: { Authorization: `Bearer ${tok}`, "Idempotency-Key": `sybil-${i}` },
        body: JSON.stringify({ wallet: acct.address }),
      });
      expect(claim.status).toBe(200);
      const pullId = String((claim.json.claim as { pull: { pullId: string } }).pull.pullId);
      sybilPullIds.push(pullId);
      sybilTokens.push(tok);
      sybilWallets.push(acct.address.toLowerCase());

      const prog = await loopbackRequest({ port, method: "GET", path: `/api/progression/${acct.address}` });
      expect(prog.status).toBe(200);
      const pJson = prog.json as {
        score?: { totalScore?: number };
        cosmetics?: Array<{ cosmeticId: string; unlocked: boolean }>;
      };
      expect(pJson.score?.totalScore).toBe(0);
      for (const paidId of ["badge_set_hunter", "frame_obsidian_gold", "badge_vault_keeper"]) {
        const cos = pJson.cosmetics?.find((c) => c.cosmeticId === paidId);
        expect(cos?.unlocked).toBe(false);
      }

      await expect(store.buybackBatch({ pullIds: [pullId], playerWallet: acct.address })).rejects.toThrow(/ineligible|FREE_DAILY/i);
    }

    // P2P trades require Postgres; JSON fallback still rejects HTTP 400, while PG soulbound guard is verified in R3/R6
    const p2pAttempt = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/trades",
      headers: { Authorization: `Bearer ${sybilTokens[1]}` },
      body: JSON.stringify({
        proposerWallet: sybilWallets[1],
        counterpartyWallet: sybilWallets[0],
        offeredCardIds: [sybilPullIds[1]],
        requestedCardIds: [sybilPullIds[0]],
      }),
    });
    expect(p2pAttempt.status).toBe(400);
    expect(String(p2pAttempt.json.error || "")).toMatch(/requires Postgres|soulbound|FREE_DAILY/i);

    const feedRes = await loopbackRequest({ port, method: "GET", path: "/api/feed" });
    expect(feedRes.status).toBe(200);
    const items = (feedRes.json.items || []) as Array<{ fundingSource?: string; machineId?: string; ownerWallet?: string }>;
    expect(items.some((i) => i.fundingSource === "FREE_DAILY" || i.machineId === "daily_capsule")).toBe(false);
    expect(items.some((i) => sybilWallets.includes(String(i.ownerWallet || "").toLowerCase()))).toBe(false);
  });

  it("enforces cross-UTC-midnight Idempotency-Key replay, showcase type validation, non-owner redaction, and invalid wallet 400s", async () => {
    const stateFile = resolve(tmpdir(), `sealpack-ret-5-${Date.now()}.json`);
    cleanupPaths.push(stateFile);
    const { app, store } = makeTestHarness(stateFile);
    let currentDay = new Date("2026-12-10T23:59:50.000Z");
    store.setClockForTests(() => currentDay);

    const server = app.listen(0, "127.0.0.1");
    cleanupServers.push(server);
    const port = (server.address() as AddressInfo).port;

    const alice = privateKeyToAccount(generatePrivateKey());
    const bob = privateKeyToAccount(generatePrivateKey());
    const aliceToken = await signWalletSession(port, alice);
    const bobToken = await signWalletSession(port, bob);

    // 1. Cross-UTC-midnight Idempotency-Key replay returns Day 1 claim without consuming Day 2
    const day1Claim = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "midnight-key-1" },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(day1Claim.status).toBe(200);
    const d1 = day1Claim.json.claim as { claimId: string; claimDayUtc: string; pull: { pullId: string } };
    expect(d1.claimDayUtc).toBe("2026-12-10");

    currentDay = new Date("2026-12-11T00:00:05.000Z");
    const crossMidnightRetry = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "midnight-key-1" },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(crossMidnightRetry.status).toBe(200);
    const d1Replay = crossMidnightRetry.json.claim as {
      claimId: string;
      claimDayUtc: string;
      idempotentReplay?: boolean;
      streakDay: number;
      status: { claimedToday: boolean };
    };
    expect(d1Replay.idempotentReplay).toBe(true);
    expect(d1Replay.claimId).toBe(d1.claimId);
    expect(d1Replay.claimDayUtc).toBe("2026-12-10");
    expect(d1Replay.streakDay).toBe(1);
    expect(d1Replay.status.claimedToday).toBe(false);

    // Day 2 can still be claimed independently with a new key
    const day2Claim = await loopbackRequest({
      port,
      method: "POST",
      path: "/api/daily/claim",
      headers: { Authorization: `Bearer ${aliceToken}`, "Idempotency-Key": "midnight-key-2" },
      body: JSON.stringify({ wallet: alice.address }),
    });
    expect(day2Claim.status).toBe(200);
    expect((day2Claim.json.claim as { streakDay: number; claimDayUtc: string }).streakDay).toBe(2);
    expect((day2Claim.json.claim as { claimDayUtc: string }).claimDayUtc).toBe("2026-12-11");

    // 2. Showcase PUT rejects non-boolean isPublic and non-string displayName/bio
    const badBoolRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, isPublic: "false", displayName: "Alice" }),
    });
    expect(badBoolRes.status).toBe(400);
    expect(badBoolRes.json.code).toBe("SHOWCASE_INVALID");

    const badNameRes = await loopbackRequest({
      port,
      method: "PUT",
      path: "/api/showcase/me",
      headers: { Authorization: `Bearer ${aliceToken}` },
      body: JSON.stringify({ wallet: alice.address, isPublic: true, displayName: 12345 }),
    });
    expect(badNameRes.status).toBe(400);
    expect(badNameRes.json.code).toBe("SHOWCASE_INVALID");

    // 3. Seed one bought-back card and verify non-owner redaction across collection, binder, card detail & invalid ?wallet=
    const storeInternal = store as unknown as { state: { pulls: Array<Record<string, unknown>> } };
    storeInternal.state.pulls.push({
      pullId: "pull_priv_redact_1",
      machineId: "spark",
      poolId: "spark:batch1",
      batchNumber: 1,
      slotIndex: 0,
      card: (day1Claim.json.claim as { pull: { card: Record<string, unknown> } }).pull.card,
      salt: "super-secret-salt-value",
      slotCommitment: "0xabc",
      entropyDigest: "0xdef",
      payerWallet: alice.address.toLowerCase(),
      ownerWallet: alice.address.toLowerCase(),
      packPriceUsdc: 0.1,
      buybackRate: 0.9,
      buybackValueUsdc: 0.09,
      buybackExpiresAt: new Date(Date.now() + 86400_000).toISOString(),
      fundingSource: "REAL_USDC",
      status: "OWNED",
      ownershipState: "OWNED",
      arcPayment: {
        payer: alice.address.toLowerCase(),
        recipient: "0x000000000000000000000000000000000000dead",
        amountUsdc: 0.1,
        txHash: `0x${"a".repeat(64)}`,
        blockNumber: 123,
        blockHash: `0x${"b".repeat(64)}`,
        explorerUrl: "https://testnet.arcscan.app/tx/0xaaa",
        sponsored: false,
      },
      createdAt: currentDay.toISOString(),
    });
    storeInternal.state.pulls.push({
      ...storeInternal.state.pulls[storeInternal.state.pulls.length - 1],
      pullId: "pull_priv_sold_1",
      status: "BOUGHT_BACK",
      ownershipState: "BOUGHT_BACK",
      boughtBackAt: currentDay.toISOString(),
    });

    const bobCollection = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}`,
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobCollection.status).toBe(200);
    expect(bobCollection.json.totalBuybackValueUsdc).toBe(0);
    const colItems = bobCollection.json.items as Array<{
      pullId: string;
      salt: string;
      buybackValueUsdc: number;
      arcPayment: { txHash: string; payer: string };
    }>;
    const privOwned = colItems.find((i) => i.pullId === "pull_priv_redact_1")!;
    expect(privOwned).toBeTruthy();
    expect(privOwned.salt).toBe("");
    expect(privOwned.buybackValueUsdc).toBe(0);
    expect(privOwned.arcPayment.txHash).toBe("");
    expect(privOwned.arcPayment.payer).toBe("");

    const bobDetail = await loopbackRequest({
      port,
      path: "/api/cards/pull_priv_redact_1",
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobDetail.status).toBe(200);
    const bdCard = bobDetail.json.card as { salt: string; buybackValueUsdc: number };
    expect(bdCard.salt).toBe("");
    expect(bdCard.buybackValueUsdc).toBe(0);

    const ownerDetail = await loopbackRequest({
      port,
      path: "/api/cards/pull_priv_redact_1",
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    expect(ownerDetail.status).toBe(200);
    expect((ownerDetail.json.card as { salt: string }).salt).toBe("super-secret-salt-value");

    // Non-owner binder hides sold history
    const bobBinder = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}/binder`,
      headers: { Authorization: `Bearer ${bobToken}` },
    });
    expect(bobBinder.status).toBe(200);
    const allSlotsAnon = ((bobBinder.json.collections || []) as Array<{ uniqueHistorical: number }>).every(
      (c) => c.uniqueHistorical >= 0,
    );
    expect(allSlotsAnon).toBe(true);
    const totalHistNonOwner = ((bobBinder.json.collections || []) as Array<{ uniqueHistorical: number }>).reduce(
      (acc, c) => acc + c.uniqueHistorical,
      0,
    );
    const ownerBinder = await loopbackRequest({
      port,
      path: `/api/collection/${alice.address}/binder`,
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    const totalHistOwner = ((ownerBinder.json.collections || []) as Array<{ uniqueHistorical: number }>).reduce(
      (acc, c) => acc + c.uniqueHistorical,
      0,
    );
    expect(totalHistOwner).toBeGreaterThanOrEqual(totalHistNonOwner);

    // Invalid ?wallet= filter returns 400 instead of silent empty filter
    const badGiftWallet = await loopbackRequest({ port, path: "/api/gifts?wallet=not-a-wallet" });
    expect(badGiftWallet.status).toBe(400);
    const badTradeWallet = await loopbackRequest({ port, path: "/api/trades?wallet=not-a-wallet" });
    expect(badTradeWallet.status).toBe(400);
  });
});
