# Litmus Trader

Our own DTrader, a drop-in replacement for the `derivatives-trader-yzw6.vercel.app` fork that Litmus FX and Subscriber Hub iframe. It's built directly on Deriv's v2 options API (`api.derivws.com`).

```bash
npm install
npm run dev      # http://127.0.0.1:5190
npm test         # unit tests (auth parsing, durations)
npm run build    # dist/ → deploy anywhere static (Vercel, Netlify, nginx)
```

## Auth: what can be injected

The trader takes the first of these that works, then falls back to **public mode**: live chart and live prices, with buying disabled.

| # | How | Example | Notes |
|---|-----|---------|-------|
| 1 | Host `postMessage` `deriv:dtrader:auth` / `newdtrader:auth` | Litmus FX `iframe-wrapper.tsx`, Subscriber Hub `DtraderVaultPage.tsx` | Same payload as the old fork, so hosts need no code change. Uses `otpUrl` first, then `auth.access_token` + `activeAccountId`. Repeated (flooded) messages are deduped, and each OTP is used once. |
| 2 | `#ws_url=` / `#otp_url=` | `/#ws_url=wss%3A%2F%2Fapi.derivws.com%2F…%3Fotp%3D…` | A pre-minted one-time trading socket. Reconnecting needs a token or the host. |
| 3 | `#token=` (+ `account_id`, `app_id`) | `/#app_id=97996&token=ory_at_…&account_id=CR123` | Lists the accounts, mints a fresh OTP on every (re)connect, and the account switcher works. |
| 4 | `?app_id=` | `/?app_id=<oauth client id>` | **Log in** runs OAuth2 PKCE against `auth.deriv.com`. The page URL must be a registered redirect URI for that client. |
| 5 | Manual | **Log in / Connect** button | Paste an app ID, token or WebSocket URL. Useful for testing. |

Secrets are read from the URL **hash** (never sent to any server) or the query, and stripped from the address bar immediately. The token stays in `sessionStorage` only, so it's gone when the tab closes.

**Legacy `a1-…` API tokens no longer work.** Deriv's v2 REST answers `401 Invalid token format`, and every legacy `websockets/v3` host refuses connections (checked 2026‑11‑11). The trader detects them and tells the user to log in with Deriv. This is also why Subscriber Hub's vault DTrader links fail with `OTP request failed`: the vault holds `a1-` tokens.

Other launch params: `symbol` (default `1HZ100V`), `trade_type` (`rise_fall`, `higher_lower`, `touch`, `accumulator`, `multiplier`, `turbos`, `vanillas`, `matches_differs`, `over_under`, `even_odd`; the old fork names also work), `theme=light|dark`.

## Events sent to the host

`deriv:dtrader:ready` and `deriv:dtrader:request-auth` (on load, and when a session needs re-auth), `TRADE_PLACED` (on buy), `CONTRACT_UPDATE` (on settle). The field names match what Litmus FX's `iframe-wrapper.tsx` already reads.

## Switching hosts over

- **Litmus FX:** `src/pages/dtrader/dtrader.tsx`, change `DTRADER_BASE_URL` to the deployed URL.
- **Subscriber Hub:** set env `DTRADER_IFRAME_ORIGIN` to the deployed URL (`src/utils/dtraderLink.ts`).

## Dev pages

- `/host-test.html`: simulates a host page; sends the bridge payload and logs the trader's events.
- `/mobile-preview.html`: 390px light and dark previews side by side.

## Layout

```
src/lib/config.ts      launch params, token classification, bridge parsing (tested)
src/lib/session.ts     REST accounts + OTP minting, OAuth2 PKCE
src/lib/derivWs.ts     WebSocket client: req_id correlation, streams, reconnect + re-subscribe
src/lib/tradeTypes.ts  trade-type catalogue, duration limits from contracts_for (tested)
src/controller.ts      credentials → socket; balance/portfolio/contract streams; host bridge
src/hooks.ts           market data, live proposals, buy/sell
src/components/        TopBar, MarketPicker, Chart, TradePanel, Positions
```
