/**
 * Launch configuration: everything the host page can inject.
 *
 * Accepted from the URL hash (preferred, never sent to servers) or query:
 *   app_id | client_id   OAuth client used for "Log in with Deriv" and REST calls
 *   token                v2 OAuth access token (ory_at_...). Legacy a1- tokens are
 *                        rejected by Deriv's v2 API, so they are flagged, not used.
 *   account_id | acct    options account to trade on (else the first / active one)
 *   ws_url | otp_url     a pre-minted one-time trading WebSocket URL
 *   symbol, trade_type, theme (light|dark), lang
 *
 * Secrets (token, ws_url) are stripped from the address bar right after reading.
 */

export type ThemeName = 'light' | 'dark';

export interface LaunchConfig {
  appId: string | null;
  token: string | null;
  accountId: string | null;
  wsUrl: string | null;
  symbol: string;
  tradeType: string;
  theme: ThemeName | null;
  embedded: boolean;
  /** on (default) | off (hide Automate) | demo (Automate only on demo accounts). */
  automate: 'on' | 'off' | 'demo';
  /** Contract types the app owner switched off (platform strategy settings). */
  disabledContracts: string[];
  /** App ID sent with personal access tokens (Deriv-App-ID). */
  patAppId: string;
}

const SECRET_KEYS = ['token', 'access_token', 'ws_url', 'otp_url', 'otp'];

export const DEFAULT_SYMBOL = '1HZ100V';
/** Our shared PAT app (developers dashboard → "test pat", type PAT). App IDs are public. */
export const DEFAULT_PAT_APP_ID: string =
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_PAT_APP_ID) || '34WL2YyA2nN9JuzcELPZT';
export const DEFAULT_TRADE_TYPE = 'rise_fall';

function pick(params: URLSearchParams[], ...keys: string[]): string | null {
  for (const p of params) {
    for (const k of keys) {
      const v = p.get(k);
      if (v && v.trim()) return v.trim();
    }
  }
  return null;
}

export function parseLaunchConfig(href: string, isEmbedded = false): LaunchConfig {
  const url = new URL(href);
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  const query = url.searchParams;
  const both = [hash, query];
  const theme = pick(both, 'theme');
  return {
    appId: pick(both, 'app_id', 'client_id', 'appid'),
    token: pick(both, 'token', 'access_token'),
    accountId: pick(both, 'account_id', 'acct', 'loginid'),
    wsUrl: pick(both, 'ws_url', 'otp_url'),
    symbol: pick(both, 'symbol') || DEFAULT_SYMBOL,
    tradeType: pick(both, 'trade_type') || DEFAULT_TRADE_TYPE,
    theme: theme === 'dark' || theme === 'light' ? theme : null,
    embedded: isEmbedded,
    automate: parseAutomate(pick(both, 'automate')),
    disabledContracts: splitList(pick(both, 'strategies_off', 'disabled_strategies')),
    patAppId: pick(both, 'pat_app', 'pat_app_id') || DEFAULT_PAT_APP_ID,
  };
}

export function parseAutomate(v: unknown): 'on' | 'off' | 'demo' {
  const s = String(v ?? '').toLowerCase();
  return s === 'off' || s === 'false' || s === '0' ? 'off' : s === 'demo' ? 'demo' : 'on';
}

export function splitList(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  return String(v ?? '').split(/[\s,]+/).map((x) => x.trim().toUpperCase()).filter(Boolean);
}

/** Returns the same URL without secret params (for history.replaceState). */
export function stripSecrets(href: string): string {
  const url = new URL(href);
  SECRET_KEYS.forEach((k) => url.searchParams.delete(k));
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''));
  SECRET_KEYS.forEach((k) => hash.delete(k));
  const h = hash.toString();
  url.hash = h ? `#${h}` : '';
  return url.toString();
}

export type TokenKind = 'oauth' | 'pat' | 'legacy' | 'unknown';

/** Deriv v2 REST answers "Invalid token format" (401) for legacy a1- API tokens. */
export function classifyToken(token: string | null | undefined): TokenKind {
  const t = String(token || '').replace(/^bearer\s+/i, '');
  if (!t) return 'unknown';
  if (/^a1-/i.test(t)) return 'legacy';
  // Personal Access Token: works on REST/OTP only with the PAT app's ID in Deriv-App-ID.
  if (/^pat_/i.test(t)) return 'pat';
  if (/^ory_(at|rt)_/i.test(t) || t.split('.').length === 3) return 'oauth';
  return 'unknown';
}

export function isDemoAccount(id: string | null | undefined): boolean {
  return /^(VR|DOT|VRT)/i.test(String(id || ''));
}

/**
 * Host bridge payload (Litmus FX iframe-wrapper / Subscriber Hub DtraderVaultPage).
 * Kept wire-compatible with the previous fork so hosts need no change.
 */
export interface BridgeAuth {
  token: string | null;
  accountId: string | null;
  wsUrl: string | null;
  appId: string | null;
  accounts: { account_id: string; currency: string; account_type: string }[];
  automate?: 'on' | 'off' | 'demo';
  disabledContracts?: string[];
}

export function parseBridgeMessage(data: unknown): BridgeAuth | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, any>;
  if (d.type !== 'deriv:dtrader:auth' && d.type !== 'newdtrader:auth') return null;
  const token = typeof d.auth?.access_token === 'string' ? d.auth.access_token : null;
  const wsUrl = typeof d.otpUrl === 'string' && d.otpUrl ? d.otpUrl : null;
  if (!token && !wsUrl) return null;
  return {
    token,
    wsUrl,
    accountId: typeof d.activeAccountId === 'string' ? d.activeAccountId : null,
    appId: d.clientId != null ? String(d.clientId) : null,
    accounts: Array.isArray(d.accounts) ? d.accounts : [],
    automate: d.automate != null ? parseAutomate(d.automate) : undefined,
    disabledContracts: d.disabledStrategies != null ? splitList(d.disabledStrategies) : undefined,
  };
}
