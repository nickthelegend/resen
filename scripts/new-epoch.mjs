// Opens a fresh epoch for alpha on the same desk: a new LeashMarket + SAFE/ROGUE pool at P(SAFE) = 0.9, bonded and
// seeded, then ResenHook.leash() re-points alpha at it. The finished epoch is archived in deployments.json `epochs`
// before the top-level market fields move, so its proof (confession, settlement) stays readable.
// Resumable: every step saves its result in deployments.json `pendingEpoch` until the leash tx lands.
// MIT · Copyright (c) 2026 Nivesh Gajengi
import "dotenv/config";
import fs from "node:fs";
import { createPublicClient, createWalletClient, http, encodeFunctionData, maxUint256, zeroHash } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const RPC = process.env.RPC || process.env.SEPOLIA_RPC;
if (!RPC) throw new Error("Setup required: SEPOLIA_RPC (or RPC) is not set in .env");
for (const k of ["DESK_OWNER_KEY", "AGENT_ALPHA_KEY", "AGENT_BETA_KEY"]) if (!process.env[k]) throw new Error(`Setup required: ${k} is not set in .env`);
const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const owner = privateKeyToAccount(process.env.DESK_OWNER_KEY);
const alpha = privateKeyToAccount(process.env.AGENT_ALPHA_KEY);
const warden = privateKeyToAccount(process.env.AGENT_BETA_KEY);
const w = (acct) => createWalletClient({ chain: sepolia, transport: http(RPC), account: acct });
const ow = w(owner);
const ww = w(warden);

