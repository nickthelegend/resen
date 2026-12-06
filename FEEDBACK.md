# Developer feedback (Uniswap v4 + ENSv2), from building Resen

## Uniswap v4

**What worked well**
- `hookData` is the right primitive for agent identity: our router puts the real signer in `hookData` and the
  hook enforces per-agent rules without trusting `msg.sender` (which is always the router).
- `StateLibrary.getSlot0` inside `beforeSwap` made "refuse a price limit wider than X" a few lines.
- `BalanceDelta` in `afterSwap` gave us exact per-agent inventory for free, which is all we needed for an on-chain PnL mark.
- A hook on one pool can price another pool: Resen's hook on the aUSD/aETH pool gets P(SAFE) from the hookless
  SAFE/ROGUE outcome pool (the LeashMarket reads its slot0 via `extsload`) and sizes every agent trade by it. Composable pool state is the
  reason this design works at all; outcome markets become risk inputs for other pools in the same block.
- Hook reverts reach the caller as `WrappedError(hook, selector, reason, details)`, so our router can `try/catch`
  `poolManager.unlock`, recognise the hook's own `MandateBreach` and turn the refusal into a settlement in the same
  transaction. A documented, stable error envelope made that possible.

**Friction**
- `BaseHook` is not in the v4-periphery version that `forge install` pulled for us; we implemented `IHooks`
  directly. A note in the docs on where `BaseHook` lives now (and which version) would save time.
- Hook address mining: the docs point to `HookMiner`, but a plain CREATE2 loop over the canonical deployer
  (`0x4e59…956C`) was simpler for a Node deploy script. A tiny JS example in the docs would help.
- `WrappedError` nesting is not obvious in the docs from the client side. An example of decoding a hook's custom
  error with viem/ethers would help every hook builder show "refused by the hook" in a UI.
- With exact-in swaps, a hook that checks the price limit must reason about `sqrtPriceLimitX96` versus price
  bps. A helper in the docs for converting a bps slippage tolerance to a `sqrtPriceLimitX96` (and back) would
  prevent off-by-one-bps bugs.
- Reading another pool's price from inside a hook needs `StateLibrary` + the pool id; an example of "hook reads a
  second pool" in the docs would help builders compose pools.
- The hook owner pattern: with CREATE2 through the canonical deployer, `msg.sender` in the constructor is the
  factory, so `owner = msg.sender` silently locks you out. Worth a line in the hook-mining docs.
- No public Sepolia indexer for v4 `Swap` events by pool id; we used `getLogs` with a block window.

## ENSv2 (Sepolia)

- **The deployed `PermissionedResolverImpl` does not match the published `contracts-v2` source.** On Sepolia it
  exposes `initialize((address,uint256)[], bytes[])` and name-keyed setters like `setText(bytes,string,string)`, while
  `main` has `initialize(address,uint256,bytes[])` and `setText(bytes32,…)`. Deploying a resolver proxy through
  `VerifiableFactory.deployProxy` with the published ABI reverts inside `initialize`. We switched to a standard
  resolver of our own (`ResenResolver`, with per-key write delegation so the market may write only the agent's
  `status` record). Publishing the ABI (or source tag) that matches each docs deployment would fix this.
- `UserRegistryImpl` on Sepolia also differs: `initialize((address,uint256)[])` instead of `initialize(address,uint256)`.
  We found it by reading selectors from bytecode.
- The ETH Registrar flow (commit, wait 60 s, `register` paid in MockUSDC with `subregistry` and `resolver` set at
  registration) worked first time once we had the right address. Being able to set the subregistry at
  registration is great for agent fleets.
- The legacy v1 controllers are still deployed on Sepolia but not authorized on the BaseRegistrar, so v1 tooling
  silently fails. A clear revert message ("use the ENSv2 ETH Registrar") would save people an hour.
- The Universal Resolver at `0xeEeE…EeEe` resolved our subnames in the user registry with plain viem
  `getEnsText` / `getEnsAddress`. That part was seamless.
