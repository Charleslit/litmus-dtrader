import type { Contract, LimitOrder } from '../store';

export type ChartKind = 'area' | 'candles' | 'hollow' | 'ohlc';

export const CHART_KINDS: readonly ChartKind[] = ['area', 'candles', 'hollow', 'ohlc'] as const;

export function isChartKind(v: unknown): v is ChartKind {
  return typeof v === 'string' && (CHART_KINDS as readonly string[]).includes(v);
}

/**
 * Normalize a Deriv underlying symbol token extracted from a shortcode into
 * Deriv's canonical casing (e.g. `FRXAUDJPY` -> `frxAUDJPY`, `STPRNG2` -> `stpRNG2`).
 */
function normalizeDerivSymbol(raw: string): string | undefined {
  const s = raw.trim();
  if (!s || /^\d+(\.\d+)?$/.test(s)) return undefined;
  const up = s.toUpperCase();
  if (/^FRX[A-Z0-9]+$/.test(up)) return `frx${up.slice(3)}`;
  if (/^CRY[A-Z0-9]+$/.test(up)) return `cry${up.slice(3)}`;
  if (/^STPRNG\d*$/.test(up)) return `stpRNG${up.slice(6)}`;
  if (/^(OTC_[A-Z0-9]+|1HZ[A-Z0-9]+|R_\d+|JD\d+|RDBULL|RDBEAR|BOOM[A-Z0-9]+|CRASH[A-Z0-9]+|RB\d+|WLD[A-Z]+)$/.test(up)) {
    return up;
  }
  return up;
}

/**
 * Extract and normalize the Deriv underlying symbol from a contract shortcode.
 * Handles multi-segment symbols like `R_100`, `R_50`, and `OTC_DJI` as well as
 * `frx*`, `cry*`, `1HZ*`, `JD*`, `RDBULL`/`RDBEAR`, `BOOM*`, `CRASH*`, `stpRNG*`, `RB*`.
 */
export function parseSymbolFromShortcode(shortcode?: string): string | undefined {
  if (typeof shortcode !== 'string') return undefined;
  const trimmed = shortcode.trim();
  if (!trimmed) return undefined;
  const parts = trimmed.split('_');
  if (parts.length < 2) return undefined;
  if (!/^[A-Za-z]{2,}$/.test(parts[0])) return undefined;

  const p1 = parts[1].toUpperCase();
  const p2 = parts[2]?.toUpperCase();
  let raw: string;
  if (p1 === 'R' && p2 && /^\d+$/.test(p2)) {
    raw = `R_${p2}`;
  } else if (p1 === 'OTC' && p2 && /^[A-Z0-9]+$/.test(p2)) {
    raw = `OTC_${p2}`;
  } else {
    raw = parts[1];
  }
  return normalizeDerivSymbol(raw);
}

const MULT_LONG_AGE_SEC = 45 * 60;

/**
 * Pick an appropriate chart style and interval for inspecting a contract.
 */
export function pickSmartChartView(
  contract: Pick<Contract, 'contract_type' | 'underlying' | 'tick_count' | 'date_start' | 'date_expiry'>,
  nowSec: number = Math.floor(Date.now() / 1000),
): { kind: ChartKind; interval: number } {
  const ct = String(contract.contract_type || '').toUpperCase();

  // Tick binaries: tick_count present or DIGIT* / ASIAN*
  if ((contract.tick_count != null && contract.tick_count > 0) || /^(DIGIT|ASIAN)/.test(ct)) {
    return { kind: 'area', interval: 0 };
  }

  // Multipliers: 1m candles for fresh trades, 5m candles once trade age > 45 min
  if (ct === 'MULTUP' || ct === 'MULTDOWN') {
    if (contract.date_start != null && Number.isFinite(contract.date_start) && nowSec - contract.date_start > MULT_LONG_AGE_SEC) {
      return { kind: 'candles', interval: 300 };
    }
    return { kind: 'candles', interval: 60 };
  }

  // Timed binaries
  if (contract.date_start != null && contract.date_expiry != null) {
    const durSec = contract.date_expiry - contract.date_start;
    if (Number.isFinite(durSec) && durSec > 0) {
      if (durSec <= 90) return { kind: 'candles', interval: 60 };
      if (durSec <= 600) return { kind: 'candles', interval: 60 };
      return { kind: 'candles', interval: 300 };
    }
  }

  return { kind: 'candles', interval: 60 };
}

