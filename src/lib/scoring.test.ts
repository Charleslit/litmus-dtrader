import { describe, it, expect } from 'vitest';
import { measuredRate, addResult, scoreCandidate, measuredEV, baseRate, conservativeRate, TALLY_CAP } from './scoring';
import type { Candidate } from './platformSignals';

const cand = (o: Partial<Candidate>): Candidate => ({ strategy: 'even_odd', contractType: 'DIGITEVEN', duration: 1, pWin: 0.53, confident: true, reason: '', ...o });

describe('measured win rates', () => {
  it('starts at the base rate and moves with evidence', () => {
    expect(measuredRate(undefined, 0.5)).toBe(0.5);
    expect(measuredRate({ n: 10, w: 10 }, 0.5)).toBeCloseTo((10 + 25) / 60); // 10 lucky wins barely move it
    expect(measuredRate({ n: 2000, w: 1100 }, 0.5)).toBeCloseTo(0.5488, 3); // lots of data dominates
  });
  it('forgets slowly so recent markets count more', () => {
    const t = addResult({ n: TALLY_CAP, w: 1500 }, true);
    expect(t.n).toBeCloseTo((TALLY_CAP + 1) / 2);
    expect(t.w).toBeCloseTo(1501 / 2);
  });
  it('uses the honest base rate, not the model claim', () => {
    expect(baseRate(cand({ pWin: 0.56 }))).toBe(0.5);
    expect(baseRate(cand({ strategy: 'over1_under8', contractType: 'DIGITOVER', barrier: '1', pWin: 0.81 }))).toBe(0.81);
  });
  it('a lucky short run does not outrank a cheaper contract (conservative bound)', () => {
    const even = cand({ strategy: 'even_odd', contractType: 'DIGITEVEN', pWin: 0.53 });
    const over1 = cand({ strategy: 'over1_under8', contractType: 'DIGITOVER', barrier: '1', pWin: 0 });
    // Even/Odd 52.4% over 572 is noise; Over 1 at its plain 80% base rate with no data
    const t = { even_odd: { n: 572, w: 300 } };
    expect(measuredEV(over1, t, 0.232).ev).toBeGreaterThan(measuredEV(even, t, 0.953).ev);
    expect(baseRate(over1)).toBe(0.8);
    expect(conservativeRate(undefined, 0.8)).toBe(0.8); // no data → plain base rate, no penalty
    // sustained real skill still counts: 52.4% over 5000 signals ranks above Over 1's base
    expect(measuredEV(even, { even_odd: { n: 5000, w: 2620 } }, 0.953).ev).toBeGreaterThan(measuredEV(over1, {}, 0.232).ev);
  });
  it('ranks by measured EV: a modest digit edge beats an over-confident 50/50 claim', () => {
    const asian = cand({ strategy: 'asian', contractType: 'ASIAND', duration: 5, pWin: 0.54 });
    const over1 = cand({ strategy: 'over1_under8', contractType: 'DIGITOVER', barrier: '1', pWin: 0.81 });
    const t = { asian: { n: 500, w: 248 }, over1_under8: { n: 120, w: 97 } };
    const a = measuredEV(asian, t, 0.953);
    const o = measuredEV(over1, t, 0.232);
    expect(a.ev).toBeLessThan(0); // ~49.6% × 1.953 − 1
    expect(o.ev).toBeGreaterThan(a.ev);
    // the old ranking (model pWin) would have picked Asian: 0.54×1.953−1 = +5.5%
    expect(0.54 * 1.953 - 1).toBeGreaterThan(0.81 * 1.232 - 1);
  });
});

describe('scoreCandidate timing (entry = next tick)', () => {
  const q = [100, 101, 102, 101, 103, 104, 103, 105];
  const d = q.map((x) => x % 10);
  it('1-tick contracts settle two ticks after the signal', () => {
    expect(scoreCandidate(cand({ contractType: 'DIGITEVEN' }), q, d, 0)).toBe(true); // digit of q[2]=102 → 2
    expect(scoreCandidate(cand({ strategy: 'rise_fall', contractType: 'PUT' }), q, d, 0)).toBe(false); // 102 vs 101
  });
  it('asian compares the last tick with the average of the contract ticks', () => {
    const c = cand({ strategy: 'asian', contractType: 'ASIANU', duration: 5 });
    expect(scoreCandidate(c, q, d, 0)).toBe(true); // ticks 2..6 avg 102.6, last 103
    expect(scoreCandidate(c, q, d, 3)).toBeNull(); // future unknown
  });
});
