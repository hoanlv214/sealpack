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
| `POST /api/auth/logout` | Optional Bearer | Revoke current bearer session token |
| `GET /api/auth/me` | Optional Bearer | Inspect session validity → `{ authenticated, wallet }` |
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
| `GET /api/collection/:wallet` | Public | — | Owned & historical slabs, portfolio FMV, real-USDC eligible buyback total |
| `GET /api/collection/:wallet/binder` | Public | — | Set Binder completion progress, duplicates & Score v1 milestones |
| `GET /api/cards/:cardInstanceId` | Public | `?wallet=0x...` | Full instance detail, `fundingSource`, proofs, ownership events & ERC-721 status |
| `GET /api/progression/:wallet` | Public | — | XP level, Score v1, Missions progress & unlocked/equipped Cosmetics |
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
| `GET /api/leaderboard` | Public | `?sortBy=score\|xp\|battles\|fmv&limit=50&wallet=0x...` | Collector leaderboard sorted by selected metric |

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
| `GET /api/activity` | Public | `?category=all\|packs\|battles\|gifts\|trades\|vault&limit=50` | Unified cross-feature event timeline |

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
