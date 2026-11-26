/**
 * Owner simulation bridge.
 *
 * Litmus FX owners can run the site in "simulation" (their AdminGate session): the host shows
 * the account as Real with a simulated balance and settles trades with its own simulator. The
 * trader is a cross-origin iframe, so the host's socket patching never reaches it. Instead the
 * host tells us when simulation is on, and while it is:
 *  - the account presents as Real with the host's simulated balance (no Demo badge);
 *  - every buy (Manual and Automate) goes to the host's simulator instead of Deriv. Prices are
 *    still Deriv's live quotes; the host decides win/loss at those real odds and moves the
 *    simulated balance.
 *
 * Only the parent window can switch this on, and the host only does so for owner sessions.
 */
import { useApp, upsertContract, toast } from './store';
import { postToHost } from './controller';
import { UNIT_SECONDS } from './lib/tradeTypes';

export interface SimState {
  active: boolean;
  /** Owner chose "show demo" in the host: keep the Demo label. */
  showDemo: boolean;
  balance: number | null;
  currency: string | null;
}

/** Contracts the simulator can settle: a fixed payout known at purchase. */
const NO_FIXED_PAYOUT = /^(ACCU|MULT|TURBOS|VANILLA)/i;

export const simActive = () => !!useApp.getState().sim?.active;
export const simPresentsReal = () => {
  const s = useApp.getState().sim;
  return !!s?.active && !s.showDemo;
};
export const simSupports = (contractType: string) => !NO_FIXED_PAYOUT.test(contractType);

/** Contracts this session simulated (Reports lists these instead of the Deriv account's history). */
export const simIds = new Set<number>();

const pending = new Map<number, (r: any) => void>();
let nextReq = 1;

export function listenForSim() {
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || window.parent === window) return;
    handleSimMessage(ev.data);
  });
  postToHost({ type: 'newdtrader:sim-request' });
}

/** A message from the host page (already checked to come from our parent window). */
export function handleSimMessage(data: unknown) {
  const d = data as Record<string, any> | null;
  if (!d || typeof d !== 'object') return;
  if (d.type === 'newdtrader:sim') {
    const balance = Number(d.balance);
    const next: SimState = {
      active: !!d.active,
      showDemo: !!d.showDemo,
      balance: Number.isFinite(balance) ? balance : null,
      currency: typeof d.currency === 'string' ? d.currency : null,
    };
    const prev = useApp.getState().sim;
    if (!prev || prev.active !== next.active || prev.showDemo !== next.showDemo || prev.balance !== next.balance || prev.currency !== next.currency) {
      useApp.setState({ sim: next });
    }
    return;
  }
  if (d.type === 'newdtrader:sim-result' && typeof d.req_id === 'number') {
    const r = pending.get(d.req_id);
    if (r) {
      pending.delete(d.req_id);
      r(d);
    }
  }
}

function ask(msg: Record<string, unknown>, timeoutMs = 8000): Promise<any> {
  const req_id = nextReq++;
  return new Promise((resolve, reject) => {
    const t = window.setTimeout(() => {
      pending.delete(req_id);
      reject(new Error('The simulator did not answer. Reload the page and try again.'));
    }, timeoutMs);
    pending.set(req_id, (r) => {
      window.clearTimeout(t);
      resolve(r);
    });
    postToHost({ ...msg, req_id });
  });
}

const tickSeconds = (symbol: string) => (/^1HZ/.test(symbol) ? 1 : 2);

function durationMs(symbol: string, duration: number, unit: string) {
  if (unit === 't') return Math.max(1, duration) * tickSeconds(symbol) * 1000;
  return Math.max(1, duration) * (UNIT_SECONDS[unit as keyof typeof UNIT_SECONDS] || 1) * 1000;
}

/** Turn a relative barrier ("+0.50") into the price it is struck at. Digits stay as digits. */
function strike(barrier: unknown, contractType: string, spot: number | undefined): string | undefined {
  if (barrier == null || barrier === '') return undefined;
  const s = String(barrier);
  if (/DIGIT/.test(contractType) || spot == null || !/^[+-]/.test(s)) return s;
  return String(+(spot + Number(s)).toFixed(6));
}

export interface SimBuyInput {
  /** The proposal request (contract_type, underlying_symbol, duration, duration_unit, barrier …). */
  req: Record<string, any>;
  stake: number;
  /** Deriv's live payout for this stake, from the quote on screen. */
  payout: number | undefined;
  askPrice: number | undefined;
}

