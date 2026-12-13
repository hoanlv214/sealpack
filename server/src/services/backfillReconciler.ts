import type { NetworkRuntimeConfig } from "../config.js";
import type { IStateRepository } from "../db/repository.js";
import type { IArcSlabNftService } from "./arcSlabNft.js";
import type { IArcUsdcService } from "./arcUsdc.js";
import type { OutboxWorker } from "./outboxWorker.js";
import { canonicalJson, sha256Hex, type MachinePool } from "./poolEngine.js";
import type { PullRecord } from "./store.js";

export type BackfillScope = "nonces" | "settlement" | "walrus" | "mint" | "payout";

const ALL_SCOPES: BackfillScope[] = ["nonces", "settlement", "walrus", "mint", "payout"];

export interface BackfillRunOptions {
  dryRun?: boolean;
  scopes?: BackfillScope[];
  limit?: number;
  staleNonceSeconds?: number;
  staleMintSeconds?: number;
  stalePayoutSeconds?: number;
}

export interface BackfillReportDTO {
  startedAt: string;
  finishedAt: string;
  dryRun: boolean;
  skippedBecauseRunning?: boolean;
  scopes: BackfillScope[];
  nonces: {
    inspected: number;
    releasedGapNonces: number[];
    markedUnknownNonces: number[];
    skippedReason?: string;
  };
  settlement: {
    scanned: number;
    markedCompletedOnChain: number;
    enqueued: number;
    skippedRefundedOrMissing: number;
    frozenCardsCount: number;
    errors: string[];
  };
  walrus: {
    poolsScanned: number;
    poolsEnqueued: number;
    proofsScanned: number;
    proofsEnqueued: number;
    skippedHashMismatch: number;
    errors: string[];
  };
  mint: {
    stuckScanned: number;
    recoveredOnChain: number;
    resetAndRequeued: number;
    orphanUnmintedScanned: number;
    orphanUnmintedEnqueued: number;
    stuckWithdrawScanned: number;
    withdrawRecoveredOnChain: number;
    skippedReason?: string;
    errors: string[];
  };
  payout: {
    scanned: number;
    enqueued: number;
    errors: string[];
  };
}

