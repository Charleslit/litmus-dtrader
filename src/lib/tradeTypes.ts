/** Trade-type catalogue. Contract limits come live from `contracts_for`. */

export type Tone = 'up' | 'down' | 'neutral';
export type BarrierMode = 'none' | 'digit' | 'offset' | 'choices' | 'payout_per_point';

export interface Side {
  key: string;
  label: string;
  contractType: string;
  /** Used instead of contractType when "Allow equals" is on (Rise/Fall). */
  equalsType?: string;
  tone: Tone;
}

export interface TradeTypeDef {
  id: string;
  label: string;
  group: 'Directional' | 'Growth based' | 'Digit based';
  hot?: boolean;
  sides: Side[];
  duration: boolean;
  barrier: BarrierMode;
  growthRate?: boolean;
  multiplier?: boolean;
  takeProfit?: boolean;
  stopLoss?: boolean;
  allowEquals?: boolean;
  /** Contract can be closed early with `sell`. */
  sellable?: boolean;
  blurb: string;
}

export const TRADE_TYPES: TradeTypeDef[] = [
  {
    id: 'rise_fall', label: 'Rise/Fall', group: 'Directional', hot: true, duration: true, barrier: 'none', allowEquals: true,
    sides: [
      { key: 'rise', label: 'Rise', contractType: 'CALL', equalsType: 'CALLE', tone: 'up' },
      { key: 'fall', label: 'Fall', contractType: 'PUT', equalsType: 'PUTE', tone: 'down' },
    ],
    blurb: 'Predict whether the exit spot will be higher or lower than the entry spot.',
  },
  {
    id: 'higher_lower', label: 'Higher/Lower', group: 'Directional', duration: true, barrier: 'offset',
    sides: [
      { key: 'higher', label: 'Higher', contractType: 'HIGHER', tone: 'up' },
      { key: 'lower', label: 'Lower', contractType: 'LOWER', tone: 'down' },
    ],
    blurb: 'Predict whether the exit spot will finish above or below a barrier.',
  },
  {
    id: 'touch', label: 'Touch/No Touch', group: 'Directional', duration: true, barrier: 'offset',
    sides: [
      { key: 'touch', label: 'Touch', contractType: 'ONETOUCH', tone: 'up' },
      { key: 'no_touch', label: 'No Touch', contractType: 'NOTOUCH', tone: 'down' },
    ],
    blurb: 'Predict whether the price will touch the barrier at any time before expiry.',
  },
  {
    id: 'asians', label: 'Asians', group: 'Directional', duration: true, barrier: 'none',
    sides: [
      { key: 'up', label: 'Asian Up', contractType: 'ASIANU', tone: 'up' },
      { key: 'down', label: 'Asian Down', contractType: 'ASIAND', tone: 'down' },
    ],
    blurb: 'Predict whether the last tick will finish above or below the average of all ticks in the contract (5–10 ticks).',
  },
  {
    id: 'only_ups_downs', label: 'Only Ups/Only Downs', group: 'Directional', duration: true, barrier: 'none',
    sides: [
      { key: 'ups', label: 'Only Ups', contractType: 'RUNHIGH', tone: 'up' },
      { key: 'downs', label: 'Only Downs', contractType: 'RUNLOW', tone: 'down' },
    ],
    blurb: 'Win if every tick in the contract (2–5 ticks) is higher than the one before (Only Ups) or lower (Only Downs).',
  },
  {
    id: 'accumulator', label: 'Accumulators', group: 'Growth based', hot: true, duration: false, barrier: 'none',
    growthRate: true, takeProfit: true, sellable: true,
    sides: [{ key: 'buy', label: 'Buy', contractType: 'ACCU', tone: 'up' }],
    blurb: 'Your stake grows every tick the price stays inside the range. Take profit any time.',
  },
  {
    id: 'multiplier', label: 'Multipliers', group: 'Growth based', duration: false, barrier: 'none',
    multiplier: true, takeProfit: true, stopLoss: true, sellable: true,
    sides: [
      { key: 'up', label: 'Up', contractType: 'MULTUP', tone: 'up' },
      { key: 'down', label: 'Down', contractType: 'MULTDOWN', tone: 'down' },
    ],
    blurb: 'Amplify market moves without risking more than your stake.',
  },
  {
    id: 'turbos', label: 'Turbos', group: 'Growth based', duration: true, barrier: 'payout_per_point', sellable: true,
    sides: [
      { key: 'up', label: 'Up', contractType: 'TURBOSLONG', tone: 'up' },
      { key: 'down', label: 'Down', contractType: 'TURBOSSHORT', tone: 'down' },
    ],
    blurb: 'Pick a payout per point. A higher payout puts the knock-out barrier closer to spot.',
  },
  {
    id: 'vanillas', label: 'Vanillas', group: 'Growth based', duration: true, barrier: 'choices', sellable: true,
    sides: [
      { key: 'call', label: 'Call', contractType: 'VANILLALONGCALL', tone: 'up' },
      { key: 'put', label: 'Put', contractType: 'VANILLALONGPUT', tone: 'down' },
    ],
    blurb: 'Profit if the price finishes beyond your strike at expiry.',
  },
  {
    id: 'matches_differs', label: 'Matches/Differs', group: 'Digit based', duration: true, barrier: 'digit',
    sides: [
      { key: 'matches', label: 'Matches', contractType: 'DIGITMATCH', tone: 'up' },
      { key: 'differs', label: 'Differs', contractType: 'DIGITDIFF', tone: 'down' },
    ],
    blurb: 'Predict whether the last digit of the last tick matches your digit.',
  },
  {
    id: 'over_under', label: 'Over/Under', group: 'Digit based', duration: true, barrier: 'digit',
    sides: [
      { key: 'over', label: 'Over', contractType: 'DIGITOVER', tone: 'up' },
      { key: 'under', label: 'Under', contractType: 'DIGITUNDER', tone: 'down' },
    ],
    blurb: 'Predict whether the last digit will be over or under your digit.',
  },
  {
    id: 'even_odd', label: 'Even/Odd', group: 'Digit based', duration: true, barrier: 'none',
    sides: [
      { key: 'even', label: 'Even', contractType: 'DIGITEVEN', tone: 'up' },
      { key: 'odd', label: 'Odd', contractType: 'DIGITODD', tone: 'down' },
    ],
    blurb: 'Predict whether the last digit will be even or odd.',
  },
];

