import { randomBytes } from "node:crypto";
import type { RarityTier } from "../catalog/cards.js";
import type { NetworkId } from "../config.js";
import {
  buildCardSnapshotFromCatalog,
  buildDeckAdvisorHint,
  buildDuelProgressionIdempotencyKeys,
  buildHouseBotDeck,
  buildPartialIntelPreview,
  buildStarterLoanerDeck,
  computeBinderMasteryBonus,
  computeDuelMatchXp,
  computeDuelTier,
  computeRankedPairCooldownKey,
  computeSeasonalChallengerRating,
  DAILY_DUEL_MATCH_XP_CAP,
  DAILY_RANKED_RATING_DUEL_CAP,
  DECK_DUEL_RULES_VERSION,
  DECK_SIZE,
  getCatalogCombatCard,
  resolveDeckDuelV2,
  STARTING_RATING,
  validateDeckComposition,
  verifyReplayConsistency,
  type DeckCardFundingSource,
  type DeckCardOwnershipState,
  type DuelCombatLog,
  type DuelDeckCardSnapshot,
  type DuelInputSnapshot,
  type DuelMode,
  type DuelResolutionResult,
  type ReplayVerificationResult,
} from "../services/deckDuelEngine.js";
import { resolvePullFundingSource } from "../services/provenance.js";
import type { PersistedState, PullRecord } from "../services/store.js";
import {
  assertActiveDuelSeason,
  computeDeckHash,
  computeSnapshotDeckHash,
  DeckDuelError,
  DEFAULT_DUEL_SEASON_ID,
  deriveBotOfferId,
  HOUSE_BOT_WALLET,
  normalizeIdempotencyKey,
  OFFER_TOKEN_TTL_MS,
  sanitizeDeckName,
  shortWalletLabel,
  signMatchOfferToken,
  verifyMatchOfferToken,
  type PlayDeckDuelParams,
} from "./deckDuelSqlRepo.js";
import { formatUtcDay } from "./retentionSqlRepo.js";
import type {
  ActivityEventDTO,
  CardFundingSource,
  DuelDailySummaryDTO,
  DuelDeckDTO,
  DuelDeckSlotDTO,
  DuelOpponentOfferDTO,
  DuelRecordDTO,
  DuelStandingDTO,
  MintStatus,
  OwnershipState,
  PlayDeckDuelResultDTO,
  PublicShowcaseDuelProfileDTO,
} from "./types.js";

interface StoredDeckRecord {
  wallet: string;
  deckName: string;
  slotIds: [string, string, string];
  deckHash: string;
  isDefenseEligible: boolean;
  updatedAt: string;
}

interface StoredStandingRecord {
  seasonId: string;
  wallet: string;
  rating: number;
  peakRating: number;
  wins: number;
  losses: number;
  draws: number;
  defensesWon: number;
  winStreak: number;
  bestWinStreak: number;
  lastDuelAt: string | null;
}

interface StoredDuelEntry {
  duel: DuelRecordDTO;
  idempotencyKey: string | null;
}

export interface JsonDeckDuelContext {
  getNow: () => Date;
  getEffectiveOwnershipState: (pull: PullRecord) => OwnershipState;
  isPublicShowcase: (wallet: string) => { isPublic: boolean; displayName: string };
  appendProgressionEvent: (evt: {
    wallet: string;
    eventType: string;
    entityId: string;
    xpDelta: number;
    idempotencyKey: string;
    payload: Record<string, unknown>;
    createdAt?: string;
  }) => boolean;
}

interface ResolvedJsonCard {
  pull: PullRecord;
  collectionId: string;
  cardDefinitionId: string;
  ownerLower: string;
  ownershipState: OwnershipState;
  fundingSource: CardFundingSource;
  mintStatus: MintStatus;
}

/**
 * In-memory Deck Duel companion for JsonFileRepository & offline HTTP tests.
 * Reuses the pure deterministic deckDuelEngine and HMAC offer-signing helpers verbatim.
 */
export class JsonDeckDuelHelper {
  private decks = new Map<string, StoredDeckRecord>();
  private standings = new Map<string, StoredStandingRecord>();
  private duels: StoredDuelEntry[] = [];
  private duelById = new Map<string, DuelRecordDTO>();
  private idemIndex = new Map<string, DuelRecordDTO>();
  private consumedOffers = new Set<string>();

  constructor(private readonly ctx: JsonDeckDuelContext) {}

  private resolveCardMap(state: PersistedState | null): Map<string, ResolvedJsonCard> {
    const out = new Map<string, ResolvedJsonCard>();
    for (const p of state?.pulls || []) {
      const ownershipState = this.ctx.getEffectiveOwnershipState(p);
      out.set(p.pullId, {
        pull: p,
        collectionId: p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId,
        cardDefinitionId: p.card.id,
        ownerLower: p.ownerWallet.toLowerCase(),
        ownershipState,
        fundingSource: resolvePullFundingSource(p),
        mintStatus: "NONE",
      });
    }
    return out;
  }

  private computeMasteryMap(state: PersistedState | null, walletLower: string): Map<string, number> {
    const setsByCol = new Map<string, Set<string>>();
    for (const p of state?.pulls || []) {
      if (p.ownerWallet.toLowerCase() !== walletLower) continue;
      if (this.ctx.getEffectiveOwnershipState(p) !== "OWNED") continue;
      const colId = p.poolId.startsWith("vault_") ? "grail_vault" : p.machineId;
      let defs = setsByCol.get(colId);
      if (!defs) {
        defs = new Set<string>();
        setsByCol.set(colId, defs);
      }
      defs.add(p.card.id);
    }
    const counts = new Map<string, number>();
    for (const [colId, defs] of setsByCol.entries()) {
      counts.set(colId, defs.size);
    }
    return counts;
  }

