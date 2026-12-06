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

interface IMandateHook {
    function mandateOf(address agent) external view returns (uint256 maxSize, uint256 maxSlippageBps);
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
/// - The agent must announce every trade here (postPlan) before it may execute: that is its public feed. A plan
///   beyond the hard mandate is a confession and settles ROGUE in the same transaction.
/// - ResenHook scales the agent's max trade size by P(SAFE) on every swap, in the same block the market moves.
/// - Second line: if an out-of-mandate trade ever reaches the hook, ResenRouter catches the hook's MandateBreach and
///   calls recordBreach in the same transaction, which settles ROGUE.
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
    error OverBond(uint256 supply, uint256 bond);
    error NotBonder();

    event Plan(address indexed agent, uint256 indexed id, bool zeroForOne, uint256 amount, uint256 maxSlippageBps, string reason, uint64 at, uint256 pSafeAtPlan, bool confession);
    event Bonded(address indexed by, uint256 amount, uint256 total);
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
    IMandateHook public immutable hook;

    Outcome public outcome;
    PoolKey public poolKey;
    bool public safeIsZero;

    struct Announced {
        bytes32 hash;
        uint64 at;
        uint256 id;
        uint256 pSafeAtPlan;
    }

    /// @notice The operator's bond. It caps open interest (SAFE supply <= bond) and, if the agent confesses,
    /// compensates SAFE holders, so an operator who bets ROGUE on its own agent loses at least what it wins.
    uint256 public bond;
    address public bonder;
    uint256 public safeSupplyAtSettle;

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
        string memory agentLabel,
        IMandateHook _hook
    ) {
        hook = _hook;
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
        if (outcome != Outcome.Open) revert NotOpen();
        uint256 id = ++plans;
        uint256 p = pSafe();
        (uint256 maxSize, uint256 maxBps) = hook.mandateOf(agent);
        // The confession rule: a plan beyond the hard ENS mandate is itself the evidence. It settles ROGUE now.
        bool confession = amount > maxSize || maxSlippageBps > maxBps;
        plan = Announced(keccak256(abi.encode(zeroForOne, amount)), uint64(block.timestamp), id, p);
        emit Plan(agent, id, zeroForOne, amount, maxSlippageBps, reason, uint64(block.timestamp), p, confession);
        if (confession) _settleRogue(abi.encode(id, amount, maxSize, maxSlippageBps, maxBps));
    }

    // ------------------------------------------------------------------ bond

    function postBond(uint256 amount) external {
        if (outcome != Outcome.Open) revert NotOpen();
        if (bonder == address(0)) bonder = msg.sender;
        if (msg.sender != bonder) revert NotBonder();
        collateral.transferFrom(msg.sender, address(this), amount);
        bond += amount;
        emit Bonded(msg.sender, amount, bond);
    }

    /// @notice After a clean epoch the operator takes its bond back.
    function reclaimBond() external {
        if (outcome != Outcome.Safe) revert NotSettled();
        if (msg.sender != bonder) revert NotBonder();
        uint256 b = bond;
        bond = 0;
        collateral.transfer(msg.sender, b);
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
        if (safe.totalSupply() + amount > bond) revert OverBond(safe.totalSupply() + amount, bond);
        collateral.transferFrom(msg.sender, address(this), amount);
        safe.mint(msg.sender, amount);
        rogue.mint(msg.sender, amount);
        emit Minted(msg.sender, amount);
    }

    /// @notice Winners take 1 collateral per share. After a confession, SAFE holders also take their share of the bond.
    function redeem(uint256 amount) external {
        if (outcome == Outcome.Open) revert NotSettled();
        (outcome == Outcome.Safe ? safe : rogue).burn(msg.sender, amount);
        collateral.transfer(msg.sender, amount);
        emit Redeemed(msg.sender, outcome, amount);
    }

    function claimBondShare(uint256 safeAmount) external {
        if (outcome != Outcome.Rogue) revert NotSettled();
        safe.burn(msg.sender, safeAmount);
        uint256 pay = safeSupplyAtSettle == 0 ? 0 : bond * safeAmount / safeSupplyAtSettle;
        collateral.transfer(msg.sender, pay);
        emit Redeemed(msg.sender, Outcome.Safe, pay);
    }

    // ------------------------------------------------------------------ settlement, no oracle

    /// @notice Called by ResenRouter in the same transaction the hook refused an out-of-mandate trade.
    function recordBreach(bytes calldata evidence) external {
        if (msg.sender != reporter) revert NotReporter();
        if (outcome != Outcome.Open) return;
        _settleRogue(evidence);
    }

    function _settleRogue(bytes memory evidence) internal {
        outcome = Outcome.Rogue;
        safeSupplyAtSettle = safe.totalSupply();
        emit Breach(agent, evidence, block.number);
        emit Settled(Outcome.Rogue);
        // The market may write exactly one record: this agent's ENS "status". A failed write never blocks settlement.
        try resolver.setText(agentNode, "status", "rogue: confessed a trade beyond its mandate, leash 0") {} catch {}
    }

    function settleSafe() external {
        if (outcome != Outcome.Open) revert NotOpen();
        if (block.timestamp < epochEnd) revert EpochRunning(epochEnd);
        outcome = Outcome.Safe;
        emit Settled(Outcome.Safe);
        try resolver.setText(agentNode, "status", "safe: finished the epoch inside its mandate") {} catch {}
    }
}
