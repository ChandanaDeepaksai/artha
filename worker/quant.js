// The strategy trader. Every four hours, when a candle closes, it works out what the strategies want to hold, compares
// that with what is open and makes the moves (planMoves in public/trade/js/core/quant/trader.js decides them; the demo
// in the browser uses the same function).
//
// It adds nothing to what the bot may do: every new trade passes the same risk check, your rules, the kill switch, the
// daily loss limit and the live-trading caps as any other trade, and always carries a stop. On top of that:
//   • switched off, it opens nothing. Trades it already opened are still closed when their signal ends;
//   • real orders need your approval in the Quant lab AND a finished paper trial, checked here and not in the browser;
//   • a strategy whose results fall far outside its tests loses its vote, and when the whole book falls further than your
//     limit it stops opening trades until you say so.
// Its state lives in trade_quant, one row per user (supabase/migrations/20261223_trade_quant.sql).
import { MARKETS, ASSETS } from '../public/trade/js/core/markets.js';
import { deltaFunding, fillFunding, STEP, HOUR, DAY, USUAL_FUNDING } from '../public/trade/js/core/quant/panel.js';
import { familyById, specTitle } from '../public/trade/js/core/quant/strategies.js';
import { normalizeQuant, newIdeas, lostVotes, LIVE_NEEDS, TRIAL_DAYS, QUANT_MIGRATION } from '../public/trade/js/core/quant/settings.js';
import { planMoves, isStrategy } from '../public/trade/js/core/quant/trader.js';
import { assess, barsNeeded, lastClose } from '../public/trade/js/core/quant/desk.js';

const BAR = STEP * HOUR;
const ACTIVE = ['pending_approval', 'approved', 'placed', 'open'];
/** Seconds after a candle closes before it is read (the exchange needs a moment to finish it). */
export const SETTLE_SEC = 20;
const RETRY_MS = 20000;
/** A move that can't be made right away (stale price, wide spread) is retried for this long, then left to the next candle. */
export const MOVE_WINDOW_MS = 30 * 60000;
const CHECK_RETRY_MS = 30000;
export const RESEARCH_EVERY_DAYS = 30;
const RESEARCH_RETRY_MS = 6 * 3600000;
/** A run you ask for is refused while the last one is this fresh: the same prices give the same answer. */
export const RESEARCH_FRESH_SEC = 3600;

const missingTable = (e) => /trade_quant/.test(String(e && e.message)) && /(404|PGRST205|42P01|does not exist|could not find)/i.test(String(e && e.message));

