import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { getLeaderboardSql, listBattlesPagedSql } from "../dist/db/battlesSqlRepo.js";
import {
  getDuelStandingForWalletSql,
  getDuelStandingsPagedSql,
  HOUSE_BOT_WALLET,
  listDuelsPagedSql,
  playDeckDuelSql,
  saveDuelDeckSql,
} from "../dist/db/deckDuelSqlRepo.js";
import { getWalletCollectionPagedSql, listGlobalPullFeedSql } from "../dist/db/ledgerSqlRepo.js";
import { MIGRATION_016_DOWN_SQL } from "../dist/db/migrations/016_pagination_indexes.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { claimDailyFreePackSql } from "../dist/db/retentionSqlRepo.js";
import { getUnifiedActivityFeedPagedSql, listGiftsPagedSql, listTradesPagedSql } from "../dist/db/socialSqlRepo.js";
import { listVaultsPagedSql } from "../dist/db/vaultSqlRepo.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x4444444444444444444444444444444444444444";
const OFFER_SECRET = "sealpack-pagination-dev-test-secret-32bytes";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdeadf6${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 81000;
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-pagination-test",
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
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pg-seal-${eid}`,
        suiTxDigest: `suitx-pg-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-pg-seal-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload) {
      const canon = canonicalJson(payload);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob-pg-rev-${entryId}`,
        suiTxDigest: `suitx-pg-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-pg-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload) {
      const eid = ++seq;
      const canon = canonicalJson(payload);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pg-pub-${eid}`,
        suiTxDigest: `suitx-pg-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-pg-pub-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyBlobOnWalrus(blobId, expectedSha256) {
      return {
        ok: true,
        blobId,
        aggregatorUrl: "https://aggregator.walrus-testnet.walrus.space",
        httpStatus: 200,
        byteLength: 128,
        actualSha256: expectedSha256,
      };
    },
  };
}

