// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SealPackSlab} from "../SealPackSlab.sol";
import {SealPackSlabTestBase} from "./SealPackSlab.Base.t.sol";

/// @dev Regression for the zero-address spender finding: address(0) must never pass the
///      approved-or-owner check even though an unset approval is address(0).
contract SealPackSlabZeroSpenderTest is SealPackSlabTestBase {
    function test_ZeroAddressCallerCannotTransferFrom() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, address(0), id));
        slab.transferFrom(alice, bob, id);
        assertEq(slab.ownerOf(id), alice);
    }

    function test_ZeroAddressCallerCannotSafeTransferFrom() public {
        uint256 id = _mintTo("card-a", alice);
        vm.prank(address(0));
        vm.expectRevert(abi.encodeWithSelector(SealPackSlab.ERC721InsufficientApproval.selector, address(0), id));
        slab.safeTransferFrom(alice, bob, id);
        assertEq(slab.ownerOf(id), alice);
    }
}
