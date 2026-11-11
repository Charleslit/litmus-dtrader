/**
 * Automate runner: sequential trades driven by a stake strategy, an optional entry
 * signal, and stop rules. One contract at a time; stops on disconnect or account change.
 */
import { create } from 'zustand';
import { useApp, toast, type Contract } from './store';
import { buildProposal } from './hooks';
import { watchContract, postToHost } from './controller';
import { TRADE_TYPE_BY_ID, UNIT_SECONDS, type TradeTypeDef } from './lib/tradeTypes';
import { lastDigit, pipDecimals } from './lib/markets';
import {
  initialState, nextState, nextSide, tickOutcome, entryReady, stopReason,
  type StrategyConfig, type SideMode, type EntryMode, type StopRules, type RunStats,
} from './lib/strategies';

export interface BotConfig {
  strategy: StrategyConfig;
  side: string;
  sideMode: SideMode;
  entryMode: EntryMode;
  entryN: number;
  rules: StopRules;
  /** Pause after this many losses in a row (0 = off) … */
  cooldownAfter: number;
  /** … for this many seconds. */
  cooldownSec: number;
}

export interface LogRow {
  n: number;
  time: number;
  side: string;
  contractType: string;
  stake: number;
  profit: number | null;
  won: boolean | null;
  contractId?: number;
  note?: string;
}

export type BotStatus = 'idle' | 'running' | 'stopping';

interface BotState {
  cfg: BotConfig;
  status: BotStatus;
  phase: string;
  stats: RunStats;
  stake: number;
  side: string;
  equity: number[];
  log: LogRow[];
  stopMsg: string | null;
  runKey: string | null;
}

const DEFAULT_CFG: BotConfig = {
  strategy: { id: 'martingale', initialStake: 1, multiplier: 2, unit: 1, parolWins: 3, maxStake: 0 },
  side: '',
  sideMode: 'fixed',
  entryMode: 'immediate',
  entryN: 3,
  rules: { takeProfit: 10, stopLoss: 10, maxTrades: 0, maxConsecutiveLosses: 0, maxMinutes: 0 },
  cooldownAfter: 0,
  cooldownSec: 30,
};

function loadCfg(): BotConfig {
  try {
    const j = JSON.parse(localStorage.getItem('ldt_bot') || 'null');
    if (j) return { ...DEFAULT_CFG, ...j, strategy: { ...DEFAULT_CFG.strategy, ...j.strategy }, rules: { ...DEFAULT_CFG.rules, ...j.rules } };
  } catch {
    /* ignore */
  }
  return DEFAULT_CFG;
}

const emptyStats = (): RunStats => ({ trades: 0, wins: 0, losses: 0, profit: 0, lossStreak: 0, startedAt: Date.now() });

export const useBot = create<BotState>(() => ({
  cfg: loadCfg(),
  status: 'idle',
  phase: '',
  stats: emptyStats(),
  stake: 0,
  side: '',
  equity: [0],
  log: [],
  stopMsg: null,
  runKey: null,
}));

export function setBotCfg(patch: Partial<BotConfig>) {
  useBot.setState((s) => {
    const cfg = { ...s.cfg, ...patch };
    try {
      localStorage.setItem('ldt_bot', JSON.stringify(cfg));
    } catch {
      /* ignore */
    }
    return { cfg };
  });
}

/** Why automation can't run with the current trade setup, if anything. */
export function automateBlocker(tt: TradeTypeDef): string | null {
  const p = useApp.getState().params;
  if (tt.id === 'accumulator' && !(p.tpOn && p.tp > 0)) return 'Accumulators need a take profit so each trade closes on its own.';
  if (tt.id === 'multiplier' && !((p.tpOn && p.tp > 0) && (p.slOn && p.sl > 0))) return 'Multipliers need both take profit and stop loss so each trade closes on its own.';
  return null;
}

// ------------------------------------------------------------- runner

let abort: AbortController | null = null;

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((res) => {
    const t = window.setTimeout(res, ms);
    signal.addEventListener('abort', () => { window.clearTimeout(t); res(); }, { once: true });
  });

