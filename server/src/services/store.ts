import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  MACHINE_MAP,
  MACHINES,
  VAULT_GRAIL_CARDS,
  type CardTemplate,
  type MachineConfig,
  type MachineId,
} from "../catalog/cards.js";
import { CONFIG } from "../config.js";
import type {
  BattleDetailDTO,
  BattleMode,
  BattleWinRule,
  LeaderboardResponseDTO,
  LeaderboardSortBy,
  StagedBuybackAnchorPayload,
} from "../db/p0Types.js";
import {
  JsonFileRepository,
  PostgresRepository,
  type IStateRepository,
  type StorageHealth,
} from "../db/repository.js";
import type { ArcPaymentProof, ArcPayoutReceipt, IArcUsdcService } from "./arcUsdc.js";
import type { IMorseWalrusService, WalrusReadVerification } from "./morseWalrus.js";
import { OutboxWorker } from "./outboxWorker.js";
import {
  canonicalJson,
  computeLiveMachineStats,
  generateMachinePool,
  roundUsdc,
  selectVerifiableSlot,
  sha256Hex,
  verifySlotCommitment,
  type LiveMachineStats,
  type MachinePool,
  type WalrusSealAnchor,
} from "./poolEngine.js";

export interface PullRecord {
  pullId: string;
  machineId: MachineId;
  poolId: string;
  batchNumber: number;
  slotIndex: number;
  card: CardTemplate;
  salt: string;
  slotCommitment: string;
  entropyDigest: string;
  payerWallet: string;
  ownerWallet: string;
  packPriceUsdc: number;
  buybackRate: number;
  buybackValueUsdc: number;
  buybackExpiresAt: string;
  status: "OWNED" | "BOUGHT_BACK";
  arcPayment: ArcPaymentProof;
  arcBuyback?: ArcPayoutReceipt;
  walrusPoolSeal?: WalrusSealAnchor;
  walrusPullProof?: WalrusSealAnchor;
  walrusBuybackProof?: WalrusSealAnchor;
  createdAt: string;
  boughtBackAt?: string;
}

export interface VaultContribution {
  contributionId: string;
  contributorWallet: string;
  amountUsdc: number;
  arcPayment: ArcPaymentProof;
  createdAt: string;
}

export interface GrailVaultState {
  vaultId: string;
  title: string;
  subtitle: string;
  targetUsdc: number;
  fundedUsdc: number;
  status: "SEALED" | "REVEALED";
  secretCommitment: string;
  salt: string;
  prizeCard: CardTemplate;
  walrusSeal?: WalrusSealAnchor;
  walrusReveal?: WalrusSealAnchor;
  contributions: VaultContribution[];
  winnerWallet?: string;
  winningTxHash?: string;
  createdAt: string;
  revealedAt?: string;
}

export interface PersistedState {
  version: 1;
  pools: Record<MachineId, MachinePool>;
  batchCounters: Record<MachineId, number>;
  usedTxHashes: Record<string, string>;
  pulls: PullRecord[];
  activeVault: GrailVaultState;
  archivedVaults: GrailVaultState[];
}

export interface StoreDeps {
  arc: IArcUsdcService;
  morse: IMorseWalrusService;
  stateFilePath?: string;
  repo?: IStateRepository;
  disableOutboxTimer?: boolean;
}

export class SealPackStore {
  private arc: IArcUsdcService;
  private morse: IMorseWalrusService;
  private repo: IStateRepository;
  private outboxWorker: OutboxWorker;
  private disableOutboxTimer: boolean;
  private state: PersistedState | null = null;
  private initPromise: Promise<void> | null = null;

  private inflightTxHashes = new Set<string>();
  private inflightBuybacks = new Set<string>();
  private inflightVaultOps = new Set<string>();
  private pendingWalrusAnchors = new Map<string, Promise<void>>();

  constructor(deps: StoreDeps) {
    this.arc = deps.arc;
    this.morse = deps.morse;
    this.disableOutboxTimer = Boolean(deps.disableOutboxTimer);
    if (deps.repo) {
      this.repo = deps.repo;
    } else if (deps.stateFilePath) {
      this.repo = new JsonFileRepository(deps.stateFilePath);
    } else if (CONFIG.databaseUrl) {
      this.repo = new PostgresRepository(CONFIG.databaseUrl);
    } else {
      this.repo = new JsonFileRepository(resolve(CONFIG.dataDir, "state.json"));
    }

    this.outboxWorker = new OutboxWorker(this.repo, this.arc, this.morse, {
      onPullsUpdated: (pulls) => this.syncPullsIntoMemory(pulls),
      buildBuybackPayload: (ctx) => this.buildBuybackAnchorPayload(ctx),
    });
  }

  private syncPullsIntoMemory(pulls: PullRecord[]): void {
    if (!this.state || pulls.length === 0) return;
    for (const updated of pulls) {
      const idx = this.state.pulls.findIndex((p) => p.pullId === updated.pullId);
      if (idx >= 0) {
        this.state.pulls[idx] = updated;
      } else {
        this.state.pulls.unshift(updated);
      }
    }
  }

  private buildBuybackAnchorPayload(ctx: {
    payoutId: string;
    recipientWallet: string;
    totalAmountUsdc: number;
    txHash: string;
    blockNumber: number;
    boughtBackAt: string;
    pulls: PullRecord[];
  }): StagedBuybackAnchorPayload {
    const entryName =
      ctx.pulls.length === 1
        ? `${ctx.pulls[0].pullId}-buyback`
        : `buyback-batch-${ctx.payoutId}`;
    const receiptPayload: Record<string, unknown> =
      ctx.pulls.length === 1
        ? {
            schema: "sealpack.buyback-receipt.v1",
            pullId: ctx.pulls[0].pullId,
            cardId: ctx.pulls[0].card.id,
            cardName: ctx.pulls[0].card.name,
            fmvUsdc: ctx.pulls[0].card.fmvUsdc,
            buybackRate: ctx.pulls[0].buybackRate,
            buybackValueUsdc: ctx.pulls[0].buybackValueUsdc,
            batchTotalPayoutUsdc: ctx.totalAmountUsdc,
            recipient: ctx.recipientWallet,
            arcBuybackTxHash: ctx.txHash,
            arcBlockNumber: ctx.blockNumber,
            boughtBackAt: ctx.boughtBackAt,
          }
        : {
            schema: "sealpack.buyback-batch-receipt.v1",
            batchBuybackId: entryName,
            payoutId: ctx.payoutId,
            count: ctx.pulls.length,
            batchTotalPayoutUsdc: ctx.totalAmountUsdc,
            recipient: ctx.recipientWallet,
            arcBuybackTxHash: ctx.txHash,
            arcBlockNumber: ctx.blockNumber,
            boughtBackAt: ctx.boughtBackAt,
            items: ctx.pulls.map((p) => ({
              pullId: p.pullId,
              cardId: p.card.id,
              cardName: p.card.name,
              fmvUsdc: p.card.fmvUsdc,
              buybackValueUsdc: p.buybackValueUsdc,
            })),
          };
    const collection = CONFIG.morseCollections.packPulls;
    const anchor = this.buildStagedAnchor(collection, entryName, receiptPayload);
    return {
      anchor,
      collection,
      entryName,
      receiptContentSha256: anchor.contentSha256,
      receiptPayload,
    };
  }

  private kickOutboxAnchor(keys: string[], jobId: string): void {
    const p = this.outboxWorker
      .processNextJob(jobId)
      .then(() => undefined)
      .catch((err) => {
        console.warn(`[SealPackStore] Outbox anchor ${jobId} deferred for retry:`, err instanceof Error ? err.message : err);
      })
      .finally(() => {
        for (const k of keys) {
          this.pendingWalrusAnchors.delete(k);
        }
      });
    for (const k of keys) {
      this.pendingWalrusAnchors.set(k, p);
    }
  }

