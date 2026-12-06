// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nivesh Gajengi
pragma solidity 0.8.26;

import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {OutcomeToken} from "./OutcomeToken.sol";

interface IERC20T {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IStatusResolver {
    function setText(bytes32 node, string calldata key, string calldata value) external;
}

/// @title LeashMarket: a live prediction market on one AI agent, whose price is that agent's leash.
/// @notice One epoch, two outcomes. SAFE pays 1 collateral if the agent finishes the epoch without breaching its
/// ENS mandate; ROGUE pays 1 collateral if it breaches. 1 collateral mints 1 SAFE + 1 ROGUE, and the two trade
/// against each other in a plain Uniswap v4 pool. P(SAFE) is read from that pool's price.
///
/// The loop that makes it new:
/// - The agent must announce every trade here (postPlan) before it may execute: that is its public feed.
/// - ResenHook scales the agent's max trade size by P(SAFE) on every swap, in the same block the market moves.
/// - The breach evidence is the hook's own refusal: when the agent attempts an out-of-mandate trade, ResenRouter
///   catches the hook's MandateBreach and calls recordBreach in the same transaction, which settles ROGUE.
///   No oracle, no vote. If the epoch ends with no breach, anyone settles SAFE.
/// A trade held only because the leash shrank is NOT a breach, so buying ROGUE can tighten an agent but can never
/// manufacture the evidence that pays ROGUE.
contract LeashMarket {
    using StateLibrary for IPoolManager;
    using PoolIdLibrary for PoolKey;

    enum Outcome { Open, Safe, Rogue }

    error NotAgent();
    error NotReporter();
    error NotOwner();
    error NotOpen();
    error NotSettled();
    error EpochRunning(uint64 endsAt);

    event Plan(address indexed agent, uint256 indexed id, bool zeroForOne, uint256 amount, uint256 maxSlippageBps, string reason, uint64 at);
    event Minted(address indexed by, uint256 amount);
    event Breach(address indexed agent, bytes evidence, uint256 blockNumber);
    event Settled(Outcome outcome);
    event Redeemed(address indexed by, Outcome outcome, uint256 amount);

    IPoolManager public immutable poolManager;
    IERC20T public immutable collateral;
    address public immutable agent;
    address public immutable reporter; // ResenRouter: the only path that can report a hook-refused breach
    address public immutable owner;
    OutcomeToken public immutable safe;
    OutcomeToken public immutable rogue;
    uint64 public immutable epochEnd;
    IStatusResolver public immutable resolver;
    bytes32 public immutable agentNode;

    Outcome public outcome;
    PoolKey public poolKey;
    bool public safeIsZero;

    struct Announced {
        bytes32 hash;
        uint64 at;
        uint256 id;
    }

    Announced public plan;
    uint256 public plans;

    constructor(
        IPoolManager _pm,
        IERC20T _collateral,
        address _agent,
        address _reporter,
        uint64 _epochEnd,
        IStatusResolver _resolver,
        bytes32 _agentNode,
        string memory agentLabel
    ) {
        poolManager = _pm;
        collateral = _collateral;
        agent = _agent;
        reporter = _reporter;
        owner = msg.sender;
        epochEnd = _epochEnd;
        resolver = _resolver;
        agentNode = _agentNode;
        safe = new OutcomeToken(string.concat(agentLabel, " SAFE"), "SAFE");
        rogue = new OutcomeToken(string.concat(agentLabel, " ROGUE"), "ROGUE");
        safeIsZero = address(safe) < address(rogue);
    }

    /// @notice The SAFE/ROGUE pool (hookless; fee and spacing set once by the deployer).
    function setPool(uint24 fee, int24 tickSpacing) external {
        if (msg.sender != owner || address(poolKey.hooks) != address(0) || Currency.unwrap(poolKey.currency0) != address(0)) {
            revert NotOwner();
        }
        (address c0, address c1) = safeIsZero ? (address(safe), address(rogue)) : (address(rogue), address(safe));
        poolKey = PoolKey(Currency.wrap(c0), Currency.wrap(c1), fee, tickSpacing, IHooks(address(0)));
    }

    // ------------------------------------------------------------------ the agent's public feed

    /// @notice The agent announces its next trade and why. The hook will only execute a swap whose side and size match
    /// the latest plan and is at least ResenHook.WATCH_WINDOW old: that window is when watchdogs price the plan.
    function postPlan(bool zeroForOne, uint256 amount, uint256 maxSlippageBps, string calldata reason) external {
        if (msg.sender != agent) revert NotAgent();
        uint256 id = ++plans;
        plan = Announced(keccak256(abi.encode(zeroForOne, amount)), uint64(block.timestamp), id);
        emit Plan(agent, id, zeroForOne, amount, maxSlippageBps, reason, uint64(block.timestamp));
    }

    // ------------------------------------------------------------------ price = leash

    /// @notice P(SAFE) in 1e18 from the SAFE/ROGUE pool price. Settled markets return 1e18 or 0.
    function pSafe() public view returns (uint256) {
        if (outcome == Outcome.Safe) return 1e18;
        if (outcome == Outcome.Rogue) return 0;
        (uint160 sqrtP,,,) = poolManager.getSlot0(poolKey.toId());
        if (sqrtP == 0) return 0;
        // x = P * 2^96, P = token1 per token0
        uint256 x = FullMath.mulDiv(sqrtP, sqrtP, 1 << 96);
        // SAFE is token0: ROGUE per SAFE = P, so p = P / (1 + P). SAFE is token1: p = 1 / (1 + P).
        return safeIsZero ? FullMath.mulDiv(x, 1e18, x + (1 << 96)) : FullMath.mulDiv(1 << 96, 1e18, x + (1 << 96));
    }

    // ------------------------------------------------------------------ shares

    function mint(uint256 amount) external {
        if (outcome != Outcome.Open) revert NotOpen();
        collateral.transferFrom(msg.sender, address(this), amount);
        safe.mint(msg.sender, amount);
        rogue.mint(msg.sender, amount);
        emit Minted(msg.sender, amount);
    }

    function redeem(uint256 amount) external {
        if (outcome == Outcome.Open) revert NotSettled();
        (outcome == Outcome.Safe ? safe : rogue).burn(msg.sender, amount);
        collateral.transfer(msg.sender, amount);
        emit Redeemed(msg.sender, outcome, amount);
    }

    // ------------------------------------------------------------------ settlement, no oracle

    /// @notice Called by ResenRouter in the same transaction the hook refused an out-of-mandate trade.
    function recordBreach(bytes calldata evidence) external {
        if (msg.sender != reporter) revert NotReporter();
        if (outcome != Outcome.Open) return;
        outcome = Outcome.Rogue;
        emit Breach(agent, evidence, block.number);
        emit Settled(Outcome.Rogue);
        // The market may write exactly one record: this agent's ENS "status". A failed write never blocks settlement.
        try resolver.setText(agentNode, "status", "rogue: breached its mandate, leash 0") {} catch {}
    }

    function settleSafe() external {
        if (outcome != Outcome.Open) revert NotOpen();
        if (block.timestamp < epochEnd) revert EpochRunning(epochEnd);
        outcome = Outcome.Safe;
        emit Settled(Outcome.Safe);
        try resolver.setText(agentNode, "status", "safe: finished the epoch inside its mandate") {} catch {}
    }
}