function waitForSettle(contractId: number, timeoutMs: number, signal: AbortSignal): Promise<Contract | null> {
  return new Promise((resolve) => {
    const done = (c: Contract | null) => { unsub(); window.clearTimeout(t); resolve(c); };
    const check = (s = useApp.getState()) => {
      const c = s.contracts[contractId];
      if (c && (c.is_sold || (c.status && c.status !== 'open'))) done(c);
    };
    const unsub = useApp.subscribe((s) => check(s));
    const t = window.setTimeout(() => done(null), timeoutMs);
    // A stop request does not abandon an open contract: we keep waiting for it to settle.
    void signal;
    check();
  });
}

/** Resolves when the entry signal fires (or immediately). */
function waitForEntry(cfg: BotConfig, contractType: string, signal: AbortSignal): Promise<boolean> {
  if (cfg.entryMode === 'immediate') return Promise.resolve(true);
  return new Promise((resolve) => {
    let lastTime = useApp.getState().ticks.at(-1)?.time ?? 0;
    const evaluate = () => {
      const s = useApp.getState();
      const dec = pipDecimals(s.pip);
      const ticks = s.ticks.slice(-(cfg.entryN + 2));
      const outcomes = ticks.map((t, i) => tickOutcome(contractType, lastDigit(t.quote, dec), i ? ticks[i - 1].quote : null, t.quote, s.params.digit));
      return entryReady(cfg.entryMode, outcomes, cfg.entryN);
    };
    // Only fire on a fresh tick, so the trade starts right after the signal tick.
    const unsub = useApp.subscribe((s) => {
      const t = s.ticks.at(-1)?.time ?? 0;
      if (t === lastTime) return;
      lastTime = t;
      if (evaluate()) { unsub(); resolve(true); }
    });
    signal.addEventListener('abort', () => { unsub(); resolve(false); }, { once: true });
  });
}

export function stopBot(reason = 'Stopped') {
  const st = useBot.getState();
  if (st.status !== 'running') return;
  useBot.setState({ status: 'stopping', stopMsg: reason, phase: 'Finishing the open trade…' });
  abort?.abort();
}

