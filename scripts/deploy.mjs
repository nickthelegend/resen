// Deploys Resen on Sepolia (or a local fork when RPC=http://127.0.0.1:8545):
// tokens, router, ENS desk name + records + agent subnames, CREATE2-mined hook, trading pool, the agent's leash market + its SAFE/ROGUE pool.
// MIT · Copyright (c) 2026 Nivesh Gajengi
import "dotenv/config";
import fs from "node:fs";
import {
  createPublicClient, createWalletClient, http, parseEther, encodeAbiParameters, encodeFunctionData,
  keccak256, concat, getAddress, namehash, labelhash, toHex, maxUint256, zeroHash,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const RPC = process.env.RPC || process.env.SEPOLIA_RPC;
const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });
const owner = privateKeyToAccount(process.env.DESK_OWNER_KEY);
const agentsK = { alpha: privateKeyToAccount(process.env.AGENT_ALPHA_KEY), warden: privateKeyToAccount(process.env.AGENT_BETA_KEY) };
const w = (acct) => createWalletClient({ chain: sepolia, transport: http(RPC), account: acct });
const ow = w(owner);

const A = {
  poolManager: "0xE03A1074c86CFeDd5C142C4F04F1a1536e203543", // Uniswap v4 PoolManager (Sepolia)
  // ENSv2 on Sepolia (docs.ens.domains/learn/deployments#sepolia-ensv2)
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  ethRegistry: "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4",
  factory: "0xda70306c98e97ece36f997a21368e53298572991", // VerifiableFactory
  resolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c", // PermissionedResolverImpl
  userRegistryImpl: "0x0822d199699f0a9d378617817a1439663234a126", // UserRegistryImpl
  usdc: "0x240b0316df57887dbbe58b586508b19e633a14aa", // MockUSDC accepted by the ETH Registrar
  universalResolver: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe",
  create2: "0x4e59b44847b379578588920cA78FbF26c0B4956C",
};
const ALL_ROLES = BigInt("0x" + "1".repeat(64));
const LABEL = process.env.DESK_LABEL || "resendesk";
const NAME = `${LABEL}.eth`;
const NODE = namehash(NAME);
const OUT = new URL(process.env.OUT_FILE || "../deployments.json", import.meta.url);
const state = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT)) : {};
const save = () => fs.writeFileSync(OUT, JSON.stringify(state, null, 2));
const art = (n) => JSON.parse(fs.readFileSync(new URL(`../contracts/out/${n}.sol/${n}.json`, import.meta.url)));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function send(wallet, req) {
  const hash = await wallet.sendTransaction(req);
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`tx reverted ${hash}`);
  return r;
}
async function write(wallet, address, abi, functionName, args, value) {
  const hash = await wallet.writeContract({ address, abi, functionName, args, value });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted ${hash}`);
  return r;
}
async function deploy(name, args = []) {
  const a = art(name);
  const hash = await ow.deployContract({ abi: a.abi, bytecode: a.bytecode.object, args });
  const r = await pub.waitForTransactionReceipt({ hash });
  log("deployed", name, r.contractAddress);
  return r.contractAddress;
}

const ERC20 = art("MandateToken").abi;
const ROUTER = art("ResenRouter").abi;
const HOOK = art("ResenHook").abi;
const MARKET = art("LeashMarket").abi;
const OUTCOME = art("OutcomeToken").abi;
const PM = [{ type: "function", name: "initialize", stateMutability: "nonpayable", inputs: [{ name: "key", type: "tuple", components: [
  { name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" },
  { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }] }, { name: "sqrtPriceX96", type: "uint160" }],
  outputs: [{ type: "int24" }] }];
const FACTORY = [{ type: "function", name: "deployProxy", stateMutability: "nonpayable", inputs: [{ type: "address" }, { type: "uint256" }, { type: "bytes" }], outputs: [{ type: "address" }] }];
// UserRegistryImpl on Sepolia: initialize((address account, uint256 roleBitmap)[] grants)
const INIT_REG = [{ type: "function", name: "initialize", stateMutability: "nonpayable", inputs: [{ type: "tuple[]", components: [{ type: "address" }, { type: "uint256" }] }], outputs: [] }];
const RES = [
  { type: "function", name: "setText", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }, { type: "string" }, { type: "string" }], outputs: [] },
  { type: "function", name: "setAddr", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }, { type: "address" }], outputs: [] },
  { type: "function", name: "authorizeText", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }, { type: "string" }, { type: "address" }, { type: "bool" }], outputs: [] },
  { type: "function", name: "multicall", stateMutability: "nonpayable", inputs: [{ type: "bytes[]" }], outputs: [{ type: "bytes[]" }] },
  { type: "function", name: "text", stateMutability: "view", inputs: [{ type: "bytes32" }, { type: "string" }], outputs: [{ type: "string" }] },
];
const USER_REG = [
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ type: "string" }, { type: "address" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint64" }], outputs: [{ type: "uint256" }] },
];
const ETH_REGISTRAR = [
  { type: "function", name: "makeCommitment", stateMutability: "pure", inputs: [{ type: "string" }, { type: "address" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint64" }, { type: "bytes32" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "commit", stateMutability: "nonpayable", inputs: [{ type: "bytes32" }], outputs: [] },
  { type: "function", name: "register", stateMutability: "nonpayable", inputs: [{ type: "string" }, { type: "address" }, { type: "bytes32" }, { type: "address" }, { type: "address" }, { type: "uint64" }, { type: "address" }, { type: "bytes32" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "getRegisterPrice", stateMutability: "view", inputs: [{ type: "string" }, { type: "uint64" }, { type: "address" }], outputs: [{ type: "uint256" }, { type: "uint256" }] },
  { type: "function", name: "isAvailable", stateMutability: "view", inputs: [{ type: "string" }], outputs: [{ type: "bool" }] },
];
const dnsEncode = (name) => toHex(new Uint8Array(name.split(".").flatMap((l) => [l.length, ...new TextEncoder().encode(l)]).concat([0])));
async function proxy(impl, initData, tag) {
  const salt = BigInt(keccak256(concat([initData, toHex(tag)])));
  const { result, request } = await pub.simulateContract({ account: owner, address: A.factory, abi: FACTORY, functionName: "deployProxy", args: [impl, salt, initData] });
  const r = await pub.waitForTransactionReceipt({ hash: await ow.writeContract(request) });
  if (r.status !== "success") throw new Error(`deployProxy reverted ${r.transactionHash}`);
  log("proxy", tag, result, r.transactionHash);
  return { address: result, tx: r.transactionHash };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function warp(sec) {
  if (RPC.includes("127.0.0.1")) await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "evm_increaseTime", params: [sec] }) });
  else await sleep(sec * 1000);
}

async function main() {
  log("desk owner", owner.address, "alpha", agentsK.alpha.address, "warden", agentsK.warden.address, "rpc", RPC);
  state.fromBlock ||= Number(await pub.getBlockNumber());
  // 1. ENSv2 desk name: own text/addr resolver + UserRegistry (agent subnames), commit/reveal on the ETH Registrar
  //    paid in the registrar's accepted test USDC.
  const DURATION = 31536000n;
  state.ens ||= {};
  state.ens.resolver ||= await deploy("ResenResolver", [owner.address]); save();
  if (!state.ens.subregistry) {
    const reg = await proxy(A.userRegistryImpl, encodeFunctionData({ abi: INIT_REG, functionName: "initialize", args: [[[owner.address, ALL_ROLES]]] }), `resen-registry-${LABEL}`);
    state.ens.subregistry = reg.address; state.ens.subregistryTx = reg.tx; save();
  }
  if (!state.ens.registerTx) {
    const avail = await pub.readContract({ address: A.ethRegistrar, abi: ETH_REGISTRAR, functionName: "isAvailable", args: [LABEL] });
    if (!avail) throw new Error(`${NAME} is not available on the ENSv2 ETH Registrar`);
    const [base, prem] = await pub.readContract({ address: A.ethRegistrar, abi: ETH_REGISTRAR, functionName: "getRegisterPrice", args: [LABEL, DURATION, A.usdc] });
    await write(ow, A.usdc, ERC20, "mint", [owner.address, base + prem]);
    await write(ow, A.usdc, ERC20, "approve", [A.ethRegistrar, base + prem]);
    const secret = keccak256(toHex(`resen-${LABEL}-${Date.now()}`));
    const args = [LABEL, owner.address, secret, state.ens.subregistry, state.ens.resolver, DURATION, zeroHash];
    const commitment = await pub.readContract({ address: A.ethRegistrar, abi: ETH_REGISTRAR, functionName: "makeCommitment", args });
    await write(ow, A.ethRegistrar, ETH_REGISTRAR, "commit", [commitment]);
    log("ENSv2 commit sent; price", Number(base + prem) / 1e6, "USDC; waiting 65 s");
    await warp(65);
    const r = await write(ow, A.ethRegistrar, ETH_REGISTRAR, "register", [LABEL, owner.address, secret, state.ens.subregistry, state.ens.resolver, DURATION, A.usdc, zeroHash]);
    state.ens.registerTx = r.transactionHash; state.ens.pricePaidUSDC = Number(base + prem) / 1e6; save();
    log("registered", NAME, r.transactionHash);
  }
  state.desk = { name: NAME, node: NODE };
  const RESOLVER = state.ens.resolver;

  // 2. tokens + router
  state.tokenA ||= await deploy("MandateToken", ["Resen Dollar", "aUSD"]);
  state.tokenB ||= await deploy("MandateToken", ["Resen Ether", "aETH"]);
  state.router ||= await deploy("ResenRouter", [A.poolManager]);
  save();
  const [c0, c1] = BigInt(state.tokenA) < BigInt(state.tokenB) ? [state.tokenA, state.tokenB] : [state.tokenB, state.tokenA];
  state.currency0 = c0; state.currency1 = c1; state.usd = state.tokenA;

  // 3. hook at a CREATE2 address whose low 14 bits are exactly BEFORE_SWAP | AFTER_SWAP (0xC0)
  if (!state.hook) {
    const init = concat([art("ResenHook").bytecode.object, encodeAbiParameters(
      [{ type: "address" }, { type: "address" }, { type: "bytes32" }, { type: "address" }, { type: "address" }], [A.poolManager, RESOLVER, NODE, state.router, owner.address])]);
    const initHash = keccak256(init);
    let salt, addr;
    for (let i = 0n; ; i++) {
      salt = toHex(i, { size: 32 });
      addr = getAddress("0x" + keccak256(concat(["0xff", A.create2, salt, initHash])).slice(26));
      if ((BigInt(addr) & 0x3fffn) === 0xc0n) break;
    }
    log("mined hook", addr, "salt", salt);
    await send(ow, { to: A.create2, data: concat([salt, init]) });
    state.hook = addr; save();
  }
  if (!state.routerHookTx) { state.routerHookTx = (await write(ow, state.router, ROUTER, "setHook", [state.hook])).transactionHash; save(); }

  // 4. desk records (the hard mandate) on the desk name
  if (!state.recordsTx) {
    const calls = [
      ["maxSize", (50n * 10n ** 18n).toString()], ["maxSlippageBps", "300"],
      ["description", "Resen desk: each agent trades on a leash set by a live SAFE/ROGUE market on itself."],
      ["url", process.env.DESK_URL || "https://resen-desk.vercel.app"], ["com.resen.hook", state.hook], ["com.resen.pool", `${c0}/${c1}`],
    ].map(([k, v]) => encodeFunctionData({ abi: RES, functionName: "setText", args: [NODE, k, v] }));
    calls.push(encodeFunctionData({ abi: RES, functionName: "setAddr", args: [NODE, owner.address] }));
    state.recordsTx = (await write(ow, RESOLVER, RES, "multicall", [calls])).transactionHash; save();
    log("desk records set", state.recordsTx);
  }

  // 5. agent subnames: alpha.resendesk.eth (trader), warden.resendesk.eth (watchdog)
  state.agents ||= {};
  const expiry = BigInt(Math.floor(Date.now() / 1000)) + DURATION - 86400n;
  const ROLE = { alpha: ["Momentum trader (Claude Haiku), trades on a leash", "trader"], warden: ["Watchdog (Claude Haiku): reads plans, prices agents", "watchdog"] };
  for (const [label, acct] of Object.entries(agentsK)) {
    if (state.agents[label]?.subnameTx) continue;
    const sub = namehash(`${label}.${NAME}`);
    const r1 = await write(ow, state.ens.subregistry, USER_REG, "register", [label, acct.address, "0x0000000000000000000000000000000000000000", RESOLVER, 0n, expiry]);
    const calls = [
      encodeFunctionData({ abi: RES, functionName: "setAddr", args: [sub, acct.address] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [sub, "description", ROLE[label][0]] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [sub, "com.resen.role", ROLE[label][1]] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [sub, "com.resen.desk", NAME] }),
    ];
    const r2 = await write(ow, RESOLVER, RES, "multicall", [calls]);
    state.agents[label] = { address: acct.address, name: `${label}.${NAME}`, node: sub, subnameTx: r1.transactionHash, recordsTx: r2.transactionHash };
    save();
    log("subname", `${label}.${NAME}`, "->", acct.address);
  }

  // 6. alpha's leash market + its SAFE/ROGUE pool opened at P(SAFE) = 0.9
  const alphaNode = state.agents.alpha.node;
  if (!state.market) {
    const epochEnd = BigInt(Math.floor(Date.now() / 1000) + Number(process.env.EPOCH_SECONDS || 6 * 3600));
    state.market = await deploy("LeashMarket", [A.poolManager, state.usd, agentsK.alpha.address, state.router, epochEnd, RESOLVER, alphaNode, "alpha", state.hook]);
    state.epochEnd = Number(epochEnd); save();
  }
  if (!state.marketPoolSetTx) { state.marketPoolSetTx = (await write(ow, state.market, MARKET, "setPool", [3000, 60])).transactionHash; save(); }
  const [safe, rogue, safeIsZero] = await Promise.all(["safe", "rogue", "safeIsZero"].map((f) => pub.readContract({ address: state.market, abi: MARKET, functionName: f })));
  state.safe = safe; state.rogue = rogue; state.safeIsZero = safeIsZero;
  let lk;
  for (let i = 0; i < 20; i++) { // public RPCs are load-balanced; wait until a node has seen setPool
    lk = await pub.readContract({ address: state.market, abi: MARKET, functionName: "poolKey" });
    if (Number(lk[3]) !== 0) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  state.leashKey = { currency0: lk[0], currency1: lk[1], fee: lk[2], tickSpacing: lk[3], hooks: lk[4] }; save();
  if (!state.alphaRecordsTx) {
    const calls = [
      encodeFunctionData({ abi: RES, functionName: "authorizeText", args: [alphaNode, "status", state.market, true] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [alphaNode, "status", "leashed: trading at maxSize x P(SAFE)"] }),
      encodeFunctionData({ abi: RES, functionName: "setText", args: [alphaNode, "com.resen.market", state.market] }),
    ];
    state.alphaRecordsTx = (await write(ow, RESOLVER, RES, "multicall", [calls])).transactionHash; save();
  }
  if (!state.leashPoolInitTx) {
    const Q = 2n ** 96n;
    state.leashPoolInitTx = (await write(ow, A.poolManager, PM, "initialize", [state.leashKey, safeIsZero ? 3n * Q : Q / 3n])).transactionHash; save();
    log("leash pool initialized", state.leashPoolInitTx);
  }
  if (!state.leashLiquidityTx) {
    // public RPCs are load-balanced and lag: retry each simulated write until the node has caught up
    const retry = async (f) => { for (let i = 0; ; i++) { try { return await f(); } catch (e) { if (i >= 8) throw e; await new Promise((r) => setTimeout(r, 4000)); } } };
    if (!state.leashUsdMinted) { await retry(() => write(ow, state.usd, ERC20, "mint", [owner.address, 1_000n * 10n ** 18n])); state.leashUsdMinted = true; save(); }
    await retry(() => write(ow, state.usd, ERC20, "approve", [state.market, maxUint256]));
    if (!state.bondTx) { state.bondTx = (await retry(() => write(ow, state.market, MARKET, "postBond", [200n * 10n ** 18n]))).transactionHash; save(); }
    if (!state.leashSetsMinted) { await retry(() => write(ow, state.market, MARKET, "mint", [100n * 10n ** 18n])); state.leashSetsMinted = true; save(); }
    for (const t of [safe, rogue]) await retry(() => write(ow, t, OUTCOME, "approve", [state.router, maxUint256]));
    state.leashLiquidityTx = (await retry(() => write(ow, state.router, ROUTER, "addLiquidity", [state.leashKey, { tickLower: -887220, tickUpper: 887220, liquidityDelta: 20n * 10n ** 18n, salt: zeroHash }]))).transactionHash; save();
    log("leash liquidity added", state.leashLiquidityTx);
  }
  if (!state.leashTx) { state.leashTx = (await write(ow, state.hook, HOOK, "leash", [agentsK.alpha.address, "alpha", state.market])).transactionHash; save(); log("alpha leashed", state.leashTx); }

  // 7. trading pool aUSD/aETH + liquidity
  const key = { currency0: c0, currency1: c1, fee: 3000, tickSpacing: 60, hooks: state.hook };
  state.poolKey = key;
  if (!state.poolInitTx) { state.poolInitTx = (await write(ow, A.poolManager, PM, "initialize", [key, 2n ** 96n])).transactionHash; save(); }
  if (!state.liquidityTx) {
    for (const t of [c0, c1]) {
      await write(ow, t, ERC20, "mint", [owner.address, 1_000_000n * 10n ** 18n]);
      await write(ow, t, ERC20, "approve", [state.router, maxUint256]);
    }
    state.liquidityTx = (await write(ow, state.router, ROUTER, "addLiquidity", [key, { tickLower: -6000, tickUpper: 6000, liquidityDelta: 20_000n * 10n ** 18n, salt: zeroHash }])).transactionHash; save();
    log("liquidity added", state.liquidityTx);
  }

  // 8. fund + approvals: alpha trades through the router; warden mints sets on the market and trades SAFE/ROGUE
  for (const [label, acct] of Object.entries(agentsK)) {
    if (state.agents[label].funded) continue;
    const bal = await pub.getBalance({ address: acct.address });
    if (bal < parseEther("0.004")) await send(ow, { to: acct.address, value: parseEther("0.006") - bal });
    const aw = w(acct);
    for (const t of [c0, c1]) {
      await write(ow, t, ERC20, "mint", [acct.address, 1_000n * 10n ** 18n]);
      await write(aw, t, ERC20, "approve", [state.router, maxUint256]);
    }
    if (label === "warden") {
      await write(aw, state.usd, ERC20, "approve", [state.market, maxUint256]);
      for (const t of [safe, rogue]) await write(aw, t, OUTCOME, "approve", [state.router, maxUint256]);
    }
    state.agents[label].funded = true; save();
    log("funded", label);
  }
  state.deployedAt = new Date().toISOString(); state.chainId = await pub.getChainId(); save();
  log("done", JSON.stringify({ hook: state.hook, router: state.router, market: state.market, desk: NAME }));
}
main().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
