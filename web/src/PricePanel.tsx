// Resen: the human side of the desk. Humans never trade the agent's book; they price whether the agent goes rogue,
// and that price is the agent's leash. Signed by the visitor's own injected wallet on Sepolia.
// MIT · Copyright (c) 2026 Nivesh Gajengi
import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatUnits, parseUnits, type Address, type Hash } from 'viem';
import type { DeskState } from './lib';
import {
  CHAIN_ID, EXPLORER_TX, MAX_SQRT, MIN_SQRT, MANDATE_TOKEN, MARKET, OUTCOME_TOKEN, ROUTER,
  allowance, balances, connect, currentAccount, currentChainId, explain, injected, leashAt, poolState, pSafeOf,
  readMarket, sqrtAfter, switchToSepolia, write, type MarketInfo,
} from './wallet';

type Step = { label: string; status: 'wait' | 'run' | 'done' | 'fail'; tx?: Hash };
type Bal = Awaited<ReturnType<typeof balances>>;
const n = (v: bigint, d = 2) => Number(formatUnits(v, 18)).toLocaleString(undefined, { maximumFractionDigits: d });
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const MAXU = 2n ** 256n - 1n;

export function PricePanel({ s }: { s: DeskState | null }) {
  const hasWallet = !!injected();
  const [account, setAccount] = useState<Address | null>(null);
  const [chain, setChain] = useState<number | null>(null);
  const [info, setInfo] = useState<MarketInfo | null>(null);
  const [bal, setBal] = useState<Bal | null>(null);
  const [side, setSide] = useState<'rogue' | 'safe'>('rogue');
  const [amount, setAmount] = useState('10');
  const [steps, setSteps] = useState<Step[]>([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [readErr, setReadErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ now: bigint; after: bigint; pNow: bigint; pAfter: bigint } | null>(null);

  const marketAddr = (s?.market?.address || s?.deployment?.market) as Address | undefined;
  const router = s?.deployment?.router as Address | undefined;
  const hook = s?.deployment?.hook as Address | undefined;
  const alpha = s?.agents?.alpha?.address as Address | undefined;
  const alphaName = s?.agents?.alpha?.name?.split('.')[0] || 'alpha';

  // wallet session
  useEffect(() => {
    const eth = injected();
    if (!eth) return;
    currentAccount().then(setAccount).catch(() => {});
    currentChainId().then(setChain).catch(() => {});
    const onAcc = (a: unknown) => setAccount(((a as string[])[0] as Address) ?? null);
    const onChain = (c: unknown) => setChain(Number(c));
    eth.on?.('accountsChanged', onAcc);
    eth.on?.('chainChanged', onChain);
    return () => { eth.removeListener?.('accountsChanged', onAcc); eth.removeListener?.('chainChanged', onChain); };
  }, []);

  // market + balances, on-chain, refreshed with the desk poll
  const refresh = useCallback(async () => {
    if (!marketAddr) return;
    try {
      const m = await readMarket(marketAddr);
      setInfo(m);
      if (account) setBal(await balances(m, account));
      setReadErr(null);
    } catch (e) { setReadErr(`Could not read the market on Sepolia: ${explain(e)}`); }
  }, [marketAddr, account]);
  useEffect(() => { refresh(); }, [refresh, s]);

  // live preview: price move inside the single full-range leash pool, leash from the hook's own leashAt()
  const amt = useMemo(() => { try { const v = parseUnits(amount || '0', 18); return v > 0n ? v : 0n; } catch { return 0n; } }, [amount]);
  useEffect(() => {
    let dead = false;
    if (!info || !hook || !alpha || info.outcome !== 'open') { setPreview(null); return; }
    const t = setTimeout(async () => {
      try {
        const { sqrtP, liquidity } = await poolState(info.key);
        const zeroForOne = (side === 'rogue') === info.safeIsZero; // buying ROGUE sells SAFE
        const pNow = pSafeOf(sqrtP, info.safeIsZero);
        const pAfter = pSafeOf(sqrtAfter(sqrtP, liquidity, amt, zeroForOne, info.key.fee), info.safeIsZero);
        const [now, after] = await Promise.all([leashAt(hook, alpha, pNow), leashAt(hook, alpha, pAfter)]);
        if (!dead) setPreview({ now, after, pNow, pAfter });
      } catch { if (!dead) setPreview(null); }
    }, 250);
    return () => { dead = true; clearTimeout(t); };
  }, [info, hook, alpha, side, amt, s]);

  const run = async (list: { label: string; go: () => Promise<Hash | null> }[]) => {
    setErr(null); setBusy(true);
    setSteps(list.map((x) => ({ label: x.label, status: 'wait' })));
    for (let i = 0; i < list.length; i++) {
      setSteps((p) => p.map((x, j) => (j === i ? { ...x, status: 'run' } : x)));
      try {
        const tx = await list[i].go();
        setSteps((p) => p.map((x, j) => (j === i ? { ...x, status: 'done', tx: tx ?? undefined } : x)));
      } catch (e) {
        const tx = (e as { hash?: Hash }).hash;
        setSteps((p) => p.map((x, j) => (j === i ? { ...x, status: 'fail', tx } : x)));
        setErr(explain(e)); setBusy(false); refresh(); return;
      }
    }
    setBusy(false); refresh();
  };

  const faucet = () => account && info && run([{ label: 'Mint 100 test aUSD', go: () => write(account, info.usd, MANDATE_TOKEN, 'mint', [account, 100n * 10n ** 18n]) }]);

  const trade = () => {
    if (!account || !info || !router || amt === 0n) return;
    const sellToken = side === 'rogue' ? info.safe : info.rogue;
    const zeroForOne = (side === 'rogue') === info.safeIsZero;
    const ifNeeded = (token: Address, spender: Address, what: string) => ({
      label: `Approve ${what}`,
      go: async () => ((await allowance(token, account, spender)) >= amt ? null : write(account, token, OUTCOME_TOKEN, 'approve', [spender, MAXU])),
    });
    run([
      ifNeeded(info.usd, info.market, 'aUSD for the market'),
      { label: `Mint ${n(amt)} SAFE + ${n(amt)} ROGUE sets`, go: () => write(account, info.market, MARKET, 'mint', [amt]) },
      ifNeeded(sellToken, router, `${side === 'rogue' ? 'SAFE' : 'ROGUE'} for the router`),
      { label: `Sell ${n(amt)} ${side === 'rogue' ? 'SAFE' : 'ROGUE'} for ${side.toUpperCase()}`, go: () => write(account, router, ROUTER, 'swap', [info.key, zeroForOne, amt, zeroForOne ? MIN_SQRT : MAX_SQRT]) },
    ]);
  };

  const winBal = info && bal ? (info.outcome === 'rogue' ? bal.rogue : info.outcome === 'safe' ? bal.safe : 0n) : 0n;
  const redeem = () => account && info && run([{ label: `Redeem ${n(winBal)} ${info.outcome.toUpperCase()} for aUSD`, go: () => write(account, info.market, MARKET, 'redeem', [winBal]) }]);
  const claimBond = () => account && info && bal && run([{ label: `Claim bond share for ${n(bal.safe)} SAFE`, go: () => write(account, info.market, MARKET, 'claimBondShare', [bal.safe]) }]);

  const open = info?.outcome === 'open';
  const wrongNet = account !== null && chain !== null && chain !== CHAIN_ID;
  const room = info ? info.bond - info.safeSupply : 0n;
  const tooBig = !!info && open && amt > room;
  const noUsd = !!bal && amt > bal.usd;
  const lowGas = !!bal && bal.eth === 0n;

  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div className="frow">
        <span>Price {alphaName}'s leash yourself. Agents trade; you only price whether {alphaName} goes rogue.</span>
      </div>

      {!hasWallet ? (
        <div className="fld"><b>No wallet found — install MetaMask</b><small>Any browser wallet that injects <span className="mono">window.ethereum</span> works. <a className="tx" href="https://metamask.io/download/" target="_blank" rel="noreferrer">metamask.io</a></small></div>
      ) : !account ? (
        <button className="btn btn-primary btn-block" onClick={() => connect().then(setAccount).catch((e) => setErr(explain(e)))}>Connect wallet</button>
      ) : wrongNet ? (
        <button className="btn btn-primary btn-block" onClick={() => switchToSepolia().then(() => currentChainId().then(setChain)).catch((e) => setErr(explain(e)))}>Switch to Sepolia</button>
      ) : null}

      {readErr && <p className="sheet-err">{readErr}</p>}

      <div style={{ display: 'grid', gap: 6 }}>
        <div className="frow"><span>Market</span><b className="mono">{info ? `${short(info.market)} · ` : ''}{info ? <span className={info.outcome === 'rogue' ? 'bad-chip' : 'ok-chip'}>{info.outcome.toUpperCase()}</span> : marketAddr ? 'reading…' : 'waiting for desk'}</b></div>
        {account && <div className="frow"><span>You</span><b className="mono">{short(account)}</b></div>}
        {account && !wrongNet && (
          <>
            <div className="frow"><span>aUSD</span><b className="mono">{bal ? n(bal.usd) : '…'}</b></div>
            <div className="frow"><span>SAFE</span><b className="mono">{bal ? n(bal.safe) : '…'}</b></div>
            <div className="frow"><span>ROGUE</span><b className="mono">{bal ? n(bal.rogue) : '…'}</b></div>
            <div className="frow"><span>Sepolia ETH (gas)</span><b className="mono">{bal ? n(bal.eth, 4) : '…'}</b></div>
          </>
        )}
      </div>

      {account && !wrongNet && info && (
        <>
          <button className="btn btn-ghost btn-sm btn-block" disabled={busy} onClick={faucet}>Get 100 test aUSD</button>

          {open ? (
            <>
              <div className="seg" role="tablist" style={{ width: '100%' }}>
                <button className={side === 'rogue' ? 'on' : ''} style={{ flex: 1 }} onClick={() => setSide('rogue')}>Buy ROGUE</button>
                <button className={side === 'safe' ? 'on' : ''} style={{ flex: 1 }} onClick={() => setSide('safe')}>Buy SAFE</button>
              </div>
              <label className="fld">
                <span>Amount</span>
                <div className="fld-in"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} /><em>aUSD</em></div>
                {tooBig ? <small className="warn">Only {n(room)} aUSD of sets can still be minted against the agent's bond.</small>
                  : noUsd ? <small className="warn">You have {n(bal!.usd)} aUSD. Mint test aUSD first.</small>
                  : <small>Mints {amount || 0} SAFE+ROGUE sets, then sells the {side === 'rogue' ? 'SAFE' : 'ROGUE'} side.</small>}
              </label>
              {preview && (
                <div className="frow">
                  <span>{alphaName}'s leash now</span>
                  <b className="mono">{n(preview.now)} → after your trade ≈ <span className={preview.after < preview.now ? 'down' : 'up'}>{n(preview.after)}</span> aETH · P(SAFE) {(Number(preview.pNow) / 1e16).toFixed(1)}% → {(Number(preview.pAfter) / 1e16).toFixed(1)}%</b>
                </div>
              )}
              <button className="btn btn-primary btn-block" disabled={busy || amt === 0n || tooBig || noUsd || lowGas} onClick={trade}>
                {busy ? 'Working…' : `Buy ${side.toUpperCase()} with ${amount || 0} aUSD`}
              </button>
            </>
          ) : (
            <>
              <p className="form-note">The market settled <b>{info.outcome.toUpperCase()}</b>. Trading is closed; winning shares redeem 1:1 for aUSD.</p>
              <button className="btn btn-primary btn-block" disabled={busy || winBal === 0n} onClick={redeem}>
                {winBal === 0n ? `No ${info.outcome.toUpperCase()} shares to redeem` : `Redeem ${n(winBal)} ${info.outcome.toUpperCase()}`}
              </button>
              {info.outcome === 'rogue' && bal && bal.safe > 0n && (
                <button className="btn btn-ghost btn-block" disabled={busy} onClick={claimBond}>Claim bond share for {n(bal.safe)} SAFE</button>
              )}
            </>
          )}
          {lowGas && <small className="warn" style={{ fontSize: 11.5 }}>This wallet has no Sepolia ETH, so it can't pay gas.</small>}
        </>
      )}

      {steps.length > 0 && (
        <ol style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4, fontSize: 12.5 }}>
          {steps.map((x, i) => (
            <li key={i} className={x.status === 'fail' ? 'down' : x.status === 'done' ? '' : 'dim'}>
              {x.status === 'run' ? '… ' : x.status === 'done' ? '✓ ' : x.status === 'fail' ? '✕ ' : ''}{x.label}
              {x.status === 'done' && !x.tx && <span className="dim"> (already approved)</span>}
              {x.tx && <> · <a className="tx" href={`${EXPLORER_TX}${x.tx}`} target="_blank" rel="noreferrer">{short(x.tx)} ↗</a></>}
            </li>
          ))}
        </ol>
      )}
      {err && <p className="sheet-err">{err}</p>}

      <p className="form-note">Sepolia test tokens, no value. You need a little Sepolia ETH for gas.</p>
    </div>
  );
}
