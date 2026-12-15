import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import {
  type CardMachineId,
  type CardTemplate,
  type CatalogStatus,
  type CollectionMeta,
  type MachineConfig,
  type MachineId,
  type RarityTier,
} from "../catalog/cards.js";
import {
  getDefaultCatalogSnapshot,
  getLiveCatalogSnapshot,
  getRegisteredCategories,
  getRegisteredCollection,
  getRegisteredCollections,
  getRegisteredMachine,
  getRegisteredMachines,
  syncCatalogRegistry,
  type CategorySummaryDTO,
  type DynamicCatalogSnapshot,
  type UpsertCollectionCatalogInput,
} from "../catalog/registry.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { PlayDeckDuelParams } from "../db/deckDuelSqlRepo.js";
import { buildPaginationMeta, parsePaginationParams } from "../db/pagination.js";
import type { ReplayVerificationResult } from "./deckDuelEngine.js";
import type {
  ActivityCategory,
  ActivityEventDTO,
  BattleCountsDTO,
  BattleDetailDTO,
  BattleFundingMode,
  BattleMode,
  BattleWinRule,
  CardFundingSource,
  CollectionFilterStatus,
  CollectionSetCountsDTO,
  CollectionSetFilter,
  CollectionSortBy,
  CollectionStatusCountsDTO,
  DailyClaimResultDTO,
  DailyStatusDTO,
  DuelDailySummaryDTO,
  DuelDeckDTO,
  DuelOpponentOfferDTO,
  DuelRecordDTO,
  DuelStandingDTO,
  GiftPackDTO,
  GiftStatus,
  LeaderboardResponseDTO,
  LeaderboardSortBy,
  MintStatus,
  OnChainVerificationDTO,
  OutboxJobType,
  OwnershipState,
  PaginationMetaDTO,
  PlayDeckDuelResultDTO,
  PublicShowcaseDTO,
  RetentionMetricsDTO,
  ShowcaseSettingsDTO,
  SlabContractInfoDTO,
  TradeOfferDTO,
  TradeStatus,
} from "../db/types.js";
import {
  JsonFileRepository,
  PostgresRepository,
  type IStateRepository,
  type OutboxDiagnosticsDTO,
  type PoolSealOutboxInput,
  type StorageHealth,
} from "../db/repository.js";
import {
  BroadcastAmbiguousError,
  resolveOnchainMachineIndex,
  VAULT_ORDER_KIND,
  type ArcPaymentProof,
  type ArcPayoutReceipt,
  type IArcUsdcService,
  type VerifyInboundPaymentOptions,
} from "./arcUsdc.js";
import type { NoncePurpose } from "../db/slabNftSqlRepo.js";
import { ArcSlabNftService, classifySlabTxError, type IArcSlabNftService } from "./arcSlabNft.js";
import {
  inferWalrusAnchorNetwork,
  type IMorseWalrusService,
  type WalrusReadVerification,
} from "./morseWalrus.js";
import {
  OutboxWorker,
  type OutboxLane,
  type OutboxWorkerOptions,
  type OutboxWorkerStatusDTO,
} from "./outboxWorker.js";
import {
  BackfillReconciler,
  type BackfillReportDTO,
  type BackfillRunOptions,
} from "./backfillReconciler.js";
import {
  assertNoMixedFundingFlags,
  assertPaymentPayerMatches,
  isValidEvmAddress,
  normalizeEvmAddress,
} from "./paymentGuards.js";
import { resolvePullFundingSource } from "./provenance.js";
import { buildBuybackAnchorPayload, buildStagedWalrusAnchor } from "./receiptPayloads.js";
import { createGrailVaultState, redactGrailVault } from "./vaultHelpers.js";
import {
  canonicalJson,
  computeLiveMachineStats,
  computeSlotCommitment,
  generateMachinePool,
  roundUsdc,
  selectVerifiableSlot,
  sha256Hex,
  verifySlotCommitment,
  type LiveMachineStats,
  type MachinePool,
  type WalrusSealAnchor,
} from "./poolEngine.js";

export function isHideLivePoolEvEnabled(): boolean {
  return String(process.env.SEALPACK_HIDE_LIVE_POOL_EV ?? "true").trim().toLowerCase() !== "false";
}

export interface PullRecord {
  pullId: string;
  machineId: CardMachineId;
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
  status: "OWNED" | "BOUGHT_BACK" | "BUYBACK_PENDING" | "TRADE_PENDING" | "WITHDRAW_PENDING" | "WITHDRAWN" | "FROZEN";
  ownershipState?: OwnershipState;
  mintStatus?: MintStatus;
  isDemoSponsored?: boolean;
  fundingSource?: CardFundingSource;
  arcPayment: ArcPaymentProof;
  vaultOrderIds?: `0x${string}`[];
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
  crateNumber?: number;
  hasSponsoredContributions?: boolean;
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
  dailyClaims?: Record<string, unknown>;
  dailyStreaks?: Record<string, unknown>;
  collectorProfiles?: Record<string, ShowcaseSettingsDTO>;
}

export interface StoreDeps {
  arc: IArcUsdcService;
  morse: IMorseWalrusService;
  slabNft?: IArcSlabNftService;
  stateFilePath?: string;
  repo?: IStateRepository;
  disableOutboxTimer?: boolean;
  networkConfig?: NetworkRuntimeConfig;
  outboxWorkerOptions?: OutboxWorkerOptions;
}

export class SealPackStore {
  private readonly netCfg: NetworkRuntimeConfig;
  private arc: IArcUsdcService;
  private morse: IMorseWalrusService;
  private slabNft: IArcSlabNftService;
  private repo: IStateRepository;
  private outboxWorker: OutboxWorker;
  private backfillReconciler: BackfillReconciler;
  private disableOutboxTimer: boolean;
  private state: PersistedState | null = null;
  private initPromise: Promise<void> | null = null;
  private catalogLoaded = false;

  private inflightTxHashes = new Set<string>();
  private inflightBuybacks = new Set<string>();
  private inflightVaultOps = new Set<string>();
  private inflightBattleOps = new Set<string>();
  private machineLocks = new Map<MachineId, Promise<unknown>>();
  private pendingWalrusAnchors = new Map<string, Promise<void>>();

  constructor(deps: StoreDeps) {
    this.netCfg = deps.networkConfig || getNetworkConfig();
    this.arc = deps.arc;
    this.morse = deps.morse;
    this.slabNft = deps.slabNft || new ArcSlabNftService(this.netCfg);
    this.disableOutboxTimer = Boolean(deps.disableOutboxTimer);
    if (deps.repo) {
      this.repo = deps.repo;
    } else if (deps.stateFilePath) {
      this.repo = new JsonFileRepository(deps.stateFilePath, this.netCfg);
    } else if (this.netCfg.storage.databaseUrl) {
      this.repo = new PostgresRepository(this.netCfg.storage.databaseUrl, this.netCfg);
    } else {
      this.repo = new JsonFileRepository(this.netCfg.storage.stateFilePath, this.netCfg);
    }

    this.outboxWorker = new OutboxWorker(
      this.repo,
      this.arc,
      this.morse,
      {
        onPullsUpdated: (pulls) => this.syncPullsIntoMemory(pulls),
        onVaultUpdated: (vault) => this.syncVaultIntoMemory(vault),
        onPoolUpdated: (pool) => this.syncPoolIntoMemory(pool),
        buildBuybackPayload: (ctx) => buildBuybackAnchorPayload(ctx, this.netCfg),
      },
      undefined,
      this.slabNft,
      this.netCfg,
      deps.outboxWorkerOptions,
    );

    this.backfillReconciler = new BackfillReconciler(
      this.repo,
      this.arc,
      this.slabNft,
      this.outboxWorker,
      this.netCfg,
      {
        buildPoolSealPayload: (pool) => this.buildPoolSealPayload(pool),
      },
    );
  }

