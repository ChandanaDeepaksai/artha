// Tiny hash router: '#/transactions?category=abc'. Works on any static host.
import { useEffect, useState } from './ui.js';

export function parseHash(hash) {
  let s = String(hash || '').replace(/^#/, '');
  if (!s.startsWith('/')) s = '/';
  const qi = s.indexOf('?');
  const path = qi >= 0 ? s.slice(0, qi) : s;
  const qs = qi >= 0 ? s.slice(qi + 1) : '';
  return { path: path.replace(/\/+$/, '') || '/', query: Object.fromEntries(new URLSearchParams(qs)) };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parseHash(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseHash(location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  return route;
}

export function navigate(path, { replace = false } = {}) {
  const target = '#' + (path.startsWith('/') ? path : '/' + path);
  if (replace) {
    history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = target;
  }
}

/** Update query params of the current route without adding history entries. */
export function setQuery(patch) {
  const { path, query } = parseHash(location.hash);
  const next = { ...query, ...patch };
  for (const k of Object.keys(next)) if (next[k] == null || next[k] === '') delete next[k];
  const qs = new URLSearchParams(next).toString();
  navigate(path + (qs ? '?' + qs : ''), { replace: true });
}
