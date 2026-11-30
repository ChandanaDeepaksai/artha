// Public market data from Delta Exchange India (CORS-enabled REST + public WebSocket).
import { DELTA_ENV, MARKETS, normTicker, normCompactTicker, normMarkPrice, normCandles, RESOLUTIONS } from './core/markets.js';

const REST = DELTA_ENV.prod.rest;
const WS = DELTA_ENV.prod.ws;
const SEED = { BTC: 59300, ETH: 1650, XRP: 0.94, SOL: 70.6 };

async function getJSON(path, params, timeoutMs = 8000) {
  const qs = params ? '?' + new URLSearchParams(params).toString() : '';
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(`${REST}${path}${qs}`, { signal: ctrl.signal });
    if (!r.ok) throw new Error(`Delta ${r.status}`);
    const j = await r.json();
    return j.result;
  } finally {
    clearTimeout(t);
  }
}

/** Our four perpetuals, one small request each (/v2/tickers/{symbol}, ~1 KB) instead of the 300 KB list of every product. */
export async function fetchTickers() {
  const list = Object.values(MARKETS);
  const res = await Promise.allSettled(list.map((m) => getJSON(`/v2/tickers/${m.symbol}`)));
  const out = {};
  res.forEach((r, i) => {
    const t = r.status === 'fulfilled' ? normTicker(r.value) : null;
    if (t && t.mark != null && Number.isFinite(t.mark)) out[list[i].asset] = t;
  });
  if (!Object.keys(out).length) throw new Error('Delta tickers unavailable');
  return out;
}

export async function fetchCandles(symbol, resolution = '15m', count = 400) {
  const secs = (RESOLUTIONS.find((r) => r.id === resolution) || { secs: 900 }).secs;
  const end = Math.floor(Date.now() / 1000);
  return normCandles(await getJSON('/v2/history/candles', { resolution, symbol, start: end - secs * count, end }));
}

export async function fetchChain(asset) {
  return getJSON('/v2/tickers', { contract_types: 'call_options,put_options', underlying_asset_symbols: asset });
}

/** Synthetic fallback so the demo still moves when the network is unavailable. */
export function syntheticCandles(asset, resolution = '15m', count = 300) {
  const secs = (RESOLUTIONS.find((r) => r.id === resolution) || { secs: 900 }).secs;
  const end = Math.floor(Date.now() / 1000 / secs) * secs;
  let p = SEED[asset] || 100;
  const out = [];
  let seed = asset.charCodeAt(0) * 7919;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = count - 1; i >= 0; i--) {
    const vol = 0.004 * Math.sqrt(secs / 900);
    const o = p;
    const c = o * (1 + (rnd() - 0.5) * vol * 2);
    const h = Math.max(o, c) * (1 + rnd() * vol);
    const l = Math.min(o, c) * (1 - rnd() * vol);
    out.push({ time: end - i * secs, open: o, high: h, low: l, close: c, volume: 1000 + rnd() * 5000 });
    p = c;
  }
  const last = out[out.length - 1].close;
  const k = (SEED[asset] || last) / last;
  return out.map((c) => ({ ...c, open: c.open * k, high: c.high * k, low: c.low * k, close: c.close * k }));
}

/**
 * Live feed: tickers for all markets + candles for the selected chart.
 * - REST fills every market straight away (and keeps funding, open interest and volume fresh every 15 s).
 * - The public socket then streams prices: `mark_price` (~2 s), compact `ticker` (~5 s, 24 h stats) and candles.
 *   (Delta retired the documented `v2/ticker` channel on the public socket; it now answers "subscription forbidden".)
 * - If the socket can't connect, or connects but goes quiet for 8 s, REST polls every 4 s instead —
 *   and only if REST fails too does a synthetic walk keep the demo moving.
 */
const FAST_MS = 4000;
const DETAIL_MS = 15000;
const SILENT_MS = 8000;

