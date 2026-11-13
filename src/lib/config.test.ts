import { describe, it, expect } from 'vitest';
import { parseLaunchConfig, stripSecrets, classifyToken, parseBridgeMessage } from './config';
import { durationLimits, clampDuration, resolveTradeTypeId } from './tradeTypes';

describe('launch config', () => {
  it('reads app id + token from the hash, other params from the query', () => {
    const c = parseLaunchConfig('https://t.example/?symbol=R_100&trade_type=accumulator#app_id=97996&token=ory_at_x&account_id=CR1');
    expect(c).toMatchObject({ appId: '97996', token: 'ory_at_x', accountId: 'CR1', symbol: 'R_100', tradeType: 'accumulator' });
  });
  it('uses our shared PAT app unless the host overrides it', () => {
    expect(parseLaunchConfig('https://t.example/').patAppId).toBe('34WL2YyA2nN9JuzcELPZT');
    expect(parseLaunchConfig('https://t.example/?pat_app=MYPATAPP').patAppId).toBe('MYPATAPP');
  });
  it('accepts client_id / otp_url aliases and defaults', () => {
    const c = parseLaunchConfig('https://t.example/?client_id=abc&otp_url=wss%3A%2F%2Fx%3Fotp%3D1');
    expect(c.appId).toBe('abc');
    expect(c.wsUrl).toBe('wss://x?otp=1');
    expect(c.symbol).toBe('1HZ100V');
  });
  it('strips secrets but keeps the rest', () => {
    const out = stripSecrets('https://t.example/?symbol=R_10&token=abc#app_id=1&ws_url=wss%3A%2F%2Fx');
    expect(out).toBe('https://t.example/?symbol=R_10#app_id=1');
  });
});

describe('token classification', () => {
  it('flags legacy a1- tokens (rejected by v2 REST)', () => {
    expect(classifyToken('a1-abcdef')).toBe('legacy');
    expect(classifyToken('pat_0123abcd')).toBe('pat');
    expect(classifyToken('Bearer ory_at_123')).toBe('oauth');
    expect(classifyToken('aaa.bbb.ccc')).toBe('oauth');
    expect(classifyToken('')).toBe('unknown');
  });
});

describe('host bridge', () => {
  it('parses the Litmus FX / Subscriber Hub payload', () => {
    const b = parseBridgeMessage({
      type: 'deriv:dtrader:auth', version: 'v2', auth: { access_token: 'ory_at_q' }, activeAccountId: 'CR9',
      accounts: [{ account_id: 'CR9', currency: 'USD', account_type: 'real' }], otpUrl: 'wss://x?otp=1', clientId: 97996,
    });
    expect(b).toMatchObject({ token: 'ory_at_q', accountId: 'CR9', wsUrl: 'wss://x?otp=1', appId: '97996' });
  });
  it('ignores unrelated or empty messages', () => {
    expect(parseBridgeMessage({ type: 'other' })).toBeNull();
    expect(parseBridgeMessage({ type: 'newdtrader:auth', otpUrl: '' })).toBeNull();
    expect(parseBridgeMessage('hi')).toBeNull();
  });
});

describe('durations', () => {
  const rows = [
    { expiry_type: 'tick', min_contract_duration: '5t', max_contract_duration: '10t' },
    { expiry_type: 'intraday', min_contract_duration: '2m', max_contract_duration: '1d' },
  ];
  it('derives limits from contracts_for', () => {
    expect(durationLimits(rows)).toEqual({ ticks: { min: 5, max: 10 }, time: { min: 120, max: 86400 } });
  });
  it('clamps into range', () => {
    const lim = durationLimits(rows);
    expect(clampDuration(1, 't', lim)).toEqual({ n: 5, u: 't' });
    expect(clampDuration(30, 's', lim)).toEqual({ n: 120, u: 's' });
    expect(clampDuration(3, 'm', lim)).toEqual({ n: 3, u: 'm' });
    expect(clampDuration(5, 't', { time: { min: 60, max: 3600 } })).toEqual({ n: 1, u: 'm' });
  });
  it('maps old fork trade_type values', () => {
    expect(resolveTradeTypeId('accumulator')).toBe('accumulator');
    expect(resolveTradeTypeId('multipliers')).toBe('multiplier');
    expect(resolveTradeTypeId('nope')).toBe('rise_fall');
  });
});
