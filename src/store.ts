import { create } from 'zustand';
import type { DerivWs, WsStatus } from './lib/derivWs';
import type { ActiveSymbol } from './lib/markets';
import type { DurUnit } from './lib/tradeTypes';
import type { OptionsAccount } from './lib/session';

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

  theme: 'light' | 'dark';
  panel: 'trade' | 'positions' | 'reports';
  /** Phones: chart takes the screen, settings + Buy stay (Deriv's maximize). */
  chartMax: boolean;
  /** Owner simulation state pushed by the host (see sim.ts); null when the host never said. */
  sim: import('./sim').SimState | null;
  /**
   * What Deriv says right now for this market + trade type, keyed `symbol|tradeTypeId`.
   * Turbos' payout-per-point list depends on the stake (0.10 → 0.06…0.01, 2 → 1.2…0.2), so
   * contracts_for's list alone would make low stakes look impossible.
   */
  live: { key: string; payoutChoices?: number[]; stakeMin?: number; stakeMax?: number } | null;
  pickerOpen: boolean;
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
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export const useApp = create<AppState>(() => ({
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

  theme: initialTheme(),
  panel: 'trade',
  chartMax: false,
  sim: null,
  live: null,
  pickerOpen: false,
}));

// Apply the theme attribute synchronously, before any component reads CSS variables.
document.documentElement.dataset.theme = useApp.getState().theme;
useApp.subscribe((s, prev) => {
  if (s.theme !== prev.theme) document.documentElement.dataset.theme = s.theme;
});

export const setParams =(p: Partial<Params>) => useApp.setState((s) => ({ params: { ...s.params, ...p } }));

let toastSeq = 1;
export function toast(t: Omit<Toast, 'id'>, ms = 4500) {
  const id = toastSeq++;
  useApp.setState((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id }] }));
  window.setTimeout(() => useApp.setState((s) => ({ toasts: s.toasts.filter((x) => x.id !== id) })), ms);
}

export function upsertContract(c: Partial<Contract> & { contract_id: number }) {
  useApp.setState((s) => ({ contracts: { ...s.contracts, [c.contract_id]: { ...(s.contracts[c.contract_id] || {}), ...c } as Contract } }));
}
