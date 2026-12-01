import { useEffect, useRef, useState } from 'react';
import { useApp, setParams, toast, type ProposalView } from './store';
import { TRADE_TYPE_BY_ID, durationLimits, clampDuration, type TradeTypeDef } from './lib/tradeTypes';
import { postToHost, watchContract } from './controller';
import { DerivApiError } from './lib/derivWs';
import { simActive, simBuy } from './sim';

const MAX_TICKS = 1500;

/** Active symbols, live ticks + history, contracts_for — bound to the current socket. */
export function useMarketData() {
  const api = useApp((s) => s.api);
  const status = useApp((s) => s.status);
  const symbol = useApp((s) => s.symbol);

  useEffect(() => {
    if (!api || status !== 'open') return;
    api
      .send({ active_symbols: 'brief' })
      .then((m: any) => useApp.setState({ symbols: m.active_symbols || [] }))
      .catch(() => undefined);
  }, [api, status]);

  useEffect(() => {
    if (!api || status !== 'open') return;
    useApp.setState({ ticks: [] });
    const stop = api.subscribe(
      { ticks_history: symbol, count: 1000, end: 'latest', style: 'ticks' },
      (m) => {
        if (m.msg_type === 'history') {
          const { prices, times } = m.history;
          const dedup: { time: number; quote: number }[] = [];
          for (let i = 0; i < times.length; i++) {
            const pt = { time: times[i], quote: prices[i] };
            const prev = dedup[dedup.length - 1];
            if (prev && prev.time === pt.time) dedup[dedup.length - 1] = pt;
            else if (!prev || pt.time > prev.time) dedup.push(pt);
          }
          useApp.setState({
            pip: m.pip_size ?? useApp.getState().pip,
            ticks: dedup,
          });
        } else if (m.msg_type === 'tick' && m.tick?.symbol === symbol) {
          const t = { time: m.tick.epoch, quote: m.tick.quote };
          useApp.setState((s) => {
            const last = s.ticks[s.ticks.length - 1];
            if (last && last.time > t.time) return {};
            if (last && last.time === t.time) {
              if (last.quote === t.quote && (m.tick.pip_size == null || m.tick.pip_size === s.pip)) return {};
              const next = s.ticks.slice();
              next[next.length - 1] = t;
              return { ticks: next, pip: m.tick.pip_size ?? s.pip };
            }
            const next = s.ticks.length >= MAX_TICKS ? s.ticks.slice(-MAX_TICKS + 1) : s.ticks.slice();
            next.push(t);
            return { ticks: next, pip: m.tick.pip_size ?? s.pip };
          });
        }
      },
      (e) => toast({ tone: 'error', title: 'Price stream error', body: e.message }),
    );
    return stop;
  }, [api, status, symbol]);

  useEffect(() => {
    if (!api || status !== 'open') return;
    useApp.setState({ contractsFor: [] });
    api
      .send({ contracts_for: symbol })
      .then((m: any) => useApp.setState({ contractsFor: m.contracts_for?.available || [] }))
      .catch(() => undefined);
  }, [api, status, symbol]);
}

export function useTradeType(): TradeTypeDef {
  const id = useApp((s) => s.tradeTypeId);
  return TRADE_TYPE_BY_ID[id] || TRADE_TYPE_BY_ID.rise_fall;
}

/** contracts_for rows for a trade type's first side. */
export function useContractRows(tt: TradeTypeDef) {
  const rows = useApp((s) => s.contractsFor);
  return rows.filter((r) => r.contract_type === tt.sides[0].contractType);
}

/** Trade types this symbol actually offers. */
export function useOfferedTypes(): Set<string> {
  const rows = useApp((s) => s.contractsFor);
  const types = new Set(rows.map((r) => r.contract_type));
  return new Set(
    Object.values(TRADE_TYPE_BY_ID)
      .filter((t) => t.sides.every((sd) => types.has(sd.contractType)))
      .map((t) => t.id),
  );
}

const liveKey = () => {
  const s = useApp.getState();
  return `${s.symbol}|${s.tradeTypeId}`;
};
function setLive(patch: { payoutChoices?: number[]; stakeMin?: number; stakeMax?: number }) {
  const key = liveKey();
  useApp.setState((s) => ({ live: { ...(s.live?.key === key ? s.live : {}), ...patch, key } }));
}

/** Payout-per-point choices: Deriv's live list for the current stake, else contracts_for's. */
export function usePayoutChoices(): number[] {
  const tt = useTradeType();
  const rows = useContractRows(tt);
  const live = useApp((s) => (s.live?.key === `${s.symbol}|${s.tradeTypeId}` ? s.live.payoutChoices : undefined));
  return live?.length ? live : (rows[0]?.payout_choices || []).map(Number);
}

