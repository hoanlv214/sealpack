import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { backfillEconomicProvenanceSql } from "../dist/db/migrations/007_economic_isolation.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { HOUSE_BOT_WALLET } from "../dist/db/battlesSqlRepo.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { canonicalJson, generateMachinePool, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x3333333333333333333333333333333333333333";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdada${tag.toString(16).padStart(4, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 71000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-p01-test",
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
        blobId: `blob-p01-seal-${eid}`,
        suiTxDigest: `suitx-p01-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p01-seal-${eid}`,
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
        blobId: `blob-p01-rev-${entryId}`,
        suiTxDigest: `suitx-p01-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p01-rev-${entryId}`,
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
        blobId: `blob-p01-pub-${eid}`,
        suiTxDigest: `suitx-p01-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p01-pub-${eid}`,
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

function makeCountingMockArc() {
  let txNum = 400;
  const counters = {
    verifyInboundCalls: 0,
    sponsoredCalls: 0,
    buybackPayoutCalls: 0,
  };
  const mock = {
    counters,
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getTreasuryInfo() {
      return {
        chainId: CONFIG.arcChainId,
        chainName: "Arc Testnet",
        usdcAddress: CONFIG.arcUsdcAddress,
        explorerUrl: CONFIG.arcExplorerUrl,
        faucetUrl: CONFIG.arcFaucetUrl,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: 200,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      counters.verifyInboundCalls += 1;
      return {
        payer: (expectedPayer || TREASURY_ADDR).toLowerCase(),
        recipient: TREASURY_ADDR,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: 981000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      counters.sponsoredCalls += 1;
      const hash = randHex(32);
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: hash,
        blockNumber: 982000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        sponsored: true,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      counters.buybackPayoutCalls += 1;
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 983000 + txNum++,
      };
    },
  };
  return mock;
}

describe("SealPack P0.1 Economic Isolation & Per-Card Provenance (Neon Dev)", { concurrency: false }, () => {
  let dbPool;
  let sharedRepo;
  let sharedArc;
  let store;
  const trackedCleanup = {
    battles: new Set(),
    pulls: new Set(),
    gifts: new Set(),
    trades: new Set(),
    vaults: new Set(),
    txHashes: new Set(),
    wallets: new Set(),
    tamperedCardRestores: new Map(),
    extraStores: [],
  };

  function makeTrackedWallet(tag) {
    const w = makeTestWallet(tag);
    trackedCleanup.wallets.add(w);
    return w;
  }

  function trackBattle(b) {
    if (!b) return b;
    if (b.battleId) trackedCleanup.battles.add(b.battleId);
    for (const p of b.participants || []) {
      if (p.arcTxHash) trackedCleanup.txHashes.add(p.arcTxHash.toLowerCase());
    }
    for (const r of b.rounds || []) {
      if (r.cardInstanceId) trackedCleanup.pulls.add(r.cardInstanceId);
    }
    return b;
  }

  function trackRip(res) {
    for (const p of res?.pulls || []) {
      if (p.pullId) trackedCleanup.pulls.add(p.pullId);
      if (p.arcPayment?.txHash) trackedCleanup.txHashes.add(p.arcPayment.txHash.toLowerCase());
    }
    return res;
  }

  function trackGift(g) {
    if (!g) return g;
    if (g.giftId) trackedCleanup.gifts.add(g.giftId);
    if (g.arcTxHash) trackedCleanup.txHashes.add(g.arcTxHash.toLowerCase());
    for (const c of g.revealedCards || []) {
      if (c.cardInstanceId) trackedCleanup.pulls.add(c.cardInstanceId);
    }
    return g;
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL must be configured.");
    assert.notEqual(branch, "production", "Safety block against production");

    dbPool = new Pool({ connectionString: CONFIG.databaseUrl });
    await runSchemaAndSeedMigrations(dbPool);

    const baseCfg = getNetworkConfig("testnet");
    const testNetCfg = {
      ...baseCfg,
      arc: { ...baseCfg.arc, slabContractAddress: "" },
      storage: { ...baseCfg.storage, databaseUrl: CONFIG.databaseUrl },
    };
    sharedRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    sharedArc = makeCountingMockArc();
    store = new SealPackStore({
      arc: sharedArc,
      morse: makeMockMorse(),
      networkConfig: testNetCfg,
      slabNft: {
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
      },
      repo: sharedRepo,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();
  });

  after(async () => {
    for (const extraStore of trackedCleanup.extraStores) {
      await extraStore.close().catch(() => {});
    }
    if (store) {
      await store.close().catch(() => {});
    }
    if (dbPool) {
      // Restore any tampered columns first so no forged values persist even on FK-protected rows
      for (const [cardId, orig] of trackedCleanup.tamperedCardRestores.entries()) {
        await dbPool
          .query(
            `UPDATE sealpack_card_instances SET buyback_value_usdc = $2, is_demo_sponsored = $3, updated_at = NOW() WHERE card_instance_id = $1`,
            [cardId, orig.buybackValueUsdc, orig.isDemoSponsored],
          )
          .catch(() => {});
      }

      const battleIds = [...trackedCleanup.battles];
      const pullIds = [...trackedCleanup.pulls];
      const giftIds = [...trackedCleanup.gifts];
      const tradeIds = [...trackedCleanup.trades];
      const vaultIds = [...trackedCleanup.vaults];
      const txHashes = [...trackedCleanup.txHashes];
      const wallets = [...trackedCleanup.wallets];

      if (tradeIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_trade_items WHERE trade_id = ANY($1::text[])`, [tradeIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_trades WHERE trade_id = ANY($1::text[])`, [tradeIds]).catch(() => {});
      }
      if (giftIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_gifts WHERE gift_id = ANY($1::text[])`, [giftIds]).catch(() => {});
      }
      if (battleIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_battle_rounds WHERE battle_id = ANY($1::text[])`, [battleIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_battle_participants WHERE battle_id = ANY($1::text[])`, [battleIds]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_battles WHERE battle_id = ANY($1::text[])`, [battleIds]).catch(() => {});
      }
      if (pullIds.length > 0) {
        const payoutRes = await dbPool
          .query(`SELECT DISTINCT payout_id FROM sealpack_payout_items WHERE card_instance_id = ANY($1::text[])`, [pullIds])
          .catch(() => ({ rows: [] }));
        const payoutIds = payoutRes.rows.map((r) => r.payout_id).filter(Boolean);
        await dbPool.query(`DELETE FROM sealpack_payout_items WHERE card_instance_id = ANY($1::text[])`, [pullIds]).catch(() => {});
        if (payoutIds.length > 0) {
          await dbPool.query(`DELETE FROM sealpack_arc_nonces WHERE payout_id = ANY($1::text[])`, [payoutIds]).catch(() => {});
          await dbPool.query(`DELETE FROM sealpack_payouts WHERE payout_id = ANY($1::text[])`, [payoutIds]).catch(() => {});
        }
        // Delete per card ID ONLY when append-only sealpack_ownership_events has 0 rows (e.g. T1 synthetic fixtures)
        for (const pid of pullIds) {
          const evRes = await dbPool
            .query(`SELECT COUNT(*)::int AS cnt FROM sealpack_ownership_events WHERE card_instance_id = $1`, [pid])
            .catch(() => ({ rows: [{ cnt: 1 }] }));
          if ((evRes.rows[0]?.cnt ?? 1) === 0) {
            await dbPool.query(`DELETE FROM sealpack_card_proofs WHERE card_instance_id = $1`, [pid]).catch(() => {});
            await dbPool.query(`DELETE FROM sealpack_card_instances WHERE card_instance_id = $1`, [pid]).catch(() => {});
            await dbPool.query(`DELETE FROM sealpack_pulls WHERE pull_id = $1`, [pid]).catch(() => {});
          }
        }
      }
      if (vaultIds.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_vaults WHERE vault_id = ANY($1::text[])`, [vaultIds]).catch(() => {});
      }
      if (battleIds.length > 0 || giftIds.length > 0 || tradeIds.length > 0 || pullIds.length > 0) {
        await dbPool
          .query(
            `
            DELETE FROM sealpack_outbox_jobs
            WHERE payload->>'battleId' = ANY($1::text[])
               OR payload->>'giftId' = ANY($2::text[])
               OR payload->>'tradeId' = ANY($3::text[])
               OR (jsonb_typeof(payload->'cardInstanceIds') = 'array' AND (payload->'cardInstanceIds') ?| $4::text[])
            `,
            [battleIds, giftIds, tradeIds, pullIds],
          )
          .catch(() => {});
      }
      if (wallets.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_progression_events WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_player_cosmetics WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
        await dbPool.query(`DELETE FROM sealpack_player_xp WHERE wallet = ANY($1::text[])`, [wallets]).catch(() => {});
      }
      if (txHashes.length > 0) {
        await dbPool.query(`DELETE FROM sealpack_used_tx_hashes WHERE tx_hash = ANY($1::text[])`, [txHashes]).catch(() => {});
      }
      await dbPool.end();
    }
  });

  it("T1: Migration 007 is idempotent, never infers pre-007 battles as REAL_USDC, and quarantines unverified rows as UNKNOWN_LEGACY", async () => {
    const client = await dbPool.connect();
    const runTag = `leg_${Date.now().toString(36)}_${randomBytes(2).toString("hex")}`;
    const wReal1 = makeTrackedWallet(11);
    const wReal2 = makeTrackedWallet(12);
    const wMixedSpon = makeTrackedWallet(13);
    const bMixed = `bat_${runTag}_mixed`;
    const bOpen = `bat_${runTag}_open`;
    const bRealBot = `bat_${runTag}_realbot`;
    const bPureSpon = `bat_${runTag}_purespon`;
    const pMixedReal = `bpull_${runTag}_mr`;
    const pMixedSpon = `bpull_${runTag}_ms`;
    const pRealHuman = `bpull_${runTag}_rh`;
    const pRealBot = `bpull_${runTag}_rb`;
    const pPureSpon1 = `bpull_${runTag}_ps1`;
    const pPureSpon2 = `bpull_${runTag}_ps2`;
    trackedCleanup.battles.add(bMixed);
    trackedCleanup.battles.add(bOpen);
    trackedCleanup.battles.add(bRealBot);
    trackedCleanup.battles.add(bPureSpon);
    for (const pid of [pMixedReal, pMixedSpon, pRealHuman, pRealBot, pPureSpon1, pPureSpon2]) {
      trackedCleanup.pulls.add(pid);
    }

    const txRealMixed = randHex(32);
    const txSponMixed = randHex(32);
    const txRealHuman = randHex(32);
    const txPureSpon1 = randHex(32);
    const txPureSpon2 = randHex(32);
    const txBotFake = `0x${sha256Hex(`bot-entry:${bRealBot}:seat:1`)}`;
    const nowIso = new Date().toISOString();

    const legacyPoolId = `pool_${runTag}`;
    const makePullRow = async ({
      pullId,
      slotIndex,
      owner,
      payer,
      txHash,
      blockNumber,
      sponsored,
      isDemoSponsoredFlag,
      ciIsDemoSponsored,
    }) => {
      const rec = {
        pullId,
        machineId: "spark",
        poolId: legacyPoolId,
        batchNumber: 1,
        slotIndex,
        card: {
          id: "spark-c1",
          machineId: "spark",
          name: "Arc Relay Core #01",
          set: "Arc Cyber Relics",
          rarity: "common",
          grade: "PSA 9 MINT",
          fmvUsdc: 0.05,
          edition: "ED-52",
          tagline: "Legacy test",
          artworkId: "relic-relay",
          poolCopies: 13,
        },
        salt: randHex(16),
        slotCommitment: sha256Hex(pullId),
        entropyDigest: sha256Hex(`${pullId}:ent`),
        payerWallet: payer,
        ownerWallet: owner,
        packPriceUsdc: 0.1,
        buybackRate: 0.9,
        buybackValueUsdc: 0.045,
        buybackExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        status: "OWNED",
        ...(isDemoSponsoredFlag !== undefined ? { isDemoSponsored: isDemoSponsoredFlag } : {}),
        arcPayment: {
          payer,
          recipient: TREASURY_ADDR,
          amountUsdc: 0.1,
          txHash,
          blockNumber,
          blockHash: randHex(32),
          explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
          sponsored,
        },
        createdAt: nowIso,
      };
      await client.query(
        `
        INSERT INTO sealpack_pulls (
          pull_id, machine_id, pool_id, batch_number, slot_index,
          card_id, card_rarity, card_fmv_usdc,
          owner_wallet, payer_wallet, status, buyback_value_usdc,
          arc_tx_hash, record, created_at
        )
        VALUES ($1, 'spark', $6, 1, $7, 'spark-c1', 'common', 0.05, $2, $3, 'OWNED', 0.045, $4, $5::jsonb, NOW())
        `,
        [pullId, owner, payer, txHash, JSON.stringify(rec), legacyPoolId, slotIndex],
      );
      await client.query(
        `
        INSERT INTO sealpack_card_instances (
          card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
          machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
          fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
          initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
          is_demo_sponsored, funding_source,
          arc_reveal_tx_hash, slot_commitment, entropy_digest, salt,
          receipt_content_sha256, revealed_at, updated_at
        )
        VALUES (
          $1, $1, 'BATTLE_PULL', 'spark', 'spark-c1',
          'spark', $10, 1, $11, 1, 'common',
          0.05, 0.9, 0.045, NOW() + INTERVAL '7 days',
          $2, $3, 'OWNED', 'NONE',
          $4, 'UNKNOWN_LEGACY',
          $5, $6, $7, $8, $9, NOW(), NOW()
        )
        `,
        [
          pullId,
          payer,
          owner,
          ciIsDemoSponsored ?? false,
          txHash,
          sha256Hex(pullId),
          sha256Hex(pullId),
          randHex(16),
          sha256Hex(pullId),
          legacyPoolId,
          slotIndex,
        ],
      );
    };

    try {
      // Idempotency: re-running canonical migrations twice must succeed cleanly
      await runSchemaAndSeedMigrations(dbPool);
      await runSchemaAndSeedMigrations(dbPool);

      // Create 1 genuine post-007 REAL_USDC settled battle first so we prove re-running 007 preserves non-NULL rows
      const post007Tx = randHex(32);
      trackedCleanup.txHashes.add(post007Tx.toLowerCase());
      const post007RealBattle = trackBattle(
        await store.createBattle({
          machineId: "spark",
          mode: "1V1",
          winRule: "HIGHEST_FMV",
          packsPerPlayer: 1,
          playerWallet: wReal2,
          txHash: post007Tx,
          fillWithBot: true,
        }),
      );
      assert.equal(post007RealBattle.fundingMode, "REAL_USDC");

      // Temporarily allow NULL on the 3 columns ONLY for the synthetic pre-007 rows, then re-lock via 007
      await client.query(`
        ALTER TABLE sealpack_battles ALTER COLUMN funding_mode DROP NOT NULL;
        ALTER TABLE sealpack_battle_participants ALTER COLUMN funding_source DROP NOT NULL, ALTER COLUMN is_sponsored DROP NOT NULL;
        ALTER TABLE sealpack_card_instances ALTER COLUMN funding_source DROP NOT NULL;
      `);

      // 1) Mixed historical battle (seat 0 unflagged, seat 1 SPONSORED) -> battle UNKNOWN_LEGACY, seat 1 card SPONSORED_DEMO, seat 0 card UNKNOWN_LEGACY
      await makePullRow({
        pullId: pMixedReal,
        slotIndex: 0,
        owner: wReal1,
        payer: wReal1,
        txHash: txRealMixed,
        blockNumber: 900101,
        sponsored: false,
      });
      await makePullRow({
        pullId: pMixedSpon,
        slotIndex: 1,
        owner: wReal1,
        payer: wMixedSpon,
        txHash: txSponMixed,
        blockNumber: 900102,
        sponsored: true,
        isDemoSponsoredFlag: true,
        ciIsDemoSponsored: true,
      });
      await client.query(
        `
        INSERT INTO sealpack_battles (battle_id, machine_id, mode, win_rule, funding_mode, max_players, packs_per_player, entry_cost_usdc, status, creator_wallet, battle_seed, winner_seat, winner_wallet, settled_at)
        VALUES ($1, 'spark', '1V1', 'HIGHEST_FMV', NULL, 2, 1, 0.1, 'SETTLED', $2, $3, 0, $2, NOW())
        `,
        [bMixed, wReal1, sha256Hex(bMixed)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_participants (battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored, arc_tx_hash, arc_block_hash, arc_block_number, entry_paid_usdc)
        VALUES
          ($1, 0, $2, FALSE, NULL, NULL, $3, $4, 900101, 0.1),
          ($1, 1, $5, FALSE, NULL, NULL, $6, $7, 900102, 0.1)
        `,
        [bMixed, wReal1, txRealMixed, randHex(32), wMixedSpon, txSponMixed, randHex(32)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_rounds (battle_id, round_index, seat_index, card_instance_id, card_fmv_usdc)
        VALUES ($1, 0, 0, $2, 0.05), ($1, 0, 1, $3, 0.05)
        `,
        [bMixed, pMixedReal, pMixedSpon],
      );

      // 2) Legacy OPEN lobby -> UNKNOWN_LEGACY
      await client.query(
        `
        INSERT INTO sealpack_battles (battle_id, machine_id, mode, win_rule, funding_mode, max_players, packs_per_player, entry_cost_usdc, status, creator_wallet)
        VALUES ($1, 'spark', '1V1', 'HIGHEST_FMV', NULL, 2, 1, 0.1, 'OPEN', $2)
        `,
        [bOpen, wReal2],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_participants (battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored, arc_tx_hash, arc_block_hash, arc_block_number, entry_paid_usdc)
        VALUES ($1, 0, $2, FALSE, NULL, NULL, $3, $4, 900201, 0.1)
        `,
        [bOpen, wReal2, randHex(32), randHex(32)],
      );

      // 3) Authentic pre-007 settled human vs House Bot battle:
      //    arcPayment.sponsored = false, isDemoSponsored = undefined, blockNumber > 0, is_demo_sponsored = false.
      //    Because old resolveBattleLockedSql discarded payment.sponsored, human battle rows MUST remain UNKNOWN_LEGACY (NEVER REAL_USDC),
      //    and bot row MUST become HOUSE_BOT!
      await makePullRow({
        pullId: pRealHuman,
        slotIndex: 2,
        owner: wReal1,
        payer: wReal1,
        txHash: txRealHuman,
        blockNumber: 900301,
        sponsored: false,
      });
      await makePullRow({
        pullId: pRealBot,
        slotIndex: 3,
        owner: wReal1,
        payer: HOUSE_BOT_WALLET,
        txHash: txBotFake,
        blockNumber: 0,
        sponsored: false,
      });
      await client.query(
        `
        INSERT INTO sealpack_battles (battle_id, machine_id, mode, win_rule, funding_mode, max_players, packs_per_player, entry_cost_usdc, status, creator_wallet, battle_seed, winner_seat, winner_wallet, settled_at)
        VALUES ($1, 'spark', '1V1', 'HIGHEST_FMV', NULL, 2, 1, 0.1, 'SETTLED', $2, $3, 0, $2, NOW())
        `,
        [bRealBot, wReal1, sha256Hex(bRealBot)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_participants (battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored, arc_tx_hash, arc_block_hash, arc_block_number, entry_paid_usdc)
        VALUES
          ($1, 0, $2, FALSE, NULL, NULL, $3, $4, 900301, 0.1),
          ($1, 1, $5, TRUE, NULL, NULL, $6, $7, 0, 0.1)
        `,
        [bRealBot, wReal1, txRealHuman, randHex(32), HOUSE_BOT_WALLET, txBotFake, randHex(32)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_rounds (battle_id, round_index, seat_index, card_instance_id, card_fmv_usdc)
        VALUES ($1, 0, 0, $2, 0.05), ($1, 0, 1, $3, 0.05)
        `,
        [bRealBot, pRealHuman, pRealBot],
      );

      // 4) Explicitly-evidenced sponsored legacy battle (all human seats carry sponsored evidence) -> SPONSORED_DEMO
      await makePullRow({
        pullId: pPureSpon1,
        slotIndex: 4,
        owner: wReal1,
        payer: wReal1,
        txHash: txPureSpon1,
        blockNumber: 900401,
        sponsored: true,
        isDemoSponsoredFlag: true,
        ciIsDemoSponsored: true,
      });
      await makePullRow({
        pullId: pPureSpon2,
        slotIndex: 5,
        owner: wReal1,
        payer: wMixedSpon,
        txHash: txPureSpon2,
        blockNumber: 900402,
        sponsored: true,
        isDemoSponsoredFlag: true,
        ciIsDemoSponsored: true,
      });
      await client.query(
        `
        INSERT INTO sealpack_battles (battle_id, machine_id, mode, win_rule, funding_mode, max_players, packs_per_player, entry_cost_usdc, status, creator_wallet, battle_seed, winner_seat, winner_wallet, settled_at)
        VALUES ($1, 'spark', '1V1', 'HIGHEST_FMV', NULL, 2, 1, 0.1, 'SETTLED', $2, $3, 0, $2, NOW())
        `,
        [bPureSpon, wReal1, sha256Hex(bPureSpon)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_participants (battle_id, seat_index, wallet, is_bot, funding_source, is_sponsored, arc_tx_hash, arc_block_hash, arc_block_number, entry_paid_usdc)
        VALUES
          ($1, 0, $2, FALSE, NULL, NULL, $3, $4, 900401, 0.1),
          ($1, 1, $5, FALSE, NULL, NULL, $6, $7, 900402, 0.1)
        `,
        [bPureSpon, wReal1, txPureSpon1, randHex(32), wMixedSpon, txPureSpon2, randHex(32)],
      );
      await client.query(
        `
        INSERT INTO sealpack_battle_rounds (battle_id, round_index, seat_index, card_instance_id, card_fmv_usdc)
        VALUES ($1, 0, 0, $2, 0.05), ($1, 0, 1, $3, 0.05)
        `,
        [bPureSpon, pPureSpon1, pPureSpon2],
      );

      // 5) Mixed pre-007 VAULT_GRAIL crate (contrib #1 sponsored: true, final contrib sponsored: false, rec.isDemoSponsored omitted)
      //    MUST classify as UNKNOWN_LEGACY, NOT REAL_USDC!
      const vMixed = `vault_${runTag}_mixed`;
      const pVaultMixed = `vaultpull_${runTag}_vm`;
      const txVaultReal = randHex(32);
      const txVaultSpon = randHex(32);
      trackedCleanup.vaults.add(vMixed);
      trackedCleanup.pulls.add(pVaultMixed);

      const vaultRecord = {
        vaultId: vMixed,
        crateNumber: 9001,
        targetUsdc: 2,
        fundedUsdc: 2,
        status: "REVEALED",
        winnerWallet: wReal1,
        winningTxHash: txVaultReal,
        contributions: [
          {
            contributionId: `c_${runTag}_1`,
            contributorWallet: wMixedSpon,
            amountUsdc: 1,
            arcPayment: {
              payer: TREASURY_ADDR,
              recipient: TREASURY_ADDR,
              amountUsdc: 1,
              txHash: txVaultSpon,
              blockNumber: 900501,
              blockHash: randHex(32),
              explorerUrl: `https://testnet.arcscan.app/tx/${txVaultSpon}`,
              sponsored: true,
            },
            createdAt: nowIso,
          },
          {
            contributionId: `c_${runTag}_2`,
            contributorWallet: wReal1,
            amountUsdc: 1,
            arcPayment: {
              payer: wReal1,
              recipient: TREASURY_ADDR,
              amountUsdc: 1,
              txHash: txVaultReal,
              blockNumber: 900502,
              blockHash: randHex(32),
              explorerUrl: `https://testnet.arcscan.app/tx/${txVaultReal}`,
              sponsored: false,
            },
            createdAt: nowIso,
          },
        ],
      };
      await client.query(
        `
        INSERT INTO sealpack_vaults (vault_id, is_active, status, target_usdc, funded_usdc, record, crate_number, version, created_at)
        VALUES ($1, FALSE, 'REVEALED', 2.0, 2.0, $2::jsonb, 9001, 1, NOW())
        `,
        [vMixed, JSON.stringify(vaultRecord)],
      );
      const vaultPullRec = {
        pullId: pVaultMixed,
        machineId: "sovereign",
        poolId: vMixed,
        batchNumber: 9001,
        slotIndex: 0,
        card: {
          id: "vault-kraken-1",
          machineId: "sovereign",
          name: "Grail Kraken Test",
          set: "Grail Vault",
          rarity: "mythic",
          grade: "PSA 10 GEM MINT",
          fmvUsdc: 5,
          edition: "1/1",
          tagline: "Mixed vault test",
          artworkId: "kraken",
          poolCopies: 1,
        },
        salt: randHex(16),
        slotCommitment: sha256Hex(pVaultMixed),
        entropyDigest: sha256Hex(`${pVaultMixed}:ent`),
        payerWallet: wReal1,
        ownerWallet: wReal1,
        packPriceUsdc: 2,
        buybackRate: 0.9,
        buybackValueUsdc: 4.5,
        buybackExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        status: "OWNED",
        arcPayment: {
          payer: wReal1,
          recipient: TREASURY_ADDR,
          amountUsdc: 1,
          txHash: txVaultReal,
          blockNumber: 900502,
          blockHash: randHex(32),
          explorerUrl: `https://testnet.arcscan.app/tx/${txVaultReal}`,
          sponsored: false,
        },
        createdAt: nowIso,
      };
      await client.query(
        `
        INSERT INTO sealpack_pulls (
          pull_id, machine_id, pool_id, batch_number, slot_index,
          card_id, card_rarity, card_fmv_usdc,
          owner_wallet, payer_wallet, status, buyback_value_usdc,
          arc_tx_hash, record, created_at
        )
        VALUES ($1, 'sovereign', $4, 9001, 0, 'vault-kraken-1', 'mythic', 5.0, $2, $2, 'OWNED', 4.5, $3, $5::jsonb, NOW())
        `,
        [pVaultMixed, wReal1, txVaultReal, vMixed, JSON.stringify(vaultPullRec)],
      );
      await client.query(
        `
        INSERT INTO sealpack_card_instances (
          card_instance_id, legacy_pull_id, origin_type, collection_id, card_definition_id,
          machine_id, pool_id, batch_number, slot_index, serial_number, rarity,
          fmv_usdc, buyback_rate, buyback_value_usdc, buyback_expires_at,
          initial_owner_wallet, current_owner_wallet, ownership_state, mint_status,
          is_demo_sponsored, funding_source,
          arc_reveal_tx_hash, slot_commitment, entropy_digest, salt,
          receipt_content_sha256, revealed_at, updated_at
        )
        VALUES (
          $1, $1, 'VAULT_GRAIL', 'grail_vault', 'vault-kraken-1',
          'sovereign', $3, 9001, 0, 1, 'mythic',
          5.0, 0.9, 4.5, NOW() + INTERVAL '7 days',
          $2, $2, 'OWNED', 'NONE',
          FALSE, 'UNKNOWN_LEGACY',
          $4, $5, $6, $7, $8, NOW(), NOW()
        )
        `,
        [
          pVaultMixed,
          wReal1,
          vMixed,
          txVaultReal,
          sha256Hex(pVaultMixed),
          sha256Hex(pVaultMixed),
          randHex(16),
          sha256Hex(pVaultMixed),
        ],
      );

      // Clear funding_source to NULL on synthetic pre-007 cards to simulate pre-007 schema rows
      await client.query(
        `UPDATE sealpack_card_instances SET funding_source = NULL WHERE card_instance_id = ANY($1::text[])`,
        [[pMixedReal, pMixedSpon, pRealHuman, pRealBot, pPureSpon1, pPureSpon2, pVaultMixed]],
      );

      // Run backfill + restore NOT NULL constraints inside TX, then re-run canonical migrations
      await client.query("BEGIN");
      await backfillEconomicProvenanceSql(client);
      await client.query(`
        ALTER TABLE sealpack_battles ALTER COLUMN funding_mode SET NOT NULL;
        ALTER TABLE sealpack_battle_participants ALTER COLUMN funding_source SET NOT NULL, ALTER COLUMN is_sponsored SET NOT NULL;
        ALTER TABLE sealpack_card_instances ALTER COLUMN funding_source SET NOT NULL;
      `);
      await client.query("COMMIT");
      await runSchemaAndSeedMigrations(dbPool);

      const bRes = await client.query(
        `SELECT battle_id, funding_mode FROM sealpack_battles WHERE battle_id = ANY($1::text[])`,
        [[bMixed, bOpen, bRealBot, bPureSpon, post007RealBattle.battleId]],
      );
      const bMap = new Map(bRes.rows.map((r) => [r.battle_id, r.funding_mode]));
      assert.equal(bMap.get(bMixed), "UNKNOWN_LEGACY", "Mixed battle must be quarantined as UNKNOWN_LEGACY");
      assert.equal(bMap.get(bOpen), "UNKNOWN_LEGACY", "Unverifiable OPEN battle must NOT default to REAL_USDC");
      assert.equal(bMap.get(bRealBot), "UNKNOWN_LEGACY", "Pre-007 historical battle MUST NOT be inferred as REAL_USDC from tx metadata");
      assert.equal(bMap.get(bPureSpon), "SPONSORED_DEMO", "Explicitly sponsored legacy battle maps to SPONSORED_DEMO");
      assert.equal(bMap.get(post007RealBattle.battleId), "REAL_USDC", "Post-007 non-NULL REAL_USDC battle MUST be preserved on re-run");

      const cRes = await client.query(
        `SELECT card_instance_id, funding_source, is_demo_sponsored FROM sealpack_card_instances WHERE card_instance_id = ANY($1::text[])`,
        [[pMixedReal, pMixedSpon, pRealHuman, pRealBot, pPureSpon1, pVaultMixed, post007RealBattle.rounds.find((r) => r.seatIndex === 0).cardInstanceId]],
      );
      const cMap = new Map(cRes.rows.map((r) => [r.card_instance_id, r]));
      assert.equal(cMap.get(pMixedSpon).funding_source, "SPONSORED_DEMO");
      assert.equal(cMap.get(pMixedReal).funding_source, "UNKNOWN_LEGACY");
      assert.equal(cMap.get(pRealHuman).funding_source, "UNKNOWN_LEGACY", "Pre-007 human BATTLE_PULL card MUST remain UNKNOWN_LEGACY");
      assert.equal(cMap.get(pRealBot).funding_source, "HOUSE_BOT", "Bot card MUST map to HOUSE_BOT");
      assert.equal(cMap.get(pPureSpon1).funding_source, "SPONSORED_DEMO");
      assert.equal(cMap.get(pVaultMixed).funding_source, "UNKNOWN_LEGACY", "Mixed pre-007 VAULT_GRAIL card MUST be quarantined as UNKNOWN_LEGACY");
      assert.equal(
        cMap.get(post007RealBattle.rounds.find((r) => r.seatIndex === 0).cardInstanceId).funding_source,
        "REAL_USDC",
        "Existing REAL_USDC card preserved on migration re-run",
      );

      // Joining UNKNOWN_LEGACY OPEN battle must fail-closed BEFORE charging payment
      const preVerify = sharedArc.counters.verifyInboundCalls;
      await assert.rejects(
        store.joinBattle({ battleId: bOpen, playerWallet: wReal1, txHash: randHex(32) }),
        /UNKNOWN_LEGACY|unverified legacy/i,
      );
      assert.equal(sharedArc.counters.verifyInboundCalls, preVerify, "Must reject UNKNOWN_LEGACY before verifyInboundPayment");

      // Historical pre-007 battle & mixed vault cards MUST reject buyback
      await assert.rejects(
        store.buybackPull({ pullId: pRealHuman, playerWallet: wReal1 }),
        /ineligible|funding_source=UNKNOWN_LEGACY/i,
      );
      await assert.rejects(
        store.buybackPull({ pullId: pMixedReal, playerWallet: wReal1 }),
        /ineligible|funding_source=UNKNOWN_LEGACY/i,
      );
      await assert.rejects(
        store.buybackPull({ pullId: pVaultMixed, playerWallet: wReal1 }),
        /ineligible|funding_source=UNKNOWN_LEGACY/i,
      );
    } finally {
      await client.query(`
        UPDATE sealpack_battles SET funding_mode = 'UNKNOWN_LEGACY' WHERE funding_mode IS NULL;
        UPDATE sealpack_battle_participants SET funding_source = 'UNKNOWN_LEGACY' WHERE funding_source IS NULL;
        UPDATE sealpack_battle_participants SET is_sponsored = FALSE WHERE is_sponsored IS NULL;
        UPDATE sealpack_card_instances SET funding_source = 'UNKNOWN_LEGACY' WHERE funding_source IS NULL;
        ALTER TABLE sealpack_battles ALTER COLUMN funding_mode SET NOT NULL;
        ALTER TABLE sealpack_battle_participants ALTER COLUMN funding_source SET NOT NULL, ALTER COLUMN is_sponsored SET NOT NULL;
        ALTER TABLE sealpack_card_instances ALTER COLUMN funding_source SET NOT NULL;
      `).catch(() => {});
      client.release();
    }
  });

  it("T2: Blocks real vs sponsored battle mixing BEFORE calling payment or sponsorship services", async () => {
    const creator = makeTrackedWallet(21);
    const attacker = makeTrackedWallet(22);

    // 1. Both txHash + demoSponsored at create -> rejected
    await assert.rejects(
      store.createBattle({
        machineId: "spark",
        mode: "1V1",
        playerWallet: creator,
        txHash: randHex(32),
        demoSponsored: true,
      }),
      /Cannot combine real Arc txHash with demoSponsored/i,
    );

    // 2. Real USDC open battle rejects sponsored join BEFORE executeSponsoredDemoPayment
    const realTx = randHex(32);
    trackedCleanup.txHashes.add(realTx.toLowerCase());
    const realLobby = trackBattle(
      await store.createBattle({
        machineId: "spark",
        mode: "1V1",
        winRule: "HIGHEST_FMV",
        packsPerPlayer: 1,
        playerWallet: creator,
        txHash: realTx,
      }),
    );
    assert.equal(realLobby.fundingMode, "REAL_USDC");

    const sponBefore = sharedArc.counters.sponsoredCalls;
    await assert.rejects(
      store.joinBattle({ battleId: realLobby.battleId, playerWallet: attacker, demoSponsored: true }),
      /Real USDC battle rejects sponsored/i,
    );
    assert.equal(sharedArc.counters.sponsoredCalls, sponBefore, "Sponsored demo MUST NOT be invoked on real lobby");

    // 3. Sponsored demo open battle rejects real txHash join BEFORE verifyInboundPayment
    const sponLobby = trackBattle(
      await store.createBattle({
        machineId: "spark",
        mode: "1V1",
        winRule: "HIGHEST_FMV",
        packsPerPlayer: 1,
        playerWallet: creator,
        demoSponsored: true,
      }),
    );
    assert.equal(sponLobby.fundingMode, "SPONSORED_DEMO");

    const verBefore = sharedArc.counters.verifyInboundCalls;
    await assert.rejects(
      store.joinBattle({ battleId: sponLobby.battleId, playerWallet: attacker, txHash: randHex(32) }),
      /cannot mix real Arc USDC/i,
    );
    assert.equal(sharedArc.counters.verifyInboundCalls, verBefore, "verifyInboundPayment MUST NOT be invoked on sponsored lobby");

    // 4. DB-level guard rejects mismatched payment directly at repository boundary too
    await assert.rejects(
      sharedRepo.joinBattle({
        battleId: realLobby.battleId,
        playerWallet: attacker,
        payment: {
          payer: TREASURY_ADDR,
          recipient: TREASURY_ADDR,
          amountUsdc: realLobby.entryCostUsdc,
          txHash: randHex(32),
          blockNumber: 989001,
          blockHash: randHex(32),
          explorerUrl: "https://testnet.arcscan.app/tx/mock",
          sponsored: true,
        },
        activePool: generateMachinePool("spark", 1),
      }),
      /Cannot mix funding modes/i,
    );
  });

  it("T3: Maps per-seat provenance (REAL_USDC vs HOUSE_BOT vs SPONSORED_DEMO) & enforces fail-closed buyback even under DB row tampering", async () => {
    const human = makeTrackedWallet(31);

    // A) Run REAL_USDC 1v1 Bot Battle until human wins so human holds both seat-0 (REAL_USDC) and seat-1 (HOUSE_BOT) cards
    let humanWonBattle = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const b = trackBattle(
        await store.createBattle({
          machineId: "spark",
          mode: "1V1",
          winRule: attempt % 2 === 0 ? "HIGHEST_FMV" : "LOWEST_FMV",
          packsPerPlayer: 1,
          playerWallet: human,
          txHash: randHex(32),
          fillWithBot: true,
        }),
      );
      if (b.winnerWallet === human) {
        humanWonBattle = b;
        break;
      }
    }
    assert.ok(humanWonBattle, "Expected human to win at least 1 of 15 1v1 bot battles");
    assert.equal(humanWonBattle.fundingMode, "REAL_USDC");

    const humanSeatRound = humanWonBattle.rounds.find((r) => r.seatIndex === 0);
    const botSeatRound = humanWonBattle.rounds.find((r) => r.seatIndex === 1);
    assert.ok(humanSeatRound && botSeatRound);
    assert.equal(humanSeatRound.fundingSource, "REAL_USDC");
    assert.equal(botSeatRound.fundingSource, "HOUSE_BOT");

    const humanCardDetail = await store.getCardDetail(humanSeatRound.cardInstanceId);
    const botCardDetail = await store.getCardDetail(botSeatRound.cardInstanceId);
    assert.equal(humanCardDetail.fundingSource, "REAL_USDC");
    assert.ok(humanCardDetail.buybackValueUsdc > 0);
    assert.equal(botCardDetail.fundingSource, "HOUSE_BOT");
    assert.equal(botCardDetail.isDemoSponsored, false);
    assert.equal(botCardDetail.buybackValueUsdc, 0, "House Bot card must fail-closed with 0 buyback value");

    // Human-seat REAL_USDC card CAN be bought back once, and 2nd attempt rejects
    const payoutsBefore = sharedArc.counters.buybackPayoutCalls;
    const boughtHuman = await store.buybackPull({ pullId: humanSeatRound.cardInstanceId, playerWallet: human });
    assert.equal(boughtHuman.status, "BOUGHT_BACK");
    assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore + 1);

    await assert.rejects(
      store.buybackPull({ pullId: humanSeatRound.cardInstanceId, playerWallet: human }),
      /already been bought back/i,
    );

    // Bot-seat HOUSE_BOT card MUST reject buyback
    await assert.rejects(
      store.buybackPull({ pullId: botSeatRound.cardInstanceId, playerWallet: human }),
      /funding_source=HOUSE_BOT|ineligible/i,
    );
    assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore + 1, "No USDC payout allowed on HOUSE_BOT card");

    // Tamper test: even if buyback_value_usdc is forged > 0 and is_demo_sponsored = false, funding_source='HOUSE_BOT' MUST block buyback!
    trackedCleanup.tamperedCardRestores.set(botSeatRound.cardInstanceId, {
      isDemoSponsored: false,
      buybackValueUsdc: 0,
    });
    try {
      await dbPool.query(
        `UPDATE sealpack_card_instances SET buyback_value_usdc = 0.50, is_demo_sponsored = FALSE WHERE card_instance_id = $1`,
        [botSeatRound.cardInstanceId],
      );
      await assert.rejects(
        store.buybackPull({ pullId: botSeatRound.cardInstanceId, playerWallet: human }),
        /funding_source=HOUSE_BOT/i,
      );
      assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore + 1);
    } finally {
      await dbPool.query(
        `UPDATE sealpack_card_instances SET buyback_value_usdc = 0, is_demo_sponsored = FALSE WHERE card_instance_id = $1`,
        [botSeatRound.cardInstanceId],
      );
    }

    // B) Sponsored 1v1 Bot Battle: even if human wins, human seat is SPONSORED_DEMO & bot seat is HOUSE_BOT -> BOTH fail-closed!
    let sponWonBattle = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const b = trackBattle(
        await store.createBattle({
          machineId: "spark",
          mode: "1V1",
          winRule: attempt % 2 === 0 ? "HIGHEST_FMV" : "LOWEST_FMV",
          packsPerPlayer: 1,
          playerWallet: human,
          demoSponsored: true,
          fillWithBot: true,
        }),
      );
      if (b.winnerWallet === human) {
        sponWonBattle = b;
        break;
      }
    }
    assert.ok(sponWonBattle, "Expected human to win 1 sponsored bot battle");
    assert.equal(sponWonBattle.fundingMode, "SPONSORED_DEMO");
    const sponCardId = sponWonBattle.rounds.find((r) => r.seatIndex === 0).cardInstanceId;
    const sponDetail = await store.getCardDetail(sponCardId);
    assert.equal(sponDetail.fundingSource, "SPONSORED_DEMO");
    assert.equal(sponDetail.isDemoSponsored, true);
    assert.equal(sponDetail.buybackValueUsdc, 0);

    // Tamper test: flip is_demo_sponsored = false and buyback_value_usdc = 0.50 -> funding_source='SPONSORED_DEMO' MUST still block!
    trackedCleanup.tamperedCardRestores.set(sponCardId, {
      isDemoSponsored: true,
      buybackValueUsdc: 0,
    });
    try {
      await dbPool.query(
        `UPDATE sealpack_card_instances SET is_demo_sponsored = FALSE, buyback_value_usdc = 0.50 WHERE card_instance_id = $1`,
        [sponCardId],
      );
      await assert.rejects(
        store.buybackPull({ pullId: sponCardId, playerWallet: human }),
        /funding_source=SPONSORED_DEMO/i,
      );
      assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore + 1);
    } finally {
      await dbPool.query(
        `UPDATE sealpack_card_instances SET is_demo_sponsored = TRUE, buyback_value_usdc = 0 WHERE card_instance_id = $1`,
        [sponCardId],
      );
    }
  });

  it("T4: Handles parallel mixed-mode join race and concurrent buyback races atomically", async () => {
    const p1 = makeTrackedWallet(41);
    const p2Real = makeTrackedWallet(42);
    const p3Spon = makeTrackedWallet(43);

    const lobby = trackBattle(
      await store.createBattle({
        machineId: "spark",
        mode: "1V1",
        winRule: "HIGHEST_FMV",
        packsPerPlayer: 1,
        playerWallet: p1,
        txHash: randHex(32),
      }),
    );

    const joinTx = randHex(32);
    trackedCleanup.txHashes.add(joinTx.toLowerCase());

    // Race valid real join against invalid sponsored join simultaneously
    const [rReal, rSpon] = await Promise.allSettled([
      store.joinBattle({ battleId: lobby.battleId, playerWallet: p2Real, txHash: joinTx }),
      store.joinBattle({ battleId: lobby.battleId, playerWallet: p3Spon, demoSponsored: true }),
    ]);

    assert.equal(rReal.status, "fulfilled", "Real join should settle the REAL_USDC battle");
    assert.equal(rSpon.status, "rejected", "Sponsored join MUST fail");
    const settled = trackBattle(rReal.value);
    assert.equal(settled.status, "SETTLED");
    assert.equal(settled.fundingMode, "REAL_USDC");
    assert.ok(settled.rounds.every((r) => r.fundingSource === "REAL_USDC"));

    // Winner races 2 concurrent buyback calls on the won card -> strictly 1 succeeds, 1 rejects
    const winner = settled.winnerWallet;
    const wonCardId = settled.rounds[0].cardInstanceId;
    const [bb1, bb2] = await Promise.allSettled([
      store.buybackPull({ pullId: wonCardId, playerWallet: winner }),
      store.buybackPull({ pullId: wonCardId, playerWallet: winner }),
    ]);
    const fulfilledCnt = [bb1, bb2].filter((r) => r.status === "fulfilled").length;
    const rejectedCnt = [bb1, bb2].filter((r) => r.status === "rejected").length;
    assert.equal(fulfilledCnt, 1, "Strictly 1 concurrent buyback must succeed");
    assert.equal(rejectedCnt, 1, "Second concurrent buyback must fail");
  });

  it("T5: Releases inflightTxHashes cleanly when payment adapter mismatches fundingMode in createBattle & joinBattle", async () => {
    const wCreate = makeTrackedWallet(51);
    const wJoin = makeTrackedWallet(52);
    const baseArc = makeCountingMockArc();
    const mismatchOnceHashes = new Set();

    const mismatchingArc = {
      ...baseArc,
      async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
        const res = await baseArc.verifyInboundPayment(txHash, minAmountUsdc, expectedPayer);
        const key = txHash.toLowerCase();
        if (!mismatchOnceHashes.has(key)) {
          mismatchOnceHashes.add(key);
          // First call intentionally returns sponsored: true despite REAL_USDC request -> triggers defensive check
          return { ...res, sponsored: true };
        }
        return res;
      },
    };

    const baseCfg5 = getNetworkConfig("testnet");
    const testNetCfg5 = {
      ...baseCfg5,
      arc: { ...baseCfg5.arc, slabContractAddress: "" },
      storage: { ...baseCfg5.storage, databaseUrl: CONFIG.databaseUrl },
    };
    const isolatedRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg5);
    const mismatchStore = new SealPackStore({
      arc: mismatchingArc,
      morse: makeMockMorse(),
      networkConfig: testNetCfg5,
      slabNft: {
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
      },
      repo: isolatedRepo,
      disableOutboxTimer: true,
    });
    trackedCleanup.extraStores.push(mismatchStore);
    await mismatchStore.ensureInitialized();

    const txCreate = randHex(32);
    const txJoin = randHex(32);
    trackedCleanup.txHashes.add(txCreate.toLowerCase());
    trackedCleanup.txHashes.add(txJoin.toLowerCase());

    // 1. createBattle throws on sponsored mismatch, MUST release inflightTxHashes so retry with same txCreate works
    await assert.rejects(
      mismatchStore.createBattle({
        machineId: "spark",
        mode: "1V1",
        winRule: "HIGHEST_FMV",
        packsPerPlayer: 1,
        playerWallet: wCreate,
        txHash: txCreate,
      }),
      /funding verification mismatch/i,
    );

    const createdLobby = trackBattle(
      await mismatchStore.createBattle({
        machineId: "spark",
        mode: "1V1",
        winRule: "HIGHEST_FMV",
        packsPerPlayer: 1,
        playerWallet: wCreate,
        txHash: txCreate,
      }),
    );
    assert.equal(createdLobby.status, "OPEN");
    assert.equal(createdLobby.fundingMode, "REAL_USDC");

    // 2. joinBattle throws on sponsored mismatch, MUST release inflightTxHashes so retry with same txJoin settles
    await assert.rejects(
      mismatchStore.joinBattle({
        battleId: createdLobby.battleId,
        playerWallet: wJoin,
        txHash: txJoin,
      }),
      /Funding mode mismatch/i,
    );

    const settledLobby = trackBattle(
      await mismatchStore.joinBattle({
        battleId: createdLobby.battleId,
        playerWallet: wJoin,
        txHash: txJoin,
      }),
    );
    assert.equal(settledLobby.status, "SETTLED");
  });

  it("T6: Enforces atomic rollback on mixed buybackBatch, preserves provenance across P2P Trade, and blocks sponsored GIFT_PULL buyback", async () => {
    const human = makeTrackedWallet(61);
    const traderB = makeTrackedWallet(62);
    const giftSender = makeTrackedWallet(63);
    const giftRecipient = makeTrackedWallet(64);

    // 1. Obtain humanCardId (REAL_USDC) + botCardId (HOUSE_BOT) from a human-won REAL_USDC bot battle
    let wonRealBot = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const b = trackBattle(
        await store.createBattle({
          machineId: "spark",
          mode: "1V1",
          winRule: attempt % 2 === 0 ? "HIGHEST_FMV" : "LOWEST_FMV",
          packsPerPlayer: 1,
          playerWallet: human,
          txHash: randHex(32),
          fillWithBot: true,
        }),
      );
      if (b.winnerWallet === human) {
        wonRealBot = b;
        break;
      }
    }
    assert.ok(wonRealBot, "Expected human to win a REAL_USDC 1v1 bot battle");
    const humanRealCardId = wonRealBot.rounds.find((r) => r.seatIndex === 0).cardInstanceId;
    const botCardId = wonRealBot.rounds.find((r) => r.seatIndex === 1).cardInstanceId;

    // Mixed buybackBatch([realCardId, botCardId]) MUST reject atomically with 0 USDC payout and keep realCardId OWNED
    const payoutsBefore = sharedArc.counters.buybackPayoutCalls;
    await assert.rejects(
      store.buybackBatch({ pullIds: [humanRealCardId, botCardId], playerWallet: human }),
      /funding_source=HOUSE_BOT/i,
    );
    assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore, "Mixed batch MUST pay 0 USDC");
    const realCardAfterFailedBatch = await store.getCardDetail(humanRealCardId);
    assert.equal(realCardAfterFailedBatch.ownershipState, "OWNED", "Eligible card must remain OWNED after atomic batch rollback");

    // 2. Win a SPONSORED_DEMO bot battle so human also owns a SPONSORED_DEMO card
    let wonSponBot = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const b = trackBattle(
        await store.createBattle({
          machineId: "spark",
          mode: "1V1",
          winRule: attempt % 2 === 0 ? "HIGHEST_FMV" : "LOWEST_FMV",
          packsPerPlayer: 1,
          playerWallet: human,
          demoSponsored: true,
          fillWithBot: true,
        }),
      );
      if (b.winnerWallet === human) {
        wonSponBot = b;
        break;
      }
    }
    assert.ok(wonSponBot, "Expected human to win a SPONSORED_DEMO 1v1 bot battle");
    const sponBattleCardId = wonSponBot.rounds.find((r) => r.seatIndex === 0).cardInstanceId;

    // traderB rips 1 real pack so traderB has a card to swap
    const traderRip = trackRip(
      await store.ripPack({
        machineId: "spark",
        playerWallet: traderB,
        txHash: randHex(32),
        quantity: 1,
      }),
    );
    const traderCardId = traderRip.pulls[0].pullId;

    // P2P trade: human sends [botCardId, sponBattleCardId] -> traderB in exchange for [traderCardId]
    const trade = await store.createTradeOffer({
      proposerWallet: human,
      counterpartyWallet: traderB,
      offeredCardIds: [botCardId, sponBattleCardId],
      requestedCardIds: [traderCardId],
    });
    trackedCleanup.trades.add(trade.tradeId);
    const accepted = await store.acceptTradeOffer({
      tradeId: trade.tradeId,
      counterpartyWallet: traderB,
    });
    assert.equal(accepted.status, "ACCEPTED");

    const botAfterTrade = await store.getCardDetail(botCardId);
    const sponAfterTrade = await store.getCardDetail(sponBattleCardId);
    assert.equal(botAfterTrade.currentOwnerWallet, traderB);
    assert.equal(botAfterTrade.fundingSource, "HOUSE_BOT", "HOUSE_BOT provenance MUST survive P2P trade");
    assert.equal(sponAfterTrade.currentOwnerWallet, traderB);
    assert.equal(sponAfterTrade.fundingSource, "SPONSORED_DEMO", "SPONSORED_DEMO provenance MUST survive P2P trade");

    // traderB attempts buyback on traded HOUSE_BOT & SPONSORED_DEMO cards -> both MUST fail with 0 USDC payout
    await assert.rejects(
      store.buybackPull({ pullId: botCardId, playerWallet: traderB }),
      /funding_source=HOUSE_BOT/i,
    );
    await assert.rejects(
      store.buybackPull({ pullId: sponBattleCardId, playerWallet: traderB }),
      /funding_source=SPONSORED_DEMO/i,
    );
    assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore, "No USDC payout after trading non-real cards");

    // 3. Sponsored GIFT_PULL -> claimed card is SPONSORED_DEMO & buyback rejected
    const createdGift = trackGift(
      await store.createGiftPack({
        machineId: "spark",
        quantity: 1,
        senderWallet: giftSender,
        recipientWallet: giftRecipient,
        demoSponsored: true,
      }),
    );
    const claimedGift = trackGift(
      await store.claimGiftPack({
        giftId: createdGift.giftId,
        claimerWallet: giftRecipient,
      }),
    );
    assert.equal(claimedGift.status, "OPENED");
    assert.equal(claimedGift.revealedCards.length, 1);
    const giftCardId = claimedGift.revealedCards[0].cardInstanceId;
    const giftCardDetail = await store.getCardDetail(giftCardId);
    assert.equal(giftCardDetail.fundingSource, "SPONSORED_DEMO");
    assert.equal(giftCardDetail.isDemoSponsored, true);
    assert.equal(giftCardDetail.buybackValueUsdc, 0);

    await assert.rejects(
      store.buybackPull({ pullId: giftCardId, playerWallet: giftRecipient }),
      /funding_source=SPONSORED_DEMO/i,
    );
    assert.equal(sharedArc.counters.buybackPayoutCalls, payoutsBefore, "Sponsored GIFT_PULL MUST pay 0 USDC");
  });
});
