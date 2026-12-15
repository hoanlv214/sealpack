import type { CardTemplate, RarityTier } from "../catalog/cards.js";
import type { CollectionScoreBreakdown, LevelProgressInfo } from "../services/progression.js";
import type { WalrusSealAnchor } from "../services/poolEngine.js";
import type { PullRecord } from "../services/store.js";
import type { PaginationMetaDTO } from "./pagination.js";
export type { PaginationMetaDTO };

export type OwnershipState =
  | "OWNED"
  | "BUYBACK_PENDING"
  | "BOUGHT_BACK"
  | "WITHDRAW_PENDING"
  | "WITHDRAWN"
  | "TRADE_PENDING"
  | "FROZEN";

export type BattleFundingMode = "REAL_USDC" | "SPONSORED_DEMO" | "UNKNOWN_LEGACY";
export type CardFundingSource = "REAL_USDC" | "SPONSORED_DEMO" | "HOUSE_BOT" | "UNKNOWN_LEGACY" | "FREE_DAILY";

export type MintStatus = "NONE" | "MINT_PENDING" | "MINTED_ONCHAIN";

export type PayoutStatus = "PENDING" | "BROADCAST" | "CONFIRMED" | "FAILED" | "UNKNOWN";

export type OutboxJobType =
  | "ANCHOR_WALRUS_REVEAL"
  | "ANCHOR_WALRUS_BUYBACK"
  | "RECONCILE_ARC_PAYOUT"
  | "ANCHOR_WALRUS_BATTLE"
  | "ANCHOR_WALRUS_GIFT"
  | "ANCHOR_WALRUS_TRADE"
  | "ANCHOR_WALRUS_VAULT_REVEAL"
  | "ANCHOR_WALRUS_POOL_SEAL"
  | "ANCHOR_WALRUS_VAULT_SEAL"
  | "MINT_ARC_ERC721"
  | "WITHDRAW_ARC_ERC721"
  | "BURN_ARC_ERC721"
  | "SETTLE_VAULT_ORDER"
  | "REFUND_GIFT_ORDER"
  | "REFUND_BATTLE_ORDER"
  | "REFUND_REJECTED_ORDER"
  | "RECONCILE_ARC_WITHDRAW";

export interface ReservedBuybackBatch {
  payoutId: string;
  nonce: number;
  chainId: number;
  fromAddress: string;
  toAddress: string;
  totalPayoutUsdc: number;
  valueAtomic: string;
  items: Array<{
    cardInstanceId: string;
    buybackValueUsdc: number;
    legacyPull: PullRecord;
  }>;
}

export interface OutboxJobRecord {
  jobId: string;
  jobType: OutboxJobType;
  idempotencyKey: string;
  status: "PENDING" | "PROCESSING" | "COMPLETED" | "DEAD_LETTER";
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
}

export interface PayoutRecordSummary {
  payoutId: string;
  recipientWallet: string;
  totalAmountUsdc: number;
  valueAtomic: string;
  chainId: number;
  fromAddress: string;
  toAddress: string;
  nonce: number | null;
  txHash: string | null;
  txFingerprint: string | null;
  rawSignedTx: string | null;
  blockNumber: number | null;
  explorerUrl: string | null;
  status: PayoutStatus;
  failureReason: string | null;
  createdAt?: string;
  cardInstanceIds: string[];
}