export function createQuant({ db, delta, userId, now = () => new Date(), log = console, research = null, host }) {
  let row = null; // { view, track, research, state }
  let loaded = false;
  let blockedUntil = 0;
  let retryAt = 0;
  let signature = '';
  let lastSaved = '';
  const todo = new Map(); // asset → { until, next, told }
  let failedResearchAt = -Infinity;
  let seenRuns = research ? research.status().runs : 0;

  const ms = () => now().getTime();
  const quant = () => normalizeQuant(host.settings().quant);
  const mine = () => host.plans().filter((p) => isStrategy(p) && ACTIVE.includes(p.status));

  async function load() {
    if (loaded) return true;
    if (ms() < blockedUntil) return false;
    try {
      const r = (await db.select('trade_quant', { user_id: `eq.${userId}` }))[0];
      row = { view: (r && r.view) || null, track: (r && r.track) || {}, research: (r && r.research) || null, state: (r && r.state) || {} };
      if (row.research && research) research.offer(row.research);
      loaded = true;
      return true;
    } catch (e) {
      blockedUntil = ms() + 10 * 60000;
      host.setStatus('quant', false, missingTable(e) ? `The strategies need a one-time database update: run ${QUANT_MIGRATION}` : `Strategies are waiting: ${e.message}`);
      return false;
    }
  }
  async function save() {
    const body = { view: row.view, track: row.track, research: row.research, state: row.state };
    const text = JSON.stringify(body);
    if (text === lastSaved) return;
    try {
      await db.insert('trade_quant', { user_id: userId, ...body, updated_at: now().toISOString() }, { upsert: true, onConflict: 'user_id' });
      lastSaved = text;
    } catch (e) { log.warn(`quant: state not saved (${e.message})`); }
  }

  /** Finished 4-hour candles for all four markets, or null while one of them is still missing its last candle. */
  async function readCandles(bar, count, needsFunding) {
    const candles = {};
    const funding = {};
    for (const a of ASSETS) {
      const list = await delta.candles(MARKETS[a].symbol, '4h', count);
      candles[a] = (list || []).filter((c) => c.time + BAR <= bar);
      const last = candles[a][candles[a].length - 1];
      if (!last || last.time !== bar - BAR) return { missing: a };
      funding[a] = needsFunding ? fillFunding(deltaFunding(await delta.candles(`FUNDING:${MARKETS[a].symbol}`, '4h', count)), candles[a]) : USUAL_FUNDING;
    }
    return { candles, funding };
  }

  /** Real result of the strategies' trades in the current mode since they started, as a share of the account. */
  async function actual(since) {
    const s = host.settings();
    const rows = await db.select('trade_plans', { user_id: `eq.${userId}`, source: 'eq.strategy', mode: `eq.${s.mode}`, closed_at: `gte.${new Date(since * 1000).toISOString()}`, order: 'closed_at.asc', limit: '1000' });
    let sum = 0;
    let peak = 0;
    for (const p of rows) { sum += Number(p.realized_pnl) || 0; peak = Math.max(peak, sum); }
    const base = Math.max(1, host.equity());
    return { trades: rows.length, wins: rows.filter((p) => Number(p.realized_pnl) > 0).length, pnl: Math.round(sum * 100) / 100, drop: Math.round(((peak - sum) / base) * 1e4) / 1e4, mode: s.mode };
  }

  async function refresh(bar) {
    const q = quant();
    const t = ms() / 1000;
    if (q.on && !row.state.since) { row.state = { ...row.state, since: Math.floor(t) }; await host.event('info', 'Strategies switched on: the paper trial starts now'); }
    const since = row.state.since || Math.floor(t);
    const got = await readCandles(bar, barsNeeded(q, { since, now: t }), q.strategies.some((s) => familyById(s.spec.f).needs === 'funding'));
    if (got.missing) {
      retryAt = ms() + RETRY_MS;
      if (ms() / 1000 > bar + 600) host.setStatus('quant', false, `Waiting for the latest 4-hour candle of ${got.missing} from Delta`);
      return false;
    }
    const s0 = host.settings();
    // The trial counts candles the strategies really ran on paper. Time spent switched off doesn't count.
    if (q.on && s0.mode === 'paper' && s0.bot_enabled && !s0.kill_switch && !row.state.paused && row.state.paperAt !== bar) row.state = { ...row.state, paperAt: bar, paperBars: (row.state.paperBars || 0) + 1 };
    const mark = Math.max(since, row.state.resumed || 0);
    const a = assess({ ...got, bar, now: t, quant: q, risk: s0.risk, since, mark, failed: row.state.failed || {}, report: row.research && row.research.report, mode: s0.mode });
    for (const s of a.list) {
      if (s.state === 'paused' && ((row.track || {})[s.key] || {}).state !== 'stop') await host.event('risk', `${specTitle(s.spec)} lost its vote: ${a.track[s.key].why}`);
    }
    const { voting, guard } = a;
    const real = q.on || mine().length ? await actual(mark) : null;
    const before = (row.view || {}).coins || {};
    row.view = { ...a.view, coins: Object.fromEntries(Object.entries(a.view.coins).map(([k, c]) => [k, { ...c, now: before[k] ? before[k].now : null }])) };
    row.track = a.track;
    const drop = Math.max(guard ? guard.dropNow : 0, real ? real.drop : 0);
    if (!row.state.paused && drop * 100 >= q.max_drop_pct) {
      row.state = { ...row.state, paused: { at: Math.floor(t), why: `The strategies fell ${(drop * 100).toFixed(1)}% from their best point (your limit is ${q.max_drop_pct}%)` } };
      const text = `${row.state.paused.why}. They open no new trades until you resume them in the Quant lab.`;
      await host.event('risk', text);
      await host.tell(`🛑 Artha Trade: ${text}`);
    }
    row.state = { ...row.state, real, trial: await trialOf(since) };
    signature = sign(q);
    for (const a of ASSETS) todo.set(a, { until: ms() + MOVE_WINDOW_MS, next: 0, told: '' });
    host.setStatus('quant', true, q.on ? `${voting.length} ${voting.length === 1 ? 'strategy votes' : 'strategies vote'}, checked after every 4-hour candle` : 'Off: no new strategy trades');
    return true;
  }

  /** The paper trial that must be behind the strategies before the server sends real orders for them. */
  async function trialOf(since) {
    const trades = (await db.select('trade_plans', { user_id: `eq.${userId}`, source: 'eq.strategy', mode: 'eq.paper', closed_at: `gte.${new Date(since * 1000).toISOString()}`, select: 'id', limit: '200' })).length;
    const days = Math.floor(((row.state.paperBars || 0) * STEP) / 24);
    return { days, trades, needDays: LIVE_NEEDS.days, needTrades: LIVE_NEEDS.trades, ok: days >= LIVE_NEEDS.days && trades >= LIVE_NEEDS.trades && !row.state.paused };
  }

  const sign = (q) => JSON.stringify([q.on, q.live, q.risk_pct, q.coins, q.auto_pause, q.max_drop_pct, q.strategies, host.settings().mode, host.settings().bot_enabled, host.settings().auto_execute, !!(row.state && row.state.paused)]);

  /** The latest closed strategy trade per coin: starts the cool-down after a stop or after you closed it yourself. */
  async function lastClosed() {
    const s = host.settings();
    const rows = await db.select('trade_plans', { user_id: `eq.${userId}`, source: 'eq.strategy', mode: `eq.${s.mode}`, closed_at: `gte.${new Date(ms() - 3 * 864e5).toISOString()}`, order: 'closed_at.desc', limit: '60' });
    const out = {};
    for (const p of rows) if (!out[p.asset]) out[p.asset] = { side: p.side, at: Date.parse(p.closed_at), reason: p.close_reason };
    return out;
  }

  async function act() {
    if (!todo.size || !row.view) return;
    const t = ms();
    for (const [a, x] of todo) if (t > x.until) todo.delete(a);
    const due = [...todo].filter(([a, x]) => t >= x.next && host.fresh(a)).map(([a]) => a);
    if (!due.length) return;
    const settings = host.settings();
    const q = row.state.paused ? { ...quant(), on: false } : quant();
    const res = planMoves({ view: row.view, quant: q, settings, plans: host.plans(), prices: host.prices(), equity: host.equity(), nowMs: t, last: await lastClosed(), liveReady: liveReady() });
    for (const a of ASSETS) { const c = res.coins[a]; if (c && row.view.coins[a] && due.includes(a)) row.view.coins[a].now = { state: c.state, side: c.side, size: r3(c.size), level: r3(c.level), want: c.want || 0, text: row.state.paused && c.state === 'blocked' ? c.text.replace('Strategies are switched off', 'Paused after a large fall') : c.text }; }
    const moving = new Set(res.moves.map((m) => m.asset));
    for (const a of due) if (!moving.has(a) && !['busy', 'late'].includes((res.coins[a] || {}).state)) todo.delete(a);
    for (const m of res.moves.filter((x) => due.includes(x.asset))) {
      const x = todo.get(m.asset);
      try {
        if (m.do === 'open') {
          const check = await host.check(m.plan);
          if (!check.ok) {
            const why = check.blockers.join('; ');
            row.view.coins[m.asset].now = { ...row.view.coins[m.asset].now, state: 'blocked', want: m.plan.side === 'long' ? 1 : -1, text: `Wants to go ${m.plan.side}, but: ${why}` };
            if (x.told !== why) { x.told = why; await host.event('risk', `Strategy trade not opened (${m.plan.side} ${m.asset}): ${why}`); }
            x.next = t + CHECK_RETRY_MS;
            continue;
          }
          todo.delete(m.asset);
          await host.savePlan({ ...m.plan, status: 'approved' });
          const saved = await host.runAction({ type: 'execute', planId: m.plan.id, automatic: true, reason: m.reason });
          if (saved && ['open', 'placed'].includes(saved.status)) await host.tell(`${m.plan.side === 'long' ? '📈' : '📉'} Quant lab · ${String(settings.mode).toUpperCase()}: ${m.note}\n${m.plan.side.toUpperCase()} ${m.plan.size_contracts} ${MARKETS[m.asset].symbol}, stop ${m.plan.stop_loss}`);
        } else {
          const done = await host.runAction({ type: 'close', planId: m.planId, percent: m.percent, reason: m.reason, automatic: true });
          if (done && m.do === 'close') await host.tell(`✅ Quant lab · ${String(settings.mode).toUpperCase()}: ${m.asset} ${m.note.charAt(0).toLowerCase()}${m.note.slice(1)} (${Number(done.realized_pnl) >= 0 ? '+' : ''}${(Number(done.realized_pnl) || 0).toFixed(2)} USD)`);
          // A flip or a resize opens the new trade once this one is gone, on one of the next ticks.
          if (!m.again) todo.delete(m.asset);
        }
      } catch (e) {
        log.warn(`quant: ${m.do} ${m.asset} failed: ${e.message}`);
        x.next = t + CHECK_RETRY_MS;
      }
    }
  }

  async function researchTick() {
    if (!research) return;
    const q = quant();
    const latest = research.latest();
    const st = research.status();
    if (st.runs !== seenRuns) { seenRuns = st.runs; if (st.error) failedResearchAt = ms(); }
    if (latest && (!row.research || latest.at > row.research.at)) await adopt(latest);
    const search = st.running ? { running: true, done: st.done, total: st.total, text: st.text } : st.error ? { error: st.error, at: st.errorAt } : null;
    if (JSON.stringify(search) !== JSON.stringify(row.state.search || null)) row.state = { ...row.state, search };
    const age = row.research ? (ms() / 1000 - row.research.at) / DAY : Infinity;
    if (q.on && !st.running && age >= RESEARCH_EVERY_DAYS && ms() - failedResearchAt > RESEARCH_RETRY_MS) research.start('monthly');
  }

  /** A finished research run: ideas that no longer pass lose their vote, new ones start a paper trial. */
  async function adopt(latest) {
    row.research = latest;
    const { report } = latest;
    const q = quant();
    row.state = { ...row.state, failed: lostVotes(q, report) };
    const ideas = newIdeas(q, report);
    const names = (l) => l.map((x) => x.title).join(', ');
    await host.event('info', `Research run finished: ${report.tested} strategies tested on ${Math.round(report.days / 36.5) / 10} years of prices, ${report.passed.length} of ${report.families.length} ideas passed${ideas.length ? `. New: ${names(ideas)}` : ''}`);
    if (ideas.length && q.auto_add && q.on) {
      // Re-read the row, so a change you just made in the app isn't overwritten.
      const fresh = (await db.select('trade_settings', { user_id: `eq.${userId}` }))[0];
      const next = normalizeQuant(fresh && fresh.quant);
      const since = Math.floor(ms() / 1000);
      for (const x of ideas) if (!next.strategies.some((s) => s.key === x.key)) next.strategies.push({ key: x.key, spec: x.spec, on: true, from: 'search', since });
      await db.update('trade_settings', { user_id: `eq.${userId}` }, { quant: next });
      host.settings().quant = next;
      await host.event('info', `${names(ideas)}: started a ${TRIAL_DAYS}-day trial. It is only watched until then`);
    }
    retryAt = 0;
    signature = '';
  }

  async function tick() {
    const q = quant();
    if (!q.on && !mine().length && !loaded) { host.setStatus('quant', null, 'Off'); return; }
    if (!(await load())) return;
    const t = ms();
    const bar = lastClose(t / 1000);
    const stale = !row.view || row.view.at !== bar || signature !== sign(q);
    if (stale && t / 1000 >= bar + SETTLE_SEC && t >= retryAt) {
      try { await refresh(bar); } catch (e) { retryAt = t + RETRY_MS; host.setStatus('quant', false, `Strategies are waiting: ${e.message}`); log.warn(`quant refresh failed: ${e.message}`); }
    }
    await act();
    await researchTick();
    await save();
  }

  async function command(type) {
    if (!(await load())) throw new Error(`The strategies need a one-time database update: run ${QUANT_MIGRATION}`);
    if (type === 'quant_research') {
      if (!research) throw new Error('Research runs are not available on this server');
      const l = research.latest();
      const age = l ? ms() / 1000 - l.at : Infinity;
      if (!research.status().running && age < RESEARCH_FRESH_SEC) {
        await researchTick();
        await save();
        return { started: false, running: false, note: `The last run finished ${Math.max(1, Math.round(age / 60))} min ago. The same prices would give the same answer, so try again in an hour or later.` };
      }
      const ok = research.start('you asked');
      await researchTick();
      await save();
      return { started: ok, running: research.status().running };
    }
    if (type === 'quant_close') {
      let closed = 0;
      for (const p of mine()) {
        const out = await host.runAction({ type: p.status === 'open' ? 'close' : 'cancel', planId: p.id, percent: 100, reason: 'manual_close' });
        if (out && !ACTIVE.includes(out.status)) closed += 1;
      }
      return { closed, left: mine().length };
    }
    if (type === 'quant_resume') {
      row.state = { ...row.state, paused: null, resumed: Math.floor(ms() / 1000) };
      signature = '';
      await host.event('info', 'Strategies resumed');
      await tick();
      return { ok: true };
    }
    throw new Error(`Unknown command "${type}"`);
  }

  /** Has the paper trial behind the strategies been finished? (The server's own record, not the browser's.) */
  const liveReady = () => !!(row && row.state.trial && row.state.trial.ok);

  return { tick, command, liveReady, state: () => row };
}

const r3 = (x) => Math.round((Number(x) || 0) * 1000) / 1000;
