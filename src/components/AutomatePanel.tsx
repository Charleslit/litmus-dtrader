import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store';
import { useTradeType } from '../hooks';
import { useBot, setBotCfg, startBot, stopBot, automateBlocker, currentCandidates, CONTRACT_LABEL, type BotConfig } from '../automate';
import { QUICK_DEFAULT, QUICK_STYLES, quickBotConfig, type QuickSetup } from '../lib/quick';
import { formatDur } from '../lib/tradeTypes';
import { PLATFORM_STRATEGIES, CONFIDENT_P, stakeForBalance } from '../lib/platformSignals';
import { useScores } from '../scoreboard';
import { measuredRate, baseRate } from '../lib/scoring';
import { ladderDecision, RIDE } from '../lib/ladder';
import { STRATEGIES, initialState, nextState, tickOutcome, lockedProfit, type EntryMode, type SideMode, type StrategyId } from '../lib/strategies';
import { isDemoAccount } from '../controller';
import { ContractFields, StakeField } from './TradePanel';

function StakeOnly() {
  return <StakeField label="Initial stake" />;
}

function NumField({ label, value, onChange, step = 1, min = 0, suffix, hint, disabled }: {
  label: string; value: number; onChange: (n: number) => void; step?: number; min?: number; suffix?: string; hint?: string; disabled?: boolean;
}) {
  const [txt, setTxt] = useState<string | null>(null);
  return (
    <div className="field">
      <label>{label}{suffix ? ` (${suffix})` : ''}</label>
      <input type="text" inputMode="decimal" className="num" disabled={disabled} value={txt ?? (value === 0 ? '' : String(value))} placeholder="Off"
        onChange={(e) => {
          setTxt(e.target.value);
          const n = e.target.value.trim() === '' ? 0 : Number(e.target.value);
          if (Number.isFinite(n) && n >= min) onChange(+n.toFixed(2));
        }}
        onBlur={() => setTxt(null)} step={step} />
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

function Equity({ data }: { data: number[] }) {
  if (data.length < 2) return <div className="equity empty">P/L curve appears after the first trade</div>;
  const w = 260;
  const h = 64;
  const min = Math.min(0, ...data);
  const max = Math.max(0, ...data);
  const span = max - min || 1;
  const y = (v: number) => h - 4 - ((v - min) / span) * (h - 8);
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * w},${y(v)}`).join(' ');
  const last = data[data.length - 1];
  return (
    <svg className="equity" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={`P/L curve, now ${last.toFixed(2)}`}>
      <line x1="0" x2={w} y1={y(0)} y2={y(0)} stroke="var(--line)" strokeDasharray="3 3" />
      <polyline points={pts} fill="none" stroke={last >= 0 ? 'var(--up)' : 'var(--down)'} strokeWidth="2" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function LockLine() {
  // The running (or last) run's rules: a Quick run's limits differ from the saved Advanced ones.
  const rules = useBot((b) => (b.runCfg ?? b.cfg).rules);
  const stats = useBot((b) => b.stats);
  const currency = useApp((s) => s.currency);
  if (!(rules.lockArm && rules.lockArm > 0)) return null;
  const lock = lockedProfit(rules, stats);
  return (
    <div className={`lock-line ${lock !== null ? 'on' : ''}`}>
      🔒 {lock !== null
        ? <>Locked <b className="num">+{lock.toFixed(2)} {currency}</b> · best +{(stats.peak ?? 0).toFixed(2)}</>
        : <>Lock arms at <b className="num">+{rules.lockArm.toFixed(2)}</b> (keeps {rules.lockKeepPct ?? 50}% of the best)</>}
    </div>
  );
}

/** Ride & Lock: what a winning streak does to the stake, at the current base. */
function RideLockPreview() {
  const cfg = useBot((b) => b.cfg);
  const base = useApp((s) => s.params.stake);
  const currency = useApp((s) => s.currency);
  const c = { ...cfg.strategy, initialStake: base };
  const rows: { n: string; stake: number; profit: number }[] = [];
  let s = initialState(c);
  let banked = 0;
  const steps = (c.bankAfter ?? 2) + 1;
  for (let i = 0; i < steps; i++) {
    const profit = Math.round(s.stake * 0.953 * 100) / 100;
    const ride = (s.pot ?? 0) > 0;
    rows.push({ n: ride ? `Ride ${s.rideWins! + 1}` : 'Base', stake: s.stake, profit });
    banked += profit;
    s = nextState(c, s, true, profit);
    if (!(s.pot ?? 0)) break;
  }
  const lastRide = rows[rows.length - 1];
  return (
    <div className="info-card">
      <div className="pv-grid">
        <span>Trade</span><span>Stake</span><span>If it wins</span>
        {rows.map((r) => (
          <span key={r.n} style={{ display: 'contents' }}>
            <span className="num">{r.n}</span>
            <span className="num">{r.stake.toFixed(2)}</span>
            <span className="num up-t">+{r.profit.toFixed(2)}</span>
          </span>
        ))}
      </div>
      <div className="hint">
        {rows.length > 1
          ? <>Win every step and <b className="up-t">+{banked.toFixed(2)} {currency}</b> is banked, then back to {base.toFixed(2)}. Rides stake only profit: lose one and you give back that profit (at most {lastRide.stake.toFixed(2)}) — your base is never in a ride.</>
          : <>Profit from a {base.toFixed(2)} win is below the 0.35 minimum, so it is banked instead of ridden — raise the base to ride.</>}
      </div>
    </div>
  );
}

function RunView() {
  const b = useBot();
  const currency = useApp((s) => s.currency);
  const tt = useTradeType();
  const running = b.status !== 'idle';
  const rate = b.stats.trades ? Math.round((b.stats.wins / b.stats.trades) * 100) : 0;
  const sideLabel = tt.sides.find((s) => s.key === b.side)?.label || b.side;
  if (!running && b.log.length === 0 && !b.stopMsg) return null;
  return (
    <section className="run-card" aria-live="polite">
      <div className="run-head">
        <span className={`run-state ${running ? 'on' : ''}`}>{running ? (b.status === 'stopping' ? 'Stopping' : 'Running') : 'Last run'}</span>
        <b className={`num ${b.stats.profit >= 0 ? 'up-t' : 'down-t'}`}>{b.stats.profit >= 0 ? '+' : ''}{b.stats.profit.toFixed(2)} {currency}</b>
      </div>
      {running && b.phase && <div className="hint">{b.phase}</div>}
      <LockLine />
      {!running && b.stopMsg && <div className="hint">{b.stopMsg}</div>}
      <Equity data={b.equity} />
      <div className="stat-grid">
        <div><small>Trades</small><b className="num">{b.stats.trades}</b></div>
        <div><small>Win rate</small><b className="num">{rate}%</b></div>
        <div><small>Next stake</small><b className="num">{b.stake.toFixed(2)}</b></div>
        <div><small>{running ? 'Side' : 'Loss streak'}</small><b className="num">{running ? sideLabel : b.stats.lossStreak}</b></div>
      </div>
      {b.log.length > 0 && (
        <div className="run-log">
          {b.log.slice(0, 40).map((r) => (
            <div key={r.n} className="log-row" title={r.note}>
              <span className="num">#{r.n}</span>
              <span>{tt.sides.find((s) => s.key === r.side)?.label || r.side}</span>
              <span className="num">{r.stake.toFixed(2)}</span>
              <span className={`num ${r.won == null ? '' : r.won ? 'up-t' : 'down-t'}`}>
                {r.profit == null ? '…' : `${r.profit >= 0 ? '+' : ''}${r.profit.toFixed(2)}`}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Live view of what each platform strategy would do on the next tick. */
function SignalBoard() {
  const cfg = useBot((b) => b.cfg);
  const off = useApp((s) => s.disabledContracts);
  useApp((s) => s.ticks.at(-1)?.time); // re-render every tick
  const cands = currentCandidates('auto');
  const tallies = useScores((s) => s.tallies);
  const pick = (id: typeof cfg.platform) => setBotCfg({ platform: id });
  return (
    <div className="board">
      <button className={`board-row auto ${cfg.platform === 'auto' ? 'on' : ''}`} onClick={() => pick('auto')}>
        <span className="nm">Platform Auto<small>Every strategy below; ranks each live signal by its measured win rate on this market and takes the best expected value</small></span>
      </button>
      {PLATFORM_STRATEGIES.map((ps) => {
        const disabled = ps.contracts.every((c) => off.includes(c));
        const c = cands.find((x) => x.strategy === ps.id);
        return (
          <button key={ps.id} className={`board-row ${cfg.platform === ps.id ? 'on' : ''}`} disabled={disabled} title={ps.blurb} onClick={() => pick(ps.id)}>
            <span className="nm">{ps.label}<small>{disabled ? 'Off for this app' : c ? c.reason : 'warming up…'}</small></span>
            {!disabled && c && (
              <span className={`sig ${c.confident ? 'go' : ''}`}>
                <b>{CONTRACT_LABEL[c.contractType] || c.contractType}{c.barrier && !/^\+/.test(c.barrier) ? ` ${c.barrier}` : ''}</b>
                <small className="num">{ps.id === 'touch' || ps.id === 'over4' || ps.id === 'over1_under8' ? (c.confident ? 'ready' : 'wait') : `model ${(c.pWin * 100).toFixed(1)}%`}</small>
              </span>
            )}
            {!disabled && ps.id !== 'touch' && (
              <span className="measured num" title="Win rate of this strategy's confident signals on this market, blended with the no-skill base rate until there is enough data">
                <b>{c ? (measuredRate(tallies[ps.id], baseRate(c)) * 100).toFixed(1) : tallies[ps.id] ? ((tallies[ps.id]!.w / tallies[ps.id]!.n) * 100).toFixed(1) : '—'}%</b>
                <small>{Math.round(tallies[ps.id]?.n ?? 0)} scored</small>
              </span>
            )}
          </button>
        );
      })}
      <div className="hint">Same rules as the Signal Engine (fires at model P ≥ {(CONFIDENT_P * 100).toFixed(1)}%). The right-hand column is what each strategy has actually won here — Auto ranks by that. Trades run on the market selected above, one at a time.</div>
    </div>
  );
}

const BALANCE_SIZED = ['balance_tiers', 'house_ladder', 'rider'];

/** What the balance ladder / HOUSE / RIDER would stake now and after a win. */
function LadderPreview() {
  const id = useBot((b) => b.cfg.strategy.id);
  const balance = useApp((s) => s.balance);
  const currency = useApp((s) => s.currency);
  const profile = id === 'rider' ? 'RIDER' : 'HOUSE';
  const bal = balance ?? 0;
  const now = stakeForBalance(balance);
  const afterWin = ladderDecision(profile, bal + now * 0.95, { stake: now, profit: +(now * 0.95).toFixed(2), won: true, at: Date.now(), contractType: 'DIGITEVEN' });
  const tiers: [string, number][] = [['< 1', 0.35], ['1–10', 0.8], ['10–50', 1], ['50–100', 3], ['100', 5], ['> 100', 0]];
  return (
    <div className="info-card">
      <div className="kv"><span>Your balance</span><b className="num">{balance == null ? '—' : `${bal.toFixed(2)} ${currency}`}</b></div>
      <div className="kv"><span>Next stake</span><b className="num">{now.toFixed(2)}</b></div>
      {id !== 'balance_tiers' && (
        <div className="kv"><span>After a win (+{(now * 0.95).toFixed(2)})</span><b className="num">{afterWin.riding ? `ride ${afterWin.stake.toFixed(2)}` : `ladder ${afterWin.stake.toFixed(2)}`}</b></div>
      )}
      <div className="pv-grid" style={{ gridTemplateColumns: 'repeat(6, 1fr)' }}>
        {tiers.map(([l]) => <span key={l}>{l}</span>)}
        {tiers.map(([l, v]) => <span key={l + 'v'} className="num">{v ? v.toFixed(2) : '10%'}</span>)}
      </div>
      <div className="hint">
        Stake comes from your balance — the Initial stake above is not used.
        {id !== 'balance_tiers' && ` Rides keep at least $${RIDE.enter} in the account and never exceed ${RIDE.cashCap * 100}% of cash.`}
      </div>
    </div>
  );
}

function RiskPreview() {
  const cfg = useBot((b) => b.cfg);
  const stake = useApp((s) => s.params.stake);
  const currency = useApp((s) => s.currency);
  const rows = useMemo(() => {
    const c = { ...cfg.strategy, initialStake: stake };
    let s = initialState(c);
    let total = 0;
    const out: { n: number; stake: number; total: number }[] = [];
    for (let i = 1; i <= 8; i++) {
      total += s.stake;
      out.push({ n: i, stake: s.stake, total: Math.round(total * 100) / 100 });
      s = nextState(c, s, false, -s.stake);
    }
    return out;
  }, [cfg.strategy, stake]);
  const breach = cfg.rules.stopLoss > 0 ? rows.find((r) => r.total > cfg.rules.stopLoss) : undefined;
  return (
    <details className="info-card preview">
      <summary>Losing-streak preview</summary>
      <div className="pv-grid">
        <span>Loss #</span><span>Stake</span><span>Total risked</span>
        {rows.map((r) => (
          <span key={r.n} style={{ display: 'contents' }}>
            <span className="num">{r.n}</span>
            <span className="num">{r.stake.toFixed(2)}</span>
            <span className={`num ${breach && r.n >= breach.n ? 'down-t' : ''}`}>{r.total.toFixed(2)}</span>
          </span>
        ))}
      </div>
      <div className="hint">
        {breach
          ? `With a ${cfg.rules.stopLoss} ${currency} stop loss, the bot stops after ${breach.n - 1} losses in a row — trade #${breach.n} (stake ${breach.stake.toFixed(2)}) would risk going past it.`
          : cfg.rules.stopLoss > 0 ? 'Your stop loss is not reached within 8 losses.' : 'No stop loss set — losses are unbounded.'}
      </div>
    </details>
  );
}

