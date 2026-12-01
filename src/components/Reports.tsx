import { useEffect, useMemo, useState } from 'react';
import { useApp, type Contract } from '../store';
import PredictionChart from './PredictionChart';
import { simIds } from '../sim';
import { TRADE_TYPES } from '../lib/tradeTypes';
import { parseSymbolFromShortcode } from '../lib/tradeFocus';

type Tab = 'trades' | 'statement' | 'predictions';
type OutcomeFilter = 'all' | 'won' | 'lost';
const RANGES: [string, number][] = [['Today', 1], ['7 days', 7], ['30 days', 30], ['All', 0]];

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  TRADE_TYPES.flatMap((t) =>
    t.sides.flatMap((s) => [
      [s.contractType, `${t.label} · ${s.label}`],
      ...(s.equalsType ? [[s.equalsType, `${t.label} · ${s.label} (eq)`]] : []),
    ]),
  ),
);

function fmtTime(epoch?: number) {
  if (!epoch) return '—';
  return new Date(epoch * 1000).toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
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
  const symbols = useApp((s) => s.symbols);
  const simulating = useApp((s) => !!s.sim?.active);
  const contracts = useApp((s) => s.contracts);
  const mergeContracts = useApp((s) => s.mergeContracts);
  const focusContract = useApp((s) => s.focusContract);
  const setInspectedContractId = useApp((s) => s.setInspectedContractId);

  const [tab, setTab] = useState<Tab>('trades');
  const [days, setDays] = useState(7);
  const [outcomeFilter, setOutcomeFilter] = useState<OutcomeFilter>('all');
  const [symbolQuery, setSymbolQuery] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  const closedCount = useMemo(
    () => Object.values(contracts).filter((c) => !(c.status === 'open' && !c.is_sold)).length,
    [contracts],
  );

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
    setRows(
      tab === 'trades'
        ? done.map((c) => ({
            contract_id: c.contract_id,
            transaction_id: c.contract_id,
            contract_type: c.contract_type,
            underlying_symbol: c.underlying,
            purchase_time: c.date_start,
            sell_time: c.exit_tick_time,
            buy_price: c.buy_price,
            sell_price: sell(c),
            longcode: c.longcode,
          }))
        : done.flatMap((c) => [
            {
              transaction_id: c.contract_id + 1,
              transaction_time: c.exit_tick_time,
              action_type: 'sell',
              amount: sell(c),
              balance_after: NaN,
              longcode: c.longcode,
            },
            {
              transaction_id: c.contract_id,
              transaction_time: c.date_start,
              action_type: 'buy',
              amount: -c.buy_price,
              balance_after: NaN,
              longcode: c.longcode,
            },
          ]),
    );
  }, [simulating, tab, days, contracts]);

  useEffect(() => {
    if (simulating) return;
    if (tab === 'predictions' || mode !== 'authed' || !api || status !== 'open') return;
    let cancelled = false;
    setLoading(true);
    setErr(null);
    const req: Record<string, any> =
      tab === 'trades'
        ? { profit_table: 1, description: 1, sort: 'DESC', limit: 200 }
        : { statement: 1, description: 1, limit: 200 };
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
  }, [api, mode, status, tab, days, accountId, simulating, refreshTick, closedCount]);

  const marketLabel = (sym?: string) => {
    if (!sym) return '—';
    return symbols.find((s) => s.underlying_symbol === sym)?.underlying_symbol_name || sym;
  };

  const filteredRows = useMemo(() => {
    if (tab !== 'trades') return rows;
    const q = symbolQuery.trim().toLowerCase();
    return rows.filter((r) => {
      const pl = Number(r.sell_price) - Number(r.buy_price);
      if (outcomeFilter === 'won' && pl < 0) return false;
      if (outcomeFilter === 'lost' && pl >= 0) return false;
      if (q) {
        const sym = String(r.underlying_symbol || parseSymbolFromShortcode(r.shortcode) || '').toLowerCase();
        const mkt = marketLabel(sym).toLowerCase();
        const ct = String(r.contract_type || '').toLowerCase();
        if (!sym.includes(q) && !mkt.includes(q) && !ct.includes(q)) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, tab, outcomeFilter, symbolQuery, symbols]);

  const total =
    tab === 'trades'
      ? filteredRows.reduce((a, r) => a + (Number(r.sell_price) - Number(r.buy_price) || 0), 0)
      : null;
  const wins =
    tab === 'trades'
      ? filteredRows.filter((r) => Number(r.sell_price) >= Number(r.buy_price)).length
      : 0;

  const ensureContract = (r: any): Contract | null => {
    const cid = Number(r.contract_id);
    if (!Number.isFinite(cid) || cid <= 0) return null;
    const existing = useApp.getState().contracts[cid];
    if (existing) return existing;
    const buy = Number(r.buy_price) || 0;
    const sell = Number(r.sell_price) || 0;
    const pl = +(sell - buy).toFixed(2);
    const sym = r.underlying_symbol || parseSymbolFromShortcode(r.shortcode) || '';
    const ct = String(r.contract_type || r.shortcode?.split('_')[0] || 'CONTRACT').toUpperCase();
    const c: Contract = {
      contract_id: cid,
      contract_type: ct,
      underlying: sym,
      display_name: marketLabel(sym),
      buy_price: buy,
      sell_price: sell,
      payout: Number(r.payout) || sell,
      profit: pl,
      status: pl >= 0 ? 'won' : 'lost',
      is_sold: 1,
      date_start: Number(r.purchase_time) || undefined,
      exit_tick_time: Number(r.sell_time) || undefined,
      sell_time: Number(r.sell_time) || undefined,
      shortcode: r.shortcode,
      longcode: r.longcode,
      transaction_ids: r.transaction_id ? { buy: Number(r.transaction_id) } : undefined,
    };
    mergeContracts([c], true);
    return c;
  };

  const download = () => {
    const flat =
      tab === 'trades'
        ? filteredRows.map((r) => ({
            contract_id: r.contract_id,
            market: r.underlying_symbol || parseSymbolFromShortcode(r.shortcode) || '',
            type: r.contract_type || r.shortcode?.split('_')[0],
            bought: fmtTime(r.purchase_time),
            sold: fmtTime(r.sell_time),
            buy_price: r.buy_price,
            sell_price: r.sell_price,
            profit: (Number(r.sell_price) - Number(r.buy_price)).toFixed(2),
            description: r.longcode,
          }))
        : rows.map((r) => ({
            time: fmtTime(r.transaction_time),
            action: r.action_type,
            reference: r.transaction_id,
            amount: r.amount,
            balance: r.balance_after,
            description: r.longcode,
          }));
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
        {tab !== 'predictions' && (
          <div className="tabs">
            {RANGES.map(([l, d]) => (
              <button key={l} className={`tab ${days === d ? 'on' : ''}`} onClick={() => setDays(d)}>{l}</button>
            ))}
          </div>
        )}
        {tab === 'trades' && (
          <>
            <div className="tabs">
              {(['all', 'won', 'lost'] as OutcomeFilter[]).map((f) => (
                <button key={f} className={`tab ${outcomeFilter === f ? 'on' : ''}`} onClick={() => setOutcomeFilter(f)}>
                  {f === 'all' ? 'All' : f === 'won' ? 'Won' : 'Lost'}
                </button>
              ))}
            </div>
            <input
              className="rep-filter"
              type="search"
              placeholder="Filter market / type…"
              value={symbolQuery}
              onChange={(e) => setSymbolQuery(e.target.value)}
            />
          </>
        )}
        <span style={{ flex: 1 }} />
        {total != null && filteredRows.length > 0 && (
          <span className="num">
            {filteredRows.length} trades · {Math.round((wins / filteredRows.length) * 100)}% won ·{' '}
            <b className={total >= 0 ? 'up-t' : 'down-t'}>
              {total >= 0 ? '+' : ''}{total.toFixed(2)} {currency}
            </b>
          </span>
        )}
        {tab !== 'predictions' && (
          <>
            <button
              className="btn ghost"
              onClick={() => setRefreshTick((n) => n + 1)}
              disabled={loading || mode !== 'authed'}
              title="Refresh from Deriv"
            >
              {loading ? '…' : '↻ Refresh'}
            </button>
            <button className="btn ghost" onClick={download} disabled={!filteredRows.length}>Export CSV</button>
          </>
        )}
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
        ) : !filteredRows.length ? (
          <div className="empty">Nothing in this period.</div>
        ) : tab === 'trades' ? (
          <table className="tbl">
            <thead>
              <tr>
                <th>Market</th>
                <th>Type</th>
                <th>Bought</th>
                <th>Sold</th>
                <th className="r">Buy</th>
                <th className="r">Sell</th>
                <th className="r">P/L</th>
                <th className="r">ROI</th>
                <th>Contract</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {filteredRows.map((r) => {
                const buy = Number(r.buy_price) || 0;
                const sell = Number(r.sell_price) || 0;
                const pl = sell - buy;
                const roi = buy > 0 ? (pl / buy) * 100 : 0;
                const sym = r.underlying_symbol || parseSymbolFromShortcode(r.shortcode) || '';
                const ct = String(r.contract_type || r.shortcode?.split('_')[0] || '');
                return (
                  <tr
                    key={r.transaction_id || r.contract_id}
                    className="rep-row"
                    onClick={() => {
                      const c = ensureContract(r);
                      if (c) setInspectedContractId(c.contract_id);
                    }}
                    title="Click to inspect full contract details"
                  >
                    <td><b>{marketLabel(sym)}</b></td>
                    <td>{TYPE_LABEL[ct] || ct}</td>
                    <td className="num">{fmtTime(r.purchase_time)}</td>
                    <td className="num">{fmtTime(r.sell_time)}</td>
                    <td className="r num">{buy.toFixed(2)}</td>
                    <td className="r num">{sell.toFixed(2)}</td>
                    <td className={`r num ${pl >= 0 ? 'up-t' : 'down-t'}`}>{pl >= 0 ? '+' : ''}{pl.toFixed(2)}</td>
                    <td className={`r num ${pl >= 0 ? 'up-t' : 'down-t'}`}>{roi >= 0 ? '+' : ''}{roi.toFixed(0)}%</td>
                    <td className="desc">{r.longcode}</td>
                    <td>
                      {sym && (
                        <button
                          className="pos-mini-btn"
                          title="Jump to market on chart"
                          onClick={(e) => {
                            e.stopPropagation();
                            const c = ensureContract(r);
                            if (c) focusContract(c, { forceTimeframe: true });
                          }}
                        >
                          Chart
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        ) : (
          <table className="tbl">
            <thead>
              <tr><th>Time</th><th>Action</th><th>Reference</th><th className="r">Amount</th><th className="r">Balance</th><th>Description</th></tr>
            </thead>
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
