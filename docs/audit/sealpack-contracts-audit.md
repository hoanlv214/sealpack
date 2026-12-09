# SealPack Contracts: Security Review Report

Contracts: `SealPackVaultRouter.sol` (new) and `SealPackSlab.sol` (hardened)
Target chain: Arc Testnet (chain ID 5042002), Solidity `^0.8.24` (compiled with solc 0.8.28, EVM `cancun`), OpenZeppelin 5.6.1
Review date: 2026-12-09
Status: **Not deployed.** This report covers source review, static analysis, unit/fuzz/invariant tests and Arc Testnet fork verification only.

> This is a best-effort internal review (automated rule corpus, a functional/adversarial review, Slither, Foundry tests and fork tests). It is **not** a substitute for an independent third-party audit. Obtain one before any mainnet use.

## 1. Summary

| Item | Result |
|---|---|
| Review rounds | 3 (round 3: no material findings from either reviewer) |
| Slither (final, per contract) | Router: 0 High, 4 Medium, 7 Low. Slab: 0 High, 0 Medium, 1 Low, 1 Informational, 2 Optimization. All triaged below, none open |
| Foundry | **262 / 262 pass** (router 115, slab 147), on two fuzz seeds |
| Fuzz | 25 fuzz tests, 256 runs each |
| Invariants | 13 invariant tests (router 8, slab 5), 256 runs x depth 64 = 16,384 calls each, 0 reverts |
| Arc Testnet fork verification | **45 / 45 pass** (router 36, slab 9), single clean run on the final bytecode, real Arc USDC at `0x3600…0000` |
| Original slab findings | 14 (see section 4), all fixed or documented |
| Accepted by design | Relayer-attested settlement, USDC issuer blocklist exposure, role cardinality (section 3.3) |

## 2. Scope and architecture

In scope:

- `contracts/SealPackVaultRouter.sol` (677 lines)
- `contracts/SealPackSlab.sol` (605 lines)

Out of scope: the off-chain relayer, Walrus storage, the physical-collectible vault, the CREATE2 factory (`contracts/script/Create2Factory.sol`), the Arc USDC precompile itself, and the front end.

```
 payer wallet ──native or ERC-20──▶ SealPackVaultRouter ◀── RELAYER (settle / refund / buyback)
                                     │  lockedEscrowUsdc6      (refundable principal)
                                     │  availableLiquidityUsdc6 (settled revenue + deposits)
                                     ▼
                            Arc USDC (one pool)

 vault custodian ──mintVaulted / withdraw / burn──▶ SealPackSlab (ERC-721 custody)
```

The two contracts are independent: the router holds money, the slab holds collectible ownership. The relayer links them off-chain.

### 2.1 Arc unified USDC accounting model

On Arc, native USDC (18 decimals, used for gas and `msg.value`) and the ERC-20 at `0x3600000000000000000000000000000000000000` (6 decimals) are **one balance pool**. Verified live against Arc Testnet RPC and on the fork: `balanceOf(a) == a.balance / 1e12`, and `decimals() == 6`.

Consequences built into the router:

- All accounting is in 6-decimal USDC (`amountUsdc6`). There is one `lockedEscrowUsdc6` and one `availableLiquidityUsdc6`. There are no per-rail balances, because on Arc that would double count or strand money.
- Native payments must satisfy `msg.value % 1e12 == 0` (sub-micro-USDC dust reverts with `DustNotAllowed`) and are credited as `msg.value / 1e12`.
- The paid rail (native vs ERC-20) is recorded per order in `paidNative` for information only. It does not select a balance.
- All payouts (refunds, buybacks, surplus withdrawals) use `SafeERC20.safeTransfer` on the canonical token. This removes native callbacks, so a payer or recipient contract gets no execution context during payout.
- The token address is a hard-wired `constant`, not a constructor argument. A look-alike 6-decimal token cannot be configured, which would otherwise make native deposits create liabilities that the token does not back (Round 1 Medium finding, fixed).
- ERC-20 inbound payments check the exact balance delta (`TransferAmountMismatch` on fee-on-transfer behaviour).
- There is no `receive()` or `fallback()`. A plain native send reverts (verified on the fork, section 8.3).
- Solvency: `usdc.balanceOf(router) >= lockedEscrowUsdc6 + availableLiquidityUsdc6`, exposed as `isSolvent()`.

