// Artha Trade — Quant lab: your settings (trade_settings.quant), cleaned and bounded the same way everywhere.
//
// { on, live, risk_pct, coins, max_drop_pct, auto_pause, auto_add, strategies: [{ key, spec, on, from, since }] }
//   on          let the bot trade the strategies (on paper, or live once approved)
//   live        you approved the strategies for real orders. The server also wants a finished paper trial.
//   risk_pct    % of equity lost if a full position hits its stop. Never above your own risk per trade.
//   max_drop_pct  the strategies stop opening trades when their combined result falls this far from its peak
//   auto_pause  the bot may take the vote away from a strategy that stops working
//   auto_add    ideas that pass the monthly research run start a paper trial by themselves
// The browser writes this; the server treats it as untrusted input and only ever uses normalizeQuant()'s output.
import { ASSETS } from '../markets.js';
import { familySpec, validSpec, specKey, specTitle, FAMILIES } from './strategies.js';

/** The six families that made it through the research (docs/QUANT_LAB.md), fixed before the last two years were opened. */
export const CORE = Object.freeze(['trend', 'breakout', 'average', 'burst', 'squeeze', 'leader']);
export const MAX_STRATEGIES = 20;
export const RISK_CHOICES = Object.freeze([0.5, 1, 2]);
/** Days a new idea is only watched before it gets a vote. */
export const TRIAL_DAYS = 60;
/** What the strategies must have behind them on paper before the server sends real orders for them. */
export const LIVE_NEEDS = Object.freeze({ days: 30, trades: 10 });

const num = (v, lo, hi, d) => { const n = Number(v); return v != null && v !== '' && typeof v !== 'boolean' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const FROM = ['core', 'search', 'you'];

export const coreStrategies = () => CORE.map((f) => { const spec = familySpec(f); return { key: specKey(spec), spec, on: true, from: 'core', since: null }; });

export function normalizeQuant(q) {
  const x = q && typeof q === 'object' && !Array.isArray(q) ? q : {};
  const list = [];
  const seen = new Set();
  for (const s of Array.isArray(x.strategies) ? x.strategies : coreStrategies()) {
    if (!s || !validSpec(s.spec) || list.length >= MAX_STRATEGIES) continue;
    const spec = { f: s.spec.f, band: s.spec.band, side: s.spec.side, mkt: s.spec.mkt };
    const key = specKey(spec);
    if (seen.has(key)) continue;
    seen.add(key);
    // `test` is only shown next to a strategy you built yourself; no decision uses it.
    const t = s.test && typeof s.test === 'object' ? { yearly: num(s.test.yearly, -1, 100, 0), drop: num(s.test.drop, 0, 1, 0), days: num(s.test.days, 0, 1e4, 0) } : null;
    list.push({ key, spec, on: s.on !== false, from: FROM.includes(s.from) ? s.from : 'you', since: num(s.since, 0, 1e11, null), ...(s.vote === true ? { vote: true } : {}), ...(t ? { test: t } : {}) });
  }
  const coins = (Array.isArray(x.coins) ? x.coins : ASSETS).filter((a, i, l) => ASSETS.includes(a) && l.indexOf(a) === i);
  return {
    on: x.on === true,
    live: x.live === true,
    risk_pct: num(x.risk_pct, 0.1, 5, 1),
    coins: coins.length ? coins : [...ASSETS],
    max_drop_pct: num(x.max_drop_pct, 3, 60, 15),
    auto_pause: x.auto_pause !== false,
    auto_add: x.auto_add !== false,
    strategies: list,
  };
}

/** The risk actually used: your Quant lab choice, never above the account's own risk per trade. */
export const quantRisk = (quant, risk) => Math.min(quant.risk_pct, Number(risk && risk.risk_pct) || quant.risk_pct);

/**
 * Which strategies vote now. verdicts: { key: { state } } from the bot's own checks.
 * New ideas are on trial (watched, no vote) for TRIAL_DAYS unless you gave them a vote yourself.
 * → [{ key, spec, from, since, on, state: 'voting' | 'trial' | 'paused' | 'off', weight }]
 */
export function roster(quant, { verdicts = {}, now = 0 } = {}) {
  return quant.strategies.map((s) => {
    const v = verdicts[s.key] || {};
    const trialEnds = s.from === 'core' || s.vote ? 0 : (s.since || now) + TRIAL_DAYS * 86400;
    const state = !s.on ? 'off' : quant.auto_pause && v.state === 'stop' ? 'paused' : now < trialEnds ? 'trial' : 'voting';
    return { ...s, state, trialEnds: trialEnds || null, weight: state === 'voting' ? 1 : 0 };
  });
}
/** The voting strategies in the shape book.js expects. */
export const bookOf = (list) => list.filter((s) => s.weight > 0).map((s) => ({ id: s.key, spec: s.spec, weight: s.weight }));

/** Ideas that passed the research run and aren't in your list yet. */
export const newIdeas = (quant, report) => ((report && report.passed) || []).filter((f) => FAMILIES.some((x) => x.id === f) && !quant.strategies.some((s) => s.spec.f === f)).map((f) => { const spec = familySpec(f); return { key: specKey(spec), spec, title: specTitle(spec) }; });

/** Years of prices a research run needs before a plain "not proven" may cost a strategy its vote. */
export const LONG_RUN_DAYS = 4 * 365;
/**
 * Families that lose their vote after a research run, with the reason. A run on a long history decides on all four
 * questions. A short one (Delta's own prices) can't prove much, so it only counts against an idea that loses money.
 */
export function lostVotes(quant, report) {
  const out = {};
  if (!report || !Array.isArray(report.families)) return out;
  const long = report.days >= LONG_RUN_DAYS;
  for (const s of quant.strategies) {
    const f = report.families.find((x) => x.f === s.spec.f);
    if (!f || f.pass) continue;
    const no = f.checks.filter((c) => !c.ok && (long || c.id === 'costs'));
    if (no.length) out[s.spec.f] = `It no longer passes the research run: ${no.map((c) => c.text.charAt(0).toLowerCase() + c.text.slice(1)).join('; ')}`;
  }
  return out;
}

export const QUANT_MIGRATION = 'supabase/migrations/20261223_trade_quant.sql';
