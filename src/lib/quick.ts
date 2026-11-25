/**
 * Automate "Quick" setup: four choices (what to trade, style, stake, when to stop)
 * turned into a complete bot config. Every advanced-only knob is reset, so a quick
 * run does exactly what the quick screen shows — nothing hidden from Advanced leaks in.
 */
import type { BotConfig } from '../automate';

export type QuickTrades = 'contract' | 'auto';
export type QuickStyle = 'steady' | 'ride_lock' | 'recover';

export interface QuickSetup {
  trades: QuickTrades;
  style: QuickStyle;
  /** Side key for two-sided contracts (e.g. 'rise'); ignored for Platform Auto. */
  side: string;
  takeProfit: number; // 0 = off
  stopLoss: number; // 0 = off
}

export const QUICK_DEFAULT: QuickSetup = { trades: 'contract', style: 'ride_lock', side: '', takeProfit: 10, stopLoss: 20 };

export const QUICK_STYLES: { id: QuickStyle; label: string; line: string; risk: 'Low' | 'Medium' | 'High' }[] = [
  { id: 'steady', label: 'Steady', line: 'Same stake every trade.', risk: 'Low' },
  { id: 'ride_lock', label: 'Ride & Lock', line: 'After a win, rides only the profit; locks half your gains.', risk: 'Medium' },
  { id: 'recover', label: 'Recover', line: 'Doubles the stake after a loss to win it back (capped at 8× stake).', risk: 'High' },
];

/** Martingale cap for "Recover": three doublings (1 → 2 → 4 → 8), then reset. */
export const RECOVER_MAX_MULTIPLE = 8;

export function quickBotConfig(base: BotConfig, q: QuickSetup, stake: number): BotConfig {
  const tp = Math.max(0, q.takeProfit || 0);
  const sl = Math.max(0, q.stopLoss || 0);
  const strategy = { ...base.strategy, initialStake: stake };
  if (q.style === 'steady') Object.assign(strategy, { id: 'fixed', maxStake: 0 });
  else if (q.style === 'ride_lock') Object.assign(strategy, { id: 'ride_lock', bankAfter: 2, maxStake: 0 });
  else Object.assign(strategy, { id: 'martingale', multiplier: 2, maxStake: Math.round(stake * RECOVER_MAX_MULTIPLE * 100) / 100 });
  return {
    ...base,
    source: q.trades === 'auto' ? 'platform' : 'manual',
    platform: 'auto',
    strategy,
    side: q.side || base.side,
    sideMode: 'fixed',
    entryMode: 'immediate',
    cooldownAfter: 0,
    rules: {
      takeProfit: tp,
      stopLoss: sl,
      maxTrades: 0,
      maxConsecutiveLosses: 0,
      maxMinutes: 0,
      // Ride & Lock also locks gains: once halfway to the target, keep at least half the best.
      lockArm: q.style === 'ride_lock' && tp > 0 ? Math.round((tp / 2) * 100) / 100 : 0,
      lockKeepPct: 50,
    },
  };
}
