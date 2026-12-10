# SealPack HTTP & SSE API Reference

Default local base URL: `http://127.0.0.1:4100` (proxied from Vite frontend via `/api/*`, or set `VITE_API_BASE_URL` on Vercel to point to your deployed Render API URL).

## Network Discovery & Routing Headers

- **`GET /api/config`:** Public, network-agnostic runtime discovery returning `defaultNetwork`, `walletConnectProjectId`, and non-secret metadata for both `testnet` (`5042002`) and `mainnet` (`5042`), including `arc.vaultRouterAddress`, `arc.slabContractAddress`, `ready.vaultRouterConfigured`, `enabled` (`mainnet.enabled === false` while pending third-party audit & Mainnet multisig setup), and `statusLabel` (`"Coming Soon · Security Audit"`).
- **`X-SealPack-Network: testnet | mainnet` (or `?network=`):** Routes `/api/*` requests to the matching isolated runtime context.
  - Unrecognized network values return `400 INVALID_NETWORK`.
  - Requests targeting `mainnet` while `SEALPACK_MAINNET_ENABLED !== "true"` return `503 MAINNET_COMING_SOON`.
  - Any `demoSponsored: true` call on `mainnet` returns `403 MAINNET_SPONSORED_DISABLED`.

## Authentication Conventions

- **Bearer Session:** Obtain `token` via `POST /api/auth/nonce` + `POST /api/auth/verify`, then send `Authorization: Bearer <token>`. Missing/invalid tokens return `401` (`WALLET_AUTH_REQUIRED` / `WALLET_AUTH_FAILED`). Mismatched wallet parameters return `403` (`WALLET_MISMATCH`).
- **Sponsored Demo Guard:** Endpoints supporting `{ "demoSponsored": true }` enforce `requireWalletAuth` + `rateLimitSponsored` unless `ALLOW_PUBLIC_SPONSORED_DEMO=true` is explicitly configured. Combining `txHash` and `demoSponsored` is always rejected (`400`).
- **Admin Key:** Admin-capable endpoints optionally accept `x-admin-key: <SEALPACK_ADMIN_KEY>`.

---

## 1. Auth & System Health

| Method & Path | Auth | Description |
| :--- | :--- | :--- |
| `GET /api/config` | Public | Dual-network (`testnet` + `mainnet`) chain IDs, RPC URLs, explorers, Walrus aggregators & feature readiness (zero secrets) |
| `POST /api/auth/nonce` | Public (`rateLimitAuth`) | Request EIP-191 sign-in challenge `{ wallet }` (binds active network `Chain ID`) |
| `POST /api/auth/verify` | Public (`rateLimitAuth`) | Verify signature `{ wallet, nonce, signature }` → `{ token, expiresAt }` |
| `POST /api/auth/promo` | Public (`rateLimitAuth`) | Redeem Testnet Promo Pass `{ code }` (`403 MAINNET_PROMO_DISABLED` on mainnet; `429` on quota exhausted) |
| `POST /api/auth/logout` | Optional Bearer | Revoke current bearer session token |
| `GET /api/auth/me` | Optional Bearer | Inspect session validity → `{ authenticated, wallet, authMode, isAdminWallet, ... }` |
| `GET /api/admin/promo-codes/eligibility` | Public | Check whether `?wallet=0x...` is in `SEALPACK_ADMIN_WALLETS` (`false` on mainnet) |
| `POST /api/admin/promo-codes/challenge` | Public (`rateLimitAuth`) | Build admin EIP-191 action challenge (`CREATE_PROMO_CODE` \| `REVOKE_PROMO_CODE`) |
| `GET /api/admin/promo-codes` | Admin Wallet Bearer / `x-admin-key` | List dynamic Testnet promo codes |
| `POST /api/admin/promo-codes` | Admin Sig / `x-admin-key` (`rateLimitWrite`) | Create dynamic Testnet promo code |
| `POST /api/admin/promo-codes/:codeHash/revoke` | Admin Sig / `x-admin-key` (`rateLimitWrite`) | Revoke dynamic promo code & terminate active sessions |
| `GET /api/health` | Public | Active `network`, `networkConfig`, storage health, Arc treasury status & Morse/Walrus connectivity |

---

