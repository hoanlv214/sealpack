# SealPack — Arc Mainnet Unit Economics & Anti-Sniping Roadmap

> **Scope & Dual-Environment Policy:**
> - **Arc Testnet (`Chain ID 5042002`):** Retains micro-USDC pricing (`$0.10` Spark, `$0.15` Kuro Oni, `$0.25` Nova, `$0.50` Sovereign) for low-friction QA, demo flows, and faucet compatibility.
> - **Arc Mainnet (`Chain ID 5042`, gated behind `SEALPACK_MAINNET_ENABLED=false`):** Must adopt scaled Mainnet pack tiers (`50x–100x`), sub-100% `EV FMV` (`96%–98%`), sustainable instant buyback spreads (`85%–88%`), anti-sniping / anti-dead-pool batch protections, and lazy on-chain minting before flipping the Mainnet gate.

---

## 1. Executive Summary

Mathematical auditing of the 4 live Testnet machines (`spark`, `kuro_oni`, `nova`, `sovereign`) shows that while **pure Digital/NFT gross spread is technically positive (`+4.00%` to `+6.78%` under 100% buyback)**, copying the exact Testnet catalog parameters to Arc Mainnet will lose money in production for three structural reasons:

1. **Micro-price gas/storage inversion:** At `$0.10–$0.50` per pack, 100% buyback leaves only `+$0.006` to `+$0.031` gross profit per pull, which is exceeded by per-pull **Walrus Mainnet + Sui** publishing, **Arc USDC** settlement/payout, and **ERC-721 mint/burn** gas costs.
2. **Physical RWA negative spread:** All 4 Testnet machines currently price `EV FMV` at `102.00%–106.67%` of pack price. In any RWA-backed model where inventory costs `100% FMV` and users keep/redeem cards, the house loses `-2.00%` to `-6.67%` per pool.
3. **Small-batch dead-pool & sniper exposure:** With `100`-slot batches and live EV/odds visible until `remainingCount <= 25`, an early Mythic pull drops remaining EV and creates unsellable ("dead") tail slots, whereas a cold start invites last-mile snipers when `liveBuybackEvUsdc > packPriceUsdc`.

The fixes below are designed so **anti-sniping, anti-dead-pool, and EV/buyback guardrails (`Phase M0`) can be hardened on Testnet first** while preserving Testnet's `$0.10–$0.50` nominal prices, followed by Mainnet cost optimization and contract rollout (`Phases M1–M3`).

---

## 2. Baseline Audit — Current Testnet Catalog Economics

Measured directly from the live 100-slot catalog configurations (`no combo discount`, `7-day buyback window`):

| Machine (`id`) | Pack Price | Buyback Rate | Revenue / 100 Packs | Total Pool FMV (EV / Pack) | 100% Buyback Cost (% Rev) | Digital Net (100% Buyback) | Digital Net (Only C/U/R Sold Back) | RWA 100%-FMV Net (Users Keep All) |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Spark** (`spark`) | `$0.10` | `90%` | `$10.00` | `$10.410` (`$0.1041` · `104.10%`) | `$9.3690` (`93.69%`) | **`+$0.6310 (+6.31%)`** | `+$3.0790 (+30.79%)` | `-$0.4100 (-4.10%)` |
| **Kuro Oni** (`kuro_oni`) | `$0.15` | `90%` | `$15.00` | `$16.000` (`$0.1600` · `106.67%`) | `$14.4000` (`96.00%`) | **`+$0.6000 (+4.00%)`** | `+$4.9200 (+32.80%)` | `-$1.0000 (-6.67%)` |
| **Nova** (`nova`) | `$0.25` | `90%` | `$25.00` | `$25.895` (`$0.2590` · `103.58%`) | `$23.3055` (`93.22%`) | **`+$1.6945 (+6.78%)`** | `+$9.3445 (+37.38%)` | `-$0.8950 (-3.58%)` |
| **Sovereign** (`sovereign`) | `$0.50` | `92%` | `$50.00` | `$51.000` (`$0.5100` · `102.00%`) | `$46.9200` (`93.84%`) | **`+$3.0800 (+6.16%)`** | `+$17.6160 (+35.23%)` | `-$1.0000 (-2.00%)` |

