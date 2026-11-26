import { useEffect, useMemo, useRef, useState } from 'react';
import {
  createChart, ColorType, LineStyle, CrosshairMode,
  type IChartApi, type ISeriesApi, type IPriceLine, type UTCTimestamp, type SeriesMarker, type Time,
} from 'lightweight-charts';
import { useApp } from '../store';
import { useIsMobile, useTradeType } from '../hooks';
import { IconArea, IconCandle } from './Icons';
import { lastDigit, pipDecimals } from '../lib/markets';
import { formatDur, UNIT_SECONDS } from '../lib/tradeTypes';
import { bollinger, describeTrend, ema, rsi, sma, scoreSmartRead, smartRead, supportResistance, trendChannel } from '../lib/indicators';

/** Indicators and smart (automatic) drawings, toggled from the chart toolbar. */
type Studies = { sma: boolean; ema: boolean; bb: boolean; rsi: boolean; sr: boolean; channel: boolean; read: boolean };
const NO_STUDIES: Studies = { sma: false, ema: false, bb: false, rsi: false, sr: false, channel: false, read: false };
/** Smart read wording per contract: [word for Higher, word for Lower, how it settles]. */
const READ_WORDS: Record<string, [string, string, 'endpoint' | 'asian' | 'runs']> = {
  only_ups_downs: ['Only Ups', 'Only Downs', 'runs'],
  rise_fall: ['Rise', 'Fall', 'endpoint'],
  higher_lower: ['Higher', 'Lower', 'endpoint'],
  asians: ['Asian Up', 'Asian Down', 'asian'],
  turbos: ['Up', 'Down', 'endpoint'],
  multiplier: ['Up', 'Down', 'endpoint'],
  vanillas: ['Call', 'Put', 'endpoint'],
};
const MULTI_AHEAD = 3; // multipliers have no duration: read the next 3 candles (or 10 ticks)
type Drawing = { type: 'h'; price: number } | { type: 't'; a: { time: number; price: number }; b: { time: number; price: number } };

function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

