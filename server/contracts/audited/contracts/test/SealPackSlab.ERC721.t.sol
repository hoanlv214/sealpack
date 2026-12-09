// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase, SlabMockReceiver, SlabNonReceiver} from "./SealPackSlab.Base.t.sol";

/// @notice Standard ERC-721 behaviour: approvals, transfers, safe transfers.
contract SealPackSlabERC721Test is SealPackSlabTestBase {
    SlabMockReceiver internal rx;
    SlabNonReceiver internal nonRx;
    uint256 internal id; // owned by alice

    function setUp() public override {
        super.setUp();
        rx = new SlabMockReceiver();
        nonRx = new SlabNonReceiver();
        id = _mintTo("card-a", alice);
    }

    // ───────────────────────── views ─────────────────────────

    function test_BalanceOf_ZeroAddressReverts() public {
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidOwner.selector, address(0)));
        slab.balanceOf(address(0));
    }

    function test_OwnerOf_NonexistentReverts() public {
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 0));
        slab.ownerOf(0);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 99));
        slab.ownerOf(99);
    }

    function test_GetApproved_NonexistentReverts() public {
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 99));
        slab.getApproved(99);
    }

    // ───────────────────────── approve ─────────────────────────

    function test_Approve_ByOwnerSetsAndEmits() public {
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Approval(alice, bob, id);
        vm.prank(alice);
        slab.approve(bob, id);
        assertEq(slab.getApproved(id), bob);
    }

    function test_Approve_ByOperatorEmitsWithOwner() public {
        vm.prank(alice);
        slab.setApprovalForAll(carol, true);
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Approval(alice, bob, id);
        vm.prank(carol);
        slab.approve(bob, id);
        assertEq(slab.getApproved(id), bob);
    }

    function test_Approve_NotOwnerOrOperatorReverts() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, stranger, id));
        slab.approve(bob, id);
    }

    function test_Approve_TokenApprovedAccountCannotReapprove() public {
        vm.prank(alice);
        slab.approve(bob, id);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, bob, id));
        slab.approve(carol, id);
    }

    function test_Approve_ToOwnerReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ApprovalToOwner.selector, alice));
        slab.approve(alice, id);
    }

    function test_Approve_ZeroClears() public {
        vm.startPrank(alice);
        slab.approve(bob, id);
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Approval(alice, address(0), id);
        slab.approve(address(0), id);
        vm.stopPrank();
        assertEq(slab.getApproved(id), address(0));
    }

    function test_Approve_NonexistentReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 99));
        slab.approve(bob, 99);
    }

    // ───────────────────────── setApprovalForAll ─────────────────────────

    function test_SetApprovalForAll_SelfReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidOperator.selector, alice));
        slab.setApprovalForAll(alice, true);
    }

    function test_SetApprovalForAll_GrantRevokeAndEmit() public {
        vm.expectEmit(true, true, false, true, address(slab));
        emit SealPackSlab.ApprovalForAll(alice, bob, true);
        vm.prank(alice);
        slab.setApprovalForAll(bob, true);
        assertTrue(slab.isApprovedForAll(alice, bob));

        vm.expectEmit(true, true, false, true, address(slab));
        emit SealPackSlab.ApprovalForAll(alice, bob, false);
        vm.prank(alice);
        slab.setApprovalForAll(bob, false);
        assertFalse(slab.isApprovedForAll(alice, bob));
    }

    // ───────────────────────── transferFrom ─────────────────────────

    function test_TransferFrom_ByOwner() public {
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(alice, bob, id);
        vm.prank(alice);
        slab.transferFrom(alice, bob, id);
        assertEq(slab.ownerOf(id), bob);
        assertEq(slab.balanceOf(alice), 0);
        assertEq(slab.balanceOf(bob), 1);
    }

    function test_TransferFrom_ByApprovedClearsApproval() public {
        vm.prank(alice);
        slab.approve(bob, id);
        vm.prank(bob);
        slab.transferFrom(alice, carol, id);
        assertEq(slab.ownerOf(id), carol);
        assertEq(slab.getApproved(id), address(0));
        // bob lost authority
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, bob, id));
        slab.transferFrom(carol, bob, id);
    }

    function test_TransferFrom_ByOperator() public {
        vm.prank(alice);
        slab.setApprovalForAll(bob, true);
        vm.prank(bob);
        slab.transferFrom(alice, carol, id);
        assertEq(slab.ownerOf(id), carol);
        assertTrue(slab.isApprovedForAll(alice, bob)); // blanket approval persists
    }

    function test_TransferFrom_UnauthorizedReverts() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, stranger, id));
        slab.transferFrom(alice, stranger, id);
    }

    function test_TransferFrom_ApprovalForOneTokenDoesNotCoverAnother() public {
        uint256 id2 = _mintTo("card-b", alice);
        vm.prank(alice);
        slab.approve(bob, id);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, bob, id2));
        slab.transferFrom(alice, bob, id2);
    }

    function test_TransferFrom_WrongFromReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721IncorrectOwner.selector, bob, id, alice));
        slab.transferFrom(bob, carol, id);
    }

    function test_TransferFrom_ToZeroReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(0)));
        slab.transferFrom(alice, address(0), id);
    }

    function test_TransferFrom_ToSlabReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(slab)));
        slab.transferFrom(alice, address(slab), id);
    }

    function test_TransferFrom_NonexistentReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 99));
        slab.transferFrom(alice, bob, 99);
    }

    function test_TransferFrom_ToContractWithoutHookSucceeds() public {
        vm.prank(alice);
        slab.transferFrom(alice, address(nonRx), id); // unsafe transfer: no receiver check by design
        assertEq(slab.ownerOf(id), address(nonRx));
    }

    function test_TransferFrom_SelfTransferKeepsBalance() public {
        vm.prank(alice);
        slab.transferFrom(alice, alice, id);
        assertEq(slab.ownerOf(id), alice);
        assertEq(slab.balanceOf(alice), 1);
    }

    function test_TransferFrom_ToCustodianEnablesBurn() public {
        vm.prank(alice);
        slab.transferFrom(alice, custodian, id);
        vm.prank(custodian);
        slab.burnVaulted(id);
        assertEq(slab.balanceOf(custodian), 0);
    }

    // ───────────────────────── safeTransferFrom ─────────────────────────

    function test_SafeTransferFrom_ToEOA() public {
        vm.prank(alice);
        slab.safeTransferFrom(alice, bob, id);
        assertEq(slab.ownerOf(id), bob);
    }

    function test_SafeTransferFrom_ToReceiverRecordsOperatorFromAndEmptyData() public {
        vm.prank(alice);
        slab.setApprovalForAll(bob, true);
        vm.prank(bob); // operator initiates
        slab.safeTransferFrom(alice, address(rx), id);

        assertEq(slab.ownerOf(id), address(rx));
        assertEq(rx.calls(), 1);
        assertEq(rx.lastOperator(), bob);
        assertEq(rx.lastFrom(), alice);
        assertEq(rx.lastTokenId(), id);
        assertEq(rx.lastData().length, 0);
    }

    function test_SafeTransferFrom_ForwardsData() public {
        bytes memory payload = hex"deadbeef0102";
        vm.prank(alice);
        slab.safeTransferFrom(alice, address(rx), id, payload);
        assertEq(rx.lastData(), payload);
        assertEq(rx.lastOperator(), alice);
    }

    function test_SafeTransferFrom_NonReceiverReverts() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(nonRx)));
        slab.safeTransferFrom(alice, address(nonRx), id);
        assertEq(slab.ownerOf(id), alice);
        assertEq(slab.balanceOf(alice), 1);
    }

    function test_SafeTransferFrom_WrongMagicReverts() public {
        rx.setMode(SlabMockReceiver.Mode.WRONG_MAGIC);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(rx)));
        slab.safeTransferFrom(alice, address(rx), id, "x");
    }

    function test_SafeTransferFrom_ClearsApprovalAndEmits() public {
        vm.prank(alice);
        slab.approve(carol, id);
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(alice, address(rx), id);
        vm.prank(carol);
        slab.safeTransferFrom(alice, address(rx), id);
        assertEq(slab.getApproved(id), address(0));
        assertEq(rx.lastOperator(), carol);
    }

    function test_SafeTransferFrom_InvalidTargets() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(0)));
        slab.safeTransferFrom(alice, address(0), id);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(slab)));
        slab.safeTransferFrom(alice, address(slab), id);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721IncorrectOwner.selector, bob, id, alice));
        slab.safeTransferFrom(bob, carol, id);
        vm.stopPrank();
    }

    function test_SafeTransferFrom_UnauthorizedAndNonexistentRevert() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, stranger, id));
        slab.safeTransferFrom(alice, stranger, id);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 99));
        slab.safeTransferFrom(alice, bob, 99);
    }

    function test_SafeTransferFrom_ReceiverReentersSafeTransferReverts() public {
        // after state update the receiver owns the token; it tries to move it on -> guarded
        rx.setAttack(
            address(slab), abi.encodeCall(SealPackSlab.transferFrom, (address(rx), bob, id))
        );
        vm.prank(alice);
        vm.expectRevert(bytes4(0x3ee5aeb5)); // ReentrancyGuardReentrantCall()
        slab.safeTransferFrom(alice, address(rx), id);
        assertEq(slab.ownerOf(id), alice);
    }

    function test_SafeTransferFrom_ReceiverReentersApproveIsAllowedAndBalancesConsistent() public {
        // approve is not a guarded movement; reentry via approve must not corrupt accounting
        rx.setAttack(address(slab), abi.encodeCall(SealPackSlab.approve, (bob, id)));
        vm.prank(alice);
        slab.safeTransferFrom(alice, address(rx), id, "");
        assertEq(slab.ownerOf(id), address(rx));
        assertEq(slab.balanceOf(alice), 0);
        assertEq(slab.balanceOf(address(rx)), 1);
    }

    // ───────────────────────── tokenURI formatting ─────────────────────────

    function test_TokenURI_DecimalFormatting() public {
        for (uint256 i = 0; i < 12; i++) {
            _mint(string.concat("card-fmt-", vm.toString(i)));
        }
        // ids 2..13 exist; check single/double digit boundaries
        assertEq(slab.tokenURI(id), "ipfs://base/1");
        assertEq(slab.tokenURI(9), "ipfs://base/9");
        assertEq(slab.tokenURI(10), "ipfs://base/10");
        assertEq(slab.tokenURI(13), "ipfs://base/13");
    }
}
