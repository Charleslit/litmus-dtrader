import { create } from 'zustand';
import type { DerivWs, WsStatus } from './lib/derivWs';
import type { ActiveSymbol } from './lib/markets';
import type { DurUnit } from './lib/tradeTypes';
import type { OptionsAccount } from './lib/session';
import {
  isChartKind,
  parseSymbolFromShortcode,
  pickSmartChartView,
  type ChartKind,
  type PendingOrderType,
} from './lib/tradeFocus';

export type { ChartKind };

export type Mode = 'public' | 'authing' | 'authed';

export interface Tick {
  time: number;
  quote: number;
}

export interface ProposalView {
  id?: string;
  askPrice?: number;
  payout?: number;
  longcode?: string;
  error?: string;
  details?: Record<string, any>;
  commission?: number;
  validation?: Record<string, any>;
}

export type LimitOrderLevel = {
  order_amount?: number;
  value?: string;
  display_name?: string;
};

export type LimitOrder = {
  take_profit?: LimitOrderLevel;
  stop_loss?: LimitOrderLevel;
  stop_out?: LimitOrderLevel;
};

export type TickStreamPoint = {
  epoch: number;
  tick: number;
  tick_display_value?: string;
};

export interface HostEngineTradeMeta {
  contractId?: string;
  signalId?: string;
  symbol?: string;
  contractType?: string;
  engineMode?: string;
  rideStep?: number | null;
  regime?: string | null;
  regimeConfidence?: number | null;
  rationale?: string | null;
  payoutX?: number | null;
  duration?: number | null;
  durationUnit?: string | null;
  outcome?: string | null;
  profitLoss?: number | null;
  createdAt?: string | null;
}

export interface HostEngineContext {
  enabled?: boolean;
  running?: boolean;
  mode?: string;
  riskProfile?: string;
  rideState?: { step: number; stage: string; lockedProfit: number; cycleNetProfit: number } | null;
  sessionState?: { dayNetPnl: number; dayTrades: number; dayWins: number; lockReason?: string | null } | null;
  nextWaveSec?: number | null;
  tradesByContractId?: Record<string, HostEngineTradeMeta>;
  recentTrades?: HostEngineTradeMeta[];
}

export interface PendingOrderItem {
  id: string;
  symbol: string;
  order_type: PendingOrderType;
  contract_type: 'MULTUP' | 'MULTDOWN';
  target_price: number;
  stake: number;
  multiplier: number;
  take_profit: number | null;
  stop_loss: number | null;
  max_slippage_pct: number;
  expires_at: string | null;
  status: string;
  triggered_price?: number | null;
  contract_id?: string | null;
  error_message?: string | null;
  created_at: string;
}

export interface PositionRuleItem {
  id?: string;
  contract_id: string;
  symbol: string;
  contract_type: string;
  entry_spot?: number | null;
  break_even_enabled: boolean;
  break_even_trigger_usd: number;
  break_even_armed?: boolean;
  trailing_stop_enabled: boolean;
  trailing_distance_usd: number;
  peak_profit_usd?: number | null;
  status: string;
  last_error?: string | null;
}

export interface Contract {
  contract_id: number;
  contract_type: string;
  underlying: string;
  display_name?: string;
  buy_price: number;
  payout?: number;
  bid_price?: number;
  profit?: number;
  profit_percentage?: number;
  status: 'open' | 'won' | 'lost' | 'sold' | string;
  is_sold?: number;
  is_valid_to_sell?: number;
  entry_spot?: number;
  entry_tick_time?: number;
  exit_tick?: number;
  exit_tick_time?: number;
  current_spot?: number;
  date_start?: number;
  date_expiry?: number;
  barrier?: string;
  high_barrier?: string;
  low_barrier?: string;
  tick_count?: number;
  tick_passed?: number;
  longcode?: string;
  currency?: string;
  transaction_ids?: { buy?: number; sell?: number };

