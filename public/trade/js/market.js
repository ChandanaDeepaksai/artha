// Public market data from Delta Exchange India (CORS-enabled REST + public WebSocket).
import { DELTA_ENV, MARKETS, normTicker, normCandles, RESOLUTIONS } from './core/markets.js';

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

export async function fetchTickers() {
  const res = await getJSON('/v2/tickers', { contract_types: 'perpetual_futures' });
  const out = {};
  for (const m of Object.values(MARKETS)) {
    const t = (res || []).find((x) => x.symbol === m.symbol);
    if (t) out[m.asset] = normTicker(t);
  }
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
 * Falls back to REST polling (and finally a synthetic walk) if the socket can't connect.
 */
export function createFeed({ onTicker, onCandle, onStatus }) {
  let ws = null;
  let closed = false;
  let candleSub = null;
  let retry = 0;
  let pollTimer = null;
  let synthTimer = null;
  const symbols = Object.values(MARKETS).map((m) => m.symbol);
  const assetOf = (sym) => Object.values(MARKETS).find((m) => m.symbol === sym);
  let lastSynth = { ...SEED };

  const send = (msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
  const subCandles = () => {
    if (!candleSub) return;
    send({ type: 'subscribe', payload: { channels: [{ name: `candlestick_${candleSub.resolution}`, symbols: [candleSub.symbol] }] } });
  };

  function startPolling() {
    if (pollTimer) return;
    const poll = async () => {
      try {
        const t = await fetchTickers();
        for (const [asset, tk] of Object.entries(t)) onTicker(asset, tk);
        onStatus && onStatus('rest');
        if (synthTimer) { clearInterval(synthTimer); synthTimer = null; }
      } catch {
        onStatus && onStatus('offline');
        startSynthetic();
      }
    };
    poll();
    pollTimer = setInterval(poll, 4000);
  }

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

  function connect() {
    if (closed || typeof WebSocket === 'undefined') { startPolling(); return; }
    try {
      ws = new WebSocket(WS);
    } catch {
      startPolling();
      return;
    }
    const opened = setTimeout(() => { if (ws && ws.readyState !== 1) { try { ws.close(); } catch { /* */ } startPolling(); } }, 6000);
    ws.onopen = () => {
      clearTimeout(opened);
      retry = 0;
      if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
      send({ type: 'subscribe', payload: { channels: [{ name: 'v2/ticker', symbols }] } });
      subCandles();
      onStatus && onStatus('live');
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch { return; }
      if (m.type === 'v2/ticker' || (m.symbol && m.mark_price)) {
        const mk = assetOf(m.symbol);
        if (mk) onTicker(mk.asset, normTicker(m));
      } else if (typeof m.type === 'string' && m.type.startsWith('candlestick_')) {
        const res = m.type.replace('candlestick_', '');
        const secs = (RESOLUTIONS.find((r) => r.id === res) || { secs: 60 }).secs;
        const tsSec = Math.floor(Number(m.ts || m.timestamp || Date.now() * 1000) / 1e6);
        const start = Number(m.candle_start_time) ? Math.floor(Number(m.candle_start_time) / 1e6) : Math.floor(tsSec / secs) * secs;
        onCandle && onCandle({ symbol: m.sy || m.symbol, resolution: res, candle: { time: start, open: Number(m.o ?? m.open), high: Number(m.h ?? m.high), low: Number(m.l ?? m.low), close: Number(m.c ?? m.close), volume: Number(m.v ?? m.volume) || 0 } });
      }
    };
    ws.onclose = () => {
      clearTimeout(opened);
      if (closed) return;
      onStatus && onStatus('reconnecting');
      startPolling();
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 1000 * 2 ** retry);
    };
    ws.onerror = () => { /* onclose handles it */ };
  }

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
      if (synthTimer) clearInterval(synthTimer);
      if (ws) try { ws.close(); } catch { /* */ }
    },
  };
}
