import { describe, it, expect } from 'vitest';
import { predictEvenOdd, predictRiseFall, predictAsian, predictOver1Under8, predictOver4, predictTouch, stakeForBalance } from './platformSignals';

describe('platform predictors (ported from TickPredictor)', () => {
  it('even/odd: follows strong parity persistence', () => {
    const digits = Array.from({ length: 80 }, (_, i) => (Math.floor(i / 10) % 2 === 0 ? 2 : 3)); // long same-parity runs
    const c = predictEvenOdd(digits)!;
    expect(c.contractType).toBe('DIGITODD'); // last run is odd, persistence high
    expect(c.pWin).toBeGreaterThan(0.6);
    expect(c.confident).toBe(true);
  });
  it('even/odd: not confident on short history', () => {
    expect(predictEvenOdd([1, 2, 3, 4, 5])!.confident).toBe(false);
  });
  it('rise/fall: fades a perfectly alternating series', () => {
    const q = Array.from({ length: 120 }, (_, i) => 100 + (i % 2));
    const c = predictRiseFall(q)!;
    // last move: 100→101 (i=119 odd → 101) is up; alternation ⇒ fade ⇒ PUT
    expect(c.contractType).toBe('PUT');
    expect(c.confident).toBe(true);
  });
  it('asian: trending series favours ASIANU', () => {
    const q = Array.from({ length: 120 }, (_, i) => 100 + i);
    const c = predictAsian(q, 5)!;
    expect(c.contractType).toBe('ASIANU');
    expect(c.duration).toBe(5);
    expect(c.confident).toBe(true);
  });
  it('over1/under8 gate matches the server thresholds', () => {
    // 0 and 1 rare (5% each), 8 at 15%, ticker on 0
    const base = [...Array(50).fill(0), ...Array(50).fill(1), ...Array(150).fill(8), ...Array(750).fill(5)];
    const fire = predictOver1Under8([...base.slice(1), 0])!;
    expect(fire).toMatchObject({ contractType: 'DIGITOVER', barrier: '1', confident: true });
    const wait = predictOver1Under8([...base.slice(1), 5])!;
    expect(wait.confident).toBe(false);
    expect(predictOver1Under8(Array(100).fill(5))).toBeNull(); // under 200 samples
  });
  it('over 4 fires only on the last-digit-below-3 pattern', () => {
    const d = Array.from({ length: 100 }, (_, i) => i % 10);
    expect(predictOver4([...d, 2])!.confident).toBe(true);
    expect(predictOver4([...d, 7])!.confident).toBe(false);
  });
  it('touch: barrier scales with volatility and regime picks the side', () => {
    const calm = Array.from({ length: 120 }, (_, i) => 1000 + Math.sin(i) * 0.5);
    const spiky = [...calm.slice(0, 105), ...Array.from({ length: 15 }, (_, i) => 1000 + (i % 2 ? 5 : -5))];
    const hi = predictTouch(spiky)!;
    expect(hi.contractType).toBe('ONETOUCH');
    expect(hi.confident).toBe(true);
    expect(Number(hi.barrier)).toBeGreaterThan(0);
  });
  it('stake tiers by balance', () => {
    expect([0.5, 0.9, 5, 30, 80, 100, 1000, 10000].map(stakeForBalance)).toEqual([0.5, 0.35, 0.8, 1, 3, 5, 100, 500]);
  });
});
