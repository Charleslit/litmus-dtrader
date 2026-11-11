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
const INTERVALS: [number, string][] = [
  [0, '1 tick'], [60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min'], [600, '10 min'], [900, '15 min'],
  [1800, '30 min'], [3600, '1 hour'], [7200, '2 hours'], [14400, '4 hours'], [28800, '8 hours'], [86400, '1 day'],
];

function loadPref<T>(k: string, d: T): T {
  try {
    const v = localStorage.getItem(k);
    return v == null ? d : (JSON.parse(v) as T);
  } catch {
    return d;
  }
}
function savePref(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
}

function ServerClock() {
  const api = useApp((s) => s.api);
  const status = useApp((s) => s.status);
  const [offset, setOffset] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!api || status !== 'open') return;
    const t0 = Date.now();
    api.send({ time: 1 }).then((m: any) => {
      if (typeof m.time === 'number') setOffset(m.time * 1000 - (t0 + Date.now()) / 2);
    }).catch(() => undefined);
  }, [api, status]);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const d = new Date(now + offset);
  return (
    <div className="footer-time num" title="Deriv server time">
      <span className={`dot ${status}`} />
      {d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })}
      {' '}{d.toLocaleTimeString('en-GB', { timeZone: 'UTC', hour12: false })} GMT
    </div>
  );
}

