// Your own trading rules, checked before every trade. Pure: shared by the browser (order ticket, approvals,
// demo engine) and the worker (autopilot), so a rule means exactly the same thing everywhere.
//
//   Auto-checked rules (max trades a day, cool-down after a loss, minimum reward:risk, …) are measured from the
//   trade and your history; a trade that breaks one is blocked — manual or autopilot.
//   Checklist rules are your own words. Before a manual trade you tick each one; the autopilot can't read them,
//   so (by default) it holds its trades for your approval while you have any.
import { MARKETS } from './markets.js';
import { entryRef, rewardRisk } from './risk.js';

export const DEFAULT_TZ = 'Asia/Kolkata';
export const MAX_RULES = 30;
export const MAX_RULE_TEXT = 160;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const num = (key, label, min, max, step, def, suffix = '') => ({ key, label, kind: 'number', min, max, step, def, suffix });
const time = (key, label, def) => ({ key, label, kind: 'time', def });

/** Rule templates. `text(params, tzLabel)` is the sentence shown everywhere. */
export const RULE_TYPES = {
  max_trades_day: { name: 'Max trades per day', params: [num('n', 'Trades a day', 1, 50, 1, 3)], text: (p) => `No more than ${p.n} trade${p.n === 1 ? '' : 's'} a day` },
  stop_after_losses: { name: 'Stop after a losing streak', params: [num('n', 'Losses in a row', 1, 10, 1, 2)], text: (p) => `Stop for the day after ${p.n} loss${p.n === 1 ? '' : 'es'} in a row` },
  cooldown_after_loss: { name: 'Cool-down after a loss', params: [num('minutes', 'Wait', 5, 1440, 5, 30, 'min')], text: (p) => `Wait ${p.minutes} min after a losing trade` },
  min_rr: { name: 'Minimum reward : risk', params: [num('r', 'First target at least', 0.5, 10, 0.1, 1.5, 'R')], text: (p) => `First target at least ${p.r}R (reward ÷ risk)` },
  max_leverage: { name: 'Maximum leverage', params: [num('x', 'Leverage', 1, 200, 1, 5, 'x')], text: (p) => `Leverage ${p.x}x or less` },
  max_risk_pct: { name: 'Maximum risk per trade', params: [num('pct', 'Risk', 0.1, 10, 0.1, 1, '%')], text: (p) => `Risk ${p.pct}% of equity or less per trade` },
  require_sl: { name: 'Always use a stop-loss', params: [], text: () => 'Always set a stop-loss' },
  trading_hours: { name: 'Only trade during set hours', params: [time('from', 'From', '09:00'), time('to', 'To', '23:00')], text: (p, tz) => `Trade only between ${p.from} and ${p.to}${tz ? ` ${tz}` : ''}` },
  avoid_hours: { name: 'Never trade during set hours', params: [time('from', 'From', '00:00'), time('to', 'To', '04:00')], text: (p, tz) => `No trading between ${p.from} and ${p.to}${tz ? ` ${tz}` : ''}` },
  no_weekends: { name: 'No weekend trading', params: [], text: () => 'No trading on weekends' },
  no_averaging_down: { name: 'Never add to a losing position', params: [], text: () => 'Never add to a losing position' },
  avoid_setup: { name: 'Avoid a setup', params: [{ key: 'asset', label: 'Coin', kind: 'asset', def: 'BTC' }, { key: 'side', label: 'Direction', kind: 'side', def: 'short' }], text: (p) => `No ${p.asset} ${p.side}s` },
  custom: { name: 'Checklist item (your own words)', params: [], text: () => '' },
};
export const RULE_ORDER = ['max_trades_day', 'stop_after_losses', 'cooldown_after_loss', 'min_rr', 'max_leverage', 'max_risk_pct', 'require_sl', 'trading_hours', 'avoid_hours', 'no_weekends', 'no_averaging_down', 'avoid_setup', 'custom'];

