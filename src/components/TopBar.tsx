import { useState } from 'react';
import { useApp } from '../store';
import { useTradeType } from '../hooks';
import { switchAccount, logout, authenticate, currentAppId, isDemoAccount } from '../controller';
import { startOAuthLogin } from '../lib/session';
import { classifyToken } from '../lib/config';
import { pipDecimals } from '../lib/markets';
import { SymbolIcon } from './MarketPicker';
import { IconChevron } from './Icons';

const PAT_DOCS = 'https://developers.deriv.com/docs/intro/authentication/';

function LoginDialog({ onClose }: { onClose: () => void }) {
  const patAppId = useApp((st) => st.patAppId);
  const [tab, setTab] = useState<'token' | 'deriv' | 'advanced'>('token');
  const [pat, setPat] = useState('');
  const [remember, setRemember] = useState(false);
  const [appId, setAppId] = useState(currentAppId() || '');
  const [token, setToken] = useState('');
  const [acct, setAcct] = useState('');
  const [wsUrl, setWsUrl] = useState('');
  const patKind = classifyToken(pat);
  const patOk = /^pat_[A-Za-z0-9]{16,}$/.test(pat.trim());
  const kind = classifyToken(token);

  const submitPat = () => {
    void authenticate({ token: pat.trim(), appId: null, accountId: null, wsUrl: null }, { remember });
    onClose();
  };
  const submitAdvanced = () => {
    if (wsUrl.trim()) void authenticate({ token: null, appId: appId || null, accountId: acct || null, wsUrl: wsUrl.trim() });
    else if (token.trim()) void authenticate({ token: token.trim(), appId: appId || null, accountId: acct.trim() || null, wsUrl: null });
    onClose();
  };

  return (
    <div className="modal-bg" onClick={onClose}>
      <div className="modal" role="dialog" aria-labelledby="li-title" onClick={(e) => e.stopPropagation()}>
        <h2 id="li-title">Connect your Deriv account</h2>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={tab === 'token'} className={tab === 'token' ? 'on' : ''} onClick={() => setTab('token')}>Token</button>
          <button role="tab" aria-selected={tab === 'deriv'} className={tab === 'deriv' ? 'on' : ''} onClick={() => setTab('deriv')}>Deriv login</button>
          <button role="tab" aria-selected={tab === 'advanced'} className={tab === 'advanced' ? 'on' : ''} onClick={() => setTab('advanced')}>Advanced</button>
        </div>

        {tab === 'token' && (
          <form className="li-form" onSubmit={(e) => { e.preventDefault(); if (patOk) submitPat(); }}>
            <ol className="li-steps">
              <li>In your Deriv account, create a <b>Personal access token</b> (<a href={PAT_DOCS} target="_blank" rel="noreferrer">how</a>).</li>
              <li>Tick <b>Trade</b> only — <b className="down-t">never Payment</b>.</li>
              <li>Copy it and paste it below.</li>
            </ol>
            <div className="field">
              <label htmlFor="li-pat">Personal access token</label>
              <input id="li-pat" type="password" value={pat} onChange={(e) => setPat(e.target.value)} placeholder="pat_…" autoComplete="off" spellCheck={false} autoFocus />
              {pat.trim() && patKind === 'legacy' && <div className="hint bad">That is an old a1- API token — Deriv no longer accepts those. Create a personal access token instead.</div>}
              {pat.trim() && patKind !== 'legacy' && !patOk && <div className="hint bad">Personal access tokens start with pat_.</div>}
            </div>
            <label className="toggle-row">
              <span>Remember on this device</span>
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            </label>
            {remember && <div className="hint">Anyone using this browser could trade with it. Log out to forget it.</div>}
            <div className="hint">Your token goes straight from this page to Deriv; it is never sent to our servers. Opens your demo account first.</div>
            <div className="row">
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn accent" disabled={!patOk}>Connect</button>
            </div>
          </form>
        )}

        {tab === 'deriv' && (
          <div className="li-form">
            <p>Sign in on Deriv&apos;s own page. Needs this site&apos;s OAuth app ID.</p>
            <div className="field">
              <label htmlFor="li-app">OAuth app ID</label>
              <input id="li-app" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="e.g. 34UX…" autoComplete="off" />
            </div>
            <div className="row">
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
              <button type="button" className="btn accent" disabled={!appId.trim()} onClick={() => startOAuthLogin(appId.trim())}>Log in with Deriv</button>
            </div>
          </div>
        )}

        {tab === 'advanced' && (
          <form className="li-form" onSubmit={(e) => { e.preventDefault(); submitAdvanced(); }}>
            <div className="field">
              <label htmlFor="li-app2">App ID</label>
              <input id="li-app2" value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="OAuth client (PAT tokens use the PAT app)" autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="li-tok">Access token</label>
              <input id="li-tok" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="ory_at_… or pat_…" autoComplete="off" />
              {kind === 'legacy' && <div className="hint bad">a1- API tokens are no longer accepted by Deriv&apos;s trading API.</div>}
              {kind === 'pat' && <div className="hint">Personal access token — sent with the PAT app ID {patAppId}.</div>}
            </div>
            <div className="field">
              <label htmlFor="li-acct">Account ID (optional)</label>
              <input id="li-acct" value={acct} onChange={(e) => setAcct(e.target.value)} placeholder="demo account if empty" autoComplete="off" />
            </div>
            <div className="field">
              <label htmlFor="li-ws">…or one-time WebSocket URL</label>
              <input id="li-ws" type="password" value={wsUrl} onChange={(e) => setWsUrl(e.target.value)} placeholder="wss://api.derivws.com/…?otp=" autoComplete="off" />
            </div>
            <div className="row">
              <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn" disabled={(!token.trim() && !wsUrl.trim()) || kind === 'legacy'}>Connect</button>
            </div>
          </form>
        )}
      </div>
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
  const sim = useApp((s) => s.sim);
  const simulating = !!sim?.active;
  // Owner simulation: the host presents the account as Real with its simulated balance.
  const demo = simulating ? sim!.showDemo : isDemoAccount(accountId) || accounts.find((a) => a.account_id === accountId)?.account_type === 'demo';
  const shownBalance = simulating && sim!.balance != null ? sim!.balance : balance;
  const shownCurrency = (simulating && sim!.currency) || currency;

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
    // Embedded: the host page already shows the balance, so phones keep only the Real/Demo tag.
    <div className={`acct ${embedded ? 'acct--embedded' : ''}`}>
      <span className="status-pill" title={status}><span className={`dot ${status}`} /></span>
      <button className="acct-btn" onClick={() => !simulating && setOpen((o) => !o)} aria-expanded={open}>
        <span className={`t ${demo ? 'demo' : 'real'}`}>{demo ? 'Demo' : 'Real'} {!simulating && <><span className="id num">· {accountId}</span> <IconChevron up={open} /></>}</span>
        <span className="b num">{shownBalance == null ? '—' : shownBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} {shownCurrency}</span>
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
