// The Quant lab in the demo: the same votes, the same decisions (core/quant) and the same paper broker as the server, but
// inside the browser and on live Delta prices. The demo pretends the strategies were switched on 41 days ago, so their
// record since then is a replay of real prices, not an invention.
import { quantJob } from './quant-client.js';
import { normalizeQuant, newIdeas, lostVotes, LIVE_NEEDS } from './core/quant/settings.js';
import { planMoves, isStrategy } from './core/quant/trader.js';
import { lastClose } from './core/quant/desk.js';
import { TESTED } from './core/quant/library-data.js';

const DAY = 86400;
const HEAD_START = 41 * DAY;

/** host: { settings(), plans(), prices(), equity(), run(action), upsert(plan), event(kind, msg, planId), push() } */
export function createDemoQuant(host, saved = null) {
  const now = () => Date.now() / 1000;
  const q = { view: null, track: {}, research: { at: Date.parse(TESTED.made) / 1000, report: TESTED.report }, state: { since: Math.floor(now() - HEAD_START) }, ...(saved || {}) };
  let busy = false;
  let retryAt = 0;
  let signature = '';
  const todo = new Map();
  const quant = () => normalizeQuant(host.settings().quant);
  const sign = () => JSON.stringify([quant(), host.settings().bot_enabled, host.settings().kill_switch, !!q.state.paused]);

  async function refresh() {
    busy = true;
    const mine = sign();
    try {
      const cfg = quant();
      const r = await quantJob('assess', { quant: cfg, risk: host.settings().risk, since: q.state.since, mark: Math.max(q.state.since, q.state.resumed || 0), failed: q.state.failed || {}, report: q.research && q.research.report, mode: 'paper' });
      if (r.late) { retryAt = now() + 20; q.state = { ...q.state, error: `Waiting for the latest 4-hour candle of ${r.late}` }; return; }
      const before = (q.view || {}).coins || {};
      q.view = { ...r.view, coins: Object.fromEntries(Object.entries(r.view.coins).map(([a, c]) => [a, { ...c, now: before[a] ? before[a].now : null }])) };
      q.track = r.track;
      const drop = r.guard ? r.guard.dropNow : 0;
      if (!q.state.paused && drop * 100 >= cfg.max_drop_pct) q.state.paused = { at: Math.floor(now()), why: `The strategies fell ${(drop * 100).toFixed(1)}% from their best point (your limit is ${cfg.max_drop_pct}%)` };
      const days = Math.floor((now() - q.state.since) / DAY);
      const closed = host.plans().filter((p) => isStrategy(p) && p.status === 'closed');
      const trades = closed.length;
      q.state = {
        ...q.state, error: null,
        trial: { days, trades, needDays: LIVE_NEEDS.days, needTrades: LIVE_NEEDS.trades, ok: days >= LIVE_NEEDS.days && trades >= LIVE_NEEDS.trades && !q.state.paused },
        real: { mode: 'paper', trades: closed.length, wins: closed.filter((p) => p.realized_pnl > 0).length, pnl: Math.round(closed.reduce((s, p) => s + (Number(p.realized_pnl) || 0), 0) * 100) / 100, drop: 0 },
      };
      signature = mine;
      for (const a of Object.keys(q.view.coins)) todo.set(a, now() + 1800);
    } catch (e) {
      retryAt = now() + 30;
      q.state = { ...q.state, error: e.message };
    } finally { busy = false; host.push(); }
  }

  function lastClosed() {
    const out = {};
    const list = host.plans().filter((p) => isStrategy(p) && p.status === 'closed' && Date.now() - Date.parse(p.closed_at) < 3 * 864e5).sort((a, b) => (a.closed_at < b.closed_at ? 1 : -1));
    for (const p of list) if (!out[p.asset]) out[p.asset] = { side: p.side, at: Date.parse(p.closed_at), reason: p.close_reason };
    return out;
  }

  function act() {
    for (const [a, until] of todo) if (now() > until) todo.delete(a);
    if (!todo.size || !q.view) return;
    const prices = host.prices();
    const due = [...todo.keys()].filter((a) => prices[a] > 0);
    if (!due.length) return;
    const cfg = q.state.paused ? { ...quant(), on: false } : quant();
    const res = planMoves({ view: q.view, quant: cfg, settings: host.settings(), plans: host.plans(), prices, equity: host.equity(), last: lastClosed() });
    for (const a of due) { const c = res.coins[a]; if (c && q.view.coins[a]) q.view.coins[a].now = { state: c.state, side: c.side, size: c.size, level: c.level, want: c.want || 0, text: c.text }; }
    const moving = new Map(res.moves.map((m) => [m.asset, m]));
    for (const a of due) {
      const m = moving.get(a);
      if (!m) { todo.delete(a); continue; }
      if (m.do === 'open') {
        todo.delete(a);
        host.upsert({ ...m.plan, status: 'approved' });
        host.event('command', `Quant lab: ${m.note}`, m.plan.id);
        host.run({ type: 'execute', planId: m.plan.id });
      } else {
        host.run({ type: 'close', planId: m.planId, percent: m.percent, reason: m.reason });
        if (!m.again) todo.delete(a);
      }
    }
  }

  return {
    snapshot: () => ({ ...q, view: q.view && { ...q.view }, state: { ...q.state } }),
    saved: () => ({ research: q.research, state: { since: q.state.since, resumed: q.state.resumed, paused: q.state.paused, failed: q.state.failed } }),
    /** Has the first look at the market finished (or failed)? The demo's sample posts wait for it. */
    ready: () => !!q.view || !!q.state.error,
    step() {
      const t = now();
      const bar = lastClose(t);
      if (!busy && t >= retryAt && t >= bar + 25 && (!q.view || q.view.at !== bar || signature !== sign())) refresh();
      if (!busy) act();
    },
    async command(type) {
      if (type === 'quant_research') {
        if (q.state.search && q.state.search.running) return { started: false, running: true };
        q.state.search = { running: true, done: 0, total: 100, text: 'Starting' };
        host.push();
        try {
          const r = await quantJob('research', {}, (p) => { q.state.search = { running: true, ...p }; host.push(); });
          q.research = r;
          const cfg = quant();
          q.state = { ...q.state, search: null, failed: lostVotes(cfg, r.report) };
          const ideas = newIdeas(cfg, r.report);
          if (ideas.length && cfg.auto_add) host.settings().quant = { ...cfg, strategies: [...cfg.strategies, ...ideas.map((x) => ({ key: x.key, spec: x.spec, on: true, from: 'search', since: Math.floor(now()) }))] };
          host.event('info', `Research run finished: ${r.report.tested} strategies tested, ${r.report.passed.length} of ${r.report.families.length} ideas passed`);
          signature = '';
          return { started: true };
        } catch (e) {
          q.state = { ...q.state, search: { error: e.message } };
          throw e;
        } finally { host.push(); }
      }
      if (type === 'quant_close') {
        for (const p of host.plans().filter((x) => isStrategy(x) && x.status === 'open')) host.run({ type: 'close', planId: p.id, percent: 100, reason: 'manual_close' });
        host.push();
        return { left: host.plans().filter((x) => isStrategy(x) && x.status === 'open').length };
      }
      q.state = { ...q.state, paused: null, resumed: Math.floor(now()) };
      signature = '';
      host.push();
      return { ok: true };
    },
  };
}
