// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase} from "./SealPackSlab.Base.t.sol";

/// @notice Property-based tests (default fuzz runs).
contract SealPackSlabFuzzTest is SealPackSlabTestBase {
    function testFuzz_MintIsIdempotentPerCardId(string calldata cardId) public {
        vm.assume(bytes(cardId).length > 0);
        uint256 first = _mint(cardId);
        uint256 second = _mint(cardId);
        assertEq(first, 1);
        assertEq(second, first);
        assertEq(slab.nextTokenId(), 1);
        assertEq(slab.balanceOf(custodian), 1);
        assertEq(slab.tokenByCardHash(keccak256(bytes(cardId))), first);
    }

    function testFuzz_DistinctCardIdsGetDistinctSequentialIds(string calldata a, string calldata b) public {
        vm.assume(bytes(a).length > 0 && bytes(b).length > 0);
        vm.assume(keccak256(bytes(a)) != keccak256(bytes(b)));
        assertEq(_mint(a), 1);
        assertEq(_mint(b), 2);
        assertEq(slab.nextTokenId(), 2);
    }

    function testFuzz_ReplayAfterBurnAlwaysReverts(string calldata cardId) public {
        vm.assume(bytes(cardId).length > 0);
        uint256 id = _mint(cardId);
        vm.prank(custodian);
        slab.burnVaulted(id);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CardInstanceBurned.selector, id));
        slab.mintVaulted(custodian, cardId, VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function testFuzz_TransferSequenceKeepsBalancesConsistent(uint8 nTokens, uint256 seed, uint8 steps) public {
        uint256 n = bound(nTokens, 1, 8);
        uint256 s = bound(steps, 1, 40);
        address[4] memory actors = [alice, bob, carol, stranger];

        for (uint256 i = 0; i < n; i++) {
            _mintTo(string.concat("fz-", vm.toString(i)), actors[i % 4]);
        }
        for (uint256 j = 0; j < s; j++) {
            seed = uint256(keccak256(abi.encode(seed, j)));
            uint256 tokenId = (seed % n) + 1;
            address to = actors[(seed >> 8) % 4];
            address from = slab.ownerOf(tokenId);
            vm.prank(from);
            if ((seed >> 16) % 2 == 0) {
                slab.transferFrom(from, to, tokenId);
            } else {
                slab.safeTransferFrom(from, to, tokenId);
            }
            assertEq(slab.ownerOf(tokenId), to);
        }

        uint256 sum;
        for (uint256 k = 0; k < 4; k++) {
            uint256 bal = slab.balanceOf(actors[k]);
            uint256 counted;
            for (uint256 t = 1; t <= n; t++) {
                if (slab.ownerOf(t) == actors[k]) counted++;
            }
            assertEq(bal, counted);
            sum += bal;
        }
        assertEq(sum, n);
        assertEq(slab.balanceOf(custodian), 0);
    }

    function testFuzz_OnlyVaultFunctionsRevertForOthers(address caller) public {
        vm.assume(caller != custodian);
        uint256 id = _mint("card-a");
        bytes memory err = abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, caller);

        vm.startPrank(caller);
        vm.expectRevert(err);
        slab.mintVaulted(custodian, "card-b", VAULT_ID, GRADING_ID, WALRUS, "");
        vm.expectRevert(err);
        slab.withdrawToWallet(id, alice);
        vm.expectRevert(err);
        slab.safeWithdrawToWallet(id, alice);
        vm.expectRevert(err);
        slab.burnVaulted(id);
        vm.expectRevert(err);
        slab.setVaultCustodian(alice);
        vm.expectRevert(err);
        slab.cancelVaultCustodianTransfer();
        vm.expectRevert(err);
        slab.setPauser(alice);
        vm.expectRevert(err);
        slab.unpause();
        vm.expectRevert(err);
        slab.setBaseURI("x");
        vm.expectRevert(err);
        slab.setTokenURI(id, "x");
        vm.stopPrank();

        // nothing changed
        assertEq(slab.ownerOf(id), custodian);
        assertEq(slab.nextTokenId(), 1);
        assertEq(slab.vaultCustodian(), custodian);
    }

    function testFuzz_PauseRevertsForUnauthorizedCallers(address caller, address pauserAddr) public {
        vm.assume(caller != custodian && caller != pauserAddr);
        vm.prank(custodian);
        slab.setPauser(pauserAddr);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotAuthorizedPauser.selector, caller));
        slab.pause();
        assertFalse(slab.paused());
    }

    function testFuzz_AcceptRevertsUnlessPending(address pending, address caller) public {
        vm.assume(pending != address(0) && pending != custodian && caller != pending);
        vm.prank(custodian);
        slab.setVaultCustodian(pending);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotPendingVaultCustodian.selector, caller));
        slab.acceptVaultCustodian();
        assertEq(slab.vaultCustodian(), custodian);
    }

    function testFuzz_TransferFromRevertsForUnauthorizedCaller(address caller) public {
        uint256 id = _mintTo("card-a", alice);
        vm.assume(caller != alice);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, caller, id));
        slab.transferFrom(alice, caller, id);
        assertEq(slab.ownerOf(id), alice);
    }

    function testFuzz_WithdrawToArbitraryEOA(address recipient) public {
        vm.assume(recipient != address(0) && recipient != custodian);
        vm.assume(recipient.code.length == 0);
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.withdrawToWallet(id, recipient);
        assertEq(slab.ownerOf(id), recipient);
        assertEq(slab.balanceOf(recipient), 1);
        assertEq(slab.balanceOf(custodian), 0);
    }

    function testFuzz_TokenURINumericFormatting(uint256 rawId) public {
        uint256 tokenId = bound(rawId, 1, type(uint256).max);
        // id is a counter; jump it so the next mint yields `tokenId`
        vm.store(address(slab), bytes32(SLOT_NEXT_TOKEN_ID), bytes32(tokenId - 1));
        uint256 minted = _mint("card-big");
        assertEq(minted, tokenId);
        assertEq(slab.nextTokenId(), tokenId);
        assertEq(slab.tokenURI(tokenId), string.concat(BASE, vm.toString(tokenId)));
    }

    function testFuzz_TokenURICustomOverridesBase(string calldata uri) public {
        vm.assume(bytes(uri).length > 0);
        uint256 id = _mintWithUri("card-a", uri);
        assertEq(slab.tokenURI(id), uri);
    }

    function testFuzz_SupportsInterfaceOnlyFour(bytes4 iid) public view {
        bool expected = iid == 0x01ffc9a7 || iid == 0x80ac58cd || iid == 0x5b5e139f || iid == 0x49064906;
        assertEq(slab.supportsInterface(iid), expected);
    }
}