> **Grail Vault Baseline (`grail_vault`):** `computeVaultTargetUsdc(fmvUsdc)` in [`server/src/catalog/cards.ts`](../server/src/catalog/cards.ts) sets the funding target to `ceil(fmvUsdc * 1.12 * 4) / 4` (`>= 112% FMV`) with `90%` buyback (`90% FMV`). That yields a locked **`+12%`** gross spread if the winner keeps the slab and **`+22%`** if the winner takes instant buyback, preventing zero-risk consortium arbitrage.

### Current Code Exposure Points Identified in Audit

- **Partial Sniper Masking (`<= 25` slots only):** `SealPackStore.sanitizePublicMachineStats()` in [`server/src/services/store.ts`](../server/src/services/store.ts) and `scoutAnalytics.ts` in [`server/src/services/scoutAnalytics.ts`](../server/src/services/scoutAnalytics.ts) hide live EV/odds only when `remainingCount <= 25`. Slots `99..26` still leak `liveEvUsdc`, `liveBuybackEvUsdc`, `liveProbabilityPct`, and `chaseCards[].remainingCopies`.
- **Activity Feed Batch Counting Side-Channel:** Public pull events in `GET /api/feed` expose timestamps, rarity, and machine context that allow external scrapers to infer how many Mythic/Epic hits already left the active 100-slot batch.
- **Unrestricted Pool Expiration & Eager Minting:** Pools always drain to `0/100` before rotating, and every real-USDC pull currently enqueues `MINT_ARC_ERC721` (followed by `BURN_ARC_ERC721` if immediately bought back), multiplying Arc gas costs per pack.

---

## 3. Arc Mainnet Target Pricing, EV & Buyback Architecture

On Arc Mainnet, replace `100`-slot micro pools with **`500`-slot shoes**, scale nominal pack prices to **`$5 / $10 / $25 / $50 USDC`**, lower target `EV FMV` to **`96%–98%`**, and standardize buyback at **`85%` (`88%` for Sovereign flagship)**.

### 3.1 Proposed Mainnet 500-Slot Tier Ladder

| Machine (`id`) | Pack Price | Buyback Rate | Batch Slots | Revenue / Batch | Target Total FMV (EV / Pack) | 100% Buyback Payout (% Rev) | **Min Gross Margin (100% Buyback)** | **Digital Margin (C/U/R Buyback Only)** | Top Chase Multiplier |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |
| **Spark** (`spark`) | `$5.00` | `85%` | `500` | `$2,500.00` | `$2,400.00` (`$4.80` · `96.0%`) | `$2,040.00` (`81.60%`) | **`+$460.00 (+18.40% / +$0.92/pack)`** | `+$1,021.85 (+40.87%)` | `7.0x` (`$35.00`) |
| **Kuro Oni** (`kuro_oni`) | `$10.00` | `85%` | `500` | `$5,000.00` | `$4,800.00` (`$9.60` · `96.0%`) | `$4,080.00` (`81.60%`) | **`+$920.00 (+18.40% / +$1.84/pack)`** | `+$2,110.00 (+42.20%)` | `8.0x` (`$80.00`) |
| **Nova** (`nova`) | `$25.00` | `85%` | `500` | `$12,500.00` | `$12,125.00` (`$24.25` · `97.0%`) | `$10,306.25` (`82.45%`) | **`+$2,193.75 (+17.55% / +$4.39/pack)`** | `+$5,678.75 (+45.43%)` | `10.0x` (`$250.00`) |
| **Sovereign** (`sovereign`) | `$50.00` | `88%` | `500` | `$25,000.00` | `$24,500.00` (`$49.00` · `98.0%`) | `$21,560.00` (`86.24%`) | **`+$3,440.00 (+13.76% / +$6.88/pack)`** | `+$10,304.00 (+41.22%)` | `14.0x` (`$700.00`) |

### 3.2 Per-Tier Rarity Distribution (500 Slots Each)