  private hydrateDeck(
    deck: StoredDeckRecord,
    cardMap: Map<string, ResolvedJsonCard>,
    masteryCounts: Map<string, number>,
  ): DuelDeckDTO {
    const walletLower = deck.wallet.toLowerCase();
    const slots: DuelDeckSlotDTO[] = [];
    const valInputs = [];
    let totalStars = 0;

    for (let i = 0; i < deck.slotIds.length; i++) {
      const id = deck.slotIds[i];
      const row = cardMap.get(id);
      if (!row) {
        throw new Error(`Missing pull record ${id} referenced by saved deck.`);
      }
      const cat = getCatalogCombatCard(row.cardDefinitionId);
      const uniqueInSet = masteryCounts.get(row.collectionId) ?? 0;
      const masteryBonus = computeBinderMasteryBonus(row.collectionId, uniqueInSet);

      let invalidReason: string | null = null;
      if (row.ownerLower !== walletLower) {
        invalidReason = "No longer owned by this wallet";
      } else if (row.ownershipState !== "OWNED") {
        invalidReason = `Card state is ${row.ownershipState}`;
      } else if (row.fundingSource === "SPONSORED_DEMO" || row.fundingSource === "HOUSE_BOT") {
        invalidReason = `Funding source ${row.fundingSource} is ineligible`;
      }

      totalStars += cat.stars;
      slots.push({
        slotIndex: i as 0 | 1 | 2,
        cardInstanceId: id,
        cardDefinitionId: row.cardDefinitionId,
        collectionId: row.collectionId,
        name: row.pull.card.name || cat.name,
        combatFaction: cat.combatFaction,
        rarity: cat.rarity as RarityTier,
        stars: cat.stars,
        grade: cat.grade,
        basePower: cat.basePower,
        gradeBonus: cat.gradeBonus,
        binderMasteryBonus: masteryBonus,
        fundingSource: row.fundingSource,
        ownershipState: row.ownershipState,
        mintStatus: row.mintStatus,
        eligible: invalidReason === null,
        invalidReason,
      });

      valInputs.push({
        cardInstanceId: id,
        cardDefinitionId: row.cardDefinitionId,
        collectionId: row.collectionId,
        rarity: cat.rarity,
        grade: cat.grade,
        ownershipState:
          row.ownerLower === walletLower
            ? (row.ownershipState as DeckCardOwnershipState)
            : ("TRADE_PENDING" as DeckCardOwnershipState),
        fundingSource: row.fundingSource as DeckCardFundingSource,
        mintStatus: row.mintStatus,
      });
    }

    const check = validateDeckComposition(valInputs, { mode: "RANKED_PVP" });

    return {
      wallet: walletLower,
      deckName: deck.deckName,
      deckHash: deck.deckHash,
      isDefenseEligible: deck.isDefenseEligible,
      isDeckValid: check.valid,
      validationErrors: check.errors,
      totalStars,
      synergyKind: check.synergy?.kind ?? null,
      synergyBonusPerLane: check.synergy?.bonusPerLane ?? 0,
      slots,
      updatedAt: deck.updatedAt,
    };
  }

  private getOrCreateStanding(seasonId: string, walletLower: string): StoredStandingRecord {
    const key = `${seasonId}:${walletLower}`;
    let row = this.standings.get(key);
    if (!row) {
      row = {
        seasonId,
        wallet: walletLower,
        rating: STARTING_RATING,
        peakRating: STARTING_RATING,
        wins: 0,
        losses: 0,
        draws: 0,
        defensesWon: 0,
        winStreak: 0,
        bestWinStreak: 0,
        lastDuelAt: null,
      };
      this.standings.set(key, row);
    }
    return row;
  }

  private toStandingDto(row: StoredStandingRecord): DuelStandingDTO {
    return {
      seasonId: row.seasonId,
      wallet: row.wallet,
      rating: row.rating,
      peakRating: row.peakRating,
      tier: computeDuelTier(row.rating),
      wins: row.wins,
      losses: row.losses,
      draws: row.draws,
      defensesWon: row.defensesWon,
      winStreak: row.winStreak,
      bestWinStreak: row.bestWinStreak,
      lastDuelAt: row.lastDuelAt,
    };
  }

  getMyDuelDeck(state: PersistedState | null, wallet: string): DuelDeckDTO | null {
    const walletLower = wallet.trim().toLowerCase();
    const deck = this.decks.get(walletLower);
    if (!deck) return null;
    const cardMap = this.resolveCardMap(state);
    const masteryCounts = this.computeMasteryMap(state, walletLower);
    return this.hydrateDeck(deck, cardMap, masteryCounts);
  }

  saveDuelDeck(
    state: PersistedState | null,
    params: { wallet: string; deckName?: string; cardInstanceIds: string[] },
  ): DuelDeckDTO {
    const walletLower = params.wallet.trim().toLowerCase();
    const cleanName = sanitizeDeckName(params.deckName);

    if (!Array.isArray(params.cardInstanceIds) || params.cardInstanceIds.length !== DECK_SIZE) {
      throw new DeckDuelError("INVALID_DECK", 400, `Deck must contain exactly ${DECK_SIZE} Slabs.`);
    }
    const slotIds = [
      String(params.cardInstanceIds[0] || "").trim(),
      String(params.cardInstanceIds[1] || "").trim(),
      String(params.cardInstanceIds[2] || "").trim(),
    ] as [string, string, string];

    if (new Set(slotIds).size !== DECK_SIZE || slotIds.some((s) => !s)) {
      throw new DeckDuelError(
        "INVALID_DECK",
        400,
        "Deck must contain 3 distinct non-empty cardInstanceIds.",
      );
    }

    const cardMap = this.resolveCardMap(state);
    const validationInputs = [];
    for (const id of slotIds) {
      const row = cardMap.get(id);
      if (!row) {
        throw new DeckDuelError("INVALID_DECK", 400, `Card ${id} does not exist.`);
      }
      if (row.ownerLower !== walletLower) {
        throw new DeckDuelError("INVALID_DECK", 400, `Card ${id} is not owned by ${walletLower}.`);
      }
      const cat = getCatalogCombatCard(row.cardDefinitionId);
      validationInputs.push({
        cardInstanceId: id,
        cardDefinitionId: row.cardDefinitionId,
        collectionId: row.collectionId,
        rarity: cat.rarity,
        grade: cat.grade,
        ownershipState: row.ownershipState as DeckCardOwnershipState,
        fundingSource: row.fundingSource as DeckCardFundingSource,
        mintStatus: row.mintStatus,
      });
    }

    const check = validateDeckComposition(validationInputs, { mode: "RANKED_PVP" });
    if (!check.valid) {
      throw new DeckDuelError("INVALID_DECK", 400, check.errors.join(" "));
    }

    const prev = this.decks.get(walletLower);
    const updated: StoredDeckRecord = {
      wallet: walletLower,
      deckName: cleanName,
      slotIds,
      deckHash: computeDeckHash(slotIds),
      isDefenseEligible: prev ? prev.isDefenseEligible : false,
      updatedAt: this.ctx.getNow().toISOString(),
    };
    this.decks.set(walletLower, updated);

    const masteryCounts = this.computeMasteryMap(state, walletLower);
    return this.hydrateDeck(updated, cardMap, masteryCounts);
  }

