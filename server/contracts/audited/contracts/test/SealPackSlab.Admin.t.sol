// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase} from "./SealPackSlab.Base.t.sol";

/// @notice 2-step custodian rotation, pauser and pause semantics.
contract SealPackSlabAdminTest is SealPackSlabTestBase {
    // ───────────────────────── custodian transfer ─────────────────────────

    function test_SetVaultCustodian_OnlyCustodian() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.setVaultCustodian(alice);
    }

    function test_SetVaultCustodian_SetsPendingNotCurrentAndEmits() public {
        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.VaultCustodianTransferStarted(custodian, alice);
        vm.prank(custodian);
        slab.setVaultCustodian(alice);
        assertEq(slab.pendingVaultCustodian(), alice);
        assertEq(slab.vaultCustodian(), custodian);
    }

    function test_SetVaultCustodian_ZeroAndSameRevert() public {
        vm.startPrank(custodian);
        vm.expectRevert(SealPackSlab.InvalidCustodian.selector);
        slab.setVaultCustodian(address(0));
        vm.expectRevert(SealPackSlab.CustodianUnchanged.selector);
        slab.setVaultCustodian(custodian);
        vm.stopPrank();
    }

    function test_SetVaultCustodian_CanReplacePending() public {
        vm.startPrank(custodian);
        slab.setVaultCustodian(alice);
        slab.setVaultCustodian(bob);
        vm.stopPrank();
        assertEq(slab.pendingVaultCustodian(), bob);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, alice));
        slab.acceptVaultCustodian();
    }

    function test_Accept_OnlyPending() public {
        vm.prank(custodian);
        slab.setVaultCustodian(alice);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, stranger));
        slab.acceptVaultCustodian();

        // current custodian is not the pending one either
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, custodian));
        slab.acceptVaultCustodian();
    }

    function test_Accept_RevertsWhenNothingPending() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, alice));
        slab.acceptVaultCustodian();
    }

    function test_Accept_RotatesAndEmitsAndClearsPending() public {
        vm.prank(custodian);
        slab.setVaultCustodian(alice);

        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.VaultCustodianUpdated(custodian, alice);
        vm.prank(alice);
        slab.acceptVaultCustodian();

        assertEq(slab.vaultCustodian(), alice);
        assertEq(slab.pendingVaultCustodian(), address(0));
    }

    function test_Accept_CannotBeReplayed() public {
        vm.prank(custodian);
        slab.setVaultCustodian(alice);
        vm.prank(alice);
        slab.acceptVaultCustodian();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, alice));
        slab.acceptVaultCustodian();
    }

    function _rotateTo(address next) internal {
        vm.prank(custodian);
        slab.setVaultCustodian(next);
        vm.prank(next);
        slab.acceptVaultCustodian();
    }

    function test_Rotation_OldCustodianLosesPowerNewGainsIt() public {
        _rotateTo(alice);

        vm.startPrank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, custodian));
        slab.mintVaulted(custodian, "c", VAULT_ID, GRADING_ID, WALRUS, "");
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, custodian));
        slab.setBaseURI("x");
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, custodian));
        slab.setPauser(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, custodian));
        slab.setVaultCustodian(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, custodian));
        slab.unpause();
        vm.stopPrank();

        // mint arg must be the NEW custodian
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CustodianMismatch.selector, custodian, alice));
        slab.mintVaulted(custodian, "c", VAULT_ID, GRADING_ID, WALRUS, "");

        vm.prank(alice);
        uint256 id = slab.mintVaulted(alice, "c", VAULT_ID, GRADING_ID, WALRUS, "");
        assertEq(slab.ownerOf(id), alice);
    }

    function test_Rotation_TokensOfOldCustodianNotMigrated() public {
        uint256 id = _mint("card-a");
        _rotateTo(alice);

        assertEq(slab.ownerOf(id), custodian);
        assertEq(slab.balanceOf(custodian), 1);
        assertEq(slab.balanceOf(alice), 0);

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.withdrawToWallet(id, bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.safeWithdrawToWallet(id, bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.burnVaulted(id);
        vm.stopPrank();
    }

    function test_Rotation_ApprovalAloneDoesNotEnableWithdrawOrBurn() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.approve(alice, id);
        _rotateTo(alice);

        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.withdrawToWallet(id, bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.burnVaulted(id);
        vm.stopPrank();
    }

    function test_Rotation_AfterExplicitTransferNewCustodianCanWithdrawAndBurn() public {
        uint256 id1 = _mint("card-a");
        uint256 id2 = _mint("card-b");
        _rotateTo(alice);

        vm.startPrank(custodian);
        slab.transferFrom(custodian, alice, id1);
        slab.transferFrom(custodian, alice, id2);
        vm.stopPrank();

        vm.startPrank(alice);
        slab.withdrawToWallet(id1, bob);
        slab.burnVaulted(id2);
        vm.stopPrank();
        assertEq(slab.ownerOf(id1), bob);
        (,,,, bool burned) = slab.slabProvenance(id2);
        assertTrue(burned);
    }

    function test_Rotation_NewCustodianCanPullViaApprovalThenWithdraw() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.setApprovalForAll(alice, true);
        _rotateTo(alice);

        vm.startPrank(alice);
        slab.transferFrom(custodian, alice, id);
        slab.withdrawToWallet(id, bob);
        vm.stopPrank();
        assertEq(slab.ownerOf(id), bob);
    }

    function test_Rotation_OldCustodianKeepsPlainOwnerRights() public {
        uint256 id = _mint("card-a");
        _rotateTo(alice);
        vm.prank(custodian);
        slab.transferFrom(custodian, bob, id);
        assertEq(slab.ownerOf(id), bob);
    }

    function test_Rotation_PauserPersistsAcrossRotation() public {
        vm.prank(custodian);
        slab.setPauser(pauserAcct);
        _rotateTo(alice);
        assertEq(slab.pauser(), pauserAcct);
        vm.prank(pauserAcct);
        slab.pause();
        assertTrue(slab.paused());
    }

    function test_Cancel_OnlyCustodian() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.cancelVaultCustodianTransfer();
    }

    function test_Cancel_ClearsPendingAndEmits() public {
        vm.prank(custodian);
        slab.setVaultCustodian(alice);

        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.VaultCustodianTransferCanceled(custodian, alice);
        vm.prank(custodian);
        slab.cancelVaultCustodianTransfer();

        assertEq(slab.pendingVaultCustodian(), address(0));
        assertEq(slab.vaultCustodian(), custodian);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, alice));
        slab.acceptVaultCustodian();
    }

    function test_Cancel_WithNothingPendingEmitsZero() public {
        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.VaultCustodianTransferCanceled(custodian, address(0));
        vm.prank(custodian);
        slab.cancelVaultCustodianTransfer();
    }

    // ───────────────────────── pauser / pause ─────────────────────────

    function test_SetPauser_OnlyCustodianAndEmits() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.setPauser(pauserAcct);

        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.PauserUpdated(address(0), pauserAcct);
        vm.prank(custodian);
        slab.setPauser(pauserAcct);
        assertEq(slab.pauser(), pauserAcct);

        vm.expectEmit(true, true, false, false, address(slab));
        emit SealPackSlab.PauserUpdated(pauserAcct, address(0));
        vm.prank(custodian);
        slab.setPauser(address(0));
        assertEq(slab.pauser(), address(0));
    }

    function test_Pause_CustodianCanPauseAndEmits() public {
        vm.expectEmit(false, false, false, true, address(slab));
        emit Pausable.Paused(custodian);
        _pause();
        assertTrue(slab.paused());
    }

    function test_Pause_PauserCanPause() public {
        vm.prank(custodian);
        slab.setPauser(pauserAcct);
        vm.prank(pauserAcct);
        slab.pause();
        assertTrue(slab.paused());
    }

    function test_Pause_StrangerReverts() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotAuthorizedPauser.selector, stranger));
        slab.pause();
    }

    function test_Pause_ZeroPauserDoesNotAuthorizeAnyone() public {
        // pauser unset (address(0)); disabling a pauser removes its authority
        vm.prank(custodian);
        slab.setPauser(pauserAcct);
        vm.prank(custodian);
        slab.setPauser(address(0));
        vm.prank(pauserAcct);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotAuthorizedPauser.selector, pauserAcct));
        slab.pause();
    }

    function test_Pause_AlreadyPausedReverts() public {
        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.pause();
    }

    function test_Unpause_OnlyCustodian() public {
        vm.prank(custodian);
        slab.setPauser(pauserAcct);
        _pause();

        vm.prank(pauserAcct);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, pauserAcct));
        slab.unpause();

        vm.expectEmit(false, false, false, true, address(slab));
        emit Pausable.Unpaused(custodian);
        vm.prank(custodian);
        slab.unpause();
        assertFalse(slab.paused());
    }

    function test_Unpause_WhenNotPausedReverts() public {
        vm.prank(custodian);
        vm.expectRevert(Pausable.ExpectedPause.selector);
        slab.unpause();
    }

    function test_Paused_BlocksTransfersAndMovements() public {
        uint256 id = _mintTo("card-a", alice);
        uint256 id2 = _mint("card-b");
        _pause();

        vm.startPrank(alice);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.transferFrom(alice, bob, id);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.safeTransferFrom(alice, bob, id);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.safeTransferFrom(alice, bob, id, "data");
        vm.stopPrank();

        vm.startPrank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.withdrawToWallet(id2, bob);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.safeWithdrawToWallet(id2, bob);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.burnVaulted(id2);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.mintVaulted(custodian, "card-c", VAULT_ID, GRADING_ID, WALRUS, "");
        vm.stopPrank();
    }

    function test_Paused_ApprovalsAndAdminStillAllowed() public {
        uint256 id = _mintTo("card-a", alice);
        _pause();

        vm.startPrank(alice);
        slab.approve(bob, id);
        assertEq(slab.getApproved(id), bob);
        slab.setApprovalForAll(carol, true);
        assertTrue(slab.isApprovedForAll(alice, carol));
        vm.stopPrank();

        vm.startPrank(custodian);
        slab.setPauser(pauserAcct);
        slab.setBaseURI("p://");
        slab.setTokenURI(id, "p://t");
        slab.setVaultCustodian(bob);
        slab.cancelVaultCustodianTransfer();
        vm.stopPrank();
    }

    function test_Unpause_RestoresMovements() public {
        uint256 id = _mintTo("card-a", alice);
        _pause();
        vm.prank(custodian);
        slab.unpause();
        vm.prank(alice);
        slab.transferFrom(alice, bob, id);
        assertEq(slab.ownerOf(id), bob);
    }
}
