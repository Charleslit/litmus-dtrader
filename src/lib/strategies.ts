/**
 * Automate: stake strategies, entry signals and stop rules. Pure logic, unit-tested.
 */

export type StrategyId = 'fixed' | 'martingale' | 'dalembert' | 'paroli' | 'oscar' | 'fibonacci' | 'balance_tiers' | 'house_ladder' | 'rider' | 'ride_lock';

export interface StrategyDef {
  id: StrategyId;
  label: string;
  blurb: string;
  /** Which tuning field the strategy uses. */
  knob: 'none' | 'multiplier' | 'unit' | 'wins' | 'rides';
}

export const STRATEGIES: StrategyDef[] = [
  { id: 'ride_lock', label: 'Ride & Lock', knob: 'rides', blurb: 'Profit-only rides: after a win the next stake is only the profit — your base is never in a ride. Wins keep compounding the pot for up to N rides, then it is banked. A lost ride gives back only that profit. Pair it with the profit lock below.' },
  { id: 'fixed', label: 'Fixed stake', knob: 'none', blurb: 'Same stake every trade. Lowest risk.' },
  { id: 'martingale', label: 'Martingale', knob: 'multiplier', blurb: 'Multiply the stake after a loss, reset after a win. Recovers losses fast, but stakes grow quickly.' },
  { id: 'dalembert', label: "D'Alembert", knob: 'unit', blurb: 'Add one unit after a loss, remove one after a win. Gentler than Martingale.' },
  { id: 'paroli', label: 'Paroli (reverse Martingale)', knob: 'wins', blurb: 'Double after a win, reset after a loss or after a set number of wins in a row. Rides winning streaks.' },
  { id: 'oscar', label: "Oscar's Grind", knob: 'unit', blurb: 'Raise by one unit after a win, keep the stake after a loss; each cycle aims for one unit of profit.' },
  { id: 'house_ladder', label: 'HOUSE ladder', knob: 'none', blurb: 'Our dispatcher profile: balance ladder stakes; after a single win with $10+ it rides (stake + profit, then profit only), always leaving $10 and never over 25% of cash. A loss drops back to the ladder.' },
  { id: 'rider', label: 'RIDER', knob: 'none', blurb: 'Like HOUSE, but rides every fresh win even on a small balance and with no 2-hour limit. Still leaves $10 and caps at 25% of cash.' },
  { id: 'balance_tiers', label: 'Platform tiers', knob: 'none', blurb: 'The Signal Engine\'s stake: sized from your balance before every trade (0.35 → 0.80 → 1 → 3 → 5, then 10% up to 500). No progression.' },
  { id: 'fibonacci', label: 'Fibonacci', knob: 'none', blurb: 'Move one step up the Fibonacci ladder after a loss, two steps back after a win.' },
];

export interface StrategyConfig {
  id: StrategyId;
  initialStake: number;
  /** Martingale growth factor. */
  multiplier: number;
  /** D'Alembert / Oscar unit (currency). */
  unit: number;
  /** Paroli: reset after this many wins in a row. */
  parolWins: number;
  /** Ride & Lock: maximum ridden (profit-only) trades before banking. */
  bankAfter?: number;
  /** Stakes are capped here; at the cap the stake resets to initial. 0 = no cap. */
  maxStake: number;
}

export interface StrategyState {
  stake: number;
  /** Fibonacci ladder index. */
  fibIndex: number;
  /** Paroli: current win streak inside the cycle. */
  winRun: number;
  /** Oscar: P/L of the current cycle. */
  cycleProfit: number;
  /** Ride & Lock: profit riding on top of the base, and wins in the current ride. */
  pot?: number;
  rideWins?: number;
}

export function initialState(cfg: StrategyConfig): StrategyState {
  return { stake: round2(cfg.initialStake), fibIndex: 0, winRun: 0, cycleProfit: 0, pot: 0, rideWins: 0 };
}

