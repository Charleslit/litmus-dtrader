/**
 * Measured win rates for the platform strategies. Every confident signal is scored
 * against what the market actually did (whether or not it was traded), and Platform
 * Auto ranks by these measured rates instead of each model's own pWin claim.
 */
import type { Candidate, PlatformStrategyId } from './platformSignals';

export interface Tally {
  n: number;
  w: number;
}

/** Prior strength: a measured rate needs this many samples to count as much as the base rate. */
export const PRIOR_WEIGHT = 50;
/** Exponential forgetting: once a tally passes this, it is halved so recent markets dominate. */
export const TALLY_CAP = 3000;

/**
 * What the contract wins with no predictive skill at all. Digit contracts use the
 * candidate's own frequency estimate (Over 1 ≈ 80%), the 50/50 contracts use 0.5.
 */
export function baseRate(c: Candidate): number {
  // Over 1 / Under 8 win on 8 of 10 digits; Over 4 on 5 of 10. Use the live digit
  // frequency when the candidate carries one, else the uniform rate.
  if (c.strategy === 'over1_under8') return c.pWin > 0 ? c.pWin : 0.8;
  if (c.strategy === 'over4') return c.pWin > 0 ? c.pWin : 0.5;
  return 0.5;
}

/**
 * Conservative rate for ranking. The base rate is structural (how often the contract
 * wins with no skill), so only the claimed skill above it is doubted: positive skill
 * counts only beyond one standard error, negative skill counts in full. A lucky short
 * run therefore can't outrank a cheaper contract; real, sustained skill still can.
 */
export function conservativeRate(t: Tally | undefined, prior: number, k = PRIOR_WEIGHT): number {
  const p = measuredRate(t, prior, k);
  const skill = p - prior;
  if (skill <= 0) return p;
  const se = Math.sqrt((p * (1 - p)) / ((t?.n ?? 0) + k));
  return prior + Math.max(0, skill - se);
}

/** Bayesian-shrunk measured win rate. */
export function measuredRate(t: Tally | undefined, prior: number, k = PRIOR_WEIGHT): number {
  const n = t?.n ?? 0;
  const w = t?.w ?? 0;
  return (w + prior * k) / (n + k);
}

export function addResult(t: Tally | undefined, won: boolean): Tally {
  let n = (t?.n ?? 0) + 1;
  let w = (t?.w ?? 0) + (won ? 1 : 0);
  if (n > TALLY_CAP) {
    n /= 2;
    w /= 2;
  }
  return { n, w };
}

/**
 * Did the contract a candidate describes win, if bought right after tick `i`?
 * Entry is tick i+1; an N-tick contract settles on tick i+1+N.
 * Returns null when the future ticks are not known yet.
 */
export function scoreCandidate(c: Candidate, quotes: number[], digits: number[], i: number): boolean | null {
  const exit = i + 1 + c.duration;
  if (exit >= quotes.length) return null;
  switch (c.contractType) {
    case 'DIGITEVEN': return digits[exit] % 2 === 0;
    case 'DIGITODD': return digits[exit] % 2 === 1;
    case 'DIGITOVER': return digits[exit] > Number(c.barrier);
    case 'DIGITUNDER': return digits[exit] < Number(c.barrier);
    case 'CALL': return quotes[exit] > quotes[i + 1];
    case 'PUT': return quotes[exit] < quotes[i + 1];
    case 'ASIANU':
    case 'ASIAND': {
      const w = quotes.slice(i + 2, exit + 1);
      const avg = w.reduce((a, b) => a + b, 0) / w.length;
      return c.contractType === 'ASIANU' ? quotes[exit] > avg : quotes[exit] < avg;
    }
    default:
      return null; // Touch needs barrier-path data; it keeps Deriv's implied price instead.
  }
}

export type Tallies = Partial<Record<PlatformStrategyId, Tally>>;

/**
 * Predicted vs result by duration: every confident signal is also scored as if it had
 * been bought for each of these tick durations, keeping the model's predicted win
 * probability next to what actually happened. Display only; ranking uses Tallies.
 */
export const DURATIONS = [1, 2, 3, 5, 10] as const;
export interface DurTally {
  n: number;
  w: number;
  /** Sum of the model's predicted win probability over the n signals. */
  p: number;
}
export type DurTallies = Partial<Record<PlatformStrategyId, Record<number, DurTally>>>;

export function addDurResult(t: DurTally | undefined, won: boolean, pWin: number): DurTally {
  let n = (t?.n ?? 0) + 1;
  let w = (t?.w ?? 0) + (won ? 1 : 0);
  let p = (t?.p ?? 0) + (Number.isFinite(pWin) ? pWin : 0.5);
  if (n > TALLY_CAP) {
    n /= 2;
    w /= 2;
    p /= 2;
  }
  return { n, w, p };
}

/** Expected value per $1 using the measured rate (Touch: Deriv's implied probability). */
export function measuredEV(c: Candidate, tallies: Tallies, payoutRatio: number, impliedP?: number): { p: number; ev: number } {
  if (c.strategy === 'touch' && impliedP != null) return { p: impliedP, ev: impliedP * (1 + payoutRatio) - 1 };
  const t = tallies[c.strategy];
  const p = measuredRate(t, baseRate(c));
  const pLow = conservativeRate(t, baseRate(c));
  return { p, ev: pLow * (1 + payoutRatio) - 1 };
}
