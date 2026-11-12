/**
 * The platform Signal Engine's decision rules, ported 1:1 from subscriber-platform
 * (services/TickPredictor.ts, utils/over1Under8Filter.ts, SignalEngineService touch /
 * Over 4 candidates, utils/lowBalancePolicy.stakeForBalance) so the browser bot trades
 * the same strategies. Pure functions over oldest→newest quotes/digits.
 *
 * What is NOT ported: the server's selection layer (DB performance tiers, Thompson
 * sampling). Platform Auto replaces it with "highest expected value from live payouts".
 */

export type PlatformStrategyId = 'even_odd' | 'rise_fall' | 'asian' | 'over1_under8' | 'over4' | 'touch';

export interface Candidate {
  strategy: PlatformStrategyId;
  contractType: string;
  barrier?: string;
  duration: number; // ticks
  /** Model win probability (for Touch/Over4 an empirical/neutral estimate). */
  pWin: number;
  confident: boolean;
  reason: string;
}

export const PLATFORM_STRATEGIES: { id: PlatformStrategyId; label: string; contracts: string[]; blurb: string }[] = [
  { id: 'even_odd', label: 'Even/Odd predictor', contracts: ['DIGITEVEN', 'DIGITODD'], blurb: 'Mixes the base even rate, parity persistence and streak reversal over the last 80 digits. Fires at P ≥ 51.5% with 16+ samples.' },
  { id: 'rise_fall', label: 'Rise/Fall persistence', contracts: ['CALL', 'PUT'], blurb: 'Measures 1-tick direction persistence over 120 ticks; follows or fades the last move. Fires at P ≥ 51.5% with 20+ trials.' },
  { id: 'asian', label: 'Asian average', contracts: ['ASIANU', 'ASIAND'], blurb: 'Scores virtual 5-tick Asian windows: how often the last tick beats the window average. Fires at P ≥ 51.5% with 12+ windows.' },
  { id: 'over1_under8', label: 'Over 1 / Under 8', contracts: ['DIGITOVER', 'DIGITUNDER'], blurb: 'Over 1 when digits 0 and 1 are both under 10% and 8 or 9 is at least 11% (1000-digit window) and the last digit is 0/1. Under 8 mirrors it.' },
  { id: 'over4', label: 'Over 4 pattern', contracts: ['DIGITOVER'], blurb: 'Risk preset Over 4, entered on the pattern: last digit below 3.' },
  { id: 'touch', label: 'Touch (vol-calibrated)', contracts: ['ONETOUCH', 'NOTOUCH'], blurb: 'Barrier = 0.6745·σ·√10·spot from the last 15 ticks (≈50% touch odds, 10 ticks). Touch when volatility runs high, No Touch when low.' },
];

const DIGIT_WINDOW = 80;
const QUOTE_WINDOW = 120;
const MIN_DIGIT_SAMPLES = 16;
const MIN_QUOTE_SAMPLES = 16;
export const CONFIDENT_P = 0.515;

const laplace = (wins: number, n: number) => (n <= 0 ? 0.5 : (wins + 1) / (n + 2));
const isEven = (d: number) => d % 2 === 0;

export function predictEvenOdd(allDigits: number[]): Candidate | null {
  const digits = allDigits.slice(-DIGIT_WINDOW);
  if (digits.length < 4) return null;
  const n = digits.length;
  const lastEven = isEven(digits[n - 1]);
  const pEvenBase = laplace(digits.filter(isEven).length, n);

  let persistWins = 0;
  for (let i = 1; i < n; i++) if (isEven(digits[i]) === isEven(digits[i - 1])) persistWins++;
  const pPersist = laplace(persistWins, n - 1);
  const pEvenPersist = lastEven ? pPersist : 1 - pPersist;

  let streak = 1;
  for (let i = n - 2; i >= 0; i--) {
    if (isEven(digits[i]) === lastEven) streak++;
    else break;
  }
  let revWins = 0;
  let streakN = 0;
  for (let i = 3; i < n; i++) {
    if (isEven(digits[i - 1]) === isEven(digits[i - 2]) && isEven(digits[i - 2]) === isEven(digits[i - 3])) {
      streakN++;
      if (isEven(digits[i]) !== isEven(digits[i - 1])) revWins++;
    }
  }
  const pRev = laplace(revWins, streakN);
  const pEvenStreak = lastEven ? 1 - pRev : pRev;

  const inStreak = streak >= 3 && streakN >= 8;
  const pEven = inStreak ? 0.35 * pEvenBase + 0.35 * pEvenPersist + 0.3 * pEvenStreak : 0.4 * pEvenBase + 0.6 * pEvenPersist;
  const even = pEven >= 0.5;
  const pWin = even ? pEven : 1 - pEven;
  return {
    strategy: 'even_odd',
    contractType: even ? 'DIGITEVEN' : 'DIGITODD',
    duration: 1,
    pWin,
    confident: pWin >= CONFIDENT_P && n >= MIN_DIGIT_SAMPLES,
    reason: inStreak ? `streak ${streak} ${lastEven ? 'even' : 'odd'}, P(reverse)=${pRev.toFixed(3)}` : `base ${pEvenBase.toFixed(3)}, persist ${pPersist.toFixed(3)}`,
  };
}

