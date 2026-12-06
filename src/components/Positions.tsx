import { useEffect, useState } from 'react';
import { useApp, type Contract } from '../store';
import { sellContract, useIsMobile } from '../hooks';
import { refreshClosedContracts, requestCancelPendingOrder } from '../controller';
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

function fmtElapsed(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m < 60) return `${m}m ${String(r).padStart(2, '0')}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function fmtShortTime(epoch?: number): string {
  if (!epoch) return '';
  return new Date(epoch * 1000).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function Positions() {
  const contracts = useApp((s) => s.contracts);
  const currency = useApp((s) => s.currency);
  const symbols = useApp((s) => s.symbols);
  const currentSymbol = useApp((s) => s.symbol);
  const selectedContractId = useApp((s) => s.selectedContractId);
  const v2Context = useApp((s) => s.v2Context);
  const pendingOrders = useApp((s) => s.pendingOrders);
  const positionRules = useApp((s) => s.positionRules);
  const hostOrdersSupported = useApp((s) => s.hostOrdersSupported);
  const mode = useApp((s) => s.mode);
  const focusContract = useApp((s) => s.focusContract);
  const setInspectedContractId = useApp((s) => s.setInspectedContractId);
  const phone = useIsMobile();

  const [tab, setTab] = useState<'open' | 'pending' | 'closed'>('open');
  const [selling, setSelling] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));

  const all = Object.values(contracts);
  const open = all
    .filter((c) => c.status === 'open' && !c.is_sold)
    .sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0));
  const activePending = pendingOrders.filter((o) => o.status === 'active');
  const recentPending = pendingOrders.filter((o) => o.status !== 'active');
  const closed = all
    .filter((c) => !(c.status === 'open' && !c.is_sold))
    .sort(
      (a, b) =>
        (b.exit_tick_time ?? b.sell_time ?? b.date_start ?? 0) -
        (a.exit_tick_time ?? a.sell_time ?? a.date_start ?? 0),
    );

  // 1-second clock while any open contract exists (drives countdown & hold timers)
  useEffect(() => {
    if (open.length === 0 && activePending.length === 0) return;
    const id = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [open.length, activePending.length]);

  const list = tab === 'open' ? open : closed;
  const total = list.reduce((a, c) => a + (c.profit ?? 0), 0);
  const closedWins = closed.filter((c) => (c.profit ?? 0) >= 0).length;
  const closedLosses = closed.length - closedWins;
  const name = (sym: string) =>
    symbols.find((s) => s.underlying_symbol === sym)?.underlying_symbol_name || sym;

  const handleCardActivate = (c: Contract, live: boolean) => {
    if (live) {
      focusContract(c, { forceTimeframe: true });
      if (phone) useApp.setState({ panel: 'trade' });
    } else {
      focusContract(c, { inspect: true, forceTimeframe: true });
    }
  };

  const handleRefreshClosed = async () => {
    setRefreshing(true);
    await refreshClosedContracts(50, 0).catch(() => 0);
    setRefreshing(false);
  };

  const handleLoadOlder = async () => {
    setLoadingMore(true);
    await refreshClosedContracts(50, closed.length).catch(() => 0);
    setLoadingMore(false);
  };

  return (
    <aside className="panel" aria-label="Positions">
      <div className="pos-tabs">
        <button className={`tab ${tab === 'open' ? 'on' : ''}`} onClick={() => setTab('open')}>
          Open {open.length}
        </button>
        {(hostOrdersSupported || pendingOrders.length > 0) && (
          <button className={`tab ${tab === 'pending' ? 'on' : ''}`} onClick={() => setTab('pending')}>
            Pending {activePending.length}
          </button>
        )}
        <button className={`tab ${tab === 'closed' ? 'on' : ''}`} onClick={() => setTab('closed')}>
          Closed {closed.length}
        </button>
      </div>
      <div className="panel-scroll">
        {tab === 'pending' && (
          <>
            {activePending.length === 0 && recentPending.length === 0 && (
              <div className="empty">No pending entry orders. Switch Multipliers to <b>Pending Entry</b> to set Buy/Sell Limit &amp; Stop levels.</div>
            )}
            {activePending.map((po) => {
              const expSec = po.expires_at ? Math.max(0, Math.floor((new Date(po.expires_at).getTime() - nowSec * 1000) / 1000)) : null;
              return (
                <div
                  key={po.id}
                  role="button"
                  tabIndex={0}
                  className="pos-card"
                  onClick={() => {
                    useApp.setState({ symbol: po.symbol, proposals: {} });
                    if (phone) useApp.setState({ panel: 'trade' });
                  }}
                >
                  <div className="top">
                    <span className="pos-title-wrap">
                      <span className="pos-chip pos-chip--v2">{po.order_type.replace('_', ' ')}</span>
                      <span className="pos-chip pos-chip--mult">x{po.multiplier}</span>
                    </span>
                    <span className="num" style={{ fontWeight: 600 }}>@ {po.target_price}</span>
                  </div>
                  <div className="meta">
                    <span>{name(po.symbol)}</span>
                    <span className="num">{po.stake.toFixed(2)} {currency}</span>
                  </div>
                  <div className="meta num">
                    <span className="down-t">{po.stop_loss != null ? `SL -${Number(po.stop_loss).toFixed(2)}` : 'No SL'}</span>
                    <span className="hint">{expSec != null ? `${fmtElapsed(expSec)} left` : 'GTC'}</span>
                    <span className="up-t">{po.take_profit != null ? `TP +${Number(po.take_profit).toFixed(2)}` : 'No TP'}</span>
                  </div>
                  <div className="pos-actions">
                    <button
                      type="button"
                      className="close-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        requestCancelPendingOrder(po.id);
                      }}
                    >
                      Cancel Order
                    </button>
                  </div>
                </div>
              );
            })}
            {recentPending.length > 0 && (
              <>
                <div className="hint" style={{ marginTop: 6 }}>Recent triggered / closed orders</div>
                {recentPending.slice(0, 8).map((po) => (
                  <div key={po.id} className="pos-card">
                    <div className="top">
                      <span className="pos-title-wrap">
                        <span>{po.order_type.replace('_', ' ')}</span>
                        <span className="pos-chip">{po.status.toUpperCase()}</span>
                      </span>
                      <span className="num">@ {po.target_price}</span>
                    </div>
                    <div className="meta">
                      <span>{name(po.symbol)}</span>
                      <span className="num">{po.contract_id ? `#${po.contract_id}` : po.error_message || po.status}</span>
                    </div>
                  </div>
                ))}
              </>
            )}
          </>
        )}

        {tab === 'open' && list.length > 0 && (
          <div className="sum">
            <span>Open P/L</span>
            <b className={`num ${total >= 0 ? 'up-t' : 'down-t'}`}>
              {total >= 0 ? '+' : ''}{total.toFixed(2)} {currency}
            </b>
          </div>
        )}
        {tab === 'closed' && (
          <div className="pos-closed-bar">
            <div className="pos-closed-stats num">
              {closed.length > 0 ? (
                <>
                  <span className="up-t">{closedWins}W</span>
                  <span>/</span>
                  <span className="down-t">{closedLosses}L</span>
                  <span>·</span>
                  <b className={total >= 0 ? 'up-t' : 'down-t'}>
                    {total >= 0 ? '+' : ''}{total.toFixed(2)} {currency}
                  </b>
                </>
              ) : (
                <span>Settled history</span>
              )}
            </div>
            <button
              className="pos-mini-btn"
              onClick={handleRefreshClosed}
              disabled={refreshing || mode !== 'authed'}
              title="Refresh closed trades from Deriv"
            >
              {refreshing ? '…' : '↻'}
            </button>
          </div>
        )}

        {tab !== 'pending' && list.length === 0 && (
          <div className="empty">
            {mode !== 'authed'
              ? 'Log in to see your positions.'
              : tab === 'open'
                ? 'No open positions.'
                : 'No closed trades found.'}
          </div>
        )}

        {tab !== 'pending' && list.map((c) => {
          const pl = c.profit ?? 0;
          const stake = c.buy_price ?? 0;
          const roi = stake > 0 ? (pl / stake) * 100 : 0;
          const live = c.status === 'open' && !c.is_sold;
          const isFocused = c.contract_id === selectedContractId;
          const isOnChart = c.underlying === currentSymbol;
          const tickProg = c.tick_count ? Math.min(100, ((c.tick_passed ?? 0) / c.tick_count) * 100) : null;
          const limits = live ? computeLimitProgress(c) : null;
          const v2Meta = v2Context?.tradesByContractId?.[String(c.contract_id)];
          const rule = live ? positionRules[String(c.contract_id)] : undefined;

          const entryStr = c.entry_spot_display_value ?? (c.entry_spot != null ? String(c.entry_spot) : null);
          const curStr = live
            ? c.current_spot_display_value ?? (c.current_spot != null ? String(c.current_spot) : null)
            : c.exit_tick_display_value ?? (c.exit_tick != null ? String(c.exit_tick) : null);

          let timeProg: number | null = null;
          let timeLabel: string | null = null;
          const hasRealExpiry = Boolean(
            c.date_expiry &&
              c.date_start &&
              !/^MULT/i.test(c.contract_type) &&
              c.date_expiry > c.date_start &&
              c.date_expiry - nowSec < 365 * 86400,
          );
          if (live && hasRealExpiry && c.date_expiry && c.date_start) {
            const totalDur = c.date_expiry - c.date_start;
            const rem = Math.max(0, c.date_expiry - nowSec);
            timeProg = Math.min(100, Math.max(0, ((totalDur - rem) / totalDur) * 100));
            timeLabel = `${fmtElapsed(rem)} left`;
          } else if (live && c.date_start) {
            timeLabel = `Open ${fmtElapsed(nowSec - c.date_start)}`;
          }

          return (
            <div
              key={c.contract_id}
              role="button"
              tabIndex={0}
              className={`pos-card ${live ? '' : pl >= 0 ? 'win' : 'loss'}${isFocused ? ' is-focused' : ''}${isOnChart ? ' is-on-chart' : ''}`}
              onClick={() => handleCardActivate(c, live)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  handleCardActivate(c, live);
                }
              }}
              title={live ? 'Click to focus on chart' : 'Click to inspect & view on chart'}
            >
              <div className="top">
                <span className="pos-title-wrap">
                  <span>{TYPE_LABEL[c.contract_type] || c.contract_type}</span>
                  {c.multiplier && <span className="pos-chip pos-chip--mult">x{c.multiplier}</span>}
                  {c.growth_rate != null && (
                    <span className="pos-chip pos-chip--mult">{Math.round(c.growth_rate * 100)}%</span>
                  )}
                  {rule && (rule.break_even_enabled || rule.trailing_stop_enabled) && (
                    <span className="pos-chip pos-chip--v2" title="Server Auto-Protect Active">
                      {rule.break_even_enabled ? (rule.break_even_armed ? 'BE✓' : 'BE') : ''}
                      {rule.break_even_enabled && rule.trailing_stop_enabled ? '+' : ''}
                      {rule.trailing_stop_enabled ? 'TR' : ''}
                    </span>
                  )}
                </span>
                <span className={`pl num ${pl >= 0 ? 'up-t' : 'down-t'}`}>
                  {pl >= 0 ? '+' : ''}{pl.toFixed(2)}
                  {stake > 0 && <small className="pos-roi"> ({roi >= 0 ? '+' : ''}{roi.toFixed(0)}%)</small>}
                </span>
              </div>

              <div className="meta">
                <span className="pos-sym">
                  {isOnChart && <i className="pos-chart-dot" title="Shown on chart" />}
                  {name(c.underlying)}
                </span>
                <span className="num">Stake {stake.toFixed(2)}</span>
              </div>

              {v2Meta && (
                <div className="pos-v2-row">
                  <span className="pos-chip pos-chip--v2">v2</span>
                  {v2Meta.rideStep != null && <span className="pos-chip">Step {v2Meta.rideStep}</span>}
                  {v2Meta.regime && <span className="pos-chip">{v2Meta.regime}</span>}
                </div>
              )}

              {entryStr && (
                <div className="pos-spots num">
                  <span>Entry {entryStr}</span>
                  {curStr && <span>→ {curStr}</span>}
                  {c.barrier && !/DIGIT/.test(c.contract_type) && (
                    <span className="pos-barrier">Barrier {c.barrier}</span>
                  )}
                  {c.high_barrier && c.low_barrier && (
                    <span className="pos-barrier">Range {c.low_barrier}–{c.high_barrier}</span>
                  )}
                </div>
              )}

              {live && limits && (limits.tpAmount != null || limits.slAmount != null) && (
                <div className="pos-limits">
                  {limits.progressPct != null && (
                    <div className="pos-tp-bar" title="Position between Stop Loss and Take Profit">
                      <div className="pos-tp-fill" style={{ width: `${limits.progressPct}%` }} />
                    </div>
                  )}
                  <div className="meta num">
                    <span className="down-t">
                      {limits.slAmount != null ? `SL -${limits.slAmount.toFixed(2)}` : 'No SL'}
                    </span>
                    {c.commission != null && (
                      <span className="pos-comm">Comm -{Math.abs(c.commission).toFixed(2)}</span>
                    )}
                    <span className="up-t">
                      {limits.tpAmount != null ? `TP +${limits.tpAmount.toFixed(2)}` : 'No TP'}
                    </span>
                  </div>
                </div>
              )}

              {live && tickProg != null && (
                <>
                  <div className="prog"><i style={{ width: `${tickProg}%` }} /></div>
                  <div className="meta">
                    <span>Ticks</span>
                    <span className="num">{c.tick_passed ?? 0}/{c.tick_count}</span>
                  </div>
                </>
              )}

              {live && tickProg == null && timeLabel && (
                <>
                  {timeProg != null && <div className="prog"><i style={{ width: `${timeProg}%` }} /></div>}
                  <div className="meta">
                    <span>{hasRealExpiry ? 'Expiry' : 'Duration'}</span>
                    <span className="num">{timeLabel}</span>
                  </div>
                </>
              )}

              {!live && (
                <div className="meta">
                  <span className={pl >= 0 ? 'up-t' : 'down-t'}>
                    {c.status === 'sold' ? 'Closed early' : pl >= 0 ? 'Won' : 'Lost'}
                  </span>
                  <span className="num">
                    {fmtShortTime(c.exit_tick_time ?? c.sell_time ?? c.date_start)} · #{c.contract_id}
                  </span>
                </div>
              )}

              {live && (
                <div className="pos-actions">
                  <button
                    className="pos-inspect-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setInspectedContractId(c.contract_id);
                    }}
                  >
                    Details
                  </button>
                  {c.is_valid_to_sell ? (
                    <button
                      className="close-btn"
                      disabled={selling === c.contract_id}
                      onClick={async (e) => {
                        e.stopPropagation();
                        setSelling(c.contract_id);
                        await sellContract(c.contract_id);
                        setSelling(null);
                      }}
                    >
                      {selling === c.contract_id ? 'Closing…' : `Close at ${c.bid_price?.toFixed(2) ?? '—'}`}
                    </button>
                  ) : c.validation_error ? (
                    <span className="pos-val-err" title={c.validation_error}>Resale locked</span>
                  ) : null}
                </div>
              )}
            </div>
          );
        })}

        {tab === 'closed' && closed.length >= 50 && mode === 'authed' && (
          <button
            className="pos-load-more"
            disabled={loadingMore}
            onClick={handleLoadOlder}
          >
            {loadingMore ? 'Loading…' : 'Load older trades'}
          </button>
        )}
      </div>
    </aside>
  );
}
