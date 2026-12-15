<p align="center">
  <img src="docs/assets/sealpack-logo.png" alt="SealPack Logo" width="120" />
</p>

<h1 align="center">SealPack — Provably Fair Sealed Gacha, Pack Battles &amp; On-Chain Slab Vault</h1>

<p align="center">
  <a href="https://sealpack.vercel.app"><strong>Live App</strong></a> ·
  <a href="https://sealpack-api.onrender.com/api/config"><strong>Live API</strong></a> ·
  <a href="docs/ARCHITECTURE.md"><strong>Architecture</strong></a> ·
  <a href="docs/API.md"><strong>API Reference</strong></a>
</p>

**SealPack** is a provably fair digital trading-card gacha, battle arena, and collector exchange powered by **Arc Testnet** (unified USDC escrow + custodial ERC-721 slabs) and **Walrus Mainnet via Morse** (pre-sealed commitment storage & reveal proofs).

Every 100-slot pack pool and Crowd-Funded Grail Vault crate is shuffled, salted, commitment-hashed, and Seal-encrypted on Walrus (`rev 0`) **before** any pack is purchased. Cards are revealed and anchored (`rev 1`) only after verified Arc settlement, backed by a PostgreSQL transactional ledger + outbox worker with fail-closed economic isolation.

---

## Key Capabilities

