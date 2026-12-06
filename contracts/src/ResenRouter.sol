// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nivesh Gajengi
pragma solidity 0.8.26;

import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "v4-core/src/types/BalanceDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";

interface IERC20Min {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IHookMarkets {
    function marketOf(address agent) external view returns (address);
}

interface IBreachSink {
    function recordBreach(bytes calldata evidence) external;
}

/// @notice Swaps and liquidity for Resen. Passes the real caller (the agent) to the hook in hookData.
/// When ResenHook refuses an agent's trade with MandateBreach, the router does not just bubble the revert: it hands
/// the hook's own revert data to that agent's LeashMarket as breach evidence, in the same transaction, and the
/// market settles ROGUE. Every other refusal (LeashHeld, Unannounced, Frozen) reverts as usual.
contract ResenRouter is IUnlockCallback {
    error AlreadySet();

    event BreachReported(address indexed agent, address indexed market, bytes evidence);

    IPoolManager public immutable poolManager;
    address public immutable deployer;
    address public hook;

    /// keccak("MandateBreach(uint256,uint256,uint256,uint256)")[:4]
    bytes4 public constant MANDATE_BREACH = bytes4(keccak256("MandateBreach(uint256,uint256,uint256,uint256)"));
    /// v4 Hooks.callHook wraps a hook revert as WrappedError(address target, bytes4 selector, bytes reason, bytes details)
    bytes4 constant WRAPPED = bytes4(keccak256("WrappedError(address,bytes4,bytes,bytes)"));

    enum Kind { Swap, Liquidity }

    struct Call {
        Kind kind;
        address user;
        PoolKey key;
        SwapParams swap;
        ModifyLiquidityParams liq;
    }

    constructor(IPoolManager _pm) {
        poolManager = _pm;
        deployer = msg.sender;
    }

    function setHook(address _hook) external {
        if (msg.sender != deployer || hook != address(0)) revert AlreadySet();
        hook = _hook;
    }

    function swap(PoolKey calldata key, bool zeroForOne, uint256 amountIn, uint160 sqrtPriceLimitX96)
        external
        returns (BalanceDelta delta)
    {
        Call memory c;
        c.kind = Kind.Swap;
        c.user = msg.sender;
        c.key = key;
        c.swap = SwapParams({zeroForOne: zeroForOne, amountSpecified: -int256(amountIn), sqrtPriceLimitX96: sqrtPriceLimitX96});
        try poolManager.unlock(abi.encode(c)) returns (bytes memory out) {
            delta = abi.decode(out, (BalanceDelta));
        } catch (bytes memory err) {
            address market = address(key.hooks) == hook && hook != address(0) ? IHookMarkets(hook).marketOf(msg.sender) : address(0);
            if (market != address(0) && isBreach(err)) {
                IBreachSink(market).recordBreach(err);
                emit BreachReported(msg.sender, market, err);
                return delta; // zero delta: nothing traded; the refusal is now on-chain evidence
            }
            assembly {
                revert(add(err, 32), mload(err))
            }
        }
    }

    /// @notice True when `err` is the hook's MandateBreach, wrapped by v4.
    function isBreach(bytes memory err) public view returns (bool) {
        if (err.length < 4 || bytes4(err) != WRAPPED) return false;
        try this.innerSelector(err) returns (bytes4 s) {
            return s == MANDATE_BREACH;
        } catch {
            return false;
        }
    }

    function innerSelector(bytes calldata err) external pure returns (bytes4) {
        (,, bytes memory reason,) = abi.decode(err[4:], (address, bytes4, bytes, bytes));
        return bytes4(reason);
    }

    function addLiquidity(PoolKey calldata key, ModifyLiquidityParams calldata params) external returns (BalanceDelta delta) {
        Call memory c;
        c.kind = Kind.Liquidity;
        c.user = msg.sender;
        c.key = key;
        c.liq = params;
        delta = abi.decode(poolManager.unlock(abi.encode(c)), (BalanceDelta));
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        require(msg.sender == address(poolManager), "only pool manager");
        Call memory c = abi.decode(data, (Call));
        BalanceDelta delta;
        if (c.kind == Kind.Swap) {
            delta = poolManager.swap(c.key, c.swap, abi.encode(c.user));
        } else {
            (delta,) = poolManager.modifyLiquidity(c.key, c.liq, "");
        }
        _settle(c.key.currency0, c.user, BalanceDeltaLibrary.amount0(delta));
        _settle(c.key.currency1, c.user, BalanceDeltaLibrary.amount1(delta));
        return abi.encode(delta);
    }

    function _settle(Currency currency, address user, int128 amount) internal {
        if (amount < 0) {
            poolManager.sync(currency);
            IERC20Min(Currency.unwrap(currency)).transferFrom(user, address(poolManager), uint256(uint128(-amount)));
            poolManager.settle();
        } else if (amount > 0) {
            poolManager.take(currency, user, uint256(uint128(amount)));
        }
    }
}
