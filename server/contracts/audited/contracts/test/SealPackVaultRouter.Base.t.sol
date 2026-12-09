// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {ArcUSDCMock} from "./mocks/ArcUSDCMock.sol";

/// @dev Shared fixture. No test functions here (category files inherit it).
abstract contract RouterTestBase is Test {
    address internal constant USDC_ADDR = 0x3600000000000000000000000000000000000000;
    uint256 internal constant S = 1e12;
    bytes32 internal constant WALRUS = keccak256("walrus");
    bytes32 internal constant REF = keccak256("ref");

    R internal router;
    ArcUSDCMock internal usdc;

    address internal admin = makeAddr("admin");
    address internal relayer = makeAddr("relayer");
    address internal pauser = makeAddr("pauser");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal outsider = makeAddr("outsider");

    function setUp() public virtual {
        vm.warp(1_700_000_000);
        _etch(address(new ArcUSDCMock()));
        router = new R(admin, relayer, pauser);
        address[4] memory users = [alice, bob, carol, outsider];
        for (uint256 i; i < users.length; i++) {
            vm.deal(users[i], 1_000_000_000e18);
            vm.prank(users[i]);
            usdc.approve(address(router), type(uint256).max);
        }
    }

    function _etch(address impl) internal {
        vm.etch(USDC_ADDR, impl.code);
        usdc = ArcUSDCMock(USDC_ADDR);
    }

    // ---------------------------------------------------------------- helpers

    function _price(uint8 machine, uint8 count) internal view returns (uint256) {
        return router.machinePrices(machine) * count;
    }

    function _predict(address payer, R.OrderKind kind, bytes32 ref) internal view returns (bytes32) {
        return keccak256(abi.encode(address(router), block.chainid, payer, kind, ref, router.orderNonce(payer)));
    }

    function _open(address who, uint8 machine, uint8 count, bytes32 pool) internal returns (bytes32 id) {
        uint256 v = _price(machine, count) * S;
        vm.prank(who);
        id = router.openPack{value: v}(machine, count, pool, WALRUS);
    }

    function _openERC(address who, uint8 machine, uint8 count, bytes32 pool) internal returns (bytes32 id) {
        vm.prank(who);
        id = router.openPackWithERC20(machine, count, pool, WALRUS);
    }

    function _vault(address who, uint256 amt6, bytes32 ref) internal returns (bytes32 id) {
        vm.prank(who);
        id = router.contributeVault{value: amt6 * S}(ref, WALRUS);
    }

    function _deposit(address who, uint256 amt6) internal {
        vm.prank(who);
        router.depositLiquidity{value: amt6 * S}();
    }

    function _settle(bytes32 id) internal {
        vm.prank(relayer);
        router.settleOrder(id, WALRUS);
    }

    function _buyback(bytes32 pull, address to, uint256 amt) internal {
        vm.prank(relayer);
        router.executeBuyback(pull, to, amt, WALRUS);
    }

    function _status(bytes32 id) internal view returns (R.OrderStatus) {
        return router.getOrder(id).status;
    }

    function _expectEscrowed(
        bytes32 id, R.OrderKind kind, address payer, uint256 amt, uint8 machine, uint8 count,
        bytes32 ref, bytes32 walrus
    ) internal {
        vm.expectEmit(true, true, true, true, address(router));
        emit R.OrderEscrowed(id, kind, payer, amt, machine, count, ref, walrus,
            uint64(block.timestamp + router.escrowTimeout()));
    }

    function _expectRole(address who, bytes32 role) internal {
        vm.expectRevert(abi.encodeWithSelector(
            bytes4(keccak256("AccessControlUnauthorizedAccount(address,bytes32)")), who, role));
    }

    function _expectPaused() internal {
        vm.expectRevert(bytes4(keccak256("EnforcedPause()")));
    }
}
