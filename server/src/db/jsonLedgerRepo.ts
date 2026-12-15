import { randomBytes } from "node:crypto";
import {
  DAILY_CAPSULE_CARDS,
  VAULT_GRAIL_CARDS,
  type CollectionCardSeedRow,
  type RarityTier,
} from "../catalog/cards.js";
import { getLiveCatalogSnapshot, getRegisteredCollections } from "../catalog/registry.js";
import { getNetworkConfig, type NetworkId, type NetworkRuntimeConfig } from "../config.js";
import {
  computeCardIndividualScoreV1,
  computeCollectionScoreV1,
  computeLevelV1,
  getPeriodBoundsUtc,
  getPeriodKey,
  P0_COSMETICS_SEED,
  P0_MISSIONS_SEED,
} from "../services/progression.js";
import { computeDuelTier, STARTING_RATING, type ReplayVerificationResult } from "../services/deckDuelEngine.js";
import { canonicalJson, roundUsdc, sha256Hex, type WalrusSealAnchor } from "../services/poolEngine.js";
import { resolvePullFundingSource } from "../services/provenance.js";
import type { PersistedState, PullRecord } from "../services/store.js";
import type { PlayDeckDuelParams } from "./deckDuelSqlRepo.js";
import { JsonDeckDuelHelper } from "./jsonDeckDuelHelper.js";
import type { OutboxDiagnosticsDTO, OutboxLaneCounts } from "./outboxAdminSqlRepo.js";
import { HOUSE_BOT_WALLET } from "./sqlHelpers.js";
import { buildPaginationMeta, parsePaginationParams } from "./pagination.js";
import {
  buildDailyPullRecord,
  computeDailyClaimXp,
  computeEffectiveCurrentStreak,
  computeNextStreakMilestone,
  DailyAlreadyClaimedError,
  drawDailyCapsuleCard,
  formatUtcDay,
  getNextResetUtcIso,
  normalizeFeaturedCardIds,
  sanitizeIdempotencyKey,
  sanitizeShowcaseText,
  shiftUtcDay,
  ShowcaseValidationError,
} from "./retentionSqlRepo.js";
import type {
  ActivityCategory,
  ActivityEventDTO,
  BinderCollectionDTO,
  BinderResponseDTO,
  CardFundingSource,
  CardInstanceDetailDTO,
  CosmeticItemDTO,
  DailyClaimResultDTO,
  DailyStatusDTO,
  DuelDailySummaryDTO,
  DuelDeckDTO,
  DuelOpponentOfferDTO,
  DuelRecordDTO,
  DuelStandingDTO,
  LeaderboardEntryDTO,
  LeaderboardResponseDTO,
  LeaderboardSortBy,
  MissionProgressDTO,
  OutboxJobRecord,
  OutboxJobType,
  OwnershipEventDTO,
  OwnershipState,
  PayoutRecordSummary,
  PlayDeckDuelResultDTO,
  ProgressionResponseDTO,
  PublicShowcaseCardDTO,
  PublicShowcaseDTO,
  ReservedBuybackBatch,
  RetentionMetricsDTO,
  ShowcaseSettingsDTO,
  StagedBuybackAnchorPayload,
} from "./types.js";

export function resolveJsonPullFundingSource(pull: PullRecord): CardFundingSource {
  return resolvePullFundingSource(pull);
}

/**
 * Stateful in-memory P0 companion for JsonFileRepository (used strictly in offline unit tests).
 */
export class JsonP0StoreHelper {
  private readonly netCfg: NetworkRuntimeConfig;

  constructor(netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
  }
  private payouts = new Map<string, PayoutRecordSummary>();
  private payoutIdByIdempotencyKey = new Map<string, string>();
  private frozenCards = new Set<string>();
  private activeCardPayout = new Map<string, string>();
  private ownershipEvents = new Map<string, OwnershipEventDTO[]>();
  private progressionEvents: Array<{
    wallet: string;
    eventType: string;
    entityId: string;
    xpDelta: number;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    createdAt: string;
  }> = [];
  private progressionKeys = new Set<string>();
  private claimedMissions = new Set<string>();
  private unlockedCosmetics = new Map<string, Set<string>>();
  private equippedCosmetics = new Map<string, { FRAME: string; BADGE: string }>();
  private outboxJobs = new Map<string, OutboxJobRecord>();
  private blobShaOverrides = new Map<string, string>();
  private nonceSeq = new Map<string, number>();
  private dailyClaims = new Map<
    string,
    {
      claimId: string;
      wallet: string;
      claimDayUtc: string;
      cardInstanceId: string;
      streakDay: number;
      xpAwarded: number;
      idempotencyKey: string | null;
      pull: PullRecord;
      createdAt: string;
      card: ReturnType<typeof drawDailyCapsuleCard>;
    }
  >();
  private dailyStreaks = new Map<
    string,
    { currentStreak: number; longestStreak: number; totalClaims: number; lastClaimDayUtc: string | null }
  >();
  private collectorProfiles = new Map<string, ShowcaseSettingsDTO>();
  private nowFn: () => Date = () => new Date();
  private readonly deckDuel = new JsonDeckDuelHelper({
    getNow: () => this.nowFn(),
    getEffectiveOwnershipState: (pull) => this.getEffectiveOwnershipState(pull),
    isPublicShowcase: (wallet) => {
      const prof = this.collectorProfiles.get(wallet.trim().toLowerCase());
      return {
        isPublic: Boolean(prof?.isPublic),
        displayName: prof?.displayName || "",
      };
    },
    appendProgressionEvent: (evt) => this.appendProgressionEvent(evt),
  });

  setClock(nowFn: () => Date) {
    this.nowFn = nowFn;
  }

  exportRetentionSnapshot(): {
    dailyClaims: Record<
      string,
      {
        claimId: string;
        wallet: string;
        claimDayUtc: string;
        cardInstanceId: string;
        streakDay: number;
        xpAwarded: number;
        idempotencyKey: string | null;
        pull: PullRecord;
        createdAt: string;
        card: ReturnType<typeof drawDailyCapsuleCard>;
      }
    >;
    dailyStreaks: Record<
      string,
      { currentStreak: number; longestStreak: number; totalClaims: number; lastClaimDayUtc: string | null }
    >;
    collectorProfiles: Record<string, ShowcaseSettingsDTO>;
  } {
    return {
      dailyClaims: Object.fromEntries(this.dailyClaims.entries()),
      dailyStreaks: Object.fromEntries(this.dailyStreaks.entries()),
      collectorProfiles: Object.fromEntries(this.collectorProfiles.entries()),
    };
  }

  hydrateRetentionSnapshot(state?: PersistedState | null): void {
    if (!state) return;
    if (state.dailyClaims && typeof state.dailyClaims === "object") {
      this.dailyClaims = new Map(
        Object.entries(state.dailyClaims as Record<string, ReturnType<typeof this.exportRetentionSnapshot>["dailyClaims"][string]>),
      );
    }
    if (state.dailyStreaks && typeof state.dailyStreaks === "object") {
      this.dailyStreaks = new Map(
        Object.entries(state.dailyStreaks as Record<string, { currentStreak: number; longestStreak: number; totalClaims: number; lastClaimDayUtc: string | null }>),
      );
    }
    if (state.collectorProfiles && typeof state.collectorProfiles === "object") {
      this.collectorProfiles = new Map(Object.entries(state.collectorProfiles));
    }
  }

  recordPullsRevealed(pulls: PullRecord[], originType: "PACK_PULL" | "VAULT_GRAIL", isCombo: boolean) {
    for (const p of pulls) {
      if (!this.ownershipEvents.has(p.pullId)) {
        this.ownershipEvents.set(p.pullId, [
          {
            eventId: `evt_rev_${p.pullId}`,
            cardInstanceId: p.pullId,
            eventType: "REVEALED",
            fromState: null,
            toState: "OWNED",
            fromWallet: null,
            toWallet: p.ownerWallet.toLowerCase(),
            payoutId: null,
            arcTxHash: p.arcPayment.txHash.toLowerCase(),
            metadata: { originType, poolId: p.poolId, slotIndex: p.slotIndex },
            createdAt: p.createdAt,
          },
        ]);
      }
      const isVaultGrail = originType === "VAULT_GRAIL" || p.poolId.startsWith("vault_");
      this.appendProgressionEvent({
        wallet: p.ownerWallet.toLowerCase(),
        eventType: isVaultGrail ? "VAULT_WON" : "PACK_OPENED",
        entityId: isVaultGrail ? p.poolId : p.pullId,
        xpDelta: isVaultGrail ? 50 : 25,
        idempotencyKey: isVaultGrail ? `vault_won:${p.poolId}` : `pack_opened:${p.pullId}`,
        payload: { collectionId: isVaultGrail ? "grail_vault" : p.machineId, pullId: p.pullId },
        createdAt: p.createdAt,
      });
    }
    if (isCombo && pulls.length > 1) {
      const first = pulls[0];
      const txHash = first.arcPayment.txHash.toLowerCase();
      this.appendProgressionEvent({
        wallet: first.ownerWallet.toLowerCase(),
        eventType: "COMBO_OPENED",
        entityId: txHash,
        xpDelta: 30,
        idempotencyKey: `combo_opened:${txHash}`,
        payload: { quantity: pulls.length },
        createdAt: first.createdAt,
      });
    }
  }

  private appendProgressionEvent(evt: {
    wallet: string;
    eventType: string;
    entityId: string;
    xpDelta: number;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    createdAt?: string;
  }): boolean {
    if (this.progressionKeys.has(evt.idempotencyKey)) return false;
    this.progressionKeys.add(evt.idempotencyKey);
    this.progressionEvents.push({
      ...evt,
      wallet: evt.wallet.toLowerCase(),
      createdAt: evt.createdAt || new Date().toISOString(),
    });
    return true;
  }

  enqueueJob(job: OutboxJobRecord) {
    for (const existing of this.outboxJobs.values()) {
      if (existing.idempotencyKey === job.idempotencyKey) return;
    }
    this.outboxJobs.set(job.jobId, job);
  }

  private jobPriorityRank(jobType: OutboxJobType): number {
    switch (jobType) {
      case "SETTLE_VAULT_ORDER":
        return 1;
      case "RECONCILE_ARC_PAYOUT":
      case "REFUND_GIFT_ORDER":
        return 2;
      case "WITHDRAW_ARC_ERC721":
      case "BURN_ARC_ERC721":
        return 3;
      case "MINT_ARC_ERC721":
        return 4;
      case "ANCHOR_WALRUS_POOL_SEAL":
      case "ANCHOR_WALRUS_VAULT_SEAL":
        return 5;
      default:
        return 6;
    }
  }