function ConfirmReal({ onOk, onCancel, cfgFor }: { onOk: () => void; onCancel: () => void; cfgFor?: BotConfig }) {
  const saved = useBot((b) => b.cfg);
  const cfg = cfgFor ?? saved; // a Quick run confirms its own settings, not the saved Advanced ones
  const accountId = useApp((s) => s.accountId);
  const stake = useApp((s) => s.params.stake);
  const currency = useApp((s) => s.currency);
  const strat = STRATEGIES.find((s) => s.id === cfg.strategy.id)!;
  return (
    <div className="modal-bg" onClick={onCancel}>
      <div className="modal" role="alertdialog" aria-labelledby="cr-t" onClick={(e) => e.stopPropagation()}>
        <h2 id="cr-t">Run on a real account?</h2>
        <p>Automate will place trades with real money on <b className="num">{accountId}</b> until a stop rule fires or you press Stop.</p>
        <div className="info-card">
          <div className="kv"><span>Strategy</span><b>{strat.label}</b></div>
          <div className="kv"><span>Initial stake</span><b className="num">{stake.toFixed(2)} {currency}</b></div>
          <div className="kv"><span>Take profit</span><b className="num">{cfg.rules.takeProfit || 'Off'}</b></div>
          <div className="kv"><span>Stop loss</span><b className="num">{cfg.rules.stopLoss || 'Off'}</b></div>
        </div>
        <div className="row">
          <button className="btn ghost" onClick={onCancel}>Cancel</button>
          <button className="btn" onClick={onOk}>Start on real account</button>
        </div>
      </div>
    </div>
  );
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...JSON.parse(v) } : fallback;
  } catch {
    return fallback;
  }
}
function saveJson(key: string, v: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked: settings just aren't remembered */
  }
}

