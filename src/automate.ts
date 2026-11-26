/**
 * Automate runner: sequential trades driven by a stake strategy, an optional entry
 * signal, and stop rules. One contract at a time; stops on disconnect or account change.
 */
import { create } from 'zustand';
import { simActive, simBuy } from './sim';
import { useApp, toast, type Contract } from './store';
import { buildProposal } from './hooks';
import { watchContract, postToHost } from './controller';
import { TRADE_TYPE_BY_ID, UNIT_SECONDS, type TradeTypeDef } from './lib/tradeTypes';
import { lastDigit, pipDecimals } from './lib/markets';
import {
  initialState, nextState, nextSide, tickOutcome, entryReady, stopReason,
  type StrategyConfig, type SideMode, type EntryMode, type StopRules, type RunStats,
} from './lib/strategies';
import { predict, stakeForBalance, PLATFORM_STRATEGIES, type Candidate, type PlatformStrategyId } from './lib/platformSignals';
import { isDemoAccount } from './lib/config';
import { useScores } from './scoreboard';
import { measuredEV } from './lib/scoring';
import { ladderDecision, contractFamilyKey, rideContractDefaults, type LastFill } from './lib/ladder';

export const CONTRACT_LABEL: Record<string, string> = {
  DIGITEVEN: 'Even', DIGITODD: 'Odd', CALL: 'Rise', PUT: 'Fall', ASIANU: 'Asian Up', ASIAND: 'Asian Down',
  DIGITOVER: 'Over', DIGITUNDER: 'Under', ONETOUCH: 'Touch', NOTOUCH: 'No Touch', DIGITMATCH: 'Matches', DIGITDIFF: 'Differs',
};

export interface BotConfig {
  /** manual = the Trade tab's contract; platform = the Signal Engine's strategies decide each trade. */
  source: 'manual' | 'platform';
  platform: PlatformStrategyId | 'auto';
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
  /** Config of the current/last run (Quick runs pass their own, so it can differ from cfg). */
  runCfg: BotConfig | null;
}