## 2. Packs, Instant Buyback & Proof Verification

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/machines` | Public | — | Live stats, remaining odds & Walrus `rev 0` seal per machine |
| `GET /api/machines/:id/manifest` | Public | `id`: `spark \| nova \| sovereign` | Full redacted slot commitments & Merkle root |
| `POST /api/packs/rip` | Wallet Auth if `demoSponsored=true` | `{ machineId, playerWallet, quantity?: 1\|3\|5, txHash?, demoSponsored?, turboAutoBuyback? }` | Verifies Arc payment (or runs sponsored demo), draws slots atomically |
| `POST /api/pulls/:pullId/buyback` | Bearer (`playerWallet`) | `{ playerWallet }` | Instant buyback for a single `REAL_USDC` owned card |
| `POST /api/pulls/buyback-batch` | Bearer (`playerWallet`) | `{ pullIds: string[], playerWallet }` | Atomic single-payout batch buyback (`all REAL_USDC & OWNED`) |
| `GET /api/feed` | Public | `?limit=40` | Recent global pack pulls (newest first) |
| `GET /api/verify/:pullId` | Public | `?wallet=0x...` | Verifies slot commitment, pre-payment Walrus seal & blob SHA-256; awards verify XP if eligible |

---

## 3. Collection, Set Binder, Card Slabs & Progression

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/collection/:wallet` | `rateLimitRead` + Optional Bearer | — | Owned slabs + eligible buyback total; historical (`BOUGHT_BACK`/`WITHDRAWN`/etc.) records are only included when caller Bearer matches `:wallet` (or `REQUIRE_WALLET_AUTH=false`) |
| `GET /api/collection/:wallet/binder` | `rateLimitRead` | — | Set Binder completion progress, duplicates & Score v1 milestones |
| `GET /api/cards/:cardInstanceId` | Public | `?wallet=0x...` | Full instance detail, `fundingSource`, proofs, ownership events & ERC-721 status |
| `GET /api/progression/:wallet` | `rateLimitRead` | — | Read-only (zero DB writes on GET) XP level, Score v1, Missions progress & unlocked/equipped Cosmetics |
| `POST /api/missions/:missionId/claim` | Bearer (`playerWallet`) | `{ playerWallet }` | Atomic claim of completed mission XP & cosmetic reward |
| `POST /api/cosmetics/equip` | Bearer (`playerWallet`) | `{ playerWallet, cosmeticId }` | Equip unlocked collector frame or badge |

---

## 4. Crowd-Funded Grail Vault

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/vaults` | Public | — | Active crate (redacted while `SEALED`) + up to 6 archived crates |
| `POST /api/vaults/:vaultId/contribute` | Wallet Auth if `demoSponsored=true` | `{ contributorWallet, amountUsdc?, txHash?, demoSponsored? }` | Locks active crate `FOR UPDATE`, rejects real/sponsored mixing, unseals at 100% |
| `POST /api/vaults/reset` | Bearer or `x-admin-key` | — | Rotates `REVEALED` crate to next `SEALED` Walrus `rev 0` crate (15s cooldown for non-winners) |

---

## 5. Pack Battles & Collector Leaderboard

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/battles` | Public | `?limit=30` | List recent & open Pack Battle lobbies |
| `GET /api/battles/:battleId` | Public | — | Battle detail with `fundingMode`, participants & round pulls |
| `POST /api/battles` | Wallet Auth if `demoSponsored=true` | `{ machineId, mode: "1V1"\|"3P"\|"4P", winRule?: "HIGHEST_FMV"\|"LOWEST_FMV", packsPerPlayer?: 1\|2\|3, playerWallet, txHash?, demoSponsored?, fillWithBot? }` | Creates battle lobby with locked `fundingMode` |
| `POST /api/battles/:battleId/join` | Wallet Auth if `demoSponsored=true` | `{ playerWallet, txHash?, demoSponsored? }` | Joins open seat; must strictly match lobby `fundingMode` |
| `POST /api/battles/:battleId/fill-bots` | Bearer (Creator) or `x-admin-key` | — | Fills remaining seats with `HOUSE_BOT` and settles winner |
| `GET /api/leaderboard` | `rateLimitRead` | `?sortBy=score\|xp\|battles\|fmv\|duels&limit=50&wallet=0x...` | Collector leaderboard sorted by selected metric (`FREE_DAILY` slabs always contribute `0` to `collectionScoreV1` and FMV) |

---

