// Artha Trade — Quant lab: the building blocks strategies are made of.
//
// A strategy ("spec") is plain data: { f: family, band, side, mkt }.
//   f     the idea (trend, breakout, …)
//   band  how fast it is: fast, mid, slow or all look-backs
//   side  both directions, long only, short only, or `mix` (half both, half long only: it can short, but leans long)
//   mkt   market check: longs only while Bitcoin is above its N-day average, shorts only while below.
//         0 = no check, `mix` = the average of the 50, 100 and 200-day checks
//
// One strategy is never one lucky setting. Each family lists a small grid of settings, and the strategy is the AVERAGE
// VOTE of every setting in its band: +1 = all of them want to be long, −1 = all short, 0 = no agreement. Research on
// six years of prices showed why (docs/QUANT_LAB.md): the setting with the best past was often one of the worse ones
// afterwards, while the average of all of them held up.
//
// Votes are made on finished 4-hour bars (daily rules change only at 00:00 UTC) and act from the next bar's open.
import { sma, ema, highest, lowest, stdev, change, atr, rsi, rank, efficiency } from './series.js';
import { STEP } from './panel.js';

const barsOf = (days, tf) => Math.max(2, Math.round((days * 24) / tf));

/** Steps a long / short / flat state through the bars. want(i, cur) returns the next state. */
function walk(n, want) {
  const pos = new Int8Array(n);
  let cur = 0;
  for (let i = 0; i < n; i++) { cur = want(i, cur) | 0; pos[i] = cur; }
  return pos;
}

// Cached inputs (one copy per coin, timeframe and length, shared by every strategy).
export const features = {
  close: (lab, a, tf) => lab.bars(tf).by[a].c,
  sma: (lab, a, tf, n) => lab.feat(`sma|${a}|${tf}|${n}`, () => sma(lab.bars(tf).by[a].c, n)),
  ema: (lab, a, tf, n) => lab.feat(`ema|${a}|${tf}|${n}`, () => ema(lab.bars(tf).by[a].c, n)),
  hi: (lab, a, tf, n) => lab.feat(`hi|${a}|${tf}|${n}`, () => highest(lab.bars(tf).by[a].h, n)),
  lo: (lab, a, tf, n) => lab.feat(`lo|${a}|${tf}|${n}`, () => lowest(lab.bars(tf).by[a].l, n)),
  atr: (lab, a, tf, n) => lab.feat(`atr|${a}|${tf}|${n}`, () => { const b = lab.bars(tf).by[a]; return atr(b.h, b.l, b.c, n); }),
  rsi: (lab, a, tf, n) => lab.feat(`rsi|${a}|${tf}|${n}`, () => rsi(lab.bars(tf).by[a].c, n)),
  chg: (lab, a, tf, n) => lab.feat(`chg|${a}|${tf}|${n}`, () => change(lab.bars(tf).by[a].c, n)),
  sd1: (lab, a, tf, n) => lab.feat(`sd1|${a}|${tf}|${n}`, () => stdev(change(lab.bars(tf).by[a].c, 1), n)),
  sd: (lab, a, tf, n) => lab.feat(`sd|${a}|${tf}|${n}`, () => stdev(lab.bars(tf).by[a].c, n)),
  eff: (lab, a, tf, n) => lab.feat(`eff|${a}|${tf}|${n}`, () => efficiency(lab.bars(tf).by[a].c, n)),
  /** How narrow the last n bars' range is compared with the past 90 days: 0 = tightest, 1 = widest. */
  quiet: (lab, a, tf, n) => lab.feat(`quiet|${a}|${tf}|${n}`, () => { const c = lab.bars(tf).by[a].c; const h = features.hi(lab, a, tf, n); const l = features.lo(lab, a, tf, n); return rank(c.map((v, i) => (h[i] - l[i]) / v), barsOf(90, tf)); }),
  /** Average funding over n bars, as a yearly rate. */
  fund: (lab, a, tf, n) => lab.feat(`fund|${a}|${tf}|${n}`, () => { const k = (365 * 24) / tf; return sma(lab.bars(tf).by[a].f, n).map((x) => x * k); }),
};
const F = features;

/**
 * Families. `space` lists every setting tried (look-backs in days, tf = hours per bar), `speed` says which setting
 * makes the rule fast or slow, `bands` which of its values belong to each speed.
 */
