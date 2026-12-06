import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, String(v)),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => void mem.clear(),
  };
  const g = globalThis as any;
  g.localStorage = storage;
  g.window = g.window || {
    setTimeout: (...a: any[]) => (globalThis.setTimeout as any)(...a),
    clearTimeout: (t: any) => globalThis.clearTimeout(t),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  g.document = g.document || { documentElement: { dataset: {}, style: {} } };
});

import {
  classifyPendingOrderType,
  clampMultiplierLimitUsd,
  computeLimitProgress,
  computeRiskReward,
  extractBarrierFromLongcode,
  formatBarrierOffset,
  multiplierLimitUsdToPrice,
  parseBarrierTargetPrice,
  parseSymbolFromShortcode,
  pickSmartChartView,
  priceToMultiplierLimitUsd,
} from './tradeFocus';
import { useApp, type Contract } from '../store';

describe('parseSymbolFromShortcode', () => {
  it('parses and normalizes canonical Deriv symbols across all markets', () => {
    expect(parseSymbolFromShortcode('MULTDOWN_FRXAUDJPY_50_200_1710000000_4854787199_60m_0.00_N1')).toBe('frxAUDJPY');
    expect(parseSymbolFromShortcode('CALL_FRXXAUUSD_10_1710000000_1710000300_S0P_0')).toBe('frxXAUUSD');
    expect(parseSymbolFromShortcode('CALL_R_100_10_1710000000_1710000010_S0P_0')).toBe('R_100');
    expect(parseSymbolFromShortcode('ASIANU_R_50_10_1710000000_5T_S0P_0')).toBe('R_50');
    expect(parseSymbolFromShortcode('DIGITOVER_1HZ100V_10_1710000000_5T_4_0')).toBe('1HZ100V');
    expect(parseSymbolFromShortcode('CALL_OTC_DJI_10_1710000000_1710000900_S0P_0')).toBe('OTC_DJI');
    expect(parseSymbolFromShortcode('PUT_OTC_AS51_10_1710000000_1710000900_S0P_0')).toBe('OTC_AS51');
    expect(parseSymbolFromShortcode('MULTUP_CRASH300N_10_100_1710000000_4854787199_60m_0.00_N1')).toBe('CRASH300N');
    expect(parseSymbolFromShortcode('MULTUP_BOOM1000_10_100_1710000000_4854787199_60m_0.00_N1')).toBe('BOOM1000');
    expect(parseSymbolFromShortcode('MULTUP_CRYBTCUSD_10_100_1710000000_4854787199_60m_0.00_N1')).toBe('cryBTCUSD');
    expect(parseSymbolFromShortcode('CALL_JD75_10_1710000000_5T_S0P_0')).toBe('JD75');
    expect(parseSymbolFromShortcode('CALL_RDBULL_10_1710000000_5T_S0P_0')).toBe('RDBULL');
    expect(parseSymbolFromShortcode('PUT_RDBEAR_10_1710000000_5T_S0P_0')).toBe('RDBEAR');
    expect(parseSymbolFromShortcode('MULTUP_STPRNG_10_100_1710000000_4854787199_60m_0.00_N1')).toBe('stpRNG');
    expect(parseSymbolFromShortcode('MULTUP_STPRNG3_10_100_1710000000_4854787199_60m_0.00_N1')).toBe('stpRNG3');
    expect(parseSymbolFromShortcode('CALL_RB100_10_1710000000_5T_S0P_0')).toBe('RB100');
  });

  it('normalizes lowercase or mixed-case shortcodes and rejects malformed inputs', () => {
    expect(parseSymbolFromShortcode('multdown_frxaudjpy_50_200')).toBe('frxAUDJPY');
    expect(parseSymbolFromShortcode('call_otc_spc_10_1710000000')).toBe('OTC_SPC');
    expect(parseSymbolFromShortcode('multup_stprng2_10_100')).toBe('stpRNG2');
    expect(parseSymbolFromShortcode(undefined)).toBeUndefined();
    expect(parseSymbolFromShortcode('')).toBeUndefined();
    expect(parseSymbolFromShortcode('CALL')).toBeUndefined();
    expect(parseSymbolFromShortcode('CALL_100_1710000000')).toBeUndefined();
    expect(parseSymbolFromShortcode('123_R_100_10')).toBeUndefined();
  });
});

