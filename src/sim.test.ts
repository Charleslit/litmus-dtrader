import { beforeEach, describe, expect, it, vi } from 'vitest';

// Node test env: the store and sim.ts touch a few browser globals while loading.
vi.hoisted(() => {
  const mem = new Map<string, string>();
  const storage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k) };
  const g = globalThis as any;
  g.localStorage = storage;
  g.window = { setTimeout: (...a: any[]) => (globalThis.setTimeout as any)(...a), clearTimeout: (t: any) => globalThis.clearTimeout(t), addEventListener() {}, removeEventListener() {}, parent: {}, localStorage: storage, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  g.document = g.document || { documentElement: { dataset: {}, style: {} }, addEventListener() {} };
});

const sent: any[] = [];
let answer: (m: any) => any = () => null;
vi.mock('./controller', () => ({
  postToHost: (m: any) => {
    sent.push(m);
    const r = answer(m);
    if (r) queueMicrotask(async () => (await import('./sim')).handleSimMessage({ type: 'newdtrader:sim-result', req_id: m.req_id, ...r }));
  },
}));

import { useApp } from './store';
import { handleSimMessage, simActive, simBuy, simPresentsReal } from './sim';

beforeEach(() => {
  sent.length = 0;
  useApp.setState({ sim: null, contracts: {}, ticks: [{ time: 1, quote: 100 } as any], symbol: '1HZ100V', currency: 'USD' });
});

describe('owner simulation bridge (trader side)', () => {
  it('turns on only from the host message, presenting as Real unless the owner shows Demo', () => {
    expect(simActive()).toBe(false);
    handleSimMessage({ type: 'newdtrader:sim', active: true, showDemo: false, balance: 9996.36, currency: 'USD' });
    expect(simActive()).toBe(true);
    expect(simPresentsReal()).toBe(true);
    expect(useApp.getState().sim?.balance).toBe(9996.36);
    handleSimMessage({ type: 'newdtrader:sim', active: true, showDemo: true, balance: 1 });
    expect(simPresentsReal()).toBe(false);
  });

  it("sends the buy to the host with Deriv's quoted odds, then settles after the duration", async () => {
    vi.useFakeTimers();
    answer = (m) => (m.type === 'newdtrader:sim-buy' ? { ok: true, contract_id: 20000000010, won: true, profit: 1.6, win_payout: 3.6, balance_after: 98 } : { ok: true });
    const res = await simBuy({ req: { contract_type: 'PUT', underlying_symbol: '1HZ100V', duration: 5, duration_unit: 't', barrier: '+0.50' }, stake: 2, payout: 3.6, askPrice: 2 });
    expect(sent[0]).toMatchObject({ type: 'newdtrader:sim-buy', stake: 2, contract_type: 'PUT', payout_ratio: 1.8, barrier: '+0.50' });
    expect(res.buy).toMatchObject({ contract_id: 20000000010, buy_price: 2, payout: 3.6, balance_after: 98 });
    const open = useApp.getState().contracts[20000000010];
    expect(open).toMatchObject({ status: 'open', barrier: '100.5', is_valid_to_sell: 0 });
    vi.advanceTimersByTime(5000); // 5 ticks on a 1s index
    expect(useApp.getState().contracts[20000000010]).toMatchObject({ status: 'won', profit: 1.6, is_sold: 1 });
    expect(sent.some((m) => m.type === 'newdtrader:sim-settle' && m.contract_id === 20000000010)).toBe(true);
    const upd = sent.find((m) => m.type === 'CONTRACT_UPDATE');
    // The host replaces its row with this message, so it must carry the whole contract.
    expect(upd).toMatchObject({ profit: 1.6, buy_price: 2, sell_price: 3.6, contract_type: 'PUT', underlying: '1HZ100V', entry_tick_display_value: '100' });
    vi.useRealTimers();
  });

  it('surfaces host refusals and blocks contracts without a fixed payout', async () => {
    answer = () => ({ ok: false, error: 'Insufficient balance. Current balance: 1.00 USD.' });
    await expect(simBuy({ req: { contract_type: 'CALL', duration: 5 }, stake: 2, payout: 3.9, askPrice: 2 })).rejects.toThrow(/Insufficient/);
    await expect(simBuy({ req: { contract_type: 'ACCU' }, stake: 2, payout: undefined, askPrice: 2 })).rejects.toThrow(/fixed payout/);
  });
});
