/**
 * The platform's HOUSE ladder and RIDER profiles, ported from subscriber-platform
 * (utils/ridePolicy.ts + DerivExecutionService dispatch, lowBalancePolicy defaults).
 *
 * HOUSE  — stake from the balance ladder. After a single winning trade (≤ 2 h old)
 *          with cash ≥ $10 (or already riding and cash ≥ $5), ride: first ride =
 *          last stake + last profit, later rides = last profit only. Never leave
 *          less than $10 or stake more than 25% of cash. A loss → back to the ladder.
 * RIDER  — same sizing, but rides even on a thin book and with no age limit.
 * While riding, trades stay on the last winning contract family.
 */
import { stakeForBalance } from './platformSignals';

export const RIDE = { enter: 10, exit: 5, maxAgeMs: 2 * 60 * 60 * 1000, cashCap: 0.25 };

export type Profile = 'HOUSE' | 'RIDER';

export interface LastFill {
  stake: number;
  profit: number;
  won: boolean;
  at: number;
  contractType: string;
}

export interface RideSize {
  stake: number;
  mode: 'first' | 'profit' | 'none';
  reason: string;
}

/** Exact port of ridePolicy.sizeRideStake. */
export function sizeRideStake(o: { houseStake: number; lastStake: number; lastProfit: number; knownBal: number; reserve: number; cashCap: number }): RideSize {
  const house = Math.max(0, Number(o.houseStake) || 0);
  const lastStake = Math.max(0, Number(o.lastStake) || 0);
  const lastProfit = Number(o.lastProfit) || 0;
  const bal = Number(o.knownBal);
  if (!Number.isFinite(bal) || bal <= 0 || !(lastProfit > 0)) return { stake: house, mode: 'none', reason: 'no_profit' };
  const alreadyRiding = lastStake > house + 0.05;
  const raw = alreadyRiding ? lastProfit : lastStake + lastProfit;
  const reserve = Math.max(0, Number(o.reserve) || 0);
  const maxLeave = Math.max(0, bal - reserve - 0.01);
  const pct = Math.max(0, Math.min(1, Number(o.cashCap) || 0.25));
  const maxRide = Math.min(maxLeave, bal * pct, Math.max(0, bal - 0.01));
  const boosted = Number(Math.min(raw, maxRide).toFixed(2));
  if (!(boosted > house)) return { stake: house, mode: 'none', reason: alreadyRiding ? 'profit_clipped' : 'first_clipped' };
  return { stake: boosted, mode: alreadyRiding ? 'profit' : 'first', reason: alreadyRiding ? 'profit_only' : 'stake_plus_profit' };
}

export function contractFamilyKey(t: string): string {
  const c = String(t || '').toUpperCase();
  if (c === 'DIGITEVEN' || c === 'DIGITODD') return 'parity';
  if (['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(c)) return 'digit-barrier';
  if (c === 'CALL' || c === 'PUT') return 'risefall';
  if (c === 'ASIANU' || c === 'ASIAND') return 'asian';
  if (c === 'ONETOUCH' || c === 'NOTOUCH') return 'touch';
  if (c === 'MULTUP' || c === 'MULTDOWN') return 'mult';
  return c;
}

/** Contract defaults when a ride pins the last winning contract (ridePolicy.rideContractDefaults). */
export function rideContractDefaults(t: string): { duration: number; barrier?: string } {
  const c = String(t || '').toUpperCase();
  if (c === 'ASIANU' || c === 'ASIAND') return { duration: 5 };
  if (['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(c)) return { duration: 1, barrier: '4' };
  return { duration: 1 };
}

export interface LadderDecision {
  stake: number;
  riding: boolean;
  /** When riding and the new signal is another family, trade this contract instead. */
  pinContract?: string;
  note: string;
}

/** Stake (and ride pin) for the next trade, as the dispatcher would size it. */
export function ladderDecision(profile: Profile, balance: number | null, last: LastFill | null, now = Date.now()): LadderDecision {
  const house = stakeForBalance(balance);
  const bal = balance ?? 0;
  if (!last || !last.won || !(last.profit > 0) || !(bal > 0)) {
    return { stake: house, riding: false, note: `ladder ${house.toFixed(2)}` };
  }
  const fresh = profile === 'RIDER' || now - last.at <= RIDE.maxAgeMs;
  const alreadyRiding = last.stake > house;
  const ride = fresh && (profile === 'RIDER' || bal >= RIDE.enter || (alreadyRiding && bal >= RIDE.exit));
  if (!ride) return { stake: house, riding: false, note: `ladder ${house.toFixed(2)} (balance under $${RIDE.enter} for a ride)` };
  const sized = sizeRideStake({ houseStake: house, lastStake: last.stake, lastProfit: last.profit, knownBal: bal, reserve: RIDE.enter, cashCap: RIDE.cashCap });
  if (sized.mode === 'none') return { stake: house, riding: false, note: `ladder ${house.toFixed(2)} (${sized.reason.replace('_', ' ')})` };
  return {
    stake: sized.stake,
    riding: true,
    pinContract: last.contractType,
    note: sized.mode === 'first'
      ? `ride ${last.stake.toFixed(2)}+${last.profit.toFixed(2)} → ${sized.stake.toFixed(2)}`
      : `ride profit-only → ${sized.stake.toFixed(2)}`,
  };
}
