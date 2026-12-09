// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {RouterTestBase} from "./SealPackVaultRouter.Base.t.sol";
import {SealPackVaultRouter as R} from "../SealPackVaultRouter.sol";
import {ArcUSDCMock} from "./mocks/ArcUSDCMock.sol";

/// @dev Drives bounded random sequences. Every call is built to be VALID (the invariant profile
/// sets fail_on_revert = true, so any unexpected router revert fails the campaign).
contract RouterHandler is Test {
    address internal constant USDC_ADDR = 0x3600000000000000000000000000000000000000;
    uint256 internal constant S = 1e12;

    R public router;
    ArcUSDCMock internal usdc = ArcUSDCMock(USDC_ADDR);
    address public admin;
    address public relayer;
    address public pauser;
    address public sink;
    address[] public actors;

    struct Rec {
        bytes32 id;
        uint256 amount;
        uint8 status; // expected: 1 pending, 2 settled, 3 refunded
        address payer;
    }

    Rec[] internal _recs;

    uint256 public ghostIn;
    uint256 public ghostOut;
    uint256 public ghostDeposits;
    uint256 public ghostSettled;
    uint256 public ghostBuybacks;
    uint256 public ghostSurplus;
    uint256 public ghostPending;
    uint256 public pullNonce;
    bool public capLowered;
    uint256 public initialNativeTotal;
    // coverage counters
    uint256 public nCreate;
    uint256 public nDeposit;
    uint256 public nSettle;
    uint256 public nRelayerRefund;
    uint256 public nClaim;
    uint256 public nBuyback;
    uint256 public nSurplus;
    uint256 public nPause;
    uint256 public nRejected;

    constructor(R _router, address _admin, address _relayer, address _pauser) {
        router = _router;
        admin = _admin;
        relayer = _relayer;
        pauser = _pauser;
        sink = makeAddr("sink");
        string[4] memory names = ["hA", "hB", "hC", "hD"];
        for (uint256 i; i < 4; i++) {
            address a = makeAddr(names[i]);
            actors.push(a);
            vm.deal(a, 1e30);
            vm.prank(a);
            usdc.approve(address(_router), type(uint256).max);
        }
        initialNativeTotal = _nativeTotal();
    }

    // ------------------------------------------------------------ views for invariants

    function recCount() external view returns (uint256) {
        return _recs.length;
    }

    function rec(uint256 i) external view returns (bytes32, uint256, uint8, address) {
        Rec memory r = _recs[i];
        return (r.id, r.amount, r.status, r.payer);
    }

    function nativeTotal() external view returns (uint256) {
        return _nativeTotal();
    }

    function _nativeTotal() internal view returns (uint256 t) {
        for (uint256 i; i < actors.length; i++) t += actors[i].balance;
        t += sink.balance + address(router).balance;
    }

    // ------------------------------------------------------------ actions

    struct Args {
        address a;
        address gift;
        uint8 kind;
        bool native;
        uint8 m;
        uint8 c;
        uint256 amt;
        bytes32 ref;
    }

    function createOrder(uint256 actorSeed, uint256 kindSeed, bool native, uint8 mSeed, uint8 cSeed, uint256 amtSeed)
        external
    {
        if (router.paused()) return;
        Args memory g;
        g.a = actors[actorSeed % actors.length];
        g.gift = actors[(actorSeed % actors.length + 1) % actors.length];
        g.kind = uint8(kindSeed % 5);
        g.native = native;
        g.m = mSeed % 3;
        g.c = cSeed % 3 == 0 ? 1 : (cSeed % 3 == 1 ? 3 : 5);
        if (g.kind == 0 || g.kind == 2 || g.kind == 4) {
            g.amt = router.machinePrices(g.m) * g.c;
        } else {
            g.amt = bound(amtSeed, 1, 500e6);
            if (g.kind == 1 && g.amt < router.minVaultContributionUsdc6()) g.amt = router.minVaultContributionUsdc6();
        }
        g.ref = keccak256(abi.encode(_recs.length, kindSeed, amtSeed));
        bytes32 id = router.nextOrderId(g.a, R.OrderKind(g.kind), g.ref);
        _create(g);

        R.Order memory o = router.getOrder(id);
        require(o.amountUsdc6 == g.amt && o.payer == g.a && o.paidNative == g.native, "order fields");
        require(o.status == R.OrderStatus.PENDING, "not pending");
        _recs.push(Rec(id, g.amt, 1, g.a));
        ghostIn += g.amt;
        ghostPending += g.amt;
        nCreate++;
    }

    function _create(Args memory g) internal {
        vm.startPrank(g.a);
        uint256 v = g.amt * S;
        if (g.native) {
            if (g.kind == 0) router.openPack{value: v}(g.m, g.c, g.ref, g.ref);
            else if (g.kind == 1) router.contributeVault{value: v}(g.ref, g.ref);
            else if (g.kind == 2) router.createBattle{value: v}(g.ref, g.m, g.c);
            else if (g.kind == 3) router.joinBattle{value: v}(g.ref);
            else router.createGiftPack{value: v}(g.ref, g.gift, g.m, g.c);
        } else {
            if (g.kind == 0) router.openPackWithERC20(g.m, g.c, g.ref, g.ref);
            else if (g.kind == 1) router.contributeVaultWithERC20(g.ref, g.amt, g.ref);
            else if (g.kind == 2) router.createBattleWithERC20(g.ref, g.m, g.c);
            else if (g.kind == 3) router.joinBattleWithERC20(g.ref, g.amt);
            else router.createGiftPackWithERC20(g.ref, g.gift, g.m, g.c);
        }
        vm.stopPrank();
    }

    function deposit(uint256 actorSeed, bool native, uint256 amtSeed) external {
        if (router.paused()) return;
        address a = actors[actorSeed % actors.length];
        uint256 amt = bound(amtSeed, 1, 500e6);
        vm.startPrank(a);
        if (native) router.depositLiquidity{value: amt * S}();
        else router.depositLiquidityERC20(amt);
        vm.stopPrank();
        ghostIn += amt;
        ghostDeposits += amt;
        nDeposit++;
    }

    function settle(uint256 seed) external {
        if (router.paused()) return;
        (bool found, uint256 j) = _pick(seed, 1);
        if (!found) return;
        vm.prank(relayer);
        router.settleOrder(_recs[j].id, bytes32(seed));
        _recs[j].status = 2;
        ghostPending -= _recs[j].amount;
        ghostSettled += _recs[j].amount;
        nSettle++;
    }

    function relayerRefund(uint256 seed) external {
        (bool found, uint256 j) = _pick(seed, 0);
        if (!found) return;
        vm.prank(relayer);
        router.relayerRefund(_recs[j].id, "handler");
        _markRefunded(j);
        nRelayerRefund++;
    }

    function claimRefund(uint256 seed) external {
        (bool found, uint256 j) = _pick(seed, 0);
        if (!found) return;
        uint64 ra = router.getOrder(_recs[j].id).refundAfter;
        if (block.timestamp < ra) vm.warp(ra);
        vm.prank(_recs[j].payer);
        router.claimRefund(_recs[j].id);
        _markRefunded(j);
        nClaim++;
    }

    function _markRefunded(uint256 j) internal {
        _recs[j].status = 3;
        ghostPending -= _recs[j].amount;
        ghostOut += _recs[j].amount;
    }

    function buyback(uint256 recipientSeed, uint256 amtSeed) external {
        if (router.paused()) return;
        uint256 avail = router.availableLiquidityUsdc6();
        uint256 cap = router.dailyBuybackCapUsdc6();
        bool reset = block.timestamp >= router.dailyWindowStart() + 1 days;
        uint256 spent = reset ? 0 : router.dailyBuybackSpent();
        if (avail == 0 || spent >= cap) return;
        uint256 maxAmt = avail;
        if (router.maxSingleBuybackUsdc6() < maxAmt) maxAmt = router.maxSingleBuybackUsdc6();
        if (cap - spent < maxAmt) maxAmt = cap - spent;
        uint256 amt = bound(amtSeed, 1, maxAmt);
        address to = recipientSeed % 5 == 0 ? sink : actors[recipientSeed % actors.length];
        vm.prank(relayer);
        router.executeBuyback(keccak256(abi.encode("pull", pullNonce++)), to, amt, bytes32(amtSeed));
        ghostBuybacks += amt;
        ghostOut += amt;
        capLowered = false; // a successful buyback proves spent <= cap again
        require(router.dailyBuybackSpent() <= router.dailyBuybackCapUsdc6(), "spent > cap after buyback");
        nBuyback++;
    }

    function withdrawSurplus(uint256 amtSeed) external {
        uint256 avail = router.availableLiquidityUsdc6();
        if (avail == 0) return;
        uint256 amt = bound(amtSeed, 1, avail);
        vm.prank(admin);
        router.withdrawSurplus(sink, amt);
        ghostSurplus += amt;
        ghostOut += amt;
        nSurplus++;
    }

    /// @dev Attempts that MUST fail: spending more than available (locked escrow is untouchable),
    /// replaying a used pull id.
    function attemptIllegal(uint256 seed) external {
        if (router.paused()) return;
        uint256 avail = router.availableLiquidityUsdc6();
        uint256 over = avail + 1 + (seed % 1e12);
        vm.prank(relayer);
        try router.executeBuyback(keccak256(abi.encode("over", seed)), sink, over, 0) {
            revert("overdraw buyback succeeded");
        } catch {}
        vm.prank(admin);
        try router.withdrawSurplus(sink, over) {
            revert("overdraw withdraw succeeded");
        } catch {}
        if (pullNonce > 0) {
            vm.prank(relayer);
            try router.executeBuyback(keccak256(abi.encode("pull", seed % pullNonce)), sink, 1, 0) {
                revert("replay succeeded");
            } catch {}
        }
        nRejected++;
    }

    function togglePause(uint256 seed) external {
        if (seed % 3 != 0) return;
        bool isPaused = router.paused();
        vm.prank(pauser);
        if (isPaused) router.unpause();
        else router.pause();
        nPause++;
    }

    function warp(uint256 dt) external {
        dt = bound(dt, 0, 2 days);
        vm.warp(block.timestamp + dt);
    }

    function setBuybackLimits(uint256 singleSeed, uint256 dailySeed) external {
        uint256 daily = bound(dailySeed, 1, 2_000e6);
        uint256 single = bound(singleSeed, 1, daily);
        vm.prank(admin);
        router.setBuybackLimits(single, daily);
        if (router.dailyBuybackSpent() > daily) capLowered = true;
    }

    function setTimeout(uint256 t) external {
        t = bound(t, 10 minutes, 24 hours);
        vm.prank(admin);
        router.setEscrowTimeout(t);
    }

    function _pick(uint256 seed, uint8 mode) internal view returns (bool, uint256) {
        uint256 n = _recs.length;
        for (uint256 i; i < n; i++) {
            uint256 j = (seed % n + i) % n;
            if (_recs[j].status != 1) continue;
            if (mode == 1 && block.timestamp >= router.getOrder(_recs[j].id).refundAfter) continue;
            return (true, j);
        }
        return (false, 0);
    }
}