### 2.2 Trust model

| Actor | Powers | Limits |
|---|---|---|
| Payer | Escrows funds; claims a refund of their own pending order after `refundAfter` (works while paused) | Only for their own order, only after the deadline |
| `RELAYER_ROLE` | `settleOrder` (before `refundAfter` only), `relayerRefund` (any time, works while paused), `executeBuyback` | Buyback: available liquidity only, single cap, fixed 24h cap, replay protected. Cannot touch locked escrow. Cannot settle on or after `refundAfter` |
| `PAUSER_ROLE` | `pause` / `unpause` | Pause blocks new orders, deposits, settlement and buybacks. It never blocks refunds or surplus withdrawal |
| `DEFAULT_ADMIN_ROLE` | Prices, minimum vault contribution, escrow timeout (10 min to 24 h), buyback caps, role management, `withdrawSurplus` | `withdrawSurplus` is bounded by `availableLiquidityUsdc6`, never locked escrow |
| USDC issuer | Can blocklist the router address | Out of our control (section 3.3) |

Slab: the single `vaultCustodian` has full control of minting, withdrawal, burning, URIs and pauser assignment, and also owns every vaulted token. This is the intended custody model and a single point of trust (section 4.3).

## 3. `SealPackVaultRouter.sol`: design and security analysis

### 3.1 Interface

- Orders (native `payable` and `...WithERC20` companions): `openPack`, `contributeVault`, `createBattle`, `joinBattle`, `createGiftPack`. Each returns the `orderId`.
- Lifecycle: `settleOrder`, `claimRefund`, `relayerRefund`.
- Liquidity: `depositLiquidity` (native), `depositLiquidityERC20`, `executeBuyback`, `withdrawSurplus`.
- Admin: `setMachinePrice`, `setMinVaultContributionUsdc6`, `setEscrowTimeout`, `setBuybackLimits`, `pause`, `unpause`, plus OpenZeppelin `AccessControl`.
- Views: `getOrder`, `nextOrderId`, `totalAccountedUsdc6`, `isSolvent`, `usdcBalance`, and public getters for all configuration.
- Defaults: machine prices 0/1/2 = 100,000 / 250,000 / 500,000 (USDC6); min vault contribution 100,000; escrow timeout 1 hour (bounds 10 minutes to 24 hours); max single buyback 100 USDC; daily buyback cap 1,000 USDC; price cap 1,000,000 USDC per pack.
- `OrderEscrowed(bytes32 indexed orderId, OrderKind indexed kind, address indexed payer, uint256 amountUsdc6, uint8 machineId, uint8 packCount, bytes32 refId, bytes32 walrusCommitHash, uint64 refundAfter)` is emitted exactly as specified. Gift orders also emit `GiftPackEscrowed(orderId, giftIdHash, recipient)`.

### 3.2 Verified security properties