/** Deriv-style one-screen setup: what to trade, style, stake, when to stop. */
function QuickSetupView({ q, setQ, onEditContract }: { q: QuickSetup; setQ: (p: Partial<QuickSetup>) => void; onEditContract?: () => void }) {
  const tt = useTradeType();
  const p = useApp((s) => s.params);
  const currency = useApp((s) => s.currency);
  const side = tt.sides.some((s) => s.key === q.side) ? q.side : tt.sides[0].key;
  const detail = [
    tt.duration ? formatDur(p.duration, p.durationUnit) : 'no expiry',
    tt.barrier === 'digit' ? `digit ${p.digit}` : '',
    tt.barrier === 'offset' ? `barrier ${p.barrierOffset}` : '',
  ].filter(Boolean).join(' · ');
  return (
    <div className="quick">
      <h5>Trades</h5>
      <div className="seg" role="radiogroup" aria-label="What to trade">
        <button role="radio" aria-checked={q.trades === 'contract'} className={q.trades === 'contract' ? 'on' : ''} onClick={() => setQ({ trades: 'contract' })}>This contract</button>
        <button role="radio" aria-checked={q.trades === 'auto'} className={q.trades === 'auto' ? 'on' : ''} onClick={() => setQ({ trades: 'auto' })}>Platform Auto</button>
      </div>
      {q.trades === 'contract' ? (
        <>
          <div className="quick-contract">
            <span><b>{tt.label}</b> · {detail}</span>
            {onEditContract && <button type="button" className="link-btn" onClick={onEditContract}>Change</button>}
          </div>
          {tt.sides.length > 1 && (
            <div className="seg" role="radiogroup" aria-label="Side">
              {tt.sides.map((s) => (
                <button key={s.key} role="radio" aria-checked={side === s.key} className={side === s.key ? 'on' : ''} onClick={() => setQ({ side: s.key })}>{s.label}</button>
              ))}
            </div>
          )}
        </>
      ) : (
        <div className="hint">Each trade, picks the best platform signal on this market (Even/Odd, Rise/Fall, Asians, digits).</div>
      )}

      <h5>Style</h5>
      <div className="quick-styles" role="radiogroup" aria-label="Style">
        {QUICK_STYLES.map((s) => (
          <button key={s.id} role="radio" aria-checked={q.style === s.id} className={`quick-style ${q.style === s.id ? 'on' : ''}`} onClick={() => setQ({ style: s.id })}>
            <span className="quick-style__top">
              <b>{s.label}</b>
              <span className={`risk risk--${s.risk.toLowerCase()}`}>{s.risk} risk</span>
            </span>
            <small>{s.line}</small>
          </button>
        ))}
      </div>

      <StakeField label="Stake" />

      <h5>Stop when</h5>
      <div className="row">
        <NumField label="Take profit" suffix={currency} value={q.takeProfit} onChange={(n) => setQ({ takeProfit: n })} />
        <NumField label="Stop loss" suffix={currency} value={q.stopLoss} onChange={(n) => setQ({ stopLoss: n })} />
      </div>
      {q.style === 'ride_lock' && q.takeProfit > 0 && (
        <div className="hint">Once you are up {(q.takeProfit / 2).toFixed(2)}, half of your best profit is locked in.</div>
      )}
      {!q.stopLoss && <div className="hint bad">No stop loss: the bot keeps trading through losses until you press Stop.</div>}
    </div>
  );
}