#### Spark (`$5.00` · `85%` Buyback · `96.0%` EV)
| Rarity | Slots (%) | Avg FMV | Total FMV | Buyback @ 85% | Payout Sum |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Common | `260` (`52.0%`) | `$2.60` | `$676.00` | `$2.21` | `$574.60` |
| Uncommon | `130` (`26.0%`) | `$4.30` | `$559.00` | `$3.655` | `$475.15` |
| Rare | `70` (`14.0%`) | `$7.20` | `$504.00` | `$6.12` | `$428.40` |
| Epic | `30` (`6.0%`) | `$13.70` | `$411.00` | `$11.645` | `$349.35` |
| Mythic | `10` (`2.0%`) | `$25.00` *(range `$18–$35`)* | `$250.00` | `$21.25` | `$212.50` |
| **Total** | **`500` (`100%`)** | **`$4.80`** | **`$2,400.00`** | **`$4.08`** | **`$2,040.00`** |

#### Kuro Oni (`$10.00` · `85%` Buyback · `96.0%` EV)
| Rarity | Slots (%) | Avg FMV | Total FMV | Buyback @ 85% | Payout Sum |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Common | `270` (`54.0%`) | `$5.00` | `$1,350.00` | `$4.25` | `$1,147.50` |
| Uncommon | `125` (`25.0%`) | `$8.60` | `$1,075.00` | `$7.31` | `$913.75` |
| Rare | `65` (`13.0%`) | `$15.00` | `$975.00` | `$12.75` | `$828.75` |
| Epic | `30` (`6.0%`) | `$25.00` | `$750.00` | `$21.25` | `$637.50` |
| Mythic | `10` (`2.0%`) | `$65.00` *(range `$50–$80`)* | `$650.00` | `$55.25` | `$552.50` |
| **Total** | **`500` (`100%`)** | **`$9.60`** | **`$4,800.00`** | **`$8.16`** | **`$4,080.00`** |

#### Nova (`$25.00` · `85%` Buyback · `97.0%` EV)
| Rarity | Slots (%) | Avg FMV | Total FMV | Buyback @ 85% | Payout Sum |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Common | `270` (`54.0%`) | `$12.00` | `$3,240.00` | `$10.20` | `$2,754.00` |
| Uncommon | `125` (`25.0%`) | `$20.60` | `$2,575.00` | `$17.51` | `$2,188.75` |
| Rare | `65` (`13.0%`) | `$34.00` | `$2,210.00` | `$28.90` | `$1,878.50` |
| Epic | `30` (`6.0%`) | `$70.00` | `$2,100.00` | `$59.50` | `$1,785.00` |
| Mythic | `10` (`2.0%`) | `$200.00` *(5×`$150` + 5×`$250`)* | `$2,000.00` | `$170.00` | `$1,700.00` |
| **Total** | **`500` (`100%`)** | **`$24.25`** | **`$12,125.00`** | **`$20.6125`** | **`$10,306.25`** |

#### Sovereign (`$50.00` · `88%` Buyback · `98.0%` EV)
| Rarity | Slots (%) | Avg FMV | Total FMV | Buyback @ 88% | Payout Sum |
| :--- | ---: | ---: | ---: | ---: | ---: |
| Common | `280` (`56.0%`) | `$23.50` | `$6,580.00` | `$20.68` | `$5,790.40` |
| Uncommon | `125` (`25.0%`) | `$41.60` | `$5,200.00` | `$36.608` | `$4,576.00` |
| Rare | `60` (`12.0%`) | `$82.00` | `$4,920.00` | `$72.16` | `$4,329.60` |
| Epic | `30` (`6.0%`) | `$170.00` | `$5,100.00` | `$149.60` | `$4,488.00` |
| Mythic | `5` (`1.0%`) | `$540.00` *(4×`$500` + 1×`$700`)* | `$2,700.00` | `$475.20` | `$2,376.00` |
| **Total** | **`500` (`100%`)** | **`$49.00`** | **`$24,500.00`** | **`$43.12`** | **`$21,560.00`** |

### 3.3 Digital Collectible vs Physical RWA Operating Models

| Dimension | Digital-First Collectible (Phase M2 Launch) | Physical / Graded RWA-Backed (Phase M3 Scale) |
| :--- | :--- | :--- |
| **Inventory Cost Basis** | Zero physical COGS (`$0` marginal mint cost) | Bulk/graded slab sourcing at **`80%–85% FMV`** |
| **Break-Even EV Ceiling** | Profitable whenever `Buyback EV < Pack Price - Gas` (`<= 90%`) | Requires `Batch EV <= 100%` + sourcing discount (`+2%–4%` keep margin + `15%` buyback recycle margin) |
| **User Redemption / Shipping** | ERC-721 Withdraw (`WITHDRAW_PENDING -> WITHDRAWN`) | Physical vault custody + user-paid shipping, insurance, and fulfillment fee |
| **Buyback Loop** | Instant USDC payout; card marked `BOUGHT_BACK`, burned if minted | Bought back at `85% FMV` and re-sealed into next `500`-slot batch (`+15%` inventory spread) |

