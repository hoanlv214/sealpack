// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";

contract SealPackVaultRouterFuzzTest is RouterTestBase {
    // ------------------------------------------------------------ msg.value dust

    function testFuzz_NativeDustAlwaysReverts(uint256 v) public {
        v = bound(v, 1, 1e27);
        if (v % S == 0) v += 1;
        vm.deal(alice, v);
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, v, S));
        router.depositLiquidity{value: v}();
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, v, S));
        router.joinBattle{value: v}(REF);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, v, S));
        router.contributeVault{value: v}(REF, WALRUS);
        vm.stopPrank();
        assertEq(router.lockedEscrowUsdc6() + router.availableLiquidityUsdc6(), 0);
    }

    function testFuzz_PackDustReverts(uint256 extra, uint8 countSeed) public {
        extra = bound(extra, 1, S - 1);
        uint8 count = countSeed % 3 == 0 ? 1 : (countSeed % 3 == 1 ? 3 : 5);
        uint256 v = _price(0, count) * S + extra;
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, v, S));
        router.openPack{value: v}(0, count, REF, WALRUS);
    }

    function testFuzz_ExactMultiplesSucceedAndEqualAmount(uint256 u6) public {
        u6 = bound(u6, 1, 1e15);
        vm.deal(alice, u6 * S);
        vm.prank(alice);
        router.depositLiquidity{value: u6 * S}();
        assertEq(router.availableLiquidityUsdc6(), u6);
        assertEq(router.usdcBalance(), u6);
        assertEq(address(router).balance, u6 * S);

        vm.deal(bob, u6 * S);
        vm.prank(bob);
        bytes32 id = router.joinBattle{value: u6 * S}(REF);
        assertEq(router.getOrder(id).amountUsdc6, u6);
        assertEq(router.lockedEscrowUsdc6(), u6);
    }

    function testFuzz_VaultMinimumBoundary(uint256 minimum, uint256 amt) public {
        minimum = bound(minimum, 1, 1e12);
        amt = bound(amt, 1, 2e12);
        vm.prank(admin);
        router.setMinVaultContributionUsdc6(minimum);
        vm.deal(alice, amt * S);
        vm.prank(alice);
        if (amt < minimum) vm.expectRevert(abi.encodeWithSelector(R.ContributionTooSmall.selector, amt, minimum));
        bytes32 id = router.contributeVault{value: amt * S}(REF, WALRUS);
        if (amt >= minimum) assertEq(router.getOrder(id).amountUsdc6, amt);
    }

    // ------------------------------------------------------------ price * packCount

    function testFuzz_PriceTimesPackCountExact(uint8 machine, uint256 price, uint8 countSeed, bool native) public {
        price = bound(price, 1, router.MAX_MACHINE_PRICE_USDC6());
        uint8 count = countSeed % 3 == 0 ? 1 : (countSeed % 3 == 1 ? 3 : 5);
        vm.prank(admin);
        router.setMachinePrice(machine, price);
        uint256 total = price * count;
        vm.deal(alice, total * S + 1e18);

        bytes32 id;
        if (native) {
            if (total > 1) {
                vm.prank(alice);
                vm.expectRevert(abi.encodeWithSelector(R.IncorrectPayment.selector, total - 1, total));
                router.openPack{value: (total - 1) * S}(machine, count, REF, WALRUS);
            }
            vm.prank(alice);
            vm.expectRevert(abi.encodeWithSelector(R.IncorrectPayment.selector, total + 1, total));
            router.openPack{value: (total + 1) * S}(machine, count, REF, WALRUS);
            vm.prank(alice);
            id = router.openPack{value: total * S}(machine, count, REF, WALRUS);
        } else {
            vm.prank(alice);
            id = router.openPackWithERC20(machine, count, REF, WALRUS);
        }
        R.Order memory o = router.getOrder(id);
        assertEq(o.amountUsdc6, total);
        assertEq(o.machineId, machine);
        assertEq(o.packCount, count);
        assertEq(o.paidNative, native);
        assertEq(router.lockedEscrowUsdc6(), total);
        assertEq(router.usdcBalance(), total);
        assertEq(address(router).balance, total * S);
    }

    function testFuzz_InvalidPackCountAlwaysReverts(uint8 count) public {
        vm.assume(count != 1 && count != 3 && count != 5);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidPackCount.selector, count));
        router.openPackWithERC20(0, count, REF, WALRUS);
    }

    // ------------------------------------------------------------ timeout

    function testFuzz_TimeoutSetterBounds(uint256 t) public {
        vm.prank(admin);
        if (t < 10 minutes || t > 24 hours) {
            vm.expectRevert(abi.encodeWithSelector(R.InvalidEscrowTimeout.selector, t, 10 minutes, 24 hours));
            router.setEscrowTimeout(t);
            assertEq(router.escrowTimeout(), 1 hours);
        } else {
            router.setEscrowTimeout(t);
            assertEq(router.escrowTimeout(), t);
        }
    }

    function testFuzz_RefundAfterEqualsTimestampPlusTimeout(uint256 ts, uint256 timeout) public {
        ts = bound(ts, 1, 2 ** 40);
        timeout = bound(timeout, 10 minutes, 24 hours);
        vm.prank(admin);
        router.setEscrowTimeout(timeout);
        vm.warp(ts);
        bytes32 id = _open(alice, 0, 1, REF);
        assertEq(router.getOrder(id).refundAfter, uint64(ts + timeout));
    }

    function testFuzz_RefundBoundaryTiming(uint256 timeout, uint256 dt) public {
        timeout = bound(timeout, 10 minutes, 24 hours);
        dt = bound(dt, 0, 2 * timeout);
        vm.prank(admin);
        router.setEscrowTimeout(timeout);
        bytes32 id = _open(alice, 0, 1, REF);
        uint64 ra = router.getOrder(id).refundAfter;
        vm.warp(block.timestamp + dt);
        uint256 balBefore = usdc.balanceOf(alice);
        vm.prank(alice);
        if (dt < timeout) {
            vm.expectRevert(abi.encodeWithSelector(R.RefundNotReady.selector, ra));
            router.claimRefund(id);
            assertEq(uint8(_status(id)), uint8(R.OrderStatus.PENDING));
        } else {
            router.claimRefund(id);
            assertEq(usdc.balanceOf(alice), balBefore + 100_000);
            assertEq(uint8(_status(id)), uint8(R.OrderStatus.REFUNDED));
        }
    }

    function testFuzz_SettleBoundaryTiming(uint256 timeout, uint256 dt) public {
        timeout = bound(timeout, 10 minutes, 24 hours);
        dt = bound(dt, 0, 2 * timeout);
        vm.prank(admin);
        router.setEscrowTimeout(timeout);
        bytes32 id = _open(alice, 0, 1, REF);
        uint64 ra = router.getOrder(id).refundAfter;
        vm.warp(block.timestamp + dt);
        vm.prank(relayer);
        if (dt < timeout) {
            router.settleOrder(id, WALRUS);
            assertEq(router.availableLiquidityUsdc6(), 100_000);
        } else {
            vm.expectRevert(abi.encodeWithSelector(R.OrderExpired.selector, ra));
            router.settleOrder(id, WALRUS);
            assertEq(router.lockedEscrowUsdc6(), 100_000);
        }
    }

    // ------------------------------------------------------------ refund conservation

    function testFuzz_RelayerRefundRestoresPayerExactly(uint256 u6, bool viaErc20) public {
        u6 = bound(u6, 100_000, 1e12);
        vm.deal(alice, u6 * S);
        uint256 nativeBefore = alice.balance;
        bytes32 id;
        vm.startPrank(alice);
        if (viaErc20) id = router.contributeVaultWithERC20(REF, u6, WALRUS);
        else id = router.contributeVault{value: u6 * S}(REF, WALRUS);
        vm.stopPrank();
        assertEq(alice.balance, nativeBefore - u6 * S);
        vm.prank(relayer);
        router.relayerRefund(id, "fuzz");
        assertEq(alice.balance, nativeBefore);
        assertEq(address(router).balance, 0);
        assertEq(router.lockedEscrowUsdc6(), 0);
    }

    // ------------------------------------------------------------ buyback caps

    function testFuzz_BuybackCaps(uint256 single, uint256 daily, uint256 a1, uint256 a2) public {
        daily = bound(daily, 1, 1e12);
        single = bound(single, 1, daily);
        vm.prank(admin);
        router.setBuybackLimits(single, daily);
        vm.deal(bob, 1e13 * S);
        _deposit(bob, 1e13);

        a1 = bound(a1, 1, single);
        _buyback(keccak256("1"), carol, a1);
        assertEq(router.dailyBuybackSpent(), a1);

        a2 = bound(a2, 1, 2e12);
        vm.prank(relayer);
        if (a2 > single) {
            vm.expectRevert(abi.encodeWithSelector(R.SingleBuybackLimitExceeded.selector, a2, single));
        } else if (a2 > daily - a1) {
            vm.expectRevert(abi.encodeWithSelector(R.DailyBuybackLimitExceeded.selector, a2, daily - a1));
        }
        router.executeBuyback(keccak256("2"), carol, a2, WALRUS);

        assertLe(router.dailyBuybackSpent(), daily);
        assertEq(router.availableLiquidityUsdc6(), 1e13 - (router.dailyBuybackSpent()));
        // after a full window, spending resets
        vm.warp(router.dailyWindowStart() + 1 days);
        _buyback(keccak256("3"), carol, single);
        assertEq(router.dailyBuybackSpent(), single);
    }

    function testFuzz_BuybackNeverExceedsAvailable(uint256 liquidity, uint256 locked, uint256 ask) public {
        liquidity = bound(liquidity, 1, 1e9);
        locked = bound(locked, 1, 1e12);
        ask = bound(ask, 1, 2e12);
        vm.deal(bob, (liquidity + locked) * S);
        _deposit(bob, liquidity);
        vm.prank(bob);
        router.joinBattle{value: locked * S}(REF);
        vm.prank(admin);
        router.setBuybackLimits(1e12, 1e12);
        vm.prank(relayer);
        if (ask > liquidity) vm.expectRevert(abi.encodeWithSelector(R.InsufficientLiquidity.selector, ask, liquidity));
        router.executeBuyback(keccak256("x"), carol, ask, WALRUS);
        assertEq(router.lockedEscrowUsdc6(), locked);
        assertTrue(router.isSolvent());
    }
}