  async processOutboxOnce(): Promise<number> {
    return this.outboxWorker.processAllPending(20);
  }

  async getStorageHealth(): Promise<StorageHealth> {
    return this.repo.getHealth();
  }

  async close(): Promise<void> {
    this.outboxWorker.stop();
    await this.flushPendingAnchors();
    await this.repo.close();
  }

  private createVault(index: number): GrailVaultState {
    const tpl = VAULT_GRAIL_CARDS[index % VAULT_GRAIL_CARDS.length];
    const vaultId = `vault_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const salt = randomBytes(16).toString("hex");
    const prizeCard: CardTemplate = { ...tpl, machineId: "sovereign", poolCopies: 1 };
    const secretCommitment = sha256Hex(JSON.stringify({ vaultId, card: prizeCard, salt }));
    return {
      vaultId,
      title: "Mythic Community Grail Crate",
      subtitle: "Pool USDC on Arc to shatter the Seal rev 0 threshold key on Walrus.",
      targetUsdc: 2.0,
      fundedUsdc: 0,
      status: "SEALED",
      secretCommitment,
      salt,
      prizeCard,
      contributions: [],
      createdAt: new Date().toISOString(),
    };
  }

  async flushPendingAnchors(): Promise<void> {
    while (this.pendingWalrusAnchors.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWalrusAnchors.values()));
    }
  }

  private buildStagedAnchor(
    collection: string,
    entryName: string,
    payload: unknown,
  ): WalrusSealAnchor {
    return {
      mode: "local_staged",
      publicationSlug: CONFIG.morsePublicationSlug,
      collection,
      entryName,
      entryId: null,
      revisionId: 0,
      contentSha256: sha256Hex(canonicalJson(payload)),
      sealedAt: new Date().toISOString(),
    };
  }

  private enqueueWalrusReceiptAnchor(
    keys: string | string[],
    collection: string,
    entryName: string,
    payload: unknown,
    onAnchored: (anchor: WalrusSealAnchor) => PullRecord[],
  ): WalrusSealAnchor {
    const keyList = Array.isArray(keys) ? keys : [keys];
    const staged = this.buildStagedAnchor(collection, entryName, payload);

    const anchorPromise = this.morse
      .publishPublicEntry(collection, entryName, payload)
      .then(async (anchor) => {
        const updatedPulls = onAnchored(anchor);
        if (updatedPulls.length > 0 && this.state) {
          try {
            await this.repo.updatePulls(updatedPulls, this.state);
          } catch (err) {
            console.warn("[SealPackStore] Background DB persist skipped:", err instanceof Error ? err.message : err);
          }
        }
      })
      .catch((err) => {
        console.warn(
          `[SealPackStore] Background Walrus anchor failed for ${entryName}:`,
          err instanceof Error ? err.message : err,
        );
      })
      .finally(() => {
        for (const k of keyList) {
          this.pendingWalrusAnchors.delete(k);
        }
      });

    for (const k of keyList) {
      this.pendingWalrusAnchors.set(k, anchorPromise);
    }
    return staged;
  }

  private async sealPoolToWalrus(pool: MachinePool): Promise<MachinePool> {
    const sealPayload = {
      schema: "sealpack.pool-deck.v1",
      poolId: pool.poolId,
      machineId: pool.machineId,
      batchNumber: pool.batchNumber,
      merkleRoot: pool.merkleRoot,
      createdAt: pool.createdAt,
      slots: pool.slots.map((s) => ({
        slotIndex: s.slotIndex,
        cardId: s.card.id,
        rarity: s.card.rarity,
        fmvUsdc: s.card.fmvUsdc,
        salt: s.salt,
        commitment: s.commitment,
      })),
    };
    pool.walrusSeal = await this.morse.sealEntry(
      CONFIG.morseCollections.packPools,
      `${pool.poolId}`,
      sealPayload,
    );
    return pool;
  }

  private async sealVaultToWalrus(vault: GrailVaultState): Promise<GrailVaultState> {
    vault.walrusSeal = await this.morse.sealEntry(
      CONFIG.morseCollections.grailVaults,
      vault.vaultId,
      {
        schema: "sealpack.grail-vault.sealed.v1",
        vaultId: vault.vaultId,
        targetUsdc: vault.targetUsdc,
        secretCommitment: vault.secretCommitment,
        prizeCard: vault.prizeCard,
        salt: vault.salt,
      },
    );
    return vault;
  }

  async ensureInitialized(): Promise<void> {
    if (this.state) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await this.repo.init();
      const loaded = await this.repo.loadState();
      if (loaded && loaded.pools && loaded.pools.spark && loaded.pools.nova && loaded.pools.sovereign) {
        this.state = loaded;
        if (this.repo.kind === "postgres" && !this.disableOutboxTimer) {
          this.outboxWorker.start(3000);
        }
        return;
      }

      const sparkPool = await this.sealPoolToWalrus(generateMachinePool("spark", 1));
      const novaPool = await this.sealPoolToWalrus(generateMachinePool("nova", 1));
      const sovereignPool = await this.sealPoolToWalrus(generateMachinePool("sovereign", 1));
      const initialVault = await this.sealVaultToWalrus(this.createVault(0));

      this.state = {
        version: 1,
        pools: {
          spark: sparkPool,
          nova: novaPool,
          sovereign: sovereignPool,
        },
        batchCounters: { spark: 1, nova: 1, sovereign: 1 },
        usedTxHashes: {},
        pulls: [],
        activeVault: initialVault,
        archivedVaults: [],
      };
      await this.repo.saveFullState(this.state);
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async ensurePoolRestocked(machineId: MachineId): Promise<MachinePool> {
    await this.ensureInitialized();
    const state = this.state!;
    const current = state.pools[machineId];
    const hasRemaining = current.slots.some((s) => !s.opened);
    if (hasRemaining) return current;

    const nextBatch = (state.batchCounters[machineId] || 1) + 1;
    state.batchCounters[machineId] = nextBatch;
    const fresh = await this.sealPoolToWalrus(generateMachinePool(machineId, nextBatch));
    state.pools[machineId] = fresh;
    await this.repo.savePool(fresh, state);
    return fresh;
  }

  private async ensurePoolCapacity(machineId: MachineId, neededSlots: number): Promise<MachinePool> {
    await this.ensureInitialized();
    const state = this.state!;
    const current = state.pools[machineId];
    const remainingCount = current.slots.filter((s) => !s.opened).length;
    if (remainingCount >= neededSlots) return current;

    const nextBatch = (state.batchCounters[machineId] || 1) + 1;
    state.batchCounters[machineId] = nextBatch;
    const fresh = await this.sealPoolToWalrus(generateMachinePool(machineId, nextBatch));
    state.pools[machineId] = fresh;
    await this.repo.savePool(fresh, state);
    return fresh;
  }

  async getMachinesSummary(): Promise<Array<{ config: MachineConfig; stats: LiveMachineStats; walrusSeal?: WalrusSealAnchor; merkleRoot: string }>> {
    await this.ensureInitialized();
    const state = this.state!;
    return MACHINES.map((machine) => {
      const pool = state.pools[machine.id];
      return {
        config: machine,
        stats: computeLiveMachineStats(machine, pool),
        walrusSeal: pool.walrusSeal,
        merkleRoot: pool.merkleRoot,
      };
    });
  }

  async getMachineManifest(machineId: MachineId) {
    await this.ensureInitialized();
    const machine = MACHINE_MAP[machineId];
    if (!machine) throw new Error(`Unknown machine: ${machineId}`);
    const pool = this.state!.pools[machineId];
    return {
      poolId: pool.poolId,
      machineId: pool.machineId,
      batchNumber: pool.batchNumber,
      merkleRoot: pool.merkleRoot,
      createdAt: pool.createdAt,
      walrusSeal: pool.walrusSeal,
      // Strictly redacted: unopened slots reveal ONLY commitment, never card or salt
      slots: pool.slots.map((s) => ({
        slotIndex: s.slotIndex,
        opened: s.opened,
        commitment: s.commitment,
        openedAt: s.openedAt,
        pullId: s.pullId,
      })),
    };
  }

  async ripPack(params: {
    machineId: MachineId;
    playerWallet: string;
    txHash?: string;
    quantity?: number;
    turboAutoBuyback?: boolean;
    demoSponsored?: boolean;
  }): Promise<{
    pull: PullRecord;
    pulls: PullRecord[];
    bestPull: PullRecord;
    machineStats: LiveMachineStats;
  }> {
    const machine = MACHINE_MAP[params.machineId];
    if (!machine) throw new Error(`Unknown machine '${params.machineId}'.`);

    const qtyRaw = params.quantity === undefined ? 1 : Number(params.quantity);
    if (qtyRaw !== 1 && qtyRaw !== 3 && qtyRaw !== 5) {
      throw new Error("Pack quantity must be 1, 3, or 5.");
    }
    const quantity = qtyRaw as 1 | 3 | 5;
    const totalPriceUsdc = roundUsdc(machine.packPriceUsdc * quantity, 6);

    const cleanWallet = params.playerWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanWallet)) {
      throw new Error("Valid EVM wallet address (0x...) is required.");
    }

    await this.ensureInitialized();
    const state = this.state!;

    let payment: ArcPaymentProof;
    if (params.demoSponsored) {
      payment = await this.arc.executeSponsoredDemoPayment(totalPriceUsdc);
    } else if (params.txHash) {
      const normalizedTx = params.txHash.trim().toLowerCase();
      if (state.usedTxHashes[normalizedTx]) {
        throw new Error(`Arc transaction ${normalizedTx} was already redeemed for ${state.usedTxHashes[normalizedTx]}.`);
      }
      if (this.inflightTxHashes.has(normalizedTx)) {
        throw new Error("This Arc transaction is already being processed.");
      }
      this.inflightTxHashes.add(normalizedTx);
      try {
        payment = await this.arc.verifyInboundPayment(normalizedTx, totalPriceUsdc);
      } catch (err) {
        this.inflightTxHashes.delete(normalizedTx);
        throw err;
      }
    } else {
      throw new Error("Provide an Arc Testnet USDC txHash or enable demoSponsored.");
    }

    const txKey = payment.txHash.toLowerCase();
    try {
      if (state.usedTxHashes[txKey]) {
        throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
      }

      const RARITY_RANK: Record<CardTemplate["rarity"], number> = {
        common: 0,
        uncommon: 1,
        rare: 2,
        epic: 3,
        mythic: 4,
      };
      const batchPulls: PullRecord[] = [];
      const now = new Date().toISOString();
      const buybackExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

      const pendingReceiptItems: Array<{ pull: PullRecord; payload: Record<string, unknown> }> = [];
      const touchedSlots: Array<{ pool: MachinePool; slotIndex: number }> = [];

      for (let i = 0; i < quantity; i++) {
        const pool = await this.ensurePoolRestocked(machine.id);
        const remainingIndices = pool.slots.filter((s) => !s.opened).map((s) => s.slotIndex);
        const entropySeed = quantity === 1 ? pool.poolId : `${pool.poolId}#${i}`;
        const { slotIndex, entropyDigest } = selectVerifiableSlot(
          payment.txHash,
          payment.blockHash,
          entropySeed,
          remainingIndices,
        );
        const chosen = pool.slots[slotIndex];
        const pullId = `pull_${machine.id}_${Date.now().toString(36)}_${i}_${randomBytes(3).toString("hex")}`;
        const buybackValueUsdc = roundUsdc(chosen.card.fmvUsdc * machine.buybackRate, 4);

        chosen.opened = true;
        chosen.openedAt = now;
        chosen.pullId = pullId;
        touchedSlots.push({ pool, slotIndex });

        const walrusReceiptPayload = {
          schema: "sealpack.pull-receipt.v1",
          pullId,
          machineId: machine.id,
          poolId: pool.poolId,
          batchNumber: pool.batchNumber,
          poolMerkleRoot: pool.merkleRoot,
          poolWalrusBlobId: pool.walrusSeal?.blobId || null,
          slotIndex,
          slotCommitment: chosen.commitment,
          salt: chosen.salt,
          card: chosen.card,
          entropyDigest,
          payerWallet: payment.sponsored ? cleanWallet : payment.payer,
          arcTxHash: payment.txHash,
          arcBlockHash: payment.blockHash,
          arcBlockNumber: payment.blockNumber,
          packPriceUsdc: machine.packPriceUsdc,
          buybackValueUsdc,
          revealedAt: now,
        };

        const pull: PullRecord = {
          pullId,
          machineId: machine.id,
          poolId: pool.poolId,
          batchNumber: pool.batchNumber,
          slotIndex,
          card: chosen.card,
          salt: chosen.salt,
          slotCommitment: chosen.commitment,
          entropyDigest,
          payerWallet: payment.sponsored ? cleanWallet : payment.payer,
          ownerWallet: cleanWallet,
          packPriceUsdc: machine.packPriceUsdc,
          buybackRate: machine.buybackRate,
          buybackValueUsdc,
          buybackExpiresAt,
          status: "OWNED",
          arcPayment: payment,
          walrusPoolSeal: pool.walrusSeal,
          createdAt: now,
        };

        pendingReceiptItems.push({ pull, payload: walrusReceiptPayload });
        batchPulls.push(pull);
        state.pulls.unshift(pull);
      }

