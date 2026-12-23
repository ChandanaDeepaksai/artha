// Artha Trade — Quant lab: one look at the market for one user's strategies. The server (every four hours) and the demo in
// the browser both call assess(), then hand its answer to planMoves() in trader.js.
import { buildPanel, createLab, STEP, HOUR, DAY } from './panel.js';
import { bookView } from './book.js';
import { warmDays } from './strategies.js';
import { roster, bookOf, quantRisk } from './settings.js';
import { follow } from './monitor.js';
import { TESTED } from './library-data.js';

const BAR = STEP * HOUR;
/** Delta serves at most 4,000 candles per request. */
export const MAX_BARS = 3990;
/** When the newest finished 4-hour candle closed (unix s). */
export const lastClose = (nowSec) => Math.floor(nowSec / BAR) * BAR;

/** How many 4-hour candles are needed: the longest look-back plus everything since the strategies started. */
export function barsNeeded(quant, { since, now }) {
  const warm = Math.max(30, ...quant.strategies.map((s) => warmDays(s.spec)));
  const from = Math.min(now, ...quant.strategies.map((s) => Math.max(since, s.since || since)));
  return Math.min(MAX_BARS, Math.ceil((warm + 40 + (now - from) / DAY) * (24 / STEP)));
}

/** What the tests say to expect from a family: the newest research run if there is one, else the shipped results. */
export function expectFor(f, report = null) {
  const t = (report && report.families.find((x) => x.f === f)) || (TESTED.families[f] && TESTED.families[f].all);
  return t ? { yearly: t.yearly, vol: t.vol, drop: t.drop } : null;
}

const r3 = (x) => Math.round((Number(x) || 0) * 1000) / 1000;
const r8 = (x) => Number((Number(x) || 0).toPrecision(8));

/**
 * input: { candles, funding (4-hour, per coin), bar (close time of the newest finished candle), now, quant (normalized),
 *          risk (account risk settings), since (when the trial began), mark (count falls from here), failed ({ family: why }),
 *          report (latest research report), mode }
 * → { list (roster with states), view (votes per coin), track ({ key: follow(), book }), guard (the book since `mark`) }
 */
export function assess({ candles, funding, bar, now, quant, risk, since, mark = since, failed = {}, report = null, mode = 'paper' }) {
  const lab = createLab(buildPanel(candles, { funding, now: bar }));
  // Follow every strategy that is switched on from the day it joined, including those still on trial.
  const track = {};
  for (const s of quant.strategies.filter((x) => x.on)) {
    const f = follow(lab, [{ id: s.key, spec: s.spec, weight: 1 }], { since: Math.max(since, s.since || since), expect: expectFor(s.spec.f, report) });
    track[s.key] = failed[s.spec.f] ? { ...f, state: 'stop', why: failed[s.spec.f] } : f;
  }
  const list = roster(quant, { verdicts: track, now });
  const voting = bookOf(list);
  const riskPct = quantRisk(quant, risk);
  const maxPositions = Math.max(1, Math.min(4, Number(risk && risk.max_positions) || 4));
  const view = bookView(lab, list.filter((s) => s.on).map((s) => ({ id: s.key, spec: s.spec, weight: s.weight })));
  const coins = Object.fromEntries(Object.entries(view.coins).map(([a, c]) => [a, { vote: r3(c.vote), close: r8(c.close), range: r8(c.range), ready: c.ready, votes: c.votes.map((v) => ({ id: v.id, vote: r3(v.vote), weight: r3(v.weight), ready: v.ready })) }]));
  const run = (from) => (voting.length ? follow(lab, voting, { since: from, riskPct, maxPositions }) : null);
  const book = run(since);
  return { list, voting, view: { at: view.at, riskPct, mode, coins }, track: { ...track, book }, guard: mark === since ? book : run(mark) };
}
