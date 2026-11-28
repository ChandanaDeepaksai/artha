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
  if (!Number.isFinite(price)) return price;
  const t = tick || 0.01;
  const decimals = Math.max(0, (String(t).split('.')[1] || '').length);
  return Number((Math.round(price / t) * t).toFixed(decimals));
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
  if (compact && abs >= 1e6) body = `$${(abs / 1e6).toFixed(2)}M`;
  else if (compact && abs >= 1e4) body = `$${(abs / 1e3).toFixed(1)}K`;
  else body = `$${abs.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  if (n < 0) return `\u2212${body}`;
  return sign && n > 0 ? `+${body}` : body;
}

export const fmtPct = (r, dp = 2, sign = true) => {
  const v = (Number(r) || 0) * 100;
  return `${sign && v > 0 ? '+' : v < 0 ? '\u2212' : ''}${Math.abs(v).toFixed(dp)}%`;
};

/** Normalise a Delta ticker (REST or WebSocket v2/ticker) into a compact shape. */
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