## 6. Gift Packs, P2P Trading & Unified Activity Feed

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/gifts` | Public | `?wallet=0x...&limit=40` | Lists Gift Packs with batched revealed card details |
| `POST /api/gifts` | Wallet Auth if `demoSponsored=true` | `{ machineId, quantity: 1\|3\|5, senderWallet, recipientWallet, message?, txHash?, demoSponsored? }` | Locks gift packs pending recipient claim |
| `POST /api/gifts/:giftId/claim` | Bearer (`claimerWallet`) | `{ claimerWallet }` | Recipient-only atomic claim & pack reveal |
| `POST /api/gifts/:giftId/cancel` | Bearer (`senderWallet`) | `{ senderWallet }` | Sender cancels unclaimed gift pack |
| `GET /api/trades` | Public | `?wallet=0x...&status=OPEN\|ACCEPTED\|CANCELLED\|EXPIRED&limit=40` | Lists P2P card swap offers |
| `POST /api/trades` | Bearer (`proposerWallet`) | `{ proposerWallet, counterpartyWallet, offeredCardIds, requestedCardIds, note? }` | Escrows offered cards (`TRADE_PENDING`, 1–10 cards/side) |
| `POST /api/trades/:tradeId/accept` | Bearer (`counterpartyWallet`) | `{ counterpartyWallet }` | Atomically swaps ownership while preserving original `fundingSource` |
| `POST /api/trades/:tradeId/cancel` | Bearer (`actorWallet`) | `{ actorWallet }` | Cancels open trade and releases escrowed cards back to `OWNED` |
| `GET /api/activity` | Public | `?category=all\|packs\|battles\|gifts\|trades\|vault\|duels&limit=50` | Unified cross-feature event timeline (`duels` emits settled `RANKED_PVP` / `RANKED_BOT` `DUEL_SETTLED` events only; `PRACTICE` is excluded) |

---

## 7. On-Chain ERC-721 Slabs (`SealPackSlab`)

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/nft/contract` | Public | — | Contract address, chain ID, vault custodian & ArcScan URL |
| `GET /api/nft/metadata/:tokenIdOrCardId` | Public | — | Standard ERC-721 JSON metadata (grade, serial, vault ID, rarity, Walrus SHA) |
| `POST /api/cards/:cardInstanceId/mint` | Bearer (Owner) or `x-admin-key` | — | Custodially mints card on Arc Testnet (requires `ownership_state === "OWNED"`) |
| `POST /api/cards/:cardInstanceId/withdraw` | Bearer (`ownerWallet`) | `{ ownerWallet, recipientWallet? }` | Transfers custodial ERC-721 token on Arc to external wallet (`WITHDRAWN`) |
| `GET /api/cards/:cardInstanceId/onchain` | Public | — | Reads live on-chain owner, burn status & tokenURI from `SealPackSlab` |

---

## 8. Gemini AI Pack Scout (`Read-Only`)

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/ai/scout/status` | Public | — | Availability (`enabled`), active model (`gemini-4-hydrogen`), and 6 tool definitions |
| `GET /api/ai/scout/snapshot` | Public | `?wallet=0x...&machineId=spark\|nova\|sovereign&pullId=...` | Live deterministic snapshot of machine EV, odds, vault & optional pull/portfolio |
| `POST /api/ai/scout/chat` | Public (`rateLimitScout`) | `{ message, previousInteractionId?, context?: { tab, machineId, wallet, pullId } }` | Streams SSE events (`meta`, `tool_call`, `tool_result`, `delta`, `done`, `error`); returns `503 GEMINI_API_KEY_MISSING` when `GEMINI_API_KEY` is unset |

---

## 9. Retention Foundation (Daily Capsule, Collector Showcase & Analytics)

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/daily/status` | `rateLimitRead` | `?wallet=0x...` (or Bearer) | Server UTC claim availability, current/longest streak, total daily claims & countdown to next UTC reset |
| `POST /api/daily/claim` | `rateLimitDailyClaim` + Bearer (`allowPromoSession: false`) | `{ wallet? }` + optional `Idempotency-Key` header | Claims 1 daily `FREE_DAILY` card from `daily_capsule` using server-side CSPRNG (**Off-chain Promo Distribution**, not Walrus pre-sealed); soulbound (blocked from buyback, P2P, ERC-721, Score v1 & Live Feed); returns `409 ALREADY_CLAIMED_TODAY` or replays matching `Idempotency-Key` (`409` on key payload mismatch) |
| `GET /api/showcase/me` | Bearer (`allowPromoSession: false`) | `?wallet=0x...` | Owner showcase settings (`isPublic` defaults `false`, `displayName`, `bio`, `featuredCardIds`) |
| `PUT /api/showcase/me` | `rateLimitWrite` + Bearer (`allowPromoSession: false`) | `{ wallet?, isPublic, displayName, bio, featuredCardIds }` | Updates public opt-in showcase (max 3 currently `OWNED` cards) |
| `GET /api/showcase/:wallet` | `rateLimitRead` + Optional Bearer | — | Returns `404 SHOWCASE_PRIVATE` if `!isPublic` and viewer is not owner; re-filters owned cards on read and includes `duelProfile` (recent Ranked duels only) when published |
| `GET /api/analytics/retention` | `rateLimitRead` + Admin Wallet Bearer or `x-admin-key` | — | Returns `403 ADMIN_WALLET_REQUIRED` for non-admin wallets; cached 60s in-memory per network; reports exact UTC D1/D7 cohorts (`d1EligibleWallets`, `d7EligibleWallets`), Hold Ratio, P2P swaps & gift-sender spend attribution |

