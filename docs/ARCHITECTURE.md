<p align="left">
  <img src="assets/sealpack-logo.png" alt="SealPack Logo" width="72" />
</p>

# SealPack Architecture & Security Model

This document describes the cryptographic fairness guarantees, economic isolation rules, PostgreSQL transactional guarantees, ERC-721 custody state machine, and authentication architecture used in **SealPack**.

---

## 1. Provably Fair Pre-Sealing & Entropy Selection

### Pack Pools (`100 slots` per batch)
1. When a machine (`spark`, `nova`, or `sovereign`) initializes or restocks, `generateMachinePool()` expands its 100-slot card template distribution, Fisher–Yates shuffles it using `crypto.randomInt`, assigns a fresh `128-bit` random `salt` per slot, computes each leaf `slotCommitment`:
   ```text
   slotCommitment = sha256("sealpack.slot.v1:" + poolId + ":" + slotIndex + ":" + canonicalCardJson + ":" + salt)
   ```
   and builds a pool Merkle root (`merkleRoot`).
2. Before any pack is sold, `sealPoolToWalrus()` seals the deck via **Morse** onto **Walrus Testnet** (`rev 0`) inside the `pack-pools` collection (`sealpack-gacha-vault`).
3. On pack purchase:
   - An inbound Arc Testnet USDC tx is verified on-chain (or sponsored in authenticated `demoSponsored` mode), and its lowercase `txHash` is recorded in `sealpack_used_tx_hashes`.
   - `selectVerifiableSlot()` computes `entropy = sha256(txHash : blockHash : poolId : slotIndex)` to pick uniformly from unconsumed slots (`slot.claimed === false`).
   - Only the pulled slot's `salt` and `card` are revealed (`verifySlotCommitment` verifies exact equality against `slotCommitment`), keeping remaining unpulled slots hidden while allowing live dynamic rarity/EV updates.
4. Reveal receipts (`sealpack.pull-receipt.v1` / combo receipts) are staged locally with deterministic `receiptContentSha256` and asynchronously published by `OutboxWorker` (`ANCHOR_WALRUS_REVEAL`). Live proof verification (`GET /api/verify/:pullId`) independently downloads the blob from the Walrus Aggregator and confirms `actualSha256 === expectedSha256` + `sealedBeforePayment`.

### Crowd-Funded Grail Vault (`rev 0` → `rev 1`)
- A Mythic Grail crate is created via `createGrailVaultState()`, hashed with a random secret salt, and sealed on Walrus via Morse (`rev 0`) before contributions open.
- `redactGrailVault()` strips `prizeCard` and `salt` from all public responses while `status === "SEALED"`, returning only `maskedPrize` (`estimatedFmvUsdc` + `secretCommitment`).
- Contributors deposit Arc Testnet USDC into the active crate. Each contribution is locked with `SELECT ... FROM sealpack_vaults WHERE vault_id = $1 AND is_active = TRUE FOR UPDATE` inside `saveVaultContributionSql()`.
- Once `fundedUsdc >= targetUsdc`, deterministic weighted entropy (`sha256(lastTxHash : blockHash : vaultId : totalScaled)`) selects the winner proportionally to contribution amount, reveals the crate (`status = "REVEALED"`), dual-writes the `VAULT_GRAIL` card instance, and enqueues `ANCHOR_WALRUS_VAULT_REVEAL` to publish the `rev 1` reveal on Walrus via Morse (`revealEntryDirect`).
- Rotating to the next crate (`rotateVaultSql`) acquires `pg_advisory_xact_lock(hashtext('sealpack_vaults_active_rotation'))` before `FOR UPDATE` so concurrent `resetVault` calls under PostgreSQL `READ COMMITTED` cannot observe 0 rows and attempt duplicate active vault inserts. Non-winner non-admin callers are subject to a 15-second cooldown after reveal.

---

## 2. Fail-Closed Economic Isolation (`Migration 007`)

To prevent free testnet actions (`SPONSORED_DEMO`), server bots (`HOUSE_BOT`), or unverified pre-migration records (`UNKNOWN_LEGACY`) from draining real USDC treasury liquidity:

- **Battle Lobby Provenance (`sealpack_battles.funding_mode`):**
  - Strictly `REAL_USDC | SPONSORED_DEMO | UNKNOWN_LEGACY`.
  - Pre-payment checks in `createBattle()` and `joinBattle()` validate `txHash` vs `demoSponsored` against the DB lobby's `funding_mode` **before** contacting Arc RPC or sponsored demo issuers. `UNKNOWN_LEGACY` lobbies refuse all joins.
