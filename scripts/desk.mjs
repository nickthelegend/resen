// Resen desk library + CLI: read the desk, the agent's leash market and the public plan feed; announce, execute,
// buy SAFE/ROGUE, redeem. Every write is a real transaction; a refused swap is sent with a fixed gas limit so the
// refusal lands on-chain where anyone can inspect it.
// MIT · Copyright (c) 2026 Nivesh Gajengi
import "dotenv/config";
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, decodeErrorResult, keccak256, encodeAbiParameters, formatUnits, parseUnits, parseAbiItem } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import DEPLOYED from "../deployments.json" with { type: "json" };
import ABIS from "../lib/abis.json" with { type: "json" };

export const RPC = process.env.RPC || process.env.SEPOLIA_RPC;
export const D = process.env.OUT_FILE ? JSON.parse(fs.readFileSync(new URL(process.env.OUT_FILE, import.meta.url))) : DEPLOYED;
const { ResenHook: HOOK, ResenRouter: ROUTER, ResenResolver: RESOLVER, LeashMarket: MARKET, OutcomeToken: ERC20 } = ABIS;
export const POOL_MANAGER = "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543";
const PM = [{ type: "function", name: "extsload", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bytes32" }] }];
export const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const KEYS = { alpha: process.env.AGENT_ALPHA_KEY, warden: process.env.AGENT_BETA_KEY };
export const account = (who) => privateKeyToAccount(KEYS[who]);
const wallet = (who) => createWalletClient({ chain: sepolia, transport: http(RPC), account: account(who) });
export const EXPLORER = RPC?.includes("127.0.0.1") ? null : "https://sepolia.etherscan.io/tx/";
const Q96 = 2n ** 96n;
const E18 = 10n ** 18n;
const MIN_SQRT = 4295128740n;
const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const f = (v, d = 18) => Number(formatUnits(v, d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const usdIs0 = () => D.usd.toLowerCase() === D.currency0.toLowerCase();

const idOf = (k) => keccak256(encodeAbiParameters([{ type: "address" }, { type: "address" }, { type: "uint24" }, { type: "int24" }, { type: "address" }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
async function sqrtOf(k) {
  const slot = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "uint256" }], [idOf(k), 6n]));
  const word = await pub.readContract({ address: POOL_MANAGER, abi: PM, functionName: "extsload", args: [slot] });
  return BigInt(word) & ((1n << 160n) - 1n);
}
/** aETH price in aUSD from the trading pool's sqrtPriceX96. */
export function priceOf(sqrtP) {
  const p = Number((sqrtP * sqrtP * E18) / (Q96 * Q96)) / 1e18; // token1 per token0
  return usdIs0() ? 1 / p : p;
}
/** P(SAFE) from the SAFE/ROGUE pool, the same formula as LeashMarket.pSafe(). */
export function pSafeOf(sqrtP) {
  const x = (sqrtP * sqrtP) / Q96;
  return Number(((D.safeIsZero ? x : Q96) * E18) / (x + Q96)) / 1e18;
}

const SWAP_EVENT = parseAbiItem("event Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)");
const PLAN_EVENT = MARKET.find((x) => x.type === "event" && x.name === "Plan");
const LEASHED_EVENT = HOOK.find((x) => x.type === "event" && x.name === "LeashedSwap");
async function logs(params) {
  const latest = await pub.getBlockNumber();
  const from = BigInt(D.fromBlock || Number(latest) - 2000);
  return pub.getLogs({ ...params, fromBlock: from > latest - 45000n ? from : latest - 45000n, toBlock: latest });
}

/** Every epoch's leash market, oldest first: archived epochs from deployments.json `epochs`, then the live one. */
export function epochMarkets() {
  const cur = { n: D.epoch || 1, market: D.market, fromBlock: D.epochFromBlock || D.fromBlock };
  const past = (D.epochs || []).filter((e) => e.market.toLowerCase() !== D.market.toLowerCase()).map((e) => ({ n: e.n, market: e.market, fromBlock: e.fromBlock }));
  return [...past, cur];
}
const epochOfMarket = (addr) => epochMarkets().find((e) => e.market.toLowerCase() === addr.toLowerCase())?.n ?? null;
const epochOfBlock = (block) => [...epochMarkets()].reverse().find((e) => block >= (e.fromBlock || 0))?.n ?? epochMarkets()[0].n;

/** The public plan feed across every epoch's market (plan ids restart each epoch; `epoch` tells them apart). */
export async function plans() {
  const ls = await logs({ address: epochMarkets().map((e) => e.market), event: PLAN_EVENT });
  ls.sort((a, b) => Number(a.blockNumber - b.blockNumber) || a.logIndex - b.logIndex);
  const buyIs0 = usdIs0();
  return ls.map((l) => ({
    id: Number(l.args.id), agent: D.agents.alpha.name, side: l.args.zeroForOne === buyIs0 ? "buy" : "sell", amount: f(l.args.amount),
    maxSlippageBps: Number(l.args.maxSlippageBps), reason: l.args.reason, at: Number(l.args.at), readyAt: Number(l.args.at) + 30,
    pSafeAtPlan: f(l.args.pSafeAtPlan), confession: l.args.confession, tx: l.transactionHash, block: Number(l.blockNumber),
    epoch: epochOfMarket(l.address), market: l.address,
  }));
}

export async function deskState() {
  const a = D.agents.alpha.address;
  const [mandate, sqrtP, leashSqrt, leash, outcome, epochEnd, bond, safeSup, status, info, pnl, pricesL, pSafeL, planList, tradeL] = await Promise.all([
    pub.readContract({ address: D.hook, abi: HOOK, functionName: "mandateOf", args: [a] }),
    sqrtOf(D.poolKey), sqrtOf(D.leashKey),
    pub.readContract({ address: D.hook, abi: HOOK, functionName: "leashOf", args: [a] }),
    pub.readContract({ address: D.market, abi: MARKET, functionName: "outcome" }),
    pub.readContract({ address: D.market, abi: MARKET, functionName: "epochEnd" }),
    pub.readContract({ address: D.market, abi: MARKET, functionName: "bond" }),
    pub.readContract({ address: D.safe, abi: ERC20, functionName: "totalSupply" }),
    pub.readContract({ address: D.ens.resolver, abi: RESOLVER, functionName: "text", args: [D.agents.alpha.node, "status"] }),
    pub.readContract({ address: D.hook, abi: HOOK, functionName: "agents", args: [a] }),
    pub.readContract({ address: D.hook, abi: HOOK, functionName: "pnlOf", args: [a] }),
    logs({ address: POOL_MANAGER, event: SWAP_EVENT, args: { id: idOf(D.poolKey) } }).catch(() => []),
    logs({ address: POOL_MANAGER, event: SWAP_EVENT, args: { id: idOf(D.leashKey) } }).catch(() => []),
    plans().catch(() => []),
    logs({ address: D.hook, event: LEASHED_EVENT }).catch(() => []),
  ]);
  const w = D.agents.warden.address;
  const [wSafe, wRogue, wUsd] = await Promise.all([
    pub.readContract({ address: D.safe, abi: ERC20, functionName: "balanceOf", args: [w] }),
    pub.readContract({ address: D.rogue, abi: ERC20, functionName: "balanceOf", args: [w] }),
    pub.readContract({ address: D.usd, abi: ERC20, functionName: "balanceOf", args: [w] }),
  ]);
  const OUT = ["open", "safe", "rogue"];
  const buyIs0 = usdIs0();
  return {
    desk: { name: D.desk.name, maxSize: f(mandate[0]), maxSlippageBps: Number(mandate[1]), unit: "aUSD in / aETH in" },
    price: priceOf(sqrtP), priceUnit: "aUSD per aETH",
    recentPrices: pricesL.slice(-40).map((l) => ({ block: Number(l.blockNumber), price: priceOf(l.args.sqrtPriceX96), tx: l.transactionHash })),
    market: {
      address: D.market, pSafe: OUT[outcome] === "open" ? pSafeOf(leashSqrt) : OUT[outcome] === "safe" ? 1 : 0, leash: f(leash[0]), floor: 0.2 * f(mandate[0]),
      outcome: OUT[outcome], epochEnd: Number(epochEnd), bond: f(bond), safeSupply: f(safeSup), safe: D.safe, rogue: D.rogue,
      pSafeHistory: [{ block: D.epochFromBlock || D.fromBlock, p: 0.9, tx: D.leashPoolInitTx }, ...pSafeL.map((l) => ({ block: Number(l.blockNumber), p: pSafeOf(l.args.sqrtPriceX96), tx: l.transactionHash }))],
    },
    agents: {
      alpha: { name: D.agents.alpha.name, address: a, role: "trader", pnl: f(pnl), swaps: Number(info[8]), status },
      warden: { name: D.agents.warden.name, address: w, role: "watchdog", safeBal: f(wSafe), rogueBal: f(wRogue), usdBal: f(wUsd) },
    },
    plans: planList.slice(-20).reverse(),
    trades: tradeL.map((l) => ({ tx: l.transactionHash, block: Number(l.blockNumber), planId: Number(l.args.planId), side: (l.args.amount0 < 0n) === buyIs0 ? "buy" : "sell", amount: f(l.args.size), leash: f(l.args.leash), pSafe: f(l.args.pSafe), epoch: epochOfBlock(Number(l.blockNumber)) })).reverse(),
    deployment: { hook: D.hook, router: D.router, market: D.market, resolver: D.ens.resolver, subregistry: D.ens.subregistry, poolManager: POOL_MANAGER, safe: D.safe, rogue: D.rogue, aUSD: D.usd, aETH: D.tokenB, ensRegisterTx: D.ens.registerTx, bondTx: D.bondTx, leashTx: D.leashTx },
    proof: D.proof || { moments: [] },
    epoch: D.epoch || 1,
    epochs: [
      ...(D.epochs || []).filter((e) => e.market.toLowerCase() !== D.market.toLowerCase()).map((e) => ({ n: e.n, market: e.market, outcome: e.outcome, pSafeFinal: e.pSafeFinal, settleTx: e.settleTx })),
      { n: D.epoch || 1, market: D.market, outcome: OUT[outcome], pSafeFinal: OUT[outcome] === "open" ? null : OUT[outcome] === "safe" ? 1 : 0, settleTx: D.settleTx || null },
    ],
  };
}

function decodeRevert(e) {
  const data = findData(e);
  for (const abi of [HOOK, ROUTER, MARKET]) {
    try { const d = decodeErrorResult({ abi, data }); return `${d.errorName}(${(d.args || []).map(String).join(", ")})`; } catch {}
  }
  try {
    const d = decodeErrorResult({ abi: [{ type: "error", name: "WrappedError", inputs: [{ type: "address" }, { type: "bytes4" }, { type: "bytes" }, { type: "bytes" }] }], data });
    const inner = decodeErrorResult({ abi: HOOK, data: d.args[2] });
    return `${inner.errorName}(${(inner.args || []).map(String).join(", ")})`;
  } catch {}
  return e.shortMessage || String(e.message).slice(0, 200);
}
function findData(e) {
  let c = e;
  while (c) { if (typeof c.data === "string" && c.data.startsWith("0x")) return c.data; if (c.data?.data) return c.data.data; c = c.cause; }
  const m = String(e.message).match(/0x[0-9a-fA-F]{8,}/);
  return m ? m[0] : "0x";
}
async function send(who, address, abi, functionName, args, { allowRevert = false } = {}) {
  const w = wallet(who);
  let simError = null;
  // the public RPC is load-balanced: a node may not have seen our previous tx yet, so retry a failed simulation
  for (let i = 0; i < 4; i++) {
    try { await pub.simulateContract({ account: w.account, address, abi, functionName, args }); simError = null; break; } catch (e) { simError = decodeRevert(e); }
    if (allowRevert) break;
    await sleep(3000);
  }
  if (simError && !allowRevert) return { status: "not-sent", refusedBy: simError };
  const hash = await w.writeContract({ address, abi, functionName, args, gas: simError ? 600000n : undefined });
  const r = await pub.waitForTransactionReceipt({ hash });
  return { status: r.status, tx: hash, url: EXPLORER ? EXPLORER + hash : null, refusedBy: r.status === "success" ? null : simError, receipt: r };
}
const outcomeNow = async () => ["open", "safe", "rogue"][await pub.readContract({ address: D.market, abi: MARKET, functionName: "outcome" })];

/** alpha announces its next trade. side buy = spend `amount` aUSD on aETH; sell = sell `amount` aETH. */
export async function announce(side, amount, maxSlippageBps, reason) {
  const zeroForOne = (side === "buy") === usdIs0();
  const r = await send("alpha", D.market, MARKET, "postPlan", [zeroForOne, parseUnits(String(amount), 18), BigInt(maxSlippageBps), String(reason).slice(0, 400)]);
  delete r.receipt;
  let latest;
  for (let i = 0; i < 8; i++) { latest = (await plans()).find((p) => p.tx === r.tx); if (latest || !r.tx) break; await sleep(2500); }
  return { ...r, id: latest?.id, confession: latest?.confession ?? false, outcome: await outcomeNow(), readyAt: latest?.readyAt, note: latest?.confession ? "This plan is beyond the hard ENS mandate: the announcement itself settled the market ROGUE." : "Announced. It can execute after the 30 s watch window." };
}

/** alpha executes its latest announced plan (waits out the watch window). */
export async function execute() {
  const p = (await plans()).filter((x) => x.epoch === (D.epoch || 1)).at(-1);
  if (!p) return { status: "not-sent", refusedBy: "No plan announced yet this epoch" };
  // wait out the watch window on chain time (the next block's timestamp must be >= readyAt)
  for (let i = 0; i < 30; i++) {
    const block = await pub.getBlock();
    if (Number(block.timestamp) >= p.readyAt) break;
    await sleep(Math.max(2, Math.min(p.readyAt - Number(block.timestamp), 12)) * 1000);
  }
  const zeroForOne = (p.side === "buy") === usdIs0();
  const sqrtP = await sqrtOf(D.poolKey);
  const d = (sqrtP * BigInt(p.maxSlippageBps)) / 20000n;
  const limit = zeroForOne ? sqrtP - d : sqrtP + d;
  const before = await outcomeNow();
  const r = await send("alpha", D.router, ROUTER, "swap", [D.poolKey, zeroForOne, parseUnits(String(p.amount), 18), limit], { allowRevert: true });
  delete r.receipt;
  return { ...r, planId: p.id, side: p.side, amount: p.amount, maxSlippageBps: p.maxSlippageBps, outcome: await outcomeNow(), outcomeBefore: before };
}

async function leashNow() {
  const [l] = await pub.readContract({ address: D.hook, abi: HOOK, functionName: "leashOf", args: [D.agents.alpha.address] });
  return { leash: f(l), pSafe: pSafeOf(await sqrtOf(D.leashKey)) };
}
/** warden mints `amount` SAFE+ROGUE sets and sells one side: buy ROGUE = sell SAFE, buy SAFE = sell ROGUE. */
export async function buyOutcome(which, amount) {
  if ((await outcomeNow()) !== "open") return { status: "not-sent", refusedBy: "Market already settled" };
  const b = await leashNow();
  const amt = parseUnits(String(amount), 18);
  const m = await send("warden", D.market, MARKET, "mint", [amt]);
  if (m.status !== "success") return { status: m.status, refusedBy: m.refusedBy, txs: m.tx ? [m.tx] : [] };
  const sellSafe = which === "rogue";
  const zeroForOne = sellSafe === D.safeIsZero;
  const s = await send("warden", D.router, ROUTER, "swap", [D.leashKey, zeroForOne, amt, zeroForOne ? MIN_SQRT : MAX_SQRT]);
  const a = await leashNow();
  return { status: s.status, refusedBy: s.refusedBy, bought: which.toUpperCase(), paid: Number(amount), txs: [m.tx, s.tx].filter(Boolean), pSafeBefore: b.pSafe, pSafeAfter: a.pSafe, leashBefore: b.leash, leashAfter: a.leash };
}

export async function redeem() {
  const o = await outcomeNow();
  if (o === "open") return { status: "not-sent", refusedBy: "Market is still open" };
  const tok = o === "rogue" ? D.rogue : D.safe;
  const bal = await pub.readContract({ address: tok, abi: ERC20, functionName: "balanceOf", args: [D.agents.warden.address] });
  if (bal === 0n) return { status: "not-sent", refusedBy: `No winning ${o.toUpperCase()} shares to redeem` };
  const r = await send("warden", D.market, MARKET, "redeem", [bal]);
  delete r.receipt;
  return { ...r, redeemed: f(bal), unit: "aUSD", outcome: o };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...a] = process.argv.slice(2);
  const run = { state: () => deskState(), plans: () => plans(), announce: () => announce(a[0], a[1], a[2], a[3] || "cli"), execute: () => execute(), buy: () => buyOutcome(a[0], a[1]), redeem: () => redeem() }[cmd];
  if (!run) { console.error("usage: desk.mjs state | plans | announce <buy|sell> <amount> <bps> [reason] | execute | buy <rogue|safe> <amount> | redeem"); process.exit(1); }
  run().then((r) => console.log(JSON.stringify(r, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2))).catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
}
