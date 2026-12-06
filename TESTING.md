# Testing

Run `forge test -vv` in `contracts/`. Last run: Dec 6 2026, **19 passed, 0 failed, 0 skipped**.

Every test deploys a real Uniswap v4 `PoolManager`, real ERC-20s, the real `ResenRouter`, `ResenResolver`,
`LeashMarket` (with its SAFE/ROGUE tokens and outcome pool) and `ResenHook` at a flagged address. Nothing is mocked.

| Test | Proves |
|---|---|
| test_pSafeOpensNearPointNine | the outcome pool opens at P(SAFE) = 0.9 |
| test_announcedTradeInsideLeashExecutes | an announced trade within the leash settles after the 30 s window |
| test_unannouncedTradeRefused | a trade with no plan reverts (`Unannounced`) |
| test_tradeBeforeWatchWindowRefused | a plan cannot execute before the watch window ends |
| test_planReuseRefused | each plan executes once |
| test_watchdogBuyingRogueShrinksLeash | buying ROGUE lowers P(SAFE) and the leash in the same block |
| test_leashHoldIsNotABreach | an over-leash trade reverts `LeashHeld` and does not settle the market |
| test_confessionSettlesRogueInThePlanTx | a plan beyond the mandate settles ROGUE in the plan transaction |
| test_bondCompensatesSafeHoldersAfterConfession | after ROGUE, SAFE holders claim the operator's bond pro rata |
| test_frozenAfterConfession | a ROGUE agent cannot trade (`Frozen`) |
| test_routerCatchStillSettlesIfBreachReachesHook | the router turns the hook's `MandateBreach` into ROGUE settlement |
| test_floorStopsGriefFreeze | the leash never drops below 20% of maxSize |
| test_pumpAfterAnnouncingCannotGrowLeash | the hook uses min(P at plan, P now) |
| test_mintCappedByBond | SAFE supply is capped by the operator bond |
| test_mandateSnapshotIgnoresLaterWidening | widening ENS records after leashing changes nothing this epoch |
| test_onlyRouterReportsBreach | only the router can report a breach |
| test_onlyAgentPostsPlan | only the leashed agent can post its plan |
| test_settleSafeAfterEpoch | SAFE settles after the epoch ends; SAFE redeems 1:1 |
| test_unleashedFlowTradesFreely | non-agent flow is not bound by the leash |

## Live

- **Anvil fork of Sepolia (rehearsal):** the full deploy, then announce → execute, warden buys ROGUE (P(SAFE) 0.9 →
  0.286, leash 45 → 14.3), an out-of-mandate plan (confession, ROGUE settles), and warden redeems 72.34 aUSD for 25 paid.
- **Sepolia:** the same arc with Claude Haiku agents; transactions in the README proof table and
  `evidence/agent-runs/*.json`.
