// Artha Trade — Quant lab: turns several strategies into one position per coin.
//
// Delta nets everything you hold in a market into one position, so strategies can't each trade on their own. Instead
// they vote: every strategy says how strongly it wants to be long or short each coin (−1…1), the votes are averaged by
// weight, and the result sets the direction and the size. `decide()` is the single place where that becomes an order.
// The history test below, the live bot and the demo all call it, so what was tested is what trades.
//
// Position rules (the same everywhere):
//   • Direction = the sign of the net vote. Out when the vote is weaker than `enter` (or `exit` once in).
//   • Size = your risk per trade ÷ the distance to the stop, scaled by how strong the vote is.
//   • The stop sits `stopAtr` average daily ranges away and rests on the exchange. It protects against a crash between
//     decisions; normally the vote closes the trade long before.
//   • Small changes are ignored (`band`), because every change costs fees. To grow a position the bot closes it and
//     opens a new, larger one: a plan's size, stop and risk are fixed when it is opened, which keeps live orders simple.
//   • After a stop, the same side is taken again only after `cool` hours.
import { votes, features, validSpec, warmDays } from './strategies.js';
import { HOUR, STEP } from './panel.js';

/** Cost of one fill per unit of notional: Delta India's 0.05 % taker fee + 18 % GST + 5 bps slippage. */
export const COST = 0.0005 * 1.18 + 0.0005;

export const BOOK_RULES = Object.freeze({ enter: 0.2, exit: 0.1, full: 0.6, band: 0.3, stopAtr: 3, cool: 24 });

const sign = (x) => (x > 0 ? 1 : x < 0 ? -1 : 0);

/** Weights that add up to 1 for the strategies that are switched on. */
export function bookWeights(book) {
  const on = (book || []).filter((b) => b && validSpec(b.spec) && !(b.weight <= 0));
  const sum = on.reduce((s, b) => s + (Number(b.weight) || 1), 0);
  return on.map((b) => ({ ...b, weight: sum > 0 ? (Number(b.weight) || 1) / sum : 0 }));
}

/** Position size wanted for a vote, as a fraction of a full position. */
export const levelFor = (vote, rules = BOOK_RULES) => Math.min(1, Math.abs(vote) / rules.full);

/**
 * What to do with one coin.
 * now: { vote (−1…1), side (current position: 1, −1 or 0), size (current size ÷ a full position), stoppedSide,
 *        sinceStop (hours) }
 * → { do: 'open' | 'close' | 'trim' | 'grow' | 'hold' | 'wait', side, level (size to end up with, 0…1), why }
 */
export function decide(now, rules = BOOK_RULES) {
  const v = Number(now.vote) || 0;
  const side = sign(now.side);
  const level = levelFor(v, rules);
  if (side !== 0) {
    if (sign(v) !== side || Math.abs(v) < rules.exit) return { do: 'close', side, level: 0, why: sign(v) === -side && Math.abs(v) >= rules.enter ? 'flip' : 'vote' };
    if (level < now.size - rules.band) return { do: 'trim', side, level, why: 'size' };
    if (level > now.size + rules.band) return { do: 'grow', side, level, why: 'size' };
    return { do: 'hold', side, level: now.size, why: 'vote' };
  }
  if (Math.abs(v) < rules.enter) return { do: 'wait', side: 0, level: 0, why: 'vote' };
  const want = sign(v);
  if (now.stoppedSide === want && now.sinceStop < rules.cool) return { do: 'wait', side: 0, level: 0, why: 'cool' };
  return { do: 'open', side: want, level, why: 'vote' };
}

/** Stop price for a new position. */
export const stopFor = (side, price, dailyRange, rules = BOOK_RULES) => price - side * rules.stopAtr * dailyRange;

