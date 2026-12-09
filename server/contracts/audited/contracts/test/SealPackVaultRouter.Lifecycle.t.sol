// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {ArcUSDCFeeOnTransferMock as ArcFee} from "./mocks/ArcUSDCMock.sol";

/// settleOrder / claimRefund / relayerRefund / deposits / pause semantics.
contract SealPackVaultRouterLifecycleTest is RouterTestBase {
    bytes32 internal id;
    uint256 internal constant AMT = 250_000;

    function setUp() public override {
        super.setUp();
        id = _open(alice, 1, 1, REF);
    }

    // ------------------------------------------------------------ settle

    function test_Settle_HappyPath() public {
        bytes32 reveal = keccak256("reveal");
        vm.expectEmit(true, true, false, true, address(router));
        emit R.OrderSettled(id, R.OrderKind.PACK_OPEN, AMT, reveal);
        vm.prank(relayer);
        router.settleOrder(id, reveal);
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.SETTLED));
        assertEq(router.lockedEscrowUsdc6(), 0);
        assertEq(router.availableLiquidityUsdc6(), AMT);
        assertEq(router.usdcBalance(), AMT); // funds do not move on settle
    }

    function test_Settle_OnlyRelayer() public {
        _expectRole(alice, router.RELAYER_ROLE());
        vm.prank(alice);
        router.settleOrder(id, WALRUS);
        _expectRole(admin, router.RELAYER_ROLE());
        vm.prank(admin);
        router.settleOrder(id, WALRUS);
        _expectRole(pauser, router.RELAYER_ROLE());
        vm.prank(pauser);
        router.settleOrder(id, WALRUS);
    }

    function test_Settle_RevertsUnknownOrder() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.NONE));
        router.settleOrder(keccak256("none"), WALRUS);
    }

    function test_Settle_Twice_Reverts() public {
        _settle(id);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.SETTLED));
        router.settleOrder(id, WALRUS);
        assertEq(router.availableLiquidityUsdc6(), AMT);
    }

    function test_Settle_ExactDeadlineBoundary() public {
        uint64 ra = router.getOrder(id).refundAfter;
        vm.warp(ra);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderExpired.selector, ra));
        router.settleOrder(id, WALRUS);
        vm.warp(ra - 1);
        _settle(id);
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.SETTLED));
    }

    function test_Settle_RevertsAfterRefund() public {
        vm.prank(relayer);
        router.relayerRefund(id, "x");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.REFUNDED));
        router.settleOrder(id, WALRUS);
    }

    function test_Settle_RevertsWhenPaused() public {
        vm.prank(pauser);
        router.pause();
        vm.prank(relayer);
        _expectPaused();
        router.settleOrder(id, WALRUS);
    }

    // ------------------------------------------------------------ claimRefund

    function test_ClaimRefund_BeforeAndAtDeadline() public {
        uint64 ra = router.getOrder(id).refundAfter;
        vm.warp(ra - 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.RefundNotReady.selector, ra));
        router.claimRefund(id);

        vm.warp(ra);
        uint256 balBefore = usdc.balanceOf(alice);
        vm.expectEmit(true, true, false, true, address(router));
        emit R.OrderRefunded(id, alice, AMT, false, "");
        vm.prank(alice);
        router.claimRefund(id);
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.REFUNDED));
        assertEq(usdc.balanceOf(alice), balBefore + AMT);
        assertEq(router.lockedEscrowUsdc6(), 0);
        assertEq(router.usdcBalance(), 0);
        assertEq(address(router).balance, 0);
    }

    function test_ClaimRefund_OnlyPayer() public {
        vm.warp(block.timestamp + 2 hours);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(R.NotPayer.selector, bob, alice));
        router.claimRefund(id);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.NotPayer.selector, relayer, alice));
        router.claimRefund(id);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.NotPayer.selector, admin, alice));
        router.claimRefund(id);
    }

    function test_ClaimRefund_UnknownOrder_NotPayer() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.NotPayer.selector, alice, address(0)));
        router.claimRefund(keccak256("none"));
    }

    function test_ClaimRefund_Twice_Reverts() public {
        vm.warp(block.timestamp + 1 hours);
        vm.prank(alice);
        router.claimRefund(id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.REFUNDED));
        router.claimRefund(id);
    }

    function test_ClaimRefund_AfterSettle_Reverts() public {
        _settle(id);
        vm.warp(block.timestamp + 1 days);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.SETTLED));
        router.claimRefund(id);
    }

    function test_ClaimRefund_WorksWhilePaused() public {
        vm.prank(pauser);
        router.pause();
        vm.warp(block.timestamp + 1 hours);
        uint256 balBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        router.claimRefund(id);
        assertEq(usdc.balanceOf(alice), balBefore + AMT);
    }

    function test_ClaimRefund_NativePaid_RefundedViaErc20_SamePool() public {
        // paid native (setUp), refunded through the ERC-20 transfer; native balance restored
        uint256 nativeBefore = alice.balance;
        vm.warp(block.timestamp + 1 hours);
        vm.prank(alice);
        router.claimRefund(id);
        assertEq(alice.balance, nativeBefore + AMT * S);
    }

    function test_ClaimRefund_ERC20Paid_RefundedToNativeBalance() public {
        bytes32 id2 = _openERC(bob, 0, 1, REF);
        uint256 nativeBefore = bob.balance;
        vm.warp(block.timestamp + 1 hours);
        vm.prank(bob);
        router.claimRefund(id2);
        assertEq(bob.balance, nativeBefore + 100_000 * S);
    }

    // ------------------------------------------------------------ relayerRefund

    function test_RelayerRefund_HappyPath() public {
        uint256 balBefore = usdc.balanceOf(alice);
        vm.expectEmit(true, true, false, true, address(router));
        emit R.OrderRefunded(id, alice, AMT, true, "fulfillment failed");
        vm.prank(relayer);
        router.relayerRefund(id, "fulfillment failed");
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.REFUNDED));
        assertEq(usdc.balanceOf(alice), balBefore + AMT);
        assertEq(router.lockedEscrowUsdc6(), 0);
    }

    function test_RelayerRefund_OnlyRelayer() public {
        _expectRole(alice, router.RELAYER_ROLE());
        vm.prank(alice);
        router.relayerRefund(id, "");
        _expectRole(admin, router.RELAYER_ROLE());
        vm.prank(admin);
        router.relayerRefund(id, "");
    }

    function test_RelayerRefund_NotPendingReverts() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.NONE));
        router.relayerRefund(keccak256("none"), "");
        vm.prank(relayer);
        router.relayerRefund(id, "");
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.REFUNDED));
        router.relayerRefund(id, "");
        bytes32 id2 = _open(bob, 0, 1, REF);
        _settle(id2);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.OrderNotPending.selector, R.OrderStatus.SETTLED));
        router.relayerRefund(id2, "");
    }

    function test_RelayerRefund_WorksWhilePaused_EvenAfterDeadline() public {
        vm.prank(pauser);
        router.pause();
        vm.warp(block.timestamp + 30 days);
        vm.prank(relayer);
        router.relayerRefund(id, "paused");
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.REFUNDED));
    }

    function test_RefundGiftGoesToPayerNotRecipient() public {
        vm.prank(alice);
        bytes32 g = router.createGiftPack{value: 100_000 * S}(REF, carol, 0, 1);
        uint256 carolBefore = usdc.balanceOf(carol);
        uint256 aliceBefore = usdc.balanceOf(alice);
        vm.prank(relayer);
        router.relayerRefund(g, "gift");
        assertEq(usdc.balanceOf(carol), carolBefore);
        assertEq(usdc.balanceOf(alice), aliceBefore + 100_000);
    }

    // ------------------------------------------------------------ deposits

    function test_DepositLiquidity_Native() public {
        vm.expectEmit(true, false, false, true, address(router));
        emit R.LiquidityDeposited(bob, 5_000_000, true);
        _deposit(bob, 5_000_000);
        assertEq(router.availableLiquidityUsdc6(), 5_000_000);
        assertEq(router.lockedEscrowUsdc6(), AMT);
        assertEq(router.usdcBalance(), 5_000_000 + AMT);
        assertTrue(router.isSolvent());
    }

    function test_DepositLiquidity_Native_Reverts() public {
        vm.prank(bob);
        vm.expectRevert(R.ZeroAmount.selector);
        router.depositLiquidity();
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, S - 1, S));
        router.depositLiquidity{value: S - 1}();
        vm.prank(pauser);
        router.pause();
        vm.prank(bob);
        _expectPaused();
        router.depositLiquidity{value: S}();
    }

    function test_DepositLiquidityERC20() public {
        vm.expectEmit(true, false, false, true, address(router));
        emit R.LiquidityDeposited(bob, 3_000_000, false);
        vm.prank(bob);
        router.depositLiquidityERC20(3_000_000);
        assertEq(router.availableLiquidityUsdc6(), 3_000_000);
        assertEq(router.usdcBalance(), 3_000_000 + AMT);
        assertEq(address(router).balance, (3_000_000 + AMT) * S);
    }

    function test_DepositLiquidityERC20_Reverts() public {
        vm.prank(bob);
        vm.expectRevert(R.ZeroAmount.selector);
        router.depositLiquidityERC20(0);
        vm.prank(pauser);
        router.pause();
        vm.prank(bob);
        _expectPaused();
        router.depositLiquidityERC20(1);
    }

    function test_DepositLiquidityERC20_RevertsOnFeeOnTransfer() public {
        _etch(address(new ArcFee()));
        vm.prank(bob);
        usdc.approve(address(router), type(uint256).max);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(R.TransferAmountMismatch.selector, 1_000, 999));
        router.depositLiquidityERC20(1_000);
        assertEq(router.availableLiquidityUsdc6(), 0, "no credit on mismatch");
    }

    function test_DepositorGainsNoWithdrawEntitlement() public {
        _deposit(bob, 1_000_000);
        _expectRole(bob, router.DEFAULT_ADMIN_ROLE());
        vm.prank(bob);
        router.withdrawSurplus(bob, 1);
    }
}
