import { after, afterEach, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { getLeaderboardSql } from "../dist/db/battlesSqlRepo.js";
import {
  DeckDuelError,
  getDuelDetailSql,
  getDuelStandingsSql,
  getMyDuelDeckSql,
  HOUSE_BOT_WALLET,
  listDuelOpponentsSql,
  listDuelsSql,
  playDeckDuelSql,
  saveDuelDeckSql,
  setDefenseConsentSql,
  verifyDuelByIdSql,
} from "../dist/db/deckDuelSqlRepo.js";
import { reserveBuybackBatchSql } from "../dist/db/ledgerSqlRepo.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { claimMissionAtomicSql, getProgressionDataSql } from "../dist/db/progressionSqlRepo.js";
import { PostgresRepository } from "../dist/db/repository.js";
import {
  claimDailyFreePackSql,
  getPublicShowcaseSql,
  updateMyShowcaseSettingsSql,
} from "../dist/db/retentionSqlRepo.js";
import { finalizeSlabMintConfirmedSql, requestSlabWithdrawSql, reserveSlabMintSql } from "../dist/db/slabNftSqlRepo.js";
import { createTradeOfferSql, getUnifiedActivityFeedSql } from "../dist/db/socialSqlRepo.js";
import { computeCollectionScoreV1 } from "../dist/services/progression.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x4444444444444444444444444444444444444444";
const CONTRACT_ADDR = "0x05b312154c4763e46934fb1e1e2449833dea5d8f";
const OFFER_SECRET = "sealpack-phase3b-test-offer-secret-32bytes-minimum";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdead3b${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 61000;
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-deckduel-test",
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
        blobId: `blob-dd-seal-${eid}`,
        suiTxDigest: `suitx-dd-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-dd-seal-${eid}`,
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
        blobId: `blob-dd-rev-${entryId}`,
        suiTxDigest: `suitx-dd-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-dd-rev-${entryId}`,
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
        blobId: `blob-dd-pub-${eid}`,
        suiTxDigest: `suitx-dd-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-dd-pub-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, _entryId, expectedSha256) {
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
    },
  };
}

function makeMockArc() {
  let txNum = 1000;
  return {
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 800;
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
        blockNumber: 930000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeSponsoredDemoPayment() {
      throw new Error("Sponsored demo disabled in deckDuel PG dev suite");
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress.toLowerCase(),
        blockNumber: 940000 + txNum++,
      };
    },
  };
}

describe("SealPack Phase 3B — 3-Slab Deck Duel Real PostgreSQL DEV Suite", () => {
  let dbPool;
  let rootRepo;
  const stores = [];
  const createdWallets = new Set();
  const createdTxHashes = new Set();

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

  async function withTx(fn) {
    return rootRepo.withTx(fn);
  }

  /**
   * Opens 1 Spark + 1 Nova + 1 Sovereign pack so the wallet always has 3 distinct card_definition_ids
   * across all 3 factions (fallback rips another Spark if two Mythics ever happened to exceed 10*).
   */
  async function ripThreeDistinctCards(store, wallet) {
    const picked = [];
    const seenDef = new Set();
    let starsTotal = 0;
    const starMap = { common: 1, uncommon: 2, rare: 3, epic: 4, mythic: 5 };

    for (const machineId of ["spark", "nova", "sovereign", "spark"]) {
      if (picked.length === 3) break;
      const tx = randHex(32);
      createdTxHashes.add(tx.toLowerCase());
      const res = await store.ripPack({
        machineId,
        playerWallet: wallet,
        txHash: tx,
        quantity: 1,
      });
      for (const p of res.pulls) {
        if (picked.length >= 3) break;
        if (seenDef.has(p.card.id)) continue;
        const st = starMap[p.card.rarity] || 1;
        const slotsLeft = 3 - (picked.length + 1);
        if (starsTotal + st + slotsLeft > 10) continue;
        seenDef.add(p.card.id);
        starsTotal += st;
        picked.push(p);
      }
    }
    assert.equal(picked.length, 3, `Expected 3 distinct eligible cards for ${wallet}`);
    return picked;
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL is required");
    dbPool = new Pool({
      connectionString: CONFIG.databaseUrl.trim(),
      max: 12,
      ssl: CONFIG.databaseUrl.includes("localhost") ? undefined : { rejectUnauthorized: false },
    });
    await runSchemaAndSeedMigrations(dbPool);
    rootRepo = new PostgresRepository(CONFIG.databaseUrl);
    await rootRepo.init();
  });

  afterEach(async () => {
    if (dbPool && createdWallets.size > 0) {
      await dbPool
        .query(
          `UPDATE sealpack_duel_decks SET is_defense_eligible = FALSE WHERE wallet_address = ANY($1::text[])`,
          [Array.from(createdWallets)],
        )
        .catch(() => {});
    }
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
      const ciRes = await dbPool
        .query(
          `SELECT card_instance_id, legacy_pull_id FROM sealpack_card_instances WHERE initial_owner_wallet = ANY($1::text[]) OR current_owner_wallet = ANY($1::text[])`,
          [wallets],
        )
        .catch(() => ({ rows: [] }));
      const cardIds = ciRes.rows.map((r) => r.card_instance_id);
      const pullIds = ciRes.rows.map((r) => r.legacy_pull_id);

      await dbPool
        .query(`DELETE FROM sealpack_duels WHERE challenger_wallet = ANY($1::text[]) OR defender_wallet = ANY($1::text[])`, [wallets])
        .catch(() => {});
      await dbPool
        .query(`DELETE FROM sealpack_duel_standings WHERE wallet_address = ANY($1::text[])`, [wallets])
        .catch(() => {});
      await dbPool
        .query(`DELETE FROM sealpack_duel_decks WHERE wallet_address = ANY($1::text[])`, [wallets])
        .catch(() => {});

      if (cardIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_arc_nonces WHERE entity_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_daily_claims WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_trade_items WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_payout_items WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_card_proofs WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_ownership_events WHERE card_instance_id = ANY($1::text[])`, [cardIds]).catch(() => {});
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

  it("D1: Defense opt-in defaults FALSE, requires explicit consent, revokes immediately, and allows 3/3 FREE_DAILY cleanly", async () => {
    const store = makeStore();
    const bob = trackWallet(makeTestWallet(1));
    const alice = trackWallet(makeTestWallet(2));
    const dailyOnlyWallet = trackWallet(makeTestWallet(3));

    const [bobCards, aliceCards] = await Promise.all([
      ripThreeDistinctCards(store, bob),
      ripThreeDistinctCards(store, alice),
    ]);

    // Saving deck keeps isDefenseEligible = FALSE by default
    const bobDeck = await withTx((c) =>
      saveDuelDeckSql(c, {
        wallet: bob,
        deckName: "Bob Vanguard",
        cardInstanceIds: bobCards.map((p) => p.pullId),
      }),
    );
    assert.equal(bobDeck.isDefenseEligible, false);

    // Re-saving deck still preserves FALSE
    const bobDeckReordered = await withTx((c) =>
      saveDuelDeckSql(c, {
        wallet: bob,
        cardInstanceIds: [bobCards[1].pullId, bobCards[0].pullId, bobCards[2].pullId],
      }),
    );
    assert.equal(bobDeckReordered.isDefenseEligible, false);

    // Opponent search does NOT surface Bob before explicit opt-in
    const offersBefore = await listDuelOpponentsSql(dbPool, {
      challengerWallet: alice,
      offerSecretOverride: OFFER_SECRET,
    });
    assert.equal(
      offersBefore.some((o) => o.defenderWallet === bob),
      false,
      "Bob must not appear in opponent offers before opting into defense",
    );

    // Save Alice's deck & enable Bob's Defense consent explicitly
    await withTx((c) =>
      saveDuelDeckSql(c, { wallet: alice, cardInstanceIds: aliceCards.map((p) => p.pullId) }),
    );
    const bobOptedIn = await withTx((c) => setDefenseConsentSql(c, { wallet: bob, enabled: true }));
    assert.equal(bobOptedIn.isDefenseEligible, true);

    // Re-saving deck AFTER opt-in preserves TRUE
    const bobStillOpted = await withTx((c) =>
      saveDuelDeckSql(c, { wallet: bob, cardInstanceIds: bobCards.map((p) => p.pullId) }),
    );
    assert.equal(bobStillOpted.isDefenseEligible, true);

    const offersAfter = await listDuelOpponentsSql(dbPool, {
      challengerWallet: alice,
      offerSecretOverride: OFFER_SECRET,
    });
    const bobOffer = offersAfter.find((o) => o.defenderWallet === bob);
    assert.ok(bobOffer, "Bob must appear once defense consent is explicitly enabled");
    // Partial Intel privacy check: never exposes FMV, cardInstanceId, salt, or private Showcase bio
    const rawOfferJson = JSON.stringify(bobOffer);
    assert.equal(rawOfferJson.includes(bobCards[1].pullId), false);
    assert.equal(rawOfferJson.includes(bobCards[2].pullId), false);
    assert.equal(rawOfferJson.toLowerCase().includes("fmv"), false);

    // Immediate disable invalidates even already-issued offer tokens
    await withTx((c) => setDefenseConsentSql(c, { wallet: bob, enabled: false }));
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: alice,
            mode: "RANKED",
            matchOfferToken: bobOffer.matchOfferToken,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "DEFENDER_DEFENSE_DISABLED",
    );

    // FREE_DAILY: accumulate 3 distinct FREE_DAILY cards over distinct UTC days -> valid in Ranked, 0 collectionScoreV1
    const baseCfg = getNetworkConfig("testnet");
    const dailyPulls = [];
    const seenDailyDefs = new Set();
    for (let dayIdx = 0; dayIdx < 20 && dailyPulls.length < 3; dayIdx++) {
      const claimDate = new Date(Date.UTC(2026, 10, 1 + dayIdx, 12, 0, 0));
      const claimRes = await withTx((c) =>
        claimDailyFreePackSql(c, { wallet: dailyOnlyWallet, nowOverride: claimDate }, baseCfg),
      );
      if (!seenDailyDefs.has(claimRes.pull.card.id)) {
        seenDailyDefs.add(claimRes.pull.card.id);
        dailyPulls.push(claimRes.pull);
      }
    }
    assert.equal(dailyPulls.length, 3, "Expected 3 distinct FREE_DAILY cards across UTC days");

    const dailyDeck = await withTx((c) =>
      saveDuelDeckSql(c, {
        wallet: dailyOnlyWallet,
        deckName: "Free Collector Deck",
        cardInstanceIds: dailyPulls.map((p) => p.pullId),
      }),
    );
    assert.equal(dailyDeck.isDeckValid, true);
    assert.equal(dailyDeck.slots.every((s) => s.fundingSource === "FREE_DAILY"), true);

    const botOffers = await listDuelOpponentsSql(dbPool, {
      challengerWallet: dailyOnlyWallet,
      offerSecretOverride: OFFER_SECRET,
    });
    const botOffer = botOffers.find((o) => o.defenderIsBot);
    assert.ok(botOffer);

    const dailyPlayRes = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: dailyOnlyWallet,
        mode: "RANKED",
        matchOfferToken: botOffer.matchOfferToken,
        offerSecretOverride: OFFER_SECRET,
      }),
    );
    assert.equal(dailyPlayRes.duel.mode, "RANKED_BOT");
    assert.ok(dailyPlayRes.duel.xpAwarded >= 5);

    // Verify 0 inflation to Collection Score v1
    const ciRows = await dbPool.query(
      `SELECT collection_id, card_definition_id, rarity, ownership_state FROM sealpack_card_instances WHERE current_owner_wallet = $1`,
      [dailyOnlyWallet],
    );
    const score = computeCollectionScoreV1(
      ciRows.rows.map((r) => ({
        collectionId: r.collection_id,
        cardDefinitionId: r.card_definition_id,
        rarity: r.rarity,
        ownershipState: r.ownership_state,
      })),
    );
    assert.equal(score.totalScore, 0, "FREE_DAILY cards must NEVER inflate Collection Score v1");
  });

  it("D2: Atomic settlement, Replay Consistency Verification, and strict Practice/Loaner isolation", async () => {
    const store = makeStore();
    const chal = trackWallet(makeTestWallet(4));
    const def = trackWallet(makeTestWallet(5));
    const loanerUser = trackWallet(makeTestWallet(6));

    const [chalCards, defCards] = await Promise.all([
      ripThreeDistinctCards(store, chal),
      ripThreeDistinctCards(store, def),
    ]);
    await withTx((c) => saveDuelDeckSql(c, { wallet: chal, cardInstanceIds: chalCards.map((p) => p.pullId) }));
    await withTx((c) => saveDuelDeckSql(c, { wallet: def, cardInstanceIds: defCards.map((p) => p.pullId) }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: def, enabled: true }));

    // 1. Practice & Loaner with 0 owned cards: 0 XP, 0 Rating, 0 Mission progress
    const loanerPractice = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: loanerUser,
        mode: "PRACTICE",
        defenderWallet: HOUSE_BOT_WALLET,
        usesLoaner: true,
      }),
    );
    assert.equal(loanerPractice.duel.usesLoaner, true);
    assert.equal(loanerPractice.duel.xpAwarded, 0);
    assert.equal(loanerPractice.duel.ratingApplied, false);
    assert.equal(loanerPractice.duel.ratingDelta, 0);

    const loanerProg = await getProgressionDataSql(dbPool, withTx, loanerUser);
    assert.equal(loanerProg.xp.totalXp, 0);
    const loanerPlayMission = loanerProg.missions.find((m) => m.missionId === "daily_play_1_duel");
    assert.equal(loanerPlayMission.progressValue, 0);

    // DB constraint rejects uses_loaner=TRUE on RANKED_PVP
    await assert.rejects(
      () =>
        withTx((c) =>
          c.query(
            `
            INSERT INTO sealpack_duels (
              duel_id, season_id, mode, play_day_utc, challenger_wallet, defender_wallet,
              defender_is_bot, uses_loaner, challenger_deck_hash, defender_deck_hash,
              outcome, tie_breaker_used, challenger_lane_wins, defender_lane_wins,
              challenger_total_power, defender_total_power,
              rating_before, rating_after, raw_rating_delta, rating_delta,
              input_snapshot, combat_log, result_sha256
            )
            VALUES (
              'bad_loaner_chk', 'S1', 'RANKED_PVP', CURRENT_DATE, $1, $2,
              FALSE, TRUE, 'h1', 'h2',
              'DRAW', 'EXACT_DRAW', 1, 1, 300, 300,
              1000, 1000, 0, 0, '{}'::jsonb, '{}'::jsonb, '0'
            )
            `,
            [loanerUser, def],
          ),
        ),
      /chk_duels_loaner_practice_only/,
    );

    // 2. Normal Ranked PvP -> atomic duel + standings + progression + mission claim + verification
    const offers = await listDuelOpponentsSql(dbPool, {
      challengerWallet: chal,
      offerSecretOverride: OFFER_SECRET,
    });
    const pvpOffer = offers.find((o) => o.defenderWallet === def);
    assert.ok(pvpOffer);

    const pvpRes = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: chal,
        mode: "RANKED",
        matchOfferToken: pvpOffer.matchOfferToken,
        offerSecretOverride: OFFER_SECRET,
      }),
    );

    const stored = await getDuelDetailSql(dbPool, pvpRes.duel.duelId);
    assert.ok(stored);
    assert.equal(stored.resultSha256, pvpRes.duel.resultSha256);

    const verification = await verifyDuelByIdSql(dbPool, pvpRes.duel.duelId);
    assert.equal(verification.consistent, true);
    assert.equal(verification.verificationLabel, "Replay Consistency Verification");
    assert.equal(verification.disclaimer.toLowerCase().includes("provably fair"), false);

    // Daily Play 1 Duel mission completed cleanly and can be claimed once
    const progBeforeClaim = await getProgressionDataSql(dbPool, withTx, chal);
    const playMission = progBeforeClaim.missions.find((m) => m.missionId === "daily_play_1_duel");
    assert.equal(playMission.completed, true);
    const claimOut = await claimMissionAtomicSql(dbPool, withTx, {
      wallet: chal,
      missionId: "daily_play_1_duel",
    });
    assert.equal(claimOut.xpAwarded, 15);
    await assert.rejects(
      () => claimMissionAtomicSql(dbPool, withTx, { wallet: chal, missionId: "daily_play_1_duel" }),
      /already claimed/,
    );
  });

  it("D3: Enforces Idempotency-Key replay, 409 conflict, single-use offer consumption, and concurrent 5x replay race", async () => {
    const store = makeStore();
    const chal = trackWallet(makeTestWallet(7));
    const def = trackWallet(makeTestWallet(8));
    const [chalCards, defCards] = await Promise.all([
      ripThreeDistinctCards(store, chal),
      ripThreeDistinctCards(store, def),
    ]);
    await withTx((c) => saveDuelDeckSql(c, { wallet: chal, cardInstanceIds: chalCards.map((p) => p.pullId) }));
    await withTx((c) => saveDuelDeckSql(c, { wallet: def, cardInstanceIds: defCards.map((p) => p.pullId) }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: def, enabled: true }));

    const offers = await listDuelOpponentsSql(dbPool, {
      challengerWallet: chal,
      offerSecretOverride: OFFER_SECRET,
    });
    const pvpOffer = offers.find((o) => o.defenderWallet === def);
    const botOffer = offers.find((o) => o.defenderIsBot);
    assert.ok(pvpOffer && botOffer);

    // Concurrent 5x slam with identical Idempotency-Key + same offer -> strictly 1 duel inserted, 4 replays
    const idemKey = `idem_${randomBytes(6).toString("hex")}`;
    const raceResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: chal,
            mode: "RANKED",
            matchOfferToken: pvpOffer.matchOfferToken,
            idempotencyKey: idemKey,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      ),
    );
    const uniqueDuelIds = new Set(raceResults.map((r) => r.duel.duelId));
    assert.equal(uniqueDuelIds.size, 1, "5 concurrent same-key submissions must produce exactly 1 duel");
    assert.equal(raceResults.filter((r) => !r.idempotentReplay).length, 1);
    assert.equal(raceResults.filter((r) => r.idempotentReplay).length, 4);

    // Same Idempotency-Key with DIFFERENT offer/mode -> 409 IDEMPOTENCY_KEY_CONFLICT
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: chal,
            mode: "RANKED",
            matchOfferToken: botOffer.matchOfferToken,
            idempotencyKey: idemKey,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "IDEMPOTENCY_KEY_CONFLICT",
    );

    // Same offerId with DIFFERENT Idempotency-Key -> 409 OFFER_ALREADY_CONSUMED
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: chal,
            mode: "RANKED",
            matchOfferToken: pvpOffer.matchOfferToken,
            idempotencyKey: `different_${randomBytes(6).toString("hex")}`,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "OFFER_ALREADY_CONSUMED",
    );

    // Concurrent 5x distinct keys racing on the SAME unconsumed botOffer -> strictly 1 succeeds, 4 fail OFFER_ALREADY_CONSUMED
    const botRace = await Promise.allSettled(
      Array.from({ length: 5 }, (_, idx) =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: chal,
            mode: "RANKED",
            matchOfferToken: botOffer.matchOfferToken,
            idempotencyKey: `race_bot_${idx}_${randomBytes(4).toString("hex")}`,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      ),
    );
    const botWins = botRace.filter((r) => r.status === "fulfilled");
    const botRejects = botRace.filter((r) => r.status === "rejected");
    assert.equal(botWins.length, 1, "Single-use offer token must allow strictly 1 settlement across 5 concurrent attempts");
    assert.equal(botRejects.length, 4);
    for (const rej of botRejects) {
      assert.equal(rej.reason instanceof DeckDuelError && rej.reason.code === "OFFER_ALREADY_CONSUMED", true);
    }
  });

  it("D4: Ranked pair cooldown is deck-hash-independent, Practice skips cooldown, and reciprocal Bob->Alice succeeds", async () => {
    const store = makeStore();
    const alice = trackWallet(makeTestWallet(9));
    const bob = trackWallet(makeTestWallet(10));
    const [aliceCards, bobCards] = await Promise.all([
      ripThreeDistinctCards(store, alice),
      ripThreeDistinctCards(store, bob),
    ]);
    await withTx((c) => saveDuelDeckSql(c, { wallet: alice, cardInstanceIds: aliceCards.map((p) => p.pullId) }));
    await withTx((c) => saveDuelDeckSql(c, { wallet: bob, cardInstanceIds: bobCards.map((p) => p.pullId) }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: alice, enabled: true }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: bob, enabled: true }));

    const dayFixed = new Date("2026-12-10T10:00:00.000Z");
    const offers1 = await listDuelOpponentsSql(dbPool, {
      challengerWallet: alice,
      nowOverride: dayFixed,
      offerSecretOverride: OFFER_SECRET,
    });
    const bobOffer1 = offers1.find((o) => o.defenderWallet === bob);
    assert.ok(bobOffer1);

    await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: alice,
        mode: "RANKED",
        matchOfferToken: bobOffer1.matchOfferToken,
        nowOverride: dayFixed,
        offerSecretOverride: OFFER_SECRET,
      }),
    );

    // BOTH Alice and Bob reorder/edit decks to generate brand new deck_hashes
    const aliceEdited = await withTx((c) =>
      saveDuelDeckSql(c, {
        wallet: alice,
        cardInstanceIds: [aliceCards[1].pullId, aliceCards[2].pullId, aliceCards[0].pullId],
      }),
    );
    const bobEdited = await withTx((c) =>
      saveDuelDeckSql(c, {
        wallet: bob,
        cardInstanceIds: [bobCards[2].pullId, bobCards[0].pullId, bobCards[1].pullId],
      }),
    );
    assert.equal(bobEdited.isDefenseEligible, true);

    // Craft a fresh offer for the edited Bob deck on the same UTC day -> DB pair cooldown MUST still reject (deck-hash independent!)
    const { signMatchOfferToken } = await import("../dist/db/deckDuelSqlRepo.js");
    const forgedDayOffer = signMatchOfferToken(
      {
        offerId: `doff_cd_${randomBytes(6).toString("hex")}`,
        seasonId: "S1",
        mode: "RANKED_PVP",
        challengerWallet: alice,
        defenderWallet: bob,
        defenderDeckHash: bobEdited.deckHash,
        defenderIsBot: false,
        exp: dayFixed.getTime() + 60_000,
      },
      { secretOverride: OFFER_SECRET },
    );

    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: alice,
            mode: "RANKED",
            matchOfferToken: forgedDayOffer,
            nowOverride: dayFixed,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "OPPONENT_DAILY_COOLDOWN",
    );

    // Practice vs same Bob on same day MUST succeed with 0 XP / 0 Rating
    const practiceSamePair = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: alice,
        mode: "PRACTICE",
        defenderWallet: bob,
        nowOverride: dayFixed,
      }),
    );
    assert.equal(practiceSamePair.duel.mode, "PRACTICE");
    assert.equal(practiceSamePair.duel.xpAwarded, 0);
    assert.equal(practiceSamePair.duel.ratingApplied, false);

    // Reciprocal match (Bob -> Alice) on the SAME day MUST be allowed
    const aliceCurrent = await getMyDuelDeckSql(dbPool, alice);
    assert.equal(aliceCurrent.deckHash, aliceEdited.deckHash);
    const bobOffers = await listDuelOpponentsSql(dbPool, {
      challengerWallet: bob,
      nowOverride: dayFixed,
      offerSecretOverride: OFFER_SECRET,
    });
    const aliceOfferForBob = bobOffers.find((o) => o.defenderWallet === alice);
    assert.ok(aliceOfferForBob, "Reciprocal Bob -> Alice must remain eligible on the same day");
    const bobVsAlice = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: bob,
        mode: "RANKED",
        matchOfferToken: aliceOfferForBob.matchOfferToken,
        nowOverride: dayFixed,
        offerSecretOverride: OFFER_SECRET,
      }),
    );
    assert.equal(bobVsAlice.duel.challengerWallet, bob);
    assert.equal(bobVsAlice.duel.defenderWallet, alice);
  });

  it("D5: Enforces 3-match XP cap & 5-match Rating cap by settled Ranked count, plus 1099->1100 Bot actualDelta clamp", async () => {
    const store = makeStore();
    const { signMatchOfferToken } = await import("../dist/db/deckDuelSqlRepo.js");
    const alice = trackWallet(makeTestWallet(11));
    const botClimber = trackWallet(makeTestWallet(12));

    const [aliceCards, climberCards] = await Promise.all([
      ripThreeDistinctCards(store, alice),
      ripThreeDistinctCards(store, botClimber),
    ]);
    await withTx((c) => saveDuelDeckSql(c, { wallet: alice, cardInstanceIds: aliceCards.map((p) => p.pullId) }));
    await withTx((c) => saveDuelDeckSql(c, { wallet: botClimber, cardInstanceIds: climberCards.map((p) => p.pullId) }));

    // Prepare 6 distinct defenders
    const defenders = [];
    for (let k = 0; k < 6; k++) {
      const w = trackWallet(makeTestWallet(20 + k));
      const cards = await ripThreeDistinctCards(store, w);
      const deck = await withTx((c) => saveDuelDeckSql(c, { wallet: w, cardInstanceIds: cards.map((p) => p.pullId) }));
      await withTx((c) => setDefenseConsentSql(c, { wallet: w, enabled: true }));
      defenders.push({ wallet: w, deckHash: deck.deckHash });
    }

    const fixedDay = new Date("2026-12-11T09:00:00.000Z");
    const settledResults = [];
    for (let k = 0; k < 6; k++) {
      const tok = signMatchOfferToken(
        {
          offerId: `doff_cap_${k}_${randomBytes(5).toString("hex")}`,
          seasonId: "S1",
          mode: "RANKED_PVP",
          challengerWallet: alice,
          defenderWallet: defenders[k].wallet,
          defenderDeckHash: defenders[k].deckHash,
          defenderIsBot: false,
          exp: fixedDay.getTime() + 120_000,
        },
        { secretOverride: OFFER_SECRET },
      );
      const res = await withTx((c) =>
        playDeckDuelSql(c, {
          challengerWallet: alice,
          mode: "RANKED",
          matchOfferToken: tok,
          nowOverride: fixedDay,
          offerSecretOverride: OFFER_SECRET,
        }),
      );
      settledResults.push(res);
    }

    // Matches 1..3 receive XP; 4..6 strictly 0 XP
    assert.ok(settledResults[0].duel.xpAwarded >= 5);
    assert.ok(settledResults[1].duel.xpAwarded >= 5);
    assert.ok(settledResults[2].duel.xpAwarded >= 5);
    assert.equal(settledResults[3].duel.xpAwarded, 0);
    assert.equal(settledResults[4].duel.xpAwarded, 0);
    assert.equal(settledResults[5].duel.xpAwarded, 0);

    // Matches 4 & 5 had 0 XP yet MUST still consume Ranked Rating slots 4 & 5! Match 6 must hit DAILY_RATING_CAP!
    assert.equal(settledResults[3].duel.ratingApplied, true);
    assert.equal(settledResults[4].duel.ratingApplied, true);
    assert.equal(settledResults[5].duel.ratingApplied, false);
    assert.equal(settledResults[5].duel.ratingCapped, true);
    assert.equal(settledResults[5].duel.ratingCapReason, "DAILY_RATING_CAP");
    assert.equal(settledResults[5].duel.ratingDelta, 0);

    // Verify ledger XP consistency: sealpack_player_xp === SUM(sealpack_progression_events)
    const xpCheck = await dbPool.query(
      `
      SELECT
        COALESCE((SELECT total_xp FROM sealpack_player_xp WHERE wallet = $1), 0)::int AS player_xp,
        COALESCE((SELECT SUM(xp_delta) FROM sealpack_progression_events WHERE wallet = $1), 0)::int AS events_sum
      `,
      [alice],
    );
    assert.equal(xpCheck.rows[0].player_xp, xpCheck.rows[0].events_sum);

    // 1099 -> 1100 Bot actualDelta clamp test
    await dbPool.query(
      `
      INSERT INTO sealpack_duel_standings (season_id, wallet_address, rating, peak_rating)
      VALUES ('S1', $1, 1099, 1099)
      ON CONFLICT (season_id, wallet_address) DO UPDATE SET rating = 1099, peak_rating = 1099
      `,
      [botClimber],
    );

    // Find a fixed test date whose deterministic Bot deck is beaten by climber's deck so we verify actualDelta=+1 (or check actualDelta clamp if won)
    let hit1099Win = false;
    for (let d = 0; d < 25; d++) {
      const testDate = new Date(Date.UTC(2026, 11, 12 + d, 12, 0, 0));
      // Reset climber to 1099 cleanly before trial
      await dbPool.query(
        `UPDATE sealpack_duel_standings SET rating = 1099 WHERE season_id = 'S1' AND wallet_address = $1`,
        [botClimber],
      );
      const botOffers = await listDuelOpponentsSql(dbPool, {
        challengerWallet: botClimber,
        nowOverride: testDate,
        offerSecretOverride: OFFER_SECRET,
      });
      const botOffer = botOffers.find((o) => o.defenderIsBot);
      const res = await withTx((c) =>
        playDeckDuelSql(c, {
          challengerWallet: botClimber,
          mode: "RANKED",
          matchOfferToken: botOffer.matchOfferToken,
          nowOverride: testDate,
          offerSecretOverride: OFFER_SECRET,
        }),
      );
      if (res.duel.outcome === "CHALLENGER_WIN") {
        assert.equal(res.duel.ratingBefore, 1099);
        assert.equal(res.duel.ratingAfter, 1100);
        assert.equal(res.duel.rawRatingDelta, 6);
        assert.equal(res.duel.ratingDelta, 1, "actualDelta MUST be +1 when clamped from 1099 -> 1100");
        assert.equal(res.duel.ratingCapped, true);
        assert.equal(res.duel.ratingCapReason, "BOT_RATING_CAP");
        hit1099Win = true;
        break;
      }
    }
    assert.equal(hit1099Win, true, "Expected botClimber to win at least 1 deterministic bot seed to test 1099->1100 clamp");

    // Once at 1100, subsequent Bot duel must stay capped at 1100 with ratingApplied=false
    const nextDate = new Date("2027-01-15T12:00:00.000Z");
    const offersAt1100 = await listDuelOpponentsSql(dbPool, {
      challengerWallet: botClimber,
      nowOverride: nextDate,
      offerSecretOverride: OFFER_SECRET,
    });
    const botAt1100 = offersAt1100.find((o) => o.defenderIsBot);
    const resAt1100 = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: botClimber,
        mode: "RANKED",
        matchOfferToken: botAt1100.matchOfferToken,
        nowOverride: nextDate,
        offerSecretOverride: OFFER_SECRET,
      }),
    );
    assert.equal(resAt1100.duel.ratingAfter, 1100);
    assert.equal(resAt1100.duel.ratingApplied, false);
    assert.equal(resAt1100.duel.ratingDelta, 0);
  });

  it("D6: Zero deadlocks under real PG concurrency (Alice<->Bob simultaneous, plus Buyback, P2P Trade, and ERC-721 Withdraw races)", async () => {
    const store = makeStore();
    const { signMatchOfferToken } = await import("../dist/db/deckDuelSqlRepo.js");
    const alice = trackWallet(makeTestWallet(30));
    const bob = trackWallet(makeTestWallet(31));

    const [aliceCards, bobCards] = await Promise.all([
      ripThreeDistinctCards(store, alice),
      ripThreeDistinctCards(store, bob),
    ]);
    const aliceDeck = await withTx((c) =>
      saveDuelDeckSql(c, { wallet: alice, cardInstanceIds: aliceCards.map((p) => p.pullId) }),
    );
    const bobDeck = await withTx((c) =>
      saveDuelDeckSql(c, { wallet: bob, cardInstanceIds: bobCards.map((p) => p.pullId) }),
    );
    await withTx((c) => setDefenseConsentSql(c, { wallet: alice, enabled: true }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: bob, enabled: true }));

    // 6A: 5 simultaneous Reciprocal Alice<->Bob races over distinct UTC days -> ZERO deadlocks (40P01)
    for (let round = 0; round < 5; round++) {
      const day = new Date(Date.UTC(2026, 11, 20 + round, 12, 0, 0));
      const tokAB = signMatchOfferToken(
        {
          offerId: `doff_rcp_ab_${round}_${randomBytes(4).toString("hex")}`,
          seasonId: "S1",
          mode: "RANKED_PVP",
          challengerWallet: alice,
          defenderWallet: bob,
          defenderDeckHash: bobDeck.deckHash,
          defenderIsBot: false,
          exp: day.getTime() + 120_000,
        },
        { secretOverride: OFFER_SECRET },
      );
      const tokBA = signMatchOfferToken(
        {
          offerId: `doff_rcp_ba_${round}_${randomBytes(4).toString("hex")}`,
          seasonId: "S1",
          mode: "RANKED_PVP",
          challengerWallet: bob,
          defenderWallet: alice,
          defenderDeckHash: aliceDeck.deckHash,
          defenderIsBot: false,
          exp: day.getTime() + 120_000,
        },
        { secretOverride: OFFER_SECRET },
      );

      const [resAB, resBA] = await Promise.all([
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: alice,
            mode: "RANKED",
            matchOfferToken: tokAB,
            nowOverride: day,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: bob,
            mode: "RANKED",
            matchOfferToken: tokBA,
            nowOverride: day,
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      ]);
      assert.equal(resAB.duel.challengerWallet, alice);
      assert.equal(resBA.duel.challengerWallet, bob);
    }

    const standings = await getDuelStandingsSql(dbPool, { seasonId: "S1", limit: 50 });
    const aStd = standings.find((s) => s.wallet === alice);
    const bStd = standings.find((s) => s.wallet === bob);
    assert.ok(aStd && bStd);
    assert.equal(aStd.wins + aStd.losses + aStd.draws, 5);
    assert.equal(bStd.wins + bStd.losses + bStd.draws, 5);

    // 6B: Concurrent Duel vs Instant Buyback on Alice's slot 0 -> 0 deadlocks + strict post-buyback invalidation
    const raceDayBB = new Date("2027-02-01T12:00:00.000Z");
    const tokBB = signMatchOfferToken(
      {
        offerId: `doff_bb_${randomBytes(4).toString("hex")}`,
        seasonId: "S1",
        mode: "RANKED_PVP",
        challengerWallet: alice,
        defenderWallet: bob,
        defenderDeckHash: bobDeck.deckHash,
        defenderIsBot: false,
        exp: raceDayBB.getTime() + 120_000,
      },
      { secretOverride: OFFER_SECRET },
    );
    const [duelBBOutcome, buybackOutcome] = await Promise.allSettled([
      withTx((c) =>
        playDeckDuelSql(c, {
          challengerWallet: alice,
          mode: "RANKED",
          matchOfferToken: tokBB,
          nowOverride: raceDayBB,
          offerSecretOverride: OFFER_SECRET,
        }),
      ),
      withTx((c) =>
        reserveBuybackBatchSql(c, {
          pullIds: [aliceCards[0].pullId],
          playerWallet: alice,
          idempotencyKey: `bb_race_${randomBytes(4).toString("hex")}`,
          chainId: CONFIG.arcChainId,
          fromAddress: TREASURY_ADDR,
          onChainPendingNonce: 950000 + Math.floor(Math.random() * 1000000),
        }),
      ),
    ]);
    assert.equal(buybackOutcome.status, "fulfilled", `Buyback must succeed cleanly without deadlock: ${buybackOutcome.status === "rejected" ? buybackOutcome.reason : ""}`);
    if (duelBBOutcome.status === "rejected") {
      assert.equal(
        duelBBOutcome.reason instanceof DeckDuelError &&
          duelBBOutcome.reason.code === "CHALLENGER_DECK_INVALIDATED",
        true,
        `Unexpected duel error during buyback race: ${duelBBOutcome.reason}`,
      );
    }

    // After buyback reservation (BUYBACK_PENDING), new Duel attempt MUST fail deterministically
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: alice,
            mode: "PRACTICE",
            defenderWallet: HOUSE_BOT_WALLET,
            nowOverride: new Date("2027-02-02T12:00:00.000Z"),
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "CHALLENGER_DECK_INVALIDATED",
    );

    // 6C: Concurrent Duel vs P2P Trade on Bob's slot 0 -> 0 deadlocks + strict TRADE_PENDING invalidation
    const p2pWallet = trackWallet(makeTestWallet(32));
    const p2pCounterparty = trackWallet(makeTestWallet(33));
    const [p2pCards, cpCards] = await Promise.all([
      ripThreeDistinctCards(store, p2pWallet),
      ripThreeDistinctCards(store, p2pCounterparty),
    ]);
    await withTx((c) => saveDuelDeckSql(c, { wallet: p2pWallet, cardInstanceIds: p2pCards.map((p) => p.pullId) }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: p2pWallet, enabled: true }));
    const cpDeck = await withTx((c) =>
      saveDuelDeckSql(c, { wallet: p2pCounterparty, cardInstanceIds: cpCards.map((p) => p.pullId) }),
    );
    await withTx((c) => setDefenseConsentSql(c, { wallet: p2pCounterparty, enabled: true }));

    const raceDayP2P = new Date("2027-02-03T12:00:00.000Z");
    const tokP2P = signMatchOfferToken(
      {
        offerId: `doff_p2p_${randomBytes(4).toString("hex")}`,
        seasonId: "S1",
        mode: "RANKED_PVP",
        challengerWallet: p2pWallet,
        defenderWallet: p2pCounterparty,
        defenderDeckHash: cpDeck.deckHash,
        defenderIsBot: false,
        exp: raceDayP2P.getTime() + 120_000,
      },
      { secretOverride: OFFER_SECRET },
    );

    const [duelP2PRes, tradeCreateRes] = await Promise.allSettled([
      withTx((c) =>
        playDeckDuelSql(c, {
          challengerWallet: p2pWallet,
          mode: "RANKED",
          matchOfferToken: tokP2P,
          nowOverride: raceDayP2P,
          offerSecretOverride: OFFER_SECRET,
        }),
      ),
      withTx((c) =>
        createTradeOfferSql(c, {
          tradeId: `trade_dd_${randomBytes(4).toString("hex")}`,
          proposerWallet: p2pWallet,
          counterpartyWallet: p2pCounterparty,
          offeredCardIds: [p2pCards[0].pullId],
          requestedCardIds: [cpCards[0].pullId],
        }),
      ),
    ]);
    assert.equal(tradeCreateRes.status, "fulfilled", "P2P Trade creation must succeed without deadlock");
    if (duelP2PRes.status === "rejected") {
      assert.equal(
        duelP2PRes.reason instanceof DeckDuelError &&
          duelP2PRes.reason.code === "CHALLENGER_DECK_INVALIDATED",
        true,
      );
    }

    // While p2pCards[0] is TRADE_PENDING, Challenger fails CHALLENGER_DECK_INVALIDATED AND Defender using it causes DEFENDER_DECK_STALE!
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: p2pWallet,
            mode: "PRACTICE",
            defenderWallet: HOUSE_BOT_WALLET,
            nowOverride: new Date("2027-02-04T12:00:00.000Z"),
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "CHALLENGER_DECK_INVALIDATED",
    );

    await assert.rejects(
      () => withTx((c) => setDefenseConsentSql(c, { wallet: p2pWallet, enabled: true })),
      (err) => err instanceof DeckDuelError && err.code === "CHALLENGER_DECK_INVALIDATED",
    );
    const p2pDeckSaved = await getMyDuelDeckSql(dbPool, p2pWallet);
    const cpTokToStaleDef = signMatchOfferToken(
      {
        offerId: `doff_def_stale_${randomBytes(4).toString("hex")}`,
        seasonId: "S1",
        mode: "RANKED_PVP",
        challengerWallet: p2pCounterparty,
        defenderWallet: p2pWallet,
        defenderDeckHash: p2pDeckSaved.deckHash,
        defenderIsBot: false,
        exp: raceDayP2P.getTime() + 86_400_000,
      },
      { secretOverride: OFFER_SECRET },
    );
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: p2pCounterparty,
            mode: "RANKED",
            matchOfferToken: cpTokToStaleDef,
            nowOverride: new Date("2027-02-04T12:00:00.000Z"),
            offerSecretOverride: OFFER_SECRET,
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "DEFENDER_DECK_STALE",
    );

    // 6D: Concurrent Duel vs ERC-721 Withdraw on minted OWNED card -> 0 deadlocks + post-withdraw invalidation
    const nftWallet = trackWallet(makeTestWallet(34));
    const nftCards = await ripThreeDistinctCards(store, nftWallet);
    await withTx((c) => saveDuelDeckSql(c, { wallet: nftWallet, cardInstanceIds: nftCards.map((p) => p.pullId) }));

    // Mint nftCards[0] on-chain cleanly first (still OWNED -> still duel-eligible!)
    const randBase = 900000 + randomBytes(3).readUIntBE(0, 3);
    const mintRes = await withTx((c) =>
      reserveSlabMintSql(c, {
        cardInstanceId: nftCards[0].pullId,
        chainId: CONFIG.arcChainId,
        fromAddress: TREASURY_ADDR,
        contractAddress: CONTRACT_ADDR,
        onChainPendingNonce: randBase,
      }),
    );
    assert.equal(mintRes.alreadyMinted, false);
    const mintTx = randHex(32);
    await withTx((c) =>
      finalizeSlabMintConfirmedSql(c, {
        cardInstanceId: nftCards[0].pullId,
        chainId: CONFIG.arcChainId,
        fromAddress: TREASURY_ADDR,
        nonce: mintRes.nonce,
        contractAddress: CONTRACT_ADDR,
        tokenId: String(randBase),
        txHash: mintTx,
        tokenUri: mintRes.tokenUri,
      }),
    );

    const raceDayWd = new Date("2027-02-05T12:00:00.000Z");
    const [duelWdRes, withdrawRes] = await Promise.allSettled([
      withTx((c) =>
        playDeckDuelSql(c, {
          challengerWallet: nftWallet,
          mode: "PRACTICE",
          defenderWallet: HOUSE_BOT_WALLET,
          nowOverride: raceDayWd,
        }),
      ),
      withTx((c) =>
        requestSlabWithdrawSql(c, {
          cardInstanceId: nftCards[0].pullId,
          ownerWallet: nftWallet,
          recipientWallet: nftWallet,
          chainId: CONFIG.arcChainId,
          fromAddress: TREASURY_ADDR,
          contractAddress: CONTRACT_ADDR,
          onChainPendingNonce: randBase + 1,
        }),
      ),
    ]);
    assert.equal(withdrawRes.status, "fulfilled", "ERC-721 Withdraw request must succeed without deadlock");
    if (duelWdRes.status === "rejected") {
      assert.equal(
        duelWdRes.reason instanceof DeckDuelError &&
          duelWdRes.reason.code === "CHALLENGER_DECK_INVALIDATED",
        true,
      );
    }

    // After WITHDRAW_PENDING, Duel MUST fail cleanly
    await assert.rejects(
      () =>
        withTx((c) =>
          playDeckDuelSql(c, {
            challengerWallet: nftWallet,
            mode: "PRACTICE",
            defenderWallet: HOUSE_BOT_WALLET,
            nowOverride: new Date("2027-02-06T12:00:00.000Z"),
          }),
        ),
      (err) => err instanceof DeckDuelError && err.code === "CHALLENGER_DECK_INVALIDATED",
    );
  });

  it("D7: Phase 3C SQL read surfaces (Leaderboard sortBy=duels, Showcase duelProfile privacy, Activity Feed DUEL_SETTLED, listDuelsSql Practice filter)", async () => {
    const store = makeStore();
    const baseCfg = getNetworkConfig("testnet");
    const alice = trackWallet(makeTestWallet(40));
    const bob = trackWallet(makeTestWallet(41));

    const aliceCards = await ripThreeDistinctCards(store, alice);
    const bobDailyPulls = [];
    const seenBobDefs = new Set();
    for (let dayIdx = 0; dayIdx < 20 && bobDailyPulls.length < 3; dayIdx++) {
      const claimDate = new Date(Date.UTC(2027, 2, 1 + dayIdx, 12, 0, 0));
      const claimRes = await withTx((c) =>
        claimDailyFreePackSql(c, { wallet: bob, nowOverride: claimDate }, baseCfg),
      );
      if (!seenBobDefs.has(claimRes.pull.card.id)) {
        seenBobDefs.add(claimRes.pull.card.id);
        bobDailyPulls.push(claimRes.pull);
      }
    }
    assert.equal(bobDailyPulls.length, 3);

    await withTx((c) => saveDuelDeckSql(c, { wallet: alice, cardInstanceIds: aliceCards.map((p) => p.pullId) }));
    await withTx((c) => saveDuelDeckSql(c, { wallet: bob, cardInstanceIds: bobDailyPulls.map((p) => p.pullId) }));
    await withTx((c) => setDefenseConsentSql(c, { wallet: bob, enabled: true }));

    const playDay = new Date("2027-03-25T12:00:00.000Z");
    const practiceRes = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: alice,
        mode: "PRACTICE",
        defenderWallet: HOUSE_BOT_WALLET,
        nowOverride: playDay,
        idempotencyKey: "d7-prac-1",
      }),
    );

    const offers = await listDuelOpponentsSql(dbPool, {
      challengerWallet: alice,
      nowOverride: playDay,
      offerSecretOverride: OFFER_SECRET,
    });
    const bobOffer = offers.find((o) => o.defenderWallet === bob);
    assert.ok(bobOffer, "Expected Bob PvP offer for D7");

    const rankedRes = await withTx((c) =>
      playDeckDuelSql(c, {
        challengerWallet: alice,
        mode: "RANKED",
        matchOfferToken: bobOffer.matchOfferToken,
        nowOverride: playDay,
        offerSecretOverride: OFFER_SECRET,
        idempotencyKey: "d7-pvp-1",
      }),
    );

    // listDuelsSql Practice isolation
    const publicList = await listDuelsSql(dbPool, { wallet: alice, includePractice: false });
    assert.equal(publicList.some((d) => d.duelId === rankedRes.duel.duelId), true);
    assert.equal(publicList.some((d) => d.duelId === practiceRes.duel.duelId), false);

    const ownerList = await listDuelsSql(dbPool, { wallet: alice, includePractice: true });
    assert.equal(ownerList.some((d) => d.duelId === practiceRes.duel.duelId), true);

    // Leaderboard sortBy="duels" preserves FREE_DAILY collectionScoreV1 = 0
    const lb = await getLeaderboardSql(dbPool, { sortBy: "duels", limit: 100, viewerWallet: alice });
    const aliceLb = lb.entries.find((e) => e.wallet === alice);
    const bobLb = lb.entries.find((e) => e.wallet === bob);
    assert.ok(aliceLb, "Alice should appear in duels leaderboard");
    assert.equal(aliceLb.duelsPlayed, 1);
    assert.equal(aliceLb.duelRating, rankedRes.standing.rating);
    assert.equal(aliceLb.duelTier, rankedRes.standing.tier);
    assert.equal(bobLb?.collectionScoreV1 ?? 0, 0, "FREE_DAILY must keep collectionScoreV1 = 0 on Postgres");

    // Showcase privacy before & after publish
    const privateShowcase = await getPublicShowcaseSql(dbPool, withTx, {
      targetWallet: alice,
      viewerWallet: null,
    });
    assert.equal(privateShowcase, null, "Private Showcase must remain null before opt-in");

    await withTx((c) =>
      updateMyShowcaseSettingsSql(c, {
        wallet: alice,
        isPublic: true,
        displayName: "PgDuelist",
        bio: "D7 test",
        featuredCardIds: [aliceCards[0].pullId],
      }),
    );
    const publicShowcase = await getPublicShowcaseSql(dbPool, withTx, {
      targetWallet: alice,
      viewerWallet: null,
    });
    assert.ok(publicShowcase?.duelProfile, "Published Showcase must include duelProfile");
    assert.equal(publicShowcase.duelProfile.rating, rankedRes.standing.rating);
    assert.equal(
      publicShowcase.duelProfile.recentDuels.some((d) => d.duelId === rankedRes.duel.duelId),
      true,
    );
    assert.equal(
      publicShowcase.duelProfile.recentDuels.some((d) => d.duelId === practiceRes.duel.duelId),
      false,
      "Showcase duelProfile must exclude PRACTICE duels",
    );

    // Activity Feed category="duels" includes Ranked DUEL_SETTLED only
    const feedEvents = await getUnifiedActivityFeedSql(dbPool, { category: "duels", limit: 30 });
    const rankedEvt = feedEvents.find((e) => e.referenceId === rankedRes.duel.duelId);
    assert.ok(rankedEvt, "Expected DUEL_SETTLED activity event for Ranked duel");
    assert.equal(rankedEvt.kind, "DUEL_SETTLED");
    assert.equal(rankedEvt.amountUsdc, null);
    assert.equal(rankedEvt.walrusBlobId, null);
    assert.equal(
      feedEvents.some((e) => e.referenceId === practiceRes.duel.duelId),
      false,
      "Activity feed must exclude PRACTICE duels",
    );
  });
});
