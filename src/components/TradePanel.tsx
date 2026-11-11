import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { useApp, setParams } from '../store';
import { useTradeType, useContractRows, useBuy, useProposals, useParamGuards } from '../hooks';
import { durationLimits, formatDur, UNIT_SECONDS, type DurUnit } from '../lib/tradeTypes';
import { lastDigit, pipDecimals } from '../lib/markets';
import { IconInfo } from './Icons';

const money = (n: number | undefined, cur: string) => (n == null || !Number.isFinite(n) ? '—' : `${n.toFixed(2)} ${cur}`);

// ---------------------------------------------------------------- duration
function DurationField() {
  const tt = useTradeType();
  const rows = useContractRows(tt);
  const p = useApp((s) => s.params);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const lim = durationLimits(rows);
  const units: { u: DurUnit; label: string; ok: boolean }[] = [
    { u: 't', label: 'Ticks', ok: !!lim.ticks },
    { u: 's', label: 'Seconds', ok: !!lim.time && lim.time.min < 60 },
    { u: 'm', label: 'Minutes', ok: !!lim.time },
    { u: 'h', label: 'Hours', ok: !!lim.time && lim.time.max >= 3600 },
  ];
  const quick: Record<DurUnit, number[]> = { t: [1, 2, 3, 5, 7, 10], s: [15, 20, 30, 45], m: [1, 2, 3, 5, 10, 15], h: [1, 2, 4, 8], d: [1] };
  const valid = (n: number, u: DurUnit) => {
    if (u === 't') return !!lim.ticks && n >= lim.ticks.min && n <= lim.ticks.max;
    const secs = n * UNIT_SECONDS[u];
    return !!lim.time && secs >= lim.time.min && secs <= lim.time.max;
  };
  const setUnit = (u: DurUnit) => {
    const first = quick[u].find((n) => valid(n, u)) ?? (u === 't' ? lim.ticks?.min ?? 5 : Math.ceil((lim.time?.min ?? 60) / UNIT_SECONDS[u]));
    setParams({ durationUnit: u, duration: first, barrierOffset: tt.barrier === 'offset' ? '' : p.barrierOffset });
  };
  return (
    <div style={{ position: 'relative' }}>
      <button className={`field ${open ? 'open' : ''}`} aria-expanded={open}
        onClick={(e) => { setAnchor(e.currentTarget.getBoundingClientRect()); setOpen((o) => !o); }}>
        <span className="lbl">Duration</span>
        <span className="val">{formatDur(p.duration, p.durationUnit)}</span>
      </button>
      {open && createPortal(
        <>
          <div className="scrim" onClick={() => setOpen(false)} />
          <div className="pop dur-pop" style={anchor ? { position: 'fixed', top: anchor.top, right: window.innerWidth - anchor.left + 10 } : undefined}>
            <div className="units">
              {units.map((x) => (
                <button key={x.u} disabled={!x.ok} className={p.durationUnit === x.u ? 'on' : ''} onClick={() => setUnit(x.u)}>{x.label}</button>
              ))}
            </div>
            <div className="body">
              <div className="seg">
                <button className={!custom ? 'on' : ''} onClick={() => setCustom(false)}>Quick picks</button>
                <button className={custom ? 'on' : ''} onClick={() => setCustom(true)}>Custom</button>
              </div>
              {!custom ? (
                <div className="grid3">
                  {quick[p.durationUnit].map((n) => (
                    <button key={n} disabled={!valid(n, p.durationUnit)} className={`chip ${p.duration === n ? 'on' : ''}`}
                      style={{ opacity: valid(n, p.durationUnit) ? 1 : 0.35 }}
                      onClick={() => { setParams({ duration: n }); setOpen(false); }}>
                      {formatDur(n, p.durationUnit)}
                    </button>
                  ))}
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="dur-in">{p.durationUnit === 't' ? `Ticks (${lim.ticks?.min}–${lim.ticks?.max})` : 'Amount'}</label>
                  <input id="dur-in" type="number" inputMode="numeric" min={1} value={p.duration}
                    onChange={(e) => setParams({ duration: Math.max(1, Math.floor(Number(e.target.value) || 1)) })} />
                  {!valid(p.duration, p.durationUnit) && <div className="hint bad">Out of range for this contract</div>}
                </div>
              )}
            </div>
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}

// ---------------------------------------------------------------- stake
function StakeField() {
  const stake = useApp((s) => s.params.stake);
  const currency = useApp((s) => s.currency);
  const proposals = useApp((s) => s.proposals);
  const v = Object.values(proposals).find((x) => x.validation?.stake || x.details?.minimum_stake);
  const min = Number(v?.validation?.stake?.min ?? v?.details?.minimum_stake ?? 0.35);
  const max = Number(v?.validation?.stake?.max ?? v?.details?.maximum_stake ?? 0) || undefined;
  const bad = stake < min || (max != null && stake > max);
  const [txt, setTxt] = useState<string | null>(null);
  const bump = (d: number) => setParams({ stake: Math.max(min, +(stake + d).toFixed(2)) });
  return (
    <div className={`field ${bad ? 'err' : ''}`}>
      <label htmlFor="stake-in">Stake ({currency})</label>
      <div className="stepper">
        <button aria-label="Decrease stake" onClick={() => bump(stake > 10 ? -5 : -1)}>−</button>
        <input id="stake-in" type="text" inputMode="decimal" className="num" value={txt ?? String(stake)}
          onChange={(e) => {
            setTxt(e.target.value);
            const n = Number(e.target.value);
            if (Number.isFinite(n) && n > 0) setParams({ stake: +n.toFixed(2) });
          }}
          onBlur={() => setTxt(null)} />
        <button aria-label="Increase stake" onClick={() => bump(stake >= 10 ? 5 : 1)}>+</button>
      </div>
      <div className={`hint ${bad ? 'bad' : ''}`}>Min {min.toFixed(2)}{max ? ` · Max ${max.toFixed(2)}` : ''}</div>
    </div>
  );
}

// ---------------------------------------------------------------- digits (with live stats)
function DigitField() {
  const tt = useTradeType();
  const digit = useApp((s) => s.params.digit);
  const ticks = useApp((s) => s.ticks);
  const pip = useApp((s) => s.pip);
  const rows = useApp((s) => s.contractsFor);
  const dec = pipDecimals(pip);
  const allowed = useMemo(() => {
    const sets = tt.sides.map((sd) => rows.find((r) => r.contract_type === sd.contractType)?.last_digit_range as number[] | undefined);
    return sets.every(Boolean) ? sets.reduce((a, b) => a!.filter((d) => b!.includes(d)))! : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];
  }, [tt, rows]);
  const window_ = ticks.slice(-1000);
  const counts = useMemo(() => {
    const c = Array(10).fill(0);
    window_.forEach((t) => c[lastDigit(t.quote, dec)]++);
    return c;
  }, [window_.length, ticks[ticks.length - 1]?.time, dec]);
  const total = window_.length || 1;
  const maxC = Math.max(...counts);
  const minC = Math.min(...counts);
  const cur = ticks.length ? lastDigit(ticks[ticks.length - 1].quote, dec) : -1;
  return (
    <div>
      <div className="kv" style={{ marginBottom: 6 }}><span>Last digit prediction</span><span>last {window_.length} ticks</span></div>
      <div className="digits">
        {Array.from({ length: 10 }, (_, d) => {
          const pct = (counts[d] / total) * 100;
          return (
            <button key={d} disabled={!allowed.includes(d)}
              className={`digit ${d === digit ? 'on' : ''} ${d === cur ? 'cur' : ''} ${counts[d] === maxC && total > 50 ? 'hi' : ''} ${counts[d] === minC && total > 50 ? 'lo' : ''}`}
              onClick={() => setParams({ digit: d })} aria-pressed={d === digit}>
              <b>{d}</b>
              <small>{pct.toFixed(1)}%</small>
              <i className="bar" style={{ width: `${Math.min(100, pct * 5)}%` }} />
            </button>
          );
        })}
      </div>
    </div>
  );
}

function OffsetBarrierField() {
  const v = useApp((s) => s.params.barrierOffset);
  return (
    <div className="field">
      <label htmlFor="bar-in">Barrier (offset from spot)</label>
      <input id="bar-in" className="num" value={v} onChange={(e) => setParams({ barrierOffset: e.target.value })} placeholder="+0.50" />
      <div className="hint">Use + or − for a relative barrier</div>
    </div>
  );
}

function ChoiceBarrierField() {
  const tt = useTradeType();
  const rows = useContractRows(tt);
  const p = useApp((s) => s.params);
  const unit = p.durationUnit === 't' ? 'tick' : 'intraday';
  const row = rows.find((r) => r.expiry_type === unit) || rows[0];
  const choices: string[] = row?.barrier_choices || [];
  return (
    <div>
      <div className="kv" style={{ marginBottom: 6 }}><span>{tt.id === 'vanillas' ? 'Strike price' : 'Barrier'}</span></div>
      <div className="chips">
        {choices.map((c) => (
          <button key={c} className={`chip num ${p.barrierChoice === c ? 'on' : ''}`} onClick={() => setParams({ barrierChoice: c })}>{c}</button>
        ))}
      </div>
    </div>
  );
}

function RangeChips({ label, values, value, fmt, onPick }: { label: string; values: number[]; value: number; fmt: (n: number) => string; onPick: (n: number) => void }) {
  return (
    <div>
      <div className="kv" style={{ marginBottom: 6 }}><span>{label}</span></div>
      <div className="chips">
        {values.map((n) => (
          <button key={n} className={`chip ${value === n ? 'on' : ''}`} onClick={() => onPick(n)}>{fmt(n)}</button>
        ))}
      </div>
    </div>
  );
}

function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <div className="toggle-row">
      <span>{label}</span>
      <button role="switch" aria-checked={on} aria-label={label} className={`switch ${on ? 'on' : ''}`} onClick={() => onChange(!on)} />
    </div>
  );
}