  claimNextJob(workerId: string, specificJobId?: string, jobTypes?: OutboxJobType[]): OutboxJobRecord | null {
    const typeFilter = Array.isArray(jobTypes) && jobTypes.length > 0 ? new Set(jobTypes) : null;
    if (specificJobId) {
      for (const j of this.outboxJobs.values()) {
        if (j.jobId !== specificJobId) continue;
        if (typeFilter && !typeFilter.has(j.jobType)) continue;
        if (j.status === "PENDING" && j.attempts < j.maxAttempts) {
          j.status = "PROCESSING";
          j.attempts += 1;
          this.outboxJobs.set(j.jobId, { ...j, payload: { ...j.payload, lockedBy: workerId } });
          return j;
        }
      }
      return null;
    }

    let best: OutboxJobRecord | null = null;
    let bestRank = Number.POSITIVE_INFINITY;
    for (const j of this.outboxJobs.values()) {
      if (j.status !== "PENDING" || j.attempts >= j.maxAttempts) continue;
      if (typeFilter && !typeFilter.has(j.jobType)) continue;
      const rank = this.jobPriorityRank(j.jobType);
      if (rank < bestRank) {
        best = j;
        bestRank = rank;
      }
    }
    if (!best) return null;
    best.status = "PROCESSING";
    best.attempts += 1;
    this.outboxJobs.set(best.jobId, { ...best, payload: { ...best.payload, lockedBy: workerId } });
    return best;
  }

  completeJob(jobId: string) {
    const j = this.outboxJobs.get(jobId);
    if (j) j.status = "COMPLETED";
  }

  retryOrFailJob(jobId: string, errorMsg: string) {
    const j = this.outboxJobs.get(jobId);
    if (j) {
      j.lastError = errorMsg;
      j.status = j.attempts >= j.maxAttempts ? "DEAD_LETTER" : "PENDING";
    }
  }

  getOutboxDiagnostics(state: PersistedState | null, isMainnet: boolean): OutboxDiagnosticsDTO {
    const arcSet = new Set<string>([
      "SETTLE_VAULT_ORDER",
      "RECONCILE_ARC_PAYOUT",
      "REFUND_GIFT_ORDER",
      "WITHDRAW_ARC_ERC721",
      "BURN_ARC_ERC721",
      "MINT_ARC_ERC721",
    ]);
    const mk = (): OutboxLaneCounts => ({ pending: 0, processing: 0, completed: 0, deadLetter: 0 });
    const arc = mk();
    const walrus = mk();
    const byJobType: Record<string, OutboxLaneCounts> = {};
    const recentDeadLetters: OutboxDiagnosticsDTO["recentDeadLetters"] = [];

    for (const j of this.outboxJobs.values()) {
      if (!byJobType[j.jobType]) byJobType[j.jobType] = mk();
      const bucket = arcSet.has(j.jobType) ? arc : walrus;
      const per = byJobType[j.jobType];
      if (j.status === "PENDING") {
        bucket.pending += 1;
        per.pending += 1;
      } else if (j.status === "PROCESSING") {
        bucket.processing += 1;
        per.processing += 1;
      } else if (j.status === "COMPLETED") {
        bucket.completed += 1;
        per.completed += 1;
      } else if (j.status === "DEAD_LETTER") {
        bucket.deadLetter += 1;
        per.deadLetter += 1;
        if (recentDeadLetters.length < 15) {
          recentDeadLetters.push({
            jobId: j.jobId,
            jobType: j.jobType,
            attempts: j.attempts,
            maxAttempts: j.maxAttempts,
            lastError: j.lastError,
            updatedAt: this.nowFn().toISOString(),
          });
        }
      }
    }

    const pulls = state?.pulls || [];
    const stagedProofsCount = pulls.filter(
      (p) =>
        (!p.walrusPullProof || p.walrusPullProof.mode !== "live_walrus_morse") &&
        (!isMainnet || (!p.isDemoSponsored && p.fundingSource === "REAL_USDC")),
    ).length;
    const localStagedPoolsCount = state
      ? (["spark", "nova", "sovereign"] as const).filter(
          (mid) => state.pools[mid] && state.pools[mid].walrusSeal?.mode !== "live_walrus_morse",
        ).length
      : 0;
    const unsettledOrdersCount = pulls.filter(
      (p) =>
        p.arcPayment?.orderId &&
        !p.isDemoSponsored &&
        !this.hasCompletedJob(`settle_vault_order:${p.arcPayment.orderId.toLowerCase()}`),
    ).length;
    let pendingPayoutsCount = 0;
    for (const p of this.payouts.values()) {
      if (p.status === "PENDING" || p.status === "BROADCAST" || p.status === "UNKNOWN") {
        pendingPayoutsCount += 1;
      }
    }

    return {
      lanes: { arc, walrus },
      byJobType,
      recentDeadLetters,
      backlog: {
        stagedProofsCount,
        localStagedPoolsCount,
        unsettledOrdersCount,
        stuckMintPendingCount: 0,
        unmintedEligibleCardsCount: 0,
        pendingPayoutsCount,
        staleReservedNoncesCount: 0,
      },
    };
  }

  hasCompletedJob(idempotencyKey: string): boolean {
    for (const j of this.outboxJobs.values()) {
      if (j.idempotencyKey === idempotencyKey && j.status === "COMPLETED") return true;
    }
    return false;
  }

  hasActiveJob(idempotencyKey: string): boolean {
    for (const j of this.outboxJobs.values()) {
      if (j.idempotencyKey === idempotencyKey && (j.status === "PENDING" || j.status === "PROCESSING")) {
        return true;
      }
    }
    return false;
  }

  requeueDeadLetterJobs(params: {
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
  }): { requeuedJobIds: string[] } {
    const max = Math.min(200, Math.max(1, Math.floor(params.limit || 50)));
    const filter = params.jobTypes?.length ? new Set(params.jobTypes) : null;
    const includeFailClosed = Boolean(params.includeFailClosed);
    const requeuedJobIds: string[] = [];
    for (const j of this.outboxJobs.values()) {
      if (requeuedJobIds.length >= max) break;
      if (j.status !== "DEAD_LETTER") continue;
      if (filter && !filter.has(j.jobType)) continue;
      if (!includeFailClosed && (j.lastError || "").startsWith("Fail-closed:")) continue;
      j.status = "PENDING";
      j.attempts = 0;
      requeuedJobIds.push(j.jobId);
    }
    return { requeuedJobIds };
  }

  releaseStaleProcessingJobs(): { releasedJobIds: string[] } {
    const releasedJobIds: string[] = [];
    for (const j of this.outboxJobs.values()) {
      if (j.status === "PROCESSING") {
        j.status = "PENDING";
        releasedJobIds.push(j.jobId);
      }
    }
    return { releasedJobIds };
  }

