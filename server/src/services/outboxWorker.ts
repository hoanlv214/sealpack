import { CONFIG } from "../config.js";
import type { IStateRepository } from "../db/repository.js";
import type { StagedBuybackAnchorPayload } from "../db/p0Types.js";
import type { IArcUsdcService } from "./arcUsdc.js";
import type { IMorseWalrusService } from "./morseWalrus.js";
import { canonicalJson, sha256Hex } from "./poolEngine.js";
import type { PullRecord } from "./store.js";

export interface OutboxWorkerCallbacks {
  onPullsUpdated?: (pulls: PullRecord[]) => void;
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
  private timer: NodeJS.Timeout | null = null;
  private runningLoop = false;

  constructor(
    private readonly repo: IStateRepository,
    private readonly arc: IArcUsdcService,
    private readonly morse: IMorseWalrusService,
    private readonly callbacks: OutboxWorkerCallbacks,
    workerId?: string,
  ) {
    this.workerId = workerId || `worker_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  }

  start(intervalMs = 3000): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.runningLoop) return;
      this.runningLoop = true;
      this.processAllPending(5)
        .catch((err) => {
          console.warn("[OutboxWorker] Background cycle warning:", err instanceof Error ? err.message : err);
        })
        .finally(() => {
          this.runningLoop = false;
        });
    }, intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async processAllPending(maxJobs = 10): Promise<number> {
    let processed = 0;
    for (let i = 0; i < maxJobs; i++) {
      const didWork = await this.processNextJob();
      if (!didWork) break;
      processed += 1;
    }
    return processed;
  }

  async processNextJob(specificJobId?: string): Promise<boolean> {
    if (!this.repo.claimNextOutboxJob || !this.repo.completeOutboxJob || !this.repo.retryOrFailOutboxJob) {
      return false;
    }

    const job = await this.repo.claimNextOutboxJob(this.workerId, specificJobId);
    if (!job) return false;

    try {
      if (job.jobType === "ANCHOR_WALRUS_REVEAL" || job.jobType === "ANCHOR_WALRUS_BUYBACK") {
        const cardInstanceIds = Array.isArray(job.payload.cardInstanceIds)
          ? job.payload.cardInstanceIds.map(String)
          : [];
        const collection = String(job.payload.collection || CONFIG.morseCollections.packPulls);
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

        // External side effect strictly OUTSIDE any database transaction
        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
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
        const collection = String(job.payload.collection || CONFIG.morseCollections.packPulls);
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

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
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
          await this.repo.retryOrFailOutboxJob(job.jobId, "No txHash recorded yet; holding UNKNOWN.");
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
        });

        if (rec.outcome === "CONFIRMED" && this.repo.finalizePayoutConfirmed) {
          const boughtBackAt = new Date().toISOString();
          const res = await this.repo.finalizePayoutConfirmed({
            payoutId: payout.payoutId,
            txHash: rec.txHash,
            blockNumber: rec.blockNumber ?? 0,
            explorerUrl: payout.explorerUrl || `${CONFIG.arcExplorerUrl}/tx/${rec.txHash}`,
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

      throw new Error(`Unsupported outbox jobType: ${job.jobType}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.retryOrFailOutboxJob(job.jobId, msg);
      return true;
    }
  }
}