export const FAMILIES = [
  {
    id: 'trend', name: 'Trend vote', icon: 'trending_up', speed: 'look',
    idea: 'Big crypto moves tend to run for weeks. Several look-back periods vote on the direction, and it trades when they agree.',
    space: { look: [5, 7, 10, 14, 20, 28, 40], need: [2, 3], tf: [4, 24] },
    bands: { fast: [5, 7, 10], mid: [10, 14, 20], slow: [20, 28, 40] },
    reach: (p) => p.look * 4,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const [x, y, z] = [1, 2, 4].map((k) => F.chg(lab, a, p.tf, barsOf(p.look * k, p.tf)));
      return walk(c.length, (i, cur) => {
        if (z[i] !== z[i]) return 0;
        const up = (x[i] > 0 ? 1 : 0) + (y[i] > 0 ? 1 : 0) + (z[i] > 0 ? 1 : 0);
        if (up >= p.need) return 1;
        if (3 - up >= p.need) return -1;
        return cur > 0 && up >= 2 ? 1 : cur < 0 && up <= 1 ? -1 : 0;
      });
    },
    say: (d) => `Compares today's price with the price ${d} ago, and with two and four times that. Goes with the direction when most of them agree and gets out when they no longer do.`,
  },
  {
    id: 'breakout', name: 'Breakout', icon: 'north_east', speed: 'look',
    idea: 'A close beyond the highest or lowest price of recent weeks often starts a longer move.',
    space: { look: [5, 7, 10, 14, 20, 28, 40, 56], leave: [0.25, 0.5, 1], tf: [4, 24] },
    bands: { fast: [5, 7, 10], mid: [14, 20], slow: [28, 40, 56] },
    reach: (p) => p.look,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const n = barsOf(p.look, p.tf);
      const m = barsOf(p.look * p.leave, p.tf);
      const hi = F.hi(lab, a, p.tf, n);
      const lo = F.lo(lab, a, p.tf, n);
      const xh = F.hi(lab, a, p.tf, m);
      const xl = F.lo(lab, a, p.tf, m);
      return walk(c.length, (i, cur) => {
        if (i < 1 || hi[i - 1] !== hi[i - 1]) return 0;
        if (c[i] > hi[i - 1]) return 1;
        if (c[i] < lo[i - 1]) return -1;
        if (cur > 0 && c[i] < xl[i - 1]) return 0;
        if (cur < 0 && c[i] > xh[i - 1]) return 0;
        return cur;
      });
    },
    say: (d) => `Buys when the price closes above its highest point of the last ${d} and sells short below its lowest. Leaves when the price falls back through a shorter range.`,
  },
  {
    id: 'average', name: 'Moving-average trend', icon: 'show_chart', speed: 'look',
    idea: 'Staying on the right side of a slow average avoids the worst falls. A buffer stops it flipping on every wobble.',
    space: { look: [7, 10, 14, 20, 28, 40, 56, 80], band: [0, 0.5, 1, 2], tf: [4, 24] },
    bands: { fast: [7, 10, 14], mid: [20, 28], slow: [40, 56, 80] },
    reach: (p) => p.look * 2,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const m = F.ema(lab, a, p.tf, barsOf(p.look, p.tf));
      const r = F.atr(lab, a, 24, 14);
      const per = 24 / p.tf;
      return walk(c.length, (i, cur) => {
        const rg = r[Math.floor((i + 1) / per) - 1]; // the last finished daily range
        if (m[i] !== m[i] || !(rg > 0)) return 0;
        const d = (c[i] - m[i]) / rg;
        if (d > p.band) return 1;
        if (d < -p.band) return -1;
        return (cur > 0 && d > 0) || (cur < 0 && d < 0) ? cur : 0;
      });
    },
    say: (d) => `Holds long above the ${d} average price and short below it, once the price is clear of the average by a margin.`,
  },
  {
    id: 'burst', name: 'Momentum burst', icon: 'bolt', speed: 'hold',
    idea: 'An unusually large move for that coin often carries on for days as slower money follows.',
    space: { win: [0.5, 1, 2, 3, 5], k: [1, 1.5, 2, 2.5], hold: [2, 4, 7, 14], tf: [4] },
    bands: { fast: [2, 4], mid: [4, 7], slow: [7, 14] },
    reach: () => 30,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const n = barsOf(p.win, p.tf);
      const g = F.chg(lab, a, p.tf, n);
      const s = F.sd1(lab, a, p.tf, barsOf(30, p.tf));
      const H = barsOf(p.hold, p.tf);
      const q = p.k * Math.sqrt(n);
      let left = 0;
      return walk(c.length, (i, cur) => {
        if (s[i] !== s[i] || g[i] !== g[i]) { left = 0; return 0; }
        const z = g[i] / s[i];
        if (z > q) { left = H; return 1; }
        if (z < -q) { left = H; return -1; }
        if (cur !== 0) { left -= 1; if (left <= 0) return 0; }
        return cur;
      });
    },
    say: (d) => `When a coin moves far more than usual within hours or days, goes with the move and holds for ${d} (longer if another burst follows).`,
  },
  {
    id: 'squeeze', name: 'Quiet-then-break', icon: 'compress', speed: 'look',
    idea: 'Markets alternate between quiet and wild. A break out of an unusually tight range tends to travel further than an ordinary one.',
    space: { look: [5, 10, 20, 30], quiet: [0.2, 0.35, 0.5], hold: [5, 10, 20], tf: [4] },
    bands: { fast: [5, 10], mid: [10, 20], slow: [20, 30] },
    reach: (p) => 90 + p.look,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const n = barsOf(p.look, p.tf);
      const hi = F.hi(lab, a, p.tf, n);
      const lo = F.lo(lab, a, p.tf, n);
      const q = F.quiet(lab, a, p.tf, n);
      const H = barsOf(p.hold, p.tf);
      let left = 0;
      return walk(c.length, (i, state) => {
        let cur = state;
        if (i < 1 || q[i - 1] !== q[i - 1]) { left = 0; return 0; }
        if (cur !== 0) { left -= 1; if (left <= 0) cur = 0; }
        if (q[i - 1] <= p.quiet) {
          if (c[i] > hi[i - 1]) { left = H; return 1; }
          if (c[i] < lo[i - 1]) { left = H; return -1; }
        }
        return cur;
      });
    },
    say: (d) => `Waits until a coin's ${d} range is unusually tight, then goes with a close outside it and holds for one to three weeks.`,
  },
  {
    id: 'leader', name: 'Relative strength', icon: 'leaderboard', speed: 'look', cross: true,
    idea: 'Coins that lead keep leading for a while. It holds the strongest if it is rising and shorts the weakest if it is falling.',
    space: { look: [5, 7, 10, 14, 20, 28, 40, 60], keep: [1, 2], tf: [24] },
    bands: { fast: [5, 7, 10], mid: [14, 20], slow: [28, 40, 60] },
    reach: (p) => Math.max(30, p.look),
    signal: (lab, a, p) => lab.feat(`leader|${p.look}|${p.keep}|1`, () => ranked(lab, p, true))[a],
    say: (d) => `Ranks the coins by their ${d} move, adjusted for how jumpy each one is. Buys the strongest if it is rising and shorts the weakest if it is falling.`,
  },
  {
    id: 'spread', name: 'Strong vs weak', icon: 'compare_arrows', speed: 'look', cross: true, neutral: true,
    idea: 'Buying the strongest coin and shorting the weakest earns the gap between them, whichever way the whole market goes.',
    space: { look: [5, 7, 10, 14, 20, 28, 40, 60], keep: [1, 2], tf: [24] },
    bands: { fast: [5, 7, 10], mid: [14, 20], slow: [28, 40, 60] },
    reach: (p) => Math.max(30, p.look),
    signal: (lab, a, p) => lab.feat(`leader|${p.look}|${p.keep}|0`, () => ranked(lab, p, false))[a],
    say: (d) => `Ranks the coins by their ${d} move and always holds the strongest against the weakest, so it doesn't depend on the market's direction.`,
  },
  {
    id: 'dip', name: 'Buy the dip in a trend', icon: 'south_east', speed: 'look',
    idea: 'Inside a healthy uptrend, sharp dips are often forced selling that bounces. The trend check avoids catching falling knives.',
    space: { look: [14, 20, 28, 40, 56, 80], low: [10, 20, 30], hold: [3, 7], tf: [4, 24] },
    bands: { fast: [14, 20], mid: [28, 40], slow: [56, 80] },
    reach: (p) => p.look,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const m = F.sma(lab, a, p.tf, barsOf(p.look, p.tf));
      const r = F.rsi(lab, a, p.tf, p.tf === 24 ? 3 : 9);
      const H = barsOf(p.hold, p.tf);
      let left = 0;
      return walk(c.length, (i, cur) => {
        if (m[i] !== m[i] || r[i] !== r[i]) return 0;
        if (cur > 0) { left -= 1; return left <= 0 || r[i] >= 65 || c[i] < m[i] ? 0 : 1; }
        if (cur < 0) { left -= 1; return left <= 0 || r[i] <= 35 || c[i] > m[i] ? 0 : -1; }
        if (c[i] > m[i] && r[i] < p.low) { left = H; return 1; }
        if (c[i] < m[i] && r[i] > 100 - p.low) { left = H; return -1; }
        return 0;
      });
    },
    say: (d) => `While the price is above its ${d} average, buys a sharp short-term dip and sells the bounce or gives up within a week. The mirror image below the average.`,
  },
  {
    id: 'fade', name: 'Range fade', icon: 'swap_vert', speed: 'look',
    idea: 'In a sideways market, stretched prices snap back to their average. It stands aside when the coin is trending.',
    space: { look: [3, 5, 10, 20], k: [1.5, 2, 2.5], calm: [0.15, 0.25, 0.4], hold: [3, 7], tf: [4] },
    bands: { fast: [3, 5], mid: [5, 10], slow: [10, 20] },
    reach: (p) => p.look * 2,
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const n = barsOf(p.look, p.tf);
      const m = F.sma(lab, a, p.tf, n);
      const s = F.sd(lab, a, p.tf, n);
      const e = F.eff(lab, a, p.tf, n);
      const H = barsOf(p.hold, p.tf);
      let left = 0;
      return walk(c.length, (i, cur) => {
        if (m[i] !== m[i] || !(s[i] > 0)) return 0;
        const z = (c[i] - m[i]) / s[i];
        if (cur > 0) { left -= 1; return left <= 0 || z >= 0 ? 0 : 1; }
        if (cur < 0) { left -= 1; return left <= 0 || z <= 0 ? 0 : -1; }
        if (!(e[i] <= p.calm)) return 0;
        if (z < -p.k) { left = H; return 1; }
        if (z > p.k) { left = H; return -1; }
        return 0;
      });
    },
    say: (d) => `When a coin has gone sideways for ${d}, bets on a return to the average after an unusual stretch. Gives up within a week.`,
  },
  {
    id: 'crowd', name: 'Against the crowd', icon: 'groups', speed: 'look', needs: 'funding',
    idea: 'When traders pay a lot to be long, the position is crowded and falls hard. It waits for the price to turn before stepping in.',
    space: { look: [2, 3, 5, 7, 14], hi: [0.15, 0.25, 0.4], lo: [0, 0.05], turn: [3, 5, 10], tf: [4] },
    bands: { fast: [2, 3], mid: [3, 5], slow: [7, 14] },
    reach: (p) => Math.max(p.look, p.turn),
    signal(lab, a, p) {
      const c = F.close(lab, a, p.tf);
      const f = F.fund(lab, a, p.tf, barsOf(p.look, p.tf));
      const m = F.sma(lab, a, p.tf, barsOf(p.turn, p.tf));
      return walk(c.length, (i, cur) => {
        if (f[i] !== f[i] || m[i] !== m[i]) return 0;
        if (f[i] > p.hi && c[i] < m[i]) return -1;
        if (f[i] < p.lo && c[i] > m[i]) return 1;
        if (cur > 0) return c[i] > m[i] ? 1 : 0;
        if (cur < 0) return c[i] < m[i] ? -1 : 0;
        return 0;
      });
    },
    say: (d) => `Watches what traders pay to hold positions (funding, averaged over ${d}). Sells short when being long is expensive and the price turns down; buys when it is cheap and the price turns up.`,
  },
];

