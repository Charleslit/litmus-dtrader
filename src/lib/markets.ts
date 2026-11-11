export interface ActiveSymbol {
  underlying_symbol: string;
  underlying_symbol_name: string;
  market: string;
  submarket: string;
  subgroup?: string;
  pip_size: number;
  exchange_is_open: number;
  is_trading_suspended: number;
}

export const MARKET_TABS: { id: string; label: string; markets: string[] }[] = [
  { id: 'derived', label: 'Derived', markets: ['synthetic_index'] },
  { id: 'forex', label: 'Forex', markets: ['forex'] },
  { id: 'stocks', label: 'Stocks & indices', markets: ['indices', 'stocks'] },
  { id: 'commodities', label: 'Commodities', markets: ['commodities'] },
  { id: 'crypto', label: 'Crypto', markets: ['cryptocurrency'] },
];

const SUBMARKET_LABEL: Record<string, string> = {
  random_index: 'Volatility indices',
  crash_index: 'Crash/Boom indices',
  jump_index: 'Jump indices',
  step_index: 'Step indices',
  range_break: 'Range break indices',
  random_daily: 'Daily reset indices',
  major_pairs: 'Major pairs',
  minor_pairs: 'Minor pairs',
  smart_fx: 'Basket indices',
  forex_basket: 'Forex basket',
  commodity_basket: 'Commodities basket',
  metals: 'Metals',
  energy: 'Energy',
  americas_OTC: 'American indices',
  europe_OTC: 'European indices',
  asia_oceania_OTC: 'Asian indices',
  non_stable_coin: 'Cryptocurrencies',
};

export function submarketLabel(id: string) {
  return SUBMARKET_LABEL[id] || id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Short badge text for the symbol icon (e.g. "100", "1s", "EUR"). */
export function symbolBadge(s: ActiveSymbol): string {
  const sym = s.underlying_symbol;
  let m = /^1HZ(\d+)V$/.exec(sym);
  if (m) return m[1];
  m = /^R_(\d+)$/.exec(sym);
  if (m) return m[1];
  m = /^(BOOM|CRASH)(\d+)/.exec(sym);
  if (m) return m[2];
  if (sym.startsWith('frx')) return sym.slice(3, 6);
  if (sym.startsWith('cry')) return sym.slice(3, 6);
  return sym.replace(/[^A-Z0-9]/gi, '').slice(0, 3).toUpperCase();
}

export function isOneSecond(sym: string) {
  return /^1HZ/.test(sym);
}

export function lastDigit(quote: number, pip: number) {
  const s = quote.toFixed(pip);
  return Number(s[s.length - 1]);
}

export function pipDecimals(pip: number | undefined) {
  if (pip == null) return 2;
  if (pip >= 1) return Math.round(pip); // v2 returns decimals count directly
  return Math.max(0, Math.round(-Math.log10(pip)));
}