  multiplier?: number;
  commission?: number;
  growth_rate?: number;
  shortcode?: string;
  sell_price?: number;
  sell_time?: number;
  date_settlement?: number;
  limit_order?: LimitOrder;
  entry_spot_display_value?: string;
  current_spot_display_value?: string;
  exit_tick_display_value?: string;
  current_spot_time?: number;
  tick_stream?: TickStreamPoint[];
  current_spot_high_barrier?: string;
  current_spot_low_barrier?: string;
  tick_size_barrier?: number;
  cancellation?: { ask_price?: number; date_expiry?: number };
  validation_error?: string;
  is_expired?: number;
  is_settleable?: number;
  audit_details?: Record<string, any>;
}

export interface Toast {
  id: number;
  tone: 'win' | 'loss' | 'info' | 'error';
  title: string;
  body?: string;
}

export interface Params {
  stake: number;
  duration: number;
  durationUnit: DurUnit;
  digit: number;
  barrierOffset: string;
  barrierChoice: string;
  payoutPerPoint: number;
  growthRate: number;
  multiplier: number;
  tpOn: boolean;
  tp: number;
  slOn: boolean;
  sl: number;
  allowEquals: boolean;
}

export interface AppState {
  mode: Mode;
  status: WsStatus;
  authError: string | null;
  api: DerivWs | null;
  appId: string | null;
  embedded: boolean;
  automate: 'on' | 'off' | 'demo';
  disabledContracts: string[];
  patAppId: string;

  accounts: OptionsAccount[];
  accountId: string | null;
  currency: string;
  balance: number | null;

  symbols: ActiveSymbol[];
  symbol: string;
  tradeTypeId: string;
  contractsFor: any[];

  ticks: Tick[];
  pip: number;

  params: Params;
  proposals: Record<string, ProposalView>;
  buying: string | null;

  contracts: Record<number, Contract>;
  toasts: Toast[];

  selectedContractId: number | null;
  inspectedContractId: number | null;
  chartKind: ChartKind;
  chartInterval: number;
  chartTimeframeLocked: boolean;
  userPickedSymbol: boolean;
  closedHistoryLoaded: boolean;
  v2Context: HostEngineContext | null;

  setChartKind: (kind: ChartKind, lock?: boolean) => void;
  setChartInterval: (iv: number, lock?: boolean) => void;
  focusContract: (c: Contract, opts?: { inspect?: boolean; forceTimeframe?: boolean }) => void;
  setInspectedContractId: (id: number | null) => void;
  setV2Context: (ctx: HostEngineContext | null) => void;
  mergeContracts: (list: Contract[], preserveExisting?: boolean) => void;

  theme: 'light' | 'dark';
  panel: 'trade' | 'positions' | 'reports';
  /** Phones / fullscreen: chart takes the screen. */
  chartMax: boolean;
  /** Owner simulation state pushed by the host (see sim.ts); null when the host never said. */
  sim: import('./sim').SimState | null;
  live: { key: string; payoutChoices?: number[]; stakeMin?: number; stakeMax?: number } | null;
  pickerOpen: boolean;

  tpSlInputMode: 'usd' | 'price';
  previewDir: 'up' | 'down';
  orderMode: 'market' | 'pending';
  pendingEntryPrice: number | null;
  pendingExpiryMin: number | null;
  pendingOrders: PendingOrderItem[];
  positionRules: Record<string, PositionRuleItem>;
  hostOrdersSupported: boolean;
  mobileOneClickBar: boolean;

  setTpSlInputMode: (mode: 'usd' | 'price') => void;
  setPreviewDir: (dir: 'up' | 'down') => void;
  setOrderMode: (mode: 'market' | 'pending') => void;
  setPendingEntryPrice: (price: number | null) => void;
  setPendingExpiryMin: (min: number | null) => void;
  setPendingOrders: (orders: PendingOrderItem[]) => void;
  setPositionRules: (rules: Record<string, PositionRuleItem>) => void;
  setMobileOneClickBar: (on: boolean) => void;
  setChartMax: (on: boolean, opts?: { auto?: boolean }) => void;
}

