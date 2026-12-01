/**
 * Chart indicators and automatic ("smart") drawings. Pure functions over oldest → newest
 * values; outputs are aligned with the input (null where a value is not defined yet).
 */

export function sma(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= n) sum -= values[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(values: number[], n: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length < n) return out;
  const k = 2 / (n + 1);
  let prev = values.slice(0, n).reduce((a, b) => a + b, 0) / n;
  out[n - 1] = prev;
  for (let i = n; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function bollinger(values: number[], n = 20, k = 2): { mid: (number | null)[]; upper: (number | null)[]; lower: (number | null)[] } {
  const mid = sma(values, n);
  const upper: (number | null)[] = new Array(values.length).fill(null);
  const lower: (number | null)[] = new Array(values.length).fill(null);
  for (let i = n - 1; i < values.length; i++) {
    const m = mid[i] as number;
    let v = 0;
    for (let j = i - n + 1; j <= i; j++) v += (values[j] - m) ** 2;
    const sd = Math.sqrt(v / n);
    upper[i] = m + k * sd;
    lower[i] = m - k * sd;
  }
  return { mid, upper, lower };
}

/** Wilder's RSI. */
export function rsi(values: number[], n = 14): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length <= n) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= n; i++) {
    const d = values[i] - values[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  gain /= n;
  loss /= n;
  out[n] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = n + 1; i < values.length; i++) {
    const d = values[i] - values[i - 1];
    gain = (gain * (n - 1) + Math.max(d, 0)) / n;
    loss = (loss * (n - 1) + Math.max(-d, 0)) / n;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

export interface Level {
  price: number;
  touches: number;
  kind: 'support' | 'resistance';
}

/**
 * Automatic support / resistance: swing highs and lows (a point that is the extreme of
 * `win` points either side), clustered within `tol` of each other (default: a quarter of
 * the recent average range), ranked by how many swings touched them. Returns up to
 * `max` levels below the last price (support) and above it (resistance).
 */
export function supportResistance(highs: number[], lows: number[], last: number, opts: { win?: number; max?: number; tol?: number } = {}): Level[] {
  const win = opts.win ?? 3;
  const max = opts.max ?? 3;
  const n = Math.min(highs.length, lows.length);
  if (n < win * 2 + 3) return [];
  let rangeSum = 0;
  for (let i = 0; i < n; i++) rangeSum += Math.abs(highs[i] - lows[i]);
  const avgRange = rangeSum / n || Math.abs(last) * 0.0005;
  const tol = opts.tol ?? Math.max(avgRange * 0.5, Math.abs(last) * 0.00005);
  const pivots: number[] = [];
  for (let i = win; i < n - win; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - win; j <= i + win; j++) {
      if (j === i) continue;
      if (highs[j] >= highs[i]) isHigh = false;
      if (lows[j] <= lows[i]) isLow = false;
    }
    if (isHigh) pivots.push(highs[i]);
    if (isLow) pivots.push(lows[i]);
  }
  const clusters: { sum: number; count: number }[] = [];
  for (const p of pivots.sort((a, b) => a - b)) {
    const c = clusters[clusters.length - 1];
    if (c && Math.abs(c.sum / c.count - p) <= tol) {
      c.sum += p;
      c.count++;
    } else clusters.push({ sum: p, count: 1 });
  }
  const levels = clusters.map((c) => ({ price: c.sum / c.count, touches: c.count }));
  const below = levels.filter((l) => l.price < last).sort((a, b) => b.touches - a.touches || b.price - a.price).slice(0, max);
  const above = levels.filter((l) => l.price > last).sort((a, b) => b.touches - a.touches || a.price - b.price).slice(0, max);
  return [
    ...below.map((l) => ({ ...l, kind: 'support' as const })),
    ...above.map((l) => ({ ...l, kind: 'resistance' as const })),
  ];
}

/**
 * Least-squares trend channel over the last `n` values: the fitted line at the first and
 * last point, ±k standard deviations of the residuals, and the slope per point.
 */
export function trendChannel(values: number[], n = 100, k = 2): { from: number; to: number; start: number; end: number; band: number; slope: number } | null {
  const len = Math.min(n, values.length);
  if (len < 10) return null;
  const ys = values.slice(-len);
  const xMean = (len - 1) / 2;
  const yMean = ys.reduce((a, b) => a + b, 0) / len;
  let num = 0;
  let den = 0;
  for (let i = 0; i < len; i++) {
    num += (i - xMean) * (ys[i] - yMean);
    den += (i - xMean) ** 2;
  }
  const slope = den ? num / den : 0;
  const icept = yMean - slope * xMean;
  let v = 0;
  for (let i = 0; i < len; i++) v += (ys[i] - (icept + slope * i)) ** 2;
  const sd = Math.sqrt(v / len);
  return { from: values.length - len, to: values.length - 1, start: icept, end: icept + slope * (len - 1), band: k * sd, slope };
}

/** Plain-language read of a trend channel, for the chart badge. */
export function describeTrend(ch: { slope: number; band: number }, last: number): string {
  const perPoint = Math.abs(ch.slope) / Math.max(1e-9, Math.abs(last));
  if (perPoint < 0.000005 || Math.abs(ch.slope) * 20 < ch.band * 0.25) return 'Sideways';
  return ch.slope > 0 ? 'Uptrend' : 'Downtrend';
}

export interface SmartRead {
  /** 'Higher' / 'Lower' when at least `need` of the 5 checks agree, otherwise null (no call). */
  lean: 'Higher' | 'Lower' | null;
  /** Net vote, -5 … +5. */
  score: number;
  reasons: string[];
  /** Typical move over the horizon (1 standard deviation of bar-to-bar changes × √horizon). */
  move: number;
  /** The nearest support / resistance level in the lean's way, if it is within one typical move. */
  watch: { kind: 'support' | 'resistance'; price: number; touches: number; distance: number } | null;
}

/**
 * The read a chart trader makes by eye, as five votes: price vs the 20 average, the 20
 * average's slope, price vs the 50 EMA, recent highs/lows (higher highs or lower lows),
 * and RSI. A lean needs `need` (default 3) of them to agree. Synthetic indices are random,
 * so this is a description of the chart, not an edge; the chart scores every call.
 */
export function smartRead(highs: number[], lows: number[], closes: number[], levels: Level[], horizon = 3, need = 3): SmartRead | null {
  const n = closes.length;
  if (n < 60) return null;
  const last = closes[n - 1];
  const s20 = sma(closes, 20);
  const e50 = ema(closes, 50);
  const r = rsi(closes, 14)[n - 1];
  const s = s20[n - 1] as number;
  const sPrev = s20[n - 6] as number;
  const e = e50[n - 1] as number;
  const votes: [number, string][] = [];
  votes.push(last > s ? [1, 'Price above the 20 average'] : [-1, 'Price below the 20 average']);
  votes.push(s > sPrev ? [1, '20 average rising'] : [-1, '20 average falling']);
  votes.push(last > e ? [1, 'Price above the 50 EMA'] : [-1, 'Price below the 50 EMA']);
  const hiNow = Math.max(...highs.slice(-3));
  const hiPrev = Math.max(...highs.slice(-6, -3));
  const loNow = Math.min(...lows.slice(-3));
  const loPrev = Math.min(...lows.slice(-6, -3));
  if (hiNow < hiPrev && loNow < loPrev) votes.push([-1, 'Lower highs and lows']);
  else if (hiNow > hiPrev && loNow > loPrev) votes.push([1, 'Higher highs and lows']);
  else votes.push([0, 'Highs and lows mixed']);
  if (r != null && r >= 55) votes.push([1, `RSI ${r.toFixed(0)}, firm`]);
  else if (r != null && r <= 45) votes.push([-1, `RSI ${r.toFixed(0)}, weak`]);
  else votes.push([0, `RSI ${r != null ? r.toFixed(0) : '—'}, neutral`]);
  const score = votes.reduce((a, [v]) => a + v, 0);
  const lean = score >= need ? 'Higher' : score <= -need ? 'Lower' : null;
  let v = 0;
  for (let i = n - 50; i < n; i++) v += (closes[i] - closes[i - 1]) ** 2;
  const move = Math.sqrt(v / 50) * Math.sqrt(horizon);
  let watch: SmartRead['watch'] = null;
  if (lean) {
    const kind = lean === 'Higher' ? 'resistance' : 'support';
    const inWay = levels
      .filter((l) => l.kind === kind)
      .map((l) => ({ ...l, distance: Math.abs(l.price - last) }))
      .filter((l) => l.distance <= move)
      .sort((a, b) => a.distance - b.distance)[0];
    if (inWay) watch = { kind, price: inWay.price, touches: inWay.touches, distance: inWay.distance };
  }
  return { lean, score, reasons: votes.map(([x, t]) => `${x > 0 ? '▲' : x < 0 ? '▼' : '•'} ${t}`), move, watch };
}

/** How a directional contract settles: exit vs entry, (Asians) last tick vs the average, or (Only Ups/Downs) every step the same way. */
export type ReadSettle = 'endpoint' | 'asian' | 'runs';

/**
 * Track record of smartRead on past points: evaluates non-overlapping windows stepped
 * by `ahead` points so each call settles before the next begins.
 */
export function scoreSmartRead(highs: number[], lows: number[], closes: number[], ahead: number, window = 400, settle: ReadSettle = 'endpoint'): { calls: number; right: number; points: number } {
  let calls = 0;
  let right = 0;
  const n = closes.length;
  const start = Math.max(60, n - window - ahead);
  const step = Math.max(1, ahead);
  for (let i = start; i + ahead <= n - 1; i += step) {
    const r = smartRead(highs.slice(0, i), lows.slice(0, i), closes.slice(0, i), [], ahead);
    if (!r?.lean) continue;
    const entry = closes[i - 1];
    const exit = closes[i - 1 + ahead];
    let ref = entry;
    if (settle === 'asian') {
      let sum = 0;
      for (let j = i - 1; j <= i - 1 + ahead; j++) sum += closes[j];
      ref = sum / (ahead + 1);
    }
    calls++;
    if (settle === 'runs') {
      let ok = true;
      for (let j = i; j <= i - 1 + ahead && ok; j++) ok = r.lean === 'Higher' ? closes[j] > closes[j - 1] : closes[j] < closes[j - 1];
      if (ok) right++;
    } else if (r.lean === 'Higher' ? exit > ref : exit < ref) right++;
  }
  return { calls, right, points: n - start };
}
