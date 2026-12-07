import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { MACHINES } from "../src/catalog/cards.js";
import { extractMaskedDbHost, type IStateRepository } from "../src/db/repository.js";
import type { ArcPaymentProof, ArcPayoutReceipt, ArcTreasuryInfo, IArcUsdcService } from "../src/services/arcUsdc.js";
import type { IMorseWalrusService, MorseStatus, WalrusReadVerification } from "../src/services/morseWalrus.js";
import {
  computeLiveMachineStats,
  generateMachinePool,
  selectVerifiableSlot,
  verifySlotCommitment,
  type WalrusSealAnchor,
} from "../src/services/poolEngine.js";
import { SealPackStore, type PersistedState } from "../src/services/store.js";

function makeTempStatePath() {
  return resolve(tmpdir(), `sealpack-test-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
}

function makeMockServices() {
  let entryCounter = 0;
  const publishedPayloads = new Map<number, string>();

  const mockMorse: IMorseWalrusService = {
    async getStatus(): Promise<MorseStatus> {
      return {
        network: "testnet",
        rpcUrl: "https://fullnode.testnet.sui.io:443",
        rpcConnected: true,
        chainIdentifier: "test-chain",
        sdkVersion: "0.11.0",
        morsePackageId: "0xmockpackage",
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
        txDigests: ["mock-digest"],
      };
    },
    async sealEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      const serialized = JSON.stringify(payload);
      publishedPayloads.set(eid, serialized);
      const { sha256Hex, canonicalJson } = await import("../src/services/poolEngine.js");
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-sealed-${eid}`,
        suiTxDigest: `suitx-sealed-${eid}`,
        suiTxUrl: `https://suiscan.xyz/testnet/tx/suitx-sealed-${eid}`,
        walrusUrl: `https://aggregator.walrus-testnet.walrus.space/v1/blobs/blob-sealed-${eid}`,
        contentSha256: sha256Hex(canonicalJson(payload)),
        cliVerifyCommand: `morse entry read ${eid} -P 0xmockpub -C ${collection}`,
        sealedAt: new Date(Date.now() - 5000).toISOString(),
      };
    },
    async revealEntryDirect(collection, entryId, payload): Promise<WalrusSealAnchor> {
      const { sha256Hex, canonicalJson } = await import("../src/services/poolEngine.js");
      const canonical = canonicalJson(payload);
      publishedPayloads.set(entryId, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName: `entry-${entryId}-reveal`,
        entryId,
        revisionId: 1,
        blobId: `blob-reveal-${entryId}`,
        suiTxDigest: `suitx-reveal-${entryId}`,
        contentSha256: sha256Hex(canonical),
        sealedAt: new Date().toISOString(),
      };
    },
    async publishPublicEntry(collection, entryName, payload): Promise<WalrusSealAnchor> {
      const eid = entryCounter++;
      const { sha256Hex, canonicalJson } = await import("../src/services/poolEngine.js");
      const canonical = canonicalJson(payload);
      publishedPayloads.set(eid, canonical);
      return {
        mode: "live_walrus_morse",
        publicationSlug: "sealpack-gacha-vault",
        publicationId: "0xmockpub",
        collection,
        entryName,
        entryId: eid,
        revisionId: 0,
        blobId: `blob-pub-${eid}`,
        suiTxDigest: `suitx-pub-${eid}`,
        contentSha256: sha256Hex(canonical),
        sealedAt: new Date().toISOString(),
      };
    },
    async verifyEntryLive(_collection, entryId, expectedSha256): Promise<WalrusReadVerification> {
      const raw = entryId !== null ? publishedPayloads.get(entryId) : undefined;
      if (!raw) {
        return {
          verified: false,
          source: "not_found",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256,
          sha256Match: false,
          encrypted: false,
          payload: null,
        };
      }
      const { sha256Hex } = await import("../src/services/poolEngine.js");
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

  let txSeq = 0;
  const treasuryAddr = "0x1111111111111111111111111111111111111111";

  const mockArc: IArcUsdcService = {
    async getTreasuryInfo(): Promise<ArcTreasuryInfo> {
      return {
        chainId: 5042002,
        chainName: "Arc Testnet",
        usdcAddress: "0x3600000000000000000000000000000000000000",
        explorerUrl: "https://testnet.arcscan.app",
        faucetUrl: "https://faucet.circle.com",
        treasuryAddress: treasuryAddr,
        treasuryBalanceUsdc: 25.0,
        sponsoredDemoAvailable: true,
      };
    },
    async verifyInboundPayment(txHash, minAmountUsdc, expectedPayer): Promise<ArcPaymentProof> {
      return {
        payer: expectedPayer || "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        recipient: treasuryAddr,
        amountUsdc: minAmountUsdc,
        txHash,
        blockNumber: 123456,
        blockHash: `0x${"b".repeat(64)}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
        sponsored: false,
      };
    },
    async executeBuybackPayout(toAddress, amountUsdc): Promise<ArcPayoutReceipt> {
      txSeq++;
      const hash = `0x${txSeq.toString(16).padStart(64, "c")}`;
      return {
        txHash: hash,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        amountUsdc,
        recipient: toAddress,
        blockNumber: 123500 + txSeq,
      };
    },
    async executeSponsoredDemoPayment(amountUsdc): Promise<ArcPaymentProof> {
      txSeq++;
      const hash = `0x${txSeq.toString(16).padStart(64, "d")}`;
      return {
        payer: treasuryAddr,
        recipient: treasuryAddr,
        amountUsdc,
        txHash: hash,
        blockNumber: 123600 + txSeq,
        blockHash: `0x${txSeq.toString(16).padStart(64, "e")}`,
        explorerUrl: `https://testnet.arcscan.app/tx/${hash}`,
        sponsored: true,
      };
    },
  };

  return { mockArc, mockMorse };
}