function makeMockArc() {
  let seq = 900;
  return {
    getTreasuryAddress: () => TREASURY_ADDR,
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      seq += 1;
      return {
        txHash: txHash.toLowerCase(),
        blockNumber: 55000 + seq,
        blockHash: randHex(32),
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash.toLowerCase()}`,
        payer: (expectedPayer || makeTestWallet(99)).toLowerCase(),
        recipient: TREASURY_ADDR,
        amountUsdc: minAmountUsdc,
        timestamp: new Date().toISOString(),
        sponsored: false,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      seq += 1;
      const txHash = randHex(32);
      return {
        txHash,
        blockNumber: 55000 + seq,
        blockHash: randHex(32),
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        timestamp: new Date().toISOString(),
        sponsored: true,
      };
    },
    async getPendingNonce() {
      seq += 1;
      return seq;
    },
    async executeBuybackPayout(recipientWallet, amountUsdc) {
      seq += 1;
      const txHash = randHex(32);
      return {
        txHash,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        amountUsdc,
        recipient: recipientWallet,
        blockNumber: 56000 + seq,
      };
    },
  };
}

describe("Pagination & Migration 016 — Neon Postgres Dev Verification", () => {
  let pool;
  let store;
  let repo;

  before(async () => {
    const safety = assertDevBranchSafety();
    console.log(`[pagination.dev.test] Running against Neon branch=${safety.branch}`);
    pool = new Pool({
      connectionString: CONFIG.databaseUrl,
      ssl: CONFIG.databaseUrl.includes("neon.tech") ? { rejectUnauthorized: false } : undefined,
      max: 8,
    });
    await runSchemaAndSeedMigrations(pool);
    const netCfg = { ...getNetworkConfig("testnet"), disableOutboxTimer: true };
    repo = new PostgresRepository(CONFIG.databaseUrl, netCfg);
    store = new SealPackStore({
      repository: repo,
      arc: makeMockArc(),
      morse: makeMockMorse(),
      networkConfig: netCfg,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();
  });

  after(async () => {
    if (pool) await pool.end();
    if (repo) await repo.close();
  });

  it("P0: Migration 016 UP -> DOWN -> re-UP removes and restores all 9 composite indexes cleanly", async () => {
    const expectedIndexes = [
      "idx_card_instances_owner_revealed",
      "idx_card_instances_owner_fmv",
      "idx_card_instances_revealed_feed",
      "idx_sealpack_battles_created_desc",
      "idx_sealpack_gifts_created_desc",
      "idx_sealpack_trades_created_desc",
      "idx_sealpack_trades_status_created",
      "idx_sealpack_vaults_archived_created",
      "idx_duels_ranked_created_desc",
    ];

    const checkIdx = async () => {
      const r = await pool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1::text[])`,
        [expectedIndexes],
      );
      return new Set(r.rows.map((x) => x.indexname));
    };

    const up1 = await checkIdx();
    assert.equal(up1.size, expectedIndexes.length, "All 9 Migration 016 indexes should exist after initial upgrade");

    const ver1 = await pool.query(`SELECT version FROM sealpack_schema_migrations WHERE version = '016'`);
    assert.equal(ver1.rows.length, 1);

    // Execute rollback DDL inside a transaction
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(MIGRATION_016_DOWN_SQL);
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    const downSet = await checkIdx();
    assert.equal(downSet.size, 0, "All 9 Migration 016 indexes must be dropped by MIGRATION_016_DOWN_SQL");
    const verDown = await pool.query(`SELECT version FROM sealpack_schema_migrations WHERE version = '016'`);
    assert.equal(verDown.rows.length, 0);

    // Re-upgrade idempotently
    await runSchemaAndSeedMigrations(pool);
    const up2 = await checkIdx();
    assert.equal(up2.size, expectedIndexes.length, "All 9 Migration 016 indexes must be restored on re-UP");
    const ver2 = await pool.query(`SELECT version FROM sealpack_schema_migrations WHERE version = '016'`);
    assert.equal(ver2.rows.length, 1);
  });

  it("P1: SQL pagination across Collection, Global Feed, Battles, Gifts, Trades, Unified Activity, Duels, Standings & Vaults", async () => {
    const alice = makeTestWallet(1);
    const bob = makeTestWallet(2);
    const carol = makeTestWallet(3);

    // 1. Rip 7 paid packs for Alice (6 Spark + 1 Nova) and buyback 1
    await store.ripPack({ machineId: "spark", playerWallet: alice, txHash: randHex(32), quantity: 5 });
    const spark1 = await store.ripPack({ machineId: "spark", playerWallet: alice, txHash: randHex(32), quantity: 1 });
    await store.ripPack({ machineId: "nova", playerWallet: alice, txHash: randHex(32), quantity: 1 });
    await store.buybackPull({ pullId: spark1.pull.pullId, playerWallet: alice });

    // Claim 2 Daily capsules for Alice across 2 distinct UTC days
    for (let d = 0; d < 2; d++) {
      await repo.withTx((client) =>
        claimDailyFreePackSql(client, {
          wallet: alice,
          nowOverride: new Date(Date.UTC(2026, 11, 1 + d, 12, 0, 0)),
          idempotencyKey: `pg-daily-${d}`,
        }),
      );
    }

    // Collection Paged: 9 total items (8 OWNED, 1 BOUGHT_BACK, 6 spark, 1 nova, 2 daily_capsule)
    const cP1 = await getWalletCollectionPagedSql(pool, {
      wallet: alice,
      includeHistorical: true,
      sortBy: "fmv-desc",
      limit: 4,
      offset: 0,
    });
    const cP2 = await getWalletCollectionPagedSql(pool, {
      wallet: alice,
      includeHistorical: true,
      sortBy: "fmv-desc",
      limit: 4,
      offset: 4,
    });
    const cP3 = await getWalletCollectionPagedSql(pool, {
      wallet: alice,
      includeHistorical: true,
      sortBy: "fmv-desc",
      limit: 4,
      offset: 8,
    });
    const cOut = await getWalletCollectionPagedSql(pool, {
      wallet: alice,
      includeHistorical: true,
      limit: 4,
      offset: 100,
    });
    assert.equal(cP1.totalItems, 9);
    assert.equal(cP1.totalOwned, 8);
    assert.equal(cP1.filteredTotal, 9);
    assert.deepEqual(cP1.setCounts, { all: 9, spark: 6, nova: 1, sovereign: 0, daily_capsule: 2 });
    assert.deepEqual(cP1.statusCounts, { all: 9, owned: 8, boughtBack: 1 });
    assert.equal(cP1.items.length, 4);
    assert.equal(cP2.items.length, 4);
    assert.equal(cP3.items.length, 1);
    assert.equal(cOut.items.length, 0);
    assert.equal(cOut.filteredTotal, 9);
    const uniqIds = new Set([...cP1.items, ...cP2.items, ...cP3.items].map((i) => i.pullId));
    assert.equal(uniqIds.size, 9);
    assert.ok(cP1.items[3].card.fmvUsdc >= cP2.items[0].card.fmvUsdc);

    // Filter test: includeHistorical=false ignores status=BOUGHT_BACK
    const cNonOwner = await getWalletCollectionPagedSql(pool, {
      wallet: alice,
      includeHistorical: false,
      status: "BOUGHT_BACK",
      limit: 10,
      offset: 0,
    });
    assert.equal(cNonOwner.filteredTotal, 8);
    assert.ok(cNonOwner.items.every((i) => i.ownershipState === "OWNED"));

    // 2. Global Pull Feed Paged excludes FREE_DAILY
    const feedP1 = await listGlobalPullFeedSql(pool, { limit: 3, offset: 0 });
    const feedP2 = await listGlobalPullFeedSql(pool, { limit: 3, offset: 3 });
    assert.equal(feedP1.items.length, 3);
    assert.equal(feedP2.items.length, 3);
    assert.ok(feedP1.total >= 7);
    assert.ok([...feedP1.items, ...feedP2.items].every((i) => i.fundingSource !== "FREE_DAILY"));
    assert.equal(new Set([...feedP1.items, ...feedP2.items].map((i) => i.pullId)).size, 6);

    // 3. Battles Paged (2 settled vs bot, 1 open PvP)
    await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: bob,
      txHash: randHex(32),
      fillWithBot: true,
    });
    await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: bob,
      txHash: randHex(32),
      fillWithBot: true,
    });
    await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: bob,
      txHash: randHex(32),
      fillWithBot: false,
    });
    const bAll = await listBattlesPagedSql(pool, { status: "ALL", limit: 2, offset: 0 });
    const bOpen = await listBattlesPagedSql(pool, { status: "OPEN", limit: 2, offset: 0 });
    assert.equal(bAll.battles.length, 2);
    assert.ok(bAll.counts.all >= 3);
    assert.ok(bAll.counts.open >= 1);
    assert.ok(bAll.counts.settled >= 2);
    assert.ok(bOpen.battles.every((b) => b.status === "OPEN"));

    // 4. Gifts Paged & Trades Paged
    const giftsWallet = makeTestWallet(4);
    for (let i = 0; i < 3; i++) {
      await store.createGiftPack({
        machineId: "spark",
        quantity: 1,
        senderWallet: giftsWallet,
        recipientWallet: carol,
        txHash: randHex(32),
      });
    }
    const g1 = await listGiftsPagedSql(pool, { wallet: giftsWallet, status: "PENDING", limit: 2, offset: 0 });
    const g2 = await listGiftsPagedSql(pool, { wallet: giftsWallet, status: "PENDING", limit: 2, offset: 2 });
    assert.equal(g1.total, 3);
    assert.equal(g1.gifts.length, 2);
    assert.equal(g2.gifts.length, 1);

    await store.ripPack({ machineId: "spark", playerWallet: carol, txHash: randHex(32), quantity: 1 });
    const aliceOwned = (
      await getWalletCollectionPagedSql(pool, {
        wallet: alice,
        includeHistorical: false,
        set: "spark",
        limit: 5,
        offset: 0,
      })
    ).items;
    const carolOwned = (
      await getWalletCollectionPagedSql(pool, {
        wallet: carol,
        includeHistorical: false,
        limit: 5,
        offset: 0,
      })
    ).items;
    const trade = await store.createTradeOffer({
      proposerWallet: alice,
      counterpartyWallet: carol,
      offeredCardIds: [aliceOwned[0].pullId],
      requestedCardIds: [carolOwned[0].pullId],
    });
    await store.acceptTradeOffer({ tradeId: trade.tradeId, counterpartyWallet: carol });
    const trRes = await listTradesPagedSql(pool, { wallet: alice, status: "ACCEPTED", limit: 5, offset: 0 });
    assert.equal(trRes.total, 1);
    assert.equal(trRes.trades[0].tradeId, trade.tradeId);

    // 5. Duels & Standings Paged + Unified Activity Feed Paged across page 1 & page 2
    for (let i = 0; i < 3; i++) {
      await repo.withTx((client) =>
        playDeckDuelSql(
          client,
          {
            challengerWallet: carol,
            mode: "PRACTICE",
            usesLoaner: true,
            defenderWallet: HOUSE_BOT_WALLET,
            idempotencyKey: `pg-prac-${i}`,
            offerSecretOverride: OFFER_SECRET,
          },
        ),
      );
    }
    // Alice saves a deck and plays Ranked vs Bot to enter Standings
    const STAR = { common: 1, uncommon: 2, rare: 3, epic: 4, mythic: 5 };
    const pickThreeWithinBudget = (items) => {
      const picked = [];
      const seen = new Set();
      let stars = 0;
      for (const item of items) {
        if (seen.has(item.card.id)) continue;
        const st = STAR[item.card.rarity] || 1;
        if (stars + st + (2 - picked.length) > 10) continue;
        seen.add(item.card.id);
        picked.push(item.pullId);
        stars += st;
        if (picked.length === 3) break;
      }
      return picked;
    };
    let eligibleAlice = (
      await getWalletCollectionPagedSql(pool, {
        wallet: alice,
        includeHistorical: false,
        limit: 20,
        offset: 0,
      })
    ).items;
    let picked = pickThreeWithinBudget(eligibleAlice);
    for (let attempt = 0; attempt < 5 && picked.length < 3; attempt++) {
      await store.ripPack({ machineId: "spark", playerWallet: alice, txHash: randHex(32), quantity: 3 });
      eligibleAlice = (
        await getWalletCollectionPagedSql(pool, {
          wallet: alice,
          includeHistorical: false,
          limit: 50,
          offset: 0,
        })
      ).items;
      picked = pickThreeWithinBudget(eligibleAlice);
    }
    assert.equal(picked.length, 3, "Alice should have 3 distinct definitions within 10 stars");
    await repo.withTx((client) =>
      saveDuelDeckSql(client, { wallet: alice, deckName: "Neon PG Deck", cardInstanceIds: picked }),
    );
    const offers = await repo.listDuelOpponents({
      challengerWallet: alice,
      seasonId: "S1",
      offerSecretOverride: OFFER_SECRET,
    });
    const botOffer = offers.find((o) => o.defenderIsBot);
    assert.ok(botOffer);
    await repo.withTx((client) =>
      playDeckDuelSql(client, {
        challengerWallet: alice,
        mode: "RANKED",
        matchOfferToken: botOffer.matchOfferToken,
        idempotencyKey: "pg-ranked-alice",
        offerSecretOverride: OFFER_SECRET,
      }),
    );

    const dP1 = await listDuelsPagedSql(pool, { wallet: carol, includePractice: true, limit: 2, offset: 0 });
    const dP2 = await listDuelsPagedSql(pool, { wallet: carol, includePractice: true, limit: 2, offset: 2 });
    assert.equal(dP1.total, 3);
    assert.equal(dP1.duels.length, 2);
    assert.equal(dP2.duels.length, 1);
    assert.equal(dP1.dailySummary?.rankedSettledToday, 0);

    const stRes = await getDuelStandingsPagedSql(pool, { seasonId: "S1", limit: 2, offset: 0 });
    assert.ok(stRes.total >= 1);
    assert.equal(stRes.standings[0].rank, 1);
    const aliceSt = await getDuelStandingForWalletSql(pool, { seasonId: "S1", wallet: alice });
    assert.ok(aliceSt);
    assert.ok(aliceSt.rank >= 1);

    const lbRes = await getLeaderboardSql(pool, {
      sortBy: "score",
      page: 1,
      pageSize: 2,
      viewerWallet: alice,
    });
    assert.equal(lbRes.entries.length, 2);
    assert.ok(lbRes.pagination && lbRes.pagination.total >= 3);
    assert.ok(lbRes.viewerEntry && lbRes.viewerPage >= 1);

    // Unified Activity Feed multi-page union check (critical: branch LIMIT (offset+limit))
    const act1 = await getUnifiedActivityFeedPagedSql(pool, { category: "all", limit: 4, offset: 0 });
    const act2 = await getUnifiedActivityFeedPagedSql(pool, { category: "all", limit: 4, offset: 4 });
    assert.equal(act1.events.length, 4);
    assert.equal(act2.events.length, 4);
    assert.ok(act1.total >= 8);
    assert.equal(
      new Set([...act1.events, ...act2.events].map((e) => e.activityId)).size,
      8,
      "Activity Feed pages 1 & 2 must be strictly disjoint",
    );

    // 6. Vaults Paged
    const vaultsRes = await listVaultsPagedSql(pool, { archivedLimit: 3, archivedOffset: 0 });
    assert.ok(vaultsRes && vaultsRes.activeVault);
  });
});