contract SealPackVaultRouterInvariantTest is RouterTestBase {
    RouterHandler internal handler;

    function setUp() public override {
        super.setUp();
        handler = new RouterHandler(router, admin, relayer, pauser);
        targetContract(address(handler));
    }

    function _locked() internal view returns (uint256) {
        return router.lockedEscrowUsdc6();
    }

    function _avail() internal view returns (uint256) {
        return router.availableLiquidityUsdc6();
    }

    // (a) solvency, exact since there are no donations
    function invariant_a_SolvencyExact() public view {
        uint256 bal = usdc.balanceOf(address(router));
        assertGe(bal, _locked() + _avail());
        assertEq(bal, _locked() + _avail());
        assertTrue(router.isSolvent());
    }

    // (b) locked == sum of PENDING orders (both router-reported status and ghost)
    function invariant_b_LockedEqualsPendingSum() public view {
        uint256 sumRouter;
        uint256 sumGhost;
        uint256 n = handler.recCount();
        for (uint256 i; i < n; i++) {
            (bytes32 id, uint256 amt, uint8 st,) = handler.rec(i);
            if (uint8(router.getOrder(id).status) == 1) sumRouter += amt;
            if (st == 1) sumGhost += amt;
        }
        assertEq(sumRouter, _locked());
        assertEq(sumGhost, _locked());
        assertEq(handler.ghostPending(), _locked());
    }

    // (c) available == deposits + settled - buybacks - surplus
    function invariant_c_AvailableMatchesGhost() public view {
        assertEq(_avail(), handler.ghostDeposits() + handler.ghostSettled() - handler.ghostBuybacks() - handler.ghostSurplus());
    }

    // (d) paid in == paid out + locked + available
    function invariant_d_Conservation() public view {
        assertEq(handler.ghostIn(), handler.ghostOut() + _locked() + _avail());
    }

    // (e) native balance and ERC-20 view are one pool
    function invariant_e_NativeEqualsErc20Times1e12() public view {
        assertEq(address(router).balance, usdc.balanceOf(address(router)) * 1e12);
    }

    // (f) daily spend never above cap, unless admin lowered the cap below spend
    function invariant_f_DailyCap() public view {
        assertTrue(router.dailyBuybackSpent() <= router.dailyBuybackCapUsdc6() || handler.capLowered());
        assertLe(router.maxSingleBuybackUsdc6(), router.dailyBuybackCapUsdc6());
    }

    // (g) order state machine: router status == ghost status; terminal states never revert to pending
    function invariant_g_OrderStatusMatchesGhost() public view {
        uint256 n = handler.recCount();
        for (uint256 i; i < n; i++) {
            (bytes32 id, uint256 amt, uint8 st, address payer) = handler.rec(i);
            R.Order memory o = router.getOrder(id);
            assertEq(uint8(o.status), st);
            assertEq(o.amountUsdc6, amt);
            assertEq(o.payer, payer);
        }
    }

    // (h) no value is created or lost: actors + sink + router hold the initial native total
    function invariant_h_NativeSupplyConserved() public view {
        assertEq(handler.nativeTotal(), handler.initialNativeTotal());
    }

    function afterInvariant() public view {
        console2.log(
            "COVERAGE create/dep/settle/relRef/claim/buyback/surplus/pause/rejected",
            handler.nCreate(), handler.nDeposit(), handler.nSettle()
        );
        console2.log(
            "COVERAGE2", handler.nRelayerRefund(), handler.nClaim(), handler.nBuyback());
        console2.log("COVERAGE3", handler.nSurplus(), handler.nPause(), handler.nRejected());
    }
}
