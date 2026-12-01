import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store';
import { TRADE_TYPES } from '../lib/tradeTypes';
import { MARKET_TABS, submarketLabel, symbolBadge, isOneSecond, type ActiveSymbol } from '../lib/markets';
import { useOfferedTypes } from '../hooks';
import { IconSearch } from './Icons';

const PHONE = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 760px)').matches;

const FAV_KEY = 'ldt_favs';
function loadFavs(): string[] {
  try {
    return JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
  } catch {
    return [];
  }
}

export function SymbolIcon({ s, sym }: { s?: ActiveSymbol; sym: string }) {
  const badge = s ? symbolBadge(s) : sym.slice(0, 3);
  return <span className={`sym-icon ${isOneSecond(sym) ? 'onesec' : ''}`}>{badge}</span>;
}

function Spark({ data }: { data?: number[] }) {
  if (!data || data.length < 2) return <svg className="spark" width="96" height="26" />;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 96},${24 - ((v - min) / span) * 22}`).join(' ');
  const up = data[data.length - 1] >= data[0];
  return (
    <svg className="spark" width="96" height="26" viewBox="0 0 96 26" aria-hidden>
      <polyline points={pts} fill="none" stroke={up ? 'var(--up)' : 'var(--down)'} strokeWidth="1.5" />
    </svg>
  );
}

export default function MarketPicker() {
  const symbols = useApp((s) => s.symbols);
  const current = useApp((s) => s.symbol);
  const tradeTypeId = useApp((s) => s.tradeTypeId);
  const api = useApp((s) => s.api);
  const offered = useOfferedTypes();
  const [q, setQ] = useState('');
  const curMarket = symbols.find((s) => s.underlying_symbol === current)?.market;
  const [tab, setTab] = useState(() => (curMarket && MARKET_TABS.find((t) => t.markets.includes(curMarket))?.id) || 'derived');
  const [favs, setFavs] = useState<string[]>(loadFavs);
  const [sparks, setSparks] = useState<Record<string, number[]>>({});

  const close = () => useApp.setState({ pickerOpen: false });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const list = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (needle) {
      return symbols.filter((s) => s.underlying_symbol_name.toLowerCase().includes(needle) || s.underlying_symbol.toLowerCase().includes(needle));
    }
    if (tab === 'favs') return symbols.filter((s) => favs.includes(s.underlying_symbol));
    const markets = MARKET_TABS.find((t) => t.id === tab)?.markets || [];
    return symbols.filter((s) => markets.includes(s.market));
  }, [symbols, q, tab, favs]);

  const groups = useMemo(() => {
    const g = new Map<string, ActiveSymbol[]>();
    for (const s of list) {
      const k = s.submarket;
      if (!g.has(k)) g.set(k, []);
      g.get(k)!.push(s);
    }
    return [...g.entries()];
  }, [list]);

  // 5-minute sparklines for what is on screen (open markets only, capped).
  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const now = Math.floor(Date.now() / 1000);
    const need = list.filter((s) => s.exchange_is_open && !sparks[s.underlying_symbol]).slice(0, 40);
    need.forEach((s) => {
      api
        .send({ ticks_history: s.underlying_symbol, start: now - 300, end: 'latest', style: 'ticks', count: 300 })
        .then((m: any) => {
          if (cancelled) return;
          const p: number[] = m.history?.prices || [];
          const step = Math.max(1, Math.floor(p.length / 40));
          setSparks((o) => ({ ...o, [s.underlying_symbol]: p.filter((_, i) => i % step === 0 || i === p.length - 1) }));
        })
        .catch(() => undefined);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, list]);

  const toggleFav = (sym: string) => {
    const next = favs.includes(sym) ? favs.filter((f) => f !== sym) : [...favs, sym];
    setFavs(next);
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  const pick = (sym: string) => {
    useApp.setState({ symbol: sym, pickerOpen: false, proposals: {}, userPickedSymbol: true });
  };

  const groupsByType = ['Directional', 'Growth based', 'Digit based'] as const;

  return (
    <>
      <div className="scrim" onClick={close} />
      <div className="pop picker" role="dialog" aria-label="Choose trade type and market">
        <div className="types">
          <h3>Trade types</h3>
          {groupsByType.map((g) => (
            <div key={g} style={{ display: 'contents' }}>
              <h4>{g}</h4>
              {TRADE_TYPES.filter((t) => t.group === g).map((t) => {
                const ok = offered.size === 0 || offered.has(t.id);
                return (
                  <button
                    key={t.id}
                    className={`type-btn ${t.id === tradeTypeId ? 'on' : ''}`}
                    disabled={!ok}
                    title={ok ? t.blurb : 'Not offered on this market'}
                    onClick={() => useApp.setState({ tradeTypeId: t.id, proposals: {} })}
                  >
                    <span>{t.label}</span>
                    {t.hot && <span aria-label="popular">🔥</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="mk">
          <div className="mk-head">
            <label className="search">
              <IconSearch />
              {/* No autofocus on phones: it pops the keyboard over half the list. */}
              <input autoFocus={!PHONE()} placeholder="Search markets" value={q} onChange={(e) => setQ(e.target.value)} />
            </label>
            <button className="picker-close" aria-label="Close" onClick={close}>×</button>
            {!q && (
              <div className="tabs">
                <button className={`tab ${tab === 'favs' ? 'on' : ''}`} onClick={() => setTab('favs')}>★ {favs.length}</button>
                {MARKET_TABS.filter((t) => symbols.some((s) => t.markets.includes(s.market))).map((t) => (
                  <button key={t.id} className={`tab ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>{t.label}</button>
                ))}
              </div>
            )}
          </div>
          <div className="mk-list">
            {groups.length === 0 && <div className="empty">{tab === 'favs' && !q ? 'Star a market to keep it here.' : 'No markets found.'}</div>}
            {groups.map(([sub, rows]) => (
              <div key={sub}>
                <div className="mk-group"><span>{submarketLabel(sub)}</span>{groups.indexOf(groups.find(([k]) => k === sub)!) === 0 && <span>5 min</span>}</div>
                {rows.map((s) => {
                  const sp = sparks[s.underlying_symbol];
                  const pct = sp && sp.length > 1 ? ((sp[sp.length - 1] - sp[0]) / sp[0]) * 100 : null;
                  const closed = !s.exchange_is_open || s.is_trading_suspended;
                  return (
                    <div key={s.underlying_symbol} className={`mk-row ${s.underlying_symbol === current ? 'on' : ''}`} role="button" tabIndex={0}
                      onClick={() => pick(s.underlying_symbol)} onKeyDown={(e) => e.key === 'Enter' && pick(s.underlying_symbol)}>
                      <SymbolIcon s={s} sym={s.underlying_symbol} />
                      <span className="nm">
                        {s.underlying_symbol_name}
                        {closed ? <span className="closed-tag">Closed</span> : null}
                      </span>
                      <Spark data={sp} />
                      <span className={`pct num ${pct == null ? '' : pct >= 0 ? 'up-t' : 'down-t'}`}>
                        {pct == null ? '' : `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%`}
                      </span>
                      <button
                        className={`star ${favs.includes(s.underlying_symbol) ? 'on' : ''}`}
                        aria-label="Favourite"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFav(s.underlying_symbol);
                        }}
                      >
                        {favs.includes(s.underlying_symbol) ? '★' : '☆'}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
    </>
  );
}
