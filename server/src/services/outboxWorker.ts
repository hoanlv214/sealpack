import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { IStateRepository } from "../db/repository.js";
import type { OutboxJobType, StagedBuybackAnchorPayload } from "../db/types.js";
import { BroadcastAmbiguousError, type IArcUsdcService } from "./arcUsdc.js";
import { classifySlabTxError, type IArcSlabNftService } from "./arcSlabNft.js";
import type { IMorseWalrusService } from "./morseWalrus.js";
import { canonicalJson, sha256Hex, type MachinePool, type WalrusSealAnchor } from "./poolEngine.js";
import type { GrailVaultState, PullRecord } from "./store.js";

export type OutboxLane = "arc" | "walrus";
export type WalrusCircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export const ARC_OUTBOX_JOB_TYPES: OutboxJobType[] = [
  "SETTLE_VAULT_ORDER",
  "RECONCILE_ARC_PAYOUT",
  "REFUND_GIFT_ORDER",
  "REFUND_BATTLE_ORDER",
  "REFUND_REJECTED_ORDER",
  "RECONCILE_ARC_WITHDRAW",
  "WITHDRAW_ARC_ERC721",
  "BURN_ARC_ERC721",
  "MINT_ARC_ERC721",
];

export const WALRUS_OUTBOX_JOB_TYPES: OutboxJobType[] = [
  "ANCHOR_WALRUS_POOL_SEAL",
  "ANCHOR_WALRUS_VAULT_SEAL",
  "ANCHOR_WALRUS_REVEAL",
  "ANCHOR_WALRUS_BUYBACK",
  "ANCHOR_WALRUS_BATTLE",
  "ANCHOR_WALRUS_GIFT",
  "ANCHOR_WALRUS_TRADE",
  "ANCHOR_WALRUS_VAULT_REVEAL",
];

const WALRUS_JOB_TYPE_SET = new Set<OutboxJobType>(WALRUS_OUTBOX_JOB_TYPES);

export interface OutboxWorkerOptions {
  nowMs?: () => number;
  walrusFailureThreshold?: number;
  walrusBaseCooldownMs?: number;
  walrusMaxCooldownMs?: number;
  arcIntervalMs?: number;
  walrusIntervalMs?: number;
}

export interface OutboxWorkerStatusDTO {
  running: boolean;
  arcLaneBusy: boolean;
  walrusLaneBusy: boolean;
  walrusCircuit: {
    state: WalrusCircuitState;
    consecutiveFailures: number;
    openStreak: number;
    openUntil: string | null;
    lastError: string | null;
    lastFailureAt: string | null;
    lastSuccessAt: string | null;
  };
}

export interface OutboxWorkerCallbacks {
  onPullsUpdated?: (pulls: PullRecord[]) => void;
  onVaultUpdated?: (vault: GrailVaultState) => void;
  onPoolUpdated?: (pool: MachinePool) => void;
  buildBuybackPayload: (ctx: {
    payoutId: string;
    recipientWallet: string;
    totalAmountUsdc: number;
    txHash: string;
    blockNumber: number;
    boughtBackAt: string;
    pulls: PullRecord[];
  }) => StagedBuybackAnchorPayload;
}

export class OutboxWorker {
  private readonly workerId: string;
  private readonly nowMs: () => number;
  private readonly walrusFailureThreshold: number;
  private readonly walrusBaseCooldownMs: number;
  private readonly walrusMaxCooldownMs: number;
  private readonly arcIntervalMsOverride?: number;
  private readonly walrusIntervalMsOverride?: number;

  private arcTimer: NodeJS.Timeout | null = null;
  private walrusTimer: NodeJS.Timeout | null = null;
  private runningArcLoop = false;
  private runningWalrusLoop = false;

  private walrusCircuitState: WalrusCircuitState = "CLOSED";
  private walrusConsecutiveFailures = 0;
  private walrusOpenStreak = 0;
  private walrusOpenUntilMs = 0;
  private walrusLastError: string | null = null;
  private walrusLastFailureAt: string | null = null;
  private walrusLastSuccessAt: string | null = null;

