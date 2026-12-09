// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {ArcUSDCHookMock, ReentrancyAttacker} from "./mocks/ArcUSDCMock.sol";

/// executeBuyback / withdrawSurplus / reentrancy.
contract SealPackVaultRouterBuybackTest is RouterTestBase {
    bytes32 internal constant P1 = keccak256("pull1");
    bytes32 internal constant P2 = keccak256("pull2");

    function setUp() public override {
        super.setUp();
        _deposit(bob, 1_000e6); // available liquidity 1000 USDC
    }

    // ------------------------------------------------------------ buyback happy / guards

    function test_Buyback_HappyPath() public {
        uint256 balBefore = usdc.balanceOf(carol);
        vm.expectEmit(true, true, false, true, address(router));
        emit R.BuybackPaid(P1, carol, 40e6, WALRUS);
        _buyback(P1, carol, 40e6);
        assertEq(usdc.balanceOf(carol), balBefore + 40e6);
        assertEq(router.availableLiquidityUsdc6(), 960e6);
        assertEq(router.dailyBuybackSpent(), 40e6);
        assertTrue(router.usedBuybacks(P1));
        assertEq(router.usdcBalance(), 960e6);
    }

    function test_Buyback_OnlyRelayer() public {
        _expectRole(admin, router.RELAYER_ROLE());
        vm.prank(admin);
        router.executeBuyback(P1, carol, 1, WALRUS);
        _expectRole(alice, router.RELAYER_ROLE());
        vm.prank(alice);
        router.executeBuyback(P1, carol, 1, WALRUS);
    }

    function test_Buyback_ZeroRecipientAndAmount() public {
        vm.prank(relayer);
        vm.expectRevert(R.ZeroAddress.selector);
        router.executeBuyback(P1, address(0), 1, WALRUS);
        vm.prank(relayer);
        vm.expectRevert(R.ZeroAmount.selector);
        router.executeBuyback(P1, carol, 0, WALRUS);
    }

    function test_Buyback_ReplayReverts() public {
        _buyback(P1, carol, 1e6);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.BuybackAlreadyUsed.selector, P1));
        router.executeBuyback(P1, bob, 1e6, WALRUS);
        assertEq(router.availableLiquidityUsdc6(), 999e6);
    }

    function test_Buyback_FailedAttemptDoesNotBurnPullId() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.SingleBuybackLimitExceeded.selector, 101e6, 100e6));
        router.executeBuyback(P1, carol, 101e6, WALRUS);
        assertFalse(router.usedBuybacks(P1));
        _buyback(P1, carol, 100e6);
    }

    function test_Buyback_RevertsWhenPaused() public {
        vm.prank(pauser);
        router.pause();
        vm.prank(relayer);
        _expectPaused();
        router.executeBuyback(P1, carol, 1, WALRUS);
    }

    function test_Buyback_SingleCap() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.SingleBuybackLimitExceeded.selector, 100e6 + 1, 100e6));
        router.executeBuyback(P1, carol, 100e6 + 1, WALRUS);
        _buyback(P1, carol, 100e6); // exactly at cap OK
    }

    // ------------------------------------------------------------ locked escrow is untouchable

    function test_Buyback_CannotTouchLockedEscrow() public {
        // lock a large amount of escrow (50_000 USDC across 10 orders of 5 packs at max machine is too small; use joins)
        for (uint256 i; i < 5; i++) {
            vm.prank(alice);
            router.joinBattle{value: 10_000e6 * S}(bytes32(i));
        }
        assertEq(router.lockedEscrowUsdc6(), 50_000e6);
        assertEq(router.availableLiquidityUsdc6(), 1_000e6);
        assertEq(router.usdcBalance(), 51_000e6);
        // raise caps so only liquidity restricts
        vm.prank(admin);
        router.setBuybackLimits(100_000e6, 100_000e6);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 1_000e6 + 1, 1_000e6));
        router.executeBuyback(P1, carol, 1_000e6 + 1, WALRUS);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 51_000e6, 1_000e6));
        router.executeBuyback(P2, carol, 51_000e6, WALRUS);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 51_000e6, 1_000e6));
        router.withdrawSurplus(admin, 51_000e6);

        _buyback(P1, carol, 1_000e6); // drains all available, nothing more
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 1, 0));
        router.executeBuyback(P2, carol, 1, WALRUS);
        assertEq(router.lockedEscrowUsdc6(), 50_000e6);
        assertEq(router.usdcBalance(), 50_000e6);
        assertTrue(router.isSolvent());
    }

    // ------------------------------------------------------------ daily cap

    function test_Buyback_DailyCap_AndWindowReset() public {
        vm.prank(admin);
        router.setBuybackLimits(100e6, 150e6);
        uint256 start = router.dailyWindowStart();
        _buyback(P1, carol, 100e6);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.DailyBuybackLimitExceeded.selector, 51e6, 50e6));
        router.executeBuyback(P2, carol, 51e6, WALRUS);
        _buyback(P2, carol, 50e6); // exactly remaining
        assertEq(router.dailyBuybackSpent(), 150e6);

        // one second before window end -> still capped
        vm.warp(start + 1 days - 1);
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.DailyBuybackLimitExceeded.selector, 1, 0));
        router.executeBuyback(keccak256("p3"), carol, 1, WALRUS);

        // exactly at window end -> reset
        vm.warp(start + 1 days);
        _buyback(keccak256("p3"), carol, 60e6);
        assertEq(router.dailyBuybackSpent(), 60e6);
        assertEq(router.dailyWindowStart(), start + 1 days);
    }

    function test_Buyback_LoweringCapBelowSpend() public {
        _buyback(P1, carol, 100e6);
        vm.prank(admin);
        router.setBuybackLimits(10e6, 50e6); // spend 100 > cap 50
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(R.DailyBuybackLimitExceeded.selector, 1, 0));
        router.executeBuyback(P2, carol, 1, WALRUS);
        assertEq(router.dailyBuybackSpent(), 100e6, "window spend not reset by limit change");
        vm.warp(block.timestamp + 1 days);
        _buyback(P2, carol, 10e6);
        assertEq(router.dailyBuybackSpent(), 10e6);
    }

    // ------------------------------------------------------------ withdrawSurplus

    function test_WithdrawSurplus_HappyAndEvent() public {
        uint256 balBefore = usdc.balanceOf(carol);
        vm.expectEmit(true, false, false, true, address(router));
        emit R.SurplusWithdrawn(carol, 400e6);
        vm.prank(admin);
        router.withdrawSurplus(carol, 400e6); // not subject to buyback caps
        assertEq(usdc.balanceOf(carol), balBefore + 400e6);
        assertEq(router.availableLiquidityUsdc6(), 600e6);
        assertEq(router.dailyBuybackSpent(), 0);
    }

    function test_WithdrawSurplus_Guards() public {
        _expectRole(relayer, router.DEFAULT_ADMIN_ROLE());
        vm.prank(relayer);
        router.withdrawSurplus(carol, 1);
        vm.prank(admin);
        vm.expectRevert(R.ZeroAddress.selector);
        router.withdrawSurplus(address(0), 1);
        vm.prank(admin);
        vm.expectRevert(R.ZeroAmount.selector);
        router.withdrawSurplus(carol, 0);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 1_000e6 + 1, 1_000e6));
        router.withdrawSurplus(carol, 1_000e6 + 1);
    }

    function test_WithdrawSurplus_WorksWhilePaused_NeverTouchesEscrow() public {
        bytes32 id = _open(alice, 0, 1, REF);
        vm.prank(pauser);
        router.pause();
        vm.prank(admin);
        router.withdrawSurplus(carol, 1_000e6);
        assertEq(router.availableLiquidityUsdc6(), 0);
        assertEq(router.lockedEscrowUsdc6(), 100_000);
        assertEq(router.usdcBalance(), 100_000);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, 1, 0));
        router.withdrawSurplus(carol, 1);
        vm.prank(relayer);
        router.relayerRefund(id, "paused"); // escrow still refundable
    }

    function test_Blocklisted_Router_PayoutsRevertAtomically() public {
        usdc.setBlocklisted(address(router), true);
        vm.prank(relayer);
        vm.expectRevert();
        router.executeBuyback(P1, carol, 1e6, WALRUS);
        vm.prank(admin);
        vm.expectRevert();
        router.withdrawSurplus(carol, 1e6);
        assertEq(router.availableLiquidityUsdc6(), 1_000e6);
        assertFalse(router.usedBuybacks(P1));
        assertEq(router.dailyBuybackSpent(), 0);
    }

    // ------------------------------------------------------------ reentrancy

    function _hookSetup() internal returns (ReentrancyAttacker atk) {
        _etch(address(new ArcUSDCHookMock()));
        atk = new ReentrancyAttacker();
        vm.deal(address(atk), 1_000_000e18);
        // etch left native balances (one pool) untouched; allowances live in mock storage -> re-approve
        for (uint256 i; i < 3; i++) {
            address u = i == 0 ? alice : (i == 1 ? bob : carol);
            vm.prank(u);
            usdc.approve(address(router), type(uint256).max);
        }
        atk.exec(address(usdc), abi.encodeCall(usdc.approve, (address(router), type(uint256).max)));
    }

    function _assertGuarded(ReentrancyAttacker atk) internal view {
        assertTrue(atk.attempted(), "hook did not fire");
        assertFalse(atk.succeeded(), "reentrant call succeeded");
        assertEq(atk.revertSelector(), ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
    }

    function test_Reentrancy_ClaimRefundRecipientCannotReenterClaimRefund() public {
        ReentrancyAttacker atk = _hookSetup();
        bytes32 id = abi.decode(
            atk.exec{value: 100_000 * S}(address(router),
                abi.encodeCall(router.openPack, (0, 1, REF, WALRUS))), (bytes32));
        vm.warp(block.timestamp + 1 hours);
        atk.arm(address(router), abi.encodeCall(router.claimRefund, (id)));
        uint256 before_ = usdc.balanceOf(address(atk));
        atk.exec(address(router), abi.encodeCall(router.claimRefund, (id)));
        _assertGuarded(atk);
        assertEq(usdc.balanceOf(address(atk)), before_ + 100_000, "paid exactly once");
        assertEq(router.lockedEscrowUsdc6(), 0);
    }

    function test_Reentrancy_RefundRecipientCannotReenterOtherEntrypoints() public {
        ReentrancyAttacker atk = _hookSetup();
        bytes32 id = abi.decode(
            atk.exec{value: 100_000 * S}(address(router),
                abi.encodeCall(router.openPack, (0, 1, REF, WALRUS))), (bytes32));
        bytes32 id2 = _open(alice, 0, 1, bytes32(uint256(2)));
        // while being refunded, the payer tries to settle-like/new order flows
        bytes[3] memory attempts = [
            abi.encodeCall(router.openPackWithERC20, (0, 1, REF, WALRUS)),
            abi.encodeCall(router.depositLiquidityERC20, (1)),
            abi.encodeCall(router.claimRefund, (id))
        ];
        for (uint256 i; i < attempts.length; i++) {
            vm.warp(block.timestamp + 1);
            // fresh order each loop so there is something to refund
            bytes32 oid = i == 0 ? id : abi.decode(
                atk.exec{value: 100_000 * S}(address(router),
                    abi.encodeCall(router.openPack, (0, 1, bytes32(i), WALRUS))), (bytes32));
            atk.arm(address(router), attempts[i]);
            vm.prank(relayer);
            router.relayerRefund(oid, "r");
            _assertGuarded(atk);
        }
        assertEq(uint8(_status(id2)), uint8(R.OrderStatus.PENDING));
    }

    function test_Reentrancy_BuybackRecipientCannotReenterBuyback() public {
        ReentrancyAttacker atk = _hookSetup();
        vm.startPrank(admin);
        router.grantRole(router.RELAYER_ROLE(), address(atk));
        vm.stopPrank();
        atk.arm(address(router), abi.encodeCall(router.executeBuyback, (P2, address(atk), 1e6, WALRUS)));
        uint256 before_ = usdc.balanceOf(address(atk));
        _buyback(P1, address(atk), 5e6);
        _assertGuarded(atk);
        assertEq(usdc.balanceOf(address(atk)), before_ + 5e6);
        assertFalse(router.usedBuybacks(P2));
        assertEq(router.availableLiquidityUsdc6(), 995e6);
    }

    function test_Reentrancy_SurplusRecipientCannotReenterWithdraw() public {
        ReentrancyAttacker atk = _hookSetup();
        vm.startPrank(admin);
        router.grantRole(router.DEFAULT_ADMIN_ROLE(), address(atk));
        vm.stopPrank();
        atk.arm(address(router), abi.encodeCall(router.withdrawSurplus, (address(atk), 1e6)));
        vm.prank(admin);
        router.withdrawSurplus(address(atk), 10e6);
        _assertGuarded(atk);
        assertEq(router.availableLiquidityUsdc6(), 990e6);
    }

    function test_Reentrancy_PayerCannotReenterDuringPull() public {
        ReentrancyAttacker atk = _hookSetup();
        atk.arm(address(router), abi.encodeCall(router.openPackWithERC20, (0, 1, REF, WALRUS)));
        atk.exec(address(router), abi.encodeCall(router.openPackWithERC20, (0, 1, bytes32(uint256(9)), WALRUS)));
        _assertGuarded(atk);
        assertEq(router.orderNonce(address(atk)), 1, "only the outer order exists");
        assertEq(router.lockedEscrowUsdc6(), 100_000);
    }
}
