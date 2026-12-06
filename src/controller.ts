/**
 * Session controller: one place where injected credentials become a socket.
 */
import { DerivWs, PUBLIC_WS_URL, type WsStatus } from './lib/derivWs';
import { listenForSim, simActive } from './sim';
import { listAccounts, mintOtpUrl, completeOAuthIfReturning, type OptionsAccount } from './lib/session';
import { parseBridgeMessage, stripSecrets, classifyToken, type LaunchConfig, isDemoAccount } from './lib/config';
import { resolveTradeTypeId } from './lib/tradeTypes';
import { extractBarrierFromLongcode, isChartKind, parseSymbolFromShortcode, type PendingOrderType } from './lib/tradeFocus';
import {
  useApp,
  toast,
  upsertContract,
  type AppState,
  type Contract,
  type LimitOrder,
  type LimitOrderLevel,
  type PendingOrderItem,
  type PositionRuleItem,
  type TickStreamPoint,
} from './store';

let trustedHostOrigin: string | null = null;

interface Creds {
  token: string | null;
  appId: string | null;
  accountId: string | null;
  wsUrl: string | null;
}

let creds: Creds = { token: null, appId: null, accountId: null, wsUrl: null };
const usedOtpUrls = new Set<string>();
let authSeq = 0;
let autoFocusedSeq = 0;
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

// --------------------------------------------------------------- contract mapping

function optNum(v: unknown): number | undefined {
  if (v == null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function optStr(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v);
  return s !== '' ? s : undefined;
}

function mapLimitOrderLevel(lv: any): LimitOrderLevel | undefined {
  if (!lv || typeof lv !== 'object') return undefined;
  const order_amount = optNum(lv.order_amount);
  const value = optStr(lv.value);
  const display_name = typeof lv.display_name === 'string' ? lv.display_name : undefined;
  if (order_amount === undefined && value === undefined && display_name === undefined) return undefined;
  return { order_amount, value, display_name };
}

function mapLimitOrder(lo: any): LimitOrder | undefined {
  if (!lo || typeof lo !== 'object') return undefined;
  const out: LimitOrder = {};
  const take_profit = mapLimitOrderLevel(lo.take_profit);
  const stop_loss = mapLimitOrderLevel(lo.stop_loss);
  const stop_out = mapLimitOrderLevel(lo.stop_out);
  if (take_profit) out.take_profit = take_profit;
  if (stop_loss) out.stop_loss = stop_loss;
  if (stop_out) out.stop_out = stop_out;
  return out;
}

function mapTickStream(raw: any): TickStreamPoint[] | undefined {
  if (!Array.isArray(raw) || !raw.length) return undefined;
  const out: TickStreamPoint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const epoch = optNum(item.epoch);
    const tick = optNum(item.tick);
    if (epoch === undefined || tick === undefined) continue;
    out.push({
      epoch,
      tick,
      tick_display_value: optStr(item.tick_display_value),
    });
  }
  return out.length ? out : undefined;
}