function RiskFields() {
  const tt = useTradeType();
  const p = useApp((s) => s.params);
  const currency = useApp((s) => s.currency);
  return (
    <>
      {tt.takeProfit && (
        <div>
          <Switch label="Take profit" on={p.tpOn} onChange={(v) => setParams({ tpOn: v })} />
          {p.tpOn && (
            <div className="field" style={{ marginTop: 6 }}>
              <label htmlFor="tp-in">Take profit ({currency})</label>
              <input id="tp-in" type="number" inputMode="decimal" className="num" value={p.tp} min={0.1} step={0.5} onChange={(e) => setParams({ tp: Number(e.target.value) })} />
            </div>
          )}
        </div>
      )}
      {tt.stopLoss && (
        <div>
          <Switch label="Stop loss" on={p.slOn} onChange={(v) => setParams({ slOn: v })} />
          {p.slOn && (
            <div className="field" style={{ marginTop: 6 }}>
              <label htmlFor="sl-in">Stop loss ({currency})</label>
              <input id="sl-in" type="number" inputMode="decimal" className="num" value={p.sl} min={0.1} step={0.5} onChange={(e) => setParams({ sl: Number(e.target.value) })} />
            </div>
          )}
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- panel
export default function TradePanel() {
  const tt = useTradeType();
  const rows = useContractRows(tt);
  const p = useApp((s) => s.params);
  const proposals = useApp((s) => s.proposals);
  const currency = useApp((s) => s.currency);
  const mode = useApp((s) => s.mode);
  const buying = useApp((s) => s.buying);
  const marketOpen = useApp((s) => {
    const sym = s.symbols.find((x) => x.underlying_symbol === s.symbol);
    return !sym || (sym.exchange_is_open && !sym.is_trading_suspended);
  });
  const [howto, setHowto] = useState(false);
  const { buy, nonce } = useBuy();
  useProposals(nonce);
  useParamGuards();

  const growth: number[] = rows[0]?.growth_rate_range || [];
  const mults: number[] = rows[0]?.multiplier_range || [];
  const accu = proposals.buy?.details;
  const err = Object.values(proposals).find((x) => x.error)?.error;
  const notOffered = rows.length === 0 && useApp.getState().contractsFor.length > 0;

  return (
    <aside className="panel" aria-label="Trade parameters">
      <div className="panel-scroll">
        <div className="panel-head">
          <button className="howto" onClick={() => setHowto((h) => !h)} aria-expanded={howto}>
            How to trade {tt.label}? <IconInfo />
          </button>
        </div>
        {howto && <div className="info-card">{tt.blurb}</div>}
        {notOffered && <div className="banner">{tt.label} is not offered on this market. Pick another market or trade type.</div>}
        {!marketOpen && <div className="banner">This market is closed right now.</div>}

        {tt.barrier === 'digit' && <DigitField />}
        {tt.duration && <DurationField />}
        {tt.barrier === 'offset' && <OffsetBarrierField />}
        {tt.barrier === 'choices' && <ChoiceBarrierField />}
        {tt.barrier === 'payout_per_point' && (rows[0]?.payout_choices?.length ?? 0) > 0 && (
          <RangeChips label={`Payout per point (${currency})`} values={rows[0].payout_choices} value={p.payoutPerPoint} fmt={(n) => String(n)} onPick={(n) => setParams({ payoutPerPoint: n })} />
        )}
        <StakeField />
        {tt.growthRate && growth.length > 0 && (
          <RangeChips label="Growth rate" values={growth} value={p.growthRate} fmt={(n) => `${Math.round(n * 100)}%`} onPick={(n) => setParams({ growthRate: n })} />
        )}
        {tt.multiplier && mults.length > 0 && (
          <RangeChips label="Multiplier" values={mults} value={p.multiplier} fmt={(n) => `x${n}`} onPick={(n) => setParams({ multiplier: n })} />
        )}
        <RiskFields />
        {tt.allowEquals && <Switch label="Allow equals" on={p.allowEquals} onChange={(v) => setParams({ allowEquals: v })} />}

        {tt.id === 'accumulator' && accu && (
          <div className="info-card">
            <div className="kv"><span>Max payout</span><b className="num">{money(Number(accu.maximum_payout), currency)}</b></div>
            <div className="kv"><span>Max duration</span><b className="num">{accu.maximum_ticks} ticks</b></div>
            <div className="kv"><span>Range</span><b className="num">±{accu.tick_size_barrier_percentage}</b></div>
          </div>
        )}
        {tt.id === 'multiplier' && proposals.up?.commission != null && (
          <div className="info-card">
            <div className="kv"><span>Commission</span><b className="num">{money(proposals.up.commission, currency)}</b></div>
            <div className="kv"><span>Stop out</span><b className="num">{money(-p.stake, currency)}</b></div>
          </div>
        )}
      </div>

      <div className="buy-area">
        {err && <div className="buy-err" role="alert">{err}</div>}
        {tt.sides.map((side) => {
          const pv = proposals[side.key];
          const ret = pv?.payout && pv.askPrice ? ((pv.payout - pv.askPrice) / pv.askPrice) * 100 : null;
          const disabled = !marketOpen || !!buying || !pv?.id || notOffered;
          const tone = tt.sides.length === 1 ? 'neutral' : side.tone;
          return (
            <button key={side.key} className={`buy-btn ${tone}`} disabled={disabled} onClick={() => buy(side.key)}>
              <span className="l">
                <span>{buying === side.key ? 'Buying…' : side.label}</span>
                <small>{mode === 'authed' ? `Stake ${money(pv?.askPrice ?? p.stake, currency)}` : 'Log in to trade'}</small>
              </span>
              <span className="r">
                {pv?.payout ? (
                  <>
                    <small>Payout</small>
                    <b className="num">{money(pv.payout, currency)}</b>
                    {ret != null && <small className="num">+{ret.toFixed(1)}%</small>}
                  </>
                ) : tt.sellable ? (
                  <small>Close any time</small>
                ) : (
                  <small>{pv?.error ? '—' : '…'}</small>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
