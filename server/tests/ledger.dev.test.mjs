import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { P0_COLLECTIONS, getAllCollectionCardSeeds } from "../dist/catalog/cards.js";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { analyzeBackfillDryRun } from "../dist/db/migrations/002_ledger_backfill.js";
import { applyP0Seed } from "../dist/db/migrations/002_ledger_seed.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { OutboxWorker } from "../dist/services/outboxWorker.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x1111111111111111111111111111111111111111";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdead${tag.toString(16).padStart(4, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse(hooks) {
  let seq = 5000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-test",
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
        blobId: `blob-seal-${eid}`,
        suiTxDigest: `suitx-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-seal-${eid}`,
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
        blobId: `blob-rev-${entryId}`,
        suiTxDigest: `suitx-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload) {
      hooks?.onPublish?.();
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
        blobId: `blob-pub-${eid}-${randomBytes(3).toString("hex")}`,
        suiTxDigest: `suitx-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-pub-${eid}`,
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

function makeControllableArc() {
  let txNum = 1;
  const ctrl = {
    broadcastCount: 0,
    confirmationBehavior: "CONFIRMED",
    reconcileBehavior: "CONFIRMED",
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 100;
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
        blockNumber: 500000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      ctrl.broadcastCount += 1;
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 600000 + txNum++,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      const hash = randHex(32);
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: hash,
        blockNumber: 700000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        sponsored: true,
      };
    },
    async prepareSignedBuybackTransfer(params) {
      const rawSignedTx = `0x02f8${randomBytes(40).toString("hex")}`;
      const hash = `0x${sha256Hex(rawSignedTx)}`;
      const valAtomic = BigInt(Math.round(params.amountUsdc * 1_000_000)).toString();
      return {
        chainId: CONFIG.arcChainId,
        fromAddress: TREASURY_ADDR,
        toAddress: params.toAddress.toLowerCase(),
        amountUsdc: params.amountUsdc,
        valueAtomic: valAtomic,
        nonce: params.nonce,
        txHash: hash,
        txFingerprint: sha256Hex(`${hash}:${params.nonce}:${valAtomic}`),
        rawSignedTx,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
      };
    },
    async broadcastRawSignedTransaction(rawSignedTx) {
      ctrl.broadcastCount += 1;
      await new Promise((r) => setTimeout(r, 40));
      return { txHash: `0x${sha256Hex(rawSignedTx)}` };
    },
    async waitForTransactionConfirmation(txHash) {
      if (ctrl.confirmationBehavior === "UNKNOWN") {
        return { outcome: "UNKNOWN", txHash, reason: "Simulated Arc RPC timeout" };
      }
      if (ctrl.confirmationBehavior === "FAILED") {
        return { outcome: "FAILED", txHash, blockNumber: 610000, reason: "Simulated on-chain revert" };
      }
      return { outcome: "CONFIRMED", txHash, blockNumber: 610001 + txNum++, reason: "Confirmed" };
    },
    async reconcilePayoutTransaction(params) {
      if (ctrl.reconcileBehavior === "UNKNOWN") {
        return { outcome: "UNKNOWN", txHash: params.txHash, reason: "Receipt still unavailable" };
      }
      if (ctrl.reconcileBehavior === "FAILED") {
        return { outcome: "FAILED", txHash: params.txHash, blockNumber: 620001, reason: "Reverted on-chain" };
      }
      return { outcome: "CONFIRMED", txHash: params.txHash, blockNumber: 620002, reason: "Verified ERC-20 Transfer log" };
    },
  };
  return ctrl;
}

describe("SealPack P0 Live DEV Neon Suite (Node 22 on dev-p0-migration ONLY)", () => {
  let rootRepo;
  const extraStores = [];
  const extraRepos = [];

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

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL is required");
    rootRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    await runSchemaAndSeedMigrations(rootRepo.getRawPool());
    await rootRepo.init();
  });

  after(async () => {
    for (const s of extraStores) {
      try {
        await s.close();
      } catch {
        // ignore
      }
    }
    for (const r of extraRepos) {
      try {
        await r.close();
      } catch {
        // ignore
      }
    }
    if (rootRepo) {
      await rootRepo.close();
    }
  });

  it("T8. Confirms 68-row backfill baseline & seed idempotency on dev-p0-migration", async () => {
    const pool = rootRepo.getRawPool();
    const client = await pool.connect();
    try {
      const before = await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM sealpack_collections) AS cols,
          (SELECT COUNT(*)::int FROM sealpack_collection_cards) AS cards,
          (SELECT COUNT(*)::int FROM sealpack_card_instances WHERE origin_type IN ('PACK_PULL', 'VAULT_GRAIL') AND initial_owner_wallet NOT LIKE '0xdead%') AS real_inst,
          (SELECT COUNT(*)::int FROM sealpack_payouts WHERE payout_id LIKE 'payout_bf_%') AS bf_payouts
      `);
      assert.equal(before.rows[0].cols, P0_COLLECTIONS.length);
      assert.equal(before.rows[0].cards, getAllCollectionCardSeeds().length);
      assert.equal(before.rows[0].real_inst, 68);
      assert.equal(before.rows[0].bf_payouts, 14);

      const dry = await analyzeBackfillDryRun(client);
      assert.deepEqual(dry.unmappedCardIds, []);
      assert.equal(dry.duplicatePoolSlotPairs, 0);

      await client.query("BEGIN");
      await applyP0Seed(client);
      await client.query("COMMIT");

      const after = await pool.query(`
        SELECT
          (SELECT COUNT(*)::int FROM sealpack_collections) AS cols,
          (SELECT COUNT(*)::int FROM sealpack_collection_cards) AS cards,
          (SELECT COUNT(*)::int FROM sealpack_payouts WHERE payout_id LIKE 'payout_bf_%') AS bf_payouts
      `);
      assert.equal(after.rows[0].cols, P0_COLLECTIONS.length);
      assert.equal(after.rows[0].cards, getAllCollectionCardSeeds().length);
      assert.equal(after.rows[0].bf_payouts, 14);
    } finally {
      client.release();
    }
  });

  it("T2. Enforces Postgres triggers & constraints (immutable events, legal ownership & mint coupling)", async () => {
    const pool = rootRepo.getRawPool();

    await assert.rejects(
      pool.query(`UPDATE sealpack_ownership_events SET to_state = 'OWNED' WHERE event_id = 'evt_rev_vaultpull_mxaoe1gd_2f00ea'`),
      /append-only and immutable/i,
    );
    await assert.rejects(
      pool.query(`DELETE FROM sealpack_ownership_events WHERE event_id = 'evt_rev_vaultpull_mxaoe1gd_2f00ea'`),
      /append-only and immutable/i,
    );
    await assert.rejects(
      pool.query(
        `UPDATE sealpack_card_instances SET ownership_state = 'OWNED', current_owner_wallet = initial_owner_wallet WHERE card_instance_id = 'pull_spark_mx9w452e_eb6bad'`,
      ),
      /Terminal ownership_state BOUGHT_BACK cannot transition/i,
    );
    await assert.rejects(
      pool.query(
        `UPDATE sealpack_card_instances SET ownership_state = 'BUYBACK_PENDING' WHERE card_instance_id = 'vaultpull_mxaoe1gd_2f00ea'`,
      ),
      /requires an active/i,
    );
    await assert.rejects(
      pool.query(
        `UPDATE sealpack_card_instances SET mint_status = 'MINTED_ONCHAIN' WHERE card_instance_id = 'vaultpull_mxaoe1gd_2f00ea'`,
      ),
      /chk_ownership_mint_coupling|WITHDRAW_PENDING|Invalid mint_status/i,
    );
    await assert.rejects(
      pool.query(`UPDATE sealpack_payouts SET status = 'FAILED' WHERE payout_id = 'payout_bf_9a40f241ef3b9171'`),
      /Illegal payout status transition/i,
    );
  });

  it("T3. Blocks multi-instance concurrent double-buyback across 2 separate backend stores on dev-p0-migration", async () => {
    const sharedArc = makeControllableArc();
    const sharedMorse = makeMockMorse();
    const repoA = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const repoB = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const storeA = new SealPackStore({ arc: sharedArc, morse: sharedMorse, slabNft: disabledSlabNft, networkConfig: testNetCfg, repo: repoA, disableOutboxTimer: true });
    const storeB = new SealPackStore({ arc: sharedArc, morse: sharedMorse, slabNft: disabledSlabNft, networkConfig: testNetCfg, repo: repoB, disableOutboxTimer: true });
    extraStores.push(storeA, storeB);

    await Promise.all([storeA.ensureInitialized(), storeB.ensureInitialized()]);
    const wallet = makeTestWallet(3);
    const rip = await storeA.ripPack({
      machineId: "spark",
      playerWallet: wallet,
      txHash: randHex(32),
      quantity: 1,
    });
    await storeA.flushPendingAnchors();

    const results = await Promise.allSettled([
      storeA.buybackPull({ pullId: rip.pull.pullId, playerWallet: wallet }),
      storeB.buybackPull({ pullId: rip.pull.pullId, playerWallet: wallet }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(sharedArc.broadcastCount, 1);

    const detail = await storeA.getCardDetail(rip.pull.pullId);
    assert.equal(detail.ownershipState, "BOUGHT_BACK");
    assert.equal(detail.currentOwnerWallet, null);
    assert.deepEqual(
      detail.ownershipTimeline.map((e) => e.eventType),
      ["REVEALED", "BUYBACK_INITIATED", "BUYBACK_CONFIRMED"],
    );
    await storeA.close();
    await storeB.close();
  });

  it("T4. Holds BUYBACK_PENDING + UNKNOWN on RPC timeout, then reconciles both CONFIRMED and on-chain FAILED", async () => {
    const arc = makeControllableArc();
    const morse = makeMockMorse();
    const repo4 = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const store = new SealPackStore({ arc, morse, slabNft: disabledSlabNft, networkConfig: testNetCfg, repo: repo4, disableOutboxTimer: true });
    extraStores.push(store);
    const pool = rootRepo.getRawPool();

    await store.ensureInitialized();
    const wallet = makeTestWallet(4);
    const ripA = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    const ripB = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    // Part A: Timeout after signed broadcast -> UNKNOWN -> reconciler keeps BUYBACK_PENDING -> reconciler confirms
    arc.confirmationBehavior = "UNKNOWN";
    await assert.rejects(
      store.buybackPull({ pullId: ripA.pull.pullId, playerWallet: wallet }),
      /BUYBACK_PENDING/i,
    );

    const cardAfterTimeout = await store.getCardDetail(ripA.pull.pullId);
    assert.equal(cardAfterTimeout.ownershipState, "BUYBACK_PENDING");
    assert.equal(cardAfterTimeout.currentOwnerWallet, wallet);

    const payoutRowRes = await pool.query(
      `
      SELECT p.payout_id, p.status, p.tx_hash, p.tx_fingerprint, p.nonce::text
      FROM sealpack_payouts p
      JOIN sealpack_payout_items pi ON pi.payout_id = p.payout_id
      WHERE pi.card_instance_id = $1
      `,
      [ripA.pull.pullId],
    );
    assert.equal(payoutRowRes.rows[0].status, "UNKNOWN");
    assert.match(payoutRowRes.rows[0].tx_hash, /^0x[0-9a-f]{64}$/);
    assert.ok(payoutRowRes.rows[0].tx_fingerprint);

    const recJobId = `job_rec_${payoutRowRes.rows[0].payout_id}`;

    // Reconcile when chain still returns UNKNOWN -> remains UNKNOWN & BUYBACK_PENDING
    arc.reconcileBehavior = "UNKNOWN";
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [recJobId]);
    await store.processOutboxOnce();
    assert.equal((await store.getCardDetail(ripA.pull.pullId)).ownershipState, "BUYBACK_PENDING");

    // Reconcile when chain returns CONFIRMED -> atomically confirms payout + card + legacy table + outbox
    arc.reconcileBehavior = "CONFIRMED";
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [recJobId]);
    await store.processOutboxOnce();

    const cardConfirmed = await store.getCardDetail(ripA.pull.pullId);
    assert.equal(cardConfirmed.ownershipState, "BOUGHT_BACK");
    assert.equal(cardConfirmed.currentOwnerWallet, null);
    assert.equal(cardConfirmed.legacyPull?.status, "BOUGHT_BACK");
    assert.deepEqual(
      cardConfirmed.ownershipTimeline.map((e) => e.eventType),
      ["REVEALED", "BUYBACK_INITIATED", "BUYBACK_CONFIRMED"],
    );

    // Part B: Timeout -> UNKNOWN -> Reconciler observes explicit on-chain revert (FAILED) -> cleanly restores OWNED
    arc.confirmationBehavior = "UNKNOWN";
    await assert.rejects(
      store.buybackPull({ pullId: ripB.pull.pullId, playerWallet: wallet }),
      /BUYBACK_PENDING/i,
    );

    const payoutBRes = await pool.query(
      `SELECT payout_id FROM sealpack_payout_items WHERE card_instance_id = $1 AND is_active = TRUE`,
      [ripB.pull.pullId],
    );
    const recJobB = `job_rec_${payoutBRes.rows[0].payout_id}`;
    arc.reconcileBehavior = "FAILED";
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [recJobB]);
    await store.processOutboxOnce();

    const cardRestored = await store.getCardDetail(ripB.pull.pullId);
    assert.equal(cardRestored.ownershipState, "OWNED");
    assert.equal(cardRestored.currentOwnerWallet, wallet);
    assert.deepEqual(
      cardRestored.ownershipTimeline.map((e) => e.eventType),
      ["REVEALED", "BUYBACK_INITIATED", "BUYBACK_FAILED"],
    );
    await store.close();
  });

  it("T5. Recovers cleanly via outbox when Walrus upload succeeds but Postgres update transiently fails", async () => {
    let walrusUploads = 0;
    let failProofPersistOnce = true;
    const realRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    extraRepos.push(realRepo);
    await realRepo.init();

    const arc = makeControllableArc();
    const morse = makeMockMorse({ onPublish: () => { walrusUploads += 1; } });

    const flakyRepo = {
      kind: realRepo.kind,
      init: () => realRepo.init(),
      loadState: () => realRepo.loadState(),
      saveFullState: (s) => realRepo.saveFullState(s),
      savePool: (p) => realRepo.savePool(p),
      saveRipResult: (p) => realRepo.saveRipResult(p),
      updatePulls: (p) => realRepo.updatePulls(p),
      saveVaultContribution: (p) => realRepo.saveVaultContribution(p),
      rotateVault: (p) => realRepo.rotateVault(p),
      getHealth: () => realRepo.getHealth(),
      close: () => realRepo.close(),
      claimNextOutboxJob: (w, j) => realRepo.claimNextOutboxJob(w, j),
      completeOutboxJob: (j) => realRepo.completeOutboxJob(j),
      retryOrFailOutboxJob: (j, e) => realRepo.retryOrFailOutboxJob(j, e),
      recordWalrusProofAnchored: async (params) => {
        if (failProofPersistOnce) {
          failProofPersistOnce = false;
          throw new Error("Simulated transient Neon failure after Walrus upload");
        }
        return realRepo.recordWalrusProofAnchored(params);
      },
      getCardDetail: (id) => realRepo.getCardDetail(id),
    };

    const store = new SealPackStore({ arc, morse, slabNft: disabledSlabNft, networkConfig: testNetCfg, repo: flakyRepo, disableOutboxTimer: true });
    extraStores.push(store);
    await store.ensureInitialized();
    const wallet = makeTestWallet(5);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    assert.equal(walrusUploads, 1);
    const pool = realRepo.getRawPool();
    const jobRes = await pool.query(
      `SELECT job_id, status, last_error FROM sealpack_outbox_jobs WHERE payload->'cardInstanceIds' ? $1`,
      [rip.pull.pullId],
    );
    assert.equal(jobRes.rows[0].status, "PENDING");
    assert.ok(jobRes.rows[0].last_error.includes("Simulated transient Neon failure"));

    const worker = new OutboxWorker(realRepo, arc, morse, {
      buildBuybackPayload: () => {
        throw new Error("Unused");
      },
    });
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [jobRes.rows[0].job_id]);
    await worker.processNextJob(jobRes.rows[0].job_id);

    const jobDone = await pool.query(`SELECT status FROM sealpack_outbox_jobs WHERE job_id = $1`, [jobRes.rows[0].job_id]);
    assert.equal(jobDone.rows[0].status, "COMPLETED");

    const detail = await store.getCardDetail(rip.pull.pullId);
    const revProofs = detail.proofs.filter((p) => p.proofKind === "REVEAL_RECEIPT");
    assert.equal(revProofs.length, 1);
    assert.equal(revProofs[0].proofStatus, "ANCHORED");
    assert.ok(revProofs[0].walrusBlobId);
    assert.ok(revProofs[0].receiptContentSha256);
    assert.ok(revProofs[0].walrusBlobSha256);
    await store.close();
  });

  it("T6 & T7. Enforces distinct verify counting, concurrent claim lock, and Score v1 / Binder updates on buyback", async () => {
    const arc = makeControllableArc();
    const morse = makeMockMorse();
    const store = new SealPackStore({
      arc,
      morse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: new PostgresRepository(CONFIG.databaseUrl, testNetCfg),
      disableOutboxTimer: true,
    });
    extraStores.push(store);

    await store.ensureInitialized();
    const wallet = makeTestWallet(6);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 3 });
    await store.flushPendingAnchors();
    assert.equal(rip.pulls.length, 3);

    const v1 = await store.verifyPull(rip.pulls[0].pullId, wallet);
    const v2 = await store.verifyPull(rip.pulls[0].pullId, wallet);
    const v3 = await store.verifyPull(rip.pulls[0].pullId, wallet);
    assert.equal(v1.verified, true);
    assert.equal(v1.progressionUpdated, true);
    assert.equal(v2.progressionUpdated, false);
    assert.equal(v3.progressionUpdated, false);

    const progAfterDupes = await store.getProgression(wallet);
    const mVerify3 = progAfterDupes.missions.find((m) => m.missionId === "milestone_verify_3_cards");
    assert.equal(mVerify3.progressValue, 1);
    assert.equal(mVerify3.claimable, false);

    await store.verifyPull(rip.pulls[1].pullId, wallet);
    await store.verifyPull(rip.pulls[2].pullId, wallet);

    const progReady = await store.getProgression(wallet);
    const mReady = progReady.missions.find((m) => m.missionId === "milestone_verify_3_cards");
    assert.equal(mReady.progressValue, 3);
    assert.equal(mReady.claimable, true);
    const xpBeforeClaim = progReady.xp.totalXp;

    const claims = await Promise.allSettled([
      store.claimMission(wallet, "milestone_verify_3_cards"),
      store.claimMission(wallet, "milestone_verify_3_cards"),
    ]);
    assert.equal(claims.filter((c) => c.status === "fulfilled").length, 1);
    assert.equal(claims.filter((c) => c.status === "rejected").length, 1);

    const progAfterClaim = await store.getProgression(wallet);
    assert.equal(progAfterClaim.xp.totalXp, xpBeforeClaim + mReady.xpReward);
    const unlockedAuditor = progAfterClaim.cosmetics.find((c) => c.cosmeticId === "badge_proof_auditor");
    assert.equal(unlockedAuditor.unlocked, true);

    const scoreBefore = progAfterClaim.score.totalScore;
    assert.equal(progAfterClaim.score.ownedTotalCount, 3);

    const soldPull = rip.pulls[0];
    await store.buybackPull({ pullId: soldPull.pullId, playerWallet: wallet });

    const progAfterBuyback = await store.getProgression(wallet);
    assert.equal(progAfterBuyback.score.ownedTotalCount, 2);
    assert.ok(progAfterBuyback.score.totalScore < scoreBefore);

    const soldDetail = await store.getCardDetail(soldPull.pullId);
    assert.equal(soldDetail.ownershipState, "BOUGHT_BACK");
    assert.equal(soldDetail.scoreContributionV1.eligible, false);
    assert.equal(soldDetail.scoreContributionV1.basePoints, 0);
    assert.deepEqual(
      soldDetail.ownershipTimeline.map((e) => e.eventType),
      ["REVEALED", "BUYBACK_INITIATED", "BUYBACK_CONFIRMED"],
    );

    const binder = await store.getBinder(wallet);
    assert.equal(binder.score.totalScore, progAfterBuyback.score.totalScore);
    await store.close();
  });
});