export function predictRiseFall(allQuotes: number[]): Candidate | null {
  const q = allQuotes.slice(-QUOTE_WINDOW);
  if (q.length < MIN_QUOTE_SAMPLES) return null;
  const n = q.length;
  let wins = 0;
  let trials = 0;
  for (let i = 2; i < n; i++) {
    const prevUp = q[i - 1] > q[i - 2];
    const prevDown = q[i - 1] < q[i - 2];
    if (!prevUp && !prevDown) continue;
    trials++;
    if (prevUp && q[i] > q[i - 1]) wins++;
    if (prevDown && q[i] < q[i - 1]) wins++;
  }
  if (trials < 8) return null;
  const pPersist = laplace(wins, trials);
  const lastUp = q[n - 1] > q[n - 2];
  const lastDown = q[n - 1] < q[n - 2];
  if (!lastUp && !lastDown) return null;
  const follow = pPersist >= 0.5;
  const contractType = follow ? (lastUp ? 'CALL' : 'PUT') : lastUp ? 'PUT' : 'CALL';
  const pWin = follow ? pPersist : 1 - pPersist;
  return {
    strategy: 'rise_fall',
    contractType,
    duration: 1,
    pWin,
    confident: pWin >= CONFIDENT_P && trials >= 20,
    reason: `persist ${pPersist.toFixed(3)} over ${trials} → ${follow ? 'follow' : 'fade'} last ${lastUp ? 'up' : 'down'}`,
  };
}

export function predictAsian(allQuotes: number[], durationTicks = 5): Candidate | null {
  const q = allQuotes.slice(-QUOTE_WINDOW);
  const d = Math.max(2, durationTicks);
  if (q.length < d + 8) return null;
  let up = 0;
  let trials = 0;
  for (let i = 0; i + d < q.length; i++) {
    const w = q.slice(i + 1, i + 1 + d);
    const avg = w.reduce((s, x) => s + x, 0) / w.length;
    trials++;
    if (w[w.length - 1] > avg) up++;
  }
  if (trials < 6) return null;
  const pUp = laplace(up, trials);
  const isUp = pUp >= 0.5;
  const pWin = isUp ? pUp : 1 - pUp;
  return {
    strategy: 'asian',
    contractType: isUp ? 'ASIANU' : 'ASIAND',
    duration: d,
    pWin,
    confident: pWin >= CONFIDENT_P && trials >= 12,
    reason: `virtual ${d}t P(up)=${pUp.toFixed(3)} over ${trials} windows`,
  };
}

export function digitPercents(digits: number[]): number[] | null {
  if (!digits.length) return null;
  const c = Array(10).fill(0);
  digits.forEach((d) => c[d]++);
  return c.map((x) => (x / digits.length) * 100);
}

export const O1U8 = { losePct: 10, hotPct: 11, window: 1000, minSamples: 200 };