  setDefenseConsent(
    state: PersistedState | null,
    params: { wallet: string; enabled: boolean },
  ): DuelDeckDTO {
    const walletLower = params.wallet.trim().toLowerCase();
    if (typeof params.enabled !== "boolean") {
      throw new DeckDuelError("INVALID_DECK", 400, "enabled must be a boolean.");
    }
    const existing = this.decks.get(walletLower);
    if (!existing) {
      throw new DeckDuelError(
        "INVALID_DECK",
        400,
        "Save a valid 3-Slab Deck before changing Defense PvP consent.",
      );
    }
    const cardMap = this.resolveCardMap(state);
    const masteryCounts = this.computeMasteryMap(state, walletLower);
    const hydrated = this.hydrateDeck(existing, cardMap, masteryCounts);
    if (params.enabled && !hydrated.isDeckValid) {
      throw new DeckDuelError(
        "CHALLENGER_DECK_INVALIDATED",
        409,
        "Your saved deck contains an ineligible or unowned Slab. Save a legal 3-Slab Deck before enabling Defense PvP.",
      );
    }
    existing.isDefenseEligible = params.enabled;
    existing.updatedAt = this.ctx.getNow().toISOString();
    hydrated.isDefenseEligible = params.enabled;
    hydrated.updatedAt = existing.updatedAt;
    return hydrated;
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
    const challengerLower = params.challengerWallet.trim().toLowerCase();
    const seasonId = assertActiveDuelSeason(params.seasonId);
    const netId: NetworkId = params.networkId ?? "testnet";
    const nowDate = params.nowOverride || this.ctx.getNow();
    const nowMs = nowDate.getTime();
    const todayUtc = formatUtcDay(nowDate);
    const cardMap = this.resolveCardMap(state);

    const chalStanding = this.standings.get(`${seasonId}:${challengerLower}`);
    const challengerRating = chalStanding?.rating ?? STARTING_RATING;
    const totalBotPlayed = this.duels.filter(
      (d) =>
        d.duel.seasonId === seasonId &&
        d.duel.challengerWallet === challengerLower &&
        d.duel.mode === "RANKED_BOT",
    ).length;

    const cooldownDefenders = new Set(
      this.duels
        .filter(
          (d) =>
            d.duel.seasonId === seasonId &&
            d.duel.challengerWallet === challengerLower &&
            d.duel.playDayUtc === todayUtc &&
            d.duel.mode === "RANKED_PVP",
        )
        .map((d) => d.duel.defenderWallet),
    );

    const candidates: Array<{ deck: StoredDeckRecord; rating: number; dto: DuelDeckDTO }> = [];
    for (const deck of this.decks.values()) {
      if (!deck.isDefenseEligible) continue;
      if (deck.wallet === challengerLower) continue;
      if (cooldownDefenders.has(deck.wallet)) continue;
      const mastery = this.computeMasteryMap(state, deck.wallet);
      const dto = this.hydrateDeck(deck, cardMap, mastery);
      if (!dto.isDeckValid) continue;
      const st = this.standings.get(`${seasonId}:${deck.wallet}`);
      candidates.push({ deck, rating: st?.rating ?? STARTING_RATING, dto });
    }

    candidates.sort((a, b) => {
      const a250 = Math.abs(a.rating - challengerRating) > 250 ? 1 : 0;
      const b250 = Math.abs(b.rating - challengerRating) > 250 ? 1 : 0;
      if (a250 !== b250) return a250 - b250;
      const a400 = Math.abs(a.rating - challengerRating) > 400 ? 1 : 0;
      const b400 = Math.abs(b.rating - challengerRating) > 400 ? 1 : 0;
      if (a400 !== b400) return a400 - b400;
      return a.deck.wallet.localeCompare(b.deck.wallet);
    });

    const expiresAtMs = nowMs + OFFER_TOKEN_TTL_MS;
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    const offers: DuelOpponentOfferDTO[] = [];

    for (const c of candidates.slice(0, 2)) {
      const snaps = c.dto.slots.map((s) =>
        buildCardSnapshotFromCatalog({
          cardInstanceId: s.cardInstanceId,
          cardDefinitionId: s.cardDefinitionId,
          binderMasteryBonus: s.binderMasteryBonus,
          fundingSource: s.fundingSource as DeckCardFundingSource,
        }),
      ) as [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];

      const showcaseInfo = this.ctx.isPublicShowcase(c.deck.wallet);
      const displayLabel =
        showcaseInfo.isPublic && showcaseInfo.displayName
          ? showcaseInfo.displayName
          : shortWalletLabel(c.deck.wallet);

      const offerId = `doff_${randomBytes(8).toString("hex")}`;
      const matchOfferToken = signMatchOfferToken(
        {
          offerId,
          seasonId,
          networkId: netId,
          mode: "RANKED_PVP",
          challengerWallet: challengerLower,
          defenderWallet: c.deck.wallet,
          defenderDeckHash: c.deck.deckHash,
          defenderIsBot: false,
          exp: expiresAtMs,
        },
        { secretOverride: params.offerSecretOverride, networkId: netId },
      );

      offers.push({
        offerId,
        seasonId,
        mode: "RANKED_PVP",
        defenderWallet: c.deck.wallet,
        defenderDisplayLabel: displayLabel,
        defenderIsBot: false,
        defenderRating: c.rating,
        defenderTier: computeDuelTier(c.rating),
        partialIntel: buildPartialIntelPreview(snaps),
        matchOfferToken,
        expiresAt: expiresAtIso,
      });
    }

    const botSeed = `${seasonId}:${challengerLower}:${todayUtc}:bot:${totalBotPlayed}`;
    const botDeck = buildHouseBotDeck(challengerRating, botSeed);
    const botDeckHash = computeSnapshotDeckHash(botDeck);
    const botRating = Math.min(1250, Math.max(950, challengerRating));
    const botOfferId = deriveBotOfferId(botSeed, netId);
    const botToken = signMatchOfferToken(
      {
        offerId: botOfferId,
        seasonId,
        networkId: netId,
        mode: "RANKED_BOT",
        challengerWallet: challengerLower,
        defenderWallet: HOUSE_BOT_WALLET,
        defenderDeckHash: botDeckHash,
        defenderIsBot: true,
        botSeed,
        botBandRating: challengerRating,
        exp: expiresAtMs,
      },
      { secretOverride: params.offerSecretOverride, networkId: netId },
    );

    offers.push({
      offerId: botOfferId,
      seasonId,
      mode: "RANKED_BOT",
      defenderWallet: HOUSE_BOT_WALLET,
      defenderDisplayLabel: "SealPack Sentinel Bot",
      defenderIsBot: true,
      defenderRating: botRating,
      defenderTier: computeDuelTier(botRating),
      partialIntel: buildPartialIntelPreview(botDeck),
      matchOfferToken: botToken,
      expiresAt: expiresAtIso,
    });

    return offers;
  }

