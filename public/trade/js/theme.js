// Appearance for Artha Trade: light / dark / system theme and the UI font. Light (Artha's ivory + emerald) is
// the default. Charts and SVGs read their colours from CSS variables so both themes stay in sync.
export const FONTS = [
  { id: 'inter', label: 'Inter', family: '"Inter"', css: 'Inter:wght@400..700' },
  { id: 'jakarta', label: 'Plus Jakarta Sans', family: '"Plus Jakarta Sans"', css: 'Plus+Jakarta+Sans:wght@400..800' },
  { id: 'manrope', label: 'Manrope', family: '"Manrope"', css: 'Manrope:wght@400..800' },
  { id: 'sora', label: 'Sora', family: '"Sora"', css: 'Sora:wght@400..700' },
  { id: 'dmsans', label: 'DM Sans', family: '"DM Sans"', css: 'DM+Sans:opsz,wght@9..40,400..700' },
];
export const THEMES = [
  { id: 'light', label: 'Light', icon: 'light_mode' },
  { id: 'dark', label: 'Dark', icon: 'dark_mode' },
  { id: 'system', label: 'Auto', icon: 'contrast' },
];
const KEY = 'artha.trade.appearance';
const DEFAULTS = { theme: 'light', font: 'inter' };
/** Browser/status-bar colour per theme — the page background (--bg in trade.css). */
const THEME_COLOR = { light: '#f6f5f1', dark: '#0b1311' };

export function loadAppearance() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}
export function saveAppearance(a) {
  try { localStorage.setItem(KEY, JSON.stringify({ theme: a.theme, font: a.font })); } catch { /* private mode */ }
}
export function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function fontLink(f) {
  return `https://fonts.googleapis.com/css2?family=${f.css}&display=swap`;
}

/** Apply to <html>: data-theme, --font, the Google Fonts link and the browser theme colour. Returns the resolved theme. */
export function applyAppearance(a) {
  const root = document.documentElement;
  const theme = resolveTheme(a.theme);
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const f = FONTS.find((x) => x.id === a.font) || FONTS[0];
  root.style.setProperty('--font', `${f.family}, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`);
  let link = document.getElementById('ui-font');
  if (!link) {
    link = document.createElement('link');
    link.id = 'ui-font';
    link.rel = 'stylesheet';
    document.head.appendChild(link);
  }
  if (link.dataset.font !== f.id) {
    link.href = fontLink(f);
    link.dataset.font = f.id;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = THEME_COLOR[theme] || THEME_COLOR.light;
  return theme;
}

/** Load every font's stylesheet so the picker can preview them (files download only when used). */
export function preloadFonts() {
  for (const f of FONTS) {
    const id = `font-preview-${f.id}`;
    if (document.getElementById(id) || (document.getElementById('ui-font') || {}).dataset?.font === f.id) continue;
    const l = document.createElement('link');
    l.id = id;
    l.rel = 'stylesheet';
    l.href = fontLink(f);
    document.head.appendChild(l);
  }
}

export const cssVar = (name, el = document.documentElement) => getComputedStyle(el).getPropertyValue(name).trim();

/** Colours for charts, read from the active theme (fallbacks = the light theme in trade.css). */
export function chartColors() {
  const v = (n, d) => cssVar(n) || d;
  return {
    up: v('--up', '#1a9068'), down: v('--down', '#c2492a'), accent: v('--accent', '#0e5a4a'), accent2: v('--accent-2', '#b88a2e'),
    warn: v('--warn', '#b0730f'), violet: v('--violet', '#7353a8'), info: v('--info', '#3460a8'), pink: v('--pink', '#b8507a'),
    text: v('--chart-text', '#6a707a'), grid: v('--chart-grid', 'rgba(110,90,50,0.1)'), cross: v('--chart-cross', 'rgba(14,90,74,0.4)'),
    crossLabel: v('--chart-cross-label', '#0e5a4a'), muted: v('--muted', '#6a707a'), line: v('--line-2', 'rgba(21,23,26,0.13)'), fg: v('--text', '#15171a'),
    font: v('--font', 'system-ui, sans-serif'),
  };
}

/** '#rrggbb' → 'rgba(r,g,b,a)'; other colour strings are returned unchanged. */
export function alpha(color, a) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(color || '').trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