const round2 = (n: number) => Math.round(n * 100) / 100;
/** Deriv's smallest stake; a pot below this is banked instead of ridden. */
export const MIN_STAKE = 0.35;

function fib(i: number) {
  let a = 1;
  let b = 1;
  for (let k = 0; k < i; k++) [a, b] = [b, a + b];
  return a;
}

/** Stake for the next trade, given the result of the last one. */
export function nextState(cfg: StrategyConfig, s: StrategyState, won: boolean, profit: number): StrategyState {
  const base = cfg.initialStake;
  let n: StrategyState = { ...s };
  switch (cfg.id) {
    case 'fixed':
    case 'balance_tiers': // sized from balance by the runner
    case 'house_ladder':
    case 'rider':
      n.stake = base;
      break;
    case 'martingale':
      n.stake = won ? base : s.stake * Math.max(1, cfg.multiplier);
      break;
    case 'dalembert':
      n.stake = won ? Math.max(base, s.stake - cfg.unit) : s.stake + cfg.unit;
      break;
    case 'paroli': {
      const run = won ? s.winRun + 1 : 0;
      if (!won || run >= Math.max(1, cfg.parolWins)) {
        n.stake = base;
        n.winRun = 0;
      } else {
        n.stake = s.stake * 2;
        n.winRun = run;
      }
      break;
    }
    case 'oscar': {
      const cycle = s.cycleProfit + profit;
      if (cycle >= cfg.unit) {
        n = { ...n, stake: base, cycleProfit: 0 };
      } else {
        let st = won ? s.stake + cfg.unit : s.stake;
        // Never stake more than needed to finish the cycle at +1 unit.
        const needed = cfg.unit - cycle;
        if (won && st > needed && needed > 0) st = Math.max(base, needed);
        n = { ...n, stake: st, cycleProfit: cycle };
      }
      break;
    }
    case 'ride_lock': {
      // Profit-only: a ride stakes only the pot (profit), never the base.
      const maxRides = Math.max(0, cfg.bankAfter ?? 2);
      const wasRide = (s.pot ?? 0) >= MIN_STAKE;
      let pot = 0;
      let rides = 0;
      if (won && wasRide) {
        rides = (s.rideWins ?? 0) + 1;
        pot = rides >= maxRides ? 0 : round2((s.pot ?? 0) + Math.max(0, profit)); // max rides → bank
        if (pot === 0) rides = 0;
      } else if (won && maxRides > 0) {
        pot = round2(Math.max(0, profit)); // base win → its profit becomes the first ride
      }
      if (pot < MIN_STAKE) { pot = 0; rides = 0; } // too small to ride: bank it
      n.pot = pot;
      n.rideWins = rides;
      n.stake = pot > 0 ? pot : base;
      break;
    }
    case 'fibonacci': {
      const idx = won ? Math.max(0, s.fibIndex - 2) : s.fibIndex + 1;
      n.fibIndex = idx;
      n.stake = base * fib(idx);
      break;
    }
  }
  n.stake = round2(n.stake);
  if (cfg.maxStake > 0 && n.stake > cfg.maxStake) {
    // Cap hit: take the loss and restart the progression.
    return initialState(cfg);
  }
  return n;
}

// ------------------------------------------------------------- side selection

export type SideMode = 'fixed' | 'alternate' | 'switch_on_loss';

export function nextSide(mode: SideMode, sides: string[], current: string, lastWon: boolean | null): string {
  if (sides.length < 2 || lastWon === null) return current;
  const other = sides.find((s) => s !== current) || current;
  if (mode === 'alternate') return other;
  if (mode === 'switch_on_loss') return lastWon ? current : other;
  return current;
}

// ------------------------------------------------------------- entry signal

/**
 * Would a one-tick contract of this type have won on this tick?
 * Defined for digit contracts and 1-tick Rise/Fall; null when not computable.
 */