function mapOpenContract(p: any): Contract {
  const shortcode = optStr(p.shortcode);
  const underlying = p.underlying_symbol || p.underlying || parseSymbolFromShortcode(shortcode) || '';
  return {
    contract_id: Number(p.contract_id),
    contract_type: p.contract_type || (shortcode ? shortcode.split('_')[0] : ''),
    underlying,
    display_name: p.display_name,
    buy_price: Number(p.buy_price),
    payout: optNum(p.payout),
    bid_price: optNum(p.bid_price),
    profit: optNum(p.profit),
    profit_percentage: optNum(p.profit_percentage),
    status: p.status,
    is_sold: p.is_sold != null ? Number(p.is_sold) : undefined,
    is_valid_to_sell: p.is_valid_to_sell != null ? Number(p.is_valid_to_sell) : undefined,
    entry_spot: optNum(p.entry_spot) ?? optNum(p.entry_tick),
    entry_tick_time: optNum(p.entry_tick_time) ?? optNum(p.entry_spot_time),
    exit_tick: optNum(p.exit_tick) ?? optNum(p.exit_spot),
    exit_tick_time: optNum(p.exit_tick_time) ?? optNum(p.exit_spot_time),
    current_spot: optNum(p.current_spot),
    date_start: optNum(p.date_start),
    date_expiry: optNum(p.date_expiry),
    barrier: optStr(p.barrier),
    high_barrier: optStr(p.high_barrier),
    low_barrier: optStr(p.low_barrier),
    tick_count: optNum(p.tick_count),
    tick_passed: optNum(p.tick_passed),
    longcode: p.longcode,
    currency: p.currency,
    transaction_ids: p.transaction_ids,
    multiplier: optNum(p.multiplier),
    commission: optNum(p.commission),
    growth_rate: optNum(p.growth_rate),
    shortcode,
    sell_price: optNum(p.sell_price),
    sell_time: optNum(p.sell_time),
    date_settlement: optNum(p.date_settlement),
    limit_order: mapLimitOrder(p.limit_order),
    entry_spot_display_value: optStr(p.entry_spot_display_value ?? p.entry_tick_display_value),
    current_spot_display_value: optStr(p.current_spot_display_value),
    exit_tick_display_value: optStr(p.exit_tick_display_value ?? p.exit_spot_display_value),
    current_spot_time: optNum(p.current_spot_time),
    tick_stream: mapTickStream(p.tick_stream),
    current_spot_high_barrier: optStr(p.current_spot_high_barrier),
    current_spot_low_barrier: optStr(p.current_spot_low_barrier),
    tick_size_barrier: optNum(p.tick_size_barrier),
    cancellation:
      p.cancellation && typeof p.cancellation === 'object'
        ? {
            ask_price: optNum(p.cancellation.ask_price),
            date_expiry: optNum(p.cancellation.date_expiry),
          }
        : undefined,
    validation_error: typeof p.validation_error === 'string' ? p.validation_error : undefined,
    is_expired: p.is_expired != null ? Number(p.is_expired) : undefined,
    is_settleable: p.is_settleable != null ? Number(p.is_settleable) : undefined,
    audit_details: p.audit_details && typeof p.audit_details === 'object' ? p.audit_details : undefined,
  };
}

function inferTickCountFromShortcode(shortcode?: string): number | undefined {
  if (!shortcode) return undefined;
  const m = /_(\d+)T(?:_|$)/.exec(shortcode);
  return m ? Number(m[1]) : undefined;
}

function mapPortfolioItem(item: any): Contract | null {
  const contractId = optNum(item?.contract_id);
  if (contractId === undefined) return null;
  const shortcode = optStr(item.shortcode);
  const underlying = item.underlying_symbol || item.symbol || item.underlying || parseSymbolFromShortcode(shortcode) || '';
  const st = useApp.getState();
  const displayName = st.symbols.find((s) => s.underlying_symbol === underlying)?.underlying_symbol_name;
  return {
    contract_id: contractId,
    contract_type: item.contract_type || (shortcode ? shortcode.split('_')[0] : ''),
    underlying,
    display_name: displayName,
    buy_price: Number(item.buy_price ?? 0),
    payout: optNum(item.payout),
    status: 'open',
    is_sold: 0,
    date_start: optNum(item.date_start) ?? optNum(item.purchase_time),
    date_expiry: optNum(item.expiry_time) ?? optNum(item.date_expiry),
    tick_count: optNum(item.tick_count) ?? inferTickCountFromShortcode(shortcode),
    shortcode,
    longcode: item.longcode,
    currency: item.currency || st.currency,
    transaction_ids: item.transaction_id != null ? { buy: Number(item.transaction_id) } : undefined,
  };
}

function mapProfitTableRow(r: any): Contract | null {
  const contractId = optNum(r?.contract_id);
  if (contractId === undefined) return null;
  const shortcode = optStr(r.shortcode);
  const underlying = r.underlying_symbol || r.underlying || parseSymbolFromShortcode(shortcode) || '';
  const buyPrice = Number(r.buy_price ?? 0);
  const sellPrice = optNum(r.sell_price);
  const profit = sellPrice !== undefined ? Number((sellPrice - buyPrice).toFixed(8)) : undefined;
  const profitPct = profit !== undefined && buyPrice > 0 ? Number(((profit / buyPrice) * 100).toFixed(2)) : undefined;
  const status = profit === undefined ? 'sold' : profit > 0 ? 'won' : profit < 0 ? 'lost' : 'sold';
  const sellTime = optNum(r.sell_time);
  const st = useApp.getState();
  const displayName = st.symbols.find((s) => s.underlying_symbol === underlying)?.underlying_symbol_name;
  const ct = r.contract_type || (shortcode ? shortcode.split('_')[0] : '');
  const barrier = optStr(r.barrier) ?? extractBarrierFromLongcode(ct, r.longcode);
  return {
    contract_id: contractId,
    contract_type: ct,
    underlying,
    display_name: displayName,
    buy_price: buyPrice,
    payout: optNum(r.payout),
    sell_price: sellPrice,
    sell_time: sellTime,
    exit_tick_time: sellTime,
    profit,
    profit_percentage: profitPct,
    status,
    is_sold: 1,
    is_valid_to_sell: 0,
    date_start: optNum(r.purchase_time),
    tick_count: inferTickCountFromShortcode(shortcode),
    barrier,
    shortcode,
    longcode: r.longcode,
    currency: st.currency,
    transaction_ids: r.transaction_id != null ? { buy: Number(r.transaction_id) } : undefined,
  };
}