describe('pickSmartChartView', () => {
  const now = 1_710_005_000;

  it('selects 1-tick area for tick binaries, digits, and asians', () => {
    expect(pickSmartChartView({ contract_type: 'CALL', underlying: 'R_100', tick_count: 5 }, now)).toEqual({ kind: 'area', interval: 0 });
    expect(pickSmartChartView({ contract_type: 'DIGITOVER', underlying: '1HZ100V' }, now)).toEqual({ kind: 'area', interval: 0 });
    expect(pickSmartChartView({ contract_type: 'ASIANU', underlying: 'R_50' }, now)).toEqual({ kind: 'area', interval: 0 });
  });

  it('selects 1m candles for fresh multipliers and 5m candles once age > 45 min', () => {
    expect(pickSmartChartView({ contract_type: 'MULTUP', underlying: 'frxAUDJPY', date_start: now - 600 }, now)).toEqual({ kind: 'candles', interval: 60 });
    expect(pickSmartChartView({ contract_type: 'MULTDOWN', underlying: 'frxAUDJPY', date_start: now - 45 * 60 }, now)).toEqual({ kind: 'candles', interval: 60 });
    expect(pickSmartChartView({ contract_type: 'MULTDOWN', underlying: 'frxAUDJPY', date_start: now - 46 * 60 }, now)).toEqual({ kind: 'candles', interval: 300 });
  });

  it('selects candle interval by timed binary duration and falls back to 1m candles', () => {
    expect(pickSmartChartView({ contract_type: 'CALL', underlying: 'frxEURUSD', date_start: 1000, date_expiry: 1060 }, now)).toEqual({ kind: 'candles', interval: 60 });
    expect(pickSmartChartView({ contract_type: 'PUT', underlying: 'frxXAUUSD', date_start: 1000, date_expiry: 1300 }, now)).toEqual({ kind: 'candles', interval: 60 });
    expect(pickSmartChartView({ contract_type: 'CALL', underlying: 'OTC_DJI', date_start: 1000, date_expiry: 1900 }, now)).toEqual({ kind: 'candles', interval: 300 });
    expect(pickSmartChartView({ contract_type: 'ACCU', underlying: '1HZ100V' }, now)).toEqual({ kind: 'candles', interval: 60 });
  });
});