- **Per-Card Provenance (`sealpack_card_instances.funding_source`):**
  - Strictly `REAL_USDC | SPONSORED_DEMO | HOUSE_BOT | FREE_DAILY | UNKNOWN_LEGACY`.
  - Canonical resolver `resolvePullFundingSource()` in `server/src/services/provenance.ts` enforces:
    1. Explicit persisted `fundingSource` if present.
    2. Explicit sponsored flags (`isDemoSponsored === true` or `arcPayment.sponsored === true`) → `SPONSORED_DEMO`.
    3. Legacy battle pull IDs (`bpull_...`) without explicit provenance → `UNKNOWN_LEGACY`.
    4. Verified real settlement (`arcPayment.sponsored === false && txHash && blockNumber > 0`) → `REAL_USDC`.
    5. Everything else fails closed to `UNKNOWN_LEGACY`.
- **Zero Value Leakage Across Features:**
  - `HOUSE_BOT` cards (from bot battle seats), `SPONSORED_DEMO` cards, and `FREE_DAILY` cards (Daily Capsule off-chain promo pulls) always carry `buybackRate = 0`, `buybackValueUsdc = 0`.
  - `FREE_DAILY` cards are strictly **soulbound**: blocked from Instant USDC Buyback, ERC-721 mint/withdraw, P2P trades (`createTradeOfferSql`), `collectionScoreV1`, Leaderboard score/FMV, and global `/api/feed`, while remaining eligible (`up to 3/3`) in **3-Slab Deck Duel**.
  - P2P trades (`acceptTradeOfferSql`) and Battle transfers preserve original `funding_source` and `is_demo_sponsored`.
  - Grail Vaults forbid mixing sponsored and real contributions (`saveVaultContributionSql` + `contributeVault`).
  - `reserveBuybackBatchSql` locks cards in sorted ID order (`ORDER BY ci.card_instance_id ASC FOR UPDATE OF ci`) and rejects the entire batch atomically (`0 USDC` paid) if any card does not have `funding_source === 'REAL_USDC'`, `is_demo_sponsored === false`, `buyback_value_usdc > 0`, unexpired 7-day buyback window, and `ownership_state === 'OWNED'`.

---

## 3. PostgreSQL Transactional Ledger & Outbox Pattern

No external network call (Arc RPC, EVM signing, Walrus/Morse upload) ever executes inside an open PostgreSQL transaction:

```text
[TX 1: Reserve]  Lock cards/vaults FOR UPDATE -> check state & provenance -> reserve nonce -> mark PENDING
       │
[Outside TX]     Sign & broadcast Arc transaction / Publish Walrus blob via Morse
       │
[TX 2: Confirm]  Update state to BOUGHT_BACK / MINTED_ONCHAIN / WITHDRAWN + enqueue Outbox follow-up
```

### Monotonic Treasury Nonce Allocator
`allocateTreasuryNonceTx()` (`server/src/db/slabNftSqlRepo.ts`) takes `pg_advisory_xact_lock(hashtext(chainId:fromLower))` across **all** Treasury transaction types (`PAYOUT`, `ERC721_MINT`, `ERC721_WITHDRAW`, `ERC721_BURN`). It allocates `max(onChainPendingNonce, MAX(nonce) + 1)` and allows inserting a parent record via `beforeInsertNonce` (used by `reserveBuybackBatchSql` for `sealpack_payouts` FK ordering). Failed nonces with `tx_hash IS NULL` can be safely recycled, whereas broadcast/ambiguous nonces remain quarantined for reconciliation.

### Transactional Outbox (`OutboxWorker`)
`claimNextOutboxJobSql()` polls `sealpack_outbox_jobs` using `FOR UPDATE SKIP LOCKED` with a 120-second stale-lock recovery lease and exponential backoff up to `DEAD_LETTER`. Supported job types:
- `ANCHOR_WALRUS_REVEAL`
- `ANCHOR_WALRUS_BUYBACK`
- `ANCHOR_WALRUS_BATTLE`
- `ANCHOR_WALRUS_GIFT`
- `ANCHOR_WALRUS_TRADE`
- `ANCHOR_WALRUS_VAULT_REVEAL`
- `RECONCILE_ARC_PAYOUT`
- `MINT_ARC_ERC721`
- `BURN_ARC_ERC721`

---

## 4. Custodial ERC-721 State Machine (`SealPackSlab`)

Database triggers in `005_onchain_nft_schema.ts` and repo guards enforce invariants across `ownership_state` and `mint_status`:

| State / Transition | Guardrails |
| :--- | :--- |
| **`ownership_state`** | `OWNED` → `BUYBACK_PENDING` → `BOUGHT_BACK` (or rollback to `OWNED`)<br>`OWNED` ↔ `TRADE_PENDING` (during open P2P trade escrow)<br>`OWNED` → `WITHDRAW_PENDING` → `WITHDRAWN` (terminal external custody) |
| **`mint_status`** | `NONE` → `MINT_PENDING` → `MINTED_ONCHAIN` (custodied by Treasury vault wallet) |
| **Mint Eligibility** | `reserveSlabMintSql` strictly requires `ownership_state === "OWNED"` (disallowing `TRADE_PENDING`, `BUYBACK_PENDING`, `BOUGHT_BACK`, `WITHDRAWN`). |
| **Withdraw Invariant** | DB trigger requires `mint_status === 'MINTED_ONCHAIN'` and non-null `erc721_token_id` + `withdraw_tx_hash` before transitioning to `WITHDRAWN`. |
| **Buyback Burn** | Buying back a `MINTED_ONCHAIN` card transitions ownership to `BOUGHT_BACK` and automatically enqueues `BURN_ARC_ERC721` in the outbox. |

---

## 5. Authentication, Authorization & Rate Limiting

- **EIP-191 Wallet Sessions (`WalletAuthService`):**
  1. `POST /api/auth/nonce` issues a time-limited sign-in challenge nonce.
  2. `POST /api/auth/verify` verifies the wallet's `personal_sign` signature and returns a bearer token stored in `sealpack_wallet_sessions`.
- **Middleware Enforcement (`server/src/index.ts`):**
  - `requireWalletAuth(getTargetWallet, { allowAdminKey, allowPromoSession })`: verifies `Authorization: Bearer <token>` (`401 WALLET_AUTH_REQUIRED` if missing/invalid), verifies wallet match against request target wallet (`403 WALLET_MISMATCH`), optionally rejects Promo Pass sessions (`allowPromoSession: false` → `403 PROMO_SESSION_RESTRICTED` on Retention/Showcase/Deck Duel routes), or accepts `x-admin-key` when enabled.
  - `requireSponsoredAuth(getTargetWallet)`: when `req.body.demoSponsored` is true and `ALLOW_PUBLIC_SPONSORED_DEMO !== "true"` (default `false`), delegates to `requireWalletAuth` so anonymous callers cannot drain sponsored pools or mint cards freely.
  - Creator/owner/admin route checks: `POST /api/battles/:battleId/fill-bots` verifies caller is `battle.creatorWallet`; `POST /api/cards/:cardInstanceId/mint` verifies caller is `card.currentOwnerWallet`; `GET /api/analytics/retention` requires an `SEALPACK_ADMIN_WALLETS` signer or `x-admin-key` (`403 ADMIN_WALLET_REQUIRED`).
- **Bounded Rate Limiters & In-Memory Caches (Single-Instance Assumption):**
  - Sliding-window limiters in `server/src/index.ts` use bounded `maxKeys: 5000` maps per process: `rateLimitAuth` (`20/min`), `rateLimitWrite` (`25/min`), `rateLimitScout` (`20/min`), `rateLimitDailyClaim` (`10/min`), `rateLimitDuelPlay` (`15/min`), `rateLimitRead` (`90/min`), and `rateLimitSponsored` (`6/min` per IP).
  - Read caches (`retentionCache` `60s` TTL and `duelStandingsCache` `30s` TTL, max 64 keys with Ranked settlement invalidation) are also stored in-memory per process. Horizontal autoscaling (>1 API instance) requires backing rate limits and caches with Redis before scaling out.

---

## 6. Gemini AI Pack Scout Architecture

- Configured via `GEMINI_API_KEY` and `resolveGeminiModel(GEMINI_MODEL)`, automatically substituting deprecated `gemini-1.x`/`gemini-2.x` names with `gemini-4-hydrogen`.
- Exposes **6 read-only tools** to Gemini via SSE streaming (`POST /api/ai/scout/chat`):
  1. `get_live_pack_odds_and_ev`
  2. `get_collector_portfolio_and_binder`
  3. `get_grail_vault_status`
  4. `verify_pull_proof` (sanitizes/redacts unopened Grail Vault secrets)
  5. `evaluate_slab_decision` (Hold vs Buyback net economics + binder impact + `fundingSource` eligibility)
  6. `get_live_market_pulse`