      // Put the highest-rarity / highest-FMV card last for dramatic video finale
      batchPulls.sort((a, b) => {
        const diff = RARITY_RANK[a.card.rarity] - RARITY_RANK[b.card.rarity];
        return diff !== 0 ? diff : a.card.fmvUsdc - b.card.fmvUsdc;
      });

      const comboEntryName =
        batchPulls.length === 1
          ? pendingReceiptItems[0].pull.pullId
          : `combo_${machine.id}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      const comboReceiptPayload =
        batchPulls.length === 1
          ? pendingReceiptItems[0].payload
          : {
              schema: "sealpack.combo-pull-receipt.v1",
              comboId: comboEntryName,
              machineId: machine.id,
              quantity,
              arcTxHash: payment.txHash,
              arcBlockHash: payment.blockHash,
              arcBlockNumber: payment.blockNumber,
              payerWallet: payment.sponsored ? cleanWallet : payment.payer,
              revealedAt: now,
              pulls: pendingReceiptItems.map((item) => item.payload),
            };

      const initialStagedAnchor = this.buildStagedAnchor(
        CONFIG.morseCollections.packPulls,
        comboEntryName,
        comboReceiptPayload,
      );
      for (const p of batchPulls) {
        p.walrusPullProof = initialStagedAnchor;
      }

      const consumedFor = batchPulls.map((p) => p.pullId).join(",");
      state.usedTxHashes[txKey] = consumedFor;

      const revealJobId = `job_walrev_${comboEntryName}`;

      try {
        await this.repo.saveRipResult({
          pool: state.pools[machine.id],
          pulls: batchPulls,
          txHash: txKey,
          consumedFor,
          stateSnapshot: state,
          revealOutbox: {
            jobId: revealJobId,
            idempotencyKey: `walrus_reveal:${comboEntryName}`,
            collection: CONFIG.morseCollections.packPulls,
            entryName: comboEntryName,
            receiptContentSha256: initialStagedAnchor.contentSha256,
            receiptPayload: comboReceiptPayload as Record<string, unknown>,
          },
        });
      } catch (err) {
        // Keep in-memory state consistent if DB transaction rolls back
        for (const item of touchedSlots) {
          const slot = item.pool.slots[item.slotIndex];
          slot.opened = false;
          slot.openedAt = undefined;
          slot.pullId = undefined;
        }
        const batchSet = new Set(batchPulls.map((p) => p.pullId));
        state.pulls = state.pulls.filter((p) => !batchSet.has(p.pullId));
        delete state.usedTxHashes[txKey];
        throw err;
      }

      if (this.repo.claimNextOutboxJob) {
        this.kickOutboxAnchor(
          batchPulls.map((p) => p.pullId),
          revealJobId,
        );
      } else {
        this.enqueueWalrusReceiptAnchor(
          batchPulls.map((p) => p.pullId),
          CONFIG.morseCollections.packPulls,
          comboEntryName,
          comboReceiptPayload,
          (anchor) => {
            for (const p of batchPulls) {
              p.walrusPullProof = anchor;
            }
            return batchPulls;
          },
        );
      }

      // Turbo Mode: batch-sell all common / uncommon pulls in 1 Arc USDC tx
      if (params.turboAutoBuyback) {
        const autoSellIds = batchPulls
          .filter((p) => p.card.rarity === "common" || p.card.rarity === "uncommon")
          .map((p) => p.pullId);
        if (autoSellIds.length > 0) {
          try {
            await this.buybackBatch({ pullIds: autoSellIds, playerWallet: cleanWallet });
          } catch (err) {
            console.warn("[SealPackStore] Turbo auto-buyback failed (cards retained in collection):", err);
          }
        }
      }

      const bestPull = batchPulls[batchPulls.length - 1];
      const activePool = await this.ensurePoolRestocked(machine.id);
      return {
        pull: bestPull,
        pulls: batchPulls,
        bestPull,
        machineStats: computeLiveMachineStats(machine, activePool),
      };
    } finally {
      this.inflightTxHashes.delete(txKey);
    }
  }

  async buybackBatch(params: {
    pullIds: string[];
    playerWallet: string;
  }): Promise<{ pulls: PullRecord[]; totalPayoutUsdc: number; arcBuyback: ArcPayoutReceipt; payoutId?: string }> {
    await this.ensureInitialized();
    const state = this.state!;
    const cleanWallet = params.playerWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanWallet)) {
      throw new Error("Valid recipient wallet address is required.");
    }

    const uniqueIds = Array.from(new Set((params.pullIds || []).map((id) => String(id).trim()).filter(Boolean)));
    if (uniqueIds.length === 0) {
      throw new Error("Select at least one card to buy back.");
    }

    for (const id of uniqueIds) {
      if (this.inflightBuybacks.has(id)) {
        throw new Error(`Instant buyback already in flight for card ${id}.`);
      }
    }
    for (const id of uniqueIds) {
      this.inflightBuybacks.add(id);
    }

    try {
      // Hardened 2-phase DB + Arc buyback pipeline (never calls Arc/Walrus inside DB TX)
      if (
        this.repo.reserveBuybackBatch &&
        this.repo.finalizePayoutConfirmed &&
        this.repo.finalizePayoutFailed
      ) {
        const fromAddress = (this.arc.getTreasuryAddress ? this.arc.getTreasuryAddress() : "0x0000000000000000000000000000000000000000").toLowerCase();
        const onChainPendingNonce = this.arc.getPendingNonce
          ? await this.arc.getPendingNonce(fromAddress).catch(() => 0)
          : 0;
        const idempotencyKey = `bb:${cleanWallet.toLowerCase()}:${uniqueIds.slice().sort().join(",")}:${Date.now().toString(36)}:${randomBytes(3).toString("hex")}`;

        const reserved = await this.repo.reserveBuybackBatch({
          pullIds: uniqueIds,
          playerWallet: cleanWallet,
          idempotencyKey,
          chainId: CONFIG.arcChainId,
          fromAddress,
          onChainPendingNonce,
          stateSnapshot: state,
        });

        const useDeterministicSigning =
          Boolean(this.arc.prepareSignedBuybackTransfer) &&
          Boolean(this.arc.broadcastRawSignedTransaction) &&
          Boolean(this.arc.waitForTransactionConfirmation);

        if (useDeterministicSigning) {
          let signed: Awaited<ReturnType<NonNullable<IArcUsdcService["prepareSignedBuybackTransfer"]>>>;
          try {
            signed = await this.arc.prepareSignedBuybackTransfer!({
              toAddress: cleanWallet,
              amountUsdc: reserved.totalPayoutUsdc,
              nonce: reserved.nonce,
            });
          } catch (signErr) {
            // Definitive pre-broadcast failure before anything hit RPC mempool
            const msg = signErr instanceof Error ? signErr.message : String(signErr);
            await this.repo.finalizePayoutFailed({ payoutId: reserved.payoutId, reason: `Pre-broadcast failure: ${msg}` });
            throw signErr;
          }

          if (this.repo.recordPayoutSigned) {
            await this.repo.recordPayoutSigned({
              payoutId: reserved.payoutId,
              txHash: signed.txHash,
              txFingerprint: signed.txFingerprint,
              rawSignedTx: signed.rawSignedTx,
              explorerUrl: signed.explorerUrl,
            });
          }

          try {
            const sent = await this.arc.broadcastRawSignedTransaction!(signed.rawSignedTx);
            if (this.repo.markPayoutBroadcast) {
              await this.repo.markPayoutBroadcast(reserved.payoutId, sent.txHash);
            }
          } catch (bcErr) {
            // Ambiguous broadcast failure after signing txHash — preserve UNKNOWN + queue reconciler (never auto-rollback to OWNED!)
            const msg = bcErr instanceof Error ? bcErr.message : String(bcErr);
            if (this.repo.markPayoutUnknown) {
              await this.repo.markPayoutUnknown(reserved.payoutId, `Broadcast ambiguous (${msg})`);
            }
            throw new Error(
              `Buyback payout broadcast outcome ambiguous (${msg}). Cards remain locked in BUYBACK_PENDING while reconciler verifies tx ${signed.txHash}.`,
            );
          }

          const conf = await this.arc.waitForTransactionConfirmation!(signed.txHash);
          if (conf.outcome === "UNKNOWN") {
            if (this.repo.markPayoutUnknown) {
              await this.repo.markPayoutUnknown(reserved.payoutId, conf.reason);
            }
            throw new Error(
              `Buyback payout confirmation timed out (${conf.reason}). Cards remain safely locked in BUYBACK_PENDING while reconciler checks tx ${signed.txHash}.`,
            );
          }
          if (conf.outcome === "FAILED") {
            await this.repo.finalizePayoutFailed({ payoutId: reserved.payoutId, reason: conf.reason });
            throw new Error(`Arc transaction ${signed.txHash} reverted on-chain.`);
          }

          const boughtBackAt = new Date().toISOString();
          const fin = await this.repo.finalizePayoutConfirmed({
            payoutId: reserved.payoutId,
            txHash: signed.txHash,
            blockNumber: conf.blockNumber ?? 0,
            explorerUrl: signed.explorerUrl,
            boughtBackAt,
            stateSnapshot: state,
            buildBuybackPayload: (ctx) => this.buildBuybackAnchorPayload(ctx),
          });
          this.syncPullsIntoMemory(fin.updatedPulls);
          this.kickOutboxAnchor(
            fin.updatedPulls.map((p) => `${p.pullId}-buyback`),
            `job_walbb_${reserved.payoutId}`,
          );
          return {
            pulls: fin.updatedPulls,
            totalPayoutUsdc: reserved.totalPayoutUsdc,
            arcBuyback: {
              txHash: signed.txHash,
              explorerUrl: signed.explorerUrl,
              amountUsdc: reserved.totalPayoutUsdc,
              recipient: cleanWallet,
              blockNumber: conf.blockNumber ?? 0,
            },
            payoutId: reserved.payoutId,
          };
        }

        // Legacy mock fallback (when test mock only provides executeBuybackPayout)
        let payout: ArcPayoutReceipt;
        try {
          payout = await this.arc.executeBuybackPayout(cleanWallet, reserved.totalPayoutUsdc);
        } catch (execErr) {
          const msg = execErr instanceof Error ? execErr.message : String(execErr);
          await this.repo.finalizePayoutFailed({ payoutId: reserved.payoutId, reason: msg });
          throw execErr;
        }
        if (this.repo.markPayoutBroadcast) {
          await this.repo.markPayoutBroadcast(reserved.payoutId, payout.txHash);
        }
        const boughtBackAt = new Date().toISOString();
        const fin = await this.repo.finalizePayoutConfirmed({
          payoutId: reserved.payoutId,
          txHash: payout.txHash,
          blockNumber: payout.blockNumber,
          explorerUrl: payout.explorerUrl,
          boughtBackAt,
          stateSnapshot: state,
          buildBuybackPayload: (ctx) => this.buildBuybackAnchorPayload(ctx),
        });
        this.syncPullsIntoMemory(fin.updatedPulls);
        this.kickOutboxAnchor(
          fin.updatedPulls.map((p) => `${p.pullId}-buyback`),
          `job_walbb_${reserved.payoutId}`,
        );
        return {
          pulls: fin.updatedPulls,
          totalPayoutUsdc: reserved.totalPayoutUsdc,
          arcBuyback: payout,
          payoutId: reserved.payoutId,
        };
      }

      // Minimal custom mock IStateRepository fallback (legacy Test 8)
      const targets: PullRecord[] = [];
      for (const id of uniqueIds) {
        const pull = state.pulls.find((p) => p.pullId === id);
        if (!pull) throw new Error(`Pull ${id} not found.`);
        if (pull.status === "BOUGHT_BACK") {
          throw new Error(`Card ${pull.pullId} has already been bought back for USDC.`);
        }
        if (pull.ownerWallet.toLowerCase() !== cleanWallet.toLowerCase()) {
          throw new Error("Only the card owner wallet can claim Instant Buyback.");
        }
        if (Date.now() > Date.parse(pull.buybackExpiresAt)) {
          throw new Error(`7-day Instant Buyback window has expired for ${pull.pullId}.`);
        }
        targets.push(pull);
      }

      const totalPayoutUsdc = roundUsdc(
        targets.reduce((acc, p) => acc + p.buybackValueUsdc, 0),
        4,
      );
      const payout = await this.arc.executeBuybackPayout(cleanWallet, totalPayoutUsdc);
      const boughtBackAt = new Date().toISOString();

      const batchBuybackKey =
        targets.length === 1
          ? `${targets[0].pullId}-buyback`
          : `buyback-batch-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
      const buybackPayload =
        targets.length === 1
          ? {
              schema: "sealpack.buyback-receipt.v1",
              pullId: targets[0].pullId,
              cardId: targets[0].card.id,
              cardName: targets[0].card.name,
              fmvUsdc: targets[0].card.fmvUsdc,
              buybackRate: targets[0].buybackRate,
              buybackValueUsdc: targets[0].buybackValueUsdc,
              batchTotalPayoutUsdc: totalPayoutUsdc,
              recipient: payout.recipient,
              arcBuybackTxHash: payout.txHash,
              arcBlockNumber: payout.blockNumber,
              boughtBackAt,
            }
          : {
              schema: "sealpack.buyback-batch-receipt.v1",
              batchBuybackId: batchBuybackKey,
              count: targets.length,
              batchTotalPayoutUsdc: totalPayoutUsdc,
              recipient: payout.recipient,
              arcBuybackTxHash: payout.txHash,
              arcBlockNumber: payout.blockNumber,
              boughtBackAt,
              items: targets.map((p) => ({
                pullId: p.pullId,
                cardId: p.card.id,
                cardName: p.card.name,
                fmvUsdc: p.card.fmvUsdc,
                buybackValueUsdc: p.buybackValueUsdc,
              })),
            };

