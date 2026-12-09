import { randomBytes } from "node:crypto";
import { P0_COLLECTIONS, getAllCollectionCardSeeds, type RarityTier } from "../catalog/cards.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import {
  computeCardIndividualScoreV1,
  computeCollectionScoreV1,
  computeLevelV1,
  getPeriodBoundsUtc,
  getPeriodKey,
  P0_COSMETICS_SEED,
  P0_MISSIONS_SEED,
} from "../services/progression.js";
import { canonicalJson, sha256Hex, type WalrusSealAnchor } from "../services/poolEngine.js";
import { resolvePullFundingSource } from "../services/provenance.js";
import type { PersistedState, PullRecord } from "../services/store.js";
import type {
  BinderCollectionDTO,
  BinderResponseDTO,
  CardFundingSource,
  CardInstanceDetailDTO,
  CosmeticItemDTO,
  MissionProgressDTO,
  OutboxJobRecord,
  OwnershipEventDTO,
  PayoutRecordSummary,
  ProgressionResponseDTO,
  ReservedBuybackBatch,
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

  claimNextJob(workerId: string, specificJobId?: string): OutboxJobRecord | null {
    for (const j of this.outboxJobs.values()) {
      if (specificJobId && j.jobId !== specificJobId) continue;
      if (j.status === "PENDING") {
        j.status = "PROCESSING";
        j.attempts += 1;
        this.outboxJobs.set(j.jobId, { ...j, payload: { ...j.payload, lockedBy: workerId } });
        return j;
      }
    }
    return null;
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
    if (!p || !state) throw new Error(`Payout ${params.payoutId} not found.`);
    const targetPulls = state.pulls.filter((pull) => p.cardInstanceIds.includes(pull.pullId));
    const cleanHash = params.txHash.toLowerCase();
    const staged = params.buildBuybackPayload({
      payoutId: params.payoutId,
      recipientWallet: p.recipientWallet,
      totalAmountUsdc: p.totalAmountUsdc,
      txHash: cleanHash,
      blockNumber: params.blockNumber,
      boughtBackAt: params.boughtBackAt,
      pulls: targetPulls,
    });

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

  private getEffectiveOwnershipState(pull: PullRecord): "OWNED" | "BUYBACK_PENDING" | "BOUGHT_BACK" {
    if (pull.status === "BOUGHT_BACK") return "BOUGHT_BACK";
    if (this.activeCardPayout.has(pull.pullId)) return "BUYBACK_PENDING";
    return "OWNED";
  }

  getBinderData(state: PersistedState | null, wallet: string): BinderResponseDTO {
    const walletLower = wallet.trim().toLowerCase();
    const pulls = (state?.pulls || []).filter((p) => p.ownerWallet.toLowerCase() === walletLower);
    const forScore = pulls.map((p) => ({
      collectionId: p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId,
      cardDefinitionId: p.card.id,
      rarity: p.card.rarity as RarityTier,
      ownershipState: this.getEffectiveOwnershipState(p),
    }));
    const score = computeCollectionScoreV1(forScore);
    const setBreakMap = new Map(score.sets.map((s) => [s.collectionId, s]));
    const seeds = getAllCollectionCardSeeds();

    const collections: BinderCollectionDTO[] = P0_COLLECTIONS.map((col) => {
      const colCards = seeds.filter((c) => c.collectionId === col.collectionId);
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
        countsTowardSetMilestones: col.countsTowardSetMilestones,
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
      originType: pull.poolId.startsWith("vault_") ? "VAULT_GRAIL" : "PACK_PULL",
      collectionId: colId,
      cardDefinitionId: pull.card.id,
      machineId: pull.machineId,
      poolId: pull.poolId,
      batchNumber: pull.batchNumber,
      slotIndex: pull.slotIndex,
      serialNumber: 1,
      card: pull.card,
      buybackRate: pull.buybackRate,
      buybackValueUsdc: pull.buybackValueUsdc,
      buybackExpiresAt: pull.buybackExpiresAt,
      initialOwnerWallet: pull.ownerWallet.toLowerCase(),
      currentOwnerWallet: ownState === "BOUGHT_BACK" ? null : pull.ownerWallet.toLowerCase(),
      ownershipState: ownState,
      isDemoSponsored: Boolean(pull.isDemoSponsored ?? pull.arcPayment?.sponsored),
      fundingSource: resolveJsonPullFundingSource(pull),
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
        eligible: ownState === "OWNED",
        basePoints: ownState === "OWNED" ? computeCardIndividualScoreV1(pull.card.rarity, false) : 0,
        maxWithDuplicateBonus: ownState === "OWNED" ? computeCardIndividualScoreV1(pull.card.rarity, true) : 0,
        formulaVersion: "v1",
      },
      evidenceBoundaryNote:
        "Walrus proves reveal & commitment authenticity only; current ownership is authoritative in Neon Vault Ledger (or Arc ERC-721 once withdrawn).",
      ownershipTimeline: events,
      proofs: [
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
    const now = new Date();
    const wEvents = this.progressionEvents.filter((e) => e.wallet === walletLower);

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
}
