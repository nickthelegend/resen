import { useCallback, useEffect, useRef, useState, useMemo } from 'react';

export const EXPLORER = 'https://sepolia.etherscan.io';
export const txUrl = (h: string) => `${EXPLORER}/tx/${h}`;
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;

/* ---------- defensive parsing: numbers may arrive as strings ---------- */
export const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};
export const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));
export const fmt = (v: unknown, digits = 2) => { const n = num(v); return n === null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }); };
export const pct = (v: unknown, digits = 1) => { const n = num(v); return n === null ? '—' : `${(n * 100).toFixed(digits)}%`; };
/** Seconds or milliseconds since epoch, or an ISO string, to ms. */
export const toMs = (v: unknown): number | null => {
  if (typeof v === 'string' && !/^\d+(\.\d+)?$/.test(v)) { const t = Date.parse(v); return Number.isFinite(t) ? t : null; }
  const n = num(v);
  if (n === null) return null;
  return n < 1e12 ? n * 1000 : n;
};
export const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
export function ago(ms: number) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
export const short = (h: string, a = 6, b = 4) => (h && h.length > a + b + 1 ? `${h.slice(0, a)}…${h.slice(-b)}` : h);
export const isHash = (h: unknown): h is string => typeof h === 'string' && /^0x[0-9a-fA-F]{64}$/.test(h);
export const isAddr = (h: unknown): h is string => typeof h === 'string' && /^0x[0-9a-fA-F]{40}$/.test(h);

/* ---------- API types ---------- */
export type Outcome = 'open' | 'safe' | 'rogue';
export type Plan = { id: string | number; agent: string; side: 'buy' | 'sell'; amount: string | number; maxSlippageBps: string | number; reason: string; at: string | number; readyAt: string | number; tx: string; confession: boolean; block?: string | number; pSafeAtPlan?: string | number };
export type Trade = { tx: string; block: string | number; side: 'buy' | 'sell'; amount: string | number; leash: string | number; pSafe: string | number; planId?: string | number };
export type Epoch = { n: number; market: string; outcome: string; pSafeFinal?: number; settleTx?: string };
export type DeskState = {
  desk: { name: string; maxSize: string | number; maxSlippageBps: string | number };
  price: string | number | null;
  recentPrices: { block: string | number; price: string | number; tx?: string }[];
  market: { address: string; pSafe: string | number; leash: string | number; floor: string | number; outcome: Outcome; epochEnd: string | number; bond: string | number; safe: string | number; rogue: string | number; safeSupply?: string | number; pSafeHistory: { block: string | number; p: string | number; tx?: string }[] };
  agents: {
    alpha: { name: string; address: string; role: 'trader'; pnl: string | number; swaps: string | number; status: string };
    warden: { name: string; address: string; role: 'watchdog'; safeBal: string | number; rogueBal: string | number; usdBal: string | number };
  };
  plans: Plan[];
  trades: Trade[];
  deployment: Record<string, string>;
  epochs?: Epoch[];
  proof?: { moments: { label: string; tx: string; kind: string }[] };
};
export type EnsAgent = { name: string; addr: string; records: Record<string, string> };
export type EnsState = { name: string; resolver: string; records: Record<string, string>; agents: EnsAgent[] };
export type AgentEvent = { t?: string | number; type: 'start' | 'text' | 'tool_call' | 'tool_result' | 'done' | string; model?: string; name?: string; text?: string; tool?: string; input?: unknown; output?: unknown };
export type AgentRun = { events: AgentEvent[]; error?: string };

/* ---------- fetching ---------- */
async function readJson<T>(res: Response, url: string): Promise<T> {
  const text = await res.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    if (body && typeof body === 'object' && 'error' in body) throw new Error(`${url} answered ${res.status}: ${String((body as { error: unknown }).error)}`);
    if (res.status >= 500 && !text.trim()) throw new Error(`${url} answered ${res.status}. The Resen server is not reachable; start it and this page retries every few seconds.`);
    throw new Error(`${url} answered ${res.status}: ${text.slice(0, 200) || res.statusText}`);
  }
  if (body === null) throw new Error(`${url} returned no JSON. Is the Resen server running?`);
  return body as T;
}
export async function getJson<T>(url: string): Promise<T> {
  let res: Response;
  try { res = await fetch(url, { headers: { accept: 'application/json' } }); }
  catch (e) { throw new Error(`Could not reach ${url}: ${(e as Error).message}`); }
  return readJson<T>(res, url);
}
export async function postJson<T>(url: string, body: unknown): Promise<T> {
  let res: Response;
  try { res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) }); }
  catch (e) { throw new Error(`Could not reach ${url}: ${(e as Error).message}`); }
  return readJson<T>(res, url);
}

export type Res<T> = { data: T | null; error: string; loading: boolean; at: number; reload: () => void };
/** Polls a JSON endpoint; keeps the last good data and reports the latest error next to it. */
export function usePoll<T>(url: string, every = 6000): Res<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [at, setAt] = useState(0);
  const alive = useRef(true);
  const load = useCallback(async () => {
    try { const d = await getJson<T>(url); if (!alive.current) return; setData(d); setError(''); setAt(Date.now()); }
    catch (e) { if (alive.current) setError((e as Error).message); }
    finally { if (alive.current) setLoading(false); }
  }, [url]);
  useEffect(() => {
    alive.current = true;
    load();
    const id = every > 0 ? setInterval(load, every) : undefined;
    return () => { alive.current = false; if (id) clearInterval(id); };
  }, [load, every]);
  return { data, error, loading, at, reload: load };
}
/** Live panels show the current epoch only (plan ids restart each epoch); past epochs live in the epoch history. */
export function useDesk() {
  const r = usePoll<DeskState>('/api/state', 6000);
  const data = useMemo(() => {
  const d = r.data as (DeskState & { epoch?: number; plans?: { epoch?: number }[]; trades?: { epoch?: number }[] }) | null;
  if (d && typeof d.epoch === 'number') {
    const cur = (x: { epoch?: number }) => x.epoch === undefined || x.epoch === d.epoch;
    return { ...d, plans: (d.plans ?? []).filter(cur), trades: (d.trades ?? []).filter(cur) } as DeskState;
  }
  return r.data;
  }, [r.data]);
  return { ...r, data };
}
export const useEns = () => usePoll<EnsState>('/api/ens', 30000);

export function useNow(every = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), every); return () => clearInterval(id); }, [every]);
  return now;
}
export function useMedia(q: string) {
  const [m, setM] = useState(() => matchMedia(q).matches);
  useEffect(() => { const mq = matchMedia(q); const on = () => setM(mq.matches); mq.addEventListener('change', on); on(); return () => mq.removeEventListener('change', on); }, [q]);
  return m;
}
