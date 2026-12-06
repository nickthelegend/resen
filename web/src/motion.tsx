import { useEffect, useRef, useState } from 'react';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Counts from the previous value to the new one when a real reading changes; the first value appears as is. */
export function CountUp({ value, digits = 0, ms = 900 }: { value: number; digits?: number; ms?: number }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);
  const [bump, setBump] = useState(false);
  useEffect(() => {
    const start = from.current;
    from.current = value;
    if (start === value) return;
    if (reduced()) { setShown(value); return; }
    setBump(true);
    const t0 = performance.now();
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / ms), e = 1 - Math.pow(1 - k, 3);
      setShown(start + (value - start) * e);
      if (k < 1) raf = requestAnimationFrame(step); else setBump(false);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <span className={`count${bump ? ' count-bump' : ''}`}>{shown.toFixed(digits)}</span>;
}

