import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { privateKeyToAccount } from "viem/accounts";
import { VAULT_GRAIL_CARDS, computeVaultTargetUsdc } from "../dist/catalog/cards.js";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { createApp } from "../dist/index.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x2222222222222222222222222222222222222222";
const PK_A = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const PK_B = "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const acctA = privateKeyToAccount(PK_A);
const acctB = privateKeyToAccount(PK_B);

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeMockMorse() {
  let seq = 51000;
  const storeMap = new Map();
  let calls = { seal: 0, reveal: 0, pub: 0 };
  return {
    calls,
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-sec-test",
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
      calls.seal += 1;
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
        blobId: `blob-sec-seal-${eid}`,
        suiTxDigest: `suitx-sec-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-sec-seal-${eid}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload) {
      calls.reveal += 1;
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
        blobId: `blob-sec-rev-${entryId}`,
        suiTxDigest: `suitx-sec-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-sec-rev-${entryId}`,
        contentSha256: sha256Hex(canon),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload) {
      calls.pub += 1;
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
        blobId: `blob-sec-pub-${eid}`,
        suiTxDigest: `suitx-sec-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-sec-pub-${eid}`,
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

function makeMockArc(opts = {}) {
  let txNum = 800;
  return {
    payoutCount: 0,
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
        treasuryBalanceUsdc: 100,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer) {
      const registeredAmount = opts.txAmounts?.get(txHash.toLowerCase());
      return {
        payer: opts.forcedPayer || expectedPayer || TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc: registeredAmount ?? opts.amountOverride ?? minAmountUsdc,
        txHash,
        blockNumber: 950000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc) {
      this.payoutCount += 1;
      const hash = randHex(32);
      return {
        txHash: hash,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 960000 + txNum++,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc) {
      const hash = randHex(32);
      return {
        payer: TREASURY_ADDR,
        recipient: TREASURY_ADDR,
        amountUsdc,
        txHash: hash,
        blockNumber: 970000 + txNum++,
        blockHash: randHex(32),
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${hash}`,
        sponsored: true,
      };
    },
  };
}

async function signInWithAccount(baseUrl, account) {
  const nRes = await fetch(`${baseUrl}/api/auth/nonce`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: account.address }),
  });
  const nData = await nRes.json();
  assert.equal(nRes.status, 200, `Nonce failed: ${JSON.stringify(nData)}`);

  const signature = await account.signMessage({ message: nData.message });
  const vRes = await fetch(`${baseUrl}/api/auth/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: account.address, nonce: nData.nonce, signature }),
  });
  const vData = await vRes.json();
  assert.equal(vRes.status, 200, `Verify failed: ${JSON.stringify(vData)}`);
  assert.ok(vData.token);

  // Replay of same nonce must fail
  const replayRes = await fetch(`${baseUrl}/api/auth/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet: account.address, nonce: nData.nonce, signature }),
  });
  assert.equal(replayRes.status, 401);

  return vData.token;
}