// --------------------------------------------------------------- host bridge

export function postToHost(msg: Record<string, unknown>) {
  if (window.parent === window) return;
  try {
    window.parent.postMessage(msg, trustedHostOrigin || '*');
  } catch {
    /* ignore */
  }
}

export function emitFullscreen(active: boolean) {
  postToHost({ type: 'deriv:dtrader:fullscreen', active });
}

export function requestCreatePendingOrder(payload: {
  symbol: string;
  contract_type: 'MULTUP' | 'MULTDOWN';
  order_type: PendingOrderType;
  target_price: number;
  stake: number;
  multiplier: number;
  take_profit: number | null;
  stop_loss: number | null;
  expires_at: string | null;
}) {
  postToHost({ type: 'deriv:dtrader:create-pending-order', ...payload });
}

export function requestCancelPendingOrder(orderId: string) {
  postToHost({ type: 'deriv:dtrader:cancel-pending-order', orderId });
}

export function requestUpsertPositionRule(
  contractId: string,
  payload: {
    symbol: string;
    contract_type: string;
    entry_spot?: number;
    break_even_enabled: boolean;
    break_even_trigger_usd: number;
    trailing_stop_enabled: boolean;
    trailing_distance_usd: number;
  },
) {
  postToHost({
    type: 'deriv:dtrader:upsert-position-rule',
    contractId,
    ...payload,
  });
}

export function requestDeletePositionRule(contractId: string) {
  postToHost({ type: 'deriv:dtrader:delete-position-rule', contractId });
}

function emitContractUpdate(c: Contract, raw?: any) {
  const profit = Number(c.profit ?? 0);
  const cur = c.currency || useApp.getState().currency;
  const duration =
    c.tick_count != null
      ? c.tick_count
      : c.date_start != null && c.date_expiry != null && c.date_expiry > c.date_start
        ? c.date_expiry - c.date_start
        : undefined;
  postToHost({
    type: 'CONTRACT_UPDATE',
    contract_id: c.contract_id,
    status: profit >= 0 ? 'won' : 'lost',
    profit,
    payout: Number(c.payout || 0),
    buy_transaction_id: c.transaction_ids?.buy,
    sell_transaction_id: c.transaction_ids?.sell,
    // The host replaces its row with this message: send the whole contract, not just the result.
    buy_price: Number(c.buy_price),
    sell_price: c.sell_price != null ? Number(c.sell_price) : undefined,
    contract_type: c.contract_type,
    underlying: c.underlying,
    display_name: c.display_name,
    currency: cur,
    date_start: c.date_start,
    entry_tick_display_value:
      raw?.entry_tick_display_value ??
      raw?.entry_spot_display_value ??
      c.entry_spot_display_value ??
      (raw?.entry_tick ?? raw?.entry_spot ?? c.entry_spot)?.toString(),
    entry_tick_time: c.entry_tick_time,
    exit_tick_display_value:
      raw?.exit_tick_display_value ??
      raw?.exit_spot_display_value ??
      c.exit_tick_display_value ??
      (raw?.exit_tick ?? raw?.exit_spot ?? c.exit_tick)?.toString(),
    exit_tick_time: c.exit_tick_time,
    shortcode: c.shortcode,
    longcode: c.longcode,
    multiplier: c.multiplier,
    limit_order: c.limit_order,
    duration,
  });
}

