/**
 * Live shadow scoring of every platform strategy on the current market.
 * Each confident signal is scored against the real ticks that followed (traded or not);
 * the tallies feed Platform Auto's ranking and the signal board.
 */
import { create } from 'zustand';
import { useApp } from './store';
import { predict, PLATFORM_STRATEGIES, type Candidate, type PlatformStrategyId } from './lib/platformSignals';
import { scoreCandidate, addResult, addDurResult, DURATIONS, type Tallies, type DurTallies } from './lib/scoring';
import { lastDigit, pipDecimals } from './lib/markets';

interface ScoreState {
  symbol: string | null;
  tallies: Tallies;
  /** Predicted vs actual win rate per strategy and tick duration. */
  durTallies: DurTallies;
}
export const useScores = create<ScoreState>(() => ({ symbol: null, tallies: {}, durTallies: {} }));

// Touch needs the barrier path, so it keeps Deriv's implied price instead.
const IDS = PLATFORM_STRATEGIES.map((s) => s.id).filter((id) => id !== 'touch') as PlatformStrategyId[];
const KEEP = 2000;
const WARMUP = 200;

let sym: string | null = null;
let dec = 2;
let quotes: number[] = [];
let digits: number[] = [];
let times: number[] = [];
let base = 0; // absolute index of quotes[0]
/** dur: a what-if variant at another duration (feeds durTallies only). */
let pending: { c: Candidate; i: number; dur?: boolean }[] = [];
let lastScored = 0; // epoch of the last tick whose signals were scored (no double counting)
let saveTimer: number | undefined;

const key = (s: string) => `ldt_scores_${s}`;

function load(s: string) {
  try {
    const j = JSON.parse(localStorage.getItem(key(s)) || 'null');
    if (j?.tallies) return { tallies: j.tallies as Tallies, durTallies: (j.durTallies || {}) as DurTallies, lastScored: Number(j.lastScored) || 0 };
  } catch {
    /* ignore */
  }
  return { tallies: {} as Tallies, durTallies: {} as DurTallies, lastScored: 0 };
}

function save() {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    if (!sym) return;
    try {
      const st = useScores.getState();
      localStorage.setItem(key(sym), JSON.stringify({ tallies: st.tallies, durTallies: st.durTallies, lastScored }));
    } catch {
      /* ignore */
    }
  }, 2000);
}

function signalsAt(local: number) {
  const from = Math.max(0, local - 1000);
  const qs = quotes.slice(from, local + 1);
  const ds = digits.slice(from, local + 1);
  for (const id of IDS) {
    const c = predict(id, qs, ds, dec);
    if (!c?.confident) continue;
    pending.push({ c, i: base + local });
    for (const d of DURATIONS) {
      if (c.strategy === 'asian' && d < 2) continue; // an Asian window needs 2+ ticks
      pending.push({ c: { ...c, duration: d }, i: base + local, dur: true });
    }
  }
}

function resolve() {
  const lastAbs = base + quotes.length - 1;
  let tallies = useScores.getState().tallies;
  let durTallies = useScores.getState().durTallies;
  let changed = false;
  const keep: typeof pending = [];
  for (const p of pending) {
    const local = p.i - base;
    if (local < 0) continue; // fell out of the buffer
    if (p.i + 1 + p.c.duration > lastAbs) {
      keep.push(p);
      continue;
    }
    const won = scoreCandidate(p.c, quotes, digits, local);
    if (won === null) continue;
    if (p.dur) {
      const byDur = { ...(durTallies[p.c.strategy] || {}) };
      byDur[p.c.duration] = addDurResult(byDur[p.c.duration], won, p.c.pWin);
      durTallies = { ...durTallies, [p.c.strategy]: byDur };
    } else {
      tallies = { ...tallies, [p.c.strategy]: addResult(tallies[p.c.strategy], won) };
    }
    changed = true;
  }
  pending = keep;
  if (changed) {
    useScores.setState({ tallies, durTallies });
    save();
  }
}

function rebuild(ticks: { time: number; quote: number }[]) {
  quotes = ticks.map((t) => t.quote);
  digits = quotes.map((q) => lastDigit(q, dec));
  times = ticks.map((t) => t.time);
  base = 0;
  pending = [];
  // Back-score history we have not scored before (e.g. first visit, or after a gap).
  for (let local = WARMUP; local < quotes.length; local++) {
    if (times[local] <= lastScored) continue;
    signalsAt(local);
    lastScored = times[local];
  }
  resolve();
}

function append(t: { time: number; quote: number }) {
  quotes.push(t.quote);
  digits.push(lastDigit(t.quote, dec));
  times.push(t.time);
  if (quotes.length > KEEP) {
    const cut = quotes.length - KEEP;
    quotes = quotes.slice(cut);
    digits = digits.slice(cut);
    times = times.slice(cut);
    base += cut;
  }
  resolve();
  if (t.time > lastScored && quotes.length > WARMUP) {
    signalsAt(quotes.length - 1);
    lastScored = t.time;
  }
}

export function startScoreboard() {
  useApp.subscribe((s, prev) => {
    if (s.symbol !== sym) {
      sym = s.symbol;
      const saved = load(sym);
      lastScored = saved.lastScored;
      quotes = [];
      digits = [];
      times = [];
      pending = [];
      useScores.setState({ symbol: sym, tallies: saved.tallies, durTallies: saved.durTallies });
    }
    if (s.ticks === prev.ticks || !s.ticks.length) return;
    dec = pipDecimals(s.pip);
    const last = s.ticks[s.ticks.length - 1];
    const known = times[times.length - 1];
    if (!quotes.length || s.ticks.length - prev.ticks.length > 1 || (known != null && s.ticks[0].time > known)) {
      rebuild(s.ticks);
    } else if (last.time > (known ?? 0)) {
      append(last);
    }
  });
}