### 3.4 Secondary Revenue & Retention Levers

- **Grail Vault (`+12%` to `+22%` locked spread):** Scale Grail prizes on Mainnet (`$250–$2,500` slabs) using the existing `computeVaultTargetUsdc()` invariant.
- **7-Day Buyback Window Breakage:** Unsold Common/Uncommon/Rare cards after day 7 automatically remove buyback liability from the treasury (`buybackExpiresAt`).
- **P2P Exchange Fee (Optional `2%–3%`):** Introduce modest escrow settlement fees on high-value P2P swaps once secondary volume matures.
- **Sponsored Partner Collections:** Use SealPack's dynamic catalog API (`POST /api/admin/catalog/collections`) for co-branded drops funded by partner marketing budgets.

---

## 4. Anti-Sniping & Anti-Dead-Pool Engineering Plan

These defenses should be shipped on Testnet **first** (`Phase M0`) without altering Testnet pack prices (`$0.10–$0.50`).

```mermaid
flowchart TD
  A["Pre-Seal 500-Slot Shoe (Walrus rev 0 + Merkle Root)"] --> B["Player Opens 1x / 3x / 5x via VaultRouter"]
  B --> C{"Public Blind EV Mode"}
  C -->|"hide_live_ev = true"| D["Serve Base Odds & Base EV; Mask Open Batch Feed poolId"]
  B --> E{"Batch Rotation Check"}
  E -->|"Opened >= Cut-Card (65%-80%) OR Mythics == 0"| F["Promote Overflow Batch N+1 Seamlessly"]
  F --> G["Publish Closed Batch N Full Slot Audit (Walrus rev 1)"]
  E -->|"Below Cut-Card & Mythic Still Present"| H["Keep Batch N Active"]
```

### 4.1 Full-Batch Blind Live EV (`SEALPACK_HIDE_LIVE_POOL_EV`)

- **Problem:** Masking only when `remainingCount <= 25` still lets snipers track slots `99..26` via `GET /api/machines`, `GET /api/machines/:id/manifest`, AI Scout analytics, and `GET /api/feed`.
- **Changes Required:**
  1. **`server/src/services/store.ts` (`SealPackStore.sanitizePublicMachineStats`) & `server/src/services/scoutAnalytics.ts`:** When `hideLiveEv` is enabled (global env `SEALPACK_HIDE_LIVE_POOL_EV=true` or per-machine flag, default `true` on Mainnet), always return static `baseEvUsdc`, `baseProbabilityPct`, `baseSlots`, and mask `chaseCards[].remainingCopies = null` across the entire batch (`0%` through `100%`). True live remaining counts remain available exclusively on authenticated Admin endpoints (`GET /api/admin/catalog`).
  2. **`server/src/index.ts` & `server/src/db/socialSqlRepo.ts` (`GET /api/feed`):** Redact or defer `poolId` / `batchNumber` attribution for pulls inside still-open batches so external scrapers cannot reconstruct live deck composition from the public feed.
  3. **Preserved Provability:** `merkleRoot`, `walrusSeal`, per-pull inclusion proofs, and post-close full-pool disclosure remain 100% verifiable.

### 4.2 Blackjack-Style Cut-Card Early Rotation (`500–1,000` Slots)

