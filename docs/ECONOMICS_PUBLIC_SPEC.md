# SealPack — Public Mainnet Catalog, Cash RTP & Fairness Specification

> **Mainnet Status:** Arc Testnet (`Chain ID 5042002`) preserves micro-USDC demo pricing (`$0.10 / $0.15 / $0.25 / $0.50`). Arc Mainnet (`$5 / $10 / $25 / $50`) remains fail-closed behind `SEALPACK_MAINNET_ENABLED=false` pending smart contract audit completion and compliance readiness.

---

## 1. Mainnet 500-Slot Tier Parameters

Defined in single-source specification module [`server/src/catalog/mainnetCatalogSpec.ts`](../server/src/catalog/mainnetCatalogSpec.ts):

| Tier (`id`) | Pack Price | Instant Buyback Rate | Value EV | **Cash Instant-Buyback RTP** | Buyback Window | Mythic EV Share (`Cap 18%`) | Top Card Buyback |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **Spark** (`spark`) | `$5.00` | `85%` | `96.00%` (`$4.80`) | **`81.60%` (`$4.08`)** | `72 hours` | `10.42%` | `$29.75` (`$35 × 85%`) |
| **Kuro Oni** (`kuro_oni`) | `$10.00` | `85%` | `96.00%` (`$9.60`) | **`81.60%` (`$8.16`)** | `72 hours` | `13.54%` | `$68.00` (`$80 × 85%`) |
| **Nova** (`nova`) | `$25.00` | `85%` | `97.00%` (`$24.25`) | **`82.45%` (`$20.61`)** | `72 hours` | `16.49%` | `$212.50` (`$250 × 85%`) |
| **Sovereign** (`sovereign`) | `$50.00` | `88%` | `98.00%` (`$49.00`) | **`86.24%` (`$43.12`)** | `72 hours` | `11.02%` | `$616.00` (`$700 × 88%`) |

Every tier is governed by single-source validation invariants in `evaluateMainnetTierEconomics()`:
- **Tight EV & Cash RTP Tolerance (`+0.005`):** `evRatio <= targetEv + 0.005` and `buybackEvRatio <= targetBuybackEv + 0.005`.
- **Mythic Concentration Cap:** Total Mythic-tier value share cannot exceed `18%` of total pool value.
- **Single-Card Payout Cap:** Maximum single-card instant buyback cannot exceed `5%` of pool available liquidity.

---

## 2. Terminology, Custody & Buyback Pricing Disclosures

1. **Digital vs. Physical RWA Valuation Terminology:**
   - **Digital Collectibles:** Quoted pack/card values are labeled **"Vault Guaranteed Value / Instant Buyback Floor"**, with exact **Cash Buyback USDC** and **Cash RTP %** displayed prominently before purchase.
   - **Physical RWA Slabs (Future Phase):** `"FMV"` is reserved exclusively for oracle-backed physical graded slabs.
2. **Lazy ERC-721 Minting Custody Model:**
   - Upon reveal, unwithdrawn slabs are recorded in SealPack's transactional vault ledger backed by immutable Walrus pull proofs until either:
     - the collector triggers **Instant Buyback** (`settleOrder + executeBuyback`), or
     - the collector triggers **Withdraw to Wallet** (`mintVaulted + withdrawToWallet`) or post-72h custody minting.
   - UI and Terms of Service explicitly distinguish off-chain vault-ledger custody (prior to mint) from self-custodied on-chain ERC-721 tokens after withdrawal.
3. **Future RWA Live Spot Re-Pricing Disclosure (Physical RWA Phase Only):**
   - Digital collectibles carry fixed Vault Guaranteed Floor pricing during the `72h` window and do not depend on an external FMV oracle.
   - For future oracle-backed physical RWA slabs, instant buyback is priced at `buybackRate × min(FMV_pull, FMV_live)`. Because downwards spot drift during the `72h` window adjusts the instant buyback quote down while upside spot gains can be captured by holding or withdrawing the slab rather than selling instantly, **advertised RWA Cash RTP represents an upper bound**.

---

## 3. Measured On-Chain Gas Baseline (`Arc Testnet` & `Sui / Walrus Mainnet`)

> **Unfixed Mainnet Pricing Caveat:** All gas unit counts below come from live Arc Testnet receipts and live Sui Mainnet GraphQL transactions. USD equivalents vary with future Arc Mainnet gas price (`Gwei`) and `SUI` / `WAL` spot prices, which are **unfixed prior to Mainnet launch**.

### 3.1 Arc Per-Method Measurements (`SealPackVaultRouter` & `SealPackSlab`)