export function predictOver1Under8(allDigits: number[]): Candidate | null {
  const digits = allDigits.slice(-O1U8.window);
  if (digits.length < O1U8.minSamples) return null;
  const p = digitPercents(digits)!;
  const last = digits[digits.length - 1];
  const over1 = p[0] < O1U8.losePct && p[1] < O1U8.losePct && (p[8] >= O1U8.hotPct || p[9] >= O1U8.hotPct) && (last === 0 || last === 1);
  const under8 = p[8] < O1U8.losePct && p[9] < O1U8.losePct && (p[0] >= O1U8.hotPct || p[1] >= O1U8.hotPct) && (last === 8 || last === 9);
  const f = (x: number) => x.toFixed(1);
  if (over1) {
    return { strategy: 'over1_under8', contractType: 'DIGITOVER', barrier: '1', duration: 1, pWin: 1 - (p[0] + p[1]) / 100, confident: true, reason: `0=${f(p[0])}% 1=${f(p[1])}%, 8=${f(p[8])}% 9=${f(p[9])}%, ticker on ${last}` };
  }
  if (under8) {
    return { strategy: 'over1_under8', contractType: 'DIGITUNDER', barrier: '8', duration: 1, pWin: 1 - (p[8] + p[9]) / 100, confident: true, reason: `8=${f(p[8])}% 9=${f(p[9])}%, 0=${f(p[0])}% 1=${f(p[1])}%, ticker on ${last}` };
  }
  return { strategy: 'over1_under8', contractType: 'DIGITOVER', barrier: '1', duration: 1, pWin: 0, confident: false, reason: `waiting: 0=${f(p[0])}% 1=${f(p[1])}% 8=${f(p[8])}% 9=${f(p[9])}%, last ${last}` };
}

export function predictOver4(allDigits: number[]): Candidate | null {
  const digits = allDigits.slice(-O1U8.window);
  if (digits.length < 20) return null;
  const last = digits[digits.length - 1];
  const p = digitPercents(digits)!;
  const pWin = p.slice(5).reduce((a, b) => a + b, 0) / 100;
  return { strategy: 'over4', contractType: 'DIGITOVER', barrier: '4', duration: 1, pWin, confident: last < 3, reason: last < 3 ? `pattern: last digit ${last} < 3` : `waiting for last digit < 3 (now ${last})` };
}

const TOUCH_Z = 0.6745;
const TOUCH_TICKS = 10;

function stdev(xs: number[]) {
  const m = xs.reduce((s, x) => s + x, 0) / xs.length;
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length);
}

export function predictTouch(allQuotes: number[], decimals = 2): Candidate | null {
  const recent = allQuotes.slice(-15);
  if (recent.length < 7) return null;
  const ret = (w: number[]) => w.slice(1).map((x, i) => (w[i] !== 0 ? (x - w[i]) / w[i] : 0));
  const vol = stdev(ret(recent));
  const spot = recent[recent.length - 1];
  const offset = TOUCH_Z * vol * Math.sqrt(TOUCH_TICKS) * spot;
  if (!Number.isFinite(offset) || offset <= 0) return null;
  // Vol regime: short-window σ vs the trailing 120-tick baseline.
  const base = allQuotes.slice(-QUOTE_WINDOW);
  const baseVol = base.length >= 40 ? stdev(ret(base)) : vol;
  const ratio = baseVol > 0 ? vol / baseVol : 1;
  const regime = ratio >= 1.2 ? 'HIGH' : ratio <= 0.8 ? 'LOW' : 'NORMAL';
  const touch = regime !== 'LOW';
  return {
    strategy: 'touch',
    contractType: touch ? 'ONETOUCH' : 'NOTOUCH',
    barrier: `+${Math.max(offset, 10 ** -decimals).toFixed(decimals)}`,
    duration: TOUCH_TICKS,
    pWin: 0.5,
    confident: regime !== 'NORMAL',
    reason: `σ ratio ${ratio.toFixed(2)} (${regime}), barrier +${offset.toFixed(decimals)}`,
  };
}

export function predict(id: PlatformStrategyId, quotes: number[], digits: number[], decimals: number): Candidate | null {
  switch (id) {
    case 'even_odd': return predictEvenOdd(digits);
    case 'rise_fall': return predictRiseFall(quotes);
    case 'asian': return predictAsian(quotes, 5);
    case 'over1_under8': return predictOver1Under8(digits);
    case 'over4': return predictOver4(digits);
    case 'touch': return predictTouch(quotes, decimals);
  }
}

/** Platform stake tiers by balance (lowBalancePolicy.stakeForBalance defaults). */
export function stakeForBalance(balance: number | null | undefined): number {
  const r2 = (n: number) => Number(Math.max(0, n).toFixed(2));
  const bal = balance == null || !Number.isFinite(balance) ? null : balance;
  if (bal === null) return 0.35;
  if (bal < 0.7) return bal < 0.35 ? 0.35 : r2(bal);
  if (bal < 1) return 0.35;
  if (bal < 10) return 0.8;
  if (bal <= 50) return 1;
  if (bal <= 100) return bal < 100 ? 3 : 5;
  return Math.min(500, r2(bal * 0.1));
}
