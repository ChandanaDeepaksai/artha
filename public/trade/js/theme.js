// Appearance for Artha Trade: dark / light / system theme and the UI font.
// Charts and SVGs read their colours from CSS variables so both themes stay in sync.
export const FONTS = [
  { id: 'jakarta', label: 'Plus Jakarta Sans', family: '"Plus Jakarta Sans"', css: 'Plus+Jakarta+Sans:wght@400..800' },
  { id: 'manrope', label: 'Manrope', family: '"Manrope"', css: 'Manrope:wght@400..800' },
  { id: 'sora', label: 'Sora', family: '"Sora"', css: 'Sora:wght@400..700' },
  { id: 'dmsans', label: 'DM Sans', family: '"DM Sans"', css: 'DM+Sans:opsz,wght@9..40,400..700' },
  { id: 'inter', label: 'Inter', family: '"Inter"', css: 'Inter:wght@400..700' },
];
export const THEMES = [
  { id: 'dark', label: 'Dark', icon: 'dark_mode' },
  { id: 'light', label: 'Light', icon: 'light_mode' },
  { id: 'system', label: 'Auto', icon: 'contrast' },
];
const KEY = 'artha.trade.appearance';
const DEFAULTS = { theme: 'dark', font: 'jakarta' };

export function loadAppearance() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}
export function saveAppearance(a) {
  try { localStorage.setItem(KEY, JSON.stringify({ theme: a.theme, font: a.font })); } catch { /* private mode */ }
}
export function resolveTheme(pref) {
  if (pref === 'light' || pref === 'dark') return pref;
  return typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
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
  if (meta) meta.content = theme === 'light' ? '#f4f6fb' : '#0a0d14';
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

/** Colours for charts, read from the active theme. */
export function chartColors() {
  const v = (n, d) => cssVar(n) || d;
  return {
    up: v('--up', '#1fc77e'), down: v('--down', '#f6465d'), accent: v('--accent', '#5b8cff'), accent2: v('--accent-2', '#7c6cff'),
    warn: v('--warn', '#f5a524'), violet: v('--violet', '#a78bfa'), info: v('--info', '#38bdf8'), pink: v('--pink', '#f472b6'),
    text: v('--chart-text', '#7f8aa3'), grid: v('--chart-grid', 'rgba(148,163,184,0.06)'), cross: v('--chart-cross', 'rgba(91,140,255,0.45)'),
    crossLabel: v('--chart-cross-label', '#1b2335'), muted: v('--muted', '#7f8aa3'), line: v('--line-2', 'rgba(148,163,184,0.16)'), fg: v('--text', '#e8ecf4'),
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