type Kind = 'area' | 'candles' | 'hollow' | 'ohlc';
const BAR_KINDS: Kind[] = ['candles', 'hollow', 'ohlc'];
const isBarKind = (k: Kind) => BAR_KINDS.includes(k);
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
  const hollow = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const ohlc = useRef<ISeriesApi<'Bar'> | null>(null);
  const lines = useRef<IPriceLine[]>([]);
  const studySeries = useRef<Record<string, ISeriesApi<'Line'>>>({});
  const studyLines = useRef<IPriceLine[]>([]);
  const trendSeries = useRef<ISeriesApi<'Line'>[]>([]);
  const drawLines = useRef<IPriceLine[]>([]);
  const rsiHost = useRef<HTMLDivElement>(null);
  const rsiChart = useRef<IChartApi | null>(null);
  const rsiSeries = useRef<ISeriesApi<'Line'> | null>(null);
  const pendingPoint = useRef<{ time: number; price: number } | null>(null);
  // Phones: S/R levels stay as lines but drop their axis tags, which stack over the live price.
  const phone = useIsMobile();
  const [studies, setStudies] = useState<Studies>(() => ({ ...NO_STUDIES, ...loadPref<Partial<Studies>>('ldt_chart_studies', {}) }));
  const [menu, setMenu] = useState<null | 'ind' | 'draw'>(null);
  const [drawMode, setDrawMode] = useState<null | 'h' | 't'>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [trendLabel, setTrendLabel] = useState<string | null>(null);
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
  const panelIsTrade = useApp((s) => s.panel === 'trade');
  const decimals = pipDecimals(pip);
  // Tick data can't be drawn as bars: 1 tick is greyed out for those kinds, and an old
  // saved "1 tick" falls back to 1-minute bars (the menu shows that, see below).
  const barKind = isBarKind(kind);
  const gran = barKind && interval === 0 ? 60 : interval;
  useEffect(() => {
    if (barKind && interval === 0) setIntervalSec(60);
  }, [barKind, interval]);
  const activeSeries = () =>
    kind === 'area' ? area.current : kind === 'hollow' ? hollow.current : kind === 'ohlc' ? ohlc.current : candles.current;

  useEffect(() => savePref('ldt_chart_kind', kind), [kind]);
  useEffect(() => savePref('ldt_chart_studies', studies), [studies]);
  // Drawings belong to a market.
  useEffect(() => {
    setDrawings(symbol ? loadPref<Drawing[]>(`ldt_draw_${symbol}`, []) : []);
    pendingPoint.current = null;
  }, [symbol]);
  const saveDrawings = (next: Drawing[]) => {
    setDrawings(next);
    if (symbol) savePref(`ldt_draw_${symbol}`, next);
  };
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
    hollow.current = c.addCandlestickSeries({
      upColor: 'transparent', downColor: cssVar('--down'), borderVisible: true,
      borderUpColor: cssVar('--up'), borderDownColor: cssVar('--down'),
      wickUpColor: cssVar('--up'), wickDownColor: cssVar('--down'), visible: false,
    });
    ohlc.current = c.addBarSeries({ upColor: cssVar('--up'), downColor: cssVar('--down'), thinBars: false, visible: false });
    return () => {
      c.remove();
      chart.current = null;
      area.current = null;
      candles.current = null;
      hollow.current = null;
      ohlc.current = null;
      studySeries.current = {};
      studyLines.current = [];
      trendSeries.current = [];
      drawLines.current = [];
      lines.current = [];
    };
  }, [theme]);

  useEffect(() => {
    const fmt = { type: 'price' as const, precision: decimals, minMove: 1 / 10 ** decimals };
    area.current?.applyOptions({ priceFormat: fmt });
    candles.current?.applyOptions({ priceFormat: fmt });
    hollow.current?.applyOptions({ priceFormat: fmt });
    ohlc.current?.applyOptions({ priceFormat: fmt });
  }, [decimals, theme]);

  useEffect(() => {
    // Bars need room to read like dtrader's: wide by default, ticks stay dense.
    chart.current?.applyOptions({
      timeScale: { secondsVisible: gran < 60, barSpacing: barKind ? 14 : 6, minBarSpacing: barKind ? 3 : 0.5 },
    });
  }, [gran, barKind, theme]);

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
    if (!area.current || !candles.current || !hollow.current || !ohlc.current) return;
    // Hidden series are emptied, not just hidden: their points stay on the shared time
    // scale otherwise, so 1-minute candles sat between hundreds of invisible ticks (thin,
    // widely spaced bars and doubled time labels).
    const all = { area: area.current, candles: candles.current, hollow: hollow.current, ohlc: ohlc.current } as const;
    for (const [k, srs] of Object.entries(all)) {
      const on = k === kind;
      srs.applyOptions({ visible: on });
      if (!on) srs.setData([]);
    }
    const ohlcData = bars.map((b) => ({ ...b, time: b.time as UTCTimestamp }));
    if (kind === 'candles') candles.current.setData(ohlcData);
    else if (kind === 'hollow') hollow.current.setData(ohlcData);
    else if (kind === 'ohlc') ohlc.current.setData(ohlcData);
    else if (gran === 0) area.current.setData(ticks.map((t) => ({ time: t.time as UTCTimestamp, value: t.quote })));
    else area.current.setData(bars.map((b) => ({ time: b.time as UTCTimestamp, value: b.close })));
  }, [ticks, bars, kind, gran, theme]);

  useEffect(() => {
    chart.current?.timeScale().scrollToRealTime();
  }, [symbol, kind, gran]);

  // contract overlays: entry/exit markers, barriers
  const mine = useMemo(() => Object.values(contracts).filter((c) => c.underlying === symbol), [contracts, symbol]);
  useEffect(() => {
    const series = activeSeries();
    if (!series) return;
    lines.current.forEach((l) => {
      for (const srs of [area.current, candles.current, hollow.current, ohlc.current]) {
        try {
          srs?.removePriceLine(l);
        } catch {
          /* line belonged to another series */
        }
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
    // On bars, many trades share one bar: one summary marker per bar instead of a stack of arrows.
    const perBar = new Map<number, { w: number; l: number; net: number }>();
    for (const c of mine) {
      const live = c.status === 'open' && !c.is_sold;
      if (live) {
        if (c.barrier && !/DIGIT/.test(c.contract_type)) add(c.barrier, cssVar('--text-2'), 'Barrier');
        if (c.high_barrier) add(c.high_barrier, cssVar('--accent'), 'High');
        if (c.low_barrier) add(c.low_barrier, cssVar('--accent'), 'Low');
      }
      if (c.entry_tick_time && (!barKind || live)) {
        markers.push({ time: snap(c.entry_tick_time) as UTCTimestamp, position: 'inBar', color: cssVar('--text'), shape: 'circle', text: '' });
      }
      if (c.exit_tick_time && !live) {
        const won = (c.profit ?? 0) >= 0;
        if (barKind) {
          const t = snap(c.exit_tick_time);
          const b = perBar.get(t) || { w: 0, l: 0, net: 0 };
          if (won) b.w++;
          else b.l++;
          b.net += c.profit ?? 0;
          perBar.set(t, b);
        } else {
          markers.push({ time: snap(c.exit_tick_time) as UTCTimestamp, position: won ? 'aboveBar' : 'belowBar', color: won ? cssVar('--up') : cssVar('--down'), shape: won ? 'arrowDown' : 'arrowUp', text: `${won ? '+' : ''}${(c.profit ?? 0).toFixed(2)}` });
        }
      }
    }
    for (const [t, b] of perBar) {
      const up = b.net >= 0;
      markers.push({
        time: t as UTCTimestamp,
        position: up ? 'aboveBar' : 'belowBar',
        color: up ? cssVar('--up') : cssVar('--down'),
        shape: up ? 'arrowDown' : 'arrowUp',
        text: `${b.w}W ${b.l}L ${up ? '+' : ''}${b.net.toFixed(2)}`,
      });
    }
    if (tt.id === 'accumulator' && !mine.some((c) => c.status === 'open' && !c.is_sold)) {
      const d = proposals.buy?.details;
      if (d?.high_barrier) add(d.high_barrier, cssVar('--accent'), '');
      if (d?.low_barrier) add(d.low_barrier, cssVar('--accent'), '');
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    const first = gran === 0 ? useApp.getState().ticks[0]?.time ?? 0 : bars[0]?.time ?? 0;
    series.setMarkers(markers.filter((m) => (m.time as number) >= first));
  }, [mine, kind, theme, proposals, tt.id, ticks.length > 0, bars.length > 0, gran, barKind]);

  // ── Pre-trade barrier preview (Higher/Lower, Touch, Vanillas strike, Turbos) ──
  // Relative barriers ("+0.50") follow the live spot, so the line moves with price, the way the
  // contract would be struck if bought now. Hidden while a contract on this market shows its own.
  const pre = useRef<{ series: ISeriesApi<any> | null; lines: IPriceLine[]; prices: number[] }>({ series: null, lines: [], prices: [] });
  const params = useApp((s) => s.params);
  const lastQuote = ticks.length ? ticks[ticks.length - 1].quote : undefined;
  const liveBarrier = mine.some((c) => c.status === 'open' && !c.is_sold && (c.barrier || c.high_barrier || c.low_barrier));
  useEffect(() => {
    const series = activeSeries();
    const want: { price: number; title: string }[] = [];
    if (series && !liveBarrier && lastQuote != null && panelIsTrade) {
      const at = (v: unknown) => {
        const s = String(v ?? '').trim();
        if (!s) return NaN;
        return /^[+-]/.test(s) ? lastQuote + Number(s) : Number(s);
      };
      if (tt.barrier === 'offset') want.push({ price: at(params.barrierOffset), title: 'Barrier' });
      if (tt.barrier === 'choices') want.push({ price: at(params.barrierChoice), title: tt.id === 'vanillas' ? 'Strike' : 'Barrier' });
      if (tt.barrier === 'payout_per_point') {
        for (const sd of tt.sides) {
          const b = Number(proposals[sd.key]?.details?.barrier);
          if (Number.isFinite(b) && b > 0) want.push({ price: b, title: sd.label });
        }
      }
    }
    const ok = want.filter((w) => Number.isFinite(w.price) && w.price > 0);
    const color = cssVar('--accent');
    const cur = pre.current;
    cur.prices = ok.map((w) => w.price);
    if (cur.series !== series || cur.lines.length !== ok.length) {
      cur.lines.forEach((l) => {
        try {
          cur.series?.removePriceLine(l);
        } catch {
          /* series was replaced */
        }
      });
      cur.lines = series ? ok.map((w) => series.createPriceLine({ price: w.price, color, lineWidth: 2, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: w.title })) : [];
      // Turbos barriers sit well away from spot: stretch the price scale so the line stays on screen.
      series?.applyOptions({
        autoscaleInfoProvider: (orig: () => any) => {
          const r = orig();
          const ps = pre.current.prices;
          if (!r?.priceRange || !ps.length) return r;
          return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, ...ps), maxValue: Math.max(r.priceRange.maxValue, ...ps) } };
        },
      });
      cur.series = series;
    } else {
      cur.lines.forEach((l, i) => l.applyOptions({ price: ok[i].price, title: ok[i].title, color }));
    }
  }, [lastQuote, params.barrierOffset, params.barrierChoice, tt, liveBarrier, proposals, kind, theme, panelIsTrade]);

  // ── Indicators, smart drawings and user drawings ────────────────────────
  useEffect(() => {
    const c = chart.current;
    const main = activeSeries();
    if (!c || !main) return;
    const pts =
      gran === 0 && kind === 'area'
        ? ticks.map((t) => ({ time: t.time, close: t.quote, high: t.quote, low: t.quote }))
        : bars.map((b) => ({ time: b.time, close: b.close, high: b.high, low: b.low }));
    const times = pts.map((p) => p.time as UTCTimestamp);
    const closes = pts.map((p) => p.close);
    // Whitespace for undefined values keeps every series on the same points.
    const toData = (vals: (number | null)[]) => vals.map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v }));
    const line = (key: string, color: string, width: 1 | 2 = 1, style = LineStyle.Solid) => {
      let srs = studySeries.current[key];
      if (!srs) {
        srs = c.addLineSeries({ color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        studySeries.current[key] = srs;
      }
      return srs;
    };
    const clear = (...keys: string[]) => keys.forEach((k) => studySeries.current[k]?.setData([]));

    if (studies.sma) line('sma', cssVar('--accent') || '#3b82f6', 2).setData(toData(sma(closes, 20)));
    else clear('sma');
    if (studies.ema) line('ema', '#f59e0b', 2).setData(toData(ema(closes, 50)));
    else clear('ema');
    if (studies.bb) {
      const b = bollinger(closes, 20, 2);
      line('bbU', '#a855f7', 1, LineStyle.Dashed).setData(toData(b.upper));
      line('bbM', '#a855f7', 1, LineStyle.Dotted).setData(toData(b.mid));
      line('bbL', '#a855f7', 1, LineStyle.Dashed).setData(toData(b.lower));
    } else clear('bbU', 'bbM', 'bbL');

    if (studies.channel) {
      const ch = trendChannel(closes, Math.min(120, closes.length));
      if (ch) {
        const t0 = times[ch.from];
        const t1 = times[ch.to];
        const col = cssVar('--text-3');
        line('chM', col, 1, LineStyle.Dashed).setData([{ time: t0, value: ch.start }, { time: t1, value: ch.end }]);
        line('chU', col, 1).setData([{ time: t0, value: ch.start + ch.band }, { time: t1, value: ch.end + ch.band }]);
        line('chL', col, 1).setData([{ time: t0, value: ch.start - ch.band }, { time: t1, value: ch.end - ch.band }]);
        setTrendLabel(describeTrend(ch, closes[closes.length - 1]));
      }
    } else {
      clear('chM', 'chU', 'chL');
      setTrendLabel(null);
    }

    // Price lines: smart support/resistance + the user's horizontal lines.
    studyLines.current.forEach((l) => {
      for (const srs of [area.current, candles.current, hollow.current, ohlc.current]) {
        try {
          srs?.removePriceLine(l);
        } catch {
          /* other series */
        }
      }
    });
    studyLines.current = [];
    if (studies.sr && pts.length > 20) {
      const last = closes[closes.length - 1];
      for (const lv of supportResistance(pts.map((p) => p.high), pts.map((p) => p.low), last)) {
        studyLines.current.push(
          main.createPriceLine({
            price: lv.price,
            color: lv.kind === 'support' ? cssVar('--up') : cssVar('--down'),
            lineWidth: 1,
            lineStyle: LineStyle.Dotted,
            axisLabelVisible: !phone,
            title: phone ? '' : `${lv.kind === 'support' ? 'S' : 'R'}${lv.touches}`,
          }),
        );
      }
    }
    // RSI strip below the chart, kept in step with the main time scale.
    const rs = rsiSeries.current;
    if (studies.rsi && rs) rs.setData(toData(rsi(closes, 14)));
  }, [studies, ticks, bars, kind, gran, theme, phone]);

  // Smart read, dynamic: it looks ahead by the duration set in the trade panel (5 ticks ->
  // the next 5 ticks; 3 minutes on a 1-minute chart -> the next 3 candles), re-reads on every
  // price update, and keeps a running score over the last SCORE_WINDOW points in view.
  const dur = useApp((s) => s.params.duration);
  const durUnit = useApp((s) => s.params.durationUnit);
  const [readOpen, setReadOpen] = useState(false);
  const words = READ_WORDS[tt.id];
  const readSetup = useMemo(() => {
    if (!studies.read) return null;
    if (!words) return { error: `Smart read covers Rise/Fall, Higher/Lower, Asians, Only Ups/Downs, Turbos, Multipliers and Vanillas; ${tt.label} has no direction to call.`, label: '' } as const;
    if (!tt.duration) {
      return gran === 0
        ? ({ useTicks: true, ahead: 10, label: '10 ticks' } as const)
        : ({ useTicks: false, ahead: MULTI_AHEAD, label: gran >= 60 ? `${(MULTI_AHEAD * gran) / 60} min` : `${MULTI_AHEAD * gran} s` } as const);
    }
    if (durUnit === 't') return { useTicks: true, ahead: Math.max(1, dur), label: `${dur} tick${dur === 1 ? '' : 's'}` } as const;
    const secs = dur * (UNIT_SECONDS[durUnit] || 0);
    const label = formatDur(dur, durUnit);
    if (gran === 0) return { error: `For a ${label} trade, pick a candle interval (1 min fits most).`, label } as const;
    const ahead = Math.round(secs / gran);
    if (ahead < 1) return { error: `${label} is shorter than one candle; pick a smaller interval.`, label } as const;
    if (ahead > 60) return { error: `${label} is ${ahead} candles ahead; pick a bigger interval.`, label } as const;
    return { useTicks: false, ahead, label } as const;
  }, [studies.read, dur, durUnit, gran, tt.id]);

  const series = useMemo(() => {
    if (!readSetup || 'error' in readSetup) return null;
    if (readSetup.useTicks) {
      const q = ticks.map((t) => t.quote);
      return { h: q, l: q, c: q };
    }
    return { h: bars.map((b) => b.high), l: bars.map((b) => b.low), c: bars.map((b) => b.close) };
  }, [readSetup, ticks, bars]);

  // The call itself: every update, including the live (unfinished) candle.
  const readNow = useMemo(() => {
    if (!series || !readSetup || 'error' in readSetup || series.c.length < 70) return null;
    const { h, l, c } = series;
    return smartRead(h, l, c, supportResistance(h, l, c[c.length - 1]), readSetup.ahead);
  }, [series, readSetup]);

  // The score: each past point is read with only what came before it and checked
  // `ahead` points later. Refreshed every 10 ticks or on each new candle.
  const SCORE_WINDOW = 400;
  const lastTickTime = ticks[ticks.length - 1]?.time ?? 0;
  const scoreKey = readSetup && 'useTicks' in readSetup && readSetup.useTicks ? Math.floor(lastTickTime / 10) : bars[bars.length - 1]?.time ?? 0;
  const readScore = useMemo(() => {
    if (!series || !readSetup || 'error' in readSetup || !words) return null;
    return scoreSmartRead(series.h, series.l, series.c, readSetup.ahead, SCORE_WINDOW, words[2]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreKey, readSetup, symbol]);
  const read = readNow && readScore ? { ...readNow, ...readScore } : null;
  const aheadLabel = readSetup?.label ?? '';
  // Break-even from the live price: a win returns `payout` for `askPrice`, so you need askPrice / payout.
  const breakEven = (() => {
    const ps = Object.values(proposals).filter((p) => p.payout && p.askPrice);
    if (!ps.length || !words || words[2] === undefined || tt.id === 'multiplier' || tt.id === 'turbos' || tt.id === 'vanillas') return null;
    return Math.max(...ps.map((p) => (p.askPrice as number) / (p.payout as number)));
  })();
  const fmtP = (x: number) => x.toFixed(Math.max(2, decimals));

  // User drawings: only rebuilt when they (or the series) change, not on every tick.
  const hasData = gran === 0 ? ticks.length > 0 : bars.length > 0;
  useEffect(() => {
    const c = chart.current;
    const main = activeSeries();
    if (!c || !main) return;
    drawLines.current.forEach((l) => {
      for (const srs of [area.current, candles.current, hollow.current, ohlc.current]) {
        try {
          srs?.removePriceLine(l);
        } catch {
          /* other series */
        }
      }
    });
    drawLines.current = [];
    for (const d of drawings) {
      if (d.type === 'h') {
        drawLines.current.push(main.createPriceLine({ price: d.price, color: cssVar('--text-2'), lineWidth: 1, lineStyle: LineStyle.Solid, axisLabelVisible: true, title: '' }));
      }
    }
    // Trend lines: one 2-point series each.
    trendSeries.current.forEach((t) => {
      try {
        c.removeSeries(t);
      } catch {
        /* chart recreated */
      }
    });
    trendSeries.current = drawings
      .filter((d): d is Extract<Drawing, { type: 't' }> => d.type === 't')
      .map((d) => {
        const srs = c.addLineSeries({ color: cssVar('--text-2'), lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        const [a, b] = d.a.time <= d.b.time ? [d.a, d.b] : [d.b, d.a];
        if (a.time === b.time) b.time = a.time + 1;
        srs.setData([{ time: a.time as UTCTimestamp, value: a.price }, { time: b.time as UTCTimestamp, value: b.price }]);
        return srs;
      });

  }, [drawings, kind, theme, hasData]);

  // RSI chart lifecycle
  useEffect(() => {
    if (!studies.rsi || !rsiHost.current || !chart.current) return;
    const r = createChart(rsiHost.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: cssVar('--text-3'), fontFamily: cssVar('--mono'), fontSize: 10 },
      grid: { vertLines: { visible: false }, horzLines: { color: cssVar('--line') } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.1, bottom: 0.1 } },
      timeScale: { visible: false },
      handleScale: false,
      handleScroll: false,
    });
    const srs = r.addLineSeries({ color: '#a855f7', lineWidth: 1, priceLineVisible: false, lastValueVisible: true });
    srs.createPriceLine({ price: 70, color: cssVar('--down'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '70' });
    srs.createPriceLine({ price: 30, color: cssVar('--up'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false, title: '30' });
    rsiChart.current = r;
    rsiSeries.current = srs;
    const ts = chart.current.timeScale();
    const sync = (range: any) => range && r.timeScale().setVisibleLogicalRange(range);
    ts.subscribeVisibleLogicalRangeChange(sync);
    // fill immediately
    const closes = gran === 0 && kind === 'area' ? ticks.map((t) => t.quote) : bars.map((b) => b.close);
    const times = (gran === 0 && kind === 'area' ? ticks.map((t) => t.time) : bars.map((b) => b.time)) as UTCTimestamp[];
    srs.setData(rsi(closes, 14).map((v, i) => (v == null ? { time: times[i] } : { time: times[i], value: v })));
    const range = ts.getVisibleLogicalRange();
    if (range) r.timeScale().setVisibleLogicalRange(range);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(sync);
      r.remove();
      rsiChart.current = null;
      rsiSeries.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studies.rsi, theme, kind, gran]);

  // Drawing: click on the chart to place a horizontal line, or two points for a trend line.
  useEffect(() => {
    const c = chart.current;
    if (!c || !drawMode) return;
    const onClick = (param: any) => {
      const main = activeSeries();
      if (!main || !param?.point || param.time == null) return;
      const price = main.coordinateToPrice(param.point.y);
      if (price == null) return;
      const time = Number(param.time);
      if (drawMode === 'h') {
        saveDrawings([...drawings, { type: 'h', price }]);
        setDrawMode(null);
      } else if (!pendingPoint.current) {
        pendingPoint.current = { time, price };
      } else {
        saveDrawings([...drawings, { type: 't', a: pendingPoint.current, b: { time, price } }]);
        pendingPoint.current = null;
        setDrawMode(null);
      }
    };
    c.subscribeClick(onClick);
    return () => c.unsubscribeClick(onClick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawMode, drawings, kind, theme]);

  const toggle = (k: keyof Studies) => setStudies((st) => ({ ...st, [k]: !st[k] }));

  const zoom = (f: number) => {
    const ts = chart.current?.timeScale();
    const r = ts?.getVisibleLogicalRange();
    if (!ts || !r) return;
    const span = (r.to - r.from) * f;
    ts.setVisibleLogicalRange({ from: r.to - span, to: r.to });
  };
  const chartMax = useApp((s) => s.chartMax);
  // Phones: maximize inside the app (bars and tabs hide, settings + Buy stay), like Deriv.
  // Browser fullscreen there would cover the Buy button. Desktop keeps real fullscreen.
  const fullscreen = () => {
    if (phone) {
      useApp.setState({ chartMax: !chartMax });
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrap.current?.requestFullscreen?.();
  };

  const showTape = tt.group === 'Digit based';
  const tape = showTape ? ticks.slice(-10).map((t) => lastDigit(t.quote, decimals)) : [];
  const empty = gran === 0 ? ticks.length === 0 : bars.length === 0;

  return (
    <div className={`chart-wrap${studies.rsi ? ' has-rsi' : ''}`} ref={wrap}>
      <div className={`chart-host${studies.rsi ? ' with-rsi' : ''}`} ref={host} />
      {studies.rsi && <div className="rsi-host" ref={rsiHost} aria-label="RSI 14" />}
      {trendLabel && <div className={`trend-badge ${trendLabel === 'Uptrend' ? 'up' : trendLabel === 'Downtrend' ? 'down' : ''}`}>{trendLabel}</div>}
      {readSetup && 'error' in readSetup && (
        <div className={`smart-read smart-read--na${trendLabel ? ' below-badge' : ''}${readOpen ? ' open' : ''}`}>
          {/* Tappable so phones can keep it to one line; desktop shows the whole note as before. */}
          <button className="smart-read__head" onClick={() => setReadOpen((o) => !o)} aria-expanded={readOpen} title={readSetup.error}>
            <span className="smart-read__label smart-read__label--na">Smart read</span>
            <span className="smart-read__muted smart-read__msg">{readSetup.error}</span>
            <span className="smart-read__caret smart-read__caret--na">{readOpen ? '▴' : '▾'}</span>
          </button>
        </div>
      )}
      {read && (
        <div className={`smart-read ${read.lean === 'Higher' ? 'up' : read.lean === 'Lower' ? 'down' : ''}${trendLabel ? ' below-badge' : ''}${readOpen ? ' open' : ''}`}>
          <button className="smart-read__head" onClick={() => setReadOpen((o) => !o)} aria-expanded={readOpen}>
            <span className="smart-read__label">Next {aheadLabel}</span>
            <strong>{read.lean && words ? (read.lean === 'Higher' ? words[0] : words[1]) : 'No call'}</strong>
            {read.calls > 0 && (
              <span className={`smart-read__muted num${breakEven && read.right / read.calls > breakEven ? ' smart-read__ok' : ''}`} title={`Scored on the last ${read.points} points: called ${read.calls} times, right ${read.right}`}>
                right {((read.right / read.calls) * 100).toFixed(0)}% of {read.calls}
              </span>
            )}
            <span className="smart-read__caret">{readOpen ? '▴' : '▾'}</span>
          </button>
          {readOpen && (
            <div className="smart-read__body">
              {read.reasons.map((r) => <div key={r}>{r}</div>)}
              {read.watch && (
                <div className="smart-read__watch">
                  Watch: {read.watch.kind} {fmtP(read.watch.price)} ({read.watch.kind === 'support' ? 'S' : 'R'}{read.watch.touches}) is {fmtP(read.watch.distance)} away
                </div>
              )}
              <div className="smart-read__muted">Typical {aheadLabel} move ±{fmtP(read.move)}. {read.lean ? `Strength ${Math.abs(read.score)} of 5.` : 'The checks disagree, so it makes no call.'}{words?.[2] === 'asian' ? ' Asians: scored on the last tick against the average of the contract’s ticks.' : words?.[2] === 'runs' ? ' Only Ups/Downs: scored as right only when every tick goes the called way, so expect a low rate; compare it with break-even, not 50%.' : ''} Follows the duration in the trade panel.</div>
              <div className="smart-read__muted">Scored on the last {read.points} {readSetup && 'useTicks' in readSetup && readSetup.useTicks ? 'ticks' : 'candles'}: right {read.right} of {read.calls} calls. It re-reads on every price update. {breakEven ? `At today's payout you need ${(breakEven * 100).toFixed(1)}% to break even.` : 'After Deriv\'s payout you need more than 50% to make money.'} A random market gives no guaranteed edge.</div>
            </div>
          )}
        </div>
      )}
      {drawMode && (
        <div className="draw-hint">
          {drawMode === 'h' ? 'Click the chart to place a horizontal line' : pendingPoint.current ? 'Click the second point' : 'Click the first point of the trend line'}
          <button onClick={() => { setDrawMode(null); pendingPoint.current = null; }}>Cancel</button>
        </div>
      )}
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
            <option key={v} value={v} disabled={v === 0 && barKind}>{l}</option>
          ))}
        </select>
        <button onClick={fullscreen} title={phone ? (chartMax ? 'Restore' : 'Maximize chart') : 'Fullscreen'}
          aria-label={phone ? (chartMax ? 'Restore chart' : 'Maximize chart') : 'Fullscreen'} aria-pressed={phone ? chartMax : undefined}>
          {phone && chartMax ? '⤡' : '⤢'}
        </button>
      </div>
      <div className="chart-tools">
        <button className={`tool ${menu === 'ind' ? 'on' : ''}`} title="Indicators" aria-label="Indicators" onClick={() => setMenu(menu === 'ind' ? null : 'ind')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3 17l5-6 4 3 7-9" /><path d="M3 21h18" /></svg>
        </button>
        <button className={`tool ${menu === 'draw' || drawMode ? 'on' : ''}`} title="Drawing tools" aria-label="Drawing tools" onClick={() => setMenu(menu === 'draw' ? null : 'draw')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4z" /><path d="M14 6l3 3" /></svg>
        </button>
        <button className={`tool ${kind === 'area' ? 'on' : ''}`} title="Area chart" aria-label="Area chart" onClick={() => setKind('area')}><IconArea /></button>
        <button className={`tool ${kind === 'candles' ? 'on' : ''}`} title="Candles" aria-label="Candles" onClick={() => setKind('candles')}><IconCandle /></button>
        <button className={`tool ${kind === 'hollow' ? 'on' : ''}`} title="Hollow candles" aria-label="Hollow candles" onClick={() => setKind('hollow')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 3v4M8 15v6M16 3v6M16 17v4" /><rect x="5.5" y="7" width="5" height="8" rx="1" /><rect x="13.5" y="9" width="5" height="8" rx="1" fill="currentColor" /></svg>
        </button>
        <button className={`tool ${kind === 'ohlc' ? 'on' : ''}`} title="OHLC bars" aria-label="OHLC bars" onClick={() => setKind('ohlc')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M8 4v15M5 8h3M8 15h3M16 6v14M13 10h3M16 17h3" /></svg>
        </button>
      </div>
      {menu === 'ind' && (
        <div className="chart-menu" role="menu">
          <div className="chart-menu__title">Indicators</div>
          {([['sma', 'Moving average (20)'], ['ema', 'EMA (50)'], ['bb', 'Bollinger bands (20, 2)'], ['rsi', 'RSI (14)']] as [keyof Studies, string][]).map(([k, l]) => (
            <label key={k}><input type="checkbox" checked={studies[k]} onChange={() => toggle(k)} /> {l}</label>
          ))}
          <div className="chart-menu__title">Smart (automatic)</div>
          <label><input type="checkbox" checked={studies.sr} onChange={() => toggle('sr')} /> Support / resistance</label>
          <label><input type="checkbox" checked={studies.channel} onChange={() => toggle('channel')} /> Trend channel</label>
          <label><input type="checkbox" checked={studies.read} onChange={() => toggle('read')} /> Smart read (Higher / Lower)</label>
        </div>
      )}
      {menu === 'draw' && (
        <div className="chart-menu" role="menu">
          <div className="chart-menu__title">Draw</div>
          <button onClick={() => { setDrawMode('h'); setMenu(null); }}>Horizontal line</button>
          <button onClick={() => { setDrawMode('t'); pendingPoint.current = null; setMenu(null); }}>Trend line</button>
          <button disabled={!drawings.length} onClick={() => { saveDrawings([]); setMenu(null); }}>Clear drawings ({drawings.length})</button>
        </div>
      )}
      <div className="zoom">
        <button onClick={() => zoom(1.4)} aria-label="Zoom out">−</button>
        <button onClick={() => { chart.current?.timeScale().resetTimeScale(); chart.current?.timeScale().scrollToRealTime(); }} aria-label="Reset view">◎</button>
        <button onClick={() => zoom(0.7)} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}