// ------------------------------------------------------------------ time zone helpers
const fmtCache = new Map();
function partsFormat(tz) {
  if (fmtCache.has(tz)) return fmtCache.get(tz);
  let f = null;
  try { f = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' }); } catch { f = null; }
  fmtCache.set(tz, f);
  return f;
}
export const validTz = (tz) => typeof tz === 'string' && tz.length < 64 && !!partsFormat(tz);
/** Calendar parts of `ms` in `tz`: { y, mo, d, hour, minute, weekday (0 = Monday … 6 = Sunday), day: 'YYYY-MM-DD' }. */
export function localParts(ms, tz = DEFAULT_TZ) {
  const f = partsFormat(validTz(tz) ? tz : DEFAULT_TZ) || partsFormat('UTC');
  const parts = f.formatToParts(new Date(ms));
  const get = (t) => (parts.find((p) => p.type === t) || {}).value;
  const y = Number(get('year'));
  const mo = Number(get('month'));
  const d = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  const weekday = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[get('weekday')] ?? 0;
  return { y, mo, d, hour, minute: Number(get('minute')), weekday, day: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
}
/** Epoch ms of the local midnight that starts the day containing `ms` in `tz` (same rule as the worker's daily loss limit). */
export function startOfDayMs(ms, tz = DEFAULT_TZ) {
  const p = localParts(ms, tz);
  const offset = Date.UTC(p.y, p.mo - 1, p.d, p.hour, p.minute) - Math.floor(ms / 60000) * 60000; // local − UTC
  return Date.UTC(p.y, p.mo - 1, p.d) - offset;
}
export const tzLabel = (tz) => (tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta' ? 'IST' : tz === 'UTC' ? 'UTC' : String(tz || '').split('/').pop().replace(/_/g, ' '));
/** The user's trading-day time zone (the worker uses the same one for the daily loss limit). */
export const ruleTz = (settings) => {
  const tz = settings && settings.risk && settings.risk.day_tz;
  return validTz(tz) ? tz : DEFAULT_TZ;
};

// ------------------------------------------------------------------ cleaning
function cleanParam(def, v) {
  if (def.kind === 'number') {
    const n = Number(v);
    if (!Number.isFinite(n)) return def.def;
    const c = Math.min(def.max, Math.max(def.min, n));
    const stepped = Math.round(c / def.step) * def.step;
    return Math.round(stepped * 1000) / 1000;
  }
  if (def.kind === 'time') return TIME_RE.test(String(v || '')) ? String(v) : def.def;
  if (def.kind === 'asset') return MARKETS[String(v || '').toUpperCase()] ? String(v).toUpperCase() : def.def;
  if (def.kind === 'side') return v === 'long' || v === 'short' ? v : def.def;
  return def.def;
}
export function cleanRuleText(v) {
  return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_RULE_TEXT);
}
export const defaultParams = (type) => Object.fromEntries(((RULE_TYPES[type] || {}).params || []).map((p) => [p.key, p.def]));

/** A clean, bounded rules object: unknown types dropped, numbers clamped, at most 30 rules. */
export function normalizeRules(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const items = [];
  const seen = new Set();
  const list = Array.isArray(src.items) ? src.items : [];
  for (let i = 0; i < list.length && items.length < MAX_RULES; i++) {
    const it = list[i];
    if (!it || typeof it !== 'object') continue;
    const def = RULE_TYPES[it.type];
    if (!def) continue;
    let id = typeof it.id === 'string' ? it.id.replace(/[^\w-]/g, '').slice(0, 40) : '';
    if (!id || seen.has(id)) { let k = i; do { id = `r${k}-${it.type}`.slice(0, 40); k += list.length; } while (seen.has(id)); }
    const rule = { id, type: it.type, on: it.on !== false, params: {} };
    for (const p of def.params) rule.params[p.key] = cleanParam(p, it.params && it.params[p.key]);
    if (it.type === 'custom') {
      rule.text = cleanRuleText(it.text);
      if (!rule.text) continue;
    }
    seen.add(id);
    items.push(rule);
  }
  return { items, autopilot: src.autopilot !== false, autopilot_checklist: src.autopilot_checklist !== false, mistakes: src.mistakes !== false };
}

/** A new rule for the editor (or from a suggestion), with a fresh id. */
export function makeRule(type, params = {}, text = '') {
  const def = RULE_TYPES[type];
  if (!def) throw new Error(`Unknown rule type ${type}`);
  const id = `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const rule = { id, type, on: true, params: {} };
  for (const p of def.params) rule.params[p.key] = cleanParam(p, params[p.key]);
  if (type === 'custom') rule.text = cleanRuleText(text);
  return rule;
}
/** Same rule (type + settings, or the same words for checklist items). */
export function sameRule(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  if (a.type === 'custom') return cleanRuleText(a.text).toLowerCase() === cleanRuleText(b.text).toLowerCase();
  const def = RULE_TYPES[a.type];
  return def.params.every((p) => cleanParam(p, (a.params || {})[p.key]) === cleanParam(p, (b.params || {})[p.key]));
}
/** The sentence for a rule (also works for a partial rule such as a suggestion). */
export function describeRule(rule, tz = DEFAULT_TZ) {
  const def = rule && RULE_TYPES[rule.type];
  if (!def) return '';
  if (rule.type === 'custom') return cleanRuleText(rule.text);
  const params = {};
  for (const p of def.params) params[p.key] = cleanParam(p, (rule.params || {})[p.key]);
  return def.text(params, tzLabel(tz));
}
export const isChecklistRule = (r) => !!r && r.type === 'custom';
export const activeRules = (raw) => normalizeRules(raw).items.filter((r) => r.on);

// ------------------------------------------------------------------ history → context
const ms = (iso) => { const v = Date.parse(iso); return Number.isFinite(v) ? v : null; };
const TAKEN = new Set(['approved', 'placed', 'open', 'closed']);
const NEVER_TAKEN = new Set(['blocked', 'rejected', 'pending_approval']);
/** A trade you actually took (or that is waiting to fill) — not a blocked, rejected or expired idea. */
export const isTakenTrade = (p) => !!p && !NEVER_TAKEN.has(p.status) && (TAKEN.has(p.status) || !!p.opened_at || (p.status === 'cancelled' && !!Number(p.realized_pnl)));
/** A finished trade with a result. */
export const isClosedTrade = (p) => !!p && !!p.closed_at && (p.status === 'closed' || (p.status === 'cancelled' && !!Number(p.realized_pnl)));

/**
 * What the rules need to know about your recent trading, as of `nowMs`:
 * trades taken today, today's losing streak, your last loss, open positions and the local clock.
 */
export function buildRuleContext({ plans = [], nowMs = Date.now(), tz = DEFAULT_TZ, mode = null, excludeId = null, prices = {} } = {}) {
  const zone = validTz(tz) ? tz : DEFAULT_TZ;
  const mine = (plans || []).filter((p) => p && p.id !== excludeId && (!mode || (p.mode || 'paper') === mode));
  const dayStart = startOfDayMs(nowMs, zone);
  const tradesToday = mine.filter((p) => isTakenTrade(p) && (ms(p.opened_at) ?? ms(p.created_at) ?? -Infinity) >= dayStart).length;
  const closed = mine.filter(isClosedTrade).map((p) => ({ at: ms(p.closed_at), pnl: Number(p.realized_pnl) || 0 }))
    .filter((x) => x.at != null && x.at <= nowMs).sort((a, b) => b.at - a.at);
  let lossStreakToday = 0;
  for (const x of closed) {
    if (x.at < dayStart) break;
    if (x.pnl < 0) lossStreakToday++;
    else if (x.pnl > 0) break; // break-even neither extends nor breaks a streak
  }
  const lastLoss = closed.find((x) => x.pnl < 0) || null;
  return {
    nowMs, tz: zone, dayStart, tradesToday, lossStreakToday,
    lastLossAt: lastLoss ? lastLoss.at : null, lastLossPnl: lastLoss ? lastLoss.pnl : null,
    open: mine.filter((p) => p.status === 'open'), prices: prices || {}, local: localParts(nowMs, zone),
  };
}

// ------------------------------------------------------------------ evaluation
const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
/** Is minute-of-day `m` inside [from, to)? Windows may run past midnight (22:00–02:00). */
const inWindow = (m, from, to) => { const a = toMin(from); const b = toMin(to); return a === b ? true : a < b ? m >= a && m < b : m >= a || m < b; };
const usd = (v) => `$${Math.abs(Number(v) || 0).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const minutesText = (m) => (m < 1 ? 'under a minute' : m < 120 ? `${Math.floor(m)} min` : `${Math.floor(m / 60)} h ${Math.floor(m % 60)} min`);

function checkOne(rule, { plan, ctx, equity, price, zoneEntry }) {
  const p = rule.params;
  const c = ctx || buildRuleContext({});
  const stop = Number(plan && plan.stop_loss) || 0;
  switch (rule.type) {
    case 'max_trades_day': {
      const k = c.tradesToday;
      return k < p.n ? { pass: true, detail: `${k} of ${p.n} taken today` } : { pass: false, detail: `you've already taken ${k} trade${k === 1 ? '' : 's'} today (limit ${p.n})` };
    }
    case 'stop_after_losses': {
      const k = c.lossStreakToday;
      return k < p.n ? { pass: true, detail: k ? `${k} loss${k === 1 ? '' : 'es'} in a row today` : 'no losing streak today' } : { pass: false, detail: `${k} losses in a row today — you said you'd stop for the day` };
    }
    case 'cooldown_after_loss': {
      if (c.lastLossAt == null) return { pass: true, detail: 'no recent loss' };
      const since = (c.nowMs - c.lastLossAt) / 60000;
      return since >= p.minutes ? { pass: true, detail: `last loss ${minutesText(since)} ago` } : { pass: false, detail: `your last loss was ${minutesText(since)} ago — wait ${Math.max(1, Math.ceil(p.minutes - since))} more min` };
    }
    case 'min_rr': {
      if (!(stop > 0)) return { pass: false, detail: 'needs a stop-loss to measure the risk' };
      const rr = rewardRisk(plan, entryRef(plan, price, zoneEntry))[0];
      if (!(rr > 0)) return { pass: false, detail: 'add a take-profit to measure the reward' };
      return rr + 1e-9 >= p.r ? { pass: true, detail: `first target is ${rr.toFixed(2)}R` } : { pass: false, detail: `first target is only ${rr.toFixed(2)}R` };
    }
    case 'max_leverage': {
      const lev = Number(plan && plan.leverage) || 1;
      return lev <= p.x ? { pass: true, detail: `${lev}x` } : { pass: false, detail: `this trade uses ${lev}x` };
    }
    case 'max_risk_pct': {
      if (!(stop > 0)) return { pass: false, detail: 'no stop-loss, so the risk is unlimited' };
      const risk = Number(plan && plan.risk_usd);
      if (!(equity > 0) || !Number.isFinite(risk)) return { pass: null, detail: 'risk can be measured once your equity is known' };
      const pct = (risk / equity) * 100;
      return pct <= p.pct + 1e-6 ? { pass: true, detail: `risks ${pct.toFixed(2)}% (${usd(risk)})` } : { pass: false, detail: `this trade risks ${pct.toFixed(2)}% (${usd(risk)})` };
    }
    case 'require_sl':
      return stop > 0 ? { pass: true, detail: `stop at ${stop}` } : { pass: false, detail: 'no stop-loss set' };
    case 'trading_hours':
    case 'avoid_hours': {
      const m = c.local.hour * 60 + c.local.minute;
      const inside = inWindow(m, p.from, p.to);
      const now = `it's ${hhmm(c.local.hour, c.local.minute)} ${tzLabel(c.tz)} now`;
      const ok = rule.type === 'trading_hours' ? inside : !inside;
      return { pass: ok, detail: now };
    }
    case 'no_weekends':
      return c.local.weekday < 5 ? { pass: true, detail: `today is ${DAY_NAMES[c.local.weekday]}` } : { pass: false, detail: `today is ${DAY_NAMES[c.local.weekday]}` };
    case 'no_averaging_down': {
      const px = Number((c.prices || {})[plan.asset]) || Number(price) || 0;
      const losing = (c.open || []).find((o) => o.asset === plan.asset && o.side === plan.side && Number(o.entry_fill) > 0 && px > 0
        && (o.side === 'long' ? px < Number(o.entry_fill) : px > Number(o.entry_fill)));
      return losing ? { pass: false, detail: `your open ${plan.asset} ${plan.side} is in a loss — this would add to it` } : { pass: true, detail: 'not adding to a losing position' };
    }
    case 'avoid_setup':
      return plan.asset === p.asset && plan.side === p.side ? { pass: false, detail: `this is a ${p.asset} ${p.side}` } : { pass: true, detail: `not a ${p.asset} ${p.side}` };
    default:
      return { pass: null, detail: '' };
  }
}

/**
 * Check a trade against your rules. Returns one row per active rule:
 * { id, type, label, auto, pass: true | false | null, detail }. Checklist rules have auto: false, pass: null
 * (only you can tick them). `plan` needs asset, side, stop_loss, take_profits, leverage and (for the risk rule) risk_usd.
 */
export function evaluateRules(raw, { plan, ctx, equity = 0, price = null, zoneEntry = 'mid' } = {}) {
  const rules = normalizeRules(raw);
  const tz = (ctx && ctx.tz) || DEFAULT_TZ;
  const out = [];
  for (const r of rules.items) {
    if (!r.on) continue;
    const label = describeRule(r, tz);
    if (r.type === 'custom') { out.push({ id: r.id, type: r.type, label, auto: false, pass: null, detail: '' }); continue; }
    out.push({ id: r.id, type: r.type, label, auto: true, ...checkOne(r, { plan: plan || {}, ctx, equity: Number(equity) || 0, price, zoneEntry }) });
  }
  return out;
}
/** Plain-English reasons for every auto-checked rule the trade breaks. */
export const ruleBlockers = (evals) => (evals || []).filter((e) => e.auto && e.pass === false).map((e) => `Your rule “${e.label}”: ${e.detail}`);

/**
 * Apply your rules to an autopilot decision (the result of engine.onTweet). A new plan that breaks an
 * auto-checked rule is blocked; with checklist rules (and the default setting) an auto-trade waits for your
 * approval so you can tick them. `ctx: null` means the history could not be read: auto-checked rules then
 * fail closed. Anything else is returned unchanged.
 */
export function applyRulesToDecision(result, { rules: raw, ctx, equity = 0, price = null, zoneEntry = 'mid' } = {}) {
  if (!result || !result.plan || !['plan_created', 'pending_approval'].includes(result.decision)) return result;
  const rules = normalizeRules(raw);
  const on = rules.items.filter((r) => r.on);
  if (!on.length) return result;
  const plan = result.plan;
  const keep = (list) => (list || []).filter((e) => !/^(Auto-executing|Awaiting your approval)/.test(String(e.message || '')));
  const noExec = (result.actions || []).filter((a) => !(a.type === 'execute' && a.planId === plan.id));
  if (rules.autopilot && on.some((r) => r.type !== 'custom')) {
    const broken = ctx ? ruleBlockers(evaluateRules(rules, { plan, ctx, equity, price, zoneEntry })) : ['Your trading rules could not be checked (trade history unavailable) — not traded'];
    if (broken.length) {
      const blockers = [...new Set([...(plan.blockers || []), ...broken])];
      return {
        ...result, decision: 'blocked', actions: noExec,
        plan: { ...plan, status: 'blocked', blockers },
        events: [...keep(result.events), { kind: 'risk', message: `Blocked ${plan.side} ${plan.asset}: ${broken.join('; ')}`, data: { blockers: broken } }],
      };
    }
  }
  const checklist = on.filter((r) => r.type === 'custom').length;
  if (result.decision === 'plan_created' && rules.autopilot_checklist && checklist) {
    return {
      ...result, decision: 'pending_approval', actions: noExec,
      plan: { ...plan, status: 'pending_approval' },
      events: [...keep(result.events), { kind: 'analysis', message: `Waiting for your checklist (${checklist} rule${checklist === 1 ? '' : 's'}) before trading ${plan.side} ${plan.asset} — approve it in Signals`, data: { checklist } }],
    };
  }
  return result;
}
