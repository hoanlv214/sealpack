// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// Admin setters, role-based access control, pause plumbing.
contract SealPackVaultRouterAdminTest is RouterTestBase {
    // ------------------------------------------------------------ setMachinePrice

    function test_SetMachinePrice_HappyAndEvent() public {
        vm.expectEmit(true, false, false, true, address(router));
        emit R.MachinePriceUpdated(7, 42);
        vm.prank(admin);
        router.setMachinePrice(7, 42);
        assertEq(router.machinePrices(7), 42);
        // new machine usable
        bytes32 id = _open(alice, 7, 5, REF);
        assertEq(router.getOrder(id).amountUsdc6, 210);
    }

    function test_SetMachinePrice_BoundsAndDisable() public {
        uint256 max = router.MAX_MACHINE_PRICE_USDC6();
        vm.prank(admin);
        router.setMachinePrice(1, max);
        assertEq(router.machinePrices(1), max);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.MachinePriceTooHigh.selector, max + 1, max));
        router.setMachinePrice(1, max + 1);
        vm.prank(admin);
        router.setMachinePrice(1, 0);
        assertEq(router.machinePrices(1), 0);
    }

    function test_SetMachinePrice_OnlyAdmin() public {
        _expectRole(relayer, router.DEFAULT_ADMIN_ROLE());
        vm.prank(relayer);
        router.setMachinePrice(1, 5);
        _expectRole(outsider, router.DEFAULT_ADMIN_ROLE());
        vm.prank(outsider);
        router.setMachinePrice(1, 5);
    }

    // ------------------------------------------------------------ min vault

    function test_SetMinVault_HappyEventAndZero() public {
        vm.expectEmit(false, false, false, true, address(router));
        emit R.MinVaultContributionUpdated(5);
        vm.prank(admin);
        router.setMinVaultContributionUsdc6(5);
        assertEq(router.minVaultContributionUsdc6(), 5);
        vm.prank(admin);
        vm.expectRevert(R.ZeroAmount.selector);
        router.setMinVaultContributionUsdc6(0);
    }

    function test_SetMinVault_OnlyAdmin() public {
        _expectRole(pauser, router.DEFAULT_ADMIN_ROLE());
        vm.prank(pauser);
        router.setMinVaultContributionUsdc6(5);
    }

    // ------------------------------------------------------------ timeout

    function test_SetEscrowTimeout_Boundaries() public {
        vm.expectEmit(false, false, false, true, address(router));
        emit R.EscrowTimeoutUpdated(10 minutes);
        vm.prank(admin);
        router.setEscrowTimeout(10 minutes);
        assertEq(router.escrowTimeout(), 10 minutes);
        vm.prank(admin);
        router.setEscrowTimeout(24 hours);
        assertEq(router.escrowTimeout(), 24 hours);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidEscrowTimeout.selector, 10 minutes - 1, 10 minutes, 24 hours));
        router.setEscrowTimeout(10 minutes - 1);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidEscrowTimeout.selector, 24 hours + 1, 10 minutes, 24 hours));
        router.setEscrowTimeout(24 hours + 1);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidEscrowTimeout.selector, 0, 10 minutes, 24 hours));
        router.setEscrowTimeout(0);
    }

    function test_SetEscrowTimeout_OnlyAdmin() public {
        _expectRole(relayer, router.DEFAULT_ADMIN_ROLE());
        vm.prank(relayer);
        router.setEscrowTimeout(1 hours);
    }

    function test_SetEscrowTimeout_DoesNotChangeExistingDeadline() public {
        bytes32 id = _open(alice, 0, 1, REF);
        uint64 before_ = router.getOrder(id).refundAfter;
        vm.prank(admin);
        router.setEscrowTimeout(24 hours);
        assertEq(router.getOrder(id).refundAfter, before_);
    }

    // ------------------------------------------------------------ buyback limits

    function test_SetBuybackLimits_HappyEventAndBounds() public {
        vm.expectEmit(false, false, false, true, address(router));
        emit R.BuybackLimitsUpdated(5e6, 5e6);
        vm.prank(admin);
        router.setBuybackLimits(5e6, 5e6); // single == daily is fine
        assertEq(router.maxSingleBuybackUsdc6(), 5e6);
        assertEq(router.dailyBuybackCapUsdc6(), 5e6);

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidBuybackLimits.selector, 0, 10));
        router.setBuybackLimits(0, 10);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidBuybackLimits.selector, 11, 10));
        router.setBuybackLimits(11, 10);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(R.InvalidBuybackLimits.selector, 0, 0));
        router.setBuybackLimits(0, 0);
    }

    function test_SetBuybackLimits_OnlyAdmin() public {
        _expectRole(relayer, router.DEFAULT_ADMIN_ROLE());
        vm.prank(relayer);
        router.setBuybackLimits(1, 2);
    }

    // ------------------------------------------------------------ pause

    function test_PauseUnpause_PauserOnlyAndEvents() public {
        vm.expectEmit(false, false, false, true, address(router));
        emit Pausable.Paused(pauser);
        vm.prank(pauser);
        router.pause();
        assertTrue(router.paused());

        vm.expectEmit(false, false, false, true, address(router));
        emit Pausable.Unpaused(pauser);
        vm.prank(pauser);
        router.unpause();
        assertFalse(router.paused());
    }

    function test_Pause_RevertsForNonPauser() public {
        _expectRole(admin, router.PAUSER_ROLE());
        vm.prank(admin);
        router.pause();
        _expectRole(relayer, router.PAUSER_ROLE());
        vm.prank(relayer);
        router.pause();
        vm.prank(pauser);
        router.pause();
        _expectRole(admin, router.PAUSER_ROLE());
        vm.prank(admin);
        router.unpause();
        _expectRole(outsider, router.PAUSER_ROLE());
        vm.prank(outsider);
        router.unpause();
    }

    function test_Pause_DoubleReverts() public {
        vm.prank(pauser);
        router.pause();
        vm.prank(pauser);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        router.pause();
        vm.prank(pauser);
        router.unpause();
        vm.prank(pauser);
        vm.expectRevert(Pausable.ExpectedPause.selector);
        router.unpause();
    }

    // ------------------------------------------------------------ role admin

    function test_GrantRole_OnlyAdmin_AndRevocationRemovesPower() public {
        bytes32 relayerRole = router.RELAYER_ROLE();
        _expectRole(outsider, router.DEFAULT_ADMIN_ROLE());
        vm.prank(outsider);
        router.grantRole(relayerRole, outsider);

        vm.prank(admin);
        router.grantRole(relayerRole, carol);
        assertTrue(router.hasRole(relayerRole, carol));
        vm.prank(admin);
        router.revokeRole(relayerRole, relayer);

        bytes32 id = _open(alice, 0, 1, REF);
        _expectRole(relayer, relayerRole);
        vm.prank(relayer);
        router.settleOrder(id, WALRUS);
        vm.prank(carol);
        router.settleOrder(id, WALRUS);
        assertEq(uint8(_status(id)), uint8(R.OrderStatus.SETTLED));
    }
}