- **Pre-Sealed Machine Pools (`Walrus · Morse Seal rev 0`):** Three 100-slot machines — **Spark** (`$0.10 USDC`, `90%` buyback), **Nova** (`$0.25 USDC`, `90%` buyback), and **Sovereign** (`$0.50 USDC`, `92%` buyback) — with deterministic live odds recalculation as slots are drawn. Supports single and combo (`1x` / `3x` / `5x`) opens with optional **Turbo Auto-Buyback**.
- **Two-Way Arc Testnet USDC Settlement via `SealPackVaultRouter`:** Players pay in **1 transaction** directly into the audited [SealPackVaultRouter.sol](server/contracts/SealPackVaultRouter.sol) escrow contract (supports native Arc USDC & ERC-20 `0x3600...0000` on Arc's unified balance pool). Orders enforce replay protection (`sealpack_used_tx_hashes`), permissionless timeout refunds (`claimRefund` even while paused), and **Instant Buyback (`90%–92% FMV`)** within a 7-day window bounded by strict available-liquidity isolation plus single-tx and 24h caps.
- **Strict Economic Isolation (`P0.1`):** Every card tracks authoritative `funding_source` (`REAL_USDC`, `SPONSORED_DEMO`, `HOUSE_BOT`, `UNKNOWN_LEGACY`). Real USDC buyback is strictly restricted to verified `REAL_USDC` cards, even under P2P swaps or row-level tampering attempts.
- **Audited Custodial Arc ERC-721 Graded Slabs (`SealPackSlab`):** Hardened with 2-step custodian handoff (`setVaultCustodian` / `acceptVaultCustodian`), `Pausable`, `ReentrancyGuard`, ERC-4906 metadata events, burned-card replay protection, and `safeWithdrawToWallet` for smart-contract wallets. Revealed cards enqueue custodial on-chain ERC-721 minting (`MINT_ARC_ERC721`), support permanent collector withdrawal (`WITHDRAW_PENDING -> WITHDRAWN`), and automatically enqueue on-chain burn on real USDC buyback (`BURN_ARC_ERC721`).
- **Crowd-Funded Grail Vault:** Multiple players pool USDC contributions toward a shared Mythic Grail crate pre-sealed on Walrus (`rev 0`). At 100% funded, deterministic entropy selects a weighted winner and unseals the crate on Walrus (`rev 1`), protected against mixed real/sponsored funding and concurrent rotation races.
- **Pack Battles & Collector Leaderboard:** Winner-takes-all `1V1`, `3P`, and `4P` duels (`HIGHEST_FMV` or `LOWEST_FMV` Crazy Mode) with instant House Bot fills (`creator`-only), strict lobby funding isolation, and live `Score v1` / XP / wins leaderboards.
- **Social Exchange, Set Binder & Missions:** Sealed **Gift Packs** (`1x`/`3x`/`5x` to recipient wallets), atomic **P2P Card Swaps** with `TRADE_PENDING` escrow locks, Set Binder completion bonuses, daily/weekly/milestone Missions, unlockable Cosmetics (Frames & Badges), and a **Unified Activity Feed**.
- **Retention Foundation (`Daily Capsule` & `Collector Showcase`):** Daily free `FREE_DAILY` pull on server UTC reset (honestly disclosed as off-chain server CSPRNG promo distribution; strictly soulbound with zero buyback, P2P, ERC-721, Score v1, or feed leakage), streak tracking with `Idempotency-Key` retry protection, and opt-in **Collector Showcase** (private by default, max 3 featured owned cards, read-only privacy).
- **3-Slab Deck Duel (`deck_duel_v2`):** Lightweight, zero-USDC async collection-strategy duel where owned Binder cards (including up to `3/3 FREE_DAILY` slabs) battle across 3 lanes under a `10★` star budget cap and Low-Card Underdog bonus. Features Starter Loaner Practice, opt-in Ghost PvP Defense (`DEFAULT FALSE`), deterministic House Bot, **Seasonal Challenger Rating**, and SHA-256 **Replay Consistency Verification**.
- **Read-Only Gemini AI Pack Scout:** Powered by Gemini (`gemini-4-hydrogen` default via Interactions API SSE streaming) with 6 deterministic read-only tools for EV analysis, Hold-vs-Buyback math, Grail Vault share math, and cryptographic proof verification.
- **Modular 2-Level Web Shell & Zero-Hardcode Dual-Network Architecture:** Collapsible navigation sidebar (`208px` expanded / `56px` collapsed with hover tooltips), dynamic top module tabs (`Gacha`, `Vault`, `Exchange`, `Explorer`), runtime chain discovery via `GET /api/config` + per-request `X-SealPack-Network` routing (zero hardcoded RPCs/chain IDs in frontend code), Reown AppKit + Wagmi wallet integration, and EIP-191 signed sessions.
- **Mainnet Security Gate (`Coming Soon`):** Isolated `mainnet` configuration (`Chain ID 5042`, `rpc.mainnet.arc.io`, `explorer.arc.io`, Walrus/Morse Mainnet with `uploadRelay` + public SHA-256 commitment support) is pre-wired behind `SEALPACK_MAINNET_ENABLED=false`, returning `503 MAINNET_COMING_SOON` until the `SealPackSlab.sol` smart contract security audit completes.

---

## Live Artifacts (Arc Testnet + Walrus Mainnet via Morse)

| Artifact | Network / Target | Identifier / Address |
| :--- | :--- | :--- |
| **Arc Testnet USDC** | Arc Testnet (`Chain ID 5042002`) | `0x3600000000000000000000000000000000000000` |
| **SealPackVaultRouter (Escrow + Buyback)** | Arc Testnet | `0xe0c656c83c4e194121ac7379ddb6ab5beff981e1` |
| **SealPackSlab ERC-721 (Audited)** | Arc Testnet | `0x05b312154c4763e46934fb1e1e2449833dea5d8f` |
| **SealPack Relayer / Vault Custodian** | Arc Testnet | `0xf5987818EBBEe812EB730B6a395d66e664412cf5` |
| **Morse dCMS Mainnet Publication (`sealpack-gacha-vault-mainnet`)** | Sui Mainnet + Walrus Mainnet | `0x4f2e35dbf5cfad86f4be9b8135237a067a8be1b8eb8b1b0c743561f5acbcafdc` |
| **Morse `pack-pools` `#0` (`Nova Pack Pool`)** | Walrus Mainnet Blob | `CX8xp-Mep-Sy1KgJVElFFAbIFn7bRPWbsyYcLziXlnI` |
| **Morse `pack-pools` `#1` (`Sovereign Pack Pool`)** | Walrus Mainnet Blob | `ur17fA8vSvjn93w73TISQKT82ZqSNwV7PotX82bdmaI` |
| **Morse `pack-pools` `#2` (`Spark Pack Pool`)** | Walrus Mainnet Blob | `36fbk9jk5H9L4fsCaZHMkDrrLgGcsFifZyjVK3mZUZY` |
| **Morse `grail-vaults` `#0` (`Active Grail Vault Crate`)** | Walrus Mainnet Blob | `kb5rIxjj99gKJBWnIsuCjAoJpVPExRAsteYSw8v00eU` |
| **Morse `pack-pulls` `#6` / `#7` / `#8` (Live Reveal & Buyback Proofs)** | Walrus Mainnet Blobs | `Q8N3jgenkseFroYUP9uO0QtD7a2fdrQV80e0x6wRt8Q` · `g774v5aiS8MYrepuzUbyQBJDAUgu4jTF1pxjMJ0YZQE` · `9-8Dddc7WSZsTp3P6u1Zot1HfQ8Qm3jpEee84rwlAD8` |

---

## System Architecture

```mermaid
flowchart LR
  UI["Web App (React + Vite + Reown AppKit)"] -->|"REST + SSE + EIP-191 Auth"| API["Express API (server/src/index.ts)"]
  API --> Store["SealPackStore (store.ts)"]
  Store --> Guards["Guards & Provenance (paymentGuards / provenance)"]
  Store --> Repo["PostgresRepository / JsonFileRepository"]
  Repo --> PG["Neon PostgreSQL Ledger & Outbox"]
  Outbox["OutboxWorker (Transactional Async)"] --> PG
  Outbox -->|"Publish / Reveal + SHA-256"| Walrus["Walrus Mainnet via Morse SDK"]
  Outbox -->|"ERC-721 Mint / Burn / Payout Reconcile"| Arc["Arc Testnet RPC (USDC + SealPackSlab)"]
  API --> Scout["GeminiScoutService (Read-Only SSE Tools)"] --> Gemini["Google Gemini Interactions API"]
```

Deep-dive documentation:
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Provenance isolation, concurrency locking, PostgreSQL Outbox, ERC-721 state machine, Retention Foundation, 3-Slab Deck Duel, and auth model.
- [docs/API.md](docs/API.md) — Complete REST & SSE endpoint reference, auth requirements, and payloads.
- [docs/STAGING_CHECKLIST.md](docs/STAGING_CHECKLIST.md) — Pre-deploy secrets, Migration `012`–`014` rollout/rollback plan, live smoke tests, and commit batching.
- [docs/ECONOMICS_PUBLIC_SPEC.md](docs/ECONOMICS_PUBLIC_SPEC.md) — Public Arc Mainnet 500-slot catalog specs (odds, Cash Buyback RTP), measured Arc/Sui on-chain gas baseline, and provable fairness verification.
- [docs/audit/sealpack-contracts-audit.md](docs/audit/sealpack-contracts-audit.md) — Internal security review of `SealPackVaultRouter.sol` & hardened `SealPackSlab.sol` (`262/262` Foundry tests, `45/45` Arc Testnet fork checks, Slither `0 High`).

---

## Project Structure

```text
sealpack/
├── package.json                  # Workspace scripts (dev, build, typecheck, test, migrate)
├── render.yaml                   # Render blueprint for @sealpack/server Web Service
├── vercel.json                   # Vercel SPA build & routing config for @sealpack/web
├── .env.example                  # Full dual-network (Testnet + Mainnet) environment template
├── docs/
│   ├── ARCHITECTURE.md           # Deep-dive security, concurrency, dual-network, Retention & Deck Duel
│   ├── API.md                    # Complete HTTP + SSE API documentation
│   ├── ECONOMICS_PUBLIC_SPEC.md  # Public Mainnet odds, Cash RTP, measured gas & fairness spec
│   └── STAGING_CHECKLIST.md      # Staging env checklist, Migration 012–014 rollout/rollback & smoke tests
├── server/
│   ├── src/
│   │   ├── index.ts              # Dual-network Express app, /api/config, rate limiters & routes
│   │   ├── config.ts             # Centralized Testnet/Mainnet presets, Mainnet gate & Gemini guard
│   │   ├── catalog/cards.ts      # Spark / Nova / Sovereign, Daily Capsule & Grail Vault catalogs
│   │   ├── catalog/mainnetCatalogSpec.ts # Single-source 500-slot Mainnet tier specs & invariants
│   │   ├── contracts/            # SealPackSlab & SealPackVaultRouter artifacts
│   │   ├── scripts/              # migrateDev.ts, bootstrapMorse.ts, migrateJsonToPg.ts, deploy
│   │   ├── db/
│   │   │   ├── types.ts          # Core DTOs, funding sources, battle/social/ERC-721/retention/duel types
│   │   │   ├── repository.ts     # IStateRepository + PostgresRepository / JsonFileRepository
│   │   │   ├── sqlHelpers.ts     # Shared iso(), card row mapper, consumeArcTxHashTx()
│   │   │   ├── ledgerSqlRepo.ts  # Pull dual-write, buyback reserve/finalize, binder, card detail
│   │   │   ├── vaultSqlRepo.ts   # Grail Vault contributions, weighted winner, advisory-locked rotate
│   │   │   ├── battlesSqlRepo.ts # Pack Battles state machine, bot fill, leaderboard
│   │   │   ├── socialSqlRepo.ts  # Gift Packs, P2P trade escrow, batched gifts & activity feed
│   │   │   ├── slabNftSqlRepo.ts # Treasury nonce allocator, ERC-721 mint/withdraw/burn SQL
│   │   │   ├── progressionSqlRepo.ts # XP events, mission claims, auto cosmetics
│   │   │   ├── retentionSqlRepo.ts   # Daily Capsule, Collector Showcase & cohort retention telemetry
│   │   │   ├── deckDuelSqlRepo.ts    # 3-Slab Deck Duel persistence, HMAC offers, cooldowns & standings
│   │   │   ├── outboxSqlRepo.ts  # SKIP LOCKED outbox claim/complete/retry handlers
│   │   │   ├── jsonLedgerRepo.ts # Offline JSON fallback companion store
│   │   │   ├── jsonDeckDuelHelper.ts # Offline JSON fallback helper for 3-Slab Deck Duel
│   │   │   └── migrations/       # Idempotent atomic DDL + seed migrations (001–014)
│   │   └── services/
│   │       ├── store.ts          # Core domain orchestrator (parameterized per NetworkRuntimeConfig)
│   │       ├── deckDuelEngine.ts # Pure integer deterministic combat, canonical hash & rating math
│   │       ├── provenance.ts     # Canonical fail-closed resolvePullFundingSource()
│   │       ├── paymentGuards.ts  # EVM normalization, mixed-flag & payer checks
│   │       ├── vaultHelpers.ts   # Grail Vault creation & SEALED card redaction
│   │       ├── receiptPayloads.ts# Walrus staged anchor & buyback payload builders
│   │       ├── arcUsdc.ts        # Arc USDC verification & payout signing (per network)
│   │       ├── arcSlabNft.ts     # ERC-721 mint/withdraw/burn contract interactions
│   │       ├── morseWalrus.ts    # Morse SDK seal/reveal/publish, uploadRelay & SHA-256 verification
│   │       ├── outboxWorker.ts   # Async background worker for Walrus & Arc reconciliation
│   │       ├── walletAuth.ts     # EIP-191 nonce challenge & bearer token sessions
│   │       ├── geminiScout.ts    # Gemini Interactions API SSE agent
│   │       └── scoutAnalytics.ts # Deterministic EV, binder & Hold-vs-Buyback math
│   └── tests/
│       ├── sealpack.test.ts             # Unit/HTTP tests: pool distribution, commitments, buyback, vault
│       ├── geminiScout.test.ts          # Unit/HTTP tests: AI Scout math, redaction & tool loop
│       ├── dualNetwork.test.ts          # Unit/HTTP tests: /api/config, Mainnet gate & isolation
│       ├── retentionFoundation.test.ts  # Unit/HTTP tests: Daily Capsule, Showcase & privacy
│       ├── deckDuelEngine.test.ts       # Unit tests: 3-Slab Deck Duel rules, golden vectors & caps
│       ├── deckDuelHttp.test.ts         # HTTP tests: auth, Partial Intel, idempotency & rate limits
│       ├── deckDuelBalance.sim.ts       # Full-catalog reproducible balance simulation (136,170 decks)
│       ├── mainnetEconomicsSpec.test.ts # Unit tests: 500-slot Mainnet catalog specs & invariants
│       ├── economicsMonteCarlo.sim.ts   # Reproducible 1M-trial equal-N variance & fairness simulator
│       ├── *.dev.test.mjs (9 suites)    # Neon Dev PostgreSQL suites (ledger, battles, social, slabNft,
│                                        # security.vault, economicIsolation, gate.recovery,
│                                        # retentionFoundation, deckDuel)
└── web/
    ├── playwright.config.ts             # Desktop (1280x800) & Mobile (390x844) E2E test configuration
    ├── e2e/                             # Playwright specs (retention.spec.ts, deckDuel.spec.ts)
    └── src/
        ├── App.tsx                      # App shell, session auth, wallet flows, toast orchestration
        ├── config/                      # navigation.ts, networkConfig.ts (/api/config), reownAppKit.ts
        ├── context/                     # NetworkContext.tsx (active network & switcher state)
        ├── hooks/useSealPackWallet.ts   # Dynamic multi-network Wagmi/AppKit Arc wallet hook
        ├── services/                    # api.ts (X-SealPack-Network), scoutApi.ts, wallet.ts
        └── components/                  # AppHeader, AppSidebar, GachaReelMachine, BattlesView,
                                         # DeckDuelView (DeckBuilderPanel, DeckDuelArenaPanel,
                                         # DeckDuelReplayModal), DailyCapsuleBanner, CollectorShowcasePage,
                                         # GrailVaultView, CollectionView, LeaderboardView, SocialHubView, ...
```

---

## Quick Start

### 1. Install Dependencies
```bash
bun install
```

### 2. Configure Environment
Copy `.env.example` to `.env` and configure your keys:
```bash
cp .env.example .env
```
- Without `DATABASE_URL`, the backend automatically runs against `data/state.json`.
- For full PostgreSQL ledger, Pack Battles, Social Exchange, and ERC-721 Slabs, set a Neon `DATABASE_URL` and `NEON_BRANCH=dev-p3-onchain-nft` (never `production` for dev/test scripts).
- To publish live to Walrus Testnet via Morse, fund a Sui testnet keypair with SUI + WAL and run `bun run bootstrap:morse`.

### 3. Run Locally
```bash
bun run dev:server   # Backend API on http://127.0.0.1:4100
bun run dev:web      # Vite UI on http://localhost:5175 (proxies /api -> :4100)
```

---

## Scripts & Testing

| Command | Description |
| :--- | :--- |
| `bun run typecheck` | Typecheck both `@sealpack/server` and `@sealpack/web` |
| `bun run build` | Build server TypeScript (`server/dist`) and Vite bundle (`web/dist`) |
| `bun test` (across `server/tests/*.test.ts`) | Run all 10 offline unit & HTTP test suites |
| `bun server/tests/deckDuelBalance.sim.ts` | Run reproducible full-catalog balance simulation (`deck_duel_v2`) |
| `npm --prefix web run test:e2e` | Run Playwright Desktop + Mobile E2E tests (`retention.spec.ts`, `deckDuel.spec.ts`) |
| `bun run bootstrap:morse` | Bootstrap Morse publication & Walrus collections on Sui testnet |
| `bun run migrate:pg` | Run schema migrations and migrate local JSON state to PostgreSQL |

### Neon Dev Integration Suites (`9/9`)
Build `@sealpack/server` first (`*.dev.test.mjs` imports compiled `server/dist`), stop any background `dev:server` sharing the same Neon `sealpack_outbox_jobs` queue, and ensure `NEON_BRANCH` is set to an isolated non-production branch:

```powershell
npm --prefix server run build
$env:NEON_BRANCH_NAME = "dev-p3-onchain-nft"
node --test server/tests/retentionFoundation.dev.test.mjs
node --test server/tests/deckDuel.dev.test.mjs
node --test server/tests/battles.dev.test.mjs
node --test server/tests/ledger.dev.test.mjs
node --test server/tests/social.dev.test.mjs
node --test server/tests/gate.recovery.dev.test.mjs
node --test server/tests/economicIsolation.dev.test.mjs
node --test server/tests/security.vault.dev.test.mjs
node --test server/tests/slabNft.dev.test.mjs
```

All 9 suites automatically bootstrap/upgrade through canonical `runSchemaAndSeedMigrations()` (`001`–`014` + cumulative seeds).

---

## Deployment Architecture (Render + Vercel + Neon PostgreSQL)

SealPack deploys cleanly across two decoupled services backed by Neon:

1. **PostgreSQL (`Neon`):** Provision a Neon project/branch (`DATABASE_URL`) for Testnet state (keep `MAINNET_DATABASE_URL` separate when activating Mainnet).
2. **Backend API (`Render`, [render.yaml](render.yaml)):**
   - Connects repo using [render.yaml](render.yaml) (`buildCommand` installs `bun` and compiles `server/dist`; `startCommand` runs `node server/dist/index.js`).
   - Required env vars on Render: `DATABASE_URL`, `DECK_DUEL_OFFER_SECRET` (mandatory >=32 chars when `NODE_ENV=production`), `SEALPACK_ADMIN_KEY`, `ARC_TESTNET_TREASURY_PRIVATE_KEY`, `ARC_TESTNET_SLAB_ERC721_CONTRACT`, `MORSE_TESTNET_PRIVATE_KEY`, `MORSE_TESTNET_PUBLICATION_ID`, `MORSE_TESTNET_PUBLISHER_CAP_ID`, `WALLETCONNECT_PROJECT_ID`, `GEMINI_API_KEY`, `CORS_ALLOWED_ORIGINS` (your Vercel URL), `PUBLIC_API_BASE_URL` (your Render URL), and `SEALPACK_MAINNET_ENABLED=false`.
3. **Frontend Web (`Vercel`, [vercel.json](vercel.json)):**
   - Uses [vercel.json](vercel.json) (`vite`, `outputDirectory: web/dist`, SPA rewrites).
   - Required env var on Vercel: `VITE_API_BASE_URL=https://<your-render-service>.onrender.com`.

---

## Mainnet Roadmap (Coming Soon)

Mainnet support (`Arc Mainnet 5042` + `Walrus Mainnet`) is architecturally implemented and isolated behind `SEALPACK_MAINNET_ENABLED=false` (visible as a **Soon** badge in the UI switcher, returning `503 MAINNET_COMING_SOON` at the API boundary) while `SealPackSlab.sol` undergoes security auditing:

- [x] Isolated dual-network backend config (`ARC_MAINNET_*`, `MORSE_MAINNET_*`, `MAINNET_DATABASE_URL`) with hard `403 MAINNET_SPONSORED_DISABLED` guard.
- [x] Walrus Mainnet SDK upload relay + unencrypted SHA-256 commitment pre-seal fallback (`SEAL` optional).
- [x] Zero-hardcode dynamic frontend bootstrap (`GET /api/config` + `X-SealPack-Network`).
- [ ] Security audit of `SealPackSlab.sol` & Treasury hot-wallet multisig / withdrawal limits.
- [ ] Deploy audited contract (`compileAndDeploySlab.ts --deploy --network mainnet`), bootstrap Morse Mainnet (`bootstrap:morse -- --network mainnet`), fund mainnet treasury, and set `SEALPACK_MAINNET_ENABLED=true`.
