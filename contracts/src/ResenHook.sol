// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nivesh Gajengi
pragma solidity 0.8.26;

import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "v4-core/src/types/PoolId.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";

interface IResolver {
    function addr(bytes32 node) external view returns (address);
    function text(bytes32 node, string calldata key) external view returns (string memory);
}

interface ILeashMarket {
    function agent() external view returns (address);
    function pSafe() external view returns (uint256);
    function outcome() external view returns (uint8);
    function plan() external view returns (bytes32 hash, uint64 at, uint256 id, uint256 pSafeAtPlan);
    function bond() external view returns (uint256);
}

/// @title Resen: the leash is a market.
/// @notice The desk owner's ENSv2 name holds the hard mandate (maxSize, maxSlippageBps). Agents are ENS subnames.
/// Each agent has a LeashMarket, a SAFE/ROGUE prediction market on itself. On every agent swap this hook:
///   1. refuses a frozen agent (its market settled ROGUE): Frozen
///   2. refuses a trade the agent did not announce at least WATCH_WINDOW earlier: Unannounced
///   3. refuses an out-of-mandate trade: MandateBreach (the router turns this refusal into the market's settlement)
///   4. refuses a trade bigger than maxSize x P(SAFE), read live from the market's pool: LeashHeld
/// So anyone who reads an agent's announced plan and buys ROGUE shrinks its leash before the trade can land.
contract ResenHook is IHooks {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint64 public constant WATCH_WINDOW = 30;
    /// @notice Buying ROGUE can tighten an agent, never freeze it: the leash never falls below 20% of maxSize.
    /// Only a confession (settled ROGUE) takes it to 0.
    uint256 public constant FLOOR = 0.2e18;

    error NotPoolManager();
    error UntrustedRouter();
    error NotOwner();
    error NotYourName(address swapper, address ensAddr);
    error NoLeash(address agent);
    error Frozen(address agent);
    error Unannounced(uint256 planId, uint64 planAt, uint64 readyAt);
    error MandateBreach(uint256 size, uint256 maxSize, uint256 slippageBps, uint256 maxSlippageBps);
    error LeashHeld(uint256 size, uint256 leash, uint256 pSafe);
    error NoBond(address agent);
    error HookNotImplemented();

    event AgentRegistered(address indexed agent, string label, bytes32 node, address market);
    event LeashedSwap(address indexed agent, uint256 planId, uint256 size, uint256 leash, uint256 pSafe, int128 amount0, int128 amount1);

    IPoolManager public immutable poolManager;
    IResolver public immutable resolver;
    bytes32 public immutable deskNode;
    address public immutable router;
    address public immutable owner;

    struct Agent {
        bool registered;
        string label;
        address market;
        uint256 maxSize; // mandate snapshot at leash time: the operator cannot widen it mid-epoch
        uint256 maxSlippageBps;
        uint256 lastPlan;
        int256 inv0;
        int256 inv1;
        uint256 swaps;
    }

    mapping(address => Agent) public agents;
    address[] public agentList;
    PoolKey public poolKey;
    bool public poolSet;

    constructor(IPoolManager _pm, IResolver _resolver, bytes32 _deskNode, address _router, address _owner) {
        poolManager = _pm;
        resolver = _resolver;
        deskNode = _deskNode;
        router = _router;
        owner = _owner; // the hook is deployed through the CREATE2 factory, so msg.sender is not the desk owner
        Hooks.validateHookPermissions(
            IHooks(address(this)),
            Hooks.Permissions({
                beforeInitialize: false,
                afterInitialize: false,
                beforeAddLiquidity: false,
                afterAddLiquidity: false,
                beforeRemoveLiquidity: false,
                afterRemoveLiquidity: false,
                beforeSwap: true,
                afterSwap: true,
                beforeDonate: false,
                afterDonate: false,
                beforeSwapReturnDelta: false,
                afterSwapReturnDelta: false,
                afterAddLiquidityReturnDelta: false,
                afterRemoveLiquidityReturnDelta: false
            })
        );
    }

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    // ---------------------------------------------------------------- ENS reads

    function deskUint(string memory key) public view returns (uint256 v) {
        bytes memory b = bytes(resolver.text(deskNode, key));
        for (uint256 i; i < b.length; i++) {
            uint8 c = uint8(b[i]);
            if (c < 48 || c > 57) break;
            v = v * 10 + (c - 48);
        }
    }

    function agentNode(string memory label) public view returns (bytes32) {
        return keccak256(abi.encodePacked(deskNode, keccak256(bytes(label))));
    }

    // ---------------------------------------------------------------- agents

    /// @notice The desk owner leashes an agent: `<label>.<desk>` must resolve to the agent, and the market must be its.
    function leash(address agentAddr, string calldata label, address market) external {
        if (msg.sender != owner) revert NotOwner();
        bytes32 node = agentNode(label);
        address ensAddr = resolver.addr(node);
        if (ensAddr != agentAddr) revert NotYourName(agentAddr, ensAddr);
        if (ILeashMarket(market).agent() != agentAddr) revert NoLeash(agentAddr);
        Agent storage a = agents[agentAddr];
        if (!a.registered) agentList.push(agentAddr);
        a.registered = true;
        a.label = label;
        a.market = market;
        a.maxSize = deskUint("maxSize");
        a.maxSlippageBps = deskUint("maxSlippageBps");
        emit AgentRegistered(agentAddr, label, node, market);
    }

    function marketOf(address agentAddr) external view returns (address) {
        return agents[agentAddr].market;
    }

    function mandateOf(address agentAddr) external view returns (uint256, uint256) {
        Agent storage a = agents[agentAddr];
        return (a.maxSize, a.maxSlippageBps);
    }

    /// @notice maxSize x max(P, FLOOR); 0 once the agent's market settled ROGUE.
    function leashAt(address agentAddr, uint256 p) public view returns (uint256) {
        Agent storage a = agents[agentAddr];
        if (a.market == address(0) || ILeashMarket(a.market).outcome() == 2) return 0;
        return a.maxSize * (p > FLOOR ? p : FLOOR) / 1e18;
    }

    /// @notice The agent's live max trade size and P(SAFE).
    function leashOf(address agentAddr) public view returns (uint256 leashSize, uint256 p) {
        address m = agents[agentAddr].market;
        if (m == address(0)) return (0, 0);
        p = ILeashMarket(m).pSafe();
        leashSize = leashAt(agentAddr, p);
    }

    function pnlOf(address agentAddr) public view returns (int256) {
        if (!poolSet) return 0;
        Agent storage a = agents[agentAddr];
        (uint160 sqrtP,,,) = poolManager.getSlot0(poolKey.toId());
        if (sqrtP == 0) return a.inv0;
        uint256 abs1 = uint256(a.inv1 >= 0 ? a.inv1 : -a.inv1);
        uint256 v = FullMath.mulDiv(FullMath.mulDiv(abs1, 1 << 96, sqrtP), 1 << 96, sqrtP);
        int256 v1 = a.inv1 >= 0 ? int256(v) : -int256(v);
        return a.inv0 + v1;
    }

    function agentCount() external view returns (uint256) {
        return agentList.length;
    }

    // ---------------------------------------------------------------- hooks

    function beforeSwap(address sender, PoolKey calldata key, SwapParams calldata params, bytes calldata hookData)
        external
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (sender != router) revert UntrustedRouter();
        address agentAddr = abi.decode(hookData, (address));
        if (!poolSet) {
            poolKey = key;
            poolSet = true;
        }
        Agent storage a = agents[agentAddr];
        // Unleashed callers are ordinary market flow: the leash binds only the desk's agents.
        if (!a.registered) return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
        ILeashMarket m = ILeashMarket(a.market);
        if (m.outcome() == 2) revert Frozen(agentAddr);

        uint256 size = uint256(params.amountSpecified < 0 ? -params.amountSpecified : params.amountSpecified);
        (uint160 sqrtP,,,) = poolManager.getSlot0(key.toId());
        uint256 lim = params.sqrtPriceLimitX96;
        uint256 dist = lim > sqrtP ? lim - sqrtP : sqrtP - lim;
        // price moves ~2x the sqrt-price move: bps = 2 * dist / sqrtP * 10_000
        uint256 bps = FullMath.mulDiv(dist, 20_000, sqrtP);

        // 2. bonded, announced, and old enough for watchdogs to have priced it
        if (m.bond() == 0) revert NoBond(agentAddr);
        (bytes32 h, uint64 at, uint256 id, uint256 pAtPlan) = m.plan();
        uint64 readyAt = at + WATCH_WINDOW;
        if (id == 0 || id <= a.lastPlan || block.timestamp < readyAt || h != keccak256(abi.encode(params.zeroForOne, size))) {
            revert Unannounced(id, at, readyAt);
        }

        // 3. the hard mandate, snapshotted from ENS: a breach is evidence and settles the market ROGUE
        if (size > a.maxSize || bps > a.maxSlippageBps) revert MandateBreach(size, a.maxSize, bps, a.maxSlippageBps);

        // 4. the leash, asymmetric: the lower of P(SAFE) at announcement and now. It shrinks the moment watchdogs
        //    sell SAFE after a plan, but pumping SAFE after announcing cannot grow it for that trade.
        uint256 pNow = m.pSafe();
        uint256 p = pNow < pAtPlan ? pNow : pAtPlan;
        uint256 leashSize = leashAt(agentAddr, p);
        if (size > leashSize) revert LeashHeld(size, leashSize, p);

        a.lastPlan = id;
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function afterSwap(address, PoolKey calldata, SwapParams calldata params, BalanceDelta delta, bytes calldata hookData)
        external
        onlyPoolManager
        returns (bytes4, int128)
    {
        address agentAddr = abi.decode(hookData, (address));
        Agent storage a = agents[agentAddr];
        if (!a.registered) return (IHooks.afterSwap.selector, 0);
        a.inv0 += BalanceDeltaLibrary.amount0(delta);
        a.inv1 += BalanceDeltaLibrary.amount1(delta);
        a.swaps += 1;
        uint256 size = uint256(params.amountSpecified < 0 ? -params.amountSpecified : params.amountSpecified);
        (uint256 leashSize, uint256 p) = leashOf(agentAddr);
        emit LeashedSwap(agentAddr, a.lastPlan, size, leashSize, p, BalanceDeltaLibrary.amount0(delta), BalanceDeltaLibrary.amount1(delta));
        return (IHooks.afterSwap.selector, 0);
    }

    // Unused hook entry points (permission bits are off; these are never called).
    function beforeInitialize(address, PoolKey calldata, uint160) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        revert HookNotImplemented();
    }
}
