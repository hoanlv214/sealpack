# SealPack Staging Release & Rollback Checklist (Phase 1–3)

This checklist covers Staging deployment for **Retention Foundation (Migrations `012`–`013`)** and **3-Slab Deck Duel (`deck_duel_v2`, Migration `014`)**. Do not run destructive migrations against `production` without taking a Neon branch snapshot first.

---

## 1. Pre-Deploy Environment & Secrets Checklist

Verify on Render (`@sealpack/server`) and Vercel (`@sealpack/web`):

- [ ] **`DECK_DUEL_OFFER_SECRET` (CRITICAL):** Set a random secret `>= 32` characters dedicated to Deck Duel HMAC match-offer signing (separate from wallet session auth secrets). Because `render.yaml` sets `NODE_ENV=production`, `deriveOfferHmacKey()` in [deckDuelSqlRepo.ts](../server/src/db/deckDuelSqlRepo.ts#L94-L103) throws immediately if `DECK_DUEL_OFFER_SECRET` is missing.
- [ ] **`DATABASE_URL` (+ optional `DATABASE_URL_UNPOOLED`):** Point to the target Staging / Neon branch connection string (`sslmode=require`).
- [ ] **`SEALPACK_ADMIN_KEY` & `SEALPACK_ADMIN_WALLETS`:** Required for `GET /api/analytics/retention`, Promo Pass administration, and admin triggers.
- [ ] **`ARC_TESTNET_VAULT_ROUTER_CONTRACT` & `ARC_TESTNET_SLAB_ERC721_CONTRACT`:** Verify `0xe0c656c83c4e194121ac7379ddb6ab5beff981e1` and `0x05b312154c4763e46934fb1e1e2449833dea5d8f` match deployed Arc Testnet contracts.
- [ ] **`MORSE_TESTNET_PRIVATE_KEY`, `MORSE_TESTNET_PUBLICATION_ID`, `MORSE_TESTNET_PUBLISHER_CAP_ID`:** Verify valid Sui/Walrus Testnet balances (`SUI` + `WAL`) for pack pools & reveal outbox jobs.
- [ ] **`CORS_ALLOWED_ORIGINS` & `PUBLIC_API_BASE_URL`:** Match exact Vercel frontend URL and Render backend URL.
- [ ] **`SEALPACK_MAINNET_ENABLED=false`:** Keep fail-closed Mainnet gate enabled until third-party audit & multisig handoff.
- [ ] **Single-Instance Topology:** Keep Render web service scaled to `1` instance while `rateLimit*`, `retentionCache` (60s TTL), and `duelStandingsCache` (30s TTL) are stored in-memory per process; add Redis before horizontal autoscaling.

---

## 2. Neon Snapshot, Migration `012`–`014` Rollout & Rollback Plan

### Upgrade Path
1. **Snapshot Neon Branch:** Before starting the updated backend against a persistent database, create a safety backup branch via Neon CLI/Console (`neon branches create --name backup-pre-phase3 --parent <target-branch>`).
2. **Automatic Boot Migration:** On startup, `PostgresRepository.init()` invokes `runSchemaAndSeedMigrations()` ([migrations/index.ts](../server/src/db/migrations/index.ts#L62-L102)), which acquires `pg_advisory_xact_lock` (`DDL_ADVISORY_LOCK_KEY`) and applies DDL (`012`–`014`) + cumulative seed rows (`013_seed`, `014_seed`) inside a **single atomic transaction**.
3. **Verify Schema & Seeds:** Confirm `sealpack_schema_migrations` includes `012`, `013`, `013_seed`, `014`, and `014_seed`, and tables `sealpack_duel_decks`, `sealpack_duel_standings`, `sealpack_duels`, `sealpack_daily_claims`, `sealpack_daily_streaks`, `sealpack_collector_profiles` exist.

### Rollback Plan (Zero Loss of `sealpack_card_instances`)
If an urgent rollback of Phase 3 or Phase 2 schema changes is required:
1. Scale backend down / stop writes briefly so no new duel/retention rows arrive mid-rollback.
2. Execute `MIGRATION_014_DOWN_SQL` from [014_deck_duel.ts](../server/src/db/migrations/014_deck_duel.ts#L181-L260) inside `BEGIN ... COMMIT` (drops `sealpack_duels`, `sealpack_duel_standings`, `sealpack_duel_decks`, cleans `014` missions/cosmetics/events, restores prior `CHECK` constraints, and removes `'014'` / `'014_seed'` without touching `sealpack_card_instances`).
3. If also rolling back Migration `013`, execute `MIGRATION_013_DOWN_SQL` from [013_retention_hardening.ts](../server/src/db/migrations/013_retention_hardening.ts#L66-L73) inside `BEGIN ... COMMIT`, then redeploy the prior application revision.

---

## 3. Post-Deploy Live Smoke-Test Checklist (Desktop + Mobile)

Because E2E tests ran offline against `testServer.mjs` and ephemeral Neon branches were deleted after Phase 3E rehearsal, run these live checks immediately after Staging deployment:

- [ ] **Config & Health:** `GET /api/config` (`mainnet.enabled === false`) and `GET /api/health` (`ok: true`, Arc + Morse connected, Postgres healthy).
- [ ] **Daily Capsule (`FREE_DAILY`):** Claim daily card as authenticated wallet; reload page -> UI shows claimed status & UTC countdown; inspect card modal/Verify -> explicitly displays **Off-chain Promo Distribution** disclosure (no Instant Buyback button, no ERC-721 Mint/Withdraw button).
- [ ] **Collector Showcase Privacy:** With a fresh wallet, confirm `GET /api/showcase/<wallet>` returns `404 SHOWCASE_PRIVATE`, `GET /api/duels?wallet=<wallet>` returns `403 DUEL_HISTORY_PRIVATE`, and non-owner `GET /api/collection/<wallet>` omits historical sold/withdrawn cards. Toggle Showcase public with featured owned cards -> profile & `duelProfile` (Ranked only) render cleanly.
- [ ] **3-Slab Deck Duel — Loaner Practice:** On a wallet without 3 owned cards, launch a **Starter Loaner Practice** duel -> settles with `0` XP / `0` Rating / `0` Daily Mission progress; `GET /api/duels?wallet=<wallet>` as a third party still hides `PRACTICE` rows and `GET /api/duels/<duelId>` returns `403 DUEL_PRIVATE`.
- [ ] **3-Slab Deck Duel — Deck Builder, Defense Consent & Ranked:** Build a `<= 10★` deck of 3 distinct cards (testing at least one `FREE_DAILY` card); confirm `isDefenseEligible` starts **OFF** (`FALSE`), opt in explicitly ("Allow others to challenge my Defense Deck"), settle a Ranked match, open the **Replay Consistency Verification** modal (`verified: true`, no "provably fair" claim), check Leaderboard `sortBy=duels`, and check Activity Feed `category=duels`.
- [ ] **Ownership Invalidation Check:** Put 1 saved deck slot into Buyback, P2P Escrow, or Withdraw -> Deck Builder displays invalid-slot alert and Ranked/Practice play rejects with `CHALLENGER_DECK_INVALIDATED`.
- [ ] **Admin Retention Telemetry:** Confirm `GET /api/analytics/retention` returns `403 ADMIN_WALLET_REQUIRED` for a regular wallet and returns exact `d1EligibleWallets` / `d7EligibleWallets` telemetry with `x-admin-key` or Admin Wallet Bearer.
- [ ] **Mobile (`390x844`):** Verify Daily Capsule, Showcase settings, Deck Builder, Arena, Leaderboard, and Live Feed fit cleanly with zero horizontal overflow.

---

## 4. Suggested Clean Git Commit Batches

Review `git status` before committing (`web/SEALPACK_ Spark, Nova, Sovereign.png` is an unreferenced `2.67 MB` image in `web/` — keep or delete before committing).

1. **Commit 1 — Retention Foundation (`Phase 1–2`):**
   ```powershell
   git add server/src/db/migrations/012_retention_foundation.ts server/src/db/migrations/013_retention_hardening.ts server/src/db/retentionSqlRepo.ts server/src/db/progressionSqlRepo.ts server/src/db/sqlHelpers.ts server/src/catalog/cards.ts server/src/services/progression.ts server/tests/retentionFoundation.test.ts server/tests/retentionFoundation.dev.test.mjs web/src/components/DailyCapsuleBanner.tsx web/src/components/ShowcaseSettingsCard.tsx web/src/components/CollectorShowcasePage.tsx web/src/components/LegalDocumentPage.tsx web/src/components/RulesGuideBox.tsx web/src/components/AppFooter.tsx web/src/config/legalContent.ts web/e2e/retention.spec.ts
   ```
2. **Commit 2 — 3-Slab Deck Duel (`Phase 3A–3E`):**
   ```powershell
   git add server/src/services/deckDuelEngine.ts server/src/db/migrations/014_deck_duel.ts server/src/db/migrations/index.ts server/src/db/deckDuelSqlRepo.ts server/src/db/jsonDeckDuelHelper.ts server/src/db/jsonLedgerRepo.ts server/src/db/battlesSqlRepo.ts server/src/db/socialSqlRepo.ts server/src/db/ledgerSqlRepo.ts server/src/db/slabNftSqlRepo.ts server/src/db/repository.ts server/src/db/types.ts server/src/services/store.ts server/src/index.ts server/tests/deckDuelEngine.test.ts server/tests/deckDuelHttp.test.ts server/tests/deckDuelBalance.sim.ts server/tests/deckDuel.dev.test.mjs server/tests/*.dev.test.mjs web/src/utils/deckDuelHelpers.ts web/src/components/DeckBuilderPanel.tsx web/src/components/DeckDuelArenaPanel.tsx web/src/components/DeckDuelReplayModal.tsx web/src/components/DeckDuelView.tsx web/src/App.tsx web/src/services/api.ts web/src/config/navigation.ts web/src/styles/index.css web/e2e/deckDuel.spec.ts web/e2e/testServer.mjs web/playwright.config.ts web/package.json bun.lock
   ```
   *(Plus remaining modified UI/modal disclosure components in `web/src/components/*` and `web/src/config/reownAppKit.ts`.)*
3. **Commit 3 — Release Prep, `.gitignore`, Env Template & Docs:**
   ```powershell
   git add .gitignore .env.example README.md docs/API.md docs/ARCHITECTURE.md docs/STAGING_CHECKLIST.md
   ```
