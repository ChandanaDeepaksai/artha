// Your trading rules (public/trade/js/core/rules.js), the trade coach that finds repeated mistakes
// (public/trade/js/core/mistakes.js), and how the worker and the in-browser demo engine enforce the rules
// on autopilot trades, approvals and manual orders. In-memory fakes only; no network.
import { eq, ok } from './assert.js';
import { normalizeRules, evaluateRules, buildRuleContext, applyRulesToDecision, ruleBlockers, describeRule, makeRule, sameRule, startOfDayMs, localParts, MAX_RULES, isTakenTrade } from '../public/trade/js/core/rules.js';
import { analyzeMistakes, checkMistakes, coachSummary, COACH_MIN_TRADES } from '../public/trade/js/core/mistakes.js';
import { suggestTrade } from '../public/trade/js/core/suggestions.js';
import { createDemoEngine } from '../public/trade/js/demo-engine.js';
import { harness } from './trade-worker.test.js';

const TZ = 'Asia/Kolkata';
const NOW = Date.parse('2026-12-07T08:00:00Z'); // Monday 13:30 IST
const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
/** Epoch ms of hh:mm IST on the day `day` days from NOW's IST date. */
const at = (day, hh, mm = 0) => Date.UTC(2026, 11, 7 + day, hh - 5, mm - 30);
let seq = 0;
/** A closed paper BTC long (risk $50, stop 1R below, first target 2R above). */
function T(openMs, closeMs, pnl, over = {}) {
  return {
    id: `t${++seq}`, status: 'closed', mode: 'paper', source: 'manual', author: null, asset: 'BTC', side: 'long', entry_type: 'market',
    entry_fill: 50000, stop_loss: 49500, take_profits: [51000], leverage: 5, risk_usd: 50, realized_pnl: pnl, tp_index: pnl > 0 ? 1 : 0,
    opened_at: iso(openMs), created_at: iso(openMs), closed_at: iso(closeMs), close_reason: pnl > 0 ? 'take_profit' : 'stop_loss', ...over,
  };
}
const ago = (openMin, closeMin, pnl, over) => T(NOW - openMin * MIN, NOW - closeMin * MIN, pnl, over);
const draft = (over = {}) => ({ asset: 'ETH', side: 'long', entry_type: 'market', stop_loss: 1960, take_profits: [2080], leverage: 5, risk_usd: 50, ...over });
function evalOne(rule, { plan = draft(), plans = [], nowMs = NOW, equity = 10000, price = 2000, prices = {} } = {}) {
  return evaluateRules({ items: [{ id: 'x', on: true, ...rule }] }, { plan, ctx: buildRuleContext({ plans, nowMs, tz: TZ, mode: 'paper', prices }), equity, price })[0];
}
const kinds = (a) => a.findings.map((f) => f.kind);
const PLAN = 'Long $BTC 59,000 - 59,200\nSL 58,500\nTP1 60,000 / TP2 60,500\n5x';
const ORDER = { asset: 'BTC', side: 'long', entry_type: 'market', stop_loss: 58500, take_profits: [60500], leverage: 5 };
const T0 = Date.parse('2026-11-28T10:00:00Z'); // the worker harness clock (15:30 IST)
const seeded = (over) => ({ id: `seed${++seq}`, user_id: 'u1', status: 'closed', mode: 'paper', asset: 'ETH', side: 'long', entry_fill: 1600, stop_loss: 1580, take_profits: [1640], leverage: 5, risk_usd: 50, realized_pnl: 12, ...over });