/** Ranks the coins by volatility-adjusted momentum: +1 for the strongest, −1 for the weakest, one array per coin. */
function ranked(lab, p, own) {
  const n = lab.bars(p.tf).n;
  const g = {};
  const s = {};
  const pos = {};
  for (const a of lab.assets) { g[a] = F.chg(lab, a, p.tf, barsOf(p.look, p.tf)); s[a] = F.sd1(lab, a, p.tf, barsOf(30, p.tf)); pos[a] = new Int8Array(n); }
  let top = null;
  let low = null;
  for (let i = 0; i < n; i++) {
    const list = [];
    for (const a of lab.assets) if (g[a][i] === g[a][i] && s[a][i] > 0) list.push([a, g[a][i] / s[a][i]]);
    if (list.length < 3) { top = null; low = null; continue; }
    list.sort((x, y) => y[1] - x[1]);
    const last = list.length - 1;
    const at = (a) => list.findIndex((x) => x[0] === a);
    // A coin keeps its place while it stays near the end it was picked for; `own` also asks it to move that way itself.
    const kt = top ? at(top) : -1;
    if (!(kt >= 0 && kt < p.keep && (!own || list[kt][1] > 0))) top = !own || list[0][1] > 0 ? list[0][0] : null;
    const kl = low ? at(low) : -1;
    if (!(kl > last - p.keep && (!own || list[kl][1] < 0))) low = !own || list[last][1] < 0 ? list[last][0] : null;
    if (top) pos[top][i] = 1;
    if (low) pos[low][i] = -1;
  }
  return pos;
}

