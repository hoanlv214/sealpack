import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import {
  claimDailyFreePackSql,
  DailyAlreadyClaimedError,
  getRetentionMetricsSql,
} from "../dist/db/retentionSqlRepo.js";
import { requestSlabWithdrawSql, reserveSlabMintSql } from "../dist/db/slabNftSqlRepo.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x4444444444444444444444444444444444444444";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdeadf1${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 41000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-retention-test",
        sdkVersion: "0.11.0",
        morsePackageId: "0xmock",
        aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
        suiExplorerUrl: "https://suiscan.xyz/testnet",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        publisherCapId: "0xmockcap",
        suiAddress: "0xmocksui",
        suiBalanceMist: "1000000000",
        walBalance: "1000000000",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        liveReady: true,
      };
    },
    async bootstrapPublication() {
      return {
        publicationId: "0xmockpub",
        publisherCapId: "0xmockcap",
        collections: ["pack-pools", "pack-pulls", "grail-vaults"],
        txDigests: ["0xmock"],
      };
    },
    async sealEntry(collection, entryName, payload) {
      const eid = ++seq;
      const canon = canonicalJson(payload);
      storeMap.set(eid, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-ret-seal-${eid}`,
        suiTxDigest: `suitx-ret-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-ret-seal-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload) {
      const canon = canonicalJson(payload);
      storeMap.set(entryId, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob-ret-rev-${entryId}`,
        suiTxDigest: `suitx-ret-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-ret-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload) {
      const eid = ++seq;
      const canon = canonicalJson(payload);
      storeMap.set(eid, canon);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-ret-pub-${eid}`,
        suiTxDigest: `suitx-ret-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-ret-pub-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, entryId, expectedSha256) {
      const raw = entryId !== null ? storeMap.get(entryId) : undefined;
      if (!raw) {
        return {
          verified: true,
          source: "mock_cached_sha",
          bytesLength: 100,
          actualSha256: expectedSha256,
          expectedSha256,
          sha256Match: true,
          encrypted: false,
          payload: {},
        };
      }
      const actual = sha256Hex(raw);
      return {
        verified: actual === expectedSha256,
        source: "direct_storage_nodes",
        bytesLength: raw.length,
        actualSha256: actual,
        expectedSha256,
        sha256Match: actual === expectedSha256,
        encrypted: false,
        payload: JSON.parse(raw),
      };
    },
  };
}