  enqueueOrRequeueBackfillJob(params: {
    jobId: string;
    jobType: OutboxJobType;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): boolean {
    for (const existing of this.outboxJobs.values()) {
      if (existing.idempotencyKey === params.idempotencyKey) {
        if (existing.status === "DEAD_LETTER") {
          existing.status = "PENDING";
          existing.attempts = 0;
          return true;
        }
        return false;
      }
    }
    this.outboxJobs.set(params.jobId, {
      jobId: params.jobId,
      jobType: params.jobType,
      idempotencyKey: params.idempotencyKey,
      status: "PENDING",
      payload: params.payload,
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });
    return true;
  }

  listPendingPayoutIds(): string[] {
    const out: string[] = [];
    for (const p of this.payouts.values()) {
      if (
        (p.status === "PENDING" || p.status === "BROADCAST" || p.status === "UNKNOWN") &&
        !this.hasActiveJob(`reconcile_payout:${p.payoutId}`)
      ) {
        out.push(p.payoutId);
      }
    }
    return out;
  }

  reserveBuybackBatch(
    state: PersistedState | null,
    params: {
      pullIds: string[];
      playerWallet: string;
      idempotencyKey: string;
      chainId: number;
      fromAddress: string;
      onChainPendingNonce: number;
    },
  ): ReservedBuybackBatch {
    if (!state) throw new Error("State not initialized.");
    const walletLower = params.playerWallet.trim().toLowerCase();
    const sortedIds = [...new Set(params.pullIds.map((s) => s.trim()).filter(Boolean))].sort();
    const targets: PullRecord[] = [];
    for (const id of sortedIds) {
      const pull = state.pulls.find((p) => p.pullId === id);
      if (!pull) throw new Error(`Pull ${id} not found.`);
      if (pull.status === "FROZEN" || pull.ownershipState === "FROZEN" || this.frozenCards.has(id)) {
        throw new Error(`Card ${pull.pullId} is frozen due to refunded escrow payment; buyback is permanently locked.`);
      }
      if (pull.status === "BOUGHT_BACK") throw new Error(`Card ${pull.pullId} has already been bought back for USDC.`);
      if (this.activeCardPayout.has(id)) throw new Error(`Instant buyback already in flight for card ${id}.`);
      if (pull.ownerWallet.toLowerCase() !== walletLower) {
        throw new Error("Only the card owner wallet can claim Instant Buyback.");
      }
      const isVault = pull.poolId.startsWith("vault_");
      const explicitSponsored = pull.isDemoSponsored === true || pull.arcPayment?.sponsored === true;
      const fundingSource = resolveJsonPullFundingSource(pull);
      if (fundingSource !== "REAL_USDC") {
        throw new Error(
          `Card ${pull.pullId} (funding_source=${fundingSource}) is ineligible for real USDC buyback.`,
        );
      }
      if ((isVault && explicitSponsored) || pull.buybackValueUsdc <= 0) {
        throw new Error(`Card ${pull.pullId} is collectible-only and ineligible for real USDC buyback.`);
      }
      if (Date.now() > Date.parse(pull.buybackExpiresAt)) {
        throw new Error(`7-day Instant Buyback window has expired for ${pull.pullId}.`);
      }
      targets.push(pull);
    }

    const totalPayoutUsdc =
      Math.round(targets.reduce((acc, p) => acc + p.buybackValueUsdc, 0) * 1_000_000) / 1_000_000;
    const valueAtomic = BigInt(Math.round(totalPayoutUsdc * 1_000_000)).toString();
    const nKey = `${params.chainId}:${params.fromAddress.toLowerCase()}`;
    const nextDb = this.nonceSeq.get(nKey) ?? 0;
    const allocatedNonce = Math.max(params.onChainPendingNonce, nextDb);
    this.nonceSeq.set(nKey, allocatedNonce + 1);

    const payoutId = `payout_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
    this.payouts.set(payoutId, {
      payoutId,
      recipientWallet: walletLower,
      totalAmountUsdc: totalPayoutUsdc,
      valueAtomic,
      chainId: params.chainId,
      fromAddress: params.fromAddress.toLowerCase(),
      toAddress: walletLower,
      nonce: allocatedNonce,
      txHash: null,
      txFingerprint: null,
      rawSignedTx: null,
      blockNumber: null,
      explorerUrl: null,
      status: "PENDING",
      failureReason: null,
      cardInstanceIds: targets.map((t) => t.pullId),
    });

    for (const t of targets) {
      this.activeCardPayout.set(t.pullId, payoutId);
      const list = this.ownershipEvents.get(t.pullId) || [];
      list.push({
        eventId: `evt_bbinit_${payoutId}_${t.pullId}`.slice(0, 120),
        cardInstanceId: t.pullId,
        eventType: "BUYBACK_INITIATED",
        fromState: "OWNED",
        toState: "BUYBACK_PENDING",
        fromWallet: walletLower,
        toWallet: null,
        payoutId,
        arcTxHash: null,
        metadata: { buybackValueUsdc: t.buybackValueUsdc, nonce: allocatedNonce },
        createdAt: new Date().toISOString(),
      });
      this.ownershipEvents.set(t.pullId, list);
    }

    return {
      payoutId,
      nonce: allocatedNonce,
      chainId: params.chainId,
      fromAddress: params.fromAddress.toLowerCase(),
      toAddress: walletLower,
      totalPayoutUsdc,
      valueAtomic,
      items: targets.map((p) => ({ cardInstanceId: p.pullId, buybackValueUsdc: p.buybackValueUsdc, legacyPull: p })),
    };
  }

  recordPayoutSigned(params: {
    payoutId: string;
    txHash: string;
    txFingerprint: string;
    rawSignedTx: string;
    explorerUrl: string;
  }) {
    const p = this.payouts.get(params.payoutId);
    if (p) {
      p.txHash = params.txHash.toLowerCase();
      p.txFingerprint = params.txFingerprint;
      p.rawSignedTx = params.rawSignedTx;
      p.explorerUrl = params.explorerUrl;
    }
  }

  markPayoutBroadcast(payoutId: string, txHash?: string) {
    const p = this.payouts.get(payoutId);
    if (p) {
      p.status = "BROADCAST";
      if (txHash) p.txHash = txHash.toLowerCase();
    }
  }

  markPayoutUnknown(payoutId: string, reason: string) {
    const p = this.payouts.get(payoutId);
    if (p) {
      p.status = "UNKNOWN";
      p.failureReason = reason;
    }
    this.enqueueJob({
      jobId: `job_rec_${payoutId}`,
      jobType: "RECONCILE_ARC_PAYOUT",
      idempotencyKey: `reconcile_payout:${payoutId}`,
      status: "PENDING",
      payload: { payoutId },
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });
  }

  finalizePayoutConfirmed(
    state: PersistedState | null,
    params: {
      payoutId: string;
      txHash: string;
      blockNumber: number;
      explorerUrl: string;
      boughtBackAt: string;
      buildBuybackPayload: (ctx: {
        payoutId: string;
        recipientWallet: string;
        totalAmountUsdc: number;
        txHash: string;
        blockNumber: number;
        boughtBackAt: string;
        pulls: PullRecord[];
      }) => StagedBuybackAnchorPayload;
    },
  ): { updatedPulls: PullRecord[]; stagedAnchor: StagedBuybackAnchorPayload } {
    const p = this.payouts.get(params.payoutId);
    if (!p) throw new Error(`Payout ${params.payoutId} not found.`);
    const targetPulls = state ? state.pulls.filter((pull) => p.cardInstanceIds.includes(pull.pullId)) : [];
    const cleanHash = params.txHash.toLowerCase();
    const staged: StagedBuybackAnchorPayload =
      targetPulls.length > 0
        ? params.buildBuybackPayload({
            payoutId: params.payoutId,
            recipientWallet: p.recipientWallet,
            totalAmountUsdc: p.totalAmountUsdc,
            txHash: cleanHash,
            blockNumber: params.blockNumber,
            boughtBackAt: params.boughtBackAt,
            pulls: targetPulls,
          })
        : {
            anchor: {
              mode: "local_staged",
              publicationSlug: this.netCfg.morse.publicationSlug,
              collection: this.netCfg.morse.collections.packPulls,
              entryName: `refund-${params.payoutId}`,
              entryId: null,
              revisionId: 0,
              contentSha256: params.payoutId,
              sealedAt: params.boughtBackAt,
            },
            collection: this.netCfg.morse.collections.packPulls,
            entryName: `refund-${params.payoutId}`,
            receiptContentSha256: params.payoutId,
            receiptPayload: { payoutId: params.payoutId, txHash: cleanHash },
          };

    p.status = "CONFIRMED";
    p.txHash = cleanHash;
    p.blockNumber = params.blockNumber;
    p.explorerUrl = params.explorerUrl;

    for (const pull of targetPulls) {
      if (pull.status !== "BOUGHT_BACK") {
        pull.status = "BOUGHT_BACK";
        pull.boughtBackAt = params.boughtBackAt;
        pull.arcBuyback = {
          txHash: cleanHash,
          explorerUrl: params.explorerUrl,
          amountUsdc: p.totalAmountUsdc,
          recipient: p.recipientWallet,
          blockNumber: params.blockNumber,
        };
        pull.walrusBuybackProof = staged.anchor;
        const evts = this.ownershipEvents.get(pull.pullId) || [];
        evts.push({
          eventId: `evt_bbconf_${params.payoutId}_${pull.pullId}`.slice(0, 120),
          cardInstanceId: pull.pullId,
          eventType: "BUYBACK_CONFIRMED",
          fromState: "BUYBACK_PENDING",
          toState: "BOUGHT_BACK",
          fromWallet: p.recipientWallet,
          toWallet: null,
          payoutId: params.payoutId,
          arcTxHash: cleanHash,
          metadata: { totalPayoutUsdc: p.totalAmountUsdc, blockNumber: params.blockNumber },
          createdAt: params.boughtBackAt,
        });
        this.ownershipEvents.set(pull.pullId, evts);
      }
    }

    if (targetPulls.length > 0) {
      this.enqueueJob({
        jobId: `job_walbb_${params.payoutId}`,
        jobType: "ANCHOR_WALRUS_BUYBACK",
        idempotencyKey: `walrus_buyback:${params.payoutId}`,
        status: "PENDING",
        payload: {
          cardInstanceIds: targetPulls.map((t) => t.pullId),
          collection: staged.collection,
          entryName: staged.entryName,
          receiptContentSha256: staged.receiptContentSha256,
          receiptPayload: staged.receiptPayload,
        },
        attempts: 0,
        maxAttempts: 12,
        lastError: null,
      });
    }

    return { updatedPulls: targetPulls, stagedAnchor: staged };
  }

  finalizePayoutFailed(params: { payoutId: string; reason: string }): { restoredCardInstanceIds: string[] } {
    const p = this.payouts.get(params.payoutId);
    if (!p) throw new Error(`Payout ${params.payoutId} not found.`);
    p.status = "FAILED";
    p.failureReason = params.reason;
    const restored: string[] = [];
    for (const id of p.cardInstanceIds) {
      if (this.activeCardPayout.get(id) === params.payoutId) {
        this.activeCardPayout.delete(id);
        restored.push(id);
        const evts = this.ownershipEvents.get(id) || [];
        evts.push({
          eventId: `evt_bbfail_${params.payoutId}_${id}`.slice(0, 120),
          cardInstanceId: id,
          eventType: "BUYBACK_FAILED",
          fromState: "BUYBACK_PENDING",
          toState: "OWNED",
          fromWallet: p.recipientWallet,
          toWallet: p.recipientWallet,
          payoutId: params.payoutId,
          arcTxHash: p.txHash,
          metadata: { reason: params.reason },
          createdAt: new Date().toISOString(),
        });
        this.ownershipEvents.set(id, evts);
      }
    }
    return { restoredCardInstanceIds: restored };
  }

  getPayoutById(payoutId: string): PayoutRecordSummary | null {
    return this.payouts.get(payoutId) || null;
  }

  reserveRefundPayout(params: {
    idempotencyKey: string;
    recipientWallet: string;
    amountUsdc: number;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  }):
    | { existing: true; payout: PayoutRecordSummary }
    | {
        existing: false;
        payoutId: string;
        nonce: number;
        chainId: number;
        fromAddress: string;
        toAddress: string;
        totalAmountUsdc: number;
        valueAtomic: string;
      } {
    const recipientLower = params.recipientWallet.trim().toLowerCase();
    const fromLower = params.fromAddress.trim().toLowerCase();
    const cleanAmount = Math.round(params.amountUsdc * 1_000_000) / 1_000_000;
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      throw new Error(`Invalid refund payout amount: ${params.amountUsdc}`);
    }
    const existingId = this.payoutIdByIdempotencyKey.get(params.idempotencyKey);
    if (existingId) {
      const existing = this.payouts.get(existingId);
      if (existing && existing.status !== "FAILED") {
        return { existing: true, payout: existing };
      }
    }

    const valueAtomic = BigInt(Math.round(cleanAmount * 1_000_000)).toString();
    const nKey = `${params.chainId}:${fromLower}`;
    const nextDb = this.nonceSeq.get(nKey) ?? 0;
    const allocatedNonce = Math.max(params.onChainPendingNonce, nextDb);
    this.nonceSeq.set(nKey, allocatedNonce + 1);

    const payoutId = `refund_${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
    this.payouts.set(payoutId, {
      payoutId,
      recipientWallet: recipientLower,
      totalAmountUsdc: cleanAmount,
      valueAtomic,
      chainId: params.chainId,
      fromAddress: fromLower,
      toAddress: recipientLower,
      nonce: allocatedNonce,
      txHash: null,
      txFingerprint: null,
      rawSignedTx: null,
      blockNumber: null,
      explorerUrl: null,
      status: "PENDING",
      failureReason: null,
      createdAt: new Date().toISOString(),
      cardInstanceIds: [],
    });
    this.payoutIdByIdempotencyKey.set(params.idempotencyKey, payoutId);
    return {
      existing: false,
      payoutId,
      nonce: allocatedNonce,
      chainId: params.chainId,
      fromAddress: fromLower,
      toAddress: recipientLower,
      totalAmountUsdc: cleanAmount,
      valueAtomic,
    };
  }

  freezeCardsForRefundedOrder(
    state: PersistedState | null,
    params: { orderId: string; reason: string },
  ): { frozenCardInstanceIds: string[] } {
    if (!state) return { frozenCardInstanceIds: [] };
    const orderLower = params.orderId.trim().toLowerCase();
    const frozenCardInstanceIds: string[] = [];

    const vaultIdsWithOrder = new Set<string>();
    const allVaults = [state.activeVault, ...(state.archivedVaults || [])].filter(Boolean);
    for (const v of allVaults) {
      if ((v.contributions || []).some((c) => c.arcPayment?.orderId?.toLowerCase() === orderLower)) {
        vaultIdsWithOrder.add(v.vaultId);
      }
    }

    for (const p of state.pulls) {
      const stateNow = this.getEffectiveOwnershipState(p);
      if (stateNow === "BOUGHT_BACK" || stateNow === "WITHDRAWN" || stateNow === "FROZEN") continue;
      const matchesSingle = p.arcPayment?.orderId?.toLowerCase() === orderLower;
      const matchesMulti = (p.vaultOrderIds || []).some((oid) => oid.toLowerCase() === orderLower);
      const matchesVault = vaultIdsWithOrder.has(p.poolId);
      if (!matchesSingle && !matchesMulti && !matchesVault) continue;

      this.frozenCards.add(p.pullId);
      this.activeCardPayout.delete(p.pullId);
      p.ownershipState = "FROZEN";
      const evts = this.ownershipEvents.get(p.pullId) || [];
      evts.push({
        eventId: `evt_freeze_${p.pullId}_${orderLower.slice(2, 10)}`.slice(0, 120),
        cardInstanceId: p.pullId,
        eventType: "ESCROW_REFUNDED_FREEZE",
        fromState: stateNow,
        toState: "FROZEN",
        fromWallet: p.ownerWallet.toLowerCase(),
        toWallet: p.ownerWallet.toLowerCase(),
        payoutId: null,
        arcTxHash: null,
        metadata: { orderId: orderLower, reason: params.reason },
        createdAt: new Date().toISOString(),
      });
      this.ownershipEvents.set(p.pullId, evts);
      frozenCardInstanceIds.push(p.pullId);
    }
    return { frozenCardInstanceIds };
  }

  recordWalrusAnchored(
    state: PersistedState | null,
    params: {
      cardInstanceIds: string[];
      proofKind: "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
      walrusBlobSha256: string;
      anchor: WalrusSealAnchor;
    },
  ): PullRecord[] {
    if (!state) return [];
    const updated: PullRecord[] = [];
    for (const id of params.cardInstanceIds) {
      if (params.proofKind === "REVEAL_RECEIPT") {
        this.blobShaOverrides.set(id, params.walrusBlobSha256);
      }
      const p = state.pulls.find((x) => x.pullId === id);
      if (p) {
        if (params.proofKind === "REVEAL_RECEIPT") p.walrusPullProof = params.anchor;
        else p.walrusBuybackProof = params.anchor;
        updated.push(p);
      }
    }
    return updated;
  }

  recordVerificationResult(
    state: PersistedState | null,
    params: { cardInstanceId: string; verified: boolean; actualWalrusSha256: string | null; viewerWallet?: string },
  ) {
    if (!state || !params.verified) return { progressionUpdated: false };
    if (params.actualWalrusSha256) this.blobShaOverrides.set(params.cardInstanceId, params.actualWalrusSha256);
    if (!params.viewerWallet) return { progressionUpdated: false };
    const p = state.pulls.find((x) => x.pullId === params.cardInstanceId);
    if (!p) return { progressionUpdated: false };
    const viewer = params.viewerWallet.trim().toLowerCase();
    if (p.ownerWallet.toLowerCase() !== viewer) return { progressionUpdated: false };
    const inserted = this.appendProgressionEvent({
      wallet: viewer,
      eventType: "CARD_VERIFIED",
      entityId: params.cardInstanceId,
      xpDelta: 15,
      idempotencyKey: `card_verified:${viewer}:${params.cardInstanceId}`,
      payload: { verified: true },
    });
    return { progressionUpdated: inserted };
  }

  private getEffectiveOwnershipState(pull: PullRecord): OwnershipState {
    if (this.frozenCards.has(pull.pullId) || pull.ownershipState === "FROZEN" || pull.status === "FROZEN") {
      return "FROZEN";
    }
    if (pull.status === "BOUGHT_BACK") return "BOUGHT_BACK";
    if (this.activeCardPayout.has(pull.pullId)) return "BUYBACK_PENDING";
    return pull.ownershipState ?? "OWNED";
  }

  getBinderData(
    state: PersistedState | null,
    wallet: string,
    opts: { includeHistorical?: boolean } = {},
  ): BinderResponseDTO {
    const walletLower = wallet.trim().toLowerCase();
    const includeHistorical = opts.includeHistorical !== false;
    const pulls = (state?.pulls || []).filter(
      (p) =>
        p.ownerWallet.toLowerCase() === walletLower &&
        (includeHistorical || this.getEffectiveOwnershipState(p) === "OWNED"),
    );
    const forScore = pulls.map((p) => ({
      collectionId: p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId,
      cardDefinitionId: p.card.id,
      rarity: p.card.rarity as RarityTier,
      ownershipState: this.getEffectiveOwnershipState(p),
    }));
    const collectionsSnapshot = getRegisteredCollections({ includeDraft: true, includeArchived: true });
    const score = computeCollectionScoreV1(forScore, collectionsSnapshot);
    const setBreakMap = new Map(score.sets.map((s) => [s.collectionId, s]));
    const liveCatalog = getLiveCatalogSnapshot();
    const allCardSeeds: CollectionCardSeedRow[] = [];
    for (const col of collectionsSnapshot) {
      const colList = liveCatalog.cardsByCollection[col.collectionId] || [];
      if (colList.length > 0) {
        colList.forEach((c, idx) => {
          allCardSeeds.push({
            cardDefinitionId: c.id,
            collectionId: col.collectionId,
            name: c.name,
            setName: c.set,
            rarity: c.rarity,
            grade: c.grade,
            fmvUsdc: c.fmvUsdc,
            edition: c.edition,
            tagline: c.tagline,
            artworkId: c.artworkId,
            imageUrl: c.imageUrl ?? null,
            combatFaction: c.combatFaction ?? null,
            metadata: c.metadata,
            poolCopies: c.poolCopies,
            sortOrder: idx + 1,
          });
        });
      } else if (col.collectionId === "grail_vault") {
        VAULT_GRAIL_CARDS.forEach((c, idx) => {
          allCardSeeds.push({
            cardDefinitionId: c.id,
            collectionId: "grail_vault",
            name: c.name,
            setName: c.set,
            rarity: c.rarity,
            grade: c.grade,
            fmvUsdc: c.fmvUsdc,
            edition: c.edition,
            tagline: c.tagline,
            artworkId: c.artworkId,
            imageUrl: c.imageUrl ?? null,
            poolCopies: 1,
            sortOrder: idx + 1,
          });
        });
      } else if (col.collectionId === "daily_capsule") {
        DAILY_CAPSULE_CARDS.forEach((c, idx) => {
          allCardSeeds.push({
            cardDefinitionId: c.id,
            collectionId: "daily_capsule",
            name: c.name,
            setName: c.set,
            rarity: c.rarity,
            grade: c.grade,
            fmvUsdc: c.fmvUsdc,
            edition: c.edition,
            tagline: c.tagline,
            artworkId: c.artworkId,
            imageUrl: c.imageUrl ?? null,
            poolCopies: c.poolCopies,
            sortOrder: idx + 1,
          });
        });
      }
    }

    const collections: BinderCollectionDTO[] = collectionsSnapshot.map((col) => {
      const colCards = allCardSeeds.filter((c) => c.collectionId === col.collectionId);
      const setBreak = setBreakMap.get(col.collectionId);
      let uniqueHistorical = 0;
      const slots = colCards.map((c) => {
        const matchedAll = pulls.filter((p) => p.card.id === c.cardDefinitionId);
        const matchedOwned = matchedAll.filter((p) => this.getEffectiveOwnershipState(p) === "OWNED");
        if (matchedAll.length > 0) uniqueHistorical += 1;
        const status: "OWNED" | "PREVIOUSLY_OWNED" | "MISSING" =
          matchedOwned.length > 0 ? "OWNED" : matchedAll.length > 0 ? "PREVIOUSLY_OWNED" : "MISSING";
        return {
          cardDefinitionId: c.cardDefinitionId,
          collectionId: c.collectionId,
          name: c.name,
          setName: c.setName,
          rarity: c.rarity,
          grade: c.grade,
          fmvUsdc: c.fmvUsdc,
          edition: c.edition,
          tagline: c.tagline,
          artworkId: c.artworkId,
          imageUrl: c.imageUrl ?? null,
          sortOrder: c.sortOrder,
          ownedCount: matchedOwned.length,
          historicalCount: matchedAll.length,
          status,
          primaryInstanceId: matchedOwned[0]?.pullId || matchedAll[0]?.pullId || null,
          latestInstanceId: matchedAll[0]?.pullId || null,
        };
      });
      return {
        collectionId: col.collectionId,
        name: col.name,
        subtitle: col.subtitle,
        category: col.category,
        categoryLabel: col.categoryLabel,
        bannerUrl: col.bannerUrl ?? null,
        status: col.status,
        countsTowardSetMilestones: col.countsTowardSetMilestones,
        countsTowardCollectionScore: col.countsTowardCollectionScore,
        totalCards: col.totalCards,
        uniqueOwned: setBreak?.uniqueOwned ?? 0,
        uniqueHistorical,
        totalOwnedCopies: setBreak?.totalOwnedCopies ?? 0,
        completionPct: setBreak?.completionPct ?? 0,
        milestoneBonus: setBreak?.milestoneBonus ?? 0,
        milestonesReached: setBreak?.milestonesReached ?? [],
        slots,
      };
    });

    return { wallet: walletLower, score, collections };
  }

  getCardDetail(state: PersistedState | null, cardInstanceId: string): CardInstanceDetailDTO | null {
    const pull = state?.pulls.find((p) => p.pullId === cardInstanceId);
    if (!pull) return null;
    const ownState = this.getEffectiveOwnershipState(pull);
    const colId = pull.poolId.startsWith("vault_") ? "grail_vault" : pull.machineId;
    const fundingSource = resolveJsonPullFundingSource(pull);
    const isFreeDaily = fundingSource === "FREE_DAILY" || colId === "daily_capsule";
    const scoreEligible = ownState === "OWNED" && !isFreeDaily;
    const receiptSha = pull.walrusPullProof?.contentSha256 || sha256Hex(canonicalJson(pull));
    const events = this.ownershipEvents.get(pull.pullId) || [
      {
        eventId: `evt_rev_${pull.pullId}`,
        cardInstanceId: pull.pullId,
        eventType: "REVEALED",
        fromState: null,
        toState: "OWNED",
        fromWallet: null,
        toWallet: pull.ownerWallet.toLowerCase(),
        payoutId: null,
        arcTxHash: pull.arcPayment.txHash.toLowerCase(),
        metadata: {},
        createdAt: pull.createdAt,
      },
    ];
    return {
      cardInstanceId: pull.pullId,
      legacyPullId: pull.pullId,
      originType: isFreeDaily ? "DAILY_FREE" : pull.poolId.startsWith("vault_") ? "VAULT_GRAIL" : "PACK_PULL",
      collectionId: colId,
      cardDefinitionId: pull.card.id,
      machineId: pull.machineId,
      poolId: pull.poolId,
      batchNumber: pull.batchNumber,
      slotIndex: pull.slotIndex,
      serialNumber: pull.slotIndex || 1,
      card: pull.card,
      buybackRate: pull.buybackRate,
      buybackValueUsdc: pull.buybackValueUsdc,
      buybackExpiresAt: pull.buybackExpiresAt,
      initialOwnerWallet: pull.ownerWallet.toLowerCase(),
      currentOwnerWallet: ownState === "BOUGHT_BACK" ? null : pull.ownerWallet.toLowerCase(),
      ownershipState: ownState,
      isDemoSponsored: Boolean(pull.isDemoSponsored ?? pull.arcPayment?.sponsored),
      fundingSource,
      mintStatus: "NONE",
      erc721Contract: null,
      erc721TokenId: null,
      mintTxHash: null,
      vaultId: `SPV-${pull.pullId.slice(-8).toUpperCase()}`,
      gradingCompany: "SealPack Grading (SPG)",
      gradingId: "10000001",
      genericGrade: 10,
      parallelLabel: pull.card.rarity === "mythic" ? "Grail Gold Foil" : "Base",
      releaseYear: 2026,
      nftStandard: "ERC-721",
      blockchainName: this.netCfg.arc.chainName,
      chainId: this.netCfg.arc.chainId,
      tokenUri: `/api/nft/metadata/${encodeURIComponent(pull.pullId)}`,
      mintExplorerUrl: null,
      tokenExplorerUrl: null,
      contractExplorerUrl: this.netCfg.arc.slabContractAddress
        ? `${this.netCfg.arc.explorerUrl}/address/${this.netCfg.arc.slabContractAddress.toLowerCase()}`
        : null,
      withdrawTxHash: null,
      withdrawExplorerUrl: null,
      burnTxHash: null,
      custodyMode: ownState === "BOUGHT_BACK" ? "BURNED_RECLAIMED" : "VAULT_CUSTODY",
      arcRevealTxHash: pull.arcPayment.txHash.toLowerCase(),
      slotCommitment: pull.slotCommitment,
      entropyDigest: pull.entropyDigest,
      salt: pull.salt,
      receiptContentSha256: receiptSha,
      walrusBlobId: pull.walrusPullProof?.blobId || null,
      walrusBlobSha256: this.blobShaOverrides.get(pull.pullId) || null,
      revealedAt: pull.createdAt,
      boughtBackAt: pull.boughtBackAt || null,
      withdrawnAt: null,
      scoreContributionV1: {
        eligible: scoreEligible,
        basePoints: scoreEligible ? computeCardIndividualScoreV1(pull.card.rarity, false) : 0,
        maxWithDuplicateBonus: scoreEligible ? computeCardIndividualScoreV1(pull.card.rarity, true) : 0,
        formulaVersion: "v1",
      },
      evidenceBoundaryNote:
        fundingSource === "FREE_DAILY" || colId === "daily_capsule"
          ? "Off-chain Promo Distribution (Server CSPRNG). Daily Capsule collectibles are $0 check-in rewards and are not pre-sealed on Walrus or eligible for USDC buyback or ERC-721 withdrawal."
          : "Walrus proves reveal & commitment authenticity only; current ownership is authoritative in Neon Vault Ledger (or Arc ERC-721 once withdrawn).",
      ownershipTimeline: events,
      proofs:
        fundingSource === "FREE_DAILY" || colId === "daily_capsule"
          ? []
          : [
              ...(pull.walrusPoolSeal
                ? [
                    {
                      proofId: `proof_pool_${pull.pullId}`,
                      proofKind: "POOL_SEAL" as const,
                      proofStatus: (pull.walrusPoolSeal.blobId ? "ANCHORED" : "STAGED") as "ANCHORED" | "STAGED",
                      receiptContentSha256: pull.walrusPoolSeal.contentSha256,
                      walrusBlobId: pull.walrusPoolSeal.blobId || null,
                      walrusBlobSha256: null,
                      walrusUrl: pull.walrusPoolSeal.walrusUrl || null,
                      mode: pull.walrusPoolSeal.mode,
                      entryName: pull.walrusPoolSeal.entryName,
                      collectionName: pull.walrusPoolSeal.collection,
                      verifiedAt: null,
                      createdAt: pull.walrusPoolSeal.sealedAt,
                    },
                  ]
                : []),
              {
                proofId: `proof_rev_${pull.pullId}`,
                proofKind: "REVEAL_RECEIPT",
                proofStatus: this.blobShaOverrides.has(pull.pullId)
                  ? "VERIFIED"
                  : pull.walrusPullProof?.blobId
                    ? "ANCHORED"
                    : "STAGED",
                receiptContentSha256: receiptSha,
                walrusBlobId: pull.walrusPullProof?.blobId || null,
                walrusBlobSha256: this.blobShaOverrides.get(pull.pullId) || null,
                walrusUrl: pull.walrusPullProof?.walrusUrl || null,
                mode: pull.walrusPullProof?.mode || "local_staged",
                entryName: pull.walrusPullProof?.entryName || pull.pullId,
                collectionName: pull.walrusPullProof?.collection || this.netCfg.morse.collections.packPulls,
                verifiedAt: null,
                createdAt: pull.createdAt,
              },
            ],
      legacyPull: pull,
    };
  }

  getProgressionData(state: PersistedState | null, wallet: string): ProgressionResponseDTO {
    const walletLower = wallet.trim().toLowerCase();
    const totalXp = this.progressionEvents
      .filter((e) => e.wallet === walletLower)
      .reduce((acc, e) => acc + e.xpDelta, 0);
    const xp = computeLevelV1(totalXp);
    const ownedPulls = (state?.pulls || []).filter(
      (p) => p.ownerWallet.toLowerCase() === walletLower && this.getEffectiveOwnershipState(p) === "OWNED",
    );
    const score = computeCollectionScoreV1(
      ownedPulls.map((p) => ({
        collectionId: p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId,
        cardDefinitionId: p.card.id,
        rarity: p.card.rarity,
        ownershipState: "OWNED",
      })),
    );
    const now = this.nowFn();
    const wEvents = this.progressionEvents.filter((e) => e.wallet === walletLower);
    const streakRow = this.dailyStreaks.get(walletLower);
    const maxDailyStreak = Math.max(streakRow?.longestStreak ?? 0, streakRow?.currentStreak ?? 0);

    const missions: MissionProgressDTO[] = P0_MISSIONS_SEED.map((m) => {
      const periodKey = getPeriodKey(m.cadence, now);
      const { start, end } = getPeriodBoundsUtc(m.cadence, now);
      const inPeriod = (isoStr: string) => {
        if (!start || !end) return true;
        const ms = Date.parse(isoStr);
        return ms >= start.getTime() && ms < end.getTime();
      };
      let progressValue = 0;
      if (m.metricType === "PACKS_OPENED") {
        progressValue = new Set(wEvents.filter((e) => e.eventType === "PACK_OPENED" && inPeriod(e.createdAt)).map((e) => e.entityId)).size;
      } else if (m.metricType === "COMBOS_OPENED") {
        progressValue = new Set(wEvents.filter((e) => e.eventType === "COMBO_OPENED" && inPeriod(e.createdAt)).map((e) => e.entityId)).size;
      } else if (m.metricType === "DISTINCT_CARDS_VERIFIED") {
        progressValue = new Set(
          wEvents.filter((e) => e.eventType === "CARD_VERIFIED" && Boolean(e.payload.verified ?? true) && inPeriod(e.createdAt)).map((e) => e.entityId),
        ).size;
      } else if (m.metricType === "UNIQUE_CARDS_IN_SET") {
        progressValue = new Set(
          ownedPulls.filter((p) => (p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId) === m.targetCollectionId).map((p) => p.card.id),
        ).size;
      } else if (m.metricType === "COLLECTION_SCORE") {
        progressValue = score.totalScore;
      } else if (m.metricType === "DAILY_CLAIMS") {
        progressValue = new Set(wEvents.filter((e) => e.eventType === "DAILY_FREE_CLAIMED" && inPeriod(e.createdAt)).map((e) => e.entityId)).size;
      } else if (m.metricType === "DAILY_STREAK") {
        progressValue = maxDailyStreak;
      } else if (m.metricType === "DUELS_PLAYED") {
        progressValue = new Set(wEvents.filter((e) => e.eventType === "DUEL_PLAYED" && inPeriod(e.createdAt)).map((e) => e.entityId)).size;
      } else if (m.metricType === "DUELS_WON") {
        progressValue = new Set(wEvents.filter((e) => e.eventType === "DUEL_WON" && inPeriod(e.createdAt)).map((e) => e.entityId)).size;
      }
      const completed = progressValue >= m.targetValue;
      const claimed = this.claimedMissions.has(`${walletLower}:${m.missionId}:${periodKey}`);
      return {
        missionId: m.missionId,
        code: m.code,
        title: m.title,
        description: m.description,
        cadence: m.cadence,
        metricType: m.metricType,
        periodKey,
        progressValue: Math.min(progressValue, m.targetValue),
        targetValue: m.targetValue,
        completed,
        claimed,
        claimable: completed && !claimed,
        xpReward: m.xpReward,
        cosmeticRewardId: m.cosmeticRewardId,
      };
    });

    const unlocked = this.unlockedCosmetics.get(walletLower) || new Set<string>();
    const eq = this.equippedCosmetics.get(walletLower) || {
      FRAME: "frame_default",
      BADGE: "badge_genesis_collector",
    };

    const cosmetics: CosmeticItemDTO[] = P0_COSMETICS_SEED.map((c) => {
      const isUnlocked =
        unlocked.has(c.cosmeticId) ||
        c.unlockRuleType === "DEFAULT" ||
        (c.unlockRuleType === "LEVEL" && xp.level >= c.unlockThreshold) ||
        (c.unlockRuleType === "COLLECTION_SCORE" && score.totalScore >= c.unlockThreshold);
      return {
        cosmeticId: c.cosmeticId,
        kind: c.kind,
        name: c.name,
        description: c.description,
        cssClass: c.cssClass,
        unlockRuleType: c.unlockRuleType,
        unlockThreshold: c.unlockThreshold,
        unlockRef: c.unlockRef,
        unlocked: isUnlocked,
        equipped: eq[c.kind] === c.cosmeticId,
      };
    });

    return {
      wallet: walletLower,
      xp,
      score,
      missions,
      cosmetics,
      equippedFrame: cosmetics.find((c) => c.kind === "FRAME" && c.equipped) || null,
      equippedBadge: cosmetics.find((c) => c.kind === "BADGE" && c.equipped) || null,
    };
  }

  claimMission(state: PersistedState | null, wallet: string, missionId: string) {
    const walletLower = wallet.trim().toLowerCase();
    const prog = this.getProgressionData(state, walletLower);
    const m = prog.missions.find((x) => x.missionId === missionId);
    if (!m) throw new Error(`Mission ${missionId} not found.`);
    if (!m.completed) throw new Error(`Mission ${m.title} not yet completed.`);
    if (m.claimed) throw new Error(`Mission ${m.title} already claimed.`);
    this.claimedMissions.add(`${walletLower}:${m.missionId}:${m.periodKey}`);
    this.appendProgressionEvent({
      wallet: walletLower,
      eventType: "MISSION_CLAIMED",
      entityId: `${m.missionId}:${m.periodKey}`,
      xpDelta: m.xpReward,
      idempotencyKey: `mission_claim:${walletLower}:${m.missionId}:${m.periodKey}`,
      payload: { missionId: m.missionId },
    });
    if (m.cosmeticRewardId) {
      if (!this.unlockedCosmetics.has(walletLower)) this.unlockedCosmetics.set(walletLower, new Set());
      this.unlockedCosmetics.get(walletLower)!.add(m.cosmeticRewardId);
    }
    return {
      missionId: m.missionId,
      periodKey: m.periodKey,
      xpAwarded: m.xpReward,
      cosmeticUnlocked: m.cosmeticRewardId,
      progression: this.getProgressionData(state, walletLower),
    };
  }

  equipCosmetic(state: PersistedState | null, wallet: string, cosmeticId: string): ProgressionResponseDTO {
    const walletLower = wallet.trim().toLowerCase();
    const prog = this.getProgressionData(state, walletLower);
    const target = prog.cosmetics.find((c) => c.cosmeticId === cosmeticId);
    if (!target) throw new Error(`Unknown cosmetic ${cosmeticId}.`);
    if (!target.unlocked) throw new Error(`Cosmetic ${cosmeticId} is locked for this wallet.`);
    const eq = this.equippedCosmetics.get(walletLower) || {
      FRAME: "frame_default",
      BADGE: "badge_genesis_collector",
    };
    eq[target.kind] = target.cosmeticId;
    this.equippedCosmetics.set(walletLower, eq);
    return this.getProgressionData(state, walletLower);
  }

  getDailyStatus(wallet: string, nowOverride?: Date): DailyStatusDTO {
    const walletLower = wallet.trim().toLowerCase();
    const now = nowOverride || this.nowFn();
    const todayUtc = formatUtcDay(now);
    const nextResetUtcIso = getNextResetUtcIso(todayUtc);
    const sRow = this.dailyStreaks.get(walletLower) || null;
    const currentStreak = computeEffectiveCurrentStreak(sRow, todayUtc);
    const longestStreak = Math.max(currentStreak, sRow?.longestStreak ?? 0);
    const totalClaims = sRow?.totalClaims ?? 0;
    const claim = this.dailyClaims.get(`${walletLower}:${todayUtc}`) || null;

    return {
      wallet: walletLower,
      todayUtc,
      nextResetUtcIso,
      claimedToday: Boolean(claim),
      currentStreak,
      longestStreak,
      totalClaims,
      nextStreakMilestone: computeNextStreakMilestone(currentStreak),
      todayClaim: claim
        ? {
            claimId: claim.claimId,
            cardInstanceId: claim.cardInstanceId,
            streakDay: claim.streakDay,
            xpAwarded: claim.xpAwarded,
            claimedAt: claim.createdAt,
            card: claim.card,
          }
        : null,
    };
  }

  claimDailyFreePack(
    state: PersistedState | null,
    wallet: string,
    nowOverride?: Date,
    idempotencyKey?: string | null,
  ): DailyClaimResultDTO {
    const walletLower = wallet.trim().toLowerCase();
    const cleanIdemKey = sanitizeIdempotencyKey(idempotencyKey);
    const now = nowOverride || this.nowFn();
    const todayUtc = formatUtcDay(now);
    const yesterdayUtc = shiftUtcDay(todayUtc, -1);
    const nowIso = now.toISOString();
    const nextResetUtcIso = getNextResetUtcIso(todayUtc);
    const claimKey = `${walletLower}:${todayUtc}`;

    if (cleanIdemKey) {
      for (const prevClaim of this.dailyClaims.values()) {
        if (prevClaim.wallet === walletLower && prevClaim.idempotencyKey === cleanIdemKey) {
          const currentStatus = this.getDailyStatus(walletLower, now);
          return {
            claimId: prevClaim.claimId,
            claimDayUtc: prevClaim.claimDayUtc,
            streakDay: prevClaim.streakDay,
            longestStreak: currentStatus.longestStreak,
            totalClaims: currentStatus.totalClaims,
            xpAwarded: prevClaim.xpAwarded,
            idempotentReplay: true,
            pull: prevClaim.pull,
            status: currentStatus,
          };
        }
      }
    }

    const existing = this.dailyClaims.get(claimKey);
    if (existing) {
      const existingStatus = this.getDailyStatus(walletLower, now);
      if (cleanIdemKey && existing.idempotencyKey === cleanIdemKey) {
        return {
          claimId: existing.claimId,
          claimDayUtc: todayUtc,
          streakDay: existing.streakDay,
          longestStreak: existingStatus.longestStreak,
          totalClaims: existingStatus.totalClaims,
          xpAwarded: existing.xpAwarded,
          idempotentReplay: true,
          pull: existing.pull,
          status: existingStatus,
        };
      }
      throw new DailyAlreadyClaimedError(todayUtc, nextResetUtcIso, existingStatus);
    }

    const prev = this.dailyStreaks.get(walletLower);
    const streakDay = prev && prev.lastClaimDayUtc === yesterdayUtc ? Math.max(1, prev.currentStreak + 1) : 1;
    const longestStreak = Math.max(streakDay, prev?.longestStreak ?? 0);
    const totalClaims = (prev?.totalClaims ?? 0) + 1;
    const xpAwarded = computeDailyClaimXp(streakDay);

    const card = drawDailyCapsuleCard();
    const compactDay = todayUtc.replace(/-/g, "");
    const suffix = randomBytes(4).toString("hex");
    const claimId = `dclaim_${compactDay}_${suffix}`;
    const pullId = `dpull_${compactDay}_${suffix}`;

    const pull = buildDailyPullRecord({
      claimId,
      pullId,
      walletLower,
      slotIndex: totalClaims,
      card,
      createdAt: nowIso,
    });

    // Reserve synchronously before any mutation so concurrent promises cannot double-claim
    this.dailyClaims.set(claimKey, {
      claimId,
      wallet: walletLower,
      claimDayUtc: todayUtc,
      cardInstanceId: pullId,
      streakDay,
      xpAwarded,
      idempotencyKey: cleanIdemKey,
      pull,
      createdAt: nowIso,
      card,
    });

    this.dailyStreaks.set(walletLower, {
      currentStreak: streakDay,
      longestStreak,
      totalClaims,
      lastClaimDayUtc: todayUtc,
    });

    if (state) {
      state.pulls.unshift(pull);
    }
    this.ownershipEvents.set(pullId, [
      {
        eventId: `evt_rev_${pullId}`,
        cardInstanceId: pullId,
        eventType: "REVEALED",
        fromState: null,
        toState: "OWNED",
        fromWallet: null,
        toWallet: walletLower,
        payoutId: null,
        arcTxHash: pull.arcPayment.txHash,
        metadata: { originType: "DAILY_FREE", claimDayUtc: todayUtc, streakDay },
        createdAt: nowIso,
      },
    ]);
    this.appendProgressionEvent({
      wallet: walletLower,
      eventType: "DAILY_FREE_CLAIMED",
      entityId: todayUtc,
      xpDelta: xpAwarded,
      idempotencyKey: `daily_free_claim:${walletLower}:${todayUtc}`,
      payload: { claimId, streakDay, cardId: card.id, cardInstanceId: pullId },
      createdAt: nowIso,
    });

    return {
      claimId,
      claimDayUtc: todayUtc,
      streakDay,
      longestStreak,
      totalClaims,
      xpAwarded,
      pull,
      status: this.getDailyStatus(walletLower, now),
    };
  }

  getMyShowcaseSettings(wallet: string): ShowcaseSettingsDTO {
    const walletLower = wallet.trim().toLowerCase();
    return (
      this.collectorProfiles.get(walletLower) || {
        wallet: walletLower,
        isPublic: false,
        displayName: "",
        bio: "",
        featuredCardIds: [],
        updatedAt: null,
      }
    );
  }

  updateMyShowcaseSettings(
    state: PersistedState | null,
    params: {
      wallet: string;
      isPublic: boolean;
      displayName?: string;
      bio?: string;
      featuredCardIds?: string[];
    },
  ): ShowcaseSettingsDTO {
    const walletLower = params.wallet.trim().toLowerCase();
    if (typeof params.isPublic !== "boolean") {
      throw new ShowcaseValidationError("isPublic must be a boolean.");
    }
    const featuredCardIds = normalizeFeaturedCardIds(params.featuredCardIds);
    const displayName = sanitizeShowcaseText(params.displayName, 32);
    const bio = sanitizeShowcaseText(params.bio, 160);

    const pulls = state?.pulls || [];
    for (const id of featuredCardIds) {
      const card = pulls.find((p) => p.pullId === id);
      if (
        !card ||
        card.ownerWallet.toLowerCase() !== walletLower ||
        this.getEffectiveOwnershipState(card) !== "OWNED"
      ) {
        throw new ShowcaseValidationError(`Featured slab ${id} is not currently OWNED by wallet ${walletLower}.`);
      }
    }

    const updated: ShowcaseSettingsDTO = {
      wallet: walletLower,
      isPublic: params.isPublic,
      displayName,
      bio,
      featuredCardIds,
      updatedAt: this.nowFn().toISOString(),
    };
    this.collectorProfiles.set(walletLower, updated);
    return updated;
  }

  getPublicShowcase(
    state: PersistedState | null,
    params: { targetWallet: string; viewerWallet?: string | null },
  ): PublicShowcaseDTO | null {
    const targetLower = params.targetWallet.trim().toLowerCase();
    const viewerLower = params.viewerWallet ? params.viewerWallet.trim().toLowerCase() : null;
    const profile = this.collectorProfiles.get(targetLower);
    const isOwner = viewerLower === targetLower;
    const isPublic = Boolean(profile?.isPublic);
    if (!isPublic && !isOwner) {
      return null;
    }

    const prog = this.getProgressionData(state, targetLower);
    const binder = this.getBinderData(state, targetLower, { includeHistorical: isOwner });
    const daily = this.getDailyStatus(targetLower);
    const pinnedIds = profile?.featuredCardIds || [];
    const pulls = state?.pulls || [];
    const featuredCards: PublicShowcaseCardDTO[] = [];

    for (const id of pinnedIds) {
      const pull = pulls.find((p) => p.pullId === id);
      if (
        !pull ||
        pull.ownerWallet.toLowerCase() !== targetLower ||
        this.getEffectiveOwnershipState(pull) !== "OWNED"
      ) {
        continue;
      }
      featuredCards.push({
        cardInstanceId: pull.pullId,
        collectionId: pull.poolId.startsWith("vault_") ? "grail_vault" : pull.machineId,
        card: pull.card,
        serialNumber: pull.slotIndex || 1,
        fundingSource: resolveJsonPullFundingSource(pull),
        revealedAt: pull.createdAt,
        walrusBlobId: pull.walrusPullProof?.blobId || null,
      });
    }

    const milestoneSets = binder.collections.filter((c) => c.countsTowardSetMilestones);
    const totalMilestoneTarget = milestoneSets.reduce((acc, s) => acc + s.totalCards, 0);
    const totalMilestoneOwned = milestoneSets.reduce((acc, s) => acc + s.uniqueOwned, 0);
    const binderCompletionPct =
      totalMilestoneTarget > 0 ? Math.round((totalMilestoneOwned / totalMilestoneTarget) * 1000) / 10 : 0;
    const completedBindersCount = milestoneSets.filter((s) => s.uniqueOwned >= s.totalCards && s.totalCards > 0).length;

    return {
      wallet: targetLower,
      displayName: profile?.displayName || "",
      bio: profile?.bio || "",
      isPublic,
      isOwnerPreview: !isPublic && isOwner,
      updatedAt: profile?.updatedAt ?? null,
      stats: {
        level: prog.xp.level,
        totalXp: prog.xp.totalXp,
        collectionScoreV1: prog.score.totalScore,
        ownedSlabsCount: prog.score.ownedTotalCount,
        uniqueCardsOwned: prog.score.ownedUniqueCount,
        binderCompletionPct,
        completedBindersCount,
        currentStreak: daily.currentStreak,
        longestStreak: daily.longestStreak,
      },
      equippedFrame: prog.equippedFrame,
      equippedBadge: prog.equippedBadge,
      featuredCards,
      duelProfile: this.deckDuel.getShowcaseDuelProfile(targetLower),
    };
  }

  getMyDuelDeck(state: PersistedState | null, wallet: string): DuelDeckDTO | null {
    return this.deckDuel.getMyDuelDeck(state, wallet);
  }

  saveDuelDeck(
    state: PersistedState | null,
    params: { wallet: string; deckName?: string; cardInstanceIds: string[] },
  ): DuelDeckDTO {
    return this.deckDuel.saveDuelDeck(state, params);
  }

  setDefenseConsent(
    state: PersistedState | null,
    params: { wallet: string; enabled: boolean },
  ): DuelDeckDTO {
    return this.deckDuel.setDefenseConsent(state, params);
  }

  listDuelOpponents(
    state: PersistedState | null,
    params: {
      challengerWallet: string;
      seasonId?: string;
      networkId?: NetworkId;
      nowOverride?: Date;
      offerSecretOverride?: string;
    },
  ): DuelOpponentOfferDTO[] {
    return this.deckDuel.listDuelOpponents(state, params);
  }

  playDeckDuel(state: PersistedState | null, params: PlayDeckDuelParams): PlayDeckDuelResultDTO {
    return this.deckDuel.playDeckDuel(state, params);
  }

  getDuelDetail(duelId: string): DuelRecordDTO | null {
    return this.deckDuel.getDuelDetail(duelId);
  }

  listDuels(params: { wallet?: string; limit?: number; includePractice?: boolean }): DuelRecordDTO[] {
    return this.deckDuel.listDuels(params);
  }

  listDuelsPage(params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  }): { duels: DuelRecordDTO[]; total: number; dailySummary?: DuelDailySummaryDTO } {
    return this.deckDuel.listDuelsPage(params);
  }

  verifyDuelById(duelId: string): ReplayVerificationResult | null {
    return this.deckDuel.verifyDuelById(duelId);
  }

  getDuelStandings(params?: { seasonId?: string; limit?: number }): DuelStandingDTO[] {
    return this.deckDuel.getDuelStandings(params);
  }

  getDuelStandingsPage(params: {
    seasonId?: string;
    limit: number;
    offset: number;
  }): { standings: DuelStandingDTO[]; total: number } {
    return this.deckDuel.getDuelStandingsPage(params);
  }

  getDuelStandingForWallet(params: { seasonId?: string; wallet: string }): DuelStandingDTO | null {
    return this.deckDuel.getDuelStandingForWallet(params);
  }

  getLeaderboard(
    state: PersistedState | null,
    params: {
      sortBy?: LeaderboardSortBy;
      limit?: number;
      page?: number;
      pageSize?: number;
      offset?: number;
      viewerWallet?: string;
    },
  ): LeaderboardResponseDTO {
    const sortBy: LeaderboardSortBy = params.sortBy || "score";
    const parsed = parsePaginationParams(
      {
        page: params.page,
        pageSize: params.pageSize,
        limit: params.limit,
        offset: params.offset,
      },
      { defaultPageSize: 20, legacyDefaultPageSize: 50, maxPageSize: 100 },
    );
    const viewerLower = params.viewerWallet ? params.viewerWallet.trim().toLowerCase() : null;
    const botLower = HOUSE_BOT_WALLET;

    const cardsByWallet = new Map<
      string,
      {
        cards: Array<{ collectionId: string; cardDefinitionId: string; rarity: RarityTier; ownershipState: OwnershipState }>;
        fmv: number;
      }
    >();
    for (const p of state?.pulls || []) {
      const w = p.ownerWallet.toLowerCase();
      if (!w || w === botLower) continue;
      if (this.getEffectiveOwnershipState(p) !== "OWNED") continue;
      let bucket = cardsByWallet.get(w);
      if (!bucket) {
        bucket = { cards: [], fmv: 0 };
        cardsByWallet.set(w, bucket);
      }
      const colId = p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId;
      if (resolveJsonPullFundingSource(p) !== "FREE_DAILY" && colId !== "daily_capsule") {
        bucket.cards.push({
          collectionId: colId,
          cardDefinitionId: p.card.id,
          rarity: p.card.rarity as RarityTier,
          ownershipState: "OWNED",
        });
      }
      bucket.fmv += p.card.fmvUsdc;
    }

    const xpTotals = new Map<string, number>();
    for (const evt of this.progressionEvents) {
      if (evt.wallet === botLower) continue;
      xpTotals.set(evt.wallet, (xpTotals.get(evt.wallet) ?? 0) + evt.xpDelta);
    }

    const duelStandings = this.deckDuel.getAllSeasonStandingWallets();
    const allWallets = new Set<string>([
      ...cardsByWallet.keys(),
      ...xpTotals.keys(),
      ...duelStandings.keys(),
    ]);
    if (viewerLower && /^0x[0-9a-f]{40}$/.test(viewerLower) && viewerLower !== botLower) {
      allWallets.add(viewerLower);
    }

    const entriesUnsorted: Omit<LeaderboardEntryDTO, "rank">[] = [];
    for (const w of allWallets) {
      const owned = cardsByWallet.get(w);
      const scoreBreak = computeCollectionScoreV1(owned?.cards || []);
      const totalXp = xpTotals.get(w) ?? 0;
      const lvl = computeLevelV1(totalXp).level;
      const st = duelStandings.get(w);
      const rating = st?.rating ?? STARTING_RATING;
      const duelsWon = st?.wins ?? 0;
      const duelsPlayed = st ? st.wins + st.losses + st.draws : 0;
      entriesUnsorted.push({
        wallet: w,
        isHouseBot: false,
        collectionScoreV1: scoreBreak.totalScore,
        totalXp,
        level: lvl,
        ownedSlabs: scoreBreak.ownedTotalCount,
        ownedUnique: scoreBreak.ownedUniqueCount,
        totalPortfolioFmvUsdc: roundUsdc(owned?.fmv ?? 0, 4),
        battlesPlayed: 0,
        battlesWon: 0,
        duelRating: rating,
        duelsPlayed,
        duelsWon,
        duelTier: computeDuelTier(rating),
        equippedBadgeName: null,
        equippedFrameClass: null,
      });
    }

    entriesUnsorted.sort((a, b) => {
      if (sortBy === "xp") {
        return b.totalXp - a.totalXp || b.collectionScoreV1 - a.collectionScoreV1;
      }
      if (sortBy === "duels") {
        const aActive = a.duelsPlayed > 0 ? 1 : 0;
        const bActive = b.duelsPlayed > 0 ? 1 : 0;
        if (bActive !== aActive) return bActive - aActive;
        return (
          b.duelRating - a.duelRating ||
          b.duelsWon - a.duelsWon ||
          b.duelsPlayed - a.duelsPlayed ||
          b.collectionScoreV1 - a.collectionScoreV1
        );
      }
      if (sortBy === "fmv") {
        return b.totalPortfolioFmvUsdc - a.totalPortfolioFmvUsdc || b.collectionScoreV1 - a.collectionScoreV1;
      }
      return b.collectionScoreV1 - a.collectionScoreV1 || b.totalXp - a.totalXp || b.totalPortfolioFmvUsdc - a.totalPortfolioFmvUsdc;
    });

    const ranked: LeaderboardEntryDTO[] = entriesUnsorted.map((e, idx) => ({
      ...e,
      rank: idx + 1,
    }));
    const viewerEntry = viewerLower ? ranked.find((r) => r.wallet === viewerLower) || null : null;
    const viewerPage = viewerEntry ? Math.ceil(viewerEntry.rank / parsed.pageSize) : null;

    return {
      sortBy,
      totalCollectors: ranked.length,
      entries: ranked.slice(parsed.offset, parsed.offset + parsed.pageSize),
      viewerEntry,
      viewerPage,
      pagination: buildPaginationMeta(ranked.length, parsed.page, parsed.pageSize),
    };
  }

  getActivityFeed(
    state: PersistedState | null,
    params: { category?: ActivityCategory; limit?: number },
  ): ActivityEventDTO[] {
    const res = this.getActivityFeedPage(state, {
      category: params.category,
      limit: Math.min(Math.max(1, Number(params.limit) || 40), 100),
      offset: 0,
    });
    return res.events;
  }

  getActivityFeedPage(
    state: PersistedState | null,
    params: { category?: ActivityCategory; limit: number; offset: number },
  ): { events: ActivityEventDTO[]; total: number } {
    const category = params.category || "all";
    const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 20)), 100);
    const safeOffset = Math.min(Math.max(0, Math.floor(params.offset || 0)), 2000);
    const branchLimit = safeOffset + safeLimit;
    const events: ActivityEventDTO[] = [];

    if (category === "all" || category === "pulls") {
      for (const p of state?.pulls || []) {
        if (p.machineId === "daily_capsule" || resolveJsonPullFundingSource(p) === "FREE_DAILY") {
          continue;
        }
        const isVault = p.poolId.startsWith("vault_");
        events.push({
          activityId: `act_pull_${p.pullId}`,
          kind: isVault ? "VAULT_GRAIL" : "PACK_PULL",
          category: "pulls",
          actorWallet: p.ownerWallet.toLowerCase(),
          counterpartyWallet: null,
          title: p.card.name,
          subtitle: `${p.machineId.toUpperCase()} · ${p.card.rarity.toUpperCase()} · Slot #${p.slotIndex + 1}`,
          amountUsdc: p.card.fmvUsdc,
          primaryCardInstanceId: p.pullId,
          referenceId: p.pullId,
          walrusBlobId: p.walrusPullProof?.blobId || null,
          createdAt: p.createdAt,
        });
      }
    }

    if (category === "all" || category === "duels") {
      events.push(...this.deckDuel.getRankedDuelActivityEvents(branchLimit));
    }

    events.sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.activityId.localeCompare(a.activityId),
    );
    return {
      events: events.slice(safeOffset, safeOffset + safeLimit),
      total: events.length,
    };
  }

  getRetentionMetrics(state: PersistedState | null): RetentionMetricsDTO {
    const nowDate = this.nowFn();
    const nowMs = nowDate.getTime();
    const todayUtc = formatUtcDay(nowDate);
    const todayMs = Date.parse(`${todayUtc}T00:00:00.000Z`);
    const dayMap = new Map<string, Set<string>>();
    const paidWallets = new Set<string>();
    const pulls = state?.pulls || [];
    const addDay = (wallet: string, day: string) => {
      const clean = wallet.toLowerCase();
      if (!clean || clean === HOUSE_BOT_WALLET) return;
      if (!dayMap.has(clean)) dayMap.set(clean, new Set());
      dayMap.get(clean)!.add(day);
    };

    for (const p of pulls) {
      addDay(p.ownerWallet, p.createdAt.slice(0, 10));
      if (resolveJsonPullFundingSource(p) === "REAL_USDC" && p.payerWallet.toLowerCase() !== HOUSE_BOT_WALLET) {
        paidWallets.add(p.payerWallet.toLowerCase());
      }
    }
    for (const c of this.dailyClaims.values()) {
      addDay(c.wallet, c.claimDayUtc);
    }
    for (const e of this.progressionEvents) {
      addDay(e.wallet, e.createdAt.slice(0, 10));
    }

    let d1Elig = 0;
    let d1Ret = 0;
    let d7Elig = 0;
    let d7Ret = 0;
    let returningAnyDay = 0;
    let returningNoSpend = 0;
    for (const [w, days] of dayMap.entries()) {
      const sorted = Array.from(days).sort();
      const firstDay = sorted[0];
      const firstMs = Date.parse(`${firstDay}T00:00:00.000Z`);
      const lastMs = Date.parse(`${sorted[sorted.length - 1]}T00:00:00.000Z`);
      const ageDays = Math.floor((todayMs - firstMs) / 86400000);
      if (ageDays >= 2) {
        d1Elig += 1;
        if (days.has(shiftUtcDay(firstDay, 1))) d1Ret += 1;
        if (lastMs > firstMs) returningAnyDay += 1;
      }
      if (ageDays >= 8) {
        d7Elig += 1;
        if (days.has(shiftUtcDay(firstDay, 7))) d7Ret += 1;
      }
      if (days.size >= 2 && !paidWallets.has(w)) returningNoSpend += 1;
    }

    const custodiedStates = new Set<OwnershipState>(["OWNED", "TRADE_PENDING", "WITHDRAW_PENDING", "WITHDRAWN"]);
    const liquidatedStates = new Set<OwnershipState>(["BOUGHT_BACK", "BUYBACK_PENDING"]);
    const paidCards = pulls.filter(
      (p) =>
        resolveJsonPullFundingSource(p) === "REAL_USDC" &&
        p.ownerWallet.toLowerCase() !== HOUSE_BOT_WALLET,
    );
    const paidHeld = paidCards.filter((p) => custodiedStates.has(this.getEffectiveOwnershipState(p))).length;
    const paidWithdrawn = paidCards.filter((p) => this.getEffectiveOwnershipState(p) === "WITHDRAWN").length;
    const paidBb = paidCards.filter((p) => liquidatedStates.has(this.getEffectiveOwnershipState(p))).length;
    const packPaid = paidCards.filter((p) => !p.poolId.startsWith("vault_") && p.machineId !== "daily_capsule");
    const packHeld = packPaid.filter((p) => custodiedStates.has(this.getEffectiveOwnershipState(p))).length;
    const packBb = packPaid.filter((p) => liquidatedStates.has(this.getEffectiveOwnershipState(p))).length;
    const maturedPaid = paidCards.filter((p) => Date.parse(p.buybackExpiresAt) < nowMs);
    const maturedHeld = maturedPaid.filter((p) => custodiedStates.has(this.getEffectiveOwnershipState(p))).length;
    const maturedBb = maturedPaid.filter((p) => liquidatedStates.has(this.getEffectiveOwnershipState(p))).length;
    const maturedTotal = maturedHeld + maturedBb;

    const pct = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);
    const dailyWallets = new Set(
      Array.from(this.dailyClaims.values())
        .map((c) => c.wallet)
        .filter((w) => w !== HOUSE_BOT_WALLET),
    ).size;

    const milestoneCols = new Map(
      getRegisteredCollections({ includeDraft: true, includeArchived: true })
        .filter((c) => c.countsTowardSetMilestones)
        .map((c) => [c.collectionId, c.totalCards]),
    );
    const walletColDefs = new Map<string, Set<string>>();
    for (const p of pulls) {
      if (this.getEffectiveOwnershipState(p) !== "OWNED") continue;
      if (p.ownerWallet.toLowerCase() === HOUSE_BOT_WALLET) continue;
      const colId = p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId;
      if (!milestoneCols.has(colId)) continue;
      const key = `${p.ownerWallet.toLowerCase()}:${colId}`;
      if (!walletColDefs.has(key)) walletColDefs.set(key, new Set());
      walletColDefs.get(key)!.add(p.card.id);
    }
    let completedBindersCount = 0;
    for (const [key, defs] of walletColDefs.entries()) {
      const colId = key.split(":")[1];
      const total = milestoneCols.get(colId) || 0;
      if (total > 0 && defs.size >= total) completedBindersCount += 1;
    }

    return {
      generatedAt: nowDate.toISOString(),
      activeWalletsTotal: dayMap.size,
      dailyClaimWalletsTotal: dailyWallets,
      totalDailyClaims: this.dailyClaims.size,
      d1EligibleWallets: d1Elig,
      d1RetentionPct: pct(d1Ret, d1Elig),
      d7EligibleWallets: d7Elig,
      d7RetentionPct: pct(d7Ret, d7Elig),
      returningAnyDayPct: pct(returningAnyDay, d1Elig),
      returningNoSpendWallets: returningNoSpend,
      paidCardsHeldCount: paidHeld,
      paidCardsWithdrawnCount: paidWithdrawn,
      paidCardsBoughtBackCount: paidBb,
      holdRatioPct: pct(paidHeld, paidHeld + paidBb),
      packPullHoldRatioPct: pct(packHeld, packHeld + packBb),
      maturedPaidCardsCount: maturedTotal,
      maturedHoldRatioPct: pct(maturedHeld, maturedTotal),
      completedBindersCount,
      acceptedP2pTradesCount: 0,
      p2pSwapsPerActiveUser: 0,
    };
  }
}