| Property | Mechanism | Evidence |
|---|---|---|
| **Escrow isolation** | `executeBuyback` and `withdrawSurplus` check against `availableLiquidityUsdc6` only; locked escrow is a separate counter that only refunds and `settleOrder` can reduce | Unit tests with 50,000 USDC locked and a few USDC available (`InsufficientLiquidity`); invariants (locked == sum of pending orders; available == deposits + settled - buybacks - withdrawn); fork test draining available to 0 leaves balance == locked exactly |
| **Pause-safe permissionless refunds** | `claimRefund` and `relayerRefund` have no `whenNotPaused`; `claimRefund` needs only `status == PENDING` and `block.timestamp >= refundAfter` | Unit and fork tests: refunds succeed while paused, even after the deadline; new orders, deposits, settlement and buybacks revert with `EnforcedPause` |
| **Relayer cannot take refundable orders** | `settleOrder` reverts `OrderExpired` when `block.timestamp >= refundAfter` | Unit and fuzz boundary tests; fork test at exact timestamps (section 8.2) |
| **Replay / collision resistance** | `orderId = keccak256(abi.encode(address(this), block.chainid, payer, kind, refId, orderNonce[payer]++))`, plus an `OrderAlreadyExists` guard; buybacks use `usedBuybacks[pullIdHash]`, set only on success | Unit tests (replay reverts, failed attempt does not burn the pull id); invariants (terminal states never change) |
| **State machine** | `NONE -> PENDING -> SETTLED or REFUNDED`; both end states are final | Unit tests (double settle, double refund, refund after settle); invariant (g) |
| **Buyback caps** | `amount <= availableLiquidity`, `amount <= maxSingleBuybackUsdc6`, and `spent + amount <= dailyBuybackCapUsdc6` in a fixed 24h window (reset on the first buyback after expiry). Lowering the cap below existing spend cannot underflow | Unit tests at `start+1d-1` and `start+1d`; fuzz tests; invariant (f); fork test over a full window |
| **Surplus bounds** | `withdrawSurplus` requires admin, nonzero recipient and amount, and `amount <= availableLiquidityUsdc6`; allowed while paused so admin can respond to incidents | Unit, fuzz, invariant and fork tests |
| **Reentrancy** | `nonReentrant` on all state-changing entrypoints; checks-effects-interactions; ERC-20 payouts only | Hook-token tests re-entering `claimRefund`, `relayerRefund`, `executeBuyback`, `withdrawSurplus` and `openPackWithERC20`: all revert with `ReentrancyGuardReentrantCall`, funds paid once |
| **Payment exactness** | Fixed-price orders require exact `price * packCount`; pack count in {1,3,5}; dust and zero rejected; ERC-20 delta checked | Unit and fuzz tests; fork tests on the real token |
| **CREATE2-safe constructor** | `constructor(address admin, address relayer, address pauser)`: roles never come from `msg.sender` | Fork test: the factory holds no roles |
| **Solvency** | Every entrypoint moves `locked`/`available` and the token balance by the same amount | Invariants (a), (d), (e), (h) over 16,384 random calls per run, and on the fork |

Router invariants (8): (a) solvency, (b) locked == sum of PENDING orders, (c) available == deposits + settled - buybacks - surplus, (d) paid in == paid out + locked + available, (e) native balance == ERC-20 balance x 1e12, (f) daily spend within cap, (g) order state matches the ghost state machine, (h) native supply conserved.

### 3.3 Accepted design risks (documented in NatSpec)

