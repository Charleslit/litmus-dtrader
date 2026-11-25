import { describe, it, expect } from 'vitest';
import { quickBotConfig, QUICK_DEFAULT } from './quick';
import type { BotConfig } from '../automate';

// An "Advanced" config full of non-default choices that must not leak into a quick run.
const advanced: BotConfig = {
  source: 'platform',
  platform: 'even_odd',
  strategy: { id: 'fibonacci', initialStake: 1, multiplier: 3, unit: 2, parolWins: 3, maxStake: 50, bankAfter: 3 },
  side: 'fall',
  sideMode: 'alternate',
  entryMode: 'after_misses',
  entryN: 4,
  rules: { takeProfit: 99, stopLoss: 99, maxTrades: 7, maxConsecutiveLosses: 3, maxMinutes: 5, lockArm: 40, lockKeepPct: 80 },
  cooldownAfter: 2,
  cooldownSec: 60,
};

describe('Automate quick setup', () => {
  it('resets every advanced-only knob', () => {
    const c = quickBotConfig(advanced, { ...QUICK_DEFAULT, side: 'rise' }, 2);
    expect(c).toMatchObject({ source: 'manual', side: 'rise', sideMode: 'fixed', entryMode: 'immediate', cooldownAfter: 0 });
    expect(c.rules).toEqual({ takeProfit: 10, stopLoss: 20, maxTrades: 0, maxConsecutiveLosses: 0, maxMinutes: 0, lockArm: 5, lockKeepPct: 50 });
    expect(c.strategy).toMatchObject({ id: 'ride_lock', bankAfter: 2, initialStake: 2, maxStake: 0 });
  });
  it('maps the styles', () => {
    expect(quickBotConfig(advanced, { ...QUICK_DEFAULT, style: 'steady' }, 2).strategy).toMatchObject({ id: 'fixed' });
    expect(quickBotConfig(advanced, { ...QUICK_DEFAULT, style: 'steady' }, 2).rules.lockArm).toBe(0);
    expect(quickBotConfig(advanced, { ...QUICK_DEFAULT, style: 'recover' }, 1.5).strategy).toMatchObject({ id: 'martingale', multiplier: 2, maxStake: 12 });
  });
  it('Platform Auto trades the platform signals', () => {
    expect(quickBotConfig(advanced, { ...QUICK_DEFAULT, trades: 'auto' }, 2)).toMatchObject({ source: 'platform', platform: 'auto' });
  });
  it('keeps the advanced side when quick has none, and turns limits off at 0', () => {
    const c = quickBotConfig(advanced, { ...QUICK_DEFAULT, side: '', takeProfit: 0, stopLoss: 0 }, 2);
    expect(c.side).toBe('fall');
    expect(c.rules).toMatchObject({ takeProfit: 0, stopLoss: 0, lockArm: 0 });
  });
});
