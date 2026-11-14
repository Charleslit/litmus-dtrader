import { describe, expect, it } from 'vitest';
import { bollinger, describeTrend, ema, rsi, sma, supportResistance, trendChannel } from './indicators';

describe('indicators', () => {
  it('sma and ema line up with the input', () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e.slice(0, 2)).toEqual([null, null]);
    expect(e[2]).toBe(2);
    expect(e[4]).toBeCloseTo(4, 5);
  });

  it('bollinger is mid ± k·sd', () => {
    const b = bollinger([1, 1, 1, 1, 5], 5, 2);
    expect(b.mid[4]).toBeCloseTo(1.8, 6);
    expect((b.upper[4] as number) - (b.mid[4] as number)).toBeCloseTo((b.mid[4] as number) - (b.lower[4] as number), 9);
  });

  it('rsi is 100 on a straight rise and ~50 on a zig-zag', () => {
    const up = Array.from({ length: 30 }, (_, i) => i);
    expect(rsi(up, 14)[29]).toBe(100);
    const zig = Array.from({ length: 60 }, (_, i) => (i % 2 ? 1 : 0));
    expect(rsi(zig, 14)[59] as number).toBeGreaterThan(40);
    expect(rsi(zig, 14)[59] as number).toBeLessThan(60);
  });

  it('finds support below and resistance above from repeated swings', () => {
    const highs: number[] = [];
    const lows: number[] = [];
    for (let i = 0; i < 80; i++) {
      const phase = i % 10;
      const mid = phase < 5 ? 100 + phase : 110 - phase; // zig-zag between ~100 and ~105
      highs.push(mid + 0.2);
      lows.push(mid - 0.2);
    }
    const lv = supportResistance(highs, lows, 102.5);
    const sup = lv.find((l) => l.kind === 'support');
    const res = lv.find((l) => l.kind === 'resistance');
    expect(sup && Math.abs(sup.price - 99.8)).toBeLessThan(0.5);
    expect(res && Math.abs(res.price - 105.2)).toBeLessThan(0.5);
  });

  it('trend channel recovers a slope and names it', () => {
    const vals = Array.from({ length: 120 }, (_, i) => 100 + i * 0.1 + (i % 2 ? 0.05 : -0.05));
    const ch = trendChannel(vals, 100)!;
    expect(ch.slope).toBeCloseTo(0.1, 2);
    expect(describeTrend(ch, vals[vals.length - 1])).toBe('Uptrend');
    expect(describeTrend({ slope: 0, band: 1 }, 100)).toBe('Sideways');
  });
});