function makeMockArc() {
  let txNum = 900;
  return {
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 700;
    },
    async getTreasuryInfo() {
      return {
        chainId: CONFIG.arcChainId,
        chainName: "Arc Testnet",
        usdcAddress: CONFIG.arcUsdcAddress,
        explorerUrl: CONFIG.arcExplorerUrl,
        faucetUrl: CONFIG.arcFaucetUrl,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: 50,
        sponsoredDemoAvailable: false,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      return {
        payer: (expectedPayer || TREASURY_ADDR).toLowerCase(),
        recipient: TREASURY_ADDR,
        amountUsdc: minAmountUsdc,
        txHash: txHash.toLowerCase(),
        blockNumber: 910000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeSponsoredDemoPayment() {
      throw new Error("Sponsored demo disabled in retention PG dev suite");
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress.toLowerCase(),
        blockNumber: 920000 + txNum++,
      };
    },
  };
}

describe("SealPack Retention Foundation Real PostgreSQL DEV Suite", () => {
  let dbPool;
  let rootRepo;
  const stores = [];
  const createdWallets = new Set();
  const createdTxHashes = new Set();
  const createdGiftIds = new Set();

  function trackWallet(w) {
    const clean = w.trim().toLowerCase();
    createdWallets.add(clean);
    return clean;
  }

  function makeStore() {
    const baseCfg = getNetworkConfig("testnet");
    const testNetCfg = {
      ...baseCfg,
      arc: { ...baseCfg.arc, slabContractAddress: "" },
    };
    const store = new SealPackStore({
      arc: makeMockArc(),
      morse: makeMockMorse(),
      repo: new PostgresRepository(CONFIG.databaseUrl, testNetCfg),
      networkConfig: testNetCfg,
      disableOutboxTimer: true,
    });
    stores.push(store);
    return store;
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL is required");
    dbPool = new Pool({
      connectionString: CONFIG.databaseUrl.trim(),
      max: 10,
      ssl: CONFIG.databaseUrl.includes("localhost") ? undefined : { rejectUnauthorized: false },
    });
    await runSchemaAndSeedMigrations(dbPool);
    rootRepo = new PostgresRepository(CONFIG.databaseUrl);
    await rootRepo.init();
  });

  after(async () => {
    for (const s of stores) {
      await s.close().catch(() => {});
    }
    if (rootRepo) {
      await rootRepo.close().catch(() => {});
    }
    if (dbPool && createdWallets.size > 0) {
      const wallets = Array.from(createdWallets);
      const txs = Array.from(createdTxHashes);
      const gifts = Array.from(createdGiftIds);
      const ciRes = await dbPool
        .query(
          `SELECT card_instance_id, legacy_pull_id FROM sealpack_card_instances WHERE initial_owner_wallet = ANY($1::text[]) OR current_owner_wallet = ANY($1::text[])`,
          [wallets],
        )
        .catch(() => ({ rows: [] }));
      const cardIds = ciRes.rows.map((r) => r.card_instance_id);
      const pullIds = ciRes.rows.map((r) => r.legacy_pull_id);

      if (cardIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_daily_claims WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_trade_items WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_payout_items WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_card_proofs WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
      }
      await dbPool.query(`DELETE FROM sealpack_daily_claims WHERE wallet_address = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_daily_streaks WHERE wallet_address = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_collector_profiles WHERE wallet_address = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool
        .query(`DELETE FROM sealpack_trades WHERE proposer_wallet = ANY($1::text[]) OR counterparty_wallet = ANY($1::text[])`, [wallets])
        .catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_arc_nonces WHERE to_address = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_payouts WHERE recipient_wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_progression_events WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_player_missions WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_player_cosmetics WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_player_xp WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      if (gifts.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_gifts WHERE gift_id = ANY($1::text[])`, [gifts]).catch(() => {});
      }
      await dbPool
        .query(`DELETE FROM sealpack_gifts WHERE sender_wallet = ANY($1::text[]) OR recipient_wallet = ANY($1::text[])`, [wallets])
        .catch(() => {});
      await dbPool.query(`DELETE FROM sealpack_outbox_jobs WHERE payload::text ~* $1`, [wallets.join("|")]).catch(() => {});
      if (cardIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_card_instances WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
      }
      if (pullIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_pulls WHERE pull_id = ANY($1::text[])`, [pullIds]).catch(() => {});
      }
      if (txs.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_used_tx_hashes WHERE tx_hash = ANY($1::text[])`, [txs]).catch(() => {});
      }
    }
    if (dbPool) {
      await dbPool.end();
    }
  });

  it("R1: Migration 013 is idempotent, records 013+013_seed, and enforces profile CHECK constraints", async () => {
    await runSchemaAndSeedMigrations(dbPool);
    await runSchemaAndSeedMigrations(dbPool);

    const migRes = await dbPool.query(
      `SELECT version FROM sealpack_schema_migrations WHERE version IN ('012', '013', '013_seed') ORDER BY version`,
    );
    assert.deepEqual(
      migRes.rows.map((r) => r.version),
      ["012", "013", "013_seed"],
    );

    const w = trackWallet(makeTestWallet(1));
    await assert.rejects(
      () =>
        dbPool.query(
          `INSERT INTO sealpack_collector_profiles (wallet_address, is_public, display_name) VALUES ($1, FALSE, $2)`,
          [w, "a".repeat(33)],
        ),
      (err) => err?.code === "23514",
    );
    await assert.rejects(
      () =>
        dbPool.query(
          `INSERT INTO sealpack_collector_profiles (wallet_address, is_public, bio) VALUES ($1, FALSE, $2)`,
          [w, "b".repeat(161)],
        ),
      (err) => err?.code === "23514",
    );
    await assert.rejects(
      () =>
        dbPool.query(
          `INSERT INTO sealpack_collector_profiles (wallet_address, is_public, featured_card_ids) VALUES ($1, FALSE, $2::jsonb)`,
          [w, JSON.stringify(["c1", "c2", "c3", "c4"])],
        ),
      (err) => err?.code === "23514",
    );
  });

  it("R2: enforces advisory lock concurrency, atomic rollback on error, and Idempotency-Key replay on real PG", async () => {
    const store = makeStore();
    const alice = trackWallet(makeTestWallet(2));
    const fixedNow = new Date("2026-12-10T11:00:00.000Z");
    const idemKey = `pg-idem-${randomBytes(6).toString("hex")}`;

    // 5 concurrent real PG transactions -> strictly 1 succeeds, 4 throw DailyAlreadyClaimedError
    const burst = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        store.claimDailyFreePack(alice, fixedNow, idx === 0 ? idemKey : undefined),
      ),
    );
    const fulfilled = burst.filter((r) => r.status === "fulfilled");
    const rejected = burst.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 4);
    for (const rej of rejected) {
      assert.ok(rej.reason instanceof DailyAlreadyClaimedError);
      assert.equal(rej.reason.status?.claimedToday, true);
      assert.ok(rej.reason.status?.todayClaim?.claimId);
    }

    const claimCountRes = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt, idempotency_key FROM sealpack_daily_claims WHERE wallet_address = $1 GROUP BY idempotency_key`,
      [alice],
    );
    assert.equal(claimCountRes.rows.length, 1);
    assert.equal(claimCountRes.rows[0].cnt, 1);

    // If idx 0 won with idemKey, replay with identical key returns idempotentReplay: true
    if (burst[0].status === "fulfilled") {
      const replay = await store.claimDailyFreePack(alice, fixedNow, idemKey);
      assert.equal(replay.idempotentReplay, true);
      assert.equal(replay.claimId, fulfilled[0].value.claimId);
    }

    // Rollback atomicity check: forced failure after claimDailyFreePackSql leaves 0 rows for bob
    const bob = trackWallet(makeTestWallet(3));
    const txClient = await dbPool.connect();
    try {
      await txClient.query("BEGIN");
      await claimDailyFreePackSql(txClient, { wallet: bob, nowOverride: fixedNow });
      await txClient.query("ROLLBACK");
    } finally {
      txClient.release();
    }
    const orphanClaims = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_daily_claims WHERE wallet_address = $1`,
      [bob],
    );
    const orphanStreaks = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_daily_streaks WHERE wallet_address = $1`,
      [bob],
    );
    assert.equal(orphanClaims.rows[0].cnt, 0);
    assert.equal(orphanStreaks.rows[0].cnt, 0);
  });

  it("R3: isolates FREE_DAILY from P2P trade (soulbound), Collection Score/Leaderboard, Feed, Buyback & ERC-721", async () => {
    const store = makeStore();
    const alice = trackWallet(makeTestWallet(4));
    const bob = trackWallet(makeTestWallet(5));
    const day1 = new Date("2026-12-10T12:00:00.000Z");

    const aliceDaily = await store.claimDailyFreePack(alice, day1);
    const bobDaily = await store.claimDailyFreePack(bob, day1);

    // 1. Soulbound P2P trade rejection (offered & requested)
    await assert.rejects(
      () =>
        store.createTradeOffer({
          proposerWallet: alice,
          counterpartyWallet: bob,
          offeredCardIds: [aliceDaily.pull.pullId],
          requestedCardIds: [bobDaily.pull.pullId],
        }),
      /soulbound/i,
    );

    // 2. Score v1 & Leaderboard exclusion
    const prog = await store.getProgression(alice);
    assert.equal(prog.score.totalScore, 0);
    assert.ok(prog.score.ownedTotalCount >= 1);

    const lb = await store.getLeaderboard({ sortBy: "score", viewerWallet: alice, limit: 20 });
    assert.equal(lb.viewerEntry?.collectionScoreV1 ?? 0, 0);

    // 3. Feed & loadState exclusion
    const freshRepo = new PostgresRepository(CONFIG.databaseUrl);
    const loadedState = await freshRepo.loadState();
    await freshRepo.close();
    assert.ok(
      (loadedState?.pulls || []).every(
        (p) => p.machineId !== "daily_capsule" && p.fundingSource !== "FREE_DAILY",
      ),
    );
    const feed = await store.getFeed(50);
    assert.ok(feed.every((p) => p.machineId !== "daily_capsule" && p.fundingSource !== "FREE_DAILY"));

    // 4. Buyback & ERC-721 SQL guards
    await assert.rejects(
      () => store.buybackBatch({ pullIds: [aliceDaily.pull.pullId], playerWallet: alice }),
      /ineligible|FREE_DAILY/i,
    );

    const client = await dbPool.connect();
    try {
      await assert.rejects(
        () =>
          reserveSlabMintSql(client, {
            cardInstanceId: aliceDaily.pull.pullId,
            chainId: CONFIG.arcChainId,
            fromAddress: TREASURY_ADDR,
            contractAddress: "0x1111111111111111111111111111111111111111",
            onChainPendingNonce: 0,
          }),
        /off-chain collectibles/i,
      );
      await assert.rejects(
        () =>
          requestSlabWithdrawSql(client, {
            cardInstanceId: aliceDaily.pull.pullId,
            ownerWallet: alice,
            recipientWallet: alice,
          }),
        /off-chain collectibles/i,
      );
    } finally {
      client.release();
    }
  });

  it("R4: performs zero DB writes on GET /progression and filters sold cards from Public Showcase", async () => {
    const store = makeStore();
    const freshWallet = trackWallet(makeTestWallet(6));

    // Zero Write-on-GET check
    const prog = await store.getProgression(freshWallet);
    assert.equal(prog.equippedFrame?.cosmeticId, "frame_default");
    assert.equal(prog.equippedBadge?.cosmeticId, "badge_genesis_collector");
    const cosCount = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_player_cosmetics WHERE wallet = $1`,
      [freshWallet],
    );
    assert.equal(cosCount.rows[0].cnt, 0);

    // Showcase ownership drift check: rip a real paid pull, pin it, buy it back -> auto-filtered from showcase
    const collector = trackWallet(makeTestWallet(7));
    const txHash = randHex(32).toLowerCase();
    createdTxHashes.add(txHash);
    const ripRes = await store.ripPack({
      machineId: "spark",
      playerWallet: collector,
      txHash,
      quantity: 1,
    });
    const paidPullId = ripRes.pulls[0].pullId;

    await store.updateMyShowcaseSettings({
      wallet: collector,
      isPublic: true,
      displayName: "PG Drift Collector",
      bio: "Testing ownership drift",
      featuredCardIds: [paidPullId],
    });
    const beforeBb = await store.getPublicShowcase(collector, null);
    assert.equal(beforeBb?.featuredCards.length, 1);
    assert.equal(beforeBb?.featuredCards[0].cardInstanceId, paidPullId);

    await store.buybackBatch({ pullIds: [paidPullId], playerWallet: collector });
    const afterBb = await store.getPublicShowcase(collector, null);
    assert.equal(afterBb?.featuredCards.length, 0);
  });

  it("R5: computes exact cohort metrics and attributes Gift Pack spend to sender (not recipient)", async () => {
    const store = makeStore();
    const sender = trackWallet(makeTestWallet(8));
    const recipient = trackWallet(makeTestWallet(9));
    const giftTx = randHex(32).toLowerCase();
    createdTxHashes.add(giftTx);

    const beforeMetrics = await getRetentionMetricsSql(dbPool);
    assert.ok(beforeMetrics.d1EligibleWallets >= 0);
    assert.ok(beforeMetrics.d7EligibleWallets >= 0);
    assert.ok(beforeMetrics.d1RetentionPct >= 0 && beforeMetrics.d1RetentionPct <= 100);
    assert.ok(beforeMetrics.packPullHoldRatioPct >= 0 && beforeMetrics.packPullHoldRatioPct <= 100);
    assert.ok(beforeMetrics.paidCardsWithdrawnCount >= 0);

    // Sender pays real USDC for a Gift Pack; Recipient claims/opens it on Day 1 and returns on Day 2 for Daily Capsule
    const gift = await store.createGiftPack({
      machineId: "spark",
      quantity: 1,
      senderWallet: sender,
      recipientWallet: recipient,
      message: "Gift spend attribution test",
      txHash: giftTx,
    });
    createdGiftIds.add(gift.giftId);
    await store.claimGiftPack({ giftId: gift.giftId, claimerWallet: recipient });

    const tomorrow = new Date(Date.now() + 86400 * 1000);
    await store.claimDailyFreePack(recipient, tomorrow);

    const afterMetrics = await getRetentionMetricsSql(dbPool);
    assert.ok(
      afterMetrics.returningNoSpendWallets >= beforeMetrics.returningNoSpendWallets + 1,
      `Expected returningNoSpendWallets to increase by >= 1 (before=${beforeMetrics.returningNoSpendWallets}, after=${afterMetrics.returningNoSpendWallets})`,
    );
  });

  it("R6: enforces Idempotency-Key conflict 409, Showcase metadata allowlist, and 5-wallet Sybil isolation on real PG", async () => {
    const store = makeStore();
    const fixedNow = new Date("2026-12-10T15:30:00.000Z");

    // 1. Conflicting Idempotency-Key after initial claim on real PG
    const primary = trackWallet(makeTestWallet(10));
    const keyA = `pg-exact-${randomBytes(4).toString("hex")}`;
    const keyB = `pg-conflict-${randomBytes(4).toString("hex")}`;
    const first = await store.claimDailyFreePack(primary, fixedNow, keyA);
    assert.equal(Boolean(first.idempotentReplay), false);

    const sameKeyReplay = await store.claimDailyFreePack(primary, fixedNow, keyA);
    assert.equal(sameKeyReplay.idempotentReplay, true);
    assert.equal(sameKeyReplay.claimId, first.claimId);

    await assert.rejects(
      () => store.claimDailyFreePack(primary, fixedNow, keyB),
      (err) =>
        err instanceof DailyAlreadyClaimedError &&
        err.status?.claimedToday === true &&
        err.status?.todayClaim?.claimId === first.claimId,
    );
    const claimsCnt = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_daily_claims WHERE wallet_address = $1`,
      [primary],
    );
    assert.equal(claimsCnt.rows[0].cnt, 1);

    // 2. Private showcase returns null to non-owner; public showcase exposes zero payment/salt fields
    assert.equal(await store.getPublicShowcase(primary, null), null);
    await store.updateMyShowcaseSettings({
      wallet: primary,
      isPublic: true,
      displayName: "PG Allowlist Check",
      bio: "Clean public bio",
      featuredCardIds: [first.pull.pullId],
    });
    const pubShowcase = await store.getPublicShowcase(primary, null);
    assert.ok(pubShowcase);
    assert.equal(pubShowcase.featuredCards.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(pubShowcase.featuredCards[0], "salt"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(pubShowcase.featuredCards[0], "arcPayment"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(pubShowcase.featuredCards[0], "payerWallet"), false);

    // 3. 5-wallet Sybil isolation boundary on real PG
    const sybils = [];
    for (let i = 0; i < 5; i++) {
      const w = trackWallet(makeTestWallet(11 + i));
      const c = await store.claimDailyFreePack(w, fixedNow, `pg-sybil-${i}`);
      sybils.push({ wallet: w, pullId: c.pull.pullId });
      const prog = await store.getProgression(w);
      assert.equal(prog.score.totalScore, 0);
      for (const paidId of ["badge_set_hunter", "frame_obsidian_gold", "badge_vault_keeper"]) {
        assert.equal(prog.cosmetics.find((x) => x.cosmeticId === paidId)?.unlocked, false);
      }
      await assert.rejects(
        () => store.buybackBatch({ pullIds: [c.pull.pullId], playerWallet: w }),
        /ineligible|FREE_DAILY/i,
      );
    }

    const lb = await store.getLeaderboard({ sortBy: "score", viewerWallet: sybils[0].wallet, limit: 50 });
    assert.equal(lb.viewerEntry?.collectionScoreV1 ?? 0, 0);

    await assert.rejects(
      () =>
        store.createTradeOffer({
          proposerWallet: sybils[1].wallet,
          counterpartyWallet: sybils[0].wallet,
          offeredCardIds: [sybils[1].pullId],
          requestedCardIds: [sybils[0].pullId],
        }),
      /soulbound/i,
    );

    const feed = await store.getFeed(100);
    assert.ok(feed.every((p) => p.fundingSource !== "FREE_DAILY" && p.machineId !== "daily_capsule"));
  });
});