describe('computeLimitProgress', () => {
  it('computes exact TP/SL/stop-out metrics for a MULTUP position', () => {
    const res = computeLimitProgress({
      contract_type: 'MULTUP',
      entry_spot: 100,
      current_spot: 101,
      buy_price: 50,
      profit: 10,
      limit_order: {
        take_profit: { order_amount: 20, value: '102.00' },
        stop_loss: { order_amount: -10, value: '99.00' },
        stop_out: { order_amount: -50, value: '95.00' },
      },
    });
    expect(res.tpPrice).toBe(102);
    expect(res.slPrice).toBe(99);
    expect(res.stopOutPrice).toBe(95);
    expect(res.tpAmount).toBe(20);
    expect(res.slAmount).toBe(10);
    expect(res.stopOutAmount).toBe(50);
    expect(res.isInProfit).toBe(true);
    // P/L space: (-10 .. +20), current +10 => (10 - (-10)) / 30 = 66.67%
    expect(res.progressPct).toBeCloseTo(66.6667, 2);
    expect(res.distanceToTpPct).toBeCloseTo(((102 - 101) / 101) * 100, 4);
    expect(res.distanceToSlPct).toBeCloseTo(((101 - 99) / 101) * 100, 4);
  });

  it('handles MULTDOWN direction properly in both profit and drawdown', () => {
    const winning = computeLimitProgress({
      contract_type: 'MULTDOWN',
      entry_spot: 100,
      current_spot: 99.5,
      buy_price: 25,
      limit_order: {
        take_profit: { value: '99.00' },
        stop_loss: { value: '101.00' },
      },
    });
    expect(winning.isInProfit).toBe(true);
    // Price space: SL 101 -> TP 99, spot 99.5 => 75%
    expect(winning.progressPct).toBeCloseTo(75, 4);
    expect(winning.distanceToTpPct).toBeCloseTo(((99.5 - 99) / 99.5) * 100, 4);
    expect(winning.distanceToSlPct).toBeCloseTo(((101 - 99.5) / 99.5) * 100, 4);

    const underwater = computeLimitProgress({
      contract_type: 'MULTDOWN',
      entry_spot: 100,
      current_spot: 100.4,
      buy_price: 25,
      profit: -6,
      limit_order: {
        take_profit: { order_amount: 15, value: '99.00' },
        stop_loss: { order_amount: -10, value: '100.50' },
      },
    });
    expect(underwater.isInProfit).toBe(false);
    // (-6 - (-10)) / (15 - (-10)) = 4 / 25 = 16%
    expect(underwater.progressPct).toBeCloseTo(16, 4);
    expect(underwater.distanceToSlPct).toBeCloseTo(((100.5 - 100.4) / 100.4) * 100, 4);
    expect(underwater.distanceToTpPct).toBeCloseTo(((100.4 - 99) / 100.4) * 100, 4);
  });

  it('supports Accumulator TP-only progress, clamping, and binaries without limit_order', () => {
    const accu = computeLimitProgress({
      contract_type: 'ACCU',
      buy_price: 10,
      profit: 6,
      limit_order: { take_profit: { order_amount: 12 } },
    });
    expect(accu.progressPct).toBeCloseTo(50, 4);
    expect(accu.isInProfit).toBe(true);

    const clamped = computeLimitProgress({
      contract_type: 'MULTUP',
      buy_price: 10,
      profit: 99,
      limit_order: { take_profit: { order_amount: 10 }, stop_loss: { order_amount: -5 } },
    });
    expect(clamped.progressPct).toBe(100);

    const binary = computeLimitProgress({
      contract_type: 'CALL',
      entry_spot: 100,
      current_spot: 99,
      buy_price: 5,
      profit: -5,
    });
    expect(binary.progressPct).toBeNull();
    expect(binary.distanceToTpPct).toBeUndefined();
    expect(binary.distanceToSlPct).toBeUndefined();
    expect(binary.isInProfit).toBe(false);
  });
});