export interface LimitProgressInput {
  entry_spot?: number;
  current_spot?: number;
  contract_type?: string;
  profit?: number;
  buy_price?: number;
  limit_order?: LimitOrder;
}

export interface LimitProgress {
  tpPrice?: number;
  slPrice?: number;
  stopOutPrice?: number;
  /** Positive dollar magnitude of take profit target. */
  tpAmount?: number;
  /** Positive dollar magnitude of stop loss limit. */
  slAmount?: number;
  /** Positive dollar magnitude of stop-out limit. */
  stopOutAmount?: number;
  /** Progress from SL/stop-out (0%) to TP (100%), clamped 0..100, or null when no TP bound exists. */
  progressPct: number | null;
  /** Signed % spot move still needed to hit TP (positive = ahead, 0 = hit, negative = past TP). */
  distanceToTpPct?: number;
  /** Signed % spot cushion remaining before SL/stop-out (positive = safe cushion, 0 = at SL). */
  distanceToSlPct?: number;
  isInProfit: boolean;
}

const DOWN_TYPES = new Set([
  'MULTDOWN',
  'PUT',
  'PUTE',
  'LOWER',
  'ASIAND',
  'RUNLOW',
  'TURBOSSHORT',
  'VANILLALONGPUT',
]);

const UP_TYPES = new Set([
  'MULTUP',
  'CALL',
  'CALLE',
  'HIGHER',
  'ASIANU',
  'RUNHIGH',
  'TURBOSLONG',
  'VANILLALONGCALL',
  'ACCU',
]);

function parseFinite(v: unknown): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseMagnitude(v: unknown): number | undefined {
  const n = parseFinite(v);
  return n != null && n !== 0 ? Math.abs(n) : undefined;
}

function clampPct(v: number): number {
  return Math.max(0, Math.min(100, v));
}

/**
 * Compute normalized TP/SL/stop-out price levels, dollar magnitudes, bar progress %,
 * and percentage spot distances for both Chart overlays and Position cards.
 */
export function computeLimitProgress(contract: LimitProgressInput): LimitProgress {
  const lo = contract.limit_order;
  const tpPrice = parseFinite(lo?.take_profit?.value);
  const slPrice = parseFinite(lo?.stop_loss?.value);
  const stopOutPrice = parseFinite(lo?.stop_out?.value);
  const tpAmount = parseMagnitude(lo?.take_profit?.order_amount);
  const slAmount = parseMagnitude(lo?.stop_loss?.order_amount);
  const stopOutAmount = parseMagnitude(lo?.stop_out?.order_amount);

  const entrySpot = parseFinite(contract.entry_spot);
  const currentSpot = parseFinite(contract.current_spot);
  const spot = currentSpot ?? entrySpot;
  const profit = parseFinite(contract.profit);
  const buyPrice = parseFinite(contract.buy_price);
  const ct = String(contract.contract_type || '').toUpperCase();
  const isMultiplier = ct === 'MULTUP' || ct === 'MULTDOWN';

  let isDown: boolean;
  if (DOWN_TYPES.has(ct)) {
    isDown = true;
  } else if (UP_TYPES.has(ct)) {
    isDown = false;
  } else if (tpPrice != null && entrySpot != null && tpPrice !== entrySpot) {
    isDown = tpPrice < entrySpot;
  } else if (slPrice != null && entrySpot != null && slPrice !== entrySpot) {
    isDown = slPrice > entrySpot;
  } else {
    isDown = false;
  }

  let isInProfit = false;
  if (profit != null) {
    isInProfit = profit > 0;
  } else if (entrySpot != null && currentSpot != null) {
    isInProfit = isDown ? currentSpot < entrySpot : currentSpot > entrySpot;
  }

  const riskAmount =
    slAmount ??
    stopOutAmount ??
    (isMultiplier && buyPrice != null && buyPrice > 0 ? buyPrice : undefined);
  const riskPrice = slPrice ?? stopOutPrice;

  let progressPct: number | null = null;
  if (tpAmount != null && riskAmount != null && profit != null) {
    const floor = -riskAmount;
    const span = tpAmount - floor;
    if (span > 0) progressPct = clampPct(((profit - floor) / span) * 100);
  } else if (tpPrice != null && riskPrice != null && spot != null) {
    const span = tpPrice - riskPrice;
    if (span !== 0) progressPct = clampPct(((spot - riskPrice) / span) * 100);
  } else if (tpAmount != null && profit != null) {
    progressPct = clampPct((profit / tpAmount) * 100);
  } else if (tpPrice != null && entrySpot != null && spot != null) {
    const span = tpPrice - entrySpot;
    if (span !== 0) progressPct = clampPct(((spot - entrySpot) / span) * 100);
  }

  let distanceToTpPct: number | undefined;
  let distanceToSlPct: number | undefined;
  if (spot != null && spot > 0) {
    if (tpPrice != null) {
      distanceToTpPct = isDown ? ((spot - tpPrice) / spot) * 100 : ((tpPrice - spot) / spot) * 100;
    }
    if (riskPrice != null) {
      distanceToSlPct = isDown ? ((riskPrice - spot) / spot) * 100 : ((spot - riskPrice) / spot) * 100;
    }
  }

  return {
    tpPrice,
    slPrice,
    stopOutPrice,
    tpAmount,
    slAmount,
    stopOutAmount,
    progressPct,
    distanceToTpPct,
    distanceToSlPct,
    isInProfit,
  };
}