/** Net vote per coin after each finished bar: net[a][k] is known when bar k has closed. */
export function bookVotes(lab, book) {
  const n = lab.panel.n;
  const net = {};
  for (const a of lab.assets) net[a] = new Float64Array(n);
  for (const b of bookWeights(book)) {
    const ready = warmDays(b.spec) * lab.perDay;
    for (const a of lab.assets) {
      if (b.coins && !b.coins.includes(a)) continue;
      const v = votes(lab, b.spec, a);
      for (let k = lab.panel.by[a].first + ready; k < n; k++) net[a][k] += b.weight * v[k];
    }
  }
  return net;
}

/**
 * The book right now, after the last finished bar in the panel. Strategies with weight 0 (on trial) are shown but
 * don't count.
 * → { at (unix s, when that bar closed), coins: { BTC: { vote, votes: [{ id, vote, weight, ready }], close, range, ready } } }
 */
export function bookView(lab, book) {
  const share = new Map(bookWeights(book).map((b) => [b.id, b.weight]));
  const n = lab.panel.n;
  const coins = {};
  for (const a of lab.assets) {
    const list = (book || []).filter((b) => b && validSpec(b.spec) && (!b.coins || b.coins.includes(a))).map((b) => {
      const ready = (n - lab.panel.by[a].first) / lab.perDay > warmDays(b.spec);
      return { id: b.id, weight: share.get(b.id) || 0, vote: ready ? votes(lab, b.spec, a)[n - 1] : 0, ready };
    });
    const r = features.atr(lab, a, 24, 14);
    const range = r.length ? r[r.length - 1] : NaN;
    coins[a] = { vote: list.reduce((s, x) => s + x.weight * x.vote, 0), votes: list, close: lab.panel.by[a].c[n - 1], range, ready: range > 0 && share.size > 0 && list.every((x) => x.ready || !x.weight) };
  }
  return { at: lab.end, coins };
}

export const BOOK_SIM = Object.freeze({ riskPct: 1, maxPositions: 4, maxNotional: 1, maxGross: 3, cost: COST, funding: true, dailyLossPct: 0 });

/** Size of a full position as a multiple of equity: your risk per trade over the loss at the stop, costs included. */
export const fullSize = (o, price, dailyRange, rules = BOOK_RULES) => Math.min(o.maxNotional, o.riskPct / 100 / ((rules.stopAtr * dailyRange) / price + 2 * o.cost));

/**
 * Trade the whole book over history with the rules above.
 * opts: { riskPct (% of equity lost if a full position hits its stop), maxPositions, maxNotional (× equity per coin),
 *         dailyLossPct (0 = off; when hit everything is closed until the next UTC day), cost, funding, rules, from, to,
 *         votes (net votes to use instead of the book's) }
 * → { ret (daily returns, one per UTC day), equity (per day), trades: [...], stops, turnover, open, days: [d0, d1) }
 */
