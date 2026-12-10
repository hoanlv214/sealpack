import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { CONFIG, getNetworkConfig } from "../dist/config.js";
import { assertDevBranchSafety, runSchemaAndSeedMigrations } from "../dist/db/migrations/index.js";
import { PostgresRepository } from "../dist/db/repository.js";
import { canonicalJson, sha256Hex } from "../dist/services/poolEngine.js";
import { SealPackStore } from "../dist/services/store.js";

const TREASURY_ADDR = "0x2222222222222222222222222222222222222222";
const MOCK_CONTRACT = "0x54f076c2bb8b634751d5ab6bea09d0e617b81b74";

function randHex(bytes = 32) {
  return `0x${randomBytes(bytes).toString("hex")}`;
}

function makeTestWallet(tag) {
  return `0xdeadc3${tag.toString(16).padStart(2, "0")}${randomBytes(16).toString("hex")}`.toLowerCase();
}

function makeMockMorse() {
  let seq = 29000;
  const storeMap = new Map();
  return {
    async getStatus() {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "dev-p3-test",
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
        blobId: `blob-p3-seal-${eid}`,
        suiTxDigest: `suitx-p3-seal-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p3-seal-${eid}`,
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
        blobId: `blob-p3-rev-${entryId}`,
        suiTxDigest: `suitx-p3-rev-${entryId}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p3-rev-${entryId}`,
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
        blobId: `blob-p3-pub-${eid}-${randomBytes(3).toString("hex")}`,
        suiTxDigest: `suitx-p3-pub-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-p3-pub-${eid}`,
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
  let txNum = 500;
  const counters = { buybackPayoutCalls: 0 };
  return {
    counters,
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
      counters.buybackPayoutCalls += 1;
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

function makeMockSlabNft(startSeq = Math.floor(Date.now() / 1000) * 100) {
  let tokenSeq = startSeq;
  const byCard = new Map();
  const tokens = new Map();
  const usedNonces = [];
  return {
    usedNonces,
    getContractInfo() {
      return {
        enabled: true,
        contractAddress: MOCK_CONTRACT,
        standard: "ERC-721",
        blockchainName: "Arc Testnet",
        chainId: CONFIG.arcChainId,
        vaultCustodian: TREASURY_ADDR,
        contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${MOCK_CONTRACT}`,
      };
    },
    async getPendingNonce() {
      return 100;
    },
    async mintVaultedSlab(params) {
      usedNonces.push({ op: "MINT", nonce: params.nonce, cardInstanceId: params.cardInstanceId });
      if (byCard.has(params.cardInstanceId)) {
        const existingId = byCard.get(params.cardInstanceId);
        const rec = tokens.get(existingId);
        return {
          contractAddress: MOCK_CONTRACT,
          tokenId: existingId,
          txHash: rec.mintTxHash,
          blockNumber: 76065000,
          explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${rec.mintTxHash}`,
          tokenExplorerUrl: `${CONFIG.arcExplorerUrl}/token/${MOCK_CONTRACT}/instance/${existingId}`,
          contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${MOCK_CONTRACT}`,
        };
      }
      const tokenId = String(++tokenSeq);
      const txHash = randHex(32);
      byCard.set(params.cardInstanceId, tokenId);
      tokens.set(tokenId, {
        owner: TREASURY_ADDR,
        burned: false,
        tokenUri: params.tokenUri,
        vaultId: params.vaultId,
        gradingId: params.gradingId,
        walrusSealSha256: params.walrusSha256,
        mintTxHash: txHash,
      });
      return {
        contractAddress: MOCK_CONTRACT,
        tokenId,
        txHash,
        blockNumber: 76065001,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
        tokenExplorerUrl: `${CONFIG.arcExplorerUrl}/token/${MOCK_CONTRACT}/instance/${tokenId}`,
        contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${MOCK_CONTRACT}`,
      };
    },
    async withdrawSlabToWallet(params) {
      usedNonces.push({ op: "WITHDRAW", nonce: params.nonce, tokenId: params.tokenId });
      const t = tokens.get(params.tokenId);
      if (!t || t.burned || t.owner !== TREASURY_ADDR) {
        throw new Error(`Mock withdraw failed for token ${params.tokenId}`);
      }
      t.owner = params.recipientWallet.toLowerCase();
      const txHash = randHex(32);
      return {
        txHash,
        blockNumber: 76065002,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
      };
    },
    async burnVaultedSlab(params) {
      usedNonces.push({ op: "BURN", nonce: params.nonce, tokenId: params.tokenId });
      const t = tokens.get(params.tokenId);
      if (!t || t.burned || t.owner !== TREASURY_ADDR) {
        throw new Error(`Mock burn failed for token ${params.tokenId}`);
      }
      t.burned = true;
      t.owner = null;
      const txHash = randHex(32);
      return {
        txHash,
        blockNumber: 76065003,
        explorerUrl: `${CONFIG.arcExplorerUrl}/tx/${txHash}`,
      };
    },
    async verifyOnChainOwner(params) {
      const t = tokens.get(params.tokenId);
      if (!t) throw new Error(`Mock token ${params.tokenId} not found`);
      return {
        verified: true,
        contractAddress: MOCK_CONTRACT,
        tokenId: params.tokenId,
        onChainOwner: t.owner,
        burned: t.burned,
        tokenUri: t.burned ? null : t.tokenUri,
        vaultId: t.vaultId,
        gradingId: t.gradingId,
        walrusSealSha256: t.walrusSealSha256,
        contractExplorerUrl: `${CONFIG.arcExplorerUrl}/address/${MOCK_CONTRACT}`,
        tokenExplorerUrl: `${CONFIG.arcExplorerUrl}/token/${MOCK_CONTRACT}/instance/${params.tokenId}`,
      };
    },
  };
}

describe("SealPack P3 On-Chain Arc ERC-721 DEV Neon Suite", () => {
  let dbPool;
  let rootRepo;
  let nextMockTokenBase = Math.floor(Date.now() / 100) * 10;
  const stores = [];
  const origContractEnv = process.env.ARC_SLAB_ERC721_CONTRACT;
  const origConfigContract = CONFIG.arcSlabContractAddress;

  function buildNftNetCfg() {
    const baseCfg = getNetworkConfig("testnet");
    return {
      ...baseCfg,
      arc: {
        ...baseCfg.arc,
        slabContractAddress: MOCK_CONTRACT,
      },
      storage: {
        ...baseCfg.storage,
        databaseUrl: CONFIG.databaseUrl,
      },
    };
  }

  function makeStore(slabNft = makeMockSlabNft(nextMockTokenBase)) {
    nextMockTokenBase += 100;
    const arc = makeMockArc();
    const nftNetCfg = buildNftNetCfg();
    const store = new SealPackStore({
      arc,
      morse: makeMockMorse(),
      slabNft,
      networkConfig: nftNetCfg,
      repo: new PostgresRepository(CONFIG.databaseUrl, nftNetCfg),
      disableOutboxTimer: true,
    });
    stores.push(store);
    return { store, slabNft, arc };
  }

  before(async () => {
    const { branch } = assertDevBranchSafety();
    assert.notEqual(branch, "production", "Safety block against production");
    assert.ok(CONFIG.databaseUrl, "DATABASE_URL is required");
    process.env.ARC_SLAB_ERC721_CONTRACT = MOCK_CONTRACT;
    CONFIG.arcSlabContractAddress = MOCK_CONTRACT;

    const cleanUrl = CONFIG.databaseUrl.trim();
    dbPool = new Pool({
      connectionString: cleanUrl,
      ssl: cleanUrl.includes("neon.tech") || cleanUrl.includes("sslmode=require") ? { rejectUnauthorized: false } : undefined,
    });
    await runSchemaAndSeedMigrations(dbPool);
    rootRepo = new PostgresRepository(CONFIG.databaseUrl, buildNftNetCfg());
    await rootRepo.init();
  });

  after(async () => {
    process.env.ARC_SLAB_ERC721_CONTRACT = origContractEnv;
    CONFIG.arcSlabContractAddress = origConfigContract;
    for (const s of stores) {
      await s.close().catch(() => {});
    }
    await rootRepo?.close().catch(() => {});
    await dbPool?.end().catch(() => {});
  });

  it("O1: verifies migration 005 backfill (vault_id, grading_id) and trigger invariants for WITHDRAW_PENDING -> WITHDRAWN", async () => {
    const missingRes = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_card_instances WHERE vault_id IS NULL OR grading_id IS NULL`,
    );
    assert.equal(missingRes.rows[0].cnt, 0);

    const migRes = await dbPool.query(
      `SELECT version FROM sealpack_schema_migrations WHERE version = '005'`,
    );
    assert.equal(migRes.rows.length, 1);

    // Ensure direct update from WITHDRAW_PENDING -> WITHDRAWN without withdraw_tx_hash is blocked by trigger
    const { store } = makeStore();
    const w = makeTestWallet(1);
    const rip = await store.ripPack({ machineId: "spark", playerWallet: w, quantity: 1, demoSponsored: true });
    const cardId = rip.pulls[0].pullId;

    await dbPool.query(`UPDATE sealpack_card_instances SET ownership_state = 'WITHDRAW_PENDING' WHERE card_instance_id = $1`, [cardId]);
    await assert.rejects(
      () => dbPool.query(`UPDATE sealpack_card_instances SET ownership_state = 'WITHDRAWN' WHERE card_instance_id = $1`, [cardId]),
      /requires MINTED_ONCHAIN/i,
    );
    // Pre-broadcast rollback (withdraw_tx_hash is NULL) recovers back to OWNED safely
    await dbPool.query(`UPDATE sealpack_card_instances SET ownership_state = 'OWNED' WHERE card_instance_id = $1`, [cardId]);
  });

  it("O2: executes Custodial Mint-on-Reveal via outbox, enforces idempotency, and serves ERC-721 JSON metadata", async () => {
    const { store, slabNft } = makeStore();
    const collector = makeTestWallet(2);
    const rip = await store.ripPack({ machineId: "nova", playerWallet: collector, quantity: 1, demoSponsored: true });
    const cardId = rip.pulls[0].pullId;

    // Drain reveal + MINT_ARC_ERC721 outbox jobs
    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    const detail = await store.getCardDetail(cardId);
    assert.equal(detail.mintStatus, "MINTED_ONCHAIN");
    assert.equal(detail.erc721Contract, MOCK_CONTRACT);
    assert.ok(detail.erc721TokenId, "Expected assigned ERC-721 tokenId");
    assert.ok(detail.mintTxHash, "Expected mint txHash");
    assert.ok(detail.vaultId.startsWith("SPV-"));
    assert.equal(detail.custodyMode, "VAULT_CUSTODY");

    // Idempotent second mint call does not allocate another token or mint again
    const detailAgain = await store.mintCardOnChain(cardId);
    assert.equal(detailAgain.erc721TokenId, detail.erc721TokenId);
    assert.equal(slabNft.usedNonces.filter((x) => x.op === "MINT" && x.cardInstanceId === cardId).length, 1);

    // Live verification shows Vault Custodian holds tokenId
    const ver = await store.verifyCardOnChain(cardId);
    assert.equal(ver.verified, true);
    assert.equal(ver.onChainOwner, TREASURY_ADDR);
    assert.equal(ver.burned, false);

    // ERC-721 metadata endpoint resolves by both tokenId and cardInstanceId
    const metaByToken = await store.getNftMetadata(detail.erc721TokenId);
    const metaByCard = await store.getNftMetadata(cardId);
    assert.ok(metaByToken && metaByCard);
    assert.equal(metaByToken.properties.vaultId, detail.vaultId);
    assert.equal(metaByToken.properties.tokenId, detail.erc721TokenId);
    assert.ok(Array.isArray(metaByToken.attributes) && metaByToken.attributes.length >= 10);
  });

  it("O3: blocks buyback on sponsored minted slabs, supports Instant Buyback on REAL_USDC vaulted MINTED_ONCHAIN slabs, shares monotonic Treasury nonces, and drains BURN_ARC_ERC721", async () => {
    const { store, slabNft, arc } = makeStore();
    const collector = makeTestWallet(3);

    // Part A: Sponsored MINTED_ONCHAIN slab MUST reject real USDC buyback with zero payout or state mutation
    const sponsoredRip = await store.ripPack({
      machineId: "spark",
      playerWallet: collector,
      quantity: 1,
      demoSponsored: true,
    });
    const sponsoredCardId = sponsoredRip.pulls[0].pullId;

    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    const mintedSponsored = await store.getCardDetail(sponsoredCardId);
    assert.equal(mintedSponsored.mintStatus, "MINTED_ONCHAIN");
    assert.equal(mintedSponsored.fundingSource, "SPONSORED_DEMO");
    assert.equal(mintedSponsored.isDemoSponsored, true);
    assert.equal(mintedSponsored.buybackValueUsdc, 0);

    await assert.rejects(
      () => store.buybackPull({ pullId: sponsoredCardId, playerWallet: collector }),
      /funding_source=SPONSORED_DEMO|ineligible/i,
    );
    assert.equal(arc.counters.buybackPayoutCalls, 0, "Sponsored slab must not trigger USDC buyback payout");

    const sponsoredPayoutItems = await dbPool.query(
      `SELECT COUNT(*)::int AS cnt FROM sealpack_payout_items WHERE card_instance_id = $1`,
      [sponsoredCardId],
    );
    assert.equal(sponsoredPayoutItems.rows[0].cnt, 0, "No partial payout reservation allowed on sponsored slab");

    const sponsoredAfterReject = await store.getCardDetail(sponsoredCardId);
    assert.equal(sponsoredAfterReject.ownershipState, "OWNED");
    assert.equal(sponsoredAfterReject.mintStatus, "MINTED_ONCHAIN");
    assert.equal(sponsoredAfterReject.burnTxHash, null);
    assert.equal(sponsoredAfterReject.custodyMode, "VAULT_CUSTODY");

    const sponsoredOnChain = await store.verifyCardOnChain(sponsoredCardId);
    assert.equal(sponsoredOnChain.burned, false);

    const sponsoredNonces = await dbPool.query(
      `SELECT tx_purpose FROM sealpack_arc_nonces WHERE entity_id = $1 ORDER BY nonce ASC`,
      [sponsoredCardId],
    );
    assert.equal(sponsoredNonces.rows.length, 1);
    assert.equal(sponsoredNonces.rows[0].tx_purpose, "ERC721_MINT");

    // Part B: Real USDC vaulted MINTED_ONCHAIN slab supports Instant Buyback, shares monotonic Treasury nonces, and drains BURN_ARC_ERC721
    const rip = await store.ripPack({
      machineId: "spark",
      playerWallet: collector,
      txHash: randHex(32),
      quantity: 1,
    });
    const cardId = rip.pulls[0].pullId;

    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    const mintedDetail = await store.getCardDetail(cardId);
    assert.equal(mintedDetail.mintStatus, "MINTED_ONCHAIN");
    assert.equal(mintedDetail.fundingSource, "REAL_USDC");
    const tokenId = mintedDetail.erc721TokenId;

    // Instant Buyback succeeds while vaulted MINTED_ONCHAIN
    const bb = await store.buybackPull({ pullId: cardId, playerWallet: collector });
    assert.equal(bb.status, "BOUGHT_BACK");
    assert.equal(arc.counters.buybackPayoutCalls, 1);

    // Drain ANCHOR_WALRUS_BUYBACK + BURN_ARC_ERC721 outbox jobs
    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    const afterBurn = await store.getCardDetail(cardId);
    assert.equal(afterBurn.ownershipState, "BOUGHT_BACK");
    assert.equal(afterBurn.mintStatus, "MINTED_ONCHAIN");
    assert.ok(afterBurn.burnTxHash, "Expected burn_tx_hash populated after buyback settlement");
    assert.equal(afterBurn.custodyMode, "BURNED_RECLAIMED");
    assert.ok(afterBurn.ownershipTimeline.some((e) => e.eventType === "NFT_BURNED"));

    const ver = await store.verifyCardOnChain(cardId);
    assert.equal(ver.burned, true);
    assert.equal(ver.onChainOwner, null);

    // Verify mint and burn nonces recorded in sealpack_arc_nonces are strictly monotonic & distinct
    const nonceRows = await dbPool.query(
      `SELECT tx_purpose, nonce::int FROM sealpack_arc_nonces WHERE entity_id = $1 ORDER BY nonce ASC`,
      [cardId],
    );
    assert.equal(nonceRows.rows.length, 2);
    assert.ok(nonceRows.rows[1].nonce > nonceRows.rows[0].nonce);
    assert.ok(slabNft.usedNonces.some((x) => x.op === "BURN" && x.tokenId === tokenId));
  });

  it("O4: withdraws vaulted minted slab to external collector wallet and permanently locks internal buyback/withdraw", async () => {
    const { store } = makeStore();
    const collector = makeTestWallet(4);
    const externalDest = makeTestWallet(5);

    const rip = await store.ripPack({ machineId: "spark", playerWallet: collector, quantity: 1, demoSponsored: true });
    const cardId = rip.pulls[0].pullId;

    await store.flushPendingAnchors();
    await store.processOutboxOnce();

    // Wrong wallet rejected
    await assert.rejects(
      () => store.withdrawCardOnChain({ cardInstanceId: cardId, ownerWallet: externalDest, recipientWallet: externalDest }),
      /Only the current owner wallet/i,
    );

    // Owner withdraws to externalDest
    const withdrawn = await store.withdrawCardOnChain({
      cardInstanceId: cardId,
      ownerWallet: collector,
      recipientWallet: externalDest,
    });
    assert.equal(withdrawn.ownershipState, "WITHDRAWN");
    assert.equal(withdrawn.currentOwnerWallet, externalDest);
    assert.equal(withdrawn.custodyMode, "EXTERNAL_WALLET");
    assert.ok(withdrawn.withdrawTxHash);
    assert.ok(withdrawn.withdrawnAt);

    // Live RPC check confirms externalDest owns tokenId
    const ver = await store.verifyCardOnChain(cardId);
    assert.equal(ver.onChainOwner, externalDest);
    assert.equal(ver.burned, false);

    // Post-withdraw buyback & double-withdraw must both be rejected
    await assert.rejects(
      () => store.buybackPull({ pullId: cardId, playerWallet: externalDest }),
      /withdrawn|locked/i,
    );
    await assert.rejects(
      () => store.withdrawCardOnChain({ cardInstanceId: cardId, ownerWallet: externalDest, recipientWallet: externalDest }),
      /cannot be withdrawn while WITHDRAWN/i,
    );
  });
});