- **Problem:** A `100`-slot pool suffers violent tail variance; once Mythics hit early, players refuse to buy the remaining slots ("dead pool"), or bots snipe the tail when `liveBuybackEvUsdc` spikes.
- **Changes Required:**
  1. **Increase Default Mainnet Shoe Size:** `totalSlots = 500` (or `1,000` for high-volume entry packs).
  2. **Cut-Card Watermark (`rotation_cut_pct_min` / `rotation_cut_pct_max`, e.g. `65%–80%`):** When generating a pool in `server/src/services/poolEngine.ts`, pick a randomized server-side cut-card threshold `cutSlotTarget = randomInt(0.65 * N, 0.80 * N)` (included inside the sealed pool metadata hash). Once opened count reaches `cutSlotTarget` — **OR** immediately when all Mythic chase cards in the batch are drawn (`auto_rotate_on_mythic_empty = true`) — `SealPackStore` atomically seals the active batch, promotes the pre-sealed `overflowPool` (`Batch N+1`), and publishes Batch `N`'s full unopened tail slots (`cardId`, `salt`, `commitment`) to Walrus (`rev 1`) for public Merkle audit.
  3. **Schema Extensions (`Migration 021`):** Add `hide_live_ev BOOLEAN`, `rotation_cut_pct_min INTEGER`, `rotation_cut_pct_max INTEGER`, `auto_rotate_on_mythic_empty BOOLEAN`, and `economics_override_json JSONB` to `sealpack_machines`.

### 4.3 Catalog Upsert Economics Guardrail

- **Changes Required in `server/src/db/catalogSqlRepo.ts` (`validateCatalogUpsertInput`):**
  - Compute `evRatio = sum(card.fmvUsdc * card.poolCopies) / (machine.packPriceUsdc * machine.totalSlots)` and `buybackEvRatio = sum(round4(card.fmvUsdc * machine.buybackRate) * card.poolCopies) / (machine.packPriceUsdc * machine.totalSlots)`.
  - Enforce **fail-closed Mainnet invariants** (`evRatio <= 1.00`, `buybackEvRatio <= 0.90`, `maxSingleCardBuyback <= router.maxSingleBuybackUsdc6`), while returning advisory warnings on Testnet (`isMainnet === false`) so developers can still experiment freely on Testnet.

---

## 5. Per-Pack Infrastructure Cost Optimization

At `$5–$50` per pack, infrastructure overhead must remain `< 1%` of pack revenue:

| Cost Component | Current Behavior (Testnet) | Mainnet Target Architecture | Estimated Gas / Storage Reduction |
| :--- | :--- | :--- | :--- |
| **Arc ERC-721 (`SealPackSlab.sol`)** | Every `REAL_USDC` pull enqueues `MINT_ARC_ERC721`; every instant buyback enqueues `BURN_ARC_ERC721`. | **Lazy Minting:** Keep pulled slabs in transactional PostgreSQL ledger + Walrus pull proof; enqueue `MINT_ARC_ERC721` **only** on user `Withdraw to Wallet`, explicit `Mint On-Chain` action, or post-7d hold expiration. Instant buybacks never touch ERC-721 on-chain. | **`70%–85%` fewer Arc ERC-721 txs** |
| **Walrus `pack-pools`** | 1 `rev 0` blob per 100 packs (+1 `rev 1` on close). | 1 `rev 0` + 1 `rev 1` per **500–1,000** packs (amortized `5x–10x`). | **`80%–90%` lower pool seal cost / pull** |
| **Walrus `pack-pulls`** | 1 blob per pull + 1 blob on buyback. | Option for **Merkle-batched pull receipts** every `N` pulls or `60s` window on high-volume Mainnet tiers, with per-pull Merkle proof returned to the user's proof modal. | **Caps Walrus cost `< $0.01/pack`** |

---

## 6. Treasury Bankroll, Variance & `SealPackVaultRouter` Mainnet Config

Before enabling Arc Mainnet (`SEALPACK_MAINNET_ENABLED=true`), configure [`SealPackVaultRouter.sol`](../server/contracts/audited/contracts/SealPackVaultRouter.sol) with the following production parameters via multisig:

| Parameter / Role | Recommended Mainnet Value | Rationale |
| :--- | :--- | :--- |
| **`machinePrices[0]` (`spark`)** | `5_000_000` (`$5.00 USDC`) | Entry tier (`+18.40%` min margin = `+$0.92/pack`) |
| **`machinePrices[1]` (`nova`)** | `25_000_000` (`$25.00 USDC`) | Mid-high tier (`+17.55%` min margin = `+$4.39/pack`) |
| **`machinePrices[2]` (`sovereign`)** | `50_000_000` (`$50.00 USDC`) | Flagship high-roller tier (`+13.76%` min margin = `+$6.88/pack`) |
| **`machinePrices[3]` (`kuro_oni`)** | `10_000_000` (`$10.00 USDC`) | Seasonal / theme collection tier (`+18.40%` min margin = `+$1.84/pack`) |
| **`maxSingleBuybackUsdc6`** | `750_000_000` (`$750.00 USDC`) | Covers Sovereign `$700` Mythic × `88%` (`$616.00`) plus headroom |
| **`dailyBuybackCapUsdc6`** | `15_000_000_000` (`$15,000.00 / 24h`) | Bounds worst-case 24h drainage while allowing high daily turnover |
| **`escrowTimeout`** | `1800` – `3600` (`30–60 min`) | User refund safety window within `[10 min, 24h]` contract bounds |
| **Initial `availableLiquidityUsdc6`** | **`$15,000 – $25,000 USDC`** | Absorbs 20+ simultaneous Sovereign/Nova Mythic buybacks + short-term variance |
| **Roles (`DEFAULT_ADMIN_ROLE`, `PAUSER_ROLE`)** | Hardware Multisig (`2/3` or `3/5`) | Separates cold governance from the hot `RELAYER_ROLE` outbox key |

### Circuit Breakers & Treasury Monitoring

- Trigger automated ops alerts when:
  - `availableLiquidityUsdc6 < 5 * maxSingleBuybackUsdc6` (`< $3,750 USDC`),
  - `dailyBuybackSpent > 70%` of `dailyBuybackCapUsdc6`, or
  - `isSolvent() === false` (should never happen under `SealPackVaultRouter` invariants).
- Auto-pause machine opens (or switch machine status to `DRAFT`) if `availableLiquidityUsdc6` drops below 2× the machine's highest possible single-pull buyback payout.

---

## 7. Phased Execution Roadmap

### Phase M0 — Testnet Hardening (Current Environment, Keep Testnet Prices `$0.10–$0.50`)
- [ ] Ship `SEALPACK_HIDE_LIVE_POOL_EV` + full-batch public `liveEvUsdc` / `chaseCards` masking (`store.ts`, `scoutAnalytics.ts`).
- [ ] Redact open-batch `poolId` attribution from public `GET /api/feed`.
- [ ] Implement blackjack-style Cut-Card early rotation + Mythic-depleted auto-rotation (`Migration 021`, `poolEngine.ts`, `store.ts`).
- [ ] Add `evRatio` / `buybackEvRatio` validator in `catalogSqlRepo.ts` (advisory warning on Testnet, hard guard on Mainnet).
- [ ] Battle-test rotation & blind mode against automated pull + sniper simulation tests.

### Phase M1 — Cost & Mainnet Smart Contract Readiness
- [ ] Implement **Lazy ERC-721 Minting** (defer `MINT_ARC_ERC721` until Withdraw / post-7d hold; zero mint/burn on instant buyback).
- [ ] Add optional Merkle-batched Walrus `pack-pulls` receipts for high-volume Mainnet machines.
- [ ] Complete external third-party audit for `SealPackSlab.sol` & `SealPackVaultRouter.sol` (see [`docs/audit/sealpack-contracts-audit.md`](audit/sealpack-contracts-audit.md)).
- [ ] Prepare isolated Mainnet Neon DB (`MAINNET_DATABASE_URL`), Mainnet Morse/Walrus publisher, and multisig keys.

### Phase M2 — Arc Mainnet Soft Launch (Digital Collectibles)
- [ ] Deploy `SealPackVaultRouter` & `SealPackSlab` to Arc Mainnet (`Chain ID 5042`).
- [ ] Configure 500-slot Mainnet catalog (`$5 / $10 / $25 / $50`), seed `$15,000–$25,000 USDC` liquidity, and enforce `ALLOW_PUBLIC_SPONSORED_DEMO=false`.
- [ ] Flip `SEALPACK_MAINNET_ENABLED=true` and run live Mainnet smoke checks (`depositLiquidity`, 1x pull, instant buyback, ERC-721 withdraw).

### Phase M3 — Scale & Optional Physical RWA Vaulting
- [ ] Add physical slab intake & custody workflow (target sourcing `80%–85% FMV` to support sub-100% EV with positive unit profit on redemptions).
- [ ] Add physical shipping/redemption checkout (`WITHDRAW_PENDING -> SHIPPED`) and dynamic FMV pricing feeds.
- [ ] Evaluate `2%–3%` secondary P2P trade escrow fee on Mainnet.
