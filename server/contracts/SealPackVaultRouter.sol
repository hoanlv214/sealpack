// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";

/**
 * @title SealPackVaultRouter
 * @custom:upgrade-strategy Non-upgradeable. Immutable code, no proxy; a fix requires a new deployment and a planned migration.
 * @notice Unified USDC escrow and capped buyback liquidity for SealPack on Arc.
 * @dev Arc native USDC and its ERC-20 representation share ONE balance pool:
 * native balance in 18 decimals equals ERC-20 balance in 6 decimals times 1e12.
 * All accounting uses 6-decimal USDC, never the sum of both representations.
 * Only the canonical USDC precompile address is valid because native and ERC-20
 * USDC are one pool on Arc; the token is hard-wired, non-rebasing and fee-free.
 * Admins control roles, pricing, limits, timeout and available-liquidity withdrawals.
 * Relayer trust model: the relayer attests fulfillment off-chain; settleOrder cannot
 * be forced by anyone else and is rejected on/after refundAfter. A compromised
 * relayer can settle unfulfilled PENDING orders before their deadline, then pay
 * liquidity out through executeBuyback only within available liquidity,
 * maxSingleBuybackUsdc6 and the fixed 24h cap. Relayers can immediately refund
 * pending orders. Admin should use pause + withdrawSurplus/role revocation as
 * incident response (pause requires PAUSER_ROLE). Walrus anchors are emitted but
 * not verified on-chain.
 * USDC issuer risk: all custody is the one canonical USDC; if the issuer blocklists
 * this contract, refunds/buybacks/withdrawals revert, native and ERC-20 rails being
 * the same asset. Monitor the canonical USDC blocklist, pause new orders at first
 * sign, and escalate with the issuer; native payouts are not a workaround because
 * both rails are the same asset.
 *
 * Operational policy: DEFAULT_ADMIN_ROLE, RELAYER_ROLE and PAUSER_ROLE holders
 * must be multisig/controlled accounts. Each additional RELAYER_ROLE holder
 * independently gains settlement and buyback power inside the shared caps.
 * The admin should keep the relayer set minimal, rotate by grantRole/revokeRole,
 * and treat role grants and revocations as monitored governance events
 * (RoleGranted/RoleRevoked).
 *
 * Untracked funds donated via direct transfer or forced sends are not accounted
 * and cannot be withdrawn by withdrawSurplus.
 * At and after refundAfter only refunds may consume a pending order's escrow.
 * All payouts use ERC-20 SafeERC20 transfers, including native-funded refunds.
 * There is deliberately no receive() or fallback(): native payments must enter
 * through an explicit payable function. Forced/unaccounted funds are not credited.
 * Constructor roles are explicit and do not trust the CREATE2 factory caller.
 */
