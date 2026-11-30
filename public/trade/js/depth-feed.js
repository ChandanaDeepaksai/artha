// Live order book and trade tape for the Terminal from Delta Exchange's public REST API (CORS *). Polls only while
// the page is visible: the top 20 levels every ~2 s, a deeper snapshot every ~10 s (so the ±0.5% buyer/seller
// balance and the 1% walls see the whole band — 20 levels span only ~0.05% on BTC) and the latest trades every ~3 s,
// merged into a 6-minute tape. When Delta can't be reached it backs off (up to 30 s between attempts) and keeps the
// panel alive with a deterministic simulated book and tape around the current mark, flagged as simulated.
import { DELTA_ENV } from './core/markets.js';
import { normBook, normTrades, mergeTrades, syntheticBook, syntheticTrades, seedOf } from './core/depth.js';

export const DEPTH_EVERY = { book: 2000, deep: 10000, trades: 3000 };
export const TOP_DEPTH = 20;
export const DEEP_DEPTH = 500;
const KEEP_MS = 6 * 60000;
const MAX_BACKOFF = 30000;
const DEEP_MAX_AGE = 45000;
const TIMEOUT = 6000;

/**
 * Starts polling one market. onUpdate(snapshot) runs after every poll with
 * { asset, symbol, book, deep, trades, since, gapAt, source: { book, trades } ('live' | 'sim' | null), simulated,
 *   now (Delta's clock, ms), updatedAt }. Returns { stop(), snapshot() }; stop() aborts requests in flight.
 */
export function createDepthFeed({
  asset, symbol, contractValue = 1, tick = 0.01, getMark = () => null, onUpdate,
  fetchImpl = null, every = {}, isVisible = null, doc = typeof document !== 'undefined' ? document : null, rest = DELTA_ENV.prod.rest,
} = {}) {
  const ms = { ...DEPTH_EVERY, ...every };
  const st = { book: null, deep: null, deepAt: 0, trades: [], since: null, gapAt: null, simTo: null, source: { book: null, trades: null } };
  const fails = { book: 0, deep: 0, trades: 0 };
  const retryAt = { book: 0, deep: 0, trades: 0 };
  const timers = {};
  const runners = {};
  const paused = new Set();
  const ctrls = new Set();
  const skews = [];
  let skew = 0;
  let stopped = false;
  const visible = isVisible || (() => !doc || doc.visibilityState == null || doc.visibilityState === 'visible');
  const serverNow = () => Date.now() + (st.source.book === 'live' ? skew : 0);

  async function get(path) {
    const ctrl = new AbortController();
    ctrls.add(ctrl);
    const t = setTimeout(() => ctrl.abort(), TIMEOUT);
    try {
      const r = await (fetchImpl || globalThis.fetch)(`${rest}${path}`, { signal: ctrl.signal });
      if (!r || !r.ok) throw new Error(`Delta ${r ? r.status : 'error'}`);
      const j = await r.json();
      if (!j || j.success === false || j.result == null) throw new Error('Delta: no result');
      return j.result;
    } finally {
      clearTimeout(t);
      ctrls.delete(ctrl);
    }
  }

  function noteSkew(serverMs) {
    if (typeof serverMs !== 'number' || !Number.isFinite(serverMs)) return;
    const d = serverMs - Date.now();
    if (Math.abs(d) > 300000) return;
    skews.push(d);
    if (skews.length > 10) skews.shift();
    skew = Math.max(...skews); // a quiet book reports an older update time, so the largest sample is the best guess
  }

  const live = {
    async book() {
      const b = normBook(await get(`/v2/l2orderbook/${symbol}?depth=${TOP_DEPTH}`), contractValue);
      if (!b.bids.length || !b.asks.length) throw new Error('Delta: empty book');
      st.book = b;
      st.source.book = 'live';
      noteSkew(b.ts);
    },
    async deep() {
      const b = normBook(await get(`/v2/l2orderbook/${symbol}?depth=${DEEP_DEPTH}`), contractValue);
      if (!b.bids.length || !b.asks.length) throw new Error('Delta: empty book');
      st.deep = b;
      st.deepAt = Date.now();
    },
    async trades() {
      const page = normTrades(await get(`/v2/trades/${symbol}`), contractValue);
      if (st.source.trades !== 'live') { st.trades = []; st.since = null; st.gapAt = null; }
      const m = mergeTrades(st.trades, page, { now: serverNow(), keepMs: KEEP_MS });
      if (st.since == null && page.length) st.since = page[page.length - 1].ts;
      if (m.gap) st.gapAt = page[page.length - 1].ts;
      st.trades = m.trades;
      st.source.trades = 'live';
    },
  };

  const sim = {
    book() {
      const mark = Number(getMark());
      if (!(mark > 0)) return;
      st.book = syntheticBook({ mark, tick, contractValue, seed: seedOf(asset, symbol, Math.floor(Date.now() / 2000)) });
      st.source.book = 'sim';
    },
    deep() { /* the simulated book already reaches past ±1% */ },
    trades() {
      const mark = Number(getMark());
      if (!(mark > 0)) return;
      const to = Date.now();
      if (st.source.trades !== 'sim') { st.trades = []; st.since = to - 5 * 60000; st.simTo = st.since; st.gapAt = null; }
      const fresh = syntheticTrades({ mark, tick, contractValue, from: st.simTo, to, seed: seedOf(asset, symbol, 'tape') });
      st.simTo = to;
      st.trades = mergeTrades(st.trades, fresh, { now: to, keepMs: KEEP_MS, pageSize: Infinity }).trades;
      st.source.trades = 'sim';
    },
  };

  function snapshot() {
    const bookLive = st.source.book === 'live';
    return {
      asset, symbol,
      book: st.book,
      deep: bookLive && st.deep && Date.now() - st.deepAt < DEEP_MAX_AGE ? st.deep : null,
      trades: st.trades,
      since: st.since,
      gapAt: st.gapAt,
      source: { ...st.source },
      simulated: st.source.book === 'sim' || st.source.trades === 'sim',
      now: serverNow(),
      updatedAt: Date.now(),
    };
  }

  function loop(name) {
    const go = async () => {
      timers[name] = null;
      if (stopped) return;
      if (!visible()) { paused.add(name); return; }
      if (Date.now() >= retryAt[name]) {
        try {
          await live[name]();
          fails[name] = 0;
          retryAt[name] = 0;
        } catch {
          if (stopped) return;
          fails[name] += 1;
          retryAt[name] = Date.now() + Math.min(MAX_BACKOFF, ms[name] * 2 ** fails[name]);
          sim[name]();
        }
      } else sim[name]();
      if (stopped) return;
      if (onUpdate) onUpdate(snapshot());
      timers[name] = setTimeout(go, ms[name]);
    };
    runners[name] = go;
    return go;
  }

  const onVisible = () => {
    if (stopped || !visible()) return;
    for (const name of [...paused]) { paused.delete(name); runners[name](); }
  };
  if (doc && doc.addEventListener) doc.addEventListener('visibilitychange', onVisible);
  timers.book = setTimeout(loop('book'), 0);
  timers.trades = setTimeout(loop('trades'), Math.min(150, ms.trades / 4));
  timers.deep = setTimeout(loop('deep'), Math.min(300, ms.deep / 4));

  return {
    snapshot,
    stop() {
      stopped = true;
      for (const k of Object.keys(timers)) clearTimeout(timers[k]);
      for (const c of ctrls) { try { c.abort(); } catch { /* already done */ } }
      ctrls.clear();
      if (doc && doc.removeEventListener) doc.removeEventListener('visibilitychange', onVisible);
    },
  };
}