/** Stake limits Deriv reported for this market + trade type (null until it has said). */
export function useStakeLimits(): { min: number | null; max: number | null } {
  const live = useApp((s) => (s.live?.key === `${s.symbol}|${s.tradeTypeId}` ? s.live : null));
  const proposals = useApp((s) => s.proposals);
  const v = Object.values(proposals).find((x) => x.validation?.stake);
  const min = Number(v?.validation?.stake?.min ?? live?.stakeMin);
  const max = Number(v?.validation?.stake?.max ?? live?.stakeMax);
  return { min: Number.isFinite(min) && min > 0 ? min : null, max: Number.isFinite(max) && max > 0 ? max : null };
}

/** Keeps params valid for the selected trade type + symbol. */
export function useParamGuards() {
  const tt = useTradeType();
  const rows = useContractRows(tt);
  const pppChoices = usePayoutChoices();
  const params = useApp((s) => s.params);
  useEffect(() => {
    if (!rows.length) return;
    const patch: Record<string, any> = {};
    if (tt.duration) {
      const c = clampDuration(params.duration, params.durationUnit, durationLimits(rows));
      if (c.n !== params.duration || c.u !== params.durationUnit) {
        patch.duration = c.n;
        patch.durationUnit = c.u;
      }
    }
    if (tt.barrier === 'digit') {
      const range: number[] | undefined = rows[0]?.last_digit_range;
      const other = useApp.getState().contractsFor.find((r) => r.contract_type === tt.sides[1]?.contractType)?.last_digit_range;
      const allowed = range && other ? range.filter((d: number) => other.includes(d)) : range;
      if (allowed?.length && !allowed.includes(params.digit)) patch.digit = allowed[Math.floor(allowed.length / 2)];
    }
    if (tt.barrier === 'choices') {
      const unit = params.durationUnit === 't' ? 'tick' : 'intraday';
      const row = rows.find((r) => r.expiry_type === unit) || rows[0];
      const choices: string[] = row?.barrier_choices || [];
      if (choices.length && !choices.includes(params.barrierChoice)) patch.barrierChoice = row.barrier || choices[Math.floor(choices.length / 2)];
    }
    if (tt.barrier === 'offset') {
      const unit = params.durationUnit === 't' ? 'tick' : 'intraday';
      const row = rows.find((r) => r.expiry_type === unit);
      if (row?.barrier && !params.barrierOffset) patch.barrierOffset = row.barrier;
    }
    if (tt.barrier === 'payout_per_point') {
      const ch = pppChoices;
      if (ch.length && !ch.includes(params.payoutPerPoint)) patch.payoutPerPoint = ch[Math.floor(ch.length / 2)];
    }
    if (tt.multiplier) {
      const range: number[] | undefined = rows[0]?.multiplier_range;
      if (range?.length && !range.includes(params.multiplier)) patch.multiplier = range[0];
    }
    if (tt.growthRate) {
      const range: number[] | undefined = rows[0]?.growth_rate_range;
      if (range?.length && !range.includes(params.growthRate)) patch.growthRate = range[Math.min(2, range.length - 1)];
    }
    if (Object.keys(patch).length) setParams(patch);
  }, [tt, rows, params]);
}

export function buildProposal(tt: TradeTypeDef, sideKey: string): Record<string, any> {
  const s = useApp.getState();
  const p = s.params;
  const side = tt.sides.find((x) => x.key === sideKey)!;
  const req: Record<string, any> = {
    proposal: 1,
    amount: p.stake,
    basis: 'stake',
    contract_type: tt.allowEquals && p.allowEquals && side.equalsType ? side.equalsType : side.contractType,
    currency: s.currency || 'USD',
    underlying_symbol: s.symbol,
  };
  if (tt.duration) {
    req.duration = p.duration;
    req.duration_unit = p.durationUnit;
  }
  if (tt.barrier === 'digit') req.barrier = String(p.digit);
  if (tt.barrier === 'offset') req.barrier = p.barrierOffset;
  if (tt.barrier === 'choices' && p.barrierChoice) {
    req.barrier = p.barrierChoice;
  }
  if (tt.barrier === 'payout_per_point' && p.payoutPerPoint) req.payout_per_point = p.payoutPerPoint;
  if (tt.growthRate) req.growth_rate = p.growthRate;
  if (tt.multiplier) req.multiplier = p.multiplier;
  const lo: Record<string, number> = {};
  if (tt.takeProfit && p.tpOn && p.tp > 0) lo.take_profit = p.tp;
  if (tt.stopLoss && p.slOn && p.sl > 0) lo.stop_loss = p.sl;
  if (Object.keys(lo).length) req.limit_order = lo;
  return req;
}

