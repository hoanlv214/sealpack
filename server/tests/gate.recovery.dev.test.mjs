import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { OutboxWorker } from "../dist/services/outboxWorker.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x1111111111111111111111111111111111111111";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeDeadTestWallet(tag) {
  return `0xdead90${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function buildBuybackPayloadFn(ctx) {
  const entryName = ctx.pulls.length === 1 ? `${ctx.pulls[0].pullId}-buyback` : `buyback-batch-${ctx.payoutId}`;
  const receiptPayload = {
    schema: ctx.pulls.length === 1 ? "sealpack.buyback-receipt.v1" : "sealpack.buyback-batch-receipt.v1",
    payoutId: ctx.payoutId,
    txHash: ctx.txHash,
    totalAmountUsdc: ctx.totalAmountUsdc,
    boughtBackAt: ctx.boughtBackAt,
  };
  const sha = sha256Hex(canonicalJson(receiptPayload));
  return {
    anchor: {
      mode: "local_staged",
      publicationSlug: CONFIG.morsePublicationSlug,
      collection: CONFIG.morseCollections.packPulls,
      entryName,
      entryId: null,
      revisionId: 0,
      contentSha256: sha,
      sealedAt: ctx.boughtBackAt,
    },
    collection: CONFIG.morseCollections.packPulls,
    entryName,
    receiptContentSha256: sha,
    receiptPayload,
  };
}

function makeMockMorse(hooks) {
  let seq = 12000;
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "gate-test",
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
        blobId: `blob-gate-seal-${eid}`,
        suiTxDigest: `suitx-gate-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-gate-seal-${eid}`,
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
        blobId: `blob-gate-rev-${entryId}`,
        suiTxDigest: `suitx-gate-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-gate-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload) {
      hooks?.onPublish?.();
      const eid = ++seq;
      const canon = canonicalJson(payload);
      const blobId = hooks?.fixedBlobId || `blob-gate-pub-${eid}-${randomBytes(2).toString("hex")}`;
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId,
        suiTxDigest: `suitx-gate-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/${blobId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, _entryId, expectedSha256) {
      return {
        verified: true,
        source: "direct_storage_nodes",
        bytesLength: 128,
        actualSha256: expectedSha256,
        expectedSha256,
        sha256Match: true,
        encrypted: false,
        payload: {},
      };
    },
  };
}

function makeGateArc() {
  let txNum = 1000;
  const ctrl = {
    broadcastCount: 0,
    reconcileCalls: 0,
    confirmationBehavior: "CONFIRMED",
    reconcileBehavior: "CONFIRMED",
    getTreasuryAddress() {
      return TREASURY_ADDR;
    },
    async getPendingNonce() {
      return 300;
    },
    async getTreasuryInfo() {
      return {
        chainId: CONFIG.arcChainId,
        chainName: "Arc Testnet",
        usdcAddress: CONFIG.arcUsdcAddress,
        explorerUrl: CONFIG.arcExplorerUrl,
        faucetUrl: CONFIG.arcFaucetUrl,
        treasuryAddress: TREASURY_ADDR,
        treasuryBalanceUsdc: 100,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      return {
        payer: expectedPayer || TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: 900000 + txNum++,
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
        blockNumber: 910000 + txNum++,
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
      await new Promise((r) => setTimeout(r, 25));
      return { txHash: `0x${sha256Hex(rawSignedTx)}` };
    },
    async waitForTransactionConfirmation(txHash) {
      if (ctrl.confirmationBehavior === "UNKNOWN") {
        return { outcome: "UNKNOWN", txHash, reason: "Simulated Arc RPC timeout post-broadcast" };
      }
      if (ctrl.confirmationBehavior === "FAILED") {
        return { outcome: "FAILED", txHash, blockNumber: 920000, reason: "Simulated on-chain revert" };
      }
      return { outcome: "CONFIRMED", txHash, blockNumber: 920001 + txNum++, reason: "Confirmed" };
    },
    async reconcilePayoutTransaction(params) {
      ctrl.reconcileCalls += 1;
      await new Promise((r) => setTimeout(r, 30));
      if (ctrl.reconcileBehavior === "UNKNOWN") {
        return { outcome: "UNKNOWN", txHash: params.txHash, reason: "Receipt still unavailable" };
      }
      if (ctrl.reconcileBehavior === "FAILED") {
        return { outcome: "FAILED", txHash: params.txHash, blockNumber: 930001, reason: "Reverted on-chain" };
      }
      return { outcome: "CONFIRMED", txHash: params.txHash, blockNumber: 930002, reason: "Confirmed Transfer log" };
    },
  };
  return ctrl;
}

describe("SealPack Final Production Promotion Gate — Concurrency & Recovery Suite (DEV ONLY)", () => {
  let rootRepo;
  const stores = [];
  const repos = [];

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

  function makeStore(arcOverride, morseOverride) {
    const repo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    repos.push(repo);
    const store = new SealPackStore({
      arc: arcOverride || makeGateArc(),
      morse: morseOverride || makeMockMorse(),
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo,
      disableOutboxTimer: true,
    });
    stores.push(store);
    return { store, repo, pool: repo.getRawPool() };
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL required");
    rootRepo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    await runSchemaAndSeedMigrations(rootRepo.getRawPool());
    await rootRepo.init();
  });

  after(async () => {
    for (const s of stores) await s.close().catch(() => {});
    for (const r of repos) await r.close().catch(() => {});
    await rootRepo?.close().catch(() => {});
  });

  it("G1: concurrent buyback requests on the same card (same-store & cross-instance) allow strictly 1 settlement", async () => {
    const arc1 = makeGateArc();
    const arc2 = makeGateArc();
    const { store: store1, pool } = makeStore(arc1);
    const { store: store2 } = makeStore(arc2);
    await store1.ensureInitialized();
    await store2.ensureInitialized();

    const wallet = makeDeadTestWallet(1);
    const ripSame = await store1.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store1.flushPendingAnchors();

    // Same-store concurrent calls
    const sameRes = await Promise.allSettled([
      store1.buybackBatch({ pullIds: [ripSame.pull.pullId], playerWallet: wallet }),
      store1.buybackBatch({ pullIds: [ripSame.pull.pullId], playerWallet: wallet }),
    ]);
    assert.equal(sameRes.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(sameRes.filter((r) => r.status === "rejected").length, 1);

    // Cross-instance concurrent calls
    const ripCross = await store1.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store1.flushPendingAnchors();

    const crossRes = await Promise.allSettled([
      store1.buybackBatch({ pullIds: [ripCross.pull.pullId], playerWallet: wallet }),
      store2.buybackBatch({ pullIds: [ripCross.pull.pullId], playerWallet: wallet }),
    ]);
    assert.equal(crossRes.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(crossRes.filter((r) => r.status === "rejected").length, 1);
    assert.equal(arc1.broadcastCount + arc2.broadcastCount, 2); // 1 for ripSame + 1 for ripCross

    const itemCount = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_payout_items WHERE card_instance_id = $1`,
      [ripCross.pull.pullId],
    );
    assert.equal(itemCount.rows[0].cnt, 1);
  });

  it("G2: concurrent processing of the same UNKNOWN payout across 2 workers executes reconcile once & blocks post-confirm fail", async () => {
    const sharedArc = makeGateArc();
    sharedArc.confirmationBehavior = "UNKNOWN";
    sharedArc.reconcileBehavior = "CONFIRMED";
    const { store, repo: repo1, pool } = makeStore(sharedArc);
    const repo2 = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    repos.push(repo2);
    await repo2.init();
    await store.ensureInitialized();

    const wallet = makeDeadTestWallet(2);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    await assert.rejects(store.buybackPull({ pullId: rip.pull.pullId, playerWallet: wallet }), /BUYBACK_PENDING/i);

    const pRow = await pool.query(`SELECT payout_id FROM sealpack_payout_items WHERE card_instance_id = $1`, [
      rip.pull.pullId,
    ]);
    const payoutId = pRow.rows[0].payout_id;
    const recJobId = `job_rec_${payoutId}`;
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [recJobId]);

    const w1 = new OutboxWorker(repo1, sharedArc, makeMockMorse(), { buildBuybackPayload: buildBuybackPayloadFn }, "w1");
    const w2 = new OutboxWorker(repo2, sharedArc, makeMockMorse(), { buildBuybackPayload: buildBuybackPayloadFn }, "w2");

    const workerResults = await Promise.all([w1.processNextJob(recJobId), w2.processNextJob(recJobId)]);
    assert.equal(workerResults.filter(Boolean).length, 1);
    assert.equal(sharedArc.reconcileCalls, 1);

    // Also race finalizePayoutConfirmed twice -> only 1 BUYBACK_CONFIRMED event, idempotent payout row
    const summary = await repo1.getPayoutById(payoutId);
    assert.equal(summary.status, "CONFIRMED");
    await Promise.all([
      repo1.finalizePayoutConfirmed({
        payoutId,
        txHash: summary.txHash,
        blockNumber: 930002,
        explorerUrl: summary.explorerUrl,
        boughtBackAt: new Date().toISOString(),
        buildBuybackPayload: buildBuybackPayloadFn,
      }),
      repo2.finalizePayoutConfirmed({
        payoutId,
        txHash: summary.txHash,
        blockNumber: 930002,
        explorerUrl: summary.explorerUrl,
        boughtBackAt: new Date().toISOString(),
        buildBuybackPayload: buildBuybackPayloadFn,
      }),
    ]);

    const evtCnt = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_ownership_events WHERE card_instance_id = $1 AND event_type = 'BUYBACK_CONFIRMED'`,
      [rip.pull.pullId],
    );
    assert.equal(evtCnt.rows[0].cnt, 1);

    await assert.rejects(
      repo1.finalizePayoutFailed({ payoutId, reason: "Late false failure" }),
      /Cannot fail already CONFIRMED payout/i,
    );
  });

  it("G3: RPC timeout after broadcast keeps txHash + UNKNOWN + BUYBACK_PENDING and reconciles without re-broadcast", async () => {
    const arc = makeGateArc();
    arc.confirmationBehavior = "UNKNOWN";
    const { store, pool } = makeStore(arc);
    await store.ensureInitialized();

    const wallet = makeDeadTestWallet(3);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    await assert.rejects(store.buybackPull({ pullId: rip.pull.pullId, playerWallet: wallet }), /BUYBACK_PENDING/i);
    assert.equal(arc.broadcastCount, 1);

    const payoutRes = await pool.query(
      `SELECT p.payout_id, p.status, p.tx_hash, p.raw_signed_tx FROM sealpack_payouts p JOIN sealpack_payout_items pi ON pi.payout_id = p.payout_id WHERE pi.card_instance_id = $1`,
      [rip.pull.pullId],
    );
    assert.equal(payoutRes.rows[0].status, "UNKNOWN");
    assert.match(payoutRes.rows[0].tx_hash, /^0x[0-9a-f]{64}$/);
    assert.ok(payoutRes.rows[0].raw_signed_tx);

    arc.reconcileBehavior = "CONFIRMED";
    await pool.query(`UPDATE sealpack_outbox_jobs SET next_attempt_at = NOW() WHERE job_id = $1`, [
      `job_rec_${payoutRes.rows[0].payout_id}`,
    ]);
    await store.processOutboxOnce();

    // Must NOT broadcast a second time during reconciliation!
    assert.equal(arc.broadcastCount, 1);
    const detail = await store.getCardDetail(rip.pull.pullId);
    assert.equal(detail.ownershipState, "BOUGHT_BACK");
    assert.equal(detail.currentOwnerWallet, null);
  });

  it("G4: crashed outbox worker stale lease is reclaimed cleanly and late retry cannot un-complete job", async () => {
    let publishCount = 0;
    const morse = makeMockMorse({ onPublish: () => { publishCount += 1; } });
    const repoA = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const repoB = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    repos.push(repoA, repoB);
    await repoA.init();
    await repoB.init();

    // Disable automatic kickOutboxAnchor via manual reveal outbox creation on rip via custom store where claimNextOutboxJob is omitted during rip
    const manualStore = new SealPackStore({
      arc: makeGateArc(),
      morse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: {
        kind: repoA.kind,
        init: () => repoA.init(),
        loadState: () => repoA.loadState(),
        saveFullState: (s) => repoA.saveFullState(s),
        savePool: (p) => repoA.savePool(p),
        saveRipResult: (p) => repoA.saveRipResult(p),
        updatePulls: (p) => repoA.updatePulls(p),
        saveVaultContribution: (p) => repoA.saveVaultContribution(p),
        rotateVault: (p) => repoA.rotateVault(p),
        getHealth: () => repoA.getHealth(),
        close: () => repoA.close(),
        claimNextOutboxJob: async () => null,
      },
      disableOutboxTimer: true,
    });
    stores.push(manualStore);
    await manualStore.ensureInitialized();

    const wallet = makeDeadTestWallet(4);
    const rip = await manualStore.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    const pool = repoA.getRawPool();
    const jobId = `job_walrev_${rip.pull.pullId}`;

    // Worker A claims the job then "crashes" mid-processing
    const claimedA = await repoA.claimNextOutboxJob("crashed-worker-A", jobId);
    assert.ok(claimedA);
    assert.equal(claimedA.status, "PROCESSING");

    // While lease is active (<120s), healthy Worker B cannot steal it
    const activeSteal = await repoB.claimNextOutboxJob("healthy-worker-B", jobId);
    assert.equal(activeSteal, null);

    // Simulate 180s passing after crash -> lease expired -> Worker B reclaims and completes cleanly
    await pool.query(`UPDATE sealpack_outbox_jobs SET locked_at = NOW() - INTERVAL '180 seconds' WHERE job_id = $1`, [
      jobId,
    ]);
    const workerB = new OutboxWorker(repoB, makeGateArc(), morse, { buildBuybackPayload: buildBuybackPayloadFn }, "healthy-worker-B");
    const didWork = await workerB.processNextJob(jobId);
    assert.equal(didWork, true);
    assert.equal(publishCount, 1);

    // Verify COMPLETED and a late crash/error report from Worker A cannot regress status to PENDING
    await repoA.retryOrFailOutboxJob(jobId, "Late crashed worker timeout");
    const jobRow = await pool.query(`SELECT status, last_error, locked_by FROM sealpack_outbox_jobs WHERE job_id = $1`, [
      jobId,
    ]);
    assert.equal(jobRow.rows[0].status, "COMPLETED");
    assert.equal(jobRow.rows[0].last_error, null);

    const card = await repoB.getCardDetail(rip.pull.pullId);
    assert.ok(card.walrusBlobId && card.walrusBlobId.startsWith("blob-gate-pub-"));
  });

  it("G5: duplicate outbox delivery preserves initial blob & tampered SHA-256 fails closed", async () => {
    let publishCount = 0;
    const { store, repo, pool } = makeStore(
      makeGateArc(),
      makeMockMorse({ onPublish: () => { publishCount += 1; } }),
    );
    await store.ensureInitialized();

    const wallet = makeDeadTestWallet(5);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    const beforeDetail = await store.getCardDetail(rip.pull.pullId);
    const origBlobId = beforeDetail.walrusBlobId;
    assert.ok(origBlobId);

    // Duplicate delivery attempting to overwrite walrusBlobId with a second blob must be ignored (no overwrite)
    await repo.recordWalrusProofAnchored({
      cardInstanceIds: [rip.pull.pullId],
      proofKind: "REVEAL_RECEIPT",
      receiptContentSha256: beforeDetail.receiptContentSha256,
      walrusBlobId: "blob-duplicate-should-not-overwrite",
      walrusBlobSha256: beforeDetail.walrusBlobSha256,
      anchor: {
        mode: "live_walrus_morse",
        publicationSlug: CONFIG.morsePublicationSlug,
        collection: CONFIG.morseCollections.packPulls,
        entryName: rip.pull.pullId,
        entryId: 99999,
        revisionId: 0,
        blobId: "blob-duplicate-should-not-overwrite",
        contentSha256: beforeDetail.receiptContentSha256,
        sealedAt: new Date().toISOString(),
      },
    });

    const afterDup = await store.getCardDetail(rip.pull.pullId);
    assert.equal(afterDup.walrusBlobId, origBlobId);

    // Fail-closed SHA-256 check on a tampered outbox job: must NOT call publishPublicEntry!
    const countBeforeTamper = publishCount;
    const tamperedJobId = `job_tamper_${randomBytes(4).toString("hex")}`;
    await pool.query(
      `
      INSERT INTO sealpack_outbox_jobs (job_id, job_type, idempotency_key, status, payload)
      VALUES ($1, 'ANCHOR_WALRUS_REVEAL', $2, 'PENDING', $3::jsonb)
      `,
      [
        tamperedJobId,
        `tamper:${tamperedJobId}`,
        JSON.stringify({
          cardInstanceIds: [rip.pull.pullId],
          collection: CONFIG.morseCollections.packPulls,
          entryName: tamperedJobId,
          receiptContentSha256: "f".repeat(64),
          receiptPayload: { hello: "tampered" },
        }),
      ],
    );

    const wTamper = new OutboxWorker(repo, makeGateArc(), makeMockMorse({ onPublish: () => { publishCount += 1; } }), {
      buildBuybackPayload: buildBuybackPayloadFn,
    });
    try {
      await wTamper.processNextJob(tamperedJobId);
      assert.equal(publishCount, countBeforeTamper);
      const tRow = await pool.query(`SELECT status, last_error FROM sealpack_outbox_jobs WHERE job_id = $1`, [tamperedJobId]);
      assert.equal(tRow.rows[0].status, "PENDING");
      assert.match(tRow.rows[0].last_error, /Fail-closed/i);
    } finally {
      await pool.query(`DELETE FROM sealpack_outbox_jobs WHERE job_id = $1`, [tamperedJobId]);
    }
  });

  it("G6: batch payout partial failure rejects pre-sold mix cleanly & restores all cards on revert", async () => {
    const arc = makeGateArc();
    const { store, repo, pool } = makeStore(arc);
    await store.ensureInitialized();
    const wallet = makeDeadTestWallet(6);

    // Part A: pre-sold middle card c2 rejects batch [c1, c2, c3] without touching c1 or c3
    const comboA = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 3 });
    await store.flushPendingAnchors();
    const [c1, c2, c3] = comboA.pulls.map((p) => p.pullId);

    await store.buybackPull({ pullId: c2, playerWallet: wallet });
    const broadcastsBeforePartial = arc.broadcastCount;

    await assert.rejects(
      store.buybackBatch({ pullIds: [c1, c2, c3], playerWallet: wallet }),
      /already been bought back/i,
    );
    assert.equal(arc.broadcastCount, broadcastsBeforePartial);
    assert.equal((await store.getCardDetail(c1)).ownershipState, "OWNED");
    assert.equal((await store.getCardDetail(c3)).ownershipState, "OWNED");

    // Part B: 3-card batch fails mid-TX during confirmation (atomic rollback), then reverts on-chain (FAILED) -> all 3 restored!
    const comboB = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 3 });
    await store.flushPendingAnchors();
    const bIds = comboB.pulls.map((p) => p.pullId);

    const reserved = await repo.reserveBuybackBatch({
      pullIds: bIds,
      playerWallet: wallet,
      idempotencyKey: `bb:partial:${randomBytes(4).toString("hex")}`,
      chainId: CONFIG.arcChainId,
      fromAddress: TREASURY_ADDR,
      onChainPendingNonce: 400,
    });

    // Simulate TX crash mid-finalizePayoutConfirmed -> must roll back whole TX, leaving zero half-confirmed cards
    await assert.rejects(
      repo.finalizePayoutConfirmed({
        payoutId: reserved.payoutId,
        txHash: randHex(32),
        blockNumber: 940000,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/0x00`,
        boughtBackAt: new Date().toISOString(),
        buildBuybackPayload: () => {
          throw new Error("Simulated mid-TX serialization failure");
        },
      }),
      /Simulated mid-TX serialization failure/i,
    );

    for (const id of bIds) {
      assert.equal((await store.getCardDetail(id)).ownershipState, "BUYBACK_PENDING");
    }

    // Now simulate on-chain revert -> finalizePayoutFailed atomically restores ALL 3 cards to OWNED
    const failed = await repo.finalizePayoutFailed({
      payoutId: reserved.payoutId,
      reason: "Batch ERC-20 transfer reverted on-chain",
    });
    assert.equal(failed.restoredCardInstanceIds.length, 3);
    for (const id of bIds) {
      const det = await store.getCardDetail(id);
      assert.equal(det.ownershipState, "OWNED");
      assert.equal(det.currentOwnerWallet, wallet);
      assert.equal(det.ownershipTimeline[det.ownershipTimeline.length - 1].eventType, "BUYBACK_FAILED");
    }

    const activeItems = await pool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_payout_items WHERE payout_id = $1 AND is_active = TRUE`,
      [reserved.payoutId],
    );
    assert.equal(activeItems.rows[0].cnt, 0);

    // Terminal FAILED payout must never be confirmable afterwards
    await assert.rejects(
      repo.finalizePayoutConfirmed({
        payoutId: reserved.payoutId,
        txHash: randHex(32),
        blockNumber: 940001,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/0x01`,
        boughtBackAt: new Date().toISOString(),
        buildBuybackPayload: buildBuybackPayloadFn,
      }),
      /Cannot confirm already FAILED payout/i,
    );
  });

  it("G7: enforces ownership event immutability & atomic state machine transitions at DB layer", async () => {
    const { store, pool } = makeStore();
    await store.ensureInitialized();
    const wallet = makeDeadTestWallet(7);

    const rip = await store.ripPack({ machineId: "spark", playerWallet: wallet, txHash: randHex(32), quantity: 1 });
    await store.flushPendingAnchors();

    // Immutable ownership events
    const evtRes = await pool.query(
      `SELECT event_id FROM sealpack_ownership_events WHERE card_instance_id = $1 LIMIT 1`,
      [rip.pull.pullId],
    );
    const evtId = evtRes.rows[0].event_id;
    await assert.rejects(
      pool.query(`UPDATE sealpack_ownership_events SET to_state = 'WITHDRAWN' WHERE event_id = $1`, [evtId]),
      /append-only and immutable/i,
    );
    await assert.rejects(
      pool.query(`DELETE FROM sealpack_ownership_events WHERE event_id = $1`, [evtId]),
      /append-only and immutable/i,
    );

    // Direct jump OWNED -> BOUGHT_BACK without active CONFIRMED payout must fail trigger
    await assert.rejects(
      pool.query(`UPDATE sealpack_card_instances SET ownership_state = 'BOUGHT_BACK' WHERE card_instance_id = $1`, [
        rip.pull.pullId,
      ]),
      /Illegal ownership_state transition/i,
    );

    // Legitimate atomic buyback followed by illegal terminal revert BOUGHT_BACK -> OWNED rejection
    await store.buybackPull({ pullId: rip.pull.pullId, playerWallet: wallet });
    await assert.rejects(
      pool.query(`UPDATE sealpack_card_instances SET ownership_state = 'OWNED' WHERE card_instance_id = $1`, [
        rip.pull.pullId,
      ]),
      /Terminal ownership_state BOUGHT_BACK cannot transition/i,
    );
  });
});
