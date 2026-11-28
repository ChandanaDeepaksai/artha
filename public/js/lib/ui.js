// Preact + htm in one place, so every component imports from here.
import { h, render, Fragment, createContext, createPortal, toChildArray } from '../../vendor/preact.mjs';
import {
  useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useReducer, useContext, useId,
} from '../../vendor/hooks.mjs';
import htm from '../../vendor/htm.mjs';

export const html = htm.bind(h);
export {
  h, render, Fragment, createContext, createPortal, toChildArray,
  useState, useEffect, useLayoutEffect, useMemo, useRef, useCallback, useReducer, useContext, useId,
};

/** className helper: cx('a', cond && 'b', { c: true }) */
export function cx(...args) {
  const out = [];
  for (const a of args) {
    if (!a) continue;
    if (typeof a === 'string') out.push(a);
    else if (typeof a === 'object') for (const [k, v] of Object.entries(a)) if (v) out.push(k);
  }
  return out.join(' ');
}

/** Observe an element's content width (for responsive SVG charts). */
export function useWidth(initial = 600) {
  const ref = useRef(null);
  const [w, setW] = useState(initial);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const width = Math.floor(el.getBoundingClientRect().width);
      if (width > 0) setW(width);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

export function useMediaQuery(q) {
  const get = () => typeof window !== 'undefined' && window.matchMedia(q).matches;
  const [m, setM] = useState(get);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener ? mq.addEventListener('change', on) : mq.addListener(on);
    return () => (mq.removeEventListener ? mq.removeEventListener('change', on) : mq.removeListener(on));
  }, [q]);
  return m;
}

export function useKey(key, handler, deps = []) {
  useEffect(() => {
    const on = (e) => {
      const tag = (e.target && e.target.tagName) || '';
      if (/INPUT|TEXTAREA|SELECT/.test(tag) || (e.target && e.target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === key) handler(e);
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, deps);
}