---

## 10. 3-Slab Deck Duel (`deck_duel_v2`)

| Method & Path | Auth | Request / Query | Notes |
| :--- | :--- | :--- | :--- |
| `GET /api/duels/deck` | `rateLimitRead` + Bearer (`allowPromoSession: false`) | `?wallet=0x...` | Loads caller's saved 3-Slab duel deck (`isDefenseEligible` defaults `false`) & per-slot current eligibility |
| `PUT /api/duels/deck` | `rateLimitWrite` + Bearer (`allowPromoSession: false`) | `{ cardInstanceIds: [id1, id2, id3], deckName? }` | Saves 3 distinct `OWNED` cards with unique definitions and `<= 10★` total star budget (allows up to 3/3 `FREE_DAILY`; blocks `SPONSORED_DEMO` and `HOUSE_BOT`) |
| `PUT /api/duels/defense-consent` | `rateLimitWrite` + Bearer (`allowPromoSession: false`) | `{ enabled: boolean }` | Explicit opt-in toggle (`is_defense_eligible` defaults `false`; immediately revocable without requiring Public Showcase) |
| `GET /api/duels/opponents` | `rateLimitRead` + Bearer (`allowPromoSession: false`) | `?wallet=0x...&seasonId=S1` | Returns up to 2 PvP ghost offers (Partial Intel: Lane 1 revealed only; zero FMV, salt, or private showcase leaks) + 1 deterministic House Bot offer HMAC-signed with `DECK_DUEL_OFFER_SECRET` |
| `POST /api/duels/play` | `rateLimitDuelPlay` + Bearer (`allowPromoSession: false`) | `{ mode: "RANKED"\|"PRACTICE", matchOfferToken?, defenderWallet?, usesLoaner?, seasonId?, idempotencyKey? }` + `Idempotency-Key` header | Settles atomic 3-lane match (`Starter Loaner` permitted in `PRACTICE` only with `0` XP/Rating/Mission progress). Ranked enforces single-use offer tokens, `Idempotency-Key` replay/`409`, deck-hash-independent daily pair cooldown, 3 settled Ranked/day XP cap, 5/day Rating cap, and `1100` Bot Rating cap (`actualDelta`) |
| `GET /api/duels/standings` | `rateLimitRead` | `?seasonId=S1&limit=50` (max 100) | **Seasonal Challenger Rating** standings cached 30s per network (max 64 keys, invalidated on Ranked settlement) |
| `GET /api/duels` | `rateLimitRead` + Optional Bearer | `?wallet=0x...&limit=20` | Without `?wallet`: recent public Ranked duels (`PRACTICE` excluded). With `?wallet`: returns `403 DUEL_HISTORY_PRIVATE` if target Showcase is private and viewer is not owner |
| `GET /api/duels/:duelId` | `rateLimitRead` + Optional Bearer | — | Returns duel snapshot & lane-by-lane combat log (`404 DUEL_NOT_FOUND`; `PRACTICE` returns `403 DUEL_PRIVATE` to non-participants) |
| `GET /api/duels/:duelId/verify` | `rateLimitRead` + Optional Bearer | — | **Replay Consistency Verification** (same `PRACTICE` privacy guard): recomputes `resolveDeckDuelV2` & SHA-256 over canonical snapshot/combat log (`verificationLabel: "Replay Consistency Verification"`; explicitly not trustless provably fair or tamper-proof storage) |