contract SealPackVaultRouter is AccessControl, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    /// @notice Supported off-chain fulfillment workflows, in canonical ABI order.
    enum OrderKind { PACK_OPEN, GRAIL_VAULT, BATTLE_CREATE, BATTLE_JOIN, GIFT_PACK }
    /// @notice Order lifecycle; NONE denotes an unused identifier.
    enum OrderStatus { NONE, PENDING, SETTLED, REFUNDED }

    /// @notice Immutable payment metadata and mutable lifecycle of an escrow order.
    struct Order {
        /// @notice Original payer and sole timeout-refund claimant.
        address payer;
        /// @notice Fulfillment workflow.
        OrderKind kind;
        /// @notice Current lifecycle status.
        OrderStatus status;
        /// @notice Informational payment rail; does not select an accounting pool.
        bool paidNative;
        /// @notice Machine identifier, or zero for non-machine orders.
        uint8 machineId;
        /// @notice Number of packs, or zero for non-machine orders.
        uint8 packCount;
        /// @notice Escrowed amount in 6-decimal USDC.
        uint256 amountUsdc6;
        /// @notice Inclusive timestamp at which payer refunds become available.
        uint64 refundAfter;
        /// @notice Pool, vault, battle, or gift reference hash.
        bytes32 refId;
        /// @notice Optional Walrus commitment anchor.
        bytes32 walrusCommitHash;
        /// @notice Gift recipient; zero for all other kinds.
        address recipient;
    }

    /// @notice Role authorized to settle/refund orders and execute buybacks.
    bytes32 public constant RELAYER_ROLE = keccak256("RELAYER_ROLE");
    /// @notice Role authorized to pause and unpause new activity.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    /// @notice Native 18-decimal units per 6-decimal USDC unit.
    uint256 public constant NATIVE_SCALE = 1e12;
    /// @notice Maximum configurable per-pack machine price in USDC base units.
    uint256 public constant MAX_MACHINE_PRICE_USDC6 = 1_000_000e6;
    /// @notice Minimum configurable escrow timeout.
    uint256 public constant MIN_ESCROW_TIMEOUT = 10 minutes;
    /// @notice Maximum configurable escrow timeout.
    uint256 public constant MAX_ESCROW_TIMEOUT = 24 hours;

    /// @notice Canonical Arc USDC token; also represents native-funded balances.
    IERC20 public constant usdc = IERC20(0x3600000000000000000000000000000000000000);
    /// @notice Per-pack USDC prices; zero disables a machine.
    mapping(uint8 => uint256) public machinePrices;
    /// @notice Next unique order nonce for each payer.
    mapping(address => uint256) public orderNonce;
    /// @notice Replay protection for successfully paid buyback pull identifiers.
    mapping(bytes32 => bool) public usedBuybacks;
    /// @notice Stored orders, exposed as complete structs through getOrder.
    mapping(bytes32 => Order) private _orders;
    /// @notice Pending refundable principal in 6-decimal USDC.
    uint256 public lockedEscrowUsdc6;
    /// @notice Settled/deposited USDC available for buybacks and admin withdrawals.
    uint256 public availableLiquidityUsdc6;
    /// @notice Minimum vault contribution in 6-decimal USDC.
    uint256 public minVaultContributionUsdc6 = 100_000;
    /// @notice Timeout applied to newly created orders only, in seconds.
    uint256 public escrowTimeout = 1 hours;
    /// @notice Maximum amount of one buyback in 6-decimal USDC.
    uint256 public maxSingleBuybackUsdc6 = 100e6;
    /// @notice Maximum buyback spending in one fixed 24-hour window.
    uint256 public dailyBuybackCapUsdc6 = 1_000e6;
    /// @notice Start timestamp of the current fixed 24-hour buyback window.
    uint256 public dailyWindowStart;
    /// @notice Amount spent in the current buyback window, in 6-decimal USDC.
    uint256 public dailyBuybackSpent;

    /// @notice An address required to be nonzero was zero.
    error ZeroAddress();
    /// @notice A positive payment or configuration amount was zero.
    error ZeroAmount();
    /// @notice Configured USDC does not report six decimals.
    /// @param supplied Reported token decimals.
    error InvalidUsdcDecimals(uint8 supplied);
    /// @notice Native payment contains a fractional 6-decimal USDC unit.
    /// @param supplied Native payment in 18-decimal units.
    /// @param requiredMultiple Required native-unit payment multiple.
    error DustNotAllowed(uint256 supplied, uint256 requiredMultiple);
    /// @notice Machine price is zero and the machine is disabled.
    /// @param machineId Disabled machine identifier.
    error MachineDisabled(uint8 machineId);
    /// @notice Pack count is not one of 1, 3, or 5.
    /// @param supplied Supplied pack count.
    error InvalidPackCount(uint8 supplied);
    /// @notice Native payment does not equal the exact quoted total.
    /// @param supplied Supplied payment in USDC6.
    /// @param expected Required payment in USDC6.
    error IncorrectPayment(uint256 supplied, uint256 expected);
    /// @notice Machine price exceeds the maximum configured price bound.
    /// @param supplied Supplied per-pack price in USDC6.
    /// @param maximum Maximum per-pack price in USDC6.
    error MachinePriceTooHigh(uint256 supplied, uint256 maximum);
    /// @notice Contribution does not reach the minimum vault contribution.
    /// @param supplied Supplied contribution in USDC6.
    /// @param minimum Minimum vault contribution in USDC6.
    error ContributionTooSmall(uint256 supplied, uint256 minimum);
    /// @notice Computed identifier has already been used.
    /// @param orderId Already-used order identifier.
    error OrderAlreadyExists(bytes32 orderId);
    /// @notice Requested transition requires a pending order.
    /// @param status Current order lifecycle status.
    error OrderNotPending(OrderStatus status);
    /// @notice Settlement is forbidden once the refund deadline is reached.
    /// @param refundAfter Inclusive timestamp at which settlement becomes forbidden.
    error OrderExpired(uint64 refundAfter);
    /// @notice A payer refund was attempted before its deadline.
    /// @param refundAfter Inclusive timestamp at which the payer refund becomes available.
    error RefundNotReady(uint64 refundAfter);
    /// @notice Only the original payer may claim a timeout refund.
    /// @param caller Unauthorized refund claimant.
    /// @param payer Original order payer.
    error NotPayer(address caller, address payer);
    /// @notice ERC-20 balance increase does not exactly match the expected payment.
    /// @param expected Required balance increase in USDC6.
    /// @param received Observed balance increase in USDC6, or zero if the balance decreased.
    error TransferAmountMismatch(uint256 expected, uint256 received);
    /// @notice A buyback pull identifier was already paid.
    /// @param pullIdHash Already-paid pull identifier.
    error BuybackAlreadyUsed(bytes32 pullIdHash);
    /// @notice Payment exceeds available liquidity, excluding all locked escrow.
    /// @param requested Requested payment in USDC6.
    /// @param available Available liquidity in USDC6.
    error InsufficientLiquidity(uint256 requested, uint256 available);
    /// @notice A buyback exceeds the configured single-payment cap.
    /// @param requested Requested buyback in USDC6.
    /// @param maxAllowed Maximum single buyback in USDC6.
    error SingleBuybackLimitExceeded(uint256 requested, uint256 maxAllowed);
    /// @notice A buyback would exceed the current 24-hour spending cap.
    /// @param requested Requested buyback in USDC6.
    /// @param remaining Unspent window allowance in USDC6, or zero if spending exceeds the cap.
    error DailyBuybackLimitExceeded(uint256 requested, uint256 remaining);
    /// @notice Buyback limits must satisfy 0 < single maximum <= daily cap.
    /// @param singleMaximum Supplied maximum individual buyback in USDC6.
    /// @param dailyCap Supplied 24-hour buyback cap in USDC6.
    error InvalidBuybackLimits(uint256 singleMaximum, uint256 dailyCap);
    /// @notice Timeout is outside the supported range.
    /// @param supplied Supplied timeout in seconds.
    /// @param minimum Minimum timeout in seconds.
    /// @param maximum Maximum timeout in seconds.
    error InvalidEscrowTimeout(uint256 supplied, uint256 minimum, uint256 maximum);
    /// @notice Refund deadline cannot be represented by a uint64 timestamp.
    /// @param supplied Computed refund deadline.
    /// @param maximum Maximum representable refund deadline.
    error TimestampOverflow(uint256 supplied, uint256 maximum);

    /// @notice An order has been fully funded and its principal locked.
    /// @param orderId Unique order identifier.
    /// @param kind Workflow identifier.
    /// @param payer Original payer.
    /// @param amountUsdc6 Locked amount in 6-decimal USDC.
    /// @param machineId Machine, or zero for non-machine workflows.
    /// @param packCount Packs, or zero for non-machine workflows.
    /// @param refId Pool, vault, battle, or gift reference hash.
    /// @param walrusCommitHash Optional commitment anchor.
    /// @param refundAfter Inclusive refund deadline.
    event OrderEscrowed(
        bytes32 indexed orderId,
        OrderKind indexed kind,
        address indexed payer,
        uint256 amountUsdc6,
        uint8 machineId,
        uint8 packCount,
        bytes32 refId,
        bytes32 walrusCommitHash,
        uint64 refundAfter
    );
    /// @notice A gift order identifies its intended recipient.
    /// @param orderId Funded order identifier.
    /// @param giftIdHash Gift reference hash.
    /// @param recipient Intended gift recipient.
    event GiftPackEscrowed(bytes32 indexed orderId, bytes32 indexed giftIdHash, address indexed recipient);
    /// @notice A relayer settled an order into available liquidity before expiry.
    /// @param orderId Settled order identifier.
    /// @param kind Order workflow.
    /// @param amountUsdc6 Principal released to available liquidity.
    /// @param walrusRevealSha256 Off-chain reveal anchor.
    event OrderSettled(bytes32 indexed orderId, OrderKind indexed kind, uint256 amountUsdc6, bytes32 walrusRevealSha256);
    /// @notice Pending principal was refunded in ERC-20 USDC.
    /// @param orderId Refunded order identifier.
    /// @param payer Refund recipient.
    /// @param amountUsdc6 Refunded principal.
    /// @param byRelayer Whether the relayer initiated the refund.
    /// @param reason Relayer-supplied reason, or empty for payer claims.
    event OrderRefunded(bytes32 indexed orderId, address indexed payer, uint256 amountUsdc6, bool byRelayer, string reason);
    /// @notice A deposit increased available liquidity.
    /// @param depositor Liquidity provider.
    /// @param amountUsdc6 Credited USDC base units.
    /// @param paidNative Whether the native payment rail was used.
    event LiquidityDeposited(address indexed depositor, uint256 amountUsdc6, bool paidNative);
    /// @notice A unique buyback was paid from available liquidity.
    /// @param pullIdHash Unique pull identifier.
    /// @param recipient USDC recipient.
    /// @param amountUsdc6 Amount paid.
    /// @param walrusRevealSha256 Off-chain reveal anchor.
    event BuybackPaid(bytes32 indexed pullIdHash, address indexed recipient, uint256 amountUsdc6, bytes32 walrusRevealSha256);
    /// @notice An admin withdrew available liquidity, never pending escrow.
    /// @param to USDC recipient.
    /// @param amountUsdc6 Amount withdrawn.
    event SurplusWithdrawn(address indexed to, uint256 amountUsdc6);
    /// @notice A machine price was configured; zero disables it.
    /// @param machineId Machine identifier.
    /// @param priceUsdc6 New per-pack price.
    event MachinePriceUpdated(uint8 indexed machineId, uint256 priceUsdc6);
    /// @notice The minimum contribution for future vault orders changed.
    /// @param amountUsdc6 New minimum in USDC base units.
    event MinVaultContributionUpdated(uint256 amountUsdc6);
    /// @notice Timeout for future orders changed; existing deadlines are immutable.
    /// @param timeout New timeout in seconds.
    event EscrowTimeoutUpdated(uint256 timeout);
    /// @notice Buyback limits changed without resetting window spending.
    /// @param maxSingle New single-buyback limit in USDC base units.
    /// @param dailyCap New 24-hour cap in USDC base units.
    event BuybackLimitsUpdated(uint256 maxSingle, uint256 dailyCap);

    /// @notice Initializes explicit roles, canonical USDC, prices and spending window.
    /// @dev Native and ERC-20 USDC are one pool on Arc, so only the hard-wired
    /// canonical precompile address is valid; it must report six decimals.
    /// @param admin Initial default administrator, never inferred from msg.sender.
    /// @param relayer Initial fulfillment/buyback relayer.
    /// @param pauser Initial emergency pauser.
    constructor(address admin, address relayer, address pauser) {
        if (admin == address(0) || relayer == address(0) || pauser == address(0)) {
            revert ZeroAddress();
        }
        uint8 usdcDecimals = IERC20Metadata(address(usdc)).decimals();
        if (usdcDecimals != 6) revert InvalidUsdcDecimals(usdcDecimals);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(RELAYER_ROLE, relayer);
        _grantRole(PAUSER_ROLE, pauser);
        machinePrices[0] = 100_000;
        machinePrices[1] = 250_000;
        machinePrices[2] = 500_000;
        dailyWindowStart = block.timestamp;
    }

    /// @notice Escrows an exactly priced native-USDC pack order.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @param poolIdHash Pool reference hash.
    /// @param walrusCommitHash Off-chain commitment anchor.
    /// @return orderId Unique funded order identifier.
    function openPack(uint8 machineId, uint8 packCount, bytes32 poolIdHash, bytes32 walrusCommitHash)
        external payable nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitPack(OrderKind.PACK_OPEN, true, machineId, packCount, poolIdHash, walrusCommitHash, address(0));
    }

    /// @notice Pulls the exact quoted ERC-20 amount for a pack order.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @param poolIdHash Pool reference hash.
    /// @param walrusCommitHash Off-chain commitment anchor.
    /// @return orderId Unique funded order identifier.
    function openPackWithERC20(uint8 machineId, uint8 packCount, bytes32 poolIdHash, bytes32 walrusCommitHash)
        external nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitPack(OrderKind.PACK_OPEN, false, machineId, packCount, poolIdHash, walrusCommitHash, address(0));
    }

    /// @notice Escrows a native-USDC vault contribution meeting the configured minimum.
    /// @param vaultIdHash Vault reference hash.
    /// @param walrusCommitHash Off-chain commitment anchor.
    /// @return orderId Unique funded order identifier.
    function contributeVault(bytes32 vaultIdHash, bytes32 walrusCommitHash)
        external payable nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitContribution(OrderKind.GRAIL_VAULT, true, _nativeAmount(), vaultIdHash, walrusCommitHash);
    }

    /// @notice Pulls an ERC-20 vault contribution meeting the configured minimum.
    /// @param vaultIdHash Vault reference hash.
    /// @param amountUsdc6 Contribution in USDC base units.
    /// @param walrusCommitHash Off-chain commitment anchor.
    /// @return orderId Unique funded order identifier.
    function contributeVaultWithERC20(bytes32 vaultIdHash, uint256 amountUsdc6, bytes32 walrusCommitHash)
        external nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitContribution(OrderKind.GRAIL_VAULT, false, amountUsdc6, vaultIdHash, walrusCommitHash);
    }

    /// @notice Escrows an exactly priced native-USDC battle creation order.
    /// @param battleIdHash Battle reference hash.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @return orderId Unique funded order identifier.
    function createBattle(bytes32 battleIdHash, uint8 machineId, uint8 packCount)
        external payable nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitPack(OrderKind.BATTLE_CREATE, true, machineId, packCount, battleIdHash, bytes32(0), address(0));
    }

    /// @notice Pulls the exact quoted ERC-20 amount for battle creation.
    /// @param battleIdHash Battle reference hash.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @return orderId Unique funded order identifier.
    function createBattleWithERC20(bytes32 battleIdHash, uint8 machineId, uint8 packCount)
        external nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitPack(OrderKind.BATTLE_CREATE, false, machineId, packCount, battleIdHash, bytes32(0), address(0));
    }

    /// @notice Escrows a positive native-USDC battle entry; relayer validates the fee off-chain.
    /// @param battleIdHash Battle reference hash.
    /// @return orderId Unique funded order identifier.
    function joinBattle(bytes32 battleIdHash)
        external payable nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitContribution(OrderKind.BATTLE_JOIN, true, _nativeAmount(), battleIdHash, bytes32(0));
    }

    /// @notice Pulls a positive ERC-20 battle entry; relayer validates the fee off-chain.
    /// @param battleIdHash Battle reference hash.
    /// @param amountUsdc6 Entry payment in USDC base units.
    /// @return orderId Unique funded order identifier.
    function joinBattleWithERC20(bytes32 battleIdHash, uint256 amountUsdc6)
        external nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        return _submitContribution(OrderKind.BATTLE_JOIN, false, amountUsdc6, battleIdHash, bytes32(0));
    }

    /// @notice Escrows an exactly priced native-USDC gift order; payer retains refund rights.
    /// @param giftIdHash Gift reference hash.
    /// @param recipient Nonzero gift recipient.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @return orderId Unique funded order identifier.
    function createGiftPack(bytes32 giftIdHash, address recipient, uint8 machineId, uint8 packCount)
        external payable nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        if (recipient == address(0)) revert ZeroAddress();
        return _submitPack(OrderKind.GIFT_PACK, true, machineId, packCount, giftIdHash, bytes32(0), recipient);
    }

    /// @notice Pulls an exactly priced ERC-20 gift payment; payer retains refund rights.
    /// @param giftIdHash Gift reference hash.
    /// @param recipient Nonzero gift recipient.
    /// @param machineId Enabled machine identifier.
    /// @param packCount Pack quantity: 1, 3, or 5.
    /// @return orderId Unique funded order identifier.
    function createGiftPackWithERC20(bytes32 giftIdHash, address recipient, uint8 machineId, uint8 packCount)
        external nonReentrant whenNotPaused returns (bytes32 orderId)
    {
        if (recipient == address(0)) revert ZeroAddress();
        return _submitPack(OrderKind.GIFT_PACK, false, machineId, packCount, giftIdHash, bytes32(0), recipient);
    }

    /// @notice Settles pending principal into available liquidity strictly before its deadline.
    /// @param orderId Pending order identifier.
    /// @param walrusRevealSha256 Off-chain reveal anchor; not verified on-chain.
    function settleOrder(bytes32 orderId, bytes32 walrusRevealSha256)
        external onlyRole(RELAYER_ROLE) whenNotPaused nonReentrant
    {
        Order storage order = _orders[orderId];
        if (order.status != OrderStatus.PENDING) revert OrderNotPending(order.status);
        if (block.timestamp >= order.refundAfter) revert OrderExpired(order.refundAfter);
        order.status = OrderStatus.SETTLED;
        lockedEscrowUsdc6 -= order.amountUsdc6;
        availableLiquidityUsdc6 += order.amountUsdc6;
        emit OrderSettled(orderId, order.kind, order.amountUsdc6, walrusRevealSha256);
    }

    /// @notice Refunds expired pending principal to its payer, including while paused.
    /// @param orderId Expired pending order owned by the caller.
    function claimRefund(bytes32 orderId) external nonReentrant {
        Order storage order = _orders[orderId];
        if (msg.sender != order.payer) revert NotPayer(msg.sender, order.payer);
        if (order.status != OrderStatus.PENDING) revert OrderNotPending(order.status);
        if (block.timestamp < order.refundAfter) revert RefundNotReady(order.refundAfter);
        _refund(orderId, order, false, "");
    }

    /// @notice Immediately refunds pending principal to its payer, including while paused.
    /// @param orderId Pending order identifier.
    /// @param reason Off-chain explanation recorded in the refund event.
    function relayerRefund(bytes32 orderId, string calldata reason)
        external onlyRole(RELAYER_ROLE) nonReentrant
    {
        Order storage order = _orders[orderId];
        if (order.status != OrderStatus.PENDING) revert OrderNotPending(order.status);
        _refund(orderId, order, true, reason);
    }

    /// @notice Deposits positive, dust-free native USDC into available liquidity.
    function depositLiquidity() external payable whenNotPaused nonReentrant {
        uint256 amountUsdc6 = _nativeAmount();
        availableLiquidityUsdc6 += amountUsdc6;
        emit LiquidityDeposited(msg.sender, amountUsdc6, true);
    }

    /// @notice Pulls exact ERC-20 USDC into available liquidity; no withdrawal entitlement is minted.
    /// @param amountUsdc6 Positive deposit amount in USDC base units.
    function depositLiquidityERC20(uint256 amountUsdc6) external whenNotPaused nonReentrant {
        if (amountUsdc6 == 0) revert ZeroAmount();
        availableLiquidityUsdc6 += amountUsdc6;
        _pullExact(amountUsdc6);
        emit LiquidityDeposited(msg.sender, amountUsdc6, false);
    }

    /// @notice Pays a unique, capped buyback from available liquidity only.
    /// @dev Uses successive fixed 24-hour windows, not a trailing-time sliding sum.
    /// Resets a window on the first successful payment after its expiry.
    /// @param pullIdHash Unique replay-protected pull identifier.
    /// @param recipient Nonzero payout recipient.
    /// @param amountUsdc6 Positive payout amount in USDC base units.
    /// @param walrusRevealSha256 Off-chain reveal anchor; not verified on-chain.
    function executeBuyback(bytes32 pullIdHash, address recipient, uint256 amountUsdc6, bytes32 walrusRevealSha256)
        external onlyRole(RELAYER_ROLE) whenNotPaused nonReentrant
    {
        if (recipient == address(0)) revert ZeroAddress();
        if (amountUsdc6 == 0) revert ZeroAmount();
        if (usedBuybacks[pullIdHash]) revert BuybackAlreadyUsed(pullIdHash);
        if (amountUsdc6 > availableLiquidityUsdc6) revert InsufficientLiquidity(amountUsdc6, availableLiquidityUsdc6);
        if (amountUsdc6 > maxSingleBuybackUsdc6) revert SingleBuybackLimitExceeded(amountUsdc6, maxSingleBuybackUsdc6);

        bool resetWindow = block.timestamp >= dailyWindowStart + 1 days;
        uint256 spent = resetWindow ? 0 : dailyBuybackSpent;
        // Subtraction also handles an admin lowering the cap below existing spend.
        if (spent > dailyBuybackCapUsdc6 || amountUsdc6 > dailyBuybackCapUsdc6 - spent) {
            revert DailyBuybackLimitExceeded(amountUsdc6, spent > dailyBuybackCapUsdc6 ? 0 : dailyBuybackCapUsdc6 - spent);
        }

        usedBuybacks[pullIdHash] = true;
        if (resetWindow) dailyWindowStart = block.timestamp;
        dailyBuybackSpent = spent + amountUsdc6;
        availableLiquidityUsdc6 -= amountUsdc6;
        usdc.safeTransfer(recipient, amountUsdc6);
        emit BuybackPaid(pullIdHash, recipient, amountUsdc6, walrusRevealSha256);
    }

    /// @notice Withdraws available liquidity only; allowed while paused, never spends locked escrow.
    /// @param to Nonzero USDC recipient.
    /// @param amountUsdc6 Positive amount not exceeding available liquidity.
    function withdrawSurplus(address to, uint256 amountUsdc6)
        external onlyRole(DEFAULT_ADMIN_ROLE) nonReentrant
    {
        if (to == address(0)) revert ZeroAddress();
        if (amountUsdc6 == 0) revert ZeroAmount();
        if (amountUsdc6 > availableLiquidityUsdc6) revert InsufficientLiquidity(amountUsdc6, availableLiquidityUsdc6);
        availableLiquidityUsdc6 -= amountUsdc6;
        usdc.safeTransfer(to, amountUsdc6);
        emit SurplusWithdrawn(to, amountUsdc6);
    }

    /// @notice Configures any uint8 machine identifier; zero price disables it.
    /// @param machineId Machine identifier.
    /// @param priceUsdc6 Per-pack price, at most MAX_MACHINE_PRICE_USDC6.
    function setMachinePrice(uint8 machineId, uint256 priceUsdc6) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (priceUsdc6 > MAX_MACHINE_PRICE_USDC6) revert MachinePriceTooHigh(priceUsdc6, MAX_MACHINE_PRICE_USDC6);
        machinePrices[machineId] = priceUsdc6;
        emit MachinePriceUpdated(machineId, priceUsdc6);
    }

    /// @notice Changes the positive minimum for future vault contributions.
    /// @param amountUsdc6 New positive minimum in USDC base units.
    function setMinVaultContributionUsdc6(uint256 amountUsdc6) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (amountUsdc6 == 0) revert ZeroAmount();
        minVaultContributionUsdc6 = amountUsdc6;
        emit MinVaultContributionUpdated(amountUsdc6);
    }

    /// @notice Changes the timeout for future orders without modifying existing deadlines.
    /// @param timeout Timeout in seconds, from 10 minutes through 24 hours inclusive.
    function setEscrowTimeout(uint256 timeout) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (timeout < MIN_ESCROW_TIMEOUT || timeout > MAX_ESCROW_TIMEOUT) revert InvalidEscrowTimeout(timeout, MIN_ESCROW_TIMEOUT, MAX_ESCROW_TIMEOUT);
        escrowTimeout = timeout;
        emit EscrowTimeoutUpdated(timeout);
    }

    /// @notice Sets buyback caps without resetting already accrued window spending.
    /// @param maxSingle Positive maximum individual buyback amount in USDC base units.
    /// @param dailyCap Window cap, at least maxSingle, in USDC base units.
    function setBuybackLimits(uint256 maxSingle, uint256 dailyCap) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (maxSingle == 0 || maxSingle > dailyCap) revert InvalidBuybackLimits(maxSingle, dailyCap);
        maxSingleBuybackUsdc6 = maxSingle;
        dailyBuybackCapUsdc6 = dailyCap;
        emit BuybackLimitsUpdated(maxSingle, dailyCap);
    }

    /// @notice Pauses new orders, liquidity deposits, settlements and buybacks, but not refunds/withdrawals.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice Resumes operations gated by whenNotPaused.
    function unpause() external onlyRole(PAUSER_ROLE) {
        _unpause();
    }

    /// @notice Predicts the next order identifier using the payer's current nonce.
    /// @param payer Payer whose nonce is used.
    /// @param kind Intended workflow.
    /// @param refId Intended pool, vault, battle, or gift reference hash.
    /// @return orderId Predicted identifier; changes if that payer creates another order first.
    function nextOrderId(address payer, OrderKind kind, bytes32 refId) public view returns (bytes32 orderId) {
        return keccak256(abi.encode(address(this), block.chainid, payer, kind, refId, orderNonce[payer]));
    }

    /// @notice Reads every field of an order, including its informational payment rail.
    /// @param orderId Order identifier; an unknown identifier returns a NONE-status struct.
    /// @return order Complete stored order.
    function getOrder(bytes32 orderId) external view returns (Order memory order) {
        return _orders[orderId];
    }

    /// @notice Returns unified escrow plus available liquidity, without double-counting native USDC.
    /// @return amountUsdc6 Total accounted USDC base units.
    function totalAccountedUsdc6() public view returns (uint256 amountUsdc6) {
        return lockedEscrowUsdc6 + availableLiquidityUsdc6;
    }

    /// @notice Tests whether the unified token balance covers all accounted funds.
    /// @return solvent True when token balance is at least the total liabilities.
    function isSolvent() external view returns (bool solvent) {
        return usdcBalance() >= totalAccountedUsdc6();
    }

    /// @notice Reads the unified pool through its six-decimal ERC-20 representation.
    /// @return amountUsdc6 USDC balance in base units, including native-funded amounts.
    function usdcBalance() public view returns (uint256 amountUsdc6) {
        return usdc.balanceOf(address(this));
    }

    /// @dev Constructs a priced pack, battle-creation, or gift order for a guarded entrypoint.
    function _submitPack(
        OrderKind kind,
        bool paidNative,
        uint8 machineId,
        uint8 packCount,
        bytes32 refId,
        bytes32 walrusCommitHash,
        address recipient
    ) internal returns (bytes32) {
        if (packCount != 1 && packCount != 3 && packCount != 5) revert InvalidPackCount(packCount);
        uint256 price = machinePrices[machineId];
        if (price == 0) revert MachineDisabled(machineId);
        Order memory order;
        order.kind = kind;
        order.paidNative = paidNative;
        order.machineId = machineId;
        order.packCount = packCount;
        order.amountUsdc6 = price * uint256(packCount);
        order.refId = refId;
        order.walrusCommitHash = walrusCommitHash;
        order.recipient = recipient;
        return _escrow(order);
    }

    /// @dev Constructs a positive vault contribution or battle-entry order.
    function _submitContribution(
        OrderKind kind, bool paidNative, uint256 amountUsdc6, bytes32 refId, bytes32 walrusCommitHash
    ) internal returns (bytes32) {
        if (amountUsdc6 == 0) revert ZeroAmount();
        if (kind == OrderKind.GRAIL_VAULT && amountUsdc6 < minVaultContributionUsdc6) {
            revert ContributionTooSmall(amountUsdc6, minVaultContributionUsdc6);
        }
        Order memory order;
        order.kind = kind;
        order.paidNative = paidNative;
        order.amountUsdc6 = amountUsdc6;
        order.refId = refId;
        order.walrusCommitHash = walrusCommitHash;
        return _escrow(order);
    }

    /// @dev Validates native payment, records effects, then pulls ERC-20 funds if needed.
    /// All callers are nonReentrant; failed funding atomically rolls back all effects.
    function _escrow(Order memory order) internal returns (bytes32 orderId) {
        if (order.paidNative && _nativeAmount() != order.amountUsdc6) revert IncorrectPayment(msg.value / NATIVE_SCALE, order.amountUsdc6);
        uint256 deadline = block.timestamp + escrowTimeout;
        if (deadline > type(uint64).max) revert TimestampOverflow(deadline, type(uint64).max);
        orderId = nextOrderId(msg.sender, order.kind, order.refId);
        if (_orders[orderId].status != OrderStatus.NONE) revert OrderAlreadyExists(orderId);

        orderNonce[msg.sender]++;
        order.payer = msg.sender;
        order.status = OrderStatus.PENDING;
        order.refundAfter = uint64(deadline);
        _orders[orderId] = order;
        lockedEscrowUsdc6 += order.amountUsdc6;

        if (!order.paidNative) _pullExact(order.amountUsdc6);
        _emitEscrowed(orderId, order);
    }

    /// @dev Emits the exact canonical escrow event and the optional gift event.
    function _emitEscrowed(bytes32 orderId, Order memory order) internal {
        emit OrderEscrowed(
            orderId, order.kind, order.payer, order.amountUsdc6, order.machineId,
            order.packCount, order.refId, order.walrusCommitHash, order.refundAfter
        );
        if (order.kind == OrderKind.GIFT_PACK) {
            emit GiftPackEscrowed(orderId, order.refId, order.recipient);
        }
    }

    /// @dev Converts positive dust-free msg.value into six-decimal USDC units.
    function _nativeAmount() internal view returns (uint256) {
        if (msg.value == 0) revert ZeroAmount();
        if (msg.value % NATIVE_SCALE != 0) revert DustNotAllowed(msg.value, NATIVE_SCALE);
        return msg.value / NATIVE_SCALE;
    }

    /// @dev Requires the exact incoming balance delta; rejects fee/rebase mismatches.
    function _pullExact(uint256 amountUsdc6) internal {
        uint256 beforeBalance = usdc.balanceOf(address(this));
        usdc.safeTransferFrom(msg.sender, address(this), amountUsdc6);
        uint256 afterBalance = usdc.balanceOf(address(this));
        if (afterBalance < beforeBalance || afterBalance - beforeBalance != amountUsdc6) {
            revert TransferAmountMismatch(amountUsdc6, afterBalance < beforeBalance ? 0 : afterBalance - beforeBalance);
        }
    }

    /// @dev Applies refund effects before paying ERC-20 USDC; caller checked PENDING.
    function _refund(bytes32 orderId, Order storage order, bool byRelayer, string memory reason) internal {
        order.status = OrderStatus.REFUNDED;
        lockedEscrowUsdc6 -= order.amountUsdc6;
        usdc.safeTransfer(order.payer, order.amountUsdc6);
        emit OrderRefunded(orderId, order.payer, order.amountUsdc6, byRelayer, reason);
    }
}