export default function AutomatePanel({ onEditContract }: { onEditContract?: () => void } = {}) {
  const tt = useTradeType();
  const cfg = useBot((b) => b.cfg);
  const status = useBot((b) => b.status);
  const mode = useApp((s) => s.mode);
  const accountId = useApp((s) => s.accountId);
  const accounts = useApp((s) => s.accounts);
  const params = useApp((s) => s.params);
  const currency = useApp((s) => s.currency);
  const [confirm, setConfirm] = useState(false);
  const [autoMode, setAutoMode] = useState<'quick' | 'advanced'>(() => loadJson('ldt_auto_mode', { m: 'quick' as 'quick' | 'advanced' }).m);
  const [q, setQState] = useState<QuickSetup>(() => loadJson('ldt_quick', QUICK_DEFAULT));
  useEffect(() => saveJson('ldt_auto_mode', { m: autoMode }), [autoMode]);
  useEffect(() => saveJson('ldt_quick', q), [q]);
  const setQ = (patch: Partial<QuickSetup>) => setQState((cur) => ({ ...cur, ...patch }));
  const quick = autoMode === 'quick';
  const quickSide = tt.sides.some((s) => s.key === q.side) ? q.side : tt.sides[0].key;
  // What a Quick run will actually use (built fresh, so hidden Advanced settings never leak in).
  const quickCfg = quick ? quickBotConfig(cfg, { ...q, side: quickSide }, params.stake) : undefined;
  const running = status !== 'idle';
  const strat = STRATEGIES.find((s) => s.id === cfg.strategy.id)!;
  const signalable = tt.sides.some((s) => tickOutcome(s.contractType, 0, 1, 2, 5, 1) !== null);
  const blocker = automateBlocker(tt, quickCfg);
  const demo = isDemoAccount(accountId) || accounts.find((a) => a.account_id === accountId)?.account_type === 'demo';
  const simulating = useApp((s) => !!s.sim?.active);
  const side = tt.sides.some((s) => s.key === cfg.side) ? cfg.side : tt.sides[0].key;
  const setStrat = (p: Partial<typeof cfg.strategy>) => setBotCfg({ strategy: { ...cfg.strategy, ...p } });
  const setRules = (p: Partial<typeof cfg.rules>) => setBotCfg({ rules: { ...cfg.rules, ...p } });
  void params;

  const pickStrategy = (id: StrategyId) => {
    if (id === 'ride_lock') {
      // The simulated sweet spot: bank after 2 wins, lock from +10 keeping 50%, stop loss 20.
      setBotCfg({
        strategy: { ...cfg.strategy, id, bankAfter: cfg.strategy.bankAfter ?? 2 },
        rules: { ...cfg.rules, lockArm: cfg.rules.lockArm || 10, lockKeepPct: cfg.rules.lockKeepPct || 50, stopLoss: cfg.rules.stopLoss || 20 },
      });
    } else setStrat({ id });
  };

  const run = () => {
    if (mode !== 'authed') return void startBot(quickCfg);
    if (!demo) setConfirm(true);
    else void startBot(quickCfg);
  };
  const runLabel = quick
    ? `${QUICK_STYLES.find((s) => s.id === q.style)?.label} · ${q.trades === 'auto' ? 'Platform Auto' : tt.label}`
    : cfg.source === 'platform'
      ? `${cfg.platform === 'auto' ? 'Platform Auto' : PLATFORM_STRATEGIES.find((p) => p.id === cfg.platform)?.label} · ${strat.label}`
      : strat.label;

  return (
    <>
      <div className="panel-scroll">
        <RunView />
        {!running && (
          <div className="seg auto-mode" role="tablist" aria-label="Setup">
            <button role="tab" aria-selected={quick} className={quick ? 'on' : ''} onClick={() => setAutoMode('quick')}>Quick</button>
            <button role="tab" aria-selected={!quick} className={!quick ? 'on' : ''} onClick={() => setAutoMode('advanced')}>Advanced</button>
          </div>
        )}
        {quick ? (
          !running && <QuickSetupView q={{ ...q, side: quickSide }} setQ={setQ} onEditContract={onEditContract} />
        ) : (
        <fieldset className="bot-cfg" disabled={running}>
          <h5>Signal source</h5>
          <div className="seg">
            <button className={cfg.source === 'manual' ? 'on' : ''} onClick={() => setBotCfg({ source: 'manual' })}>My setup</button>
            <button className={cfg.source === 'platform' ? 'on' : ''} onClick={() => setBotCfg({ source: 'platform' })}>Platform strategies</button>
          </div>
          {cfg.source === 'platform' ? (
            <>
              <SignalBoard />
              <StakeOnly />
            </>
          ) : (
          <>
          <h5>Contract · {tt.label}</h5>
          {tt.sides.length > 1 && (
            <>
              <div className="seg">
                {tt.sides.map((s) => (
                  <button key={s.key} className={side === s.key ? 'on' : ''} onClick={() => setBotCfg({ side: s.key })}>{s.label}</button>
                ))}
              </div>
              <div className="chips">
                {([['fixed', 'Always this side'], ['alternate', 'Alternate'], ['switch_on_loss', 'Switch after a loss']] as [SideMode, string][]).map(([m, l]) => (
                  <button key={m} className={`chip ${cfg.sideMode === m ? 'on' : ''}`} onClick={() => setBotCfg({ sideMode: m })}>{l}</button>
                ))}
              </div>
            </>
          )}
          <ContractFields stakeLabel="Initial stake" />
          </>
          )}

          <h5>Strategy</h5>
          <div className="strat-list">
            {STRATEGIES.map((s) => (
              <button key={s.id} className={`strat ${s.id === cfg.strategy.id ? 'on' : ''} ${s.id === 'ride_lock' ? 'rec' : ''}`} onClick={() => pickStrategy(s.id)}>{s.label}</button>
            ))}
          </div>
          <div className="hint">{strat.blurb}</div>
          {strat.knob === 'multiplier' && (
            <div className="chips">
              {[1.5, 2, 2.1, 2.5, 3].map((m) => (
                <button key={m} className={`chip ${cfg.strategy.multiplier === m ? 'on' : ''}`} onClick={() => setStrat({ multiplier: m })}>x{m}</button>
              ))}
            </div>
          )}
          {strat.knob === 'unit' && <NumField label="Unit" suffix={currency} value={cfg.strategy.unit} onChange={(n) => setStrat({ unit: n || 1 })} />}
          {strat.knob === 'rides' && (
            <>
              <div className="kv"><span>Max rides (profit-only)</span></div>
              <div className="chips">
                {[0, 1, 2, 3].map((n) => (
                  <button key={n} className={`chip ${(cfg.strategy.bankAfter ?? 2) === n ? 'on' : ''}`} onClick={() => setStrat({ bankAfter: n })}>
                    {n === 0 ? 'No ride' : n}{n === 2 ? ' · recommended' : ''}
                  </button>
                ))}
              </div>
              <RideLockPreview />
            </>
          )}
          {strat.knob === 'wins' && <NumField label="Reset after wins in a row" value={cfg.strategy.parolWins} onChange={(n) => setStrat({ parolWins: Math.max(1, Math.round(n)) })} />}
          {strat.id !== 'fixed' && strat.id !== 'ride_lock' && !BALANCE_SIZED.includes(strat.id) && <NumField label="Max stake" suffix={currency} value={cfg.strategy.maxStake} onChange={(n) => setStrat({ maxStake: n })} hint="At the cap, the progression restarts from the initial stake" />}
          {BALANCE_SIZED.includes(strat.id) ? <LadderPreview /> : strat.id !== 'fixed' && strat.id !== 'ride_lock' && <RiskPreview />}

          {cfg.source === 'manual' && <h5>Entry signal</h5>}
          {cfg.source === 'platform' ? null : signalable ? (
            <>
              <div className="chips">
                {([['immediate', 'Trade continuously'], ['after_misses', 'After N misses'], ['after_hits', 'After N hits']] as [EntryMode, string][]).map(([m, l]) => (
                  <button key={m} className={`chip ${cfg.entryMode === m ? 'on' : ''}`} onClick={() => setBotCfg({ entryMode: m })}>{l}</button>
                ))}
              </div>
              {cfg.entryMode !== 'immediate' && (
                <>
                  <NumField label="N ticks in a row" value={cfg.entryN} onChange={(n) => setBotCfg({ entryN: Math.max(1, Math.min(20, Math.round(n))) })} />
                  <div className="hint">
                    Each tick is scored as if a 1-tick {tt.label} trade on your side had been placed. The bot enters only after
                    {cfg.entryMode === 'after_misses' ? ' that prediction missed' : ' that prediction hit'} {cfg.entryN} times in a row.
                  </div>
                </>
              )}
            </>
          ) : (
            <div className="hint">Tick signals are available for digit, Rise/Fall and Asian contracts. {tt.label} trades continuously.</div>
          )}

          <h5>Risk management</h5>
          <div className="row">
            <NumField label="Profit lock from" suffix={currency} value={cfg.rules.lockArm ?? 0} onChange={(n) => setRules({ lockArm: n })}
              hint="Arms once session profit reaches this" />
            <NumField label="Keep % of best" value={cfg.rules.lockKeepPct ?? 50} onChange={(n) => setRules({ lockKeepPct: Math.min(95, Math.max(10, Math.round(n || 50))) })}
              hint="Stops if profit falls back to this share" />
          </div>
          <div className="row">
            <NumField label="Take profit" suffix={currency} value={cfg.rules.takeProfit} onChange={(n) => setRules({ takeProfit: n })} />
            <NumField label="Stop loss" suffix={currency} value={cfg.rules.stopLoss} onChange={(n) => setRules({ stopLoss: n })} />
          </div>
          <div className="row">
            <NumField label="Max trades" value={cfg.rules.maxTrades} onChange={(n) => setRules({ maxTrades: Math.round(n) })} />
            <NumField label="Max losses in a row" value={cfg.rules.maxConsecutiveLosses} onChange={(n) => setRules({ maxConsecutiveLosses: Math.round(n) })} />
          </div>
          <div className="row">
            <NumField label="Time limit" suffix="min" value={cfg.rules.maxMinutes} onChange={(n) => setRules({ maxMinutes: n })} />
            <NumField label="Pause after losses" value={cfg.cooldownAfter} onChange={(n) => setBotCfg({ cooldownAfter: Math.round(n) })} />
          </div>
          {cfg.cooldownAfter > 0 && (
            <NumField label="Pause length" suffix="sec" value={cfg.cooldownSec} onChange={(n) => setBotCfg({ cooldownSec: Math.max(1, Math.round(n)) })} />
          )}
          <div className="hint">Always on: the bot stops if the connection drops, or if you change the account, market or trade type.</div>
        </fieldset>
        )}
      </div>
      <div className="buy-area">
        {blocker && <div className="buy-err">{blocker}</div>}
        {/* Owner simulation presents as Real: no Demo account line (the header already shows Real). */}
        {mode === 'authed' && !running && !simulating && (
          <div className="kv"><span>Account</span><b className={demo ? 'demo-t' : 'real-t'}>{demo ? 'Demo' : 'REAL'} · {accountId}</b></div>
        )}
        {running ? (
          <button className="buy-btn down" onClick={() => stopBot('Stopped by you')} disabled={status === 'stopping'}>
            <span className="l"><span>{status === 'stopping' ? 'Stopping…' : 'Stop'}</span></span>
            <span className="r"><small>Open trade finishes first</small></span>
          </button>
        ) : (
          <button className="buy-btn neutral" onClick={run} disabled={!!blocker}>
            <span className="l"><span>▶ Run</span><small>{mode === 'authed' ? runLabel : 'Log in to automate'}</small></span>
            <span className="r"><small>Initial stake</small><b className="num">{params.stake.toFixed(2)} {currency}</b></span>
          </button>
        )}
      </div>
      {confirm && <ConfirmReal cfgFor={quickCfg} onCancel={() => setConfirm(false)} onOk={() => { setConfirm(false); void startBot(quickCfg); }} />}
    </>
  );
}
