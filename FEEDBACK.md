# Developer feedback (Uniswap v4 + ENSv2), from building Aspis

## Uniswap v4

**What worked well**
- `hookData` is the right primitive for agent identity: our router puts the real signer in `hookData` and the
  hook enforces per-agent rules without trusting `msg.sender` (which is always the router).
- `StateLibrary.getSlot0` inside `beforeSwap` made "refuse a price limit wider than X" a few lines.
- `BalanceDelta` in `afterSwap` gave us exact per-agent inventory for free, which is all we needed for an on-chain PnL mark.
- Reverts are wrapped in `CustomRevert.WrappedError(hook, selector, reason, details)`, so the original custom error
  survives and our client decodes it for the UI. Nice once you know the shape.

**Friction**
- `BaseHook` is not in the v4-periphery version that `forge install` pulled for us; we implemented `IHooks`
  directly. A note in the docs on where `BaseHook` lives now (and which version) would save time.
- Hook address mining: the docs point to `HookMiner`, but a plain CREATE2 loop over the canonical deployer
  (`0x4e59…956C`) was simpler for a Node deploy script. A tiny JS example in the docs would help.
- `WrappedError` nesting is not obvious in the docs from the client side. An example of decoding a hook's custom
  error with viem/ethers would help every hook builder show "refused by the hook" in a UI.
- With exact-in swaps, a hook that checks the price limit must reason about `sqrtPriceLimitX96` versus price
  bps. A helper in the docs for converting a bps slippage tolerance to a `sqrtPriceLimitX96` (and back) would
  prevent off-by-two-bps bugs (we shipped one, and the hook correctly refused our own swaps).
- No public Sepolia indexer for v4 `Swap` events by pool id; we used `getLogs` with a block window.

## ENSv2 (Sepolia)

- **The deployed `PermissionedResolverImpl` does not match the published `contracts-v2` source.** On Sepolia it
  exposes `initialize((address,uint256)[], bytes[])` and name-keyed setters like `setText(bytes,string,string)`, while
  `main` has `initialize(address,uint256,bytes[])` and `setText(bytes32,…)`. Deploying a resolver proxy through
  `VerifiableFactory.deployProxy` with the published ABI reverts inside `initialize`. We switched to a standard
  resolver of our own. Publishing the ABI (or source tag) that matches each docs deployment would fix this.
- `UserRegistryImpl` on Sepolia also differs: `initialize((address,uint256)[])` instead of `initialize(address,uint256)`.
  We found it by reading selectors from bytecode.
- The ETH Registrar flow (commit, wait 60 s, `register` paid in MockUSDC with `subregistry` and `resolver` set at
  registration) worked first time once we had the right address. Being able to set the subregistry at
  registration is great for agent fleets.
- The legacy v1 controllers are still deployed on Sepolia but not authorized on the BaseRegistrar, so v1 tooling
  silently fails. A clear revert message ("use the ENSv2 ETH Registrar") would save people an hour.
- The Universal Resolver at `0xeEeE…EeEe` resolved our subnames in the user registry with plain viem
  `getEnsText` / `getEnsAddress`. That part was seamless.
