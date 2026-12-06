import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  createChart, ColorType, LineStyle, CrosshairMode,
  type IChartApi, type ISeriesApi, type IPriceLine, type UTCTimestamp, type SeriesMarker, type Time,
} from 'lightweight-charts';
import { setParams, toast, useApp, type Contract } from '../store';
import { quickBuyFromProposal, sellContract, updateContractLimits, useContractRows, useIsMobile, useTradeType } from '../hooks';
import { fetchContractSnapshot, requestCancelPendingOrder, requestCreatePendingOrder } from '../controller';
import { ChoiceBarrierField, DigitField, DurationField, OffsetBarrierField, PendingEntryFields, RangeChips, RiskFields, StakeField } from './TradePanel';
import { IconArea, IconCandle } from './Icons';
import { lastDigit, pipDecimals } from '../lib/markets';
import { formatDur, UNIT_SECONDS } from '../lib/tradeTypes';
import {
  clampMultiplierLimitUsd,
  classifyPendingOrderType,
  computeLimitProgress,
  computeRiskReward,
  formatBarrierOffset,
  multiplierLimitUsdToPrice,
  parseBarrierTargetPrice,
  priceToMultiplierLimitUsd,
  type ChartKind,
} from '../lib/tradeFocus';
import { TradeZonesPrimitive, type ClosedTradeRayData } from './TradeZonesPrimitive';
import { bollinger, describeTrend, ema, rsi, sma, scoreSmartRead, smartRead, supportResistance, trendChannel } from '../lib/indicators';
import './ChartOverlays.css';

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

type Kind = ChartKind;
const BAR_KINDS: Kind[] = ['candles', 'hollow', 'ohlc'];
const isBarKind = (k: Kind) => BAR_KINDS.includes(k);
const QUICK_TFS: [number, string][] = [[0, '1t'], [60, '1m'], [300, '5m'], [900, '15m'], [3600, '1h']];
const INTERVALS: [number, string][] = [
  [0, '1 tick'], [60, '1 min'], [120, '2 min'], [180, '3 min'], [300, '5 min'], [600, '10 min'], [900, '15 min'],
  [1800, '30 min'], [3600, '1 hour'], [7200, '2 hours'], [14400, '4 hours'], [28800, '8 hours'], [86400, '1 day'],
];