export function tickOutcome(
  contractType: string, digit: number, prevQuote: number | null, quote: number, barrier: number,
  /** Average of the last N ticks (Asians); null when not enough history. */
  avg: number | null = null,
): boolean | null {
  switch (contractType) {
    case 'ASIANU': return avg == null ? null : quote > avg;
    case 'ASIAND': return avg == null ? null : quote < avg;
    case 'DIGITEVEN': return digit % 2 === 0;
    case 'DIGITODD': return digit % 2 === 1;
    case 'DIGITOVER': return digit > barrier;
    case 'DIGITUNDER': return digit < barrier;
    case 'DIGITMATCH': return digit === barrier;
    case 'DIGITDIFF': return digit !== barrier;
    case 'CALL': case 'CALLE': return prevQuote == null ? null : quote > prevQuote;
    case 'PUT': case 'PUTE': return prevQuote == null ? null : quote < prevQuote;
    default: return null;
  }
}

export type EntryMode = 'immediate' | 'after_misses' | 'after_hits';

/** Count how many of the most recent outcomes in a row equal `want`. */
export function trailingRun(outcomes: (boolean | null)[], want: boolean): number {
  let n = 0;
  for (let i = outcomes.length - 1; i >= 0; i--) {
    if (outcomes[i] === want) n++;
    else break;
  }
  return n;
}

export function entryReady(mode: EntryMode, outcomes: (boolean | null)[], n: number): boolean {
  if (mode === 'immediate') return true;
  return trailingRun(outcomes, mode === 'after_hits') >= Math.max(1, n);
}

// ------------------------------------------------------------- stop rules

export interface StopRules {
  takeProfit: number; // 0 = off
  stopLoss: number; // 0 = off
  maxTrades: number; // 0 = off
  maxConsecutiveLosses: number; // 0 = off
  maxMinutes: number; // 0 = off
  /** Trailing profit lock: arms once session profit reaches this (0 = off) … */
  lockArm?: number;
  /** … then stops if profit falls back to this % of the best profit reached. */
  lockKeepPct?: number;
}

export interface RunStats {
  trades: number;
  wins: number;
  losses: number;
  profit: number;
  lossStreak: number;
  startedAt: number;
  /** Best session profit reached (for the profit lock). */
  peak?: number;
}

/** Profit currently protected by the trailing lock, or null when not armed. */
export function lockedProfit(r: StopRules, st: RunStats): number | null {
  const arm = r.lockArm ?? 0;
  const peak = st.peak ?? Math.max(0, st.profit);
  if (!(arm > 0) || peak < arm) return null;
  return Math.round(peak * Math.min(100, Math.max(0, r.lockKeepPct ?? 50))) / 100;
}

export function stopReason(r: StopRules, st: RunStats, now = Date.now(), nextStake = 0): string | null {
  if (r.takeProfit > 0 && st.profit >= r.takeProfit) return `Take profit reached (+${st.profit.toFixed(2)})`;
  const lock = lockedProfit(r, st);
  if (lock !== null && st.profit <= lock) return `Profit lock: banked ${st.profit >= 0 ? '+' : ''}${st.profit.toFixed(2)} (best was +${(st.peak ?? 0).toFixed(2)})`;
  if (r.stopLoss > 0 && st.profit <= -r.stopLoss) return `Stop loss reached (${st.profit.toFixed(2)})`;
  // Don't open a trade that could push the loss past the stop-loss.
  if (r.stopLoss > 0 && nextStake > 0 && st.profit - nextStake < -r.stopLoss - 1e-9) {
    return `Next stake (${nextStake.toFixed(2)}) could breach the stop loss`;
  }
  if (r.maxTrades > 0 && st.trades >= r.maxTrades) return `Reached ${r.maxTrades} trades`;
  if (r.maxConsecutiveLosses > 0 && st.lossStreak >= r.maxConsecutiveLosses) return `${st.lossStreak} losses in a row`;
  if (r.maxMinutes > 0 && now - st.startedAt >= r.maxMinutes * 60_000) return `Time limit (${r.maxMinutes} min) reached`;
  return null;
}
