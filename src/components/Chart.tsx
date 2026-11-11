import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, ColorType, LineStyle, CrosshairMode,
  type IChartApi, type ISeriesApi, type IPriceLine, type UTCTimestamp, type SeriesMarker, type Time,
} from 'lightweight-charts';
import { useApp } from '../store';
import { useTradeType } from '../hooks';
import { IconArea, IconCandle } from './Icons';
import { lastDigit, pipDecimals } from '../lib/markets';

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

type Kind = 'area' | 'candles';

export default function Chart() {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const area = useRef<ISeriesApi<'Area'> | null>(null);
  const candles = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const [kind, setKind] = useState<Kind>('area');
  const theme = useApp((s) => s.theme);
  const ticks = useApp((s) => s.ticks);
  const pip = useApp((s) => s.pip);
  const symbol = useApp((s) => s.symbol);
  const contracts = useApp((s) => s.contracts);
  const proposals = useApp((s) => s.proposals);
  const api = useApp((s) => s.api);
  const status = useApp((s) => s.status);
  const tt = useTradeType();
  const decimals = pipDecimals(pip);

  // create / theme
  useEffect(() => {
    if (!host.current) return;
    const c = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: cssVar('--text-3'), fontFamily: cssVar('--mono'), fontSize: 11 },
      grid: { vertLines: { color: cssVar('--line') }, horzLines: { color: cssVar('--line') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.12 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: true, rightOffset: 12 },
      crosshair: { mode: CrosshairMode.Normal },
      handleScale: { axisPressedMouseMove: true },
    });
    chart.current = c;
    area.current = c.addAreaSeries({
      lineColor: cssVar('--chart-line'), topColor: cssVar('--chart-fill'), bottomColor: 'transparent', lineWidth: 2,
      priceLineColor: cssVar('--text-2'), lastPriceAnimation: 1,
    });
    candles.current = c.addCandlestickSeries({
      upColor: cssVar('--up'), downColor: cssVar('--down'), borderVisible: false,
      wickUpColor: cssVar('--up'), wickDownColor: cssVar('--down'), visible: false,
    });
    return () => {
      c.remove();
      chart.current = null;
      area.current = null;
      candles.current = null;
      lines.current = [];
    };
  }, [theme]);

  useEffect(() => {
    const fmt = { type: 'price' as const, precision: decimals, minMove: 1 / 10 ** decimals };
    area.current?.applyOptions({ priceFormat: fmt });
    candles.current?.applyOptions({ priceFormat: fmt });
  }, [decimals, theme]);

  // area data
  useEffect(() => {
    if (!area.current) return;
    area.current.applyOptions({ visible: kind === 'area' });
    candles.current?.applyOptions({ visible: kind === 'candles' });
    if (kind !== 'area') return;
    area.current.setData(ticks.map((t) => ({ time: t.time as UTCTimestamp, value: t.quote })));
  }, [ticks, kind, theme]);

  // candles stream (1m)
  useEffect(() => {
    if (kind !== 'candles' || !api || status !== 'open') return;
    const map = new Map<number, any>();
    const stop = api.subscribe(
      { ticks_history: symbol, style: 'candles', granularity: 60, count: 300, end: 'latest' },
      (m) => {
        if (m.msg_type === 'candles') {
          m.candles.forEach((c: any) => map.set(c.epoch, c));
        } else if (m.msg_type === 'ohlc') {
          const o = m.ohlc;
          map.set(o.open_time, { epoch: o.open_time, open: +o.open, high: +o.high, low: +o.low, close: +o.close });
        } else return;
        candles.current?.setData(
          [...map.values()].sort((a, b) => a.epoch - b.epoch).map((c) => ({ time: c.epoch as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })),
        );
      },
    );
    return stop;
  }, [kind, api, status, symbol, theme]);

  useEffect(() => {
    chart.current?.timeScale().scrollToRealTime();
  }, [symbol, kind]);

  // contract overlays: entry/exit markers, barriers
  const open = useMemo(() => Object.values(contracts).filter((c) => c.underlying === symbol), [contracts, symbol]);
  useEffect(() => {
    const series = kind === 'area' ? area.current : candles.current;
    if (!series) return;
    lines.current.forEach((l) => {
      try {
        area.current?.removePriceLine(l);
        candles.current?.removePriceLine(l);
      } catch {
        /* line belonged to the other series */
      }
    });
    lines.current = [];
    const add = (price: number | string | undefined, color: string, title: string, style = LineStyle.Dashed) => {
      const p = Number(price);
      if (!Number.isFinite(p)) return;
      lines.current.push(series.createPriceLine({ price: p, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title }));
    };
    const markers: SeriesMarker<Time>[] = [];
    for (const c of open) {
      const live = c.status === 'open' && !c.is_sold;
      if (live) {
        if (c.barrier && !/DIGIT/.test(c.contract_type)) add(c.barrier, cssVar('--text-2'), 'Barrier');
        if (c.high_barrier) add(c.high_barrier, cssVar('--accent'), 'High');
        if (c.low_barrier) add(c.low_barrier, cssVar('--accent'), 'Low');
      }
      if (c.entry_tick_time) {
        markers.push({ time: c.entry_tick_time as UTCTimestamp, position: 'inBar', color: cssVar('--text'), shape: 'circle', text: '' });
      }
      if (c.exit_tick_time && !live) {
        const won = (c.profit ?? 0) >= 0;
        markers.push({ time: c.exit_tick_time as UTCTimestamp, position: won ? 'aboveBar' : 'belowBar', color: won ? cssVar('--up') : cssVar('--down'), shape: won ? 'arrowDown' : 'arrowUp', text: `${won ? '+' : ''}${(c.profit ?? 0).toFixed(2)}` });
      }
    }
    // Preview of where the next accumulator range would sit.
    if (tt.id === 'accumulator' && !open.some((c) => c.status === 'open' && !c.is_sold)) {
      const d = proposals.buy?.details;
      if (d?.high_barrier) add(d.high_barrier, cssVar('--accent'), '');
      if (d?.low_barrier) add(d.low_barrier, cssVar('--accent'), '');
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    // keep only markers inside the loaded data range
    const first = useApp.getState().ticks[0]?.time ?? 0;
    series.setMarkers(markers.filter((m) => (m.time as number) >= first));
  }, [open, kind, theme, proposals, tt.id, ticks.length > 0]);

  const showTape = tt.group === 'Digit based';
  const tape = showTape ? ticks.slice(-10).map((t) => lastDigit(t.quote, decimals)) : [];

  return (
    <div className="chart-wrap">
      <div className="chart-host" ref={host} />
      {ticks.length === 0 && <div className="chart-empty">{status === 'open' ? 'Loading prices…' : 'Connecting…'}</div>}
      {showTape && tape.length > 0 && (
        <div className="digit-tape" aria-label="Last 10 digits">
          {tape.map((d, i) => (
            <span key={i} className={i === tape.length - 1 ? 'last' : ''}>{d}</span>
          ))}
        </div>
      )}
      <div className="chart-tools">
        <button className={`tool ${kind === 'area' ? 'on' : ''}`} title="Tick chart" onClick={() => setKind('area')}><IconArea /></button>
        <button className={`tool ${kind === 'candles' ? 'on' : ''}`} title="1-minute candles" onClick={() => setKind('candles')}><IconCandle /></button>
      </div>
    </div>
  );
}
