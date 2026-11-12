import { describe, it, expect } from 'vitest';
import { initialState, nextState, nextSide, tickOutcome, entryReady, trailingRun, stopReason, lockedProfit, type StrategyConfig } from './strategies';

const cfg = (o: Partial<StrategyConfig>): StrategyConfig => ({
  id: 'fixed', initialStake: 1, multiplier: 2, unit: 1, parolWins: 3, maxStake: 0, ...o,
});

function play(c: StrategyConfig, results: boolean[], payoutRatio = 0.95) {
  let s = initialState(c);
  const stakes = [s.stake];
  for (const w of results) {
    s = nextState(c, s, w, w ? s.stake * payoutRatio : -s.stake);
    stakes.push(s.stake);
  }
  return stakes;
}

describe('stake strategies', () => {
  it('martingale multiplies on loss and resets on win', () => {
    expect(play(cfg({ id: 'martingale' }), [false, false, false, true])).toEqual([1, 2, 4, 8, 1]);
  });
  it('martingale resets when the max stake would be exceeded', () => {
    expect(play(cfg({ id: 'martingale', maxStake: 5 }), [false, false, false])).toEqual([1, 2, 4, 1]);
  });
  it("d'alembert steps by one unit and never goes below the base", () => {
    expect(play(cfg({ id: 'dalembert', unit: 0.5 }), [false, false, true, true, true])).toEqual([1, 1.5, 2, 1.5, 1, 1]);
  });
  it('paroli doubles on wins and resets after the win target', () => {
    expect(play(cfg({ id: 'paroli', parolWins: 3 }), [true, true, true, true, false])).toEqual([1, 2, 4, 1, 2, 1]);
  });
  it('fibonacci climbs on losses and steps back two on a win', () => {
    expect(play(cfg({ id: 'fibonacci' }), [false, false, false, false, true])).toEqual([1, 1, 2, 3, 5, 2]);
  });
  it("oscar's grind resets once a cycle makes one unit", () => {
    // lose 1 (-1), lose 1 (-2), win 1 (-1) → raise to 2 (exactly what finishes at +1), win 2 (+1) → reset
    expect(play(cfg({ id: 'oscar' }), [false, false, true, true], 1)).toEqual([1, 1, 1, 2, 1]);
    // never stakes more than needed to finish the cycle
    expect(play(cfg({ id: 'oscar' }), [false, true], 1)).toEqual([1, 1, 1]);
  });
});

describe('sides', () => {
  it('alternates and switches on loss', () => {
    expect(nextSide('alternate', ['a', 'b'], 'a', true)).toBe('b');
    expect(nextSide('switch_on_loss', ['a', 'b'], 'a', true)).toBe('a');
    expect(nextSide('switch_on_loss', ['a', 'b'], 'a', false)).toBe('b');
    expect(nextSide('fixed', ['a', 'b'], 'a', false)).toBe('a');
  });
});

describe('entry signal', () => {
  it('computes single-tick outcomes', () => {
    expect(tickOutcome('DIGITEVEN', 4, null, 1, 0)).toBe(true);
    expect(tickOutcome('DIGITOVER', 4, null, 1, 5)).toBe(false);
    expect(tickOutcome('CALL', 0, 10, 11, 0)).toBe(true);
    expect(tickOutcome('CALL', 0, null, 11, 0)).toBeNull();
    expect(tickOutcome('ACCU', 0, 1, 2, 0)).toBeNull();
    expect(tickOutcome('ASIANU', 0, null, 11, 0, 10)).toBe(true);
    expect(tickOutcome('ASIAND', 0, null, 11, 0, 10)).toBe(false);
    expect(tickOutcome('ASIANU', 0, null, 11, 0, null)).toBeNull();
  });
  it('waits for N misses / hits in a row', () => {
    const o = [true, false, false, false];
    expect(trailingRun(o, false)).toBe(3);
    expect(entryReady('after_misses', o, 3)).toBe(true);
    expect(entryReady('after_misses', o, 4)).toBe(false);
    expect(entryReady('after_hits', o, 1)).toBe(false);
    expect(entryReady('immediate', [], 5)).toBe(true);
  });
});

describe('stop rules', () => {
  const base = { trades: 3, wins: 1, losses: 2, profit: 0, lossStreak: 2, startedAt: 0 };
  const off = { takeProfit: 0, stopLoss: 0, maxTrades: 0, maxConsecutiveLosses: 0, maxMinutes: 0 };
  it('fires the right rule', () => {
    expect(stopReason({ ...off, takeProfit: 5 }, { ...base, profit: 5.2 }, 0)).toMatch(/Take profit/);
    expect(stopReason({ ...off, stopLoss: 5 }, { ...base, profit: -5 }, 0)).toMatch(/Stop loss/);
    expect(stopReason({ ...off, stopLoss: 5 }, { ...base, profit: -2 }, 0, 4)).toMatch(/breach/);
    expect(stopReason({ ...off, maxConsecutiveLosses: 2 }, base, 0)).toMatch(/2 losses/);
    expect(stopReason({ ...off, maxMinutes: 1 }, base, 60_000)).toMatch(/Time limit/);
    expect(stopReason(off, base, 0, 100)).toBeNull();
  });
});

describe('Ride & Lock (profit-only)', () => {
  const c = cfg({ id: 'ride_lock', initialStake: 2, bankAfter: 2 });
  it('rides only the profit, compounding the pot, then banks after 2 rides', () => {
    // base 2 wins +1.91 → ride 1.91 wins +1.82 → ride 3.73 wins → banked → base 2
    expect(play(c, [true, true, true], 0.953)).toEqual([2, 1.91, 3.73, 2]);
  });
  it('a lost ride gives back only the profit — never the base', () => {
    const stakes = play(c, [true, true, false], 0.953); // +1.91, +1.82, -3.73
    expect(stakes).toEqual([2, 1.91, 3.73, 2]);
    const pl = 2 * 0.953 + 1.91 * 0.953 - 3.73;
    expect(Math.abs(pl)).toBeLessThan(0.02); // the streak nets ~0: the base trade's win is all that was risked
  });
  it('a base loss stays at the base; max rides 0 never rides', () => {
    expect(play(c, [false, false], 0.953)).toEqual([2, 2, 2]);
    expect(play(cfg({ id: 'ride_lock', initialStake: 2, bankAfter: 0 }), [true, true], 0.953)).toEqual([2, 2, 2]);
  });
  it('banks profit too small to ride (under 0.35)', () => {
    expect(play(cfg({ id: 'ride_lock', initialStake: 0.35, bankAfter: 2 }), [true], 0.953)).toEqual([0.35, 0.35]);
  });
});

describe('trailing profit lock', () => {
  const rules = { takeProfit: 0, stopLoss: 20, maxTrades: 0, maxConsecutiveLosses: 0, maxMinutes: 0, lockArm: 10, lockKeepPct: 50 };
  const st = (profit: number, peak: number) => ({ trades: 5, wins: 3, losses: 2, profit, lossStreak: 0, startedAt: 0, peak });
  it('is not armed below the trigger', () => {
    expect(lockedProfit(rules, st(8, 9))).toBeNull();
    expect(stopReason(rules, st(1, 9), 0)).toBeNull();
  });
  it('protects half the peak once armed', () => {
    expect(lockedProfit(rules, st(12, 14))).toBe(7);
    expect(stopReason(rules, st(8, 14), 0)).toBeNull();
    expect(stopReason(rules, st(7, 14), 0)).toMatch(/Profit lock: banked \+7.00 \(best was \+14.00\)/);
  });
});