- The model has **zero mutation tools**: every state-changing action (ripping packs, buybacks, minting, withdrawing, battles, trades) requires explicit user confirmation and wallet auth in the web UI.

---

## 7. On-Chain Payment Escrow (`SealPackVaultRouter`) & Dual-Network Roadmap

SealPack eliminates direct EOA treasury transfers in favor of [SealPackVaultRouter.sol](../server/contracts/SealPackVaultRouter.sol) (`0xe0c656c83c4e194121ac7379ddb6ab5beff981e1` on Arc Testnet) alongside the audited [SealPackSlab.sol](../server/contracts/SealPackSlab.sol) (`0x05b312154c4763e46934fb1e1e2449833dea5d8f`). See [docs/audit/sealpack-contracts-audit.md](audit/sealpack-contracts-audit.md) for the full internal security review (`262/262` Foundry unit/fuzz/invariant passes, `45/45` Arc Testnet fork checks, Slither `0 High`).

- **1-Tx Escrow & Permissionless Refunds:** Users call `openPack`, `contributeVault`, `createBattle`, `joinBattle`, or `createGiftPack` in a single native Arc USDC transaction (emitting `OrderEscrowed`). Backend fulfillment verifies `OrderEscrowed` on-chain (`verifyInboundPayment`) and calls `settleOrder(orderId, walrusRevealSha256)`. If fulfillment fails or expires, `claimRefund` refunds 100% of locked principal even while the contract is paused.
- **Escrow Isolation & Buyback Caps:** `executeBuyback` and `withdrawSurplus` draw strictly from `availableLiquidityUsdc6` (never `lockedEscrowUsdc6`), bounded by per-pull (`100 USDC` default) and rolling 24h (`1,000 USDC` default) caps.

## 8. Parallel Dual-Network Isolation & Mainnet Roadmap

SealPack eliminates hardcoded chain/explorer/Walrus constants from frontend code via runtime configuration served by `GET /api/config`:

1. **Isolated Server Contexts (`NetworkRuntimeContext`):** `createApp()` maintains dedicated, non-overlapping `testnet` (`5042002`) and `mainnet` (`5042`) service graphs (`ArcUsdcService`, `MorseWalrusService`, `ArcSlabNftService`, `SealPackStore`, `WalletAuthService`), reading separate env vars (`ARC_TESTNET_*` / `TESTNET_DATABASE_URL` vs `ARC_MAINNET_*` / `MAINNET_DATABASE_URL`) so Mainnet never falls back to Testnet RPCs, keys, or databases.
2. **Mainnet Security Audit Gate (`SEALPACK_MAINNET_ENABLED=false`):** Mainnet remains disabled behind `SEALPACK_MAINNET_ENABLED=false` (`503 MAINNET_COMING_SOON` + `Soon` UI badge) until external third-party audit and Mainnet multisig role separation (`DEFAULT_ADMIN_ROLE` / `vaultCustodian` multisig vs isolated `RELAYER_ROLE` / `PAUSER_ROLE`) are completed. Additionally, `demoSponsored: true` is unconditionally blocked on Mainnet (`403 MAINNET_SPONSORED_DISABLED`).
3. **Walrus Mainnet Commitment Support:** Because Walrus Mainnet Seal servers are commercial, `MorseWalrusService` automatically supports both Mysten `MAINNET_SEAL_COMMITTEE` (when `MORSE_MAINNET_SEAL_API_KEY` is supplied) and trustless public SHA-256 commitment pre-seals (`addEntryFromBytes`) paired with configurable `uploadRelay` tips (`MORSE_MAINNET_UPLOAD_RELAY_URL`).

---

## 9. Retention Foundation (Migrations `012`–`013`)