function handleHostFocus(d: Record<string, any>) {
  const st = useApp.getState();
  const rawCid = d.contractId ?? d.contract_id;
  const cid = rawCid != null && rawCid !== '' ? Number(rawCid) : NaN;
  const inspect = Boolean(d.inspect);

  if (Number.isFinite(cid) && st.contracts[cid]) {
    st.focusContract(st.contracts[cid], { inspect, forceTimeframe: true });
    const extra: Partial<AppState> = {};
    if (isChartKind(d.chartKind)) extra.chartKind = d.chartKind;
    const iv = optNum(d.chartInterval);
    if (iv !== undefined && iv >= 0) extra.chartInterval = iv;
    if (Object.keys(extra).length) useApp.setState(extra);
    return;
  }

  if (typeof d.symbol === 'string' && d.symbol.trim()) {
    const patch: Partial<AppState> = {
      symbol: d.symbol.trim(),
      proposals: {},
    };
    if (isChartKind(d.chartKind)) patch.chartKind = d.chartKind;
    const iv = optNum(d.chartInterval);
    if (iv !== undefined && iv >= 0) patch.chartInterval = iv;
    if (st.panel === 'reports') patch.panel = 'positions';
    useApp.setState(patch);
  }

  if (Number.isFinite(cid) && cid > 0 && st.mode === 'authed' && st.api) {
    void fetchContractSnapshot(cid).then((c) => {
      if (c) useApp.getState().focusContract(c, { inspect, forceTimeframe: true });
    });
  }
}