export async function startBot() {
  const app = useApp.getState();
  const tt = TRADE_TYPE_BY_ID[app.tradeTypeId];
  if (app.mode !== 'authed' || !app.api) {
    toast({ tone: 'info', title: 'Log in to automate', body: 'Automate places real trades on your account.' });
    return;
  }
  const block = automateBlocker(tt);
  if (block) {
    toast({ tone: 'error', title: 'Can’t run yet', body: block });
    return;
  }
  const cfg = { ...useBot.getState().cfg };
  cfg.strategy = { ...cfg.strategy, initialStake: app.params.stake };
  const runKey = `${app.accountId}|${app.symbol}|${tt.id}`;
  abort = new AbortController();
  const signal = abort.signal;
  let strat = initialState(cfg.strategy);
  let side = tt.sides.some((s) => s.key === cfg.side) ? cfg.side : tt.sides[0].key;
  const stats = emptyStats();
  useBot.setState({ status: 'running', phase: 'Starting…', stats: { ...stats }, stake: strat.stake, side, equity: [0], log: [], stopMsg: null, runKey });
  postToHost({ type: 'BOT_STARTED', strategy: cfg.strategy.id, symbol: app.symbol, trade_type: tt.id });

  // Hard stops: connection loss, account switch, logout.
  const unwatch = useApp.subscribe((s, prev) => {
    if (useBot.getState().status !== 'running') return;
    if (s.status !== 'open' && prev.status === 'open') stopBot('Connection lost — stopped for safety');
    else if (s.accountId !== app.accountId || s.mode !== 'authed') stopBot('Account changed — stopped');
    else if (s.symbol !== app.symbol || s.tradeTypeId !== app.tradeTypeId) stopBot('Market or trade type changed — stopped');
  });

  let finalMsg = 'Stopped';
  let lastWon: boolean | null = null;
  try {
    while (!signal.aborted) {
      const reason = stopReason(cfg.rules, stats, Date.now(), strat.stake);
      if (reason) { finalMsg = reason; break; }

      side = nextSide(cfg.sideMode, tt.sides.map((x) => x.key), side, lastWon);
      useBot.setState({ side, stake: strat.stake });

      const req = buildProposal(tt, side);
      req.amount = strat.stake;
      const contractType = req.contract_type as string;

      if (cfg.entryMode !== 'immediate') {
        useBot.setState({ phase: `Waiting for ${cfg.entryN} ${cfg.entryMode === 'after_misses' ? 'misses' : 'hits'} in a row…` });
        const ok = await waitForEntry(cfg, contractType, signal);
        if (!ok) break;
      }

      const s = useApp.getState();
      if (!s.api || s.status !== 'open') { finalMsg = 'Connection lost — stopped for safety'; break; }
      useBot.setState({ phase: `Buying ${strat.stake.toFixed(2)}…` });
      let buy: any;
      try {
        const pr: any = await s.api.send(req);
        buy = (await s.api.send({ buy: pr.proposal.id, price: Math.max(Number(pr.proposal.ask_price), strat.stake) })).buy;
      } catch (e: any) {
        finalMsg = `Purchase failed: ${e?.message || e}`;
        break;
      }
      const row: LogRow = { n: stats.trades + 1, time: Date.now(), side, contractType, stake: Number(buy.buy_price), profit: null, won: null, contractId: buy.contract_id };
      useBot.setState((b) => ({ log: [row, ...b.log].slice(0, 300), phase: 'In trade…' }));
      watchContract(s.api, buy.contract_id);
      postToHost({ type: 'TRADE_PLACED', contract_id: buy.contract_id, transaction_id: buy.transaction_id, buy_price: Number(buy.buy_price), currency: s.currency, contract_type: contractType, underlying: s.symbol, symbol: s.symbol, date_start: buy.start_time, status: 'open', source: 'automate' });

      const p = s.params;
      const expectMs = tt.duration ? (p.durationUnit === 't' ? p.duration * 2500 : p.duration * UNIT_SECONDS[p.durationUnit] * 1000) : 30 * 60_000;
      const c = await waitForSettle(buy.contract_id, expectMs + 90_000, signal);
      if (!c) { finalMsg = 'A trade did not settle in time — check Positions'; break; }

      const profit = Number(c.profit ?? 0);
      const won = profit > 0;
      lastWon = won;
      stats.trades++;
      stats.profit = Math.round((stats.profit + profit) * 100) / 100;
      if (won) { stats.wins++; stats.lossStreak = 0; } else { stats.losses++; stats.lossStreak++; }
      strat = nextState(cfg.strategy, strat, won, profit);
      useBot.setState((b) => ({
        stats: { ...stats },
        stake: strat.stake,
        equity: [...b.equity, stats.profit].slice(-500),
        log: b.log.map((r) => (r.contractId === buy.contract_id ? { ...r, profit, won } : r)),
      }));

      if (cfg.cooldownAfter > 0 && stats.lossStreak > 0 && stats.lossStreak % cfg.cooldownAfter === 0 && !signal.aborted) {
        useBot.setState({ phase: `Cooling down ${cfg.cooldownSec}s after ${stats.lossStreak} losses…` });
        await sleep(cfg.cooldownSec * 1000, signal);
      }
    }
    if (signal.aborted) finalMsg = useBot.getState().stopMsg || 'Stopped';
  } finally {
    unwatch();
    abort = null;
    useBot.setState({ status: 'idle', phase: '', stopMsg: finalMsg });
    const st = useBot.getState().stats;
    toast({ tone: st.profit >= 0 ? 'win' : 'loss', title: `Automate stopped · ${st.profit >= 0 ? '+' : ''}${st.profit.toFixed(2)} ${useApp.getState().currency}`, body: `${finalMsg} · ${st.trades} trades, ${st.wins} won` }, 8000);
    postToHost({ type: 'BOT_STOPPED', reason: finalMsg, trades: st.trades, profit: st.profit });
  }
}
