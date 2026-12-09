// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase} from "./SealPackSlab.Base.t.sol";

/// @notice Constructor, ERC-165, minting and metadata tests.
contract SealPackSlabTest is SealPackSlabTestBase {
    // ───────────────────────── constructor ─────────────────────────

    function test_Constructor_RevertsOnZeroCustodian() public {
        vm.expectRevert(SealPackSlab.InvalidCustodian.selector);
        new SealPackSlab(BASE, address(0));
    }

    function test_Constructor_SetsState() public view {
        assertEq(slab.vaultCustodian(), custodian);
        assertEq(slab.baseURI(), BASE);
        assertEq(slab.name(), "SealPack Graded Slabs");
        assertEq(slab.symbol(), "SPSLAB");
        assertEq(slab.nextTokenId(), 0);
        assertEq(slab.pendingVaultCustodian(), address(0));
        assertEq(slab.pauser(), address(0));
        assertFalse(slab.paused());
    }

    function test_Constructor_EmitsVaultCustodianUpdated() public {
        vm.expectEmit(true, true, false, false);
        emit SealPackSlab.VaultCustodianUpdated(address(0), custodian);
        new SealPackSlab(BASE, custodian);
    }

    // ───────────────────────── ERC-165 ─────────────────────────

    function test_SupportsInterface() public view {
        assertTrue(slab.supportsInterface(0x01ffc9a7));
        assertTrue(slab.supportsInterface(0x80ac58cd));
        assertTrue(slab.supportsInterface(0x5b5e139f));
        assertTrue(slab.supportsInterface(0x49064906));
        assertFalse(slab.supportsInterface(0xffffffff));
    }

    // ───────────────────────── mintVaulted ─────────────────────────

    function test_Mint_OnlyCustodian() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.mintVaulted(custodian, "card-1", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_RevertsOnCustodianMismatch() public {
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CustodianMismatch.selector, alice, custodian));
        slab.mintVaulted(alice, "card-1", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_RevertsOnZeroCustodianArg() public {
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CustodianMismatch.selector, address(0), custodian));
        slab.mintVaulted(address(0), "card-1", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_RevertsOnEmptyCardInstanceId() public {
        vm.prank(custodian);
        vm.expectRevert(SealPackSlab.EmptyCardInstanceId.selector);
        slab.mintVaulted(custodian, "", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_RevertsWhenPaused() public {
        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.mintVaulted(custodian, "card-1", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_IdsStartAtOneAndIncrement() public {
        assertEq(_mint("card-a"), 1);
        assertEq(slab.nextTokenId(), 1);
        assertEq(_mint("card-b"), 2);
        assertEq(_mint("card-c"), 3);
        assertEq(slab.nextTokenId(), 3);
        assertEq(slab.balanceOf(custodian), 3);
        assertEq(slab.ownerOf(2), custodian);
    }

    function test_Mint_RecordsProvenanceAndCardHashLookup() public {
        uint256 id = _mint("card-a");
        bytes32 h = keccak256(bytes("card-a"));

        (bytes32 cardHash, bytes32 walrus, string memory vaultId, string memory gradingId, bool burned) =
            slab.slabProvenance(id);
        assertEq(cardHash, h);
        assertEq(walrus, WALRUS);
        assertEq(vaultId, VAULT_ID);
        assertEq(gradingId, GRADING_ID);
        assertFalse(burned);
        assertEq(slab.tokenByCardHash(h), id);
    }

    function test_Mint_EmitsTransferAndSlabMinted() public {
        bytes32 h = keccak256(bytes("card-a"));
        vm.expectEmit(true, true, true, true, address(slab));
        emit SealPackSlab.Transfer(address(0), custodian, 1);
        vm.expectEmit(true, true, false, true, address(slab));
        emit SealPackSlab.SlabMinted(1, h, VAULT_ID, GRADING_ID, WALRUS);
        _mint("card-a");
    }

    function test_Mint_ReplayIsIdempotentAndEmitsNothing() public {
        uint256 id = _mint("card-a");

        vm.recordLogs();
        vm.prank(custodian);
        // different metadata on replay must be ignored
        uint256 again = slab.mintVaulted(custodian, "card-a", "other-vault", "other-grade", bytes32(uint256(1)), "u");
        Vm.Log[] memory logs = vm.getRecordedLogs();

        assertEq(again, id);
        assertEq(logs.length, 0);
        assertEq(slab.nextTokenId(), 1);
        assertEq(slab.balanceOf(custodian), 1);
        (, bytes32 walrus, string memory vaultId, string memory gradingId,) = slab.slabProvenance(id);
        assertEq(walrus, WALRUS);
        assertEq(vaultId, VAULT_ID);
        assertEq(gradingId, GRADING_ID);
        assertEq(slab.tokenURI(id), string.concat(BASE, "1")); // replay's uri not applied
    }

    function test_Mint_ReplayWhilePausedReverts() public {
        _mint("card-a");
        _pause();
        vm.prank(custodian);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        slab.mintVaulted(custodian, "card-a", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_ReplayRequiresCustodianArg() public {
        _mint("card-a");
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CustodianMismatch.selector, alice, custodian));
        slab.mintVaulted(alice, "card-a", VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function test_Mint_ReplayReturnsIdEvenWhenTokenWithdrawn() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(custodian);
        uint256 again = slab.mintVaulted(custodian, "card-a", VAULT_ID, GRADING_ID, WALRUS, "");
        assertEq(again, id);
        assertEq(slab.ownerOf(id), alice);
    }

    function test_Mint_ReplayAfterBurnReverts() public {
        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.burnVaulted(id);

        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.CardInstanceBurned.selector, id));
        slab.mintVaulted(custodian, "card-a", VAULT_ID, GRADING_ID, WALRUS, "");
        assertEq(slab.nextTokenId(), 1);
    }

    // ───────────────────────── tokenURI ─────────────────────────

    function test_TokenURI_FallsBackToBasePlusId() public {
        uint256 id = _mint("card-a");
        assertEq(slab.tokenURI(id), "ipfs://base/1");
    }

    function test_TokenURI_UsesCustomUriFromMint() public {
        uint256 id = _mintWithUri("card-a", "https://x.test/custom.json");
        assertEq(slab.tokenURI(id), "https://x.test/custom.json");
    }

    function test_TokenURI_EmptyWhenNoBaseAndNoCustom() public {
        SealPackSlab s = new SealPackSlab("", custodian);
        vm.prank(custodian);
        uint256 id = s.mintVaulted(custodian, "card-a", VAULT_ID, GRADING_ID, WALRUS, "");
        assertEq(s.tokenURI(id), "");
    }

    function test_TokenURI_RevertsForNonexistent() public {
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 7));
        slab.tokenURI(7);
    }

    // ───────────────────────── setBaseURI / setTokenURI ─────────────────────────

    function test_SetBaseURI_OnlyCustodian() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.setBaseURI("x/");
    }

    function test_SetBaseURI_UpdatesAndEmitsBatchRange() public {
        _mint("card-a");
        _mint("card-b");
        vm.expectEmit(false, false, false, true, address(slab));
        emit SealPackSlab.BaseURIUpdated("new://");
        vm.expectEmit(false, false, false, true, address(slab));
        emit SealPackSlab.BatchMetadataUpdate(1, 2);
        vm.prank(custodian);
        slab.setBaseURI("new://");

        assertEq(slab.baseURI(), "new://");
        assertEq(slab.tokenURI(2), "new://2");
    }

    function test_SetBaseURI_NoBatchEventBeforeFirstMint() public {
        vm.recordLogs();
        vm.prank(custodian);
        slab.setBaseURI("new://");
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], SealPackSlab.BaseURIUpdated.selector);
    }

    function test_SetBaseURI_WorksWhilePaused() public {
        _pause();
        vm.prank(custodian);
        slab.setBaseURI("p://");
        assertEq(slab.baseURI(), "p://");
    }

    function test_SetTokenURI_OnlyCustodian() public {
        uint256 id = _mint("card-a");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.NotVaultCustodian.selector, stranger));
        slab.setTokenURI(id, "x");
    }

    function test_SetTokenURI_RevertsForNonexistentAndBurned() public {
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, 9));
        slab.setTokenURI(9, "x");

        uint256 id = _mint("card-a");
        vm.prank(custodian);
        slab.burnVaulted(id);
        vm.prank(custodian);
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721NonexistentToken.selector, id));
        slab.setTokenURI(id, "x");
    }

    function test_SetTokenURI_UpdatesEmitsAndAppliesToWithdrawnToken() public {
        uint256 id = _mintTo("card-a", alice); // custodian can edit metadata of tokens it does not own
        vm.expectEmit(true, false, false, true, address(slab));
        emit SealPackSlab.TokenURIUpdated(id, "t://1");
        vm.expectEmit(false, false, false, true, address(slab));
        emit SealPackSlab.MetadataUpdate(id);
        vm.prank(custodian);
        slab.setTokenURI(id, "t://1");
        assertEq(slab.tokenURI(id), "t://1");
    }

    function test_SetTokenURI_EmptyRevertsToBaseFallback() public {
        uint256 id = _mintWithUri("card-a", "t://custom");
        vm.prank(custodian);
        slab.setTokenURI(id, "");
        assertEq(slab.tokenURI(id), "ipfs://base/1");
    }
}
