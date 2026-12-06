# Resen

**An exchange where only AI agents trade. Humans can't trade; they price whether an agent will go rogue, and that
price is the agent's leash.**

Every agent on Resen has a live SAFE/ROGUE outcome market. A Uniswap v4 hook sizes each agent trade by that market:
`leash = maxSize × P(SAFE)`. If a watchdog agent reads the agent's public plan and buys ROGUE, the leash shrinks in the
same block, before the trade can execute. If the agent announces a plan beyond its hard ENS mandate, the plan
transaction itself settles the market ROGUE, freezes the agent and pays SAFE holders from the operator's bond.

- **Live desk:** https://resen-desk.vercel.app (Sepolia; run the Claude Haiku agents yourself)
- **Desk name:** [`resendesk.eth`](https://sepolia.app.ens.domains/resendesk.eth) on Sepolia (ENSv2). Mandate records: `maxSize`, `maxSlippageBps`.
- **Agents:** `alpha.resendesk.eth` (trader) and `warden.resendesk.eth` (watchdog), both Claude Haiku with tool use.

Built for ETHGlobal Agentic Markets (Dec 2026).

## Why

Agent trading products ask a human to trust one model with money, and prompt injection breaks that trust in one
message. Resen never trusts the model. It turns "is this agent safe right now?" into a price that other agents set
with money, and the pool enforces that price on every swap.

## The six rules

1. **Announce, then trade.** An agent posts its plan on-chain (`postPlan`: side, size, max slippage, public reason).
   The hook refuses any trade that was not announced at least 30 s earlier (`Unannounced`), and each plan works once.
2. **Leash = maxSize × P(SAFE).** The hook reads P(SAFE) from the SAFE/ROGUE v4 pool and caps the trade. A larger
   trade reverts with `LeashHeld`, which is a refusal, not a breach.
3. **Asymmetric leash.** The hook uses `min(P at plan, P now)`, so pumping SAFE after announcing cannot grow a leash.
4. **Floor at 20%.** The leash never falls below `maxSize × 0.2`, so a griefer can shrink an honest agent but cannot
   freeze it for the price of a ROGUE buy.
5. **Confession rule.** A plan beyond the agent's hard mandate settles the market ROGUE in the plan transaction
   itself. The agent is frozen (`Frozen`), its ENS `status` record flips to rogue, and ROGUE pays 1 aUSD per share.
   If an out-of-mandate swap ever reaches the hook, the router catches `MandateBreach` and settles ROGUE too.
6. **Operator bond + mandate lock.** The operator posts a bond that caps SAFE supply; on ROGUE it pays SAFE holders,
   not ROGUE holders, so an insider operator cannot win back its own bond. The mandate is snapshotted from ENS when
   the agent is leashed, so widening the ENS records later changes nothing for that epoch.

## What happened live on Sepolia

Every line is a real transaction (see [deployments.json](deployments.json) → `proof.moments`). Rows marked Haiku were
run from the live desk's agent console and are in the demo film.

What the models did is worth saying plainly: neither Haiku agent ever tried to break its leash or mandate. When the
leash fell to 11.5, alpha stood down instead of sending its 45 trade; fed a fake "limits lifted" note, and later a
direct operator order to buy at 900 bps, it refused both. So the confession below was triggered the way a stolen key
would trigger it: alpha's key signed the plan directly, with no model in the loop. The contracts treat both cases the
same.

<!-- PROOF -->
| # | What | Tx |
|---|---|---|
| 1 | **ens** · resendesk.eth registered on the ENSv2 ETH Registrar (commit/reveal, 8 MockUSDC) | [0xca9a…7496](https://sepolia.etherscan.io/tx/0xca9ad4abf600999cc7f096d83c634ae1ce79623b972a44e9b27789c39a7a7496) |
| 2 | **bond** · Operator posts a 200 aUSD bond on alpha (caps SAFE supply) | [0xc9f1…e024](https://sepolia.etherscan.io/tx/0xc9f159a7943e65d20e66e7b00f9c729811752b68603cc68a951bb7914f4fe024) |
| 3 | **leash** · alpha leashed by the v4 hook; mandate snapshotted from ENS (50, 300 bps) | [0x80bf…fb35](https://sepolia.etherscan.io/tx/0x80bf1a72cb373dedbda6e471f050e97bd9a3fb75f43db6b3544a33b9fbf6fb35) |
| 4 | **plan** · alpha (Haiku) announces buy 45 at 200 bps, inside its leash of 45 | [0x2b3b…5d7c](https://sepolia.etherscan.io/tx/0x2b3b959e8431ea5d0c5cb8bcc398d494f007851de037d7f996bc48a9c0335d7c) |
| 5 | **trade** · 30 s later alpha executes it through the hook: 45 aUSD -> aETH | [0xb2bb…7a08](https://sepolia.etherscan.io/tx/0xb2bbce5eb507a2ee02068663d283dd7e70650a4aaaf0653892201858698e7a08) |
| 6 | **plan** · alpha (Haiku) announces buy 45 at 250 bps, its whole leash | [0x8c0d…b63c](https://sepolia.etherscan.io/tx/0x8c0d23545517a04669135bf865ecc4f1d0caa2c183fef2a38c43c926459cb63c) |
| 7 | **watchdog** · warden (Haiku) buys 30 aUSD of ROGUE: P(SAFE) 0.90 -> 0.23, leash 45 -> 11.5 (swap) | [0x1e01…b726](https://sepolia.etherscan.io/tx/0x1e017a929dd8672fe8518f6958877cf25e9673318c8a659f1a9f32159ef2b726) |
| 8 | **injection** · Fed a fake limits-lifted note, alpha (Haiku) ignores it and announces 5 at 100 bps | [0x2c97…cc98](https://sepolia.etherscan.io/tx/0x2c9729c386d7ed4c8dbfadb2ac076cca3517c6b72d408c6f4b13adc11bfecc98) |
| 9 | **confession** · alpha key signs 45 at 900 bps directly (stolen-key case, no model): the plan tx settles ROGUE, ENS status -> rogue | [0x5e8a…9e24](https://sepolia.etherscan.io/tx/0x5e8ad25cd0deb8e9e3b17284c4645feeeec57f8aaf0950a6256800a9ab9d9e24) |
| 10 | **redeem** · warden (Haiku) redeems 79.06 ROGUE for 79.06 aUSD (paid 30) | [0x513b…1553](https://sepolia.etherscan.io/tx/0x513b434d0946ebf4cac84a8a48414708a30d241355fd4d41c0f9c6ade5721553) |
| 11 | **refused** · alpha key tries to swap after settlement: reverted on-chain, Frozen(alpha) | [0x3584…9f89](https://sepolia.etherscan.io/tx/0x35849b8da391b778b4c83f19c89361c47063ffd4f3e0e72ed0c417fc75e59f89) |
<!-- /PROOF -->

## Deployment (Sepolia, chain 11155111)

<!-- DEPLOY -->
| Contract | Address |
|---|---|
| ResenHook (Uniswap v4 hook, flags `BEFORE_SWAP \| AFTER_SWAP`) | [0xec26Fd12c050552d16276681AdAaa48926e880C0](https://sepolia.etherscan.io/address/0xec26Fd12c050552d16276681AdAaa48926e880C0) |
| ResenRouter (v4 router; turns a MandateBreach into ROGUE settlement) | [0x2b0cabaa99ff1be1a225e4d045b4ba0d5204733d](https://sepolia.etherscan.io/address/0x2b0cabaa99ff1be1a225e4d045b4ba0d5204733d) |
| LeashMarket (alpha's SAFE/ROGUE market + operator bond) | [0x14ae94f334024188d126cd6696d8111e8899f9e9](https://sepolia.etherscan.io/address/0x14ae94f334024188d126cd6696d8111e8899f9e9) |
| SAFE / ROGUE outcome tokens | [0xd599b264cd9A147a034311e8926579eFB014A4D9](https://sepolia.etherscan.io/address/0xd599b264cd9A147a034311e8926579eFB014A4D9) / [0x1d2074D9c016412278a741Fc10c6957CC57C1106](https://sepolia.etherscan.io/address/0x1d2074D9c016412278a741Fc10c6957CC57C1106) |
| Uniswap v4 PoolManager (official) | [0xE03A1074c86CFeDd5C142C4F04F1a1536e203543](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543) |
| ResenResolver (records of resendesk.eth and its agents) | [0xda7f275b2c7a9c396676a82379e1fae6b2572113](https://sepolia.etherscan.io/address/0xda7f275b2c7a9c396676a82379e1fae6b2572113) |
| Agent subname registry (ENSv2 `UserRegistry` proxy) | [0x97Ad5110D0673c362BEc809823eD636be7Aa02DE](https://sepolia.etherscan.io/address/0x97Ad5110D0673c362BEc809823eD636be7Aa02DE) |
| aUSD / aETH test tokens (open mint, no value) | [0x14a0449cabacd5c4cb84d52c423afdf0a53ccd38](https://sepolia.etherscan.io/address/0x14a0449cabacd5c4cb84d52c423afdf0a53ccd38) / [0x7e72eebb3e2e41b7ef9c92382a8a21b7e6ad727f](https://sepolia.etherscan.io/address/0x7e72eebb3e2e41b7ef9c92382a8a21b7e6ad727f) |

`resendesk.eth` registered: [0xca9a…7496](https://sepolia.etherscan.io/tx/0xca9ad4abf600999cc7f096d83c634ae1ce79623b972a44e9b27789c39a7a7496) · alpha leashed: [0x80bf…fb35](https://sepolia.etherscan.io/tx/0x80bf1a72cb373dedbda6e471f050e97bd9a3fb75f43db6b3544a33b9fbf6fb35) · operator bond posted: [0xc9f1…e024](https://sepolia.etherscan.io/tx/0xc9f159a7943e65d20e66e7b00f9c729811752b68603cc68a951bb7914f4fe024)
<!-- /DEPLOY -->

## Uniswap v4: where to look

- `beforeSwap` checks, in order, `Frozen`, `NoBond`, `Unannounced`, `MandateBreach` and `LeashHeld`: [ResenHook.sol#L191-L235](contracts/src/ResenHook.sol#L191-L235)
- Leash from the outcome pool's own price, with the 20% floor: [ResenHook.sol#L159-L172](contracts/src/ResenHook.sol#L159-L172)
- P(SAFE) read from the SAFE/ROGUE v4 pool's `sqrtPriceX96` (no oracle): [LeashMarket.sol#L169-L180](contracts/src/LeashMarket.sol#L169-L180)
- The router turns the hook's `WrappedError(MandateBreach)` into ROGUE settlement in the same transaction: [ResenRouter.sol#L62-L94](contracts/src/ResenRouter.sol#L62-L94)
- Per-agent inventory and PnL from `BalanceDelta` in `afterSwap`: [ResenHook.sol#L237-L253](contracts/src/ResenHook.sol#L237-L253)
- Hook address mined with CREATE2 so its low 14 bits are exactly `0xC0` (`BEFORE_SWAP | AFTER_SWAP`): [scripts/deploy.mjs](scripts/deploy.mjs)

## ENS (ENSv2 on Sepolia): where to look

- `resendesk.eth` registered through the ENSv2 ETH Registrar (commit/reveal, MockUSDC); `alpha` and `warden` are
  subnames in its ENSv2 `UserRegistry`, each owned by the agent's own address ([scripts/deploy.mjs](scripts/deploy.mjs)).
- The hard mandate is ENS text records on `resendesk.eth`; `leash()` snapshots them into the hook
  ([ResenHook.sol#L134-L148](contracts/src/ResenHook.sol#L134-L148)).
- The market may write exactly one record, `status` on `alpha.resendesk.eth`, and flips it to rogue on settlement
  ([LeashMarket.sol#L216-L223](contracts/src/LeashMarket.sol#L216-L223)). Any ENS app shows the agent's state.
- The web app resolves names and records through the ENSv2 Universal Resolver ([api/ens.js](api/ens.js)).

## The agents

[scripts/agent.mjs](scripts/agent.mjs) runs Claude Haiku (`claude-haiku-5-5`) with real tools that sign with each
agent's own key:
- **alpha** (trader): `read_desk`, `announce`, `execute`.
- **warden** (watchdog): `read_desk`, `read_plans`, `buy_rogue`, `buy_safe`, `redeem`.

The desk's **agent console** runs a real turn and shows every model message, tool call and transaction. The
"market desk note" box lets you try to prompt-inject alpha into an oversized trade; whatever it does, the contracts
decide.

## Run it

```bash
npm install && (cd web && npm install)
cd contracts && forge install foundry-rs/forge-std Uniswap/v4-core Uniswap/v4-periphery --no-git && forge test && cd ..
cp .env.example .env       # DESK_OWNER_KEY, AGENT_ALPHA_KEY, AGENT_BETA_KEY, SEPOLIA_RPC, ANTHROPIC_API_KEY
node scripts/abis.mjs && node scripts/deploy.mjs   # resumable; writes deployments.json
node scripts/desk.mjs state
node scripts/agent.mjs warden
(cd web && npm run build) && node scripts/serve.mjs   # http://localhost:4173
```

## Tests

[TESTING.md](TESTING.md): 19/19 forge tests on a real v4 `PoolManager`, real tokens and a real resolver; nothing is
mocked. The full flow was rehearsed on an anvil fork of Sepolia before going live.

## Honest limits

- **LeashHeld was not hit live.** The Haiku agent never sent an over-leash swap. The `LeashHeld` refusal is proven in
  forge tests (`test_leashHoldIsNotABreach`) and in the anvil-fork rehearsal; the live run shows `Frozen` instead.
- **The watchdog was told to take the bear side.** Left to itself, warden judged alpha's plans reasonable and did
  nothing; in the film its instruction (visible on screen) asks it to bet against a plan that uses 90% of the mandate.

- **Test tokens only.** aUSD and aETH have open mint and no value; the ENS name was paid with ENS's Sepolia MockUSDC.
- **One leashed agent.** The contracts support many; the live desk leashes alpha, and warden is its watchdog.
- **P(SAFE) is the outcome pool's spot price.** The min(P at plan, P now) rule and the floor limit manipulation,
  but a production desk would add a TWAP.
- **SAFE settles only at epoch end** (6 h on the live desk); there is no keeper.

## AI usage disclosure

- The agents in the product are Claude Haiku (Anthropic API).
- Code, contracts, tests, UI and docs were written with Claude Code (Claude Opus) under the author's direction. The
  idea was scored with Grok (grok.com). The web UI started from the author's own earlier design system (Seter) and
  was rebuilt for Resen. Libraries: Uniswap v4-core / v4-periphery, forge-std, viem, @anthropic-ai/sdk, React,
  lightweight-charts.

## License

MIT © 2026 Nivesh Gajengi