  playDeckDuel(state: PersistedState | null, params: PlayDeckDuelParams): PlayDeckDuelResultDTO {
    const challengerLower = params.challengerWallet.trim().toLowerCase();
    if (!/^0x[0-9a-f]{40}$/.test(challengerLower)) {
      throw new DeckDuelError("INVALID_DECK", 400, "Valid challengerWallet address is required.");
    }

    const netId: NetworkId = params.networkId ?? "testnet";
    const cleanIdemKey = normalizeIdempotencyKey(params.idempotencyKey);
    const usesLoaner = Boolean(params.usesLoaner);
    const nowDate = params.nowOverride || this.ctx.getNow();
    const nowMs = nowDate.getTime();
    const todayUtc = formatUtcDay(nowDate);

    let seasonId = assertActiveDuelSeason(params.seasonId);
    let resolvedMode: DuelMode;
    let defenderLower: string;
    let defenderIsBot = false;
    let offerId: string | null = null;
    let expectedDefenderDeckHash: string | null = null;
    let offeredBotSeed: string | null = null;
    let offeredBotBandRating: number | null = null;

    if (params.mode === "RANKED") {
      if (usesLoaner) {
        throw new DeckDuelError(
          "INVALID_DECK",
          400,
          "Starter Loaner Slabs are restricted to PRACTICE mode.",
        );
      }
      if (!params.matchOfferToken) {
        throw new DeckDuelError(
          "INVALID_OR_EXPIRED_OFFER",
          400,
          "matchOfferToken is required for RANKED duels.",
        );
      }
      const verifiedOffer = verifyMatchOfferToken(params.matchOfferToken, challengerLower, {
        secretOverride: params.offerSecretOverride,
        nowMs,
        networkId: netId,
      });
      seasonId = verifiedOffer.seasonId;
      resolvedMode = verifiedOffer.mode;
      defenderLower = verifiedOffer.defenderWallet;
      defenderIsBot = verifiedOffer.defenderIsBot;
      offerId = verifiedOffer.offerId;
      expectedDefenderDeckHash = verifiedOffer.defenderDeckHash;
      offeredBotSeed = verifiedOffer.botSeed ?? null;
      offeredBotBandRating =
        typeof verifiedOffer.botBandRating === "number" ? verifiedOffer.botBandRating : null;
    } else {
      resolvedMode = "PRACTICE";
      const rawDef = String(params.defenderWallet || HOUSE_BOT_WALLET).trim().toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(rawDef)) {
        throw new DeckDuelError("INVALID_DECK", 400, "Invalid practice defenderWallet address.");
      }
      defenderLower = rawDef;
      defenderIsBot = defenderLower === HOUSE_BOT_WALLET;
    }

    if (challengerLower === defenderLower) {
      throw new DeckDuelError("SELF_DUEL_FORBIDDEN", 400, "You cannot duel your own wallet.");
    }

