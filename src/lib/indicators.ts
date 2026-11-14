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