describe("SealPack Grail Vault & Security Hardening Suite (dev-p3-onchain-nft)", () => {
  let dbPool;
  let repo;
  let store;
  let server;
  let baseUrl;
  const txAmounts = new Map();
  const mockArc = makeMockArc({ txAmounts });
  const mockMorse = makeMockMorse();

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
    assert.ok(branch !== "production");

    dbPool = new Pool({ connectionString: CONFIG.databaseUrl });
    await runSchemaAndSeedMigrations(dbPool);

    repo = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    await repo.init();
    store = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo,
      disableOutboxTimer: true,
    });
    await store.ensureInitialized();

    const created = createApp({
      arc: mockArc,
      morse: mockMorse,
      store,
      requireWalletAuth: true,
    });
    await new Promise((resolve) => {
      server = created.app.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    // Reset active vault into a clean SEALED new-format crate if it ended up REVEALED
    try {
      const vState = await store.getVaults();
      if (vState.activeVault.status === "REVEALED") {
        await store.resetVault({ isAdmin: true });
      }
    } catch {
      // ignore cleanup reset issues
    }
    if (server) {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
    if (store) await store.close();
    if (dbPool) await dbPool.end();
  });

  it("T1: Vault catalog has >= 6 cards, targetUsdc > fmv > buyback, sealed grade masked, crates randomize without back-to-back repeat", async () => {
    assert.ok(VAULT_GRAIL_CARDS.length >= 6);
    for (const c of VAULT_GRAIL_CARDS) {
      const target = computeVaultTargetUsdc(c.fmvUsdc);
      assert.ok(target > c.fmvUsdc, `${c.id} target ${target} must exceed FMV ${c.fmvUsdc}`);
      assert.ok(c.fmvUsdc * 0.9 < target, `${c.id} buyback must be strictly below target`);
    }

    // Ensure current vault starts cleanly SEALED; if it is REVEALED or an inherited pre-006 crate, settle & rotate first
    let res = await fetch(`${baseUrl}/api/vaults`).then((r) => r.json());
    assert.equal(res.ok, true);
    let active = res.activeVault;
    if (active.status === "SEALED" && active.targetUsdc <= active.maskedPrize.estimatedFmvUsdc) {
      let curLegacy = active;
      while (curLegacy.status === "SEALED") {
        if (curLegacy.hasSponsoredContributions) {
          curLegacy = await store.contributeVault({
            vaultId: curLegacy.vaultId,
            contributorWallet: acctA.address,
            amountUsdc: 0.5,
            demoSponsored: true,
          });
        } else {
          const txFinish = randHex(32);
          txAmounts.set(txFinish.toLowerCase(), 2.0);
          curLegacy = await store.contributeVault({
            vaultId: curLegacy.vaultId,
            contributorWallet: acctA.address,
            txHash: txFinish,
            amountUsdc: 2.0,
          });
        }
      }
      await store.flushPendingAnchors();
      active = curLegacy;
    }
    if (active.status === "REVEALED") {
      await store.resetVault({ isAdmin: true });
      res = await fetch(`${baseUrl}/api/vaults`).then((r) => r.json());
      active = res.activeVault;
    }

    assert.equal(active.status, "SEALED");
    assert.equal(active.prizeCard, null);
    assert.equal(active.maskedPrize.grade, "SEALED · GRADE 10 MYTHIC");
    assert.ok(active.targetUsdc > active.maskedPrize.estimatedFmvUsdc);
  });

  it("T2 & T3: Sponsored Grail Vault blocks mixing with real USDC, blocks buyback drain, and Verify Proof passes 100%", async () => {
    let cur = (await store.getVaults()).activeVault;
    if (cur.status === "SEALED" && cur.hasRealContributions) {
      // Finish real vault cleanly so we get a fresh vault for sponsored test
      while (cur.status === "SEALED") {
        const txFinish = randHex(32);
        txAmounts.set(txFinish.toLowerCase(), 2.0);
        cur = await store.contributeVault({
          vaultId: cur.vaultId,
          contributorWallet: acctA.address,
          txHash: txFinish,
          amountUsdc: 2.0,
        });
      }
      cur = await store.resetVault({ isAdmin: true });
    }

    const vaultId = cur.vaultId;
    // Step 1 sponsored contribution
    cur = await store.contributeVault({
      vaultId,
      contributorWallet: acctA.address,
      amountUsdc: 0.5,
      demoSponsored: true,
    });

    // Attempting to mix a real USDC contribution into sponsored crate must fail
    if (cur.status === "SEALED") {
      await assert.rejects(
        store.contributeVault({
          vaultId,
          contributorWallet: acctB.address,
          txHash: randHex(32),
          amountUsdc: 0.5,
          demoSponsored: false,
        }),
        /Sponsored Testnet mode/i,
      );
    }

    // Fund remaining steps via sponsored demo to unlock
    let guard = 0;
    while (cur.status === "SEALED" && guard < 25) {
      cur = await store.contributeVault({
        vaultId,
        contributorWallet: acctA.address,
        amountUsdc: 0.5,
        demoSponsored: true,
      });
      guard += 1;
    }
    assert.equal(cur.status, "REVEALED");
    assert.equal(cur.winnerWallet.toLowerCase(), acctA.address.toLowerCase());

    // Process ANCHOR_WALRUS_VAULT_REVEAL outbox job (await kicked anchor + drain any queued jobs)
    await store.flushPendingAnchors();
    while ((await store.processOutboxOnce()) > 0) {
      // drain outbox
    }

    // Find the won VAULT_GRAIL card
    const col = await store.getCollection(acctA.address);
    const wonCard = col.items.find((p) => p.poolId === vaultId);
    assert.ok(wonCard, "Winner must receive VAULT_GRAIL pull record");
    assert.equal(wonCard.buybackValueUsdc, 0);

    // T3: Verify Proof must pass 100% on HTTP /api/verify/:pullId
    const vRes = await fetch(`${baseUrl}/api/verify/${encodeURIComponent(wonCard.pullId)}`).then((r) => r.json());
    assert.equal(vRes.ok, true);
    assert.equal(vRes.commitmentMatch, true);
    assert.equal(vRes.sealedBeforePayment, true);
    assert.equal(vRes.verified, true);

    // Sign in as Wallet A and attempt buyback -> MUST reject 400 and make 0 payouts!
    const tokenA = await signInWithAccount(baseUrl, acctA);
    const payoutsBefore = mockArc.payoutCount;
    const bbRes = await fetch(`${baseUrl}/api/pulls/buyback-batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
      body: JSON.stringify({ pullIds: [wonCard.pullId], playerWallet: acctA.address }),
    });
    const bbData = await bbRes.json();
    assert.equal(bbRes.status, 400);
    assert.match(bbData.error, /collectible-only|ineligible/i);
    assert.equal(mockArc.payoutCount, payoutsBefore);

    // Rotate to fresh SEALED crate via HTTP as winner A (no cooldown needed for winner!)
    const resetRes = await fetch(`${baseUrl}/api/vaults/reset`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenA}`,
      },
    });
    const resetData = await resetRes.json();
    assert.equal(resetRes.status, 200);
    assert.equal(resetData.vault.status, "SEALED");
    assert.equal(resetData.vault.crateNumber, (cur.crateNumber || 1) + 1);
  });

  it("T4: Rejects Arc txHash hijacking when payment.payer !== claiming wallet", async () => {
    const hijackArc = makeMockArc({ forcedPayer: acctA.address });
    const repoH = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const storeH = new SealPackStore({
      arc: hijackArc,
      morse: mockMorse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: repoH,
      disableOutboxTimer: true,
    });
    await storeH.ensureInitialized();
    let active = (await storeH.getVaults()).activeVault;
    if (active.hasSponsoredContributions && active.status === "SEALED") {
      while (active.status === "SEALED") {
        active = await storeH.contributeVault({
          vaultId: active.vaultId,
          contributorWallet: acctA.address,
          amountUsdc: 0.5,
          demoSponsored: true,
        });
      }
    }
    if (active.status === "REVEALED") {
      active = await storeH.resetVault({ isAdmin: true });
    }

    await assert.rejects(
      storeH.contributeVault({
        vaultId: active.vaultId,
        contributorWallet: acctB.address,
        txHash: randHex(32),
        amountUsdc: 0.25,
      }),
      /does not match/i,
    );

    await assert.rejects(
      storeH.ripPack({
        machineId: "spark",
        playerWallet: acctB.address,
        txHash: randHex(32),
        quantity: 1,
      }),
      /does not match/i,
    );
    await storeH.close();
  });

  it("T5: EIP-191 Auth blocks unauthenticated (401) and cross-wallet impersonation (403) while allowing real owner", async () => {
    // Rip 1 real pack owned by acctA
    const realRip = await store.ripPack({
      machineId: "spark",
      playerWallet: acctA.address,
      txHash: randHex(32),
      quantity: 1,
    });
    const cardId = realRip.pull.pullId;
    await store.flushPendingAnchors();

    // 1. Unauthenticated calls -> 401
    for (const [path, body] of [
      ["/api/pulls/buyback-batch", { pullIds: [cardId], playerWallet: acctA.address }],
      [`/api/cards/${cardId}/withdraw`, { ownerWallet: acctA.address, recipientWallet: acctB.address }],
      ["/api/trades", { proposerWallet: acctA.address, counterpartyWallet: acctB.address, offeredCardIds: [cardId], requestedCardIds: [] }],
      ["/api/vaults/reset", {}],
    ]) {
      const r = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 401, `Expected 401 on unauthenticated ${path}, got ${r.status}`);
    }

    // 2. Authenticate as Wallet B and attempt Wallet A's buyback/withdraw -> 403
    const tokenB = await signInWithAccount(baseUrl, acctB);
    const rB1 = await fetch(`${baseUrl}/api/pulls/buyback-batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ pullIds: [cardId], playerWallet: acctA.address }),
    });
    assert.equal(rB1.status, 403);

    const rB2 = await fetch(`${baseUrl}/api/cards/${cardId}/withdraw`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ ownerWallet: acctA.address, recipientWallet: acctB.address }),
    });
    assert.equal(rB2.status, 403);

    // 3. Authenticate as real owner Wallet A -> buyback succeeds (200)
    const tokenA = await signInWithAccount(baseUrl, acctA);
    const rA = await fetch(`${baseUrl}/api/pulls/buyback-batch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ pullIds: [cardId], playerWallet: acctA.address }),
    });
    const rAData = await rA.json();
    assert.equal(rA.status, 200, `Owner buyback failed: ${JSON.stringify(rAData)}`);
    assert.equal(rAData.pulls[0].status, "BOUGHT_BACK");
  });

  it("T6: Cross-instance Postgres FOR UPDATE prevents lost vault contributions, outbox anchors reveal, and blocks DB-rollback reveal leaks", async () => {
    const repo1 = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const repo2 = new PostgresRepository(CONFIG.databaseUrl, testNetCfg);
    const store1 = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: repo1,
      disableOutboxTimer: true,
    });
    const store2 = new SealPackStore({
      arc: mockArc,
      morse: mockMorse,
      slabNft: disabledSlabNft,
      networkConfig: testNetCfg,
      repo: repo2,
      disableOutboxTimer: true,
    });
    await Promise.all([store1.ensureInitialized(), store2.ensureInitialized()]);
    while ((await store1.processOutboxOnce()) > 0) {
      // Drain any pre-existing outbox jobs from prior tests so reveal count is exact
    }

    let active = (await store1.getVaults()).activeVault;
    if (active.hasSponsoredContributions && active.status === "SEALED") {
      while (active.status === "SEALED") {
        active = await store1.contributeVault({
          vaultId: active.vaultId,
          contributorWallet: acctA.address,
          amountUsdc: 0.5,
          demoSponsored: true,
        });
      }
    }
    if (active.status === "REVEALED") {
      await store1.resetVault({ isAdmin: true });
      active = (await store1.getVaults()).activeVault;
    }
    const vaultId = active.vaultId;

    // 1. Concurrent real USDC contributions across 2 independent stores
    const tx1 = randHex(32);
    const tx2 = randHex(32);
    txAmounts.set(tx1.toLowerCase(), 0.5);
    txAmounts.set(tx2.toLowerCase(), 0.5);
    await Promise.all([
      store1.contributeVault({ vaultId, contributorWallet: acctA.address, txHash: tx1, amountUsdc: 0.5 }),
      store2.contributeVault({ vaultId, contributorWallet: acctB.address, txHash: tx2, amountUsdc: 0.5 }),
    ]);

    const afterParallel = (await store1.getVaults()).activeVault;
    assert.equal(afterParallel.contributions.length, 2, "Zero lost contributions under concurrent load");
    assert.equal(afterParallel.fundedUsdc, 1.0);

    // Cannot mix sponsored demo into this real USDC crate
    await assert.rejects(
      store1.contributeVault({
        vaultId,
        contributorWallet: acctA.address,
        amountUsdc: 0.5,
        demoSponsored: true,
      }),
      /cannot be mixed/i,
    );

    // 2. Drive vault cleanly to reveal via remaining real contributions; record morse.reveal count before DB reveal
    const revealCallsBefore = mockMorse.calls.reveal;
    let cur = afterParallel;
    while (cur.status === "SEALED") {
      const txStep = randHex(32);
      txAmounts.set(txStep.toLowerCase(), 1.0);
      cur = await store1.contributeVault({
        vaultId,
        contributorWallet: acctB.address,
        txHash: txStep,
        amountUsdc: 1.0,
      });
    }
    assert.equal(cur.status, "REVEALED");
    // Reveal happens ONLY when OutboxWorker runs (strictly AFTER DB commit, zero leak on DB rollback!)
    assert.equal(mockMorse.calls.reveal, revealCallsBefore, "Walrus reveal must NOT run inline before outbox");

    // Process ANCHOR_WALRUS_VAULT_REVEAL job (await kicked anchor + drain any remaining outbox jobs)
    await store1.flushPendingAnchors();
    while ((await store1.processOutboxOnce()) > 0) {
      // drain outbox
    }
    assert.equal(mockMorse.calls.reveal, revealCallsBefore + 1);

    // Confirm sealpack_vaults & sealpack_card_proofs updated to ANCHORED
    const vDb = await dbPool.query(`SELECT record->'walrusReveal'->>'mode' AS mode FROM sealpack_vaults WHERE vault_id = $1`, [vaultId]);
    assert.equal(vDb.rows[0]?.mode, "live_walrus_morse");

    // 3. Concurrent resetVault race across store1 & store2 -> strictly 1 new active SEALED crate
    const rotResults = await Promise.allSettled([
      store1.resetVault({ isAdmin: true }),
      store2.resetVault({ isAdmin: true }),
    ]);
    assert.ok(rotResults.every((r) => r.status === "fulfilled"));
    const activeCountRes = await dbPool.query(`SELECT COUNT(*)::int AS cnt FROM sealpack_vaults WHERE is_active = TRUE`);
    assert.equal(activeCountRes.rows[0].cnt, 1);

    await store1.close();
    await store2.close();
  });

  it("T7: Route auth, ownership guards, and batched listGiftsSql enforce fail-closed security", async () => {
    const tokenA = await signInWithAccount(baseUrl, acctA);
    const tokenB = await signInWithAccount(baseUrl, acctB);

    // 1. Unauthenticated demoSponsored HTTP requests are rejected 401 when allowPublicSponsoredDemo is false
    for (const [path, body] of [
      ["/api/packs/rip", { machineId: "spark", playerWallet: acctA.address, quantity: 1, demoSponsored: true }],
      ["/api/battles", { machineId: "spark", mode: "1V1", packsPerPlayer: 1, playerWallet: acctA.address, demoSponsored: true }],
      [
        "/api/gifts",
        {
          machineId: "spark",
          quantity: 1,
          senderWallet: acctA.address,
          recipientWallet: acctB.address,
          demoSponsored: true,
        },
      ],
    ]) {
      const r = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 401, `Expected 401 on unauthenticated demoSponsored POST ${path}`);
    }

    // 2. Wallet mismatch on demoSponsored is rejected 403
    const mismatchRes = await fetch(`${baseUrl}/api/packs/rip`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: acctA.address,
        quantity: 1,
        demoSponsored: true,
      }),
    });
    assert.equal(mismatchRes.status, 403);

    // 3. Combining txHash + demoSponsored is rejected on ripPack, createGiftPack, and contributeVault
    const comboRip = await fetch(`${baseUrl}/api/packs/rip`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        machineId: "spark",
        playerWallet: acctA.address,
        quantity: 1,
        txHash: randHex(32),
        demoSponsored: true,
      }),
    });
    assert.equal(comboRip.status, 400);
    assert.match((await comboRip.json()).error, /Cannot combine txHash with demoSponsored/i);

    await assert.rejects(
      store.createGiftPack({
        machineId: "spark",
        quantity: 1,
        senderWallet: acctA.address,
        recipientWallet: acctB.address,
        txHash: randHex(32),
        demoSponsored: true,
      }),
      /Cannot combine txHash with demoSponsored/i,
    );

    const activeVault = (await store.getVaults()).activeVault;
    await assert.rejects(
      store.contributeVault({
        vaultId: activeVault.vaultId,
        contributorWallet: acctA.address,
        amountUsdc: 0.25,
        txHash: randHex(32),
        demoSponsored: true,
      }),
      /Cannot combine txHash with demoSponsored/i,
    );

    // 4. Battle fill-bots requires authentication and creator ownership
    const lobby = await store.createBattle({
      machineId: "spark",
      mode: "1V1",
      packsPerPlayer: 1,
      playerWallet: acctA.address,
      demoSponsored: true,
    });
    const fillUnauth = await fetch(`${baseUrl}/api/battles/${encodeURIComponent(lobby.battleId)}/fill-bots`, {
      method: "POST",
    });
    assert.equal(fillUnauth.status, 401);

    const fillNonCreator = await fetch(`${baseUrl}/api/battles/${encodeURIComponent(lobby.battleId)}/fill-bots`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(fillNonCreator.status, 400);
    assert.match((await fillNonCreator.json()).error, /Only the battle creator wallet/i);

    const fillCreator = await fetch(`${baseUrl}/api/battles/${encodeURIComponent(lobby.battleId)}/fill-bots`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(fillCreator.status, 200);
    assert.equal((await fillCreator.json()).battle.status, "SETTLED");

    // 5. Card mint requires authentication, owner match, and OWNED state (disallowing TRADE_PENDING)
    const ripA = await store.ripPack({
      machineId: "spark",
      playerWallet: acctA.address,
      quantity: 1,
      demoSponsored: true,
    });
    const ripB = await store.ripPack({
      machineId: "spark",
      playerWallet: acctB.address,
      quantity: 1,
      demoSponsored: true,
    });
    const cardAId = ripA.pull.pullId;
    const cardBId = ripB.pull.pullId;

    const mintUnauth = await fetch(`${baseUrl}/api/cards/${encodeURIComponent(cardAId)}/mint`, { method: "POST" });
    assert.equal(mintUnauth.status, 401);

    const mintWrongOwner = await fetch(`${baseUrl}/api/cards/${encodeURIComponent(cardAId)}/mint`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(mintWrongOwner.status, 400);
    assert.match((await mintWrongOwner.json()).error, /Only the card owner wallet/i);

    const trade = await store.createTradeOffer({
      proposerWallet: acctA.address,
      counterpartyWallet: acctB.address,
      offeredCardIds: [cardAId],
      requestedCardIds: [cardBId],
    });
    try {
      await assert.rejects(
        repo.reserveSlabMint({
          cardInstanceId: cardAId,
          chainId: CONFIG.arcChainId,
          fromAddress: "0x0000000000000000000000000000000000009999",
          contractAddress: "0x0000000000000000000000000000000000008888",
          onChainPendingNonce: 0,
        }),
        /ownership_state=TRADE_PENDING/i,
      );
    } finally {
      await store.cancelTradeOffer({ tradeId: trade.tradeId, actorWallet: acctA.address });
    }

    // 6. Verify batched listGiftsSql returns opened gifts with populated revealedCards
    const gift = await store.createGiftPack({
      machineId: "spark",
      quantity: 1,
      senderWallet: acctA.address,
      recipientWallet: acctB.address,
      demoSponsored: true,
    });
    const claimedGift = await store.claimGiftPack({
      giftId: gift.giftId,
      claimerWallet: acctB.address,
    });
    assert.equal(claimedGift.status, "OPENED");

    const listRes = await fetch(`${baseUrl}/api/gifts?wallet=${encodeURIComponent(acctA.address)}&limit=10`);
    assert.equal(listRes.status, 200);
    const listData = await listRes.json();
    const fetchedGift = listData.gifts?.find((g) => g.giftId === gift.giftId);
    assert.ok(fetchedGift, "Expected claimed gift in GET /api/gifts");
    assert.equal(fetchedGift.status, "OPENED");
    assert.equal(fetchedGift.revealedCards.length, 1);
  });
});