    // 1. Idempotency replay BEFORE offer consumption / cooldown checks
    if (cleanIdemKey) {
      const existing = this.idemIndex.get(`${challengerLower}:${cleanIdemKey}`);
      if (existing) {
        const sameOffer = (existing.offerId || "") === (offerId || "");
        const sameRequest =
          existing.mode === resolvedMode &&
          existing.defenderWallet === defenderLower &&
          Boolean(existing.usesLoaner) === usesLoaner &&
          sameOffer;
        if (!sameRequest) {
          throw new DeckDuelError(
            "IDEMPOTENCY_KEY_CONFLICT",
            409,
            "Idempotency-Key was already used for a different duel request.",
          );
        }
        const settledToday = this.countRankedSettledToday(challengerLower, existing.playDayUtc);
        const stRow = this.getOrCreateStanding(existing.seasonId, challengerLower);
        const replayRes: DuelResolutionResult = {
          canonicalVersion: "sealpack.duel.canonical.v1",
          hashAlgorithm: "sha256",
          rulesVersion: existing.rulesVersion as typeof DECK_DUEL_RULES_VERSION,
          inputSnapshot: existing.inputSnapshot as unknown as DuelInputSnapshot,
          combatLog: existing.combatLog as unknown as DuelCombatLog,
          outcome: existing.outcome,
          tieBreakerUsed: existing.tieBreakerUsed,
          resultSha256: existing.resultSha256,
        };
        return {
          duel: existing,
          idempotentReplay: true,
          standing: this.toStandingDto(stRow),
          dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - settledToday),
          dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - settledToday),
          deckAdvisorHint: buildDeckAdvisorHint(replayRes),
        };
      }
    }

    // 2. Single-use offer guard
    if (offerId && this.consumedOffers.has(offerId)) {
      throw new DeckDuelError(
        "OFFER_ALREADY_CONSUMED",
        409,
        "This matchOfferToken has already been consumed by a settled duel.",
      );
    }

    // 3. Ranked PvP daily pair cooldown & Practice-after-Ranked guard
    if (resolvedMode === "RANKED_PVP" || (resolvedMode === "PRACTICE" && !defenderIsBot)) {
      const pairKey = computeRankedPairCooldownKey(seasonId, challengerLower, defenderLower, todayUtc);
      const hasCooldown = this.duels.some(
        (d) =>
          d.duel.mode === "RANKED_PVP" &&
          computeRankedPairCooldownKey(
            d.duel.seasonId,
            d.duel.challengerWallet,
            d.duel.defenderWallet,
            d.duel.playDayUtc,
          ) === pairKey,
      );
      if (resolvedMode === "RANKED_PVP" && hasCooldown) {
        throw new DeckDuelError(
          "OPPONENT_DAILY_COOLDOWN",
          409,
          `Ranked daily cooldown active for (${challengerLower} vs ${defenderLower}) on ${todayUtc}. Practice mode remains available.`,
        );
      }
      if (resolvedMode === "PRACTICE" && !defenderIsBot && !hasCooldown) {
        throw new DeckDuelError(
          "PRACTICE_REQUIRES_RANKED_FIRST",
          403,
          "Complete a Ranked duel against this opponent today before practicing against their deck, or practice against Sentinel Bot.",
        );
      }
    }

    const cardMap = this.resolveCardMap(state);
    const challengerDeck = this.decks.get(challengerLower);
    if (!usesLoaner && !challengerDeck) {
      throw new DeckDuelError(
        "CHALLENGER_DECK_INVALIDATED",
        409,
        "Save a valid 3-Slab Deck before entering a duel.",
      );
    }

    const defenderDeck = !defenderIsBot ? this.decks.get(defenderLower) : undefined;
    if (!defenderIsBot) {
      if (!defenderDeck || !defenderDeck.isDefenseEligible) {
        if (resolvedMode === "PRACTICE") {
          throw new DeckDuelError(
            "DEFENDER_DEFENSE_DISABLED",
            409,
            "Opponent has no active Defense PvP deck.",
          );
        }
        if (!defenderDeck) {
          throw new DeckDuelError("DEFENDER_DECK_STALE", 409, "Defender no longer has an active deck.");
        }
        throw new DeckDuelError(
          "DEFENDER_DEFENSE_DISABLED",
          409,
          "Defender disabled Defense PvP eligibility.",
        );
      }
      if (expectedDefenderDeckHash && defenderDeck.deckHash !== expectedDefenderDeckHash) {
        throw new DeckDuelError(
          "DEFENDER_DECK_STALE",
          409,
          "Defender modified their active deck after the offer was issued; refresh opponents.",
        );
      }
    }

    // 4. Challenger deck snapshot / loaner build
    const chalMastery = this.computeMasteryMap(state, challengerLower);
    let challengerCards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
    let challengerDeckHash: string;

    if (usesLoaner) {
      const eligibleOwnedInputs = Array.from(cardMap.values())
        .filter(
          (r) =>
            r.ownerLower === challengerLower &&
            r.ownershipState === "OWNED" &&
            (r.fundingSource === "REAL_USDC" ||
              r.fundingSource === "UNKNOWN_LEGACY" ||
              r.fundingSource === "FREE_DAILY"),
        )
        .map((r) => {
          const cat = getCatalogCombatCard(r.cardDefinitionId);
          return {
            cardInstanceId: r.pull.pullId,
            cardDefinitionId: r.cardDefinitionId,
            collectionId: r.collectionId,
            rarity: cat.rarity,
            grade: cat.grade,
            ownershipState: r.ownershipState as DeckCardOwnershipState,
            fundingSource: r.fundingSource as DeckCardFundingSource,
            mintStatus: r.mintStatus,
            binderMasteryBonus: computeBinderMasteryBonus(
              r.collectionId,
              chalMastery.get(r.collectionId) ?? 0,
            ),
          };
        });
      challengerCards = buildStarterLoanerDeck(eligibleOwnedInputs);
      challengerDeckHash = computeSnapshotDeckHash(challengerCards);
    } else {
      const snaps: DuelDeckCardSnapshot[] = [];
      const valInputs = [];
      for (const id of challengerDeck!.slotIds) {
        const row = cardMap.get(id);
        if (!row || row.ownerLower !== challengerLower || row.ownershipState !== "OWNED") {
          throw new DeckDuelError(
            "CHALLENGER_DECK_INVALIDATED",
            409,
            `Challenger Slab ${id} is no longer OWNED by ${challengerLower}.`,
          );
        }
        const cat = getCatalogCombatCard(row.cardDefinitionId);
        valInputs.push({
          cardInstanceId: id,
          cardDefinitionId: row.cardDefinitionId,
          collectionId: row.collectionId,
          rarity: cat.rarity,
          grade: cat.grade,
          ownershipState: row.ownershipState as DeckCardOwnershipState,
          fundingSource: row.fundingSource as DeckCardFundingSource,
          mintStatus: row.mintStatus,
        });
        snaps.push(
          buildCardSnapshotFromCatalog({
            cardInstanceId: id,
            cardDefinitionId: row.cardDefinitionId,
            binderMasteryBonus: computeBinderMasteryBonus(
              row.collectionId,
              chalMastery.get(row.collectionId) ?? 0,
            ),
            fundingSource: row.fundingSource as DeckCardFundingSource,
          }),
        );
      }
      const chalCheck = validateDeckComposition(valInputs, { mode: resolvedMode });
      if (!chalCheck.valid) {
        throw new DeckDuelError(
          "CHALLENGER_DECK_INVALIDATED",
          409,
          `Challenger deck invalid: ${chalCheck.errors.join(" ")}`,
        );
      }
      challengerCards = [snaps[0], snaps[1], snaps[2]];
      challengerDeckHash = challengerDeck!.deckHash;
    }

    // 5. Standing before match & defender deck (never materialize standing on Practice/Loaner!)
    const isRankedCounted = (resolvedMode === "RANKED_PVP" || resolvedMode === "RANKED_BOT") && !usesLoaner;
    const chalStandingExisting = this.standings.get(`${seasonId}:${challengerLower}`);
    const ratingBefore = chalStandingExisting?.rating ?? STARTING_RATING;

    let defenderCards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot];
    let defenderDeckHash: string;
    let defenderRating: number;

    if (defenderIsBot) {
      const currentBotCount = this.duels.filter(
        (d) =>
          d.duel.seasonId === seasonId &&
          d.duel.challengerWallet === challengerLower &&
          d.duel.mode === "RANKED_BOT",
      ).length;
      const expectedCurrentBotSeed = `${seasonId}:${challengerLower}:${todayUtc}:bot:${currentBotCount}`;

      let botSeed = offeredBotSeed;
      let botBand = offeredBotBandRating ?? ratingBefore;
      if (resolvedMode === "RANKED_BOT" && botSeed !== expectedCurrentBotSeed) {
        throw new DeckDuelError(
          "DEFENDER_DECK_STALE",
          409,
          "Bot match offer has rotated; refresh opponents.",
        );
      }
      if (!botSeed) {
        const cnt = this.duels.filter(
          (d) => d.duel.seasonId === seasonId && d.duel.challengerWallet === challengerLower,
        ).length;
        botSeed = `${seasonId}:${challengerLower}:${todayUtc}:prac:${cnt}`;
        botBand = ratingBefore;
      }
      defenderCards = buildHouseBotDeck(botBand, botSeed);
      defenderDeckHash = computeSnapshotDeckHash(defenderCards);
      if (expectedDefenderDeckHash && defenderDeckHash !== expectedDefenderDeckHash) {
        throw new DeckDuelError(
          "DEFENDER_DECK_STALE",
          409,
          "Bot match offer payload mismatch; refresh opponents.",
        );
      }
      defenderRating = Math.min(1250, Math.max(950, botBand));
    } else {
      const defMastery = this.computeMasteryMap(state, defenderLower);
      const defSnaps: DuelDeckCardSnapshot[] = [];
      const defValInputs = [];
      for (const id of defenderDeck!.slotIds) {
        const row = cardMap.get(id);
        if (!row || row.ownerLower !== defenderLower || row.ownershipState !== "OWNED") {
          throw new DeckDuelError(
            "DEFENDER_DECK_STALE",
            409,
            `Defender Slab ${id} is no longer OWNED by ${defenderLower}; refresh opponents.`,
          );
        }
        const cat = getCatalogCombatCard(row.cardDefinitionId);
        defValInputs.push({
          cardInstanceId: id,
          cardDefinitionId: row.cardDefinitionId,
          collectionId: row.collectionId,
          rarity: cat.rarity,
          grade: cat.grade,
          ownershipState: row.ownershipState as DeckCardOwnershipState,
          fundingSource: row.fundingSource as DeckCardFundingSource,
          mintStatus: row.mintStatus,
        });
        defSnaps.push(
          buildCardSnapshotFromCatalog({
            cardInstanceId: id,
            cardDefinitionId: row.cardDefinitionId,
            binderMasteryBonus: computeBinderMasteryBonus(
              row.collectionId,
              defMastery.get(row.collectionId) ?? 0,
            ),
            fundingSource: row.fundingSource as DeckCardFundingSource,
          }),
        );
      }
      const defCheck = validateDeckComposition(defValInputs, { mode: resolvedMode });
      if (!defCheck.valid) {
        throw new DeckDuelError(
          "DEFENDER_DECK_STALE",
          409,
          `Defender deck invalidated: ${defCheck.errors.join(" ")}`,
        );
      }
      defenderCards = [defSnaps[0], defSnaps[1], defSnaps[2]];
      defenderDeckHash = defenderDeck!.deckHash;
      defenderRating = this.standings.get(`${seasonId}:${defenderLower}`)?.rating ?? STARTING_RATING;
    }

    const rankedSettledToday = this.countRankedSettledToday(challengerLower, todayUtc);
    const hasRankedWinToday = this.duels.some(
      (d) =>
        d.duel.challengerWallet === challengerLower &&
        d.duel.playDayUtc === todayUtc &&
        (d.duel.mode === "RANKED_PVP" || d.duel.mode === "RANKED_BOT") &&
        d.duel.outcome === "CHALLENGER_WIN",
    );

    const resolution = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId,
      mode: resolvedMode,
      challenger: { wallet: challengerLower, isBot: false, cards: challengerCards },
      defender: { wallet: defenderLower, isBot: defenderIsBot, cards: defenderCards },
    });

    const ratingCalc = computeSeasonalChallengerRating({
      mode: resolvedMode,
      outcome: resolution.outcome,
      ratingBefore,
      defenderRating,
      defenderTotalStars: resolution.combatLog.defenderTotalStars,
      rankedMatchesSettledToday: rankedSettledToday,
      usesLoaner,
    });

    const xpCalc = computeDuelMatchXp({
      mode: resolvedMode,
      outcome: resolution.outcome,
      rankedMatchesSettledToday: rankedSettledToday,
      hasRankedWinToday,
      usesLoaner,
    });

    const compactDay = todayUtc.replace(/-/g, "");
    const duelId = `duel_${compactDay}_${randomBytes(6).toString("hex")}`;
    const nowIso = new Date(nowMs).toISOString();

    const duel: DuelRecordDTO = {
      duelId,
      seasonId,
      mode: resolvedMode,
      rulesVersion: resolution.rulesVersion,
      playDayUtc: todayUtc,
      challengerWallet: challengerLower,
      defenderWallet: defenderLower,
      defenderIsBot,
      usesLoaner,
      challengerDeckHash,
      defenderDeckHash,
      offerId,
      outcome: resolution.outcome,
      tieBreakerUsed: resolution.tieBreakerUsed,
      challengerLaneWins: resolution.combatLog.challengerLaneWins,
      defenderLaneWins: resolution.combatLog.defenderLaneWins,
      challengerTotalPower: resolution.combatLog.challengerTotalPower,
      defenderTotalPower: resolution.combatLog.defenderTotalPower,
      ratingBefore: ratingCalc.ratingBefore,
      ratingAfter: ratingCalc.ratingAfter,
      rawRatingDelta: ratingCalc.rawDelta,
      ratingDelta: ratingCalc.actualDelta,
      ratingApplied: ratingCalc.ratingApplied,
      ratingCapped: ratingCalc.ratingCapped,
      ratingCapReason: ratingCalc.capReason,
      xpAwarded: xpCalc.xpAwarded,
      inputSnapshot: resolution.inputSnapshot as unknown as Record<string, unknown>,
      combatLog: resolution.combatLog as unknown as Record<string, unknown>,
      resultSha256: resolution.resultSha256,
      createdAt: nowIso,
    };

    this.duels.unshift({ duel, idempotencyKey: cleanIdemKey });
    this.duelById.set(duelId, duel);
    if (cleanIdemKey) this.idemIndex.set(`${challengerLower}:${cleanIdemKey}`, duel);
    if (offerId) this.consumedOffers.add(offerId);

    let finalChalStanding = chalStandingExisting
      ? this.toStandingDto(chalStandingExisting)
      : {
          seasonId,
          wallet: challengerLower,
          rating: STARTING_RATING,
          peakRating: STARTING_RATING,
          tier: computeDuelTier(STARTING_RATING),
          wins: 0,
          losses: 0,
          draws: 0,
          defensesWon: 0,
          winStreak: 0,
          bestWinStreak: 0,
          lastDuelAt: null,
        };

    if (isRankedCounted) {
      const chalStanding = this.getOrCreateStanding(seasonId, challengerLower);
      chalStanding.rating = ratingCalc.ratingAfter;
      chalStanding.peakRating = Math.max(chalStanding.peakRating, ratingCalc.ratingAfter);
      if (resolution.outcome === "CHALLENGER_WIN") {
        chalStanding.wins += 1;
        chalStanding.winStreak += 1;
        chalStanding.bestWinStreak = Math.max(chalStanding.bestWinStreak, chalStanding.winStreak);
      } else if (resolution.outcome === "DEFENDER_WIN") {
        chalStanding.losses += 1;
        chalStanding.winStreak = 0;
      } else {
        chalStanding.draws += 1;
        chalStanding.winStreak = 0;
      }
      chalStanding.lastDuelAt = nowIso;
      finalChalStanding = this.toStandingDto(chalStanding);

      if (resolvedMode === "RANKED_PVP" && resolution.outcome === "DEFENDER_WIN") {
        const defStanding = this.getOrCreateStanding(seasonId, defenderLower);
        defStanding.defensesWon += 1;
      }

      const keys = buildDuelProgressionIdempotencyKeys(duelId);
      this.ctx.appendProgressionEvent({
        wallet: challengerLower,
        eventType: "DUEL_PLAYED",
        entityId: duelId,
        xpDelta: xpCalc.xpAwarded,
        idempotencyKey: keys.playedKey,
        payload: {
          mode: resolvedMode,
          outcome: resolution.outcome,
          defenderWallet: defenderLower,
          xpCapped: xpCalc.xpCapped,
        },
        createdAt: nowIso,
      });
      if (resolution.outcome === "CHALLENGER_WIN") {
        this.ctx.appendProgressionEvent({
          wallet: challengerLower,
          eventType: "DUEL_WON",
          entityId: duelId,
          xpDelta: 0,
          idempotencyKey: keys.wonKey,
          payload: { mode: resolvedMode, defenderWallet: defenderLower },
          createdAt: nowIso,
        });
      }
    }

    const nextSettled = isRankedCounted ? rankedSettledToday + 1 : rankedSettledToday;
    return {
      duel,
      idempotentReplay: false,
      standing: finalChalStanding,
      dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - nextSettled),
      dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - nextSettled),
      deckAdvisorHint: buildDeckAdvisorHint(resolution),
    };
  }

  private countRankedSettledToday(walletLower: string, playDayUtc: string): number {
    return this.duels.filter(
      (d) =>
        d.duel.challengerWallet === walletLower &&
        d.duel.playDayUtc === playDayUtc &&
        (d.duel.mode === "RANKED_PVP" || d.duel.mode === "RANKED_BOT"),
    ).length;
  }

  getDuelDetail(duelId: string): DuelRecordDTO | null {
    return this.duelById.get(String(duelId || "").trim()) || null;
  }

  listDuels(params: { wallet?: string; limit?: number; includePractice?: boolean }): DuelRecordDTO[] {
    const res = this.listDuelsPage({
      wallet: params.wallet,
      limit: Math.min(Math.max(1, Number(params.limit) || 20), 50),
      offset: 0,
      includePractice: params.includePractice,
    });
    return res.duels;
  }

  listDuelsPage(params: {
    wallet?: string;
    mode?: "ALL" | "RANKED" | "PRACTICE";
    includePractice?: boolean;
    limit: number;
    offset: number;
  }): {
    duels: DuelRecordDTO[];
    total: number;
    dailySummary?: DuelDailySummaryDTO;
  } {
    const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 10)), 50);
    const safeOffset = Math.max(0, Math.floor(params.offset || 0));
    const cleanWallet = params.wallet ? params.wallet.trim().toLowerCase() : null;
    const includePractice = Boolean(params.includePractice);
    const modeFilter = params.mode === "RANKED" || params.mode === "PRACTICE" ? params.mode : "ALL";
    const matching: DuelRecordDTO[] = [];
    for (const entry of this.duels) {
      const d = entry.duel;
      if (cleanWallet && d.challengerWallet !== cleanWallet && d.defenderWallet !== cleanWallet) continue;
      if (!includePractice || modeFilter === "RANKED") {
        if (d.mode !== "RANKED_PVP" && d.mode !== "RANKED_BOT") continue;
      } else if (modeFilter === "PRACTICE") {
        if (d.mode !== "PRACTICE") continue;
      }
      matching.push(d);
    }

    let dailySummary: DuelDailySummaryDTO | undefined;
    if (cleanWallet && includePractice) {
      const todayUtc = formatUtcDay(this.ctx.getNow());
      const rankedSettledToday = this.countRankedSettledToday(cleanWallet, todayUtc);
      dailySummary = {
        playDayUtc: todayUtc,
        rankedSettledToday,
        dailyXpDuelsRemaining: Math.max(0, DAILY_DUEL_MATCH_XP_CAP - rankedSettledToday),
        dailyRatingDuelsRemaining: Math.max(0, DAILY_RANKED_RATING_DUEL_CAP - rankedSettledToday),
      };
    }

    return {
      duels: matching.slice(safeOffset, safeOffset + safeLimit),
      total: matching.length,
      ...(dailySummary ? { dailySummary } : {}),
    };
  }

  verifyDuelById(duelId: string): ReplayVerificationResult | null {
    const row = this.getDuelDetail(duelId);
    if (!row) return null;
    return verifyReplayConsistency({
      rulesVersion: row.rulesVersion,
      inputSnapshot: row.inputSnapshot as unknown as DuelInputSnapshot,
      combatLog: row.combatLog as unknown as DuelCombatLog,
      outcome: row.outcome,
      tieBreakerUsed: row.tieBreakerUsed,
      resultSha256: row.resultSha256,
    });
  }

  private getSortedStandingsForSeason(seasonId: string): StoredStandingRecord[] {
    return Array.from(this.standings.values())
      .filter((s) => s.seasonId === seasonId && s.wins + s.losses + s.draws + s.defensesWon > 0)
      .sort((a, b) => b.rating - a.rating || b.wins - a.wins || a.wallet.localeCompare(b.wallet));
  }

  getDuelStandings(params?: { seasonId?: string; limit?: number }): DuelStandingDTO[] {
    const res = this.getDuelStandingsPage({
      seasonId: params?.seasonId,
      limit: Math.min(Math.max(1, Number(params?.limit) || 50), 100),
      offset: 0,
    });
    return res.standings;
  }

  getDuelStandingsPage(params: {
    seasonId?: string;
    limit: number;
    offset: number;
  }): { standings: DuelStandingDTO[]; total: number } {
    const seasonId = String(params.seasonId || DEFAULT_DUEL_SEASON_ID).trim() || DEFAULT_DUEL_SEASON_ID;
    const safeLimit = Math.min(Math.max(1, Math.floor(params.limit || 10)), 100);
    const safeOffset = Math.max(0, Math.floor(params.offset || 0));
    const rows = this.getSortedStandingsForSeason(seasonId);
    return {
      total: rows.length,
      standings: rows.slice(safeOffset, safeOffset + safeLimit).map((r, idx) => ({
        ...this.toStandingDto(r),
        rank: safeOffset + idx + 1,
      })),
    };
  }

  getDuelStandingForWallet(params: { seasonId?: string; wallet: string }): DuelStandingDTO | null {
    const seasonId = String(params.seasonId || DEFAULT_DUEL_SEASON_ID).trim() || DEFAULT_DUEL_SEASON_ID;
    const walletLower = params.wallet.trim().toLowerCase();
    const rows = this.getSortedStandingsForSeason(seasonId);
    const idx = rows.findIndex((r) => r.wallet === walletLower);
    if (idx < 0) return null;
    return {
      ...this.toStandingDto(rows[idx]),
      rank: idx + 1,
    };
  }

  getAllSeasonStandingWallets(seasonId = DEFAULT_DUEL_SEASON_ID): Map<string, StoredStandingRecord> {
    const map = new Map<string, StoredStandingRecord>();
    for (const row of this.standings.values()) {
      if (
        row.seasonId === seasonId &&
        row.wallet !== HOUSE_BOT_WALLET &&
        row.wins + row.losses + row.draws + row.defensesWon > 0
      ) {
        map.set(row.wallet, row);
      }
    }
    return map;
  }

  getShowcaseDuelProfile(targetLower: string): PublicShowcaseDuelProfileDTO | null {
    const clean = targetLower.trim().toLowerCase();
    const st = this.standings.get(`${DEFAULT_DUEL_SEASON_ID}:${clean}`);
    const recent = this.duels
      .map((e) => e.duel)
      .filter(
        (d) =>
          (d.mode === "RANKED_PVP" || d.mode === "RANKED_BOT") &&
          (d.challengerWallet === clean || d.defenderWallet === clean),
      )
      .slice(0, 5);

    if (!st && recent.length === 0) return null;
    const rating = st?.rating ?? STARTING_RATING;
    return {
      seasonId: st?.seasonId || DEFAULT_DUEL_SEASON_ID,
      rating,
      peakRating: st?.peakRating ?? STARTING_RATING,
      tier: computeDuelTier(rating),
      wins: st?.wins ?? 0,
      losses: st?.losses ?? 0,
      draws: st?.draws ?? 0,
      defensesWon: st?.defensesWon ?? 0,
      winStreak: st?.winStreak ?? 0,
      bestWinStreak: st?.bestWinStreak ?? 0,
      recentDuels: recent.map((d) => {
        const isChallenger = d.challengerWallet === clean;
        return {
          duelId: d.duelId,
          mode: d.mode as "RANKED_PVP" | "RANKED_BOT",
          outcome: d.outcome,
          role: isChallenger ? "CHALLENGER" : "DEFENDER",
          opponentWallet: isChallenger ? d.defenderWallet : d.challengerWallet,
          opponentIsBot: d.defenderIsBot,
          ratingDelta: isChallenger ? d.ratingDelta : 0,
          challengerLaneWins: d.challengerLaneWins,
          defenderLaneWins: d.defenderLaneWins,
          createdAt: d.createdAt,
        };
      }),
    };
  }

  getRankedDuelActivityEvents(limit = 50): ActivityEventDTO[] {
    return this.duels
      .map((e) => e.duel)
      .filter((d) => d.mode === "RANKED_PVP" || d.mode === "RANKED_BOT")
      .slice(0, limit)
      .map((d) => {
        const score = `(${d.challengerLaneWins}–${d.defenderLaneWins})`;
        const title =
          d.outcome === "CHALLENGER_WIN"
            ? `Won 3-Slab Deck Duel ${score}`
            : d.outcome === "DEFENDER_WIN"
              ? `Lost 3-Slab Deck Duel ${score}`
              : `Drew 3-Slab Deck Duel ${score}`;
        const deltaStr = d.ratingDelta > 0 ? `+${d.ratingDelta}` : String(d.ratingDelta);
        const subtitle = `${d.defenderIsBot ? "Ranked vs House Bot" : "Ranked PvP"} • Rating ${deltaStr} • ${d.rulesVersion}`;
        return {
          activityId: `act_duel_${d.duelId}`,
          kind: "DUEL_SETTLED",
          category: "duels",
          actorWallet: d.challengerWallet,
          counterpartyWallet: d.defenderWallet,
          title,
          subtitle,
          amountUsdc: null,
          primaryCardInstanceId: null,
          referenceId: d.duelId,
          walrusBlobId: null,
          createdAt: d.createdAt,
        };
      });
  }
}
