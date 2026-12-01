import { useEffect, useState } from 'react';
import { useApp } from '../store';
import { fetchContractSnapshot } from '../controller';
import { sellContract, updateContractLimits } from '../hooks';
import { TRADE_TYPES } from '../lib/tradeTypes';
import { computeLimitProgress } from '../lib/tradeFocus';

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  TRADE_TYPES.flatMap((t) =>
    t.sides.flatMap((s) => [
      [s.contractType, `${t.label} · ${s.label}`],
      ...(s.equalsType ? [[s.equalsType, `${t.label} · ${s.label} (eq)`]] : []),
    ]),
  ),
);

function fmtEpoch(sec?: number): string {
  if (!sec) return '—';
  return new Date(sec * 1000).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function fmtDuration(start?: number, end?: number): string {
  if (!start || !end || end < start) return '—';
  const s = Math.floor(end - start);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export default function ContractDetail() {
  const inspectedId = useApp((s) => s.inspectedContractId);
  const contract = useApp((s) => (s.inspectedContractId != null ? s.contracts[s.inspectedContractId] : undefined));
  const symbols = useApp((s) => s.symbols);
  const currency = useApp((s) => s.currency);
  const v2Context = useApp((s) => s.v2Context);
  const setInspectedContractId = useApp((s) => s.setInspectedContractId);
  const focusContract = useApp((s) => s.focusContract);

  const [loading, setLoading] = useState(false);
  const [tpInput, setTpInput] = useState('');
  const [slInput, setSlInput] = useState('');
  const [savingLimits, setSavingLimits] = useState(false);
  const [limitFeedback, setLimitFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [selling, setSelling] = useState(false);

  // Lazily fetch full Deriv audit details for historical profit_table contracts
  useEffect(() => {
    if (inspectedId == null) return;
    const c = useApp.getState().contracts[inspectedId];
    const needsFetch = !c || (c.entry_spot == null && !c.tick_stream?.length && !c.limit_order);
    if (!needsFetch) return;
    let cancelled = false;
    setLoading(true);
    fetchContractSnapshot(inspectedId)
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [inspectedId]);

  // Sync TP/SL editor inputs when opening a contract
  useEffect(() => {
    if (!contract) return;
    const tp = contract.limit_order?.take_profit?.order_amount;
    const sl = contract.limit_order?.stop_loss?.order_amount;
    setTpInput(tp != null && Number.isFinite(Number(tp)) ? String(Math.abs(Number(tp))) : '');
    setSlInput(sl != null && Number.isFinite(Number(sl)) ? String(Math.abs(Number(sl))) : '');
    setLimitFeedback(null);
  }, [contract?.contract_id, contract?.limit_order?.take_profit?.order_amount, contract?.limit_order?.stop_loss?.order_amount]);

  // Escape key dismisses inspector
  useEffect(() => {
    if (inspectedId == null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInspectedContractId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectedId, setInspectedContractId]);

  if (inspectedId == null) return null;

  const close = () => setInspectedContractId(null);
  const marketName = contract
    ? symbols.find((s) => s.underlying_symbol === contract.underlying)?.underlying_symbol_name || contract.underlying
    : `#${inspectedId}`;
  const live = Boolean(contract && contract.status === 'open' && !contract.is_sold);
  const pl = contract?.profit ?? 0;
  const stake = contract?.buy_price ?? 0;
  const roi = stake > 0 ? (pl / stake) * 100 : 0;
  const isMult = Boolean(contract && /^MULT/i.test(contract.contract_type));
  const isAccu = Boolean(contract && /^ACCU/i.test(contract.contract_type));
  const limits = contract ? computeLimitProgress(contract) : null;
  const v2Meta = v2Context?.tradesByContractId?.[String(inspectedId)];

  const handleSaveLimits = async () => {
    if (!contract) return;
    const tpVal = tpInput.trim() === '' ? null : Number(tpInput);
    const slVal = slInput.trim() === '' ? null : Number(slInput);
    if ((tpVal !== null && (!Number.isFinite(tpVal) || tpVal <= 0)) || (slVal !== null && (!Number.isFinite(slVal) || slVal <= 0))) {
      setLimitFeedback({ ok: false, msg: 'Enter positive amounts or leave blank to clear.' });
      return;
    }
    setSavingLimits(true);
    setLimitFeedback(null);
    const res = await updateContractLimits(contract.contract_id, {
      take_profit: tpVal,
      stop_loss: slVal,
    });
    setSavingLimits(false);
    setLimitFeedback(
      res.ok ? { ok: true, msg: 'TP/SL updated on Deriv.' } : { ok: false, msg: res.error || 'Update rejected by Deriv.' },
    );
  };

  // Build compact SVG tick-stream sparkline if ticks exist
  const sparkTicks = contract?.tick_stream && contract.tick_stream.length >= 2 ? contract.tick_stream : null;
  const renderSparkline = () => {
    if (!sparkTicks) return null;
    const vals = sparkTicks.map((t) => t.tick);
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const span = max - min || 1;
    const W = 280;
    const H = 64;
    const pad = 6;
    const pts = vals
      .map((v, i) => {
        const x = pad + (i / (vals.length - 1)) * (W - pad * 2);
        const y = H - pad - ((v - min) / span) * (H - pad * 2);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(' ');
    const entryY =
      contract?.entry_spot != null
        ? H - pad - ((contract.entry_spot - min) / span) * (H - pad * 2)
        : null;
    const lastPt = pts.split(' ').pop()?.split(',').map(Number) || [W - pad, H / 2];
    const stroke = pl >= 0 ? 'var(--up)' : 'var(--down)';
    return (
      <div className="cd-spark">
        <div className="cd-sec-title">Tick Path ({sparkTicks.length} ticks)</div>
        <svg viewBox={`0 0 ${W} ${H}`} className="cd-spark-svg" aria-label="Contract tick stream">
          {entryY != null && Number.isFinite(entryY) && (
            <line x1={pad} y1={entryY} x2={W - pad} y2={entryY} stroke="var(--text-3)" strokeDasharray="3 3" strokeWidth="1" />
          )}
          <polyline fill="none" stroke={stroke} strokeWidth="1.8" points={pts} />
          <circle cx={lastPt[0]} cy={lastPt[1]} r="3" fill={stroke} />
        </svg>
      </div>
    );
  };

  return (
    <>
      <div className="scrim" onClick={close} />
      <div className="cd-modal" role="dialog" aria-label="Contract Details">
        <div className="cd-head">
          <div>
            <div className="cd-title">
              <span>{contract ? TYPE_LABEL[contract.contract_type] || contract.contract_type : 'Contract'}</span>
              {contract?.multiplier && <span className="pos-chip pos-chip--mult">x{contract.multiplier}</span>}
              {contract?.growth_rate != null && (
                <span className="pos-chip pos-chip--mult">{Math.round(contract.growth_rate * 100)}%</span>
              )}
              <span className={`cd-status ${live ? 'is-open' : pl >= 0 ? 'is-win' : 'is-loss'}`}>
                {live ? 'OPEN' : contract?.status === 'sold' ? 'CLOSED' : pl >= 0 ? 'WON' : 'LOST'}
              </span>
            </div>
            <div className="cd-sub">
              <span>{marketName}</span>
              <span className="num">#{inspectedId}</span>
            </div>
          </div>
          <button className="cd-x" onClick={close} aria-label="Close">×</button>
        </div>

        <div className="cd-body">
          {loading && !contract && <div className="empty">Loading contract audit details…</div>}

          {contract && (
            <>
              <div className="cd-hero">
                <div className="cd-metric">
                  <span>Stake</span>
                  <b className="num">{stake.toFixed(2)} {currency}</b>
                </div>
                <div className="cd-metric">
                  <span>{live ? 'Current Value' : 'Payout / Sell'}</span>
                  <b className="num">
                    {(live ? contract.bid_price : contract.sell_price ?? contract.payout)?.toFixed(2) ?? '—'} {currency}
                  </b>
                </div>
                <div className="cd-metric">
                  <span>Net P/L</span>
                  <b className={`num ${pl >= 0 ? 'up-t' : 'down-t'}`}>
                    {pl >= 0 ? '+' : ''}{pl.toFixed(2)} ({roi >= 0 ? '+' : ''}{roi.toFixed(1)}%)
                  </b>
                </div>
              </div>

              {v2Meta && (
                <div className="cd-v2">
                  <div className="cd-v2-top">
                    <span className="pos-chip pos-chip--v2">v2 {v2Meta.engineMode || 'Engine'}</span>
                    {v2Meta.rideStep != null && (
                      <span className="pos-chip">Step {v2Meta.rideStep}</span>
                    )}
                    {v2Meta.regime && (
                      <span className="pos-chip">
                        {v2Meta.regime}
                        {v2Meta.regimeConfidence != null ? ` ${Math.round(v2Meta.regimeConfidence * 100)}%` : ''}
                      </span>
                    )}
                    {v2Meta.payoutX != null && <span className="pos-chip num">{v2Meta.payoutX.toFixed(2)}x</span>}
                  </div>
                  {v2Meta.rationale && <div className="cd-v2-reason">{v2Meta.rationale}</div>}
                </div>
              )}

              <div className="cd-grid">
                <div><span>Entry Spot</span><b className="num">{contract.entry_spot_display_value ?? contract.entry_spot ?? '—'}</b></div>
                <div>
                  <span>{live ? 'Current Spot' : 'Exit Spot'}</span>
                  <b className="num">
                    {live
                      ? contract.current_spot_display_value ?? contract.current_spot ?? '—'
                      : contract.exit_tick_display_value ?? contract.exit_tick ?? '—'}
                  </b>
                </div>
                <div><span>Opened</span><b className="num">{fmtEpoch(contract.date_start)}</b></div>
                <div>
                  <span>
                    {live && contract.date_expiry && !isMult && contract.date_expiry - Math.floor(Date.now() / 1000) < 365 * 86400
                      ? 'Expires'
                      : live
                        ? 'Expiry'
                        : 'Closed'}
                  </span>
                  <b className="num">
                    {live
                      ? contract.date_expiry && !isMult && contract.date_expiry - Math.floor(Date.now() / 1000) < 365 * 86400
                        ? fmtEpoch(contract.date_expiry)
                        : `No expiry (${fmtDuration(contract.date_start, Math.floor(Date.now() / 1000))})`
                      : fmtEpoch(contract.exit_tick_time ?? contract.sell_time)}
                  </b>
                </div>
                {contract.barrier && (
                  <div><span>Barrier</span><b className="num">{contract.barrier}</b></div>
                )}
                {contract.commission != null && (
                  <div><span>Commission</span><b className="num">-{Math.abs(contract.commission).toFixed(2)} {currency}</b></div>
                )}
                {limits?.tpAmount != null && (
                  <div>
                    <span>Take Profit</span>
                    <b className="num up-t">
                      +{limits.tpAmount.toFixed(2)}{limits.tpPrice != null ? ` (${limits.tpPrice})` : ''}
                    </b>
                  </div>
                )}
                {limits?.slAmount != null && (
                  <div>
                    <span>Stop Loss</span>
                    <b className="num down-t">
                      -{limits.slAmount.toFixed(2)}{limits.slPrice != null ? ` (${limits.slPrice})` : ''}
                    </b>
                  </div>
                )}
                {limits?.stopOutPrice != null && (
                  <div>
                    <span>Stop-Out</span>
                    <b className="num down-t">{limits.stopOutPrice}</b>
                  </div>
                )}
                {contract.tick_count != null && (
                  <div>
                    <span>Ticks</span>
                    <b className="num">
                      {live
                        ? contract.tick_passed ?? 0
                        : contract.tick_passed || contract.tick_stream?.length || contract.tick_count}{' '}
                      / {contract.tick_count}
                    </b>
                  </div>
                )}
              </div>

              {live && (isMult || isAccu) && (
                <div className="cd-limits-edit">
                  <div className="cd-sec-title">Edit Live TP / SL ({currency})</div>
                  <div className="cd-limits-row">
                    <label>
                      <span>Take Profit</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="None"
                        value={tpInput}
                        onChange={(e) => setTpInput(e.target.value)}
                      />
                    </label>
                    <label>
                      <span>Stop Loss</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        placeholder="None"
                        value={slInput}
                        onChange={(e) => setSlInput(e.target.value)}
                      />
                    </label>
                    <button className="btn" disabled={savingLimits} onClick={handleSaveLimits}>
                      {savingLimits ? 'Saving…' : 'Update'}
                    </button>
                  </div>
                  {limitFeedback && (
                    <div className={`cd-fb ${limitFeedback.ok ? 'up-t' : 'down-t'}`}>{limitFeedback.msg}</div>
                  )}
                </div>
              )}

              {renderSparkline()}

              {contract.longcode && <div className="cd-longcode">{contract.longcode}</div>}
              {contract.transaction_ids && (
                <div className="cd-tx num">
                  {contract.transaction_ids.buy && <span>Buy TX #{contract.transaction_ids.buy}</span>}
                  {contract.transaction_ids.sell && <span>Sell TX #{contract.transaction_ids.sell}</span>}
                </div>
              )}
            </>
          )}
        </div>

        {contract && (
          <div className="cd-foot">
            <button
              className="btn ghost"
              onClick={() => {
                focusContract(contract, { forceTimeframe: true });
                close();
              }}
            >
              Focus on Chart
            </button>
            {live && contract.is_valid_to_sell ? (
              <button
                className="btn cd-close-trade"
                disabled={selling}
                onClick={async () => {
                  setSelling(true);
                  await sellContract(contract.contract_id);
                  setSelling(false);
                }}
              >
                {selling ? 'Closing…' : `Close at ${contract.bid_price?.toFixed(2) ?? '—'}`}
              </button>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}
