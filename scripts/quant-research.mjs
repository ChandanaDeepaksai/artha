#!/usr/bin/env node
// Reproduces the Quant lab's research from public data, so nobody has to take its numbers on trust.
//
//   node scripts/quant-research.mjs            downloads the history (a few minutes the first time) and prints the results
//   node scripts/quant-research.mjs --write    also rewrites public/trade/js/core/quant/library-data.js
//   node scripts/quant-research.mjs --noise    also runs the search on 36 made-up markets without any pattern (minutes)
//
// The protocol, fixed before the last two years were opened (docs/QUANT_LAB.md):
//   choose on 2020-07-01 … 2024-12-31, then test once on 2025-01-01 … today with nothing changed.
// Downloads are cached in the system's temporary folder. Needs Node 20 or newer, nothing else.
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { futuresHistory, deltaHistory } from '../worker/lib/history.js';
import { createDelta } from '../worker/lib/delta.js';
import { buildPanel, createLab, dayIndex, DAY } from '../public/trade/js/core/quant/panel.js';
import { FAMILIES, allSpecs, familySpec } from '../public/trade/js/core/quant/strategies.js';
import { simulateBook, COST } from '../public/trade/js/core/quant/book.js';
import { CORE } from '../public/trade/js/core/quant/settings.js';
import { summary, sharpe, bootstrap, probabilisticSharpe, correlation, buckets } from '../public/trade/js/core/quant/evidence.js';
import { runResearch } from '../public/trade/js/core/quant/research.js';

const COINS = ['BTC', 'ETH', 'SOL', 'XRP'];
const UNSEEN_COINS = ['BNB', 'DOGE', 'ADA', 'LTC', 'LINK', 'AVAX', 'DOT', 'BCH'];
const T = (s) => Date.parse(`${s}T00:00:00Z`) / 1000;
const CHOSEN = T('2020-07-01');
const UNSEEN = T('2025-01-01');
const cacheDir = join(tmpdir(), 'artha-quant');
mkdirSync(cacheDir, { recursive: true });
const today = new Date().toISOString().slice(0, 10);
const now = Date.parse(`${today}T00:00:00Z`) / 1000;

async function cached(name, load) {
  const file = join(cacheDir, `${name}-${today}.json`);
  if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  process.stderr.write(`Downloading ${name} …\n`);
  const data = await load();
  writeFileSync(file, JSON.stringify(data));
  return data;
}
const labOf = (h) => createLab(buildPanel(h.candles, { funding: h.funding, now }));
const r4 = (x) => (Number.isFinite(x) ? Math.round(x * 1e4) / 1e4 : null);
const pct = (v) => `${(v * 100).toFixed(1)}%`;

/** Trade a book from `from` to `to` and describe it. */
function measure(lab, book, from, to, opts = {}) {
  const end = to || Math.floor(lab.end / DAY) * DAY;
  const r = simulateBook(lab, book, { from, to: end, ...opts });
  const a = dayIndex(lab, from);
  const x = r.ret.subarray(a, dayIndex(lab, end));
  const s = summary(x, lab.day0 + a);
  const held = r.trades.map((t) => (t.out - t.in) / DAY).sort((p, q) => p - q);
  return {
    x, day0: lab.day0 + a, r,
    out: {
      yearly: r4(s.yearly), sharpe: r4(s.sharpe), drop: r4(s.maxDrawdown), vol: r4(s.vol), total: r4(s.total), monthsUp: r4(s.monthsUp), months: s.months, worstMonth: r4(s.worstMonth), bestMonth: r4(s.bestMonth),
      worstDay: r4(s.worstDay), under: s.longestUnder, trades: r.trades.length, wins: r4(r.trades.filter((t) => t.pnl > 0).length / Math.max(1, r.trades.length)), stops: r.stops, held: r4(held[Math.floor(held.length / 2)] || 0),
    },
  };
}
const row = (name, m) => console.log(`${name.padEnd(34)} ${pct(m.yearly).padStart(7)} a year   worst drop ${pct(m.drop).padStart(6)}   months up ${pct(m.monthsUp).padStart(6)}   Sharpe ${m.sharpe.toFixed(2)}   ${m.trades} trades`);

const main = labOf(await cached('futures-main', () => futuresHistory({ coins: COINS, from: T('2020-01-01'), now })));
const others = labOf(await cached('futures-others', () => futuresHistory({ coins: ['BTC', ...UNSEEN_COINS], from: T('2020-01-01'), now })));
const delta = labOf(await cached('delta', () => deltaHistory({ delta: createDelta({}), coins: COINS, now })));
const book = CORE.map((f) => ({ id: f, spec: familySpec(f), weight: 1 }));