export const familyById = (id) => FAMILIES.find((f) => f.id === id) || null;
export const BANDS = ['fast', 'mid', 'slow', 'all'];
export const SIDES = ['both', 'long', 'short', 'mix'];
export const MARKET = [0, 50, 100, 200, 'mix'];
const MIX_DAYS = [50, 100, 200];
/** The plain (side, market check) pairs behind a spec. */
const legs = (s) => (s.side === 'mix' ? ['both', 'long'] : [s.side]).flatMap((side) => (s.mkt === 'mix' ? MIX_DAYS : [Number(s.mkt) || 0]).map((days) => [side, days]));

/** Every setting a strategy averages over. */
export function rulesOf(spec) {
  const fam = familyById(spec.f);
  const keys = Object.keys(fam.space);
  const pick = (k) => (k === fam.speed && spec.band !== 'all' ? fam.bands[spec.band] : fam.space[k]);
  let list = [{}];
  for (const k of keys) list = list.flatMap((p) => pick(k).map((v) => ({ ...p, [k]: v })));
  return list;
}

/** One rule's position on the 4-hour grid. */
export function ruleSignal(lab, f, p, asset) {
  const key = `sig|${f}|${asset}|${Object.values(p).join()}`;
  return lab.feat(key, () => {
    const raw = familyById(f).signal(lab, asset, p);
    if (p.tf === STEP) return raw;
    // A daily rule's answer holds from the bar in which its day ended until the next day ends.
    const m = p.tf / STEP;
    const out = new Int8Array(lab.bars(STEP).n);
    for (let i = m - 1; i < out.length; i++) out[i] = raw[Math.floor((i + 1) / m) - 1];
    return out;
  });
}