  private syncVaultIntoMemory(vault: GrailVaultState): void {
    if (!this.state) return;
    if (this.state.activeVault.vaultId === vault.vaultId) {
      this.state.activeVault = vault;
      return;
    }
    const idx = this.state.archivedVaults.findIndex((v) => v.vaultId === vault.vaultId);
    if (idx >= 0) {
      this.state.archivedVaults[idx] = vault;
    }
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

  private syncPoolIntoMemory(pool: MachinePool): void {
    if (!this.state) return;
    const current = this.state.pools[pool.machineId];
    if (current && current.poolId === pool.poolId) {
      current.walrusSeal = {
        ...(pool.walrusSeal || current.walrusSeal),
        sealedAt: current.walrusSeal?.sealedAt || pool.walrusSeal?.sealedAt || current.createdAt,
      } as WalrusSealAnchor;
    }
    for (const pull of this.state.pulls) {
      if (
        pull.poolId === pool.poolId &&
        pool.walrusSeal &&
        (!pull.walrusPoolSeal || pull.walrusPoolSeal.mode !== "live_walrus_morse")
      ) {
        pull.walrusPoolSeal = {
          ...pool.walrusSeal,
          sealedAt: pull.walrusPoolSeal?.sealedAt || pool.walrusSeal.sealedAt,
        };
      }
    }
  }

  private kickSlabMints(cardInstanceIds: string[]): void {
    if (!this.slabNft.getContractInfo().enabled || !this.repo.claimNextOutboxJob) return;
    const ids = cardInstanceIds.slice();
    void (async () => {
      for (const id of ids) {
        const jobId = `job_nftmint_${id}`.slice(0, 120);
        try {
          await this.outboxWorker.processNextJob(jobId);
        } catch (err) {
          console.warn(`[SealPackStore] Deferred ERC-721 mint ${jobId}:`, err instanceof Error ? err.message : err);
        }
      }
    })();
  }

  private kickOutboxAnchor(keys: string[], jobId: string): void {
    if (this.outboxWorker.isWalrusCircuitOpen()) {
      return;
    }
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

  private withMachineLock<T>(machineId: MachineId, fn: () => Promise<T>): Promise<T> {
    const prev = this.machineLocks.get(machineId) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.machineLocks.set(
      machineId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  private async allocateRelayerNonce(
    txPurpose: NoncePurpose,
    entityId: string,
    toAddress: string,
  ): Promise<{ fromAddress: string; nonce?: number }> {
    const fromAddress = (this.arc.getTreasuryAddress ? this.arc.getTreasuryAddress() : "").toLowerCase();
    if (
      !this.repo.allocateTreasuryNonce ||
      !this.arc.getPendingNonce ||
      !fromAddress ||
      fromAddress === "0x0000000000000000000000000000000000000000"
    ) {
      return { fromAddress, nonce: undefined };
    }
    const onChainPendingNonce = await this.arc.getPendingNonce(fromAddress);
    const nonce = await this.repo.allocateTreasuryNonce({
      chainId: this.netCfg.arc.chainId,
      fromAddress,
      txPurpose,
      entityId,
      toAddress,
      onChainPendingNonce,
    });
    return { fromAddress, nonce };
  }

  private async markRelayerNonce(
    fromAddress: string,
    nonce: number | undefined,
    status: "CONFIRMED" | "FAILED" | "UNKNOWN",
    txHash?: string | null,
  ): Promise<void> {
    if (nonce === undefined || !this.repo.markTreasuryNonceResult) return;
    await this.repo
      .markTreasuryNonceResult({
        chainId: this.netCfg.arc.chainId,
        fromAddress,
        nonce,
        status,
        txHash,
      })
      .catch(() => {});
  }

  private async executeSponsoredPaymentUnified(amountUsdc: number, entityId: string): Promise<ArcPaymentProof> {
    const treasuryAddr = (this.arc.getTreasuryAddress ? this.arc.getTreasuryAddress() : "").toLowerCase();
    const { fromAddress, nonce } = await this.allocateRelayerNonce("SPONSORED_DEMO", entityId, treasuryAddr);
    try {
      const payment = await this.arc.executeSponsoredDemoPayment(amountUsdc, nonce);
      await this.markRelayerNonce(fromAddress, nonce, "CONFIRMED", payment.txHash);
      return payment;
    } catch (err) {
      if (err instanceof BroadcastAmbiguousError) {
        await this.markRelayerNonce(fromAddress, nonce, "UNKNOWN", err.txHash);
      } else {
        await this.markRelayerNonce(fromAddress, nonce, "FAILED");
      }
      throw err;
    }
  }

  /**
   * Reliably settles a VaultRouter escrow order (#1, #4):
   * 1. Enqueues a durable SETTLE_VAULT_ORDER outbox job so a crash or RPC glitch always retries.
   * 2. Immediately awaits on-chain settleOrder using the unified DB nonce allocator (~0.5s on Arc).
   * 3. Marks the outbox job completed on success; leaves it PENDING for background retry on transient failure.
   */
  private async settleEscrowedOrderReliable(payment: ArcPaymentProof, anchorRef: string): Promise<void> {
    if (!payment.orderId || !this.arc.settleEscrowedOrder) return;
    if (this.repo.enqueueVaultSettlementJob) {
      await this.repo.enqueueVaultSettlementJob({ orderId: payment.orderId, anchorRef }).catch(() => {});
    }
    const routerAddr = this.arc.getVaultRouterAddress?.() || payment.recipient;
    let allocated: { fromAddress: string; nonce?: number } = { fromAddress: "", nonce: undefined };
    try {
      allocated = await this.allocateRelayerNonce("VAULT_SETTLE", payment.orderId, routerAddr);
      const settled = await this.arc.settleEscrowedOrder(payment.orderId, anchorRef, allocated.nonce);
      await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "CONFIRMED", settled.txHash);
      if (this.repo.completeVaultSettlementJob) {
        await this.repo.completeVaultSettlementJob(payment.orderId).catch(() => {});
      }
    } catch (err) {
      if (err instanceof BroadcastAmbiguousError) {
        await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "UNKNOWN", err.txHash);
      } else {
        await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "FAILED");
      }
      console.warn(
        `[SealPackStore] VaultRouter settleOrder deferred to outbox (${payment.orderId}):`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  private async settleEscrowedOrderStrict(payment: ArcPaymentProof, anchorRef: string): Promise<void> {
    if (!payment.orderId || payment.sponsored || !this.arc.settleEscrowedOrder) return;
    const routerAddr = this.arc.getVaultRouterAddress?.() || payment.recipient;
    let allocated: { fromAddress: string; nonce?: number } = { fromAddress: "", nonce: undefined };
    try {
      allocated = await this.allocateRelayerNonce("VAULT_SETTLE", payment.orderId, routerAddr);
      const settled = await this.arc.settleEscrowedOrder(payment.orderId, anchorRef, allocated.nonce);
      await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "CONFIRMED", settled.txHash);
      if (this.repo.completeVaultSettlementJob) {
        await this.repo.completeVaultSettlementJob(payment.orderId).catch(() => {});
      }
    } catch (err) {
      if (err instanceof BroadcastAmbiguousError) {
        await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "UNKNOWN", err.txHash);
        if (this.arc.getEscrowedOrderStatus) {
          try {
            const st = await this.arc.getEscrowedOrderStatus(payment.orderId);
            if (st.status === 2) {
              await this.repo.completeVaultSettlementJob?.(payment.orderId).catch(() => {});
              return;
            }
          } catch {
            // fail-closed below
          }
        }
        // G1: Never strand user funds. Durable refund job resolves on-chain status:
        // status=1 -> relayerRefund, status=2 (settle actually landed) -> idempotent payout, status=3 -> no-op.
        await this.refundOrScheduleRejectedPayment(payment, `settle_ambiguous:${anchorRef}`, true).catch((qErr) => {
          console.error(
            `[SealPackStore:SECURITY_ALERT] Failed to queue refund for ambiguous settle ${payment.orderId}:`,
            qErr instanceof Error ? qErr.message : qErr,
          );
        });
        throw new Error(
          `Escrow settlement confirmation ambiguous for order ${payment.orderId} (tx ${err.txHash}); fulfillment cancelled and refund scheduled.`,
        );
      }
      await this.markRelayerNonce(allocated.fromAddress, allocated.nonce, "FAILED");
      await this.refundOrScheduleRejectedPayment(payment, `settle_failed:${anchorRef}`, false).catch(() => {});
      throw new Error(
        `Escrow settlement failed for order ${payment.orderId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async refundOrScheduleRejectedPayment(
    payment: ArcPaymentProof,
    reason: string,
    alreadySettled: boolean,
  ): Promise<void> {
    if (payment.sponsored || !payment.orderId) return;
    const orderId = payment.orderId;
    if (!alreadySettled) {
      if (!this.arc.relayerRefundOrder) return;
      try {
        if (this.arc.getEscrowedOrderStatus) {
          const st = await this.arc.getEscrowedOrderStatus(orderId);
          if (st.status !== 1) return;
        }
        const routerAddr = this.arc.getVaultRouterAddress?.() || payment.recipient;
        const alloc = await this.allocateRelayerNonce("VAULT_REFUND", orderId, routerAddr);
        try {
          const refTx = await this.arc.relayerRefundOrder(orderId, reason.slice(0, 120), alloc.nonce);
          await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "CONFIRMED", refTx.txHash);
        } catch (e) {
          if (e instanceof BroadcastAmbiguousError) {
            await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "UNKNOWN", e.txHash);
          } else {
            await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "FAILED");
          }
          throw e;
        }
      } catch (err) {
        console.warn(`[SealPackStore] Best-effort relayerRefund skipped (${orderId}):`, err instanceof Error ? err.message : err);
      }
      return;
    }

    if (this.repo.enqueueRejectedOrderRefundJob) {
      const jobId = await this.repo.enqueueRejectedOrderRefundJob({
        orderId,
        recipientWallet: payment.payer,
        amountUsdc: payment.amountUsdc,
        reason: reason.slice(0, 120),
      });
      await this.outboxWorker.processNextJob(jobId).catch((err) => {
        console.warn(`[SealPackStore] Rejected-order refund ${jobId} deferred to outbox:`, err instanceof Error ? err.message : err);
      });
    } else if (this.arc.executeBuybackPayout && payment.amountUsdc > 0) {
      if (!this.arc.getVaultRouterAddress?.()) {
        console.error(
          `[SealPackStore:SECURITY_ALERT] Refund for ${orderId} requires manual review: direct-treasury mode has no idempotent payout path.`,
        );
        return;
      }
      try {
        await this.arc.executeBuybackPayout(payment.payer, payment.amountUsdc, {
          payoutId: `rejected_refund_${orderId.toLowerCase()}`,
          walrusRevealSha256: `rejected:${orderId.toLowerCase()}`,
        });
      } catch (err) {
        console.warn(`[SealPackStore] Fallback rejected-order refund failed (${orderId}):`, err instanceof Error ? err.message : err);
      }
    }
  }

  private async assertVaultOrdersSettled(
    cardInstanceIds: string[],
    actorWallet: string,
    actionLabel: string,
  ): Promise<void> {
    const state = this.state!;
    const orderIdsToVerify = new Set<`0x${string}`>();
    const allVaults = [state.activeVault, ...(state.archivedVaults || [])].filter(Boolean);

    for (const id of cardInstanceIds) {
      const memPull = state.pulls.find((p) => p.pullId === id);
      if (memPull?.arcPayment?.orderId) {
        orderIdsToVerify.add(memPull.arcPayment.orderId.toLowerCase() as `0x${string}`);
      }
      for (const oid of memPull?.vaultOrderIds || []) {
        if (oid && /^0x[0-9a-fA-F]{64}$/.test(oid)) {
          orderIdsToVerify.add(oid.toLowerCase() as `0x${string}`);
        }
      }
      if (memPull?.poolId?.startsWith("vault_")) {
        const v = allVaults.find((x) => x.vaultId === memPull.poolId);
        for (const c of v?.contributions || []) {
          if (c.arcPayment?.orderId && /^0x[0-9a-fA-F]{64}$/.test(c.arcPayment.orderId)) {
            orderIdsToVerify.add(c.arcPayment.orderId.toLowerCase() as `0x${string}`);
          }
        }
      }
    }
    if (this.repo.getVaultOrderIdsForCards) {
      const dbOrderIds = await this.repo.getVaultOrderIdsForCards(cardInstanceIds);
      for (const oid of dbOrderIds) {
        if (oid && /^0x[0-9a-fA-F]{64}$/.test(oid)) {
          orderIdsToVerify.add(oid.toLowerCase() as `0x${string}`);
        }
      }
    }
    if (orderIdsToVerify.size === 0) return;

    const freezeOrderLocallyAndInDb = async (orderIdHex: `0x${string}`) => {
      console.error(`[SealPackStore:SECURITY_ALERT] Escrow order ${orderIdHex} is REFUNDED on-chain during ${actionLabel}; freezing cards!`);
      const res = await this.repo.freezeCardsForRefundedOrder?.({
        orderId: orderIdHex,
        reason: `Detected REFUNDED escrow order during ${actionLabel}`,
      });
      const frozenSet = new Set(res?.frozenCardInstanceIds || []);
      const vaultIdsWithOrder = new Set(
        allVaults
          .filter((v) =>
            (v.contributions || []).some((c) => c.arcPayment?.orderId?.toLowerCase() === orderIdHex),
          )
          .map((v) => v.vaultId),
      );
      for (const p of state.pulls) {
        const matches =
          frozenSet.has(p.pullId) ||
          p.arcPayment?.orderId?.toLowerCase() === orderIdHex ||
          (p.vaultOrderIds || []).some((x) => x.toLowerCase() === orderIdHex) ||
          (p.poolId && vaultIdsWithOrder.has(p.poolId));
        if (matches && p.status !== "BOUGHT_BACK" && p.status !== "WITHDRAWN") {
          p.status = "FROZEN";
          p.ownershipState = "FROZEN";
        }
      }
    };

    if (this.arc.getEscrowedOrderStatus) {
      for (const orderIdHex of orderIdsToVerify) {
        let orderSt = await this.arc.getEscrowedOrderStatus(orderIdHex);
        if (orderSt.status === 3) {
          await freezeOrderLocallyAndInDb(orderIdHex);
          throw new Error(
            `Escrow order ${orderIdHex} is not settled on-chain (REFUNDED); card(s) have been frozen and ${actionLabel} is blocked.`,
          );
        }
        if (orderSt.status === 1) {
          await this.settleEscrowedOrderReliable(
            {
              payer: actorWallet || orderSt.payer || "",
              recipient: this.arc.getVaultRouterAddress?.() || "",
              amountUsdc: 0,
              txHash: "",
              blockNumber: 0,
              blockHash: "",
              explorerUrl: "",
              sponsored: false,
              orderId: orderIdHex,
            },
            `pre-action:${orderIdHex}`,
          );
          orderSt = await this.arc.getEscrowedOrderStatus(orderIdHex);
          if (orderSt.status === 3) {
            await freezeOrderLocallyAndInDb(orderIdHex);
            throw new Error(
              `Escrow order ${orderIdHex} is not settled on-chain (REFUNDED); card(s) have been frozen and ${actionLabel} is blocked.`,
            );
          }
        }
        if (orderSt.status !== 2) {
          throw new Error(
            `Escrow order ${orderIdHex} is not settled on-chain yet (status=${orderSt.status}); ${actionLabel} is paused until settlement completes.`,
          );
        }
      }
    } else if (this.repo.hasPendingVaultSettlement) {
      const pendingOrders = await this.repo.hasPendingVaultSettlement(Array.from(orderIdsToVerify));
      for (const oid of pendingOrders) {
        const orderIdHex = oid as `0x${string}`;
        await this.settleEscrowedOrderReliable(
          {
            payer: actorWallet,
            recipient: this.arc.getVaultRouterAddress?.() || "",
            amountUsdc: 0,
            txHash: "",
            blockNumber: 0,
            blockHash: "",
            explorerUrl: "",
            sponsored: false,
            orderId: orderIdHex,
          },
          `pre-action:${orderIdHex}`,
        );
        const stillPending = await this.repo.hasPendingVaultSettlement([orderIdHex]);
        if (stillPending.length > 0) {
          throw new Error(
            `Escrow order ${orderIdHex} is not settled on-chain yet; ${actionLabel} is paused until settlement completes.`,
          );
        }
      }
    }
  }

  private async assertSlabCustodyBeforeBuyback(cardInstanceIds: string[]): Promise<void> {
    const info = this.slabNft.getContractInfo();
    if (!info.enabled || !info.vaultCustodian) return;
    const vaultLower = info.vaultCustodian.toLowerCase();

    let custodyRows: Array<{
      cardInstanceId: string;
      mintStatus: MintStatus;
      erc721Contract: string | null;
      erc721TokenId: string | null;
      ownershipState: OwnershipState;
    }> = [];

    if (this.repo.getSlabCustodyInfoForCards) {
      custodyRows = await this.repo.getSlabCustodyInfoForCards(cardInstanceIds);
    } else if (this.repo.getCardDetail && this.state) {
      for (const id of cardInstanceIds) {
        const d = await this.repo.getCardDetail(id, this.state);
        if (d) {
          custodyRows.push({
            cardInstanceId: d.cardInstanceId,
            mintStatus: d.mintStatus,
            erc721Contract: d.erc721Contract,
            erc721TokenId: d.erc721TokenId,
            ownershipState: d.ownershipState,
          });
        }
      }
    }

    for (const row of custodyRows) {
      if (row.ownershipState === "FROZEN") {
        throw new Error(`Card ${row.cardInstanceId} is frozen due to refunded escrow payment; buyback is blocked.`);
      }
      if (row.mintStatus !== "MINTED_ONCHAIN" || !row.erc721TokenId) continue;
      const onChain = await this.slabNft.verifyOnChainOwner({
        tokenId: row.erc721TokenId,
        contractAddress: row.erc721Contract || info.contractAddress || undefined,
      });
      if (onChain.burned || !onChain.onChainOwner || onChain.onChainOwner.toLowerCase() !== vaultLower) {
        throw new Error(
          `Cannot execute buyback for card ${row.cardInstanceId}: on-chain ERC-721 #${row.erc721TokenId} is no longer held by vault custodian (owner=${onChain.burned ? "burned" : onChain.onChainOwner || "unknown"}).`,
        );
      }
    }
  }

  async processOutboxOnce(opts?: { ignoreCircuitBreaker?: boolean }): Promise<number> {
    return this.outboxWorker.processAllPending(20, opts);
  }

  getOutboxWorkerStatus(): OutboxWorkerStatusDTO {
    return this.outboxWorker.getStatus();
  }

  resetWalrusCircuit(): void {
    this.outboxWorker.resetWalrusCircuit();
  }

  async runStartupRecovery(): Promise<BackfillReportDTO | null> {
    await this.ensureInitialized();
    return this.backfillReconciler.runStartupRecovery();
  }

  async getOutboxStatus(): Promise<{
    worker: OutboxWorkerStatusDTO;
    diagnostics: OutboxDiagnosticsDTO | null;
  }> {
    await this.ensureInitialized();
    const diagnostics = this.repo.getOutboxDiagnostics
      ? await this.repo.getOutboxDiagnostics()
      : null;
    return {
      worker: this.outboxWorker.getStatus(),
      diagnostics,
    };
  }

  async runBackfill(
    opts?: BackfillRunOptions & { resetWalrusCircuit?: boolean },
  ): Promise<BackfillReportDTO> {
    await this.ensureInitialized();
    if (opts?.resetWalrusCircuit) {
      this.outboxWorker.resetWalrusCircuit();
    }
    return this.backfillReconciler.runBackfill(opts);
  }

  async requeueDeadLetterJobs(params?: {
    lane?: OutboxLane;
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
    resetWalrusCircuit?: boolean;
  }): Promise<{ requeuedJobIds: string[]; status: OutboxWorkerStatusDTO }> {
    await this.ensureInitialized();
    if (params?.resetWalrusCircuit !== false) {
      this.outboxWorker.resetWalrusCircuit();
    }
    let effectiveTypes = params?.jobTypes;
    if ((!effectiveTypes || effectiveTypes.length === 0) && params?.lane) {
      effectiveTypes =
        params.lane === "arc"
          ? [
              "SETTLE_VAULT_ORDER",
              "RECONCILE_ARC_PAYOUT",
              "REFUND_GIFT_ORDER",
              "WITHDRAW_ARC_ERC721",
              "BURN_ARC_ERC721",
              "MINT_ARC_ERC721",
            ]
          : [
              "ANCHOR_WALRUS_POOL_SEAL",
              "ANCHOR_WALRUS_VAULT_SEAL",
              "ANCHOR_WALRUS_REVEAL",
              "ANCHOR_WALRUS_BUYBACK",
              "ANCHOR_WALRUS_BATTLE",
              "ANCHOR_WALRUS_GIFT",
              "ANCHOR_WALRUS_TRADE",
              "ANCHOR_WALRUS_VAULT_REVEAL",
            ];
    }
    const res = this.repo.requeueDeadLetterJobs
      ? await this.repo.requeueDeadLetterJobs({
          jobTypes: effectiveTypes,
          limit: params?.limit,
          includeFailClosed: params?.includeFailClosed,
        })
      : { requeuedJobIds: [] };
    return {
      requeuedJobIds: res.requeuedJobIds,
      status: this.outboxWorker.getStatus(),
    };
  }

  async getStorageHealth(): Promise<StorageHealth> {
    return this.repo.getHealth();
  }

  getRawPool() {
    return this.repo instanceof PostgresRepository ? this.repo.getRawPool() : null;
  }

  async close(): Promise<void> {
    this.backfillReconciler.stop();
    this.outboxWorker.stop();
    await this.flushPendingAnchors();
    await this.repo.close();
  }

  async flushPendingAnchors(): Promise<void> {
    while (this.pendingWalrusAnchors.size > 0) {
      await Promise.allSettled(Array.from(this.pendingWalrusAnchors.values()));
    }
  }

  private enqueueWalrusReceiptAnchor(
    keys: string | string[],
    collection: string,
    entryName: string,
    payload: unknown,
    onAnchored: (anchor: WalrusSealAnchor) => PullRecord[],
  ): WalrusSealAnchor {
    const keyList = Array.isArray(keys) ? keys : [keys];
    const staged = buildStagedWalrusAnchor(collection, entryName, payload, this.netCfg);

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

  private buildPoolSealPayload(pool: MachinePool): Record<string, unknown> {
    return {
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
  }

  private stagePoolForAsyncSeal(pool: MachinePool): PoolSealOutboxInput {
    const collection = this.netCfg.morse.collections.packPools;
    const entryName = `${pool.poolId}`;
    const sealPayload = this.buildPoolSealPayload(pool);
    const staged = buildStagedWalrusAnchor(collection, entryName, sealPayload, this.netCfg);
    // Use pool.createdAt so sealedBeforePayment remains true once Walrus anchors in background
    staged.sealedAt = pool.createdAt;
    pool.walrusSeal = staged;
    return {
      jobId: `job_walpool_${pool.poolId}`.slice(0, 120),
      idempotencyKey: `walrus_pool_seal:${pool.poolId}`,
      machineId: pool.machineId,
      poolId: pool.poolId,
      collection,
      entryName,
      receiptContentSha256: staged.contentSha256,
      sealPayload,
    };
  }

  private async sealPoolToWalrus(pool: MachinePool): Promise<MachinePool> {
    const sealPayload = this.buildPoolSealPayload(pool);
    pool.walrusSeal = await this.morse.sealEntry(
      this.netCfg.morse.collections.packPools,
      `${pool.poolId}`,
      sealPayload,
    );
    return pool;
  }

  private async sealVaultToWalrus(vault: GrailVaultState): Promise<GrailVaultState> {
    vault.walrusSeal = await this.morse.sealEntry(
      this.netCfg.morse.collections.grailVaults,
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

  async refreshCatalog(): Promise<DynamicCatalogSnapshot> {
    const snap = this.repo.loadCatalogSnapshot
      ? await this.repo.loadCatalogSnapshot()
      : getDefaultCatalogSnapshot();
    syncCatalogRegistry(snap);
    this.catalogLoaded = true;
    return getLiveCatalogSnapshot();
  }

  private async initializePoolForMachine(machine: MachineConfig, batchNumber = 1): Promise<MachinePool> {
    const candidate = generateMachinePool(machine.id, batchNumber, machine);
    if (this.repo.claimNextOutboxJob) {
      const poolSealOutbox = this.stagePoolForAsyncSeal(candidate);
      this.state!.pools[machine.id] = candidate;
      this.state!.batchCounters[machine.id] = batchNumber;
      await this.repo.savePool(candidate, this.state!, poolSealOutbox);
      this.kickOutboxAnchor([`pool:${candidate.poolId}`], poolSealOutbox.jobId);
      return candidate;
    }
    const fresh = await this.sealPoolToWalrus(candidate);
    this.state!.pools[machine.id] = fresh;
    this.state!.batchCounters[machine.id] = batchNumber;
    await this.repo.savePool(fresh, this.state!);
    return fresh;
  }

  async ensureInitialized(): Promise<void> {
    if (this.state) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await this.repo.init();
      const catalog = await this.refreshCatalog();
      const activeMachines = catalog.machines.filter((m) => m.status === "ACTIVE");
      const activeIds = activeMachines.map((m) => m.id);
      const loaded = await this.repo.loadState(activeIds);
      if (loaded && loaded.pools && Object.keys(loaded.pools).length > 0) {
        this.state = loaded;
        // Initialize batch-1 pools for any newly activated DB machines that lack a pool yet
        for (const m of activeMachines) {
          if (!this.state.pools[m.id]) {
            await this.initializePoolForMachine(m, 1);
          }
        }
        if (this.repo.kind === "postgres" && !this.disableOutboxTimer) {
          this.outboxWorker.start(3000);
          this.backfillReconciler.start(5 * 60_000);
        }
        return;
      }

      const pools: Record<MachineId, MachinePool> = {};
      const batchCounters: Record<MachineId, number> = {};
      for (const m of activeMachines) {
        pools[m.id] = await this.sealPoolToWalrus(generateMachinePool(m.id, 1, m));
        batchCounters[m.id] = 1;
      }
      const initialVault = await this.sealVaultToWalrus(createGrailVaultState(1));

      this.state = {
        version: 1,
        pools,
        batchCounters,
        usedTxHashes: {},
        pulls: [],
        activeVault: initialVault,
        archivedVaults: [],
      };
      await this.repo.saveFullState(this.state);
      if (this.repo.kind === "postgres" && !this.disableOutboxTimer) {
        this.outboxWorker.start(3000);
        this.backfillReconciler.start(5 * 60_000);
      }
    })();

    try {
      await this.initPromise;
    } finally {
      this.initPromise = null;
    }
  }

  private async ensurePoolRestockedUnlocked(machineId: MachineId): Promise<MachinePool> {
    await this.ensureInitialized();
    const state = this.state!;
    const machine = getRegisteredMachine(machineId);
    if (!machine) throw new Error(`Unknown machine: ${machineId}`);
    const current = state.pools[machineId];
    if (current && current.slots.some((s) => !s.opened)) return current;

    if (machine.maxBatches && current && current.batchNumber >= machine.maxBatches) {
      throw new Error(`Machine "${machine.id}" has reached its max batch limit (${machine.maxBatches}) and is sold out.`);
    }

    const nextBatch = (state.batchCounters[machineId] || (current?.batchNumber ?? 0)) + 1;
    state.batchCounters[machineId] = nextBatch;
    const candidate = generateMachinePool(machineId, nextBatch, machine);
    if (this.repo.claimNextOutboxJob) {
      const poolSealOutbox = this.stagePoolForAsyncSeal(candidate);
      state.pools[machineId] = candidate;
      await this.repo.savePool(candidate, state, poolSealOutbox);
      this.kickOutboxAnchor([`pool:${candidate.poolId}`], poolSealOutbox.jobId);
      return candidate;
    }
    const fresh = await this.sealPoolToWalrus(candidate);
    state.pools[machineId] = fresh;
    await this.repo.savePool(fresh, state);
    return fresh;
  }

  private async ensurePoolRestocked(machineId: MachineId): Promise<MachinePool> {
    return this.withMachineLock(machineId, () => this.ensurePoolRestockedUnlocked(machineId));
  }

  private async preparePoolsForAtomicDraw(
    machineId: MachineId,
    neededSlots: number,
  ): Promise<{
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }> {
    return this.withMachineLock(machineId, async () => {
      await this.ensureInitialized();
      const state = this.state!;
      const machine = getRegisteredMachine(machineId);
      if (!machine) throw new Error(`Unknown machine: ${machineId}`);
      if (this.repo.getPoolSnapshot) {
        const dbPool = await this.repo.getPoolSnapshot(machineId);
        if (dbPool) {
          state.pools[machineId] = dbPool;
          state.batchCounters[machineId] = Math.max(state.batchCounters[machineId] || 1, dbPool.batchNumber);
        }
      }
      let current = state.pools[machineId];
      if (!current) {
        current = await this.initializePoolForMachine(machine, 1);
      }
      const remainingCount = current.slots.filter((s) => !s.opened).length;
      if (remainingCount >= neededSlots) {
        return { activePool: current };
      }

      if (machine.maxBatches && current.batchNumber >= machine.maxBatches) {
        throw new Error(
          `Machine "${machine.id}" only has ${remainingCount} remaining slot(s) and reached max batches (${machine.maxBatches}).`,
        );
      }

      // M1: Prepare overflowPool WITHOUT discarding or replacing activePool's remaining slots.
      const nextBatch = (state.batchCounters[machineId] || 1) + 1;
      state.batchCounters[machineId] = nextBatch;
      const candidate = generateMachinePool(machineId, nextBatch, machine);
      if (this.repo.claimNextOutboxJob) {
        const overflowPoolSealOutbox = this.stagePoolForAsyncSeal(candidate);
        return { activePool: current, overflowPool: candidate, overflowPoolSealOutbox };
      }
      const fresh = await this.sealPoolToWalrus(candidate);
      return { activePool: current, overflowPool: fresh };
    });
  }

  static sanitizePublicMachineStats(machine: MachineConfig, stats: LiveMachineStats): LiveMachineStats {
    const hideLivePoolStats =
      stats.remainingCount > 0 && (isHideLivePoolEvEnabled() || stats.remainingCount <= 25);
    if (!hideLivePoolStats) {
      return {
        ...stats,
        blindStats: false,
        liveEvUsdc: roundUsdc(stats.liveEvUsdc, 3),
        liveBuybackEvUsdc: roundUsdc(stats.liveBuybackEvUsdc, 3),
      };
    }
    return {
      ...stats,
      blindStats: true,
      liveEvUsdc: roundUsdc(stats.baseEvUsdc, 3),
      liveBuybackEvUsdc: roundUsdc(stats.baseEvUsdc * machine.buybackRate, 3),
      odds: stats.odds.map((row) => ({
        ...row,
        liveProbabilityPct: row.baseProbabilityPct,
        remainingSlots: row.baseSlots,
      })),
      chaseCards: stats.chaseCards.map((entry) => ({
        ...entry,
        remainingCopies: 0,
      })),
    };
  }

  getCategoriesSummary(opts?: { includeDraft?: boolean }): CategorySummaryDTO[] {
    return getRegisteredCategories(opts);
  }

  async getCollectionsSummary(opts?: {
    includeDraft?: boolean;
    includeArchived?: boolean;
    category?: string;
  }): Promise<CollectionMeta[]> {
    await this.ensureInitialized();
    return getRegisteredCollections(opts);
  }

  async getMachinesSummary(opts?: {
    category?: string;
    includeDraft?: boolean;
    includeArchived?: boolean;
  }): Promise<Array<{ config: MachineConfig; stats: LiveMachineStats; walrusSeal?: WalrusSealAnchor; merkleRoot: string }>> {
    await this.ensureInitialized();
    const state = this.state!;
    const activeMachines = getRegisteredMachines(opts);
    const out: Array<{ config: MachineConfig; stats: LiveMachineStats; walrusSeal?: WalrusSealAnchor; merkleRoot: string }> = [];
    for (const machine of activeMachines) {
      let pool = state.pools[machine.id];
      if (!pool && machine.status === "ACTIVE") {
        pool = await this.initializePoolForMachine(machine, 1);
      }
      if (!pool) continue;
      const rawStats = computeLiveMachineStats(machine, pool);
      out.push({
        config: machine,
        stats: SealPackStore.sanitizePublicMachineStats(machine, rawStats),
        walrusSeal: pool.walrusSeal,
        merkleRoot: pool.merkleRoot,
      });
    }
    return out;
  }

  async getCatalogAdminSnapshot(): Promise<DynamicCatalogSnapshot & { categories: CategorySummaryDTO[]; catalogLoaded: boolean }> {
    await this.ensureInitialized();
    await this.refreshCatalog();
    const snap = getLiveCatalogSnapshot();
    return {
      ...snap,
      categories: getRegisteredCategories({ includeDraft: true }),
      catalogLoaded: this.catalogLoaded,
    };
  }

  async upsertCollectionCatalog(input: UpsertCollectionCatalogInput): Promise<{
    collection: CollectionMeta;
    machine: MachineConfig | null;
    cards: CardTemplate[];
    poolInitialized: boolean;
    onchainSetupHint: string | null;
  }> {
    if (!this.repo.upsertCollectionCatalog) {
      throw new Error("Catalog persistence is not supported by the active repository.");
    }
    await this.ensureInitialized();
    const saved = await this.repo.upsertCollectionCatalog(input);
    await this.refreshCatalog();

    let poolInitialized = false;
    let onchainSetupHint: string | null = null;
    if (saved.machine) {
      const registered = getRegisteredMachine(saved.machine.id) ?? saved.machine;
      if (registered.status === "ACTIVE" && !this.state!.pools[registered.id]) {
        await this.initializePoolForMachine(registered, 1);
        poolInitialized = true;
      }
      if (registered.onchainMachineId >= 3) {
        const priceAtomic = BigInt(Math.round(registered.packPriceUsdc * 1_000_000)).toString();
        onchainSetupHint = `If SealPackVaultRouter is active on-chain, call setMachinePrice(${registered.onchainMachineId}, ${priceAtomic}) before live router purchases.`;
      }
    }

    return {
      ...saved,
      poolInitialized,
      onchainSetupHint,
    };
  }

  async setMachineStatus(
    machineId: string,
    status: CatalogStatus,
  ): Promise<{ machine: MachineConfig; poolInitialized: boolean }> {
    if (!this.repo.updateMachineStatus) {
      throw new Error("Catalog persistence is not supported by the active repository.");
    }
    await this.ensureInitialized();
    const updated = await this.repo.updateMachineStatus(machineId, status);
    if (!updated) {
      throw new Error(`Unknown machine: ${machineId}`);
    }
    await this.refreshCatalog();
    const registered = getRegisteredMachine(updated.id) ?? updated;
    let poolInitialized = false;
    if (registered.status === "ACTIVE" && !this.state!.pools[registered.id]) {
      await this.initializePoolForMachine(registered, 1);
      poolInitialized = true;
    }
    return { machine: registered, poolInitialized };
  }

  async getMachineManifest(machineId: MachineId) {
    await this.ensureInitialized();
    const machine = getRegisteredMachine(machineId);
    if (!machine) throw new Error(`Unknown machine: ${machineId}`);
    const pool = this.state!.pools[machine.id];
    if (!pool) throw new Error(`Active pool not initialized for machine: ${machineId}`);
    const hideActiveSlotRefs = isHideLivePoolEvEnabled() && pool.slots.some((s) => !s.opened);
    return {
      poolId: pool.poolId,
      machineId: pool.machineId,
      batchNumber: pool.batchNumber,
      merkleRoot: pool.merkleRoot,
      createdAt: pool.createdAt,
      walrusSeal: pool.walrusSeal,
      // Strictly redacted: unopened slots reveal ONLY commitment; active pools hide pullId/openedAt
      slots: pool.slots.map((s) => ({
        slotIndex: s.slotIndex,
        opened: s.opened,
        commitment: s.commitment,
        openedAt: hideActiveSlotRefs ? undefined : s.openedAt,
        pullId: hideActiveSlotRefs ? undefined : s.pullId,
      })),
    };
  }

  /**
   * Read-only aggregated distribution of remaining unopened cards for EV/odds analytics.
   * Never exposes slotIndex or salt so pre-sealed pool fairness is preserved.
   */
  async getRemainingCardDistribution(machineId: MachineId): Promise<
    Array<{
      cardId: string;
      name: string;
      rarity: RarityTier;
      fmvUsdc: number;
      remainingCopies: number;
    }>
  > {
    await this.ensureInitialized();
    const machine = getRegisteredMachine(machineId);
    if (!machine) throw new Error(`Unknown machine: ${machineId}`);
    const pool = this.state!.pools[machine.id];
    if (!pool) return [];
    const counts = new Map<string, number>();
    for (const slot of pool.slots) {
      if (!slot.opened) {
        counts.set(slot.card.id, (counts.get(slot.card.id) || 0) + 1);
      }
    }
    return machine.cards.map((card) => ({
      cardId: card.id,
      name: card.name,
      rarity: card.rarity,
      fmvUsdc: card.fmvUsdc,
      remainingCopies: counts.get(card.id) || 0,
    }));
  }

  private sortPullsDramaOrder(pulls: PullRecord[]): PullRecord[] {
    const RARITY_RANK: Record<CardTemplate["rarity"], number> = {
      common: 0,
      uncommon: 1,
      rare: 2,
      epic: 3,
      mythic: 4,
    };
    return pulls.sort((a, b) => {
      const rankDiff = RARITY_RANK[a.card.rarity] - RARITY_RANK[b.card.rarity];
      if (rankDiff !== 0) return rankDiff;
      const fmvDiff = a.card.fmvUsdc - b.card.fmvUsdc;
      if (fmvDiff !== 0) return fmvDiff;
      return a.pullId < b.pullId ? -1 : a.pullId > b.pullId ? 1 : 0;
    });
  }

  private async tryRecoverRedeemedRip(
    txKey: string,
    cleanWallet: string,
    machine: MachineConfig,
  ): Promise<{
    pull: PullRecord;
    pulls: PullRecord[];
    bestPull: PullRecord;
    machineStats: LiveMachineStats;
    recovered: boolean;
  } | null> {
    const state = this.state!;
    const normalizedKey = txKey.trim().toLowerCase();
    let matched = state.pulls.filter((p) => p.arcPayment?.txHash?.toLowerCase() === normalizedKey);
    if (matched.length === 0 && this.repo.getPullsByArcTxHash) {
      matched = await this.repo.getPullsByArcTxHash(normalizedKey);
    }
    if (matched.length === 0) return null;

    const walletLower = cleanWallet.toLowerCase();
    if (matched.some((p) => p.isDemoSponsored)) return null;
    if (!matched.every((p) => (p.payerWallet || p.ownerWallet || "").toLowerCase() === walletLower)) {
      return null;
    }
    if (matched[0].machineId !== machine.id) {
      return null;
    }

    const sorted = this.sortPullsDramaOrder(matched.slice());
    const bestPull = sorted[sorted.length - 1];
    const activePool = state.pools[machine.id];
    return {
      pull: bestPull,
      pulls: sorted,
      bestPull,
      machineStats: SealPackStore.sanitizePublicMachineStats(machine, computeLiveMachineStats(machine, activePool)),
      recovered: true,
    };
  }

  async ripPack(params: {
    machineId: MachineId;
    playerWallet: string;
    txHash?: string;
    quantity?: number;
    turboAutoBuyback?: boolean;
    demoSponsored?: boolean;
    allowIdempotentRecovery?: boolean;
  }): Promise<{
    pull: PullRecord;
    pulls: PullRecord[];
    bestPull: PullRecord;
    machineStats: LiveMachineStats;
    recovered?: boolean;
  }> {
    await this.ensureInitialized();
    const machine = getRegisteredMachine(params.machineId);
    if (!machine) throw new Error(`Unknown machine '${params.machineId}'.`);
    if (machine.status !== "ACTIVE") {
      throw new Error(`Machine '${machine.id}' is currently ${machine.status} and cannot be opened.`);
    }

    const qtyRaw = params.quantity === undefined ? 1 : Number(params.quantity);
    if (qtyRaw !== 1 && qtyRaw !== 3 && qtyRaw !== 5) {
      throw new Error("Pack quantity must be 1, 3, or 5.");
    }
    const quantity = qtyRaw as 1 | 3 | 5;
    const totalPriceUsdc = roundUsdc(machine.packPriceUsdc * quantity, 6);

    const cleanWallet = normalizeEvmAddress(
      params.playerWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    const state = this.state!;

    assertNoMixedFundingFlags(params.txHash, params.demoSponsored);

    let payment: ArcPaymentProof;
    if (params.demoSponsored) {
      payment = await this.executeSponsoredPaymentUnified(totalPriceUsdc, `rip:${machine.id}:${Date.now()}`);
    } else if (params.txHash) {
      const normalizedTx = params.txHash.trim().toLowerCase();
      if (params.allowIdempotentRecovery) {
        const earlyRecovered = await this.tryRecoverRedeemedRip(normalizedTx, cleanWallet, machine);
        if (earlyRecovered) return earlyRecovered;
      }
      if (state.usedTxHashes[normalizedTx]) {
        throw new Error(`Arc transaction ${normalizedTx} was already redeemed for ${state.usedTxHashes[normalizedTx]}.`);
      }
      if (this.inflightTxHashes.has(normalizedTx)) {
        throw new Error("This Arc transaction is already being processed.");
      }
      this.inflightTxHashes.add(normalizedTx);
      try {
        payment = await this.arc.verifyInboundPayment(normalizedTx, totalPriceUsdc, cleanWallet, {
          expectedKind: VAULT_ORDER_KIND.PACK_OPEN,
          expectedMachineId: resolveOnchainMachineIndex(machine.id),
          expectedPackCount: quantity,
        });
        assertPaymentPayerMatches(payment, cleanWallet);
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
        if (params.allowIdempotentRecovery) {
          const recovered = await this.tryRecoverRedeemedRip(txKey, cleanWallet, machine);
          if (recovered) return recovered;
        }
        throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
      }

      // H1: Settle VaultRouter escrow on-chain BEFORE revealing cards or writing DB
      let settledBeforeFulfill = false;
      if (payment.orderId && !payment.sponsored && this.arc.settleEscrowedOrder) {
        await this.settleEscrowedOrderStrict(payment, `rip:${machine.id}:${txKey}`);
        settledBeforeFulfill = true;
      }

      const now = new Date().toISOString();
      const buybackExpiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
      let ripCommitResult;
      try {
        ripCommitResult =
        await this.withMachineLock(machine.id, async () => {
          for (let attempt = 0; attempt < 3; attempt++) {
            if (this.repo.getPoolSnapshot) {
              const dbPool = await this.repo.getPoolSnapshot(machine.id);
              if (dbPool) {
                state.pools[machine.id] = dbPool;
                state.batchCounters[machine.id] = Math.max(state.batchCounters[machine.id] || 1, dbPool.batchNumber);
              }
            }

            const localPulls: PullRecord[] = [];
            const pendingReceiptItems: Array<{ pull: PullRecord; payload: Record<string, unknown> }> = [];
            const touchedSlots: Array<{ pool: MachinePool; slotIndex: number }> = [];
            const touchedPoolsMap = new Map<string, MachinePool>();

            for (let i = 0; i < quantity; i++) {
              const pool = await this.ensurePoolRestockedUnlocked(machine.id);
              const pullCreatedAt = Date.parse(pool.createdAt) > Date.parse(now) ? pool.createdAt : now;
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
              const buybackValueUsdc = payment.sponsored ? 0 : roundUsdc(chosen.card.fmvUsdc * machine.buybackRate, 4);
              const cardFundingSource: CardFundingSource = payment.sponsored ? "SPONSORED_DEMO" : "REAL_USDC";

              chosen.opened = true;
              chosen.openedAt = pullCreatedAt;
              chosen.pullId = pullId;
              touchedSlots.push({ pool, slotIndex });
              touchedPoolsMap.set(pool.poolId, pool);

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
                revealedAt: pullCreatedAt,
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
                isDemoSponsored: payment.sponsored,
                fundingSource: cardFundingSource,
                arcPayment: payment,
                walrusPoolSeal: pool.walrusSeal,
                createdAt: pullCreatedAt,
              };

              pendingReceiptItems.push({ pull, payload: walrusReceiptPayload });
              localPulls.push(pull);
              state.pulls.unshift(pull);
            }

            // Put the highest-rarity / highest-FMV card last for dramatic video finale
            this.sortPullsDramaOrder(localPulls);

            const entryName =
              localPulls.length === 1
                ? pendingReceiptItems[0].pull.pullId
                : `combo_${machine.id}_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
            const receiptPayload =
              localPulls.length === 1
                ? pendingReceiptItems[0].payload
                : {
                    schema: "sealpack.combo-pull-receipt.v1",
                    comboId: entryName,
                    machineId: machine.id,
                    quantity,
                    arcTxHash: payment.txHash,
                    arcBlockHash: payment.blockHash,
                    arcBlockNumber: payment.blockNumber,
                    payerWallet: payment.sponsored ? cleanWallet : payment.payer,
                    revealedAt: now,
                    pulls: pendingReceiptItems.map((item) => item.payload),
                  };

            const stagedAnchor = buildStagedWalrusAnchor(
              this.netCfg.morse.collections.packPulls,
              entryName,
              receiptPayload,
              this.netCfg,
            );
            for (const p of localPulls) {
              p.walrusPullProof = stagedAnchor;
            }

            const consumedFor = localPulls.map((p) => p.pullId).join(",");
            state.usedTxHashes[txKey] = consumedFor;

            const jobId = `job_walrev_${entryName}`;

            try {
              await this.repo.saveRipResult({
                pool: state.pools[machine.id],
                pulls: localPulls,
                txHash: txKey,
                consumedFor,
                stateSnapshot: state,
                revealOutbox: {
                  jobId,
                  idempotencyKey: `walrus_reveal:${entryName}`,
                  collection: this.netCfg.morse.collections.packPulls,
                  entryName,
                  receiptContentSha256: stagedAnchor.contentSha256,
                  receiptPayload: receiptPayload as Record<string, unknown>,
                },
                vaultSettlementOutbox: undefined,
              });
              // If combo rollover touched an earlier pool before creating fresh batch, persist its opened slots too
              for (const touchedPool of touchedPoolsMap.values()) {
                if (touchedPool.poolId !== state.pools[machine.id].poolId) {
                  await this.repo.savePool(touchedPool, state).catch(() => {});
                }
              }
            } catch (err) {
              // Keep in-memory state consistent if DB transaction rolls back
              for (const item of touchedSlots) {
                const slot = item.pool.slots[item.slotIndex];
                slot.opened = false;
                slot.openedAt = undefined;
                slot.pullId = undefined;
              }
              const batchSet = new Set(localPulls.map((p) => p.pullId));
              state.pulls = state.pulls.filter((p) => !batchSet.has(p.pullId));
              delete state.usedTxHashes[txKey];

              const errMsg = err instanceof Error ? err.message : String(err);
              const isTxConflict =
                /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(errMsg) &&
                /duplicate|23505|unique|already/i.test(errMsg);
              if (isTxConflict && params.allowIdempotentRecovery) {
                const recovered = await this.tryRecoverRedeemedRip(txKey, cleanWallet, machine);
                if (recovered) {
                  return {
                    batchPulls: recovered.pulls,
                    comboEntryName: entryName,
                    comboReceiptPayload: receiptPayload,
                    initialStagedAnchor: stagedAnchor,
                    revealJobId: jobId,
                    recoveredResult: recovered,
                  };
                }
              }
              const isSlotCollision =
                Boolean(this.repo.getPoolSnapshot) &&
                !/txHash|used_tx|arc_tx/i.test(errMsg) &&
                /slot|pool|already opened|duplicate key|23505|unique/i.test(errMsg);
              if (isSlotCollision && attempt < 2) {
                continue;
              }
              throw err;
            }

            return {
              batchPulls: localPulls,
              comboEntryName: entryName,
              comboReceiptPayload: receiptPayload,
              initialStagedAnchor: stagedAnchor,
              revealJobId: jobId,
              recoveredResult: null as {
                pull: PullRecord;
                pulls: PullRecord[];
                bestPull: PullRecord;
                machineStats: LiveMachineStats;
                recovered: boolean;
              } | null,
            };
          }
          throw new Error("Pack draw exhausted pool slot retries due to concurrent draws. Please retry.");
        });
      } catch (commitErr) {
        const msg = commitErr instanceof Error ? commitErr.message : String(commitErr);
        const isReplayErr = /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(msg);
        if (settledBeforeFulfill && !isReplayErr) {
          await this.refundOrScheduleRejectedPayment(payment, `rip_db_failed:${machine.id}`, true).catch(() => {});
        }
        throw commitErr;
      }
      const { batchPulls, comboEntryName, comboReceiptPayload, initialStagedAnchor, revealJobId, recoveredResult } =
        ripCommitResult;

      if (recoveredResult) {
        return recoveredResult;
      }

      if (this.repo.claimNextOutboxJob) {
        this.kickOutboxAnchor(
          batchPulls.map((p) => p.pullId),
          revealJobId,
        );
        if (!this.disableOutboxTimer && this.slabNft.getContractInfo().enabled) {
          this.kickSlabMints(batchPulls.map((p) => p.pullId));
        }
      } else {
        this.enqueueWalrusReceiptAnchor(
          batchPulls.map((p) => p.pullId),
          this.netCfg.morse.collections.packPulls,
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

      void initialStagedAnchor;
      if (params.turboAutoBuyback && !payment.sponsored) {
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
        machineStats: SealPackStore.sanitizePublicMachineStats(machine, computeLiveMachineStats(machine, activePool)),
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
    const cleanWallet = normalizeEvmAddress(params.playerWallet, "Valid recipient wallet address is required.");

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
      await this.assertVaultOrdersSettled(uniqueIds, cleanWallet, "Instant Buyback");
      await this.assertSlabCustodyBeforeBuyback(uniqueIds);

      // Hardened 2-phase DB + Arc buyback pipeline (never calls Arc/Walrus inside DB TX)
      if (
        this.repo.reserveBuybackBatch &&
        this.repo.finalizePayoutConfirmed &&
        this.repo.finalizePayoutFailed
      ) {
        const fromAddress = (this.arc.getTreasuryAddress ? this.arc.getTreasuryAddress() : "0x0000000000000000000000000000000000000000").toLowerCase();
        // Never silently fall back to nonce 0 on RPC failure (#4)
        const onChainPendingNonce = this.arc.getPendingNonce
          ? await this.arc.getPendingNonce(fromAddress)
          : 0;
        const idempotencyKey = `bb:${cleanWallet.toLowerCase()}:${uniqueIds.slice().sort().join(",")}:${Date.now().toString(36)}:${randomBytes(3).toString("hex")}`;

        const reserved = await this.repo.reserveBuybackBatch({
          pullIds: uniqueIds,
          playerWallet: cleanWallet,
          idempotencyKey,
          chainId: this.netCfg.arc.chainId,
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
              payoutId: reserved.payoutId,
              walrusRevealSha256: reserved.payoutId,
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
            buildBuybackPayload: (ctx) => buildBuybackAnchorPayload(ctx, this.netCfg),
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

        // Legacy mock fallback (when test mock only provides executeBuybackPayout) — L1 deterministic payoutId
        let payout: ArcPayoutReceipt;
        try {
          payout = await this.arc.executeBuybackPayout(cleanWallet, reserved.totalPayoutUsdc, {
            payoutId: reserved.payoutId,
            walrusRevealSha256: reserved.payoutId,
            nonce: reserved.nonce,
          });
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
          buildBuybackPayload: (ctx) => buildBuybackAnchorPayload(ctx, this.netCfg),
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
        if (pull.status === "FROZEN" || pull.ownershipState === "FROZEN") {
          throw new Error(`Card ${pull.pullId} is frozen due to refunded escrow payment; buyback is blocked.`);
        }
        if (pull.status === "BOUGHT_BACK") {
          throw new Error(`Card ${pull.pullId} has already been bought back for USDC.`);
        }
        if (pull.ownerWallet.toLowerCase() !== cleanWallet.toLowerCase()) {
          throw new Error("Only the card owner wallet can claim Instant Buyback.");
        }
        const isVault = pull.poolId.startsWith("vault_");
        const explicitSponsored = pull.isDemoSponsored === true || pull.arcPayment?.sponsored === true;
        const fundingSource = resolvePullFundingSource(pull);
        if (fundingSource !== "REAL_USDC") {
          throw new Error(
            `Card ${pull.pullId} (funding_source=${fundingSource}) is ineligible for real USDC buyback.`,
          );
        }
        if ((isVault && explicitSponsored) || pull.buybackValueUsdc <= 0) {
          throw new Error(`Card ${pull.pullId} is collectible-only and ineligible for USDC buyback.`);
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
      const deterministicFallbackId = `bb_legacy_${sha256Hex(uniqueIds.slice().sort().join(",")).slice(0, 24)}`;
      const payout = await this.arc.executeBuybackPayout(cleanWallet, totalPayoutUsdc, {
        payoutId: deterministicFallbackId,
        walrusRevealSha256: deterministicFallbackId,
      });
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

      const stagedBuybackAnchor = buildStagedWalrusAnchor(
        this.netCfg.morse.collections.packPulls,
        batchBuybackKey,
        buybackPayload,
        this.netCfg,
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
        this.netCfg.morse.collections.packPulls,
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

  private static redactCollectionPull(p: PullRecord): PullRecord {
    return {
      ...p,
      salt: "",
      payerWallet: p.ownerWallet,
      buybackValueUsdc: 0,
      boughtBackAt: undefined,
      arcBuyback: undefined,
      walrusBuybackProof: undefined,
      arcPayment: {
        payer: "",
        recipient: "",
        amountUsdc: 0,
        txHash: "",
        blockNumber: 0,
        blockHash: "",
        explorerUrl: "",
        sponsored: p.arcPayment.sponsored,
      },
    };
  }

  async getCollection(
    wallet: string,
    opts?: {
      includeHistorical?: boolean;
      page?: unknown;
      pageSize?: unknown;
      limit?: unknown;
      offset?: unknown;
      status?: unknown;
      set?: unknown;
      rarity?: unknown;
      sortBy?: unknown;
    },
  ): Promise<{
    wallet: string;
    totalOwned: number;
    totalItems: number;
    totalPortfolioFmvUsdc: number;
    totalBuybackValueUsdc: number;
    setCounts: CollectionSetCountsDTO;
    statusCounts: CollectionStatusCountsDTO;
    items: PullRecord[];
    pagination: PaginationMetaDTO;
  }> {
    await this.ensureInitialized();
    const target = normalizeEvmAddress(
      wallet,
      "Valid EVM wallet address (0x...) is required.",
    ).toLowerCase();
    const includeHistorical = opts?.includeHistorical !== false;

    const rawStatus = typeof opts?.status === "string" ? opts.status.trim().toUpperCase() : "ALL";
    const statusFilter: CollectionFilterStatus =
      !includeHistorical
        ? "OWNED"
        : rawStatus === "OWNED" || rawStatus === "BOUGHT_BACK"
          ? rawStatus
          : "ALL";
    const rawSet = typeof opts?.set === "string" ? opts.set.trim().toLowerCase() : "all";
    const setFilter: CollectionSetFilter =
      rawSet &&
      rawSet !== "all" &&
      (rawSet === "daily_capsule" ||
        Boolean(getRegisteredCollection(rawSet)) ||
        Boolean(getRegisteredMachine(rawSet)))
        ? rawSet
        : "all";
    const rawRarity = typeof opts?.rarity === "string" ? opts.rarity.trim().toLowerCase() : "all";
    const rarityFilter: "all" | RarityTier =
      rawRarity === "common" ||
      rawRarity === "uncommon" ||
      rawRarity === "rare" ||
      rawRarity === "epic" ||
      rawRarity === "mythic"
        ? rawRarity
        : "all";
    const rawSort = typeof opts?.sortBy === "string" ? opts.sortBy.trim().toLowerCase() : "newest";
    const sortBy: CollectionSortBy =
      rawSort === "fmv-desc" || rawSort === "fmv-asc" ? rawSort : "newest";

    const parsed = parsePaginationParams(
      {
        page: opts?.page,
        pageSize: opts?.pageSize,
        limit: opts?.limit,
        offset: opts?.offset,
      },
      { defaultPageSize: 12, legacyDefaultPageSize: 1000, maxPageSize: 100 },
    );

    if (this.repo.getWalletCollectionPaged) {
      const paged = await this.repo.getWalletCollectionPaged({
        wallet: target,
        includeHistorical,
        status: statusFilter,
        set: setFilter,
        rarity: rarityFilter,
        sortBy,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      const visibleItems = includeHistorical
        ? paged.items
        : paged.items.map(SealPackStore.redactCollectionPull);
      return {
        wallet: paged.wallet,
        totalOwned: paged.totalOwned,
        totalItems: paged.totalItems,
        totalPortfolioFmvUsdc: paged.totalPortfolioFmvUsdc,
        totalBuybackValueUsdc: includeHistorical ? paged.totalBuybackValueUsdc : 0,
        setCounts: paged.setCounts,
        statusCounts: paged.statusCounts,
        items: visibleItems,
        pagination: buildPaginationMeta(paged.filteredTotal, parsed.page, parsed.pageSize),
      };
    }

    // In-memory / custom mock repo fallback
    const items = this.repo.getWalletCollection
      ? await this.repo.getWalletCollection(target)
      : this.state!.pulls.filter(
          (p) =>
            p.ownerWallet.toLowerCase() === target ||
            (p.status === "BOUGHT_BACK" && p.payerWallet.toLowerCase() === target),
        );
    const owned = items.filter((p) => p.ownerWallet.toLowerCase() === target && p.status === "OWNED");
    const boughtBack = includeHistorical ? items.filter((p) => p.status === "BOUGHT_BACK") : [];
    const baseItems = includeHistorical ? items : owned;

    const setCounts: CollectionSetCountsDTO = {
      all: baseItems.length,
      spark: baseItems.filter((i) => i.machineId === "spark").length,
      nova: baseItems.filter((i) => i.machineId === "nova").length,
      sovereign: baseItems.filter((i) => i.machineId === "sovereign").length,
      daily_capsule: baseItems.filter((i) => i.machineId === "daily_capsule").length,
    };
    for (const item of baseItems) {
      if (
        item.machineId !== "spark" &&
        item.machineId !== "nova" &&
        item.machineId !== "sovereign" &&
        item.machineId !== "daily_capsule"
      ) {
        setCounts[item.machineId] = (setCounts[item.machineId] || 0) + 1;
      }
    }
    const statusCounts: CollectionStatusCountsDTO = {
      all: baseItems.length,
      owned: owned.length,
      boughtBack: boughtBack.length,
    };

    const filtered = baseItems
      .filter((i) => {
        if (statusFilter === "OWNED") {
          return i.ownerWallet.toLowerCase() === target && i.status === "OWNED";
        }
        if (statusFilter === "BOUGHT_BACK") {
          return i.status === "BOUGHT_BACK";
        }
        return true;
      })
      .filter((i) => (setFilter === "all" ? true : i.machineId === setFilter))
      .filter((i) => (rarityFilter === "all" ? true : i.card.rarity === rarityFilter))
      .sort((a, b) => {
        if (sortBy === "fmv-desc") {
          return b.card.fmvUsdc - a.card.fmvUsdc || Date.parse(b.createdAt) - Date.parse(a.createdAt);
        }
        if (sortBy === "fmv-asc") {
          return a.card.fmvUsdc - b.card.fmvUsdc || Date.parse(b.createdAt) - Date.parse(a.createdAt);
        }
        return Date.parse(b.createdAt) - Date.parse(a.createdAt);
      });

    const pageSlice = filtered.slice(parsed.offset, parsed.offset + parsed.pageSize);
    const visibleItems = includeHistorical
      ? pageSlice
      : pageSlice.map(SealPackStore.redactCollectionPull);

    return {
      wallet: target,
      totalOwned: owned.length,
      totalItems: baseItems.length,
      totalPortfolioFmvUsdc: roundUsdc(owned.reduce((acc, p) => acc + p.card.fmvUsdc, 0), 4),
      totalBuybackValueUsdc: includeHistorical
        ? roundUsdc(
            owned.reduce((acc, p) => {
              const isReal = resolvePullFundingSource(p) === "REAL_USDC" && p.isDemoSponsored !== true;
              return isReal && p.buybackValueUsdc > 0 ? acc + p.buybackValueUsdc : acc;
            }, 0),
            4,
          )
        : 0,
      setCounts,
      statusCounts,
      items: visibleItems,
      pagination: buildPaginationMeta(filtered.length, parsed.page, parsed.pageSize),
    };
  }

  async getFeed(limit = 40): Promise<PullRecord[]> {
    const res = await this.getFeedPage({ limit });
    return res.items;
  }

  async getFeedPage(params?: {
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
    machineId?: unknown;
    walrusNetwork?: unknown;
  }): Promise<{ items: PullRecord[]; pagination: PaginationMetaDTO }> {
    await this.ensureInitialized();
    const rawMachine = typeof params?.machineId === "string" ? params.machineId.trim().toLowerCase() : "";
    const machineId =
      rawMachine && getRegisteredMachine(rawMachine)
        ? (rawMachine as MachineId)
        : undefined;
    const rawWalrusNet =
      typeof params?.walrusNetwork === "string" ? params.walrusNetwork.trim().toLowerCase() : "";
    const walrusNetwork: "mainnet" | "testnet" | "all" =
      rawWalrusNet === "mainnet" || rawWalrusNet === "testnet" ? rawWalrusNet : "all";
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 20, legacyDefaultPageSize: 40, maxPageSize: 100 },
    );

    const activePoolIds = new Set<string>();
    for (const pool of Object.values(this.state!.pools)) {
      if (pool && pool.slots.some((s) => !s.opened)) {
        activePoolIds.add(pool.poolId);
      }
    }
    const hideActiveBatchMeta = isHideLivePoolEvEnabled();
    const redactFeedPull = (pull: PullRecord): PullRecord => {
      if (hideActiveBatchMeta && activePoolIds.has(pull.poolId)) {
        return {
          ...pull,
          poolId: "",
          batchNumber: 0,
          slotIndex: -1,
          salt: "",
        };
      }
      return { ...pull, salt: "" };
    };

    if (this.repo.listGlobalPullFeed) {
      const res = await this.repo.listGlobalPullFeed({
        machineId,
        walrusNetwork,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        items: res.items.map(redactFeedPull),
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const filtered = this.state!.pulls.filter((p) => {
      if (resolvePullFundingSource(p) === "FREE_DAILY" || p.machineId === "daily_capsule") return false;
      if (machineId && p.machineId !== machineId) return false;
      if (
        p.walrusPullProof?.publicationId?.toLowerCase() === "0xmockpub" ||
        p.walrusPullProof?.blobId?.startsWith("blob-gate-") ||
        p.walrusPullProof?.suiTxDigest?.startsWith("suitx-") ||
        p.pullId.startsWith("bpull_leg_") ||
        p.pullId.startsWith("vaultpull_leg_")
      ) {
        return false;
      }
      if (walrusNetwork !== "all") {
        const inferred = inferWalrusAnchorNetwork(
          p.walrusPullProof ?? p.walrusPoolSeal,
          this.netCfg.morse.network,
        );
        if (inferred !== walrusNetwork) return false;
      }
      return true;
    });
    return {
      items: filtered.slice(parsed.offset, parsed.offset + parsed.pageSize).map(redactFeedPull),
      pagination: buildPaginationMeta(filtered.length, parsed.page, parsed.pageSize),
    };
  }

  async verifyPull(pullId: string, viewerWallet?: string): Promise<{
    verified: boolean;
    offchainPromo?: boolean;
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

    if (resolvePullFundingSource(pull) === "FREE_DAILY" || pull.machineId === "daily_capsule") {
      return {
        verified: false,
        offchainPromo: true,
        pullId: pull.pullId,
        commitmentMatch: false,
        sealedBeforePayment: false,
        walrusVerification: {
          verified: false,
          source: "offchain_promo_csprng",
          bytesLength: 0,
          actualSha256: null,
          expectedSha256: "",
          sha256Match: false,
          encrypted: false,
          payload: null,
        },
        pull,
        evidenceBoundary: {
          evidenceDisclaimer:
            "Off-chain Promo Distribution (Server CSPRNG) — Daily Capsule collectibles are not pre-sealed on Walrus.",
          revealEvidence: {
            receiptContentSha256: cardDetail?.receiptContentSha256 || "",
            walrusBlobId: null,
            walrusBlobSha256: null,
          },
          currentOwnership: {
            source: this.repo.kind === "postgres" ? "neon_vault_ledger" : "json_ledger",
            ownershipState: cardDetail?.ownershipState || pull.status,
            ownerWallet: cardDetail
              ? cardDetail.currentOwnerWallet
              : pull.status === "OWNED"
                ? pull.ownerWallet.toLowerCase()
                : null,
          },
          onChainNftOwnership: {
            mintStatus: "NONE",
            erc721Contract: null,
            erc721TokenId: null,
          },
        },
        progressionUpdated: false,
      };
    }

    const canonicalCommitmentMatch = verifySlotCommitment(
      pull.poolId,
      pull.slotIndex,
      pull.card,
      pull.salt,
      pull.slotCommitment,
    );
    const legacyVaultCommitmentMatch =
      !canonicalCommitmentMatch &&
      pull.poolId.startsWith("vault_") &&
      sha256Hex(JSON.stringify({ vaultId: pull.poolId, card: pull.card, salt: pull.salt })) === pull.slotCommitment;
    const commitmentMatch = canonicalCommitmentMatch || legacyVaultCommitmentMatch;

    const sealedAtMs = pull.walrusPoolSeal?.sealedAt ? Date.parse(pull.walrusPoolSeal.sealedAt) : 0;
    const paidAtMs = Date.parse(pull.createdAt);
    const sealedBeforePayment = sealedAtMs > 0 && sealedAtMs <= paidAtMs;

    let walrusVerification: WalrusReadVerification;
    if (pull.walrusPullProof && pull.walrusPullProof.mode === "live_walrus_morse") {
      walrusVerification = await this.morse.verifyEntryLive(
        pull.walrusPullProof.collection,
        pull.walrusPullProof.entryId,
        pull.walrusPullProof.contentSha256,
        {
          publicationId: pull.walrusPullProof.publicationId,
          publicationSlug: pull.walrusPullProof.publicationSlug,
          walrusUrl: pull.walrusPullProof.walrusUrl,
          suiTxUrl: pull.walrusPullProof.suiTxUrl,
          blobId: pull.walrusPullProof.blobId,
          suiTxDigest: pull.walrusPullProof.suiTxDigest,
        },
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

  async getBinder(wallet: string, opts?: { includeHistorical?: boolean }) {
    await this.ensureInitialized();
    const clean = normalizeEvmAddress(wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.getBinderData) {
      throw new Error("Binder repository not available.");
    }
    return this.repo.getBinderData(clean, this.state!, opts);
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

  async hasViewerClaimedVerifyXp(cardInstanceId: string, wallet: string): Promise<boolean> {
    await this.ensureInitialized();
    const clean = wallet.trim();
    if (!isValidEvmAddress(clean) || !this.repo.hasCardVerifyXp) return false;
    return this.repo.hasCardVerifyXp(cardInstanceId, clean);
  }

  async getProgression(wallet: string) {
    await this.ensureInitialized();
    const clean = normalizeEvmAddress(wallet);
    if (!this.repo.getProgressionData) {
      throw new Error("Progression repository not available.");
    }
    return this.repo.getProgressionData(clean, this.state!);
  }

  async claimMission(wallet: string, missionId: string) {
    await this.ensureInitialized();
    const clean = normalizeEvmAddress(wallet);
    if (!this.repo.claimMission) {
      throw new Error("Mission claim repository not available.");
    }
    return this.repo.claimMission({ wallet: clean, missionId, stateSnapshot: this.state! });
  }

  async equipCosmetic(wallet: string, cosmeticId: string) {
    await this.ensureInitialized();
    const clean = normalizeEvmAddress(wallet);
    if (!this.repo.equipCosmetic) {
      throw new Error("Cosmetic repository not available.");
    }
    return this.repo.equipCosmetic({ wallet: clean, cosmeticId, stateSnapshot: this.state! });
  }

  private syncBattleSettlementInMemory(
    machineId: MachineId,
    res: {
      updatedPool: MachinePool | null;
      createdPulls: PullRecord[];
      battleOutboxJobId: string | null;
      overflowPoolSealJobId?: string | null;
    },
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
    if (res.overflowPoolSealJobId && res.updatedPool && this.repo.claimNextOutboxJob) {
      this.kickOutboxAnchor([`pool:${res.updatedPool.poolId}`], res.overflowPoolSealJobId);
    }
  }

  private async verifyOrSponsorBattlePayment(params: {
    entryCostUsdc: number;
    expectedPayer: string;
    txHash?: string;
    demoSponsored?: boolean;
    verifyOptions?: VerifyInboundPaymentOptions;
    sponsorEntityId?: string;
  }): Promise<{ payment: ArcPaymentProof; txKey: string; trackedInflight: boolean }> {
    assertNoMixedFundingFlags(params.txHash, params.demoSponsored);
    const state = this.state!;
    if (params.demoSponsored) {
      const payment = await this.executeSponsoredPaymentUnified(
        params.entryCostUsdc,
        params.sponsorEntityId || `sponsored:${Date.now()}`,
      );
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
        const payment = await this.arc.verifyInboundPayment(
          normalizedTx,
          params.entryCostUsdc,
          params.expectedPayer,
          params.verifyOptions,
        );
        assertPaymentPayerMatches(payment, params.expectedPayer);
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
    await this.ensureInitialized();
    if (!this.repo.createBattle || !this.repo.getBattleDetail) {
      throw new Error("Battle repository not available (requires Postgres).");
    }
    const machine = getRegisteredMachine(params.machineId);
    if (!machine) throw new Error(`Unknown machine '${params.machineId}'.`);
    if (machine.status !== "ACTIVE") {
      throw new Error(`Machine '${machine.id}' is currently ${machine.status} and unavailable for battles.`);
    }

    const mode = params.mode;
    const modeMaxPlayers: Record<BattleMode, number> = { "1V1": 2, "3P": 3, "4P": 4 };
    const maxPlayers = modeMaxPlayers[mode];
    if (!maxPlayers) throw new Error("Battle mode must be 1V1, 3P, or 4P.");

    const winRule: BattleWinRule = params.winRule === "LOWEST_FMV" ? "LOWEST_FMV" : "HIGHEST_FMV";
    const packsPerPlayer = params.packsPerPlayer === undefined ? 1 : Number(params.packsPerPlayer);
    if (packsPerPlayer !== 1 && packsPerPlayer !== 3) {
      throw new Error("packsPerPlayer must be 1 or 3 (matching VaultRouter contract pack counts).");
    }

    const cleanWallet = normalizeEvmAddress(
      params.playerWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    assertNoMixedFundingFlags(
      params.txHash,
      params.demoSponsored,
      "Cannot combine real Arc txHash with demoSponsored.",
    );
    const fundingMode: "REAL_USDC" | "SPONSORED_DEMO" = params.txHash
      ? "REAL_USDC"
      : params.demoSponsored
        ? "SPONSORED_DEMO"
        : (() => {
            throw new Error("Provide an Arc Testnet USDC txHash or enable demoSponsored.");
          })();

    await this.ensureInitialized();
    const state = this.state!;
    const entryCostUsdc = roundUsdc(machine.packPriceUsdc * packsPerPlayer, 4);
    const { payment, txKey, trackedInflight } = await this.verifyOrSponsorBattlePayment({
      entryCostUsdc,
      expectedPayer: cleanWallet,
      txHash: fundingMode === "REAL_USDC" ? params.txHash : undefined,
      demoSponsored: fundingMode === "SPONSORED_DEMO",
      sponsorEntityId: `battle_create:${machine.id}:${Date.now()}`,
      verifyOptions: {
        expectedKind: VAULT_ORDER_KIND.BATTLE_CREATE,
        expectedMachineId: resolveOnchainMachineIndex(machine.id),
        expectedPackCount: packsPerPlayer,
      },
    });

    const battleId = `bat_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    let settledBeforeDb = false;
    try {
      if (Boolean(payment.sponsored) !== (fundingMode === "SPONSORED_DEMO")) {
        await this.refundOrScheduleRejectedPayment(payment, `battle_mode_mismatch:${battleId}`, false).catch(() => {});
        throw new Error(`Battle funding verification mismatch for mode ${fundingMode}.`);
      }
      // M1: Only prepare overflow pool when actually resolving (fillWithBot=true); never flush pool on OPEN lobby create!
      const poolPrep = params.fillWithBot
        ? await this.preparePoolsForAtomicDraw(machine.id, maxPlayers * packsPerPlayer)
        : { activePool: state.pools[machine.id] };

      // H1: Settle VaultRouter escrow on-chain BEFORE creating battle / revealing cards
      if (payment.orderId && !payment.sponsored && this.arc.settleEscrowedOrder) {
        await this.settleEscrowedOrderStrict(payment, `battle:${battleId}:create`);
        settledBeforeDb = true;
      }

      let res;
      try {
        res = await this.repo.createBattle({
          battleId,
          machineId: machine.id,
          mode,
          winRule,
          fundingMode,
          packsPerPlayer,
          entryCostUsdc,
          creatorWallet: cleanWallet,
          payment,
          fillWithBot: Boolean(params.fillWithBot),
          activePool: poolPrep.activePool,
          overflowPool: poolPrep.overflowPool,
          overflowPoolSealOutbox: poolPrep.overflowPoolSealOutbox,
        });
      } catch (dbErr) {
        const msg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        const isReplay = /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(msg);
        if (settledBeforeDb && !isReplay) {
          await this.refundOrScheduleRejectedPayment(payment, `battle_create_failed:${battleId}`, true).catch(() => {});
        }
        throw dbErr;
      }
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
    const cleanWallet = normalizeEvmAddress(
      params.playerWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    await this.ensureInitialized();
    const existing = await this.repo.getBattleDetail(params.battleId);
    if (!existing) throw new Error(`Battle ${params.battleId} not found.`);
    if (existing.status !== "OPEN") {
      throw new Error(`Battle ${params.battleId} is already ${existing.status}.`);
    }

    // Authoritative funding mode comes strictly from DB battle state, verified BEFORE any payment or sponsorship call
    const battleFundingMode: BattleFundingMode = existing.fundingMode ?? "UNKNOWN_LEGACY";
    if (battleFundingMode === "UNKNOWN_LEGACY") {
      throw new Error(`Battle ${params.battleId} has unverified legacy funding provenance and cannot accept joins.`);
    }
    assertNoMixedFundingFlags(
      params.txHash,
      params.demoSponsored,
      "Cannot combine real Arc txHash with demoSponsored.",
    );
    if (battleFundingMode === "REAL_USDC") {
      if (params.demoSponsored || !params.txHash) {
        throw new Error("Real USDC battle rejects sponsored entries; provide a verified Arc USDC txHash.");
      }
    } else if (battleFundingMode === "SPONSORED_DEMO") {
      if (params.txHash) {
        throw new Error("Sponsored demo battle cannot mix real Arc USDC transactions.");
      }
      if (!params.demoSponsored) {
        throw new Error("Sponsored demo battle requires sponsored entry mode.");
      }
    }

    const { payment, txKey, trackedInflight } = await this.verifyOrSponsorBattlePayment({
      entryCostUsdc: existing.entryCostUsdc,
      expectedPayer: cleanWallet,
      txHash: battleFundingMode === "REAL_USDC" ? params.txHash : undefined,
      demoSponsored: battleFundingMode === "SPONSORED_DEMO",
      sponsorEntityId: `battle_join:${params.battleId}:${Date.now()}`,
      verifyOptions: {
        expectedKind: VAULT_ORDER_KIND.BATTLE_JOIN,
        expectedRefId: params.battleId,
      },
    });

    const state = this.state!;
    if (this.inflightBattleOps.has(params.battleId)) {
      if (!payment.sponsored) {
        await this.refundOrScheduleRejectedPayment(payment, `battle_busy:${params.battleId}`, false).catch(() => {});
      }
      if (trackedInflight) this.inflightTxHashes.delete(txKey);
      throw new Error("Battle join already in progress; please retry in a moment.");
    }
    this.inflightBattleOps.add(params.battleId);
    let settledBeforeDb = false;
    try {
      if (Boolean(payment.sponsored) !== (battleFundingMode === "SPONSORED_DEMO")) {
        await this.refundOrScheduleRejectedPayment(payment, `battle_mode_mismatch:${params.battleId}`, false).catch(() => {});
        throw new Error(`Funding mode mismatch on battle ${params.battleId}.`);
      }
      // M3: Reject BATTLE_JOIN overpayment and immediately refund the pending escrow order
      const paidAtomic6 = Math.round(payment.amountUsdc * 1_000_000);
      const expectedAtomic6 = Math.round(existing.entryCostUsdc * 1_000_000);
      if (!payment.sponsored && paidAtomic6 !== expectedAtomic6) {
        await this.refundOrScheduleRejectedPayment(payment, `battle_join_overpayment:${params.battleId}`, false).catch(() => {});
        throw new Error(
          `Battle entry requires exact ${existing.entryCostUsdc.toFixed(6)} USDC, received ${payment.amountUsdc.toFixed(6)} USDC (overpayment refunded).`,
        );
      }

      // Re-check lobby availability before settling so we can instant-relayerRefund if already full/closed
      const freshBattle = await this.repo.getBattleDetail(params.battleId);
      if (!freshBattle || freshBattle.status !== "OPEN" || freshBattle.participants.length >= freshBattle.maxPlayers) {
        await this.refundOrScheduleRejectedPayment(payment, `battle_full:${params.battleId}`, false).catch(() => {});
        throw new Error(`Battle ${params.battleId} is no longer accepting joins.`);
      }

      const willResolve = freshBattle.participants.length + 1 >= freshBattle.maxPlayers;
      const poolPrep = willResolve
        ? await this.preparePoolsForAtomicDraw(
            existing.machineId,
            existing.maxPlayers * existing.packsPerPlayer,
          )
        : { activePool: state.pools[existing.machineId] };

      // H1: Settle VaultRouter escrow on-chain BEFORE inserting participant / resolving battle
      if (payment.orderId && !payment.sponsored && this.arc.settleEscrowedOrder) {
        await this.settleEscrowedOrderStrict(payment, `battle:${params.battleId}:join`);
        settledBeforeDb = true;
      }

      let res;
      try {
        res = await this.repo.joinBattle({
          battleId: params.battleId,
          playerWallet: cleanWallet,
          expectedFundingMode: battleFundingMode,
          payment,
          activePool: poolPrep.activePool,
          overflowPool: poolPrep.overflowPool,
          overflowPoolSealOutbox: poolPrep.overflowPoolSealOutbox,
        });
      } catch (dbErr) {
        const msg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        const isReplay = /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(msg);
        if (settledBeforeDb && !isReplay) {
          await this.refundOrScheduleRejectedPayment(payment, `battle_join_failed:${params.battleId}`, true).catch(() => {});
        }
        throw dbErr;
      }
      state.usedTxHashes[txKey] = `battle:${params.battleId}`;
      if (res.settled) {
        this.syncBattleSettlementInMemory(existing.machineId, res);
      }
      const detail = await this.repo.getBattleDetail(params.battleId);
      if (!detail) throw new Error(`Battle ${params.battleId} could not be loaded.`);
      return detail;
    } finally {
      this.inflightBattleOps.delete(params.battleId);
      if (trackedInflight) {
        this.inflightTxHashes.delete(txKey);
      }
    }
  }

  async fillBattleBots(battleId: string, actorWallet?: string): Promise<BattleDetailDTO> {
    if (!this.repo.fillBattleBots || !this.repo.getBattleDetail) {
      throw new Error("Battle repository not available (requires Postgres).");
    }
    await this.ensureInitialized();
    const existing = await this.repo.getBattleDetail(battleId);
    if (!existing) throw new Error(`Battle ${battleId} not found.`);
    if (actorWallet) {
      const cleanActor = actorWallet.trim().toLowerCase();
      if (existing.creatorWallet.toLowerCase() !== cleanActor) {
        throw new Error("Only the battle creator wallet can fill remaining slots with house bots.");
      }
    }
    if (existing.status !== "OPEN") {
      throw new Error(`Battle ${battleId} is already ${existing.status}.`);
    }

    const poolPrep = await this.preparePoolsForAtomicDraw(
      existing.machineId,
      existing.maxPlayers * existing.packsPerPlayer,
    );
    const res = await this.repo.fillBattleBots({
      battleId,
      activePool: poolPrep.activePool,
      overflowPool: poolPrep.overflowPool,
      overflowPoolSealOutbox: poolPrep.overflowPoolSealOutbox,
    });
    this.syncBattleSettlementInMemory(existing.machineId, res);
    const detail = await this.repo.getBattleDetail(battleId);
    if (!detail) throw new Error(`Battle ${battleId} could not be loaded.`);
    return detail;
  }

  /**
   * M3: Cancel an OPEN battle lobby and durably refund all real-USDC human participants on-chain.
   */
  async cancelBattle(params: {
    battleId: string;
    actorWallet?: string;
    isAdmin?: boolean;
  }): Promise<BattleDetailDTO> {
    if (!this.repo.cancelBattle || !this.repo.getBattleDetail) {
      throw new Error("Battle cancel repository not available (requires Postgres).");
    }
    await this.ensureInitialized();
    const cancelRes = await this.repo.cancelBattle({
      battleId: params.battleId,
      actorWallet: params.actorWallet,
      isAdmin: params.isAdmin,
    });
    for (const refundJobId of cancelRes.refundJobIds) {
      await this.outboxWorker.processNextJob(refundJobId).catch((err) => {
        console.warn(
          `[SealPackStore] Battle refund ${refundJobId} deferred to outbox (${params.battleId}):`,
          err instanceof Error ? err.message : err,
        );
      });
    }
    const detail = await this.repo.getBattleDetail(params.battleId);
    if (!detail) throw new Error(`Battle ${params.battleId} not found.`);
    return detail;
  }

  async listBattles(limit = 30): Promise<BattleDetailDTO[]> {
    await this.ensureInitialized();
    if (!this.repo.listBattles) return [];
    const safeLimit = Math.min(Math.max(1, Number(limit) || 30), 100);
    return this.repo.listBattles(safeLimit);
  }

  async listBattlesPage(params?: {
    status?: unknown;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{
    battles: BattleDetailDTO[];
    counts: BattleCountsDTO;
    pagination: PaginationMetaDTO;
  }> {
    await this.ensureInitialized();
    const rawStatus = typeof params?.status === "string" ? params.status.trim().toUpperCase() : "ALL";
    const statusFilter: "ALL" | "OPEN" | "SETTLED" =
      rawStatus === "OPEN" || rawStatus === "SETTLED" ? rawStatus : "ALL";
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 10, legacyDefaultPageSize: 30, maxPageSize: 100 },
    );

    if (this.repo.listBattlesPage) {
      const res = await this.repo.listBattlesPage({
        status: statusFilter,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        battles: res.battles,
        counts: res.counts,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const legacy = this.repo.listBattles ? await this.repo.listBattles(100) : [];
    const counts: BattleCountsDTO = {
      all: legacy.length,
      open: legacy.filter((b) => b.status === "OPEN").length,
      settled: legacy.filter((b) => b.status === "SETTLED").length,
    };
    const filtered = statusFilter === "ALL" ? legacy : legacy.filter((b) => b.status === statusFilter);
    return {
      battles: filtered.slice(parsed.offset, parsed.offset + parsed.pageSize),
      counts,
      pagination: buildPaginationMeta(filtered.length, parsed.page, parsed.pageSize),
    };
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
    page?: number;
    pageSize?: number;
    offset?: number;
    viewerWallet?: string;
  }): Promise<LeaderboardResponseDTO> {
    await this.ensureInitialized();
    if (!this.repo.getLeaderboard) {
      throw new Error("Leaderboard repository not available.");
    }
    const validSorts: LeaderboardSortBy[] = ["score", "xp", "battles", "fmv", "duels"];
    const sortBy = params.sortBy && validSorts.includes(params.sortBy) ? params.sortBy : "score";
    const parsed = parsePaginationParams(
      {
        page: params.page,
        pageSize: params.pageSize,
        limit: params.limit,
        offset: params.offset,
      },
      { defaultPageSize: 20, legacyDefaultPageSize: 50, maxPageSize: 100 },
    );
    const viewerWallet =
      params.viewerWallet && isValidEvmAddress(params.viewerWallet)
        ? params.viewerWallet.trim()
        : undefined;
    return this.repo.getLeaderboard({
      sortBy,
      limit: parsed.pageSize,
      page: parsed.page,
      pageSize: parsed.pageSize,
      offset: parsed.offset,
      viewerWallet,
    });
  }

  // ===== P2: Gift Packs, P2P Trading & Unified Activity Feed =====

  async createGiftPack(params: {
    machineId: MachineId;
    quantity?: number;
    senderWallet: string;
    recipientWallet: string;
    message?: string;
    txHash?: string;
    demoSponsored?: boolean;
  }): Promise<GiftPackDTO> {
    await this.ensureInitialized();
    if (!this.repo.createGiftPack || !this.repo.getGiftDetail) {
      throw new Error("Gift repository not available (requires Postgres).");
    }
    const machine = getRegisteredMachine(params.machineId);
    if (!machine) throw new Error(`Unknown machine '${params.machineId}'.`);
    if (machine.status !== "ACTIVE") {
      throw new Error(`Machine '${machine.id}' is currently ${machine.status} and unavailable for gifts.`);
    }

    const rawQuantity = params.quantity === undefined ? 1 : Number(params.quantity);
    if (rawQuantity !== 1 && rawQuantity !== 3 && rawQuantity !== 5) {
      throw new Error("Gift pack quantity must be 1, 3, or 5.");
    }
    const quantity: 1 | 3 | 5 = rawQuantity;

    const senderWallet = normalizeEvmAddress(
      params.senderWallet,
      "Valid EVM wallet addresses (0x...) are required for sender and recipient.",
    );
    const recipientWallet = normalizeEvmAddress(
      params.recipientWallet,
      "Valid EVM wallet addresses (0x...) are required for sender and recipient.",
    );
    if (senderWallet.toLowerCase() === recipientWallet.toLowerCase()) {
      throw new Error("Cannot send a gift pack to your own wallet.");
    }

    await this.ensureInitialized();
    const state = this.state!;
    const totalCostUsdc = roundUsdc(machine.packPriceUsdc * quantity, 4);
    const { payment, txKey, trackedInflight } = await this.verifyOrSponsorBattlePayment({
      entryCostUsdc: totalCostUsdc,
      expectedPayer: senderWallet,
      txHash: params.txHash,
      demoSponsored: params.demoSponsored,
      sponsorEntityId: `gift:${machine.id}:${Date.now()}`,
      verifyOptions: {
        expectedKind: VAULT_ORDER_KIND.GIFT_PACK,
        expectedMachineId: resolveOnchainMachineIndex(machine.id),
        expectedPackCount: quantity,
        expectedRecipient: recipientWallet,
      },
    });

    const giftId = `gift_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const message = params.message ? params.message.trim().slice(0, 180) : undefined;
    let settledBeforeDb = false;
    try {
      // H1: Settle VaultRouter escrow on-chain BEFORE creating gift record
      if (payment.orderId && !payment.sponsored && this.arc.settleEscrowedOrder) {
        await this.settleEscrowedOrderStrict(payment, `gift:${giftId}`);
        settledBeforeDb = true;
      }
      try {
        await this.repo.createGiftPack({
          giftId,
          machineId: machine.id,
          quantity,
          totalCostUsdc,
          senderWallet,
          recipientWallet,
          message,
          payment,
        });
      } catch (dbErr) {
        const msg = dbErr instanceof Error ? dbErr.message : String(dbErr);
        const isReplay = /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(msg);
        if (settledBeforeDb && !isReplay) {
          await this.refundOrScheduleRejectedPayment(payment, `gift_create_failed:${giftId}`, true).catch(() => {});
        }
        throw dbErr;
      }
      state.usedTxHashes[txKey] = `gift:${giftId}`;
      const detail = await this.repo.getGiftDetail(giftId);
      if (!detail) throw new Error(`Created gift ${giftId} could not be loaded.`);
      return detail;
    } finally {
      if (trackedInflight) {
        this.inflightTxHashes.delete(txKey);
      }
    }
  }

  async claimGiftPack(params: {
    giftId: string;
    claimerWallet: string;
  }): Promise<GiftPackDTO> {
    if (!this.repo.claimGiftPack || !this.repo.getGiftDetail) {
      throw new Error("Gift repository not available (requires Postgres).");
    }
    const cleanWallet = normalizeEvmAddress(
      params.claimerWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    await this.ensureInitialized();
    const existing = await this.repo.getGiftDetail(params.giftId);
    if (!existing) throw new Error(`Gift ${params.giftId} not found.`);
    if (existing.status !== "PENDING") {
      throw new Error(`Gift ${params.giftId} is already ${existing.status}.`);
    }
    if (existing.recipientWallet.toLowerCase() !== cleanWallet.toLowerCase()) {
      throw new Error("Only the designated recipient wallet can claim and open this gift.");
    }

    const poolPrep = await this.preparePoolsForAtomicDraw(existing.machineId, existing.quantity);
    const res = await this.repo.claimGiftPack({
      giftId: params.giftId,
      claimerWallet: cleanWallet,
      activePool: poolPrep.activePool,
      overflowPool: poolPrep.overflowPool,
      overflowPoolSealOutbox: poolPrep.overflowPoolSealOutbox,
    });

    const state = this.state;
    if (state) {
      state.pools[existing.machineId] = res.updatedPool;
      this.syncPullsIntoMemory(res.createdPulls);
      if (res.giftOutboxJobId && this.repo.claimNextOutboxJob) {
        this.kickOutboxAnchor(
          res.createdPulls.map((p) => p.pullId),
          res.giftOutboxJobId,
        );
      }
      if (res.overflowPoolSealJobId && this.repo.claimNextOutboxJob) {
        this.kickOutboxAnchor([`pool:${res.updatedPool.poolId}`], res.overflowPoolSealJobId);
      }
    }

    const detail = await this.repo.getGiftDetail(params.giftId);
    if (!detail) throw new Error(`Gift ${params.giftId} could not be reloaded.`);
    return detail;
  }

  async cancelGiftPack(params: {
    giftId: string;
    senderWallet: string;
  }): Promise<GiftPackDTO> {
    if (!this.repo.cancelGiftPack || !this.repo.getGiftDetail) {
      throw new Error("Gift repository not available (requires Postgres).");
    }
    const cleanWallet = normalizeEvmAddress(
      params.senderWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    await this.ensureInitialized();
    const beforeCancel = await this.repo.getGiftDetail(params.giftId);
    const cancelRes = await this.repo.cancelGiftPack({ giftId: params.giftId, senderWallet: cleanWallet });
    // Refund sender's USDC on-chain for real-USDC gifts when cancelled before claim (#4, #8)
    const isSponsored = cancelRes ? cancelRes.sponsored : Boolean(beforeCancel?.sponsored);
    const orderId = (cancelRes?.orderId || beforeCancel?.orderId || null) as `0x${string}` | null;
    if (!isSponsored && beforeCancel && beforeCancel.totalCostUsdc > 0) {
      if (this.repo.enqueueGiftRefundJob) {
        const refundJobId = await this.repo.enqueueGiftRefundJob({
          giftId: params.giftId,
          senderWallet: cleanWallet,
          amountUsdc: beforeCancel.totalCostUsdc,
          orderId,
        });
        await this.outboxWorker.processNextJob(refundJobId).catch((err) => {
          console.warn(
            `[SealPackStore] Gift refund ${refundJobId} deferred to outbox (${params.giftId}):`,
            err instanceof Error ? err.message : err,
          );
        });
      } else {
        let refundedOnChain = false;
        let ambiguousRefund = false;
        let observedOrderStatus: number | null = null;
        if (orderId && this.arc.relayerRefundOrder && this.arc.getEscrowedOrderStatus) {
          try {
            const st = await this.arc.getEscrowedOrderStatus(orderId);
            observedOrderStatus = st.status;
            if (st.status === 3) {
              refundedOnChain = true;
            } else if (st.status === 1) {
              const routerAddr = this.arc.getVaultRouterAddress?.() || "";
              const alloc = await this.allocateRelayerNonce("VAULT_REFUND", orderId, routerAddr);
              try {
                const refTx = await this.arc.relayerRefundOrder(orderId, `gift_cancelled:${params.giftId}`, alloc.nonce);
                await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "CONFIRMED", refTx.txHash);
                if (this.repo.completeVaultSettlementJob) {
                  await this.repo.completeVaultSettlementJob(orderId).catch(() => {});
                }
                refundedOnChain = true;
              } catch (e) {
                if (e instanceof BroadcastAmbiguousError) {
                  await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "UNKNOWN", e.txHash);
                  ambiguousRefund = true;
                } else {
                  await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "FAILED");
                }
                throw e;
              }
            }
          } catch (err) {
            console.warn(
              `[SealPackStore] Gift relayerRefund (${params.giftId}):`,
              err instanceof Error ? err.message : err,
            );
          }
        }
        // L3: NEVER fall back to executeBuybackPayout while an escrow order is still PENDING (status=1) or unknown!
        const canPayoutFallback = !orderId || observedOrderStatus === 2;
        if (!refundedOnChain && !ambiguousRefund && canPayoutFallback && this.arc.executeBuybackPayout) {
          try {
            const treasuryAddr = (this.arc.getTreasuryAddress ? this.arc.getTreasuryAddress() : "").toLowerCase();
            const alloc = await this.allocateRelayerNonce("VAULT_REFUND", params.giftId, treasuryAddr);
            try {
              const payout = await this.arc.executeBuybackPayout(cleanWallet, beforeCancel.totalCostUsdc, {
                payoutId: `gift_refund_${params.giftId}`,
                walrusRevealSha256: `gift_cancel:${params.giftId}`,
                nonce: alloc.nonce,
              });
              await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "CONFIRMED", payout.txHash);
              refundedOnChain = true;
            } catch (e) {
              if (e instanceof BroadcastAmbiguousError) {
                await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "UNKNOWN", e.txHash);
                ambiguousRefund = true;
              } else {
                await this.markRelayerNonce(alloc.fromAddress, alloc.nonce, "FAILED");
              }
              throw e;
            }
          } catch (err) {
            console.warn(
              `[SealPackStore] Gift cancel USDC refund failed (${params.giftId}):`,
              err instanceof Error ? err.message : err,
            );
          }
        }
        if (refundedOnChain && this.repo.markGiftRefunded) {
          await this.repo.markGiftRefunded(params.giftId).catch(() => {});
        }
      }
    }
    const detail = await this.repo.getGiftDetail(params.giftId);
    if (!detail) throw new Error(`Gift ${params.giftId} not found.`);
    return detail;
  }

  async listGifts(params?: { wallet?: string; limit?: number }): Promise<GiftPackDTO[]> {
    const res = await this.listGiftsPage(params);
    return res.gifts;
  }

  async listGiftsPage(params?: {
    wallet?: string;
    status?: unknown;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{ gifts: GiftPackDTO[]; pagination: PaginationMetaDTO }> {
    const wallet =
      params?.wallet !== undefined && params.wallet.trim() !== ""
        ? normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required for wallet filter.")
        : undefined;
    await this.ensureInitialized();
    const validStatuses: GiftStatus[] = ["PENDING", "CLAIMED", "OPENED", "CANCELLED", "EXPIRED", "REFUNDED"];
    const rawStatus = typeof params?.status === "string" ? params.status.trim().toUpperCase() : "";
    const status = validStatuses.includes(rawStatus as GiftStatus) ? (rawStatus as GiftStatus) : undefined;
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 8, legacyDefaultPageSize: 40, maxPageSize: 100 },
    );

    if (this.repo.listGiftsPage) {
      const res = await this.repo.listGiftsPage({
        wallet,
        status,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        gifts: res.gifts,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const fallback = this.repo.listGifts ? await this.repo.listGifts({ wallet, limit: 100 }) : [];
    const filtered = status ? fallback.filter((g) => g.status === status) : fallback;
    return {
      gifts: filtered.slice(parsed.offset, parsed.offset + parsed.pageSize),
      pagination: buildPaginationMeta(filtered.length, parsed.page, parsed.pageSize),
    };
  }

  async createTradeOffer(params: {
    proposerWallet: string;
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }): Promise<TradeOfferDTO> {
    if (!this.repo.createTradeOffer || !this.repo.getTradeDetail) {
      throw new Error("Trade repository not available (requires Postgres).");
    }
    const proposerWallet = normalizeEvmAddress(
      params.proposerWallet,
      "Valid EVM wallet addresses (0x...) are required for proposer and counterparty.",
    );
    const counterpartyWallet = normalizeEvmAddress(
      params.counterpartyWallet,
      "Valid EVM wallet addresses (0x...) are required for proposer and counterparty.",
    );
    if (proposerWallet.toLowerCase() === counterpartyWallet.toLowerCase()) {
      throw new Error("Cannot create a P2P trade offer with your own wallet.");
    }

    const offeredCardIds = Array.from(new Set((params.offeredCardIds || []).map((id) => String(id).trim()).filter(Boolean)));
    const requestedCardIds = Array.from(new Set((params.requestedCardIds || []).map((id) => String(id).trim()).filter(Boolean)));
    if (offeredCardIds.length === 0 || offeredCardIds.length > 10 || requestedCardIds.length === 0 || requestedCardIds.length > 10) {
      throw new Error("Each trade side must include between 1 and 10 unique cards.");
    }

    await this.ensureInitialized();
    // H1/H2/H4: Ensure every offered and requested card's backing escrow order(s) are SETTLED
    await this.assertVaultOrdersSettled(
      [...offeredCardIds, ...requestedCardIds],
      proposerWallet,
      "P2P trade offer",
    );
    const tradeId = `trd_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
    const note = params.note ? params.note.trim().slice(0, 180) : undefined;
    await this.repo.createTradeOffer({
      tradeId,
      proposerWallet,
      counterpartyWallet,
      offeredCardIds,
      requestedCardIds,
      note,
    });
    const detail = await this.repo.getTradeDetail(tradeId);
    if (!detail) throw new Error(`Created trade ${tradeId} could not be loaded.`);
    return detail;
  }

  async acceptTradeOffer(params: {
    tradeId: string;
    counterpartyWallet: string;
  }): Promise<TradeOfferDTO> {
    if (!this.repo.acceptTradeOffer || !this.repo.getTradeDetail) {
      throw new Error("Trade repository not available (requires Postgres).");
    }
    const cleanWallet = normalizeEvmAddress(
      params.counterpartyWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    await this.ensureInitialized();
    const existingTrade = await this.repo.getTradeDetail(params.tradeId);
    if (existingTrade) {
      const tradeCardIds = [
        ...existingTrade.offeredItems.map((i) => i.cardInstanceId),
        ...existingTrade.requestedItems.map((i) => i.cardInstanceId),
      ];
      if (tradeCardIds.length > 0) {
        await this.assertVaultOrdersSettled(tradeCardIds, cleanWallet, "P2P trade acceptance");
      }
    }
    const res = await this.repo.acceptTradeOffer({
      tradeId: params.tradeId,
      counterpartyWallet: cleanWallet,
    });

    if (res.updatedPulls.length > 0) {
      this.syncPullsIntoMemory(res.updatedPulls);
    }
    if (res.tradeOutboxJobId && this.repo.claimNextOutboxJob) {
      this.kickOutboxAnchor(
        res.updatedPulls.map((p) => p.pullId),
        res.tradeOutboxJobId,
      );
    }

    const detail = await this.repo.getTradeDetail(params.tradeId);
    if (!detail) throw new Error(`Trade ${params.tradeId} could not be reloaded.`);
    return detail;
  }

  async cancelTradeOffer(params: {
    tradeId: string;
    actorWallet: string;
  }): Promise<TradeOfferDTO> {
    if (!this.repo.cancelTradeOffer || !this.repo.getTradeDetail) {
      throw new Error("Trade repository not available (requires Postgres).");
    }
    const cleanWallet = normalizeEvmAddress(
      params.actorWallet,
      "Valid EVM wallet address (0x...) is required.",
    );

    await this.ensureInitialized();
    await this.repo.cancelTradeOffer({ tradeId: params.tradeId, actorWallet: cleanWallet });
    const detail = await this.repo.getTradeDetail(params.tradeId);
    if (!detail) throw new Error(`Trade ${params.tradeId} not found.`);
    return detail;
  }

  async listTrades(params?: {
    wallet?: string;
    status?: TradeStatus;
    limit?: number;
  }): Promise<TradeOfferDTO[]> {
    const res = await this.listTradesPage(params);
    return res.trades;
  }

  async listTradesPage(params?: {
    wallet?: string;
    status?: unknown;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{ trades: TradeOfferDTO[]; pagination: PaginationMetaDTO }> {
    const wallet =
      params?.wallet !== undefined && params.wallet.trim() !== ""
        ? normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required for wallet filter.")
        : undefined;
    await this.ensureInitialized();
    const validStatuses: TradeStatus[] = ["OPEN", "ACCEPTED", "CANCELLED", "EXPIRED"];
    const rawStatus = typeof params?.status === "string" ? params.status.trim().toUpperCase() : "";
    const status = validStatuses.includes(rawStatus as TradeStatus) ? (rawStatus as TradeStatus) : undefined;
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 6, legacyDefaultPageSize: 40, maxPageSize: 100 },
    );

    if (this.repo.listTradesPage) {
      const res = await this.repo.listTradesPage({
        wallet,
        status,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        trades: res.trades,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const fallback = this.repo.listTrades ? await this.repo.listTrades({ wallet, status, limit: 100 }) : [];
    return {
      trades: fallback.slice(parsed.offset, parsed.offset + parsed.pageSize),
      pagination: buildPaginationMeta(fallback.length, parsed.page, parsed.pageSize),
    };
  }

  async getActivityFeed(params?: {
    category?: ActivityCategory;
    limit?: number;
  }): Promise<ActivityEventDTO[]> {
    const res = await this.getActivityFeedPage(params);
    return res.events;
  }

  async getActivityFeedPage(params?: {
    category?: ActivityCategory;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{ events: ActivityEventDTO[]; pagination: PaginationMetaDTO }> {
    await this.ensureInitialized();
    const validCategories: ActivityCategory[] = ["all", "pulls", "battles", "gifts", "trades", "duels"];
    const category =
      params?.category && validCategories.includes(params.category) ? params.category : "all";
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 20, legacyDefaultPageSize: 50, maxPageSize: 100, maxOffset: 2000 },
    );

    if (this.repo.getActivityFeedPage) {
      const res = await this.repo.getActivityFeedPage({
        category,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        events: res.events,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const fallback = this.repo.getActivityFeed
      ? await this.repo.getActivityFeed({ category, limit: 100 })
      : [];
    return {
      events: fallback.slice(parsed.offset, parsed.offset + parsed.pageSize),
      pagination: buildPaginationMeta(fallback.length, parsed.page, parsed.pageSize),
    };
  }

  // ===== P3: On-Chain Arc ERC-721 Graded Slabs =====

  getSlabContractInfo(): SlabContractInfoDTO {
    return this.slabNft.getContractInfo();
  }

  async mintCardOnChain(cardInstanceId: string, actorWallet?: string) {
    await this.ensureInitialized();
    if (!this.repo.reserveSlabMint || !this.repo.finalizeSlabMintConfirmed || !this.repo.finalizeSlabMintFailed) {
      throw new Error("On-chain ERC-721 mint requires Postgres repository.");
    }
    if (actorWallet) {
      const cleanActor = actorWallet.trim().toLowerCase();
      const cardDetail = this.repo.getCardDetail
        ? await this.repo.getCardDetail(cardInstanceId, this.state!)
        : null;
      if (!cardDetail) {
        throw new Error(`Card ${cardInstanceId} not found.`);
      }
      if (cardDetail.currentOwnerWallet?.toLowerCase() !== cleanActor) {
        throw new Error(`Only the card owner wallet can mint ERC-721 slab for ${cardInstanceId}.`);
      }
    }
    // H4: Block ERC-721 minting until every backing VaultRouter escrow order is SETTLED on-chain
    await this.assertVaultOrdersSettled([cardInstanceId], actorWallet || "", "ERC-721 mint");

    const info = this.slabNft.getContractInfo();
    if (!info.enabled || !info.contractAddress || !info.vaultCustodian) {
      throw new Error("ERC-721 Slab contract is not configured on this server.");
    }
    const onChainPendingNonce = await this.slabNft.getPendingNonce(info.vaultCustodian);
    const reserved = await this.repo.reserveSlabMint({
      cardInstanceId,
      chainId: this.netCfg.arc.chainId,
      fromAddress: info.vaultCustodian,
      contractAddress: info.contractAddress,
      onChainPendingNonce,
      isMainnet: this.netCfg.isMainnet,
    });
    if (!reserved.alreadyMinted) {
      try {
        const receipt = await this.slabNft.mintVaultedSlab({
          cardInstanceId: reserved.cardInstanceId,
          vaultId: reserved.vaultId,
          gradingId: reserved.gradingId,
          walrusSha256: reserved.walrusSha256,
          tokenUri: reserved.tokenUri,
          nonce: reserved.nonce,
        });
        await this.repo.finalizeSlabMintConfirmed({
          cardInstanceId: reserved.cardInstanceId,
          chainId: this.netCfg.arc.chainId,
          fromAddress: info.vaultCustodian,
          nonce: reserved.nonce,
          contractAddress: receipt.contractAddress,
          tokenId: receipt.tokenId,
          txHash: receipt.txHash,
          tokenUri: reserved.tokenUri,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const cls = classifySlabTxError(err);
        await this.repo.finalizeSlabMintFailed({
          cardInstanceId: reserved.cardInstanceId,
          chainId: this.netCfg.arc.chainId,
          fromAddress: info.vaultCustodian,
          nonce: reserved.nonce,
          reason: msg,
          txBroadcasted: cls.txBroadcasted,
          definitiveRevert: cls.definitiveRevert,
          txHash: cls.txHash,
        });
        throw err;
      }
    }
    return this.getCardDetail(cardInstanceId);
  }

  async withdrawCardOnChain(params: {
    cardInstanceId: string;
    ownerWallet: string;
    recipientWallet?: string;
  }) {
    await this.ensureInitialized();
    if (!this.repo.requestSlabWithdraw || !this.repo.finalizeSlabWithdrawConfirmed || !this.repo.finalizeSlabWithdrawFailed) {
      throw new Error("On-chain ERC-721 withdraw requires Postgres repository.");
    }
    const cleanOwner = normalizeEvmAddress(
      params.ownerWallet,
      "Valid EVM wallet addresses (0x...) are required for owner and recipient.",
    );
    const cleanRecipient = normalizeEvmAddress(
      params.recipientWallet || cleanOwner,
      "Valid EVM wallet addresses (0x...) are required for owner and recipient.",
    );

    const detailBefore = await this.getCardDetail(params.cardInstanceId);
    if (detailBefore.ownershipState !== "OWNED") {
      throw new Error(`Card ${params.cardInstanceId} cannot be withdrawn while ${detailBefore.ownershipState}.`);
    }
    if (!detailBefore.currentOwnerWallet || detailBefore.currentOwnerWallet.toLowerCase() !== cleanOwner.toLowerCase()) {
      throw new Error("Only the current owner wallet can withdraw this graded slab on-chain.");
    }
    // H4: Verify every backing VaultRouter escrow order (incl. all Grail Vault contributors) is SETTLED on-chain
    await this.assertVaultOrdersSettled([params.cardInstanceId], cleanOwner, "ERC-721 withdrawal");

    if (detailBefore.mintStatus === "NONE") {
      await this.mintCardOnChain(params.cardInstanceId);
    }

    const info = this.slabNft.getContractInfo();
    if (!info.enabled || !info.contractAddress || !info.vaultCustodian) {
      throw new Error("ERC-721 Slab contract is not configured on this server.");
    }
    const onChainPendingNonce = await this.slabNft.getPendingNonce(info.vaultCustodian);
    const reserved = await this.repo.requestSlabWithdraw({
      cardInstanceId: params.cardInstanceId,
      ownerWallet: cleanOwner,
      recipientWallet: cleanRecipient,
      chainId: this.netCfg.arc.chainId,
      fromAddress: info.vaultCustodian,
      contractAddress: info.contractAddress,
      onChainPendingNonce,
    });

    try {
      const receipt = await this.slabNft.withdrawSlabToWallet({
        tokenId: reserved.tokenId,
        recipientWallet: reserved.recipientWallet,
        nonce: reserved.nonce,
        contractAddress: reserved.contractAddress,
      });
      const updatedLegacy = await this.repo.finalizeSlabWithdrawConfirmed({
        cardInstanceId: reserved.cardInstanceId,
        chainId: this.netCfg.arc.chainId,
        fromAddress: info.vaultCustodian,
        nonce: reserved.nonce,
        recipientWallet: reserved.recipientWallet,
        txHash: receipt.txHash,
        explorerUrl: receipt.explorerUrl,
      });
      if (updatedLegacy) {
        this.syncPullsIntoMemory([updatedLegacy]);
      }
      return this.getCardDetail(params.cardInstanceId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const cls = classifySlabTxError(err);
      await this.repo.finalizeSlabWithdrawFailed({
        cardInstanceId: reserved.cardInstanceId,
        chainId: this.netCfg.arc.chainId,
        fromAddress: info.vaultCustodian,
        nonce: reserved.nonce,
        reason: msg,
        txBroadcasted: cls.txBroadcasted,
        definitiveRevert: cls.definitiveRevert,
        txHash: cls.txHash,
        recipientWallet: reserved.recipientWallet,
        tokenId: reserved.tokenId,
        contractAddress: reserved.contractAddress,
      });
      throw err;
    }
  }

  async verifyCardOnChain(cardInstanceId: string): Promise<OnChainVerificationDTO> {
    await this.ensureInitialized();
    const detail = await this.getCardDetail(cardInstanceId);
    if (detail.mintStatus !== "MINTED_ONCHAIN" || !detail.erc721TokenId) {
      throw new Error(`Card ${cardInstanceId} has not finished ERC-721 minting yet (${detail.mintStatus}).`);
    }
    return this.slabNft.verifyOnChainOwner({
      tokenId: detail.erc721TokenId,
      contractAddress: detail.erc721Contract ?? undefined,
    });
  }

  async getNftMetadata(
    tokenIdOrCardId: string,
    contractAddress?: string,
  ): Promise<Record<string, unknown> | null> {
    await this.ensureInitialized();
    if (!this.repo.getTokenMetadataJson) return null;
    return this.repo.getTokenMetadataJson(tokenIdOrCardId, contractAddress);
  }

  async getVaults() {
    const res = await this.getVaultsPage({ archivedPage: 1, archivedPageSize: 6 });
    return {
      activeVault: res.activeVault,
      archivedVaults: res.archivedVaults,
    };
  }

  async getVaultsPage(params?: {
    archivedPage?: unknown;
    archivedPageSize?: unknown;
  }): Promise<{
    activeVault: ReturnType<typeof redactGrailVault>;
    archivedVaults: Array<ReturnType<typeof redactGrailVault>>;
    archivedPagination: PaginationMetaDTO;
  }> {
    await this.ensureInitialized();
    const state = this.state!;
    const parsed = parsePaginationParams(
      {
        page: params?.archivedPage,
        pageSize: params?.archivedPageSize,
      },
      { defaultPageSize: 6, legacyDefaultPageSize: 6, maxPageSize: 24 },
    );

    if (this.repo.loadVaultsPage) {
      const freshPage = await this.repo.loadVaultsPage({
        archivedLimit: parsed.pageSize,
        archivedOffset: parsed.offset,
      });
      if (freshPage) {
        state.activeVault = freshPage.activeVault;
        if (parsed.page === 1) {
          state.archivedVaults = freshPage.archivedVaults;
        }
        return {
          activeVault: redactGrailVault(freshPage.activeVault),
          archivedVaults: freshPage.archivedVaults.map((v) => redactGrailVault(v)),
          archivedPagination: buildPaginationMeta(freshPage.archivedTotal, parsed.page, parsed.pageSize),
        };
      }
    } else if (this.repo.loadVaultsSnapshot) {
      const fresh = await this.repo.loadVaultsSnapshot();
      if (fresh) {
        state.activeVault = fresh.activeVault;
        state.archivedVaults = fresh.archivedVaults;
      }
    }

    const total = state.archivedVaults.length;
    return {
      activeVault: redactGrailVault(state.activeVault),
      archivedVaults: state.archivedVaults
        .slice(parsed.offset, parsed.offset + parsed.pageSize)
        .map((v) => redactGrailVault(v)),
      archivedPagination: buildPaginationMeta(total, parsed.page, parsed.pageSize),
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
    const cleanWallet = normalizeEvmAddress(params.contributorWallet);
    assertNoMixedFundingFlags(params.txHash, params.demoSponsored);
    if (params.amountUsdc !== undefined && (!Number.isFinite(Number(params.amountUsdc)) || Number(params.amountUsdc) < 0.05)) {
      throw new Error("Minimum Grail Vault contribution is $0.05 USDC.");
    }

    if (this.repo.loadVaultsSnapshot) {
      const fresh = await this.repo.loadVaultsSnapshot();
      if (fresh) {
        state.activeVault = fresh.activeVault;
        state.archivedVaults = fresh.archivedVaults;
      }
    }

    const vault = state.activeVault;
    if (vault.vaultId !== params.vaultId) {
      throw new Error(`Active vault mismatch (expected ${vault.vaultId}).`);
    }
    if (vault.status !== "SEALED") {
      throw new Error("This Grail Crate is already unsealed! Start the next crate first.");
    }
    if (vault.contributions.length >= 200) {
      throw new Error("Maximum contributor cap (200) reached for this Grail Crate.");
    }

    const wantSponsored = Boolean(params.demoSponsored);
    const hasReal = vault.contributions.some((c) => c.arcPayment?.sponsored === false);
    const hasSponsored =
      Boolean(vault.hasSponsoredContributions) ||
      vault.contributions.some((c) => c.arcPayment?.sponsored === true);
    if (wantSponsored && hasReal) {
      throw new Error("Sponsored testnet contributions cannot be mixed into a real Arc USDC Grail Vault.");
    }
    if (!wantSponsored && hasSponsored) {
      throw new Error("This crate is in Sponsored Testnet mode; wait for the next real USDC crate.");
    }

    if (this.inflightVaultOps.has(vault.vaultId)) {
      throw new Error("Vault contribution already processing, please retry in a moment.");
    }
    this.inflightVaultOps.add(vault.vaultId);

    try {
      const remainingToTarget = Math.max(0.05, roundUsdc(vault.targetUsdc - vault.fundedUsdc, 4));
      const requestedAmount = Math.min(remainingToTarget, Math.max(0.05, Number(params.amountUsdc || 0.25)));

      let payment: ArcPaymentProof;
      if (wantSponsored) {
        payment = await this.executeSponsoredPaymentUnified(
          Math.min(0.5, requestedAmount),
          `vault:${vault.vaultId}:${Date.now()}`,
        );
      } else if (params.txHash) {
        const normTx = params.txHash.trim().toLowerCase();
        if (state.usedTxHashes[normTx]) {
          throw new Error(`Arc transaction ${normTx} already redeemed.`);
        }
        payment = await this.arc.verifyInboundPayment(normTx, 0.05, cleanWallet, {
          expectedKind: VAULT_ORDER_KIND.GRAIL_VAULT,
          expectedRefId: vault.vaultId,
        });
        assertPaymentPayerMatches(payment, cleanWallet);
      } else {
        throw new Error("Provide an Arc USDC txHash or enable demoSponsored.");
      }

      const maxAllowedContribution = roundUsdc(
        Math.min(vault.targetUsdc * 1.05, Math.max(remainingToTarget + 0.25, 0.5)),
        4,
      );
      if (payment.amountUsdc > maxAllowedContribution) {
        // L3: Auto-refund over-threshold pending escrow immediately so contributor doesn't wait 1h
        await this.refundOrScheduleRejectedPayment(payment, `vault_over_cap:${vault.vaultId}`, false).catch(() => {});
        throw new Error(
          `Contribution amount ${payment.amountUsdc} exceeds maximum allowed crate threshold (${maxAllowedContribution} USDC remaining).`,
        );
      }

      const txKey = payment.txHash.toLowerCase();
      if (state.usedTxHashes[txKey]) {
        throw new Error(`Replay rejected: Arc transaction ${txKey} already consumed.`);
      }

      const contribId = `contrib_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;

      // H1: Settle VaultRouter escrow on-chain BEFORE crediting contribution / rolling Grail winner
      let settledBeforeDb = false;
      if (payment.orderId && !payment.sponsored && this.arc.settleEscrowedOrder) {
        await this.settleEscrowedOrderStrict(payment, `vault:${vault.vaultId}:${contribId}`);
        settledBeforeDb = true;
      }
      const contribution: VaultContribution = {
        contributionId: contribId,
        contributorWallet: cleanWallet,
        amountUsdc: payment.amountUsdc,
        arcPayment: payment,
        createdAt: new Date().toISOString(),
      };

      const prevFundedUsdc = vault.fundedUsdc;
      const prevHasSponsored = vault.hasSponsoredContributions;
      state.usedTxHashes[txKey] = contribId;
      vault.contributions.push(contribution);
      if (wantSponsored) vault.hasSponsoredContributions = true;
      vault.fundedUsdc = roundUsdc(vault.fundedUsdc + payment.amountUsdc, 4);

      let candidatePrizePull: PullRecord | undefined;
      let candidateRevealPayload: Record<string, unknown> | undefined;

      if (vault.fundedUsdc >= vault.targetUsdc) {
        const totalScaled = vault.contributions.reduce((acc, c) => acc + Math.max(1, Math.round(c.amountUsdc * 10000)), 0);
        // Mix pre-committed secret vault salt so the closing contributor cannot brute-force the winner (#3)
        const entropy = sha256Hex(`${vault.salt}:${payment.txHash}:${payment.blockHash}:${vault.vaultId}:${totalScaled}`);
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

        candidateRevealPayload = {
          schema: "sealpack.grail-vault.revealed.v1",
          vaultId: vault.vaultId,
          crateNumber: vault.crateNumber || 1,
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
        vault.walrusReveal = buildStagedWalrusAnchor(
          this.netCfg.morse.collections.grailVaults,
          `${vault.vaultId}-reveal`,
          candidateRevealPayload,
          this.netCfg,
        );

        const allContribsVerifiedReal =
          vault.contributions.length > 0 &&
          vault.contributions.every(
            (c) =>
              c.arcPayment?.sponsored === false &&
              Boolean(c.arcPayment?.txHash) &&
              Number(c.arcPayment?.blockNumber || 0) > 0,
          );
        const vaultIsSponsored =
          Boolean(vault.hasSponsoredContributions) ||
          vault.contributions.some((c) => c.arcPayment?.sponsored === true);
        const vaultFundingSource: CardFundingSource = vaultIsSponsored
          ? "SPONSORED_DEMO"
          : allContribsVerifiedReal
            ? "REAL_USDC"
            : "UNKNOWN_LEGACY";
        const buybackRate = vaultFundingSource === "REAL_USDC" ? 0.9 : 0;
        const buybackValueUsdc =
          vaultFundingSource === "REAL_USDC" ? roundUsdc(vault.prizeCard.fmvUsdc * buybackRate, 4) : 0;
        const pullId = `vaultpull_${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
        candidatePrizePull = {
          pullId,
          machineId: "sovereign",
          poolId: vault.vaultId,
          batchNumber: vault.crateNumber || 1,
          slotIndex: 0,
          card: vault.prizeCard,
          salt: vault.salt,
          slotCommitment: vault.secretCommitment,
          entropyDigest: entropy,
          payerWallet: winner,
          ownerWallet: winner,
          packPriceUsdc: vault.fundedUsdc,
          buybackRate,
          buybackValueUsdc,
          buybackExpiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          status: "OWNED",
          isDemoSponsored: vaultIsSponsored,
          fundingSource: vaultFundingSource,
          arcPayment: payment,
          // H2: Persist ALL contributor orderIds on the Grail prize card
          vaultOrderIds: Array.from(
            new Set(
              vault.contributions
                .map((c) => c.arcPayment?.orderId)
                .filter((oid): oid is `0x${string}` => Boolean(oid && /^0x[0-9a-fA-F]{64}$/.test(oid)))
                .map((oid) => oid.toLowerCase() as `0x${string}`),
            ),
          ),
          walrusPoolSeal: vault.walrusSeal,
          walrusPullProof: vault.walrusReveal,
          createdAt: revealedAt,
        };
      }

      let repoRes: { vault: GrailVaultState; prizePull?: PullRecord; outboxJobId?: string } | void;
      try {
        repoRes = await this.repo.saveVaultContribution({
          vault,
          txHash: txKey,
          consumedFor: contribId,
          contribution,
          prizePull: candidatePrizePull,
          stateSnapshot: state,
        });
      } catch (err) {
        vault.contributions.pop();
        vault.fundedUsdc = prevFundedUsdc;
        vault.hasSponsoredContributions = prevHasSponsored;
        delete state.usedTxHashes[txKey];
        if (candidatePrizePull) {
          vault.status = "SEALED";
          vault.winnerWallet = undefined;
          vault.winningTxHash = undefined;
          vault.revealedAt = undefined;
          vault.walrusReveal = undefined;
        }
        const errMsg = err instanceof Error ? err.message : String(err);
        const isReplay = /txHash|used_tx|arc_tx|already consumed|already redeemed/i.test(errMsg);
        if (settledBeforeDb && !isReplay) {
          await this.refundOrScheduleRejectedPayment(payment, `vault_contrib_failed:${vault.vaultId}`, true).catch(() => {});
        }
        throw err;
      }

      if (repoRes && "vault" in repoRes) {
        state.activeVault = repoRes.vault;
        if (repoRes.prizePull) {
          this.syncPullsIntoMemory([repoRes.prizePull]);
        }
        if (repoRes.outboxJobId && this.repo.claimNextOutboxJob) {
          const anchorKeys = repoRes.prizePull ? [repoRes.prizePull.pullId, repoRes.vault.vaultId] : [repoRes.vault.vaultId];
          this.kickOutboxAnchor(anchorKeys, repoRes.outboxJobId);
        }
        return redactGrailVault(state.activeVault);
      }

      // Offline JsonFileRepository / custom mock repo path: publish reveal ONLY AFTER repository commit
      if (candidatePrizePull) {
        state.pulls.unshift(candidatePrizePull);
        if (candidateRevealPayload) {
          if (vault.walrusSeal?.mode === "live_walrus_morse" && vault.walrusSeal.entryId !== null) {
            vault.walrusReveal = await this.morse.revealEntryDirect(
              this.netCfg.morse.collections.grailVaults,
              vault.walrusSeal.entryId,
              candidateRevealPayload,
            );
          } else {
            vault.walrusReveal = await this.morse.publishPublicEntry(
              this.netCfg.morse.collections.grailVaults,
              `${vault.vaultId}-reveal`,
              candidateRevealPayload,
            );
          }
          candidatePrizePull.walrusPullProof = vault.walrusReveal;
          await this.repo.saveFullState(state);
        }
      }

      return redactGrailVault(vault);
    } finally {
      this.inflightVaultOps.delete(vault.vaultId);
    }
  }

  async resetVault(actor?: { wallet?: string; isAdmin?: boolean }) {
    await this.ensureInitialized();
    const state = this.state!;
    if (this.inflightVaultOps.has("__reset__")) {
      throw new Error("Vault rotation already in flight, please wait.");
    }
    this.inflightVaultOps.add("__reset__");
    try {
      if (this.repo.loadVaultsSnapshot) {
        const fresh = await this.repo.loadVaultsSnapshot();
        if (fresh) {
          state.activeVault = fresh.activeVault;
          state.archivedVaults = fresh.archivedVaults;
        }
      }

      if (state.activeVault.status === "REVEALED") {
        const archivedVault = state.activeVault;
        const cooldownMs = 15_000;
        const winnerLower = (archivedVault.winnerWallet || "").toLowerCase();
        const actorLower = (actor?.wallet || "").trim().toLowerCase();
        const revealedMs = Date.parse(archivedVault.revealedAt || "0");
        const elapsedMs = Date.now() - (Number.isFinite(revealedMs) ? revealedMs : 0);
        if (actor && !actor.isAdmin && actorLower !== winnerLower && elapsedMs < cooldownMs) {
          throw new Error(
            `Only the crate winner can seal the next crate immediately (public rotation unlocks in ${Math.max(1, Math.ceil((cooldownMs - elapsedMs) / 1000))}s).`,
          );
        }

        const nextCrateNumber = (archivedVault.crateNumber || state.archivedVaults.length + 1) + 1;
        const nextActiveVault = await this.sealVaultToWalrus(
          createGrailVaultState(nextCrateNumber, archivedVault.prizeCard.id),
        );
        state.archivedVaults.unshift(archivedVault);
        state.activeVault = nextActiveVault;
        try {
          const rotRes = await this.repo.rotateVault({
            archivedVault,
            nextActiveVault,
            actorWallet: actor?.wallet,
            isAdmin: actor?.isAdmin,
            stateSnapshot: state,
          });
          if (rotRes && "activeVault" in rotRes) {
            state.activeVault = rotRes.activeVault;
            if (!rotRes.rotated) {
              state.archivedVaults.shift();
            }
          }
        } catch (err) {
          state.archivedVaults.shift();
          state.activeVault = archivedVault;
          throw err;
        }
      }
      return redactGrailVault(state.activeVault);
    } finally {
      this.inflightVaultOps.delete("__reset__");
    }
  }

  // ============================================================================
  // Retention Foundation: Daily Free Pull, Opt-in Public Showcase & Telemetry
  // ============================================================================

  setClockForTests(nowFn: () => Date): void {
    const r = this.repo as unknown as { setClockForTests?: (fn: () => Date) => void };
    r.setClockForTests?.(nowFn);
  }

  async getDailyStatus(wallet: string, nowOverride?: Date): Promise<DailyStatusDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.getDailyStatus) {
      throw new Error("Daily Capsule storage is unavailable on this repository.");
    }
    return this.repo.getDailyStatus(cleanWallet, nowOverride);
  }

  async claimDailyFreePack(
    wallet: string,
    nowOverride?: Date,
    idempotencyKey?: string | null,
  ): Promise<DailyClaimResultDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.claimDailyFreePack) {
      throw new Error("Daily Capsule claim is unavailable on this repository.");
    }
    const res = await this.repo.claimDailyFreePack({
      wallet: cleanWallet,
      stateSnapshot: this.state ?? undefined,
      nowOverride,
      idempotencyKey,
    });
    if (this.repo.kind !== "postgres") {
      this.syncPullsIntoMemory([res.pull]);
    }
    return res;
  }

  async getMyShowcaseSettings(wallet: string): Promise<ShowcaseSettingsDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.getMyShowcaseSettings) {
      throw new Error("Collector Showcase is unavailable on this repository.");
    }
    return this.repo.getMyShowcaseSettings(cleanWallet);
  }

  async updateMyShowcaseSettings(params: {
    wallet: string;
    isPublic: boolean;
    displayName?: string;
    bio?: string;
    featuredCardIds?: string[];
  }): Promise<ShowcaseSettingsDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.updateMyShowcaseSettings) {
      throw new Error("Collector Showcase is unavailable on this repository.");
    }
    return this.repo.updateMyShowcaseSettings({
      wallet: cleanWallet,
      isPublic: params.isPublic,
      displayName: params.displayName,
      bio: params.bio,
      featuredCardIds: params.featuredCardIds,
      stateSnapshot: this.state ?? undefined,
    });
  }

  async getPublicShowcase(targetWallet: string, viewerWallet?: string | null): Promise<PublicShowcaseDTO | null> {
    await this.ensureInitialized();
    const cleanTarget = normalizeEvmAddress(targetWallet, "Valid target EVM wallet address (0x...) is required.");
    const cleanViewer =
      viewerWallet && isValidEvmAddress(viewerWallet)
        ? normalizeEvmAddress(viewerWallet, "Valid viewer EVM wallet address (0x...) is required.")
        : null;
    if (!this.repo.getPublicShowcase) {
      throw new Error("Collector Showcase is unavailable on this repository.");
    }
    return this.repo.getPublicShowcase({
      targetWallet: cleanTarget,
      viewerWallet: cleanViewer,
      stateSnapshot: this.state ?? undefined,
    });
  }

  async getRetentionMetrics(): Promise<RetentionMetricsDTO> {
    await this.ensureInitialized();
    if (!this.repo.getRetentionMetrics) {
      throw new Error("Retention Telemetry is unavailable on this repository.");
    }
    return this.repo.getRetentionMetrics(this.state ?? undefined);
  }

  // ============================================================================
  // Phase 3C: 3-Slab Deck Duel (Async Collection Game)
  // ============================================================================

  async getMyDuelDeck(wallet: string): Promise<DuelDeckDTO | null> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.getMyDuelDeck) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.getMyDuelDeck(cleanWallet);
  }

  async saveDuelDeck(params: {
    wallet: string;
    deckName?: string;
    cardInstanceIds: string[];
  }): Promise<DuelDeckDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.saveDuelDeck) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.saveDuelDeck({
      wallet: cleanWallet,
      deckName: params.deckName,
      cardInstanceIds: params.cardInstanceIds,
    });
  }

  async setDefenseConsent(params: { wallet: string; enabled: boolean }): Promise<DuelDeckDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required.");
    if (!this.repo.setDefenseConsent) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.setDefenseConsent({
      wallet: cleanWallet,
      enabled: params.enabled,
    });
  }

  async listDuelOpponents(params: {
    challengerWallet: string;
    seasonId?: string;
    nowOverride?: Date;
    offerSecretOverride?: string;
  }): Promise<DuelOpponentOfferDTO[]> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.challengerWallet, "Valid challenger EVM wallet address (0x...) is required.");
    if (!this.repo.listDuelOpponents) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.listDuelOpponents({
      challengerWallet: cleanWallet,
      seasonId: params.seasonId,
      nowOverride: params.nowOverride,
      offerSecretOverride: params.offerSecretOverride,
    });
  }

  async playDeckDuel(params: PlayDeckDuelParams): Promise<PlayDeckDuelResultDTO> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.challengerWallet, "Valid challenger EVM wallet address (0x...) is required.");
    if (!this.repo.playDeckDuel) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.playDeckDuel({
      ...params,
      challengerWallet: cleanWallet,
    });
  }

  async getDuelDetail(duelId: string): Promise<DuelRecordDTO | null> {
    await this.ensureInitialized();
    if (!this.repo.getDuelDetail) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.getDuelDetail(duelId);
  }

  async listDuels(params: {
    wallet?: string;
    limit?: number;
    includePractice?: boolean;
  }): Promise<DuelRecordDTO[]> {
    const res = await this.listDuelsPage(params);
    return res.duels;
  }

  async listDuelsPage(params: {
    wallet?: string;
    mode?: unknown;
    includePractice?: boolean;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{
    duels: DuelRecordDTO[];
    pagination: PaginationMetaDTO;
    dailySummary?: DuelDailySummaryDTO;
  }> {
    await this.ensureInitialized();
    const wallet =
      params.wallet && params.wallet.trim()
        ? normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required.")
        : undefined;
    const rawMode = typeof params.mode === "string" ? params.mode.trim().toUpperCase() : "ALL";
    const modeFilter: "ALL" | "RANKED" | "PRACTICE" =
      rawMode === "RANKED" || rawMode === "PRACTICE" ? rawMode : "ALL";
    const parsed = parsePaginationParams(
      {
        page: params.page,
        pageSize: params.pageSize,
        limit: params.limit,
        offset: params.offset,
      },
      { defaultPageSize: 10, legacyDefaultPageSize: 20, maxPageSize: 50 },
    );

    if (this.repo.listDuelsPage) {
      const res = await this.repo.listDuelsPage({
        wallet,
        mode: modeFilter,
        includePractice: params.includePractice,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        duels: res.duels,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
        ...(res.dailySummary ? { dailySummary: res.dailySummary } : {}),
      };
    }

    const fallback = this.repo.listDuels
      ? await this.repo.listDuels({ wallet, limit: 50, includePractice: params.includePractice })
      : [];
    const filtered =
      !params.includePractice || modeFilter === "RANKED"
        ? fallback.filter((d) => d.mode === "RANKED_PVP" || d.mode === "RANKED_BOT")
        : modeFilter === "PRACTICE"
          ? fallback.filter((d) => d.mode === "PRACTICE")
          : fallback;
    return {
      duels: filtered.slice(parsed.offset, parsed.offset + parsed.pageSize),
      pagination: buildPaginationMeta(filtered.length, parsed.page, parsed.pageSize),
    };
  }

  async verifyDuelById(duelId: string): Promise<ReplayVerificationResult | null> {
    await this.ensureInitialized();
    if (!this.repo.verifyDuelById) {
      throw new Error("3-Slab Deck Duel is unavailable on this repository.");
    }
    return this.repo.verifyDuelById(duelId);
  }

  async getDuelStandings(params?: { seasonId?: string; limit?: number }): Promise<DuelStandingDTO[]> {
    const res = await this.getDuelStandingsPage(params);
    return res.standings;
  }

  async getDuelStandingsPage(params?: {
    seasonId?: string;
    page?: unknown;
    pageSize?: unknown;
    limit?: unknown;
    offset?: unknown;
  }): Promise<{ standings: DuelStandingDTO[]; total: number; pagination: PaginationMetaDTO }> {
    await this.ensureInitialized();
    const seasonId = params?.seasonId ? params.seasonId.trim() : undefined;
    const parsed = parsePaginationParams(
      {
        page: params?.page,
        pageSize: params?.pageSize,
        limit: params?.limit,
        offset: params?.offset,
      },
      { defaultPageSize: 10, legacyDefaultPageSize: 50, maxPageSize: 100 },
    );

    if (this.repo.getDuelStandingsPage) {
      const res = await this.repo.getDuelStandingsPage({
        seasonId,
        limit: parsed.pageSize,
        offset: parsed.offset,
      });
      return {
        standings: res.standings,
        total: res.total,
        pagination: buildPaginationMeta(res.total, parsed.page, parsed.pageSize),
      };
    }

    const fallback = this.repo.getDuelStandings ? await this.repo.getDuelStandings({ seasonId, limit: 100 }) : [];
    const sliced = fallback.slice(parsed.offset, parsed.offset + parsed.pageSize).map((s, idx) => ({
      ...s,
      rank: s.rank ?? parsed.offset + idx + 1,
    }));
    return {
      standings: sliced,
      total: fallback.length,
      pagination: buildPaginationMeta(fallback.length, parsed.page, parsed.pageSize),
    };
  }

  async getDuelStandingForWallet(params: {
    seasonId?: string;
    wallet: string;
  }): Promise<DuelStandingDTO | null> {
    await this.ensureInitialized();
    const cleanWallet = normalizeEvmAddress(params.wallet, "Valid EVM wallet address (0x...) is required.");
    if (this.repo.getDuelStandingForWallet) {
      return this.repo.getDuelStandingForWallet({
        seasonId: params.seasonId ? params.seasonId.trim() : undefined,
        wallet: cleanWallet,
      });
    }
    return null;
  }
}