export function simulateBook(lab, book, opts = {}) {
  const o = { ...BOOK_SIM, ...opts };
  const rules = { ...BOOK_RULES, ...(o.rules || {}) };
  const P = lab.panel;
  const D = lab.perDay;
  const bar = STEP * HOUR;
  const net = o.votes || bookVotes(lab, book);
  const nd = lab.days;
  const ret = new Float64Array(nd);
  const k0 = Math.max(1, o.from != null ? Math.ceil((o.from - P.t0) / bar) : 1);
  const k1 = o.to != null ? Math.min(P.n, Math.round((o.to - P.t0) / bar)) : P.n;
  const st = lab.assets.map((a) => ({ a, b: P.by[a], range: features.atr(lab, a, 24, 14), net: net[a], side: 0, qty: 0, stop: 0, entry: 0, stoppedSide: 0, stoppedAt: -1e9, t: null }));
  let equity = 1;
  let dayStart = 1;
  let halted = false;
  let stops = 0;
  let turnover = 0;
  const trades = [];
  const curve = new Float64Array(nd).fill(NaN);
  const pay = (s, amount) => { const fee = amount * o.cost; equity -= fee; turnover += amount; if (s.t) s.t.pnl -= fee; };
  const close = (s, px, k, why) => {
    pay(s, Math.abs(s.qty) * px);
    trades.push({ asset: s.a, side: s.side, in: s.t.in, out: P.t0 + k * bar, entry: s.entry, exit: px, pnl: s.t.pnl / s.t.eq, r: s.t.pnl / s.t.eq / s.t.risk, why });
    if (why === 'stop') { stops += 1; s.stoppedSide = s.side; s.stoppedAt = k; } else s.stoppedSide = 0;
    s.side = 0;
    s.qty = 0;
    s.t = null;
  };
  for (let k = k0; k < k1; k++) {
    const day = Math.floor(k / D);
    if (k % D === 0 || k === k0) { dayStart = equity; halted = false; }
    // 1. Decide on what had closed before this bar, trade at its open.
    const open = [];
    for (const s of st) {
      const px = s.b.o[k];
      const rg = day > 0 ? s.range[day - 1] : NaN; // the last finished day's average range
      if (!(px > 0) || !(rg > 0)) continue;
      const v = s.net[k - 1];
      const full = fullSize(o, px, rg, rules);
      const size = s.side ? (Math.abs(s.qty) * px) / equity / full : 0;
      const d = halted ? { do: s.side ? 'close' : 'wait', why: 'halt' } : decide({ vote: v, side: s.side, size, stoppedSide: s.stoppedSide, sinceStop: (k - s.stoppedAt) * STEP }, rules);
      if (d.do === 'close') { close(s, px, k, d.why); if (d.why === 'flip') open.push({ s, px, rg, full, side: sign(v), level: levelFor(v, rules) }); }
      else if (d.do === 'trim') {
        pay(s, Math.abs(s.qty) * (1 - d.level / size) * px);
        s.qty *= d.level / size;
      } else if (d.do === 'grow') { const side = s.side; close(s, px, k, 'grow'); open.push({ s, px, rg, full, side, level: d.level }); }
      else if (d.do === 'open') open.push({ s, px, rg, full, side: d.side, level: d.level });
    }
    open.sort((x, y) => y.level - x.level);
    for (const c of open) {
      const used = st.filter((s) => s.side);
      if (used.length >= o.maxPositions) break;
      const gross = used.reduce((g, s) => g + (Math.abs(s.qty) * s.b.o[k]) / equity, 0);
      const w = Math.min(c.full * c.level, Math.max(0, o.maxGross - gross));
      if (!(w > 1e-4)) continue;
      const s = c.s;
      s.side = c.side;
      s.qty = (c.side * w * equity) / c.px;
      s.entry = c.px;
      s.stop = stopFor(c.side, c.px, c.rg, rules);
      s.t = { in: P.t0 + k * bar, eq: equity, risk: (o.riskPct / 100) * (w / c.full), pnl: 0 };
      pay(s, w * equity);
    }
    // 2. The bar plays out: the stop is checked first (a gap fills at the open), then the rest is marked.
    for (const s of st) {
      if (!s.side) continue;
      const px = s.b.o[k];
      const hit = s.side > 0 ? s.b.l[k] <= s.stop : s.b.h[k] >= s.stop;
      const end = hit ? (s.side > 0 ? Math.min(s.stop, px) : Math.max(s.stop, px)) : k + 1 < P.n ? s.b.o[k + 1] : s.b.c[k];
      const g = s.qty * (end - px) - (o.funding && !hit ? s.qty * end * s.b.f[k] : 0);
      equity += g;
      s.t.pnl += g;
      if (hit) close(s, end, k, 'stop');
    }
    if (o.dailyLossPct > 0 && !halted && equity < dayStart * (1 - o.dailyLossPct / 100)) halted = true;
    if (k % D === D - 1 || k === k1 - 1) { ret[day] = equity / dayStart - 1; curve[day] = equity; }
  }
  const open = {};
  for (const s of st) if (s.side) open[s.a] = { side: s.side, entry: s.entry, stop: s.stop, since: s.t.in, pnl: s.t.pnl / s.t.eq };
  return { ret, equity: curve, trades, stops, turnover, open, days: [Math.floor(k0 / D), Math.ceil(k1 / D)] };
}
