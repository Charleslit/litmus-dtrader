/**
 * Turns whatever the host injected into a live trading socket.
 *
 *   ws_url            -> use directly (one-shot; reconnect needs token)
 *   token (+account)  -> REST: list accounts, mint OTP url per connect
 *   app_id only       -> OAuth2 PKCE "Log in with Deriv", then as above
 *   nothing           -> public (view + prices only)
 */
import { classifyToken } from './config';

export const REST_BASE = 'https://api.derivws.com';
export const AUTH_BASE = 'https://auth.deriv.com';

export interface OptionsAccount {
  account_id: string;
  currency: string;
  account_type: 'demo' | 'real' | string;
  balance?: number;
}

export class AuthError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

function headers(token: string, appId: string | null): HeadersInit {
  const h: Record<string, string> = {
    Authorization: token.toLowerCase().startsWith('bearer ') ? token : `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  if (appId) h['Deriv-App-ID'] = appId;
  return h;
}

async function readError(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const j = JSON.parse(text);
    return j?.errors?.[0]?.message || j?.error?.message || j?.message || text || res.statusText;
  } catch {
    return text.trim() || res.statusText;
  }
}

export function explainTokenProblem(token: string): string | null {
  if (classifyToken(token) === 'legacy') {
    return 'This is a legacy Deriv API token (a1-…). Deriv\'s trading API now only accepts OAuth tokens — log in with Deriv instead.';
  }
  return null;
}

function requirePatApp(token: string, appId: string | null) {
  if (classifyToken(token) === 'pat' && !appId) {
    throw new AuthError('Personal access tokens (pat_…) also need the PAT app\'s App ID — add it in the App ID field or as app_id.', 401);
  }
}

export async function listAccounts(token: string, appId: string | null): Promise<OptionsAccount[]> {
  const legacy = explainTokenProblem(token);
  if (legacy) throw new AuthError(legacy, 401);
  requirePatApp(token, appId);
  const res = await fetch(`${REST_BASE}/trading/v1/options/accounts`, { headers: headers(token, appId) });
  if (!res.ok) throw new AuthError(`Accounts request failed (${res.status}): ${await readError(res)}`, res.status);
  const j = await res.json();
  const list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.data?.accounts) ? j.data.accounts : [];
  return list.map((a) => ({
    account_id: String(a.account_id ?? a.id ?? a.loginid),
    currency: a.currency || 'USD',
    account_type: a.account_type || (/^(VR|DOT)/.test(String(a.account_id)) ? 'demo' : 'real'),
    balance: a.balance != null ? Number(a.balance) : undefined,
  }));
}

export async function mintOtpUrl(token: string, accountId: string, appId: string | null): Promise<string> {
  const legacy = explainTokenProblem(token);
  if (legacy) throw new AuthError(legacy, 401);
  requirePatApp(token, appId);
  const res = await fetch(`${REST_BASE}/trading/v1/options/accounts/${encodeURIComponent(accountId)}/otp`, {
    method: 'POST',
    headers: headers(token, appId),
  });
  if (!res.ok) throw new AuthError(`OTP request failed (${res.status}): ${await readError(res)}`, res.status);
  const j = await res.json();
  const url = j?.data?.url;
  if (typeof url !== 'string' || !url) throw new AuthError('OTP response had no url');
  return url;
}

// ---------------------------------------------------------------- OAuth2 PKCE

const b64url = (buf: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(buf as ArrayBuffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

function randomString(bytes = 32) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return b64url(a);
}

export function redirectUri() {
  return `${window.location.origin}${window.location.pathname}`;
}

export async function startOAuthLogin(clientId: string) {
  const verifier = randomString(48);
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = randomString(16);
  sessionStorage.setItem('ldt_pkce', JSON.stringify({ verifier, state, clientId }));
  const url = new URL(`${AUTH_BASE}/oauth2/auth`);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('scope', 'trade');
  url.searchParams.set('state', state);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  window.location.assign(url.toString());
}

/** If we are on the OAuth redirect, exchange the code. Returns token + client id. */
export async function completeOAuthIfReturning(): Promise<{ token: string; appId: string } | null> {
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  if (!code) return null;
  const saved = JSON.parse(sessionStorage.getItem('ldt_pkce') || 'null');
  sessionStorage.removeItem('ldt_pkce');
  // Clean the address bar whatever happens next.
  const clean = new URL(window.location.href);
  ['code', 'state', 'scope', 'error', 'error_description'].forEach((k) => clean.searchParams.delete(k));
  window.history.replaceState(null, '', clean.toString());
  if (!saved?.verifier) throw new AuthError('Login session expired — please log in again.');
  if (saved.state && params.get('state') !== saved.state) throw new AuthError('Login state mismatch — please log in again.');
  const res = await fetch(`${AUTH_BASE}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: saved.clientId,
      code,
      redirect_uri: redirectUri(),
      code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) throw new AuthError(`Token exchange failed: ${await readError(res)}`, res.status);
  const j = await res.json();
  if (!j.access_token) throw new AuthError('Token exchange returned no access token');
  return { token: j.access_token, appId: saved.clientId };
}