      const stagedBuybackAnchor = this.buildStagedAnchor(
        CONFIG.morseCollections.packPulls,
        batchBuybackKey,
        buybackPayload,
      );

      for (const pull of targets) {
        pull.status = "BOUGHT_BACK";
        pull.arcBuyback = payout;
        pull.walrusBuybackProof = stagedBuybackAnchor;
        pull.boughtBackAt = boughtBackAt;
      }

      await this.repo.updatePulls(targets, state);

      this.enqueueWalrusReceiptAnchor(
        targets.map((p) => `${p.pullId}-buyback`),
        CONFIG.morseCollections.packPulls,
        batchBuybackKey,
        buybackPayload,
        (anchor) => {
          for (const p of targets) {
            p.walrusBuybackProof = anchor;
          }
          return targets;
        },
      );
      return { pulls: targets, totalPayoutUsdc, arcBuyback: payout };
    } finally {
      for (const id of uniqueIds) {
        this.inflightBuybacks.delete(id);
      }
    }
  }

  async buybackPull(params: { pullId: string; playerWallet: string }): Promise<PullRecord> {
    const res = await this.buybackBatch({
      pullIds: [params.pullId],
      playerWallet: params.playerWallet,
    });
    return res.pulls[0];
  }

  async getCollection(wallet: string): Promise<{
    wallet: string;
    totalOwned: number;
    totalPortfolioFmvUsdc: number;
    totalBuybackValueUsdc: number;
    items: PullRecord[];
  }> {
    await this.ensureInitialized();
    const target = wallet.trim().toLowerCase();
    const items = this.state!.pulls.filter((p) => p.ownerWallet.toLowerCase() === target);
    const owned = items.filter((p) => p.status === "OWNED");
    return {
      wallet,
      totalOwned: owned.length,
      totalPortfolioFmvUsdc: roundUsdc(owned.reduce((acc, p) => acc + p.card.fmvUsdc, 0), 4),
      totalBuybackValueUsdc: roundUsdc(owned.reduce((acc, p) => acc + p.buybackValueUsdc, 0), 4),
      items,
    };
  }

  async getFeed(limit = 40): Promise<PullRecord[]> {
    await this.ensureInitialized();
    return this.state!.pulls.slice(0, Math.min(100, Math.max(1, limit)));
  }

  async verifyPull(pullId: string, viewerWallet?: string): Promise<{
    verified: boolean;
    pullId: string;
    commitmentMatch: boolean;
    sealedBeforePayment: boolean;
    walrusVerification: WalrusReadVerification;
    pull: PullRecord;
    evidenceBoundary: {
      evidenceDisclaimer: string;
      revealEvidence: {
        receiptContentSha256: string;
        walrusBlobId: string | null;
        walrusBlobSha256: string | null;
      };
      currentOwnership: {
        source: "neon_vault_ledger" | "json_ledger";
        ownershipState: string;
        ownerWallet: string | null;
      };
      onChainNftOwnership: {
        mintStatus: string;
        erc721Contract: string | null;
        erc721TokenId: string | null;
      };
    };
    progressionUpdated: boolean;
  }> {
    await this.ensureInitialized();
    const pendingAnchor = this.pendingWalrusAnchors.get(pullId);
    if (pendingAnchor) {
      await pendingAnchor;
    }

    // Read fresh card detail from DB when supported so out-of-band / multi-instance updates stay consistent
    const cardDetail = this.repo.getCardDetail
      ? await this.repo.getCardDetail(pullId, this.state!)
      : null;
    const pull = cardDetail?.legacyPull || this.state!.pulls.find((p) => p.pullId === pullId);
    if (!pull) throw new Error(`Pull ${pullId} not found.`);

    const commitmentMatch = verifySlotCommitment(
      pull.poolId,
      pull.slotIndex,
      pull.card,
      pull.salt,
      pull.slotCommitment,
    );

    const sealedAtMs = pull.walrusPoolSeal?.sealedAt ? Date.parse(pull.walrusPoolSeal.sealedAt) : 0;
    const paidAtMs = Date.parse(pull.createdAt);
    const sealedBeforePayment = sealedAtMs > 0 && sealedAtMs <= paidAtMs;

    let walrusVerification: WalrusReadVerification;
    if (pull.walrusPullProof && pull.walrusPullProof.mode === "live_walrus_morse") {
      walrusVerification = await this.morse.verifyEntryLive(
        pull.walrusPullProof.collection,
        pull.walrusPullProof.entryId,
        pull.walrusPullProof.contentSha256,
      );
    } else {
      walrusVerification = {
        verified: false,
        source: "local_staged",
        bytesLength: 0,
        actualSha256: null,
        expectedSha256: pull.walrusPullProof?.contentSha256 || "",
        sha256Match: false,
        encrypted: false,
        payload: null,
      };
    }

    const verified =
      commitmentMatch &&
      sealedBeforePayment &&
      (pull.walrusPullProof?.mode === "live_walrus_morse" ? walrusVerification.sha256Match : true);

    let progressionUpdated = false;
    if (this.repo.recordVerificationResult) {
      const recRes = await this.repo.recordVerificationResult({
        cardInstanceId: pull.pullId,
        verified,
        actualWalrusSha256: walrusVerification.actualSha256 || null,
        viewerWallet,
        stateSnapshot: this.state!,
      });
      progressionUpdated = recRes.progressionUpdated;
    }

    const refreshedDetail = this.repo.getCardDetail
      ? await this.repo.getCardDetail(pullId, this.state!)
      : cardDetail;

    return {
      verified,
      pullId: pull.pullId,
      commitmentMatch,
      sealedBeforePayment,
      walrusVerification,
      pull,
      evidenceBoundary: {
        evidenceDisclaimer:
          "Walrus proves reveal & commitment authenticity only; current ownership is authoritative in Neon Vault Ledger (or Arc ERC-721 once withdrawn).",
        revealEvidence: {
          receiptContentSha256:
            refreshedDetail?.receiptContentSha256 || pull.walrusPullProof?.contentSha256 || "",
          walrusBlobId: refreshedDetail?.walrusBlobId || pull.walrusPullProof?.blobId || null,
          walrusBlobSha256: refreshedDetail?.walrusBlobSha256 || walrusVerification.actualSha256 || null,
        },
        currentOwnership: {
          source: this.repo.kind === "postgres" ? "neon_vault_ledger" : "json_ledger",
          ownershipState: refreshedDetail?.ownershipState || pull.status,
          ownerWallet: refreshedDetail
            ? refreshedDetail.currentOwnerWallet
            : pull.status === "OWNED"
              ? pull.ownerWallet.toLowerCase()
              : null,
        },
        onChainNftOwnership: {
          mintStatus: refreshedDetail?.mintStatus || "NONE",
          erc721Contract: refreshedDetail?.erc721Contract || null,
          erc721TokenId: refreshedDetail?.erc721TokenId || null,
        },
      },
      progressionUpdated,
    };
  }

  async getBinder(wallet: string) {
    await this.ensureInitialized();
    const clean = wallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address is required.");
    }
    if (!this.repo.getBinderData) {
      throw new Error("Binder repository not available.");
    }
    return this.repo.getBinderData(clean, this.state!);
  }

  async getCardDetail(cardInstanceId: string) {
    await this.ensureInitialized();
    if (!this.repo.getCardDetail) {
      throw new Error("Card detail repository not available.");
    }
    const detail = await this.repo.getCardDetail(cardInstanceId, this.state!);
    if (!detail) {
      throw new Error(`Card instance ${cardInstanceId} not found.`);
    }
    return detail;
  }

  async getProgression(wallet: string) {
    await this.ensureInitialized();
    const clean = wallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address is required.");
    }
    if (!this.repo.getProgressionData) {
      throw new Error("Progression repository not available.");
    }
    return this.repo.getProgressionData(clean, this.state!);
  }

  async claimMission(wallet: string, missionId: string) {
    await this.ensureInitialized();
    const clean = wallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address is required.");
    }
    if (!this.repo.claimMission) {
      throw new Error("Mission claim repository not available.");
    }
    return this.repo.claimMission({ wallet: clean, missionId, stateSnapshot: this.state! });
  }

  async equipCosmetic(wallet: string, cosmeticId: string) {
    await this.ensureInitialized();
    const clean = wallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(clean)) {
      throw new Error("Valid EVM wallet address is required.");
    }
    if (!this.repo.equipCosmetic) {
      throw new Error("Cosmetic repository not available.");
    }
    return this.repo.equipCosmetic({ wallet: clean, cosmeticId, stateSnapshot: this.state! });
  }

  private syncBattleSettlementInMemory(
    machineId: MachineId,
    res: { updatedPool: MachinePool | null; createdPulls: PullRecord[]; battleOutboxJobId: string | null },
  ): void {
    const state = this.state;
    if (!state) return;
    if (res.updatedPool) {
      state.pools[machineId] = res.updatedPool;
    }
    if (res.createdPulls.length > 0) {
      this.syncPullsIntoMemory(res.createdPulls);
    }
    if (res.battleOutboxJobId && this.repo.claimNextOutboxJob) {
      this.kickOutboxAnchor(
        res.createdPulls.map((p) => p.pullId),
        res.battleOutboxJobId,
      );
    }
  }

  private async verifyOrSponsorBattlePayment(params: {
    entryCostUsdc: number;
    txHash?: string;
    demoSponsored?: boolean;
  }): Promise<{ payment: ArcPaymentProof; txKey: string; trackedInflight: boolean }> {
    const state = this.state!;
    if (params.demoSponsored) {
      const payment = await this.arc.executeSponsoredDemoPayment(params.entryCostUsdc);
      const txKey = payment.txHash.toLowerCase();
      if (state.usedTxHashes[txKey]) {
        throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
      }
      return { payment, txKey, trackedInflight: false };
    }
    if (params.txHash) {
      const normalizedTx = params.txHash.trim().toLowerCase();
      if (state.usedTxHashes[normalizedTx]) {
        throw new Error(`Arc transaction ${normalizedTx} was already redeemed for ${state.usedTxHashes[normalizedTx]}.`);
      }
      if (this.inflightTxHashes.has(normalizedTx)) {
        throw new Error("This Arc transaction is already being processed.");
      }
      this.inflightTxHashes.add(normalizedTx);
      try {
        const payment = await this.arc.verifyInboundPayment(normalizedTx, params.entryCostUsdc);
        const txKey = payment.txHash.toLowerCase();
        if (state.usedTxHashes[txKey]) {
          throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
        }
        return { payment, txKey, trackedInflight: true };
      } catch (err) {
        this.inflightTxHashes.delete(normalizedTx);
        throw err;
      }
    }
    throw new Error("Provide an Arc Testnet USDC txHash or enable demoSponsored.");
  }

  async createBattle(params: {
    machineId: MachineId;
    mode: BattleMode;
    winRule?: BattleWinRule;
    packsPerPlayer?: number;
    playerWallet: string;
    txHash?: string;
    demoSponsored?: boolean;
    fillWithBot?: boolean;
  }): Promise<BattleDetailDTO> {
    if (!this.repo.createBattle || !this.repo.getBattleDetail) {
      throw new Error("Battle repository not available (requires Postgres).");
    }
    const machine = MACHINE_MAP[params.machineId];
    if (!machine) throw new Error(`Unknown machine '${params.machineId}'.`);

    const mode = params.mode;
    const modeMaxPlayers: Record<BattleMode, number> = { "1V1": 2, "3P": 3, "4P": 4 };
    const maxPlayers = modeMaxPlayers[mode];
    if (!maxPlayers) throw new Error("Battle mode must be 1V1, 3P, or 4P.");

    const winRule: BattleWinRule = params.winRule === "LOWEST_FMV" ? "LOWEST_FMV" : "HIGHEST_FMV";
    const packsPerPlayer = params.packsPerPlayer === undefined ? 1 : Number(params.packsPerPlayer);
    if (!Number.isInteger(packsPerPlayer) || packsPerPlayer < 1 || packsPerPlayer > 3) {
      throw new Error("packsPerPlayer must be 1, 2, or 3.");
    }

    const cleanWallet = params.playerWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanWallet)) {
      throw new Error("Valid EVM wallet address (0x...) is required.");
    }

    await this.ensureInitialized();
    const state = this.state!;
    const entryCostUsdc = roundUsdc(machine.packPriceUsdc * packsPerPlayer, 4);
    const { payment, txKey, trackedInflight } = await this.verifyOrSponsorBattlePayment({
      entryCostUsdc,
      txHash: params.txHash,
      demoSponsored: params.demoSponsored,
    });

    const battleId = `bat_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    try {
      const activePool = await this.ensurePoolCapacity(machine.id, maxPlayers * packsPerPlayer);
      const res = await this.repo.createBattle({
        battleId,
        machineId: machine.id,
        mode,
        winRule,
        packsPerPlayer,
        entryCostUsdc,
        creatorWallet: cleanWallet,
        payment,
        fillWithBot: Boolean(params.fillWithBot),
        activePool,
      });
      state.usedTxHashes[txKey] = `battle:${battleId}:s0`;
      if (res.settled) {
        this.syncBattleSettlementInMemory(machine.id, res);
      }
      const detail = await this.repo.getBattleDetail(battleId);
      if (!detail) throw new Error(`Created battle ${battleId} could not be loaded.`);
      return detail;
    } finally {
      if (trackedInflight) {
        this.inflightTxHashes.delete(txKey);
      }
    }
  }

  async joinBattle(params: {
    battleId: string;
    playerWallet: string;
    txHash?: string;
    demoSponsored?: boolean;
  }): Promise<BattleDetailDTO> {
    if (!this.repo.joinBattle || !this.repo.getBattleDetail) {
      throw new Error("Battle repository not available (requires Postgres).");
    }
    const cleanWallet = params.playerWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanWallet)) {
      throw new Error("Valid EVM wallet address (0x...) is required.");
    }

    await this.ensureInitialized();
    const existing = await this.repo.getBattleDetail(params.battleId);
    if (!existing) throw new Error(`Battle ${params.battleId} not found.`);
    if (existing.status !== "OPEN") {
      throw new Error(`Battle ${params.battleId} is already ${existing.status}.`);
    }

    const { payment, txKey, trackedInflight } = await this.verifyOrSponsorBattlePayment({
      entryCostUsdc: existing.entryCostUsdc,
      txHash: params.txHash,
      demoSponsored: params.demoSponsored,
    });

    const state = this.state!;
    try {
      const activePool = await this.ensurePoolCapacity(
        existing.machineId,
        existing.maxPlayers * existing.packsPerPlayer,
      );
      const res = await this.repo.joinBattle({
        battleId: params.battleId,
        playerWallet: cleanWallet,
        payment,
        activePool,
      });
      state.usedTxHashes[txKey] = `battle:${params.battleId}`;
      if (res.settled) {
        this.syncBattleSettlementInMemory(existing.machineId, res);
      }
      const detail = await this.repo.getBattleDetail(params.battleId);
      if (!detail) throw new Error(`Battle ${params.battleId} could not be loaded.`);
      return detail;
    } finally {
      if (trackedInflight) {
        this.inflightTxHashes.delete(txKey);
      }
    }
  }

  async fillBattleBots(battleId: string): Promise<BattleDetailDTO> {
    if (!this.repo.fillBattleBots || !this.repo.getBattleDetail) {
      throw new Error("Battle repository not available (requires Postgres).");
    }
    await this.ensureInitialized();
    const existing = await this.repo.getBattleDetail(battleId);
    if (!existing) throw new Error(`Battle ${battleId} not found.`);
    if (existing.status !== "OPEN") {
      throw new Error(`Battle ${battleId} is already ${existing.status}.`);
    }

    const activePool = await this.ensurePoolCapacity(
      existing.machineId,
      existing.maxPlayers * existing.packsPerPlayer,
    );
    const res = await this.repo.fillBattleBots({ battleId, activePool });
    this.syncBattleSettlementInMemory(existing.machineId, res);
    const detail = await this.repo.getBattleDetail(battleId);
    if (!detail) throw new Error(`Battle ${battleId} could not be loaded.`);
    return detail;
  }

  async listBattles(limit = 30): Promise<BattleDetailDTO[]> {
    await this.ensureInitialized();
    if (!this.repo.listBattles) return [];
    const safeLimit = Math.min(Math.max(1, Number(limit) || 30), 100);
    return this.repo.listBattles(safeLimit);
  }

  async getBattleDetail(battleId: string): Promise<BattleDetailDTO> {
    await this.ensureInitialized();
    if (!this.repo.getBattleDetail) {
      throw new Error("Battle repository not available.");
    }
    const detail = await this.repo.getBattleDetail(battleId);
    if (!detail) throw new Error(`Battle ${battleId} not found.`);
    return detail;
  }

  async getLeaderboard(params: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
    viewerWallet?: string;
  }): Promise<LeaderboardResponseDTO> {
    await this.ensureInitialized();
    if (!this.repo.getLeaderboard) {
      throw new Error("Leaderboard repository not available.");
    }
    const validSorts: LeaderboardSortBy[] = ["score", "xp", "battles", "fmv"];
    const sortBy = params.sortBy && validSorts.includes(params.sortBy) ? params.sortBy : "score";
    const limit = Math.min(Math.max(1, Number(params.limit) || 50), 100);
    const viewerWallet =
      params.viewerWallet && /^0x[0-9a-fA-F]{40}$/.test(params.viewerWallet.trim())
        ? params.viewerWallet.trim()
        : undefined;
    return this.repo.getLeaderboard({ sortBy, limit, viewerWallet });
  }

  private redactVault(vault: GrailVaultState) {
    return {
      vaultId: vault.vaultId,
      title: vault.title,
      subtitle: vault.subtitle,
      targetUsdc: vault.targetUsdc,
      fundedUsdc: vault.fundedUsdc,
      progressPct: Math.min(100, roundUsdc((vault.fundedUsdc / vault.targetUsdc) * 100, 1)),
      status: vault.status,
      secretCommitment: vault.secretCommitment,
      walrusSeal: vault.walrusSeal,
      walrusReveal: vault.walrusReveal,
      contributions: vault.contributions,
      winnerWallet: vault.winnerWallet,
      winningTxHash: vault.winningTxHash,
      createdAt: vault.createdAt,
      revealedAt: vault.revealedAt,
      // Only reveal secret Grail card once 100% funded!
      prizeCard: vault.status === "REVEALED" ? vault.prizeCard : null,
      maskedPrize:
        vault.status === "SEALED"
          ? {
              rarity: "mythic",
              grade: vault.prizeCard.grade,
              estimatedFmvUsdc: vault.prizeCard.fmvUsdc,
            }
          : null,
    };
  }

  async getVaults() {
    await this.ensureInitialized();
    const state = this.state!;
    return {
      activeVault: this.redactVault(state.activeVault),
      archivedVaults: state.archivedVaults.slice(0, 6).map((v) => this.redactVault(v)),
    };
  }

  async contributeVault(params: {
    vaultId: string;
    contributorWallet: string;
    txHash?: string;
    amountUsdc?: number;
    demoSponsored?: boolean;
  }) {
    await this.ensureInitialized();
    const state = this.state!;
    const cleanWallet = params.contributorWallet.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(cleanWallet)) {
      throw new Error("Valid EVM wallet address is required.");
    }
    const vault = state.activeVault;
    if (vault.vaultId !== params.vaultId) {
      throw new Error(`Active vault mismatch (expected ${vault.vaultId}).`);
    }
    if (vault.status !== "SEALED") {
      throw new Error("This Grail Crate is already unsealed! Start the next crate first.");
    }

    if (this.inflightVaultOps.has(vault.vaultId)) {
      throw new Error("Vault contribution already processing, please retry in a moment.");
    }
    this.inflightVaultOps.add(vault.vaultId);

    try {
      const remainingToTarget = Math.max(0.05, roundUsdc(vault.targetUsdc - vault.fundedUsdc, 4));
      const requestedAmount = Math.min(remainingToTarget, Math.max(0.1, Number(params.amountUsdc || 0.25)));

      let payment: ArcPaymentProof;
      if (params.demoSponsored) {
        payment = await this.arc.executeSponsoredDemoPayment(Math.min(0.5, requestedAmount));
      } else if (params.txHash) {
        const normTx = params.txHash.trim().toLowerCase();
        if (state.usedTxHashes[normTx]) {
          throw new Error(`Arc transaction ${normTx} already redeemed.`);
        }
        payment = await this.arc.verifyInboundPayment(normTx, 0.05);
      } else {
        throw new Error("Provide an Arc USDC txHash or enable demoSponsored.");
      }

      const txKey = payment.txHash.toLowerCase();
      if (state.usedTxHashes[txKey]) {
        throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
      }

      const contribId = `contrib_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
      state.usedTxHashes[txKey] = contribId;

      vault.contributions.push({
        contributionId: contribId,
        contributorWallet: cleanWallet,
        amountUsdc: payment.amountUsdc,
        arcPayment: payment,
        createdAt: new Date().toISOString(),
      });
      const prevFundedUsdc = vault.fundedUsdc;
      vault.fundedUsdc = roundUsdc(vault.fundedUsdc + payment.amountUsdc, 4);
      let prizePull: PullRecord | undefined;

      if (vault.fundedUsdc >= vault.targetUsdc) {
        // Weighted deterministic winner selection from final Arc tx + block hash entropy
        const totalScaled = vault.contributions.reduce((acc, c) => acc + Math.max(1, Math.round(c.amountUsdc * 10000)), 0);
        const entropy = sha256Hex(`${payment.txHash}:${payment.blockHash}:${vault.vaultId}:${totalScaled}`);
        let cursor = Number(BigInt(`0x${entropy}`) % BigInt(totalScaled));
        let winner = vault.contributions[vault.contributions.length - 1].contributorWallet;
        for (const c of vault.contributions) {
          const weight = Math.max(1, Math.round(c.amountUsdc * 10000));
          if (cursor < weight) {
            winner = c.contributorWallet;
            break;
          }
          cursor -= weight;
        }

        const revealedAt = new Date().toISOString();
        vault.status = "REVEALED";
        vault.winnerWallet = winner;
        vault.winningTxHash = payment.txHash;
        vault.revealedAt = revealedAt;

        const revealPayload = {
          schema: "sealpack.grail-vault.revealed.v1",
          vaultId: vault.vaultId,
          targetUsdc: vault.targetUsdc,
          fundedUsdc: vault.fundedUsdc,
          secretCommitment: vault.secretCommitment,
          prizeCard: vault.prizeCard,
          salt: vault.salt,
          winnerWallet: winner,
          winningTxHash: payment.txHash,
          contributionsCount: vault.contributions.length,
          revealedAt,
        };

        if (vault.walrusSeal?.mode === "live_walrus_morse" && vault.walrusSeal.entryId !== null) {
          vault.walrusReveal = await this.morse.revealEntryDirect(
            CONFIG.morseCollections.grailVaults,
            vault.walrusSeal.entryId,
            revealPayload,
          );
        } else {
          vault.walrusReveal = await this.morse.publishPublicEntry(
            CONFIG.morseCollections.grailVaults,
            `${vault.vaultId}-reveal`,
            revealPayload,
          );
        }

        // Also place the won Grail into the winner's collection so they can hold or buyback!
        const pullId = `vaultpull_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
        prizePull = {
          pullId,
          machineId: "sovereign",
          poolId: vault.vaultId,
          batchNumber: 1,
          slotIndex: 0,
          card: vault.prizeCard,
          salt: vault.salt,
          slotCommitment: vault.secretCommitment,
          entropyDigest: entropy,
          payerWallet: winner,
          ownerWallet: winner,
          packPriceUsdc: vault.fundedUsdc,
          buybackRate: 0.92,
          buybackValueUsdc: roundUsdc(vault.prizeCard.fmvUsdc * 0.92, 4),
          buybackExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          status: "OWNED",
          arcPayment: payment,
          walrusPoolSeal: vault.walrusSeal,
          walrusPullProof: vault.walrusReveal,
          createdAt: revealedAt,
        };
        state.pulls.unshift(prizePull);
      }

      try {
        await this.repo.saveVaultContribution({
          vault,
          txHash: txKey,
          consumedFor: contribId,
          prizePull,
          stateSnapshot: state,
        });
      } catch (err) {
        vault.contributions.pop();
        vault.fundedUsdc = prevFundedUsdc;
        delete state.usedTxHashes[txKey];
        if (prizePull) {
          state.pulls = state.pulls.filter((p) => p.pullId !== prizePull!.pullId);
          vault.status = "SEALED";
          vault.winnerWallet = undefined;
          vault.winningTxHash = undefined;
          vault.revealedAt = undefined;
          vault.walrusReveal = undefined;
        }
        throw err;
      }

      return this.redactVault(vault);
    } finally {
      this.inflightVaultOps.delete(vault.vaultId);
    }
  }

  async resetVault() {
    await this.ensureInitialized();
    const state = this.state!;
    if (state.activeVault.status === "REVEALED") {
      const archivedVault = state.activeVault;
      const nextActiveVault = await this.sealVaultToWalrus(this.createVault(state.archivedVaults.length + 1));
      state.archivedVaults.unshift(archivedVault);
      state.activeVault = nextActiveVault;
      try {
        await this.repo.rotateVault({
          archivedVault,
          nextActiveVault,
          stateSnapshot: state,
        });
      } catch (err) {
        state.archivedVaults.shift();
        state.activeVault = archivedVault;
        throw err;
      }
    }
    return this.redactVault(state.activeVault);
  }
}