function listenForHostAuth() {
  window.addEventListener('message', (ev) => {
    if (window.parent !== window && ev.source !== window.parent) return;
    if (ev.origin && ev.origin !== 'null') {
      trustedHostOrigin = ev.origin;
    }
    const d = ev.data as Record<string, any> | null;
    if (d && typeof d === 'object') {
      if (d.type === 'deriv:dtrader:focus') {
        handleHostFocus(d);
        return;
      }
      if (d.type === 'deriv:dtrader:engine-context') {
        useApp.getState().setV2Context(d.context || null);
        return;
      }
      if (d.type === 'deriv:dtrader:orders-state') {
        const pendingOrders: PendingOrderItem[] = Array.isArray(d.pendingOrders) ? d.pendingOrders : [];
        const rawRules: PositionRuleItem[] = Array.isArray(d.positionRules) ? d.positionRules : [];
        const ruleMap: Record<string, PositionRuleItem> = {};
        for (const r of rawRules) {
          if (r && r.contract_id) ruleMap[String(r.contract_id)] = r;
        }
        useApp.setState({
          pendingOrders,
          positionRules: ruleMap,
          hostOrdersSupported: true,
        });
        return;
      }
      if (d.type === 'deriv:dtrader:order-ack') {
        const ok = Boolean(d.ok);
        const title = String(d.title || (ok ? 'Order updated' : 'Order failed'));
        const body = typeof d.message === 'string' && d.message ? d.message : undefined;
        toast({ tone: ok ? 'info' : 'error', title, body }, ok ? 3200 : 5000);
        return;
      }
    }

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
    watched.clear();
    notifiedContracts.clear();
    useApp.setState({
      accountId: creds.accountId,
      currency: acc?.currency || useApp.getState().currency,
      contracts: {},
      selectedContractId: null,
      inspectedContractId: null,
      closedHistoryLoaded: false,
    });
    startAccountStreams(api, seq);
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

async function syncPortfolio(api: DerivWs): Promise<Contract[]> {
  try {
    const m: any = await api.send({ portfolio: 1 });
    if (useApp.getState().api !== api) return [];
    const list: any[] = m?.portfolio?.contracts || [];
    const prelim: Contract[] = [];
    for (const item of list) {
      const mapped = mapPortfolioItem(item);
      if (mapped) prelim.push(mapped);
    }
    if (prelim.length) {
      useApp.getState().mergeContracts(prelim, true);
    }
    for (const item of list) {
      const cid = optNum(item?.contract_id);
      if (cid !== undefined) watchContract(api, cid);
    }
    return prelim;
  } catch {
    return [];
  }
}

async function hydrateClosedContracts(api: DerivWs, limit = 50, offset = 0): Promise<number> {
  if (simActive()) return 0;
  const m: any = await api.send({ profit_table: 1, description: 1, sort: 'DESC', limit, offset });
  if (useApp.getState().api !== api) return 0;
  const txns: any[] = m?.profit_table?.transactions || [];
  const rows = txns.map(mapProfitTableRow).filter((c): c is Contract => c !== null);
  useApp.getState().mergeContracts(rows, true);
  useApp.setState({ closedHistoryLoaded: true });
  return rows.length;
}

export async function refreshClosedContracts(limit = 50, offset = 0): Promise<number> {
  if (simActive()) return 0;
  const st = useApp.getState();
  if (st.mode !== 'authed' || !st.api) return 0;
  try {
    return await hydrateClosedContracts(st.api, limit, offset);
  } catch {
    return 0;
  }
}

export async function fetchContractSnapshot(contractId: number): Promise<Contract | null> {
  const api = useApp.getState().api;
  if (!api) return null;
  try {
    const m: any = await api.send({ proposal_open_contract: 1, contract_id: contractId });
    const p = m?.proposal_open_contract;
    if (!p?.contract_id) return null;
    const c = mapOpenContract(p);
    upsertContract(c);
    return useApp.getState().contracts[c.contract_id] ?? c;
  } catch {
    return null;
  }
}

function startAccountStreams(api: DerivWs, seq: number) {
  cleanupStreams.push(
    api.subscribe({ balance: 1 }, (m) => {
      const b = m.balance;
      const bal = optNum(b?.balance);
      if (b && bal !== undefined) {
        const currency = b.currency || useApp.getState().currency;
        const accountId = b.loginid || useApp.getState().accountId;
        useApp.setState({ balance: bal, currency, accountId });
        postToHost({
          type: 'BALANCE_UPDATE',
          balance: bal,
          currency,
          account_id: accountId,
        });
      }
    }),
  );

  // Live transaction stream: catches server-placed (e.g. MasterEngine v2) buys and fast settlements.
  cleanupStreams.push(
    api.subscribe({ transaction: 1 }, (m) => {
      const tx = m.transaction;
      if (!tx) return;
      const cid = optNum(tx.contract_id);
      if (cid === undefined || cid <= 0) return;
      if (tx.action === 'buy') {
        watchContract(api, cid);
      } else if (tx.action === 'sell') {
        if (!watched.has(String(cid)) && !notifiedContracts.has(cid)) {
          void fetchContractSnapshot(cid).then((c) => {
            if (!c) return;
            const done = Boolean(c.is_sold) || (Boolean(c.status) && c.status !== 'open');
            if (done && !notifiedContracts.has(c.contract_id)) {
              notifiedContracts.add(c.contract_id);
              emitContractUpdate(c);
            }
          });
        }
      }
    }),
  );

  // Auto re-sync portfolio whenever the trading socket reconnects.
  let prevStatus: WsStatus = api.status;
  cleanupStreams.push(
    api.onStatus((next) => {
      const reconnected = prevStatus !== 'open' && next === 'open';
      prevStatus = next;
      if (reconnected && useApp.getState().api === api) {
        void syncPortfolio(api);
      }
    }),
  );

  // Reattach to open contracts, optionally auto-focus newest open trade, and hydrate closed history.
  void syncPortfolio(api).then((openContracts) => {
    if (seq !== authSeq || useApp.getState().api !== api) return;
    if (simActive()) return;
    if (autoFocusedSeq === seq) return;
    const st = useApp.getState();
    if (st.userPickedSymbol) return;
    const validOpen = openContracts.filter((c) => Boolean(c.underlying));
    if (!validOpen.length) return;
    const currentHasOpen = validOpen.some((c) => c.underlying === st.symbol);
    if (!currentHasOpen) {
      const newestOpen = validOpen
        .slice()
        .sort((a, b) => (b.date_start ?? 0) - (a.date_start ?? 0) || b.contract_id - a.contract_id)[0];
      autoFocusedSeq = seq;
      st.focusContract(newestOpen);
    }
  });

  if (!simActive()) {
    void hydrateClosedContracts(api, 50, 0).catch(() => undefined);
  }
}

const watched = new Set<string>();
const notifiedContracts = new Set<number>();
export function watchContract(api: DerivWs, contractId: number) {
  const key = `${contractId}`;
  if (watched.has(key)) return;
  watched.add(key);
  const stop = api.subscribe({ proposal_open_contract: 1, contract_id: contractId }, (m) => {
    const p = m.proposal_open_contract;
    if (!p?.contract_id) return;
    const c = mapOpenContract(p);
    upsertContract(c);
    const done = Boolean(p.is_sold) || (Boolean(p.status) && p.status !== 'open');
    if (done && !notifiedContracts.has(c.contract_id)) {
      notifiedContracts.add(c.contract_id);
      const profit = Number(p.profit || 0);
      const cur = p.currency || useApp.getState().currency;
      toast({
        tone: profit >= 0 ? 'win' : 'loss',
        title: profit >= 0 ? `Won +${profit.toFixed(2)} ${cur}` : `Lost ${profit.toFixed(2)} ${cur}`,
        body: p.display_name || p.underlying_symbol,
      });
      emitContractUpdate(c, p);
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
  notifiedContracts.clear();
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
  notifiedContracts.clear();
  useApp.setState({
    accounts: [],
    accountId: null,
    balance: null,
    contracts: {},
    selectedContractId: null,
    inspectedContractId: null,
    closedHistoryLoaded: false,
    authError: null,
  });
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
