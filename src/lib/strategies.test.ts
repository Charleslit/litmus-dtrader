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

describe('Ride & Lock', () => {
  const c = cfg({ id: 'ride_lock', initialStake: 3, bankAfter: 2 });
  it('rides base + profit, banks after 2 wins in a row', () => {
    // 3 wins (+2.86) → 5.86; wins again → banked → back to 3
    expect(play(c, [true, true], 0.953)).toEqual([3, 5.86, 3]);
  });
  it('a loss drops straight back to the base', () => {
    expect(play(c, [true, false, true], 0.953)).toEqual([3, 5.86, 3, 5.86]);
  });
  it('bank after 3 compounds the pot once more', () => {
    // 3 → 5.86 → 5.86 wins +5.58 → pot 8.44 → 11.44 → banked
    expect(play(cfg({ id: 'ride_lock', initialStake: 3, bankAfter: 3 }), [true, true, true], 0.953)).toEqual([3, 5.86, 11.44, 3]);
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