console.log(`\nPrices to ${new Date(main.end * 1000).toISOString().slice(0, 10)}. Every fill costs ${(COST * 100).toFixed(3)}% (fee, GST, slippage); real funding included. Risk 1% per trade.\n`);
const chosen = measure(main, book, CHOSEN, UNSEEN);
const unseen = measure(main, book, UNSEEN);
const all = measure(main, book, CHOSEN);
row('Years used to choose (2020-2024)', chosen.out);
row('Years kept back (2025 on)', unseen.out);
const twice = measure(main, book, UNSEEN, null, { cost: COST * 2 });
row('  … with every cost doubled', twice.out);
const risk = {};
for (const p of [0.5, 1, 2]) { const m = measure(main, book, UNSEEN, null, { riskPct: p }); const w = measure(main, book, CHOSEN, null, { riskPct: p }); risk[p] = { yearly: m.out.yearly, drop: m.out.drop, worstMonth: m.out.worstMonth, monthsUp: m.out.monthsUp, dropAll: w.out.drop }; row(`  … at ${p}% risk`, m.out); }
const onDelta = measure(delta, book, UNSEEN);
row("  … on Delta India's own prices", onDelta.out);
const n = Math.min(onDelta.x.length, unseen.x.length);
console.log(`    daily results match the archive run: correlation ${correlation(onDelta.x.subarray(0, n), unseen.x.subarray(0, n)).toFixed(3)}`);
const strange = measure(others, book.map((b) => ({ ...b, coins: UNSEEN_COINS })), UNSEEN, null, { riskPct: 0.5, maxPositions: UNSEEN_COINS.length });
row('  … on 8 coins never used', strange.out);
console.log(`Chance the edge in the years kept back is real: ${pct(probabilisticSharpe(unseen.x))}`);
const next = bootstrap(all.x, { days: 365, runs: 4000, seed: 11 });
const half = bootstrap(all.x.map((v) => v - (all.out.yearly / 365) * 0.5), { days: 365, runs: 4000, seed: 11 });
console.log(`A year like these six: ${pct(next.result[0])} … ${pct(next.result[1])} … ${pct(next.result[2])} (1 in 20 worse, middle, 1 in 20 better), chance of a losing year ${pct(next.loss)}`);
console.log(`If only half the edge survives: ${pct(half.result[0])} … ${pct(half.result[1])} … ${pct(half.result[2])}, chance of a losing year ${pct(half.loss)}, drops up to ${pct(half.drawdown[1])}`);

console.log('\nEach idea on its own:');
const families = {};
for (const f of FAMILIES) {
  const b = [{ id: f.id, spec: familySpec(f.id), weight: 1 }];
  const c = measure(main, b, CHOSEN, UNSEEN).out;
  const u = measure(main, b, UNSEEN).out;
  const w = measure(main, b, CHOSEN).out;
  const keep = ({ yearly, sharpe, drop, monthsUp, trades, vol }) => ({ yearly, sharpe, drop, monthsUp, trades, vol });
  families[f.id] = { chosen: keep(c), unseen: keep(u), all: keep(w) };
  console.log(`${f.id.padEnd(10)} chosen on ${pct(c.yearly).padStart(6)} a year (drop ${pct(c.drop)})   kept back ${pct(u.yearly).padStart(6)} (drop ${pct(u.drop)})${CORE.includes(f.id) ? '' : '   not used'}`);
}
const hold = {};
for (const a of COINS) { const c = main.panel.by[a].c; const k0 = dayIndex(main, UNSEEN) * 6 - 1; let peak = 0; let drop = 0; for (let k = k0; k < main.panel.n; k++) { peak = Math.max(peak, c[k]); drop = Math.max(drop, 1 - c[k] / peak); } hold[a] = { total: r4(c[main.panel.n - 1] / c[k0] - 1), drop: r4(drop) }; }
console.log(`\nSimply holding the coins since 2025: ${Object.entries(hold).map(([a, h]) => `${a} ${pct(h.total)} (drop ${pct(h.drop)})`).join('   ')}`);

const report = runResearch(main, { source: 'Binance USD-M futures archive' });
console.log(`\nMonthly research run on all of it: ${report.tested} strategies built from ${report.rules} rules, ${report.profitable} made money. Passed: ${report.passed.join(', ')}.`);
console.log(`Picking the single best one would have been a mistake ${pct(report.overfit)} of the time; on Delta's shorter history ${pct(runResearch(delta, {}).overfit)}.`);

