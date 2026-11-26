/**
 * Session controller: one place where injected credentials become a socket.
 */
import { DerivWs, PUBLIC_WS_URL } from './lib/derivWs';
import { listenForSim } from './sim';
import { listAccounts, mintOtpUrl, completeOAuthIfReturning, type OptionsAccount } from './lib/session';
import { parseBridgeMessage, stripSecrets, classifyToken, type LaunchConfig, isDemoAccount } from './lib/config';
import { resolveTradeTypeId } from './lib/tradeTypes';
import { useApp, toast, upsertContract, type Contract } from './store';

interface Creds {
  token: string | null;
  appId: string | null;
  accountId: string | null;
  wsUrl: string | null;
}

let creds: Creds = { token: null, appId: null, accountId: null, wsUrl: null };
const usedOtpUrls = new Set<string>();
let authSeq = 0;
let cleanupStreams: (() => void)[] = [];

const SS_KEY = 'ldt_auth';
/** "Remember on this device": same record in localStorage (opt-in, cleared by logout). */
const LS_KEY = 'ldt_auth_keep';
let rememberNext = false;
function persist(c: Creds) {
  try {
    if (!c.token) return;
    const rec = JSON.stringify({ token: c.token, appId: c.appId, accountId: c.accountId });
    sessionStorage.setItem(SS_KEY, rec);
    if (rememberNext) localStorage.setItem(LS_KEY, rec);
  } catch {
    /* ignore */
  }
}
function restore(): Creds | null {
  for (const read of [() => sessionStorage.getItem(SS_KEY), () => localStorage.getItem(LS_KEY)]) {
    try {
      const j = JSON.parse(read() || 'null');
      if (j?.token) return { token: j.token, appId: j.appId ?? null, accountId: j.accountId ?? null, wsUrl: null };
    } catch {
      /* ignore */
    }
  }
  return null;
}

/** Whether a token is remembered on this device (for the UI). */
export function hasRememberedToken() {
  try {
    return !!localStorage.getItem(LS_KEY);
  } catch {
    return false;
  }
}

/** Personal access tokens always travel with the PAT app's ID; others with the OAuth client. */
function restAppId(): string | null {
  return classifyToken(creds.token) === 'pat' ? useApp.getState().patAppId : creds.appId;
}

// --------------------------------------------------------------- host bridge

export function postToHost(msg: Record<string, unknown>) {
  if (window.parent === window) return;
  try {
    window.parent.postMessage(msg, '*');
  } catch {
    /* ignore */
  }
}

function listenForHostAuth() {
  window.addEventListener('message', (ev) => {
    const auth = parseBridgeMessage(ev.data);
    if (!auth) return;
    // Hosts flood the same payload ~10x; act only when something new arrives.
    const sameToken = auth.token && auth.token === creds.token;
    const freshOtp = auth.wsUrl && !usedOtpUrls.has(auth.wsUrl);
    const st = useApp.getState();
    if (sameToken && !freshOtp && st.mode !== 'public') return;
    // Already live on this login and account: a repeat (even with a new one-time link) changes
    // nothing. Re-authing here dropped to 'authing', which stops Automate as an account change.
    const sameAccount = !auth.accountId || auth.accountId === creds.accountId;
    if (sameToken && sameAccount && st.mode === 'authed' && st.status === 'open') return;
    if (!auth.token && !freshOtp) return;
    if (auth.automate) useApp.setState({ automate: auth.automate });
    if (auth.disabledContracts) useApp.setState({ disabledContracts: auth.disabledContracts });
    if (auth.accounts?.length) {
      useApp.setState({
        accounts: auth.accounts.map((a) => ({ account_id: a.account_id, currency: a.currency, account_type: a.account_type })),
      });
    }
    void authenticate({
      token: auth.token,
      appId: auth.appId,
      accountId: auth.accountId,
      wsUrl: freshOtp ? auth.wsUrl : null,
    });
  });
  postToHost({ type: 'deriv:dtrader:ready' });
  postToHost({ type: 'deriv:dtrader:request-auth' });
}

// --------------------------------------------------------------- sockets

function attach(api: DerivWs, mode: 'public' | 'authed') {
  const prev = useApp.getState().api;
  cleanupStreams.forEach((f) => f());
  cleanupStreams = [];
  if (prev && prev !== api) prev.close();
  api.onStatus((status) => {
    if (useApp.getState().api === api) useApp.setState({ status });
  });
  useApp.setState({ api, mode, status: api.status });
}

async function startPublic() {
  const api = new DerivWs(async () => PUBLIC_WS_URL, 'public');
  attach(api, 'public');
  await api.connect().catch(() => undefined);
}