/** Live proposals for every side of the current trade type (debounced). */
export function useProposals(nonce: number) {
  const api = useApp((s) => s.api);
  const status = useApp((s) => s.status);
  const symbol = useApp((s) => s.symbol);
  const currency = useApp((s) => s.currency);
  const params = useApp((s) => s.params);
  const tt = useTradeType();
  const ready = useApp((s) => s.contractsFor.length > 0);

  useEffect(() => {
    if (!api || status !== 'open' || !ready) return;
    useApp.setState({ proposals: {} });
    let stops: (() => void)[] = [];
    // Barrier lists (turbos/vanillas) drift with spot; keep the user's chosen position.
    const unit = params.durationUnit === 't' ? 'tick' : 'intraday';
    const rows = useApp.getState().contractsFor.filter((r) => r.contract_type === tt.sides[0].contractType);
    const rowChoices: string[] = (rows.find((r) => r.expiry_type === unit) || rows[0])?.barrier_choices || [];
    const choiceIdx = Math.max(0, rowChoices.indexOf(params.barrierChoice));

    const start = (side: TradeTypeDef['sides'][number], barrier?: string, retried = false): (() => void) => {
      const req = buildProposal(tt, side.key);
      if (barrier) req.barrier = barrier;
      let inner: (() => void) | null = null;
      const stop = api.subscribe(
          req,
          (m) => {
            const pr = m.proposal;
            if (!pr) return;
            const view: ProposalView = {
              id: pr.id,
              askPrice: Number(pr.ask_price),
              payout: Number(pr.payout),
              longcode: pr.longcode,
              details: pr.contract_details,
              commission: pr.commission,
              validation: pr.validation_params,
            };
            const pc = Array.isArray(pr.payout_choices) ? pr.payout_choices.map(Number).filter((n: number) => n > 0) : [];
            const vs = pr.validation_params?.stake;
            if (pc.length || vs) setLive({ ...(pc.length ? { payoutChoices: pc } : {}), ...(vs ? { stakeMin: Number(vs.min), stakeMax: Number(vs.max) } : {}) });
            useApp.setState((s) => ({ proposals: { ...s.proposals, [side.key]: view } }));
          },
          (e) => {
            // Turbos: this stake allows a different payout-per-point list. Take Deriv's list and
            // keep the same position in it (params change → proposals re-run).
            const ppp: number[] | undefined = e.details?.payout_per_point_choices;
            if (tt.barrier === 'payout_per_point' && ppp?.length) {
              const list = ppp.map(Number);
              const s = useApp.getState();
              const old = s.live?.key === liveKey() && s.live.payoutChoices?.length ? s.live.payoutChoices : list;
              const idx = Math.max(0, old.indexOf(s.params.payoutPerPoint));
              setLive({ payoutChoices: list });
              if (!list.includes(s.params.payoutPerPoint)) {
                setParams({ payoutPerPoint: list[Math.min(idx, list.length - 1)] });
                return;
              }
            }
            // Stake below Deriv's minimum: remember the real minimum Deriv quoted.
            const least = /at least (\d+(?:\.\d+)?)/.exec(String(e.message || ''));
            if (e.details?.field === 'amount' && least) setLive({ stakeMin: Number(least[1]) });
            const fresh: string[] | undefined = e.details?.barrier_choices;
            if (!retried && tt.barrier === 'choices' && fresh?.length) {
              inner = start(side, fresh[Math.min(choiceIdx, fresh.length - 1)], true);
              return;
            }
            useApp.setState((s) => ({ proposals: { ...s.proposals, [side.key]: { error: e.message } } }));
          },
        );
      return () => {
        stop();
        inner?.();
      };
    };
    const timer = window.setTimeout(() => {
      stops = tt.sides.map((side) => start(side));
    }, 250);
    return () => {
      window.clearTimeout(timer);
      stops.forEach((f) => f());
    };
  }, [api, status, symbol, currency, params, tt, ready, nonce]);
}