describe('store focus, chart prefs, and contract merging', () => {
  beforeEach(() => {
    localStorage.clear();
    useApp.setState({
      symbol: '1HZ100V',
      panel: 'reports',
      proposals: { rise: { id: 'p1' } },
      contracts: {},
      selectedContractId: null,
      inspectedContractId: null,
      chartKind: 'area',
      chartInterval: 0,
      chartTimeframeLocked: false,
      userPickedSymbol: false,
      closedHistoryLoaded: false,
      v2Context: null,
    });
  });

  it('focusContract switches symbol, clears proposals, exits reports, and respects timeframe lock', () => {
    const mult: Contract = {
      contract_id: 42,
      contract_type: 'MULTDOWN',
      underlying: 'frxAUDJPY',
      buy_price: 25,
      status: 'open',
      date_start: Math.floor(Date.now() / 1000) - 120,
    };
    useApp.getState().focusContract(mult, { inspect: true });
    let s = useApp.getState();
    expect(s.symbol).toBe('frxAUDJPY');
    expect(s.selectedContractId).toBe(42);
    expect(s.inspectedContractId).toBe(42);
    expect(s.proposals).toEqual({});
    expect(s.panel).toBe('positions');
    expect(s.chartKind).toBe('candles');
    expect(s.chartInterval).toBe(60);
    expect(s.chartTimeframeLocked).toBe(false);

    // User locks timeframe to 5m candles
    s.setChartInterval(300, true);
    expect(useApp.getState().chartTimeframeLocked).toBe(true);
    expect(localStorage.getItem('ldt_chart_iv')).toBe('300');

    // Focusing a tick binary without forceTimeframe keeps the locked timeframe
    const tickBin: Contract = {
      contract_id: 99,
      contract_type: 'DIGITOVER',
      underlying: '1HZ100V',
      buy_price: 2,
      status: 'open',
      tick_count: 5,
    };
    useApp.getState().focusContract(tickBin);
    s = useApp.getState();
    expect(s.symbol).toBe('1HZ100V');
    expect(s.chartKind).toBe('candles');
    expect(s.chartInterval).toBe(300);

    // With forceTimeframe it overrides to 1-tick area
    useApp.getState().focusContract(tickBin, { forceTimeframe: true });
    s = useApp.getState();
    expect(s.chartKind).toBe('area');
    expect(s.chartInterval).toBe(0);
  });

  it('mergeContracts preserves richer live-captured fields while filling missing ones and closing stale open entries', () => {
    const liveContract: Contract = {
      contract_id: 777,
      contract_type: 'MULTUP',
      underlying: 'frxEURUSD',
      buy_price: 20,
      multiplier: 200,
      entry_spot: 1.085,
      limit_order: { take_profit: { order_amount: 10, value: '1.089' } },
      tick_stream: [{ epoch: 1700000001, tick: 1.0851 }],
      status: 'open',
      is_sold: 0,
    };
    useApp.setState({ contracts: { 777: liveContract } });

    const profitTableRow: Contract = {
      contract_id: 777,
      contract_type: 'MULTUP',
      underlying: 'frxEURUSD',
      buy_price: 20,
      sell_price: 28,
      sell_time: 1700000600,
      profit: 8,
      status: 'won',
      is_sold: 1,
      shortcode: 'MULTUP_FRXEURUSD_20_200_1700000000',
    };
    useApp.getState().mergeContracts([profitTableRow], true);
    const merged = useApp.getState().contracts[777];
    expect(merged.multiplier).toBe(200);
    expect(merged.entry_spot).toBe(1.085);
    expect(merged.tick_stream).toHaveLength(1);
    expect(merged.limit_order?.take_profit?.order_amount).toBe(10);
    // Stale open -> closed settlement and previously missing fields are filled
    expect(merged.status).toBe('won');
    expect(merged.is_sold).toBe(1);
    expect(merged.sell_price).toBe(28);
    expect(merged.profit).toBe(8);
    expect(merged.shortcode).toBe('MULTUP_FRXEURUSD_20_200_1700000000');
  });
});