const tests = [
  // ---------------------------------------------------------------- rules: cleaning
  { name: 'rules: input is cleaned — unknown types dropped, numbers clamped and stepped, times and text validated, ids unique', fn() {
    const r = normalizeRules({ items: [
      { type: 'max_trades_day', params: { n: 999 } },
      { type: 'min_rr', params: { r: '2.04' } },
      { type: 'trading_hours', params: { from: '25:00', to: '18:30' } },
      { type: 'custom', text: '  Checked\n the   1h trend  ' },
      { type: 'custom', text: '   ' },
      { type: 'nope' }, null, 'x',
      { id: 'dup', type: 'require_sl' }, { id: 'dup', type: 'no_weekends', on: false },
      { type: 'avoid_setup', params: { asset: 'doge', side: 'up' } },
    ], autopilot: false });
    eq(r.items.map((x) => x.type), ['max_trades_day', 'min_rr', 'trading_hours', 'custom', 'require_sl', 'no_weekends', 'avoid_setup']);
    eq(r.items[0].params.n, 50, 'clamped to the maximum');
    eq(r.items[1].params.r, 2, 'rounded to the 0.1 step');
    eq(r.items[2].params, { from: '09:00', to: '18:30' }, 'an invalid time falls back to the default');
    eq(r.items[3].text, 'Checked the 1h trend', 'whitespace and line breaks collapsed');
    eq(r.items[6].params, { asset: 'BTC', side: 'short' }, 'unknown coin / direction fall back to defaults');
    eq(new Set(r.items.map((x) => x.id)).size, r.items.length, 'ids are unique');
    eq(r.items[5].on, false);
    eq([r.autopilot, r.autopilot_checklist, r.mistakes], [false, true, true]);
    eq(normalizeRules('junk'), { items: [], autopilot: true, autopilot_checklist: true, mistakes: true });
    eq(normalizeRules({ items: Array.from({ length: 40 }, (_, i) => ({ type: 'custom', text: `rule ${i}` })) }).items.length, MAX_RULES);
    eq(normalizeRules({ items: [{ type: 'custom', text: 'x'.repeat(500) }] }).items[0].text.length, 160);
  } },
  { name: 'rules: sentences, duplicates and new rules', fn() {
    eq(describeRule({ type: 'cooldown_after_loss', params: { minutes: 30 } }), 'Wait 30 min after a losing trade');
    eq(describeRule({ type: 'avoid_hours', params: { from: '00:00', to: '04:00' } }, TZ), 'No trading between 00:00 and 04:00 IST');
    eq(describeRule({ type: 'avoid_setup', params: { asset: 'SOL', side: 'short' } }), 'No SOL shorts');
    eq(describeRule({ type: 'max_trades_day', params: { n: 1 } }), 'No more than 1 trade a day');
    eq(describeRule({ type: 'custom', text: '  My   words ' }), 'My words');
    const m = makeRule('max_leverage', { x: 500 });
    ok(/^r[a-z0-9]+$/.test(m.id), m.id);
    eq([m.on, m.params.x], [true, 200]);
    ok(sameRule(m, { type: 'max_leverage', params: { x: 200 } }) && !sameRule(m, { type: 'max_leverage', params: { x: 5 } }));
    ok(sameRule({ type: 'custom', text: 'Trend OK' }, { type: 'custom', text: ' trend ok ' }), 'checklist duplicates ignore case and spacing');
  } },

  // ---------------------------------------------------------------- rules: history → context
  { name: 'rules: today is your local (IST) trading day; only real trades count; streaks skip break-even; other modes ignored', fn() {
    eq(startOfDayMs(NOW, TZ), Date.parse('2026-12-06T18:30:00Z'), 'IST midnight');
    eq([localParts(NOW, TZ).hour, localParts(NOW, TZ).minute, localParts(NOW, TZ).weekday], [13, 30, 0]);
    const plans = [
      ago(15 * 60, 14 * 60, -40), // opened 22:30 IST yesterday
      ago(12 * 60, 11 * 60, -30), // 01:30 IST today
      ago(10 * 60, 9 * 60, 0), // break-even
      ago(5 * 60, 4 * 60, -20),
      { ...ago(60, 50, 0), id: 'blocked', status: 'blocked', closed_at: null },
      { ...ago(30, 0, 0), id: 'open', status: 'open', closed_at: null },
      { ...ago(20, 0, 0), id: 'rejected', status: 'rejected', closed_at: null },
      { ...ago(10, 0, 0), id: 'placed', status: 'placed', closed_at: null },
      { ...ago(10, 0, 0), id: 'live', mode: 'live', status: 'open', closed_at: null },
    ];
    const ctx = buildRuleContext({ plans, nowMs: NOW, tz: TZ, mode: 'paper' });
    eq(ctx.tradesToday, 5, 'three closed today + one open + one resting order');
    eq(ctx.lossStreakToday, 2, 'two losses today (the break-even in between neither extends nor breaks it); yesterday’s loss is not counted');
    eq(ctx.lastLossAt, NOW - 4 * 60 * MIN);
    eq(buildRuleContext({ plans, nowMs: NOW, tz: TZ, mode: 'paper', excludeId: 'placed' }).tradesToday, 4, 'the plan being checked is excluded');
    eq([isTakenTrade({ status: 'expired' }), isTakenTrade({ status: 'cancelled', realized_pnl: -3 }), isTakenTrade({ status: 'error', opened_at: iso(NOW) })], [false, true, true]);
  } },

  // ---------------------------------------------------------------- rules: evaluation
  { name: 'rules: daily trade limit, losing-streak stop and cool-down after a loss', fn() {
    const two = [ago(120, 100, 30), ago(90, 60, 20)];
    eq(evalOne({ type: 'max_trades_day', params: { n: 2 } }, { plans: two }).pass, false);
    ok(/already taken 2 trades today \(limit 2\)/.test(evalOne({ type: 'max_trades_day', params: { n: 2 } }, { plans: two }).detail));
    eq(evalOne({ type: 'max_trades_day', params: { n: 3 } }, { plans: two }).pass, true);
    const streak = [ago(200, 180, -30), ago(150, 120, -25)];
    eq(evalOne({ type: 'stop_after_losses', params: { n: 2 } }, { plans: streak }).pass, false);
    eq(evalOne({ type: 'stop_after_losses', params: { n: 3 } }, { plans: streak }).pass, true);
    eq(evalOne({ type: 'stop_after_losses', params: { n: 2 } }, { plans: [...streak, ago(100, 90, 15)] }).pass, true, 'a win resets the streak');
    const cd = evalOne({ type: 'cooldown_after_loss', params: { minutes: 30 } }, { plans: [ago(60, 29, -10)] });
    eq(cd.pass, false);
    ok(/29 min ago — wait 1 more min/.test(cd.detail), cd.detail);
    eq(evalOne({ type: 'cooldown_after_loss', params: { minutes: 30 } }, { plans: [ago(60, 30, -10)] }).pass, true);
    eq(evalOne({ type: 'cooldown_after_loss', params: { minutes: 30 } }, { plans: [ago(60, 5, 10)] }).pass, true, 'a recent win needs no cool-down');
  } },
  { name: 'rules: reward:risk, leverage, risk per trade and stop-loss are measured from the trade', fn() {
    const rr = (over) => evalOne({ type: 'min_rr', params: { r: 1.5 } }, { plan: draft(over) });
    eq(rr({ take_profits: [2060] }).pass, true, '60 / 40 = 1.5R');
    eq(rr({ take_profits: [2059] }).pass, false);
    eq(rr({ take_profits: [] }).detail, 'add a take-profit to measure the reward');
    eq(rr({ stop_loss: null }).pass, false);
    eq(rr({ entry_type: 'zone', entry_low: 1990, entry_high: 2010, take_profits: [2060] }).pass, true, 'zone entries use the middle of the zone');
    eq(evalOne({ type: 'max_leverage', params: { x: 5 } }).pass, true);
    eq(evalOne({ type: 'max_leverage', params: { x: 5 } }, { plan: draft({ leverage: 6 }) }).pass, false);
    eq(evalOne({ type: 'max_risk_pct', params: { pct: 1 } }, { plan: draft({ risk_usd: 100 }) }).pass, true);
    const over = evalOne({ type: 'max_risk_pct', params: { pct: 1 } }, { plan: draft({ risk_usd: 101 }) });
    eq([over.pass, over.detail], [false, 'this trade risks 1.01% ($101)']);
    eq(evalOne({ type: 'max_risk_pct', params: { pct: 1 } }, { plan: draft({ risk_usd: 100 }), equity: 0 }).pass, null, 'unknown equity is not a breach');
    eq(evalOne({ type: 'max_risk_pct', params: { pct: 1 } }, { plan: draft({ stop_loss: null }) }).pass, false, 'no stop = unlimited risk');
    eq(evalOne({ type: 'require_sl' }, { plan: draft({ stop_loss: null }) }).pass, false);
  } },
  { name: 'rules: trading hours (incl. past midnight), quiet hours and weekends use your time zone', fn() {
    const hours = (type, from, to, nowMs) => evalOne({ type, params: { from, to } }, { nowMs }).pass;
    eq(hours('trading_hours', '09:00', '17:00', NOW), true);
    eq(hours('trading_hours', '09:00', '17:00', at(0, 8, 59)), false);
    eq(hours('trading_hours', '09:00', '17:00', at(0, 17, 0)), false, 'the end time is exclusive');
    eq(hours('trading_hours', '22:00', '02:00', at(0, 23, 30)), true, 'a window running past midnight');
    eq(hours('trading_hours', '22:00', '02:00', at(0, 3, 0)), false);
    eq(hours('avoid_hours', '13:00', '14:00', NOW), false);
    ok(/it's 13:30 IST now/.test(evalOne({ type: 'avoid_hours', params: { from: '13:00', to: '14:00' } }).detail));
    eq(hours('avoid_hours', '13:00', '14:00', at(0, 14, 0)), true);
    const sat = Date.parse('2026-12-04T20:00:00Z'); // Friday 20:00 UTC = Saturday 01:30 IST
    eq(evalOne({ type: 'no_weekends' }, { nowMs: sat }).detail, 'today is Saturday');
    eq(evalOne({ type: 'no_weekends' }, { nowMs: sat }).pass, false);
    eq(evalOne({ type: 'no_weekends' }).pass, true);
  } },
  { name: 'rules: never add to a losing position; avoid a coin + direction; checklist rules need your tick; off rules are skipped', fn() {
    const open = (side, entry) => ({ ...ago(60, 0, 0), id: `o${side}${entry}`, status: 'open', closed_at: null, asset: 'ETH', side, entry_fill: entry });
    eq(evalOne({ type: 'no_averaging_down' }, { plans: [open('long', 2100)], prices: { ETH: 2000 } }).pass, false);
    eq(evalOne({ type: 'no_averaging_down' }, { plans: [open('long', 1900)], prices: { ETH: 2000 } }).pass, true);
    eq(evalOne({ type: 'no_averaging_down' }, { plan: draft({ side: 'short' }), plans: [open('short', 1900)], prices: { ETH: 2000 } }).pass, false);
    eq(evalOne({ type: 'avoid_setup', params: { asset: 'ETH', side: 'long' } }).pass, false);
    eq(evalOne({ type: 'avoid_setup', params: { asset: 'ETH', side: 'long' } }, { plan: draft({ side: 'short' }) }).pass, true);
    const ev = evaluateRules({ items: [{ type: 'custom', text: 'Trend agrees' }, { type: 'require_sl', on: false }] }, { plan: draft(), ctx: buildRuleContext({ nowMs: NOW, tz: TZ }) });
    eq(ev.map((e) => [e.type, e.auto, e.pass]), [['custom', false, null]]);
    eq(ruleBlockers([{ auto: true, pass: false, label: 'No SOL shorts', detail: 'this is a SOL short' }, { auto: false, pass: null, label: 'x' }]), ['Your rule “No SOL shorts”: this is a SOL short']);
  } },

  // ---------------------------------------------------------------- rules: autopilot decisions
  { name: 'rules on autopilot: a broken rule blocks the auto-trade; checklist rules hold it for approval; history errors fail closed', fn() {
    const decision = (status = 'approved', d = 'plan_created') => ({
      decision: d, plan: { id: 'p', asset: 'BTC', side: 'long', status, blockers: [], entry_type: 'market', stop_loss: 49000, take_profits: [52000], leverage: 5 },
      actions: [{ type: 'execute', planId: 'p' }], events: [{ kind: 'analysis', message: 'Auto-executing Long BTC' }],
    });
    const ctx = buildRuleContext({ plans: [ago(120, 100, 10)], nowMs: NOW, tz: TZ, mode: 'paper' });
    const limit = { items: [{ type: 'max_trades_day', params: { n: 1 } }] };
    const b = applyRulesToDecision(decision(), { rules: limit, ctx, equity: 10000, price: 50000 });
    eq([b.decision, b.plan.status, b.actions.length], ['blocked', 'blocked', 0]);
    ok(/Your rule “No more than 1 trade a day”/.test(b.plan.blockers[0]), b.plan.blockers[0]);
    ok(!b.events.some((e) => /Auto-executing/.test(e.message)) && b.events.some((e) => e.kind === 'risk'), 'no stale "Auto-executing" event');
    const h = applyRulesToDecision(decision(), { rules: { items: [{ type: 'custom', text: 'Trend agrees' }] }, ctx });
    eq([h.decision, h.plan.status, h.actions.length], ['pending_approval', 'pending_approval', 0]);
    ok(/Waiting for your checklist \(1 rule\)/.test(h.events.slice(-1)[0].message));
    eq(applyRulesToDecision(decision(), { rules: { autopilot_checklist: false, items: [{ type: 'custom', text: 'Trend agrees' }] }, ctx }).decision, 'plan_created', 'holding can be turned off');
    eq(applyRulesToDecision(decision(), { rules: { ...limit, autopilot: false }, ctx }).decision, 'plan_created', '"Autopilot follows my rules" off');
    eq(applyRulesToDecision(decision(), { rules: limit, ctx: null }).decision, 'blocked', 'unreadable history fails closed');
    const pending = applyRulesToDecision(decision('pending_approval', 'pending_approval'), { rules: limit, ctx });
    eq(pending.decision, 'blocked', 'a plan waiting for approval is blocked too');
    const ignored = { decision: 'ignored', actions: [], events: [] };
    eq(applyRulesToDecision(ignored, { rules: limit, ctx }), ignored, 'other decisions pass through untouched');
    const none = decision();
    eq(applyRulesToDecision(none, { rules: {}, ctx }), none, 'no rules: same object');
  } },

  // ---------------------------------------------------------------- trade coach
  { name: 'coach: needs 5 closed trades; finds revenge trades (with the numbers) and only when they cost money', fn() {
    eq(analyzeMistakes([ago(300, 200, 10), ago(200, 100, -10)], { tz: TZ }), { ready: false, trades: 2, needed: COACH_MIN_TRADES - 2, findings: [], stats: null });
    const rev = [
      T(at(-6, 10), at(-6, 11), -50), T(at(-6, 11, 10), at(-6, 12), -55),
      T(at(-5, 10), at(-5, 11), -50), T(at(-5, 11, 20), at(-5, 13), -45),
      T(at(-4, 10), at(-4, 11), -40), T(at(-4, 11, 5), at(-4, 12), 30),
      T(at(-3, 10), at(-3, 12), 90), T(at(-2, 10), at(-2, 12), 80), T(at(-1, 10), at(-1, 12), 85), T(at(-1, 15), at(-1, 16), 70),
    ];
    const a = analyzeMistakes(rev, { tz: TZ });
    eq(kinds(a), ['revenge']);
    const f = a.findings[0];
    eq([f.count, f.pnl, Math.round(f.winRate * 100), f.severity], [3, -70, 33, 'high']);
    eq(f.rule, { type: 'cooldown_after_loss', params: { minutes: 30 } });
    ok(/3 trades opened within 30 min of a losing trade: 33% won, net −\$70\. Your other trades win 57%\./.test(f.detail), f.detail);
    eq(f.examples.length, 3);
    // The same habit that happened to make money is not called a mistake.
    const lucky = rev.map((t, i) => ([1, 3, 5].includes(i) ? { ...t, realized_pnl: 60 } : t));
    eq(kinds(analyzeMistakes(lucky, { tz: TZ })).includes('revenge'), false);
    // Before a trade: warns only within 30 min of a loss.
    eq(checkMistakes(draft(), { plans: rev, nowMs: NOW, tz: TZ, analysis: a, price: 2000, mode: 'paper' }), []);
    const fresh = [...rev, ago(40, 10, -50)];
    const w = checkMistakes(draft(), { plans: fresh, nowMs: NOW, tz: TZ, price: 2000, mode: 'paper' });
    eq(w.map((x) => x.kind), ['revenge']);
    ok(/You lost a trade 10 min ago/.test(w[0].message), w[0].message);
  } },
  { name: 'coach: overtrading after the 3rd trade of the day and tilt after two losses in a row', fn() {
    const ot = [
      T(at(-3, 9), at(-3, 9, 30), 60), T(at(-3, 10), at(-3, 10, 30), 55), T(at(-3, 11), at(-3, 11, 30), 50),
      T(at(-3, 12), at(-3, 12, 30), -50), T(at(-3, 14), at(-3, 14, 30), -60),
      T(at(-5, 10), at(-5, 12), 70), T(at(-4, 10), at(-4, 12), -40),
    ];
    const a = analyzeMistakes(ot, { tz: TZ });
    eq(kinds(a), ['overtrading']);
    eq([a.findings[0].count, a.findings[0].pnl], [2, -110]);
    eq(a.findings[0].rule, { type: 'max_trades_day', params: { n: 3 } });
    const today = [...ot, ago(270, 260, 20), ago(240, 230, 15), ago(200, 190, 10)];
    const w = checkMistakes(draft(), { plans: today, nowMs: NOW, tz: TZ, price: 2000, mode: 'paper' });
    ok(w.some((x) => x.kind === 'overtrading' && /trade #4 today/.test(x.message)), JSON.stringify(w));
    const tilt = [];
    for (const d of [-6, -5, -4]) tilt.push(T(at(d, 9), at(d, 9, 30), -50), T(at(d, 10, 30), at(d, 11), -50), T(at(d, 12), at(d, 12, 30), d === -4 ? 40 : -45));
    for (const d of [-3, -2, -1]) tilt.push(T(at(d, 10), at(d, 12), 90), T(at(d, 14), at(d, 15), 80));
    const b = analyzeMistakes(tilt, { tz: TZ });
    const tf = b.findings.find((x) => x.kind === 'tilt');
    ok(tf, JSON.stringify(kinds(b)));
    eq([tf.count, tf.pnl], [3, -50]);
    eq(tf.rule, { type: 'stop_after_losses', params: { n: 2 } });
    ok(kinds(b).includes('bad_hours'), 'the losing morning session (08:00–12:00) is flagged too');
  } },
  { name: 'coach: no stop-loss, losses bigger than planned, targets under 1R, high leverage and oversized risk', fn() {
    const wins = (n, day = -1) => Array.from({ length: n }, (_, i) => T(at(day - i, 10), at(day - i, 12), 60));
    const noStop = analyzeMistakes([T(at(-6, 10), at(-6, 12), -70, { stop_loss: null }), ...wins(4)], { tz: TZ });
    eq(noStop.findings[0].kind, 'no_stop');
    eq([noStop.findings[0].severity, noStop.findings[0].rule], ['high', { type: 'require_sl' }]);
    const big = analyzeMistakes([T(at(-6, 10), at(-6, 12), -150), T(at(-5, 10), at(-5, 12), -80), ...wins(4)], { tz: TZ });
    const bf = big.findings.find((f) => f.kind === 'big_losses');
    eq([bf.count, bf.impact], [2, 130]);
    ok(/worst -3\.0R, \$130 more than planned/.test(bf.detail), bf.detail);
    const low = analyzeMistakes([...[20, -50, -50].map((p, i) => T(at(-6 + i, 10), at(-6 + i, 12), p, { take_profits: [50200] })), ...wins(3)], { tz: TZ });
    eq(low.findings.find((f) => f.kind === 'low_rr').rule, { type: 'min_rr', params: { r: 1.5 } });
    const lev = analyzeMistakes([...[-50, -50, 30].map((p, i) => T(at(-6 + i, 10), at(-6 + i, 12), p, { leverage: 20 })), ...wins(3), T(at(-6, 15), at(-6, 16), -20)], { tz: TZ });
    const lf = lev.findings.find((f) => f.kind === 'high_leverage');
    eq([lf.threshold, lf.rule], [10, { type: 'max_leverage', params: { x: 5 } }]);
    eq(checkMistakes(draft({ leverage: 20 }), { plans: [], nowMs: NOW, tz: TZ, analysis: lev, price: 2000 }).map((w) => w.kind), ['high_leverage']);
    const size = analyzeMistakes([T(at(-6, 10), at(-6, 12), -150, { risk_usd: 150 }), T(at(-5, 10), at(-5, 12), -100, { risk_usd: 150 }), ...wins(4)], { tz: TZ, riskPct: 0.75 });
    const sf = size.findings.find((f) => f.kind === 'oversized');
    eq([sf.threshold, sf.rule], [75, { type: 'max_risk_pct', params: { pct: 0.75 } }]);
  } },
  { name: 'coach: worst hours, a losing coin + direction, weekends, cutting winners early and a losing signal source', fn() {
    const night = analyzeMistakes([
      ...[-6, -5, -4, -3].map((d, i) => T(at(d, 1), at(d, 2), i === 0 ? 40 : -50)),
      ...[-6, -5, -4, -3].map((d, i) => T(at(d, 10), at(d, 12), i === 0 ? -30 : 60)),
    ], { tz: TZ });
    const bh = night.findings.find((f) => f.kind === 'bad_hours');
    eq([bh.title, bh.rule], ['Your worst hours: 00:00–04:00 IST', { type: 'avoid_hours', params: { from: '00:00', to: '04:00' } }]);
    eq(checkMistakes(draft(), { plans: [], nowMs: at(0, 2), tz: TZ, analysis: night, price: 2000 }).map((w) => w.kind), ['bad_hours']);
    eq(checkMistakes(draft(), { plans: [], nowMs: NOW, tz: TZ, analysis: night, price: 2000 }), [], 'not at 13:30');
    const sol = analyzeMistakes([...[-50, -50, -50, 40].map((p, i) => T(at(-6 + i, 10), at(-6 + i, 12), p, { asset: 'SOL', side: 'short' })), T(at(-2, 10), at(-2, 12), 60), T(at(-1, 10), at(-1, 12), 60)], { tz: TZ });
    const ws = sol.findings.find((f) => f.kind === 'weak_setup');
    eq([ws.id, ws.rule, ws.examples.length], ['weak_setup-SOL-short', { type: 'avoid_setup', params: { asset: 'SOL', side: 'short' } }, 3]);
    eq([ws.examples[0].pnl, ws.examples[0].asset], [40, 'SOL'], 'latest example first');
    eq(checkMistakes(draft({ asset: 'SOL', side: 'short' }), { plans: [], nowMs: NOW, tz: TZ, analysis: sol }).map((w) => w.kind), ['weak_setup']);
    eq(checkMistakes(draft({ asset: 'SOL', side: 'long' }), { plans: [], nowMs: NOW, tz: TZ, analysis: sol }), []);
    const wk = analyzeMistakes([T(at(-2, 10), at(-2, 12), -50), T(at(-1, 10), at(-1, 12), -50), T(at(-8, 10), at(-8, 12), 20), ...[-6, -5, -4, -3].map((d, i) => T(at(d, 10), at(d, 12), i ? 60 : -20))], { tz: TZ });
    eq(wk.findings.find((f) => f.kind === 'weekend').rule, { type: 'no_weekends' });
    const cut = analyzeMistakes([...[-6, -5, -4].map((d) => T(at(d, 10), at(d, 12), 10, { close_reason: 'manual_close', tp_index: 0 })), T(at(-3, 10), at(-3, 12), 100), T(at(-2, 10), at(-2, 12), 100)], { tz: TZ });
    const cw = cut.findings.find((f) => f.kind === 'cut_winners');
    eq([cw.severity, cw.impact], ['low', 135]);
    ok(/0\.20R on average against 2\.0R planned — about \$270 left on the table/.test(cw.detail), cw.detail);
    const src = analyzeMistakes([...[-50, -50, -50, -50, 40].map((p, i) => T(at(-6 + i, 10), at(-6 + i, 12), p, { author: 'shady', source: 'tweet', asset: 'ETH' })), T(at(-1, 15), at(-1, 16), 70)], { tz: TZ });
    const sf = src.findings.find((f) => f.kind === 'losing_source');
    eq([sf.rule, /Ask me first/.test(sf.tip)], [null, true]);
    ok(checkMistakes({ ...draft(), author: 'Shady' }, { plans: [], nowMs: NOW, tz: TZ, analysis: src }).some((w) => w.kind === 'losing_source'));
  } },
  { name: 'coach: findings are ordered by what they cost, a missing stop always warns, and the AI gets a compact summary', fn() {
    const mixed = [T(at(-6, 10), at(-6, 12), -150), T(at(-5, 10), at(-5, 12), -80), T(at(-4, 10), at(-4, 12), -70, { stop_loss: null }), T(at(-3, 10), at(-3, 12), 60), T(at(-2, 10), at(-2, 12), 60), T(at(-1, 10), at(-1, 12), 60)];
    const a = analyzeMistakes(mixed, { tz: TZ });
    ok(a.findings.length >= 2);
    for (let i = 1; i < a.findings.length; i++) ok(a.findings[i - 1].impact >= a.findings[i].impact, 'sorted by cost');
    const w = checkMistakes(draft({ stop_loss: null }), { plans: [], nowMs: NOW, tz: TZ });
    eq([w.length, w[0].title, w[0].severity], [1, 'No stop-loss', 'high']);
    const sum = coachSummary(a, ['Wait 30 min after a losing trade (auto-checked)']);
    eq([sum.ready, sum.closedTrades, sum.rules.length], [true, 6, 1]);
    ok(sum.mistakes.length <= 6 && sum.mistakes.every((m) => m.title && m.detail && typeof m.pnl === 'number'));
    const chips = suggestTrade({ coach: sum });
    ok(chips.some((c) => c.id.startsWith('mistake-') && /Repeated mistake/.test(c.title)), JSON.stringify(chips));
  } },

  // ---------------------------------------------------------------- worker enforcement
  { name: 'worker: an autopilot signal that breaks your rule is blocked, never executed', async fn() {
    const h = harness({ settings: { rules: { items: [{ id: 'a', type: 'max_trades_day', on: true, params: { n: 1 } }] } } });
    h.db.tables.trade_plans = [seeded({ opened_at: iso(T0 - 2 * 3600e3), created_at: iso(T0 - 2 * 3600e3), closed_at: iso(T0 - 3600e3) })];
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    eq(h.tweets()[0].decision, 'blocked');
    const p = h.plan('BTC');
    eq(p.status, 'blocked');
    ok(p.blockers.some((b) => /Your rule “No more than 1 trade a day”/.test(b)), JSON.stringify(p.blockers));
    eq((p.fills || []).length, 0);
  } },
  { name: 'worker: with checklist rules an auto-trade waits for your approval (unless you turn that off)', async fn() {
    const h = harness({ settings: { rules: { items: [{ id: 'c1', type: 'custom', on: true, text: 'The 1h trend agrees' }] } } });
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    eq(h.tweets()[0].decision, 'pending_approval');
    const p = h.plan('BTC');
    eq(p.status, 'pending_approval');
    ok(h.events().some((m) => /Waiting for your checklist \(1 rule\)/.test(m)), 'explains why it waits');
    const c = await h.command('approve_plan', { planId: p.id });
    eq(c.status, 'done');
    eq(h.plan('BTC').status, 'open');
    const off = harness({ settings: { rules: { autopilot_checklist: false, items: [{ id: 'c1', type: 'custom', on: true, text: 'The 1h trend agrees' }] } } });
    await off.bot.start();
    off.post('alpha', PLAN);
    await off.tick();
    eq([off.tweets()[0].decision, off.plan('BTC').status], ['plan_created', 'open']);
  } },
  { name: 'worker: a manual order inside your cool-down is refused (no plan row); it goes through once the cool-down ends', async fn() {
    const h = harness({ settings: { rules: { items: [{ id: 'cd', type: 'cooldown_after_loss', on: true, params: { minutes: 30 } }] } } });
    h.db.tables.trade_plans = [seeded({ realized_pnl: -42, opened_at: iso(T0 - 3600e3), created_at: iso(T0 - 3600e3), closed_at: iso(T0 - 10 * MIN) })];
    await h.bot.start();
    let c = await h.command('place_order', ORDER);
    eq(c.status, 'error');
    ok(/Your rule “Wait 30 min after a losing trade”: your last loss was 10 min ago — wait 20 more min/.test(c.result.error), c.result.error);
    eq(h.plans().filter((p) => p.asset === 'BTC').length, 0, 'nothing was created');
    await h.tick(20 * MIN);
    c = await h.command('place_order', ORDER);
    eq(c.status, 'done');
    eq(h.plan('BTC').status, 'open');
  } },
  { name: 'worker: approving a plan that breaks a rule is refused and the plan keeps waiting', async fn() {
    const h = harness();
    await h.bot.start();
    h.post('beta', 'Shorting ETH 1,652-1,655, stop 1,676, targets 1,625 / 1,600');
    await h.tick();
    const p = h.plan('ETH');
    eq(p.status, 'pending_approval');
    h.settings().rules = { items: [{ id: 's1', type: 'avoid_setup', on: true, params: { asset: 'ETH', side: 'short' } }] };
    await h.command('reload_settings');
    const c = await h.command('approve_plan', { planId: p.id });
    eq(c.status, 'error');
    ok(/Your rule “No ETH shorts”/.test(c.result.error), c.result.error);
    eq(h.plan('ETH').status, 'pending_approval');
  } },
  { name: 'worker: "Autopilot follows my rules" off still enforces them on manual orders; unreadable history fails closed; no rules = no extra queries', async fn() {
    const h = harness({ settings: { rules: { autopilot: false, items: [{ id: 'a', type: 'max_trades_day', on: true, params: { n: 1 } }] } } });
    h.db.tables.trade_plans = [seeded({ opened_at: iso(T0 - 2 * 3600e3), created_at: iso(T0 - 2 * 3600e3), closed_at: iso(T0 - 3600e3) })];
    await h.bot.start();
    h.post('alpha', PLAN);
    await h.tick();
    eq([h.tweets()[0].decision, h.plan('BTC').status], ['plan_created', 'open'], 'autopilot ignores the rule');
    const c = await h.command('place_order', { ...ORDER, asset: 'SOL', stop_loss: 68, take_profits: [74] });
    eq(c.status, 'error');
    ok(/No more than 1 trade a day/.test(c.result.error), c.result.error);

    const f = harness({ settings: { rules: { items: [{ id: 'a', type: 'max_trades_day', on: true, params: { n: 5 } }] } } });
    await f.bot.start();
    const sel = f.db.select.bind(f.db);
    f.db.select = async (table, q = {}) => { if (table === 'trade_plans' && q.created_at) throw new Error('database unavailable'); return sel(table, q); };
    const e = await f.command('place_order', ORDER);
    eq(e.status, 'error');
    ok(/could not be checked/.test(e.result.error), e.result.error);

    const n = harness();
    await n.bot.start();
    let historyQueries = 0;
    const sel2 = n.db.select.bind(n.db);
    n.db.select = async (table, q = {}) => { if (table === 'trade_plans' && q.created_at) historyQueries++; return sel2(table, q); };
    eq((await n.command('place_order', ORDER)).status, 'done');
    eq(historyQueries, 0, 'without rules the worker does no extra work');
  } },

  // ---------------------------------------------------------------- demo engine (browser stand-in for the worker)
  { name: 'demo engine: the same rules apply — a daily limit refuses the second manual order; checklist rules hold auto-trades', async fn() {
    const px = { BTC: 59100, ETH: 1650, XRP: 0.94, SOL: 70.6 };
    const eng = createDemoEngine({ getPrices: () => px, onUpdate: () => {}, toast: () => {} });
    eng.saveSettings({ rules: { items: [{ id: 'a', type: 'max_trades_day', on: true, params: { n: 1 } }] } });
    const first = await eng.command('place_order', ORDER);
    eq(first.status, 'open');
    let err = '';
    try { await eng.command('place_order', { ...ORDER, asset: 'ETH', stop_loss: 1620, take_profits: [1700] }); } catch (e) { err = e.message; }
    ok(/Your rule “No more than 1 trade a day”/.test(err), err);
    eng.saveSettings({ rules: { items: [{ id: 'c', type: 'custom', on: true, text: 'The 1h trend agrees' }] } });
    eng.ingest({ author: 'demo_alpha', text: PLAN });
    const t = eng.snapshot().tweets[0];
    eq(t.decision, 'pending_approval', 'demo_alpha normally auto-trades');
  } },
];

export default { name: 'trade-rules', tests };
