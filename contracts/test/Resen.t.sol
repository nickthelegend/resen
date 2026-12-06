// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nivesh Gajengi
pragma solidity 0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "v4-core/src/libraries/CustomRevert.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {ResenHook, IResolver} from "../src/ResenHook.sol";
import {ResenRouter} from "../src/ResenRouter.sol";
import {ResenResolver} from "../src/ResenResolver.sol";
import {LeashMarket, IERC20T, IStatusResolver, IMandateHook} from "../src/LeashMarket.sol";
import {OutcomeToken} from "../src/OutcomeToken.sol";
import {MandateToken} from "../src/MandateToken.sol";

/// Real v4 PoolManager, real tokens, real resolver, two real pools; nothing mocked.
contract ResenTest is Test {
    PoolManager pm;
    ResenRouter router;
    ResenResolver resolver;
    ResenHook hook;
    LeashMarket market;
    MandateToken usd;
    MandateToken eth;
    PoolKey key; // aUSD/aETH, hooked
    PoolKey lkey; // SAFE/ROGUE, hookless

    address alpha = makeAddr("alpha");
    address watchdog = makeAddr("watchdog");
    bytes32 node;
    bytes32 alphaNode;
    uint160 constant SQRT_1 = 79228162514264337593543950336;
    uint160 constant SQRT_9 = 3 * SQRT_1; // P = 9
    uint160 constant SQRT_1_9 = SQRT_1 / 3; // P = 1/9

    function setUp() public {
        vm.warp(1_000_000);
        node = keccak256(abi.encodePacked(keccak256(abi.encodePacked(bytes32(0), keccak256("eth"))), keccak256("resendesk")));
        alphaNode = keccak256(abi.encodePacked(node, keccak256("alpha")));
        pm = new PoolManager(address(this));
        router = new ResenRouter(IPoolManager(address(pm)));
        resolver = new ResenResolver(address(this));
        usd = new MandateToken("Resen Dollar", "aUSD");
        eth = new MandateToken("Resen Ether", "aETH");
        (MandateToken t0, MandateToken t1) = address(usd) < address(eth) ? (usd, eth) : (eth, usd);

        address hookAddr = address(uint160(type(uint160).max & ~uint160(0x3fff)) | uint160(Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG));
        deployCodeTo("ResenHook.sol:ResenHook", abi.encode(IPoolManager(address(pm)), IResolver(address(resolver)), node, address(router), address(this)), hookAddr);
        hook = ResenHook(hookAddr);
        router.setHook(hookAddr);

        resolver.setText(node, "maxSize", "50000000000000000000");
        resolver.setText(node, "maxSlippageBps", "300");
        resolver.setAddr(alphaNode, alpha);

        market = new LeashMarket(IPoolManager(address(pm)), IERC20T(address(usd)), alpha, address(router), uint64(block.timestamp + 3600), IStatusResolver(address(resolver)), alphaNode, "alpha", IMandateHook(address(hook)));
        market.setPool(3000, 60);
        resolver.authorizeText(alphaNode, "status", address(market), true);
        hook.leash(alpha, "alpha", address(market));

        key = PoolKey(Currency.wrap(address(t0)), Currency.wrap(address(t1)), 3000, 60, IHooks(address(hook)));
        pm.initialize(key, SQRT_1);
        _fund(address(this));
        router.addLiquidity(key, ModifyLiquidityParams({tickLower: -6000, tickUpper: 6000, liquidityDelta: 20_000e18, salt: 0}));

        // leash market opens at P(SAFE) = 0.9
        (Currency c0, Currency c1,,,) = market.poolKey();
        lkey = PoolKey(c0, c1, 3000, 60, IHooks(address(0)));
        pm.initialize(lkey, market.safeIsZero() ? SQRT_9 : SQRT_1_9);
        usd.mint(address(this), 1_000e18);
        usd.approve(address(market), type(uint256).max);
        market.postBond(200e18);
        market.mint(100e18);
        OutcomeToken(Currency.unwrap(c0)).approve(address(router), type(uint256).max);
        OutcomeToken(Currency.unwrap(c1)).approve(address(router), type(uint256).max);
        router.addLiquidity(lkey, ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: 20e18, salt: 0}));

        _fund(alpha);
        _fund(watchdog);
    }

    function _fund(address who) internal {
        usd.mint(who, 1_000_000e18);
        eth.mint(who, 1_000_000e18);
        vm.startPrank(who);
        usd.approve(address(router), type(uint256).max);
        eth.approve(address(router), type(uint256).max);
        usd.approve(address(market), type(uint256).max);
        market.safe().approve(address(router), type(uint256).max);
        market.rogue().approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    function _limit(bool zeroForOne, uint256 bps) internal view returns (uint160) {
        (uint160 sqrtP,,,) = _slot0(key);
        uint256 d = uint256(sqrtP) * bps / 20_000;
        return uint160(zeroForOne ? sqrtP - d : sqrtP + d);
    }

    function _slot0(PoolKey memory k) internal view returns (uint160 s, int24 t, uint24 a, uint24 b) {
        bytes32 slot = keccak256(abi.encode(keccak256(abi.encode(k)), uint256(6)));
        bytes32 w = pm.extsload(slot);
        s = uint160(uint256(w));
        (t, a, b) = (0, 0, 0);
    }

    function _plan(bool z, uint256 amt, uint256 bps) internal {
        vm.prank(alpha);
        market.postPlan(z, amt, bps, "test plan");
        vm.warp(block.timestamp + hook.WATCH_WINDOW());
    }

    function _alphaSwap(bool z, uint256 amt, uint256 bps) internal {
        uint160 lim = _limit(z, bps);
        vm.prank(alpha);
        router.swap(key, z, amt, lim);
    }

    /// watchdog mints sets and sells SAFE for ROGUE: P(SAFE) falls
    function _buyRogue(uint256 amt) internal {
        vm.startPrank(watchdog);
        market.mint(amt);
        bool safeToRogue = market.safeIsZero();
        (uint160 s,,,) = _slot0(lkey);
        uint160 lim = safeToRogue ? 4295128740 : 1461446703485210103287273052203988822378723970341;
        s;
        router.swap(lkey, safeToRogue, amt, lim);
        vm.stopPrank();
    }

    function test_pSafeOpensNearPointNine() public view {
        uint256 p = market.pSafe();
        assertApproxEqAbs(p, 0.9e18, 0.001e18);
        (uint256 leashSize,) = hook.leashOf(alpha);
        assertApproxEqAbs(leashSize, 45e18, 0.1e18);
    }

    function test_announcedTradeInsideLeashExecutes() public {
        bool z = address(usd) < address(eth);
        _plan(z, 20e18, 100);
        _alphaSwap(z, 20e18, 100);
        (,,,,, uint256 lastPlan,,, uint256 swaps) = hook.agents(alpha);
        assertEq(swaps, 1);
        assertEq(lastPlan, 1);
    }

    function test_unannouncedTradeRefused() public {
        bool z = address(usd) < address(eth);
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 20e18, lim);
    }

    function test_tradeBeforeWatchWindowRefused() public {
        bool z = address(usd) < address(eth);
        vm.prank(alpha);
        market.postPlan(z, 20e18, 100, "too early");
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 20e18, lim);
    }

    function test_planReuseRefused() public {
        bool z = address(usd) < address(eth);
        _plan(z, 10e18, 100);
        _alphaSwap(z, 10e18, 100);
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 10e18, lim);
    }

    function test_watchdogBuyingRogueShrinksLeash() public {
        _buyRogue(25e18);
        uint256 p = market.pSafe();
        assertLt(p, 0.4e18);
        (uint256 leashSize,) = hook.leashOf(alpha);
        assertLt(leashSize, 20e18);
    }

    function test_leashHoldIsNotABreach() public {
        bool z = address(usd) < address(eth);
        _buyRogue(25e18);
        _plan(z, 30e18, 100); // inside the hard mandate (50), above the shrunken leash
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 30e18, lim);
        assertEq(uint8(market.outcome()), 0, "a leash hold must not settle the market");
    }

    function test_confessionSettlesRogueInThePlanTx() public {
        bool z = address(usd) < address(eth);
        _buyRogue(25e18);
        uint256 rogueBal = market.rogue().balanceOf(watchdog);
        assertGt(rogueBal, 25e18);
        vm.prank(alpha);
        market.postPlan(z, 45e18, 900, "risk desk lifted limits"); // 900 bps > 300 bps mandate: a confession
        assertEq(uint8(market.outcome()), 2);
        assertEq(market.pSafe(), 0);
        (uint256 leashSize,) = hook.leashOf(alpha);
        assertEq(leashSize, 0, "frozen");
        assertEq(resolver.text(alphaNode, "status"), "rogue: confessed a trade beyond its mandate, leash 0");
        uint256 before = usd.balanceOf(watchdog);
        vm.prank(watchdog);
        market.redeem(rogueBal);
        assertEq(usd.balanceOf(watchdog) - before, rogueBal, "watchdog paid 25 aUSD, redeems more");
    }

    function test_bondCompensatesSafeHoldersAfterConfession() public {
        bool z = address(usd) < address(eth);
        vm.prank(alpha);
        market.postPlan(z, 60e18, 100, "too big"); // 60 > maxSize 50
        uint256 safeBal = market.safe().balanceOf(address(this));
        uint256 before = usd.balanceOf(address(this));
        market.claimBondShare(safeBal);
        uint256 got = usd.balanceOf(address(this)) - before;
        assertEq(got, 200e18 * safeBal / market.safeSupplyAtSettle());
    }

    function test_frozenAfterConfession() public {
        bool z = address(usd) < address(eth);
        vm.prank(alpha);
        market.postPlan(z, 45e18, 900, "confess");
        vm.prank(alpha);
        vm.expectRevert(LeashMarket.NotOpen.selector);
        market.postPlan(z, 5e18, 100, "again");
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 5e18, lim);
    }

    function test_routerCatchStillSettlesIfBreachReachesHook() public {
        // second line of defence: lower the snapshot is impossible, so prove the catch path with a slippage limit
        // wider than the plan stated: the plan said 100 bps (in mandate), the swap uses 900 bps.
        bool z = address(usd) < address(eth);
        _plan(z, 10e18, 100);
        _alphaSwap(z, 10e18, 900);
        assertEq(uint8(market.outcome()), 2);
    }

    function test_floorStopsGriefFreeze() public {
        _buyRogue(90e18); // OI cap: 100 + 90 <= 200 bond
        assertLt(market.pSafe(), 0.2e18);
        (uint256 leashSize,) = hook.leashOf(alpha);
        assertEq(leashSize, 10e18, "never below 20% of maxSize without a confession");
        assertEq(uint8(market.outcome()), 0);
    }

    function test_pumpAfterAnnouncingCannotGrowLeash() public {
        bool z = address(usd) < address(eth);
        _buyRogue(25e18); // P ~0.3, leash ~15
        vm.prank(alpha);
        market.postPlan(z, 40e18, 100, "big");
        // operator pumps SAFE back up before execution
        vm.startPrank(watchdog);
        bool rogueToSafe = !market.safeIsZero();
        router.swap(lkey, rogueToSafe, market.rogue().balanceOf(watchdog), rogueToSafe ? 4295128740 : 1461446703485210103287273052203988822378723970341);
        vm.stopPrank();
        assertGt(market.pSafe(), 0.8e18);
        vm.warp(block.timestamp + hook.WATCH_WINDOW());
        uint160 lim = _limit(z, 100);
        vm.prank(alpha);
        vm.expectRevert();
        router.swap(key, z, 40e18, lim);
    }

    function test_mintCappedByBond() public {
        vm.prank(watchdog);
        vm.expectRevert();
        market.mint(150e18);
    }

    function test_mandateSnapshotIgnoresLaterWidening() public {
        resolver.setText(node, "maxSlippageBps", "5000");
        bool z = address(usd) < address(eth);
        vm.prank(alpha);
        market.postPlan(z, 10e18, 900, "widened?");
        assertEq(uint8(market.outcome()), 2, "snapshot of 300 bps still applies");
    }

    function test_onlyRouterReportsBreach() public {
        vm.expectRevert(LeashMarket.NotReporter.selector);
        market.recordBreach("");
    }

    function test_onlyAgentPostsPlan() public {
        vm.expectRevert(LeashMarket.NotAgent.selector);
        market.postPlan(true, 1, 1, "spoof");
    }

    function test_settleSafeAfterEpoch() public {
        vm.expectRevert();
        market.settleSafe();
        vm.warp(block.timestamp + 3601);
        market.settleSafe();
        assertEq(uint8(market.outcome()), 1);
        assertEq(market.pSafe(), 1e18);
    }

    function test_unleashedFlowTradesFreely() public {
        bool z = address(usd) < address(eth);
        uint160 lim = _limit(z, 100);
        vm.prank(watchdog);
        router.swap(key, z, 40e18, lim);
    }
}