// Would following the winners do better? Every half year: take the best strategies so far, follow them for the next one.
const past = allSpecs({ families: FAMILIES.map((f) => f.id) }).map((spec) => Float64Array.from(simulateBook(main, [{ id: 'x', spec, weight: 1 }], { from: CHOSEN }).ret));
const d0 = dayIndex(main, CHOSEN);
const starts = [];
for (let y = 2021, m = 6; Date.UTC(y, m, 1) / 1000 < main.end - 60 * DAY; m += 6) { if (m > 11) { y += 1; m -= 12; } starts.push(dayIndex(main, Date.UTC(y, m, 1) / 1000)); }
const last = dayIndex(main, Math.floor(main.end / DAY) * DAY);
const follow = { 'Follow the best strategy so far': 1, 'Follow the ten best so far': 10 };
const lines = Object.fromEntries(Object.keys(follow).map((k) => [k, []]));
let worse = 0;
starts.forEach((a, i) => {
  const b = starts[i + 1] || last;
  const rank = past.map((x, j) => ({ j, before: sharpe(x.subarray(d0, a)), after: sharpe(x.subarray(a, b)) })).sort((p, q) => q.before - p.before);
  if (rank.filter((r) => r.after > rank[0].after).length >= rank.length / 2) worse += 1;
  for (const [k, n] of Object.entries(follow)) for (let d = a; d < b; d++) lines[k].push(rank.slice(0, n).reduce((s, r) => s + past[r.j][d], 0) / n);
});
console.log('\nPicking winners, checked every half year since mid-2021:');
lines['Let the six ideas vote (the bot)'] = Array.from(all.r.ret.subarray(starts[0], last));
for (const [k, x] of Object.entries(lines)) { const s = summary(Float64Array.from(x), main.day0 + starts[0]); console.log(`  ${k.padEnd(34)} ${pct(s.yearly).padStart(6)} a year   Sharpe ${s.sharpe.toFixed(2)}`); }
console.log(`  The previous winner ended up in the worse half in ${worse} of ${starts.length} half-years.`);

if (process.argv.includes('--noise')) {
  const { market } = await import('../tests/trade-quant.test.js');
  let ideas = 0;
  let asked = 0;
  for (let i = 0; i < 36; i++) {
    const r = runResearch(createLab(buildPanel(market({ days: 2375, seed: 5000 + i }), { funding: Object.fromEntries(COINS.map((a) => [a, 0.0001])) })), { funding: false });
    ideas += r.passed.length;
    asked += r.families.length;
  }
  console.log(`\nOn 36 made-up markets without any pattern, ${ideas} of ${asked} ideas passed the four questions.`);
}

if (process.argv.includes('--write')) {
  // Weekly points are enough for the page's chart.
  const step = 7;
  const curve = [1];
  let v = 1;
  all.x.forEach((r, i) => { v *= 1 + r; if ((i + 1) % step === 0) curve.push(r4(v)); });
  const btc = main.panel.by.BTC.c;
  const k0 = dayIndex(main, CHOSEN) * 6 - 1;
  const btcs = curve.map((_, i) => r4(btc[Math.min(btc.length - 1, k0 + i * step * 6)] / btc[k0]));
  const data = {
    made: today, from: CHOSEN, split: UNSEEN, to: Math.floor(main.end / DAY) * DAY, source: 'Binance USD-M futures archive',
    book: { chosen: chosen.out, unseen: unseen.out, all: all.out, twice: twice.out.yearly, delta: { yearly: onDelta.out.yearly, drop: onDelta.out.drop }, strange: { yearly: strange.out.yearly, drop: strange.out.drop } },
    years: buckets(all.x, all.day0, 'year').map((b) => [b.key, r4(b.ret)]), months: buckets(unseen.x, unseen.day0).map((b) => [b.key, r4(b.ret)]),
    risk, year: { all: { bad: r4(next.result[0]), mid: r4(next.result[1]), good: r4(next.result[2]), loss: r4(next.loss) }, half: { bad: r4(half.result[0]), mid: r4(half.result[1]), good: r4(half.result[2]), loss: r4(half.loss), drop: r4(half.drawdown[1]) } },
    families, hold, report, curve: { step, book: curve, btc: btcs },
  };
  const file = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'trade', 'js', 'core', 'quant', 'library-data.js');
  const lines = Object.entries(data).map(([k, x]) => `  ${k}: ${JSON.stringify(x)},`).join('\n');
  writeFileSync(file, `// Results of scripts/quant-research.mjs (run it to check them). Written by the script, not by hand.\nexport const TESTED = {\n${lines}\n};\n`);
  console.log(`\nWrote ${file}`);
}
