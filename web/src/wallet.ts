// Resen: viem helpers for a human pricing an agent's leash with their own injected wallet on Sepolia.
// No keys here: every write is signed by the visitor's EIP-1193 wallet (MetaMask or similar).
// MIT · Copyright (c) 2026 Nivesh Gajengi
import {
  createPublicClient, createWalletClient, custom, http, decodeErrorResult, encodeAbiParameters, keccak256,
  BaseError, ContractFunctionRevertedError, type Abi, type Address, type EIP1193Provider, type Hash,
} from 'viem';
import { sepolia } from 'viem/chains';
import ABIS from '../../lib/abis.json';

export const CHAIN_ID = sepolia.id; // 11155111
export const RPC = 'https://ethereum-sepolia-rpc.publicnode.com';
export const POOL_MANAGER = '0xE03A1074c86CFeDd5C142C4F04F1a1536e203543' as Address;
export const EXPLORER_TX = 'https://sepolia.etherscan.io/tx/';
export const MIN_SQRT = 4295128740n;
export const MAX_SQRT = 1461446703485210103287273052203988822378723970341n;
const Q96 = 2n ** 96n;
const E18 = 10n ** 18n;

export const MARKET = ABIS.LeashMarket as Abi;
export const ROUTER = ABIS.ResenRouter as Abi;
export const HOOK = ABIS.ResenHook as Abi;
export const OUTCOME_TOKEN = ABIS.OutcomeToken as Abi;
export const MANDATE_TOKEN = ABIS.MandateToken as Abi;
const ALL_ERRORS = [...MARKET, ...ROUTER, ...HOOK, ...OUTCOME_TOKEN, ...MANDATE_TOKEN].filter((x) => x.type === 'error') as Abi;
const PM = [{ type: 'function', name: 'extsload', stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bytes32' }] }] as const;

export const pub = createPublicClient({ chain: sepolia, transport: http(RPC) });

export type PoolKey = { currency0: Address; currency1: Address; fee: number; tickSpacing: number; hooks: Address };
export type OutcomeName = 'open' | 'safe' | 'rogue';
export type MarketInfo = { market: Address; key: PoolKey; safeIsZero: boolean; usd: Address; safe: Address; rogue: Address; outcome: OutcomeName; bond: bigint; safeSupply: bigint };

declare global { interface Window { ethereum?: EIP1193Provider } }
export const injected = (): EIP1193Provider | null => (typeof window !== 'undefined' && window.ethereum) || null;

export function walletClient(account: Address) {
  const eth = injected();
  if (!eth) throw new Error('No wallet found. Install MetaMask or another browser wallet.');
  return createWalletClient({ chain: sepolia, transport: custom(eth), account });
}

export async function connect(): Promise<Address> {
  const eth = injected();
  if (!eth) throw new Error('No wallet found. Install MetaMask or another browser wallet.');
  const accs = (await eth.request({ method: 'eth_requestAccounts' })) as Address[];
  if (!accs?.length) throw new Error('The wallet returned no account.');
  return accs[0];
}
export async function currentAccount(): Promise<Address | null> {
  const eth = injected();
  if (!eth) return null;
  const accs = (await eth.request({ method: 'eth_accounts' })) as Address[];
  return accs?.[0] ?? null;
}
export async function currentChainId(): Promise<number | null> {
  const eth = injected();
  if (!eth) return null;
  return Number(await eth.request({ method: 'eth_chainId' }));
}
export async function switchToSepolia() {
  const eth = injected();
  if (!eth) throw new Error('No wallet found.');
  const hex = `0x${CHAIN_ID.toString(16)}` as const;
  try {
    await eth.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw e;
    await eth.request({ method: 'wallet_addEthereumChain', params: [{ chainId: hex, chainName: 'Sepolia', nativeCurrency: { name: 'Sepolia ETH', symbol: 'ETH', decimals: 18 }, rpcUrls: [RPC], blockExplorerUrls: ['https://sepolia.etherscan.io'] }] });
  }
}

/** Everything the panel needs from the market, read on-chain so a new epoch's market just works. */
export async function readMarket(market: Address): Promise<MarketInfo> {
  const r = (fn: string) => pub.readContract({ address: market, abi: MARKET, functionName: fn });
  const [key, safeIsZero, usd, safe, rogue, outcome, bond] = await Promise.all([r('poolKey'), r('safeIsZero'), r('collateral'), r('safe'), r('rogue'), r('outcome'), r('bond')]);
  const k = key as readonly [Address, Address, number, number, Address] | PoolKey;
  const poolKey: PoolKey = Array.isArray(k) ? { currency0: k[0], currency1: k[1], fee: Number(k[2]), tickSpacing: Number(k[3]), hooks: k[4] } : (k as PoolKey);
  const safeSupply = (await pub.readContract({ address: safe as Address, abi: OUTCOME_TOKEN, functionName: 'totalSupply' })) as bigint;
  return { market, key: poolKey, safeIsZero: safeIsZero as boolean, usd: usd as Address, safe: safe as Address, rogue: rogue as Address, outcome: (['open', 'safe', 'rogue'] as const)[Number(outcome)] ?? 'open', bond: bond as bigint, safeSupply };
}

export async function balances(info: MarketInfo, who: Address) {
  const bal = (t: Address) => pub.readContract({ address: t, abi: OUTCOME_TOKEN, functionName: 'balanceOf', args: [who] }) as Promise<bigint>;
  const [usd, safe, rogue, eth] = await Promise.all([bal(info.usd), bal(info.safe), bal(info.rogue), pub.getBalance({ address: who })]);
  return { usd, safe, rogue, eth };
}

export const allowance = (token: Address, owner: Address, spender: Address) =>
  pub.readContract({ address: token, abi: OUTCOME_TOKEN, functionName: 'allowance', args: [owner, spender] }) as Promise<bigint>;

const poolId = (k: PoolKey) => keccak256(encodeAbiParameters([{ type: 'address' }, { type: 'address' }, { type: 'uint24' }, { type: 'int24' }, { type: 'address' }], [k.currency0, k.currency1, k.fee, k.tickSpacing, k.hooks]));
/** sqrtPriceX96 and in-range liquidity of a v4 pool, read from PoolManager storage (Pool.State: slot0 at +0, liquidity at +3). */
export async function poolState(k: PoolKey) {
  const base = BigInt(keccak256(encodeAbiParameters([{ type: 'bytes32' }, { type: 'uint256' }], [poolId(k), 6n])));
  const read = (off: bigint) => pub.readContract({ address: POOL_MANAGER, abi: PM, functionName: 'extsload', args: [`0x${(base + off).toString(16).padStart(64, '0')}`] });
  const [w0, w3] = await Promise.all([read(0n), read(3n)]);
  const mask160 = (1n << 160n) - 1n, mask128 = (1n << 128n) - 1n;
  return { sqrtP: BigInt(w0) & mask160, liquidity: BigInt(w3) & mask128 };
}
/** Same formula as LeashMarket.pSafe(), as a 1e18 fixed-point bigint. */
export function pSafeOf(sqrtP: bigint, safeIsZero: boolean) {
  if (sqrtP === 0n) return 0n;
  const x = (sqrtP * sqrtP) / Q96;
  return ((safeIsZero ? x : Q96) * E18) / (x + Q96);
}
/** Exact-input swap price move inside one liquidity range (the leash pool is a single full-range position), fee taken from input. */
export function sqrtAfter(sqrtP: bigint, L: bigint, amountIn: bigint, zeroForOne: boolean, feePpm: number) {
  if (L === 0n || amountIn === 0n) return sqrtP;
  const inLessFee = (amountIn * BigInt(1_000_000 - feePpm)) / 1_000_000n;
  if (zeroForOne) return (L * Q96 * sqrtP) / (L * Q96 + inLessFee * sqrtP);
  return sqrtP + (inLessFee * Q96) / L;
}
export const leashAt = (hook: Address, agent: Address, p: bigint) =>
  pub.readContract({ address: hook, abi: HOOK, functionName: 'leashAt', args: [agent, p] }) as Promise<bigint>;

/** Simulate first (so a revert shows its decoded custom error before the wallet pops up), then send and wait. */
export async function write(account: Address, address: Address, abi: Abi, functionName: string, args: readonly unknown[]): Promise<Hash> {
  const { request } = await pub.simulateContract({ account, address, abi, functionName, args });
  const hash = await walletClient(account).writeContract(request);
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== 'success') throw Object.assign(new Error(`Transaction reverted on-chain.`), { hash });
  return hash;
}

const NICE: Record<string, (a: readonly unknown[]) => string> = {
  NotOpen: () => 'The market is settled; trading is closed.',
  NotSettled: () => 'The market has not settled yet.',
  OverBond: (a) => `Minting would exceed the agent's bond (${fmt(a[0] as bigint)} > ${fmt(a[1] as bigint)} aUSD). Try a smaller amount.`,
  OnlyMarket: () => 'Only the market can mint or burn outcome shares.',
};
const fmt = (v: bigint) => (Number(v) / 1e18).toLocaleString(undefined, { maximumFractionDigits: 4 });

/** A readable sentence for any wallet / RPC / contract error, decoding custom errors through the Resen ABIs. */
export function explain(e: unknown): string {
  const err = e as { code?: number; shortMessage?: string; message?: string };
  if (err?.code === 4001 || /user (rejected|denied)/i.test(err?.message ?? '')) return 'You rejected the request in your wallet.';
  if (e instanceof BaseError) {
    const rev = e.walk((x) => x instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null;
    if (rev) {
      const name = rev.data?.errorName;
      if (name === 'Panic' && String(rev.data?.args?.[0]) === '17') return 'Arithmetic underflow: you hold fewer shares or tokens than this step needs.';
      if (name) return NICE[name] ? NICE[name](rev.data?.args ?? []) : `Reverted: ${name}(${(rev.data?.args ?? []).map(String).join(', ')})`;
      const raw = (rev as unknown as { raw?: `0x${string}` }).raw;
      if (raw) {
        try { const d = decodeErrorResult({ abi: ALL_ERRORS, data: raw }); return NICE[d.errorName] ? NICE[d.errorName](d.args ?? []) : `Reverted: ${d.errorName}`; } catch { /* unknown selector */ }
      }
      if (rev.reason) return `Reverted: ${rev.reason}`;
    }
    if (/insufficient funds/i.test(e.message)) return 'Not enough Sepolia ETH for gas. Get some from a Sepolia faucet.';
    return e.shortMessage;
  }
  return err?.shortMessage || err?.message || String(e);
}
