import { createRoot } from 'react-dom/client';
import App from './App';
import { boot } from './controller';
import { startScoreboard } from './scoreboard';
import { parseLaunchConfig } from './lib/config';
import './styles.css';

let embedded = false;
try {
  embedded = window.self !== window.top;
} catch {
  embedded = true;
}

const cfg = parseLaunchConfig(window.location.href, embedded);
startScoreboard();
void boot(cfg);
createRoot(document.getElementById('root')!).render(<App />);
