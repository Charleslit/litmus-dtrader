import { useEffect, useState } from 'react';
import { useApp } from '../store';
import PredictionChart from './PredictionChart';
import { simIds } from '../sim';

type Tab = 'trades' | 'statement' | 'predictions';
const RANGES: [string, number][] = [['Today', 1], ['7 days', 7], ['30 days', 30], ['All', 0]];

function fmtTime(epoch?: number) {
  if (!epoch) return '—';
  return new Date(epoch * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function toCsv(rows: Record<string, unknown>[]) {
  if (!rows.length) return '';
  const keys = Object.keys(rows[0]);
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [keys.join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\n');
}

export default function Reports() {
  const api = useApp((s) => s.api);
  const mode = useApp((s) => s.mode);
  const status = useApp((s) => s.status);
  const accountId = useApp((s) => s.accountId);
  const currency = useApp((s) => s.currency);
  const [tab, setTab] = useState<Tab>('trades');
  const [days, setDays] = useState(7);
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const simulating = useApp((s) => !!s.sim?.active);
  const contracts = useApp((s) => s.contracts);

  // Owner simulation: list this session's simulated trades, not the Deriv account's history.
  useEffect(() => {
    if (!simulating || tab === 'predictions') return;
    const since = days > 0 ? Date.now() / 1000 - days * 86400 : 0;
    const done = Object.values(contracts)
      .filter((c) => simIds.has(c.contract_id) && c.is_sold && (c.date_start ?? 0) >= since)
      .sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0));
    const sell = (c: (typeof done)[number]) => +(c.buy_price + (c.profit ?? 0)).toFixed(2);
    setErr(null);
    setLoading(false);
    setRows(tab === 'trades'
      ? done.map((c) => ({ contract_id: c.contract_id, transaction_id: c.contract_id, contract_type: c.contract_type, purchase_time: c.date_start, sell_time: c.exit_tick_time, buy_price: c.buy_price, sell_price: sell(c), longcode: c.longcode }))
      : done.flatMap((c) => [
          { transaction_id: c.contract_id + 1, transaction_time: c.exit_tick_time, action_type: 'sell', amount: sell(c), balance_after: NaN, longcode: c.longcode },
          { transaction_id: c.contract_id, transaction_time: c.date_start, action_type: 'buy', amount: -c.buy_price, balance_after: NaN, longcode: c.longcode },
        ]));
  }, [simulating, tab, days, contracts]);

  useEffect(() => {
    if (simulating) return;
    if (tab === 'predictions' || mode !== 'authed' || !api || status !== 'open') return;
    let cancelled = false;
    setLoading(true);
    setErr(null);
    const req: Record<string, any> = tab === 'trades' ? { profit_table: 1, description: 1, sort: 'DESC', limit: 200 } : { statement: 1, description: 1, limit: 200 };
    if (days > 0) req.date_from = Math.floor(Date.now() / 1000) - days * 86400;
    api
      .send(req)
      .then((m: any) => {
        if (cancelled) return;
        setRows(tab === 'trades' ? m.profit_table?.transactions || [] : m.statement?.transactions || []);
      })
      .catch((e: any) => !cancelled && setErr(e?.message || 'Could not load the report'))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [api, mode, status, tab, days, accountId, simulating]);

  const total = tab === 'trades' ? rows.reduce((a, r) => a + (Number(r.sell_price) - Number(r.buy_price) || 0), 0) : null;
  const wins = tab === 'trades' ? rows.filter((r) => Number(r.sell_price) > Number(r.buy_price)).length : 0;

  const download = () => {
    const flat = tab === 'trades'
      ? rows.map((r) => ({ contract_id: r.contract_id, type: r.contract_type, bought: fmtTime(r.purchase_time), sold: fmtTime(r.sell_time), buy_price: r.buy_price, sell_price: r.sell_price, profit: (Number(r.sell_price) - Number(r.buy_price)).toFixed(2), description: r.longcode }))
      : rows.map((r) => ({ time: fmtTime(r.transaction_time), action: r.action_type, reference: r.transaction_id, amount: r.amount, balance: r.balance_after, description: r.longcode }));
    const blob = new Blob([toCsv(flat)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${tab === 'trades' ? 'trade-table' : 'statement'}-${simulating ? 'account' : accountId}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <section className="reports" aria-label="Reports">
      <div className="reports-head">
        <h2>Reports</h2>
        <div className="tabs">
          <button className={`tab ${tab === 'trades' ? 'on' : ''}`} onClick={() => setTab('trades')}>Trade table</button>
          <button className={`tab ${tab === 'statement' ? 'on' : ''}`} onClick={() => setTab('statement')}>Statement</button>
          <button className={`tab ${tab === 'predictions' ? 'on' : ''}`} onClick={() => setTab('predictions')}>Predictions</button>
        </div>
        {tab !== 'predictions' && <div className="tabs">
          {RANGES.map(([l, d]) => (
            <button key={l} className={`tab ${days === d ? 'on' : ''}`} onClick={() => setDays(d)}>{l}</button>
          ))}
        </div>}
        <span style={{ flex: 1 }} />
        {total != null && rows.length > 0 && (
          <span className="num">
            {rows.length} trades · {Math.round((wins / rows.length) * 100)}% won ·{' '}
            <b className={total >= 0 ? 'up-t' : 'down-t'}>{total >= 0 ? '+' : ''}{total.toFixed(2)} {currency}</b>
          </span>
        )}
        {tab !== 'predictions' && <button className="btn ghost" onClick={download} disabled={!rows.length}>Export CSV</button>}
      </div>
      <div className="reports-body">
        {tab === 'predictions' ? (
          <PredictionChart />
        ) : mode !== 'authed' ? (
          <div className="empty">Log in to see your trade history and statement.</div>
        ) : err ? (
          <div className="empty">{err}</div>
        ) : loading && !rows.length ? (
          <div className="empty">Loading…</div>
        ) : !rows.length ? (
          <div className="empty">Nothing in this period.</div>
        ) : tab === 'trades' ? (
          <table className="tbl">
            <thead><tr><th>Type</th><th>Bought</th><th>Sold</th><th className="r">Buy</th><th className="r">Sell</th><th className="r">P/L</th><th>Contract</th></tr></thead>
            <tbody>
              {rows.map((r) => {
                const pl = Number(r.sell_price) - Number(r.buy_price);
                return (
                  <tr key={r.transaction_id || r.contract_id}>
                    <td>{r.contract_type || r.shortcode?.split('_')[0]}</td>
                    <td className="num">{fmtTime(r.purchase_time)}</td>
                    <td className="num">{fmtTime(r.sell_time)}</td>
                    <td className="r num">{Number(r.buy_price).toFixed(2)}</td>
                    <td className="r num">{Number(r.sell_price).toFixed(2)}</td>
                    <td className={`r num ${pl >= 0 ? 'up-t' : 'down-t'}`}>{pl >= 0 ? '+' : ''}{pl.toFixed(2)}</td>
                    <td className="desc">{r.longcode}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="tbl">
            <thead><tr><th>Time</th><th>Action</th><th>Reference</th><th className="r">Amount</th><th className="r">Balance</th><th>Description</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.transaction_id}>
                  <td className="num">{fmtTime(r.transaction_time)}</td>
                  <td style={{ textTransform: 'capitalize' }}>{r.action_type}</td>
                  <td className="num">{r.transaction_id}</td>
                  <td className={`r num ${Number(r.amount) >= 0 ? 'up-t' : 'down-t'}`}>{Number(r.amount).toFixed(2)}</td>
                  <td className="r num">{Number.isFinite(Number(r.balance_after)) ? Number(r.balance_after).toFixed(2) : '—'}</td>
                  <td className="desc">{r.longcode}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