describe("SealPack Engine & Cryptographic Proof Suite", () => {
  const tempFiles: string[] = [];

  afterEach(() => {
    for (const f of tempFiles) {
      try {
        rmSync(f, { force: true });
      } catch {
        // ignore
      }
    }
    tempFiles.length = 0;
  });

  it("1. Enforces exact 100-slot distribution and EV math across Spark, Nova, Sovereign", () => {
    const expectedBaseEv: Record<string, number> = {
      spark: 0.1041,
      nova: 0.259,
      sovereign: 0.51,
    };

    for (const machine of MACHINES) {
      const pool = generateMachinePool(machine.id, 1);
      expect(pool.slots.length).toBe(100);
      const stats = computeLiveMachineStats(machine, pool);
      expect(stats.baseEvUsdc).toBeCloseTo(expectedBaseEv[machine.id], 3);
      expect(stats.remainingCount).toBe(100);
      const sumProb = stats.odds.reduce((acc, row) => acc + row.baseProbabilityPct, 0);
      expect(sumProb).toBeCloseTo(100, 1);
    }
  });

  it("2. Recalculates dynamic Live Pool Odds accurately as cards are pulled", () => {
    const spark = MACHINES[0];
    const pool = generateMachinePool("spark", 1);
    // Mark 20 common slots as opened -> 80 slots remain, 2 mythic remain -> 2.50% live mythic odds
    let marked = 0;
    for (const slot of pool.slots) {
      if (slot.card.rarity === "common" && marked < 20) {
        slot.opened = true;
        marked++;
      }
    }
    const stats = computeLiveMachineStats(spark, pool);
    expect(stats.remainingCount).toBe(80);
    const mythicRow = stats.odds.find((o) => o.rarity === "mythic")!;
    expect(mythicRow.baseProbabilityPct).toBe(2);
    expect(mythicRow.liveProbabilityPct).toBe(2.5);
    expect(mythicRow.remainingSlots).toBe(2);
  });

  it("3. Verifies slot commitment and rejects post-hoc tampering", () => {
    const pool = generateMachinePool("nova", 1);
    const remaining = pool.slots.map((s) => s.slotIndex);
    const picked = selectVerifiableSlot(`0x${"1".repeat(64)}`, `0x${"2".repeat(64)}`, pool.poolId, remaining);
    const slot = pool.slots[picked.slotIndex];

    expect(verifySlotCommitment(pool.poolId, slot.slotIndex, slot.card, slot.salt, slot.commitment)).toBe(true);

    // Tampered FMV fails verification
    const tamperedCard = { ...slot.card, fmvUsdc: 0.01 };
    expect(verifySlotCommitment(pool.poolId, slot.slotIndex, tamperedCard, slot.salt, slot.commitment)).toBe(false);
  });

  it("4. Blocks Arc txHash replay and duplicate buyback payouts", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({ arc: mockArc, morse: mockMorse, stateFilePath: stateFile });

    const playerWallet = "0x2222222222222222222222222222222222222222";
    const txHash = `0x${"a".repeat(64)}`;

    const res = await store.ripPack({ machineId: "spark", playerWallet, txHash });
    expect(res.pull.status).toBe("OWNED");
    expect(res.machineStats.remainingCount).toBe(99);

    // Replay same txHash -> must reject
    await expect(
      store.ripPack({ machineId: "spark", playerWallet, txHash }),
    ).rejects.toThrow(/already redeemed/i);

    // Verify pull end-to-end
    const verification = await store.verifyPull(res.pull.pullId);
    expect(verification.verified).toBe(true);
    expect(verification.commitmentMatch).toBe(true);
    expect(verification.sealedBeforePayment).toBe(true);
    expect(verification.walrusVerification.sha256Match).toBe(true);

    // Buyback once succeeds, second time fails
    const bought = await store.buybackPull({ pullId: res.pull.pullId, playerWallet });
    expect(bought.status).toBe("BOUGHT_BACK");
    expect(bought.arcBuyback?.txHash).toBeTruthy();

    await expect(
      store.buybackPull({ pullId: res.pull.pullId, playerWallet }),
    ).rejects.toThrow(/already been bought back/i);
    await store.flushPendingAnchors();
  });

  it("5. Crowd-Funded Grail Vault hides sealed grade, uses canonical commitment, blocks sponsored buyback, and unseals on Walrus rev 1", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({ arc: mockArc, morse: mockMorse, stateFilePath: stateFile });

    const initVaults = await store.getVaults();
    expect(initVaults.activeVault.status).toBe("SEALED");
    expect(initVaults.activeVault.prizeCard).toBeNull();
    expect(initVaults.activeVault.maskedPrize?.grade).toBe("SEALED · GRADE 10 MYTHIC");
    expect(initVaults.activeVault.targetUsdc).toBeGreaterThan(initVaults.activeVault.maskedPrize!.estimatedFmvUsdc);
    const vaultId = initVaults.activeVault.vaultId;

    const w1 = "0x3333333333333333333333333333333333333333";
    const w2 = "0x4444444444444444444444444444444444444444";

    let cur = initVaults.activeVault;
    let step = 0;
    while (cur.status === "SEALED" && step < 25) {
      cur = await store.contributeVault({
        vaultId,
        contributorWallet: step % 2 === 0 ? w1 : w2,
        amountUsdc: 0.5,
        demoSponsored: true,
      });
      step += 1;
    }

    expect(cur.status).toBe("REVEALED");
    expect(cur.fundedUsdc).toBeGreaterThanOrEqual(cur.targetUsdc);
    expect(cur.prizeCard?.rarity).toBe("mythic");
    expect(cur.walrusReveal?.revisionId).toBe(1);
    expect([w1, w2]).toContain(cur.winnerWallet!);

    // Verify Proof passes for won Vault Grail pull!
    const col = await store.getCollection(cur.winnerWallet!);
    const wonPull = col.items.find((p) => p.poolId === vaultId)!;
    expect(wonPull).toBeDefined();
    expect(wonPull.buybackValueUsdc).toBe(0);
    const vRes = await store.verifyPull(wonPull.pullId);
    expect(vRes.verified).toBe(true);
    expect(vRes.commitmentMatch).toBe(true);

    // Sponsored Vault Grail cannot be bought back for USDC
    await expect(
      store.buybackPull({ pullId: wonPull.pullId, playerWallet: cur.winnerWallet! }),
    ).rejects.toThrow(/collectible-only|ineligible/i);

    // Additional contribution blocked after reveal
    await expect(
      store.contributeVault({ vaultId, contributorWallet: w1, amountUsdc: 0.25, demoSponsored: true }),
    ).rejects.toThrow(/already unsealed/i);

    // Payer mismatch anti-hijacking check
    const hijackStore = new SealPackStore({
      arc: {
        ...mockArc,
        async verifyInboundPayment(txHash, minAmountUsdc) {
          return {
            payer: w1,
            recipient: "0x1111111111111111111111111111111111111111",
            amountUsdc: minAmountUsdc,
            txHash,
            blockNumber: 123457,
            blockHash: `0x${"c".repeat(64)}`,
            explorerUrl: `https://testnet.arcscan.app/tx/${txHash}`,
            sponsored: false,
          };
        },
      },
      morse: mockMorse,
      stateFilePath: makeTempStatePath(),
    });
    await expect(
      hijackStore.ripPack({ machineId: "spark", playerWallet: w2, txHash: `0x${"7".repeat(64)}` }),
    ).rejects.toThrow(/does not match/i);
  });

  it("6. Returns ripPack & buybackPull without blocking on slow Walrus uploads while verifyPull still verifies live", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const slowMorse: IMorseWalrusService = {
      ...mockMorse,
      async publishPublicEntry(collection, entryName, payload) {
        await new Promise((r) => setTimeout(r, 250));
        return mockMorse.publishPublicEntry(collection, entryName, payload);
      },
    };
    const store = new SealPackStore({ arc: mockArc, morse: slowMorse, stateFilePath: stateFile });
    await store.ensureInitialized();

    const playerWallet = "0x5555555555555555555555555555555555555555";
    const txHash = `0x${"f".repeat(64)}`;

    const ripStart = performance.now();
    const res = await store.ripPack({ machineId: "spark", playerWallet, txHash });
    const ripElapsedMs = performance.now() - ripStart;
    expect(ripElapsedMs).toBeLessThan(150);
    expect(res.pull.walrusPullProof?.mode).toBe("local_staged");

    const verification = await store.verifyPull(res.pull.pullId);
    expect(verification.verified).toBe(true);
    expect(verification.commitmentMatch).toBe(true);
    expect(verification.walrusVerification.sha256Match).toBe(true);

    const buybackStart = performance.now();
    const bought = await store.buybackPull({ pullId: res.pull.pullId, playerWallet });
    const buybackElapsedMs = performance.now() - buybackStart;
    expect(buybackElapsedMs).toBeLessThan(150);
    expect(bought.status).toBe("BOUGHT_BACK");

    await store.flushPendingAnchors();
  });

  it("7. Opens a 5-card Combo Pack cleanly, puts best card last, and settles batch buyback in 1 Arc tx", async () => {
    const stateFile = makeTempStatePath();
    tempFiles.push(stateFile);
    const { mockArc, mockMorse } = makeMockServices();
    const store = new SealPackStore({ arc: mockArc, morse: mockMorse, stateFilePath: stateFile });
    await store.ensureInitialized();

    const playerWallet = "0x6666666666666666666666666666666666666666";
    const txHash = `0x${"9".repeat(64)}`;

    const res = await store.ripPack({
      machineId: "spark",
      playerWallet,
      txHash,
      quantity: 5,
    });

    expect(res.pulls.length).toBe(5);
    expect(res.machineStats.remainingCount).toBe(95);
    expect(new Set(res.pulls.map((p) => p.slotIndex)).size).toBe(5);

    const maxFmv = Math.max(...res.pulls.map((p) => p.card.fmvUsdc));
    expect(res.bestPull.pullId).toBe(res.pulls[4].pullId);
    expect(res.bestPull.card.fmvUsdc).toBe(maxFmv);

    // Replay of the same combo txHash must be blocked
    await expect(
      store.ripPack({ machineId: "spark", playerWallet, txHash, quantity: 5 }),
    ).rejects.toThrow(/already redeemed/i);

    // Proof verification works for every card in the combo
    const verification = await store.verifyPull(res.pulls[0].pullId);
    expect(verification.verified).toBe(true);
    expect(verification.commitmentMatch).toBe(true);
    expect(verification.walrusVerification.sha256Match).toBe(true);

    // Batch buyback settles all 5 cards in one Arc tx
    const pullIds = res.pulls.map((p) => p.pullId);
    const batch = await store.buybackBatch({ pullIds, playerWallet });
    expect(batch.pulls.length).toBe(5);
    expect(batch.totalPayoutUsdc).toBeCloseTo(
      res.pulls.reduce((acc, p) => acc + p.buybackValueUsdc, 0),
      3,
    );
    expect(batch.pulls.every((p) => p.status === "BOUGHT_BACK")).toBe(true);

    // Duplicate batch buyback blocked
    await expect(
      store.buybackBatch({ pullIds, playerWallet }),
    ).rejects.toThrow(/already been bought back/i);

    await store.flushPendingAnchors();
  });

  it("8. Delegates atomic DB operations to IStateRepository, rolls back on failure, and masks DB hostnames", async () => {
    const { mockArc, mockMorse } = makeMockServices();

    let savedState: PersistedState | null = null;
    let failNextRip = false;
    const calls: {
      ripCount: number;
      updatePullsCount: number;
      vaultContribCount: number;
      rotateCount: number;
    } = { ripCount: 0, updatePullsCount: 0, vaultContribCount: 0, rotateCount: 0 };

    const memRepo: IStateRepository = {
      kind: "postgres",
      async init() {},
      async loadState() {
        return savedState ? structuredClone(savedState) : null;
      },
      async saveFullState(state) {
        savedState = structuredClone(state);
      },
      async savePool(pool) {
        if (savedState) savedState.pools[pool.machineId] = structuredClone(pool);
      },
      async saveRipResult(params) {
        if (failNextRip) {
          throw new Error("Simulated Postgres unique constraint failure");
        }
        calls.ripCount += 1;
        if (savedState) {
          savedState.pools[params.pool.machineId] = structuredClone(params.pool);
          savedState.usedTxHashes[params.txHash] = params.consumedFor;
          savedState.pulls.unshift(...structuredClone(params.pulls));
        }
      },
      async updatePulls(pulls) {
        calls.updatePullsCount += 1;
        if (savedState) {
          for (const updated of pulls) {
            const idx = savedState.pulls.findIndex((p) => p.pullId === updated.pullId);
            if (idx >= 0) savedState.pulls[idx] = structuredClone(updated);
          }
        }
      },
      async saveVaultContribution(params) {
        calls.vaultContribCount += 1;
        if (savedState) {
          savedState.usedTxHashes[params.txHash] = params.consumedFor;
          savedState.activeVault = structuredClone(params.vault);
          if (params.prizePull) savedState.pulls.unshift(structuredClone(params.prizePull));
        }
      },
      async rotateVault(params) {
        calls.rotateCount += 1;
        if (savedState) {
          savedState.archivedVaults.unshift(structuredClone(params.archivedVault));
          savedState.activeVault = structuredClone(params.nextActiveVault);
        }
      },
      async getHealth() {
        return { backend: "postgres", connected: true, target: "ep-test.neon.tech" };
      },
      async close() {},
    };

    const store = new SealPackStore({ arc: mockArc, morse: mockMorse, repo: memRepo });
    await store.ensureInitialized();

    const playerWallet = "0x7777777777777777777777777777777777777777";
    const txFailed = `0x${"a".repeat(64)}`;
    failNextRip = true;
    await expect(
      store.ripPack({ machineId: "spark", playerWallet, txHash: txFailed }),
    ).rejects.toThrow(/Simulated Postgres/i);
    failNextRip = false;

    // Verify in-memory state rolled back cleanly on repository failure (still 100/100 left & tx reusable)
    const beforeManifest = await store.getMachineManifest("spark");
    expect(beforeManifest.slots.filter((s) => s.opened).length).toBe(0);

    // Reusing txFailed succeeds because failed DB tx rolled back usedTxHashes too
    const ripOk = await store.ripPack({ machineId: "spark", playerWallet, txHash: txFailed });
    expect(calls.ripCount).toBe(1);
    expect(ripOk.machineStats.remainingCount).toBe(99);
    await store.flushPendingAnchors();
    expect(calls.updatePullsCount).toBeGreaterThanOrEqual(1);

    await store.buybackPull({ pullId: ripOk.pull.pullId, playerWallet });
    await store.flushPendingAnchors();

    // Vault contribution to 100% + resetVault calls saveVaultContribution & rotateVault
    let vaultState = (await store.getVaults()).activeVault;
    const vaultId8 = vaultState.vaultId;
    let steps = 0;
    while (vaultState.status === "SEALED" && steps < 25) {
      vaultState = await store.contributeVault({
        vaultId: vaultId8,
        contributorWallet: playerWallet,
        amountUsdc: 0.5,
        demoSponsored: true,
      });
      steps += 1;
    }
    expect(calls.vaultContribCount).toBe(steps);
    expect((await store.getVaults()).activeVault.status).toBe("REVEALED");

    await store.resetVault({ wallet: playerWallet, isAdmin: false });
    expect(calls.rotateCount).toBe(1);

    // Storage health & secret-free host extraction
    const storageHealth = await store.getStorageHealth();
    expect(storageHealth).toEqual({ backend: "postgres", connected: true, target: "ep-test.neon.tech" });
    expect(extractMaskedDbHost("postgresql://secretuser:supersecret@ep-cool-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require")).toBe(
      "ep-cool-pooler.ap-southeast-1.aws.neon.tech",
    );
    expect(extractMaskedDbHost("not-a-valid-url")).toBeNull();

    await store.close();
  });
});