const DEFAULT_CFG: BotConfig = {
  source: 'manual',
  platform: 'auto',
  strategy: { id: 'ride_lock', initialStake: 1, multiplier: 2, unit: 1, parolWins: 3, maxStake: 0, bankAfter: 2 },
  side: '',
  sideMode: 'fixed',
  entryMode: 'immediate',
  entryN: 3,
  rules: { takeProfit: 0, stopLoss: 20, maxTrades: 0, maxConsecutiveLosses: 0, maxMinutes: 0, lockArm: 10, lockKeepPct: 50 },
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
  runCfg: null,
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
export function automateBlocker(tt: TradeTypeDef, cfgOverride?: BotConfig): string | null {
  const st = useApp.getState();
  const p = st.params;
  if (st.automate === 'off') return 'Automate is turned off for this app.';
  if (st.automate === 'demo' && st.mode === 'authed' && !isDemoAccount(st.accountId) && st.accounts.find((a) => a.account_id === st.accountId)?.account_type !== 'demo') {
    return 'This app allows Automate on demo accounts only.';
  }
  const bot = cfgOverride ?? useBot.getState().cfg;
  if (bot.source === 'platform') {
    const allowed = allowedPlatformIds(bot.platform);
    return allowed.length ? null : 'The app owner has switched off the selected platform strategies.';
  }
  if (tt.id === 'accumulator' && !(p.tpOn && p.tp > 0)) return 'Accumulators need a take profit so each trade closes on its own.';
  if (tt.id === 'multiplier' && !((p.tpOn && p.tp > 0) && (p.slOn && p.sl > 0))) return 'Multipliers need both take profit and stop loss so each trade closes on its own.';
  return null;
}

// ------------------------------------------------------------- platform signals

/** Platform strategies allowed by the app owner's switches (any of a strategy's contracts on). */
export function allowedPlatformIds(choice: PlatformStrategyId | 'auto'): PlatformStrategyId[] {
  const off = new Set(useApp.getState().disabledContracts);
  const ids = choice === 'auto' ? PLATFORM_STRATEGIES.map((s) => s.id) : [choice];
  return ids.filter((id) => PLATFORM_STRATEGIES.find((s) => s.id === id)!.contracts.some((c) => !off.has(c)));
}

export function currentCandidates(choice: PlatformStrategyId | 'auto'): Candidate[] {
  const s = useApp.getState();
  const dec = pipDecimals(s.pip);
  const quotes = s.ticks.map((t) => t.quote);
  const digits = s.ticks.map((t) => lastDigit(t.quote, dec));
  const off = new Set(s.disabledContracts);
  return allowedPlatformIds(choice)
    .map((id) => predict(id, quotes, digits, dec))
    .filter((c): c is Candidate => !!c && !off.has(c.contractType));
}

function candidateRequest(c: Candidate, stake: number): Record<string, any> {
  const s = useApp.getState();
  const req: Record<string, any> = {
    proposal: 1, amount: stake, basis: 'stake', contract_type: c.contractType, currency: s.currency || 'USD',
    underlying_symbol: s.symbol, duration: c.duration, duration_unit: 't',
  };
  if (c.barrier) req.barrier = c.barrier;
  return req;
}

/** Waits for a confident platform signal; in Auto, prices each and takes the best expected value. */
async function waitForPlatformSignal(choice: PlatformStrategyId | 'auto', stake: number, signal: AbortSignal): Promise<{ c: Candidate; proposal: any; ev: number; p: number } | null> {
  let lastTime = 0;
  while (!signal.aborted) {
    const t = useApp.getState().ticks.at(-1)?.time ?? 0;
    if (t !== lastTime) {
      lastTime = t;
      const all = currentCandidates(choice);
      const ready = all.filter((c) => c.confident);
      const best = all.slice().sort((a, b) => b.pWin - a.pWin)[0];
      useBot.setState({ phase: ready.length ? `Signal: ${ready.map((c) => CONTRACT_LABEL[c.contractType] || c.contractType).join(', ')} — pricing…` : `Scanning… ${best ? `${CONTRACT_LABEL[best.contractType] || best.contractType}: ${best.reason}` : 'warming up'}` });
      if (ready.length) {
        const api = useApp.getState().api;
        if (!api) return null;
        const priced = await Promise.all(ready.map(async (c) => {
          try {
            const pr: any = (await api.send(candidateRequest(c, stake))).proposal;
            const ask = Number(pr.ask_price);
            const payout = Number(pr.payout);
            if (!(payout > 0 && ask > 0)) return null;
            const implied = ask / payout;
            // Touch: the engine only trades when Deriv prices it near 50% (30–70%).
            if (c.strategy === 'touch' && (implied < 0.3 || implied > 0.7)) return null;
            // Rank by what each strategy has actually won on this market, not its own claim.
            const m = measuredEV(c, useScores.getState().tallies, payout / ask - 1, implied);
            return { c, proposal: pr, ev: m.ev, p: m.p };
          } catch {
            return null;
          }
        }));
        const ok = priced.filter((x): x is { c: Candidate; proposal: any; ev: number; p: number } => !!x).sort((a, b) => b.ev - a.ev);
        if (ok.length && !signal.aborted) return ok[0];
      }
    }
    await sleep(150, signal);
  }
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
      // Asians are scored as "last tick vs the average of the contract's N ticks".
      const win = Math.max(2, s.params.durationUnit === 't' ? s.params.duration : 5);
      const all = s.ticks;
      const start = Math.max(0, all.length - (cfg.entryN + 1));
      const outcomes = all.slice(start).map((t, k) => {
        const i = start + k;
        const w = all.slice(Math.max(0, i - win + 1), i + 1);
        const avg = w.length === win ? w.reduce((a, x) => a + x.quote, 0) / win : null;
        return tickOutcome(contractType, lastDigit(t.quote, dec), i ? all[i - 1].quote : null, t.quote, s.params.digit, avg);
      });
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

/** Start a run. `cfgOverride` (Quick setup) replaces the saved Advanced config for this run only. */
export async function startBot(cfgOverride?: BotConfig) {
  const app = useApp.getState();
  const tt = TRADE_TYPE_BY_ID[app.tradeTypeId];
  if (app.mode !== 'authed' || !app.api) {
    toast({ tone: 'info', title: 'Log in to automate', body: 'Automate places real trades on your account.' });
    return;
  }
  const block = automateBlocker(tt, cfgOverride);
  if (block) {
    toast({ tone: 'error', title: 'Can’t run yet', body: block });
    return;
  }
  const cfg = { ...(cfgOverride ?? useBot.getState().cfg) };
  cfg.strategy = { ...cfg.strategy, initialStake: app.params.stake };
  const runKey = `${app.accountId}|${app.symbol}|${tt.id}`;
  abort = new AbortController();
  const signal = abort.signal;
  let strat = initialState(cfg.strategy);
  let side = tt.sides.some((s) => s.key === cfg.side) ? cfg.side : tt.sides[0].key;
  const stats = emptyStats();
  useBot.setState({ status: 'running', phase: 'Starting…', stats: { ...stats }, stake: strat.stake, side, equity: [0], log: [], stopMsg: null, runKey, runCfg: cfg });
  const platform = cfg.source === 'platform';
  postToHost({ type: 'BOT_STARTED', strategy: cfg.strategy.id, source: cfg.source, platform: platform ? cfg.platform : undefined, symbol: app.symbol, trade_type: tt.id });

  // Hard stops: connection loss, account switch, logout.
  const unwatch = useApp.subscribe((s, prev) => {
    if (useBot.getState().status !== 'running') return;
    if (s.status !== 'open' && prev.status === 'open') stopBot('Connection lost — stopped for safety');
    else if (s.accountId !== app.accountId || s.mode !== 'authed') stopBot('Account changed — stopped');
    else if (s.symbol !== app.symbol || (!platform && s.tradeTypeId !== app.tradeTypeId)) stopBot('Market or trade type changed — stopped');
  });

  let finalMsg = 'Stopped';
  let lastWon: boolean | null = null;
  let lastFill: LastFill | null = null;
  const ladder = cfg.strategy.id === 'house_ladder' ? 'HOUSE' : cfg.strategy.id === 'rider' ? 'RIDER' : null;
  try {
    while (!signal.aborted) {
      if (cfg.strategy.id === 'balance_tiers') strat = { ...strat, stake: stakeForBalance(useApp.getState().balance) };
      const ld = ladder ? ladderDecision(ladder, useApp.getState().balance, lastFill) : null;
      if (ld) strat = { ...strat, stake: ld.stake };
      const reason = stopReason(cfg.rules, stats, Date.now(), strat.stake);
      if (reason) { finalMsg = reason; break; }

      let req: Record<string, any>;
      let contractType: string;
      let note: string | undefined;
      let durTicks: number | null = null;
      let priced: any = null;
      if (platform) {
        const sig = await waitForPlatformSignal(cfg.platform, strat.stake, signal);
        if (!sig) break;
        req = candidateRequest(sig.c, strat.stake);
        contractType = sig.c.contractType;
        // Ride pin: stay on the last winning contract family, like the dispatcher.
        if (ld?.riding && ld.pinContract && contractFamilyKey(ld.pinContract) !== contractFamilyKey(contractType)) {
          const d = rideContractDefaults(ld.pinContract);
          contractType = ld.pinContract;
          req = { ...req, contract_type: contractType, duration: d.duration };
          if (d.barrier) req.barrier = d.barrier;
          else delete req.barrier;
          sig.proposal = null;
          sig.c = { ...sig.c, duration: d.duration };
        }
        side = CONTRACT_LABEL[contractType] || contractType;
        note = `${PLATFORM_STRATEGIES.find((x) => x.id === sig.c.strategy)!.label}: ${sig.c.reason} · measured ${(sig.p * 100).toFixed(1)}% · EV ${(sig.ev * 100).toFixed(1)}%`;
        durTicks = sig.c.duration;
        priced = sig.proposal;
        useBot.setState({ side, stake: strat.stake });
      } else {
        side = nextSide(cfg.sideMode, tt.sides.map((x) => x.key), side, lastWon);
        useBot.setState({ side, stake: strat.stake });
        req = buildProposal(tt, side);
        req.amount = strat.stake;
        contractType = req.contract_type as string;
      }

      if (!platform && cfg.entryMode !== 'immediate') {
        useBot.setState({ phase: `Waiting for ${cfg.entryN} ${cfg.entryMode === 'after_misses' ? 'misses' : 'hits'} in a row…` });
        const ok = await waitForEntry(cfg, contractType, signal);
        if (!ok) break;
      }

      const s = useApp.getState();
      if (!s.api || s.status !== 'open') { finalMsg = 'Connection lost — stopped for safety'; break; }
      useBot.setState({ phase: `Buying ${strat.stake.toFixed(2)}…` });
      let buy: any;
      try {
        // A platform signal was priced a moment ago; reuse that proposal while it is fresh.
        const pr: any = priced ? { proposal: priced } : await s.api.send(req);
        buy = simActive()
          ? (await simBuy({ req, stake: Number(pr.proposal.ask_price) || strat.stake, payout: Number(pr.proposal.payout), askPrice: Number(pr.proposal.ask_price) })).buy
          : (await s.api.send({ buy: pr.proposal.id, price: Math.max(Number(pr.proposal.ask_price), strat.stake) })).buy;
      } catch (e: any) {
        finalMsg = `Purchase failed: ${e?.message || e}`;
        break;
      }
      if (ld) note = `${ladder} ${ld.note}${note ? ` · ${note}` : ''}`;
      const row: LogRow = { n: stats.trades + 1, time: Date.now(), side, contractType, stake: Number(buy.buy_price), profit: null, won: null, contractId: buy.contract_id, note };
      useBot.setState((b) => ({ log: [row, ...b.log].slice(0, 300), phase: 'In trade…' }));
      if (!simActive()) watchContract(s.api, buy.contract_id);
      postToHost({ type: 'TRADE_PLACED', contract_id: buy.contract_id, transaction_id: buy.transaction_id, buy_price: Number(buy.buy_price), currency: s.currency, contract_type: contractType, underlying: s.symbol, symbol: s.symbol, date_start: buy.start_time, status: 'open', source: 'automate' });

      const p = s.params;
      const expectMs = durTicks != null ? durTicks * 2500 : tt.duration ? (p.durationUnit === 't' ? p.duration * 2500 : p.duration * UNIT_SECONDS[p.durationUnit] * 1000) : 30 * 60_000;
      const c = await waitForSettle(buy.contract_id, expectMs + 90_000, signal);
      if (!c) { finalMsg = 'A trade did not settle in time — check Positions'; break; }

      const profit = Number(c.profit ?? 0);
      const won = profit > 0;
      lastWon = won;
      lastFill = { stake: Number(buy.buy_price), profit, won, at: Date.now(), contractType };
      stats.trades++;
      stats.profit = Math.round((stats.profit + profit) * 100) / 100;
      stats.peak = Math.max(stats.peak ?? 0, stats.profit);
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