- **Atomic DDL + Cumulative Seed (`server/src/db/migrations/index.ts`):** `runSchemaAndSeedMigrations()` executes DDL migrations (`001`–`014`) and cumulative catalog/mission/cosmetic seed rows inside one advisory-locked PostgreSQL transaction (`DDL_ADVISORY_LOCK_KEY`), preventing schema-without-seed partial states on mid-flight disconnects.
- **Daily Capsule (`sealpack_daily_claims`, `sealpack_daily_streaks`):** `claimDailyFreePackSql` serializes per wallet via `pg_advisory_xact_lock`, derives UTC reset boundaries on Postgres (`NOW() AT TIME ZONE 'UTC'`), enforces 1 claim per UTC day + `Idempotency-Key` replay/`409` conflict semantics, and draws from the `daily_capsule` catalog (`FREE_DAILY`) via server CSPRNG (`offchain_promo_csprng:<claimId>`). UI surfaces explicitly label Daily Capsule pulls as **Off-chain Promo Distribution** (never Walrus pre-sealed proofs).
- **Opt-In Collector Showcase (`sealpack_collector_profiles`) & Read Privacy:** Profiles default to private (`is_public = FALSE`) with DB `CHECK` constraints on `display_name`, `bio`, and `featured_card_ids` (`<= 3` items), re-filter `OWNED` ownership on read, and `GET /api/progression/:wallet` performs zero DB writes.
- **Cohort Retention Telemetry (`GET /api/analytics/retention`):** Admin-only, 60s cached query computing exact UTC D1/D7 cohorts with explicit denominators (`d1EligibleWallets`, `d7EligibleWallets`), Hold Ratio including `WITHDRAWN` / `BUYBACK_PENDING` / `TRADE_PENDING`, and Gift Pack spend attributed strictly to senders.

---

## 10. 3-Slab Deck Duel (`deck_duel_v2`, Migration `014`)

- **Separate Collection-Strategy Domain:** Deck Duel introduces 3 dedicated tables (`sealpack_duel_decks`, `sealpack_duel_standings`, `sealpack_duels`) with full rollback support (`MIGRATION_014_DOWN_SQL`), zero USDC flows, and snapshot-based settlement that leaves Pack Battles, Buyback, P2P Escrow, and ERC-721 custody state machines intact.
- **Pure Deterministic Engine (`server/src/services/deckDuelEngine.ts`):** Integer-only ruleset across all 57 cards (symmetric `19 Spark / 19 Nova / 19 Sovereign` and `7/7/7` high-star distribution):
  - **Deck Rules:** Exactly 3 distinct `card_instance_id`s and `card_definition_id`s, total `<= 10★` star budget, `FREE_DAILY` permitted up to `3/3` (`SPONSORED_DEMO` and `HOUSE_BOT` blocked). Starter Loaner decks are restricted strictly to `PRACTICE` (`0` XP, `0` Rating, `0` Mission progress, enforced at engine, API, and Postgres `chk_duels_loaner_practice_only` levels).
  - **Combat Balance:** Slot roles (`Vanguard`, `Tactician`, `Anchor`), **Low-Card-Only Matchup-Relative Underdog** bonus (`min(2 * (opponentStars - myStars), 4)` granted strictly to Common/Uncommon slabs when facing higher-star decks), Binder Mastery scaling, Synergy, Faction multipliers, and a 4-tier deterministic tie-breaker.
- **Concurrency, Offer Security & Anti-Farming (`server/src/db/deckDuelSqlRepo.ts`):**
  - **Lock Ordering:** Acquires `card_instance_id ASC FOR SHARE` locks inside settlement transactions and revalidates current `OWNED` custody atomically — verified deadlock-free on Neon PostgreSQL against concurrent reciprocal Alice↔Bob matches, Instant Buyback, P2P Trade escrow, and ERC-721 Withdrawals (`D6`).
  - **Match-Offer Signing & Cooldowns:** `GET /api/duels/opponents` requires `is_defense_eligible = TRUE` (explicit consent, default `FALSE`, decoupled from Public Showcase) and reveals **Partial Intel** (Lane 1 only; zero FMV/salt/private metadata). Tokens are HMAC-SHA256 signed with a domain-separated `DECK_DUEL_OFFER_SECRET` (fails closed if unset when `NODE_ENV=production`), single-use consumed in `sealpack_duels`, protected by `Idempotency-Key` replay/`409` conflict, and paired with a deck-hash-independent daily cooldown `(season_id, challenger_wallet, defender_wallet, play_day_utc)`.
  - **Seasonal Challenger Rating & XP Caps:** Only Challengers gain/lose rating (`5` settled Ranked matches/day cap; House Bot rating clamped at `1100` storing `actualDelta`), and Match XP caps at `3` settled Ranked matches/day (counted by settled Ranked rows, never `xp_awarded > 0`).
- **Honest Verification Semantics:** `GET /api/duels/:duelId/verify` performs **Replay Consistency Verification** — recomputing `resolveDeckDuelV2` and SHA-256 over the canonical UTF-8 snapshot and combat log under `rulesVersion = "deck_duel_v2"`. It verifies deterministic consistency between stored snapshot, log, and digest, and explicitly does **not** claim trustless provable fairness or tamper-proof DB storage (future staked tournaments require external commit-reveal or Walrus anchoring).
