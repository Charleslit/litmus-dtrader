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
  useMarketData();

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-height: 500px) and (orientation: landscape)');
    const sync = () => {
      const st = useApp.getState();
      if (mq.matches) {
        if (!st.chartMax) {
          autoLandscapeRef.current = true;
          st.setChartMax(true);
        }
      } else if (autoLandscapeRef.current) {
        autoLandscapeRef.current = false;
        if (st.chartMax) st.setChartMax(false);
      }
    };
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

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