| Operation | Payer | Measured Gas | Observed Testnet Cost | Flow |
| :--- | :--- | ---: | :--- | :--- |
| `VaultRouter.openPack` (`0xbce7afa2`) | User | `179,093 – 196,213` | `$0.0056–$0.0110` (`31–56 Gwei`) | All pulls |
| `VaultRouter.settleOrder` (`0x2f6c48e9`) | Relayer | `46,801` | `$0.0016–$0.0032` (`33–68 Gwei`) | All pulls |
| `VaultRouter.executeBuyback` (`0x42889ea1`) | Relayer | `103,827 – 123,857`* | `$0.0060–$0.0074` (`49–72 Gwei`) | Buyback path |
| `SealPackSlab.mintVaulted` (`0xca85b0e6`) | Relayer | `275,669` | `$0.0093` (`33.9 Gwei`) | Eager / Keep + Withdraw |
| `SealPackSlab.burnVaulted` (`0x2d3e738e`) | Relayer | `71,839` | `$0.0036–$0.0054` (`50–75 Gwei`) | Eager buyback only |
| `SealPackSlab.withdrawToWallet` (`0xfc2b9956`) | Relayer / User | `70,731` | `$0.0073` (`103.2 Gwei`) | Withdraw to wallet |

*\*`SealPackVaultRouter.executeBuyback` has no ERC-721 contract dependency, making Lazy ERC-721 Minting compatible without altering settlement or buyback payout paths. The `~20k` variance reflects cold EVM `SSTORE` initialization on fresh daily windows or first-time recipient transfers.*

### 3.2 Arc Gas Sensitivity (`20 – 500 Gwei`, Mainnet Gwei Unfixed)

| Relayer-Sponsored Flow | Total Gas Units | `@ 20 Gwei` | `@ 50 Gwei` | `@ 100 Gwei` | `@ 500 Gwei` (Spike) |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Eager Buyback** (`settle` + `mint` + `buyback` + `burn`) | `498,160` | `$0.00996` | `$0.02491` | `$0.04982` | `$0.24908` |
| **Lazy Buyback** (`settle` + `executeBuyback`) — **`-69.76%` gas** | **`150,652`** | `$0.00301` | `$0.00753` | `$0.01507` | `$0.07533` |
| **Keep + Withdraw Path** (`settle` + `mint` + `withdraw`) | **`393,201`** | `$0.00786` | `$0.01966` | `$0.03932` | `$0.19660` |

### 3.3 Sui / Walrus Mainnet Measurements & Batching (`SUI / WAL Prices Unfixed`)

Observed directly via Sui Mainnet GraphQL from live SealPack anchors:
- `pool_seal`: `0.002806 SUI` net gas
- `pull_reveal`: `0.002829 – 0.002852 SUI` (`~0.00284 SUI` / pull)
- `buyback_anchor`: `0.002890 SUI` / buyback

With an unbatched 1 pull + 1 buyback (`2` transactions + worst-case upload relay tip cap `0.01 SUI`), total SUI cost (`~0.01573 SUI` + WAL epoch storage) exceeds `$0.01/pack` whenever `SUI > ~$0.64`. Mainnet moves per-pull & buyback proofs to **50:1 Merkle batching**:

| Sui / Walrus Mode | Est. SUI / Pack (incl. Tip Margin) | `@ SUI = $0.50` | `@ SUI = $1.00` | `@ SUI = $2.00` | `@ SUI = $4.00` |
| :--- | ---: | ---: | ---: | ---: | ---: |
| **Unbatched** (`pull` + `buyback`, max relay tip) | `~0.01573 SUI` (+ WAL) | `$0.0079` | `$0.0157` | `$0.0315` | `$0.0629` |
| **Batched 50:1 Merkle Anchor** | `~0.000315 SUI` (+ amortized WAL) | `$0.0002` | `$0.0003` | `$0.0006` | `$0.0013` |

---

## 4. Provable Fairness & Verification Architecture

1. **Walrus Pre-Seal (`rev 0`) & Reveal (`rev 1`):**
   - Pool compositions, commitments, and salts are anchored and verified against SHA-256 hashes before opening, and individual pulls + buybacks are verifiably anchored on Walrus.
2. **Ban on State-Dependent Rotation Rules:**
   - Rules that rotate pools early based on drawn outcomes (such as `auto_rotate_on_mythic_empty`) alter effective player EV/RTP away from advertised rates (`+0.81pp` on Spark up to `~+1.95pp` on Sovereign in 200k-trial verification) and are permanently prohibited.
   - Any finite-shoe rotation uses only a pre-committed, outcome-independent cut-card threshold (`65%–80%` range).
3. **Planned Pre-Audit Randomness & Contract Hardening (`Router v2`):**
   - **Two-Sided Entropy (`clientSeed`):** Commit a player-supplied `clientSeed` on-chain inside `openPack` so draw entropy combines user input with Arc settlement hashes/beacon inputs rather than operator-only inputs.
   - **Public Refund Transparency:** Publish `OrderRefunded` telemetry publicly alongside settlement metrics so aborted/refunded orders are independently auditable.

### Reproducible Local Verification

```powershell
# Verify all 500-slot Mainnet tier specs, Cash RTP bounds, and Testnet isolation
bun test server/tests/mainnetEconomicsSpec.test.ts

# Run the offline seeded Monte Carlo simulator (1,000,000 equal-N trials + 200,000 fairness trials)
bun run server/tests/economicsMonteCarlo.sim.ts
```
