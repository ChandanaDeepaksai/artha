// Price history for the Quant lab's research runs. Two sources, both public and free of keys:
//   • futuresHistory(): Binance's public archive of USD-M futures (4-hour candles and the funding actually paid) from
//     2020 on. Long history is what makes the tests worth anything, and it is only read, never traded on.
//   • deltaHistory(): Delta Exchange India's own candles and funding (since early 2024). The fallback when the archive
//     can't be reached, and the source for every live decision.
import { fetchWithTimeout } from './http.js';
import { MARKETS, normCandles } from '../../public/trade/js/core/markets.js';
import { HOUR, STEP, USUAL_FUNDING, deltaFunding, fillFunding } from '../../public/trade/js/core/quant/panel.js';

const ARCHIVE = 'https://data.binance.vision/data/futures/um';
const BAR = STEP * HOUR;

/** The text of the first file in a zip archive. */
export async function unzipFirst(input) {
  const { inflateRawSync } = await import('node:zlib');
  const buf = Buffer.from(input);
  let e = buf.length - 22;
  while (e >= 0 && buf.readUInt32LE(e) !== 0x06054b50) e -= 1;
  if (e < 0) throw new Error('not a zip file');
  const cd = buf.readUInt32LE(e + 16);
  if (cd + 46 > buf.length || buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('damaged zip file');
  const method = buf.readUInt16LE(cd + 10);
  const size = buf.readUInt32LE(cd + 20);
  const at = buf.readUInt32LE(cd + 42);
  if (at + 30 > buf.length || buf.readUInt32LE(at) !== 0x04034b50) throw new Error('damaged zip file');
  const start = at + 30 + buf.readUInt16LE(at + 26) + buf.readUInt16LE(at + 28);
  const data = buf.subarray(start, start + size);
  if (method !== 0 && method !== 8) throw new Error(`zip method ${method} is not supported`);
  return (method === 0 ? data : inflateRawSync(data, { maxOutputLength: 20e6 })).toString('utf8');
}

const rows = (text) => text.split('\n').map((l) => l.trim().split(',')).filter((r) => /^\d/.test(r[0] || ''));
const toSec = (v) => { const n = Number(v); return Math.floor(n > 1e14 ? n / 1e6 : n / 1e3); };

/** Months from `from` up to the month before `now`, then the days of the current month (as the archive is laid out). */
export function archiveFiles(from, now) {
  const months = [];
  const days = [];
  const d = new Date(from * 1000);
  let y = d.getUTCFullYear();
  let m = d.getUTCMonth();
  const n = new Date(now * 1000);
  while (y < n.getUTCFullYear() || (y === n.getUTCFullYear() && m < n.getUTCMonth())) { months.push(`${y}-${String(m + 1).padStart(2, '0')}`); m += 1; if (m > 11) { m = 0; y += 1; } }
  // Yesterday is the newest finished day. In the first days of a month last month's file may not be out yet.
  const first = Date.UTC(n.getUTCFullYear(), n.getUTCMonth() - (n.getUTCDate() <= 3 ? 1 : 0), 1);
  for (let t = first; t < Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()); t += 864e5) days.push(new Date(t).toISOString().slice(0, 10));
  return { months, days };
}

async function pool(jobs, size) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, jobs.length) }, async () => { while (next < jobs.length) { const i = next; next += 1; out[i] = await jobs[i](); } }));
  return out;
}

/**
 * Archive history. → { candles: { BTC: [...] }, funding: { BTC: [{ time, rate }] }, source }
 * A missing file (404: the coin wasn't listed yet, or the day isn't published) is skipped; anything else is retried,
 * then fails the whole load, so a half-read history can never pass for a full one.
 */
export async function futuresHistory({ coins, from, now = Date.now() / 1000, fetchImpl = (...a) => fetch(...a), onProgress = null, size = 8, tries = 3, wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const { months, days } = archiveFiles(from, now);
  let done = 0;
  const total = coins.length * (months.length * 2 + days.length);
  const get = async (path) => {
    let err;
    for (let k = 0; k < tries; k++) {
      try {
        const r = await fetchWithTimeout(fetchImpl, `${ARCHIVE}/${path}`, {}, { timeoutMs: 20000, message: `The price archive did not answer in time (${path})` });
        if (r.status === 404) return null;
        if (!r.ok) throw new Error(`The price archive answered ${r.status} (${path})`);
        return await unzipFirst(await r.arrayBuffer());
      } catch (e) { err = e; await wait(500 * (k + 1)); }
    }
    throw err;
  };
  const step = async (path) => { const t = await get(path); done += 1; if (onProgress && done % 20 === 0) onProgress({ done, total }); return t; };
  const candles = {};
  const funding = {};
  for (const a of coins) {
    const s = `${a}USDT`;
    const kl = await pool([...months.map((m) => () => step(`monthly/klines/${s}/4h/${s}-4h-${m}.zip`)), ...days.map((d) => () => step(`daily/klines/${s}/4h/${s}-4h-${d}.zip`))], size);
    const by = new Map();
    for (const t of kl) if (t) for (const r of rows(t)) { const time = toSec(r[0]); by.set(time, { time, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]), volume: Number(r[7]) || 0 }); }
    candles[a] = [...by.values()].filter((c) => c.time >= from).sort((x, y) => x.time - y.time);
    const fu = await pool(months.map((m) => () => step(`monthly/fundingRate/${s}/${s}-fundingRate-${m}.zip`)), size);
    const fb = new Map();
    for (const t of fu) if (t) for (const r of rows(t)) { const time = Math.round(toSec(r[0]) / HOUR) * HOUR; fb.set(time, Number(r[2])); }
    funding[a] = fillFunding([...fb].map(([time, rate]) => ({ time, rate })), candles[a]);
  }
  if (!coins.some((a) => candles[a].length > 500)) throw new Error('The price archive returned no usable history');
  return { candles, funding, source: 'Binance USD-M futures archive' };
}

/**
 * Delta's own history, paged backwards (at most 4,000 bars per request). delta: worker/lib/delta.js client.
 * bars: how many 4-hour bars to go back. → { candles, funding, source }
 */
export async function deltaHistory({ delta, coins, bars = 8000, now = Date.now() / 1000, withFunding = true, onProgress = null }) {
  const page = 3900;
  const series = async (symbol) => {
    const by = new Map();
    let end = Math.floor(now);
    let left = bars;
    while (left > 0) {
      const want = Math.min(page, left);
      const list = await delta.publicGet('/v2/history/candles', { resolution: '4h', symbol, start: end - want * BAR, end });
      const got = Array.isArray(list) ? list.filter((r) => r && !by.has(Number(r.time))) : [];
      if (!got.length) break;
      for (const r of got) by.set(Number(r.time), r);
      end = Math.min(...got.map((r) => Number(r.time))) - 1;
      left -= want;
    }
    return [...by.values()];
  };
  const candles = {};
  const funding = {};
  let done = 0;
  for (const a of coins) {
    const sym = MARKETS[a].symbol;
    candles[a] = normCandles(await series(sym));
    // A new listing starts with hours in which nobody traded; those flat bars would only confuse the tests.
    const first = candles[a].findIndex((c) => c.volume > 0);
    candles[a] = first > 0 ? candles[a].slice(first) : candles[a];
    funding[a] = withFunding ? fillFunding(deltaFunding(await series(`FUNDING:${sym}`)), candles[a]) : USUAL_FUNDING;
    done += 1;
    if (onProgress) onProgress({ done, total: coins.length });
  }
  return { candles, funding, source: 'Delta Exchange India' };
}