export const DEFAULT_PARAMS: Params = {
  stake: 2,
  duration: 5,
  durationUnit: 't',
  digit: 5,
  barrierOffset: '+0.50',
  barrierChoice: '',
  payoutPerPoint: 0,
  growthRate: 0.03,
  multiplier: 100,
  tpOn: false,
  tp: 5,
  slOn: false,
  sl: 2,
  allowEquals: false,
};

function initialTheme(): 'light' | 'dark' {
  try {
    const t = localStorage.getItem('ldt_theme');
    if (t === 'light' || t === 'dark') return t;
  } catch {
    /* storage blocked */
  }
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function initialChartKind(): ChartKind {
  try {
    const raw = localStorage.getItem('ldt_chart_kind');
    if (raw) {
      let val: unknown = raw;
      try {
        val = JSON.parse(raw);
      } catch {
        val = raw;
      }
      if (isChartKind(val)) return val;
    }
  } catch {
    /* storage blocked */
  }
  return 'area';
}

function initialChartInterval(): number {
  try {
    const raw = localStorage.getItem('ldt_chart_iv');
    if (raw != null && raw !== '') {
      let val: unknown = raw;
      try {
        val = JSON.parse(raw);
      } catch {
        val = raw;
      }
      const n = Number(val);
      if (Number.isFinite(n) && n >= 0) return n;
    }
  } catch {
    /* storage blocked */
  }
  return 0;
}

function saveStorage(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked */
  }
}

const SETTLEMENT_KEYS = new Set([
  'status',
  'is_sold',
  'is_valid_to_sell',
  'sell_price',
  'sell_time',
  'date_settlement',
  'profit',
  'profit_percentage',
  'payout',
]);

function mergeOneContract(existing: Contract | undefined, incoming: Contract, preserveExisting: boolean): Contract {
  if (!existing) return incoming;
  const existingOpen = existing.status === 'open' && !existing.is_sold;
  const incomingClosed = Boolean(incoming.is_sold) || (Boolean(incoming.status) && incoming.status !== 'open');
  const out: Record<string, any> = { ...existing };
  for (const [k, v] of Object.entries(incoming)) {
    if (v === undefined) continue;
    if (!preserveExisting) {
      out[k] = v;
    } else if (existingOpen && incomingClosed && SETTLEMENT_KEYS.has(k)) {
      out[k] = v;
    } else if (out[k] === undefined || out[k] === null || out[k] === '') {
      out[k] = v;
    }
  }
  return out as Contract;
}

