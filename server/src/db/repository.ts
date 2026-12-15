import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { Pool, type PoolClient } from "pg";
import type { CatalogStatus, MachineId, RarityTier } from "../catalog/cards.js";
import {
  computeRaritySpecsFromCards,
  getDefaultCatalogSnapshot,
  type DynamicCatalogSnapshot,
  type UpsertCollectionCatalogInput,
} from "../catalog/registry.js";
import {
  loadCatalogSnapshotSql,
  updateMachineStatusTx,
  upsertCollectionCatalogTx,
  validateCatalogUpsertInput,
} from "./catalogSqlRepo.js";
import { getNetworkConfig, type NetworkRuntimeConfig } from "../config.js";
import type { MachinePool, WalrusSealAnchor } from "../services/poolEngine.js";
import type { GrailVaultState, PersistedState, PullRecord, VaultContribution } from "../services/store.js";
import { ensureSchemaAndSeedFast } from "./migrations/index.js";
import { JsonP0StoreHelper } from "./jsonLedgerRepo.js";
import {
  dualWriteRevealedPullsTx,
  finalizePayoutConfirmedSql,
  finalizePayoutFailedSql,
  getBinderDataSql,
  getCardDetailSql,
  getPayoutSummarySql,
  getSlabCustodyInfoForCardsSql,
  getVaultOrderIdsForCardsSql,
  getWalletCollectionPagedSql,
  getWalletCollectionSql,
  listGlobalPullFeedSql,
  markPayoutBroadcastSql,
  markPayoutUnknownSql,
  recordPayoutSignedSql,
  reserveBuybackBatchSql,
  reserveRefundPayoutSql,
} from "./ledgerSqlRepo.js";
import {
  claimNextOutboxJobSql,
  completeOutboxJobSql,
  recordWalrusPoolSealedSql,
  recordWalrusProofAnchoredSql,
  retryOrFailOutboxJobSql,
} from "./outboxSqlRepo.js";
import {
  enqueueOrRequeueBackfillJobSql,
  freezeCardsForRefundedOrderSql,
  getOutboxDiagnosticsSql,
  listLocalStagedPoolsSql,
  listOrphanPendingPayoutsSql,
  listOrphanUnmintedCardsSql,
  listStagedRevealProofsSql,
  listStuckMintPendingCardsSql,
  listStuckWithdrawPendingCardsSql,
  listUnsettledVaultOrdersSql,
  reconcileStaleReservedNoncesSql,
  recoverStuckMintConfirmedSql,
  recoverStuckWithdrawConfirmedSql,
  releaseStaleProcessingJobsSql,
  requeueDeadLetterJobsSql,
  resetStuckMintPendingToNoneSql,
  resetStuckWithdrawPendingToOwnedSql,
  type OutboxDiagnosticsDTO,
} from "./outboxAdminSqlRepo.js";
export type { OutboxDiagnosticsDTO } from "./outboxAdminSqlRepo.js";
import {
  claimMissionAtomicSql,
  equipCosmeticSql,
  getProgressionDataSql,
  recordVerificationResultSql,
} from "./progressionSqlRepo.js";
import {
  claimDailyFreePackSql,
  getDailyStatusSql,
  getMyShowcaseSettingsSql,
  getPublicShowcaseSql,
  getRetentionMetricsSql,
  updateMyShowcaseSettingsSql,
} from "./retentionSqlRepo.js";
import {
  getDuelDetailSql,
  getDuelStandingForWalletSql,
  getDuelStandingsPagedSql,
  getDuelStandingsSql,
  getMyDuelDeckSql,
  listDuelOpponentsSql,
  listDuelsPagedSql,
  listDuelsSql,
  playDeckDuelSql,
  saveDuelDeckSql,
  setDefenseConsentSql,
  verifyDuelByIdSql,
  type PlayDeckDuelParams,
} from "./deckDuelSqlRepo.js";
import type { ReplayVerificationResult } from "../services/deckDuelEngine.js";
import {
  listVaultsPagedSql,
  recordWalrusVaultRevealedSql,
  rotateVaultSql,
  saveVaultContributionSql,
} from "./vaultSqlRepo.js";
import {
  allocateTreasuryNonceTx,
  type NoncePurpose,
} from "./slabNftSqlRepo.js";
import type {
  ActivityCategory,
  ActivityEventDTO,
  BattleCountsDTO,
  BattleDetailDTO,
  BattleMode,
  BattleWinRule,
  BinderResponseDTO,
  CardInstanceDetailDTO,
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
  OutboxJobRecord,
  OwnershipState,
  OutboxJobType,
  PayoutRecordSummary,
  PlayDeckDuelResultDTO,
  ProgressionResponseDTO,
  PublicShowcaseDTO,
  ReservedBuybackBatch,
  RetentionMetricsDTO,
  ShowcaseSettingsDTO,
  StagedBuybackAnchorPayload,
  TradeOfferDTO,
  TradeStatus,
} from "./types.js";
import {
  cancelBattleSql,
  createBattleSql,
  fillBotsAndResolveSql,
  getBattleDetailSql,
  getLeaderboardSql,
  joinBattleSql,
  listBattlesPagedSql,
  listBattlesSql,
  recordWalrusBattleAnchoredSql,
} from "./battlesSqlRepo.js";
import {
  acceptTradeOfferSql,
  cancelGiftPackSql,
  cancelTradeOfferSql,
  claimGiftPackSql,
  createGiftPackSql,
  createTradeOfferSql,
  getGiftDetailSql,
  getTradeDetailSql,
  getUnifiedActivityFeedPagedSql,
  getUnifiedActivityFeedSql,
  listGiftsPagedSql,
  listGiftsSql,
  listTradesPagedSql,
  listTradesSql,
  recordWalrusGiftAnchoredSql,
  recordWalrusTradeAnchoredSql,
} from "./socialSqlRepo.js";
import {
  finalizeSlabBurnConfirmedSql,
  finalizeSlabBurnFailedSql,
  finalizeSlabMintConfirmedSql,
  finalizeSlabMintFailedSql,
  finalizeSlabWithdrawConfirmedSql,
  finalizeSlabWithdrawFailedSql,
  getTokenMetadataJsonSql,
  requestSlabWithdrawSql,
  reserveSlabBurnSql,
  reserveSlabMintSql,
} from "./slabNftSqlRepo.js";
import type { ArcPaymentProof } from "../services/arcUsdc.js";

export interface StorageHealth {
  backend: "postgres" | "json_file";
  connected: boolean;
  target: string;
  branch?: string | null;
}

export interface TableCounts {
  pools: number;
  pulls: number;
  usedTxHashes: number;
  vaults: number;
}

export interface RevealOutboxInput {
  jobId: string;
  idempotencyKey: string;
  collection: string;
  entryName: string;
  receiptContentSha256: string;
  receiptPayload: Record<string, unknown>;
}

export interface PoolSealOutboxInput {
  jobId: string;
  idempotencyKey: string;
  machineId: string;
  poolId: string;
  collection: string;
  entryName: string;
  receiptContentSha256: string;
  sealPayload: Record<string, unknown>;
}

export interface VaultSettlementOutboxInput {
  orderId: string;
  anchorRef: string;
}