export class BackfillReconciler {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly repo: IStateRepository,
    private readonly arc: IArcUsdcService,
    private readonly slabNft: IArcSlabNftService,
    private readonly outboxWorker: OutboxWorker,
    private readonly netCfg: NetworkRuntimeConfig,
    private readonly helpers: {
      buildPoolSealPayload: (pool: MachinePool) => Record<string, unknown>;
    },
  ) {}

  start(intervalMs = 5 * 60_000): void {
    if (this.timer) return;
    const safeMs = Math.max(15_000, intervalMs);
    this.timer = setInterval(() => {
      this.runBackfill({ dryRun: false, limit: 25 }).catch((err) => {
        console.warn("[BackfillReconciler] Periodic backfill warning:", err instanceof Error ? err.message : err);
      });
    }, safeMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  async runStartupRecovery(): Promise<BackfillReportDTO | null> {
    try {
      const released = await this.repo.releaseStaleProcessingJobs?.(120);
      if (released && released.releasedJobIds.length > 0) {
        console.log(
          `[StartupRecovery:${this.netCfg.id}] Released ${released.releasedJobIds.length} stale PROCESSING outbox job(s).`,
        );
      }
      const report = await this.runBackfill({
        dryRun: false,
        scopes: ["nonces", "settlement", "mint", "payout"],
        limit: 25,
      });
      return report;
    } catch (err) {
      console.warn(
        `[StartupRecovery:${this.netCfg.id}] Warning during startup recovery:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  }

  private buildMatchingSinglePullPayload(
    pull: PullRecord,
    expectedSha256: string,
  ): Record<string, unknown> | null {
    const blobCandidates: Array<string | null> = [];
    if (pull.walrusPoolSeal?.blobId) blobCandidates.push(pull.walrusPoolSeal.blobId);
    blobCandidates.push(null);

    const buybackCandidates: number[] = [pull.buybackValueUsdc];
    const payerCandidates: string[] = [pull.payerWallet, pull.ownerWallet];

    for (const blobId of blobCandidates) {
      for (const bb of buybackCandidates) {
        for (const payer of payerCandidates) {
          const candidate: Record<string, unknown> = {
            schema: "sealpack.pull-receipt.v1",
            pullId: pull.pullId,
            machineId: pull.machineId,
            poolId: pull.poolId,
            batchNumber: pull.batchNumber,
            poolMerkleRoot: (pull.walrusPullProof as { poolMerkleRoot?: string } | undefined)?.poolMerkleRoot || "",
            poolWalrusBlobId: blobId,
            slotIndex: pull.slotIndex,
            slotCommitment: pull.slotCommitment,
            salt: pull.salt,
            card: pull.card,
            entropyDigest: pull.entropyDigest,
            payerWallet: payer,
            arcTxHash: pull.arcPayment?.txHash,
            arcBlockHash: pull.arcPayment?.blockHash,
            arcBlockNumber: pull.arcPayment?.blockNumber,
            packPriceUsdc: pull.packPriceUsdc,
            buybackValueUsdc: bb,
            revealedAt: pull.createdAt,
          };
          if (sha256Hex(canonicalJson(candidate)) === expectedSha256) {
            return candidate;
          }
        }
      }
    }
    return null;
  }

  async runBackfill(opts?: BackfillRunOptions): Promise<BackfillReportDTO> {
    const startedAt = new Date().toISOString();
    const dryRun = Boolean(opts?.dryRun);
    const limit = Math.min(100, Math.max(1, Math.floor(opts?.limit ?? 25)));
    const requestedScopes: BackfillScope[] =
      opts?.scopes && opts.scopes.length > 0
        ? Array.from(new Set(opts.scopes.filter((s): s is BackfillScope => ALL_SCOPES.includes(s))))
        : [...ALL_SCOPES];

    const report: BackfillReportDTO = {
      startedAt,
      finishedAt: startedAt,
      dryRun,
      scopes: requestedScopes,
      nonces: { inspected: 0, releasedGapNonces: [], markedUnknownNonces: [] },
      settlement: { scanned: 0, markedCompletedOnChain: 0, enqueued: 0, skippedRefundedOrMissing: 0, frozenCardsCount: 0, errors: [] },
      walrus: {
        poolsScanned: 0,
        poolsEnqueued: 0,
        proofsScanned: 0,
        proofsEnqueued: 0,
        skippedHashMismatch: 0,
        errors: [],
      },
      mint: {
        stuckScanned: 0,
        recoveredOnChain: 0,
        resetAndRequeued: 0,
        orphanUnmintedScanned: 0,
        orphanUnmintedEnqueued: 0,
        stuckWithdrawScanned: 0,
        withdrawRecoveredOnChain: 0,
        errors: [],
      },
      payout: { scanned: 0, enqueued: 0, errors: [] },
    };

    if (this.running) {
      report.skippedBecauseRunning = true;
      report.finishedAt = new Date().toISOString();
      return report;
    }

    this.running = true;
    try {
      const treasuryAddr = (this.arc.getTreasuryAddress?.() || "").trim().toLowerCase();
      const hasTreasury = Boolean(
        treasuryAddr && treasuryAddr !== "0x0000000000000000000000000000000000000000",
      );

      // 1. Stale RESERVED nonce gap sweeper
      if (requestedScopes.includes("nonces")) {
        if (!hasTreasury || !this.repo.reconcileStaleReservedNonces || !this.arc.getPendingNonce) {
          report.nonces.skippedReason = !hasTreasury
            ? "Treasury wallet unavailable"
            : "Repository or Arc nonce reader unavailable";
        } else {
          try {
            const onChainPendingNonce = await this.arc.getPendingNonce(treasuryAddr);
            const onChainConfirmedNonce = this.arc.getConfirmedNonce
              ? await this.arc.getConfirmedNonce(treasuryAddr)
              : onChainPendingNonce;
            const res = await this.repo.reconcileStaleReservedNonces({
              chainId: this.netCfg.arc.chainId,
              fromAddress: treasuryAddr,
              onChainPendingNonce,
              onChainConfirmedNonce,
              staleSeconds: opts?.staleNonceSeconds ?? 120,
              dryRun,
            });
            report.nonces = {
              inspected: res.inspected,
              releasedGapNonces: res.releasedGapNonces,
              markedUnknownNonces: res.markedUnknownNonces,
            };
          } catch (err) {
            report.nonces.skippedReason = err instanceof Error ? err.message : String(err);
          }
        }
      }

      // 2. Escrow Settlement Layer
      if (requestedScopes.includes("settlement") && this.repo.listUnsettledVaultOrders) {
        const orders = await this.repo.listUnsettledVaultOrders(limit);
        report.settlement.scanned = orders.length;
        for (const item of orders) {
          try {
            if (this.arc.getEscrowedOrderStatus) {
              const st = await this.arc.getEscrowedOrderStatus(item.orderId as `0x${string}`);
              if (st.status === 2) {
                report.settlement.markedCompletedOnChain += 1;
                if (!dryRun) {
                  await this.repo.completeVaultSettlementJob?.(item.orderId);
                }
                continue;
              }
              if (st.status !== 1) {
                report.settlement.skippedRefundedOrMissing += 1;
                if (st.status === 3) {
                  console.error(
                    `[BackfillReconciler:SECURITY_ALERT] Delivered VaultRouter order ${item.orderId} is REFUNDED (status=3) on-chain! Freezing cards.`,
                  );
                  if (!dryRun) {
                    const freezeRes = await this.repo.freezeCardsForRefundedOrder?.({
                      orderId: item.orderId,
                      reason: "On-chain VaultRouter order status=REFUNDED detected during backfill reconciliation",
                    });
                    if (freezeRes) {
                      report.settlement.frozenCardsCount += freezeRes.frozenCardInstanceIds.length;
                    }
                    await this.repo.completeVaultSettlementJob?.(item.orderId);
                  }
                }
                continue;
              }
            }

            if (dryRun) {
              report.settlement.enqueued += 1;
            } else if (this.repo.enqueueOrRequeueBackfillJob) {
              const didQueue = await this.repo.enqueueOrRequeueBackfillJob({
                jobId: `job_vsettle_${item.orderId.slice(0, 20)}`.slice(0, 120),
                jobType: "SETTLE_VAULT_ORDER",
                idempotencyKey: `settle_vault_order:${item.orderId.toLowerCase()}`,
                payload: { orderId: item.orderId, anchorRef: item.anchorRef },
              });
              if (didQueue) report.settlement.enqueued += 1;
            }
          } catch (err) {
            report.settlement.errors.push(
              `${item.orderId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }

      // 3. Walrus Pools & Reveal Proofs Layer
      if (requestedScopes.includes("walrus")) {
        if (this.repo.listLocalStagedPools) {
          const pools = await this.repo.listLocalStagedPools(limit);
          report.walrus.poolsScanned = pools.length;
          for (const pool of pools) {
            try {
              const sealPayload = this.helpers.buildPoolSealPayload(pool);
              const computedSha = sha256Hex(canonicalJson(sealPayload));
              if (pool.walrusSeal?.contentSha256 && pool.walrusSeal.contentSha256 !== computedSha) {
                report.walrus.skippedHashMismatch += 1;
                continue;
              }
              if (dryRun) {
                report.walrus.poolsEnqueued += 1;
              } else if (this.repo.enqueueOrRequeueBackfillJob) {
                const didQueue = await this.repo.enqueueOrRequeueBackfillJob({
                  jobId: `job_walpool_${pool.poolId}`.slice(0, 120),
                  jobType: "ANCHOR_WALRUS_POOL_SEAL",
                  idempotencyKey: `walrus_pool_seal:${pool.poolId}`,
                  payload: {
                    machineId: pool.machineId,
                    poolId: pool.poolId,
                    collection: this.netCfg.morse.collections.packPools,
                    entryName: pool.poolId,
                    receiptContentSha256: computedSha,
                    sealPayload,
                  },
                });
                if (didQueue) report.walrus.poolsEnqueued += 1;
              }
            } catch (err) {
              report.walrus.errors.push(
                `${pool.poolId}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }

        if (this.repo.listStagedRevealProofs) {
          const proofs = await this.repo.listStagedRevealProofs(this.netCfg.isMainnet, limit);
          report.walrus.proofsScanned = proofs.length;
          for (const item of proofs) {
            try {
              const payload = this.buildMatchingSinglePullPayload(item.pull, item.receiptContentSha256);
              if (!payload) {
                report.walrus.skippedHashMismatch += 1;
                continue;
              }
              if (dryRun) {
                report.walrus.proofsEnqueued += 1;
              } else if (this.repo.enqueueOrRequeueBackfillJob) {
                const didQueue = await this.repo.enqueueOrRequeueBackfillJob({
                  jobId: `job_walrev_${item.entryName}`.slice(0, 120),
                  jobType: "ANCHOR_WALRUS_REVEAL",
                  idempotencyKey: `walrus_reveal:${item.entryName}`,
                  payload: {
                    cardInstanceIds: [item.cardInstanceId],
                    collection: item.collectionName || this.netCfg.morse.collections.packPulls,
                    entryName: item.entryName,
                    receiptContentSha256: item.receiptContentSha256,
                    receiptPayload: payload,
                  },
                });
                if (didQueue) report.walrus.proofsEnqueued += 1;
              }
            } catch (err) {
              report.walrus.errors.push(
                `${item.cardInstanceId}: ${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
        }
      }

      // 4. ERC-721 Stuck Mint & Orphan Unminted Layer
      if (requestedScopes.includes("mint")) {
        const slabInfo = this.slabNft.getContractInfo();
        if (!slabInfo.enabled || !slabInfo.contractAddress || !slabInfo.vaultCustodian) {
          report.mint.skippedReason = "ERC-721 Slab contract not enabled";
        } else {
          if (this.repo.listStuckMintPendingCards) {
            const stuck = await this.repo.listStuckMintPendingCards(opts?.staleMintSeconds ?? 180, limit);
            report.mint.stuckScanned = stuck.length;
            for (const row of stuck) {
              try {
                const lookup = this.slabNft.getOnChainTokenIdForCard
                  ? await this.slabNft.getOnChainTokenIdForCard(row.cardInstanceId, slabInfo.contractAddress)
                  : { minted: false, tokenId: null, burned: false, contractAddress: slabInfo.contractAddress };

                if (lookup.minted && lookup.tokenId) {
                  report.mint.recoveredOnChain += 1;
                  if (!dryRun && this.repo.recoverStuckMintConfirmed) {
                    await this.repo.recoverStuckMintConfirmed({
                      cardInstanceId: row.cardInstanceId,
                      contractAddress: lookup.contractAddress,
                      tokenId: lookup.tokenId,
                      tokenUri: row.tokenUri,
                    });
                  }
                } else {
                  report.mint.resetAndRequeued += 1;
                  if (!dryRun && this.repo.resetStuckMintPendingToNone) {
                    await this.repo.resetStuckMintPendingToNone({
                      cardInstanceId: row.cardInstanceId,
                      chainId: this.netCfg.arc.chainId,
                      fromAddress: slabInfo.vaultCustodian,
                    });
                  }
                }
              } catch (err) {
                report.mint.errors.push(
                  `${row.cardInstanceId}: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          }

          if (this.repo.listOrphanUnmintedCards) {
            const unminted = await this.repo.listOrphanUnmintedCards(this.netCfg.isMainnet, limit);
            report.mint.orphanUnmintedScanned = unminted.length;
            for (const cardInstanceId of unminted) {
              try {
                if (dryRun) {
                  report.mint.orphanUnmintedEnqueued += 1;
                } else if (this.repo.enqueueOrRequeueBackfillJob) {
                  const didQueue = await this.repo.enqueueOrRequeueBackfillJob({
                    jobId: `job_nftmint_${cardInstanceId}`.slice(0, 120),
                    jobType: "MINT_ARC_ERC721",
                    idempotencyKey: `mint_arc_erc721:${cardInstanceId}`,
                    payload: { cardInstanceId },
                  });
                  if (didQueue) report.mint.orphanUnmintedEnqueued += 1;
                }
              } catch (err) {
                report.mint.errors.push(
                  `${cardInstanceId}: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          }

          if (this.repo.listStuckWithdrawPendingCards) {
            const stuckWithdraws = await this.repo.listStuckWithdrawPendingCards(opts?.staleMintSeconds ?? 60, limit);
            report.mint.stuckWithdrawScanned = stuckWithdraws.length;
            const vaultLower = slabInfo.vaultCustodian.toLowerCase();
            for (const row of stuckWithdraws) {
              try {
                const onChain = await this.slabNft.verifyOnChainOwner({
                  tokenId: row.erc721TokenId,
                  contractAddress: row.erc721Contract,
                });
                if (onChain.onChainOwner && onChain.onChainOwner.toLowerCase() !== vaultLower) {
                  report.mint.withdrawRecoveredOnChain += 1;
                  if (!dryRun && this.repo.recoverStuckWithdrawConfirmed) {
                    await this.repo.recoverStuckWithdrawConfirmed({
                      cardInstanceId: row.cardInstanceId,
                      recipientWallet: onChain.onChainOwner.toLowerCase(),
                      txHash: row.txHash,
                    });
                  }
                } else if (
                  !dryRun &&
                  row.txHash &&
                  this.slabNft.getTransactionReceiptStatus &&
                  (await this.slabNft.getTransactionReceiptStatus(row.txHash)) === "REVERTED"
                ) {
                  await this.repo.resetStuckWithdrawPendingToOwned?.({
                    cardInstanceId: row.cardInstanceId,
                    chainId: this.netCfg.arc.chainId,
                    fromAddress: slabInfo.vaultCustodian,
                    nonce: row.nonce,
                    reason: `Reconciler verified withdraw tx ${row.txHash} reverted on-chain.`,
                  });
                }
              } catch (err) {
                report.mint.errors.push(
                  `withdraw:${row.cardInstanceId}: ${err instanceof Error ? err.message : String(err)}`,
                );
              }
            }
          }
        }
      }

      // 5. Orphan Buyback Payout Reconciliation Layer
      if (requestedScopes.includes("payout") && this.repo.listOrphanPendingPayouts) {
        const payouts = await this.repo.listOrphanPendingPayouts(opts?.stalePayoutSeconds ?? 60, limit);
        report.payout.scanned = payouts.length;
        for (const payoutId of payouts) {
          try {
            if (dryRun) {
              report.payout.enqueued += 1;
            } else if (this.repo.enqueueOrRequeueBackfillJob) {
              const didQueue = await this.repo.enqueueOrRequeueBackfillJob({
                jobId: `job_payoutrec_${payoutId}`.slice(0, 120),
                jobType: "RECONCILE_ARC_PAYOUT",
                idempotencyKey: `reconcile_payout:${payoutId}`,
                payload: { payoutId },
              });
              if (didQueue) report.payout.enqueued += 1;
            }
          } catch (err) {
            report.payout.errors.push(
              `${payoutId}: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
      }

      void this.outboxWorker;
      report.finishedAt = new Date().toISOString();
      return report;
    } finally {
      this.running = false;
    }
  }
}
