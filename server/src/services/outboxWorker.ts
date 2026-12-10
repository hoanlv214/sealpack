import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { IStateRepository } from "../db/repository.js";
import type { StagedBuybackAnchorPayload } from "../db/types.js";
import { BroadcastAmbiguousError, type IArcUsdcService } from "./arcUsdc.js";
import type { IArcSlabNftService } from "./arcSlabNft.js";
import type { IMorseWalrusService } from "./morseWalrus.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "./poolEngine.js";
import type { GrailVaultState, PullRecord } from "./store.js";

export interface OutboxWorkerCallbacks {
  onPullsUpdated?: (pulls: PullRecord[]) => void;
  onVaultUpdated?: (vault: GrailVaultState) => void;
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
    private readonly slabNft?: IArcSlabNftService,
    private readonly netCfg: NetworkRuntimeConfig = getNetworkConfig(),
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

        // External side effect strictly OUTSIDE any database transaction
        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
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

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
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

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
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

        const anchor = await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);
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

        const anchor: WalrusSealAnchor =
          entryId !== null
            ? await this.morse.revealEntryDirect(collection, entryId, receiptPayload)
            : await this.morse.publishPublicEntry(collection, entryName, receiptPayload);
        this.assertWalrusLiveIfConfigured(anchor);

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
        const onChainPendingNonce = await this.slabNft.getPendingNonce(info.vaultCustodian);
        const reserved = await this.repo.reserveSlabMint({
          cardInstanceId,
          chainId: this.netCfg.arc.chainId,
          fromAddress: info.vaultCustodian,
          contractAddress: info.contractAddress,
          onChainPendingNonce,
        });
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
          const maybeBroadcasted = /reverted|timed?\s*out|replacement|already known/i.test(msg);
          await this.repo.finalizeSlabMintFailed({
            cardInstanceId: reserved.cardInstanceId,
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            nonce: reserved.nonce,
            reason: msg,
            txBroadcasted: maybeBroadcasted,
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
          const msg = err instanceof Error ? err.message : String(err);
          const maybeBroadcasted = /reverted|timed?\s*out|replacement|already known/i.test(msg);
          await this.repo.finalizeSlabBurnFailed({
            chainId: this.netCfg.arc.chainId,
            fromAddress: info.vaultCustodian,
            nonce: reserved.nonce,
            txBroadcasted: maybeBroadcasted,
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
        const fromAddress = (this.arc.getTreasuryAddress?.() || "").toLowerCase();
        const routerAddr = this.arc.getVaultRouterAddress?.() || fromAddress;

        let orderStatus: number | null = null;
        if (orderId && this.arc.getEscrowedOrderStatus) {
          const st = await this.arc.getEscrowedOrderStatus(orderId);
          orderStatus = st.status;
          if (orderStatus === 3) {
            // Already REFUNDED on-chain via claimRefund or prior relayerRefund -> NEVER double-refund (#4)
            await this.repo.completeVaultSettlementJob?.(orderId);
            await this.repo.markGiftRefunded?.(giftId);
            await this.repo.completeOutboxJob(job.jobId);
            return true;
          }
        }

        const useRelayerRefund = orderId && orderStatus === 1 && this.arc.relayerRefundOrder;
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
            entityId: orderId || `gift:${giftId}`,
            toAddress: useRelayerRefund ? routerAddr : senderWallet.toLowerCase(),
            onChainPendingNonce,
          });
        }

        try {
          if (useRelayerRefund && orderId) {
            const refTx = await this.arc.relayerRefundOrder!(
              orderId,
              `gift_cancelled:${giftId}`,
              allocatedNonce,
            );
            if (allocatedNonce !== undefined && this.repo.markTreasuryNonceResult) {
              await this.repo.markTreasuryNonceResult({
                chainId: this.netCfg.arc.chainId,
                fromAddress,
                nonce: allocatedNonce,
                status: "CONFIRMED",
                txHash: refTx.txHash,
              });
            }
            await this.repo.completeVaultSettlementJob?.(orderId);
          } else {
            const payoutTx = await this.arc.executeBuybackPayout(senderWallet, amountUsdc, {
              payoutId: `gift_refund_${giftId}`,
              walrusRevealSha256: `gift_cancel:${giftId}`,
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
          }
          await this.repo.markGiftRefunded?.(giftId);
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

      throw new Error(`Unsupported outbox jobType: ${job.jobType}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.repo.retryOrFailOutboxJob(job.jobId, msg);
      return true;
    }
  }
}