export interface IStateRepository {
  readonly kind: "postgres" | "json_file";
  init(): Promise<void>;
  loadCatalogSnapshot?(): Promise<DynamicCatalogSnapshot>;
  upsertCollectionCatalog?(
    input: UpsertCollectionCatalogInput,
  ): Promise<{ collection: DynamicCatalogSnapshot["collections"][number]; machine: DynamicCatalogSnapshot["machines"][number] | null; cards: DynamicCatalogSnapshot["machines"][number]["cards"] }>;
  updateMachineStatus?(machineId: string, status: CatalogStatus): Promise<DynamicCatalogSnapshot["machines"][number] | null>;
  loadState(machineIds?: MachineId[]): Promise<PersistedState | null>;
  saveFullState(state: PersistedState): Promise<void>;
  savePool(
    pool: MachinePool,
    stateSnapshot?: PersistedState,
    poolSealOutbox?: PoolSealOutboxInput,
  ): Promise<void>;
  saveRipResult(params: {
    pool: MachinePool;
    pulls: PullRecord[];
    txHash: string;
    consumedFor: string;
    stateSnapshot?: PersistedState;
    revealOutbox?: RevealOutboxInput;
    vaultSettlementOutbox?: VaultSettlementOutboxInput;
  }): Promise<void>;
  updatePulls(pulls: PullRecord[], stateSnapshot?: PersistedState): Promise<void>;
  saveVaultContribution(params: {
    vault: GrailVaultState;
    txHash: string;
    consumedFor: string;
    contribution?: VaultContribution;
    prizePull?: PullRecord;
    stateSnapshot?: PersistedState;
  }): Promise<{ vault: GrailVaultState; prizePull?: PullRecord; outboxJobId?: string } | void>;
  rotateVault(params: {
    archivedVault: GrailVaultState;
    nextActiveVault: GrailVaultState;
    actorWallet?: string;
    isAdmin?: boolean;
    stateSnapshot?: PersistedState;
  }): Promise<{ rotated: boolean; activeVault: GrailVaultState; archivedVault?: GrailVaultState } | void>;
  recordWalrusVaultRevealed?(params: {
    vaultId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<{ updatedPulls: PullRecord[]; updatedVault: GrailVaultState | null }>;
  loadVaultsSnapshot?(): Promise<{ activeVault: GrailVaultState; archivedVaults: GrailVaultState[] } | null>;
  loadVaultsPage?(params: {
    archivedLimit: number;
    archivedOffset: number;
  }): Promise<{ activeVault: GrailVaultState; archivedVaults: GrailVaultState[]; archivedTotal: number } | null>;
  getHealth(): Promise<StorageHealth>;
  close(): Promise<void>;

  // P0 Hardened Settlement, Outbox, Binder, Card Detail & Progression (optional on test mocks)
  reserveBuybackBatch?(params: {
    pullIds: string[];
    playerWallet: string;
    idempotencyKey: string;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
    stateSnapshot?: PersistedState;
  }): Promise<ReservedBuybackBatch>;
  recordPayoutSigned?(params: {
    payoutId: string;
    txHash: string;
    txFingerprint: string;
    rawSignedTx: string;
    explorerUrl: string;
  }): Promise<void>;
  markPayoutBroadcast?(payoutId: string, txHash?: string): Promise<void>;
  markPayoutUnknown?(payoutId: string, reason: string): Promise<void>;
  finalizePayoutConfirmed?(params: {
    payoutId: string;
    txHash: string;
    blockNumber: number;
    explorerUrl: string;
    boughtBackAt: string;
    stateSnapshot?: PersistedState;
    buildBuybackPayload: (ctx: {
      payoutId: string;
      recipientWallet: string;
      totalAmountUsdc: number;
      txHash: string;
      blockNumber: number;
      boughtBackAt: string;
      pulls: PullRecord[];
    }) => StagedBuybackAnchorPayload;
  }): Promise<{ updatedPulls: PullRecord[]; stagedAnchor: StagedBuybackAnchorPayload }>;
  finalizePayoutFailed?(params: { payoutId: string; reason: string }): Promise<{ restoredCardInstanceIds: string[] }>;
  getPayoutById?(payoutId: string): Promise<PayoutRecordSummary | null>;
  claimNextOutboxJob?(
    workerId: string,
    specificJobId?: string,
    jobTypes?: OutboxJobType[],
  ): Promise<OutboxJobRecord | null>;
  completeOutboxJob?(jobId: string): Promise<void>;
  retryOrFailOutboxJob?(jobId: string, errorMsg: string): Promise<void>;
  recordWalrusProofAnchored?(params: {
    cardInstanceIds: string[];
    proofKind: "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
    stateSnapshot?: PersistedState;
  }): Promise<PullRecord[]>;
  recordWalrusPoolSealed?(params: {
    machineId: string;
    poolId: string;
    receiptContentSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<{ updatedPool: MachinePool | null }>;
  getPullsByArcTxHash?(txHash: string): Promise<PullRecord[]>;
  getOutboxDiagnostics?(): Promise<OutboxDiagnosticsDTO>;
  requeueDeadLetterJobs?(params: {
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
  }): Promise<{ requeuedJobIds: string[] }>;
  releaseStaleProcessingJobs?(staleSeconds?: number): Promise<{ releasedJobIds: string[] }>;
  reconcileStaleReservedNonces?(params: {
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
    onChainConfirmedNonce: number;
    staleSeconds?: number;
    dryRun?: boolean;
  }): Promise<{
    inspected: number;
    releasedGapNonces: number[];
    markedUnknownNonces: number[];
  }>;
  listStuckMintPendingCards?(
    staleSeconds?: number,
    limit?: number,
  ): Promise<Array<{ cardInstanceId: string; tokenUri: string | null }>>;
  recoverStuckMintConfirmed?(params: {
    cardInstanceId: string;
    contractAddress: string;
    tokenId: string;
    txHash?: string | null;
    tokenUri?: string | null;
  }): Promise<void>;
  resetStuckMintPendingToNone?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
  }): Promise<void>;
  listUnsettledVaultOrders?(limit?: number): Promise<Array<{ orderId: string; anchorRef: string }>>;
  listLocalStagedPools?(limit?: number): Promise<MachinePool[]>;
  listStagedRevealProofs?(
    isMainnet: boolean,
    limit?: number,
  ): Promise<
    Array<{
      cardInstanceId: string;
      receiptContentSha256: string;
      entryName: string;
      collectionName: string;
      pull: PullRecord;
    }>
  >;
  listOrphanUnmintedCards?(isMainnet: boolean, limit?: number): Promise<string[]>;
  listOrphanPendingPayouts?(staleSeconds?: number, limit?: number): Promise<string[]>;
  enqueueOrRequeueBackfillJob?(params: {
    jobId: string;
    jobType: OutboxJobType;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<boolean>;
  recordVerificationResult?(params: {
    cardInstanceId: string;
    verified: boolean;
    actualWalrusSha256: string | null;
    viewerWallet?: string;
    stateSnapshot?: PersistedState;
  }): Promise<{ progressionUpdated: boolean }>;
  getBinderData?(
    wallet: string,
    stateSnapshot?: PersistedState,
    opts?: { includeHistorical?: boolean },
  ): Promise<BinderResponseDTO>;
  getCardDetail?(cardInstanceId: string, stateSnapshot?: PersistedState): Promise<CardInstanceDetailDTO | null>;
  getProgressionData?(wallet: string, stateSnapshot?: PersistedState): Promise<ProgressionResponseDTO>;
  claimMission?(params: {
    wallet: string;
    missionId: string;
    stateSnapshot?: PersistedState;
  }): Promise<{
    missionId: string;
    periodKey: string;
    xpAwarded: number;
    cosmeticUnlocked: string | null;
    progression: ProgressionResponseDTO;
  }>;
  equipCosmetic?(params: {
    wallet: string;
    cosmeticId: string;
    stateSnapshot?: PersistedState;
  }): Promise<ProgressionResponseDTO>;

  // P1 Pack Battles & Collector Leaderboard (optional on test mocks)
  createBattle?(params: {
    battleId: string;
    machineId: MachineId;
    mode: BattleMode;
    winRule: BattleWinRule;
    fundingMode: "REAL_USDC" | "SPONSORED_DEMO";
    packsPerPlayer: number;
    entryCostUsdc: number;
    creatorWallet: string;
    payment: ArcPaymentProof;
    fillWithBot: boolean;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }): Promise<{
    settled: boolean;
    updatedPool: MachinePool | null;
    createdPulls: PullRecord[];
    battleOutboxJobId: string | null;
    overflowPoolSealJobId?: string | null;
  }>;
  joinBattle?(params: {
    battleId: string;
    playerWallet: string;
    expectedFundingMode?: "REAL_USDC" | "SPONSORED_DEMO";
    payment: ArcPaymentProof;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }): Promise<{
    settled: boolean;
    updatedPool: MachinePool | null;
    createdPulls: PullRecord[];
    battleOutboxJobId: string | null;
    overflowPoolSealJobId?: string | null;
  }>;
  fillBattleBots?(params: {
    battleId: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }): Promise<{
    updatedPool: MachinePool;
    createdPulls: PullRecord[];
    battleOutboxJobId: string;
    overflowPoolSealJobId?: string | null;
  }>;
  cancelBattle?(params: {
    battleId: string;
    actorWallet?: string;
    isAdmin?: boolean;
  }): Promise<{ battleId: string; refundJobIds: string[] }>;
  recordWalrusBattleAnchored?(params: {
    battleId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<PullRecord[]>;
  listBattles?(limit?: number): Promise<BattleDetailDTO[]>;
  listBattlesPage?(params: {
    status?: "ALL" | "OPEN" | "SETTLED";
    limit: number;
    offset: number;
  }): Promise<{ battles: BattleDetailDTO[]; total: number; counts: BattleCountsDTO }>;
  getBattleDetail?(battleId: string): Promise<BattleDetailDTO | null>;
  getLeaderboard?(params: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
    page?: number;
    pageSize?: number;
    offset?: number;
    viewerWallet?: string;
  }): Promise<LeaderboardResponseDTO>;
  createGiftPack?(params: {
    giftId: string;
    machineId: MachineId;
    quantity: 1 | 3 | 5;
    totalCostUsdc: number;
    senderWallet: string;
    recipientWallet: string;
    message?: string;
    payment: ArcPaymentProof;
  }): Promise<void>;
  claimGiftPack?(params: {
    giftId: string;
    claimerWallet: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }): Promise<{
    updatedPool: MachinePool;
    createdPulls: PullRecord[];
    giftOutboxJobId: string;
    overflowPoolSealJobId?: string | null;
  }>;
  cancelGiftPack?(params: { giftId: string; senderWallet: string }): Promise<{ orderId: string | null; sponsored: boolean } | void>;
  getWalletCollection?(wallet: string): Promise<PullRecord[]>;
  getWalletCollectionPaged?(params: {
    wallet: string;
    includeHistorical: boolean;
    status?: CollectionFilterStatus;
    set?: CollectionSetFilter;
    rarity?: "all" | RarityTier;
    sortBy?: CollectionSortBy;
    limit: number;
    offset: number;
  }): Promise<{
    wallet: string;
    totalOwned: number;
    totalItems: number;
    totalPortfolioFmvUsdc: number;
    totalBuybackValueUsdc: number;
    setCounts: CollectionSetCountsDTO;
    statusCounts: CollectionStatusCountsDTO;
    filteredTotal: number;
    items: PullRecord[];
  }>;
  listGlobalPullFeed?(params: {
    machineId?: MachineId;
    walrusNetwork?: "mainnet" | "testnet" | "all";
    limit: number;
    offset: number;
  }): Promise<{ items: PullRecord[]; total: number }>;
  getVaultOrderIdsForCards?(cardInstanceIds: string[]): Promise<string[]>;
  getSlabCustodyInfoForCards?(cardInstanceIds: string[]): Promise<
    Array<{
      cardInstanceId: string;
      mintStatus: MintStatus;
      erc721Contract: string | null;
      erc721TokenId: string | null;
      ownershipState: OwnershipState;
    }>
  >;
  freezeCardsForRefundedOrder?(params: { orderId: string; reason: string }): Promise<{ frozenCardInstanceIds: string[] }>;
  reserveRefundPayout?(params: {
    idempotencyKey: string;
    recipientWallet: string;
    amountUsdc: number;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  }): Promise<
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
      }
  >;
  enqueueRejectedOrderRefundJob?(params: {
    orderId: string;
    recipientWallet: string;
    amountUsdc: number;
    reason: string;
  }): Promise<string>;
  listStuckWithdrawPendingCards?(
    staleSeconds?: number,
    limit?: number,
  ): Promise<
    Array<{
      cardInstanceId: string;
      erc721Contract: string;
      erc721TokenId: string;
      currentOwnerWallet: string | null;
      txHash: string | null;
      nonce: number | null;
      recipientWallet: string | null;
    }>
  >;
  recoverStuckWithdrawConfirmed?(params: {
    cardInstanceId: string;
    recipientWallet: string;
    txHash?: string | null;
  }): Promise<void>;
  resetStuckWithdrawPendingToOwned?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce?: number | null;
    reason: string;
  }): Promise<void>;
  getPoolSnapshot?(machineId: MachineId): Promise<MachinePool | null>;
  enqueueGiftRefundJob?(params: { giftId: string; senderWallet: string; amountUsdc: number; orderId: string | null }): Promise<string>;
  markGiftRefunded?(giftId: string): Promise<void>;
  allocateTreasuryNonce?(params: {
    chainId: number;
    fromAddress: string;
    txPurpose: NoncePurpose;
    entityId: string;
    toAddress: string;
    valueAtomic?: string;
    onChainPendingNonce: number;
  }): Promise<number>;
  markTreasuryNonceResult?(params: {
    chainId: number;
    fromAddress: string;
    nonce: number;
    status: "CONFIRMED" | "FAILED" | "UNKNOWN";
    txHash?: string | null;
  }): Promise<void>;
  enqueueVaultSettlementJob?(params: { orderId: string; anchorRef: string }): Promise<string>;
  completeVaultSettlementJob?(orderId: string): Promise<void>;
  hasPendingVaultSettlement?(orderIds: string[]): Promise<string[]>;
  recordWalrusGiftAnchored?(params: {
    giftId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<PullRecord[]>;
  getGiftDetail?(giftId: string): Promise<GiftPackDTO | null>;
  listGifts?(params: { wallet?: string; limit?: number }): Promise<GiftPackDTO[]>;
  listGiftsPage?(params: {
    wallet?: string;
    status?: GiftStatus;
    limit: number;
    offset: number;
  }): Promise<{ gifts: GiftPackDTO[]; total: number }>;
  createTradeOffer?(params: {
    tradeId: string;
    proposerWallet: string;
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }): Promise<void>;
  acceptTradeOffer?(params: {
    tradeId: string;
    counterpartyWallet: string;
  }): Promise<{
    updatedPulls: PullRecord[];
    tradeOutboxJobId: string;
  }>;
  cancelTradeOffer?(params: { tradeId: string; actorWallet: string }): Promise<void>;
  recordWalrusTradeAnchored?(params: {
    tradeId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<void>;
  getTradeDetail?(tradeId: string): Promise<TradeOfferDTO | null>;
  listTrades?(params: {
    wallet?: string;
    status?: TradeStatus;
    limit?: number;
  }): Promise<TradeOfferDTO[]>;
  listTradesPage?(params: {
    wallet?: string;
    status?: TradeStatus;
    limit: number;
    offset: number;
  }): Promise<{ trades: TradeOfferDTO[]; total: number }>;
  getActivityFeed?(params: {
    category?: ActivityCategory;
    limit?: number;
  }): Promise<ActivityEventDTO[]>;
  getActivityFeedPage?(params: {
    category?: ActivityCategory;
    limit: number;
    offset: number;
  }): Promise<{ events: ActivityEventDTO[]; total: number }>;
  reserveSlabMint?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
    isMainnet?: boolean;
  }): Promise<
    | { alreadyMinted: true; contractAddress: string; tokenId: string; txHash: string }
    | {
        alreadyMinted: false;
        cardInstanceId: string;
        vaultId: string;
        gradingId: string;
        walrusSha256: string;
        tokenUri: string;
        nonce: number;
      }
  >;
  finalizeSlabMintConfirmed?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    contractAddress: string;
    tokenId: string;
    txHash: string;
    tokenUri: string;
  }): Promise<void>;
  finalizeSlabMintFailed?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
  }): Promise<void>;
  requestSlabWithdraw?(params: {
    cardInstanceId: string;
    ownerWallet: string;
    recipientWallet: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  }): Promise<{
    cardInstanceId: string;
    tokenId: string;
    contractAddress: string;
    recipientWallet: string;
    nonce: number;
  }>;
  finalizeSlabWithdrawConfirmed?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    recipientWallet: string;
    txHash: string;
    explorerUrl: string;
  }): Promise<PullRecord | null>;
  finalizeSlabWithdrawFailed?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
    recipientWallet?: string | null;
    tokenId?: string | null;
    contractAddress?: string | null;
  }): Promise<void>;
  reserveSlabBurn?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  }): Promise<
    | { skipBurn: true }
    | { skipBurn: false; cardInstanceId: string; tokenId: string; contractAddress: string; nonce: number }
  >;
  finalizeSlabBurnConfirmed?(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    txHash: string;
  }): Promise<void>;
  finalizeSlabBurnFailed?(params: {
    chainId: number;
    fromAddress: string;
    nonce: number;
    txBroadcasted: boolean;
    txHash?: string | null;
  }): Promise<void>;
  getTokenMetadataJson?(tokenIdOrCardId: string, contractAddress?: string): Promise<Record<string, unknown> | null>;
  hasCardVerifyXp?(cardInstanceId: string, wallet: string): Promise<boolean>;

  // Retention Foundation (Daily Free Pull + Public Showcase + Telemetry)
  getDailyStatus?(wallet: string, nowOverride?: Date): Promise<DailyStatusDTO>;
  claimDailyFreePack?(params: {
    wallet: string;
    stateSnapshot?: PersistedState;
    nowOverride?: Date;
    idempotencyKey?: string | null;
  }): Promise<DailyClaimResultDTO>;
  getMyShowcaseSettings?(wallet: string): Promise<ShowcaseSettingsDTO>;
  updateMyShowcaseSettings?(params: {
    wallet: string;
    isPublic: boolean;
    displayName?: string;
    bio?: string;
    featuredCardIds?: string[];
    stateSnapshot?: PersistedState;
  }): Promise<ShowcaseSettingsDTO>;
  getPublicShowcase?(params: {
    targetWallet: string;
    viewerWallet?: string | null;
    stateSnapshot?: PersistedState;
  }): Promise<PublicShowcaseDTO | null>;
  getRetentionMetrics?(stateSnapshot?: PersistedState): Promise<RetentionMetricsDTO>;

  // Phase 3B: 3-Slab Deck Duel (Postgres-backed repository delegates)
  getMyDuelDeck?(wallet: string): Promise<DuelDeckDTO | null>;
  saveDuelDeck?(params: { wallet: string; deckName?: string; cardInstanceIds: string[] }): Promise<DuelDeckDTO>;
  setDefenseConsent?(params: { wallet: string; enabled: boolean }): Promise<DuelDeckDTO>;
  listDuelOpponents?(params: {
    challengerWallet: string;
    seasonId?: string;
    nowOverride?: Date;
    offerSecretOverride?: string;
  }): Promise<DuelOpponentOfferDTO[]>;
  playDeckDuel?(params: PlayDeckDuelParams): Promise<PlayDeckDuelResultDTO>;
  getDuelDetail?(duelId: string): Promise<DuelRecordDTO | null>;
  listDuels?(params: { wallet?: string; limit?: number; includePractice?: boolean }): Promise<DuelRecordDTO[]>;
  listDuelsPage?(params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  }): Promise<{ duels: DuelRecordDTO[]; total: number; dailySummary?: DuelDailySummaryDTO }>;
  verifyDuelById?(duelId: string): Promise<ReplayVerificationResult | null>;
  getDuelStandings?(params?: { seasonId?: string; limit?: number }): Promise<DuelStandingDTO[]>;
  getDuelStandingsPage?(params: {
    seasonId?: string;
    limit: number;
    offset: number;
  }): Promise<{ standings: DuelStandingDTO[]; total: number }>;
  getDuelStandingForWallet?(params: { seasonId?: string; wallet: string }): Promise<DuelStandingDTO | null>;
}