const POOL_MANAGER = "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543";
const OUT = new URL(process.env.OUT_FILE || "../deployments.json", import.meta.url);
const state = JSON.parse(fs.readFileSync(OUT));
const save = () => fs.writeFileSync(OUT, JSON.stringify(state, null, 2));
const art = (n) => JSON.parse(fs.readFileSync(new URL(`../contracts/out/${n}.sol/${n}.json`, import.meta.url)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const ERC20 = art("MandateToken").abi;
const ROUTER = art("ResenRouter").abi;
const HOOK = art("ResenHook").abi;
const MARKET = art("LeashMarket").abi;
const OUTCOME = art("OutcomeToken").abi;
const RES = art("ResenResolver").abi;
const PM = [{ type: "function", name: "initialize", stateMutability: "nonpayable", inputs: [{ name: "key", type: "tuple", components: [
  { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "sqrtPriceX96", type: "uint160" }],
  outputs: [{ type: "int24" }] }];
const OUTCOMES = ["open", "safe", "rogue"];

// public RPCs are load-balanced and lag: retry until a node has caught up
async function retry(f, tries = 10) {
  for (let i = 0; ; i++) {
    try { return await f(); } catch (e) { if (i >= tries) throw e; log("retry", i + 1, (e.shortMessage || e.message).split("\n")[0].slice(0, 120)); await sleep(4000); }
  }
}
// wait on one hash (never re-send a tx that may already be mined)
async function receipt(hash, what) {
  const r = await retry(() => pub.waitForTransactionReceipt({ hash, timeout: 180_000 }));
  if (r.status !== "success") throw new Error(`${what} reverted ${hash}`);
  return r;
}
// simulate (retried) -> send once -> wait. `key` saves the hash first so a crash after sending resumes by waiting.
async function tx(wallet, address, abi, functionName, args, key) {
  const P = state.pendingEpoch;
  if (key && P.sent?.[key]) return receipt(P.sent[key], functionName);
  const { request } = await retry(() => pub.simulateContract({ account: wallet.account, address, abi, functionName, args }));
  const hash = await retry(() => wallet.writeContract(request), 3);
  if (key) { P.sent ||= {}; P.sent[key] = hash; save(); }
  const r = await receipt(hash, functionName);
  log(functionName, hash);
  return r;
}
const read = (address, abi, functionName, args = []) => retry(() => pub.readContract({ address, abi, functionName, args }));

async function main() {
  if (!state.market || !state.hook) throw new Error("deployments.json has no live market/hook: run scripts/deploy.mjs first");
  log("desk owner", owner.address, "alpha", alpha.address, "warden", warden.address);
  const alphaNode = state.agents.alpha.node;
  const RESOLVER = state.ens.resolver;
  state.epochs ||= [];

  // 0. the current epoch must be settled before a new one opens (a live market's SAFE holders are owed the epoch)
  const cur = OUTCOMES[await read(state.market, MARKET, "outcome")];
  if (!state.pendingEpoch) {
    if (cur === "open") throw new Error(`current market ${state.market} is still open: settle it before opening a new epoch`);
    state.pendingEpoch = { n: (state.epoch || 1) + 1 }; save();
  }
  const P = state.pendingEpoch;
  log("opening epoch", P.n, "after", cur, "market", state.market);

  // 1. new LeashMarket for alpha (epoch 6 h) + its SAFE/ROGUE pool key
  if (!P.market) {
    if (!P.sent?.deploy) {
      const a = art("LeashMarket");
      P.epochEnd = Math.floor(Date.now() / 1000) + Number(process.env.EPOCH_SECONDS || 6 * 3600);
      const args = [POOL_MANAGER, state.usd, alpha.address, state.router, BigInt(P.epochEnd), RESOLVER, alphaNode, "alpha", state.hook];
      const hash = await retry(() => ow.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args }), 3);
      P.sent = { ...(P.sent || {}), deploy: hash }; save();
    }
    const r = await receipt(P.sent.deploy, "LeashMarket deploy");
    P.market = r.contractAddress; P.deployTx = r.transactionHash; P.fromBlock = Number(r.blockNumber); save();
    log("deployed LeashMarket", P.market);
  }
  if (!P.marketPoolSetTx) { P.marketPoolSetTx = (await tx(ow, P.market, MARKET, "setPool", [3000, 60], "setPool")).transactionHash; save(); }
  if (!P.leashKey) {
    const [safe, rogue, safeIsZero] = await Promise.all(["safe", "rogue", "safeIsZero"].map((f) => read(P.market, MARKET, f)));
    let lk;
    for (let i = 0; i < 30; i++) { // wait until a node has seen setPool
      lk = await read(P.market, MARKET, "poolKey");
      if (Number(lk[3]) !== 0) break;
      await sleep(3000);
    }
    if (Number(lk[3]) === 0) throw new Error("setPool not visible on the RPC after 90 s; rerun to resume");
    Object.assign(P, { safe, rogue, safeIsZero, leashKey: { currency0: lk[0], currency1: lk[1], fee: lk[2], tickSpacing: lk[3], hooks: lk[4] } }); save();
  }

  // 2. ENS: the new market may write alpha's "status"; the settled one may not; status resets to leashed
  if (!P.alphaRecordsTx) {
    const calls = [
      encodeFunctionData({ abi: RES, functionName: "authorizeText", args: [alphaNode, "status", state.market, false] }),
      encodeFunctionData({ abi: RES, functionName: "authorizeText", args: [alphaNode, "status", P.market, true] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [alphaNode, "status", "leashed: trading at maxSize x P(SAFE)"] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [alphaNode, "com.resen.market", P.market] }),
    ];
    P.alphaRecordsTx = (await tx(ow, RESOLVER, RES, "multicall", [calls], "records")).transactionHash; save();
  }

  // 3. SAFE/ROGUE pool opened at P(SAFE) = 0.9
  if (!P.leashPoolInitTx) {
    const Q = 2n ** 96n;
    P.leashPoolInitTx = (await tx(ow, POOL_MANAGER, PM, "initialize", [P.leashKey, P.safeIsZero ? 3n * Q : Q / 3n], "init")).transactionHash; save();
  }

  // 4. bond 200, mint 100 sets, seed 20e18 full-range liquidity
  if (!P.usdMinted) { await tx(ow, state.usd, ERC20, "mint", [owner.address, 1_000n * 10n ** 18n], "usdMint"); P.usdMinted = true; save(); }
  if (!P.usdApproved) { await tx(ow, state.usd, ERC20, "approve", [P.market, maxUint256], "usdApprove"); P.usdApproved = true; save(); }
  if (!P.bondTx) { P.bondTx = (await tx(ow, P.market, MARKET, "postBond", [200n * 10n ** 18n], "bond")).transactionHash; save(); }
  if (!P.setsMinted) { await tx(ow, P.market, MARKET, "mint", [100n * 10n ** 18n], "sets"); P.setsMinted = true; save(); }
  if (!P.outcomeApproved) {
    await tx(ow, P.safe, OUTCOME, "approve", [state.router, maxUint256], "safeApprove");
    await tx(ow, P.rogue, OUTCOME, "approve", [state.router, maxUint256], "rogueApprove");
    P.outcomeApproved = true; save();
  }
  if (!P.leashLiquidityTx) {
    P.leashLiquidityTx = (await tx(ow, state.router, ROUTER, "addLiquidity", [P.leashKey, { tickLower: -887220, tickUpper: 887220, liquidityDelta: 20n * 10n ** 18n, salt: zeroHash }], "liquidity")).transactionHash; save();
  }

  // 5. warden: mint sets on the new market (aUSD) and trade its SAFE/ROGUE through the router
  if (!P.wardenApproved) {
    await tx(ww, state.usd, ERC20, "approve", [P.market, maxUint256], "wUsdApprove");
    await tx(ww, P.safe, OUTCOME, "approve", [state.router, maxUint256], "wSafeApprove");
    await tx(ww, P.rogue, OUTCOME, "approve", [state.router, maxUint256], "wRogueApprove");
    P.wardenApproved = true; save();
  }

  // 6. re-leash alpha to the new market (ResenHook.leash updates a registered agent's market + mandate snapshot)
  if (!P.leashTx) { P.leashTx = (await tx(ow, state.hook, HOOK, "leash", [alpha.address, "alpha", P.market], "leash")).transactionHash; save(); }

  // 7. archive the finished epoch, then move the top-level market fields to the new one
  if (!state.epochs.some((e) => e.market.toLowerCase() === state.market.toLowerCase())) {
    const [outcome, pFinal] = await Promise.all([read(state.market, MARKET, "outcome"), read(state.market, MARKET, "pSafe")]);
    const n = P.n - 1;
    state.epochs.push({
      n, market: state.market, safe: state.safe, rogue: state.rogue, leashKey: state.leashKey, safeIsZero: state.safeIsZero,
      outcome: OUTCOMES[outcome], pSafeFinal: Number(pFinal) / 1e18,
      settleTx: n === 1 ? "0x5e8ad25cd0deb8e9e3b17284c4645feeeec57f8aaf0950a6256800a9ab9d9e24" : state.settleTx || null,
      epochEnd: state.epochEnd, fromBlock: state.epochFromBlock || state.fromBlock, marketPoolSetTx: state.marketPoolSetTx, alphaRecordsTx: state.alphaRecordsTx,
      leashPoolInitTx: state.leashPoolInitTx, bondTx: state.bondTx, leashLiquidityTx: state.leashLiquidityTx, leashTx: state.leashTx,
    });
    save();
  }
  Object.assign(state, {
    epoch: P.n, epochFromBlock: P.fromBlock, market: P.market, epochEnd: P.epochEnd, marketDeployTx: P.deployTx, marketPoolSetTx: P.marketPoolSetTx,
    safe: P.safe, rogue: P.rogue, safeIsZero: P.safeIsZero, leashKey: P.leashKey, alphaRecordsTx: P.alphaRecordsTx,
    leashPoolInitTx: P.leashPoolInitTx, bondTx: P.bondTx, leashLiquidityTx: P.leashLiquidityTx, leashTx: P.leashTx,
  });
  delete state.settleTx;
  delete state.pendingEpoch;
  save();
  log("done", JSON.stringify({ epoch: state.epoch, market: state.market, safe: state.safe, rogue: state.rogue, leashTx: state.leashTx }));
}
main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