export type PendingOrderType = 'BUY_LIMIT' | 'SELL_LIMIT' | 'BUY_STOP' | 'SELL_STOP';

/**
 * Convert a target chart price level into a Multiplier limit_order USD amount.
 * Returns null if inputs are invalid, non-positive, or on the wrong side of entrySpot.
 */
export function priceToMultiplierLimitUsd(args: {
  kind: 'tp' | 'sl';
  targetPrice: number;
  entrySpot: number;
  stake: number;
  multiplier: number;
  commission?: number;
  isDown: boolean;
}): number | null {
  const { kind, targetPrice, entrySpot, stake, multiplier, commission, isDown } = args;
  if (
    !Number.isFinite(targetPrice) ||
    !Number.isFinite(entrySpot) ||
    !Number.isFinite(stake) ||
    !Number.isFinite(multiplier) ||
    targetPrice <= 0 ||
    entrySpot <= 0 ||
    stake <= 0 ||
    multiplier <= 0
  ) {
    return null;
  }
  const dir = isDown ? -1 : 1;
  const comm = Math.abs(Number.isFinite(commission) ? (commission as number) : 0);
  const usd =
    kind === 'tp'
      ? dir * ((targetPrice - entrySpot) / entrySpot) * stake * multiplier - comm
      : dir * ((entrySpot - targetPrice) / entrySpot) * stake * multiplier + comm;
  if (!Number.isFinite(usd) || usd <= 0) return null;
  return +usd.toFixed(2);
}

/**
 * Inverse of priceToMultiplierLimitUsd: convert a Multiplier TP/SL USD amount
 * back into its trigger price on the chart.
 */
export function multiplierLimitUsdToPrice(args: {
  kind: 'tp' | 'sl';
  usd: number;
  entrySpot: number;
  stake: number;
  multiplier: number;
  commission?: number;
  isDown: boolean;
}): number | null {
  const { kind, usd, entrySpot, stake, multiplier, commission, isDown } = args;
  if (
    !Number.isFinite(usd) ||
    !Number.isFinite(entrySpot) ||
    !Number.isFinite(stake) ||
    !Number.isFinite(multiplier) ||
    usd <= 0 ||
    entrySpot <= 0 ||
    stake <= 0 ||
    multiplier <= 0
  ) {
    return null;
  }
  const dir = isDown ? -1 : 1;
  const comm = Math.abs(Number.isFinite(commission) ? (commission as number) : 0);
  const price =
    kind === 'tp'
      ? entrySpot * (1 + (dir * (usd + comm)) / (stake * multiplier))
      : entrySpot * (1 - (dir * (usd - comm)) / (stake * multiplier));
  if (!Number.isFinite(price) || price <= 0) return null;
  return price;
}

