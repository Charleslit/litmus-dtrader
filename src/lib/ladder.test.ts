import { describe, it, expect } from 'vitest';
import { sizeRideStake, ladderDecision, contractFamilyKey, rideContractDefaults } from './ladder';

// Same vectors as subscriber-platform/src/utils/ridePolicy.test.ts
describe('sizeRideStake (platform vectors)', () => {
  const base = { reserve: 10, cashCap: 0.25 };
  it('first ride is last stake + last profit', () => {
    expect(sizeRideStake({ ...base, houseStake: 1, lastStake: 1, lastProfit: 0.84, knownBal: 40 })).toEqual({ stake: 1.84, mode: 'first', reason: 'stake_plus_profit' });
  });
  it('later rides stake only the last win', () => {
    expect(sizeRideStake({ ...base, houseStake: 1, lastStake: 11.53, lastProfit: 9.74, knownBal: 59 })).toEqual({ stake: 9.74, mode: 'profit', reason: 'profit_only' });
  });
  it('never spends the $10 reserve', () => {
    const s = sizeRideStake({ ...base, houseStake: 1, lastStake: 3, lastProfit: 8, knownBal: 12 });
    expect(s.stake).toBe(1.99);
    expect(12 - s.stake).toBeGreaterThanOrEqual(10);
  });
  it('stays on the ladder when a ride would breach the floor', () => {
    expect(sizeRideStake({ ...base, houseStake: 1, lastStake: 1, lastProfit: 0.84, knownBal: 10.5 })).toMatchObject({ stake: 1, mode: 'none' });
  });
});

describe('ladderDecision', () => {
  const win = (o: Partial<{ stake: number; profit: number; at: number }> = {}) => ({ stake: 1, profit: 0.95, won: true, at: 0, contractType: 'DIGITEVEN', ...o });
  it('uses the balance ladder with no previous win', () => {
    expect(ladderDecision('HOUSE', 30, null, 0)).toMatchObject({ stake: 1, riding: false });
    expect(ladderDecision('HOUSE', 30, { ...win(), won: false, profit: -1 }, 0)).toMatchObject({ stake: 1, riding: false });
  });
  it('HOUSE rides after a fresh win on a $10+ book and pins the family', () => {
    expect(ladderDecision('HOUSE', 40, win(), 1000)).toMatchObject({ stake: 1.95, riding: true, pinContract: 'DIGITEVEN' });
  });
  it('HOUSE ignores wins older than 2 hours', () => {
    expect(ladderDecision('HOUSE', 40, win(), 3 * 3600_000)).toMatchObject({ riding: false });
  });
  it('HOUSE needs $10 to start a ride; RIDER does not care about the age', () => {
    expect(ladderDecision('HOUSE', 8, win({ stake: 0.8 }), 0)).toMatchObject({ riding: false, stake: 0.8 });
    expect(ladderDecision('RIDER', 40, win(), 10 * 3600_000)).toMatchObject({ riding: true });
  });
  it('family + pinned defaults match the dispatcher', () => {
    expect(contractFamilyKey('DIGITODD')).toBe(contractFamilyKey('DIGITEVEN'));
    expect(contractFamilyKey('DIGITOVER')).not.toBe(contractFamilyKey('DIGITEVEN'));
    expect(rideContractDefaults('ASIANU')).toEqual({ duration: 5 });
    expect(rideContractDefaults('DIGITOVER')).toEqual({ duration: 1, barrier: '4' });
  });
});