/** Buy the current proposal for a side. Returns after the buy is acknowledged. */
export function useBuy() {
  const [nonce, setNonce] = useState(0);
  const tt = useTradeType();
  const lastBuy = useRef<{ side: string } | null>(null);

  const buy = async (sideKey: string) => {
    const s = useApp.getState();
    if (s.mode !== 'authed' || !s.api) {
      toast({ tone: 'info', title: 'Log in to trade', body: 'Prices are live, but buying needs a Deriv account.' });
      return;
    }
    const pv = s.proposals[sideKey];
    if (!pv?.id) return;
    useApp.setState({ buying: sideKey });
    try {
      // Owner simulation: the host's simulator settles it (Deriv's live quote, simulated result).
      const simulated = simActive();
      const res: any = simulated
        ? await simBuy({ req: buildProposal(tt, sideKey), stake: pv.askPrice ?? s.params.stake, payout: pv.payout, askPrice: pv.askPrice })
        : await s.api.send({ buy: pv.id, price: Math.max(pv.askPrice ?? s.params.stake, s.params.stake) });
      const b = res.buy;
      lastBuy.current = { side: sideKey };
      if (!simulated) watchContract(s.api, b.contract_id);
      if (typeof b.balance_after === 'number') useApp.setState({ balance: b.balance_after });
      const side = tt.sides.find((x) => x.key === sideKey)!;
      toast({ tone: 'info', title: `${side.label} · ${Number(b.buy_price).toFixed(2)} ${s.currency}`, body: b.longcode }, 3000);
      postToHost({
        type: 'TRADE_PLACED',
        contract_id: b.contract_id,
        transaction_id: b.transaction_id,
        buy_price: Number(b.buy_price),
        currency: s.currency,
        contract_type: buildProposal(tt, sideKey).contract_type,
        underlying: s.symbol,
        symbol: s.symbol,
        date_start: b.start_time,
        status: 'open',
      });
    } catch (e: any) {
      const msg = e instanceof DerivApiError ? e.message : e?.message || 'Purchase failed';
      toast({ tone: 'error', title: 'Purchase failed', body: msg }, 6000);
    } finally {
      useApp.setState({ buying: null });
      // A proposal id is single-use: restart the price streams.
      setNonce((n) => n + 1);
    }
  };
  return { buy, nonce, lastSide: lastBuy.current?.side };
}

export async function sellContract(contractId: number) {
  const api = useApp.getState().api;
  if (!api) return;
  try {
    await api.send({ sell: contractId, price: 0 });
  } catch (e: any) {
    toast({ tone: 'error', title: 'Could not close', body: e?.message });
  }
}

export async function quickBuyFromProposal(tt: TradeTypeDef, sideKey: string): Promise<boolean> {
  const s = useApp.getState();
  if (s.mode !== 'authed' || !s.api) {
    toast({ tone: 'info', title: 'Log in to trade', body: 'Log in to place one-click orders.' });
    return false;
  }
  const pv = s.proposals[sideKey];
  if (!pv?.id) {
    toast({ tone: 'error', title: 'Quote loading…' });
    return false;
  }
  useApp.setState({ buying: sideKey });
  try {
    const simulated = simActive();
    const res: any = simulated
      ? await simBuy({ req: buildProposal(tt, sideKey), stake: pv.askPrice ?? s.params.stake, payout: pv.payout, askPrice: pv.askPrice })
      : await s.api.send({ buy: pv.id, price: Math.max(pv.askPrice ?? s.params.stake, s.params.stake) });
    const b = res.buy;
    if (!simulated) watchContract(s.api, b.contract_id);
    if (typeof b.balance_after === 'number') useApp.setState({ balance: b.balance_after });
    const side = tt.sides.find((x) => x.key === sideKey)!;
    toast({ tone: 'info', title: `${side.label} · ${Number(b.buy_price).toFixed(2)} ${s.currency}` }, 2600);
    postToHost({
      type: 'TRADE_PLACED',
      contract_id: b.contract_id,
      transaction_id: b.transaction_id,
      buy_price: Number(b.buy_price),
      currency: s.currency,
      contract_type: buildProposal(tt, sideKey).contract_type,
      underlying: s.symbol,
      symbol: s.symbol,
      date_start: b.start_time,
      status: 'open',
    });
    return true;
  } catch (e: any) {
    const msg = e instanceof DerivApiError ? e.message : e?.message || 'Purchase failed';
    toast({ tone: 'error', title: 'Purchase failed', body: msg }, 5000);
    return false;
  } finally {
    useApp.setState({ buying: null });
  }
}

export async function updateContractLimits(
  contractId: number,
  limits: { take_profit?: number | null; stop_loss?: number | null },
): Promise<{ ok: boolean; error?: string }> {
  const api = useApp.getState().api;
  if (!api) return { ok: false, error: 'Not connected to Deriv' };
  const limit_order: Record<string, number | null> = {};
  if (limits.take_profit !== undefined) limit_order.take_profit = limits.take_profit;
  if (limits.stop_loss !== undefined) limit_order.stop_loss = limits.stop_loss;
  try {
    const res: any = await api.send({
      contract_update: 1,
      contract_id: contractId,
      limit_order,
    });
    if (res?.error) {
      const msg = res.error.message || 'Could not update limits';
      toast({ tone: 'error', title: 'Limit update failed', body: msg });
      return { ok: false, error: msg };
    }
    toast({ tone: 'info', title: 'Limits updated' }, 2500);
    return { ok: true };
  } catch (e: any) {
    const msg = e instanceof DerivApiError ? e.message : e?.message || 'Could not update limits';
    toast({ tone: 'error', title: 'Limit update failed', body: msg });
    return { ok: false, error: msg };
  }
}

/** Mobile breakpoint. */
export function useIsMobile() {
  const q = '(max-width: 760px)';
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const f = () => setM(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);
  return m;
}