function isBullishContract(ct: string): boolean {
  return /^(CALL|MULTUP|ASIANU|TURBOSLONG|VANILLALONGCALL|RUNHIGH|TICKHIGH|ONETOUCH)/i.test(ct);
}
function isBearishContract(ct: string): boolean {
  return /^(PUT|MULTDOWN|ASIAND|TURBOSSHORT|VANILLALONGPUT|RUNLOW|TICKLOW|NOTOUCH)/i.test(ct);
}
function shortContractTag(c: Contract): string {
  const ct = String(c.contract_type || '').toUpperCase();
  if (ct === 'MULTUP') return `MULT↑${c.multiplier ? ` x${c.multiplier}` : ''}`;
  if (ct === 'MULTDOWN') return `MULT↓${c.multiplier ? ` x${c.multiplier}` : ''}`;
  if (ct === 'CALL' || ct === 'CALLE') return 'RISE';
  if (ct === 'PUT' || ct === 'PUTE') return 'FALL';
  if (ct === 'ASIANU') return 'ASIAN↑';
  if (ct === 'ASIAND') return 'ASIAN↓';
  if (ct === 'DIGITOVER') return `OVER${c.barrier ? `@${c.barrier}` : ''}`;
  if (ct === 'DIGITUNDER') return `UNDER${c.barrier ? `@${c.barrier}` : ''}`;
  if (ct === 'DIGITEVEN') return 'EVEN';
  if (ct === 'DIGITODD') return 'ODD';
  return ct;
}
function fmtHudTimer(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}m ${String(r).padStart(2, '0')}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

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
  const zonesPrim = useRef<TradeZonesPrimitive | null>(null);
  const zonesSeries = useRef<ISeriesApi<any> | null>(null);
  const activeLimitPrices = useRef<number[]>([]);
  const seriesSyncRef = useRef<{ key: string; len: number; lastTime: number }>({ key: '', len: 0, lastTime: 0 });
  // Phones: S/R levels stay as lines but drop their axis tags, which stack over the live price.
  const phone = useIsMobile();
  const [studies, setStudies] = useState<Studies>(() => ({ ...NO_STUDIES, ...loadPref<Partial<Studies>>('ldt_chart_studies', {}) }));
  const [menu, setMenu] = useState<null | 'ind' | 'draw'>(null);
  const [drawMode, setDrawMode] = useState<null | 'h' | 't'>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [trendLabel, setTrendLabel] = useState<string | null>(null);
  const [fitLimits, setFitLimits] = useState(true);
  const [hudNow, setHudNow] = useState(() => Math.floor(Date.now() / 1000));
  const [hudClosing, setHudClosing] = useState(false);
  const [mobileOpenDrop, setMobileOpenDrop] = useState(false);
  const [hudExpandedMobile, setHudExpandedMobile] = useState(false);
  const [tighteningSl, setTighteningSl] = useState(false);
  const [fsSheetOpen, setFsSheetOpen] = useState(false);
  const kind = useApp((s) => s.chartKind);
  const interval = useApp((s) => s.chartInterval);
  const setKind = useApp((s) => s.setChartKind);
  const setIntervalSec = useApp((s) => s.setChartInterval);
  const selectedContractId = useApp((s) => s.selectedContractId);
  const focusContract = useApp((s) => s.focusContract);
  const setInspectedContractId = useApp((s) => s.setInspectedContractId);
  const v2Context = useApp((s) => s.v2Context);
  const symbols = useApp((s) => s.symbols);
  const currency = useApp((s) => s.currency);
  const embedded = useApp((s) => s.embedded);
  const chartMax = useApp((s) => s.chartMax);
  const setChartMax = useApp((s) => s.setChartMax);
  const mobileOneClickBar = useApp((s) => s.mobileOneClickBar);
  const setMobileOneClickBar = useApp((s) => s.setMobileOneClickBar);
  const hostOrdersSupported = useApp((s) => s.hostOrdersSupported);
  const pendingOrders = useApp((s) => s.pendingOrders);
  const positionRules = useApp((s) => s.positionRules);
  const orderMode = useApp((s) => s.orderMode);
  const pendingEntryPrice = useApp((s) => s.pendingEntryPrice);
  const setPendingEntryPrice = useApp((s) => s.setPendingEntryPrice);
  const pendingExpiryMin = useApp((s) => s.pendingExpiryMin);
  const previewDir = useApp((s) => s.previewDir);
  const [bars, setBars] = useState<{ time: number; open: number; high: number; low: number; close: number }[]>([]);
  const theme = useApp((s) => s.theme);
  const ticks = useApp((s) => s.ticks);
  const pip = useApp((s) => s.pip);
  const symbol = useApp((s) => s.symbol);
  const contracts = useApp((s) => s.contracts);
  const proposals = useApp((s) => s.proposals);
  const buying = useApp((s) => s.buying);
  const api = useApp((s) => s.api);
  const status = useApp((s) => s.status);
  const tt = useTradeType();
  const ttRows = useContractRows(tt);
  const panelIsTrade = useApp((s) => s.panel === 'trade');
  const params = useApp((s) => s.params);
  const decimals = pipDecimals(pip);
  const mode = useApp((s) => s.mode);

  type DragState = {
    kind: 'live-tp' | 'live-sl' | 'pre-tp' | 'pre-sl' | 'pre-entry' | 'pre-barrier';
    price: number;
    usd?: number;
    contractId?: number;
    y: number;
  };
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<{
    kind: DragState['kind'];
    contractId?: number;
    entrySpot: number;
    stake: number;
    multiplier: number;
    commission: number;
    isDown: boolean;
    pointerId: number;
  } | null>(null);
  const [handleYs, setHandleYs] = useState<Record<string, number>>({});
  // Tick data can't be drawn as bars: 1 tick is greyed out for those kinds, and an old
  // saved "1 tick" falls back to 1-minute bars (the menu shows that, see below).
  const barKind = isBarKind(kind);
  const gran = barKind && interval === 0 ? 60 : interval;
  useEffect(() => {
    if (barKind && interval === 0) setIntervalSec(60, false);
  }, [barKind, interval, setIntervalSec]);
  const activeSeries = () =>
    kind === 'area' ? area.current : kind === 'hollow' ? hollow.current : kind === 'ohlc' ? ohlc.current : candles.current;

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
      zonesPrim.current = null;
      zonesSeries.current = null;
      seriesSyncRef.current = { key: '', len: 0, lastTime: 0 };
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
  }, [gran, api, status, symbol]);

  // draw (incremental update on live tick/candle appends to avoid pan/zoom jitter)
  useEffect(() => {
    if (!area.current || !candles.current || !hollow.current || !ohlc.current) return;
    const syncKey = `${symbol}|${kind}|${gran}|${theme}`;
    const prev = seriesSyncRef.current;
    const isAreaTick = kind === 'area' && gran === 0;
    const isAreaBar = kind === 'area' && gran > 0;
    const len = isAreaTick ? ticks.length : bars.length;
    const lastTime = isAreaTick ? (ticks[len - 1]?.time ?? 0) : (bars[len - 1]?.time ?? 0);

    const canIncremental =
      prev.key === syncKey &&
      prev.len > 0 &&
      len > 0 &&
      (len === prev.len || len === prev.len + 1) &&
      lastTime >= prev.lastTime;

    if (canIncremental) {
      if (isAreaTick) {
        const t = ticks[len - 1];
        area.current.update({ time: t.time as UTCTimestamp, value: t.quote });
      } else if (isAreaBar) {
        const b = bars[len - 1];
        area.current.update({ time: b.time as UTCTimestamp, value: b.close });
      } else {
        const b = bars[len - 1];
        const pt = { ...b, time: b.time as UTCTimestamp };
        if (kind === 'candles') candles.current.update(pt);
        else if (kind === 'hollow') hollow.current.update(pt);
        else ohlc.current.update(pt);
      }
      seriesSyncRef.current = { key: syncKey, len, lastTime };
      return;
    }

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
    seriesSyncRef.current = { key: syncKey, len, lastTime };
  }, [ticks, bars, kind, gran, theme, symbol]);

  useEffect(() => {
    chart.current?.timeScale().scrollToRealTime();
  }, [symbol, kind, gran]);

  const lastQuote = ticks.length ? ticks[ticks.length - 1].quote : undefined;

  // All open positions across any symbol (drives the top quick-tab strip)
  const allOpen = useMemo(
    () =>
      Object.values(contracts)
        .filter((c) => c.status === 'open' && !c.is_sold)
        .sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0)),
    [contracts],
  );

  // contract overlays: Entry, TP, SL, Stop-Out, Barriers, Asian Avg, Shaded Zones & Closed Rays
  const mine = useMemo(() => Object.values(contracts).filter((c) => c.underlying === symbol), [contracts, symbol]);
  const openOnSymbol = useMemo(
    () => mine.filter((c) => c.status === 'open' && !c.is_sold).sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0)),
    [mine],
  );
  const focusedContract = useMemo(() => {
    if (openOnSymbol.length === 0) return null;
    if (selectedContractId != null) {
      const match = openOnSymbol.find((c) => c.contract_id === selectedContractId);
      if (match) return match;
    }
    return openOnSymbol[0];
  }, [openOnSymbol, selectedContractId]);

  const symbolPendingOrders = useMemo(
    () => pendingOrders.filter((o) => o.symbol === symbol && o.status === 'active'),
    [pendingOrders, symbol],
  );

  // Derived handle metadata for draggable TP/SL/Entry controls on the chart
  const handleModel = useMemo(() => {
    const focusedIsMult = Boolean(focusedContract && /^MULT(UP|DOWN)$/i.test(focusedContract.contract_type) && focusedContract.entry_spot);
    if (focusedIsMult && focusedContract && focusedContract.entry_spot && !(panelIsTrade && tt.id === 'multiplier' && orderMode === 'pending')) {
      const isDown = /^MULTDOWN$/i.test(focusedContract.contract_type);
      const lim = computeLimitProgress(focusedContract);
      const entrySpot = focusedContract.entry_spot;
      const stake = focusedContract.buy_price || 1;
      const multiplier = focusedContract.multiplier || params.multiplier || 100;
      const commission = Math.abs(focusedContract.commission ?? 0);
      const tpPrice =
        dragState?.kind === 'live-tp' && dragState.contractId === focusedContract.contract_id
          ? dragState.price
          : lim.tpPrice;
      const slPrice =
        dragState?.kind === 'live-sl' && dragState.contractId === focusedContract.contract_id
          ? dragState.price
          : lim.slPrice;
      const tpUsd =
        dragState?.kind === 'live-tp' && dragState.usd != null ? dragState.usd : lim.tpAmount;
      const slUsd =
        dragState?.kind === 'live-sl' && dragState.usd != null ? dragState.usd : lim.slAmount;
      return {
        mode: 'live' as const,
        contract: focusedContract,
        entrySpot,
        stake,
        multiplier,
        commission,
        isDown,
        tpPrice,
        slPrice,
        tpUsd,
        slUsd,
        rr: computeRiskReward(tpUsd, slUsd),
      };
    }

    if ((panelIsTrade || chartMax) && tt.id === 'multiplier') {
      const isPending = orderMode === 'pending';
      const isDown = previewDir === 'down';
      const entrySpot =
        dragState?.kind === 'pre-entry'
          ? dragState.price
          : isPending && pendingEntryPrice
            ? pendingEntryPrice
            : lastQuote;
      if (entrySpot && entrySpot > 0) {
        const stake = params.stake;
        const multiplier = params.multiplier;
        const commission = Math.abs(proposals[isDown ? 'down' : 'up']?.commission ?? proposals.up?.commission ?? 0);
        const tpPrice =
          dragState?.kind === 'pre-tp'
            ? dragState.price
            : params.tpOn && params.tp > 0
              ? (multiplierLimitUsdToPrice({ kind: 'tp', usd: params.tp, entrySpot, stake, multiplier, commission, isDown }) ?? undefined)
              : undefined;
        const slPrice =
          dragState?.kind === 'pre-sl'
            ? dragState.price
            : params.slOn && params.sl > 0
              ? (multiplierLimitUsdToPrice({ kind: 'sl', usd: params.sl, entrySpot, stake, multiplier, commission, isDown }) ?? undefined)
              : undefined;
        const tpUsd = dragState?.kind === 'pre-tp' && dragState.usd != null ? dragState.usd : params.tpOn ? params.tp : undefined;
        const slUsd = dragState?.kind === 'pre-sl' && dragState.usd != null ? dragState.usd : params.slOn ? params.sl : undefined;
        return {
          mode: isPending ? ('pending-preview' as const) : ('preview' as const),
          entrySpot,
          stake,
          multiplier,
          commission,
          isDown,
          tpPrice,
          slPrice,
          tpUsd,
          slUsd,
          rr: computeRiskReward(tpUsd, slUsd),
        };
      }
    }
    return null;
  }, [focusedContract, panelIsTrade, chartMax, tt.id, orderMode, previewDir, pendingEntryPrice, lastQuote, params.stake, params.multiplier, params.tpOn, params.tp, params.slOn, params.sl, proposals, dragState]);

  const liveBarrier = mine.some((c) => c.status === 'open' && !c.is_sold && (c.barrier || c.high_barrier || c.low_barrier));
  const preBarrierPrice = useMemo(() => {
    if (liveBarrier || lastQuote == null || (!panelIsTrade && !chartMax)) return null;
    if (tt.barrier !== 'offset') return null;
    if (dragState?.kind === 'pre-barrier') return dragState.price;
    return parseBarrierTargetPrice(params.barrierOffset, lastQuote);
  }, [liveBarrier, lastQuote, panelIsTrade, chartMax, tt.barrier, dragState, params.barrierOffset]);

  useEffect(() => {
    if (!focusedContract) return;
    const id = window.setInterval(() => setHudNow(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [focusedContract]);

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
    const add = (
      price: number | string | undefined,
      color: string,
      title: string,
      style = LineStyle.Dashed,
      width: 1 | 2 = 1,
    ) => {
      const p = Number(price);
      if (!Number.isFinite(p)) return;
      lines.current.push(
        series.createPriceLine({ price: p, color, lineWidth: width, lineStyle: style, axisLabelVisible: true, title }),
      );
    };

    // Attach or move TradeZonesPrimitive onto the active series
    if (zonesSeries.current !== series) {
      if (zonesSeries.current && zonesPrim.current) {
        try {
          zonesSeries.current.detachPrimitive(zonesPrim.current);
        } catch {
          /* previous series removed */
        }
      }
      const prim = new TradeZonesPrimitive();
      series.attachPrimitive(prim);
      zonesPrim.current = prim;
      zonesSeries.current = series;
    }

    const fitPrices: number[] = [];
    const markers: SeriesMarker<Time>[] = [];
    const snap = (t: number) => (gran > 0 ? Math.floor(t / gran) * gran : t);
    const perBar = new Map<number, { w: number; l: number; net: number }>();
    const closedRays: ClosedTradeRayData[] = [];

    for (const c of mine) {
      const live = c.status === 'open' && !c.is_sold;
      const isPrimary = focusedContract?.contract_id === c.contract_id;
      if (live) {
        const bull = isBullishContract(c.contract_type);
        const bear = isBearishContract(c.contract_type);
        const entryColor = bull ? cssVar('--up') : bear ? cssVar('--down') : cssVar('--text-2');
        const pl = c.profit ?? 0;

        // 1. Entry Spot horizontal line
        if (c.entry_spot != null && Number.isFinite(c.entry_spot)) {
          const entryTitle = `${shortContractTag(c)} · Entry ${pl >= 0 ? '+' : ''}${pl.toFixed(2)}`;
          add(c.entry_spot, entryColor, isPrimary ? entryTitle : shortContractTag(c), LineStyle.Solid, isPrimary ? 2 : 1);
          if (isPrimary) fitPrices.push(c.entry_spot);
        }

        // 2. Multiplier / Accumulator TP, SL & Stop-Out lines
        const lim = computeLimitProgress(c);
        const dispTpPrice =
          isPrimary && dragState?.kind === 'live-tp' && dragState.contractId === c.contract_id
            ? dragState.price
            : lim.tpPrice;
        const dispTpAmt =
          isPrimary && dragState?.kind === 'live-tp' && dragState.usd != null
            ? dragState.usd
            : lim.tpAmount;
        const dispSlPrice =
          isPrimary && dragState?.kind === 'live-sl' && dragState.contractId === c.contract_id
            ? dragState.price
            : lim.slPrice;
        const dispSlAmt =
          isPrimary && dragState?.kind === 'live-sl' && dragState.usd != null
            ? dragState.usd
            : lim.slAmount;

        if (dispTpPrice != null) {
          add(
            dispTpPrice,
            cssVar('--up'),
            `TP${dispTpAmt != null ? ` +${dispTpAmt.toFixed(2)}` : ''}`,
            LineStyle.Dashed,
            isPrimary ? 2 : 1,
          );
          if (isPrimary) fitPrices.push(dispTpPrice);
        }
        if (dispSlPrice != null) {
          add(
            dispSlPrice,
            cssVar('--down'),
            `SL${dispSlAmt != null ? ` -${dispSlAmt.toFixed(2)}` : ''}`,
            LineStyle.Dashed,
            isPrimary ? 2 : 1,
          );
          if (isPrimary) fitPrices.push(dispSlPrice);
        }
        if (lim.stopOutPrice != null && isPrimary) {
          add(lim.stopOutPrice, '#f59e0b', 'LIQ', LineStyle.Dotted, 1);
        }

        // 3. Binary / Touch / Accumulator barrier lines
        if (c.barrier && !/DIGIT/.test(c.contract_type)) {
          const bp = Number(c.barrier);
          if (Number.isFinite(bp) && (c.entry_spot == null || Math.abs(bp - c.entry_spot) > 1e-9)) {
            add(bp, '#f59e0b', `Barrier ${c.barrier}`, LineStyle.Dashed, 2);
            if (isPrimary) fitPrices.push(bp);
          }
        }
        if (c.high_barrier) {
          add(c.high_barrier, cssVar('--accent'), 'High');
          if (isPrimary && Number.isFinite(Number(c.high_barrier))) fitPrices.push(Number(c.high_barrier));
        }
        if (c.low_barrier) {
          add(c.low_barrier, cssVar('--accent'), 'Low');
          if (isPrimary && Number.isFinite(Number(c.low_barrier))) fitPrices.push(Number(c.low_barrier));
        }

        // 4. Asian running average line
        if (/^ASIAN/i.test(c.contract_type) && c.tick_stream && c.tick_stream.length > 0) {
          const avg = c.tick_stream.reduce((a, t) => a + t.tick, 0) / c.tick_stream.length;
          add(avg, '#f59e0b', 'Asian Avg', LineStyle.Dashed, 1);
        }
      }

      if (c.entry_tick_time && (!barKind || live)) {
        markers.push({
          time: snap(c.entry_tick_time) as UTCTimestamp,
          position: 'inBar',
          color: live ? cssVar('--accent') : cssVar('--text'),
          shape: 'circle',
          text: live ? shortContractTag(c) : '',
        });
      }

      if (c.exit_tick_time && !live) {
        const won = (c.profit ?? 0) >= 0;
        if (c.entry_tick_time && c.entry_spot != null && c.exit_tick != null && closedRays.length < 15) {
          closedRays.push({
            entryTime: snap(c.entry_tick_time),
            entrySpot: c.entry_spot,
            exitTime: snap(c.exit_tick_time),
            exitSpot: c.exit_tick,
            won,
          });
        }
        if (barKind) {
          const t = snap(c.exit_tick_time);
          const b = perBar.get(t) || { w: 0, l: 0, net: 0 };
          if (won) b.w++;
          else b.l++;
          b.net += c.profit ?? 0;
          perBar.set(t, b);
        } else {
          markers.push({
            time: snap(c.exit_tick_time) as UTCTimestamp,
            position: won ? 'aboveBar' : 'belowBar',
            color: won ? cssVar('--up') : cssVar('--down'),
            shape: won ? 'arrowDown' : 'arrowUp',
            text: `${won ? '+' : ''}${(c.profit ?? 0).toFixed(2)}`,
          });
        }
      }
    }

    // Pre-trade / Pending-entry dashed preview lines
    if (handleModel && handleModel.mode !== 'live') {
      if (handleModel.mode === 'pending-preview') {
        add(handleModel.entrySpot, '#f59e0b', 'ENTRY', LineStyle.Dashed, 2);
        fitPrices.push(handleModel.entrySpot);
      }
      if (handleModel.tpPrice != null) {
        add(
          handleModel.tpPrice,
          cssVar('--up'),
          `TP${handleModel.tpUsd != null ? ` +${handleModel.tpUsd.toFixed(2)}` : ''}`,
          LineStyle.Dashed,
          1,
        );
        fitPrices.push(handleModel.tpPrice);
      }
      if (handleModel.slPrice != null) {
        add(
          handleModel.slPrice,
          cssVar('--down'),
          `SL${handleModel.slUsd != null ? ` -${handleModel.slUsd.toFixed(2)}` : ''}`,
          LineStyle.Dashed,
          1,
        );
        fitPrices.push(handleModel.slPrice);
      }
    }

    // Active server-side pending entry order price lines
    for (const po of symbolPendingOrders) {
      const col = po.order_type.startsWith('BUY') ? '#38bdf8' : '#f59e0b';
      add(po.target_price, col, po.order_type.replace('_', ' '), LineStyle.Dashed, 1);
      fitPrices.push(po.target_price);
    }

    // Update canvas primitive (shaded TP/SL/P&L zones, Preview, Pending orders, Closed rays)
    if (zonesPrim.current) {
      const previewZone =
        handleModel && handleModel.mode !== 'live'
          ? {
              entrySpot: handleModel.entrySpot,
              tpPrice: handleModel.tpPrice,
              slPrice: handleModel.slPrice,
              isPending: handleModel.mode === 'pending-preview',
            }
          : null;
      const pendingOverlay = symbolPendingOrders.map((po) => ({
        id: po.id,
        targetPrice: po.target_price,
        orderType: po.order_type,
      }));
      if (focusedContract && focusedContract.entry_spot != null && handleModel?.mode !== 'pending-preview') {
        const lim = computeLimitProgress(focusedContract);
        zonesPrim.current.setData({
          active: {
            entryTime: focusedContract.entry_tick_time ? snap(focusedContract.entry_tick_time) : undefined,
            entrySpot: focusedContract.entry_spot,
            currentSpot: focusedContract.current_spot ?? lastQuote,
            tpPrice:
              dragState?.kind === 'live-tp' && dragState.contractId === focusedContract.contract_id
                ? dragState.price
                : lim.tpPrice,
            slPrice:
              dragState?.kind === 'live-sl' && dragState.contractId === focusedContract.contract_id
                ? dragState.price
                : lim.slPrice,
            stopOutPrice: lim.stopOutPrice,
            dateExpiry:
              focusedContract.date_expiry &&
              !/^MULT/i.test(focusedContract.contract_type) &&
              focusedContract.date_expiry - hudNow < 365 * 86400
                ? snap(focusedContract.date_expiry)
                : undefined,
            isInProfit: lim.isInProfit,
          },
          closedRays,
          preview: previewZone,
          pendingOrders: pendingOverlay,
        });
      } else {
        zonesPrim.current.setData({
          active: null,
          closedRays,
          preview: previewZone,
          pendingOrders: pendingOverlay,
        });
      }
    }

    activeLimitPrices.current = fitLimits ? fitPrices : [];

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
    if (tt.id === 'accumulator' && openOnSymbol.length === 0) {
      const d = proposals.buy?.details;
      if (d?.high_barrier) add(d.high_barrier, cssVar('--accent'), '');
      if (d?.low_barrier) add(d.low_barrier, cssVar('--accent'), '');
    }
    markers.sort((a, b) => (a.time as number) - (b.time as number));
    const first = gran === 0 ? useApp.getState().ticks[0]?.time ?? 0 : bars[0]?.time ?? 0;
    series.setMarkers(markers.filter((m) => (m.time as number) >= first));
    series.applyOptions({
      autoscaleInfoProvider: (orig: () => any) => {
        const r = orig();
        const ps = [...pre.current.prices, ...activeLimitPrices.current];
        if (!r?.priceRange || !ps.length) return r;
        return {
          ...r,
          priceRange: {
            minValue: Math.min(r.priceRange.minValue, ...ps),
            maxValue: Math.max(r.priceRange.maxValue, ...ps),
          },
        };
      },
    });
  }, [mine, focusedContract, openOnSymbol.length, kind, theme, proposals, tt.id, ticks.length > 0, bars.length > 0, gran, barKind, fitLimits, lastQuote, handleModel, symbolPendingOrders, dragState]);

  // ── Compute Y pixel coordinates for draggable chart handle pills ───────────
  const computeHandleYs = useCallback(() => {
    const srs = activeSeries();
    if (!srs) {
      setHandleYs({});
      return;
    }
    const next: Record<string, number> = {};
    if (handleModel) {
      if (handleModel.tpPrice != null) {
        const y = srs.priceToCoordinate(handleModel.tpPrice);
        if (y != null && Number.isFinite(y)) next.tp = y;
      }
      if (handleModel.slPrice != null) {
        const y = srs.priceToCoordinate(handleModel.slPrice);
        if (y != null && Number.isFinite(y)) next.sl = y;
      }
      if (handleModel.mode === 'pending-preview') {
        const y = srs.priceToCoordinate(handleModel.entrySpot);
        if (y != null && Number.isFinite(y)) next.entry = y;
      }
    }
    if (preBarrierPrice != null && Number.isFinite(preBarrierPrice) && preBarrierPrice > 0) {
      const y = srs.priceToCoordinate(preBarrierPrice);
      if (y != null && Number.isFinite(y)) next.barrier = y;
    }
    for (const po of symbolPendingOrders) {
      const y = srs.priceToCoordinate(po.target_price);
      if (y != null && Number.isFinite(y)) next[`po_${po.id}`] = y;
    }
    setHandleYs(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handleModel, preBarrierPrice, symbolPendingOrders, kind, gran, theme]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(computeHandleYs);
    return () => window.cancelAnimationFrame(raf);
  }, [computeHandleYs, ticks, bars, dragState]);

  useEffect(() => {
    const c = chart.current;
    const el = host.current;
    if (!c || !el) return;
    const ts = c.timeScale();
    const onRange = () => computeHandleYs();
    ts.subscribeVisibleLogicalRangeChange(onRange);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(onRange) : null;
    ro?.observe(el);
    return () => {
      ts.unsubscribeVisibleLogicalRangeChange(onRange);
      ro?.disconnect();
    };
  }, [computeHandleYs, theme]);

  const startDragHandle = (
    e: ReactPointerEvent<HTMLDivElement>,
    kindDrag: DragState['kind'],
    initialPrice: number,
  ) => {
    if ((kindDrag !== 'pre-barrier' && !handleModel) || !host.current) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    chart.current?.applyOptions({ handleScroll: false, handleScale: false });
    const rect = host.current.getBoundingClientRect();
    dragRef.current = {
      kind: kindDrag,
      contractId: handleModel?.mode === 'live' ? handleModel.contract.contract_id : undefined,
      entrySpot: kindDrag === 'pre-barrier' ? (lastQuote ?? initialPrice) : handleModel!.entrySpot,
      stake: handleModel?.stake ?? 0,
      multiplier: handleModel?.multiplier ?? 1,
      commission: handleModel?.commission ?? 0,
      isDown: handleModel?.isDown ?? false,
      pointerId: e.pointerId,
    };
    setDragState({
      kind: kindDrag,
      price: initialPrice,
      contractId: handleModel?.mode === 'live' ? handleModel.contract.contract_id : undefined,
      y: e.clientY - rect.top,
    });
  };

  const moveDragHandle = (e: ReactPointerEvent<HTMLDivElement>) => {
    const info = dragRef.current;
    const srs = activeSeries();
    if (!info || !srs || !host.current || info.pointerId !== e.pointerId) return;
    const rect = host.current.getBoundingClientRect();
    const localY = Math.max(8, Math.min(rect.height - 8, e.clientY - rect.top));
    const rawPrice = srs.coordinateToPrice(localY);
    if (rawPrice == null || !Number.isFinite(rawPrice) || rawPrice <= 0) return;

    if (info.kind === 'pre-entry' || info.kind === 'pre-barrier') {
      const snapped = Number(rawPrice.toFixed(decimals));
      setDragState({ kind: info.kind, price: snapped, y: localY });
      return;
    }

    const limitKind = info.kind === 'live-tp' || info.kind === 'pre-tp' ? 'tp' : 'sl';
    const rawUsd = priceToMultiplierLimitUsd({
      kind: limitKind,
      targetPrice: rawPrice,
      entrySpot: info.entrySpot,
      stake: info.stake,
      multiplier: info.multiplier,
      commission: info.commission,
      isDown: info.isDown,
    });
    if (rawUsd == null) return;
    const clampedUsd = clampMultiplierLimitUsd({
      kind: limitKind,
      usd: rawUsd,
      stake: info.stake,
      commission: info.commission,
    });
    const clampedPrice =
      multiplierLimitUsdToPrice({
        kind: limitKind,
        usd: clampedUsd,
        entrySpot: info.entrySpot,
        stake: info.stake,
        multiplier: info.multiplier,
        commission: info.commission,
        isDown: info.isDown,
      }) ?? rawPrice;
    setDragState({
      kind: info.kind,
      price: clampedPrice,
      usd: clampedUsd,
      contractId: info.contractId,
      y: localY,
    });
  };

  const endDragHandle = async (e: ReactPointerEvent<HTMLDivElement>) => {
    const info = dragRef.current;
    if (!info || info.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    chart.current?.applyOptions({ handleScroll: true, handleScale: true });
    const latest = dragState;
    dragRef.current = null;
    setDragState(null);
    if (!latest) return;

    if (info.kind === 'pre-barrier') {
      const base = lastQuote ?? info.entrySpot;
      setParams({ barrierOffset: formatBarrierOffset(latest.price - base, decimals) });
      return;
    }
    if (info.kind === 'pre-entry') {
      setPendingEntryPrice(Number(latest.price.toFixed(decimals)));
      return;
    }
    if (info.kind === 'pre-tp' && latest.usd != null) {
      setParams({ tpOn: true, tp: latest.usd });
      return;
    }
    if (info.kind === 'pre-sl' && latest.usd != null) {
      setParams({ slOn: true, sl: latest.usd });
      return;
    }
    if (info.kind === 'live-tp' && info.contractId != null && latest.usd != null) {
      const res = await updateContractLimits(info.contractId, { take_profit: latest.usd });
      if (res.ok) void fetchContractSnapshot(info.contractId);
      return;
    }
    if (info.kind === 'live-sl' && info.contractId != null && latest.usd != null) {
      const res = await updateContractLimits(info.contractId, { stop_loss: latest.usd });
      if (res.ok) void fetchContractSnapshot(info.contractId);
    }
  };

  // ── Pre-trade barrier preview (Higher/Lower, Touch, Vanillas strike, Turbos) ──
  // Relative barriers ("+0.50") follow the live spot, so the line moves with price, the way the
  // contract would be struck if bought now. Hidden while a contract on this market shows its own.
  const pre = useRef<{ series: ISeriesApi<any> | null; lines: IPriceLine[]; prices: number[] }>({ series: null, lines: [], prices: [] });
  useEffect(() => {
    const series = activeSeries();
    const accent = cssVar('--accent');
    const want: { price: number; title: string; color: string }[] = [];
    if (series && !liveBarrier && lastQuote != null && (panelIsTrade || chartMax)) {
      if (tt.barrier === 'offset' && preBarrierPrice != null) {
        const offLabel =
          dragState?.kind === 'pre-barrier'
            ? formatBarrierOffset(preBarrierPrice - lastQuote, decimals)
            : params.barrierOffset.trim();
        want.push({
          price: preBarrierPrice,
          title: offLabel ? `Barrier ${offLabel}` : 'Barrier',
          color: '#f59e0b',
        });
      }
      if (tt.barrier === 'choices') {
        const p = parseBarrierTargetPrice(params.barrierChoice, lastQuote);
        if (p != null) want.push({ price: p, title: tt.id === 'vanillas' ? 'Strike' : 'Barrier', color: accent });
      }
      if (tt.barrier === 'payout_per_point') {
        for (const sd of tt.sides) {
          const b = Number(proposals[sd.key]?.details?.barrier);
          if (Number.isFinite(b) && b > 0) want.push({ price: b, title: sd.label, color: accent });
        }
      }
    }
    const ok = want.filter((w) => Number.isFinite(w.price) && w.price > 0);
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
      cur.lines = series ? ok.map((w) => series.createPriceLine({ price: w.price, color: w.color, lineWidth: 2, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: w.title })) : [];
      // Turbos & far barriers: stretch the price scale so the line stays on screen.
      series?.applyOptions({
        autoscaleInfoProvider: (orig: () => any) => {
          const r = orig();
          const ps = [...pre.current.prices, ...activeLimitPrices.current];
          if (!r?.priceRange || !ps.length) return r;
          return { ...r, priceRange: { minValue: Math.min(r.priceRange.minValue, ...ps), maxValue: Math.max(r.priceRange.maxValue, ...ps) } };
        },
      });
      cur.series = series;
    } else {
      cur.lines.forEach((l, i) => l.applyOptions({ price: ok[i].price, title: ok[i].title, color: ok[i].color }));
    }
  }, [lastQuote, params.barrierOffset, params.barrierChoice, tt, liveBarrier, proposals, kind, theme, panelIsTrade, chartMax, dragState, decimals, preBarrierPrice]);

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
  const fullscreen = () => {
    if (phone || embedded) {
      setChartMax(!chartMax);
      return;
    }
    if (document.fullscreenElement) void document.exitFullscreen();
    else void wrap.current?.requestFullscreen?.();
  };

  const handleTightenSlMin = async () => {
    if (!focusedContract || !/^MULT/i.test(focusedContract.contract_type)) return;
    const minSl = clampMultiplierLimitUsd({
      kind: 'sl',
      usd: Math.abs(focusedContract.commission ?? 0) + 0.05,
      stake: focusedContract.buy_price || 1,
      commission: focusedContract.commission,
    });
    setTighteningSl(true);
    const res = await updateContractLimits(focusedContract.contract_id, { stop_loss: minSl });
    if (res.ok) void fetchContractSnapshot(focusedContract.contract_id);
    setTighteningSl(false);
  };

  const focusedRule = focusedContract ? positionRules[String(focusedContract.contract_id)] : undefined;

  const hasOpenDigit = openOnSymbol.some((c) => /DIGIT/i.test(c.contract_type));
  const showTape = tt.group === 'Digit based' || hasOpenDigit;
  const tape = showTape ? ticks.slice(-10).map((t) => lastDigit(t.quote, decimals)) : [];
  const empty = gran === 0 ? ticks.length === 0 : bars.length === 0;
  const symName = (sym: string) =>
    symbols.find((s) => s.underlying_symbol === sym)?.underlying_symbol_name || sym;

  const hudLimits = focusedContract ? computeLimitProgress(focusedContract) : null;
  const hudV2 = focusedContract ? v2Context?.tradesByContractId?.[String(focusedContract.contract_id)] : undefined;
  const hudPl = focusedContract?.profit ?? 0;
  const hudStake = focusedContract?.buy_price ?? 0;
  const hudRoi = hudStake > 0 ? (hudPl / hudStake) * 100 : 0;
  const hudBull = focusedContract ? isBullishContract(focusedContract.contract_type) : false;
  const hudTime = (() => {
    if (!focusedContract) return null;
    if (focusedContract.tick_count != null) {
      return `${focusedContract.tick_passed ?? 0}/${focusedContract.tick_count} ticks`;
    }
    const hasRealExpiry =
      focusedContract.date_expiry &&
      !/^MULT/i.test(focusedContract.contract_type) &&
      focusedContract.date_expiry - hudNow < 365 * 86400;
    if (hasRealExpiry && focusedContract.date_expiry) {
      return `${fmtHudTimer(focusedContract.date_expiry - hudNow)} left`;
    }
    if (focusedContract.date_start) {
      return `Open ${fmtHudTimer(hudNow - focusedContract.date_start)}`;
    }
    return null;
  })();

  return (
    <div className={`chart-wrap${studies.rsi ? ' has-rsi' : ''}${mobileOneClickBar ? ' has-oneclick' : ''}`} ref={wrap}>
      <div className={`chart-host${studies.rsi ? ' with-rsi' : ''}`} ref={host} />
      {studies.rsi && <div className="rsi-host" ref={rsiHost} aria-label="RSI 14" />}

      {/* Draggable TP / SL / Entry Handle Overlay Layer */}
      <div className="ct-handles-layer" aria-hidden={false}>
        {handleModel?.tpPrice != null && handleYs.tp != null && (
          <div
            role="slider"
            aria-label="Drag Take Profit level"
            aria-valuenow={handleModel.tpPrice}
            tabIndex={0}
            className={`ct-drag-pill ct-drag-pill--tp${dragState?.kind === 'live-tp' || dragState?.kind === 'pre-tp' ? ' is-dragging' : ''}`}
            style={{ top: `${handleYs.tp}px` }}
            onPointerDown={(e) =>
              startDragHandle(e, handleModel.mode === 'live' ? 'live-tp' : 'pre-tp', handleModel.tpPrice!)
            }
            onPointerMove={moveDragHandle}
            onPointerUp={endDragHandle}
            onPointerCancel={endDragHandle}
            title="Drag vertically to move Take Profit"
          >
            <span className="ct-drag-grip">⋮</span>
            <span>TP {handleModel.tpUsd != null ? `+${handleModel.tpUsd.toFixed(2)}` : fmtP(handleModel.tpPrice)}</span>
            {handleModel.rr != null && <span className="ct-drag-rr">1:{handleModel.rr}</span>}
          </div>
        )}

        {handleModel?.slPrice != null && handleYs.sl != null && (
          <div
            role="slider"
            aria-label="Drag Stop Loss level"
            aria-valuenow={handleModel.slPrice}
            tabIndex={0}
            className={`ct-drag-pill ct-drag-pill--sl${dragState?.kind === 'live-sl' || dragState?.kind === 'pre-sl' ? ' is-dragging' : ''}`}
            style={{ top: `${handleYs.sl}px` }}
            onPointerDown={(e) =>
              startDragHandle(e, handleModel.mode === 'live' ? 'live-sl' : 'pre-sl', handleModel.slPrice!)
            }
            onPointerMove={moveDragHandle}
            onPointerUp={endDragHandle}
            onPointerCancel={endDragHandle}
            title="Drag vertically to move Stop Loss"
          >
            <span className="ct-drag-grip">⋮</span>
            <span>SL {handleModel.slUsd != null ? `-${handleModel.slUsd.toFixed(2)}` : fmtP(handleModel.slPrice)}</span>
          </div>
        )}

        {handleModel?.mode === 'pending-preview' && handleYs.entry != null && (
          <div
            role="slider"
            aria-label="Drag Pending Entry Price"
            aria-valuenow={handleModel.entrySpot}
            tabIndex={0}
            className={`ct-drag-pill ct-drag-pill--entry${dragState?.kind === 'pre-entry' ? ' is-dragging' : ''}`}
            style={{ top: `${handleYs.entry}px` }}
            onPointerDown={(e) => startDragHandle(e, 'pre-entry', handleModel.entrySpot)}
            onPointerMove={moveDragHandle}
            onPointerUp={endDragHandle}
            onPointerCancel={endDragHandle}
            title="Drag vertically to move Pending Entry Price"
          >
            <span className="ct-drag-grip">⋮</span>
            <span>ENTRY @ {fmtP(handleModel.entrySpot)}</span>
          </div>
        )}

        {preBarrierPrice != null && handleYs.barrier != null && (
          <div
            role="slider"
            aria-label="Drag Barrier Offset"
            aria-valuenow={preBarrierPrice}
            tabIndex={0}
            className={`ct-drag-pill ct-drag-pill--barrier${dragState?.kind === 'pre-barrier' ? ' is-dragging' : ''}`}
            style={{ top: `${handleYs.barrier}px` }}
            onPointerDown={(e) => startDragHandle(e, 'pre-barrier', preBarrierPrice)}
            onPointerMove={moveDragHandle}
            onPointerUp={endDragHandle}
            onPointerCancel={endDragHandle}
            title="Drag vertically to adjust Barrier offset from spot"
          >
            <span className="ct-drag-grip">⋮</span>
            <span>
              BARRIER{' '}
              {dragState?.kind === 'pre-barrier' && lastQuote != null
                ? formatBarrierOffset(preBarrierPrice - lastQuote, decimals)
                : params.barrierOffset.trim() || fmtP(preBarrierPrice)}{' '}
              ({fmtP(preBarrierPrice)})
            </span>
          </div>
        )}

        {symbolPendingOrders.map((po) => {
          const y = handleYs[`po_${po.id}`];
          if (y == null) return null;
          return (
            <div
              key={po.id}
              className="ct-pending-pill"
              style={{ top: `${y}px` }}
              title={`${po.order_type.replace('_', ' ')} @ ${po.target_price} · ${po.stake} ${currency} x${po.multiplier}`}
            >
              <span>
                {po.order_type.replace('_', ' ')} @ {fmtP(po.target_price)} · {po.stake} {currency}
              </span>
              <button
                type="button"
                className="ct-pending-x"
                aria-label={`Cancel pending order ${po.order_type}`}
                onClick={(e) => {
                  e.stopPropagation();
                  requestCancelPendingOrder(po.id);
                  toast({ tone: 'info', title: 'Cancelling pending order…' }, 2000);
                }}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>

      {/* Open Positions Quick-Tab Strip (compact dropdown on mobile) */}
      {allOpen.length > 0 && !phone && (
        <div className="ct-open-strip" aria-label="Live open positions">
          {allOpen.map((c) => {
            const pl = c.profit ?? 0;
            const active =
              c.contract_id === focusedContract?.contract_id ||
              (!focusedContract && c.underlying === symbol);
            return (
              <button
                key={c.contract_id}
                className={`ct-open-pill${active ? ' is-active' : ''}`}
                onClick={() => focusContract(c, { forceTimeframe: true })}
                title={`Jump to ${symName(c.underlying)} (${shortContractTag(c)})`}
              >
                <span className={`ct-pill-dot ${pl >= 0 ? 'up' : 'down'}`} />
                <span>{symName(c.underlying)}</span>
                <span className="ct-pill-type">{shortContractTag(c)}</span>
                <span className={`num ${pl >= 0 ? 'up-t' : 'down-t'}`}>
                  {pl >= 0 ? '+' : ''}{pl.toFixed(2)}
                </span>
              </button>
            );
          })}
          {!focusedContract && (
            <span className="ct-open-hint">Click a live trade to focus</span>
          )}
        </div>
      )}

      {allOpen.length > 0 && phone && (
        <div className="ct-mobile-open-wrap">
          <button
            type="button"
            className="ct-open-pill is-active"
            onClick={() => setMobileOpenDrop((v) => !v)}
            aria-expanded={mobileOpenDrop}
          >
            <span className={`ct-pill-dot ${(focusedContract?.profit ?? allOpen[0].profit ?? 0) >= 0 ? 'up' : 'down'}`} />
            <span>{allOpen.length} Open</span>
            <span className="ct-pill-type">{symName((focusedContract ?? allOpen[0]).underlying)}</span>
            <span className={`num ${(focusedContract?.profit ?? allOpen[0].profit ?? 0) >= 0 ? 'up-t' : 'down-t'}`}>
              {(focusedContract?.profit ?? allOpen[0].profit ?? 0) >= 0 ? '+' : ''}
              {(focusedContract?.profit ?? allOpen[0].profit ?? 0).toFixed(2)}
            </span>
            <span>{mobileOpenDrop ? '▴' : '▾'}</span>
          </button>
          {mobileOpenDrop && (
            <div className="ct-mobile-open-drop">
              {allOpen.map((c) => {
                const pl = c.profit ?? 0;
                const active = c.contract_id === focusedContract?.contract_id;
                return (
                  <button
                    key={c.contract_id}
                    type="button"
                    className={`ct-mobile-open-row${active ? ' is-active' : ''}`}
                    onClick={() => {
                      focusContract(c, { forceTimeframe: true });
                      setMobileOpenDrop(false);
                    }}
                  >
                    <span>{symName(c.underlying)} · {shortContractTag(c)}</span>
                    <b className={`num ${pl >= 0 ? 'up-t' : 'down-t'}`}>
                      {pl >= 0 ? '+' : ''}{pl.toFixed(2)}
                    </b>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Live Trade Context HUD (compact 32px ribbon on mobile, full card on desktop) */}
      {focusedContract && (
        <div
          className={`ct-trade-hud${phone ? ' is-mobile' : ''}${hudExpandedMobile ? ' is-expanded' : ''}`}
          aria-label="Active trade status"
        >
          <div
            className="ct-hud-row"
            onClick={() => phone && setHudExpandedMobile((v) => !v)}
          >
            <span className="ct-hud-left">
              <span className={`ct-hud-dir ${hudBull ? 'up' : 'down'}`}>
                {shortContractTag(focusedContract)}
              </span>
              <span className={`ct-hud-pl num ${hudPl >= 0 ? 'up-t' : 'down-t'}`}>
                {hudPl >= 0 ? '+' : ''}{hudPl.toFixed(2)} {currency}
                {!phone && hudStake > 0 ? ` (${hudRoi >= 0 ? '+' : ''}${hudRoi.toFixed(1)}%)` : ''}
              </span>
              {focusedRule && (focusedRule.break_even_enabled || focusedRule.trailing_stop_enabled) && (
                <span className="ct-hud-rule-badge" title="Worker Auto-Protect Active">
                  {focusedRule.break_even_enabled ? (focusedRule.break_even_armed ? 'BE ARMED' : 'BE') : ''}
                  {focusedRule.break_even_enabled && focusedRule.trailing_stop_enabled ? '+' : ''}
                  {focusedRule.trailing_stop_enabled ? 'TRAIL' : ''}
                </span>
              )}
            </span>
            <span className="ct-hud-btns" onClick={(e) => e.stopPropagation()}>
              {phone && (
                <button
                  className="ct-hud-btn"
                  onClick={() => setHudExpandedMobile((v) => !v)}
                  aria-label="Toggle HUD details"
                >
                  {hudExpandedMobile ? '▴' : '▾'}
                </button>
              )}
              <button
                className="ct-hud-btn"
                onClick={() => setInspectedContractId(focusedContract.contract_id)}
              >
                {phone ? '⋯' : 'Details'}
              </button>
              {focusedContract.is_valid_to_sell ? (
                <button
                  className="ct-hud-btn ct-hud-btn--close"
                  disabled={hudClosing}
                  onClick={async () => {
                    setHudClosing(true);
                    await sellContract(focusedContract.contract_id);
                    setHudClosing(false);
                  }}
                >
                  {hudClosing ? '…' : 'Close'}
                </button>
              ) : null}
            </span>
          </div>

          {(!phone || hudExpandedMobile) && (
            <>
              <div className="ct-hud-spots num">
                <span>
                  Entry {focusedContract.entry_spot_display_value ?? focusedContract.entry_spot ?? '—'} → Now{' '}
                  {focusedContract.current_spot_display_value ?? focusedContract.current_spot ?? (lastQuote != null ? fmtP(lastQuote) : '—')}
                </span>
                {focusedContract.barrier && !/DIGIT/.test(focusedContract.contract_type) && (
                  <span className="pos-barrier">Barrier {focusedContract.barrier}</span>
                )}
                <span className="ct-hud-left">
                  {hudTime && <span>{hudTime}</span>}
                  <span className={`ct-hud-itm ${hudPl >= 0 ? 'up' : 'down'}`}>
                    {hudPl >= 0 ? 'IN PROFIT' : 'DRAWDOWN'}
                  </span>
                </span>
              </div>

              {hudLimits && (hudLimits.tpAmount != null || hudLimits.slAmount != null) && (
                <div className="ct-hud-limits">
                  {hudLimits.progressPct != null && (
                    <div className="ct-hud-bar">
                      <div className="ct-hud-bar-fill" style={{ width: `${hudLimits.progressPct}%` }} />
                    </div>
                  )}
                  <div className="ct-hud-spots num">
                    <span className="down-t">
                      {hudLimits.slAmount != null ? `SL -${hudLimits.slAmount.toFixed(2)}` : 'No SL'}
                      {hudLimits.distanceToSlPct != null ? ` (${Math.abs(hudLimits.distanceToSlPct).toFixed(2)}%)` : ''}
                    </span>
                    <span className="up-t">
                      {hudLimits.tpAmount != null ? `TP +${hudLimits.tpAmount.toFixed(2)}` : 'No TP'}
                      {hudLimits.distanceToTpPct != null ? ` (${Math.abs(hudLimits.distanceToTpPct).toFixed(2)}%)` : ''}
                    </span>
                  </div>
                </div>
              )}

              {/^MULT/i.test(focusedContract.contract_type) && hudPl > 0.05 && (
                <div className="ct-hud-quick-row">
                  <button
                    type="button"
                    className="ct-hud-btn ct-hud-btn--tighten"
                    disabled={tighteningSl}
                    onClick={handleTightenSlMin}
                    title="Move native Stop Loss up to Deriv minimum allowed amount"
                  >
                    {tighteningSl ? 'Tightening…' : 'Tighten SL to Min'}
                  </button>
                  <button
                    type="button"
                    className="ct-hud-btn"
                    onClick={() => setInspectedContractId(focusedContract.contract_id)}
                  >
                    Auto-BE / Trail…
                  </button>
                </div>
              )}

              {hudV2 && (
                <div className="ct-hud-v2" title={hudV2.rationale || undefined}>
                  <span className="ct-hud-v2-tag">
                    v2 {hudV2.regime || hudV2.engineMode || 'Signal'}
                    {hudV2.rideStep != null ? ` · S${hudV2.rideStep}` : ''}
                  </span>
                  {hudV2.rationale && <span className="ct-hud-v2-text">{hudV2.rationale}</span>}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!focusedContract && trendLabel && <div className={`trend-badge ${trendLabel === 'Uptrend' ? 'up' : trendLabel === 'Downtrend' ? 'down' : ''}`}>{trendLabel}</div>}
      {!focusedContract && readSetup && 'error' in readSetup && (
        <div className={`smart-read smart-read--na${trendLabel ? ' below-badge' : ''}${readOpen ? ' open' : ''}`}>
          <button className="smart-read__head" onClick={() => setReadOpen((o) => !o)} aria-expanded={readOpen} title={readSetup.error}>
            <span className="smart-read__label smart-read__label--na">Local TA</span>
            <span className="smart-read__muted smart-read__msg">{readSetup.error}</span>
            <span className="smart-read__caret smart-read__caret--na">{readOpen ? '▴' : '▾'}</span>
          </button>
        </div>
      )}
      {!focusedContract && read && (
        <div className={`smart-read ${read.lean === 'Higher' ? 'up' : read.lean === 'Lower' ? 'down' : ''}${trendLabel ? ' below-badge' : ''}${readOpen ? ' open' : ''}`}>
          <button className="smart-read__head" onClick={() => setReadOpen((o) => !o)} aria-expanded={readOpen}>
            <span className="smart-read__label">Local TA · {aheadLabel}</span>
            <strong>{read.lean && words ? (read.lean === 'Higher' ? words[0] : words[1]) : 'No call'}</strong>
            {read.calls > 0 && (
              <span className={`smart-read__muted num${breakEven && read.right / read.calls > breakEven ? ' smart-read__ok' : ''}`} title={`Local non-overlapping check over ${read.points} points (not MasterEngine v2)`}>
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
              <div className="smart-read__muted">Local chart indicator only (not MasterEngine v2). Non-overlapping sample: {read.right}/{read.calls} calls over {read.points} points.</div>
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
        {(chartMax || (phone && !chartMax && allOpen.length === 0)) && (
          <button
            type="button"
            className="ct-fs-market"
            onClick={() => useApp.setState({ pickerOpen: true })}
            title="Switch market or trade type"
          >
            <span className="ct-fs-sym">{symName(symbol)}</span>
            <span className="ct-fs-type">{tt.label}</span>
            {lastQuote != null && <span className="num ct-fs-spot">{lastQuote.toFixed(decimals)}</span>}
            <span>▾</span>
          </button>
        )}
        <ServerClock />
        <div className="ct-tf-group" aria-label="Quick timeframes">
          {QUICK_TFS.map(([v, l]) => (
            <button
              key={v}
              className={`ct-tf-btn${interval === v ? ' on' : ''}`}
              disabled={v === 0 && barKind}
              onClick={() => setIntervalSec(v, true)}
            >
              {l}
            </button>
          ))}
        </div>
        <div className="ct-tf-group" aria-label="Chart style">
          <button className={`ct-tf-btn${kind === 'area' ? ' on' : ''}`} onClick={() => setKind('area', true)}>Area</button>
          <button className={`ct-tf-btn${kind === 'candles' ? ' on' : ''}`} onClick={() => setKind('candles', true)}>Candles</button>
        </div>
        {focusedContract && (
          <button
            className={`ct-tf-btn${fitLimits ? ' on' : ''}`}
            style={{ border: '1px solid var(--line)', borderRadius: 6 }}
            onClick={() => setFitLimits((v) => !v)}
            title="Auto-scale chart to keep Entry, TP, and SL lines visible"
          >
            Fit TP/SL
          </button>
        )}
        {!phone && (
          <select aria-label="Chart interval" value={interval} onChange={(e) => setIntervalSec(Number(e.target.value), true)}>
            {INTERVALS.map(([v, l]) => (
              <option key={v} value={v} disabled={v === 0 && barKind}>{l}</option>
            ))}
          </select>
        )}
        <button
          className={`ct-tf-btn ct-oc-toggle${mobileOneClickBar ? ' on' : ''}`}
          style={{ border: '1px solid var(--line)', borderRadius: 8 }}
          onClick={() => {
            if (!chartMax) setChartMax(true);
            else setMobileOneClickBar(!mobileOneClickBar);
          }}
          title="Toggle MT5 One-Click Trade Dock"
          aria-pressed={mobileOneClickBar}
        >
          ⚡
        </button>
        <button
          className={chartMax ? 'ct-fs-exit' : undefined}
          onClick={() => {
            if (chartMax) {
              setFsSheetOpen(false);
              setChartMax(false);
            } else {
              fullscreen();
            }
          }}
          title={chartMax ? 'Exit full screen (Esc)' : 'Full-screen chart'}
          aria-label={chartMax ? 'Exit full screen' : 'Full-screen chart'}
          aria-pressed={phone || embedded ? chartMax : undefined}
        >
          {chartMax ? (phone ? '✕' : '✕ Exit') : '⤢'}
        </button>
      </div>
      {chartMax && fsSheetOpen && (
        <>
          <div className="scrim" onClick={() => setFsSheetOpen(false)} />
          <div className="ct-fs-sheet" role="dialog" aria-label="MT5 Fullscreen Trade Controls">
            <div className="ct-fs-sheet-head">
              <b>{symName(symbol)} · {tt.label}</b>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <button
                  type="button"
                  className="pos-mini-btn"
                  onClick={() => {
                    setFsSheetOpen(false);
                    useApp.setState({ pickerOpen: true });
                  }}
                >
                  Change Market
                </button>
                <button type="button" className="sheet-done" style={{ height: 30, padding: '0 12px', fontSize: 12 }} onClick={() => setFsSheetOpen(false)}>
                  Done
                </button>
              </div>
            </div>
            <div className="ct-fs-sheet-body">
              {tt.duration && <DurationField />}
              {tt.barrier === 'digit' && <DigitField />}
              {tt.barrier === 'offset' && <OffsetBarrierField />}
              {tt.barrier === 'choices' && <ChoiceBarrierField />}
              <PendingEntryFields />
              <StakeField />
              {tt.multiplier && Array.isArray(ttRows[0]?.multiplier_range) && ttRows[0].multiplier_range.length > 0 && (
                <RangeChips
                  label="Multiplier"
                  values={ttRows[0].multiplier_range}
                  value={params.multiplier}
                  fmt={(n) => `x${n}`}
                  onPick={(n) => setParams({ multiplier: n })}
                />
              )}
              {tt.growthRate && Array.isArray(ttRows[0]?.growth_rate_range) && ttRows[0].growth_rate_range.length > 0 && (
                <RangeChips
                  label="Growth rate"
                  values={ttRows[0].growth_rate_range}
                  value={params.growthRate}
                  fmt={(n) => `${Math.round(n * 100)}%`}
                  onPick={(n) => setParams({ growthRate: n })}
                />
              )}
              <RiskFields />
            </div>
          </div>
        </>
      )}
      {mobileOneClickBar && (() => {
        const isPendingMult = tt.id === 'multiplier' && orderMode === 'pending' && hostOrdersSupported;
        const spot = lastQuote;
        const upPending = isPendingMult && spot && pendingEntryPrice ? classifyPendingOrderType('MULTUP', pendingEntryPrice, spot) : null;
        const downPending = isPendingMult && spot && pendingEntryPrice ? classifyPendingOrderType('MULTDOWN', pendingEntryPrice, spot) : null;
        const firePendingSide = (sideKey: string) => {
          if (mode !== 'authed') {
            toast({ tone: 'info', title: 'Log in to place pending orders' });
            return;
          }
          const ct = sideKey === 'down' ? 'MULTDOWN' : 'MULTUP';
          if (!spot || !pendingEntryPrice) {
            setFsSheetOpen(true);
            toast({ tone: 'info', title: 'Set entry price in ⚙ MT5' });
            return;
          }
          const ot = classifyPendingOrderType(ct, pendingEntryPrice, spot);
          if (!ot) {
            toast({ tone: 'error', title: 'Entry price must differ from live spot' });
            return;
          }
          const expiresAt = pendingExpiryMin != null ? new Date(Date.now() + pendingExpiryMin * 60_000).toISOString() : null;
          const tp = params.tpOn && params.tp > 0 ? +params.tp.toFixed(2) : null;
          const sl = params.slOn && params.sl > 0 ? clampMultiplierLimitUsd({ kind: 'sl', usd: params.sl, stake: params.stake }) : null;
          requestCreatePendingOrder({
            symbol,
            contract_type: ct,
            order_type: ot,
            target_price: pendingEntryPrice,
            stake: params.stake,
            multiplier: params.multiplier,
            take_profit: tp,
            stop_loss: sl,
            expires_at: expiresAt,
          });
          toast({ tone: 'info', title: `Sending ${ot.replace('_', ' ')}`, body: `@ ${pendingEntryPrice.toFixed(decimals)}` }, 2200);
        };

        return (
          <div className="ct-oneclick-bar" aria-label="MT5 Fullscreen Trade Dock">
            <button
              type="button"
              className={`ct-oc-cfg${fsSheetOpen ? ' on' : ''}`}
              onClick={() => setFsSheetOpen((v) => !v)}
              title="Open Trade Setup, Barrier & MT5 Risk"
              aria-label="Trade Setup"
            >
              {tt.barrier === 'offset' && params.barrierOffset.trim()
                ? `⚙ B ${params.barrierOffset.trim()}`
                : tt.barrier === 'choices' && params.barrierChoice
                  ? `⚙ ${tt.id === 'vanillas' ? 'K' : 'B'} ${params.barrierChoice}`
                  : `⚙${params.tpOn || params.slOn || isPendingMult ? ' MT5' : ''}`}
            </button>
            {tt.sides[1] ? (
              <button
                type="button"
                className="ct-oc-btn down"
                disabled={isPendingMult ? !downPending : !!buying || !proposals[tt.sides[1].key]?.id}
                onClick={() => (isPendingMult ? firePendingSide(tt.sides[1].key) : void quickBuyFromProposal(tt, tt.sides[1].key))}
              >
                {isPendingMult ? (downPending ? downPending.replace('_', ' ') : 'SELL') : tt.sides[1].label}
              </button>
            ) : null}
            <div className="ct-oc-stake">
              <button type="button" onClick={() => setParams({ stake: Math.max(0.35, +(params.stake - 1).toFixed(2)) })}>−</button>
              <span className="num">{params.stake} {currency}</span>
              <button type="button" onClick={() => setParams({ stake: +(params.stake + 1).toFixed(2) })}>+</button>
            </div>
            {tt.sides[0] && (
              <button
                type="button"
                className={`ct-oc-btn ${tt.sides.length === 1 ? 'neutral' : 'up'}`}
                disabled={isPendingMult ? !upPending : !!buying || !proposals[tt.sides[0].key]?.id}
                onClick={() => (isPendingMult ? firePendingSide(tt.sides[0].key) : void quickBuyFromProposal(tt, tt.sides[0].key))}
              >
                {isPendingMult ? (upPending ? upPending.replace('_', ' ') : 'BUY') : tt.sides[0].label}
              </button>
            )}
            <button
              type="button"
              className="ct-oc-close"
              onClick={() => {
                setFsSheetOpen(false);
                setMobileOneClickBar(false);
              }}
              aria-label="Hide one-click dock"
            >
              ×
            </button>
          </div>
        );
      })()}
      <div className="chart-tools">
        <button className={`tool ${menu === 'ind' ? 'on' : ''}`} title="Indicators" aria-label="Indicators" onClick={() => setMenu(menu === 'ind' ? null : 'ind')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3 17l5-6 4 3 7-9" /><path d="M3 21h18" /></svg>
        </button>
        <button className={`tool ${menu === 'draw' || drawMode ? 'on' : ''}`} title="Drawing tools" aria-label="Drawing tools" onClick={() => setMenu(menu === 'draw' ? null : 'draw')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M4 20l4-1 11-11-3-3L5 16l-1 4z" /><path d="M14 6l3 3" /></svg>
        </button>
        <button className={`tool ${kind === 'area' ? 'on' : ''}`} title="Area chart" aria-label="Area chart" onClick={() => setKind('area', true)}><IconArea /></button>
        <button className={`tool ${kind === 'candles' ? 'on' : ''}`} title="Candles" aria-label="Candles" onClick={() => setKind('candles', true)}><IconCandle /></button>
        <button className={`tool ${kind === 'hollow' ? 'on' : ''}`} title="Hollow candles" aria-label="Hollow candles" onClick={() => setKind('hollow', true)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="M8 3v4M8 15v6M16 3v6M16 17v4" /><rect x="5.5" y="7" width="5" height="8" rx="1" /><rect x="13.5" y="9" width="5" height="8" rx="1" fill="currentColor" /></svg>
        </button>
        <button className={`tool ${kind === 'ohlc' ? 'on' : ''}`} title="OHLC bars" aria-label="OHLC bars" onClick={() => setKind('ohlc', true)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M8 4v15M5 8h3M8 15h3M16 6v14M13 10h3M16 17h3" /></svg>
        </button>
      </div>
      {menu === 'ind' && (
        <div className="chart-menu" role="menu">
          <div className="chart-menu__title">Indicators</div>
          {([['sma', 'Moving average (20)'], ['ema', 'EMA (50)'], ['bb', 'Bollinger bands (20, 2)'], ['rsi', 'RSI (14)']] as [keyof Studies, string][]).map(([k, l]) => (
            <label key={k}><input type="checkbox" checked={studies[k]} onChange={() => toggle(k)} /> {l}</label>
          ))}
          <div className="chart-menu__title">Local TA (not MasterEngine)</div>
          <label><input type="checkbox" checked={studies.sr} onChange={() => toggle('sr')} /> Support / resistance</label>
          <label><input type="checkbox" checked={studies.channel} onChange={() => toggle('channel')} /> Trend channel</label>
          <label><input type="checkbox" checked={studies.read} onChange={() => toggle('read')} /> Local TA read</label>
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
