// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SealPackSlab} from "../SealPackSlab.sol";

/// @notice Drives random but mostly-valid sequences of slab actions and keeps ghost accounting.
///         Every external call is wrapped in try/catch so expected reverts (paused, wrong owner, ...)
///         never abort the run; ghost state only changes on success.
contract SealPackSlabHandler is Test {
    SealPackSlab public slab;

    uint256 internal constant CARD_POOL = 24;

    address[] internal actors; // every address that can ever hold a token (custodian candidates + users)
    uint256 internal constant N_CUSTODIAN_CANDIDATES = 3; // actors[0..2]

    // ghost accounting
    uint256 public ghostMinted;
    uint256 public ghostBurned;
    mapping(uint256 => address) public ghostOwner; // 0 = burned
    mapping(uint256 => bool) public ghostBurnedFlag;
    mapping(uint256 => bytes32) public ghostCardOfToken;
    mapping(bytes32 => uint256) public ghostTokenOfCard;
    bytes32[] internal seenCards;

    // call-count telemetry (visible with -vv via console in the invariant test)
    mapping(bytes4 => uint256) public successes;

    constructor(SealPackSlab _slab, address[] memory _actors) {
        slab = _slab;
        for (uint256 i = 0; i < _actors.length; i++) {
            actors.push(_actors[i]);
        }
    }

    // ───── views for invariants ─────
    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function actorAt(uint256 i) external view returns (address) {
        return actors[i];
    }

    function seenCardCount() external view returns (uint256) {
        return seenCards.length;
    }

    function seenCardAt(uint256 i) external view returns (bytes32) {
        return seenCards[i];
    }

    // ───── helpers ─────
    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _liveToken(uint256 seed) internal view returns (uint256 id) {
        if (ghostMinted == 0) return 0;
        id = (seed % ghostMinted) + 1;
    }

    // ───── actions ─────
    function mint(uint256 cardSeed, bool withUri) external {
        string memory cardId = string.concat("card-", vm.toString(cardSeed % CARD_POOL));
        bytes32 h = keccak256(bytes(cardId));
        address cust = slab.vaultCustodian();

        vm.prank(cust);
        try slab.mintVaulted(cust, cardId, "vault", "grade", bytes32(uint256(1)), withUri ? "u://x" : "") returns (
            uint256 id
        ) {
            uint256 known = ghostTokenOfCard[h];
            if (known == 0) {
                // brand new mint: must be next sequential id
                ghostMinted += 1;
                assertEq(id, ghostMinted, "new id must be sequential");
                ghostOwner[id] = cust;
                ghostCardOfToken[id] = h;
                ghostTokenOfCard[h] = id;
                seenCards.push(h);
            } else {
                // replay: must return the original id and the instance must not be burned
                assertEq(id, known, "replay returns original id");
                assertFalse(ghostBurnedFlag[known], "burned card must never re-mint");
            }
            successes[this.mint.selector]++;
        } catch {
            // legitimate only when paused, or when the card was burned
            uint256 known = ghostTokenOfCard[h];
            assertTrue(slab.paused() || (known != 0 && ghostBurnedFlag[known]), "unexpected mint revert");
        }
    }

    function withdraw(uint256 tokenSeed, uint256 toSeed, bool safe) external {
        uint256 id = _liveToken(tokenSeed);
        if (id == 0) return;
        address to = _actor(toSeed);
        address cust = slab.vaultCustodian();

        vm.prank(cust);
        if (safe) {
            try slab.safeWithdrawToWallet(id, to) {
                ghostOwner[id] = to;
                successes[this.withdraw.selector]++;
            } catch {}
        } else {
            try slab.withdrawToWallet(id, to) {
                ghostOwner[id] = to;
                successes[this.withdraw.selector]++;
            } catch {}
        }
    }

    function burn(uint256 tokenSeed) external {
        uint256 id = _liveToken(tokenSeed);
        if (id == 0) return;
        address cust = slab.vaultCustodian();
        vm.prank(cust);
        try slab.burnVaulted(id) {
            ghostBurned += 1;
            ghostOwner[id] = address(0);
            ghostBurnedFlag[id] = true;
            successes[this.burn.selector]++;
        } catch {}
    }

    /// @dev Owner moves its own token (transferFrom or safeTransferFrom).
    function transfer(uint256 tokenSeed, uint256 toSeed, bool safe) external {
        uint256 id = _liveToken(tokenSeed);
        if (id == 0) return;
        address from = ghostOwner[id];
        if (from == address(0)) return;
        address to = _actor(toSeed);
        vm.prank(from);
        if (safe) {
            try slab.safeTransferFrom(from, to, id) {
                ghostOwner[id] = to;
                successes[this.transfer.selector]++;
            } catch {}
        } else {
            try slab.transferFrom(from, to, id) {
                ghostOwner[id] = to;
                successes[this.transfer.selector]++;
            } catch {}
        }
    }

    function approve(uint256 tokenSeed, uint256 spenderSeed) external {
        uint256 id = _liveToken(tokenSeed);
        if (id == 0) return;
        address owner = ghostOwner[id];
        if (owner == address(0)) return;
        vm.prank(owner);
        try slab.approve(_actor(spenderSeed), id) {
            successes[this.approve.selector]++;
        } catch {}
    }

    function setApprovalForAll(uint256 ownerSeed, uint256 opSeed, bool approved) external {
        address owner = _actor(ownerSeed);
        vm.prank(owner);
        try slab.setApprovalForAll(_actor(opSeed), approved) {
            successes[this.setApprovalForAll.selector]++;
        } catch {}
    }

    /// @dev A spender (approved account or operator) moves a token it does not own.
    function transferAsSpender(uint256 tokenSeed, uint256 spenderSeed, uint256 toSeed) external {
        uint256 id = _liveToken(tokenSeed);
        if (id == 0) return;
        address from = ghostOwner[id];
        if (from == address(0)) return;
        address spender = _actor(spenderSeed);
        address to = _actor(toSeed);
        vm.prank(spender);
        try slab.transferFrom(from, to, id) {
            ghostOwner[id] = to;
            successes[this.transferAsSpender.selector]++;
        } catch {}
    }

    function rotateCustodian(uint256 candSeed) external {
        address next = actors[candSeed % N_CUSTODIAN_CANDIDATES];
        address cur = slab.vaultCustodian();
        vm.prank(cur);
        try slab.setVaultCustodian(next) {} catch {
            return;
        }
        vm.prank(next);
        try slab.acceptVaultCustodian() {
            successes[this.rotateCustodian.selector]++;
        } catch {}
    }

    function pause(uint256 callerSeed) external {
        if (callerSeed % 4 != 0) return; // keep the contract unpaused most of the time
        address caller = callerSeed % 8 == 0 ? slab.vaultCustodian() : slab.pauser();
        vm.prank(caller);
        try slab.pause() {
            successes[this.pause.selector]++;
        } catch {}
    }

    function unpause() external {
        vm.prank(slab.vaultCustodian());
        try slab.unpause() {
            successes[this.unpause.selector]++;
        } catch {}
    }

    function setPauser(uint256 seed) external {
        vm.prank(slab.vaultCustodian());
        slab.setPauser(seed % 4 == 0 ? address(0) : _actor(seed));
    }
}