1. **Relayer-attested settlement (reviewer rated Critical against a strict "trustless" reading; accepted by design).** `settleOrder(orderId, walrusRevealSha256)` is relayer-only, as specified. The `walrusRevealSha256` anchor is emitted but **not verified on-chain**. A compromised relayer could settle unfulfilled PENDING orders before their deadlines (removing the payers' refund right) and pay the liquidity out through `executeBuyback`. Mitigations in the code: it cannot settle on or after `refundAfter`; buybacks are limited by available liquidity, the single cap (100 USDC default) and the daily cap (1,000 USDC default); pause, role revocation and `withdrawSurplus` are available as incident response. The trustless guarantee therefore applies to *unsettled* funds (timeout refunds always work) but not to funds the relayer has attested as fulfilled. Removing this trust needs payer-signed settlement or on-chain proof of fulfillment, which would change the specified interface.
2. **USDC issuer blocklist (Medium).** All custody is one canonical USDC balance. If the issuer blocklists the router, refunds, buybacks and withdrawals revert, and switching between native and ERC-20 payout does not help (same asset). Operational response: monitor the blocklist, pause new orders, escalate with the issuer.
3. **Role cardinality (Low).** `AccessControl` allows unlimited holders per role. Keep the relayer set minimal and watch `RoleGranted` / `RoleRevoked`.
4. **Untracked funds.** Funds sent by forced means (selfdestruct, block rewards) are not accounted and cannot be withdrawn via `withdrawSurplus`. They do not affect solvency or accounting (verified on the fork). There is no rescue function by design.
5. **Join amounts are not validated on-chain.** `joinBattle` accepts any positive amount; the relayer checks the entry fee off-chain and uses `relayerRefund` on a mismatch.
6. **Fixed 24h buyback window**, not a sliding window (a burst at the end of one window plus the start of the next can reach up to twice the daily cap in a short period).

### 3.4 Review findings and remediation (router)

| Round | Severity | Finding | Resolution |
|---|---|---|---|
| 1 | Medium | Constructor accepted any six-decimal token, but native deposits assume the token shares Arc's native pool | Token hard-wired to the canonical address; constructor reduced to `(admin, relayer, pauser)` |
| 1 | Medium | USDC issuer blocklist could freeze refunds | Documented risk and incident procedure (accepted) |
| 1 | Low | Errors carried no diagnostic values | Added context arguments to all nontrivial errors |
| 1 | Low | No upgrade strategy declared | `@custom:upgrade-strategy` added to both contracts (non-upgradeable) |
| 1 | Critical (functional review) | Relayer can settle unfulfilled orders | Accepted by design, documented (3.3 item 1) |
| 2 | Low | Configuration errors lacked context | `MachinePriceTooHigh`, `InvalidEscrowTimeout`, `InvalidBuybackLimits`, `InvalidPackCount`, `MachineDisabled` now carry values |
| 2 | Low | Unbounded role cardinality | Operational policy documented |
| 3 | n/a | No material findings from either reviewer | n/a |

## 4. `SealPackSlab.sol`: findings in the original and fixes applied

The original contract was reviewed function by function before hardening. Severity reflects impact on custody integrity.

### 4.1 Findings table

| ID | Severity | Original behaviour | Impact | Fix applied |
|---|---|---|---|---|
| S-1 | **High** | `setVaultCustodian` switched custody immediately, in one step | A typo or wrong address instantly and permanently hands every `onlyVault` power (mint, withdraw, burn, URIs) to the wrong account; no recovery | Two-step transfer: `setVaultCustodian` only proposes (`pendingVaultCustodian`); the new address must call `acceptVaultCustodian`; `cancelVaultCustodianTransfer` added; events `VaultCustodianTransferStarted/Canceled`, `VaultCustodianUpdated` |
| S-2 | **Medium** | `mintVaulted` for an already-minted `cardInstanceId` returned the stored `tokenId` even when that token had been burned | After a buyback burn, a replay "succeeds" and returns a dead token id, so the backend believes a slab exists. Provenance integrity break | Burned card instances revert with `CardInstanceBurned(tokenId)` permanently; replay of a live token still returns the same id with no state change or events |
| S-3 | **Medium** | `mintVaulted(custodian, …)` allowed any `custodian` argument, while withdraw/burn require `owner == vaultCustodian` | Slabs minted to another address cannot be withdrawn or burned by the vault: stranded assets | `custodian` must equal `vaultCustodian`, else `CustodianMismatch(supplied, expected)`. Signature unchanged |
| S-4 | **Medium** | `withdrawToWallet` sent slabs to any recipient, including contracts without ERC-721 receiver support and the slab contract itself | Permanently locked NFTs | `withdrawToWallet` reverts `RecipientIsContract` for code-bearing recipients; new `safeWithdrawToWallet` performs the `onERC721Received` check; recipients of zero, `address(this)` and the custodian itself are rejected |
| S-5 | **Medium** | `_transfer` allowed `to == address(this)` | Tokens permanently locked in the slab | `to == address(this)` reverts `ERC721InvalidReceiver` |
| S-6 | **Medium** | Custodian rotation did not account for slabs owned by the old custodian | After rotation the new custodian cannot withdraw or burn them (`owner != vaultCustodian`) | Behaviour kept (a lazy migration would let a new custodian seize an ex-custodian's personal holdings); documented in NatSpec: the old custodian must `transferFrom` the slabs to the new one. Tested end to end, including the fork |
| S-7 | **Medium** | No emergency stop | No way to halt minting or movement during an incident | `Pausable` with an optional `pauser` (`setPauser`); custodian or pauser can `pause`; only the custodian can `unpause`; blocks mint, withdraw, burn and transfers; approvals stay allowed |
| S-8 | **Low** | No reentrancy guard; `safeTransferFrom` called the receiver after state changes but nothing prevented re-entry into other entry points | Hostile receiver (for example a contract custodian) could re-enter vault functions mid-flow | `ReentrancyGuard` on transfers, mints, withdrawals and burns; internal helpers avoid nested guard calls. Tested with attacking receivers |
| S-9 | **Low** | Receiver check made a raw call with a generic message | Receiver revert reasons were lost; weak error context | OpenZeppelin-style `try/catch`: bubbles non-empty receiver revert data, otherwise `ERC721InvalidReceiver` |
| S-10 | **Low** | `burnVaulted` left the token-specific URI in storage | Stale data and wasted storage | `delete _tokenURIs[tokenId]` on burn (provenance and card-hash lookup kept, `burned = true`) |
| S-11 | **Low** | `setBaseURI` / `setTokenURI` emitted no events | Indexers could not track metadata changes | `BaseURIUpdated`, `TokenURIUpdated`, and ERC-4906 `MetadataUpdate` / `BatchMetadataUpdate`; `supportsInterface(0x49064906)` |
| S-12 | **Low** (found by fuzzing in this review) | `_isApprovedOrOwner` compared `getApproved(tokenId) == spender`; an unset approval is `address(0)`, so `spender == address(0)` passed | A zero-address caller would be treated as approved. Not reachable in practice (no transaction can originate from the zero address), but a standard defence is missing | `spender != address(0)` required; two regression tests added |
| S-13 | Informational | Constructor set the custodian to `msg.sender` | Behind a CREATE2 factory the factory would become the custodian, locking the contract | Explicit `initialCustodian` constructor argument (non-zero) |
| S-14 | Informational | Revert strings, `nextTokenId` naming, `abi.encodePacked` URL join, mutable metadata | Clarity and gas. `nextTokenId` is the last minted id (first token is 1). Metadata is mutable by the custodian (trust assumption) | Custom errors throughout, full NatSpec, `string.concat` for URLs, behaviour documented |

### 4.2 Backwards compatibility

Preserved: `mintVaulted`, `withdrawToWallet`, `burnVaulted`, `slabProvenance`, `tokenByCardHash`, `vaultCustodian`, `nextTokenId`, `setBaseURI`, `setTokenURI`, `baseURI`, `name`, `symbol`, `tokenURI`, `supportsInterface`, all ERC-721 methods, and all original events.

Intentional behaviour changes integrators must know:

1. **Constructor is now `(string initialBaseURI, address initialCustodian)`.**
2. `setVaultCustodian` only *proposes*; the new custodian must call `acceptVaultCustodian()`.
3. `mintVaulted` requires `custodian == vaultCustodian` and reverts for burned card instances.
4. `withdrawToWallet` reverts for contract recipients; use `safeWithdrawToWallet` for smart-contract wallets.
5. Errors are custom errors instead of revert strings (any client matching the old strings must be updated).

### 4.3 Slab trust assumptions

- The custodian key is a single point of trust: it owns every vaulted slab and can mint, burn, withdraw, change metadata and set the pauser. Use a multisig.
- Metadata is mutable by the custodian. If immutable provenance is required, anchor the URI content hash off-chain (the contract already stores the Walrus SHA-256 in `slabProvenance`).
- Approvals made by a user remain valid while the contract is paused and can be used after unpausing.

## 5. Slither (final run on the final source)

Command per contract: `slither contracts/<Name>.sol --json /tmp/slither-<Name>.json --filter-paths node_modules`, run on the final source (after the last slab edit).

### 5.1 `SealPackVaultRouter.sol`: 11 results (0 High, 4 Medium, 7 Low)

| Impact | Detector | Count | Triage |
|---|---|---|---|
| Medium | `locked-ether` | 1 | **False positive.** The router has payable functions and no native withdrawal. On Arc, native and ERC-20 USDC are one pool, so native deposits are withdrawn through the ERC-20 payout path. Verified on the fork: native-funded orders refund correctly. This contract is Arc-only (hard-wired token), so it must not be deployed on a chain where native and ERC-20 balances are separate |
| Medium | `incorrect-equality` (`order.kind == OrderKind.GIFT_PACK`) | 1 | **False positive.** Enum comparison, not a balance or time equality |
| Medium | `uninitialized-local` (`order` in `_submitPack`, `_submitContribution`) | 2 | **False positive.** Memory struct deliberately starts zeroed, then every field is assigned before storage |
| Low | `timestamp` | 7 | **Intended.** `refundAfter`, buyback window and escrow deadlines are time based; minute-scale validator skew is irrelevant at 10 minute to 24 hour timeouts |

### 5.2 `SealPackSlab.sol`: 4 results (0 High, 0 Medium, 1 Low, 1 Informational, 2 Optimization)

| Impact | Detector | Triage |
|---|---|---|
| Low | `missing-zero-check` (`setPauser`) | **Intentional.** Setting the pauser to zero disables the extra pauser; the custodian can always pause |
| Informational | `assembly` (`_checkOnERC721Received`) | **Accepted.** Used only to bubble the receiver's revert data verbatim (same pattern as OpenZeppelin) |
| Optimization | `constable-states` (`_name`, `_symbol`) | **Not changed.** Gas-only and the review scope was closed; can be made `constant` in a later revision with no ABI change |

An earlier run (before the final edits) reported a High `encode-packed-collision` on the `tokenURI` URL join. It was a false positive (the second operand is digits only) and was removed anyway by switching to `string.concat`; it no longer appears.

## 6. Foundry results (final: 262 / 262)

Command: `forge test` (full project). Repeated with `--fuzz-seed 424242`: also 262 / 262. Fuzz runs 256 per test, invariant runs 256, depth 64, `fail_on_revert = true` (configured in `foundry.toml`).

| Suite | Tests |
|---|---|
| `SealPackVaultRouter.t.sol` (core) | 35 |
| `SealPackVaultRouter.Admin.t.sol` | 14 |
| `SealPackVaultRouter.Lifecycle.t.sol` | 26 |
| `SealPackVaultRouter.Buyback.t.sol` (incl. reentrancy) | 19 |
| `SealPackVaultRouter.Fuzz.t.sol` | 13 fuzz |
| `SealPackVaultRouter.invariant.t.sol` | 8 invariants |
| **Router total** | **115** (94 unit, 13 fuzz, 8 invariant) |
| `SealPackSlab.t.sol` | 29 |
| `SealPackSlab.Vault.t.sol` | 35 |
| `SealPackSlab.Admin.t.sol` | 29 |
| `SealPackSlab.ERC721.t.sol` | 35 |
| `SealPackSlab.ZeroSpender.t.sol` (regression for S-12) | 2 |
| `SealPackSlab.Fuzz.t.sol` | 12 fuzz |
| `SealPackSlab.invariant.t.sol` | 5 invariants |
| **Slab total** | **147** (130 unit, 12 fuzz, 5 invariant) |
| **Grand total** | **262 passed, 0 failed, 0 skipped** |

Coverage highlights:

- Router: every external function, every custom error, access control for every guarded function, both payment rails, dust and exactness fuzzing, refund/settle timing boundaries, cap and window arithmetic, blocklisted-router and fee-on-transfer tokens, hostile reentrant payers and recipients, and the eight solvency and accounting invariants with a handler covering deposits, all five order kinds on both rails, settlement, refunds with time warps, buybacks, surplus withdrawals, pause toggles and limit changes.
- Slab: constructor, ERC-165 ids, mint idempotency and burned-card replay, withdraw and safe-withdraw (EOA, receiver, non-receiver, wrong magic value, reverting receiver, reentrancy), burn, two-step custody including non-migration of old-custodian slabs, pause and pauser rules, full ERC-721 behaviour, metadata events, large-id `tokenURI` formatting, and five ghost-accounting invariants.
- Test mocks model the Arc unified pool: an ERC-20 etched at `0x3600…0000` whose balance and transfers move native balance.
- Two slab tests read raw storage slots and are tied to the current storage layout.

## 7. Constructor arguments

| Contract | Constructor | Notes |
|---|---|---|
| `SealPackVaultRouter` | `(address admin, address relayer, address pauser)` | All three must be non-zero. Roles are never taken from `msg.sender`, so the CREATE2 factory is safe. The USDC token is not an argument (hard-wired) |
| `SealPackSlab` | `(string initialBaseURI, address initialCustodian)` | `initialCustodian` must be non-zero and becomes `vaultCustodian`. An empty base URI is allowed and can be set later with `setBaseURI` |

The fork runs used the throwaway fork deployer for all three router roles and as the slab custodian, with an empty base URI. These are test values only. Real deployments need real addresses (next section).

## 8. Arc Testnet fork verification

Runner: `contracts/test-integration/run-fork-verify.ts`. For each contract it starts a fresh fork of Arc Testnet (chain 5042002, `anvil-arc`, real USDC state at `0x3600…0000`), deploys the final bytecode through the `Create2Factory`, runs the integration script, and always tears the fork process group down in a `finally` block (also on SIGINT/SIGTERM). After the final run: "leftover fork processes after teardown: none". The artifacts were rebuilt after the last source edit, and the final run was started after that build.

| Script | Result |
|---|---|
| `SealPackVaultRouter.integration.test.ts` | **36 / 36 pass** |
| `SealPackSlab.integration.test.ts` | **9 / 9 pass** |
| **Total (single clean run, final bytecode)** | **45 / 45 pass, 0 failed** |

Router checks include: constructor roles and defaults, factory holds no roles, balance parity (`usdcBalance * 1e12 == native balance`) at several points, all five order kinds on both rails with exact balance deltas and events, dust / zero / wrong-value / pack-count / disabled-machine reverts, `depositLiquidity` and `depositLiquidityERC20`, settlement, buybacks (single cap, daily cap and window reset, replay, access control), `withdrawSurplus` (including while paused), cross-rail refunds, pause behaviour, admin setters, the plain-send test and forced funding.

Slab checks include: constructor state on the fork, mint and idempotent replay, metadata events, withdraw (EOA, contract and invalid recipients), safe withdraw to a receiver and a non-receiver, full transfer matrix, burn and burned-card replay, pause and pauser rules, and two-step custodian rotation with explicit migration of the old custodian's slabs.

### 8.1 Why 23 of 34 checks failed in the first attempt

All failures were defects in the first test script, not in the contracts:

1. **Revert classification.** The helper looked for the error name in message text, but the node mines transactions that fail with explicit gas and the decoded error name lives elsewhere. The script now simulates with `eth_call` to decode custom errors and, for transactions that must be observed on-chain, sends with explicit gas and decodes the revert data with `debug_traceTransaction`.
2. **Refund accounting.** Refund checks compared the payer's ERC-20 balance change to the bare principal, but the payer also paid gas from the same unified pool (for example 498,529 instead of 500,000). The checks now assert the native balance change exactly (principal minus gas) and that the ERC-20 view moves with the pool.
3. **Cascading state.** One failed test left the router paused, which broke later tests. The script now unpauses before dependent tests.

Slab script expectations were also corrected to the contract's actual (correct) error ordering: zero recipient reverts `ERC721InvalidReceiver`, the slab address reverts `RecipientIsContract`, and a nonexistent token reverts `ERC721NonexistentToken`.

### 8.2 `claimRefund` and `settleOrder` boundaries on the fork

Transactions were mined at exact block timestamps (`evm_setNextBlockTimestamp`) with explicit gas and no simulation, so the on-chain comparison itself was observed:

| Timestamp vs `refundAfter` | Call | Observed |
|---|---|---|
| `refundAfter - 1` | `claimRefund` | Reverts `RefundNotReady`; order stays PENDING |
| `refundAfter` | `claimRefund` | Succeeds; payer receives the principal (native balance change exact, net of gas) |
| `refundAfter - 1` | `settleOrder` | Succeeds; order SETTLED |
| `refundAfter` | `settleOrder` | Reverts `OrderExpired`; order stays PENDING; payer then claims the refund |

This confirms the contract rule: refunds are available when `block.timestamp >= refundAfter`, and the relayer's settlement window closes at exactly the same instant.

### 8.3 The plain native send

The first run reported "expected revert but call succeeded". This was a **test-script bug**, not Arc or anvil behaviour and not a contract risk: the script treated `sendTransaction` returning a hash as success, but a hash is returned as soon as the transaction is accepted, before it is mined. The corrected test reads the receipt and traces the revert. On the fork:

- Plain send of 1 USDC to the router: receipt `reverted` (empty revert data); router native and ERC-20 balances unchanged.
- Empty zero-value call: `reverted`.
- Unknown selector with value: `reverted`.
- `eth_call` of the plain send also reverts.

The router has no `receive()` or `fallback()`, so a plain send cannot succeed. The only way to put funds in without an entrypoint is a forced send. The fork test forces 7.000000000123 USDC onto the router: `isSolvent()` stays true, `lockedEscrowUsdc6` and `availableLiquidityUsdc6` are unchanged, and the extra funds cannot be taken out through `withdrawSurplus`. That is a documented limitation, not a vulnerability.

### 8.4 Limits of the fork evidence

- A fork runs against a copy of Arc Testnet state; it is not a live-network deployment. Nothing was broadcast.
- The fork does not validate the issuer's real blocklist behaviour, mainnet USDC behaviour, or the relayer's off-chain logic.
- The test accounts and the single fork deployer for all roles are not representative of production role separation.

## 9. Mainnet role-separation checklist

Do not copy the single-deployer role assignment used in tests. Before any mainnet use:

- [ ] Obtain an independent third-party audit of both contracts. This report is not one.
- [ ] Router `admin` (`DEFAULT_ADMIN_ROLE`): a **multisig** (for example 3-of-5) with hardware-wallet signers and a timelock process for config changes. It controls prices, caps, timeouts, role management and `withdrawSurplus`.
- [ ] Router `relayer` (`RELAYER_ROLE`): a **dedicated hot key** (or a small, monitored set) used only by the fulfillment service, separate from admin and pauser. Its blast radius is bounded by the buyback caps, so size `maxSingleBuybackUsdc6` and `dailyBuybackCapUsdc6` to operational need, not to the default values. Rotate with `grantRole` / `revokeRole`.
- [ ] Router `pauser` (`PAUSER_ROLE`): a separate key or small multisig that is fast to reach (pausing is low risk because refunds keep working), and not the same as the relayer.
- [ ] The admin must not also hold `RELAYER_ROLE`; revoke any unneeded role from the deployer after setup, and confirm with `hasRole` that the CREATE2 factory and deployer hold nothing.
- [ ] Alert on `RoleGranted`, `RoleRevoked`, `Paused`, `Unpaused`, `BuybackLimitsUpdated`, `EscrowTimeoutUpdated`, `MachinePriceUpdated`, `SurplusWithdrawn`, and on any `BuybackPaid` above a threshold.
- [ ] Monitor `isSolvent()` and the gap between `usdcBalance()` and `totalAccountedUsdc6()`.
- [ ] Monitor the USDC issuer's blocklist for the router address and rehearse the pause and escalation procedure.
- [ ] Slab `initialCustodian`: a **multisig** (it owns all vaulted slabs and holds every `onlyVault` power). Never an EOA hot key.
- [ ] Slab `pauser`: a separate, quickly reachable key (set with `setPauser`); only the custodian can unpause.
- [ ] Custodian rotation: propose with `setVaultCustodian`, accept from the new address, then move all slabs held by the old custodian with `transferFrom` (the old custodian's holdings are not migrated automatically). Verify with `ownerOf` and `balanceOf`.
- [ ] Use `safeWithdrawToWallet` for smart-contract wallets; `withdrawToWallet` is for EOAs only.
- [ ] Update any client that matches the old revert strings, and the deployment tooling for the new constructor signatures.
- [ ] Re-run the full test and fork suites against the exact bytecode and constructor arguments that will be deployed. Mainnet deployment is done by you, from your own wallet, outside Arc Studio.

## 10. Residual risks and recommendations

1. Relayer-attested settlement is the main trust assumption (3.3 item 1). If stronger guarantees are needed, add payer-signed settlement or on-chain fulfillment proof; this changes the interface.
2. Router is Arc-only by design (hard-wired token and unified-pool assumption). Do not redeploy it unchanged to another chain.
3. The slab custodian is a single privileged address; use a multisig and a pauser.
4. `constable-states` gas optimisation for `_name` / `_symbol` is pending and optional.
5. Keep the audit corpus honest: this review ran against the final source whose SHA-256 prefixes are `ef1aa0256e36cbf9` (`SealPackSlab.sol`) and `65133f185d1f0ea8` (`SealPackVaultRouter.sol`). Any later edit invalidates these results.
