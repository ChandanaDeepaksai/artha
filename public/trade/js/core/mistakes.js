// Trade coach: the mistakes you keep repeating, found in your own closed trades — and a warning before you
// repeat one. Pure and deterministic: every finding names the trades behind it and only fires on enough
// evidence (a pattern needs several trades and must actually have cost money). Used by Performance, the
// order ticket's pre-trade check, approvals and the AI assistant's context.
import { localParts, startOfDayMs, DEFAULT_TZ, tzLabel, buildRuleContext, isClosedTrade } from './rules.js';
import { entryRef, rewardRisk } from './risk.js';

export const COACH_MIN_TRADES = 5;
export const REVENGE_MIN = 30;
export const DAY_TRADE_CAP = 3;
const SESSION_H = 4;
const SEV = { high: 3, medium: 2, low: 1 };

const MINUS = '\u2212';
const n0 = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const msOf = (iso) => { const v = Date.parse(iso); return Number.isFinite(v) ? v : null; };
const round2 = (v) => Math.round(v * 100) / 100;
export const usdText = (v) => {
  const a = Math.abs(Number(v) || 0);
  const dp = a >= 100 || Math.abs(a - Math.round(a)) < 0.005 ? 0 : 2;
  return `${v < 0 ? MINUS : ''}$${a.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
};
const pct = (x) => `${Math.round((Number(x) || 0) * 100)}%`;
const plural = (n, w, pl = `${w}s`) => `${n} ${n === 1 ? w : pl}`;
const ordinal = (n) => `${n}${n % 10 === 1 && n % 100 !== 11 ? 'st' : n % 10 === 2 && n % 100 !== 12 ? 'nd' : n % 10 === 3 && n % 100 !== 13 ? 'rd' : 'th'}`;
const hh = (h) => `${String(h % 24).padStart(2, '0')}:00`;
function median(xs) {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}
function group(list) {
  const pnl = list.reduce((a, t) => a + t.pnl, 0);
  const wins = list.filter((t) => t.pnl > 0).length;
  return { count: list.length, wins, winRate: list.length ? wins / list.length : 0, pnl: round2(pnl), avg: list.length ? pnl / list.length : 0 };
}

/** Closed trades with what the detectors need, oldest entry first. */
function prepare(plans, tz) {
  return (plans || []).filter(isClosedTrade).map((p) => {
    const openAt = msOf(p.opened_at) ?? msOf(p.created_at);
    const closeAt = msOf(p.closed_at);
    const entry = n0(p.entry_fill) || n0(p.entry_low) || n0(p.entry_high) || null;
    const stop = n0(p.stop_loss) > 0 ? n0(p.stop_loss) : null;
    const tp1 = (p.take_profits || []).map(Number).find((x) => x > 0) || null;
    const rr = entry && stop && tp1 && entry !== stop ? Math.abs(tp1 - entry) / Math.abs(entry - stop) : null;
    const risk = n0(p.risk_usd) > 0 ? n0(p.risk_usd) : null;
    const pnl = n0(p.realized_pnl);
    return {
      id: p.id, asset: p.asset, side: p.side, openAt, closeAt, pnl, risk, R: risk ? pnl / risk : null, rr, stop,
      lev: n0(p.leverage) || 1, author: p.author || null, reason: String(p.close_reason || '').toLowerCase(), tpIndex: n0(p.tp_index),
      local: openAt != null ? localParts(openAt, tz) : null,
    };
  }).filter((t) => t.closeAt != null).sort((a, b) => (a.openAt ?? a.closeAt) - (b.openAt ?? b.closeAt) || a.closeAt - b.closeAt);
}

function finding(id, kind, list, { title, detail, rule = null, tip = '', severity = null, baseWinRate = null, impact = null, extra = {} }) {
  const g = group(list);
  const loss = Math.max(0, -g.pnl);
  return {
    id, kind, title, detail, count: g.count, pnl: g.pnl, winRate: g.winRate, baseWinRate,
    impact: round2(impact != null ? impact : loss), severity: severity || (loss > 0 ? 'medium' : 'low'), rule, tip,
    examples: list.slice(-3).reverse().map((t) => ({ id: t.id, asset: t.asset, side: t.side, at: new Date(t.openAt ?? t.closeAt).toISOString(), pnl: t.pnl })),
    ...extra,
  };
}

/**
 * Find the mistakes you repeat. `plans`: your plans (any status; only closed trades are used).
 * Options: tz (your trading-day time zone), riskPct (your usual risk %, for the suggested rule).
 * Returns { ready, trades, needed, findings: [...worst first], stats }.
 * A finding: { id, kind, title, detail, count, pnl, winRate, baseWinRate, impact, severity, rule, tip, examples }.
 */
export function analyzeMistakes(plans, { tz = DEFAULT_TZ, riskPct = 1 } = {}) {
  const T = prepare(plans, tz);
  if (T.length < COACH_MIN_TRADES) return { ready: false, trades: T.length, needed: COACH_MIN_TRADES - T.length, findings: [], stats: null };
  const all = group(T);
  const rest = (list) => { const s = new Set(list); return group(T.filter((t) => !s.has(t))); };
  const tzl = tzLabel(tz);
  const out = [];

  // 1. No stop-loss at all.
  const noStop = T.filter((t) => !t.stop);
  if (noStop.length) {
    const g = group(noStop);
    out.push(finding('no_stop', 'no_stop', noStop, {
      title: 'Trading without a stop-loss',
      detail: `${plural(g.count, 'trade')} had no stop-loss${g.pnl < 0 ? `, losing ${usdText(-g.pnl)} in total` : ''}. One bad move without a stop can wipe out weeks of gains.`,
      rule: { type: 'require_sl' }, severity: g.pnl < 0 ? 'high' : 'medium', baseWinRate: all.winRate,
    }));
  }

  // 2. Losses bigger than the planned risk (stop moved away, removed, or gapped through).
  const big = T.filter((t) => t.risk && t.pnl < -1.25 * t.risk);
  if (big.length) {
    const worstR = Math.min(...big.map((t) => t.R));
    if (big.length >= 2 || worstR <= -2) {
      const over = big.reduce((a, t) => a + (-t.pnl - t.risk), 0);
      out.push(finding('big_losses', 'big_losses', big, {
        title: 'Losses bigger than planned',
        detail: `${plural(big.length, 'loss', 'losses')} went past the planned risk — worst ${worstR.toFixed(1)}R, ${usdText(over)} more than planned. That happens when a stop is moved further away, removed, or skipped in a fast market.`,
        rule: { type: 'custom', text: 'Never move my stop-loss further away' }, severity: 'high', baseWinRate: all.winRate, impact: over,
      }));
    }
  }

  // 3. Revenge trading: a new trade within 30 minutes of a loss.
  const losses = T.filter((t) => t.pnl < 0);
  const revenge = T.filter((t) => t.openAt != null && losses.some((l) => l !== t && l.closeAt <= t.openAt && t.openAt - l.closeAt <= REVENGE_MIN * 60000));
  if (revenge.length >= 3) {
    const g = group(revenge);
    const o = rest(revenge);
    if (g.pnl < 0 && (g.winRate <= o.winRate - 0.05 || g.avg < o.avg)) {
      out.push(finding('revenge', 'revenge', revenge, {
        title: 'Jumping back in right after a loss',
        detail: `${plural(g.count, 'trade')} opened within ${REVENGE_MIN} min of a losing trade: ${pct(g.winRate)} won, net ${usdText(g.pnl)}. Your other trades win ${pct(o.winRate)}.`,
        rule: { type: 'cooldown_after_loss', params: { minutes: REVENGE_MIN } }, severity: 'high', baseWinRate: o.winRate,
      }));
    }
  }

  // 4. Overtrading: the trades after your 3rd of the day.
  const byDay = new Map();
  for (const t of T) if (t.local) { if (!byDay.has(t.local.day)) byDay.set(t.local.day, []); byDay.get(t.local.day).push(t); }
  const extraTrades = [];
  let busyDays = 0;
  for (const list of byDay.values()) if (list.length > DAY_TRADE_CAP) { busyDays++; extraTrades.push(...list.slice(DAY_TRADE_CAP)); }
  if (extraTrades.length >= 2) {
    const g = group(extraTrades);
    const o = rest(extraTrades);
    if (g.pnl < 0 && g.winRate <= o.winRate) {
      out.push(finding('overtrading', 'overtrading', extraTrades, {
        title: 'Too many trades in a day',
        detail: `On ${plural(busyDays, 'day')} you took more than ${DAY_TRADE_CAP} trades. The trades after your ${ordinal(DAY_TRADE_CAP)} of the day: ${pct(g.winRate)} won, net ${usdText(g.pnl)}.`,
        rule: { type: 'max_trades_day', params: { n: DAY_TRADE_CAP } }, baseWinRate: o.winRate,
      }));
    }
  }

  // 5. Tilt: trading on after two losses in a row the same day.
  const tilt = [];
  for (const t of T) {
    if (t.openAt == null) continue;
    const dayStart = startOfDayMs(t.openAt, tz);
    const before = T.filter((x) => x !== t && x.closeAt <= t.openAt && x.closeAt >= dayStart).sort((a, b) => b.closeAt - a.closeAt);
    let k = 0;
    for (const x of before) { if (x.pnl < 0) k++; else if (x.pnl > 0) break; }
    if (k >= 2) tilt.push(t);
  }
  if (tilt.length >= 3) {
    const g = group(tilt);
    const o = rest(tilt);
    if (g.pnl < 0 && g.winRate <= o.winRate - 0.05) {
      out.push(finding('tilt', 'tilt', tilt, {
        title: 'Trading on after a losing streak',
        detail: `After two losses in a row you kept going: ${plural(g.count, 'trade')}, ${pct(g.winRate)} won, net ${usdText(g.pnl)}. Your other trades win ${pct(o.winRate)}.`,
        rule: { type: 'stop_after_losses', params: { n: 2 } }, severity: 'high', baseWinRate: o.winRate,
      }));
    }
  }

  // 6. Targets closer than the stop (planned reward:risk under 1 at the first target).
  const lowRR = T.filter((t) => t.rr != null && t.rr < 1);
  if (lowRR.length >= 3) {
    const g = group(lowRR);
    if (g.pnl < 0) {
      out.push(finding('low_rr', 'low_rr', lowRR, {
        title: 'Targets closer than your stops',
        detail: `${plural(g.count, 'trade')} aimed for less reward than risk (under 1R at the first target): ${pct(g.winRate)} won, net ${usdText(g.pnl)}. At 0.8R you must win 56% of trades just to break even.`,
        rule: { type: 'min_rr', params: { r: 1.5 } }, baseWinRate: all.winRate,
      }));
    }
  }

  // 7. Leverage well above your usual.
  const medLev = median(T.map((t) => t.lev)) || 1;
  const levCut = Math.max(10, Math.ceil(medLev * 2));
  const hiLev = T.filter((t) => t.lev >= levCut);
  if (hiLev.length >= 3) {
    const g = group(hiLev);
    const o = rest(hiLev);
    if (g.pnl < 0 && (g.winRate <= o.winRate - 0.1 || g.avg < o.avg)) {
      out.push(finding('high_leverage', 'high_leverage', hiLev, {
        title: 'High-leverage trades',
        detail: `${plural(g.count, 'trade')} at ${levCut}x or more (you usually use ${Math.round(medLev)}x): ${pct(g.winRate)} won, net ${usdText(g.pnl)}. High leverage puts liquidation close to your entry.`,
        rule: { type: 'max_leverage', params: { x: Math.max(1, Math.round(medLev)) } }, baseWinRate: o.winRate, extra: { threshold: levCut },
      }));
    }
  }

  // 8. Risking far more than usual on one trade.
  const medRisk = median(T.map((t) => t.risk));
  if (medRisk) {
    const cut = 1.5 * medRisk;
    const oversized = T.filter((t) => t.risk && t.risk > cut);
    if (oversized.length >= 2) {
      const g = group(oversized);
      const o = rest(oversized);
      if (g.pnl < 0 && g.avg < o.avg) {
        out.push(finding('oversized', 'oversized', oversized, {
          title: 'Sizing up beyond your usual risk',
          detail: `${plural(g.count, 'trade')} risked more than 1.5× your usual ${usdText(medRisk)}: ${pct(g.winRate)} won, net ${usdText(g.pnl)}. Bigger size after a streak is usually emotion, not edge.`,
          rule: { type: 'max_risk_pct', params: { pct: Math.min(10, Math.max(0.1, Number(riskPct) || 1)) } }, baseWinRate: o.winRate, extra: { threshold: round2(cut) },
        }));
      }
    }
  }

  // 9. Your worst hours (4-hour sessions, your time zone).
  const sessions = new Map();
  for (const t of T) if (t.local) { const s = Math.floor(t.local.hour / SESSION_H); if (!sessions.has(s)) sessions.set(s, []); sessions.get(s).push(t); }
  let worstSession = null;
  for (const [s, list] of sessions) {
    if (list.length < 4) continue;
    const g = group(list);
    const o = rest(list);
    if (g.winRate <= 0.35 && g.pnl < 0 && g.winRate <= o.winRate - 0.15 && (!worstSession || g.pnl < worstSession.g.pnl)) worstSession = { s, list, g, o };
  }
  if (worstSession) {
    const from = hh(worstSession.s * SESSION_H);
    const to = hh((worstSession.s + 1) * SESSION_H);
    out.push(finding('bad_hours', 'bad_hours', worstSession.list, {
      title: `Your worst hours: ${from}–${to} ${tzl}`,
      detail: `${plural(worstSession.g.count, 'trade')} opened between ${from} and ${to} ${tzl}: only ${pct(worstSession.g.winRate)} won, net ${usdText(worstSession.g.pnl)}. The rest of the day you win ${pct(worstSession.o.winRate)}.`,
      rule: { type: 'avoid_hours', params: { from, to } }, baseWinRate: worstSession.o.winRate, extra: { session: worstSession.s },
    }));
  }

  // 10. A coin + direction that keeps losing.
  const setups = new Map();
  for (const t of T) { const k = `${t.asset}|${t.side}`; if (!setups.has(k)) setups.set(k, []); setups.get(k).push(t); }
  const weak = [...setups.entries()].map(([k, list]) => ({ k, list, g: group(list) }))
    .filter((x) => x.list.length >= 4 && x.g.winRate <= 0.3 && x.g.pnl < 0).sort((a, b) => a.g.pnl - b.g.pnl).slice(0, 2);
  for (const w of weak) {
    const [asset, side] = w.k.split('|');
    out.push(finding(`weak_setup-${asset}-${side}`, 'weak_setup', w.list, {
      title: `${asset} ${side}s keep losing`,
      detail: `${asset} ${side}s: ${plural(w.g.wins, 'win')} in ${w.g.count}, net ${usdText(w.g.pnl)}. Skip them, or wait for extra confirmation.`,
      rule: { type: 'avoid_setup', params: { asset, side } }, baseWinRate: all.winRate, extra: { asset, side },
    }));
  }

  // 11. Weekend trades (thin markets).
  const weekend = T.filter((t) => t.local && t.local.weekday >= 5);
  if (weekend.length >= 3) {
    const g = group(weekend);
    const o = rest(weekend);
    if (g.pnl < 0 && g.winRate <= o.winRate - 0.1) {
      out.push(finding('weekend', 'weekend', weekend, {
        title: 'Weekend trades',
        detail: `${plural(g.count, 'weekend trade')}: ${pct(g.winRate)} won, net ${usdText(g.pnl)}. On weekdays you win ${pct(o.winRate)} — thinner weekend markets move erratically.`,
        rule: { type: 'no_weekends' }, baseWinRate: o.winRate,
      }));
    }
  }

  // 12. Closing winners by hand long before the first target.
  const cut = T.filter((t) => /manual/.test(t.reason) && t.pnl > 0 && t.tpIndex === 0 && t.rr != null && t.R != null && t.R < t.rr * 0.6);
  if (cut.length >= 3) {
    const left = cut.reduce((a, t) => a + Math.max(0, t.rr * t.risk - t.pnl), 0);
    const avgR = cut.reduce((a, t) => a + t.R, 0) / cut.length;
    const plannedR = cut.reduce((a, t) => a + t.rr, 0) / cut.length;
    out.push(finding('cut_winners', 'cut_winners', cut, {
      title: 'Closing winners too early',
      detail: `You closed ${plural(cut.length, 'winning trade')} by hand before the first target: ${avgR.toFixed(2)}R on average against ${plannedR.toFixed(1)}R planned — about ${usdText(left)} left on the table.`,
      rule: { type: 'custom', text: 'Let winners reach the first target unless the setup breaks' }, severity: 'low', baseWinRate: all.winRate, impact: left * 0.5,
    }));
  }

  // 13. An autopilot source whose signals lose money.
  const bySource = new Map();
  for (const t of T) if (t.author) { const k = String(t.author).toLowerCase(); if (!bySource.has(k)) bySource.set(k, []); bySource.get(k).push(t); }
  for (const [, list] of bySource) {
    const g = group(list);
    if (list.length < 5 || g.winRate > 0.35 || g.pnl >= 0) continue;
    const author = list[0].author;
    out.push(finding(`source-${author}`, 'losing_source', list, {
      title: `@${author}'s signals are losing`,
      detail: `${plural(g.count, 'trade')} from @${author}: ${pct(g.winRate)} won, net ${usdText(g.pnl)}.`,
      tip: `Switch @${author} to “Ask me first” or pause it in Autopilot.`, baseWinRate: all.winRate, extra: { author },
    }));
  }

  out.sort((a, b) => b.impact - a.impact || SEV[b.severity] - SEV[a.severity] || a.id.localeCompare(b.id));
  return { ready: true, trades: T.length, needed: 0, findings: out, stats: { winRate: all.winRate, pnl: all.pnl, medianRisk: medRisk, medianLeverage: medLev } };
}