export function createFeed({ onTicker, onCandle, onStatus }) {
  let ws = null;
  let closed = false;
  let candleSub = null;
  let retry = 0;
  let pollTimer = null;
  let pollEvery = 0;
  let synthTimer = null;
  let lastPush = 0; // when the socket last delivered a price
  const symbols = Object.values(MARKETS).map((m) => m.symbol);
  const ours = (sym) => Object.values(MARKETS).find((m) => m.symbol === sym) || null;
  let lastSynth = { ...SEED };
  const status = (s) => onStatus && onStatus(s);
  const socketLive = () => Date.now() - lastPush < SILENT_MS;

  const send = (msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const subCandles = () => {
    if (!candleSub) return;
    send({ type: 'subscribe', payload: { channels: [{ name: `candlestick_${candleSub.resolution}`, symbols: [candleSub.symbol] }] } });
  };

  async function poll() {
    try {
      const t = await fetchTickers();
      if (closed) return;
      const fresh = socketLive();
      for (const [asset, tk] of Object.entries(t)) {
        if (fresh) {
          // Keep the socket's fresher price; take the details only the REST ticker has.
          const { mark, last, change, ...detail } = tk;
          onTicker(asset, detail);
        } else onTicker(asset, tk);
      }
      stopSynthetic();
      if (!fresh) status('rest');
    } catch {
      if (closed || socketLive()) return;
      status('offline');
      startSynthetic();
    }
  }
  function every(ms) {
    if (closed || (pollTimer && pollEvery === ms)) return;
    if (pollTimer) clearInterval(pollTimer);
    pollEvery = ms;
    pollTimer = setInterval(poll, ms);
  }
  function pushed() {
    const was = socketLive();
    lastPush = Date.now();
    stopSynthetic();
    if (!was) { status('live'); every(DETAIL_MS); }
  }
  // A socket that is open but silent falls back to fast REST polling (and back again once prices flow).
  const watchdog = setInterval(() => {
    if (closed) return;
    if (!socketLive() && pollEvery !== FAST_MS) { every(FAST_MS); poll(); }
  }, 2000);

  function startSynthetic() {
    if (synthTimer) return;
    synthTimer = setInterval(() => {
      for (const m of Object.values(MARKETS)) {
        const p = lastSynth[m.asset] * (1 + (Math.random() - 0.5) * 0.0012);
        lastSynth[m.asset] = p;
        onTicker(m.asset, { symbol: m.symbol, mark: p, last: p, change: null, synthetic: true });
        if (candleSub && candleSub.symbol === m.symbol) onCandle && onCandle({ symbol: m.symbol, price: p, time: Math.floor(Date.now() / 1000) });
      }
    }, 1500);
  }
  function stopSynthetic() {
    if (synthTimer) { clearInterval(synthTimer); synthTimer = null; }
  }

  function onMessage(ev) {
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    const type = m && m.type;
    if (type === 'mark_price') {
      const t = normMarkPrice(m);
      const mk = t && ours(t.symbol);
      if (mk) { onTicker(mk.asset, t); pushed(); }
    } else if (type === 'ticker') {
      const t = normCompactTicker(m);
      const mk = t && ours(t.symbol);
      if (mk) { onTicker(mk.asset, t); pushed(); }
    } else if (type === 'v2/ticker' || (m && m.symbol && m.mark_price)) {
      const mk = ours(m.symbol);
      if (mk) { onTicker(mk.asset, normTicker(m)); pushed(); }
    } else if (type === 'funding_rate') {
      const mk = ours(m.symbol || m.sy);
      const f = Number(m.funding_rate);
      if (mk && m.funding_rate != null && Number.isFinite(f)) onTicker(mk.asset, { funding: f });
    } else if (typeof type === 'string' && type.startsWith('candlestick_')) {
      const res = type.replace('candlestick_', '');
      const secs = (RESOLUTIONS.find((r) => r.id === res) || { secs: 60 }).secs;
      const tsSec = Math.floor(Number(m.ts || m.timestamp || Date.now() * 1000) / 1e6);
      const cst = Number(m.candle_start_time ?? m.cst); // microseconds
      const start = cst ? Math.floor(cst / 1e6) : Math.floor(tsSec / secs) * secs;
      onCandle && onCandle({ symbol: m.sy || m.symbol, resolution: res, candle: { time: start, open: Number(m.o ?? m.open), high: Number(m.h ?? m.high), low: Number(m.l ?? m.low), close: Number(m.c ?? m.close), volume: Number(m.v ?? m.volume) || 0 } });
    }
  }

  function connect() {
    if (closed || typeof WebSocket === 'undefined') return;
    try {
      ws = new WebSocket(WS);
    } catch {
      return;
    }
    const opened = setTimeout(() => { if (ws && ws.readyState !== 1) { try { ws.close(); } catch { /* */ } } }, 6000);
    ws.onopen = () => {
      clearTimeout(opened);
      retry = 0;
      send({ type: 'subscribe', payload: { channels: [
        { name: 'mark_price', symbols: symbols.map((s) => `MARK:${s}`) },
        { name: 'ticker', symbols },
        { name: 'funding_rate', symbols },
      ] } });
      subCandles();
    };
    ws.onmessage = onMessage;
    ws.onclose = () => {
      clearTimeout(opened);
      if (closed) return;
      lastPush = 0;
      status('reconnecting');
      every(FAST_MS);
      poll();
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 1000 * 2 ** retry);
    };
    ws.onerror = () => { /* onclose handles it */ };
  }

  // REST first (every market filled within a second), then the socket.
  poll();
  every(FAST_MS);
  connect();
  return {
    setCandles(symbol, resolution) {
      if (candleSub) send({ type: 'unsubscribe', payload: { channels: [{ name: `candlestick_${candleSub.resolution}`, symbols: [candleSub.symbol] }] } });
      candleSub = { symbol, resolution };
      subCandles();
    },
    close() {
      closed = true;
      if (pollTimer) clearInterval(pollTimer);
      clearInterval(watchdog);
      stopSynthetic();
      if (ws) try { ws.close(); } catch { /* */ }
    },
  };
}
