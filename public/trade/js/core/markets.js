// Delta Exchange India market metadata + helpers (pure; browser + Node).
// Product ids are refreshed from /v2/products at runtime; these are sane defaults.

export const DELTA_ENV = {
  prod: {
    label: 'Delta Exchange India',
    rest: 'https://api.india.delta.exchange',
    ws: 'wss://public-socket.india.delta.exchange',
    web: 'https://www.delta.exchange/app',
  },
  testnet: {
    label: 'Delta Exchange India — Demo (testnet)',
    rest: 'https://cdn-ind.testnet.deltaex.org',
    ws: 'wss://socket-ind-pub.testnet.deltaex.org',
    web: 'https://demo.delta.exchange/app',
  },
};

export const MARKETS = {
  BTC: { asset: 'BTC', name: 'Bitcoin', symbol: 'BTCUSD', productId: 27, contractValue: 0.001, tick: 0.5, maxLeverage: 200, options: true, dp: 1, color: '#F7931A' },
  ETH: { asset: 'ETH', name: 'Ethereum', symbol: 'ETHUSD', productId: 3136, contractValue: 0.01, tick: 0.05, maxLeverage: 200, options: true, dp: 2, color: '#8C8CF7' },
  XRP: { asset: 'XRP', name: 'XRP', symbol: 'XRPUSD', productId: 14969, contractValue: 1, tick: 0.0001, maxLeverage: 100, options: false, dp: 4, color: '#3FA9F5' },
  SOL: { asset: 'SOL', name: 'Solana', symbol: 'SOLUSD', productId: 14823, contractValue: 1, tick: 0.0001, maxLeverage: 100, options: false, dp: 2, color: '#14F195' },
};
export const ASSETS = Object.keys(MARKETS);

export const FEES = { taker: 0.0005, maker: 0.0002 }; // Delta India futures (approx.) — editable in risk settings

export const marketFor = (assetOrSymbol) => {
  const k = String(assetOrSymbol || '').toUpperCase().replace(/USDT?$|USD$/, '');
  return MARKETS[k] || null;
};

export function roundToTick(price, tick) {
  const p = typeof price === 'string' && price.trim() !== '' ? Number(price) : price;
  if (!Number.isFinite(p)) return price;
  const t = Number(tick) > 0 ? Number(tick) : 0.01;
  // Decimals of the tick, also for ticks that print in exponent form (String(1e-7) === '1e-7').
  let decimals = 0;
  while (decimals < 12 && Math.abs(Math.round(t * 10 ** decimals) - t * 10 ** decimals) > 1e-9) decimals++;
  return Number((Math.round(p / t) * t).toFixed(decimals));
}

export function fmtPrice(asset, p) {
  if (p == null || !Number.isFinite(Number(p))) return '—';
  const m = MARKETS[asset] || null;
  const n = Number(p);
  const dp = m ? m.dp : n >= 1000 ? 1 : n >= 1 ? 3 : 5;
  return n.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
}

export function fmtUsd(v, { sign = false, dp = 2, compact = false } = {}) {
  const n = Number(v) || 0;
  const abs = Math.abs(n);
  let body;
  if (compact && abs >= 1e9) body = `$${(abs / 1e9).toFixed(2)}B`;
  else if (compact && abs >= 1e6) body = `$${(abs / 1e6).toFixed(2)}M`;
  else if (compact && abs >= 1e4) body = `$${(abs / 1e3).toFixed(1)}K`;
  else body = `$${abs.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  if (n < 0) return `\u2212${body}`;
  return sign && n > 0 ? `+${body}` : body;
}

export const fmtPct = (r, dp = 2, sign = true) => {
  const v = (Number(r) || 0) * 100;
  return `${sign && v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(dp)}%`;
};

/** Normalise a Delta ticker (REST /v2/tickers or the documented WebSocket v2/ticker) into a compact shape. */
export function normTicker(t) {
  if (!t) return null;
  const num = (x) => (x == null || x === '' ? null : Number(x));
  const close = num(t.close ?? t.c);
  const open = num(t.open ?? t.o);
  const mark = num(t.mark_price) ?? close;
  return {
    symbol: t.symbol || t.sy,
    mark,
    last: close ?? mark,
    open,
    high: num(t.high ?? t.h),
    low: num(t.low ?? t.l),
    change: open ? (close ?? mark) / open - 1 : null,
    volumeUsd: num(t.turnover_usd),
    funding: num(t.funding_rate),
    oiUsd: num(t.oi_value_usd),
    bid: num(t.quotes && t.quotes.best_bid),
    ask: num(t.quotes && t.quotes.best_ask),
    ts: num(t.timestamp),
  };
}

const numOrNull = (x) => (x == null || x === '' || !Number.isFinite(Number(x)) ? null : Number(x));

/**
 * Delta India's public socket sends compact `ticker` messages (about every 5 s per market):
 * { type: 'ticker', sy, ts, d: [{ s, m, ohlc: [open, high, low, close], oi: [contracts, …], q: [ask, askSize, bid, bidSize],
 * to: [turnover, turnoverUsd] }] }. Funding isn't included (it comes from REST). Same shape as normTicker.
 */
export function normCompactTicker(msg) {
  const d = msg && Array.isArray(msg.d) ? msg.d[0] : null;
  if (!d) return null;
  const sym = d.s || msg.sy || msg.symbol;
  const [open, high, low, close] = Array.isArray(d.ohlc) ? d.ohlc.map(numOrNull) : [];
  const mark = numOrNull(d.m) ?? close ?? null;
  if (!sym || mark == null) return null;
  const mk = marketFor(sym);
  const contracts = Array.isArray(d.oi) ? numOrNull(d.oi[0]) : null;
  const q = Array.isArray(d.q) ? [numOrNull(d.q[0]), numOrNull(d.q[2])].filter((x) => x != null) : [];
  return {
    symbol: sym,
    mark,
    last: close ?? mark,
    open: open ?? null,
    high: high ?? null,
    low: low ?? null,
    change: open ? (close ?? mark) / open - 1 : null,
    volumeUsd: Array.isArray(d.to) ? numOrNull(d.to[1] ?? d.to[0]) : null,
    oiUsd: contracts != null && mk && mk.symbol === sym ? contracts * mk.contractValue * mark : null,
    bid: q.length === 2 ? Math.min(...q) : null,
    ask: q.length === 2 ? Math.max(...q) : null,
    ts: numOrNull(msg.ts),
  };
}

/** `mark_price` socket messages (about every 2 s): { type: 'mark_price', sy: 'MARK:BTCUSD', p: '59412.16' } → { symbol, mark }. */
export function normMarkPrice(msg) {
  const sym = String((msg && (msg.sy || msg.symbol)) || '').replace(/^MARK:/, '');
  const p = numOrNull(msg && (msg.p ?? msg.price));
  return sym && p != null ? { symbol: sym, mark: p } : null;
}

/** Delta candles come newest-first with `time` in seconds; return oldest-first numbers. */
export function normCandles(result) {
  return (result || [])
    .map((c) => ({ time: Number(c.time), open: Number(c.open), high: Number(c.high), low: Number(c.low), close: Number(c.close), volume: Number(c.volume) || 0 }))
    .filter((c) => Number.isFinite(c.open))
    .sort((a, b) => a.time - b.time);
}

export const RESOLUTIONS = [
  { id: '1m', secs: 60 }, { id: '5m', secs: 300 }, { id: '15m', secs: 900 }, { id: '1h', secs: 3600 },
  { id: '4h', secs: 14400 }, { id: '1d', secs: 86400 },
];
