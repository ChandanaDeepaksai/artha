// Artha Trade — Quant lab: the research run. Tests every strategy the grammar can express on history and decides which
// ideas deserve a vote.
//
// Why it doesn't just pick the best backtest: since mid-2021 the best strategy so far ended up in the worse half in 5 of
// the next 11 half-years, and following it earned less than half of what the votes of whole families earned. So the run
// judges FAMILIES of rules, lets everything inside a good family vote, and asks four questions about each family. All
// four must be answered yes:
//   1. Does it still make money when every cost is doubled?
//   2. Did it make money in most half-year stretches, not just in one lucky run?
//   3. Is the result too good to be chance? (probabilistic Sharpe ratio of 95 % or more)
//   4. Do most of its variations make money, or only a few lucky settings?
// Pure and deterministic: the same history always gives the same report. Written as a generator so that a page or a
// server thread can show progress and stay responsive.
import { FAMILIES, allSpecs, familySpec, familyById, specKey, ruleCount, rulesOf, warmDays } from './strategies.js';
import { simulateBook, COST } from './book.js';
import { DAY, HOUR, STEP, dayIndex } from './panel.js';
import { sharpe, summary, probabilisticSharpe, deflatedSharpe, luckySharpe, overfitProbability, YEAR } from './evidence.js';

export const GATES = Object.freeze({ folds: 0.6, chance: 0.95, share: 0.6, foldDays: 182, minDays: 365 });

const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);

/** First day (unix s) from which every strategy can be judged: enough warm-up for the slowest one. */
export function startOf(lab) {
  const first = Math.max(...lab.assets.map((a) => lab.panel.by[a].first));
  const warm = Math.max(...FAMILIES.map((f) => warmDays(familySpec(f.id))));
  // The third coin's listing decides: cross-coin rules need three, and a late fourth coin shouldn't cost years of history.
  const list = lab.assets.map((a) => lab.panel.by[a].first).sort((x, y) => x - y);
  const base = list[Math.min(2, list.length - 1)] ?? first;
  return Math.ceil((lab.panel.t0 + base * STEP * HOUR) / DAY + warm) * DAY;
}

const pack = (x, day0) => {
  const s = summary(x, day0);
  return { yearly: r4(s.yearly), sharpe: r4(s.sharpe), drop: r4(s.maxDrawdown), monthsUp: r4(s.monthsUp), months: s.months, worstMonth: r4(s.worstMonth), vol: r4(s.vol), total: r4(s.total), days: s.days };
};

/** Share of half-year stretches that made money. */
export function goodStretches(x, size = GATES.foldDays) {
  const k = Math.max(2, Math.round(x.length / size));
  let up = 0;
  for (let j = 0; j < k; j++) if (sharpe(x.subarray(Math.round((x.length * j) / k), Math.round((x.length * (j + 1)) / k))) > 0) up += 1;
  return { up, of: k };
}

/** The four questions for one family. → { pass, checks: [{ id, ok, text }] } */
export function judge({ x, x2, share, variants }) {
  const st = goodStretches(x);
  const chance = probabilisticSharpe(x);
  const twice = summary(x2).total;
  const checks = [
    { id: 'costs', ok: twice > 0, text: twice > 0 ? 'Still makes money when every cost is doubled' : 'Loses money when costs are doubled' },
    { id: 'steady', ok: st.up / st.of >= GATES.folds, text: `Made money in ${st.up} of ${st.of} half-year stretches` },
    { id: 'chance', ok: chance >= GATES.chance, text: chance >= GATES.chance ? `Only a ${Math.max(1, Math.round((1 - chance) * 100))}% chance this is luck` : `Could be luck (${Math.round((1 - chance) * 100)}% chance)` },
    { id: 'broad', ok: share >= GATES.share, text: `${Math.round(share * 100)}% of its ${variants} variations made money` },
  ];
  return { pass: checks.every((c) => c.ok), checks, chance: r4(chance) };
}

/**
 * Run the whole programme on a lab. Yields { done, total, text } and returns the report.
 * opts: { from, to (unix s), riskPct, funding (false = no funding history, so rules that need it are skipped), source }
 */
