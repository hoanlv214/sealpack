// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {ArcUSDCMock, ArcUSDCFeeOnTransferMock, WrongDecimalsUSDC} from "./mocks/ArcUSDCMock.sol";

/// Deployment + order creation on both rails.
contract SealPackVaultRouterTest is RouterTestBase {
    // ------------------------------------------------------------ deployment

    function test_Deploy_RolesDefaultsAndPrices() public view {
        assertTrue(router.hasRole(router.DEFAULT_ADMIN_ROLE(), admin));
        assertTrue(router.hasRole(router.RELAYER_ROLE(), relayer));
        assertTrue(router.hasRole(router.PAUSER_ROLE(), pauser));
        assertFalse(router.hasRole(router.DEFAULT_ADMIN_ROLE(), address(this)));
        assertEq(router.machinePrices(0), 100_000);
        assertEq(router.machinePrices(1), 250_000);
        assertEq(router.machinePrices(2), 500_000);
        assertEq(router.machinePrices(3), 0);
        assertEq(router.escrowTimeout(), 1 hours);
        assertEq(router.minVaultContributionUsdc6(), 100_000);
        assertEq(router.maxSingleBuybackUsdc6(), 100e6);
        assertEq(router.dailyBuybackCapUsdc6(), 1_000e6);
        assertEq(router.dailyWindowStart(), block.timestamp);
        assertEq(router.dailyBuybackSpent(), 0);
        assertEq(address(router.usdc()), USDC_ADDR);
        assertEq(router.NATIVE_SCALE(), 1e12);
        assertEq(router.MAX_MACHINE_PRICE_USDC6(), 1_000_000e6);
        assertEq(router.MIN_ESCROW_TIMEOUT(), 10 minutes);
        assertEq(router.MAX_ESCROW_TIMEOUT(), 24 hours);
        assertTrue(router.isSolvent());
        assertEq(router.totalAccountedUsdc6(), 0);
    }

    function test_Deploy_RevertsZeroAdmin() public {
        vm.expectRevert(R.ZeroAddress.selector);
        new R(address(0), relayer, pauser);
    }

    function test_Deploy_RevertsZeroRelayer() public {
        vm.expectRevert(R.ZeroAddress.selector);
        new R(admin, address(0), pauser);
    }

    function test_Deploy_RevertsZeroPauser() public {
        vm.expectRevert(R.ZeroAddress.selector);
        new R(admin, relayer, address(0));
    }

    function test_Deploy_RevertsWhenUsdcNotSixDecimals() public {
        _etch(address(new WrongDecimalsUSDC()));
        vm.expectRevert(abi.encodeWithSelector(R.InvalidUsdcDecimals.selector, uint8(18)));
        new R(admin, relayer, pauser);
    }

    function test_NoReceiveNoFallback() public {
        (bool ok,) = address(router).call{value: 1e18}("");
        assertFalse(ok);
        (ok,) = address(router).call{value: 1e18}(hex"deadbeef");
        assertFalse(ok);
        (ok,) = address(router).call(hex"deadbeef");
        assertFalse(ok);
        assertEq(address(router).balance, 0);
    }

    // ------------------------------------------------------------ openPack

    function test_OpenPack_Native_HappyPath() public {
        uint256 amt = _price(1, 3); // 750_000
        bytes32 id = _predict(alice, R.OrderKind.PACK_OPEN, REF);
        uint256 nativeBefore = alice.balance;
        _expectEscrowed(id, R.OrderKind.PACK_OPEN, alice, amt, 1, 3, REF, WALRUS);
        bytes32 got = _open(alice, 1, 3, REF);
        assertEq(got, id);

        R.Order memory o = router.getOrder(id);
        assertEq(o.payer, alice);
        assertEq(uint8(o.kind), uint8(R.OrderKind.PACK_OPEN));
        assertEq(uint8(o.status), uint8(R.OrderStatus.PENDING));
        assertTrue(o.paidNative);
        assertEq(o.machineId, 1);
        assertEq(o.packCount, 3);
        assertEq(o.amountUsdc6, amt);
        assertEq(o.refundAfter, uint64(block.timestamp + 1 hours));
        assertEq(o.refId, REF);
        assertEq(o.walrusCommitHash, WALRUS);
        assertEq(o.recipient, address(0));

        assertEq(router.lockedEscrowUsdc6(), amt);
        assertEq(router.availableLiquidityUsdc6(), 0);
        assertEq(router.orderNonce(alice), 1);
        assertEq(alice.balance, nativeBefore - amt * S);
        assertEq(address(router).balance, amt * S);
        assertEq(router.usdcBalance(), amt);
        assertTrue(router.isSolvent());
    }

    function test_OpenPack_Native_RevertsOnZeroValue() public {
        vm.prank(alice);
        vm.expectRevert(R.ZeroAmount.selector);
        router.openPack(0, 1, REF, WALRUS);
    }

    function test_OpenPack_Native_RevertsOnDust() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, 100_000 * S + 1, S));
        router.openPack{value: 100_000 * S + 1}(0, 1, REF, WALRUS);
    }

    function test_OpenPack_Native_RevertsOnWrongValue() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.IncorrectPayment.selector, 99_999, 100_000));
        router.openPack{value: 99_999 * S}(0, 1, REF, WALRUS);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.IncorrectPayment.selector, 100_001, 100_000));
        router.openPack{value: 100_001 * S}(0, 1, REF, WALRUS);
    }

    function test_OpenPack_RevertsInvalidPackCount() public {
        uint8[5] memory bad = [0, 2, 4, 6, 255];
        for (uint256 i; i < bad.length; i++) {
            vm.prank(alice);
            vm.expectRevert(abi.encodeWithSelector(R.InvalidPackCount.selector, bad[i]));
            router.openPack{value: 1e18}(0, bad[i], REF, WALRUS);
            vm.prank(alice);
            vm.expectRevert(abi.encodeWithSelector(R.InvalidPackCount.selector, bad[i]));
            router.openPackWithERC20(0, bad[i], REF, WALRUS);
        }
    }

    function test_OpenPack_AcceptsOnlyCounts1_3_5() public {
        uint8[3] memory ok = [1, 3, 5];
        for (uint256 i; i < ok.length; i++) {
            bytes32 id = _open(alice, 2, ok[i], bytes32(i));
            assertEq(router.getOrder(id).amountUsdc6, 500_000 * ok[i]);
            assertEq(router.getOrder(id).packCount, ok[i]);
        }
    }

    function test_OpenPack_RevertsDisabledMachine() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.MachineDisabled.selector, uint8(3)));
        router.openPack{value: 1e18}(3, 1, REF, WALRUS);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.MachineDisabled.selector, uint8(3)));
        router.openPackWithERC20(3, 1, REF, WALRUS);
        // disabling an enabled machine
        vm.prank(admin);
        router.setMachinePrice(0, 0);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.MachineDisabled.selector, uint8(0)));
        router.openPackWithERC20(0, 1, REF, WALRUS);
    }

    function test_OpenPackWithERC20_HappyPath() public {
        bytes32 id = _predict(alice, R.OrderKind.PACK_OPEN, REF);
        uint256 balBefore = usdc.balanceOf(alice);
        _expectEscrowed(id, R.OrderKind.PACK_OPEN, alice, 1_500_000, 2, 3, REF, WALRUS);
        bytes32 got = _openERC(alice, 2, 3, REF);
        assertEq(got, id);
        R.Order memory o = router.getOrder(id);
        assertFalse(o.paidNative);
        assertEq(o.amountUsdc6, 1_500_000);
        assertEq(uint8(o.status), uint8(R.OrderStatus.PENDING));
        assertEq(usdc.balanceOf(alice), balBefore - 1_500_000);
        assertEq(router.usdcBalance(), 1_500_000);
        assertEq(address(router).balance, 1_500_000 * S); // one pool
        assertEq(router.lockedEscrowUsdc6(), 1_500_000);
    }

    function test_OpenPackWithERC20_RevertsWithoutAllowance() public {
        vm.prank(alice);
        usdc.approve(address(router), 99_999);
        vm.prank(alice);
        vm.expectRevert();
        router.openPackWithERC20(0, 1, REF, WALRUS);
        assertEq(router.lockedEscrowUsdc6(), 0);
        assertEq(router.orderNonce(alice), 0);
    }

    function test_OpenPackWithERC20_RevertsInsufficientBalance() public {
        address poor = makeAddr("poor");
        vm.prank(poor);
        usdc.approve(address(router), type(uint256).max);
        vm.prank(poor);
        vm.expectRevert();
        router.openPackWithERC20(0, 1, REF, WALRUS);
        assertEq(router.lockedEscrowUsdc6(), 0);
    }

    function test_OpenPackWithERC20_RevertsOnFeeOnTransfer() public {
        _etch(address(new ArcUSDCFeeOnTransferMock()));
        vm.prank(alice);
        usdc.approve(address(router), type(uint256).max);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.TransferAmountMismatch.selector, 100_000, 99_999));
        router.openPackWithERC20(0, 1, REF, WALRUS);
        assertEq(router.lockedEscrowUsdc6(), 0, "effects rolled back");
        assertEq(router.orderNonce(alice), 0);
    }

    function test_Blocklisted_PayerCannotPullERC20() public {
        usdc.setBlocklisted(alice, true);
        vm.prank(alice);
        vm.expectRevert();
        router.openPackWithERC20(0, 1, REF, WALRUS);
    }

    // ------------------------------------------------------------ vault

    function test_ContributeVault_Native_HappyPath() public {
        bytes32 id = _predict(alice, R.OrderKind.GRAIL_VAULT, REF);
        _expectEscrowed(id, R.OrderKind.GRAIL_VAULT, alice, 100_000, 0, 0, REF, WALRUS);
        assertEq(_vault(alice, 100_000, REF), id);
        R.Order memory o = router.getOrder(id);
        assertEq(uint8(o.kind), uint8(R.OrderKind.GRAIL_VAULT));
        assertTrue(o.paidNative);
        assertEq(o.machineId, 0);
        assertEq(o.packCount, 0);
        assertEq(o.walrusCommitHash, WALRUS);
        assertEq(o.amountUsdc6, 100_000);
    }

    function test_ContributeVault_Native_Reverts() public {
        vm.prank(alice);
        vm.expectRevert(R.ZeroAmount.selector);
        router.contributeVault(REF, WALRUS);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, 100_000 * S + 5, S));
        router.contributeVault{value: 100_000 * S + 5}(REF, WALRUS);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.ContributionTooSmall.selector, 99_999, 100_000));
        router.contributeVault{value: 99_999 * S}(REF, WALRUS);
    }

    function test_ContributeVaultWithERC20() public {
        vm.prank(alice);
        vm.expectRevert(R.ZeroAmount.selector);
        router.contributeVaultWithERC20(REF, 0, WALRUS);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.ContributionTooSmall.selector, 99_999, 100_000));
        router.contributeVaultWithERC20(REF, 99_999, WALRUS);

        bytes32 id = _predict(alice, R.OrderKind.GRAIL_VAULT, REF);
        _expectEscrowed(id, R.OrderKind.GRAIL_VAULT, alice, 123_456, 0, 0, REF, WALRUS);
        vm.prank(alice);
        assertEq(router.contributeVaultWithERC20(REF, 123_456, WALRUS), id);
        assertFalse(router.getOrder(id).paidNative);
        assertEq(router.lockedEscrowUsdc6(), 123_456);
        assertEq(router.usdcBalance(), 123_456);
    }

    function test_ContributeVault_UsesUpdatedMinimum() public {
        vm.prank(admin);
        router.setMinVaultContributionUsdc6(1_000_000);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.ContributionTooSmall.selector, 999_999, 1_000_000));
        router.contributeVaultWithERC20(REF, 999_999, WALRUS);
        vm.prank(alice);
        router.contributeVaultWithERC20(REF, 1_000_000, WALRUS);
    }

    // ------------------------------------------------------------ battles

    function test_CreateBattle_Native_And_ERC20() public {
        bytes32 id = _predict(alice, R.OrderKind.BATTLE_CREATE, REF);
        _expectEscrowed(id, R.OrderKind.BATTLE_CREATE, alice, 500_000, 2, 1, REF, bytes32(0));
        vm.prank(alice);
        assertEq(router.createBattle{value: 500_000 * S}(REF, 2, 1), id);
        assertTrue(router.getOrder(id).paidNative);
        assertEq(router.getOrder(id).walrusCommitHash, bytes32(0));

        bytes32 id2 = _predict(alice, R.OrderKind.BATTLE_CREATE, REF);
        assertTrue(id2 != id);
        _expectEscrowed(id2, R.OrderKind.BATTLE_CREATE, alice, 500_000, 0, 5, REF, bytes32(0));
        vm.prank(alice);
        assertEq(router.createBattleWithERC20(REF, 0, 5), id2);
        assertFalse(router.getOrder(id2).paidNative);
        assertEq(router.getOrder(id2).amountUsdc6, 500_000);
    }

    function test_CreateBattle_Reverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidPackCount.selector, uint8(2)));
        router.createBattle{value: 1e18}(REF, 0, 2);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.MachineDisabled.selector, uint8(9)));
        router.createBattleWithERC20(REF, 9, 1);
        vm.prank(alice);
        vm.expectRevert(R.ZeroAmount.selector);
        router.createBattle(REF, 0, 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(R.IncorrectPayment.selector, 1, 100_000));
        router.createBattle{value: 1 * S}(REF, 0, 1);
    }

    function test_JoinBattle_Native_And_ERC20() public {
        bytes32 id = _predict(bob, R.OrderKind.BATTLE_JOIN, REF);
        _expectEscrowed(id, R.OrderKind.BATTLE_JOIN, bob, 1, 0, 0, REF, bytes32(0)); // 1 base unit is fine
        vm.prank(bob);
        assertEq(router.joinBattle{value: 1 * S}(REF), id);
        assertTrue(router.getOrder(id).paidNative);

        bytes32 id2 = _predict(bob, R.OrderKind.BATTLE_JOIN, REF);
        _expectEscrowed(id2, R.OrderKind.BATTLE_JOIN, bob, 777, 0, 0, REF, bytes32(0));
        vm.prank(bob);
        assertEq(router.joinBattleWithERC20(REF, 777), id2);
        assertFalse(router.getOrder(id2).paidNative);
        assertEq(router.lockedEscrowUsdc6(), 778);
    }

    function test_JoinBattle_Reverts() public {
        vm.prank(bob);
        vm.expectRevert(R.ZeroAmount.selector);
        router.joinBattle(REF);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(R.DustNotAllowed.selector, S + 1, S));
        router.joinBattle{value: S + 1}(REF);
        vm.prank(bob);
        vm.expectRevert(R.ZeroAmount.selector);
        router.joinBattleWithERC20(REF, 0);
    }

    // ------------------------------------------------------------ gifts

    function test_CreateGiftPack_Native_EmitsBothEvents() public {
        bytes32 id = _predict(alice, R.OrderKind.GIFT_PACK, REF);
        _expectEscrowed(id, R.OrderKind.GIFT_PACK, alice, 250_000, 1, 1, REF, bytes32(0));
        vm.expectEmit(true, true, true, true, address(router));
        emit R.GiftPackEscrowed(id, REF, bob);
        vm.prank(alice);
        assertEq(router.createGiftPack{value: 250_000 * S}(REF, bob, 1, 1), id);
        R.Order memory o = router.getOrder(id);
        assertEq(o.recipient, bob);
        assertEq(o.payer, alice);
        assertTrue(o.paidNative);
        assertEq(uint8(o.kind), uint8(R.OrderKind.GIFT_PACK));
    }

    function test_CreateGiftPackWithERC20_HappyPath() public {
        bytes32 id = _predict(alice, R.OrderKind.GIFT_PACK, REF);
        _expectEscrowed(id, R.OrderKind.GIFT_PACK, alice, 300_000, 0, 3, REF, bytes32(0));
        vm.expectEmit(true, true, true, true, address(router));
        emit R.GiftPackEscrowed(id, REF, bob);
        vm.prank(alice);
        assertEq(router.createGiftPackWithERC20(REF, bob, 0, 3), id);
        assertEq(router.getOrder(id).recipient, bob);
        assertFalse(router.getOrder(id).paidNative);
    }

    function test_CreateGiftPack_RevertsZeroRecipient() public {
        vm.prank(alice);
        vm.expectRevert(R.ZeroAddress.selector);
        router.createGiftPack{value: 1e18}(REF, address(0), 0, 1);
        vm.prank(alice);
        vm.expectRevert(R.ZeroAddress.selector);
        router.createGiftPackWithERC20(REF, address(0), 0, 1);
    }

    function test_NonGiftOrdersHaveZeroRecipient() public {
        bytes32 id = _open(alice, 0, 1, REF);
        assertEq(router.getOrder(id).recipient, address(0));
    }

    // ------------------------------------------------------------ ids

    function test_OrderIds_UniqueAcrossNonceKindAndPayer() public {
        bytes32 a1 = _open(alice, 0, 1, REF);
        bytes32 a2 = _open(alice, 0, 1, REF); // same payer + ref, new nonce
        bytes32 b1 = _open(bob, 0, 1, REF);
        vm.prank(alice);
        bytes32 v1 = router.contributeVault{value: 100_000 * S}(REF, WALRUS);
        assertTrue(a1 != a2 && a1 != b1 && a2 != b1 && v1 != a1 && v1 != a2);
        assertEq(router.orderNonce(alice), 3);
        assertEq(router.orderNonce(bob), 1);
        assertEq(router.nextOrderId(alice, R.OrderKind.PACK_OPEN, REF), _predict(alice, R.OrderKind.PACK_OPEN, REF));
        assertEq(router.lockedEscrowUsdc6(), 400_000);
    }

    function test_UnknownOrderReadsAsNone() public view {
        R.Order memory o = router.getOrder(keccak256("nope"));
        assertEq(uint8(o.status), uint8(R.OrderStatus.NONE));
        assertEq(o.payer, address(0));
    }

    function test_RefundAfterUsesTimeoutAtCreation() public {
        bytes32 id1 = _open(alice, 0, 1, REF);
        vm.prank(admin);
        router.setEscrowTimeout(6 hours);
        bytes32 id2 = _open(alice, 0, 1, REF);
        assertEq(router.getOrder(id1).refundAfter, uint64(block.timestamp + 1 hours));
        assertEq(router.getOrder(id2).refundAfter, uint64(block.timestamp + 6 hours));
    }

    function test_Escrow_RevertsTimestampOverflow() public {
        vm.warp(uint256(type(uint64).max) - 10);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(
            R.TimestampOverflow.selector, uint256(type(uint64).max) - 10 + 1 hours, uint256(type(uint64).max)));
        router.openPack{value: 100_000 * S}(0, 1, REF, WALRUS);
    }

    function test_AllCreationEntrypointsRevertWhenPaused() public {
        vm.prank(pauser);
        router.pause();
        _expectPaused();
        vm.prank(alice);
        router.openPack{value: 100_000 * S}(0, 1, REF, WALRUS);
        _expectPaused();
        vm.prank(alice);
        router.openPackWithERC20(0, 1, REF, WALRUS);
        _expectPaused();
        vm.prank(alice);
        router.contributeVault{value: 100_000 * S}(REF, WALRUS);
        _expectPaused();
        vm.prank(alice);
        router.contributeVaultWithERC20(REF, 100_000, WALRUS);
        _expectPaused();
        vm.prank(alice);
        router.createBattle{value: 100_000 * S}(REF, 0, 1);
        _expectPaused();
        vm.prank(alice);
        router.createBattleWithERC20(REF, 0, 1);
        _expectPaused();
        vm.prank(alice);
        router.joinBattle{value: S}(REF);
        _expectPaused();
        vm.prank(alice);
        router.joinBattleWithERC20(REF, 1);
        _expectPaused();
        vm.prank(alice);
        router.createGiftPack{value: 100_000 * S}(REF, bob, 0, 1);
        _expectPaused();
        vm.prank(alice);
        router.createGiftPackWithERC20(REF, bob, 0, 1);
    }
}
