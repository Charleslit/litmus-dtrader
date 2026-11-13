import { useState } from 'react';
import { useApp } from '../store';
import { useTradeType } from '../hooks';
import { switchAccount, logout, authenticate, currentAppId, isDemoAccount } from '../controller';
import { startOAuthLogin } from '../lib/session';
import { classifyToken } from '../lib/config';
import { pipDecimals } from '../lib/markets';
import { SymbolIcon } from './MarketPicker';
import { IconChevron } from './Icons';

function LoginDialog({ onClose }: { onClose: () => void }) {
  const [appId, setAppId] = useState(currentAppId() || '');
  const [token, setToken] = useState('');
  const [acct, setAcct] = useState('');
  const [wsUrl, setWsUrl] = useState('');
  const kind = classifyToken(token);
  const submit = () => {
    if (wsUrl.trim()) void authenticate({ token: null, appId: appId || null, accountId: acct || null, wsUrl: wsUrl.trim() });
    else if (token.trim()) void authenticate({ token: token.trim(), appId: appId || null, accountId: acct.trim() || null, wsUrl: null });
    onClose();
  };
  return (
    <div className="modal-bg" onClick={onClose}>
      <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <h2>Connect a Deriv account</h2>
        <p>Log in with Deriv (OAuth app ID), or paste a personal access token with its PAT app ID, or inject a session.</p>
        <div className="field">
          <label htmlFor="li-app">App ID (OAuth client)</label>
          <input id="li-app" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="e.g. 32XYZ… or 97996" autoComplete="off" />
        </div>
        <button type="button" className="btn accent" disabled={!appId.trim()} onClick={() => startOAuthLogin(appId.trim())}>Log in with Deriv</button>
        <div className="or">or inject</div>
        <div className="field">
          <label htmlFor="li-tok">Access token</label>
          <input id="li-tok" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="pat_… or ory_at_…" autoComplete="off" />
          {kind === 'legacy' && <div className="hint bad">a1- API tokens are no longer accepted by Deriv's trading API.</div>}
          {kind === 'pat' && !appId.trim() && <div className="hint bad">Personal access tokens also need your PAT app's App ID (above).</div>}
          {kind === 'pat' && appId.trim() && <div className="hint">Personal access token — sent with App ID {appId.trim()}.</div>}
        </div>
        <div className="field">
          <label htmlFor="li-acct">Account ID (optional)</label>
          <input id="li-acct" value={acct} onChange={(e) => setAcct(e.target.value)} placeholder="first account if empty" autoComplete="off" />
        </div>
        <div className="field">
          <label htmlFor="li-ws">…or one-time WebSocket URL</label>
          <input id="li-ws" type="password" value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} placeholder="wss://api.derivws.com/…?otp=" autoComplete="off" />
        </div>
        <div className="row">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" disabled={(!token.trim() && !wsUrl.trim()) || kind === 'legacy' || (kind === 'pat' && !appId.trim())}>Connect</button>
        </div>
      </form>
    </div>
  );
}

export function AccountArea() {
  const mode = useApp((s) => s.mode);
  const accounts = useApp((s) => s.accounts);
  const accountId = useApp((s) => s.accountId);
  const balance = useApp((s) => s.balance);
  const currency = useApp((s) => s.currency);
  const status = useApp((s) => s.status);
  const authError = useApp((s) => s.authError);
  const embedded = useApp((s) => s.embedded);
  const [open, setOpen] = useState(false);
  const [login, setLogin] = useState(false);
  const demo = isDemoAccount(accountId) || accounts.find((a) => a.account_id === accountId)?.account_type === 'demo';

  if (mode !== 'authed') {
    return (
      <div className="acct">
        <span className="status-pill" title={authError || undefined}>
          <span className={`dot ${status}`} />
          <span className="txt">{mode === 'authing' ? 'Connecting account…' : authError ? 'Not connected' : 'Live prices'}</span>
        </span>
        {mode !== 'authing' && <button className="btn" onClick={() => setLogin(true)}>{embedded ? 'Connect' : 'Log in'}</button>}
        {login && <LoginDialog onClose={() => setLogin(false)} />}
      </div>
    );
  }
  return (
    <div className="acct">
      <span className="status-pill" title={status}><span className={`dot ${status}`} /></span>
      <button className="acct-btn" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className={`t ${demo ? 'demo' : 'real'}`}>{demo ? 'Demo' : 'Real'} <span className="id num">· {accountId}</span> <IconChevron up={open} /></span>
        <span className="b num">{balance == null ? '—' : balance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {currency}</span>
      </button>
      {open && (
        <>
          <div className="scrim" onClick={() => setOpen(false)} />
          <div className="pop acct-pop">
            {accounts.map((a) => (
              <button key={a.account_id} className={`acct-row ${a.account_id === accountId ? 'on' : ''}`}
                onClick={() => { setOpen(false); void switchAccount(a.account_id); }}>
                <span className="num">{a.account_id}</span>
                <span className="row" style={{ flex: 'none', gap: 6 }}>
                  <span className={`tag ${a.account_type === 'demo' || isDemoAccount(a.account_id) ? 'demo' : 'real'}`}>{a.account_type === 'demo' || isDemoAccount(a.account_id) ? 'DEMO' : 'REAL'}</span>
                  <span>{a.currency}</span>
                </span>
              </button>
            ))}
            {!embedded && <button className="acct-row" onClick={() => { setOpen(false); void logout(); }}>Log out</button>}
          </div>
        </>
      )}
    </div>
  );
}

export default function TopBar() {
  const symbol = useApp((s) => s.symbol);
  const symbols = useApp((s) => s.symbols);
  const ticks = useApp((s) => s.ticks);
  const pip = useApp((s) => s.pip);
  const authError = useApp((s) => s.authError);
  const tt = useTradeType();
  const s = symbols.find((x) => x.underlying_symbol === symbol);
  const last = ticks[ticks.length - 1]?.quote;
  const prev = ticks[ticks.length - 2]?.quote;
  const first = ticks.find((t) => t.time >= (ticks[ticks.length - 1]?.time ?? 0) - 300)?.quote;
  const chg = last != null && first ? ((last - first) / first) * 100 : null;
  const dec = pipDecimals(pip);
  return (
    <header className="topbar">
      <button className="market-chip" onClick={() => useApp.setState({ pickerOpen: true })} aria-haspopup="dialog">
        <SymbolIcon s={s} sym={symbol} />
        <span className="names">
          <span className="name">{s?.underlying_symbol_name || symbol}</span>
          <span className="sub">{tt.label} <IconChevron /></span>
        </span>
      </button>
      {last != null && (
        <div className="spot">
          <span className={`q num ${prev != null ? (last >= prev ? 'up-t' : 'down-t') : ''}`}>{last.toFixed(dec)}</span>
          {chg != null && <span className={`chg num ${chg >= 0 ? 'up-t' : 'down-t'}`}>{chg >= 0 ? '+' : ''}{chg.toFixed(2)}% · 5m</span>}
        </div>
      )}
      <div className="grow" />
      {authError && <div className="banner" style={{ maxWidth: 420 }} title={authError}>{authError}</div>}
      <AccountArea />
    </header>
  );
}