contract SealPackSlabInvariantTest is Test {
    SealPackSlab internal slab;
    SealPackSlabHandler internal handler;
    address[] internal actors;

    function setUp() public {
        address c0 = makeAddr("cust0");
        address c1 = makeAddr("cust1");
        address c2 = makeAddr("cust2");
        actors.push(c0);
        actors.push(c1);
        actors.push(c2);
        actors.push(makeAddr("user1"));
        actors.push(makeAddr("user2"));
        actors.push(makeAddr("user3"));

        slab = new SealPackSlab("ipfs://base/", c0);
        handler = new SealPackSlabHandler(slab, actors);
        targetContract(address(handler));

        // duplicated selectors weight the mix towards state-building actions
        bytes4[] memory sels = new bytes4[](16);
        sels[11] = handler.mint.selector;
        sels[12] = handler.mint.selector;
        sels[13] = handler.withdraw.selector;
        sels[14] = handler.transfer.selector;
        sels[15] = handler.transferAsSpender.selector;
        sels[0] = handler.mint.selector;
        sels[1] = handler.withdraw.selector;
        sels[2] = handler.burn.selector;
        sels[3] = handler.transfer.selector;
        sels[4] = handler.approve.selector;
        sels[5] = handler.setApprovalForAll.selector;
        sels[6] = handler.transferAsSpender.selector;
        sels[7] = handler.rotateCustodian.selector;
        sels[8] = handler.pause.selector;
        sels[9] = handler.unpause.selector;
        sels[10] = handler.setPauser.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: sels}));
    }

    /// Σ balances of tracked actors == minted − burned; slab itself never holds a token.
    function invariant_SumOfBalancesEqualsMintedMinusBurned() public view {
        uint256 sum;
        for (uint256 i = 0; i < handler.actorCount(); i++) {
            sum += slab.balanceOf(handler.actorAt(i));
        }
        assertEq(sum, handler.ghostMinted() - handler.ghostBurned());
        assertEq(slab.balanceOf(address(slab)), 0);
        assertEq(slab.balanceOf(address(handler)), 0);
    }

    /// Every live token has exactly one owner, matching ghost + per-actor balance counts.
    /// Burned tokens: ownerOf reverts and provenance.burned is true.
    function invariant_OwnershipConsistentWithBalancesAndBurnState() public view {
        uint256 minted = handler.ghostMinted();
        uint256 nActors = handler.actorCount();
        uint256[] memory counts = new uint256[](nActors);

        for (uint256 id = 1; id <= minted; id++) {
            (,,,, bool burned) = slab.slabProvenance(id);
            if (handler.ghostBurnedFlag(id)) {
                assertTrue(burned, "burned flag must be true");
                try slab.ownerOf(id) returns (address) {
                    revert("ownerOf must revert for burned token");
                } catch {}
                assertEq(handler.ghostOwner(id), address(0));
            } else {
                assertFalse(burned, "live token must not be burned");
                address owner = slab.ownerOf(id);
                assertEq(owner, handler.ghostOwner(id), "owner matches ghost");
                bool found;
                for (uint256 a = 0; a < nActors; a++) {
                    if (handler.actorAt(a) == owner) {
                        counts[a]++;
                        found = true;
                    }
                }
                assertTrue(found, "owner must be a tracked actor");
            }
        }
        for (uint256 a = 0; a < nActors; a++) {
            assertEq(slab.balanceOf(handler.actorAt(a)), counts[a], "balance == owned token count");
        }
    }

    /// tokenByCardHash is never reassigned or cleared; provenance hash matches.
    function invariant_CardHashMappingNeverReassigned() public view {
        for (uint256 i = 0; i < handler.seenCardCount(); i++) {
            bytes32 h = handler.seenCardAt(i);
            uint256 expectedId = handler.ghostTokenOfCard(h);
            assertTrue(expectedId != 0);
            assertEq(slab.tokenByCardHash(h), expectedId, "hash mapping stable");
            (bytes32 stored,,,,) = slab.slabProvenance(expectedId);
            assertEq(stored, h, "provenance hash stable");
        }
    }

    /// nextTokenId equals the total number of tokens ever minted (burns never decrement).
    function invariant_NextTokenIdEqualsTotalMinted() public view {
        assertEq(slab.nextTokenId(), handler.ghostMinted());
        assertEq(handler.seenCardCount(), handler.ghostMinted());
        assertGe(handler.ghostMinted(), handler.ghostBurned());
    }

    /// The custodian/pending state stays sane: custodian is never zero.
    function invariant_CustodianNeverZero() public view {
        assertTrue(slab.vaultCustodian() != address(0));
    }
}