describe('MT5 price <-> USD conversion & pending orders', () => {
  it('converts TP and SL price levels cleanly for MULTUP with commission round-trip', () => {
    const args = { entrySpot: 100, stake: 50, multiplier: 100, commission: 0.2, isDown: false };
    // +1% spot move on $50 x100 = $50 gross, - $0.20 comm = $49.80 TP
    const tpUsd = priceToMultiplierLimitUsd({ ...args, kind: 'tp', targetPrice: 101 });
    expect(tpUsd).toBe(49.8);
    expect(multiplierLimitUsdToPrice({ ...args, kind: 'tp', usd: tpUsd! })).toBeCloseTo(101, 6);

    // -0.5% spot move on $50 x100 = $25 gross, + $0.20 comm = $25.20 SL
    const slUsd = priceToMultiplierLimitUsd({ ...args, kind: 'sl', targetPrice: 99.5 });
    expect(slUsd).toBe(25.2);
    expect(multiplierLimitUsdToPrice({ ...args, kind: 'sl', usd: slUsd! })).toBeCloseTo(99.5, 6);

    // Wrong side returns null
    expect(priceToMultiplierLimitUsd({ ...args, kind: 'tp', targetPrice: 99 })).toBeNull();
    expect(priceToMultiplierLimitUsd({ ...args, kind: 'sl', targetPrice: 101 })).toBeNull();
  });

  it('converts TP and SL price levels cleanly for MULTDOWN with commission round-trip', () => {
    const args = { entrySpot: 200, stake: 20, multiplier: 200, commission: 0.1, isDown: true };
    const tpPrice = multiplierLimitUsdToPrice({ ...args, kind: 'tp', usd: 15 });
    expect(tpPrice).not.toBeNull();
    expect(tpPrice!).toBeLessThan(200);
    expect(priceToMultiplierLimitUsd({ ...args, kind: 'tp', targetPrice: tpPrice! })).toBeCloseTo(15, 2);

    const slPrice = multiplierLimitUsdToPrice({ ...args, kind: 'sl', usd: 8 });
    expect(slPrice).not.toBeNull();
    expect(slPrice!).toBeGreaterThan(200);
    expect(priceToMultiplierLimitUsd({ ...args, kind: 'sl', targetPrice: slPrice! })).toBeCloseTo(8, 2);
  });

  it('clamps SL strictly above commission and <= 95% of stake', () => {
    expect(clampMultiplierLimitUsd({ kind: 'sl', usd: 0.05, stake: 10, commission: 0.15 })).toBe(0.16);
    expect(clampMultiplierLimitUsd({ kind: 'sl', usd: 9.99, stake: 10, commission: 0.15 })).toBe(9.5);
    expect(clampMultiplierLimitUsd({ kind: 'tp', usd: 0, stake: 10 })).toBe(0.01);
  });

  it('classifies all four MT5 pending order types accurately', () => {
    expect(classifyPendingOrderType('MULTUP', 99.5, 100)).toBe('BUY_LIMIT');
    expect(classifyPendingOrderType('MULTUP', 100.5, 100)).toBe('BUY_STOP');
    expect(classifyPendingOrderType('MULTDOWN', 100.5, 100)).toBe('SELL_LIMIT');
    expect(classifyPendingOrderType('MULTDOWN', 99.5, 100)).toBe('SELL_STOP');
    expect(classifyPendingOrderType('MULTUP', 100, 100)).toBeNull();
  });

  it('computes R:R ratio when positive TP and SL exist', () => {
    expect(computeRiskReward(10, 5)).toBe(2);
    expect(computeRiskReward(15, 5)).toBe(3);
    expect(computeRiskReward(0, 5)).toBeNull();
  });

  it('parses, formats, and extracts non-digit barriers cleanly', () => {
    expect(formatBarrierOffset(0.5, 2)).toBe('+0.50');
    expect(formatBarrierOffset(-0.25, 2)).toBe('-0.25');
    expect(parseBarrierTargetPrice('+0.50', 509.1)).toBeCloseTo(509.6, 6);
    expect(parseBarrierTargetPrice('-0.50', 509.1)).toBeCloseTo(508.6, 6);
    expect(parseBarrierTargetPrice('510.25', 509.1)).toBeCloseTo(510.25, 6);
    expect(parseBarrierTargetPrice('', 509.1)).toBeNull();
    expect(
      extractBarrierFromLongcode(
        'CALL',
        'Win payout if Volatility 100 Index after 5 ticks is strictly higher than 509.60 at close.',
      ),
    ).toBe('509.60');
    expect(
      extractBarrierFromLongcode(
        'CALL',
        'Win payout if Volatility 100 Index after 5 ticks is strictly higher than entry spot at close.',
      ),
    ).toBeUndefined();
  });
});
