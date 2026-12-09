// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {SealPackSlab} from "../SealPackSlab.sol";

/// @dev Configurable ERC-721 receiver / generic caller used by the slab tests.
contract SlabMockReceiver is IERC721Receiver {
    enum Mode {
        ACCEPT,
        WRONG_MAGIC,
        REVERT_EMPTY,
        REVERT_REASON,
        ATTACK
    }

    error Rejected();

    Mode public mode;
    address public attackTarget;
    bytes public attackData;

    address public lastOperator;
    address public lastFrom;
    uint256 public lastTokenId;
    bytes public lastData;
    uint256 public calls;

    function setMode(Mode m) external {
        mode = m;
    }

    function setAttack(address target, bytes calldata data) external {
        mode = Mode.ATTACK;
        attackTarget = target;
        attackData = data;
    }

    /// @dev Lets this contract act as a (custodian) caller.
    function exec(address target, bytes calldata data) external returns (bytes memory) {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return ret;
    }

    function onERC721Received(address operator, address from, uint256 tokenId, bytes calldata data)
        external
        returns (bytes4)
    {
        lastOperator = operator;
        lastFrom = from;
        lastTokenId = tokenId;
        lastData = data;
        calls += 1;

        if (mode == Mode.WRONG_MAGIC) return 0xdeadbeef;
        if (mode == Mode.REVERT_EMPTY) revert();
        if (mode == Mode.REVERT_REASON) revert Rejected();
        if (mode == Mode.ATTACK) {
            (bool ok, bytes memory ret) = attackTarget.call(attackData);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }
        return IERC721Receiver.onERC721Received.selector;
    }
}

/// @dev Contract with code but no ERC-721 receiver hook and no fallback.
contract SlabNonReceiver {
    uint256 public x = 1;
}

abstract contract SealPackSlabTestBase is Test {
    SealPackSlab internal slab;

    address internal custodian = makeAddr("custodian");
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal carol = makeAddr("carol");
    address internal pauserAcct = makeAddr("pauser");
    address internal stranger = makeAddr("stranger");

    string internal constant BASE = "ipfs://base/";
    string internal constant VAULT_ID = "vault-1";
    string internal constant GRADING_ID = "PSA-10";
    bytes32 internal constant WALRUS = keccak256("walrus-seal");

    // Storage slots of SealPackSlab (verified with `forge inspect storageLayout`);
    // only used to reach uint256 ids / confirm deletion that are otherwise unobservable.
    uint256 internal constant SLOT_NEXT_TOKEN_ID = 5;
    uint256 internal constant SLOT_TOKEN_URIS = 12;

    function setUp() public virtual {
        slab = new SealPackSlab(BASE, custodian);
    }

    function _mint(string memory cardId) internal returns (uint256 id) {
        vm.prank(custodian);
        id = slab.mintVaulted(custodian, cardId, VAULT_ID, GRADING_ID, WALRUS, "");
    }

    function _mintWithUri(string memory cardId, string memory uri) internal returns (uint256 id) {
        vm.prank(custodian);
        id = slab.mintVaulted(custodian, cardId, VAULT_ID, GRADING_ID, WALRUS, uri);
    }

    /// @dev Mints a card to the custodian then withdraws it to an EOA `to`.
    function _mintTo(string memory cardId, address to) internal returns (uint256 id) {
        id = _mint(cardId);
        vm.prank(custodian);
        slab.withdrawToWallet(id, to);
    }

    function _pause() internal {
        vm.prank(custodian);
        slab.pause();
    }
}