export interface OwnershipEventDTO {
  eventId: string;
  cardInstanceId: string;
  eventType: string;
  fromState: string | null;
  toState: string;
  fromWallet: string | null;
  toWallet: string | null;
  payoutId: string | null;
  arcTxHash: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface CardProofDTO {
  proofId: string;
  proofKind: "POOL_SEAL" | "REVEAL_RECEIPT" | "BUYBACK_RECEIPT" | "BATTLE_RECEIPT" | "GIFT_RECEIPT" | "TRADE_RECEIPT";
  proofStatus: "STAGED" | "ANCHORED" | "VERIFIED" | "FAILED";
  receiptContentSha256: string;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  mode: string;
  entryName: string;
  collectionName: string;
  verifiedAt: string | null;
  createdAt: string;
}

export interface CardInstanceDetailDTO {
  cardInstanceId: string;
  legacyPullId: string;
  originType: "PACK_PULL" | "VAULT_GRAIL" | "BATTLE_PULL" | "GIFT_PULL" | "DAILY_FREE";
  collectionId: string;
  cardDefinitionId: string;
  machineId: string;
  poolId: string;
  batchNumber: number;
  slotIndex: number;
  serialNumber: number;
  card: CardTemplate;
  buybackRate: number;
  buybackValueUsdc: number;
  buybackExpiresAt: string;
  initialOwnerWallet: string;
  currentOwnerWallet: string | null;
  ownershipState: OwnershipState;
  isDemoSponsored?: boolean;
  fundingSource?: CardFundingSource;
  mintStatus: MintStatus;
  erc721Contract: string | null;
  erc721TokenId: string | null;
  mintTxHash: string | null;
  vaultId: string;
  gradingCompany: string;
  gradingId: string;
  genericGrade: number;
  parallelLabel: string;
  releaseYear: number;
  nftStandard: string;
  blockchainName: string;
  chainId: number;
  tokenUri: string | null;
  mintExplorerUrl: string | null;
  tokenExplorerUrl: string | null;
  contractExplorerUrl: string | null;
  withdrawTxHash: string | null;
  withdrawExplorerUrl: string | null;
  burnTxHash: string | null;
  custodyMode: "VAULT_CUSTODY" | "EXTERNAL_WALLET" | "BURNED_RECLAIMED";
  arcRevealTxHash: string;
  slotCommitment: string;
  entropyDigest: string;
  salt: string;
  receiptContentSha256: string;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  revealedAt: string;
  boughtBackAt: string | null;
  withdrawnAt: string | null;
  scoreContributionV1: {
    eligible: boolean;
    basePoints: number;
    maxWithDuplicateBonus: number;
    formulaVersion: "v1";
  };
  evidenceBoundaryNote: string;
  ownershipTimeline: OwnershipEventDTO[];
  proofs: CardProofDTO[];
  legacyPull: PullRecord | null;
}

export interface BinderCardSlotDTO {
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  setName: string;
  rarity: RarityTier;
  grade: string;
  fmvUsdc: number;
  edition: string;
  tagline: string;
  artworkId: string;
  imageUrl?: string | null;
  sortOrder: number;
  ownedCount: number;
  historicalCount: number;
  status: "OWNED" | "PREVIOUSLY_OWNED" | "MISSING";
  primaryInstanceId: string | null;
  latestInstanceId: string | null;
}

export interface BinderCollectionDTO {
  collectionId: string;
  name: string;
  subtitle: string;
  category?: string;
  categoryLabel?: string;
  bannerUrl?: string | null;
  status?: "DRAFT" | "ACTIVE" | "SOLD_OUT" | "ARCHIVED";
  countsTowardSetMilestones: boolean;
  countsTowardCollectionScore?: boolean;
  totalCards: number;
  uniqueOwned: number;
  uniqueHistorical: number;
  totalOwnedCopies: number;
  completionPct: number;
  milestoneBonus: number;
  milestonesReached: number[];
  slots: BinderCardSlotDTO[];
}

export interface BinderResponseDTO {
  wallet: string;
  score: CollectionScoreBreakdown;
  collections: BinderCollectionDTO[];
}

export interface MissionProgressDTO {
  missionId: string;
  code: string;
  title: string;
  description: string;
  cadence: "DAILY" | "WEEKLY" | "MILESTONE";
  metricType: string;
  periodKey: string;
  progressValue: number;
  targetValue: number;
  completed: boolean;
  claimed: boolean;
  claimable: boolean;
  xpReward: number;
  cosmeticRewardId: string | null;
}

export interface CosmeticItemDTO {
  cosmeticId: string;
  kind: "FRAME" | "BADGE";
  name: string;
  description: string;
  cssClass: string;
  unlockRuleType: string;
  unlockThreshold: number;
  unlockRef: string | null;
  unlocked: boolean;
  equipped: boolean;
}

export interface ProgressionResponseDTO {
  wallet: string;
  xp: LevelProgressInfo;
  score: CollectionScoreBreakdown;
  missions: MissionProgressDTO[];
  cosmetics: CosmeticItemDTO[];
  equippedFrame: CosmeticItemDTO | null;
  equippedBadge: CosmeticItemDTO | null;
}

export interface StagedBuybackAnchorPayload {
  anchor: WalrusSealAnchor;
  collection: string;
  entryName: string;
  receiptContentSha256: string;
  receiptPayload: Record<string, unknown>;
}

export type BattleMode = "1V1" | "3P" | "4P";
export type BattleWinRule = "HIGHEST_FMV" | "LOWEST_FMV";
export type BattleStatus = "OPEN" | "RESOLVING" | "SETTLED" | "CANCELLED";

export interface BattleParticipantDTO {
  seatIndex: number;
  wallet: string;
  isBot: boolean;
  fundingSource?: CardFundingSource;
  isSponsored?: boolean;
  arcTxHash: string;
  arcBlockHash: string;
  arcBlockNumber: number;
  entryPaidUsdc: number;
  totalFmvUsdc: number;
  joinedAt: string;
}

export interface BattleRoundPullDTO {
  roundIndex: number;
  seatIndex: number;
  cardInstanceId: string;
  cardFmvUsdc: number;
  fundingSource?: CardFundingSource;
  card: CardTemplate;
  slotIndex: number;
  poolId: string;
  ownerWalletAfterSettle: string | null;
}

export interface BattleDetailDTO {
  battleId: string;
  machineId: string;
  mode: BattleMode;
  winRule: BattleWinRule;
  fundingMode?: BattleFundingMode;
  maxPlayers: number;
  packsPerPlayer: number;
  entryCostUsdc: number;
  status: BattleStatus;
  creatorWallet: string;
  battleSeed: string | null;
  winnerSeat: number | null;
  winnerWallet: string | null;
  totalPotFmvUsdc: number;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
  settledAt: string | null;
  participants: BattleParticipantDTO[];
  rounds: BattleRoundPullDTO[];
}

export type LeaderboardSortBy = "score" | "xp" | "battles" | "fmv" | "duels";

export interface LeaderboardEntryDTO {
  rank: number;
  wallet: string;
  isHouseBot: boolean;
  collectionScoreV1: number;
  totalXp: number;
  level: number;
  ownedSlabs: number;
  ownedUnique: number;
  totalPortfolioFmvUsdc: number;
  battlesPlayed: number;
  battlesWon: number;
  duelRating: number;
  duelsPlayed: number;
  duelsWon: number;
  duelTier: "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
  equippedBadgeName: string | null;
  equippedFrameClass: string | null;
}

export interface LeaderboardResponseDTO {
  sortBy: LeaderboardSortBy;
  totalCollectors: number;
  entries: LeaderboardEntryDTO[];
  viewerEntry: LeaderboardEntryDTO | null;
  viewerPage?: number | null;
  pagination?: PaginationMetaDTO;
}

export type CollectionFilterStatus = "ALL" | "OWNED" | "BOUGHT_BACK";
export type CollectionSetFilter = string;
export type CollectionSortBy = "newest" | "fmv-desc" | "fmv-asc";

export interface CollectionSetCountsDTO {
  all: number;
  spark: number;
  nova: number;
  sovereign: number;
  daily_capsule: number;
  [collectionId: string]: number;
}

export interface CollectionStatusCountsDTO {
  all: number;
  owned: number;
  boughtBack: number;
}

export interface BattleCountsDTO {
  all: number;
  open: number;
  settled: number;
}

export interface DuelDailySummaryDTO {
  playDayUtc: string;
  rankedSettledToday: number;
  dailyXpDuelsRemaining: number;
  dailyRatingDuelsRemaining: number;
}

export type GiftStatus = "PENDING" | "CLAIMED" | "OPENED" | "CANCELLED" | "EXPIRED" | "REFUNDED";

export interface GiftPackDTO {
  giftId: string;
  machineId: string;
  quantity: 1 | 3 | 5;
  totalCostUsdc: number;
  senderWallet: string;
  recipientWallet: string;
  message: string | null;
  arcTxHash: string;
  arcBlockNumber: number;
  arcExplorerUrl: string;
  orderId?: string | null;
  sponsored: boolean;
  status: GiftStatus;
  claimedByWallet: string | null;
  expiresAt: string;
  claimedAt: string | null;
  openedAt: string | null;
  cancelledAt: string | null;
  revealedCards: Array<{
    cardInstanceId: string;
    card: CardTemplate;
    slotIndex: number;
    poolId: string;
  }>;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
}

export type TradeStatus = "OPEN" | "ACCEPTED" | "CANCELLED" | "EXPIRED";

export interface TradeItemDTO {
  cardInstanceId: string;
  side: "OFFERED" | "REQUESTED";
  isActive: boolean;
  ownershipState: OwnershipState;
  currentOwnerWallet: string | null;
  card: CardTemplate;
  slotIndex: number;
  poolId: string;
}

export interface TradeOfferDTO {
  tradeId: string;
  proposerWallet: string;
  counterpartyWallet: string;
  status: TradeStatus;
  note: string | null;
  expiresAt: string;
  receiptContentSha256: string | null;
  walrusBlobId: string | null;
  walrusBlobSha256: string | null;
  walrusUrl: string | null;
  createdAt: string;
  settledAt: string | null;
  offeredItems: TradeItemDTO[];
  requestedItems: TradeItemDTO[];
}

export type ActivityCategory = "all" | "pulls" | "battles" | "gifts" | "trades" | "duels";

export interface ActivityEventDTO {
  activityId: string;
  kind:
    | "PACK_PULL"
    | "VAULT_GRAIL"
    | "BATTLE_SETTLED"
    | "GIFT_SENT"
    | "GIFT_OPENED"
    | "TRADE_SETTLED"
    | "DUEL_SETTLED";
  category: Exclude<ActivityCategory, "all">;
  actorWallet: string;
  counterpartyWallet: string | null;
  title: string;
  subtitle: string;
  amountUsdc: number | null;
  primaryCardInstanceId: string | null;
  referenceId: string;
  walrusBlobId: string | null;
  createdAt: string;
}

export interface SlabContractInfoDTO {
  enabled: boolean;
  contractAddress: string | null;
  standard: "ERC-721";
  blockchainName: string;
  chainId: number;
  vaultCustodian: string | null;
  contractExplorerUrl: string | null;
}

export interface OnChainVerificationDTO {
  verified: boolean;
  contractAddress: string;
  tokenId: string;
  onChainOwner: string | null;
  burned: boolean;
  tokenUri: string | null;
  vaultId: string | null;
  gradingId: string | null;
  walrusSealSha256: string | null;
  contractExplorerUrl: string;
  tokenExplorerUrl: string;
}

export interface DailyStatusDTO {
  wallet: string;
  todayUtc: string;
  nextResetUtcIso: string;
  claimedToday: boolean;
  currentStreak: number;
  longestStreak: number;
  totalClaims: number;
  nextStreakMilestone: { days: number; rewardLabel: string } | null;
  todayClaim: {
    claimId: string;
    cardInstanceId: string;
    streakDay: number;
    xpAwarded: number;
    claimedAt: string;
    card: CardTemplate;
  } | null;
}

export interface DailyClaimResultDTO {
  claimId: string;
  claimDayUtc: string;
  streakDay: number;
  longestStreak: number;
  totalClaims: number;
  xpAwarded: number;
  idempotentReplay?: boolean;
  pull: PullRecord;
  status: DailyStatusDTO;
}

export interface ShowcaseSettingsDTO {
  wallet: string;
  isPublic: boolean;
  displayName: string;
  bio: string;
  featuredCardIds: string[];
  updatedAt: string | null;
}

export interface PublicShowcaseCardDTO {
  cardInstanceId: string;
  collectionId: string;
  card: CardTemplate;
  serialNumber: number;
  fundingSource: CardFundingSource;
  revealedAt: string;
  walrusBlobId: string | null;
}

export interface PublicShowcaseDuelSummaryDTO {
  duelId: string;
  mode: "RANKED_PVP" | "RANKED_BOT";
  outcome: "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
  role: "CHALLENGER" | "DEFENDER";
  opponentWallet: string;
  opponentIsBot: boolean;
  ratingDelta: number;
  challengerLaneWins: number;
  defenderLaneWins: number;
  createdAt: string;
}

export interface PublicShowcaseDuelProfileDTO {
  seasonId: string;
  rating: number;
  peakRating: number;
  tier: "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
  wins: number;
  losses: number;
  draws: number;
  defensesWon: number;
  winStreak: number;
  bestWinStreak: number;
  recentDuels: PublicShowcaseDuelSummaryDTO[];
}

export interface PublicShowcaseDTO {
  wallet: string;
  displayName: string;
  bio: string;
  isPublic: boolean;
  isOwnerPreview: boolean;
  updatedAt: string | null;
  stats: {
    level: number;
    totalXp: number;
    collectionScoreV1: number;
    ownedSlabsCount: number;
    uniqueCardsOwned: number;
    binderCompletionPct: number;
    completedBindersCount: number;
    currentStreak: number;
    longestStreak: number;
  };
  equippedFrame: CosmeticItemDTO | null;
  equippedBadge: CosmeticItemDTO | null;
  featuredCards: PublicShowcaseCardDTO[];
  duelProfile: PublicShowcaseDuelProfileDTO | null;
}

export interface RetentionMetricsDTO {
  generatedAt: string;
  activeWalletsTotal: number;
  dailyClaimWalletsTotal: number;
  totalDailyClaims: number;
  d1EligibleWallets: number;
  d1RetentionPct: number;
  d7EligibleWallets: number;
  d7RetentionPct: number;
  returningAnyDayPct: number;
  returningNoSpendWallets: number;
  paidCardsHeldCount: number;
  paidCardsWithdrawnCount: number;
  paidCardsBoughtBackCount: number;
  holdRatioPct: number;
  packPullHoldRatioPct: number;
  maturedPaidCardsCount: number;
  maturedHoldRatioPct: number;
  completedBindersCount: number;
  acceptedP2pTradesCount: number;
  p2pSwapsPerActiveUser: number;
}

export interface DuelDeckSlotDTO {
  slotIndex: 0 | 1 | 2;
  cardInstanceId: string;
  cardDefinitionId: string;
  collectionId: string;
  name: string;
  combatFaction: "spark" | "nova" | "sovereign";
  rarity: RarityTier;
  stars: number;
  grade: string;
  basePower: number;
  gradeBonus: number;
  binderMasteryBonus: number;
  fundingSource: CardFundingSource;
  ownershipState: OwnershipState;
  mintStatus: MintStatus;
  eligible: boolean;
  invalidReason: string | null;
}

export interface DuelDeckDTO {
  wallet: string;
  deckName: string;
  deckHash: string;
  isDefenseEligible: boolean;
  isDeckValid: boolean;
  validationErrors: string[];
  totalStars: number;
  synergyKind: "TRI_FACTION" | "MONO_FACTION" | "MIXED" | null;
  synergyBonusPerLane: number;
  slots: DuelDeckSlotDTO[];
  updatedAt: string;
}

export interface DuelStandingDTO {
  seasonId: string;
  wallet: string;
  rank?: number;
  rating: number;
  peakRating: number;
  tier: "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
  wins: number;
  losses: number;
  draws: number;
  defensesWon: number;
  winStreak: number;
  bestWinStreak: number;
  lastDuelAt: string | null;
}

export interface DuelOpponentOfferDTO {
  offerId: string;
  seasonId: string;
  mode: "RANKED_PVP" | "RANKED_BOT";
  defenderWallet: string;
  defenderDisplayLabel: string;
  defenderIsBot: boolean;
  defenderRating: number;
  defenderTier: "BRONZE" | "SILVER" | "GOLD" | "OBSIDIAN" | "SOVEREIGN";
  partialIntel: {
    factionCounts: Record<"spark" | "nova" | "sovereign", number>;
    totalStars: number;
    revealedVanguard: {
      cardDefinitionId: string;
      name: string;
      combatFaction: "spark" | "nova" | "sovereign";
      rarity: RarityTier;
      stars: number;
      grade: string;
    };
  };
  matchOfferToken: string;
  expiresAt: string;
}

export interface DuelRecordDTO {
  duelId: string;
  seasonId: string;
  mode: "RANKED_PVP" | "RANKED_BOT" | "PRACTICE";
  rulesVersion: string;
  playDayUtc: string;
  challengerWallet: string;
  defenderWallet: string;
  defenderIsBot: boolean;
  usesLoaner: boolean;
  challengerDeckHash: string;
  defenderDeckHash: string;
  offerId: string | null;
  outcome: "CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW";
  tieBreakerUsed: "LANE_WINS" | "TOTAL_POWER" | "HIGHEST_LANE" | "EXACT_DRAW";
  challengerLaneWins: number;
  defenderLaneWins: number;
  challengerTotalPower: number;
  defenderTotalPower: number;
  ratingBefore: number;
  ratingAfter: number;
  rawRatingDelta: number;
  ratingDelta: number;
  ratingApplied: boolean;
  ratingCapped: boolean;
  ratingCapReason: string | null;
  xpAwarded: number;
  inputSnapshot: Record<string, unknown>;
  combatLog: Record<string, unknown>;
  resultSha256: string;
  createdAt: string;
}

export interface PlayDeckDuelResultDTO {
  duel: DuelRecordDTO;
  idempotentReplay: boolean;
  standing: DuelStandingDTO;
  dailyXpDuelsRemaining: number;
  dailyRatingDuelsRemaining: number;
  deckAdvisorHint: string;
}