/** The market check: +1 where longs are allowed, −1 where shorts are, 0 where neither is known yet. */
function market(lab, asset, days) {
  const lead = lab.assets.includes('BTC') ? 'BTC' : asset;
  return lab.feat(`mkt|${lead}|${days}`, () => {
    const c = F.close(lab, lead, STEP);
    const m = F.sma(lab, lead, STEP, barsOf(days, STEP));
    const out = new Int8Array(c.length);
    for (let i = 0; i < c.length; i++) out[i] = m[i] !== m[i] ? 0 : c[i] >= m[i] ? 1 : -1;
    return out;
  });
}

/** Average vote of all of a strategy's settings after each finished 4-hour bar, −1…1. */
export function votes(lab, spec, asset) {
  return lab.feat(`vote|${specKey(spec)}|${asset}`, () => {
    const n = lab.bars(STEP).n;
    const base = lab.feat(`vote|${spec.f}|${spec.band}|${asset}`, () => {
      const list = rulesOf(spec);
      const sum = new Float32Array(n);
      for (const p of list) { const s = ruleSignal(lab, spec.f, p, asset); for (let i = 0; i < n; i++) sum[i] += s[i]; }
      for (let i = 0; i < n; i++) sum[i] /= list.length;
      return sum;
    });
    const out = new Float32Array(n);
    const parts = legs(spec);
    for (const [side, days] of parts) {
      const gate = days ? market(lab, asset, days) : null;
      for (let i = 0; i < n; i++) {
        const v = base[i];
        if ((v > 0 && side === 'short') || (v < 0 && side === 'long')) continue;
        if (gate && ((v > 0 && gate[i] !== 1) || (v < 0 && gate[i] !== -1))) continue;
        out[i] += v / parts.length;
      }
    }
    return out;
  });
}