export default function Chart() {
  const wrap = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const area = useRef<ISeriesApi<'Area'> | null>(null);
  const candles = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const [kind, setKind] = useState<Kind>(() => loadPref('ldt_chart_kind', 'area'));
  const [interval, setIntervalSec] = useState<number>(() => loadPref('ldt_chart_iv', 0));
  const [bars, setBars] = useState<{ time: number; open: number; high: number; low: number; close: number }[]>([]);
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
  // Tick data can't be drawn as candles: fall back to 1-minute bars.
  const gran = kind === 'candles' && interval === 0 ? 60 : interval;

  useEffect(() => savePref('ldt_chart_kind', kind), [kind]);
  useEffect(() => savePref('ldt_chart_iv', interval), [interval]);

  // create / theme
  useEffect(() => {
    if (!host.current) return;
    const c = createChart(host.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: cssVar('--text-3'), fontFamily: cssVar('--mono'), fontSize: 11 },
      grid: { vertLines: { color: cssVar('--line') }, horzLines: { color: cssVar('--line') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.14 } },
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

  useEffect(() => {
    chart.current?.applyOptions({ timeScale: { secondsVisible: gran < 60 } });
  }, [gran, theme]);

  // OHLC stream for any interval > tick
  useEffect(() => {
    setBars([]);
    if (gran === 0 || !api || status !== 'open') return;
    const map = new Map<number, any>();
    const push = () => setBars([...map.values()].sort((a, b) => a.time - b.time));
    return api.subscribe(
      { ticks_history: symbol, style: 'candles', granularity: gran, count: 500, end: 'latest' },
      (m) => {
        if (m.msg_type === 'candles') {
          m.candles.forEach((c: any) => map.set(c.epoch, { time: c.epoch, open: +c.open, high: +c.high, low: +c.low, close: +c.close }));
        } else if (m.msg_type === 'ohlc') {
          const o = m.ohlc;
          map.set(o.open_time, { time: o.open_time, open: +o.open, high: +o.high, low: +o.low, close: +o.close });
        } else return;
        push();
      },
    );
  }, [gran, api, status, symbol, theme]);

  // draw
  useEffect(() => {
    if (!area.current || !candles.current) return;
    const showCandles = kind === 'candles';
    area.current.applyOptions({ visible: !showCandles });
    candles.current.applyOptions({ visible: showCandles });
    if (showCandles) {
      candles.current.setData(bars.map((b) => ({ ...b, time: b.time as UTCTimestamp })));
    } else if (gran === 0) {
      area.current.setData(ticks.map((t) => ({ time: t.time as UTCTimestamp, value: t.quote })));
    } else {
      area.current.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close })));
    }
  }, [ticks, bars, kind, gran, theme]);

  useEffect(() => {
    chart.current?.timeScale().scrollToRealTime();
  }, [symbol, kind, gran]);

  // contract overlays: entry/exit markers, barriers
  const mine = useMemo(() => Object.values(contracts).filter((c) => c.underlying === symbol), [contracts, symbol]);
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
    const snap = (t: number) => (gran > 0 ? Math.floor(t / gran) * gran : t);
    for (const c of mine) {
      const live = c.status === 'open' && !c.is_sold;
      if (live) {
        if (c.barrier && !/DIGIT/.test(c.contract_type)) add(c.barrier, cssVar('--text-2'), 'Barrier');
        if (c.high_barrier) add(c.high_barrier, cssVar('--accent'), 'High');
        if (c.low_barrier) add(c.low_barrier, cssVar('--accent'), 'Low');
      }
      if (c.entry_tick_time) {
        markers.push({ time: snap(c.entry_tick_time) as UTCTimestamp, position: 'inBar', color: cssVar('--text'), shape: 'circle', text: '' });
      }
      if (c.exit_tick_time && !live) {
        const won = (c.profit ?? 0) >= 0;
        markers.push({ time: snap(c.exit_tick_time) as UTCTimestamp, position: won ? 'aboveBar' : 'belowBar', color: won ? cssVar('--up') : cssVar('--down'), shape: won ? 'arrowDown' : 'arrowUp', text: `${won ? '+' : ''}${(c.profit ?? 0).toFixed(2)}` });
      }
    }
    if (tt.id === 'accumulator' && !mine.some((c) => c.status === 'open' && !c.is_sold)) {
      const d = proposals.buy?.details;
      if (d?.high_barrier) add(d.high_barrier, cssVar('--accent'), '');
      if (d?.low_barrier) add(d.low_barrier, cssVar('--accent'), '');
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    const first = gran === 0 ? useApp.getState().ticks[0]?.time ?? 0 : bars[0]?.time ?? 0;
    series.setMarkers(markers.filter((m) => (m.time as number) >= first));
  }, [mine, kind, theme, proposals, tt.id, ticks.length > 0, bars.length > 0, gran]);

  const zoom = (f: number) => {
    const ts = chart.current?.timeScale();
    const r = ts?.getVisibleLogicalRange();
    if (!ts || !r) return;
    const span = (r.to - r.from) * f;
    ts.setVisibleLogicalRange({ from: r.to - span, to: r.to });
  };
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrap.current?.requestFullscreen?.();
  };

  const showTape = tt.group === 'Digit based';
  const tape = showTape ? ticks.slice(-10).map((t) => lastDigit(t.quote, decimals)) : [];
  const empty = gran === 0 ? ticks.length === 0 : bars.length === 0;

  return (
    <div className="chart-wrap" ref={wrap}>
      <div className="chart-host" ref={host} />
      {empty && <div className="chart-empty">{status === 'open' ? 'Loading prices…' : 'Connecting…'}</div>}
      {showTape && tape.length > 0 && (
        <div className="digit-tape" aria-label="Last 10 digits">
          {tape.map((d, i) => (
            <span key={i} className={i === tape.length - 1 ? 'last' : ''}>{d}</span>
          ))}
        </div>
      )}
      <div className="chart-top">
        <ServerClock />
        <select aria-label="Chart interval" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))}>
          {INTERVALS.map(([v, l]) => (
            <option key={v} value={v}>{l}</option>
          ))}
        </select>
        <button onClick={fullscreen} title="Fullscreen" aria-label="Fullscreen">⤢</button>
      </div>
      <div className="chart-tools">
        <button className={`tool ${kind === 'area' ? 'on' : ''}`} title="Area chart" aria-label="Area chart" onClick={() => setKind('area')}><IconArea /></button>
        <button className={`tool ${kind === 'candles' ? 'on' : ''}`} title="Candles" aria-label="Candles" onClick={() => setKind('candles')}><IconCandle /></button>
      </div>
      <div className="zoom">
        <button onClick={() => zoom(1.4)} aria-label="Zoom out">−</button>
        <button onClick={() => { chart.current?.timeScale().resetTimeScale(); chart.current?.timeScale().scrollToRealTime(); }} aria-label="Reset view">◎</button>
        <button onClick={() => zoom(0.7)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}
