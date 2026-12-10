import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x1111111111111111111111111111111111111111";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xbeef${tag.toString(16).padStart(4, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 9000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-p1-test",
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
        blobId: `blob-p1-seal-${eid}`,
        suiTxDigest: `suitx-p1-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p1-seal-${eid}`,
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
        blobId: `blob-p1-rev-${entryId}`,
        suiTxDigest: `suitx-p1-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p1-rev-${entryId}`,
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
        blobId: `blob-p1-pub-${eid}-${randomBytes(3).toString("hex")}`,
        suiTxDigest: `suitx-p1-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p1-pub-${eid}`,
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
  let txNum = 100;
  return {
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 200;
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
        blockNumber: 800000 + txNum++,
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
        blockNumber: 900000 + txNum++,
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
        blockNumber: 950000 + txNum++,
      };
    },
  };
}

describe("SealPack P1 Pack Battles & Leaderboard DEV Neon Suite", () => {
  let dbPool;
  let rootRepo;
  const stores = [];
  const createdTestWallets = [];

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

  it("B1: verifies P1 schema/seed and rejects invalid SETTLED -> OPEN trigger transition", async () => {
    const missionCheck = await dbPool.query(
      `SELECT mission_id FROM sealpack_missions WHERE mission_id IN ('milestone_play_1_battle', 'milestone_win_3_battles') ORDER BY mission_id`,
    );
    assert.equal(missionCheck.rows.length, 2);

    const cosmeticCheck = await dbPool.query(
      `SELECT cosmetic_id FROM sealpack_cosmetics WHERE cosmetic_id IN ('frame_crimson_arena', 'badge_arena_champion') ORDER BY cosmetic_id`,
    );
    assert.equal(cosmeticCheck.rows.length, 2);

    const store = makeStore();
    const wA = makeTestWallet(1);
    createdTestWallets.push(wA);

    const battle = await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: wA,
      txHash: randHex(32),
      fillWithBot: true,
    });
    assert.equal(battle.status, "SETTLED");
    assert.equal(battle.participants.length, 2);
    assert.equal(battle.rounds.length, 2);

    await assert.rejects(
      dbPool.query(`UPDATE sealpack_battles SET status = 'OPEN' WHERE battle_id = $1`, [battle.battleId]),
      /Illegal battle status transition/i,
    );
  });

  it("B2: enforces atomic 1v1 PvP settlement, anti-replay, BATTLE_WON_TRANSFER events & Walrus outbox", async () => {
    const store = makeStore();
    const wA = makeTestWallet(2);
    const wB = makeTestWallet(3);
    createdTestWallets.push(wA, wB);
    const txA = randHex(32);
    const txB = randHex(32);

    const opened = await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: wA,
      txHash: txA,
      fillWithBot: false,
    });
    assert.equal(opened.status, "OPEN");
    assert.equal(opened.participants.length, 1);

    // Anti-replay: reusing txA must fail
    await assert.rejects(
      store.joinBattle({
        battleId: opened.battleId,
        playerWallet: wB,
        txHash: txA,
      }),
      /already redeemed|Replay rejected/i,
    );

    const settled = await store.joinBattle({
      battleId: opened.battleId,
      playerWallet: wB,
      txHash: txB,
    });
    assert.equal(settled.status, "SETTLED");
    assert.equal(settled.participants.length, 2);
    assert.equal(settled.rounds.length, 2);
    assert.ok(settled.winnerWallet === wA || settled.winnerWallet === wB);

    const loserWallet = settled.winnerWallet === wA ? wB : wA;
    const loserSeat = settled.participants.find((p) => p.wallet === loserWallet).seatIndex;
    const loserCardId = settled.rounds.find((r) => r.seatIndex === loserSeat).cardInstanceId;

    // Verify canonical custody + append-only ownership events for loser's card
    const cardRes = await dbPool.query(
      `SELECT origin_type, initial_owner_wallet, current_owner_wallet, ownership_state FROM sealpack_card_instances WHERE card_instance_id = $1`,
      [loserCardId],
    );
    assert.equal(cardRes.rows[0].origin_type, "BATTLE_PULL");
    assert.equal(cardRes.rows[0].initial_owner_wallet, loserWallet);
    assert.equal(cardRes.rows[0].current_owner_wallet, settled.winnerWallet);
    assert.equal(cardRes.rows[0].ownership_state, "OWNED");

    const evtsRes = await dbPool.query(
      `SELECT event_type, from_wallet, to_wallet FROM sealpack_ownership_events WHERE card_instance_id = $1 ORDER BY created_at ASC, event_id ASC`,
      [loserCardId],
    );
    assert.deepEqual(
      evtsRes.rows.map((r) => r.event_type),
      ["REVEALED", "BATTLE_WON_TRANSFER"],
    );
    assert.equal(evtsRes.rows[1].from_wallet, loserWallet);
    assert.equal(evtsRes.rows[1].to_wallet, settled.winnerWallet);

    // Wait for background kickOutboxAnchor + drain outbox to verify ANCHOR_WALRUS_BATTLE anchors receipt
    await store.flushPendingAnchors();
    await store.processOutboxOnce();
    const afterAnchor = await store.getBattleDetail(settled.battleId);
    assert.ok(afterAnchor.walrusBlobId && afterAnchor.walrusBlobId.startsWith("blob-p1-pub-"));
    assert.ok(afterAnchor.walrusBlobSha256);
  });

  it("B3: resolves concurrent double-join on final seat without over-subscription", async () => {
    const store = makeStore();
    const wA = makeTestWallet(4);
    const wB = makeTestWallet(5);
    const wC = makeTestWallet(6);
    createdTestWallets.push(wA, wB, wC);

    const lobby = await store.createBattle({
      machineId: "nova",
      mode: "1V1",
      winRule: "HIGHEST_FMV",
      packsPerPlayer: 1,
      playerWallet: wA,
      txHash: randHex(32),
      fillWithBot: false,
    });

    const results = await Promise.allSettled([
      store.joinBattle({ battleId: lobby.battleId, playerWallet: wB, txHash: randHex(32) }),
      store.joinBattle({ battleId: lobby.battleId, playerWallet: wC, txHash: randHex(32) }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);

    const finalDetail = await store.getBattleDetail(lobby.battleId);
    assert.equal(finalDetail.status, "SETTLED");
    assert.equal(finalDetail.participants.length, 2);
    assert.equal(finalDetail.rounds.length, 2);
  });

  it("B4: settles 3P LOWEST_FMV Crazy Mode with House Bot fill and unlocks crimson arena frame", async () => {
    const store = makeStore();
    const wA = makeTestWallet(7);
    createdTestWallets.push(wA);

    const lobby = await store.createBattle({
      machineId: "spark",
      mode: "3P",
      winRule: "LOWEST_FMV",
      packsPerPlayer: 2,
      playerWallet: wA,
      txHash: randHex(32),
      fillWithBot: false,
    });
    assert.equal(lobby.status, "OPEN");

    const settled = await store.fillBattleBots(lobby.battleId);
    assert.equal(settled.status, "SETTLED");
    assert.equal(settled.participants.length, 3);
    assert.equal(settled.rounds.length, 6);
    assert.equal(settled.participants[1].isBot, true);
    assert.equal(settled.participants[2].isBot, true);

    const winParticipant = settled.participants.find((p) => p.seatIndex === settled.winnerSeat);
    assert.ok(winParticipant);
    for (const p of settled.participants) {
      assert.ok(winParticipant.totalFmvUsdc <= p.totalFmvUsdc + 1e-6);
    }

    const prog = await store.getProgression(wA);
    const battleMission = prog.missions.find((m) => m.missionId === "milestone_play_1_battle");
    assert.ok(battleMission && battleMission.completed && battleMission.claimable);

    const claimRes = await store.claimMission(wA, "milestone_play_1_battle");
    assert.equal(claimRes.xpAwarded, 100);
    assert.equal(claimRes.cosmeticUnlocked, "frame_crimson_arena");

    const equipped = await store.equipCosmetic(wA, "frame_crimson_arena");
    assert.equal(equipped.equippedFrame?.cosmeticId, "frame_crimson_arena");
  });

  it("B5: sorts Collector Leaderboard cleanly across score, xp, battles, and fmv", async () => {
    const store = makeStore();
    const viewer = createdTestWallets[1]; // wA from B2
    const binder = await store.getBinder(viewer);

    const byScore = await store.getLeaderboard({ sortBy: "score", limit: 50, viewerWallet: viewer });
    assert.ok(byScore.entries.length >= 2);
    assert.equal(byScore.viewerEntry?.collectionScoreV1, binder.score.totalScore);
    for (let i = 1; i < byScore.entries.length; i++) {
      assert.ok(byScore.entries[i - 1].collectionScoreV1 >= byScore.entries[i].collectionScoreV1);
    }

    const byXp = await store.getLeaderboard({ sortBy: "xp", limit: 50 });
    for (let i = 1; i < byXp.entries.length; i++) {
      assert.ok(byXp.entries[i - 1].totalXp >= byXp.entries[i].totalXp);
    }

    const byBattles = await store.getLeaderboard({ sortBy: "battles", limit: 50 });
    for (let i = 1; i < byBattles.entries.length; i++) {
      assert.ok(byBattles.entries[i - 1].battlesWon >= byBattles.entries[i].battlesWon);
    }

    const byFmv = await store.getLeaderboard({ sortBy: "fmv", limit: 50 });
    for (let i = 1; i < byFmv.entries.length; i++) {
      assert.ok(byFmv.entries[i - 1].totalPortfolioFmvUsdc >= byFmv.entries[i].totalPortfolioFmvUsdc);
    }
  });
});