function chooseAccount(list: OptionsAccount[], wanted: string | null): OptionsAccount | null {
  if (!list.length) return null;
  if (wanted) {
    const hit = list.find((a) => a.account_id === wanted);
    if (hit) return hit;
  }
  let last: string | null = null;
  try {
    last = localStorage.getItem('ldt_last_account');
  } catch {
    /* ignore */
  }
  // No remembered choice: start on demo so a first login never trades real money by surprise.
  return list.find((a) => a.account_id === last) || list.find((a) => a.account_type === 'demo' || isDemoAccount(a.account_id)) || list[0];
}

export async function authenticate(input: Creds, opts: { remember?: boolean } = {}) {
  if (opts.remember !== undefined) rememberNext = opts.remember;
  const seq = ++authSeq;
  creds = { ...creds, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v != null)) } as Creds;
  if (input.wsUrl) creds.wsUrl = input.wsUrl;
  const prevMode = useApp.getState().mode;
  useApp.setState({ mode: 'authing', authError: null, appId: creds.appId });

  try {
    // Resolve account (only possible with a token; a bare ws_url trusts the host).
    if (creds.token && !creds.wsUrl) {
      let list = useApp.getState().accounts;
      if (!creds.accountId || !list.length) {
        list = await listAccounts(creds.token, restAppId());
        useApp.setState({ accounts: list });
      }
      const acc = chooseAccount(list, creds.accountId);
      if (!acc) throw new Error('No options trading accounts on this Deriv login.');
      creds.accountId = acc.account_id;
    }
    if (!creds.token && !creds.wsUrl) throw new Error('No credentials supplied.');
    if (seq !== authSeq) return;

    const getUrl = async () => {
      if (creds.wsUrl && !usedOtpUrls.has(creds.wsUrl)) {
        usedOtpUrls.add(creds.wsUrl);
        return creds.wsUrl;
      }
      if (!creds.token || !creds.accountId) {
        postToHost({ type: 'deriv:dtrader:request-auth' });
        throw new Error('Session expired — waiting for the host to send a fresh login.');
      }
      return mintOtpUrl(creds.token, creds.accountId, restAppId());
    };
    const api = new DerivWs(getUrl, 'trade');
    await api.connect();
    if (seq !== authSeq) {
      api.close();
      return;
    }
    attach(api, 'authed');
    persist(creds);
    try {
      if (creds.accountId) localStorage.setItem('ldt_last_account', creds.accountId);
    } catch {
      /* ignore */
    }
    const acc = useApp.getState().accounts.find((a) => a.account_id === creds.accountId);
    useApp.setState({ accountId: creds.accountId, currency: acc?.currency || useApp.getState().currency, contracts: {} });
    startAccountStreams(api);
  } catch (e: any) {
    if (seq !== authSeq) return;
    useApp.setState({ authError: e?.message || String(e) });
    const st = useApp.getState();
    if (prevMode === 'authed' && st.api && st.status === 'open') {
      // Keep trading on the account that was already live (e.g. failed switch).
      useApp.setState({ mode: 'authed' });
      creds.accountId = st.accountId;
    } else {
      useApp.setState({ mode: 'public' });
      if (!st.api || st.status !== 'open') await startPublic();
    }
  }
}

function startAccountStreams(api: DerivWs) {
  cleanupStreams.push(
    api.subscribe({ balance: 1 }, (m) => {
      const b = m.balance;
      if (b && typeof b.balance === 'number') {
        useApp.setState({ balance: b.balance, currency: b.currency || useApp.getState().currency, accountId: b.loginid || useApp.getState().accountId });
      }
    }),
  );
  // Reattach to contracts already open on this account (e.g. after reload).
  api
    .send({ portfolio: 1 })
    .then((m: any) => {
      for (const c of m?.portfolio?.contracts || []) watchContract(api, c.contract_id);
    })
    .catch(() => undefined);
}