export function* research(lab, { from = null, to = null, riskPct = 1, funding = true, source = '' } = {}) {
  const start = Math.max(startOf(lab), from || 0);
  const end = to || Math.floor(lab.end / DAY) * DAY;
  const a = dayIndex(lab, start);
  const b = dayIndex(lab, end);
  if (b - a < GATES.minDays) throw new Error(`Not enough price history: ${Math.max(0, b - a)} days, at least ${GATES.minDays} are needed`);
  const fams = FAMILIES.filter((f) => funding || f.needs !== 'funding');
  const specs = allSpecs({ families: fams.map((f) => f.id) });
  const total = specs.length + fams.length * 2;
  const run = (spec, cost = COST) => simulateBook(lab, [{ id: 'x', spec, weight: 1 }], { from: start, to: end, riskPct, cost });
  const cut = (r) => r.ret.subarray(a, b);
  let done = 0;
  let rules = 0;
  const variants = [];
  let family = '';
  for (const spec of specs) {
    if (spec.f !== family) { family = spec.f; lab.clear(); rules += rulesOf(familySpec(family)).length; }
    const r = run(spec);
    const x = Float64Array.from(cut(r));
    variants.push({ spec, key: specKey(spec), x, sharpe: sharpe(x), trades: r.trades.length });
    done += 1;
    if (done % 4 === 0) yield { done, total, text: `Testing ${familyById(spec.f).name.toLowerCase()}` };
  }
  const families = [];
  const day0 = lab.day0 + a;
  for (const f of fams) {
    const spec = familySpec(f.id);
    lab.clear();
    const r = run(spec);
    const x = Float64Array.from(cut(r));
    const x2 = Float64Array.from(cut(run(spec, COST * 2)));
    done += 2;
    yield { done, total, text: `Judging ${f.name.toLowerCase()}` };
    const mine = variants.filter((v) => v.spec.f === f.id);
    const share = mine.filter((v) => v.sharpe > 0).length / mine.length;
    const verdict = judge({ x, x2, share, variants: mine.length });
    const year = x.subarray(Math.max(0, x.length - YEAR));
    families.push({ f: f.id, key: specKey(spec), ...verdict, ...pack(x, day0), trades: r.trades.length, rules: ruleCount(spec), lastYear: r4(summary(year).total), x });
  }
  const pass = families.filter((f) => f.pass);
  const book = pass.map((f) => ({ id: f.f, spec: familySpec(f.f), weight: 1 }));
  const bx = book.length ? Float64Array.from(cut(simulateBook(lab, book, { from: start, to: end, riskPct }))) : null;
  const over = overfitProbability(variants.map((v) => v.x), 10);
  // If none of these ideas had any edge, their Sharpe ratios would scatter by about 1 / √years around zero.
  const spread = Math.sqrt(YEAR / (b - a));
  const top = variants.slice().sort((p, q) => q.sharpe - p.sharpe).slice(0, 5)
    .map((v) => ({ key: v.key, spec: v.spec, sharpe: r4(v.sharpe), real: r4(deflatedSharpe(v.x, variants.length, spread)) }));
  return {
    v: 1, from: start, to: end, days: b - a, coins: lab.assets.slice(), source, riskPct,
    tested: variants.length, rules, profitable: variants.filter((v) => v.sharpe > 0).length,
    families: families.map(({ x, ...f }) => f), passed: pass.map((f) => f.f),
    book: bx ? pack(bx, day0) : null,
    lucky: r4(luckySharpe(variants.length, spread)), overfit: over.pbo == null ? null : r4(over.pbo), pickRank: over.medianRank == null ? null : r4(over.medianRank), top,
  };
}

/** Run to the end in one go (tests, server thread). */
export function runResearch(lab, opts = {}, onProgress = null) {
  const g = research(lab, opts);
  for (;;) {
    const { value, done } = g.next();
    if (done) return value;
    if (onProgress) onProgress(value);
  }
}

/** Test one strategy (or a list) and describe the result the way the page shows it. */
export function testBook(lab, book, { from = null, to = null, riskPct = 1 } = {}) {
  const list = Array.isArray(book) ? book : [{ id: 'x', spec: book, weight: 1 }];
  const warm = Math.max(...list.map((b) => warmDays(b.spec)));
  const firsts = lab.assets.map((s) => lab.panel.by[s].first).sort((p, q) => p - q);
  const start = Math.max(from || 0, Math.ceil((lab.panel.t0 + firsts[Math.min(2, firsts.length - 1)] * STEP * HOUR) / DAY + warm) * DAY);
  const end = to || Math.floor(lab.end / DAY) * DAY;
  const a = dayIndex(lab, start);
  const b = dayIndex(lab, end);
  if (b - a < 60) return { ok: false, error: 'Not enough price history to test this' };
  const r = simulateBook(lab, list, { from: start, to: end, riskPct });
  const x = Float64Array.from(r.ret.subarray(a, b));
  const x2 = Float64Array.from(simulateBook(lab, list, { from: start, to: end, riskPct, cost: COST * 2 }).ret.subarray(a, b));
  const st = goodStretches(x);
  const wins = r.trades.filter((t) => t.pnl > 0).length;
  return { ok: true, from: start, to: end, x, day0: lab.day0 + a, trades: r.trades.length, wins, stops: r.stops, stretches: st, chance: r4(probabilisticSharpe(x)), twice: r4(summary(x2).total), ...pack(x, lab.day0 + a) };
}
