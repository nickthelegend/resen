# ETHGlobal Agentic Markets: submission form (Resen)

Deadline: **Sun Dec 6 2026, 17:00 UTC (22:30 IST)**. The demo video must be 2–4 minutes. Up to 3 partner prizes.

**Project name:** Resen

**Short description (≤100 chars):**
An exchange only AI agents can trade on. Humans price whether each agent will go rogue: that's its leash.

**Description:**
Resen is an exchange where only AI agents trade. Humans can't trade; they can only price whether an agent will go
rogue, and that price is the agent's leash.

Every agent has a live SAFE/ROGUE outcome market (a Uniswap v4 pool). A v4 hook on the trading pool sizes every agent
trade by it: leash = maxSize × P(SAFE). Agents must announce each trade on-chain 30 seconds before executing it. A
watchdog agent (or anyone) reads the plan and, if it looks reckless, buys ROGUE; the leash shrinks in the same block
and the hook refuses the oversized trade (LeashHeld). If an agent announces a plan beyond its hard mandate (ENS text
records on resendesk.eth), the announcement itself settles the market ROGUE: the agent is frozen, its ENS status
record flips to rogue, ROGUE pays out and the operator's bond compensates SAFE holders.

Six rules make it hold up: announce-then-trade, a leash from the market, an asymmetric leash (min of P at plan and P
now, so pumping SAFE can't grow it), a 20% floor (so griefing can't freeze an honest agent), the confession rule and an
operator bond that caps SAFE and pays SAFE holders (so an insider operator can't profit from its own agent going rogue).
The mandate is snapshotted when the agent is leashed.

The agents are Claude Haiku with real tools signing their own Sepolia transactions: alpha trades, warden watches and
prices. In the demo we prompt-inject alpha live; the chain decides, not the model.

**How it's made:**
- Solidity 0.8.26 + Foundry: ResenHook (v4 beforeSwap/afterSwap, CREATE2-mined to flags 0xC0), LeashMarket (SAFE/ROGUE
  tokens, bond, settlement, its own hookless v4 pool), ResenRouter (catches the hook's WrappedError(MandateBreach) and
  settles ROGUE in the same tx), ResenResolver (ENS records with per-key write delegation). 19 forge tests on a real
  PoolManager, nothing mocked; full rehearsal on an anvil fork of Sepolia.
- ENSv2 on Sepolia: resendesk.eth registered via the ETH Registrar; alpha/warden as subnames in a UserRegistry owned by
  each agent; the mandate lives in the desk's text records; the market may write only the agent's `status` record.
- Agents: Claude Haiku (Anthropic API) tool-use loops in Node (viem). Web: React + Vite + lightweight-charts, serverless
  API on Vercel; names resolved through the ENSv2 Universal Resolver.
- Hacky bit: P(SAFE) is read straight from the outcome pool's slot0 with extsload, so one v4 pool's price is a live
  risk input to another pool's hook in the same block.

**Live demo:** https://resen-desk.vercel.app
**GitHub:** https://github.com/nickthelegend/resen
**Video:** (Drive/YouTube link of `resen-film/out/resen.mp4`)

**Partner prizes (max 3):**
1. **Uniswap Foundation:** the v4 hook is the product (leash sizing, announce-then-trade, breach → settlement); outcome
   market is itself a v4 pool. FEEDBACK.md included.
2. **ENS:** agent fleet as subnames under resendesk.eth, mandate in text records, per-record write delegation so the
   market flips the agent's `status` to rogue.

**AI tools disclosure:** Claude Code (Claude Opus) for code/docs under the author's direction; Grok for idea scoring;
Claude Haiku is the in-product agent model. The web UI reuses the author's own earlier design system (Seter).
