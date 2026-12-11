import { describe, expect, it } from "bun:test";
import { createHash } from "node:crypto";
import { P0_COLLECTIONS, type RarityTier } from "../src/catalog/cards.js";
import {
  BOT_RATING_CAP,
  buildCardSnapshotFromCatalog,
  buildDeckAdvisorHint,
  buildDuelProgressionIdempotencyKeys,
  buildHouseBotDeck,
  buildPartialIntelPreview,
  buildStarterLoanerDeck,
  canonicalSerializeDuel,
  CATALOG_COMBAT_CARD_MAP,
  CATALOG_COMBAT_CARDS,
  computeBinderMasteryBonus,
  computeDuelMatchXp,
  computeDuelTier,
  computeGradeBonus,
  computeLowCardUnderdogBonus,
  computeRankedPairCooldownKey,
  computeSeasonalChallengerRating,
  DECK_DUEL_CANONICAL_VERSION,
  DECK_DUEL_HASH_ALGORITHM,
  DECK_DUEL_RULES_VERSION,
  DUEL_VERIFICATION_LABEL,
  getCatalogCombatCard,
  getCatalogFactionSummary,
  resolveDeckDuelV2,
  sha256Utf8Hex,
  STAR_COST_BY_RARITY,
  validateDeckComposition,
  verifyReplayConsistency,
  type DeckCardValidationInput,
  type DuelDeckCardSnapshot,
  type DuelInputSnapshot,
} from "../src/services/deckDuelEngine.js";

const ALICE_WALLET = "0x1111111111111111111111111111111111111111";
const BOB_WALLET = "0x2222222222222222222222222222222222222222";
const HOUSE_BOT_WALLET = "0x000000000000000000000000000000000000b075";

function makeCard(
  defId: string,
  instanceId: string,
  opts?: {
    mastery?: number;
    fundingSource?: DuelDeckCardSnapshot["fundingSource"];
    isLoaner?: boolean;
  },
): DuelDeckCardSnapshot {
  return buildCardSnapshotFromCatalog({
    cardInstanceId: instanceId,
    cardDefinitionId: defId,
    binderMasteryBonus: opts?.mastery ?? 0,
    fundingSource: opts?.fundingSource ?? "REAL_USDC",
    isLoaner: opts?.isLoaner ?? false,
  });
}

function makeValidationCard(
  defId: string,
  instanceId: string,
  overrides?: Partial<DeckCardValidationInput>,
): DeckCardValidationInput {
  const cat = getCatalogCombatCard(defId);
  return {
    cardInstanceId: instanceId,
    cardDefinitionId: cat.cardDefinitionId,
    collectionId: cat.collectionId,
    rarity: cat.rarity,
    grade: cat.grade,
    ownershipState: "OWNED",
    fundingSource: cat.collectionId === "daily_capsule" ? "FREE_DAILY" : "REAL_USDC",
    mintStatus: "NONE",
    isLoaner: false,
    binderMasteryBonus: 0,
    ...overrides,
  };
}