export const TRADE_TYPE_BY_ID = Object.fromEntries(TRADE_TYPES.map((t) => [t.id, t]));
/** Aliases used by the old fork URLs (trade_type=accumulator etc.). */
const ALIASES: Record<string, string> = {
  accumulators: 'accumulator', multipliers: 'multiplier', rise_fall_equal: 'rise_fall', high_low: 'higher_lower',
  touch_no_touch: 'touch', match_diff: 'matches_differs', over_under: 'over_under', even_odd: 'even_odd',
  turbos_long: 'turbos', asian: 'asians', asian_up: 'asians', asianu: 'asians', vanilla: 'vanillas', vanillalongcall: 'vanillas',
  runs: 'only_ups_downs', only_ups: 'only_ups_downs', only_downs: 'only_ups_downs', runhigh: 'only_ups_downs', runlow: 'only_ups_downs',
};
export function resolveTradeTypeId(id: string | null | undefined): string {
  const k = String(id || '').toLowerCase();
  if (TRADE_TYPE_BY_ID[k]) return k;
  if (ALIASES[k] && TRADE_TYPE_BY_ID[ALIASES[k]]) return ALIASES[k];
  return 'rise_fall';
}

// ------------------------------------------------------------- durations

export type DurUnit = 't' | 's' | 'm' | 'h' | 'd';
export const UNIT_SECONDS: Record<DurUnit, number> = { t: 0, s: 1, m: 60, h: 3600, d: 86400 };
export const UNIT_LABEL: Record<DurUnit, [string, string]> = {
  t: ['tick', 'ticks'], s: ['second', 'seconds'], m: ['minute', 'minutes'], h: ['hour', 'hours'], d: ['day', 'days'],
};

export function parseDur(s: string | undefined): { n: number; u: DurUnit } | null {
  const m = /^(\d+)([tsmhd])$/.exec(String(s || ''));
  return m ? { n: Number(m[1]), u: m[2] as DurUnit } : null;
}

export function formatDur(n: number, u: DurUnit) {
  return `${n} ${UNIT_LABEL[u][n === 1 ? 0 : 1]}`;
}

/** Allowed range for a unit, given contracts_for rows for the chosen contract type. */
export interface DurLimits {
  ticks?: { min: number; max: number };
  /** In seconds, for time-based expiries. */
  time?: { min: number; max: number };
}

export function durationLimits(rows: { expiry_type?: string; min_contract_duration?: string; max_contract_duration?: string }[]): DurLimits {
  const out: DurLimits = {};
  for (const r of rows) {
    const lo = parseDur(r.min_contract_duration);
    const hi = parseDur(r.max_contract_duration);
    if (!lo || !hi) continue;
    if (r.expiry_type === 'tick') out.ticks = { min: lo.n, max: hi.n };
    else if (r.expiry_type === 'intraday' || r.expiry_type === 'daily') {
      const a = lo.n * UNIT_SECONDS[lo.u];
      const b = hi.n * UNIT_SECONDS[hi.u];
      out.time = { min: Math.min(out.time?.min ?? a, a), max: Math.max(out.time?.max ?? b, b) };
    }
  }
  return out;
}

export function clampDuration(n: number, u: DurUnit, lim: DurLimits): { n: number; u: DurUnit } {
  if (u === 't') {
    if (lim.ticks) return { n: Math.min(lim.ticks.max, Math.max(lim.ticks.min, n)), u };
    if (lim.time) return { n: Math.ceil(lim.time.min / 60) || 1, u: 'm' };
    return { n, u };
  }
  if (!lim.time) return lim.ticks ? { n: lim.ticks.min, u: 't' } : { n, u };
  const secs = n * UNIT_SECONDS[u];
  if (secs < lim.time.min) {
    const nn = Math.ceil(lim.time.min / UNIT_SECONDS[u]);
    return { n: nn, u };
  }
  if (secs > lim.time.max) return { n: Math.floor(lim.time.max / UNIT_SECONDS[u]), u };
  return { n, u };
}