export const useApp = create<AppState>((set) => ({
  mode: 'public',
  status: 'idle',
  authError: null,
  api: null,
  appId: null,
  embedded: false,
  automate: 'on',
  disabledContracts: [],
  patAppId: '34WL2YyA2nN9JuzcELPZT',

  accounts: [],
  accountId: null,
  currency: 'USD',
  balance: null,

  symbols: [],
  symbol: '1HZ100V',
  tradeTypeId: 'rise_fall',
  contractsFor: [],

  ticks: [],
  pip: 2,

  params: { ...DEFAULT_PARAMS },
  proposals: {},
  buying: null,

  contracts: {},
  toasts: [],

  selectedContractId: null,
  inspectedContractId: null,
  chartKind: initialChartKind(),
  chartInterval: initialChartInterval(),
  chartTimeframeLocked: false,
  userPickedSymbol: false,
  closedHistoryLoaded: false,
  v2Context: null,

  setChartKind: (kind, lock) =>
    set((s) => {
      saveStorage('ldt_chart_kind', kind);
      const bumpIv = kind !== 'area' && s.chartInterval === 0 ? 60 : s.chartInterval;
      if (bumpIv !== s.chartInterval) saveStorage('ldt_chart_iv', bumpIv);
      return {
        chartKind: kind,
        chartInterval: bumpIv,
        ...(lock !== undefined ? { chartTimeframeLocked: lock } : {}),
      };
    }),

  setChartInterval: (iv, lock) =>
    set(() => {
      saveStorage('ldt_chart_iv', iv);
      return {
        chartInterval: iv,
        ...(lock !== undefined ? { chartTimeframeLocked: lock } : {}),
      };
    }),

  focusContract: (c, opts) =>
    set((s) => {
      const sym = (typeof c.underlying === 'string' && c.underlying.trim()) || parseSymbolFromShortcode(c.shortcode);
      const patch: Partial<AppState> = {
        selectedContractId: c.contract_id,
        proposals: {},
      };
      if (sym) patch.symbol = sym;
      if (s.panel === 'reports') patch.panel = 'positions';
      if (!s.chartTimeframeLocked || opts?.forceTimeframe) {
        const view = pickSmartChartView(c);
        patch.chartKind = view.kind;
        patch.chartInterval = view.interval;
      }
      if (opts?.inspect) {
        patch.inspectedContractId = c.contract_id;
      }
      return patch;
    }),

  setInspectedContractId: (id) => set({ inspectedContractId: id }),

  setV2Context: (ctx) => set({ v2Context: ctx }),

  mergeContracts: (list, preserveExisting = true) =>
    set((s) => {
      if (!list.length) return {};
      const next = { ...s.contracts };
      for (const c of list) {
        if (!c || !Number.isFinite(c.contract_id)) continue;
        next[c.contract_id] = mergeOneContract(next[c.contract_id], c, preserveExisting);
      }
      return { contracts: next };
    }),

  theme: initialTheme(),
  panel: 'trade',
  chartMax: false,
  sim: null,
  live: null,
  pickerOpen: false,

  tpSlInputMode: 'usd',
  previewDir: 'up',
  orderMode: 'market',
  pendingEntryPrice: null,
  pendingExpiryMin: 240,
  pendingOrders: [],
  positionRules: {},
  hostOrdersSupported: false,
  mobileOneClickBar: false,

  setTpSlInputMode: (mode) => set({ tpSlInputMode: mode }),
  setPreviewDir: (dir) => set({ previewDir: dir }),
  setOrderMode: (mode) => set({ orderMode: mode }),
  setPendingEntryPrice: (price) => set({ pendingEntryPrice: price }),
  setPendingExpiryMin: (min) => set({ pendingExpiryMin: min }),
  setPendingOrders: (orders) => set({ pendingOrders: orders }),
  setPositionRules: (rules) => set({ positionRules: rules }),
  setMobileOneClickBar: (on) => set({ mobileOneClickBar: on }),
  setChartMax: (on, opts) => {
    set((s) => ({
      chartMax: on,
      mobileOneClickBar: on ? true : s.mobileOneClickBar,
    }));
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      try {
        window.parent.postMessage({ type: 'deriv:dtrader:fullscreen', active: on, auto: Boolean(opts?.auto) }, '*');
      } catch {
        /* ignore */
      }
    }
  },
}));

// Apply the theme attribute synchronously, before any component reads CSS variables.
if (typeof document !== 'undefined') {
  document.documentElement.dataset.theme = useApp.getState().theme;
  useApp.subscribe((s, prev) => {
    if (s.theme !== prev.theme) document.documentElement.dataset.theme = s.theme;
  });
}

export const setParams = (p: Partial<Params>) => useApp.setState((s) => ({ params: { ...s.params, ...p } }));

let toastSeq = 1;
export function toast(t: Omit<Toast, 'id'>, ms = 4500) {
  const id = toastSeq++;
  useApp.setState((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }));
  window.setTimeout(() => useApp.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), ms);
}

export function upsertContract(c: Partial<Contract> & { contract_id: number }) {
  useApp.setState((s) => {
    const prev = s.contracts[c.contract_id];
    const next: Record<string, any> = prev ? { ...prev } : {};
    for (const [k, v] of Object.entries(c)) {
      if (v !== undefined) next[k] = v;
    }
    return { contracts: { ...s.contracts, [c.contract_id]: next as Contract } };
  });
}
