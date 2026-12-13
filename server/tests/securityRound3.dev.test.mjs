import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { keccak256, stringToBytes } from "viem";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY = "0x1111111111111111111111111111111111111111";
const randHex = (n = 32) => `0x${randomBytes(n).toString("hex")}`;
const wallet = (tag) => `0xbeef${tag.toString(16).padStart(4, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();

function makeMorse() {
  const anchor = (collection, entryName, payload) => ({
    mode: "local_staged", publicationSlug: "r3", collection, entryName, entryId: null, revisionId: 0,
    contentSha256: sha256Hex(JSON.stringify(payload ?? {})), sealedAt: new Date().toISOString(),
  });
  return {
    async getStatus() { return { mode: "local_staged", network: "testnet", morseWriteEnabled: false }; },
    async ensureInitialized() { return { mode: "local_staged", network: "testnet", morseWriteEnabled: false }; },
    async sealEntry(c, e, p) { return anchor(c, e, p); },
    async publishPublicEntry(c, e, p) { return anchor(c, e, p); },
    async updateEntry(c, id, p) { return anchor(c, `e-${id}`, p); },
    async verifyWalrusBlob(_b, sha) { return { verified: true, source: "mock", bytesLength: 1, actualSha256: sha, expectedSha256: sha, sha256Match: true, encrypted: false, payload: null }; },
    async verifyEntryLive(_c, _id, sha) { return { verified: true, source: "mock", bytesLength: 1, actualSha256: sha, expectedSha256: sha, sha256Match: true, encrypted: false, payload: {} }; },
  };
}

function makeArc(orderStates, log) {
  let n = 0;
  return {
    getTreasuryAddress: () => TREASURY,
    getVaultRouterAddress: () => null, // direct-treasury mode -> exercises deterministic refund path (M2)
    async getPendingNonce() { return 500 + n; },
    async getConfirmedNonce() { return 499; },
    async getTreasuryInfo() {
      return { chainId: CONFIG.arcChainId, chainName: "Arc Testnet", usdcAddress: CONFIG.arcUsdcAddress, explorerUrl: CONFIG.arcExplorerUrl,
        treasuryAddress: TREASURY, treasuryBalanceUsdc: 50, sponsoredDemoAvailable: false };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      const orderId = keccak256(stringToBytes(`r3:${txHash}`));
      orderStates.set(orderId, 1);
      return { payer: expectedPayer, recipient: TREASURY, amountUsdc: minAmountUsdc, txHash, blockNumber: 700000 + n++,
        blockHash: randHex(), explorerUrl: "", sponsored: false, orderId };
    },
    async getEscrowedOrderStatus(orderId) { return { status: orderStates.get(orderId) ?? 0, payer: TREASURY, netAmountUsdc: 0, feeAmountUsdc: 0 }; },
    async settleEscrowedOrder(orderId) { orderStates.set(orderId, 2); log.settled.push(orderId); return { txHash: randHex(), explorerUrl: "", blockNumber: 1 }; },
    async relayerRefundOrder(orderId) { orderStates.set(orderId, 3); log.relayerRefunds.push(orderId); return { txHash: randHex(), explorerUrl: "", blockNumber: 1 }; },
    async executeSponsoredDemoPayment() { throw new Error("unused"); },
    async executeBuybackPayout() { log.blindPayouts += 1; throw new Error("blind payout must not be used"); },
    async prepareSignedBuybackTransfer(p) {
      log.signed += 1;
      const txHash = randHex();
      return { rawSignedTx: "0xdeadbeef", txHash, txFingerprint: `fp_${txHash.slice(2, 12)}`, nonce: p.nonce, fromAddress: TREASURY,
        toAddress: p.toAddress, valueAtomic: String(Math.round(p.amountUsdc * 1e6)), explorerUrl: `x/${txHash}` };
    },
    async broadcastRawSignedTransaction() { log.broadcasts += 1; return { txHash: randHex() }; },
    async waitForTransactionConfirmation(txHash) { return { outcome: "CONFIRMED", txHash, blockNumber: 42, reason: "ok" }; },
    async reconcilePayoutTransaction(p) { return { outcome: "CONFIRMED", txHash: p.txHash, blockNumber: 42, reason: "ok" }; },
  };
}

describe("Security Round-3 live Postgres suite", () => {
  let dbPool;
  let rootRepo;
  const stores = [];
  const baseCfg = getNetworkConfig("testnet");
  const netCfg = { ...baseCfg, arc: { ...baseCfg.arc, slabContractAddress: "", vaultRouterContractAddress: "" }, storage: { ...baseCfg.storage, databaseUrl: CONFIG.databaseUrl } };
  const slab = { getContractInfo: () => ({ enabled: false, contractAddress: null, vaultCustodian: null, chainId: CONFIG.arcChainId }) };
  const orderStates = new Map();
  const log = { settled: [], relayerRefunds: [], blindPayouts: 0, signed: 0, broadcasts: 0 };

  const makeStore = () => {
    const s = new SealPackStore({ arc: makeArc(orderStates, log), morse: makeMorse(), slabNft: slab, networkConfig: netCfg,
      repo: new PostgresRepository(CONFIG.databaseUrl, netCfg), disableOutboxTimer: true });
    stores.push(s);
    return s;
  };

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production");
    dbPool = new Pool({ connectionString: CONFIG.databaseUrl.trim(), ssl: { rejectUnauthorized: false } });
    await runSchemaAndSeedMigrations(dbPool);
    rootRepo = new PostgresRepository(CONFIG.databaseUrl, netCfg);
    await rootRepo.init();
  });

  after(async () => {
    for (const s of stores) await s.close().catch(() => {});
    await rootRepo?.close().catch(() => {});
    await dbPool?.end().catch(() => {});
  });

  it("R3-1 (H1): settle happens before fulfillment; refunded order freezes card in DB, cancels open trades, and trigger keeps FROZEN terminal", async () => {
    const store = makeStore();
    const wA = wallet(31);
    const wB = wallet(32);
    const ripA = await store.ripPack({ machineId: "spark", playerWallet: wA, txHash: randHex() });
    const ripB = await store.ripPack({ machineId: "spark", playerWallet: wB, txHash: randHex() });
    const orderA = ripA.pull.arcPayment.orderId;
    assert.ok(orderA);
    assert.ok(log.settled.includes(orderA), "escrow must be settled before rip returns");
    assert.equal(orderStates.get(orderA), 2);

    const ci = await dbPool.query(`SELECT vault_order_id, ownership_state, funding_source FROM sealpack_card_instances WHERE card_instance_id = $1`, [ripA.pull.pullId]);
    assert.equal(ci.rows[0].vault_order_id?.toLowerCase(), orderA.toLowerCase());

    const trade = await store.createTradeOffer({ proposerWallet: wA, counterpartyWallet: wB, offeredCardIds: [ripA.pull.pullId], requestedCardIds: [ripB.pull.pullId] });
    assert.equal(trade.status, "OPEN");

    const frozen = await rootRepo.freezeCardsForRefundedOrder({ orderId: orderA, reason: "live test" });
    assert.deepEqual(frozen.frozenCardInstanceIds, [ripA.pull.pullId]);

    const after1 = await dbPool.query(`SELECT ownership_state FROM sealpack_card_instances WHERE card_instance_id = $1`, [ripA.pull.pullId]);
    assert.equal(after1.rows[0].ownership_state, "FROZEN");
    const tr = await dbPool.query(`SELECT status FROM sealpack_trades WHERE trade_id = $1`, [trade.tradeId]);
    assert.equal(tr.rows[0].status, "CANCELLED");
    const ev = await dbPool.query(`SELECT count(*)::int n FROM sealpack_ownership_events WHERE card_instance_id = $1 AND event_type = 'ESCROW_REFUNDED_FREEZE'`, [ripA.pull.pullId]);
    assert.equal(ev.rows[0].n, 1);
    const legacy = await dbPool.query(`SELECT status FROM sealpack_pulls WHERE pull_id = $1`, [ripA.pull.pullId]);
    assert.notEqual(legacy.rows[0].status, "FROZEN", "legacy sealpack_pulls must not receive FROZEN");

    await assert.rejects(
      dbPool.query(`UPDATE sealpack_card_instances SET ownership_state = 'OWNED' WHERE card_instance_id = $1`, [ripA.pull.pullId]),
      /Terminal ownership_state FROZEN/,
    );

    const store2 = makeStore();
    await assert.rejects(store2.buybackBatch({ pullIds: [ripA.pull.pullId], playerWallet: wA }), /frozen|not available|FROZEN|cannot/i);
  });

  it("R3-2 (M3 + M2): creator cancels OPEN real-USDC battle; refund runs through deterministic payout exactly once", async () => {
    const store = makeStore();
    const wC = wallet(41);
    const battle = await store.createBattle({ machineId: "spark", mode: "1V1", packsPerPlayer: 1, playerWallet: wC, txHash: randHex(), fillWithBot: false });
    assert.equal(battle.status, "OPEN");
    await assert.rejects(
      store.createBattle({ machineId: "spark", mode: "1V1", packsPerPlayer: 2, playerWallet: wC, txHash: randHex(), fillWithBot: false }),
      /1 or 3/,
    );

    const signedBefore = log.signed;
    const cancelled = await store.cancelBattle({ battleId: battle.battleId, actorWallet: wC });
    assert.equal(cancelled.status, "CANCELLED");

    const jobs = await dbPool.query(`SELECT status FROM sealpack_outbox_jobs WHERE idempotency_key = $1`, [`refund_battle:${battle.battleId}:s0`]);
    assert.equal(jobs.rows[0]?.status, "COMPLETED");
    const payouts = await dbPool.query(`SELECT status, recipient_wallet, total_amount_usdc::float8 amt FROM sealpack_payouts WHERE idempotency_key LIKE $1`, [`%${battle.battleId}%`]);
    assert.equal(payouts.rows.length, 1);
    assert.equal(payouts.rows[0].status, "CONFIRMED");
    assert.equal(payouts.rows[0].recipient_wallet, wC);
    assert.equal(log.signed - signedBefore, 1);
    assert.equal(log.blindPayouts, 0);

    // Second cancel must not create another refund
    await assert.rejects(store.cancelBattle({ battleId: battle.battleId, actorWallet: wC }), /cannot be cancelled/);
    const payouts2 = await dbPool.query(`SELECT count(*)::int n FROM sealpack_payouts WHERE idempotency_key LIKE $1`, [`%${battle.battleId}%`]);
    assert.equal(payouts2.rows[0].n, 1);
  });

  it("R3-3 (M3): non-creator cannot cancel a fresh battle", async () => {
    const store = makeStore();
    const wD = wallet(51);
    const battle = await store.createBattle({ machineId: "spark", mode: "1V1", packsPerPlayer: 1, playerWallet: wD, txHash: randHex(), fillWithBot: false });
    await assert.rejects(store.cancelBattle({ battleId: battle.battleId, actorWallet: wallet(52) }), /Only the battle creator/);
    const fresh = await dbPool.query(`SELECT status FROM sealpack_battles WHERE battle_id = $1`, [battle.battleId]);
    assert.equal(fresh.rows[0].status, "OPEN");
  });
});
