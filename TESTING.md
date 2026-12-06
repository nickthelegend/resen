# Testing

Run: `npm test` (`forge test -vv` in `contracts/`). Last run: Dec 6 2026, **12 passed, 0 failed, 0 skipped**.

All tests deploy a real Uniswap v4 `PoolManager`, real ERC-20s, the real `AspisRouter`, `AspisResolver` and
`AspisHook` (placed at a flagged address with `deployCodeTo`). Nothing is mocked.

| Test | Proves |
|---|---|
| test_firstRegisteredAgentIsChampion_andEnsRecordWritten | first agent becomes champion; hook writes `champion` into ENS |
| test_registerRequiresOwnEnsName | an address can only join as a subname that resolves to it |
| test_championSwapsWithinMandate | an in-mandate swap settles and updates the agent's inventory |
| test_championOversizeRefused | champion above `maxSize` reverts with `MandateSizeExceeded` |
| test_challengerLimitedToShare | challenger capped at `maxSize × challengerShareBps`; smaller swap passes |
| test_wideSlippageRefused | price limit wider than `maxSlippageBps` reverts with `MandateSlippageExceeded` |
| test_marketFlowIsNotBound | non-agent flow trades freely (the mandate binds only the fleet) |
| test_untrustedRouterRefused | agent flow through any other router reverts (`UntrustedRouter`) |
| test_challengeFlipsControlWhenAhead_andUpdatesEns | higher marked PnL flips control; ENS `champion` updates; new champion trades full size |
| test_challengeRefusedWhenBehind | `challenge()` reverts when the challenger is not ahead |
| test_hookCanOnlyWriteChampionRecord | the hook's ENS delegation covers `champion` only |
| test_mandateIsLiveFromEns | tightening `maxSize` in ENS changes the very next swap's limit |

## Live (Sepolia)

The same flows ran on Sepolia with real Claude Haiku agents; see the proof table in the README and
`evidence/agent-runs/*.json` (full model messages, tool calls and tx hashes). Before Sepolia, the full deploy and
every flow was rehearsed on an anvil fork of Sepolia.
