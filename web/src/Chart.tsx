import { useEffect, useRef } from 'react';
import { AreaSeries, ColorType, CrosshairMode, LineStyle, LineType, createChart, createSeriesMarkers, type IChartApi, type ISeriesApi, type ISeriesMarkersPluginApi, type SeriesMarker, type Time, type UTCTimestamp } from 'lightweight-charts';

export type Point = { block: number; value: number };
export type ChartMark = { block: number; label: string; tone: 'rogue' | 'trade' };

/** A line over Sepolia block numbers (the x axis shows blocks, not wall time): P(SAFE) or the aETH pool price. */
export default function Chart({ data, kind, marks = [], compact = false, floor }: { data: Point[]; kind: 'p' | 'price'; marks?: ChartMark[]; compact?: boolean; floor?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Area'> | null>(null);
  const markers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  useEffect(() => {
    if (!box.current) return;
    const blockLabel = (t: Time) => `#${Number(t).toLocaleString('en-US')}`;
    const c = createChart(box.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#6a6575', fontFamily: 'Space Mono, ui-monospace, monospace', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: 'rgba(23,19,33,0.04)' }, horzLines: { color: 'rgba(23,19,33,0.06)' } },
      rightPriceScale: { borderColor: 'rgba(23,19,33,0.1)', scaleMargins: { top: 0.1, bottom: 0.08 } },
      timeScale: { borderColor: 'rgba(23,19,33,0.1)', rightOffset: 0.5, fixLeftEdge: true, fixRightEdge: true, tickMarkFormatter: blockLabel },
      localization: { timeFormatter: blockLabel, priceFormatter: kind === 'p' ? (v: number) => `${(v * 100).toFixed(1)}%` : (v: number) => v.toFixed(2) },
      crosshair: { mode: CrosshairMode.Normal, vertLine: { color: 'rgba(23,19,33,0.3)', labelBackgroundColor: '#16131e' }, horzLine: { color: 'rgba(23,19,33,0.3)', labelBackgroundColor: '#16131e' } },
      handleScroll: !compact, handleScale: !compact,
    });
    const s = c.addSeries(AreaSeries, kind === 'p'
      ? { lineColor: '#5a46d4', topColor: 'rgba(90,70,212,0.22)', bottomColor: 'rgba(90,70,212,0.02)', lineWidth: 2, lineType: LineType.WithSteps, priceFormat: { type: 'custom', formatter: (v: number) => `${(v * 100).toFixed(1)}%`, minMove: 0.001 } }
      : { lineColor: '#946a1c', topColor: 'rgba(214,173,85,0.24)', bottomColor: 'rgba(214,173,85,0.02)', lineWidth: 2, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
    if (kind === 'p') {
      s.createPriceLine({ price: 0.5, color: 'rgba(23,19,33,0.2)', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '50%' });
      if (floor !== undefined && Number.isFinite(floor)) s.createPriceLine({ price: floor, color: '#c23b3b', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: true, title: `leash floor ${(floor * 100).toFixed(0)}%` });
      // Keep 0..100% in view so the floor and the fall to zero both read.
      s.applyOptions({ autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 1 } }) });
    }
    chart.current = c; series.current = s; markers.current = createSeriesMarkers(s, []);
    return () => { c.remove(); chart.current = null; series.current = null; markers.current = null; };
  }, [kind, compact, floor]);

  useEffect(() => {
    if (!series.current) return;
    // One point per block (the last reading wins), strictly increasing as the library requires.
    const byBlock = new Map<number, number>();
    for (const d of data) if (Number.isFinite(d.block) && Number.isFinite(d.value)) byBlock.set(d.block, d.value);
    const pts = [...byBlock.entries()].sort((a, b) => a[0] - b[0]);
    series.current.setData(pts.map(([b, v]) => ({ time: b as UTCTimestamp, value: v })));
    const blocks = pts.map(([b]) => b);
    const nearest = (b: number) => blocks.reduce((best, x) => (Math.abs(x - b) < Math.abs(best - b) ? x : best), blocks[0]);
    markers.current?.setMarkers(blocks.length ? marks.map((m): SeriesMarker<Time> => ({ time: nearest(m.block) as UTCTimestamp, position: m.tone === 'rogue' ? 'aboveBar' : 'belowBar', color: m.tone === 'rogue' ? '#c23b3b' : '#5a46d4', shape: m.tone === 'rogue' ? 'arrowDown' : 'circle', text: m.label })).sort((a, b) => Number(a.time) - Number(b.time)) : []);
    chart.current?.timeScale().fitContent();
    if (box.current) box.current.setAttribute('aria-label', `${kind === 'p' ? 'P(SAFE)' : 'aETH price in aUSD'} over ${pts.length} Sepolia blocks`);
  }, [data, marks, kind, compact, floor]);

  return <div className="chart" ref={box} role="img" />;
}