describe("Deck Duel v2 Engine (Phase 3A)", () => {
  it("maps all 57 catalog cards with exact 19/19/19 combat faction and 7/7/7 high-star symmetry", () => {
    const summary = getCatalogFactionSummary();
    expect(summary.totalCards).toBe(57);
    expect(CATALOG_COMBAT_CARDS.length).toBe(57);
    expect(CATALOG_COMBAT_CARD_MAP.size).toBe(57);
    expect(summary.factionCounts).toEqual({
      spark: 19,
      nova: 19,
      sovereign: 19,
    });
    expect(summary.highStarCounts).toEqual({
      spark: 7,
      nova: 7,
      sovereign: 7,
    });
  });

  it("computes Binder Set Mastery integers and enforces 0 mastery for grail_vault", () => {
    const sparkTotal = P0_COLLECTIONS.find((c) => c.collectionId === "spark")!.totalCards;
    expect(sparkTotal).toBe(15);
    expect(computeBinderMasteryBonus("spark", 3)).toBe(0); // 20%
    expect(computeBinderMasteryBonus("spark", 4)).toBe(3); // 26.7% >= 25%
    expect(computeBinderMasteryBonus("spark", 7)).toBe(3); // 46.7%
    expect(computeBinderMasteryBonus("spark", 8)).toBe(6); // 53.3% >= 50%

    expect(computeBinderMasteryBonus("daily_capsule", 3)).toBe(0);
    expect(computeBinderMasteryBonus("daily_capsule", 4)).toBe(3);
    expect(computeBinderMasteryBonus("daily_capsule", 8)).toBe(6);

    expect(computeBinderMasteryBonus("grail_vault", 6)).toBe(0);
  });

  it("validates deck composition rules, 10-star cap, duplicate blocks, FREE_DAILY allowance, and Loaner restrictions", () => {
    // 1. Valid 3/3 FREE_DAILY deck in RANKED_PVP
    const dailyDeck = [
      makeValidationCard("daily-c1", "inst_d1"),
      makeValidationCard("daily-r1", "inst_d2"),
      makeValidationCard("daily-e1", "inst_d3"),
    ];
    const dailyRes = validateDeckComposition(dailyDeck, { mode: "RANKED_PVP" });
    expect(dailyRes.valid).toBe(true);
    expect(dailyRes.totalStars).toBe(8); // 1 + 3 + 4
    expect(dailyRes.synergy?.kind).toBe("TRI_FACTION");

    // 2. MINTED_ONCHAIN but still OWNED in Vault is eligible
    const mintedOwned = [
      makeValidationCard("spark-c1", "inst_m1", { mintStatus: "MINTED_ONCHAIN", ownershipState: "OWNED" }),
      makeValidationCard("nova-c1", "inst_m2"),
      makeValidationCard("sov-c1", "inst_m3"),
    ];
    expect(validateDeckComposition(mintedOwned, { mode: "RANKED_PVP" }).valid).toBe(true);

    // 3. Wrong deck size (<3 and >3)
    expect(validateDeckComposition(dailyDeck.slice(0, 2), { mode: "RANKED_PVP" }).valid).toBe(false);
    expect(
      validateDeckComposition(
        [...dailyDeck, makeValidationCard("spark-c1", "inst_extra")],
        { mode: "RANKED_PVP" },
      ).valid,
    ).toBe(false);

    // 4. Duplicate cardInstanceId
    expect(
      validateDeckComposition(
        [
          makeValidationCard("spark-c1", "same_id"),
          makeValidationCard("nova-c1", "same_id"),
          makeValidationCard("sov-c1", "other_id"),
        ],
        { mode: "RANKED_PVP" },
      ).valid,
    ).toBe(false);

    // 5. Duplicate cardDefinitionId
    expect(
      validateDeckComposition(
        [
          makeValidationCard("spark-c1", "inst_1"),
          makeValidationCard("spark-c1", "inst_2"),
          makeValidationCard("sov-c1", "inst_3"),
        ],
        { mode: "RANKED_PVP" },
      ).valid,
    ).toBe(false);

    // 6. Star cap violation (>10 stars: two mythics + uncommon = 12*)
    const overStars = validateDeckComposition(
      [
        makeValidationCard("spark-m2", "inst_s1"),
        makeValidationCard("nova-m2", "inst_s2"),
        makeValidationCard("sov-u1", "inst_s3"),
      ],
      { mode: "RANKED_PVP" },
    );
    expect(overStars.valid).toBe(false);
    expect(overStars.totalStars).toBe(12);
    expect(overStars.errors.some((e) => e.includes("exceeds maximum budget"))).toBe(true);

    // 7. Forbidden funding sources & non-OWNED states
    expect(
      validateDeckComposition(
        [
          makeValidationCard("spark-c1", "inst_sp", { fundingSource: "SPONSORED_DEMO" }),
          makeValidationCard("nova-c1", "inst_ok1"),
          makeValidationCard("sov-c1", "inst_ok2"),
        ],
        { mode: "PRACTICE" },
      ).valid,
    ).toBe(false);

    expect(
      validateDeckComposition(
        [
          makeValidationCard("spark-c1", "inst_bot", { fundingSource: "HOUSE_BOT" }),
          makeValidationCard("nova-c1", "inst_ok1"),
          makeValidationCard("sov-c1", "inst_ok2"),
        ],
        { mode: "RANKED_PVP", allowHouseBotFunding: false },
      ).valid,
    ).toBe(false);

    for (const badState of [
      "BUYBACK_PENDING",
      "BOUGHT_BACK",
      "WITHDRAW_PENDING",
      "WITHDRAWN",
      "TRADE_PENDING",
    ] as const) {
      expect(
        validateDeckComposition(
          [
            makeValidationCard("spark-c1", "inst_bad", { ownershipState: badState }),
            makeValidationCard("nova-c1", "inst_ok1"),
            makeValidationCard("sov-c1", "inst_ok2"),
          ],
          { mode: "RANKED_PVP" },
        ).valid,
      ).toBe(false);
    }

    // 8. Starter Loaner Slabs: accepted in PRACTICE only, rejected in RANKED_PVP & RANKED_BOT
    const loanerDeck = buildStarterLoanerDeck([makeValidationCard("spark-c1", "inst_owned_1")]);
    expect(loanerDeck.length).toBe(3);
    expect(loanerDeck[0].isLoaner).toBe(false);
    expect(loanerDeck[1].isLoaner).toBe(true);
    expect(loanerDeck[2].isLoaner).toBe(true);
    expect(new Set(loanerDeck.map((c) => c.cardDefinitionId)).size).toBe(3);

    const loanerValInputs: DeckCardValidationInput[] = loanerDeck.map((c) => ({
      cardInstanceId: c.cardInstanceId,
      cardDefinitionId: c.cardDefinitionId,
      collectionId: c.collectionId,
      rarity: c.rarity,
      grade: c.grade,
      ownershipState: "OWNED",
      fundingSource: c.fundingSource,
      isLoaner: c.isLoaner,
      binderMasteryBonus: c.binderMasteryBonus,
    }));
    expect(validateDeckComposition(loanerValInputs, { mode: "PRACTICE" }).valid).toBe(true);
    expect(validateDeckComposition(loanerValInputs, { mode: "RANKED_PVP" }).valid).toBe(false);
    expect(validateDeckComposition(loanerValInputs, { mode: "RANKED_BOT" }).valid).toBe(false);
  });

  it("is 100% deterministic over 100 repeated runs and covers all 4 tie-breaker tiers", () => {
    const baseInput: DuelInputSnapshot = {
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [
          makeCard("spark-u2", "c1", { mastery: 3 }),
          makeCard("sov-r2", "c2", { mastery: 3 }),
          makeCard("daily-r1", "c3", { mastery: 0, fundingSource: "FREE_DAILY" }),
        ],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [
          makeCard("nova-e1", "d1"),
          makeCard("spark-c1", "d2", { mastery: 6 }),
          makeCard("vault-kraken-1", "d3"),
        ],
      },
    };

    const baseline = resolveDeckDuelV2(baseInput);
    expect(baseline.tieBreakerUsed).toBe("LANE_WINS");
    for (let i = 0; i < 100; i++) {
      const rerun = resolveDeckDuelV2(baseInput);
      expect(rerun.resultSha256).toBe(baseline.resultSha256);
      expect(rerun.outcome).toBe(baseline.outcome);
      expect(canonicalSerializeDuel(rerun.combatLog)).toBe(canonicalSerializeDuel(baseline.combatLog));
    }

    // Tier 2 tie-breaker: TOTAL_POWER (1 lane won each, 1 lane tied, unequal total power)
    // Equal 5* on both sides so Underdog = 0; L0: Chal wins (mastery 3 -> 117 vs 107), L1: Def wins (104 vs 111), L2: TIE (111 vs 111)
    const totalPowerInput: DuelInputSnapshot = {
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("spark-u2", "a1", { mastery: 3 }), makeCard("nova-c1", "a2"), makeCard("sov-u1", "a3")], // 2+1+2 = 5*
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("spark-c1", "b1"), makeCard("nova-u2", "b2"), makeCard("sov-u3", "b3")], // 1+2+2 = 5*
      },
    };
    const tpRes = resolveDeckDuelV2(totalPowerInput);
    expect(tpRes.combatLog.challengerLaneWins).toBe(1);
    expect(tpRes.combatLog.defenderLaneWins).toBe(1);
    expect(tpRes.tieBreakerUsed).toBe("TOTAL_POWER");
    expect(tpRes.outcome).toBe("CHALLENGER_WIN");

    // Tier 3 tie-breaker: HIGHEST_LANE (equal 7* both sides -> 0 Underdog, 1-1-1, sum 345 vs 345, max 127 vs 122)
    const highestLaneInput: DuelInputSnapshot = {
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [
          makeCard("spark-c1", "h1"),
          makeCard("nova-e3", "h2", { mastery: 6 }),
          makeCard("sov-u1", "h3"),
        ], // 1+4+2 = 7* -> [107, 127, 111] = 345
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [
          makeCard("spark-c3", "hb1"),
          makeCard("nova-r2", "hb2"),
          makeCard("sov-r2", "hb3", { mastery: 6 }),
        ], // 1+3+3 = 7* -> [107, 116, 122] = 345
      },
    };
    const hlRes = resolveDeckDuelV2(highestLaneInput);
    expect(hlRes.combatLog.challengerLaneWins).toBe(1);
    expect(hlRes.combatLog.defenderLaneWins).toBe(1);
    expect(hlRes.combatLog.challengerTotalPower).toBe(hlRes.combatLog.defenderTotalPower);
    expect(hlRes.tieBreakerUsed).toBe("HIGHEST_LANE");
    expect(hlRes.outcome).toBe("CHALLENGER_WIN");

    // Tier 4 tie-breaker: EXACT_DRAW (mirror card equivalents -> identical lane wins, total, highest)
    const exactDrawInput: DuelInputSnapshot = {
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("spark-c1", "e1"), makeCard("nova-c1", "e2"), makeCard("sov-c1", "e3")],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("spark-c3", "ed1"), makeCard("nova-c3", "ed2"), makeCard("sov-c3", "ed3")],
      },
    };
    const drawRes = resolveDeckDuelV2(exactDrawInput);
    expect(drawRes.tieBreakerUsed).toBe("EXACT_DRAW");
    expect(drawRes.outcome).toBe("DRAW");
  });

  it("verifies all 6 lane permutations of a deck apply lane roles cleanly without Low-Card Underdog exploits", () => {
    const baseDeck = [
      makeCard("spark-c1", "p1"), // common (1*) -> gets +3 in Lane 0 (Vanguard) + Underdog if < oppStars
      makeCard("nova-r2", "p2"),  // rare (3*)   -> 0 Vanguard, 0 Underdog
      makeCard("sov-e2", "p3"),   // epic (4*)   -> 0 Vanguard, 0 Underdog
    ]; // total = 8*
    const defenderDeck: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
      makeCard("nova-r2", "od1"),  // 3*
      makeCard("sov-e1", "od2"),   // 4*
      makeCard("spark-r2", "od3"), // 3*
    ]; // total = 10* -> diff = +2* -> Low-Card bonus = min(4, 2*2) = +4 ONLY on spark-c1 (common)!

    const perms = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];

    const seenShas = new Set<string>();
    const lane0CardIds = new Set<string>();

    for (const perm of perms) {
      const ordered: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
        baseDeck[perm[0]],
        baseDeck[perm[1]],
        baseDeck[perm[2]],
      ];
      const res = resolveDeckDuelV2({
        rulesVersion: DECK_DUEL_RULES_VERSION,
        seasonId: "S1",
        mode: "RANKED_PVP",
        challenger: { wallet: ALICE_WALLET, isBot: false, cards: ordered },
        defender: { wallet: BOB_WALLET, isBot: false, cards: defenderDeck },
      });

      seenShas.add(res.resultSha256);
      lane0CardIds.add(ordered[0].cardDefinitionId);

      // Verify Underdog applies ONLY to common/uncommon lane regardless of which slot it sits in
      for (const lane of res.combatLog.lanes) {
        const card = ordered[lane.laneIndex];
        if (card.rarity === "common") {
          expect(lane.challengerUnderdogBonus).toBe(4);
        } else {
          expect(lane.challengerUnderdogBonus).toBe(0);
        }
        // Vanguard applies ONLY to Lane 0 and ONLY when card is common/uncommon
        if (lane.laneIndex === 0 && (card.rarity === "common" || card.rarity === "uncommon")) {
          expect(lane.challengerVanguardBonus).toBe(3);
        } else {
          expect(lane.challengerVanguardBonus).toBe(0);
        }
        expect(Number.isSafeInteger(lane.challengerFinalPower)).toBe(true);
        expect(lane.challengerFinalPower).toBeGreaterThan(0);
      }
    }

    expect(seenShas.size).toBe(6);
    expect(lane0CardIds.size).toBe(3);
  });

  it("validates Low-Card-Only Underdog across all 64 star matchups (3*..10* x 3*..10*) and blocks the 8* mirror-punt", () => {
    const rarities: RarityTier[] = ["common", "uncommon", "rare", "epic", "mythic"];
    for (let myStars = 3; myStars <= 10; myStars++) {
      for (let oppStars = 3; oppStars <= 10; oppStars++) {
        for (const r of rarities) {
          const bonus = computeLowCardUnderdogBonus(myStars, oppStars, r);
          if (myStars >= oppStars) {
            expect(bonus).toBe(0);
          } else if (r === "rare" || r === "epic" || r === "mythic") {
            expect(bonus).toBe(0);
          } else {
            const expected = Math.min(4, (oppStars - myStars) * 2);
            expect(bonus).toBe(expected);
          }
        }
      }
    }

    // Exact regression check against the 8* mirror-punt found in DRAFT simulation:
    // Under Low-Card-Only Underdog, the Mythic in Lane 2 receives 0 Underdog bonus, so 8* NEVER wins:
    // Case A (even with 8* getting Vanguard +3 on L0): at best DRAW, never beats 10*
    const full10L0 = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("nova-e1", "m10_1"), makeCard("sov-c2", "m10_2"), makeCard("spark-m2", "m10_3")],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("nova-u1", "m8_1"), makeCard("sov-c2", "m8_2"), makeCard("spark-m2", "m8_3")],
      },
    });
    expect(full10L0.outcome).not.toBe("DEFENDER_WIN");
    expect(full10L0.combatLog.lanes[2].defenderUnderdogBonus).toBe(0);

    // Case B (Tactician Lane 1 swap [sov-c2, nova-e1, spark-m2] vs [sov-c2, nova-u1, spark-m2]): 10* strictly WINS
    const full10L1 = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("sov-c2", "m10_2b"), makeCard("nova-e1", "m10_1b"), makeCard("spark-m2", "m10_3b")],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("sov-c2", "m8_2b"), makeCard("nova-u1", "m8_1b"), makeCard("spark-m2", "m8_3b")],
      },
    });
    expect(full10L1.outcome).toBe("CHALLENGER_WIN");
    expect(full10L1.combatLog.lanes[2].defenderUnderdogBonus).toBe(0);
  });

  it("exposes Partial Intel without leaking Lanes 2-3 or private card/FMV metadata", () => {
    const defenderCards: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
      makeCard("nova-e3", "sec_vanguard"),
      makeCard("spark-r2", "sec_hidden_2"),
      makeCard("sov-m1", "sec_hidden_3"),
    ];
    const intel = buildPartialIntelPreview(defenderCards);
    expect(intel.totalStars).toBe(12); // sum of snapshot card stars (test helper directly tests preview)
    expect(intel.factionCounts).toEqual({ spark: 1, nova: 1, sovereign: 1 });
    expect(intel.revealedVanguard.cardDefinitionId).toBe("nova-e3");
    expect(JSON.stringify(intel)).not.toContain("sec_hidden_2");
    expect(JSON.stringify(intel)).not.toContain("sec_hidden_3");
    expect(JSON.stringify(intel)).not.toContain("spark-r2");
    expect(JSON.stringify(intel)).not.toContain("sov-m1");
    expect(JSON.stringify(intel)).not.toContain("fmv");

    // Demonstrate lane assignment sensitivity: countering known L1 Nova with Spark vs L1 Sovereign
    const chalCounterL1 = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("spark-r3", "a1"), makeCard("sov-c1", "a2"), makeCard("nova-u2", "a3")],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("nova-e3", "d1"), makeCard("spark-r2", "d2"), makeCard("sov-u1", "d3")],
      },
    });
    const chalWrongL1 = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [makeCard("sov-c1", "a2"), makeCard("spark-r3", "a1"), makeCard("nova-u2", "a3")],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [makeCard("nova-e3", "d1"), makeCard("spark-r2", "d2"), makeCard("sov-u1", "d3")],
      },
    });
    expect(chalCounterL1.combatLog.lanes[0].factionRelation).toBe("ADVANTAGE");
    expect(chalWrongL1.combatLog.lanes[0].factionRelation).toBe("DISADVANTAGE");
    expect(chalCounterL1.outcome).not.toBe(chalWrongL1.outcome);
  });

  it("matches fixed SHA-256 canonical serialization test vectors and detects any tampering cleanly", () => {
    // 1. Hardcoded SHA-256 test vectors (UTF-8, key order invariance, array order sensitivity, -0->0, null vs undefined)
    const objUnordered = { z: 10, a: null, ignored: undefined, m: ["Arc × Walrus · Thẻ Đấu", 0, -0, true] };
    const canonical1 = canonicalSerializeDuel(objUnordered);
    expect(canonical1).toBe('{"a":null,"m":["Arc × Walrus · Thẻ Đấu",0,0,true],"z":10}');
    const expectedHash1 = "9e4a159702b3757275f5679aec0d8cc63983a831134e2abfdc5af354c0d13781";
    expect(sha256Utf8Hex(canonical1)).toBe(expectedHash1);

    // Same keys reordered produces identical hardcoded hash
    const objReordered = { m: ["Arc × Walrus · Thẻ Đấu", -0, 0, true], a: null, z: 10 };
    expect(sha256Utf8Hex(canonicalSerializeDuel(objReordered))).toBe(expectedHash1);

    // Array order changed produces distinct hardcoded hash
    const objArraySwapped = { a: null, z: 10, m: [0, "Arc × Walrus · Thẻ Đấu", 0, true] };
    expect(sha256Utf8Hex(canonicalSerializeDuel(objArraySwapped))).toBe(
      "d991c029f7f028a0e39821d5a794cb3e502c334bb228a132c3ae7db1684c5dca",
    );

    // Null vs undefined produces different canonical string & hash
    const cWithNull = canonicalSerializeDuel({ k: null, x: 1 });
    const cWithUndefined = canonicalSerializeDuel({ k: undefined, x: 1 });
    expect(cWithNull).toBe('{"k":null,"x":1}');
    expect(cWithUndefined).toBe('{"x":1}');
    expect(sha256Utf8Hex(cWithNull)).not.toBe(sha256Utf8Hex(cWithUndefined));

    // Reject non-integer floats, NaN, Infinity, Date, bigint
    expect(() => canonicalSerializeDuel({ power: 1.5 })).toThrow();
    expect(() => canonicalSerializeDuel({ power: Number.NaN })).toThrow();
    expect(() => canonicalSerializeDuel({ power: Number.POSITIVE_INFINITY })).toThrow();
    expect(() => canonicalSerializeDuel({ ts: new Date() })).toThrow();
    expect(() => canonicalSerializeDuel({ big: 10n })).toThrow();
    expect(() => canonicalSerializeDuel([1, undefined])).toThrow();

    // 2. End-to-end Golden Duel SHA-256 vector
    const goldenInput: DuelInputSnapshot = {
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: {
        wallet: ALICE_WALLET,
        isBot: false,
        cards: [
          makeCard("spark-u2", "inst_c_1", { mastery: 3 }),
          makeCard("sov-r2", "inst_c_2", { mastery: 3 }),
          makeCard("daily-r1", "inst_c_3", { mastery: 0, fundingSource: "FREE_DAILY" }),
        ],
      },
      defender: {
        wallet: BOB_WALLET,
        isBot: false,
        cards: [
          makeCard("nova-e1", "inst_d_1"),
          makeCard("spark-c1", "inst_d_2", { mastery: 6 }),
          makeCard("vault-kraken-1", "inst_d_3"),
        ],
      },
    };

    const golden = resolveDeckDuelV2(goldenInput);
    expect(golden.canonicalVersion).toBe(DECK_DUEL_CANONICAL_VERSION);
    expect(golden.hashAlgorithm).toBe(DECK_DUEL_HASH_ALGORITHM);
    expect(golden.outcome).toBe("CHALLENGER_WIN");
    expect(golden.tieBreakerUsed).toBe("LANE_WINS");
    expect(golden.combatLog.challengerLaneWins).toBe(3);
    expect(golden.combatLog.defenderLaneWins).toBe(0);
    expect(golden.combatLog.challengerTotalPower).toBe(433);
    expect(golden.combatLog.defenderTotalPower).toBe(331);
    expect(golden.resultSha256).toBe(
      "4f28d431797831e51c859aa557922a44e1fa3a32c797f57893d4c29a49c6a26d",
    );

    const verified = verifyReplayConsistency(golden);
    expect(verified.consistent).toBe(true);
    expect(verified.verificationLabel).toBe(DUEL_VERIFICATION_LABEL);
    expect(verified.disclaimer.toLowerCase()).toContain("does not prove immutable storage");
    expect(verified.disclaimer.toLowerCase()).not.toContain("provably fair");

    // Independent Node crypto check matches directly
    const manualDigest = createHash("sha256")
      .update(
        Buffer.from(
          canonicalSerializeDuel({
            canonicalVersion: DECK_DUEL_CANONICAL_VERSION,
            hashAlgorithm: DECK_DUEL_HASH_ALGORITHM,
            rulesVersion: golden.rulesVersion,
            inputSnapshot: golden.inputSnapshot,
            combatLog: golden.combatLog,
            outcome: golden.outcome,
            tieBreakerUsed: golden.tieBreakerUsed,
          }),
          "utf8",
        ),
      )
      .digest("hex");
    expect(manualDigest).toBe(golden.resultSha256);

    // Tampering any field must fail Replay Consistency Verification
    expect(verifyReplayConsistency({ ...golden, resultSha256: "0".repeat(64) }).consistent).toBe(false);
    expect(verifyReplayConsistency({ ...golden, outcome: "DRAW" }).consistent).toBe(false);
    expect(verifyReplayConsistency({ ...golden, tieBreakerUsed: "TOTAL_POWER" }).consistent).toBe(false);
    expect(verifyReplayConsistency({ ...golden, rulesVersion: "deck_duel_v999" }).consistent).toBe(false);
    // Prototype-chain rulesVersion names must NOT resolve as engine runners
    expect(verifyReplayConsistency({ ...golden, rulesVersion: "toString" }).consistent).toBe(false);
    expect(verifyReplayConsistency({ ...golden, rulesVersion: "constructor" }).consistent).toBe(false);

    const tamperedLog = structuredClone(golden.combatLog);
    tamperedLog.challengerTotalPower += 1;
    expect(verifyReplayConsistency({ ...golden, combatLog: tamperedLog }).consistent).toBe(false);

    // Non-serializable combatLog must return structured failure cleanly rather than throwing
    const circularLog = structuredClone(golden.combatLog) as unknown as Record<string, unknown>;
    circularLog.selfRef = circularLog;
    const malformedRes = verifyReplayConsistency({
      ...golden,
      combatLog: circularLog as unknown as typeof golden.combatLog,
    });
    expect(malformedRes.consistent).toBe(false);
    expect(malformedRes.reason).toContain("INVALID_COMBAT_LOG");

    // Injected extra/non-canonical fields in inputSnapshot must fail INPUT_SNAPSHOT_MISMATCH
    const tamperedExtraSnap = {
      ...structuredClone(golden.inputSnapshot),
      injectedAuditField: "tamper",
    } as unknown as typeof golden.inputSnapshot;
    const extraFieldRes = verifyReplayConsistency({ ...golden, inputSnapshot: tamperedExtraSnap });
    expect(extraFieldRes.consistent).toBe(false);
    expect(extraFieldRes.reason).toContain("INPUT_SNAPSHOT_MISMATCH");

    const tamperedSnapshot = structuredClone(golden.inputSnapshot);
    tamperedSnapshot.challenger.cards[0].binderMasteryBonus = 6;
    expect(verifyReplayConsistency({ ...golden, inputSnapshot: tamperedSnapshot }).consistent).toBe(false);
  });

  it("enforces XP caps strictly by settled Ranked matches (not xp_awarded > 0) and isolates Practice/Loaner", () => {
    // 6 settled Ranked matches in 1 UTC day
    let rankedSettled = 0;
    let hasWin = false;
    const outcomes: Array<"CHALLENGER_WIN" | "DEFENDER_WIN" | "DRAW"> = [
      "DEFENDER_WIN",  // #1 -> 5 XP, Rating applied
      "CHALLENGER_WIN",// #2 -> 15 + 10 First Win = 25 XP, Rating applied
      "CHALLENGER_WIN",// #3 -> 15 XP (no 2nd First Win!), Rating applied
      "CHALLENGER_WIN",// #4 -> 0 XP (Match XP cap!), STILL counts as settled Ranked #4 -> Rating applied!
      "DRAW",          // #5 -> 0 XP, STILL counts as settled Ranked #5 -> Rating applied!
      "CHALLENGER_WIN",// #6 -> 0 XP AND Rating capped (DAILY_RATING_CAP)!
    ];

    const xpResults = [];
    const ratingResults = [];
    for (const outcome of outcomes) {
      const xpRes = computeDuelMatchXp({
        mode: "RANKED_PVP",
        outcome,
        rankedMatchesSettledToday: rankedSettled,
        hasRankedWinToday: hasWin,
      });
      const rRes = computeSeasonalChallengerRating({
        mode: "RANKED_PVP",
        outcome,
        ratingBefore: 1000,
        defenderRating: 1000,
        defenderTotalStars: 9,
        rankedMatchesSettledToday: rankedSettled,
      });
      xpResults.push(xpRes);
      ratingResults.push(rRes);
      rankedSettled += 1;
      if (outcome === "CHALLENGER_WIN") hasWin = true;
    }

    expect(xpResults.map((x) => x.xpAwarded)).toEqual([5, 25, 15, 0, 0, 0]);
    expect(xpResults[1].firstWinBonusXp).toBe(10);
    expect(xpResults[2].firstWinBonusXp).toBe(0);
    expect(xpResults[3].xpCapped).toBe(true);
    expect(xpResults[3].countsTowardDailyCaps).toBe(true);
    expect(xpResults[3].countsTowardMissions).toBe(true);

    // Match #4 (which had 0 XP) MUST still consume the 4th Ranked Rating slot, and #6 must be capped
    expect(ratingResults[3].ratingApplied).toBe(true);
    expect(ratingResults[4].ratingApplied).toBe(true);
    expect(ratingResults[5].ratingApplied).toBe(false);
    expect(ratingResults[5].ratingCapped).toBe(true);
    expect(ratingResults[5].capReason).toBe("DAILY_RATING_CAP");
    expect(ratingResults[5].actualDelta).toBe(0);

    // Practice & Loaner award 0 XP, 0 Rating, 0 Missions
    for (const mode of ["PRACTICE", "RANKED_PVP"] as const) {
      const practiceXp = computeDuelMatchXp({
        mode,
        outcome: "CHALLENGER_WIN",
        rankedMatchesSettledToday: 0,
        hasRankedWinToday: false,
        usesLoaner: mode === "RANKED_PVP" ? true : false,
      });
      const practiceRating = computeSeasonalChallengerRating({
        mode,
        outcome: "CHALLENGER_WIN",
        ratingBefore: 1000,
        defenderRating: 1000,
        defenderTotalStars: 9,
        rankedMatchesSettledToday: 0,
        usesLoaner: mode === "RANKED_PVP" ? true : false,
      });
      expect(practiceXp.xpAwarded).toBe(0);
      expect(practiceXp.countsTowardDailyCaps).toBe(false);
      expect(practiceXp.countsTowardMissions).toBe(false);
      expect(practiceRating.ratingApplied).toBe(false);
      expect(practiceRating.actualDelta).toBe(0);
    }
  });

  it("clamps Seasonal Challenger Rating using actualDelta (including 1099 -> 1100 Bot cap) and low-star dummy caps", () => {
    // Exact 1099 -> 1100 Bot clamping test
    const bot1099 = computeSeasonalChallengerRating({
      mode: "RANKED_BOT",
      outcome: "CHALLENGER_WIN",
      ratingBefore: 1099,
      defenderRating: 1100,
      defenderTotalStars: 9,
      rankedMatchesSettledToday: 0,
    });
    expect(bot1099.kFactor).toBe(12);
    expect(bot1099.rawDelta).toBe(6);
    expect(bot1099.ratingAfter).toBe(BOT_RATING_CAP);
    expect(bot1099.actualDelta).toBe(1);
    expect(bot1099.ratingCapped).toBe(true);
    expect(bot1099.capReason).toBe("BOT_RATING_CAP");

    // At 1100 vs Bot, rating gains are blocked
    const bot1100 = computeSeasonalChallengerRating({
      mode: "RANKED_BOT",
      outcome: "CHALLENGER_WIN",
      ratingBefore: 1100,
      defenderRating: 1200,
      defenderTotalStars: 10,
      rankedMatchesSettledToday: 0,
    });
    expect(bot1100.ratingApplied).toBe(false);
    expect(bot1100.actualDelta).toBe(0);
    expect(bot1100.ratingAfter).toBe(1100);
    expect(bot1100.capReason).toBe("BOT_RATING_CAP");

    // PvP symmetric-formula expectation checks (equal, underdog, favorite)
    expect(
      computeSeasonalChallengerRating({
        mode: "RANKED_PVP",
        outcome: "CHALLENGER_WIN",
        ratingBefore: 1200,
        defenderRating: 1200,
        defenderTotalStars: 9,
        rankedMatchesSettledToday: 0,
      }).actualDelta,
    ).toBe(12);

    expect(
      computeSeasonalChallengerRating({
        mode: "RANKED_PVP",
        outcome: "CHALLENGER_WIN",
        ratingBefore: 1000,
        defenderRating: 1200,
        defenderTotalStars: 9,
        rankedMatchesSettledToday: 0,
      }).actualDelta,
    ).toBe(16);

    expect(
      computeSeasonalChallengerRating({
        mode: "RANKED_PVP",
        outcome: "DEFENDER_WIN",
        ratingBefore: 1200,
        defenderRating: 1000,
        defenderTotalStars: 9,
        rankedMatchesSettledToday: 0,
      }).actualDelta,
    ).toBe(-17);

    // Low-star dummy opponent cap (< 5 stars when challenger >= 1150)
    const dummyCap = computeSeasonalChallengerRating({
      mode: "RANKED_PVP",
      outcome: "CHALLENGER_WIN",
      ratingBefore: 1200,
      defenderRating: 1200,
      defenderTotalStars: 3,
      rankedMatchesSettledToday: 0,
    });
    expect(dummyCap.rawDelta).toBe(12);
    expect(dummyCap.actualDelta).toBe(2);
    expect(dummyCap.ratingCapped).toBe(true);
    expect(dummyCap.capReason).toBe("LOW_STAR_OPPONENT_CAP");

    // Global floor clamp at 600
    const floorClamp = computeSeasonalChallengerRating({
      mode: "RANKED_PVP",
      outcome: "DEFENDER_WIN",
      ratingBefore: 605,
      defenderRating: 600,
      defenderTotalStars: 8,
      rankedMatchesSettledToday: 0,
    });
    expect(floorClamp.ratingAfter).toBe(600);
    expect(floorClamp.actualDelta).toBe(-5);
    expect(floorClamp.ratingCapped).toBe(true);
    expect(floorClamp.capReason).toBe("GLOBAL_BOUNDS");

    expect(computeDuelTier(1049)).toBe("BRONZE");
    expect(computeDuelTier(1050)).toBe("SILVER");
    expect(computeDuelTier(1150)).toBe("GOLD");
    expect(computeDuelTier(1300)).toBe("OBSIDIAN");
    expect(computeDuelTier(1500)).toBe("SOVEREIGN");
  });

  it("produces deck-hash-independent pair cooldown keys, supports reciprocal matches, and binds progression keys to duelId", () => {
    const k1 = computeRankedPairCooldownKey("S1", ALICE_WALLET, BOB_WALLET, "2026-12-10");
    const k1Upper = computeRankedPairCooldownKey("S1", ALICE_WALLET.toUpperCase(), BOB_WALLET, "2026-12-10");
    const reciprocalKey = computeRankedPairCooldownKey("S1", BOB_WALLET, ALICE_WALLET, "2026-12-10");

    expect(k1).toBe("S1:0x1111111111111111111111111111111111111111:0x2222222222222222222222222222222222222222:2026-12-10");
    expect(k1Upper).toBe(k1); // changing deck hashes does not alter cooldown key
    expect(reciprocalKey).not.toBe(k1); // directed Alice->Bob vs Bob->Alice

    // Reciprocal sequential duel resolution keeps Challenger-only ratings & independent duel IDs
    const aliceDeck: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
      makeCard("spark-u1", "rec_a1"),
      makeCard("nova-r2", "rec_a2"),
      makeCard("sov-e1", "rec_a3"),
    ];
    const bobDeck: [DuelDeckCardSnapshot, DuelDeckCardSnapshot, DuelDeckCardSnapshot] = [
      makeCard("nova-u2", "rec_b1"),
      makeCard("sov-r1", "rec_b2"),
      makeCard("spark-e2", "rec_b3"),
    ];

    const aliceVsBob = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: { wallet: ALICE_WALLET, isBot: false, cards: aliceDeck },
      defender: { wallet: BOB_WALLET, isBot: false, cards: bobDeck },
    });
    const bobVsAlice = resolveDeckDuelV2({
      rulesVersion: DECK_DUEL_RULES_VERSION,
      seasonId: "S1",
      mode: "RANKED_PVP",
      challenger: { wallet: BOB_WALLET, isBot: false, cards: bobDeck },
      defender: { wallet: ALICE_WALLET, isBot: false, cards: aliceDeck },
    });

    // Exact inverse outcome on mirrored lanes (Alice wins iff Bob loses as challenger, Draw iff Draw)
    if (aliceVsBob.outcome === "CHALLENGER_WIN") {
      expect(bobVsAlice.outcome).toBe("DEFENDER_WIN");
    } else if (aliceVsBob.outcome === "DEFENDER_WIN") {
      expect(bobVsAlice.outcome).toBe("CHALLENGER_WIN");
    } else {
      expect(bobVsAlice.outcome).toBe("DRAW");
    }

    const keysA = buildDuelProgressionIdempotencyKeys("duel_001");
    const keysB = buildDuelProgressionIdempotencyKeys("duel_002");
    expect(keysA).toEqual({ playedKey: "duel_played:duel_001", wonKey: "duel_won:duel_001" });
    expect(keysB).not.toEqual(keysA);

    const hint = buildDeckAdvisorHint(aliceVsBob);
    expect(typeof hint).toBe("string");
    expect(hint.length).toBeGreaterThan(15);

    // Ensure House Bot wallet works when allowHouseBotFunding = true and star map sums match 1..5
    const botDeck = buildHouseBotDeck(1050, "check_bot_01");
    expect(
      validateDeckComposition(
        botDeck.map((c) => ({
          cardInstanceId: c.cardInstanceId,
          cardDefinitionId: c.cardDefinitionId,
          collectionId: c.collectionId,
          rarity: c.rarity,
          grade: c.grade,
          ownershipState: "OWNED",
          fundingSource: "HOUSE_BOT",
        })),
        { mode: "RANKED_BOT", allowHouseBotFunding: true },
      ).valid,
    ).toBe(true);
    expect(HOUSE_BOT_WALLET.length).toBe(42);
    expect(STAR_COST_BY_RARITY.common).toBe(1);
    expect(STAR_COST_BY_RARITY.mythic).toBe(5);
  });
});