  constructor(
    private readonly repo: IStateRepository,
    private readonly arc: IArcUsdcService,
    private readonly morse: IMorseWalrusService,
    private readonly callbacks: OutboxWorkerCallbacks,
    workerId?: string,
    private readonly slabNft?: IArcSlabNftService,
    private readonly netCfg: NetworkRuntimeConfig = getNetworkConfig(),
    options?: OutboxWorkerOptions,
  ) {
    this.workerId = workerId || `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
    this.nowMs = options?.nowMs ?? (() => Date.now());
    this.walrusFailureThreshold = Math.max(1, options?.walrusFailureThreshold ?? 3);
    this.walrusBaseCooldownMs = Math.max(1_000, options?.walrusBaseCooldownMs ?? 60_000);
    this.walrusMaxCooldownMs = Math.max(this.walrusBaseCooldownMs, options?.walrusMaxCooldownMs ?? 300_000);
    this.arcIntervalMsOverride = options?.arcIntervalMs;
    this.walrusIntervalMsOverride = options?.walrusIntervalMs;
  }

  start(intervalMs = 3000): void {
    const arcMs = Math.max(500, this.arcIntervalMsOverride ?? Math.min(intervalMs, 2000));
    const walrusMs = Math.max(1000, this.walrusIntervalMsOverride ?? Math.max(intervalMs, 3500));

    if (!this.arcTimer) {
      this.arcTimer = setInterval(() => {
        if (this.runningArcLoop) return;
        this.runningArcLoop = true;
        this.processLanePending("arc", 5)
          .catch((err) => {
            console.warn("[OutboxWorker:arc] Background cycle warning:", err instanceof Error ? err.message : err);
          })
          .finally(() => {
            this.runningArcLoop = false;
          });
      }, arcMs);
      this.arcTimer.unref?.();
    }

    if (!this.walrusTimer) {
      this.walrusTimer = setInterval(() => {
        if (this.runningWalrusLoop) return;
        this.runningWalrusLoop = true;
        this.processLanePending("walrus", 3)
          .catch((err) => {
            console.warn("[OutboxWorker:walrus] Background cycle warning:", err instanceof Error ? err.message : err);
          })
          .finally(() => {
            this.runningWalrusLoop = false;
          });
      }, walrusMs);
      this.walrusTimer.unref?.();
    }
  }

  stop(): void {
    if (this.arcTimer) {
      clearInterval(this.arcTimer);
      this.arcTimer = null;
    }
    if (this.walrusTimer) {
      clearInterval(this.walrusTimer);
      this.walrusTimer = null;
    }
  }

  isWalrusCircuitOpen(): boolean {
    return this.walrusCircuitState === "OPEN" && this.nowMs() < this.walrusOpenUntilMs;
  }

  resetWalrusCircuit(): void {
    this.walrusCircuitState = "CLOSED";
    this.walrusConsecutiveFailures = 0;
    this.walrusOpenStreak = 0;
    this.walrusOpenUntilMs = 0;
    this.walrusLastError = null;
  }

  getStatus(): OutboxWorkerStatusDTO {
    return {
      running: Boolean(this.arcTimer || this.walrusTimer),
      arcLaneBusy: this.runningArcLoop,
      walrusLaneBusy: this.runningWalrusLoop,
      walrusCircuit: {
        state: this.walrusCircuitState,
        consecutiveFailures: this.walrusConsecutiveFailures,
        openStreak: this.walrusOpenStreak,
        openUntil: this.walrusOpenUntilMs > 0 ? new Date(this.walrusOpenUntilMs).toISOString() : null,
        lastError: this.walrusLastError,
        lastFailureAt: this.walrusLastFailureAt,
        lastSuccessAt: this.walrusLastSuccessAt,
      },
    };
  }

  private recordWalrusSuccess(): void {
    this.walrusCircuitState = "CLOSED";
    this.walrusConsecutiveFailures = 0;
    this.walrusOpenStreak = 0;
    this.walrusOpenUntilMs = 0;
    this.walrusLastError = null;
    this.walrusLastSuccessAt = new Date(this.nowMs()).toISOString();
  }

  private recordWalrusFailure(errorMsg: string): void {
    if (errorMsg.startsWith("Fail-closed:")) {
      // Deterministic payload integrity errors do not represent a Walrus network outage.
      return;
    }
    const now = this.nowMs();
    this.walrusConsecutiveFailures += 1;
    this.walrusLastError = errorMsg.slice(0, 500);
    this.walrusLastFailureAt = new Date(now).toISOString();

    if (
      this.walrusCircuitState === "HALF_OPEN" ||
      this.walrusConsecutiveFailures >= this.walrusFailureThreshold
    ) {
      this.walrusOpenStreak += 1;
      const cooldownMs = Math.min(
        this.walrusMaxCooldownMs,
        this.walrusBaseCooldownMs * Math.pow(2, Math.max(0, this.walrusOpenStreak - 1)),
      );
      this.walrusCircuitState = "OPEN";
      this.walrusOpenUntilMs = now + cooldownMs;
      console.warn(
        `[OutboxWorker:walrus] Circuit OPEN for ${Math.round(cooldownMs / 1000)}s (failures=${this.walrusConsecutiveFailures}, streak=${this.walrusOpenStreak}): ${this.walrusLastError}`,
      );
    }
  }

  async processLanePending(
    lane: OutboxLane,
    maxJobs = 5,
    opts?: { ignoreCircuitBreaker?: boolean },
  ): Promise<number> {
    const laneJobTypes = lane === "arc" ? ARC_OUTBOX_JOB_TYPES : WALRUS_OUTBOX_JOB_TYPES;
    let limit = Math.max(0, maxJobs);

    if (lane === "walrus" && !opts?.ignoreCircuitBreaker) {
      if (this.isWalrusCircuitOpen()) {
        return 0;
      }
      if (this.walrusCircuitState === "OPEN" && this.nowMs() >= this.walrusOpenUntilMs) {
        this.walrusCircuitState = "HALF_OPEN";
        limit = Math.min(limit, 1);
      } else if (this.walrusCircuitState === "HALF_OPEN") {
        limit = Math.min(limit, 1);
      }
    }

    let processed = 0;
    for (let i = 0; i < limit; i++) {
      if (lane === "walrus" && !opts?.ignoreCircuitBreaker && this.isWalrusCircuitOpen()) {
        break;
      }
      const didWork = await this.processNextJob(undefined, laneJobTypes);
      if (!didWork) break;
      processed += 1;
    }
    return processed;
  }

  async processAllPending(maxJobs = 10, opts?: { ignoreCircuitBreaker?: boolean }): Promise<number> {
    const arcProcessed = await this.processLanePending("arc", maxJobs, opts);
    const remainingBudget = Math.max(0, maxJobs - arcProcessed);
    if (remainingBudget === 0) return arcProcessed;
    const walrusProcessed = await this.processLanePending("walrus", remainingBudget, opts);
    return arcProcessed + walrusProcessed;
  }

  private isNonRealMainnetPayload(payload: Record<string, unknown>): boolean {
    if (this.netCfg.morse.network !== "mainnet") return false;
    if (payload.sponsored === true || payload.isDemoSponsored === true) return true;
    const fs = typeof payload.fundingSource === "string" ? payload.fundingSource.trim().toUpperCase() : "";
    return fs === "SPONSORED_DEMO" || fs === "HOUSE_BOT" || fs === "FREE_DAILY";
  }

  private assertWalrusLiveIfConfigured(anchor: WalrusSealAnchor): void {
    // If live Morse is configured, degraded local_staged fallback MUST retry instead of silently marking ANCHORED (#6)
    const liveConfigured =
      typeof this.morse.isConfigured === "function"
        ? this.morse.isConfigured()
        : Boolean(this.netCfg.morse.privateKey);
    if (liveConfigured && anchor.mode !== "live_walrus_morse") {
      throw new Error(
        `Walrus/Morse anchor degraded to ${anchor.mode} while live Morse is configured; scheduling retry.`,
      );
    }
  }

  private async executeIdempotentRefundPayout(params: {
    idempotencyKey: string;
    deterministicPayoutId: string;
    recipientWallet: string;
    amountUsdc: number;
    anchorRef: string;
    jobAttempts: number;
  }): Promise<"CONFIRMED" | "PENDING_RECONCILE"> {
    const fromAddress = (this.arc.getTreasuryAddress?.() || "").toLowerCase();
    const useDeterministicSigning =
      Boolean(this.repo.reserveRefundPayout) &&
      Boolean(this.repo.finalizePayoutConfirmed) &&
      Boolean(this.repo.finalizePayoutFailed) &&
      Boolean(this.arc.prepareSignedBuybackTransfer) &&
      Boolean(this.arc.broadcastRawSignedTransaction) &&
      Boolean(this.arc.waitForTransactionConfirmation);

    if (useDeterministicSigning && fromAddress && fromAddress !== "0x0000000000000000000000000000000000000000") {
      const onChainPendingNonce = this.arc.getPendingNonce ? await this.arc.getPendingNonce(fromAddress) : 0;
      const reserved = await this.repo.reserveRefundPayout!({
        idempotencyKey: params.idempotencyKey,
        recipientWallet: params.recipientWallet,
        amountUsdc: params.amountUsdc,
        chainId: this.netCfg.arc.chainId,
        fromAddress,
        onChainPendingNonce,
      });

      if (reserved.existing) {
        const existing = reserved.payout;
        if (existing.status === "CONFIRMED") return "CONFIRMED";
        if (existing.txHash && this.arc.reconcilePayoutTransaction) {
          const rec = await this.arc.reconcilePayoutTransaction({
            txHash: existing.txHash,
            toAddress: existing.toAddress,
            valueAtomic: existing.valueAtomic,
            nonce: existing.nonce,
            fromAddress: existing.fromAddress,
            payoutId: params.deterministicPayoutId,
          });
          if (rec.outcome === "CONFIRMED") {
            await this.repo.finalizePayoutConfirmed!({
              payoutId: existing.payoutId,
              txHash: rec.txHash,
              blockNumber: rec.blockNumber ?? 0,
              explorerUrl: existing.explorerUrl || `${this.netCfg.arc.explorerUrl}/tx/${rec.txHash}`,
              boughtBackAt: new Date().toISOString(),
              buildBuybackPayload: this.callbacks.buildBuybackPayload,
            });
            return "CONFIRMED";
          }
          if (rec.outcome === "FAILED") {
            await this.repo.finalizePayoutFailed!({ payoutId: existing.payoutId, reason: rec.reason });
            throw new Error(`Prior refund payout ${existing.payoutId} failed on-chain (${rec.reason}); scheduling retry.`);
          }
          return "PENDING_RECONCILE";
        }
        const createdMs = existing.createdAt ? Date.parse(existing.createdAt) : 0;
        const agedOut = createdMs > 0 && Date.now() - createdMs >= 5 * 60_000;
        if (existing.status === "PENDING" && params.jobAttempts >= 3 && agedOut) {
          await this.repo.finalizePayoutFailed!({
            payoutId: existing.payoutId,
            reason: "Unsigned refund payout exceeded 5m grace window.",
          });
          throw new Error(`Unsigned refund payout ${existing.payoutId} expired; retrying.`);
        }
        return "PENDING_RECONCILE";
      }

      let signed: Awaited<ReturnType<NonNullable<IArcUsdcService["prepareSignedBuybackTransfer"]>>>;
      try {
        signed = await this.arc.prepareSignedBuybackTransfer!({
          toAddress: params.recipientWallet,
          amountUsdc: reserved.totalAmountUsdc,
          nonce: reserved.nonce,
          payoutId: params.deterministicPayoutId,
          walrusRevealSha256: params.anchorRef,
        });
      } catch (signErr) {
        const msg = signErr instanceof Error ? signErr.message : String(signErr);
        await this.repo.finalizePayoutFailed!({ payoutId: reserved.payoutId, reason: `Pre-broadcast sign error: ${msg}` });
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
        const msg = bcErr instanceof Error ? bcErr.message : String(bcErr);
        await this.repo.markPayoutUnknown?.(reserved.payoutId, `Refund broadcast ambiguous: ${msg}`);
        return "PENDING_RECONCILE";
      }

      const conf = await this.arc.waitForTransactionConfirmation!(signed.txHash);
      if (conf.outcome === "CONFIRMED") {
        await this.repo.finalizePayoutConfirmed!({
          payoutId: reserved.payoutId,
          txHash: signed.txHash,
          blockNumber: conf.blockNumber ?? 0,
          explorerUrl: signed.explorerUrl,
          boughtBackAt: new Date().toISOString(),
          buildBuybackPayload: this.callbacks.buildBuybackPayload,
        });
        return "CONFIRMED";
      }
      if (conf.outcome === "FAILED") {
        await this.repo.finalizePayoutFailed!({ payoutId: reserved.payoutId, reason: conf.reason });
        throw new Error(`Refund tx ${signed.txHash} reverted on-chain.`);
      }
      await this.repo.markPayoutUnknown?.(reserved.payoutId, conf.reason);
      return "PENDING_RECONCILE";
    }

    // M2 hardening: without deterministic signing, a blind ERC-20 transfer in direct-treasury mode
    // (no VaultRouter payoutId idempotency) could double-pay on retry. Fail closed instead.
    if (!this.arc.getVaultRouterAddress?.()) {
      throw new Error(
        `Refund ${params.deterministicPayoutId} requires deterministic signing in direct-treasury mode; refusing non-idempotent transfer.`,
      );
    }
    let allocatedNonce: number | undefined;
    if (
      this.repo.allocateTreasuryNonce &&
      this.arc.getPendingNonce &&
      fromAddress &&
      fromAddress !== "0x0000000000000000000000000000000000000000"
    ) {
      const onChainPendingNonce = await this.arc.getPendingNonce(fromAddress);
      allocatedNonce = await this.repo.allocateTreasuryNonce({
        chainId: this.netCfg.arc.chainId,
        fromAddress,
        txPurpose: "VAULT_REFUND",
        entityId: params.deterministicPayoutId,
        toAddress: params.recipientWallet.toLowerCase(),
        onChainPendingNonce,
      });
    }
    try {
      const payoutTx = await this.arc.executeBuybackPayout(params.recipientWallet, params.amountUsdc, {
        payoutId: params.deterministicPayoutId,
        walrusRevealSha256: params.anchorRef,
        nonce: allocatedNonce,
      });
      if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
        await this.repo.markTreasuryNonceResult({
          chainId: this.netCfg.arc.chainId,
          fromAddress,
          nonce: allocatedNonce,
          status: "CONFIRMED",
          txHash: payoutTx.txHash,
        });
      }
      return "CONFIRMED";
    } catch (err) {
      if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
        await this.repo.markTreasuryNonceResult({
          chainId: this.netCfg.arc.chainId,
          fromAddress,
          nonce: allocatedNonce,
          status: err instanceof BroadcastAmbiguousError ? "UNKNOWN" : "FAILED",
          txHash: err instanceof BroadcastAmbiguousError ? err.txHash : null,
        }).catch(() => {});
      }
      throw err;
    }
  }

  private async refundEscrowOrPayout(params: {
    orderId: `0x${string}` | null;
    refundReason: string;
    idempotencyKey: string;
    deterministicPayoutId: string;
    recipientWallet: string;
    amountUsdc: number;
    anchorRef: string;
    jobAttempts: number;
  }): Promise<"CONFIRMED" | "PENDING_RECONCILE"> {
    let orderStatus: number | null = null;
    if (params.orderId && this.arc.getEscrowedOrderStatus) {
      const st = await this.arc.getEscrowedOrderStatus(params.orderId);
      orderStatus = st.status;
      if (orderStatus === 3) {
        await this.repo.completeVaultSettlementJob?.(params.orderId);
        return "CONFIRMED";
      }
    }

    if (params.orderId && orderStatus === 1 && this.arc.relayerRefundOrder) {
      const fromAddress = (this.arc.getTreasuryAddress?.() || "").toLowerCase();
      const routerAddr = this.arc.getVaultRouterAddress?.() || fromAddress;
      let allocatedNonce: number | undefined;
      if (
        this.repo.allocateTreasuryNonce &&
        this.arc.getPendingNonce &&
        fromAddress &&
        fromAddress !== "0x0000000000000000000000000000000000000000"
      ) {
        const onChainPendingNonce = await this.arc.getPendingNonce(fromAddress);
        allocatedNonce = await this.repo.allocateTreasuryNonce({
          chainId: this.netCfg.arc.chainId,
          fromAddress,
          txPurpose: "VAULT_REFUND",
          entityId: params.orderId,
          toAddress: routerAddr,
          onChainPendingNonce,
        });
      }
      try {
        const refTx = await this.arc.relayerRefundOrder(params.orderId, params.refundReason, allocatedNonce);
        if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
          await this.repo.markTreasuryNonceResult({
            chainId: this.netCfg.arc.chainId,
            fromAddress,
            nonce: allocatedNonce,
            status: "CONFIRMED",
            txHash: refTx.txHash,
          });
        }
        await this.repo.completeVaultSettlementJob?.(params.orderId);
        return "CONFIRMED";
      } catch (err) {
        if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
          await this.repo.markTreasuryNonceResult({
            chainId: this.netCfg.arc.chainId,
            fromAddress,
            nonce: allocatedNonce,
            status: err instanceof BroadcastAmbiguousError ? "UNKNOWN" : "FAILED",
            txHash: err instanceof BroadcastAmbiguousError ? err.txHash : null,
          }).catch(() => {});
        }
        throw err;
      }
    }

    if (params.orderId && orderStatus !== null && orderStatus !== 2) {
      throw new Error(`Cannot issue payout refund for order ${params.orderId} in unexpected on-chain status=${orderStatus}.`);
    }

    return this.executeIdempotentRefundPayout({
      idempotencyKey: params.idempotencyKey,
      deterministicPayoutId: params.deterministicPayoutId,
      recipientWallet: params.recipientWallet,
      amountUsdc: params.amountUsdc,
      anchorRef: params.anchorRef,
      jobAttempts: params.jobAttempts,
    });
  }

  async processNextJob(specificJobId?: string, jobTypes?: OutboxJobType[]): Promise<boolean> {
    if (!this.repo.claimNextOutboxJob || !this.repo.completeOutboxJob || !this.repo.retryOrFailOutboxJob) {
      return false;
    }

    const job = await this.repo.claimNextOutboxJob(this.workerId, specificJobId, jobTypes);
    if (!job) return false;

    const isWalrusJob = WALRUS_JOB_TYPE_SET.has(job.jobType);
    let didLiveWalrusWrite = false;

    try {
      if (job.jobType === "ANCHOR_WALRUS_REVEAL" || job.jobType === "ANCHOR_WALRUS_BUYBACK") {
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || this.netCfg.morse.collections.packPulls);
        const entryName = String(job.payload.entryName || job.jobId);
        const receiptPayload = (job.payload.receiptPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(receiptPayload));
        const declaredSha = job.payload.receiptContentSha256 ? String(job.payload.receiptContentSha256) : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: receiptPayload SHA-256 (${computedPayloadSha}) does not match declared receiptContentSha256 (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        if (job.jobType === "ANCHOR_WALRUS_REVEAL" && this.isNonRealMainnetPayload(receiptPayload)) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        // External side effect strictly OUTSIDE any database transaction
        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;
        const walrusBlobSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(receiptPayload));
        if (walrusBlobSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: Walrus uploaded SHA-256 (${walrusBlobSha256}) does not match expected receiptContentSha256 (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusProofAnchored && cardInstanceIds.length > 0) {
          const updatedPulls = await this.repo.recordWalrusProofAnchored({
            cardInstanceIds,
            proofKind: job.jobType === "ANCHOR_WALRUS_REVEAL" ? "REVEAL_RECEIPT" : "BUYBACK_RECEIPT",
            receiptContentSha256,
            walrusBlobId: anchor.blobId || null,
            walrusBlobSha256,
            anchor,
          });
          if (updatedPulls.length > 0) {
            this.callbacks.onPullsUpdated?.(updatedPulls);
          }
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "ANCHOR_WALRUS_BATTLE") {
        const battleId = String(job.payload.battleId || "");
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || this.netCfg.morse.collections.packPulls);
        const entryName = String(job.payload.entryName || battleId || job.jobId);
        const receiptPayload = (job.payload.receiptPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(receiptPayload));
        const declaredSha = job.payload.receiptContentSha256 ? String(job.payload.receiptContentSha256) : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: battle receiptPayload SHA-256 (${computedPayloadSha}) does not match declared (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        if (this.isNonRealMainnetPayload(receiptPayload)) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;
        const walrusBlobSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(receiptPayload));
        if (walrusBlobSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: battle Walrus SHA-256 (${walrusBlobSha256}) mismatch (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusBattleAnchored && battleId) {
          const updatedPulls = await this.repo.recordWalrusBattleAnchored({
            battleId,
            cardInstanceIds,
            receiptContentSha256,
            walrusBlobId: anchor.blobId || null,
            walrusBlobSha256,
            anchor,
          });
          if (updatedPulls.length > 0) {
            this.callbacks.onPullsUpdated?.(updatedPulls);
          }
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "ANCHOR_WALRUS_GIFT") {
        const giftId = String(job.payload.giftId || "");
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || this.netCfg.morse.collections.packPulls);
        const entryName = String(job.payload.entryName || giftId || job.jobId);
        const receiptPayload = (job.payload.receiptPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(receiptPayload));
        const declaredSha = job.payload.receiptContentSha256 ? String(job.payload.receiptContentSha256) : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: gift receiptPayload SHA-256 (${computedPayloadSha}) does not match declared (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        if (this.isNonRealMainnetPayload(receiptPayload)) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;
        const walrusBlobSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(receiptPayload));
        if (walrusBlobSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: gift Walrus SHA-256 (${walrusBlobSha256}) mismatch (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusGiftAnchored && giftId) {
          const updatedPulls = await this.repo.recordWalrusGiftAnchored({
            giftId,
            cardInstanceIds,
            receiptContentSha256,
            walrusBlobId: anchor.blobId || null,
            walrusBlobSha256,
            anchor,
          });
          if (updatedPulls.length > 0) {
            this.callbacks.onPullsUpdated?.(updatedPulls);
          }
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "ANCHOR_WALRUS_TRADE") {
        const tradeId = String(job.payload.tradeId || "");
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || this.netCfg.morse.collections.packPulls);
        const entryName = String(job.payload.entryName || tradeId || job.jobId);
        const receiptPayload = (job.payload.receiptPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(receiptPayload));
        const declaredSha = job.payload.receiptContentSha256 ? String(job.payload.receiptContentSha256) : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: trade receiptPayload SHA-256 (${computedPayloadSha}) does not match declared (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        if (this.netCfg.morse.network === "mainnet" && !this.netCfg.morse.anchorFreeTrades) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;
        const walrusBlobSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(receiptPayload));
        if (walrusBlobSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: trade Walrus SHA-256 (${walrusBlobSha256}) mismatch (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusTradeAnchored && tradeId) {
          await this.repo.recordWalrusTradeAnchored({
            tradeId,
            cardInstanceIds,
            receiptContentSha256,
            walrusBlobId: anchor.blobId || null,
            walrusBlobSha256,
            anchor,
          });
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "ANCHOR_WALRUS_VAULT_REVEAL") {
        const vaultId = String(job.payload.vaultId || "");
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || this.netCfg.morse.collections.grailVaults);
        const entryName = String(job.payload.entryName || `${vaultId}-reveal`);
        const rawEntryId = job.payload.entryId;
        const entryId = rawEntryId !== null && rawEntryId !== undefined && Number.isFinite(Number(rawEntryId))
          ? Number(rawEntryId)
          : null;
        const receiptPayload = (job.payload.receiptPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(receiptPayload));
        const declaredSha = job.payload.receiptContentSha256 ? String(job.payload.receiptContentSha256) : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: vault receiptPayload SHA-256 (${computedPayloadSha}) does not match declared (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        if (this.isNonRealMainnetPayload(receiptPayload)) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        const anchor: WalrusSealAnchor =
          entryId !== null
            ? await this.morse.revealEntryDirect(collection, entryId, receiptPayload)
            : await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;

        const walrusBlobSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(receiptPayload));
        if (walrusBlobSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: vault Walrus SHA-256 (${walrusBlobSha256}) mismatch (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusVaultRevealed && vaultId) {
          const res = await this.repo.recordWalrusVaultRevealed({
            vaultId,
            cardInstanceIds,
            receiptContentSha256,
            walrusBlobId: anchor.blobId || null,
            walrusBlobSha256,
            anchor,
          });
          if (res.updatedPulls.length > 0) {
            this.callbacks.onPullsUpdated?.(res.updatedPulls);
          }
          if (res.updatedVault) {
            this.callbacks.onVaultUpdated?.(res.updatedVault);
          }
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "ANCHOR_WALRUS_POOL_SEAL") {
        const machineId = String(job.payload.machineId || "");
        const poolId = String(job.payload.poolId || "");
        const collection = String(job.payload.collection || this.netCfg.morse.collections.packPools);
        const entryName = String(job.payload.entryName || poolId || job.jobId);
        const sealPayload = (job.payload.sealPayload as Record<string, unknown>) || {};
        const computedPayloadSha = sha256Hex(canonicalJson(sealPayload));
        const declaredSha = job.payload.receiptContentSha256
          ? String(job.payload.receiptContentSha256)
          : computedPayloadSha;
        if (computedPayloadSha !== declaredSha) {
          throw new Error(
            `Fail-closed: pool sealPayload SHA-256 (${computedPayloadSha}) does not match declared (${declaredSha}).`,
          );
        }
        const receiptContentSha256 = computedPayloadSha;

        const anchor = await this.morse.sealEntry(collection, entryName, sealPayload);
        this.assertWalrusLiveIfConfigured(anchor);
        didLiveWalrusWrite = true;
        const walrusSha256 = anchor.contentSha256 || sha256Hex(canonicalJson(sealPayload));
        if (walrusSha256 !== receiptContentSha256) {
          throw new Error(
            `Fail-closed: pool Walrus SHA-256 (${walrusSha256}) mismatch (${receiptContentSha256}).`,
          );
        }

        if (this.repo.recordWalrusPoolSealed && machineId && poolId) {
          const res = await this.repo.recordWalrusPoolSealed({
            machineId,
            poolId,
            receiptContentSha256,
            anchor,
          });
          if (res.updatedPool) {
            this.callbacks.onPoolUpdated?.(res.updatedPool);
          }
        }

        await this.repo.completeOutboxJob(job.jobId);
        return true;
      }

      if (job.jobType === "RECONCILE_ARC_PAYOUT") {
        const payoutId = String(job.payload.payoutId || "");
        if (!payoutId || !this.repo.getPayoutById) {
          throw new Error("Missing payoutId or repository payout reader.");
        }
        const payout = await this.repo.getPayoutById(payoutId);
        if (!payout) {
          throw new Error(`Payout ${payoutId} not found for reconciliation.`);
        }
        if (payout.status === "CONFIRMED" || payout.status === "FAILED") {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        if (!payout.txHash) {
          // Only unlock an unsigned PENDING payout after BOTH >=3 attempts AND a 5-minute grace window
          // so a slow prepareTransactionRequest RPC call can never race into a double payout (#2)
          const createdMs = payout.createdAt ? Date.parse(payout.createdAt) : 0;
          const agedOut = createdMs > 0 && Date.now() - createdMs >= 5 * 60_000;
          if (payout.status === "PENDING" && job.attempts >= 3 && agedOut && this.repo.finalizePayoutFailed) {
            await this.repo.finalizePayoutFailed({
              payoutId: payout.payoutId,
              reason: "Payout never signed/broadcast after 5m grace window; restoring cards to OWNED.",
            });
            await this.repo.completeOutboxJob(job.jobId);
            return true;
          }
          await this.repo.retryOrFailOutboxJob(job.jobId, "No txHash recorded yet; holding PENDING within grace window.");
          return true;
        }
        if (!this.arc.reconcilePayoutTransaction) {
          await this.repo.retryOrFailOutboxJob(job.jobId, "Arc reconciliation method not available.");
          return true;
        }

        // External Arc RPC call strictly OUTSIDE any DB transaction
        const rec = await this.arc.reconcilePayoutTransaction({
          txHash: payout.txHash,
          toAddress: payout.toAddress,
          valueAtomic: payout.valueAtomic,
          nonce: payout.nonce,
          fromAddress: payout.fromAddress,
          payoutId: payout.payoutId,
        });

        if (rec.outcome === "CONFIRMED" && this.repo.finalizePayoutConfirmed) {
          const boughtBackAt = new Date().toISOString();
          const res = await this.repo.finalizePayoutConfirmed({
            payoutId: payout.payoutId,
            txHash: rec.txHash,
            blockNumber: rec.blockNumber ?? 0,
            explorerUrl: payout.explorerUrl || `${this.netCfg.arc.explorerUrl}/tx/${rec.txHash}`,
            boughtBackAt,
            buildBuybackPayload: this.callbacks.buildBuybackPayload,
          });
          this.callbacks.onPullsUpdated?.(res.updatedPulls);
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        if (rec.outcome === "FAILED" && this.repo.finalizePayoutFailed) {
          await this.repo.finalizePayoutFailed({
            payoutId: payout.payoutId,
            reason: rec.reason,
          });
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        // UNKNOWN: do NOT rollback cards; reschedule reconciliation safely
        await this.repo.retryOrFailOutboxJob(job.jobId, rec.reason);
        return true;
      }

      if (job.jobType === "MINT_ARC_ERC721") {
        const cardInstanceId = String(job.payload.cardInstanceId || "");
        if (!cardInstanceId || !this.slabNft || !this.repo.reserveSlabMint || !this.repo.finalizeSlabMintConfirmed || !this.repo.finalizeSlabMintFailed) {
          throw new Error("Missing cardInstanceId or slabNft repository handlers.");
        }
        const info = this.slabNft.getContractInfo();
        if (!info.enabled || !info.contractAddress || !info.vaultCustodian) {
          await this.repo.retryOrFailOutboxJob(job.jobId, "ERC-721 Slab contract not enabled yet.");
          return true;
        }
        // H4: Never mint an ERC-721 slab until every backing VaultRouter escrow order is SETTLED (status=2)
        if (this.repo.getVaultOrderIdsForCards && this.arc.getEscrowedOrderStatus) {
          const orderIds = await this.repo.getVaultOrderIdsForCards([cardInstanceId]);
          for (const oid of orderIds) {
            if (!/^0x[0-9a-fA-F]{64}$/.test(oid)) continue;
            const st = await this.arc.getEscrowedOrderStatus(oid as `0x${string}`);
            if (st.status === 3) {
              console.error(`[OutboxWorker:SECURITY_ALERT] Backing escrow ${oid} for card ${cardInstanceId} was REFUNDED; freezing card and aborting mint.`);
              await this.repo.freezeCardsForRefundedOrder?.({
                orderId: oid,
                reason: "Escrow order REFUNDED on-chain detected before MINT_ARC_ERC721",
              });
              await this.repo.completeOutboxJob(job.jobId);
              return true;
            }
            if (st.status !== 2) {
              await this.repo.retryOrFailOutboxJob(
                job.jobId,
                `Waiting for escrow order ${oid} to settle (status=${st.status}) before minting ERC-721.`,
              );
              return true;
            }
          }
        }
        const onChainPendingNonce = await this.slabNft.getPendingNonce(info.vaultCustodian);
        let reserved: Awaited<ReturnType<NonNullable<IStateRepository["reserveSlabMint"]>>>;
        try {
          reserved = await this.repo.reserveSlabMint({
            cardInstanceId,
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            contractAddress: info.contractAddress,
            onChainPendingNonce,
            isMainnet: this.netCfg.isMainnet,
          });
        } catch (resErr) {
          const resMsg = resErr instanceof Error ? resErr.message : String(resErr);
          if (
            /already has an ERC-721 mint in flight/i.test(resMsg) &&
            this.slabNft.getOnChainTokenIdForCard &&
            this.repo.recoverStuckMintConfirmed
          ) {
            const onChain = await this.slabNft.getOnChainTokenIdForCard(cardInstanceId, info.contractAddress);
            if (onChain.minted && onChain.tokenId) {
              await this.repo.recoverStuckMintConfirmed({
                cardInstanceId,
                contractAddress: onChain.contractAddress,
                tokenId: onChain.tokenId,
              });
              await this.repo.completeOutboxJob(job.jobId);
              return true;
            }
          }
          throw resErr;
        }
        if (reserved.alreadyMinted) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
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
          await this.repo.completeOutboxJob(job.jobId);
          return true;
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

      if (job.jobType === "BURN_ARC_ERC721") {
        const cardInstanceId = String(job.payload.cardInstanceId || "");
        if (!cardInstanceId || !this.slabNft || !this.repo.reserveSlabBurn || !this.repo.finalizeSlabBurnConfirmed || !this.repo.finalizeSlabBurnFailed) {
          throw new Error("Missing cardInstanceId or burn repository handlers.");
        }
        const info = this.slabNft.getContractInfo();
        if (!info.enabled || !info.contractAddress || !info.vaultCustodian) {
          await this.repo.retryOrFailOutboxJob(job.jobId, "ERC-721 Slab contract not enabled yet.");
          return true;
        }
        const onChainPendingNonce = await this.slabNft.getPendingNonce(info.vaultCustodian);
        const reserved = await this.repo.reserveSlabBurn({
          cardInstanceId,
          chainId: this.netCfg.arc.chainId,
          fromAddress: info.vaultCustodian,
          contractAddress: info.contractAddress,
          onChainPendingNonce,
        });
        if (reserved.skipBurn) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        try {
          const receipt = await this.slabNft.burnVaultedSlab({
            tokenId: reserved.tokenId,
            nonce: reserved.nonce,
            contractAddress: reserved.contractAddress,
          });
          await this.repo.finalizeSlabBurnConfirmed({
            cardInstanceId: reserved.cardInstanceId,
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            nonce: reserved.nonce,
            txHash: receipt.txHash,
          });
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        } catch (err) {
          const cls = classifySlabTxError(err);
          await this.repo.finalizeSlabBurnFailed({
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            nonce: reserved.nonce,
            txBroadcasted: cls.txBroadcasted,
            txHash: cls.txHash,
          });
          throw err;
        }
      }

      if (job.jobType === "SETTLE_VAULT_ORDER") {
        const orderId = String(job.payload.orderId || "") as `0x${string}`;
        const anchorRef = String(job.payload.anchorRef || job.jobId);
        if (!orderId || !/^0x[0-9a-fA-F]{64}$/.test(orderId)) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        if (this.arc.getEscrowedOrderStatus) {
          const st = await this.arc.getEscrowedOrderStatus(orderId);
          if (st.status === 2) {
            // Already SETTLED on-chain
            await this.repo.completeOutboxJob(job.jobId);
            return true;
          }
          if (st.status === 3) {
            console.error(`[OutboxWorker:SECURITY_ALERT] Delivered order ${orderId} was REFUNDED on-chain; freezing affected cards.`);
            await this.repo.freezeCardsForRefundedOrder?.({
              orderId,
              reason: "Escrow order detected REFUNDED during SETTLE_VAULT_ORDER",
            });
            await this.repo.completeOutboxJob(job.jobId);
            return true;
          }
          if (st.status !== 1) {
            throw new Error(`Escrow order ${orderId} cannot be settled from status=${st.status}.`);
          }
        }
        if (!this.arc.settleEscrowedOrder) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        const fromAddress = (this.arc.getTreasuryAddress?.() || "").toLowerCase();
        const routerAddr = this.arc.getVaultRouterAddress?.() || fromAddress;
        let allocatedNonce: number | undefined;
        if (this.repo.allocateTreasuryNonce && this.arc.getPendingNonce && fromAddress && fromAddress !== "0x0000000000000000000000000000000000000000") {
          const onChainPendingNonce = await this.arc.getPendingNonce(fromAddress);
          allocatedNonce = await this.repo.allocateTreasuryNonce({
            chainId: this.netCfg.arc.chainId,
            fromAddress,
            txPurpose: "VAULT_SETTLE",
            entityId: orderId,
            toAddress: routerAddr,
            onChainPendingNonce,
          });
        }
        try {
          const settled = await this.arc.settleEscrowedOrder(orderId, anchorRef, allocatedNonce);
          if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
            await this.repo.markTreasuryNonceResult({
              chainId: this.netCfg.arc.chainId,
              fromAddress,
              nonce: allocatedNonce,
              status: "CONFIRMED",
              txHash: settled.txHash,
            });
          }
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        } catch (err) {
          if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
            await this.repo.markTreasuryNonceResult({
              chainId: this.netCfg.arc.chainId,
              fromAddress,
              nonce: allocatedNonce,
              status: err instanceof BroadcastAmbiguousError ? "UNKNOWN" : "FAILED",
              txHash: err instanceof BroadcastAmbiguousError ? err.txHash : null,
            }).catch(() => {});
          }
          throw err;
        }
      }

      if (job.jobType === "REFUND_GIFT_ORDER") {
        const giftId = String(job.payload.giftId || "");
        const senderWallet = String(job.payload.senderWallet || "");
        const amountUsdc = Number(job.payload.amountUsdc || 0);
        const orderIdRaw = job.payload.orderId ? String(job.payload.orderId) : null;
        if (!giftId || !senderWallet || amountUsdc <= 0) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        const orderId = orderIdRaw && /^0x[0-9a-fA-F]{64}$/.test(orderIdRaw) ? (orderIdRaw as `0x${string}`) : null;
        const outcome = await this.refundEscrowOrPayout({
          orderId,
          refundReason: `gift_cancelled:${giftId}`,
          idempotencyKey: `refund_gift:${giftId}`,
          deterministicPayoutId: `gift_refund_${giftId}`,
          recipientWallet: senderWallet,
          amountUsdc,
          anchorRef: `gift_cancel:${giftId}`,
          jobAttempts: job.attempts,
        });
        if (outcome === "CONFIRMED") {
          await this.repo.markGiftRefunded?.(giftId);
          await this.repo.completeOutboxJob(job.jobId);
        } else {
          await this.repo.retryOrFailOutboxJob(job.jobId, `Gift refund ${giftId} pending reconciliation (no duplicate send).`);
        }
        return true;
      }

      if (job.jobType === "REFUND_BATTLE_ORDER") {
        const battleId = String(job.payload.battleId || "");
        const seatIndex = Number(job.payload.seatIndex ?? 0);
        const wallet = String(job.payload.wallet || "");
        const amountUsdc = Number(job.payload.amountUsdc || 0);
        const orderIdRaw = job.payload.orderId ? String(job.payload.orderId) : null;
        if (!battleId || !wallet || amountUsdc <= 0) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        const orderId = orderIdRaw && /^0x[0-9a-fA-F]{64}$/.test(orderIdRaw) ? (orderIdRaw as `0x${string}`) : null;
        const outcome = await this.refundEscrowOrPayout({
          orderId,
          refundReason: `battle_cancelled:${battleId}:s${seatIndex}`,
          idempotencyKey: `refund_battle:${battleId}:s${seatIndex}`,
          deterministicPayoutId: `battle_refund_${battleId}_s${seatIndex}`,
          recipientWallet: wallet,
          amountUsdc,
          anchorRef: `battle_cancel:${battleId}:s${seatIndex}`,
          jobAttempts: job.attempts,
        });
        if (outcome === "CONFIRMED") {
          await this.repo.completeOutboxJob(job.jobId);
        } else {
          await this.repo.retryOrFailOutboxJob(job.jobId, `Battle refund ${battleId}:s${seatIndex} pending reconciliation.`);
        }
        return true;
      }

      if (job.jobType === "REFUND_REJECTED_ORDER") {
        const orderIdRaw = String(job.payload.orderId || "");
        const recipientWallet = String(job.payload.recipientWallet || "");
        const amountUsdc = Number(job.payload.amountUsdc || 0);
        const reason = String(job.payload.reason || "rejected_order");
        if (!orderIdRaw || !recipientWallet || amountUsdc <= 0) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        const orderId = /^0x[0-9a-fA-F]{64}$/.test(orderIdRaw) ? (orderIdRaw as `0x${string}`) : null;
        const orderKey = orderIdRaw.toLowerCase();
        const outcome = await this.refundEscrowOrPayout({
          orderId,
          refundReason: reason.slice(0, 120),
          idempotencyKey: `refund_rejected_order:${orderKey}`,
          deterministicPayoutId: `rejected_refund_${orderKey}`,
          recipientWallet,
          amountUsdc,
          anchorRef: `rejected:${orderKey}`,
          jobAttempts: job.attempts,
        });
        if (outcome === "CONFIRMED") {
          await this.repo.completeOutboxJob(job.jobId);
        } else {
          await this.repo.retryOrFailOutboxJob(job.jobId, `Rejected order refund ${orderKey} pending reconciliation.`);
        }
        return true;
      }

      if (job.jobType === "RECONCILE_ARC_WITHDRAW") {
        const cardInstanceId = String(job.payload.cardInstanceId || "");
        if (!cardInstanceId || !this.slabNft) {
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }
        const info = this.slabNft.getContractInfo();
        if (!info.enabled || !info.vaultCustodian) {
          await this.repo.retryOrFailOutboxJob(job.jobId, "ERC-721 Slab contract not enabled for withdraw reconcile.");
          return true;
        }
        const tokenId = job.payload.tokenId ? String(job.payload.tokenId) : null;
        const contractAddress = job.payload.contractAddress
          ? String(job.payload.contractAddress)
          : info.contractAddress || undefined;
        const txHash = job.payload.txHash ? String(job.payload.txHash) : null;
        const nonce = typeof job.payload.nonce === "number" ? job.payload.nonce : null;
        const recipientWallet = job.payload.recipientWallet ? String(job.payload.recipientWallet) : null;

        if (!tokenId) {
          await this.repo.retryOrFailOutboxJob(job.jobId, "Missing tokenId for RECONCILE_ARC_WITHDRAW.");
          return true;
        }

        const onChain = await this.slabNft.verifyOnChainOwner({ tokenId, contractAddress });
        const vaultLower = info.vaultCustodian.toLowerCase();
        if (onChain.onChainOwner && onChain.onChainOwner.toLowerCase() !== vaultLower) {
          await this.repo.recoverStuckWithdrawConfirmed?.({
            cardInstanceId,
            recipientWallet: onChain.onChainOwner.toLowerCase(),
            txHash,
          });
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        let definitivelyFailed = false;
        if (txHash && this.slabNft.getTransactionReceiptStatus) {
          const st = await this.slabNft.getTransactionReceiptStatus(txHash);
          if (st === "REVERTED") definitivelyFailed = true;
        }
        if (!definitivelyFailed && nonce !== null && this.arc.getConfirmedNonce) {
          const confirmedNonce = await this.arc.getConfirmedNonce(info.vaultCustodian);
          if (confirmedNonce > nonce) {
            const recheck = await this.slabNft.verifyOnChainOwner({ tokenId, contractAddress });
            if (recheck.onChainOwner && recheck.onChainOwner.toLowerCase() !== vaultLower) {
              await this.repo.recoverStuckWithdrawConfirmed?.({
                cardInstanceId,
                recipientWallet: recheck.onChainOwner.toLowerCase(),
                txHash,
              });
              await this.repo.completeOutboxJob(job.jobId);
              return true;
            }
            definitivelyFailed = true;
          }
        }

        if (definitivelyFailed) {
          await this.repo.resetStuckWithdrawPendingToOwned?.({
            cardInstanceId,
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            nonce,
            reason: `Withdraw tx ${txHash || "unknown"} definitively failed/superseded on-chain; token verified still in vault custody.`,
          });
          await this.repo.completeOutboxJob(job.jobId);
          return true;
        }

        await this.repo.retryOrFailOutboxJob(
          job.jobId,
          `Withdraw tx ${txHash || "pending"} still ambiguous for ${cardInstanceId} (recipient=${recipientWallet || "unknown"}); keeping WITHDRAW_PENDING.`,
        );
        return true;
      }

      throw new Error(`Unsupported outbox jobType: ${job.jobType}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isWalrusJob) {
        this.recordWalrusFailure(msg);
      }
      await this.repo.retryOrFailOutboxJob(job.jobId, msg);
      return true;
    } finally {
      if (didLiveWalrusWrite) {
        this.recordWalrusSuccess();
      }
    }
  }
}
