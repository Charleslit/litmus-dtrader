import { useEffect, useRef } from 'react';
import { useApp } from './store';
import { useMarketData, useProposals } from './hooks';
import TopBar from './components/TopBar';
import Chart from './components/Chart';
import TradePanel from './components/TradePanel';
import Positions from './components/Positions';
import MarketPicker from './components/MarketPicker';
import Reports from './components/Reports';
import ContractDetail from './components/ContractDetail';
import { IconTrade, IconPositions, IconReports, IconMoon, IconSun } from './components/Icons';

function FullScreenProposalKeeper() {
  useProposals(0);
  return null;
}

function Toasts() {
  const toasts = useApp((s) => s.toasts);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <b className="num">{t.title}</b>
          {t.body && <span>{t.body}</span>}
        </div>
      ))}
    </div>
  );
}

function NavButtons() {
  const panel = useApp((s) => s.panel);
  const theme = useApp((s) => s.theme);
  const openCount = useApp((s) => Object.values(s.contracts).filter((c) => c.status === 'open' && !c.is_sold).length);
  const toggleTheme = () => {
    const t = theme === 'dark' ? 'light' : 'dark';
    useApp.setState({ theme: t });
    try {
      localStorage.setItem('ldt_theme', t);
    } catch {
      /* ignore */
    }
  };
  return (
    <>
      <button className={`rail-btn ${panel === 'trade' ? 'on' : ''}`} onClick={() => useApp.setState({ panel: 'trade' })}>
        <IconTrade /> Trade
      </button>
      <button className={`rail-btn ${panel === 'positions' ? 'on' : ''}`} onClick={() => useApp.setState({ panel: 'positions' })}>
        <IconPositions /> Positions
        {openCount > 0 && <span className="badge">{openCount}</span>}
      </button>
      <button className={`rail-btn ${panel === 'reports' ? 'on' : ''}`} onClick={() => useApp.setState({ panel: 'reports' })}>
        <IconReports /> Reports
      </button>
      <span className="spacer" />
      <button className="rail-btn" onClick={toggleTheme} aria-label="Toggle theme">
        {theme === 'dark' ? <IconSun /> : <IconMoon />} Theme
      </button>
    </>
  );
}

export default function App() {
  const panel = useApp((s) => s.panel);
  const pickerOpen = useApp((s) => s.pickerOpen);
  const inspectedContractId = useApp((s) => s.inspectedContractId);
  const chartMax = useApp((s) => s.chartMax);
  const setChartMax = useApp((s) => s.setChartMax);
  const autoLandscapeRef = useRef(false);
  const manualLandscapeExitRef = useRef(false);
  const prevChartMaxRef = useRef(chartMax);
  useMarketData();

  const isPhoneLandscape = () =>
    typeof window !== 'undefined' && window.innerHeight <= 520 && window.innerWidth > window.innerHeight;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-height: 520px) and (orientation: landscape)')
      : null;
    let exitTimer: number | undefined;
    const clearExitTimer = () => {
      if (exitTimer !== undefined) {
        window.clearTimeout(exitTimer);
        exitTimer = undefined;
      }
    };
    const sync = () => {
      const st = useApp.getState();
      if (isPhoneLandscape()) {
        clearExitTimer();
        if (!st.chartMax && !manualLandscapeExitRef.current) {
          autoLandscapeRef.current = true;
          st.setChartMax(true, { auto: true });
        }
        return;
      }
      if (window.innerHeight > window.innerWidth) {
        clearExitTimer();
        manualLandscapeExitRef.current = false;
        if (autoLandscapeRef.current) {
          autoLandscapeRef.current = false;
          if (st.chartMax) st.setChartMax(false, { auto: true });
        }
        return;
      }
      if (window.innerHeight > 540 && !document.fullscreenElement) {
        clearExitTimer();
        exitTimer = window.setTimeout(() => {
          exitTimer = undefined;
          if (!isPhoneLandscape() && window.innerHeight > 540 && !document.fullscreenElement) {
            manualLandscapeExitRef.current = false;
            if (autoLandscapeRef.current) {
              autoLandscapeRef.current = false;
              const cur = useApp.getState();
              if (cur.chartMax) cur.setChartMax(false, { auto: true });
            }
          }
        }, 300);
      }
    };
    sync();
    mq?.addEventListener?.('change', sync);
    window.addEventListener('resize', sync);
    window.addEventListener('orientationchange', sync);
    return () => {
      clearExitTimer();
      mq?.removeEventListener?.('change', sync);
      window.removeEventListener('resize', sync);
      window.removeEventListener('orientationchange', sync);
    };
  }, []);

  useEffect(() => {
    const wasMax = prevChartMaxRef.current;
    prevChartMaxRef.current = chartMax;
    if (chartMax) {
      manualLandscapeExitRef.current = false;
      return;
    }
    if (wasMax && isPhoneLandscape()) {
      autoLandscapeRef.current = false;
      manualLandscapeExitRef.current = true;
    }
  }, [chartMax]);

  useEffect(() => {
    if (!chartMax) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pickerOpen && inspectedContractId == null) {
        setChartMax(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chartMax, pickerOpen, inspectedContractId, setChartMax]);

  return (
    <div className={`app${chartMax ? ' chart-max' : ''}${panel === 'reports' ? ' on-reports' : ''}${panel === 'positions' ? ' on-positions' : ''}`}>
      {chartMax && panel !== 'trade' && <FullScreenProposalKeeper />}
      <nav className="rail" aria-label="Main">
        <div className="logo" aria-label="Litmus Trader">LT</div>
        <NavButtons />
      </nav>
      <TopBar />
      {/* The chart stays mounted under Reports (hidden by CSS) so it keeps its data, zoom and
          indicator panes instead of reloading when you come back. */}
      <Chart />
      {panel === 'reports' ? <Reports /> : panel === 'trade' ? <TradePanel /> : <Positions />}
      <nav className="bottom-nav" aria-label="Main">
        <NavButtons />
      </nav>
      {pickerOpen && <MarketPicker />}
      <ContractDetail />
      <Toasts />
    </div>
  );
}
