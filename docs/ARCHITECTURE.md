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
  - Strictly `REAL_USDC | SPONSORED_DEMO | HOUSE_BOT | UNKNOWN_LEGACY`.
  - Canonical resolver `resolvePullFundingSource()` in `server/src/services/provenance.ts` enforces:
    1. Explicit persisted `fundingSource` if present.
    2. Explicit sponsored flags (`isDemoSponsored === true` or `arcPayment.sponsored === true`) → `SPONSORED_DEMO`.
    3. Legacy battle pull IDs (`bpull_...`) without explicit provenance → `UNKNOWN_LEGACY`.
    4. Verified real settlement (`arcPayment.sponsored === false && txHash && blockNumber > 0`) → `REAL_USDC`.
    5. Everything else fails closed to `UNKNOWN_LEGACY`.
- **Zero Value Leakage Across Features:**
  - `HOUSE_BOT` cards (from bot battle seats) and `SPONSORED_DEMO` cards always mint/trade as collectible-only (`buybackRate = 0`, `buybackValueUsdc = 0`).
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
  - `requireWalletAuth(getTargetWallet, { allowAdminKey })`: verifies `Authorization: Bearer <token>` (`401 WALLET_AUTH_REQUIRED` if missing/invalid), verifies wallet match against request target wallet (`403 WALLET_MISMATCH`), or accepts `x-admin-key` when enabled.
  - `requireSponsoredAuth(getTargetWallet)`: when `req.body.demoSponsored` is true and `ALLOW_PUBLIC_SPONSORED_DEMO !== "true"` (default `false`), delegates to `requireWalletAuth` so anonymous callers cannot drain sponsored pools or mint cards freely.
  - Creator/owner route checks: `POST /api/battles/:battleId/fill-bots` verifies caller is `battle.creatorWallet`; `POST /api/cards/:cardInstanceId/mint` verifies caller is `card.currentOwnerWallet`.
- **Bounded Rate Limiters:** Separate sliding-window limiters protect auth routes (`30/min`), write routes (`60/min`), sponsored routes (`12/min`), and AI Scout streaming (`20/min`) using bounded insertion-order eviction (`maxKeys: 5000`).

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