/**
 * Buy through the host's simulator. Resolves like Deriv's `buy` response; the contract then
 * settles in the store after its real duration (Positions, chart markers and Automate all
 * read it from there).
 */
export async function simBuy({ req, stake, payout, askPrice }: SimBuyInput) {
  const st = useApp.getState();
  const contractType = String(req.contract_type || '');
  if (!simSupports(contractType))
    throw new Error('This contract has no fixed payout, so it can’t be simulated. Pick a contract with a payout (Rise/Fall, Higher/Lower, Digits …).');
  const ratio = payout && askPrice ? payout / askPrice : null;
  const symbol = String(req.underlying_symbol || req.symbol || st.symbol);
  const duration = Number(req.duration || 1);
  const unit = String(req.duration_unit || 't');
  const r = await ask({
    type: 'newdtrader:sim-buy',
    stake,
    contract_type: contractType,
    symbol,
    duration,
    duration_unit: unit,
    barrier: req.barrier ?? null,
    payout_ratio: ratio,
    currency: st.currency,
  });
  if (!r?.ok) throw new Error(r?.error || 'Simulated purchase failed');

  const contractId = Number(r.contract_id);
  simIds.add(contractId);
  const now = Math.floor(Date.now() / 1000);
  const spot = st.ticks.at(-1)?.quote;
  const won = !!r.won;
  const profit = Number(r.profit);
  const winPayout = Number(r.win_payout) || (ratio ? +(stake * ratio).toFixed(2) : undefined);
  const ms = durationMs(symbol, duration, unit);
  upsertContract({
    contract_id: contractId,
    contract_type: contractType,
    underlying: symbol,
    display_name: st.symbols.find((x) => x.underlying_symbol === symbol)?.underlying_symbol_name,
    buy_price: stake,
    payout: winPayout,
    profit: 0,
    status: 'open',
    is_sold: 0,
    is_valid_to_sell: 0,
    entry_spot: spot,
    entry_tick_time: now,
    date_start: now,
    date_expiry: now + Math.ceil(ms / 1000),
    barrier: strike(req.barrier, contractType, spot),
    tick_count: unit === 't' ? duration : undefined,
    currency: st.currency,
    transaction_ids: { buy: contractId },
  });

  window.setTimeout(() => {
    const s = useApp.getState();
    const end = Math.floor(Date.now() / 1000);
    const exitSpot = s.ticks.at(-1)?.quote;
    upsertContract({
      contract_id: contractId,
      status: won ? 'won' : 'lost',
      profit,
      is_sold: 1,
      exit_tick: exitSpot,
      exit_tick_time: end,
      transaction_ids: { buy: contractId, sell: contractId + 1 },
    });
    void ask({ type: 'newdtrader:sim-settle', contract_id: contractId }).catch(() => undefined);
    toast({
      tone: won ? 'win' : 'loss',
      title: won ? `Won +${profit.toFixed(2)} ${s.currency}` : `Lost ${profit.toFixed(2)} ${s.currency}`,
      body: symbol,
    });
    postToHost({
      type: 'CONTRACT_UPDATE',
      contract_id: contractId,
      status: won ? 'won' : 'lost',
      profit,
      payout: won ? winPayout : 0,
      buy_transaction_id: contractId,
      sell_transaction_id: contractId + 1,
      // The host replaces its row with this message: send the whole contract, not just the result.
      buy_price: stake,
      sell_price: won ? winPayout : 0,
      contract_type: contractType,
      underlying: symbol,
      display_name: st.symbols.find((x) => x.underlying_symbol === symbol)?.underlying_symbol_name || symbol,
      currency: s.currency,
      date_start: now,
      entry_tick_display_value: spot != null ? String(spot) : undefined,
      entry_tick_time: now,
      exit_tick_display_value: exitSpot != null ? String(exitSpot) : undefined,
      exit_tick_time: end,
    });
  }, ms);

  return {
    buy: {
      contract_id: contractId,
      transaction_id: contractId,
      buy_price: stake,
      balance_after: Number(r.balance_after),
      start_time: now,
      payout: winPayout,
      longcode: `${contractType} on ${symbol}, ${duration}${unit}`,
    },
  };
}
