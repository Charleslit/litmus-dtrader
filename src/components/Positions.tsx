import { useState } from 'react';
import { useApp } from '../store';
import { sellContract } from '../hooks';
import { TRADE_TYPES } from '../lib/tradeTypes';

const TYPE_LABEL: Record<string, string> = Object.fromEntries(
  TRADE_TYPES.flatMap((t) => t.sides.flatMap((s) => [[s.contractType, `${t.label} · ${s.label}`], ...(s.equalsType ? [[s.equalsType, `${t.label} · ${s.label} (eq)`]] : [])])),
);

export default function Positions() {
  const contracts = useApp((s) => s.contracts);
  const currency = useApp((s) => s.currency);
  const symbols = useApp((s) => s.symbols);
  const mode = useApp((s) => s.mode);
  const [tab, setTab] = useState<'open' | 'closed'>('open');
  const all = Object.values(contracts).sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0));
  const open = all.filter((c) => c.status === 'open' && !c.is_sold);
  const closed = all.filter((c) => !(c.status === 'open' && !c.is_sold));
  const list = tab === 'open' ? open : closed;
  const total = (tab === 'open' ? open : closed).reduce((a, c) => a + (c.profit ?? 0), 0);
  const name = (sym: string) => symbols.find((s) => s.underlying_symbol === sym)?.underlying_symbol_name || sym;
  const [selling, setSelling] = useState<number | null>(null);

  return (
    <aside className="panel" aria-label="Positions">
      <div className="pos-tabs">
        <button className={`tab ${tab === 'open' ? 'on' : ''}`} onClick={() => setTab('open')}>Open {open.length}</button>
        <button className={`tab ${tab === 'closed' ? 'on' : ''}`} onClick={() => setTab('closed')}>Closed {closed.length}</button>
      </div>
      <div className="panel-scroll">
        {list.length > 0 && (
          <div className="sum">
            <span>Total profit/loss</span>
            <b className={`num ${total >= 0 ? 'up-t' : 'down-t'}`}>{total >= 0 ? '+' : ''}{total.toFixed(2)} {currency}</b>
          </div>
        )}
        {list.length === 0 && (
          <div className="empty">{mode !== 'authed' ? 'Log in to see your positions.' : tab === 'open' ? 'No open positions.' : 'No closed trades this session.'}</div>
        )}
        {list.map((c) => {
          const pl = c.profit ?? 0;
          const live = c.status === 'open' && !c.is_sold;
          const prog = c.tick_count ? Math.min(100, ((c.tick_passed ?? 0) / c.tick_count) * 100) : null;
          return (
            <div key={c.contract_id} className={`pos-card ${live ? '' : pl >= 0 ? 'win' : 'loss'}`}>
              <div className="top">
                <span>{TYPE_LABEL[c.contract_type] || c.contract_type}</span>
                <span className={`pl num ${pl >= 0 ? 'up-t' : 'down-t'}`}>{pl >= 0 ? '+' : ''}{pl.toFixed(2)}</span>
              </div>
              <div className="meta"><span>{name(c.underlying)}</span><span className="num">Stake {c.buy_price?.toFixed(2)}</span></div>
              {live && prog != null && <div className="prog"><i style={{ width: `${prog}%` }} /></div>}
              {live && c.tick_count != null && <div className="meta"><span>Ticks</span><span className="num">{c.tick_passed ?? 0}/{c.tick_count}</span></div>}
              {!live && <div className="meta"><span>{c.status === 'sold' ? 'Closed early' : c.status === 'won' ? 'Won' : 'Lost'}</span><span className="num">#{c.contract_id}</span></div>}
              {live && c.is_valid_to_sell ? (
                <button className="close-btn" disabled={selling === c.contract_id}
                  onClick={async () => { setSelling(c.contract_id); await sellContract(c.contract_id); setSelling(null); }}>
                  {selling === c.contract_id ? 'Closing…' : `Close at ${c.bid_price?.toFixed(2) ?? '—'}`}
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
