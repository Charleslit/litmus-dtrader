import { useMemo, useState } from 'react';
import { useScores } from '../scoreboard';
import { useApp } from '../store';
import { PLATFORM_STRATEGIES, type PlatformStrategyId } from '../lib/platformSignals';
import { DURATIONS, type DurTally } from '../lib/scoring';

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;

/**
 * Predicted vs result per duration. Every confident platform signal on this market is
 * scored as if bought for 1, 2, 3, 5 and 10 ticks; this shows the model's average
 * predicted win rate next to what actually happened, so you can see where (and for how
 * long) a prediction holds up. Saved per market in this browser.
 */
export default function PredictionChart() {
  const durTallies = useScores((s) => s.durTallies);
  const symbol = useScores((s) => s.symbol);
  const symbolName = useApp((s) => s.symbol);
  const strategies = PLATFORM_STRATEGIES.filter((s) => s.id !== 'touch');
  const withData = strategies.filter((s) => Object.values(durTallies[s.id] || {}).some((t) => (t as DurTally).n > 0));
  const [pick, setPick] = useState<PlatformStrategyId | null>(null);
  const active = pick && withData.some((s) => s.id === pick) ? pick : withData[0]?.id ?? null;

  const rows = useMemo(() => {
    if (!active) return [];
    const byDur = durTallies[active] || {};
    return DURATIONS.map((d) => {
      const t = byDur[d] as DurTally | undefined;
      const n = t?.n ?? 0;
      return { d, n, predicted: n ? t!.p / n : null, actual: n ? t!.w / n : null };
    }).filter((r) => r.n > 0);
  }, [durTallies, active]);

  if (!withData.length) {
    return (
      <div className="pred-empty">
        No scored signals on {symbol || symbolName || 'this market'} yet. Every confident platform signal is scored against the ticks that
        follow, whether you trade it or not; give it a few minutes of live prices.
      </div>
    );
  }

  // Chart geometry
  const W = 640;
  const H = 240;
  const pad = { l: 40, r: 12, t: 14, b: 34 };
  const lo = 0.3;
  const hi = 0.8;
  const y = (v: number) => pad.t + (H - pad.t - pad.b) * (1 - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo));
  const slot = (W - pad.l - pad.r) / Math.max(1, rows.length);
  const bw = Math.min(26, slot / 3);
  const grid = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8];

  return (
    <div className="pred">
      <div className="pred-head">
        <div className="tabs">
          {withData.map((s) => (
            <button key={s.id} className={`tab ${active === s.id ? 'on' : ''}`} onClick={() => setPick(s.id)}>
              {s.label}
            </button>
          ))}
        </div>
        <span className="pred-legend">
          <i className="pred-key pred-key--pred" /> Predicted <i className="pred-key pred-key--act" /> Actual
        </span>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="pred-svg" role="img" aria-label="Predicted versus actual win rate by duration">
        {grid.map((g) => (
          <g key={g}>
            <line x1={pad.l} x2={W - pad.r} y1={y(g)} y2={y(g)} className={g === 0.5 ? 'pred-even' : 'pred-grid'} />
            <text x={pad.l - 6} y={y(g) + 4} textAnchor="end" className="pred-axis">{Math.round(g * 100)}%</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const cx = pad.l + slot * i + slot / 2;
          const above = (r.actual ?? 0) >= 0.5;
          return (
            <g key={r.d}>
              {r.predicted != null && (
                <rect x={cx - bw - 2} y={y(r.predicted)} width={bw} height={y(lo) - y(r.predicted)} className="pred-bar-pred">
                  <title>Predicted {pct(r.predicted)}</title>
                </rect>
              )}
              {r.actual != null && (
                <rect x={cx + 2} y={y(r.actual)} width={bw} height={y(lo) - y(r.actual)} className={above ? 'pred-bar-up' : 'pred-bar-down'}>
                  <title>Actual {pct(r.actual)} over {Math.round(r.n)} signals</title>
                </rect>
              )}
              <text x={cx} y={H - pad.b + 16} textAnchor="middle" className="pred-axis">{r.d} tick{r.d > 1 ? 's' : ''}</text>
              <text x={cx} y={H - 4} textAnchor="middle" className="pred-axis pred-n">n={Math.round(r.n)}</text>
            </g>
          );
        })}
      </svg>

      <table className="pred-table num">
        <thead>
          <tr><th>Duration</th><th>Signals</th><th>Predicted</th><th>Actual</th><th>Difference</th></tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const diff = (r.actual ?? 0) - (r.predicted ?? 0);
            return (
              <tr key={r.d}>
                <td>{r.d} tick{r.d > 1 ? 's' : ''}</td>
                <td>{Math.round(r.n)}</td>
                <td>{r.predicted != null ? pct(r.predicted) : '—'}</td>
                <td className={(r.actual ?? 0) >= 0.5 ? 'up' : 'down'}>{r.actual != null ? pct(r.actual) : '—'}</td>
                <td className={diff >= 0 ? 'up' : 'down'}>{`${diff >= 0 ? '+' : ''}${(diff * 100).toFixed(1)} pts`}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="pred-note">
        Every confident signal on this market is scored as if bought for each duration, traded or not. The dashed line is a coin flip
        (50%); after Deriv's payout, a 2-way contract needs roughly 52–55% to make money.
      </p>
    </div>
  );
}