/** Days of history a strategy needs before its first vote counts. */
export function warmDays(spec) {
  const fam = familyById(spec.f);
  return Math.ceil(Math.max(30, ...legs(spec).map((l) => l[1]), ...rulesOf(spec).map((p) => fam.reach(p)))) + 2;
}

/** Stable identity of a strategy. */
export const specKey = (s) => `${s.f}-${s.band}-${s.side}-${s.mkt === 'mix' ? 'mix' : Number(s.mkt) || 0}`;

/** Every strategy the grammar can express, not counting the averaged `mix` versions. */
export function allSpecs({ families = null, funding = true } = {}) {
  const list = [];
  for (const fam of FAMILIES) {
    if (families && !families.includes(fam.id)) continue;
    if (fam.needs === 'funding' && !funding) continue;
    for (const band of BANDS) {
      if (fam.neutral) { list.push({ f: fam.id, band, side: 'both', mkt: 0 }); continue; } // one leg alone would not be neutral
      for (const side of ['both', 'long', 'short']) for (const mkt of [0, ...MIX_DAYS]) list.push({ f: fam.id, band, side, mkt });
    }
  }
  return list;
}

/** The whole-family strategy: every speed, both directions with a lean to the long side, all three market checks. */
export const familySpec = (f) => (familyById(f).neutral ? { f, band: 'all', side: 'both', mkt: 0 } : { f, band: 'all', side: 'mix', mkt: 'mix' });

/** Is this a strategy the grammar can express? Specs also come back from the database, so check before using one. */
export function validSpec(s) {
  const fam = s && typeof s === 'object' ? familyById(s.f) : null;
  return !!(fam && BANDS.includes(s.band) && SIDES.includes(s.side) && MARKET.includes(s.mkt) && (!fam.neutral || (s.side === 'both' && s.mkt === 0)));
}

/** How many plain rules vote inside a strategy. */
export const ruleCount = (spec) => rulesOf(spec).length * legs(spec).length;

// ------------------------------------------------------------------------------------------------ words

export const SPEED = { fast: 'fast', mid: 'medium', slow: 'slow', all: 'all speeds' };
export function dayText(d) {
  if (d < 1) return `${Math.round(d * 24)} hours`;
  const r = Math.round(d * 10) / 10;
  return r === 1 ? '1 day' : `${r} days`;
}
/** "5 to 10 days" for the look-backs a strategy covers. */
export function spanText(spec) {
  const fam = familyById(spec.f);
  const v = spec.band === 'all' ? fam.space[fam.speed] : fam.bands[spec.band];
  return v.length > 1 ? `${v[0]} to ${v[v.length - 1]} days` : dayText(v[0]);
}
/** One-line title such as "Breakout · slow · long only". */
export function specTitle(spec) {
  const fam = familyById(spec.f);
  return [fam.name, spec.band === 'all' ? null : SPEED[spec.band], spec.side === 'long' ? 'long only' : spec.side === 'short' ? 'short only' : null].filter(Boolean).join(' · ');
}
/** The rule in plain words. */
export function specText(spec) {
  const fam = familyById(spec.f);
  const say = fam.say(spanText(spec));
  const side = { long: ' It only buys, it never sells short.', short: ' It only sells short.', mix: ' It can bet on falls too, at half size.' }[spec.side] || '';
  const avg = spec.mkt === 'mix' ? '50, 100 and 200-day averages' : `${spec.mkt}-day average`;
  const mkt = !spec.mkt ? '' : ` Market check: ${spec.side === 'short' ? `shorts only while Bitcoin is below its ${avg}` : `buys only while Bitcoin is above its ${avg}${spec.side === 'long' ? '' : ', and shorts only while it is below'}`}.`;
  return `${say}${side}${mkt} ${ruleCount(spec)} versions of the rule vote, so no single setting decides.`;
}
