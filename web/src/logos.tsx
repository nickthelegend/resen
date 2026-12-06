// Token logos. ETH is bundled from @web3icons/core 4.0.58 (MIT, https://github.com/0xa3k5/web3icons), branded variant, as a
// data-URI <img>. aETH and aUSD are Resen's Sepolia test tokens with no value: they show the base mark plus a "test" tag.
import ETH from '@web3icons/core/svgs/tokens/branded/ETH.svg.js';

const ETH_SRC = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ETH)}`;
const Dollar = () => <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#2f8a57" /><path d="M12 5.2v13.6M15.3 8.6c-.5-1.1-1.7-1.8-3.3-1.8-1.9 0-3.2 1-3.2 2.5 0 3.5 6.6 1.9 6.6 5.4 0 1.5-1.4 2.6-3.4 2.6-1.6 0-2.9-.7-3.5-1.9" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" /></svg>;

export type Sym = 'aETH' | 'aUSD';
const NAMES: Record<Sym, string> = { aETH: 'aETH, Sepolia test token with no value', aUSD: 'aUSD, Sepolia test token with no value' };

export function TokenLogo({ sym, size = 16 }: { sym: Sym; size?: number }) {
  return <span className={`tok ${sym === 'aETH' ? 'tok-eth' : 'tok-usd'} tok-test${size >= 20 ? ' tok-lg' : ''}`} style={{ width: size, height: size }} title={NAMES[sym]} aria-hidden="true">
    {sym === 'aETH' ? <img src={ETH_SRC} alt="" /> : <Dollar />}
    {size >= 20 && sym === 'aUSD' && <i>test</i>}
  </span>;
}
export function PairLogo({ base, quote, size = 16 }: { base: Sym; quote: Sym; size?: number }) {
  return <span className="tpair" style={{ ['--s' as string]: `${size}px` }} aria-hidden="true"><TokenLogo sym={base} size={size} /><TokenLogo sym={quote} size={size} /></span>;
}
export function WithLogo({ sym, size = 16, children }: { sym: Sym; size?: number; children: React.ReactNode }) {
  return <span className="tamt"><TokenLogo sym={sym} size={size} />{children}</span>;
}
