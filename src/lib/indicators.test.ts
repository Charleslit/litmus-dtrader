import { describe, expect, it } from 'vitest';
import { bollinger, describeTrend, ema, rsi, sma, smartRead, scoreSmartRead, supportResistance, trendChannel } from './indicators';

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

describe('smartRead', () => {
  const series = (f: (i: number) => number) => {
    const c = Array.from({ length: 120 }, (_, i) => f(i));
    return { c, h: c.map((x) => x + 0.3), l: c.map((x) => x - 0.3) };
  };
  it('leans Higher on a steady climb and Lower on a steady fall', () => {
    const up = series((i) => 100 + i * 0.2 + (i % 2 ? 0.1 : -0.1));
    expect(smartRead(up.h, up.l, up.c, [], 3)!.lean).toBe('Higher');
    const dn = series((i) => 200 - i * 0.2 + (i % 2 ? 0.1 : -0.1));
    expect(smartRead(dn.h, dn.l, dn.c, [], 3)!.lean).toBe('Lower');
  });
  it('makes no call on a flat zig-zag, and flags a level in the way', () => {
    const flat = series((i) => 100 + (i % 2 ? 0.2 : -0.2));
    expect(smartRead(flat.h, flat.l, flat.c, [], 3)!.lean).toBeNull();
    const dn = series((i) => 200 - i * 0.2 + (i % 2 ? 0.1 : -0.1));
    const last = dn.c[dn.c.length - 1];
    const r = smartRead(dn.h, dn.l, dn.c, [{ kind: 'support', price: last - 0.1, touches: 4 }], 3)!;
    expect(r.watch?.kind).toBe('support');
  });
  it('needs enough history', () => {
    expect(smartRead([1], [1], [1], [])).toBeNull();
  });
});

describe('scoreSmartRead', () => {
  it('scores a steady climb as right for both settle rules using non-overlapping windows', () => {
    const c = Array.from({ length: 200 }, (_, i) => 100 + i * 0.2 + (i % 2 ? 0.1 : -0.1));
    const h = c.map((x) => x + 0.3);
    const l = c.map((x) => x - 0.3);
    const e = scoreSmartRead(h, l, c, 3, 100, 'endpoint');
    expect(e.calls).toBeGreaterThan(20);
    expect(e.calls).toBeLessThanOrEqual(Math.ceil(100 / 3) + 1);
    expect(e.right / e.calls).toBeGreaterThan(0.9);
    const a = scoreSmartRead(h, l, c, 5, 100, 'asian');
    expect(a.calls).toBeGreaterThan(10);
    expect(a.calls).toBeLessThanOrEqual(Math.ceil(100 / 5) + 1);
    expect(a.right / a.calls).toBeGreaterThan(0.9);
    // Zig-zag climb: never 3 rises in a row, so Only Ups never wins; a clean climb always does.
    const zz = Array.from({ length: 200 }, (_, i) => 100 + i * 0.2 + (i % 2 ? 0.3 : -0.3));
    expect(scoreSmartRead(zz.map((x) => x + 0.5), zz.map((x) => x - 0.5), zz, 3, 100, 'runs').right).toBe(0);
    const clean = Array.from({ length: 200 }, (_, i) => 100 + i * 0.2);
    const r = scoreSmartRead(clean.map((x) => x + 0.3), clean.map((x) => x - 0.3), clean, 3, 100, 'runs');
    expect(r.calls).toBeGreaterThan(20);
    expect(r.calls).toBeLessThanOrEqual(Math.ceil(100 / 3) + 1);
    expect(r.right).toBe(r.calls);
  });

  it('steps by ahead so longer horizons never inflate sample size with overlapping windows', () => {
    const clean = Array.from({ length: 300 }, (_, i) => 100 + i * 0.2);
    const h = clean.map((x) => x + 0.3);
    const l = clean.map((x) => x - 0.3);
    const res = scoreSmartRead(h, l, clean, 10, 100, 'endpoint');
    expect(res.calls).toBeLessThanOrEqual(11);
    expect(res.calls).toBeGreaterThanOrEqual(9);
  });
});