/**
 * Clamp a Multiplier TP or SL USD value inside Deriv-safe bounds.
 * Stop-loss must stay strictly above commission and at or below 95% of stake.
 */
export function clampMultiplierLimitUsd(args: {
  kind: 'tp' | 'sl';
  usd: number;
  stake: number;
  commission?: number;
  min?: number;
  max?: number;
}): number {
  const { kind, usd, stake, commission, min, max } = args;
  const safeUsd = Number.isFinite(usd) ? usd : 0.01;
  if (kind === 'sl') {
    const comm = Math.abs(Number.isFinite(commission) ? (commission as number) : 0);
    const floor = Math.max(0.01, comm + 0.01, min ?? 0.01);
    const cap = Math.max(floor, Math.min(stake * 0.95, max ?? stake * 0.95));
    return +Math.max(floor, Math.min(cap, safeUsd)).toFixed(2);
  }
  const floor = Math.max(0.01, min ?? 0.01);
  const cap = Math.max(floor, max ?? 1e9);
  return +Math.max(floor, Math.min(cap, safeUsd)).toFixed(2);
}

/**
 * Classify an MT5-style pending entry order type from direction and price vs current spot.
 */
export function classifyPendingOrderType(
  contractType: 'MULTUP' | 'MULTDOWN',
  targetPrice: number,
  currentSpot: number,
): PendingOrderType | null {
  if (!Number.isFinite(targetPrice) || !Number.isFinite(currentSpot) || targetPrice <= 0 || currentSpot <= 0) {
    return null;
  }
  if (Math.abs(targetPrice - currentSpot) <= 1e-12) return null;
  if (contractType === 'MULTUP') {
    return targetPrice < currentSpot ? 'BUY_LIMIT' : 'BUY_STOP';
  }
  return targetPrice > currentSpot ? 'SELL_LIMIT' : 'SELL_STOP';
}

export function computeRiskReward(tpUsd?: number | null, slUsd?: number | null): number | null {
  if (tpUsd == null || slUsd == null) return null;
  if (!Number.isFinite(tpUsd) || !Number.isFinite(slUsd) || tpUsd <= 0 || slUsd <= 0) return null;
  return +(tpUsd / slUsd).toFixed(2);
}

/** Format a signed relative offset string (e.g. "+0.50" or "-0.25"). */
export function formatBarrierOffset(delta: number, decimals = 2): string {
  const safe = Number.isFinite(delta) ? delta : 0;
  return `${safe >= 0 ? '+' : ''}${safe.toFixed(decimals)}`;
}

/** Resolve a barrier input ("+0.50", "-0.25", or "509.60") against a live spot price. */
export function parseBarrierTargetPrice(rawBarrier: unknown, spot: number | null | undefined): number | null {
  const s = String(rawBarrier ?? '').trim();
  if (!s) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  const target = /^[+-]/.test(s) ? (spot != null && Number.isFinite(spot) ? spot + n : NaN) : n;
  if (!Number.isFinite(target) || target <= 0) return null;
  return target;
}

/**
 * Fallback barrier extractor for Deriv profit_table rows (which include longcode
 * when the top-level barrier field is omitted).
 */
export function extractBarrierFromLongcode(contractType: string, longcode?: string | null): string | undefined {
  if (!longcode || /DIGIT|MULT|ACCU/i.test(contractType)) return undefined;
  if (!/^(CALL|PUT|CALLE|PUTE|ONETOUCH|NOTOUCH)/i.test(contractType)) return undefined;
  const m =
    longcode.match(/\b(?:strictly\s+)?(?:higher|lower)\s+than\s+(?!entry\s+spot)(\d+(?:\.\d+)?)/i) ||
    longcode.match(/\b(?:touches|does\s+not\s+touch)\s+(?!entry\s+spot)(\d+(?:\.\d+)?)/i);
  return m?.[1];
}