export function extractMaskedDbHost(connectionString: string): string | null {
  try {
    const parsed = new URL(connectionString.trim());
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

export class JsonFileRepository implements IStateRepository {
  readonly kind = "json_file" as const;
  private readonly filePath: string;
  private readonly netCfg: NetworkRuntimeConfig;
  private readonly p0: JsonP0StoreHelper;
  private lastState: PersistedState | null = null;
  private catalogSnapshot: DynamicCatalogSnapshot | null = null;

  constructor(filePath: string, netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.filePath = filePath;
    this.netCfg = netCfg;
    this.p0 = new JsonP0StoreHelper(netCfg);
  }

  async init(): Promise<void> {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
  }

  async loadCatalogSnapshot(): Promise<DynamicCatalogSnapshot> {
    if (!this.catalogSnapshot) {
      this.catalogSnapshot = getDefaultCatalogSnapshot();
    }
    return this.catalogSnapshot;
  }

  async upsertCollectionCatalog(input: UpsertCollectionCatalogInput) {
    const snapshot = await this.loadCatalogSnapshot();
    const { collection, cards, machineInput } = validateCatalogUpsertInput(input);

    const colIdx = snapshot.collections.findIndex((c) => c.collectionId === collection.collectionId);
    if (colIdx >= 0) {
      snapshot.collections[colIdx] = collection;
    } else {
      snapshot.collections.push(collection);
    }
    snapshot.cardsByCollection[collection.collectionId] = cards;

    let machine: DynamicCatalogSnapshot["machines"][number] | null = null;
    if (machineInput) {
      const mid = String(machineInput.id).trim().toLowerCase();
      const existingIdx = snapshot.machines.findIndex((m) => m.id === mid);
      const maxOnchain = snapshot.machines.reduce((mx, m) => Math.max(mx, m.onchainMachineId ?? 0), -1);
      const onchainMachineId =
        machineInput.onchainMachineId !== undefined
          ? machineInput.onchainMachineId
          : existingIdx >= 0
            ? snapshot.machines[existingIdx].onchainMachineId
            : maxOnchain + 1;
      if (onchainMachineId < 0 || onchainMachineId > 255) {
        throw new Error(`Assigned onchainMachineId (${onchainMachineId}) exceeds uint8 max (255).`);
      }
      const conflict = snapshot.machines.find((m) => m.id !== mid && m.onchainMachineId === onchainMachineId);
      if (conflict) {
        throw new Error(`onchainMachineId ${onchainMachineId} is already assigned to machine "${conflict.id}".`);
      }
      const accentHex = String(machineInput.accentHex || "#10b981").trim();
      machine = {
        id: mid,
        onchainMachineId,
        collectionId: collection.collectionId,
        name: String(machineInput.name).trim(),
        subtitle: String(machineInput.subtitle).trim(),
        theme: String(machineInput.theme).trim(),
        category: String(machineInput.category || collection.category).trim().toLowerCase(),
        categoryLabel: String(machineInput.categoryLabel || collection.categoryLabel).trim(),
        status: (machineInput.status ?? collection.status) as CatalogStatus,
        sortOrder: Number.isFinite(machineInput.sortOrder)
          ? Math.floor(Number(machineInput.sortOrder))
          : collection.sortOrder,
        maxBatches: machineInput.maxBatches ?? null,
        packPriceUsdc: Number(machineInput.packPriceUsdc),
        buybackRate: Number(machineInput.buybackRate),
        totalSlots: Math.floor(Number(machineInput.totalSlots)),
        accentHex,
        foilGradient: String(
          machineInput.foilGradient || `linear-gradient(135deg, #0b2924 0%, ${accentHex} 48%, #064e3b 100%)`,
        ).trim(),
        packArtUrl: machineInput.packArtUrl ?? null,
        packVisual: machineInput.packVisual,
        rarities: computeRaritySpecsFromCards(cards),
        cards,
      };
      if (existingIdx >= 0) {
        snapshot.machines[existingIdx] = machine;
      } else {
        snapshot.machines.push(machine);
      }
    }

    return { collection, machine, cards };
  }

  async updateMachineStatus(machineId: string, status: CatalogStatus) {
    const snapshot = await this.loadCatalogSnapshot();
    const cleanId = machineId.trim().toLowerCase();
    const machine = snapshot.machines.find((m) => m.id === cleanId) || null;
    if (!machine) return null;
    machine.status = status;
    return machine;
  }

  async loadState(_machineIds?: MachineId[]): Promise<PersistedState | null> {
    if (!existsSync(this.filePath)) return null;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as PersistedState;
      if (parsed && parsed.pools && Object.keys(parsed.pools).length > 0) {
        this.lastState = parsed;
        this.p0.hydrateRetentionSnapshot(parsed);
        return parsed;
      }
      return null;
    } catch (err) {
      console.warn("[JsonFileRepository] Corrupt state file, ignoring:", err);
      return null;
    }
  }

  private writeSnapshot(state?: PersistedState) {
    if (!state) return;
    this.lastState = state;
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.filePath}.tmp`;
    const fullSnapshot: PersistedState = {
      ...state,
      ...this.p0.exportRetentionSnapshot(),
    };
    writeFileSync(tmp, JSON.stringify(fullSnapshot, null, 2), "utf8");
    renameSync(tmp, this.filePath);
  }

  async saveFullState(state: PersistedState): Promise<void> {
    this.writeSnapshot(state);
  }

  async savePool(
    _pool: MachinePool,
    stateSnapshot?: PersistedState,
    poolSealOutbox?: PoolSealOutboxInput,
  ): Promise<void> {
    this.writeSnapshot(stateSnapshot);
    if (poolSealOutbox) {
      this.p0.enqueueJob({
        jobId: poolSealOutbox.jobId,
        jobType: "ANCHOR_WALRUS_POOL_SEAL",
        idempotencyKey: poolSealOutbox.idempotencyKey,
        status: "PENDING",
        payload: {
          machineId: poolSealOutbox.machineId,
          poolId: poolSealOutbox.poolId,
          collection: poolSealOutbox.collection,
          entryName: poolSealOutbox.entryName,
          receiptContentSha256: poolSealOutbox.receiptContentSha256,
          sealPayload: poolSealOutbox.sealPayload,
        },
        attempts: 0,
        maxAttempts: 12,
        lastError: null,
      });
    }
  }

  async saveRipResult(params: {
    pool: MachinePool;
    pulls: PullRecord[];
    txHash: string;
    consumedFor: string;
    stateSnapshot?: PersistedState;
    revealOutbox?: RevealOutboxInput;
    vaultSettlementOutbox?: VaultSettlementOutboxInput;
  }): Promise<void> {
    this.writeSnapshot(params.stateSnapshot);
    this.p0.recordPullsRevealed(params.pulls, "PACK_PULL", params.pulls.length > 1);
    if (params.vaultSettlementOutbox?.orderId) {
      const oid = params.vaultSettlementOutbox.orderId;
      this.p0.enqueueJob({
        jobId: `job_vsettle_${oid.slice(0, 20)}`.slice(0, 120),
        jobType: "SETTLE_VAULT_ORDER",
        idempotencyKey: `settle_vault_order:${oid.toLowerCase()}`,
        status: "PENDING",
        payload: {
          orderId: oid,
          anchorRef: params.vaultSettlementOutbox.anchorRef,
        },
        attempts: 0,
        maxAttempts: 12,
        lastError: null,
      });
    }
    if (params.revealOutbox) {
      this.p0.enqueueJob({
        jobId: params.revealOutbox.jobId,
        jobType: "ANCHOR_WALRUS_REVEAL",
        idempotencyKey: params.revealOutbox.idempotencyKey,
        status: "PENDING",
        payload: {
          cardInstanceIds: params.pulls.map((p) => p.pullId),
          collection: params.revealOutbox.collection,
          entryName: params.revealOutbox.entryName,
          receiptContentSha256: params.revealOutbox.receiptContentSha256,
          receiptPayload: params.revealOutbox.receiptPayload,
        },
        attempts: 0,
        maxAttempts: 12,
        lastError: null,
      });
    }
  }

  async updatePulls(_pulls: PullRecord[], stateSnapshot?: PersistedState): Promise<void> {
    this.writeSnapshot(stateSnapshot);
  }

  async saveVaultContribution(params: {
    vault: GrailVaultState;
    txHash: string;
    consumedFor: string;
    prizePull?: PullRecord;
    stateSnapshot?: PersistedState;
  }): Promise<void> {
    this.writeSnapshot(params.stateSnapshot);
    if (params.prizePull) {
      this.p0.recordPullsRevealed([params.prizePull], "VAULT_GRAIL", false);
    }
  }

  async rotateVault(params: {
    archivedVault: GrailVaultState;
    nextActiveVault: GrailVaultState;
    stateSnapshot?: PersistedState;
  }): Promise<void> {
    this.writeSnapshot(params.stateSnapshot);
  }

  async getHealth(): Promise<StorageHealth> {
    return {
      backend: "json_file",
      connected: true,
      target: basename(this.filePath),
      branch: null,
    };
  }

  async reserveBuybackBatch(params: {
    pullIds: string[];
    playerWallet: string;
    idempotencyKey: string;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
    stateSnapshot?: PersistedState;
  }): Promise<ReservedBuybackBatch> {
    if (params.stateSnapshot) this.lastState = params.stateSnapshot;
    return this.p0.reserveBuybackBatch(this.lastState, params);
  }

  async recordPayoutSigned(params: {
    payoutId: string;
    txHash: string;
    txFingerprint: string;
    rawSignedTx: string;
    explorerUrl: string;
  }): Promise<void> {
    this.p0.recordPayoutSigned(params);
  }

  async markPayoutBroadcast(payoutId: string, txHash?: string): Promise<void> {
    this.p0.markPayoutBroadcast(payoutId, txHash);
  }

  async markPayoutUnknown(payoutId: string, reason: string): Promise<void> {
    this.p0.markPayoutUnknown(payoutId, reason);
  }

  async finalizePayoutConfirmed(params: {
    payoutId: string;
    txHash: string;
    blockNumber: number;
    explorerUrl: string;
    boughtBackAt: string;
    stateSnapshot?: PersistedState;
    buildBuybackPayload: (ctx: {
      payoutId: string;
      recipientWallet: string;
      totalAmountUsdc: number;
      txHash: string;
      blockNumber: number;
      boughtBackAt: string;
      pulls: PullRecord[];
    }) => StagedBuybackAnchorPayload;
  }): Promise<{ updatedPulls: PullRecord[]; stagedAnchor: StagedBuybackAnchorPayload }> {
    const res = this.p0.finalizePayoutConfirmed(params.stateSnapshot || this.lastState, params);
    this.writeSnapshot(params.stateSnapshot || this.lastState || undefined);
    return res;
  }

  async finalizePayoutFailed(params: { payoutId: string; reason: string }) {
    return this.p0.finalizePayoutFailed(params);
  }

  async getPayoutById(payoutId: string) {
    return this.p0.getPayoutById(payoutId);
  }

  async reserveRefundPayout(params: {
    idempotencyKey: string;
    recipientWallet: string;
    amountUsdc: number;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  }) {
    return this.p0.reserveRefundPayout(params);
  }

  async freezeCardsForRefundedOrder(params: { orderId: string; reason: string }) {
    const res = this.p0.freezeCardsForRefundedOrder(this.lastState, params);
    if (res.frozenCardInstanceIds.length > 0) {
      this.writeSnapshot(this.lastState || undefined);
    }
    return res;
  }

  async getVaultOrderIdsForCards(cardInstanceIds: string[]): Promise<string[]> {
    const state = this.lastState;
    if (!state || cardInstanceIds.length === 0) return [];
    const targetSet = new Set(cardInstanceIds);
    const out = new Set<string>();
    const allVaults = [state.activeVault, ...(state.archivedVaults || [])].filter(Boolean);
    for (const p of state.pulls) {
      if (!targetSet.has(p.pullId)) continue;
      if (p.arcPayment?.orderId) out.add(p.arcPayment.orderId.toLowerCase());
      for (const oid of p.vaultOrderIds || []) {
        if (oid) out.add(oid.toLowerCase());
      }
      if (p.poolId.startsWith("vault_")) {
        const v = allVaults.find((x) => x.vaultId === p.poolId);
        for (const c of v?.contributions || []) {
          if (c.arcPayment?.orderId) out.add(c.arcPayment.orderId.toLowerCase());
        }
      }
    }
    return Array.from(out);
  }

  async enqueueRejectedOrderRefundJob(params: {
    orderId: string;
    recipientWallet: string;
    amountUsdc: number;
    reason: string;
  }): Promise<string> {
    const jobId = `job_rejref_${params.orderId.slice(0, 20)}`.slice(0, 120);
    this.p0.enqueueJob({
      jobId,
      jobType: "REFUND_REJECTED_ORDER",
      idempotencyKey: `refund_rejected_order:${params.orderId.toLowerCase()}`,
      status: "PENDING",
      payload: params,
      attempts: 0,
      maxAttempts: 12,
      lastError: null,
    });
    return jobId;
  }

  async claimNextOutboxJob(workerId: string, specificJobId?: string, jobTypes?: OutboxJobType[]) {
    return this.p0.claimNextJob(workerId, specificJobId, jobTypes);
  }

  async completeOutboxJob(jobId: string) {
    this.p0.completeJob(jobId);
  }

  async retryOrFailOutboxJob(jobId: string, errorMsg: string) {
    this.p0.retryOrFailJob(jobId, errorMsg);
  }

  async recordWalrusProofAnchored(params: {
    cardInstanceIds: string[];
    proofKind: "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
    stateSnapshot?: PersistedState;
  }) {
    const updated = this.p0.recordWalrusAnchored(params.stateSnapshot || this.lastState, params);
    this.writeSnapshot(params.stateSnapshot || this.lastState || undefined);
    return updated;
  }

  async recordWalrusPoolSealed(params: {
    machineId: string;
    poolId: string;
    receiptContentSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<{ updatedPool: MachinePool | null }> {
    const state = this.lastState;
    if (!state) return { updatedPool: null };
    const pool = state.pools[params.machineId as MachineId];
    if (!pool || pool.poolId !== params.poolId) {
      return { updatedPool: null };
    }
    const mergedSeal: WalrusSealAnchor = {
      ...params.anchor,
      sealedAt: pool.walrusSeal?.sealedAt || params.anchor.sealedAt,
    };
    pool.walrusSeal = mergedSeal;
    for (const pull of state.pulls) {
      if (pull.poolId === params.poolId && (!pull.walrusPoolSeal || pull.walrusPoolSeal.mode !== "live_walrus_morse")) {
        pull.walrusPoolSeal = {
          ...mergedSeal,
          sealedAt: pull.walrusPoolSeal?.sealedAt || mergedSeal.sealedAt,
        };
      }
    }
    this.writeSnapshot(state);
    return { updatedPool: pool };
  }

  async getPullsByArcTxHash(txHash: string): Promise<PullRecord[]> {
    const key = txHash.trim().toLowerCase();
    return (this.lastState?.pulls || []).filter(
      (p) => p.arcPayment?.txHash?.toLowerCase() === key,
    );
  }

  async getOutboxDiagnostics(): Promise<OutboxDiagnosticsDTO> {
    return this.p0.getOutboxDiagnostics(this.lastState, this.netCfg.isMainnet);
  }

  async requeueDeadLetterJobs(params: {
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
  }): Promise<{ requeuedJobIds: string[] }> {
    return this.p0.requeueDeadLetterJobs(params);
  }

  async releaseStaleProcessingJobs(): Promise<{ releasedJobIds: string[] }> {
    return this.p0.releaseStaleProcessingJobs();
  }

  async listUnsettledVaultOrders(limit = 50): Promise<Array<{ orderId: string; anchorRef: string }>> {
    const seen = new Set<string>();
    const out: Array<{ orderId: string; anchorRef: string }> = [];
    for (const pull of this.lastState?.pulls || []) {
      const oid = pull.arcPayment?.orderId;
      if (!oid || pull.isDemoSponsored) continue;
      const lower = oid.toLowerCase();
      if (seen.has(lower)) continue;
      if (this.p0.hasCompletedJob(`settle_vault_order:${lower}`)) continue;
      if (this.p0.hasActiveJob(`settle_vault_order:${lower}`)) continue;
      seen.add(lower);
      out.push({
        orderId: oid,
        anchorRef: pull.walrusPullProof?.contentSha256 || `backfill:${oid}`,
      });
      if (out.length >= limit) break;
    }
    return out;
  }

  async completeVaultSettlementJob(orderId: string): Promise<void> {
    const key = `settle_vault_order:${orderId.toLowerCase()}`;
    const jobId = `job_vsettle_${orderId.slice(0, 20)}`.slice(0, 120);
    this.p0.completeJob(jobId);
    // Ensure a matching record won't show up again if jobId differed
    if (!this.p0.hasCompletedJob(key)) {
      this.p0.enqueueJob({
        jobId,
        jobType: "SETTLE_VAULT_ORDER",
        idempotencyKey: key,
        status: "COMPLETED",
        payload: { orderId, anchorRef: "completed" },
        attempts: 1,
        maxAttempts: 12,
        lastError: null,
      });
    }
  }

  async listLocalStagedPools(limit = 25): Promise<MachinePool[]> {
    if (!this.lastState) return [];
    const out: MachinePool[] = [];
    for (const pool of Object.values(this.lastState.pools)) {
      if (!pool) continue;
      if (pool.walrusSeal?.mode === "live_walrus_morse") continue;
      if (this.p0.hasActiveJob(`walrus_pool_seal:${pool.poolId}`)) continue;
      if (this.p0.hasCompletedJob(`walrus_pool_seal:${pool.poolId}`)) continue;
      out.push(pool);
      if (out.length >= limit) break;
    }
    return out;
  }

  async listOrphanPendingPayouts(_staleSeconds = 60, limit = 50): Promise<string[]> {
    return this.p0.listPendingPayoutIds().slice(0, limit);
  }

  async enqueueOrRequeueBackfillJob(params: {
    jobId: string;
    jobType: OutboxJobType;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<boolean> {
    return this.p0.enqueueOrRequeueBackfillJob(params);
  }

  async recordVerificationResult(params: {
    cardInstanceId: string;
    verified: boolean;
    actualWalrusSha256: string | null;
    viewerWallet?: string;
    stateSnapshot?: PersistedState;
  }) {
    return this.p0.recordVerificationResult(params.stateSnapshot || this.lastState, params);
  }

  async getBinderData(
    wallet: string,
    stateSnapshot?: PersistedState,
    opts?: { includeHistorical?: boolean },
  ) {
    return this.p0.getBinderData(stateSnapshot || this.lastState, wallet, opts);
  }

  async getCardDetail(cardInstanceId: string, stateSnapshot?: PersistedState) {
    return this.p0.getCardDetail(stateSnapshot || this.lastState, cardInstanceId);
  }

  async getProgressionData(wallet: string, stateSnapshot?: PersistedState) {
    return this.p0.getProgressionData(stateSnapshot || this.lastState, wallet);
  }

  async claimMission(params: { wallet: string; missionId: string; stateSnapshot?: PersistedState }) {
    return this.p0.claimMission(params.stateSnapshot || this.lastState, params.wallet, params.missionId);
  }

  async equipCosmetic(params: { wallet: string; cosmeticId: string; stateSnapshot?: PersistedState }) {
    return this.p0.equipCosmetic(params.stateSnapshot || this.lastState, params.wallet, params.cosmeticId);
  }

  setClockForTests(nowFn: () => Date) {
    this.p0.setClock(nowFn);
  }

  async getDailyStatus(wallet: string, nowOverride?: Date): Promise<DailyStatusDTO> {
    return this.p0.getDailyStatus(wallet, nowOverride);
  }

  async claimDailyFreePack(params: {
    wallet: string;
    stateSnapshot?: PersistedState;
    nowOverride?: Date;
    idempotencyKey?: string | null;
  }): Promise<DailyClaimResultDTO> {
    const snap = params.stateSnapshot || this.lastState;
    const res = this.p0.claimDailyFreePack(snap, params.wallet, params.nowOverride, params.idempotencyKey);
    this.writeSnapshot(snap || undefined);
    return res;
  }

  async getMyShowcaseSettings(wallet: string): Promise<ShowcaseSettingsDTO> {
    return this.p0.getMyShowcaseSettings(wallet);
  }

  async updateMyShowcaseSettings(params: {
    wallet: string;
    isPublic: boolean;
    displayName?: string;
    bio?: string;
    featuredCardIds?: string[];
    stateSnapshot?: PersistedState;
  }): Promise<ShowcaseSettingsDTO> {
    const snap = params.stateSnapshot || this.lastState;
    const res = this.p0.updateMyShowcaseSettings(snap, params);
    this.writeSnapshot(snap || undefined);
    return res;
  }

  async getPublicShowcase(params: {
    targetWallet: string;
    viewerWallet?: string | null;
    stateSnapshot?: PersistedState;
  }): Promise<PublicShowcaseDTO | null> {
    return this.p0.getPublicShowcase(params.stateSnapshot || this.lastState, params);
  }

  async getLeaderboard(params: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
    page?: number;
    pageSize?: number;
    offset?: number;
    viewerWallet?: string;
  }): Promise<LeaderboardResponseDTO> {
    return this.p0.getLeaderboard(this.lastState, params);
  }

  async getActivityFeed(params: {
    category?: ActivityCategory;
    limit?: number;
  }): Promise<ActivityEventDTO[]> {
    return this.p0.getActivityFeed(this.lastState, params);
  }

  async getActivityFeedPage(params: {
    category?: ActivityCategory;
    limit: number;
    offset: number;
  }): Promise<{ events: ActivityEventDTO[]; total: number }> {
    return this.p0.getActivityFeedPage(this.lastState, params);
  }

  async getRetentionMetrics(stateSnapshot?: PersistedState): Promise<RetentionMetricsDTO> {
    return this.p0.getRetentionMetrics(stateSnapshot || this.lastState);
  }

  async getMyDuelDeck(wallet: string): Promise<DuelDeckDTO | null> {
    return this.p0.getMyDuelDeck(this.lastState, wallet);
  }

  async saveDuelDeck(params: {
    wallet: string;
    deckName?: string;
    cardInstanceIds: string[];
  }): Promise<DuelDeckDTO> {
    return this.p0.saveDuelDeck(this.lastState, params);
  }

  async setDefenseConsent(params: { wallet: string; enabled: boolean }): Promise<DuelDeckDTO> {
    return this.p0.setDefenseConsent(this.lastState, params);
  }

  async listDuelOpponents(params: {
    challengerWallet: string;
    seasonId?: string;
    nowOverride?: Date;
    offerSecretOverride?: string;
  }): Promise<DuelOpponentOfferDTO[]> {
    return this.p0.listDuelOpponents(this.lastState, {
      ...params,
      networkId: this.netCfg.id,
    });
  }

  async playDeckDuel(params: PlayDeckDuelParams): Promise<PlayDeckDuelResultDTO> {
    return this.p0.playDeckDuel(this.lastState, {
      ...params,
      networkId: this.netCfg.id,
    });
  }

  async getDuelDetail(duelId: string): Promise<DuelRecordDTO | null> {
    return this.p0.getDuelDetail(duelId);
  }

  async listDuels(params: {
    wallet?: string;
    limit?: number;
    includePractice?: boolean;
  }): Promise<DuelRecordDTO[]> {
    return this.p0.listDuels(params);
  }

  async listDuelsPage(params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  }): Promise<{ duels: DuelRecordDTO[]; total: number; dailySummary?: DuelDailySummaryDTO }> {
    return this.p0.listDuelsPage(params);
  }

  async verifyDuelById(duelId: string): Promise<ReplayVerificationResult | null> {
    return this.p0.verifyDuelById(duelId);
  }

  async getDuelStandings(params?: { seasonId?: string; limit?: number }): Promise<DuelStandingDTO[]> {
    return this.p0.getDuelStandings(params);
  }

  async getDuelStandingsPage(params: {
    seasonId?: string;
    limit: number;
    offset: number;
  }): Promise<{ standings: DuelStandingDTO[]; total: number }> {
    return this.p0.getDuelStandingsPage(params);
  }

  async getDuelStandingForWallet(params: { seasonId?: string; wallet: string }): Promise<DuelStandingDTO | null> {
    return this.p0.getDuelStandingForWallet(params);
  }

  async close(): Promise<void> {
    // No persistent connection to close
  }
}

export interface NormalizedPgConnectionConfig {
  connectionString: string;
  ssl?: { rejectUnauthorized: boolean };
}

/**
 * Normalizes Postgres SSL query params to avoid pg-connection-string deprecation warnings
 * while preserving verified TLS on managed hosts (Neon/Supabase) and compat for custom hosts.
 */
export function normalizePgConnectionConfig(connectionString: string): NormalizedPgConnectionConfig {
  const cleanUrl = connectionString.trim();
  const isManagedCloud = /neon\.tech|supabase\./i.test(cleanUrl);
  try {
    const parsed = new URL(cleanUrl);
    const sslMode = (parsed.searchParams.get("sslmode") || "").trim().toLowerCase();
    const hasLibpqCompat = (parsed.searchParams.get("uselibpqcompat") || "").trim().toLowerCase() === "true";

    if (!hasLibpqCompat && (sslMode === "prefer" || sslMode === "require" || sslMode === "verify-ca")) {
      if (isManagedCloud) {
        parsed.searchParams.set("sslmode", "verify-full");
        return { connectionString: parsed.toString() };
      }
      parsed.searchParams.set("uselibpqcompat", "true");
      return { connectionString: parsed.toString(), ssl: { rejectUnauthorized: false } };
    }

    if (isManagedCloud && !sslMode) {
      parsed.searchParams.set("sslmode", "verify-full");
      return { connectionString: parsed.toString() };
    }

    if (hasLibpqCompat && sslMode === "require" && !isManagedCloud) {
      return { connectionString: parsed.toString(), ssl: { rejectUnauthorized: false } };
    }

    return { connectionString: parsed.toString() };
  } catch {
    const needsSsl = isManagedCloud || cleanUrl.includes("sslmode=require");
    return needsSsl
      ? { connectionString: cleanUrl, ssl: { rejectUnauthorized: false } }
      : { connectionString: cleanUrl };
  }
}

export class PostgresRepository implements IStateRepository {
  readonly kind = "postgres" as const;
  private readonly pool: Pool;
  private readonly hostLabel: string;
  private readonly netCfg: NetworkRuntimeConfig;
  private initialized = false;

  constructor(connectionString: string, netCfg: NetworkRuntimeConfig = getNetworkConfig()) {
    this.netCfg = netCfg;
    const cleanUrl = connectionString.trim();
    const pgConn = normalizePgConnectionConfig(cleanUrl);
    const rawQueryTimeout = Number(process.env.PG_QUERY_TIMEOUT_MS || "");
    const queryTimeoutMs =
      Number.isFinite(rawQueryTimeout) && rawQueryTimeout >= 5_000
        ? Math.floor(rawQueryTimeout)
        : 60_000;

    this.hostLabel = extractMaskedDbHost(cleanUrl) || "postgres";
    this.pool = new Pool({
      connectionString: pgConn.connectionString,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 25_000,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      query_timeout: queryTimeoutMs,
      ...(pgConn.ssl !== undefined ? { ssl: pgConn.ssl } : {}),
    });

    this.pool.on("error", (err) => {
      console.warn("[PostgresRepository] Pool background client error:", err.message);
    });

    // Attach error handler to every created/checked-out client so Neon TLS ECONNRESET cannot crash Node
    this.pool.on("connect", (client) => {
      client.on("error", (err) => {
        console.warn("[PostgresRepository] Checked-out client socket error:", err.message);
      });
    });
  }

  private async withTransientRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        return await fn();
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        const transient = /timeout|ECONNRESET|ETIMEDOUT|EPIPE|Connection terminated|57P01/i.test(msg);
        if (!transient || attempt >= maxAttempts) {
          throw err;
        }
        console.warn(`[PostgresRepository] ${label} attempt ${attempt}/${maxAttempts} transient error (${msg}), retrying...`);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    throw lastErr;
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    await this.withTransientRetry("warmup", () => this.pool.query("SELECT 1"));
    await ensureSchemaAndSeedFast(this.pool);
    this.initialized = true;
  }

  private withTxBound = <T>(fn: (client: PoolClient) => Promise<T>): Promise<T> => this.withTx(fn);

  private async withTx<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    let clientBroken = false;
    const onErr = (err: Error) => {
      clientBroken = true;
      console.warn("[PostgresRepository] Transaction client error:", err.message);
    };
    client.on("error", onErr);
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.removeListener("error", onErr);
      client.release(clientBroken);
    }
  }

  private async upsertPool(client: PoolClient, pool: MachinePool): Promise<void> {
    await client.query(
      `
      INSERT INTO sealpack_pools (
        machine_id, pool_id, batch_number, merkle_root, walrus_seal, slots, created_at, updated_at
      )
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::timestamptz, NOW())
      ON CONFLICT (machine_id) DO UPDATE SET
        pool_id = EXCLUDED.pool_id,
        batch_number = EXCLUDED.batch_number,
        merkle_root = EXCLUDED.merkle_root,
        walrus_seal = EXCLUDED.walrus_seal,
        slots = EXCLUDED.slots,
        created_at = EXCLUDED.created_at,
        updated_at = NOW()
      `,
      [
        pool.machineId,
        pool.poolId,
        pool.batchNumber,
        pool.merkleRoot,
        pool.walrusSeal ? JSON.stringify(pool.walrusSeal) : null,
        JSON.stringify(pool.slots),
        pool.createdAt,
      ],
    );
  }

  private async upsertPull(client: PoolClient, pull: PullRecord): Promise<void> {
    await client.query(
      `
      INSERT INTO sealpack_pulls (
        pull_id, machine_id, pool_id, batch_number, slot_index,
        card_id, card_rarity, card_fmv_usdc,
        owner_wallet, payer_wallet, status, buyback_value_usdc,
        arc_tx_hash, record, created_at, bought_back_at
      )
      VALUES (
        $1, $2, $3, $4, $5,
        $6, $7, $8,
        $9, $10, $11, $12,
        $13, $14::jsonb, $15::timestamptz, $16::timestamptz
      )
      ON CONFLICT (pull_id) DO UPDATE SET
        owner_wallet = EXCLUDED.owner_wallet,
        status = EXCLUDED.status,
        buyback_value_usdc = EXCLUDED.buyback_value_usdc,
        record = EXCLUDED.record,
        bought_back_at = EXCLUDED.bought_back_at
      `,
      [
        pull.pullId,
        pull.machineId,
        pull.poolId,
        pull.batchNumber,
        pull.slotIndex,
        pull.card.id,
        pull.card.rarity,
        pull.card.fmvUsdc,
        pull.ownerWallet.toLowerCase(),
        pull.payerWallet.toLowerCase(),
        pull.status,
        pull.buybackValueUsdc,
        pull.arcPayment.txHash.toLowerCase(),
        JSON.stringify(pull),
        pull.createdAt,
        pull.boughtBackAt || null,
      ],
    );
  }

  private async insertUsedTxHash(client: PoolClient, txHash: string, consumedFor: string, throwOnReplay: boolean): Promise<void> {
    const cleanTx = txHash.trim().toLowerCase();
    try {
      await client.query(
        `INSERT INTO sealpack_used_tx_hashes (tx_hash, consumed_for) VALUES ($1, $2)` +
          (throwOnReplay ? "" : " ON CONFLICT (tx_hash) DO UPDATE SET consumed_for = EXCLUDED.consumed_for"),
        [cleanTx, consumedFor],
      );
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (throwOnReplay && code === "23505") {
        throw new Error(`Replay rejected: Arc transaction ${cleanTx} already consumed.`);
      }
      throw err;
    }
  }

  private async upsertVault(client: PoolClient, vault: GrailVaultState, isActive: boolean): Promise<void> {
    if (isActive) {
      await client.query(
        `UPDATE sealpack_vaults SET is_active = FALSE WHERE is_active = TRUE AND vault_id <> $1`,
        [vault.vaultId],
      );
    }
    await client.query(
      `
      INSERT INTO sealpack_vaults (
        vault_id, is_active, status, target_usdc, funded_usdc, crate_number, record, created_at, revealed_at
      )
      VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::timestamptz, $9::timestamptz)
      ON CONFLICT (vault_id) DO UPDATE SET
        is_active = EXCLUDED.is_active,
        status = EXCLUDED.status,
        target_usdc = EXCLUDED.target_usdc,
        funded_usdc = EXCLUDED.funded_usdc,
        crate_number = EXCLUDED.crate_number,
        record = EXCLUDED.record,
        revealed_at = EXCLUDED.revealed_at
      `,
      [
        vault.vaultId,
        isActive,
        vault.status,
        vault.targetUsdc,
        vault.fundedUsdc,
        vault.crateNumber || 1,
        JSON.stringify(vault),
        vault.createdAt,
        vault.revealedAt || null,
      ],
    );
  }

  async loadCatalogSnapshot(): Promise<DynamicCatalogSnapshot> {
    await this.init();
    return this.withTransientRetry("loadCatalogSnapshot", () => loadCatalogSnapshotSql(this.pool));
  }

  async upsertCollectionCatalog(input: UpsertCollectionCatalogInput) {
    await this.init();
    return this.withTx((client) => upsertCollectionCatalogTx(client, input));
  }

  async updateMachineStatus(machineId: string, status: CatalogStatus) {
    await this.init();
    const updated = await this.withTx((client) => updateMachineStatusTx(client, machineId, status));
    if (!updated) return null;
    const snap = await this.loadCatalogSnapshot();
    return snap.machines.find((m) => m.id === machineId.trim().toLowerCase()) ?? null;
  }

  async loadState(machineIds?: MachineId[]): Promise<PersistedState | null> {
    await this.init();
    const targetMachines =
      machineIds && machineIds.length > 0
        ? Array.from(new Set(machineIds))
        : ["spark", "nova", "sovereign"];

    type PoolRow = {
      machine_id: MachineId;
      pool_id: string;
      batch_number: number;
      merkle_root: string;
      walrus_seal: MachinePool["walrusSeal"];
      slots: MachinePool["slots"];
      created_at: Date | string;
    };
    const poolSql = `SELECT machine_id, pool_id, batch_number, merkle_root, walrus_seal, slots, created_at FROM sealpack_pools WHERE machine_id = $1`;

    const allResults = await this.withTransientRetry("loadState", () =>
      Promise.all([
        ...targetMachines.map((mid) => this.pool.query<PoolRow>(poolSql, [mid])),
        // Fetch only scalar slot fields for pulls belonging to active pools (~8 KB vs >1 MB JSONB)
        this.pool.query<{
          pull_id: string;
          machine_id: MachineId;
          pool_id: string;
          slot_index: number;
          created_at: Date | string;
        }>(`
          SELECT sp.pull_id, sp.machine_id, sp.pool_id, sp.slot_index, sp.created_at
          FROM sealpack_pulls sp
          INNER JOIN sealpack_pools pl
            ON pl.machine_id = sp.machine_id AND pl.pool_id = sp.pool_id
        `),
        this.pool.query<{ tx_hash: string; consumed_for: string }>(
          `SELECT tx_hash, consumed_for FROM sealpack_used_tx_hashes ORDER BY created_at DESC LIMIT 500`,
        ),
        this.pool.query<{ is_active: boolean; crate_number: number; record: GrailVaultState }>(
          `SELECT is_active, COALESCE(crate_number, 1) AS crate_number, record FROM sealpack_vaults WHERE is_active = TRUE ORDER BY created_at DESC LIMIT 1`,
        ),
      ]),
    );

    const poolResults = allResults.slice(0, targetMachines.length) as Array<{ rows: PoolRow[] }>;
    const activePullSlotsRes = allResults[targetMachines.length] as {
      rows: Array<{ pull_id: string; machine_id: MachineId; pool_id: string; slot_index: number; created_at: Date | string }>;
    };
    const txRes = allResults[targetMachines.length + 1] as {
      rows: Array<{ tx_hash: string; consumed_for: string }>;
    };
    const activeVaultRes = allResults[targetMachines.length + 2] as {
      rows: Array<{ is_active: boolean; crate_number: number; record: GrailVaultState }>;
    };

    const pools: Record<MachineId, MachinePool> = {};
    const batchCounters: Record<MachineId, number> = {};

    for (const res of poolResults) {
      for (const row of res.rows) {
        pools[row.machine_id] = {
          poolId: row.pool_id,
          machineId: row.machine_id,
          batchNumber: row.batch_number,
          merkleRoot: row.merkle_root,
          walrusSeal: row.walrus_seal || undefined,
          slots: row.slots,
          createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
        };
        batchCounters[row.machine_id] = row.batch_number;
      }
    }

    if (!machineIds && (!pools.spark || !pools.nova || !pools.sovereign)) {
      return null;
    }
    if (Object.keys(pools).length === 0) {
      return null;
    }

    const activeVaultRow = activeVaultRes.rows[0];
    if (!activeVaultRow) {
      return null;
    }
    const activeVault: GrailVaultState = {
      ...activeVaultRow.record,
      crateNumber: activeVaultRow.record.crateNumber || activeVaultRow.crate_number || 1,
    };

    const usedTxHashes: Record<string, string> = {};
    for (const row of txRes.rows) {
      usedTxHashes[row.tx_hash] = row.consumed_for;
    }

    // Defensively reconcile any already-committed pull slots against the active pool snapshot
    for (const row of activePullSlotsRes.rows) {
      const pool = pools[row.machine_id];
      if (pool && pool.poolId === row.pool_id) {
        const slot = pool.slots[row.slot_index];
        if (slot && !slot.opened) {
          slot.opened = true;
          slot.openedAt =
            row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
          slot.pullId = row.pull_id;
        }
      }
    }

    return {
      version: 1,
      pools,
      batchCounters,
      usedTxHashes,
      pulls: [],
      activeVault,
      archivedVaults: [],
    };
  }

  async saveFullState(state: PersistedState): Promise<void> {
    await this.importFullState(state);
  }

  async importFullState(state: PersistedState): Promise<TableCounts> {
    await this.init();
    await this.withTx(async (client) => {
      for (const pool of Object.values(state.pools || {})) {
        if (pool) {
          await this.upsertPool(client, pool);
        }
      }

      for (const [txHash, consumedFor] of Object.entries(state.usedTxHashes || {})) {
        await this.insertUsedTxHash(client, txHash, consumedFor, false);
      }

      for (const pull of state.pulls || []) {
        await this.upsertPull(client, pull);
      }

      for (const archived of state.archivedVaults || []) {
        await this.upsertVault(client, archived, false);
      }

      if (state.activeVault) {
        await this.upsertVault(client, state.activeVault, true);
      }
    });

    return this.getCounts();
  }

  async getCounts(): Promise<TableCounts> {
    await this.init();
    const res = await this.pool.query<{
      pools: number;
      pulls: number;
      used_tx_hashes: number;
      vaults: number;
    }>(`
      SELECT
        (SELECT COUNT(*)::int FROM sealpack_pools) AS pools,
        (SELECT COUNT(*)::int FROM sealpack_pulls) AS pulls,
        (SELECT COUNT(*)::int FROM sealpack_used_tx_hashes) AS used_tx_hashes,
        (SELECT COUNT(*)::int FROM sealpack_vaults) AS vaults
    `);
    const row = res.rows[0];
    return {
      pools: row?.pools ?? 0,
      pulls: row?.pulls ?? 0,
      usedTxHashes: row?.used_tx_hashes ?? 0,
      vaults: row?.vaults ?? 0,
    };
  }

  async savePool(
    pool: MachinePool,
    _stateSnapshot?: PersistedState,
    poolSealOutbox?: PoolSealOutboxInput,
  ): Promise<void> {
    await this.init();
    await this.withTx(async (client) => {
      await this.upsertPool(client, pool);
      if (poolSealOutbox) {
        await client.query(
          `
          INSERT INTO sealpack_outbox_jobs (
            job_id, job_type, idempotency_key, status, payload, next_attempt_at
          )
          VALUES ($1, 'ANCHOR_WALRUS_POOL_SEAL', $2, 'PENDING', $3::jsonb, NOW())
          ON CONFLICT (idempotency_key) DO NOTHING
          `,
          [
            poolSealOutbox.jobId,
            poolSealOutbox.idempotencyKey,
            JSON.stringify({
              machineId: poolSealOutbox.machineId,
              poolId: poolSealOutbox.poolId,
              collection: poolSealOutbox.collection,
              entryName: poolSealOutbox.entryName,
              receiptContentSha256: poolSealOutbox.receiptContentSha256,
              sealPayload: poolSealOutbox.sealPayload,
            }),
          ],
        );
      }
    });
  }

  async saveRipResult(params: {
    pool: MachinePool;
    pulls: PullRecord[];
    txHash: string;
    consumedFor: string;
    stateSnapshot?: PersistedState;
    revealOutbox?: RevealOutboxInput;
    vaultSettlementOutbox?: VaultSettlementOutboxInput;
  }): Promise<void> {
    await this.init();
    await this.withTx(async (client) => {
      await this.insertUsedTxHash(client, params.txHash, params.consumedFor, true);

      // Lock the pool row and verify none of the chosen slots were concurrently claimed by a gift/battle/rip (#5)
      const dbPoolRes = await client.query<{
        pool_id: string;
        slots: MachinePool["slots"];
      }>(
        `SELECT pool_id, slots FROM sealpack_pools WHERE machine_id = $1 FOR UPDATE`,
        [params.pool.machineId],
      );

      for (const pull of params.pulls) {
        const dupRes = await client.query<{ card_instance_id: string }>(
          `
          SELECT card_instance_id
          FROM sealpack_card_instances
          WHERE pool_id = $1
            AND slot_index = $2
            AND origin_type IN ('PACK_PULL', 'BATTLE_PULL', 'GIFT_PULL')
          LIMIT 1
          `,
          [pull.poolId, pull.slotIndex],
        );
        if (dupRes.rows.length > 0) {
          throw new Error(
            `Pool slot collision detected (${pull.poolId}#${pull.slotIndex} already claimed by ${dupRes.rows[0].card_instance_id}); retry pack open.`,
          );
        }
      }

      // Merge any slots opened concurrently in DB on the same pool so we never wipe gift/battle openings
      const dbPoolRow = dbPoolRes.rows[0];
      if (dbPoolRow && dbPoolRow.pool_id === params.pool.poolId && Array.isArray(dbPoolRow.slots)) {
        for (const dbSlot of dbPoolRow.slots) {
          if (dbSlot.opened && params.pool.slots[dbSlot.slotIndex] && !params.pool.slots[dbSlot.slotIndex].opened) {
            params.pool.slots[dbSlot.slotIndex].opened = true;
            params.pool.slots[dbSlot.slotIndex].openedAt = dbSlot.openedAt;
            params.pool.slots[dbSlot.slotIndex].pullId = dbSlot.pullId;
          }
        }
      }

      await this.upsertPool(client, params.pool);
      for (const pull of params.pulls) {
        await this.upsertPull(client, pull);
      }
      await dualWriteRevealedPullsTx(
        client,
        {
          originType: "PACK_PULL",
          poolId: params.pool.poolId,
          walrusPoolSeal: params.pool.walrusSeal,
          pulls: params.pulls,
          isCombo: params.pulls.length > 1,
          revealOutbox: params.revealOutbox,
        },
        this.netCfg,
      );

      if (params.vaultSettlementOutbox?.orderId) {
        const oid = params.vaultSettlementOutbox.orderId;
        const settleJobId = `job_vsettle_${oid.slice(0, 20)}`.slice(0, 120);
        await client.query(
          `
          INSERT INTO sealpack_outbox_jobs (
            job_id, job_type, idempotency_key, status, payload, next_attempt_at
          )
          VALUES ($1, 'SETTLE_VAULT_ORDER', $2, 'PENDING', $3::jsonb, NOW())
          ON CONFLICT (idempotency_key) DO NOTHING
          `,
          [
            settleJobId,
            `settle_vault_order:${oid.toLowerCase()}`,
            JSON.stringify({ orderId: oid, anchorRef: params.vaultSettlementOutbox.anchorRef }),
          ],
        );
      }
    });
  }

  async updatePulls(pulls: PullRecord[]): Promise<void> {
    if (pulls.length === 0) return;
    await this.init();
    await this.withTx(async (client) => {
      for (const pull of pulls) {
        await this.upsertPull(client, pull);
      }
    });
  }

  async saveVaultContribution(params: {
    vault: GrailVaultState;
    txHash: string;
    consumedFor: string;
    contribution?: VaultContribution;
    prizePull?: PullRecord;
  }): Promise<{ vault: GrailVaultState; prizePull?: PullRecord; outboxJobId?: string } | void> {
    await this.init();
    if (params.contribution) {
      return this.withTx((client) =>
        saveVaultContributionSql(client, {
          vaultId: params.vault.vaultId,
          txHash: params.txHash,
          consumedFor: params.consumedFor,
          contribution: params.contribution!,
          insertUsedTxHash: (txHash, consumedFor) => this.insertUsedTxHash(client, txHash, consumedFor, true),
          upsertPull: (pull) => this.upsertPull(client, pull),
        }, this.netCfg),
      );
    }
    await this.withTx(async (client) => {
      await this.insertUsedTxHash(client, params.txHash, params.consumedFor, true);
      await this.upsertVault(client, params.vault, true);
      if (params.prizePull) {
        await this.upsertPull(client, params.prizePull);
        await dualWriteRevealedPullsTx(client, {
          originType: "VAULT_GRAIL",
          poolId: params.vault.vaultId,
          walrusPoolSeal: params.vault.walrusSeal,
          pulls: [params.prizePull],
          isCombo: false,
        }, this.netCfg);
      }
    });
  }

  async rotateVault(params: {
    archivedVault: GrailVaultState;
    nextActiveVault: GrailVaultState;
    actorWallet?: string;
    isAdmin?: boolean;
  }): Promise<{ rotated: boolean; activeVault: GrailVaultState; archivedVault?: GrailVaultState }> {
    await this.init();
    return this.withTx((client) =>
      rotateVaultSql(client, {
        nextActiveVault: params.nextActiveVault,
        actorWallet: params.actorWallet,
        isAdmin: params.isAdmin,
      }),
    );
  }

  async recordWalrusVaultRevealed(params: {
    vaultId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }) {
    await this.init();
    return recordWalrusVaultRevealedSql(this.pool, params);
  }

  async loadVaultsSnapshot(): Promise<{ activeVault: GrailVaultState; archivedVaults: GrailVaultState[] } | null> {
    await this.init();
    const res = await this.pool.query<{ is_active: boolean; crate_number: number; record: GrailVaultState }>(
      `SELECT is_active, COALESCE(crate_number, 1) AS crate_number, record FROM sealpack_vaults ORDER BY is_active DESC, created_at DESC LIMIT 8`,
    );
    let activeVault: GrailVaultState | null = null;
    const archivedVaults: GrailVaultState[] = [];
    for (const row of res.rows) {
      const hydrated: GrailVaultState = {
        ...row.record,
        crateNumber: row.record.crateNumber || row.crate_number || 1,
      };
      if (row.is_active && !activeVault) {
        activeVault = hydrated;
      } else {
        archivedVaults.push(hydrated);
      }
    }
    return activeVault ? { activeVault, archivedVaults } : null;
  }

  async loadVaultsPage(params: {
    archivedLimit: number;
    archivedOffset: number;
  }): Promise<{ activeVault: GrailVaultState; archivedVaults: GrailVaultState[]; archivedTotal: number } | null> {
    await this.init();
    return listVaultsPagedSql(this.pool, params);
  }

  async getHealth(): Promise<StorageHealth> {
    const branch = process.env.NEON_BRANCH || null;
    try {
      await this.pool.query("SELECT 1");
      return {
        backend: "postgres",
        connected: true,
        target: this.hostLabel,
        branch,
      };
    } catch {
      return {
        backend: "postgres",
        connected: false,
        target: this.hostLabel,
        branch,
      };
    }
  }

  getRawPool(): Pool {
    return this.pool;
  }

  async reserveBuybackBatch(params: {
    pullIds: string[];
    playerWallet: string;
    idempotencyKey: string;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  }): Promise<ReservedBuybackBatch> {
    await this.init();
    return this.withTx((client) => reserveBuybackBatchSql(client, params));
  }

  async recordPayoutSigned(params: {
    payoutId: string;
    txHash: string;
    txFingerprint: string;
    rawSignedTx: string;
    explorerUrl: string;
  }): Promise<void> {
    await this.init();
    await this.withTx((client) => recordPayoutSignedSql(client, params));
  }

  async markPayoutBroadcast(payoutId: string, txHash?: string): Promise<void> {
    await this.init();
    await this.withTx((client) => markPayoutBroadcastSql(client, payoutId, txHash));
  }

  async markPayoutUnknown(payoutId: string, reason: string): Promise<void> {
    await this.init();
    await this.withTx((client) => markPayoutUnknownSql(client, { payoutId, reason }));
  }

  async finalizePayoutConfirmed(params: {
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
  }): Promise<{ updatedPulls: PullRecord[]; stagedAnchor: StagedBuybackAnchorPayload }> {
    await this.init();
    return this.withTx((client) => finalizePayoutConfirmedSql(client, params, this.netCfg));
  }

  async finalizePayoutFailed(params: { payoutId: string; reason: string }) {
    await this.init();
    return this.withTx((client) => finalizePayoutFailedSql(client, params));
  }

  async getPayoutById(payoutId: string): Promise<PayoutRecordSummary | null> {
    await this.init();
    return getPayoutSummarySql(this.pool, payoutId);
  }

  async claimNextOutboxJob(
    workerId: string,
    specificJobId?: string,
    jobTypes?: OutboxJobType[],
  ): Promise<OutboxJobRecord | null> {
    await this.init();
    return this.withTx((client) => claimNextOutboxJobSql(client, workerId, specificJobId, jobTypes));
  }

  async completeOutboxJob(jobId: string): Promise<void> {
    await this.init();
    await this.withTx((client) => completeOutboxJobSql(client, jobId));
  }

  async retryOrFailOutboxJob(jobId: string, errorMsg: string): Promise<void> {
    await this.init();
    await this.withTx((client) => retryOrFailOutboxJobSql(client, jobId, errorMsg));
  }

  async recordWalrusProofAnchored(params: {
    cardInstanceIds: string[];
    proofKind: "REVEAL_RECEIPT" | "BUYBACK_RECEIPT";
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<PullRecord[]> {
    await this.init();
    return this.withTx((client) => recordWalrusProofAnchoredSql(client, params));
  }

  async recordVerificationResult(params: {
    cardInstanceId: string;
    verified: boolean;
    actualWalrusSha256: string | null;
    viewerWallet?: string;
  }): Promise<{ progressionUpdated: boolean }> {
    await this.init();
    return recordVerificationResultSql(this.pool, this.withTxBound, params);
  }

  async getBinderData(
    wallet: string,
    _stateSnapshot?: PersistedState,
    opts?: { includeHistorical?: boolean },
  ): Promise<BinderResponseDTO> {
    await this.init();
    return getBinderDataSql(this.pool, wallet, opts);
  }

  async getCardDetail(cardInstanceId: string): Promise<CardInstanceDetailDTO | null> {
    await this.init();
    return getCardDetailSql(this.pool, cardInstanceId, this.netCfg);
  }

  async getProgressionData(wallet: string): Promise<ProgressionResponseDTO> {
    await this.init();
    return getProgressionDataSql(this.pool, this.withTxBound, wallet);
  }

  async claimMission(params: { wallet: string; missionId: string }) {
    await this.init();
    return claimMissionAtomicSql(this.pool, this.withTxBound, params);
  }

  async equipCosmetic(params: { wallet: string; cosmeticId: string }): Promise<ProgressionResponseDTO> {
    await this.init();
    return equipCosmeticSql(this.pool, this.withTxBound, params);
  }

  async createBattle(params: {
    battleId: string;
    machineId: MachineId;
    mode: BattleMode;
    winRule: BattleWinRule;
    fundingMode: "REAL_USDC" | "SPONSORED_DEMO";
    packsPerPlayer: number;
    entryCostUsdc: number;
    creatorWallet: string;
    payment: ArcPaymentProof;
    fillWithBot: boolean;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }) {
    await this.init();
    return this.withTx((client) => createBattleSql(client, params, this.netCfg));
  }

  async joinBattle(params: {
    battleId: string;
    playerWallet: string;
    expectedFundingMode?: "REAL_USDC" | "SPONSORED_DEMO";
    payment: ArcPaymentProof;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }) {
    await this.init();
    return this.withTx((client) => joinBattleSql(client, params, this.netCfg));
  }

  async fillBattleBots(params: {
    battleId: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }) {
    await this.init();
    return this.withTx((client) => fillBotsAndResolveSql(client, params, this.netCfg));
  }

  async cancelBattle(params: { battleId: string; actorWallet?: string; isAdmin?: boolean }) {
    await this.init();
    return this.withTx((client) => cancelBattleSql(client, params));
  }

  async recordWalrusBattleAnchored(params: {
    battleId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<PullRecord[]> {
    await this.init();
    return this.withTx((client) => recordWalrusBattleAnchoredSql(client, params));
  }

  async listBattles(limit = 30): Promise<BattleDetailDTO[]> {
    await this.init();
    return listBattlesSql(this.pool, limit);
  }

  async listBattlesPage(params: {
    status?: "ALL" | "OPEN" | "SETTLED";
    limit: number;
    offset: number;
  }): Promise<{ battles: BattleDetailDTO[]; total: number; counts: BattleCountsDTO }> {
    await this.init();
    return listBattlesPagedSql(this.pool, params);
  }

  async getBattleDetail(battleId: string): Promise<BattleDetailDTO | null> {
    await this.init();
    return getBattleDetailSql(this.pool, battleId);
  }

  async getLeaderboard(params: {
    sortBy?: LeaderboardSortBy;
    limit?: number;
    page?: number;
    pageSize?: number;
    offset?: number;
    viewerWallet?: string;
  }): Promise<LeaderboardResponseDTO> {
    await this.init();
    return getLeaderboardSql(this.pool, params);
  }

  async createGiftPack(params: {
    giftId: string;
    machineId: MachineId;
    quantity: 1 | 3 | 5;
    totalCostUsdc: number;
    senderWallet: string;
    recipientWallet: string;
    message?: string;
    payment: ArcPaymentProof;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => createGiftPackSql(client, params));
  }

  async claimGiftPack(params: {
    giftId: string;
    claimerWallet: string;
    activePool: MachinePool;
    overflowPool?: MachinePool;
    overflowPoolSealOutbox?: PoolSealOutboxInput;
  }): Promise<{
    updatedPool: MachinePool;
    createdPulls: PullRecord[];
    giftOutboxJobId: string;
    overflowPoolSealJobId?: string | null;
  }> {
    await this.init();
    return this.withTx((client) => claimGiftPackSql(client, params, this.netCfg));
  }

  async cancelGiftPack(params: {
    giftId: string;
    senderWallet: string;
  }): Promise<{ orderId: string | null; sponsored: boolean }> {
    await this.init();
    return this.withTx((client) => cancelGiftPackSql(client, params));
  }

  async getWalletCollection(wallet: string): Promise<PullRecord[]> {
    await this.init();
    return getWalletCollectionSql(this.pool, wallet);
  }

  async getWalletCollectionPaged(params: {
    wallet: string;
    includeHistorical: boolean;
    status?: CollectionFilterStatus;
    set?: CollectionSetFilter;
    rarity?: "all" | RarityTier;
    sortBy?: CollectionSortBy;
    limit: number;
    offset: number;
  }) {
    await this.init();
    return getWalletCollectionPagedSql(this.pool, params);
  }

  async listGlobalPullFeed(params: {
    machineId?: MachineId;
    walrusNetwork?: "mainnet" | "testnet" | "all";
    limit: number;
    offset: number;
  }): Promise<{ items: PullRecord[]; total: number }> {
    await this.init();
    return listGlobalPullFeedSql(this.pool, params);
  }

  async getVaultOrderIdsForCards(cardInstanceIds: string[]): Promise<string[]> {
    await this.init();
    return getVaultOrderIdsForCardsSql(this.pool, cardInstanceIds);
  }

  async getSlabCustodyInfoForCards(cardInstanceIds: string[]) {
    await this.init();
    return getSlabCustodyInfoForCardsSql(this.pool, cardInstanceIds);
  }

  async reserveRefundPayout(params: {
    idempotencyKey: string;
    recipientWallet: string;
    amountUsdc: number;
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
  }) {
    await this.init();
    return this.withTx((client) => reserveRefundPayoutSql(client, params));
  }

  async freezeCardsForRefundedOrder(params: { orderId: string; reason: string }) {
    await this.init();
    return this.withTx((client) => freezeCardsForRefundedOrderSql(client, params));
  }

  async enqueueRejectedOrderRefundJob(params: {
    orderId: string;
    recipientWallet: string;
    amountUsdc: number;
    reason: string;
  }): Promise<string> {
    await this.init();
    const jobId = `job_rejref_${params.orderId.slice(0, 20)}`.slice(0, 120);
    await this.pool.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'REFUND_REJECTED_ORDER', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [jobId, `refund_rejected_order:${params.orderId.toLowerCase()}`, JSON.stringify(params)],
    );
    return jobId;
  }

  async getPoolSnapshot(machineId: MachineId): Promise<MachinePool | null> {
    await this.init();
    const res = await this.pool.query<{
      pool_id: string;
      machine_id: MachineId;
      batch_number: number;
      merkle_root: string;
      walrus_seal: MachinePool["walrusSeal"];
      slots: MachinePool["slots"];
      created_at: Date | string;
    }>(`SELECT * FROM sealpack_pools WHERE machine_id = $1`, [machineId]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      poolId: r.pool_id,
      machineId: r.machine_id,
      batchNumber: Number(r.batch_number),
      merkleRoot: r.merkle_root,
      walrusSeal: r.walrus_seal ?? undefined,
      slots: Array.isArray(r.slots) ? r.slots : [],
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    };
  }

  async enqueueGiftRefundJob(params: {
    giftId: string;
    senderWallet: string;
    amountUsdc: number;
    orderId: string | null;
  }): Promise<string> {
    await this.init();
    const jobId = `job_giftref_${params.giftId}`.slice(0, 120);
    await this.pool.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload
      )
      VALUES ($1, 'REFUND_GIFT_ORDER', $2, 'PENDING', $3::jsonb)
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [jobId, `refund_gift:${params.giftId}`, JSON.stringify(params)],
    );
    return jobId;
  }

  async markGiftRefunded(giftId: string): Promise<void> {
    await this.init();
    await this.pool.query(
      `
      UPDATE sealpack_gifts
      SET status = 'REFUNDED',
          updated_at = NOW()
      WHERE gift_id = $1 AND status IN ('PENDING', 'CANCELLED')
      `,
      [giftId],
    );
  }

  async allocateTreasuryNonce(params: {
    chainId: number;
    fromAddress: string;
    txPurpose: NoncePurpose;
    entityId: string;
    toAddress: string;
    valueAtomic?: string;
    onChainPendingNonce: number;
  }): Promise<number> {
    await this.init();
    return this.withTx((client) => allocateTreasuryNonceTx(client, params));
  }

  async markTreasuryNonceResult(params: {
    chainId: number;
    fromAddress: string;
    nonce: number;
    status: "CONFIRMED" | "FAILED" | "UNKNOWN";
    txHash?: string | null;
  }): Promise<void> {
    await this.init();
    await this.pool.query(
      `
      UPDATE sealpack_arc_nonces
      SET status = $4,
          tx_hash = COALESCE($5, tx_hash),
          updated_at = NOW()
      WHERE chain_id = $1 AND from_address = $2 AND nonce = $3
      `,
      [params.chainId, params.fromAddress.trim().toLowerCase(), params.nonce, params.status, params.txHash ?? null],
    );
  }

  async enqueueVaultSettlementJob(params: { orderId: string; anchorRef: string }): Promise<string> {
    await this.init();
    const jobId = `job_vsettle_${params.orderId.slice(0, 20)}`.slice(0, 120);
    await this.pool.query(
      `
      INSERT INTO sealpack_outbox_jobs (
        job_id, job_type, idempotency_key, status, payload, next_attempt_at
      )
      VALUES ($1, 'SETTLE_VAULT_ORDER', $2, 'PENDING', $3::jsonb, NOW() + INTERVAL '15 seconds')
      ON CONFLICT (idempotency_key) DO NOTHING
      `,
      [
        jobId,
        `settle_vault_order:${params.orderId.toLowerCase()}`,
        JSON.stringify({ orderId: params.orderId, anchorRef: params.anchorRef }),
      ],
    );
    return jobId;
  }

  async completeVaultSettlementJob(orderId: string): Promise<void> {
    await this.init();
    await this.pool.query(
      `
      UPDATE sealpack_outbox_jobs
      SET status = 'COMPLETED',
          locked_by = NULL,
          locked_at = NULL,
          last_error = NULL,
          updated_at = NOW()
      WHERE idempotency_key = $1 AND status <> 'COMPLETED'
      `,
      [`settle_vault_order:${orderId.toLowerCase()}`],
    );
  }

  async hasPendingVaultSettlement(orderIds: string[]): Promise<string[]> {
    const clean = [...new Set(orderIds.map((id) => id.trim().toLowerCase()).filter(Boolean))];
    if (clean.length === 0) return [];
    await this.init();
    const keys = clean.map((id) => `settle_vault_order:${id}`);
    const res = await this.pool.query<{ idempotency_key: string }>(
      `
      SELECT idempotency_key
      FROM sealpack_outbox_jobs
      WHERE idempotency_key = ANY($1::text[])
        AND status <> 'COMPLETED'
      `,
      [keys],
    );
    return res.rows.map((r) => r.idempotency_key.replace(/^settle_vault_order:/, ""));
  }

  async recordWalrusGiftAnchored(params: {
    giftId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<PullRecord[]> {
    await this.init();
    return this.withTx((client) => recordWalrusGiftAnchoredSql(client, params));
  }

  async getGiftDetail(giftId: string): Promise<GiftPackDTO | null> {
    await this.init();
    return getGiftDetailSql(this.pool, giftId);
  }

  async listGifts(params: { wallet?: string; limit?: number }): Promise<GiftPackDTO[]> {
    await this.init();
    return listGiftsSql(this.pool, params);
  }

  async listGiftsPage(params: {
    wallet?: string;
    status?: GiftStatus;
    limit: number;
    offset: number;
  }): Promise<{ gifts: GiftPackDTO[]; total: number }> {
    await this.init();
    return listGiftsPagedSql(this.pool, params);
  }

  async createTradeOffer(params: {
    tradeId: string;
    proposerWallet: string;
    counterpartyWallet: string;
    offeredCardIds: string[];
    requestedCardIds: string[];
    note?: string;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => createTradeOfferSql(client, params));
  }

  async acceptTradeOffer(params: {
    tradeId: string;
    counterpartyWallet: string;
  }): Promise<{
    updatedPulls: PullRecord[];
    tradeOutboxJobId: string;
  }> {
    await this.init();
    return this.withTx((client) => acceptTradeOfferSql(client, params, this.netCfg));
  }

  async cancelTradeOffer(params: { tradeId: string; actorWallet: string }): Promise<void> {
    await this.init();
    return this.withTx((client) => cancelTradeOfferSql(client, params));
  }

  async recordWalrusTradeAnchored(params: {
    tradeId: string;
    cardInstanceIds: string[];
    receiptContentSha256: string;
    walrusBlobId: string | null;
    walrusBlobSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => recordWalrusTradeAnchoredSql(client, params));
  }

  async getTradeDetail(tradeId: string): Promise<TradeOfferDTO | null> {
    await this.init();
    return getTradeDetailSql(this.pool, tradeId);
  }

  async listTrades(params: {
    wallet?: string;
    status?: TradeStatus;
    limit?: number;
  }): Promise<TradeOfferDTO[]> {
    await this.init();
    return listTradesSql(this.pool, params);
  }

  async listTradesPage(params: {
    wallet?: string;
    status?: TradeStatus;
    limit: number;
    offset: number;
  }): Promise<{ trades: TradeOfferDTO[]; total: number }> {
    await this.init();
    return listTradesPagedSql(this.pool, params);
  }

  async getActivityFeed(params: {
    category?: ActivityCategory;
    limit?: number;
  }): Promise<ActivityEventDTO[]> {
    await this.init();
    return getUnifiedActivityFeedSql(this.pool, params);
  }

  async getActivityFeedPage(params: {
    category?: ActivityCategory;
    limit: number;
    offset: number;
  }): Promise<{ events: ActivityEventDTO[]; total: number }> {
    await this.init();
    return getUnifiedActivityFeedPagedSql(this.pool, params);
  }

  async reserveSlabMint(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
    isMainnet?: boolean;
  }) {
    await this.init();
    return this.withTx((client) => reserveSlabMintSql(client, params));
  }

  async finalizeSlabMintConfirmed(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    contractAddress: string;
    tokenId: string;
    txHash: string;
    tokenUri: string;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => finalizeSlabMintConfirmedSql(client, params));
  }

  async finalizeSlabMintFailed(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => finalizeSlabMintFailedSql(client, params));
  }

  async requestSlabWithdraw(params: {
    cardInstanceId: string;
    ownerWallet: string;
    recipientWallet: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  }) {
    await this.init();
    return this.withTx((client) => requestSlabWithdrawSql(client, params));
  }

  async finalizeSlabWithdrawConfirmed(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    recipientWallet: string;
    txHash: string;
    explorerUrl: string;
  }): Promise<PullRecord | null> {
    await this.init();
    return this.withTx((client) => finalizeSlabWithdrawConfirmedSql(client, params));
  }

  async finalizeSlabWithdrawFailed(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    reason: string;
    txBroadcasted: boolean;
    definitiveRevert?: boolean;
    txHash?: string | null;
    recipientWallet?: string | null;
    tokenId?: string | null;
    contractAddress?: string | null;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => finalizeSlabWithdrawFailedSql(client, params));
  }

  async reserveSlabBurn(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    contractAddress: string;
    onChainPendingNonce: number;
  }) {
    await this.init();
    return this.withTx((client) => reserveSlabBurnSql(client, params));
  }

  async finalizeSlabBurnConfirmed(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce: number;
    txHash: string;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => finalizeSlabBurnConfirmedSql(client, params));
  }

  async finalizeSlabBurnFailed(params: {
    chainId: number;
    fromAddress: string;
    nonce: number;
    txBroadcasted: boolean;
    txHash?: string | null;
  }): Promise<void> {
    await this.init();
    return this.withTx((client) => finalizeSlabBurnFailedSql(client, params));
  }

  async hasCardVerifyXp(cardInstanceId: string, wallet: string): Promise<boolean> {
    await this.init();
    const key = `card_verified:${wallet.trim().toLowerCase()}:${cardInstanceId.trim()}`;
    const res = await this.pool.query(
      `SELECT 1 FROM sealpack_progression_events WHERE idempotency_key = $1 LIMIT 1`,
      [key],
    );
    return res.rows.length > 0;
  }

  async getTokenMetadataJson(
    tokenIdOrCardId: string,
    contractAddress?: string,
  ): Promise<Record<string, unknown> | null> {
    await this.init();
    return getTokenMetadataJsonSql(this.pool, tokenIdOrCardId, this.netCfg, contractAddress);
  }

  async getDailyStatus(wallet: string, nowOverride?: Date): Promise<DailyStatusDTO> {
    await this.init();
    return getDailyStatusSql(this.pool, wallet, nowOverride);
  }

  async claimDailyFreePack(params: {
    wallet: string;
    stateSnapshot?: PersistedState;
    nowOverride?: Date;
    idempotencyKey?: string | null;
  }): Promise<DailyClaimResultDTO> {
    await this.init();
    return this.withTx((client) =>
      claimDailyFreePackSql(
        client,
        {
          wallet: params.wallet,
          nowOverride: params.nowOverride,
          idempotencyKey: params.idempotencyKey,
        },
        this.netCfg,
      ),
    );
  }

  async getMyShowcaseSettings(wallet: string): Promise<ShowcaseSettingsDTO> {
    await this.init();
    return getMyShowcaseSettingsSql(this.pool, wallet);
  }

  async updateMyShowcaseSettings(params: {
    wallet: string;
    isPublic: boolean;
    displayName?: string;
    bio?: string;
    featuredCardIds?: string[];
    stateSnapshot?: PersistedState;
  }): Promise<ShowcaseSettingsDTO> {
    await this.init();
    return this.withTx((client) =>
      updateMyShowcaseSettingsSql(client, {
        wallet: params.wallet,
        isPublic: params.isPublic,
        displayName: params.displayName,
        bio: params.bio,
        featuredCardIds: params.featuredCardIds,
      }),
    );
  }

  async getPublicShowcase(params: {
    targetWallet: string;
    viewerWallet?: string | null;
    stateSnapshot?: PersistedState;
  }): Promise<PublicShowcaseDTO | null> {
    await this.init();
    return getPublicShowcaseSql(this.pool, this.withTxBound, {
      targetWallet: params.targetWallet,
      viewerWallet: params.viewerWallet,
    });
  }

  async getRetentionMetrics(_stateSnapshot?: PersistedState): Promise<RetentionMetricsDTO> {
    await this.init();
    return getRetentionMetricsSql(this.pool);
  }

  async getMyDuelDeck(wallet: string): Promise<DuelDeckDTO | null> {
    await this.init();
    return getMyDuelDeckSql(this.pool, wallet);
  }

  async saveDuelDeck(params: {
    wallet: string;
    deckName?: string;
    cardInstanceIds: string[];
  }): Promise<DuelDeckDTO> {
    await this.init();
    return this.withTx((client) => saveDuelDeckSql(client, params));
  }

  async setDefenseConsent(params: { wallet: string; enabled: boolean }): Promise<DuelDeckDTO> {
    await this.init();
    return this.withTx((client) => setDefenseConsentSql(client, params));
  }

  async listDuelOpponents(params: {
    challengerWallet: string;
    seasonId?: string;
    nowOverride?: Date;
    offerSecretOverride?: string;
  }): Promise<DuelOpponentOfferDTO[]> {
    await this.init();
    return listDuelOpponentsSql(this.pool, {
      ...params,
      networkId: this.netCfg.id,
    });
  }

  async playDeckDuel(params: PlayDeckDuelParams): Promise<PlayDeckDuelResultDTO> {
    await this.init();
    return this.withTx((client) =>
      playDeckDuelSql(client, {
        ...params,
        networkId: this.netCfg.id,
      }),
    );
  }

  async getDuelDetail(duelId: string): Promise<DuelRecordDTO | null> {
    await this.init();
    return getDuelDetailSql(this.pool, duelId);
  }

  async listDuels(params: {
    wallet?: string;
    limit?: number;
    includePractice?: boolean;
  }): Promise<DuelRecordDTO[]> {
    await this.init();
    return listDuelsSql(this.pool, params);
  }

  async listDuelsPage(params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  }): Promise<{ duels: DuelRecordDTO[]; total: number; dailySummary?: DuelDailySummaryDTO }> {
    await this.init();
    return listDuelsPagedSql(this.pool, params);
  }

  async verifyDuelById(duelId: string): Promise<ReplayVerificationResult | null> {
    await this.init();
    return verifyDuelByIdSql(this.pool, duelId);
  }

  async getDuelStandings(params?: { seasonId?: string; limit?: number }): Promise<DuelStandingDTO[]> {
    await this.init();
    return getDuelStandingsSql(this.pool, params);
  }

  async getDuelStandingsPage(params: {
    seasonId?: string;
    limit: number;
    offset: number;
  }): Promise<{ standings: DuelStandingDTO[]; total: number }> {
    await this.init();
    return getDuelStandingsPagedSql(this.pool, params);
  }

  async getDuelStandingForWallet(params: { seasonId?: string; wallet: string }): Promise<DuelStandingDTO | null> {
    await this.init();
    return getDuelStandingForWalletSql(this.pool, params);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async recordWalrusPoolSealed(params: {
    machineId: string;
    poolId: string;
    receiptContentSha256: string;
    anchor: WalrusSealAnchor;
  }): Promise<{ updatedPool: MachinePool | null }> {
    await this.init();
    return this.withTx((client) => recordWalrusPoolSealedSql(client, params));
  }

  async getPullsByArcTxHash(txHash: string): Promise<PullRecord[]> {
    await this.init();
    const key = txHash.trim().toLowerCase();
    const res = await this.pool.query<{ record: PullRecord }>(
      `
      SELECT record
      FROM sealpack_pulls
      WHERE lower(record->'arcPayment'->>'txHash') = $1
      ORDER BY created_at ASC
      `,
      [key],
    );
    return res.rows.map((r) => r.record);
  }

  async getOutboxDiagnostics(): Promise<OutboxDiagnosticsDTO> {
    await this.init();
    return getOutboxDiagnosticsSql(this.pool, this.netCfg);
  }

  async requeueDeadLetterJobs(params: {
    jobTypes?: OutboxJobType[];
    limit?: number;
    includeFailClosed?: boolean;
  }): Promise<{ requeuedJobIds: string[] }> {
    await this.init();
    return this.withTx((client) => requeueDeadLetterJobsSql(client, params));
  }

  async releaseStaleProcessingJobs(staleSeconds = 120): Promise<{ releasedJobIds: string[] }> {
    await this.init();
    return this.withTx((client) => releaseStaleProcessingJobsSql(client, staleSeconds));
  }

  async reconcileStaleReservedNonces(params: {
    chainId: number;
    fromAddress: string;
    onChainPendingNonce: number;
    onChainConfirmedNonce: number;
    staleSeconds?: number;
    dryRun?: boolean;
  }) {
    await this.init();
    return this.withTx((client) => reconcileStaleReservedNoncesSql(client, params));
  }

  async listStuckMintPendingCards(staleSeconds = 180, limit = 50) {
    await this.init();
    return listStuckMintPendingCardsSql(this.pool, staleSeconds, limit);
  }

  async recoverStuckMintConfirmed(params: {
    cardInstanceId: string;
    contractAddress: string;
    tokenId: string;
    txHash?: string | null;
    tokenUri?: string | null;
  }): Promise<void> {
    await this.init();
    await this.withTx((client) => recoverStuckMintConfirmedSql(client, params));
  }

  async resetStuckMintPendingToNone(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
  }): Promise<void> {
    await this.init();
    await this.withTx((client) => resetStuckMintPendingToNoneSql(client, params));
  }

  async listStuckWithdrawPendingCards(staleSeconds = 60, limit = 50) {
    await this.init();
    return listStuckWithdrawPendingCardsSql(this.pool, staleSeconds, limit);
  }

  async recoverStuckWithdrawConfirmed(params: {
    cardInstanceId: string;
    recipientWallet: string;
    txHash?: string | null;
  }): Promise<void> {
    await this.init();
    await this.withTx((client) => recoverStuckWithdrawConfirmedSql(client, params));
  }

  async resetStuckWithdrawPendingToOwned(params: {
    cardInstanceId: string;
    chainId: number;
    fromAddress: string;
    nonce?: number | null;
    reason: string;
  }): Promise<void> {
    await this.init();
    await this.withTx((client) => resetStuckWithdrawPendingToOwnedSql(client, params));
  }

  async listUnsettledVaultOrders(limit = 50) {
    await this.init();
    return listUnsettledVaultOrdersSql(this.pool, limit);
  }

  async listLocalStagedPools(limit = 25) {
    await this.init();
    return listLocalStagedPoolsSql(this.pool, limit);
  }

  async listStagedRevealProofs(isMainnet: boolean, limit = 25) {
    await this.init();
    return listStagedRevealProofsSql(this.pool, isMainnet, limit);
  }

  async listOrphanUnmintedCards(isMainnet: boolean, limit = 50) {
    await this.init();
    return listOrphanUnmintedCardsSql(this.pool, isMainnet, limit);
  }

  async listOrphanPendingPayouts(staleSeconds = 60, limit = 50) {
    await this.init();
    return listOrphanPendingPayoutsSql(this.pool, staleSeconds, limit);
  }

  async enqueueOrRequeueBackfillJob(params: {
    jobId: string;
    jobType: OutboxJobType;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<boolean> {
    await this.init();
    return this.withTx((client) => enqueueOrRequeueBackfillJobSql(client, params));
  }
}