const watched = new Set<string>();
export function watchContract(api: DerivWs, contractId: number) {
  const key = `${contractId}`;
  if (watched.has(key)) return;
  watched.add(key);
  let notified = false;
  const stop = api.subscribe({ proposal_open_contract: 1, contract_id: contractId }, (m) => {
    const p = m.proposal_open_contract;
    if (!p?.contract_id) return;
    const c: Partial<Contract> & { contract_id: number } = {
      contract_id: p.contract_id,
      contract_type: p.contract_type,
      underlying: p.underlying_symbol || p.underlying,
      display_name: p.display_name,
      buy_price: Number(p.buy_price),
      payout: p.payout != null ? Number(p.payout) : undefined,
      bid_price: p.bid_price != null ? Number(p.bid_price) : undefined,
      profit: p.profit != null ? Number(p.profit) : undefined,
      profit_percentage: p.profit_percentage != null ? Number(p.profit_percentage) : undefined,
      status: p.status,
      is_sold: p.is_sold,
      is_valid_to_sell: p.is_valid_to_sell,
      entry_spot: p.entry_spot != null ? Number(p.entry_spot) : p.entry_tick != null ? Number(p.entry_tick) : undefined,
      entry_tick_time: p.entry_tick_time ?? p.entry_spot_time,
      exit_tick: p.exit_tick != null ? Number(p.exit_tick) : p.exit_spot != null ? Number(p.exit_spot) : undefined,
      exit_tick_time: p.exit_tick_time ?? p.exit_spot_time,
      current_spot: p.current_spot != null ? Number(p.current_spot) : undefined,
      date_start: p.date_start,
      date_expiry: p.date_expiry,
      barrier: p.barrier,
      high_barrier: p.high_barrier,
      low_barrier: p.low_barrier,
      tick_count: p.tick_count,
      tick_passed: p.tick_passed,
      longcode: p.longcode,
      currency: p.currency,
      transaction_ids: p.transaction_ids,
    };
    upsertContract(c);
    const done = p.is_sold || (p.status && p.status !== 'open');
    if (done && !notified) {
      notified = true;
      const profit = Number(p.profit || 0);
      const cur = p.currency || useApp.getState().currency;
      toast({
        tone: profit >= 0 ? 'win' : 'loss',
        title: profit >= 0 ? `Won +${profit.toFixed(2)} ${cur}` : `Lost ${profit.toFixed(2)} ${cur}`,
        body: p.display_name || p.underlying_symbol,
      });
      postToHost({
        type: 'CONTRACT_UPDATE',
        contract_id: p.contract_id,
        status: profit >= 0 ? 'won' : 'lost',
        profit,
        payout: Number(p.payout || 0),
        buy_transaction_id: p.transaction_ids?.buy,
        sell_transaction_id: p.transaction_ids?.sell,
        // The host replaces its row with this message: send the whole contract, not just the result.
        buy_price: Number(p.buy_price),
        sell_price: p.sell_price != null ? Number(p.sell_price) : undefined,
        contract_type: p.contract_type,
        underlying: p.underlying_symbol || p.underlying,
        display_name: p.display_name,
        currency: cur,
        date_start: p.date_start,
        entry_tick_display_value: p.entry_tick_display_value ?? p.entry_spot_display_value ?? (p.entry_tick ?? p.entry_spot)?.toString(),
        entry_tick_time: p.entry_tick_time ?? p.entry_spot_time,
        exit_tick_display_value: p.exit_tick_display_value ?? p.exit_spot_display_value ?? (p.exit_tick ?? p.exit_spot)?.toString(),
        exit_tick_time: p.exit_tick_time ?? p.exit_spot_time,
        shortcode: p.shortcode,
        longcode: p.longcode,
      });
      window.setTimeout(() => {
        stop();
        watched.delete(key);
      }, 1500);
    }
  });
  cleanupStreams.push(stop);
}

export async function switchAccount(accountId: string) {
  if (accountId === useApp.getState().accountId) return;
  if (!creds.token) {
    toast({ tone: 'error', title: 'Account switching needs a login token from the host.' });
    return;
  }
  watched.clear();
  useApp.setState({ balance: null });
  await authenticate({ token: creds.token, appId: creds.appId, accountId, wsUrl: null });
  creds.wsUrl = null;
}

export async function logout() {
  rememberNext = false;
  creds = { token: null, appId: creds.appId, accountId: null, wsUrl: null };
  try {
    sessionStorage.removeItem(SS_KEY);
    localStorage.removeItem(LS_KEY);
  } catch {
    /* ignore */
  }
  watched.clear();
  useApp.setState({ accounts: [], accountId: null, balance: null, contracts: {}, authError: null });
  await startPublic();
}

export function currentAppId() {
  return creds.appId;
}

// --------------------------------------------------------------- boot

export async function boot(cfg: LaunchConfig) {
  if (window.location.href !== stripSecrets(window.location.href)) {
    window.history.replaceState(null, '', stripSecrets(window.location.href));
  }
  if (cfg.theme) useApp.setState({ theme: cfg.theme });
  useApp.setState({
    symbol: cfg.symbol,
    tradeTypeId: resolveTradeTypeId(cfg.tradeType),
    embedded: cfg.embedded,
    appId: cfg.appId,
    automate: cfg.automate,
    disabledContracts: cfg.disabledContracts,
    patAppId: cfg.patAppId,
  });
  creds.appId = cfg.appId;
  if (cfg.embedded) {
    listenForHostAuth();
    listenForSim();
  }

  try {
    const back = await completeOAuthIfReturning();
    if (back) return authenticate({ token: back.token, appId: back.appId, accountId: cfg.accountId, wsUrl: null });
  } catch (e: any) {
    useApp.setState({ authError: e?.message || String(e) });
  }

  if (cfg.token || cfg.wsUrl) {
    return authenticate({ token: cfg.token, appId: cfg.appId, accountId: cfg.accountId, wsUrl: cfg.wsUrl });
  }
  const saved = !cfg.embedded ? restore() : null;
  rememberNext = hasRememberedToken();
  await startPublic();
  if (saved) void authenticate({ ...saved, appId: saved.appId || cfg.appId });
}

export { isDemoAccount };