/**
 * Before a trade: which of your past mistakes is this trade repeating right now?
 * `draft` is the trade (asset, side, stop_loss, take_profits, leverage, risk_usd, author…). Returns warnings
 * { id, kind, title, message, severity, rule }, most serious first. A missing stop always warns.
 */
export function checkMistakes(draft, { plans = [], nowMs = Date.now(), tz = DEFAULT_TZ, riskPct = 1, analysis = null, price = null, zoneEntry = 'mid', mode = null } = {}) {
  if (!draft) return [];
  const a = analysis || analyzeMistakes(plans, { tz, riskPct });
  const of = (kind) => a.findings.filter((f) => f.kind === kind);
  const one = (kind) => of(kind)[0] || null;
  const ctx = buildRuleContext({ plans, nowMs, tz, mode, excludeId: draft.id || null });
  const out = [];
  const add = (f, title, message, severity) => out.push({ id: f ? f.id : title, kind: f ? f.kind : 'general', title, message, severity: severity || (f && f.severity) || 'medium', rule: f ? f.rule : null });

  if (!(Number(draft.stop_loss) > 0)) {
    const f = one('no_stop');
    add(f, 'No stop-loss', f ? `${f.detail}` : 'Without a stop-loss one bad move can wipe out weeks of gains.', 'high');
  }
  const rev = one('revenge');
  if (rev && ctx.lastLossAt != null && nowMs - ctx.lastLossAt <= REVENGE_MIN * 60000) {
    const m = Math.max(1, Math.round((nowMs - ctx.lastLossAt) / 60000));
    add(rev, 'Right after a loss', `You lost a trade ${m} min ago. Trades you opened this soon after a loss: ${pct(rev.winRate)} won, net ${usdText(rev.pnl)}.`);
  }
  const ot = one('overtrading');
  if (ot && ctx.tradesToday >= DAY_TRADE_CAP) add(ot, 'One trade too many', `This would be trade #${ctx.tradesToday + 1} today. Your trades after the ${ordinal(DAY_TRADE_CAP)} of the day: ${pct(ot.winRate)} won, net ${usdText(ot.pnl)}.`);
  const tl = one('tilt');
  if (tl && ctx.lossStreakToday >= 2) add(tl, 'Trading on after a losing streak', `${ctx.lossStreakToday} losses in a row today. After streaks like this you won ${pct(tl.winRate)} of the time (net ${usdText(tl.pnl)}).`);
  const lr = one('low_rr');
  const rr = rewardRisk(draft, entryRef(draft, price, zoneEntry))[0];
  if (lr && rr > 0 && rr < 1) add(lr, 'Target closer than your stop', `This trade aims for ${rr.toFixed(2)}R. Your trades under 1R: ${pct(lr.winRate)} won, net ${usdText(lr.pnl)}.`);
  const hl = one('high_leverage');
  if (hl && Number(draft.leverage) >= hl.threshold) add(hl, 'High leverage again', `${Number(draft.leverage)}x — your trades at ${hl.threshold}x or more won ${pct(hl.winRate)}, net ${usdText(hl.pnl)}.`);
  const os = one('oversized');
  if (os && Number(draft.risk_usd) > os.threshold) add(os, 'Bigger risk than usual', `This trade risks ${usdText(Number(draft.risk_usd))} — over 1.5× your usual. Oversized trades so far: net ${usdText(os.pnl)}.`);
  const local = localParts(nowMs, tz);
  const bh = one('bad_hours');
  if (bh && Math.floor(local.hour / SESSION_H) === bh.session) add(bh, 'Your worst trading hours', bh.detail);
  for (const ws of of('weak_setup')) if (ws.asset === draft.asset && ws.side === draft.side) add(ws, `${draft.asset} ${draft.side} — a setup that keeps losing`, ws.detail);
  const we = one('weekend');
  if (we && local.weekday >= 5) add(we, 'Weekend trade', we.detail);
  if (draft.author) {
    const src = of('losing_source').find((f) => String(f.author).toLowerCase() === String(draft.author).toLowerCase());
    if (src) add(src, src.title, `${src.detail} ${src.tip}`);
  }
  return out.sort((x, y) => SEV[y.severity] - SEV[x.severity]);
}

/** Compact, secret-free summary for the AI assistant. */
export function coachSummary(analysis, rulesList = []) {
  if (!analysis) return null;
  return {
    ready: analysis.ready, closedTrades: analysis.trades, needMoreTrades: analysis.needed || 0,
    mistakes: (analysis.findings || []).slice(0, 6).map((f) => ({ title: f.title, detail: f.detail, trades: f.count, pnl: f.pnl, winRate: Math.round(f.winRate * 100) / 100, severity: f.severity })),
    rules: rulesList,
  };
}
