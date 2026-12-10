import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { P0_COSMETICS_SEED, P0_MISSIONS_SEED } from "../dist/services/progression.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x1111111111111111111111111111111111111111";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdeadc2${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 19000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-p2-test",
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
        blobId: `blob-p2-seal-${eid}`,
        suiTxDigest: `suitx-p2-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p2-seal-${eid}`,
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
        blobId: `blob-p2-rev-${entryId}`,
        suiTxDigest: `suitx-p2-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p2-rev-${entryId}`,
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
        blobId: `blob-p2-pub-${eid}-${randomBytes(3).toString("hex")}`,
        suiTxDigest: `suitx-p2-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p2-pub-${eid}`,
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
  let txNum = 300;
  return {
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 400;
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
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      return {
        payer: expectedPayer || TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: 880000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      const hash = randHex(32);
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: hash,
        blockNumber: 980000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        sponsored: true,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 990000 + txNum++,
      };
    },
  };
}

describe("SealPack P2 Social Economy DEV Neon Suite", () => {
  let dbPool;
  let rootRepo;
  const stores = [];

  const baseCfg = getNetworkConfig("testnet");
  const testNetCfg = {
    ...baseCfg,
    arc: { ...baseCfg.arc, slabContractAddress: "" },
    storage: { ...baseCfg.storage, databaseUrl: CONFIG.databaseUrl },
  };
  const disabledSlabNft = {
    getContractInfo() {
      return {
        enabled: false,
        contractAddress: null,
        explorerUrl: null,
        chainId: CONFIG.arcChainId,
        network: "Arc Testnet",
        standard: "ERC-721",
      };
    },
  };

  function makeStore() {
    const store = new SealPackStore({
      arc: makeMockArc(),
      morse: makeMockMorse(),
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: new PostgresRepository(CONFIG.databaseUrl, testNetCfg),
      disableOutboxTimer: true,
    });
    stores.push(store);
    return store;
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL is required");
    const cleanUrl = CONFIG.databaseUrl.trim();
    dbPool = new Pool({
      connectionString: cleanUrl,
      ssl: cleanUrl.includes("neon.tech") || cleanUrl.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
    });
    await runSchemaAndSeedMigrations(dbPool);
    rootRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    await rootRepo.init();
  });

  after(async () => {
    for (const s of stores) {
      await s.close().catch(() => {});
    }
    await rootRepo?.close().catch(() => {});
    await dbPool?.end().catch(() => {});
  });

  it("S1: verifies P2 schema/seed and DB triggers block illegal gift, trade, and TRADE_PENDING transitions", async () => {
    const missionCountRes = await dbPool.query(`SELECT COUNT(*)::int AS cnt FROM sealpack_missions`);
    assert.equal(missionCountRes.rows[0].cnt, P0_MISSIONS_SEED.length);

    const cosmeticCountRes = await dbPool.query(`SELECT COUNT(*)::int AS cnt FROM sealpack_cosmetics`);
    assert.equal(cosmeticCountRes.rows[0].cnt, P0_COSMETICS_SEED.length);

    const p2Missions = await dbPool.query(
      `SELECT mission_id FROM sealpack_missions WHERE mission_id IN ('milestone_gift_1_pack', 'milestone_complete_1_trade') ORDER BY mission_id`,
    );
    assert.equal(p2Missions.rows.length, 2);

    const p2Cosmetics = await dbPool.query(
      `SELECT cosmetic_id FROM sealpack_cosmetics WHERE cosmetic_id IN ('frame_emerald_exchange', 'badge_generous_breaker') ORDER BY cosmetic_id`,
    );
    assert.equal(p2Cosmetics.rows.length, 2);

    // Insert synthetic OPENED gift & ACCEPTED trade and assert terminal transitions fail in trigger
    const giftId = `gift_trig_${randomBytes(4).toString("hex")}`;
    const tradeId = `trd_trig_${randomBytes(4).toString("hex")}`;
    const wA = makeTestWallet(1);
    const wB = makeTestWallet(2);

    await dbPool.query(
      `
      INSERT INTO sealpack_gifts (
        gift_id, machine_id, quantity, total_cost_usdc,
        sender_wallet, recipient_wallet, arc_tx_hash, arc_block_hash,
        arc_block_number, arc_explorer_url, status, expires_at
      ) VALUES ($1, 'spark', 1, 0.5, $2, $3, $4, $5, 1, 'https://example.test/tx', 'OPENED', NOW() + interval '1 day')
      `,
      [giftId, wA, wB, randHex(32), randHex(32)],
    );
    await assert.rejects(
      () => dbPool.query(`UPDATE sealpack_gifts SET status = 'PENDING' WHERE gift_id = $1`, [giftId]),
      /Illegal gift status transition/i,
    );

    await dbPool.query(
      `
      INSERT INTO sealpack_trades (
        trade_id, proposer_wallet, counterparty_wallet, status, expires_at
      ) VALUES ($1, $2, $3, 'ACCEPTED', NOW() + interval '1 day')
      `,
      [tradeId, wA, wB],
    );
    await assert.rejects(
      () => dbPool.query(`UPDATE sealpack_trades SET status = 'OPEN' WHERE trade_id = $1`, [tradeId]),
      /Illegal trade status transition/i,
    );
  });

  it("S2: executes Gift Pack lifecycle, Arc replay protection, recipient-only atomic claim race, XP/missions, and Walrus outbox anchor", async () => {
    const store = makeStore();
    const sender = makeTestWallet(10);
    const recipient = makeTestWallet(11);
    const stranger = makeTestWallet(12);
    const fixedTx = randHex(32);

    const createdGift = await store.createGiftPack({
      machineId: "spark",
      quantity: 1,
      senderWallet: sender,
      recipientWallet: recipient,
      message: "Happy P2 launch!",
      txHash: fixedTx,
    });
    assert.equal(createdGift.status, "PENDING");
    assert.equal(createdGift.senderWallet, sender);
    assert.equal(createdGift.recipientWallet, recipient);

    // Replay with same Arc txHash must fail
    await assert.rejects(
      () =>
        store.createGiftPack({
          machineId: "spark",
          quantity: 1,
          senderWallet: sender,
          recipientWallet: recipient,
          txHash: fixedTx,
        }),
      /already redeemed|already consumed|Replay/i,
    );

    // Sender XP +30 and milestone_gift_1_pack claimable
    const senderProgBefore = await store.getProgression(sender);
    assert.ok(senderProgBefore.xp.totalXp >= 30);
    const giftMission = senderProgBefore.missions.find((m) => m.missionId === "milestone_gift_1_pack");
    assert.ok(giftMission && giftMission.completed && giftMission.claimable);

    // Sender & stranger cannot claim someone else's gift
    await assert.rejects(
      () => store.claimGiftPack({ giftId: createdGift.giftId, claimerWallet: sender }),
      /designated recipient/i,
    );
    await assert.rejects(
      () => store.claimGiftPack({ giftId: createdGift.giftId, claimerWallet: stranger }),
      /designated recipient/i,
    );

    // Concurrent double-claim race: exactly 1 succeeds, 1 fails
    const [claimA, claimB] = await Promise.allSettled([
      store.claimGiftPack({ giftId: createdGift.giftId, claimerWallet: recipient }),
      store.claimGiftPack({ giftId: createdGift.giftId, claimerWallet: recipient }),
    ]);
    const fulfilledClaims = [claimA, claimB].filter((r) => r.status === "fulfilled");
    const rejectedClaims = [claimA, claimB].filter((r) => r.status === "rejected");
    assert.equal(fulfilledClaims.length, 1);
    assert.equal(rejectedClaims.length, 1);

    const claimed = fulfilledClaims[0].value;
    assert.equal(claimed.status, "OPENED");
    assert.equal(claimed.revealedCards.length, 1);

    // Drain ANCHOR_WALRUS_GIFT outbox job and flush anchors
    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    const cardId = claimed.revealedCards[0].cardInstanceId;
    const cardDetail = await store.getCardDetail(cardId);
    assert.equal(cardDetail.originType, "GIFT_PULL");
    assert.equal(cardDetail.ownershipState, "OWNED");
    assert.equal(cardDetail.currentOwnerWallet, recipient);
    assert.ok(cardDetail.proofs.some((p) => p.proofKind === "GIFT_RECEIPT"));

    const giftReloaded = await rootRepo.getGiftDetail(createdGift.giftId);
    assert.ok(giftReloaded?.walrusBlobId, "Expected Walrus blobId on opened gift");

    const recProg = await store.getProgression(recipient);
    assert.ok(recProg.xp.totalXp >= 25);

    // Cancel flow: create a 2nd sponsored gift and cancel by sender
    const giftToCancel = await store.createGiftPack({
      machineId: "spark",
      quantity: 1,
      senderWallet: sender,
      recipientWallet: recipient,
      demoSponsored: true,
    });
    await assert.rejects(
      () => store.cancelGiftPack({ giftId: giftToCancel.giftId, senderWallet: stranger }),
      /Only the gift sender can cancel/i,
    );
    const cancelled = await store.cancelGiftPack({ giftId: giftToCancel.giftId, senderWallet: sender });
    assert.equal(cancelled.status, "CANCELLED");
  });

  it("S3: enforces P2P card escrow (TRADE_PENDING), buyback lock, double-offer exclusion, atomic swap, Walrus anchor, and cancel unlock", async () => {
    const store = makeStore();
    const alice = makeTestWallet(20);
    const bob = makeTestWallet(21);

    // Give Alice and Bob 1 card each via ripPack
    const aliceRip = await store.ripPack({
      machineId: "spark",
      playerWallet: alice,
      quantity: 1,
      demoSponsored: true,
    });
    const bobRip = await store.ripPack({
      machineId: "spark",
      playerWallet: bob,
      quantity: 1,
      demoSponsored: true,
    });
    const aliceCardId = aliceRip.pulls[0].pullId;
    const bobCardId = bobRip.pulls[0].pullId;

    const aliceProgBefore = await store.getProgression(alice);
    const bobProgBefore = await store.getProgression(bob);
    assert.equal(aliceProgBefore.score.ownedTotalCount, 1);
    assert.equal(bobProgBefore.score.ownedTotalCount, 1);

    // Concurrent double-offer on Alice's card -> only 1 can lock via uq_trade_items_one_active_per_card
    const [offer1, offer2] = await Promise.allSettled([
      store.createTradeOffer({
        proposerWallet: alice,
        counterpartyWallet: bob,
        offeredCardIds: [aliceCardId],
        requestedCardIds: [bobCardId],
        note: "Swap 1",
      }),
      store.createTradeOffer({
        proposerWallet: alice,
        counterpartyWallet: bob,
        offeredCardIds: [aliceCardId],
        requestedCardIds: [bobCardId],
        note: "Duplicate Swap",
      }),
    ]);
    const wonOffers = [offer1, offer2].filter((r) => r.status === "fulfilled");
    const lostOffers = [offer1, offer2].filter((r) => r.status === "rejected");
    assert.equal(wonOffers.length, 1);
    assert.equal(lostOffers.length, 1);

    const openTrade = wonOffers[0].value;
    assert.equal(openTrade.status, "OPEN");

    // Verify Alice's card is TRADE_PENDING & blocked from direct trigger and buyback
    const lockedCard = await store.getCardDetail(aliceCardId);
    assert.equal(lockedCard.ownershipState, "TRADE_PENDING");

    await assert.rejects(
      () => dbPool.query(`UPDATE sealpack_card_instances SET ownership_state = 'BUYBACK_PENDING' WHERE card_instance_id = $1`, [aliceCardId]),
      /Illegal ownership_state transition/i,
    );
    await assert.rejects(
      () => store.buybackPull({ pullId: aliceCardId, playerWallet: alice }),
      /reserved in an open trade|locked|not owned|TRADE_PENDING/i,
    );

    // Cancel flow unlocks Alice's card back to OWNED so buyback or a fresh trade works
    const cancelledTrade = await store.cancelTradeOffer({ tradeId: openTrade.tradeId, actorWallet: alice });
    assert.equal(cancelledTrade.status, "CANCELLED");

    const unlockedCard = await store.getCardDetail(aliceCardId);
    assert.equal(unlockedCard.ownershipState, "OWNED");

    // Re-propose & Accept Swap (concurrent double-accept -> only 1 succeeds)
    const trade2 = await store.createTradeOffer({
      proposerWallet: alice,
      counterpartyWallet: bob,
      offeredCardIds: [aliceCardId],
      requestedCardIds: [bobCardId],
      note: "Final atomic swap",
    });

    const [acc1, acc2] = await Promise.allSettled([
      store.acceptTradeOffer({ tradeId: trade2.tradeId, counterpartyWallet: bob }),
      store.acceptTradeOffer({ tradeId: trade2.tradeId, counterpartyWallet: bob }),
    ]);
    const wonAcc = [acc1, acc2].filter((r) => r.status === "fulfilled");
    const lostAcc = [acc1, acc2].filter((r) => r.status === "rejected");
    assert.equal(wonAcc.length, 1);
    assert.equal(lostAcc.length, 1);

    const accepted = wonAcc[0].value;
    assert.equal(accepted.status, "ACCEPTED");

    // Drain ANCHOR_WALRUS_TRADE outbox job
    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    // Verify ownership swapped atomically in both card_instances and dual-written sealpack_pulls
    const aliceCardAfter = await store.getCardDetail(aliceCardId);
    const bobCardAfter = await store.getCardDetail(bobCardId);
    assert.equal(aliceCardAfter.ownershipState, "OWNED");
    assert.equal(aliceCardAfter.currentOwnerWallet, bob);
    assert.ok(aliceCardAfter.ownershipTimeline.some((e) => e.eventType === "TRADE_LOCKED"));
    assert.ok(aliceCardAfter.ownershipTimeline.some((e) => e.eventType === "TRADE_TRANSFERRED"));
    assert.ok(aliceCardAfter.proofs.some((p) => p.proofKind === "TRADE_RECEIPT"));

    assert.equal(bobCardAfter.ownershipState, "OWNED");
    assert.equal(bobCardAfter.currentOwnerWallet, alice);

    const tradeReloaded = await rootRepo.getTradeDetail(trade2.tradeId);
    assert.ok(tradeReloaded?.walrusBlobId, "Expected Walrus blobId on accepted trade");

    // Progression & trade mission check for both wallets
    const aliceProgAfter = await store.getProgression(alice);
    const bobProgAfter = await store.getProgression(bob);
    assert.ok(aliceProgAfter.xp.totalXp >= aliceProgBefore.xp.totalXp + 50);
    assert.ok(bobProgAfter.xp.totalXp >= bobProgBefore.xp.totalXp + 50);
    const aliceTradeMission = aliceProgAfter.missions.find((m) => m.missionId === "milestone_complete_1_trade");
    assert.ok(aliceTradeMission && aliceTradeMission.completed);
  });

  it("S4: returns unified Activity Feed across all, pulls, battles, gifts, and trades filters", async () => {
    const store = makeStore();
    const [allEvents, pullEvents, giftEvents, tradeEvents] = await Promise.all([
      store.getActivityFeed({ category: "all", limit: 30 }),
      store.getActivityFeed({ category: "pulls", limit: 20 }),
      store.getActivityFeed({ category: "gifts", limit: 20 }),
      store.getActivityFeed({ category: "trades", limit: 20 }),
    ]);

    assert.ok(allEvents.length > 0, "Expected unified activity feed items");
    assert.ok(pullEvents.length > 0 && pullEvents.every((e) => e.category === "pulls"));
    assert.ok(giftEvents.length > 0 && giftEvents.every((e) => e.category === "gifts"));
    assert.ok(tradeEvents.length > 0 && tradeEvents.every((e) => e.category === "trades"));
  });
});
