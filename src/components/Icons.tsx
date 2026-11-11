const s = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

export const IconTrade = () => (
  <svg viewBox="0 0 24 24" {...s}><path d="M4 18l5-6 4 3 7-9" /><path d="M15 6h5v5" /></svg>
);
export const IconPositions = () => (
  <svg viewBox="0 0 24 24" {...s}><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></svg>
);
export const IconReports = () => (
  <svg viewBox="0 0 24 24" {...s}><path d="M7 3h7l5 5v13H7z" /><path d="M14 3v5h5M10 13h6M10 17h6" /></svg>
);
export const IconMoon = () => (
  <svg viewBox="0 0 24 24" {...s}><path d="M20 14.5A8 8 0 019.5 4 8 8 0 1020 14.5z" /></svg>
);
export const IconSun = () => (
  <svg viewBox="0 0 24 24" {...s}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
);
export const IconLogout = () => (
  <svg viewBox="0 0 24 24" {...s}><path d="M15 4h3a2 2 0 012 2v12a2 2 0 01-2 2h-3" /><path d="M10 17l-5-5 5-5M5 12h11" /></svg>
);
export const IconChevron = ({ up = false }: { up?: boolean }) => (
  <svg viewBox="0 0 24 24" width="14" height="14" {...s} style={{ transform: up ? 'rotate(180deg)' : undefined }}><path d="M6 9l6 6 6-6" /></svg>
);
export const IconSearch = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" {...s}><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
);
export const IconInfo = () => (
  <svg viewBox="0 0 24 24" width="14" height="14" {...s}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>
);
export const IconArea = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" {...s}><path d="M3 17l5-6 4 3 6-8 3 3v11H3z" /></svg>
);
export const IconCandle = () => (
  <svg viewBox="0 0 24 24" width="18" height="18" {...s}><path d="M7 3v4M7 15v6M17 3v3M17 14v7" /><rect x="5" y="7" width="4" height="8" rx="1" /><rect x="15" y="6" width="4" height="8" rx="1" /></svg>
);
