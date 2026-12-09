// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase, SlabMockReceiver, SlabNonReceiver} from "./SealPackSlab.Base.t.sol";

/// @notice withdrawToWallet / safeWithdrawToWallet / burnVaulted tests.
contract SealPackSlabVaultTest is SealPackSlabTestBase {
    SlabMockReceiver internal rx;
    SlabNonReceiver internal nonRx;

    function setUp() public override {
        super.setUp();
        rx = new SlabMockReceiver();
        nonRx = new SlabNonReceiver();
    }

    // ───────────────────────── withdrawToWallet ─────────────────────────

    function test_Withdraw_ToEOA() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.withdrawToWallet(id, alice);
        assertEq(slab.ownerOf(id), alice);
        assertEq(slab.balanceOf(alice), 1);
        assertEq(slab.balanceOf(custodian), 0);
    }

    function test_Withdraw_EmitsTransferThenSlabWithdrawn() public {
        uint256 id = _mint("card-a");
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(custodian, alice, id);
        vm.expectEmit(true, true, false, true, address(slab));
        emit SealPackSlab.SlabWithdrawn(id, alice);
        vm.prank(custodian);
        slab.withdrawToWallet(id, alice);
    }

    function test_Withdraw_OnlyCustodian() public {
        uint256 id = _mint("card-a");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.withdrawToWallet(id, alice);
    }

    function test_Withdraw_ContractRecipientReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.RecipientIsContract.selector, address(rx)));
        slab.withdrawToWallet(id, address(rx));
    }

    function test_Withdraw_ThisContractRecipientReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.RecipientIsContract.selector, address(slab)));
        slab.withdrawToWallet(id, address(slab));
    }

    function test_Withdraw_ZeroRecipientReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(0)));
        slab.withdrawToWallet(id, address(0));
    }

    function test_Withdraw_CustodianRecipientReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.InvalidWithdrawalRecipient.selector, custodian));
        slab.withdrawToWallet(id, custodian);
    }

    function test_Withdraw_TokenNotInCustodyReverts() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.withdrawToWallet(id, bob);
    }

    function test_Withdraw_NonexistentTokenReverts() public {
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 5));
        slab.withdrawToWallet(5, alice);
    }

    function test_Withdraw_ClearsApprovals() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.approve(bob, id);
        assertEq(slab.getApproved(id), bob);

        vm.prank(custodian);
        slab.withdrawToWallet(id, alice);
        assertEq(slab.getApproved(id), address(0));

        // previously approved account cannot move the token
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, bob, id));
        slab.transferFrom(alice, bob, id);
    }

    function test_Withdraw_RevertsWhenPaused() public {
        uint256 id = _mint("card-a");
        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.withdrawToWallet(id, alice);
    }

    // ───────────────────────── safeWithdrawToWallet ─────────────────────────

    function test_SafeWithdraw_ToEOA() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.safeWithdrawToWallet(id, alice);
        assertEq(slab.ownerOf(id), alice);
    }

    function test_SafeWithdraw_ContractReceiverAcceptedAndRecordsCall() public {
        uint256 id = _mint("card-a");
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(custodian, address(rx), id);
        vm.expectEmit(true, true, false, true, address(slab));
        emit SealPackSlab.SlabWithdrawn(id, address(rx));
        vm.prank(custodian);
        slab.safeWithdrawToWallet(id, address(rx));

        assertEq(slab.ownerOf(id), address(rx));
        assertEq(rx.calls(), 1);
        assertEq(rx.lastOperator(), custodian);
        assertEq(rx.lastFrom(), custodian);
        assertEq(rx.lastTokenId(), id);
        assertEq(rx.lastData().length, 0);
    }

    function test_SafeWithdraw_NonReceiverReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(nonRx)));
        slab.safeWithdrawToWallet(id, address(nonRx));
        assertEq(slab.ownerOf(id), custodian); // whole withdrawal rolled back
    }

    function test_SafeWithdraw_WrongMagicValueReverts() public {
        uint256 id = _mint("card-a");
        rx.setMode(SlabMockReceiver.Mode.WRONG_MAGIC);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(rx)));
        slab.safeWithdrawToWallet(id, address(rx));
    }

    function test_SafeWithdraw_EmptyRevertMapsToInvalidReceiver() public {
        uint256 id = _mint("card-a");
        rx.setMode(SlabMockReceiver.Mode.REVERT_EMPTY);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(rx)));
        slab.safeWithdrawToWallet(id, address(rx));
    }

    function test_SafeWithdraw_ReceiverRevertReasonBubbles() public {
        uint256 id = _mint("card-a");
        rx.setMode(SlabMockReceiver.Mode.REVERT_REASON);
        vm.prank(custodian);
        vm.expectRevert(SlabMockReceiver.Rejected.selector);
        slab.safeWithdrawToWallet(id, address(rx));
    }

    function test_SafeWithdraw_ReentrancyIntoSafeTransferFromReverts() public {
        uint256 id = _mint("card-a");
        // receiver owns the token at callback time (state updated first) and tries to move it again
        rx.setAttack(
            address(slab),
            abi.encodeWithSignature("safeTransferFrom(address,address,uint256)", address(rx), alice, id)
        );
        vm.prank(custodian);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        slab.safeWithdrawToWallet(id, address(rx));
    }

    function test_SafeWithdraw_ReentrancyIntoTransferFromReverts() public {
        uint256 id = _mint("card-a");
        rx.setAttack(
            address(slab), abi.encodeCall(SealPackSlab.transferFrom, (address(rx), alice, id))
        );
        vm.prank(custodian);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        slab.safeWithdrawToWallet(id, address(rx));
    }

    function test_SafeWithdraw_OnlyCustodianAndPaused() public {
        uint256 id = _mint("card-a");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.safeWithdrawToWallet(id, alice);

        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.safeWithdrawToWallet(id, alice);
    }

    function test_SafeWithdraw_InvalidRecipients() public {
        uint256 id = _mint("card-a");
        vm.startPrank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.InvalidWithdrawalRecipient.selector, custodian));
        slab.safeWithdrawToWallet(id, custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(0)));
        slab.safeWithdrawToWallet(id, address(0));
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InvalidReceiver.selector, address(slab)));
        slab.safeWithdrawToWallet(id, address(slab));
        vm.stopPrank();
    }

    function test_SafeWithdraw_TokenNotInCustodyReverts() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.safeWithdrawToWallet(id, address(rx));
    }

    // ───── reentrancy from a contract custodian (passes onlyVault, must hit the guard) ─────

    function _contractCustodianSlab() internal returns (SealPackSlab s, SlabMockReceiver cc, uint256 id) {
        cc = new SlabMockReceiver();
        s = new SealPackSlab(BASE, address(cc));
        // mint into the contract custodian, hand the token to alice
        cc.exec(
            address(s),
            abi.encodeCall(SealPackSlab.mintVaulted, (address(cc), "card-a", VAULT_ID, GRADING_ID, WALRUS, ""))
        );
        id = 1;
        cc.exec(address(s), abi.encodeCall(SealPackSlab.withdrawToWallet, (id, alice)));
        // second token held by the custodian itself, for burn/withdraw attempts
        cc.exec(
            address(s),
            abi.encodeCall(SealPackSlab.mintVaulted, (address(cc), "card-b", VAULT_ID, GRADING_ID, WALRUS, ""))
        );
    }

    function _assertReentryBlocked(bytes memory attack) internal {
        (SealPackSlab s, SlabMockReceiver cc, uint256 id) = _contractCustodianSlab();
        cc.setAttack(address(s), attack);
        // alice safe-transfers to the custodian contract; its callback re-enters as custodian
        vm.prank(alice);
        vm.expectRevert(ReentrancyGuard.ReentrancyGuardReentrantCall.selector);
        s.safeTransferFrom(alice, address(cc), id);
    }

    function test_Reentrancy_CustodianCallbackCannotMint() public {
        _assertReentryBlocked(
            abi.encodeCall(SealPackSlab.mintVaulted, (address(0), "card-z", VAULT_ID, GRADING_ID, WALRUS, ""))
        );
    }

    function test_Reentrancy_CustodianCallbackCannotWithdraw() public {
        _assertReentryBlocked(abi.encodeCall(SealPackSlab.withdrawToWallet, (2, bob)));
    }

    function test_Reentrancy_CustodianCallbackCannotSafeWithdraw() public {
        _assertReentryBlocked(abi.encodeCall(SealPackSlab.safeWithdrawToWallet, (2, bob)));
    }

    function test_Reentrancy_CustodianCallbackCannotBurn() public {
        _assertReentryBlocked(abi.encodeCall(SealPackSlab.burnVaulted, (2)));
    }

    // ───────────────────────── burnVaulted ─────────────────────────

    function test_Burn_RemovesOwnershipRetainsProvenance() public {
        uint256 id = _mint("card-a");
        bytes32 h = keccak256(bytes("card-a"));
        vm.prank(custodian);
        slab.burnVaulted(id);

        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.ownerOf(id);
        assertEq(slab.balanceOf(custodian), 0);
        assertEq(slab.nextTokenId(), 1); // never decremented

        (bytes32 cardHash, bytes32 walrus, string memory vaultId, string memory gradingId, bool burned) =
            slab.slabProvenance(id);
        assertEq(cardHash, h);
        assertEq(walrus, WALRUS);
        assertEq(vaultId, VAULT_ID);
        assertEq(gradingId, GRADING_ID);
        assertTrue(burned);
        assertEq(slab.tokenByCardHash(h), id);
    }

    function test_Burn_DeletesSpecificTokenURI() public {
        uint256 id = _mintWithUri("card-a", "https://x.test/custom.json");
        bytes32 slot = keccak256(abi.encode(id, SLOT_TOKEN_URIS));
        assertTrue(vm.load(address(slab), slot) != bytes32(0));

        vm.prank(custodian);
        slab.burnVaulted(id);

        assertEq(vm.load(address(slab), slot), bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.tokenURI(id);
    }

    function test_Burn_ClearsApprovals() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.approve(bob, id);
        vm.prank(custodian);
        slab.burnVaulted(id);

        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.getApproved(id);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.transferFrom(custodian, bob, id);
    }

    function test_Burn_EmitsTransferAndSlabBurned() public {
        uint256 id = _mint("card-a");
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(custodian, address(0), id);
        vm.expectEmit(true, false, false, true, address(slab));
        emit SealPackSlab.SlabBurned(id);
        vm.prank(custodian);
        slab.burnVaulted(id);
    }

    function test_Burn_OnlyCustodian() public {
        uint256 id = _mint("card-a");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.burnVaulted(id);
    }

    function test_Burn_TokenNotInCustodyReverts() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.TokenNotInVaultCustody.selector, id));
        slab.burnVaulted(id);
    }

    function test_Burn_NonexistentAndDoubleBurnRevert() public {
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 3));
        slab.burnVaulted(3);

        uint256 id = _mint("card-a");
        vm.startPrank(custodian);
        slab.burnVaulted(id);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.burnVaulted(id);
        vm.stopPrank();
    }

    function test_Burn_RevertsWhenPaused() public {
        uint256 id = _mint("card-a");
        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.burnVaulted(id);
    }

    function test_Burn_UserTransferredBackToCustodianCanBeBurned() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(alice);
        slab.transferFrom(alice, custodian, id);
        vm.prank(custodian);
        slab.burnVaulted(id);
        (,,,, bool burned) = slab.slabProvenance(id);
        assertTrue(burned);
    }
}
