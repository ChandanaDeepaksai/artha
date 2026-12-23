// What the AI assistant knows in Artha Trade: account, positions, performance, markets, the chart you're
// looking at, recent signals, news and alerts — compact and free of secrets.
import { getT, prices, equityNow } from './store.js';
import { tradeStats, timingStats } from './core/stats.js';
import { activeLevels } from './core/alerts.js';
import { normalizeQuant, roster } from './core/quant/settings.js';
import { specTitle } from './core/quant/strategies.js';
import { TESTED } from './core/quant/library-data.js';
import { latestMarketSummary, ensureMarketSummary } from './pages/markets.js';
import { unrealizedPnl } from './core/paper.js';
import { marketMood } from './core/news.js';
import { summarize, confluence } from './core/indicators.js';
import { MARKETS, ASSETS } from './core/markets.js';
import { mergeRisk } from './core/risk.js';
import { suggestTrade } from './core/suggestions.js';
import { analyzeMistakes, coachSummary } from './core/mistakes.js';
import { normalizeRules, describeRule, ruleTz } from './core/rules.js';

const r2 = (n) => (Number.isFinite(Number(n)) ? Math.round(Number(n) * 100) / 100 : null);
const ago = (iso) => {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  return s < 3600 ? `${Math.round(s / 60)}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
};
let chart = null;
let desk = { asset: null };

/** The Terminal reports the candles it is showing so the assistant can talk about "this chart". */
export function setAssistantChart(asset, resolution, candles) { chart = { asset, resolution, candles }; }

/** The Terminal also reports its key levels and order-book read (one market at a time) for "where's support?" or "who's buying?". */
export function setAssistantDesk(asset, patch) {
  const at = Date.now();
  const stamped = Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v ? { ...v, at } : v]));
  desk = desk.asset === asset ? { ...desk, ...stamped } : { asset, ...stamped };
}
/** A Terminal read for the context while it is recent enough to trust (the Terminal may have been closed since). */
function deskRead(v, maxAgeMs) {
  if (!v || Date.now() - v.at > maxAgeMs) return null;
  const { at, ...rest } = v;
  return { asset: desk.asset, ...rest, ageSec: Math.round((Date.now() - at) / 1000) };
}

export function tradeContext() {
  const s = getT();
  const st = s.settings || {};
  const risk = mergeRisk(st.risk);
  const px = prices();
  const open = s.plans.filter((p) => p.status === 'open');
  const stats = tradeStats(s.plans.filter((p) => (p.mode || 'paper') === (st.mode || 'paper')), { startEquity: Number(st.paper_start_equity) || 0 });
  const bySource = Object.fromEntries(Object.entries(stats.bySource).map(([k, g]) => [k, { trades: g.trades, winRate: r2(g.winRate), pnl: r2(g.pnl) }]));
  let selected = null;
  if (chart && chart.candles && chart.candles.length >= 30) {
    const sm = summarize(chart.candles);
    const L = confluence(chart.candles, 'long');
    const S = confluence(chart.candles, 'short');
    selected = {
      asset: chart.asset, resolution: chart.resolution, price: r2(sm.close),
      lean: L.pct - S.pct > 15 ? 'bullish' : S.pct - L.pct > 15 ? 'bearish' : 'mixed',
      longScore: `${L.score}/${L.max}`, shortScore: `${S.score}/${S.max}`,
      rsi: r2(sm.rsi), atrPct: r2(sm.atrPct), adx: r2(sm.adx), supertrend: sm.supertrendDir === 1 ? 'up' : sm.supertrendDir === -1 ? 'down' : null,
      ema200: r2(sm.ema200), vwap: r2(sm.vwap), pattern: sm.pattern ? `${sm.pattern.label} (${sm.pattern.bias})` : null,
    };
  }
  const mood = s.news.items.length ? marketMood(s.news.items, { hours: 12 }) : null;
  return {
    app: 'trade',
    now: new Date().toISOString(),
    mode: s.mode === 'demo' ? 'demo' : st.mode || 'paper',
    equity: r2(equityNow()),
    unrealized: r2(s.wstate && s.wstate.unrealized),
    realizedToday: r2(s.wstate && s.wstate.realized_today),
    dailyLossLimitPct: risk.max_daily_loss_pct,
    riskPct: risk.risk_pct,
    maxLeverage: risk.max_leverage,
    autoExecute: !!st.auto_execute,
    botEnabled: !!st.bot_enabled,
    killSwitch: !!st.kill_switch,
    hedge: { enabled: !!(st.hedge && st.hedge.enabled), budgetPct: st.hedge ? st.hedge.budget_pct : null },
    positions: open.map((p) => {
      const m = MARKETS[p.asset];
      const mark = px[p.asset];
      const upnl = unrealizedPnl(p, mark);
      return {
        id: p.id, asset: p.asset, side: p.side, contracts: Number(p.remaining), size: r2((Number(p.remaining) || 0) * m.contractValue),
        entry: Number(p.entry_fill), mark, stop: Number(p.stop_loss) || null, targets: (p.take_profits || []).map(Number),
        upnl: r2(upnl), rMultiple: p.risk_usd > 0 ? r2(upnl / p.risk_usd) : null, leverage: Number(p.leverage),
        hedge: p.hedge && p.hedge.status === 'open' ? `${p.hedge.type} ${p.hedge.strike}` : null, source: p.author ? `@${p.author}` : p.source,
      };
    }),
    pending: s.plans.filter((p) => ['pending_approval', 'placed', 'approved'].includes(p.status)).slice(0, 6).map((p) => ({ asset: p.asset, side: p.side, status: p.status, entry: p.entry_low, stop: p.stop_loss, source: p.author ? `@${p.author}` : p.source })),
    stats: { trades: stats.trades, winRate: r2(stats.winRate), totalPnl: r2(stats.totalPnl), profitFactor: Number.isFinite(stats.profitFactor) ? r2(stats.profitFactor) : null, maxDrawdown: r2(stats.maxDrawdown), avgR: r2(stats.avgR), bySource },
    markets: Object.fromEntries(ASSETS.map((a) => { const t = s.tickers[a] || {}; return [a, { price: t.mark || null, change24h: t.change != null ? Math.round(t.change * 10000) / 10000 : null, funding: t.funding ?? null }]; })),
    selected,
    keyLevels: deskRead(desk.levels, 30 * 60000),
    orderBook: deskRead(desk.book, 90000),
    news: s.news.items.slice(0, 10).map((n) => ({ title: n.title, source: n.source, ago: n.published ? ago(n.published) : null, assets: n.assets, sentiment: n.sentimentLabel, impact: n.impact, effect: n.effect })),
    mood: mood ? { overall: { label: mood.overall.label, score: r2(mood.overall.score) }, byAsset: Object.fromEntries(Object.entries(mood.byAsset || {}).map(([k, v]) => [k, { label: v.label, score: r2(v.score), count: v.count }])) } : null,
    signals: s.tweets.slice(0, 6).map((t) => ({ author: `@${t.author}`, ago: ago(t.tweet_at || t.created_at), summary: t.analysis && t.analysis.summary, decision: t.decision })),
    alerts: s.alerts.slice(0, 6).map((a) => ({ message: a.message, ago: ago(a.at) })),
    priceAlerts: activeLevels(st.alerts && st.alerts.levels).slice(0, 10).map((l) => ({ asset: l.asset, when: `${l.dir === 'below' ? 'falls to' : 'rises to'} ${l.price}`, distancePct: px[l.asset] > 0 ? r2((l.price / px[l.asset] - 1) * 100) : null, note: l.note || undefined })),
    market: (() => {
      try {
        const m = latestMarketSummary();
        if (!m) ensureMarketSummary().catch(() => {}); // loads in the background for the next question
        return m;
      } catch { return null; }
    })(),
    timing: (() => { try { const t = timingStats(s.plans.filter((p) => (p.mode || 'paper') === (st.mode || 'paper'))); return t.trades ? { notes: t.notes, streaks: t.streaks } : null; } catch { return null; } })(),
    // The bot's own strategies: what they vote for now, how each has done since it joined, and what the tests showed.
    quant: (() => {
      try {
        const q = normalizeQuant(st.quant);
        const row = s.quant || {};
        const track = row.track || {};
        const u = TESTED.book.unseen;
        const title = Object.fromEntries(q.strategies.map((x) => [x.key, specTitle(x.spec)]));
        return {
          on: q.on, approvedForRealMoney: q.live, riskPct: q.risk_pct, paused: row.state && row.state.paused ? row.state.paused.why : null,
          paperTrial: row.state && row.state.trial ? { days: row.state.trial.days, trades: row.state.trial.trades, needDays: row.state.trial.needDays, needTrades: row.state.trial.needTrades } : null,
          votes: row.view ? Object.fromEntries(Object.entries(row.view.coins).map(([a, c]) => [a, { vote: c.vote, by: Object.fromEntries(c.votes.map((v) => [title[v.id] || v.id, v.vote])), now: c.now && c.now.text }])) : null,
          strategies: roster(q, { verdicts: track, now: Date.now() / 1000 }).map((x) => ({ name: specTitle(x.spec), state: x.state, days: track[x.key] ? track[x.key].days : null, result: track[x.key] ? track[x.key].result : null, health: track[x.key] ? track[x.key].why : null })),
          sinceSwitchedOn: track.book ? { days: track.book.days, result: track.book.result, worstFall: track.book.drop } : null,
          tested: { years: '2025-2026, never used to choose the rules', riskPct: 1, yearly: u.yearly, worstFall: u.drop, monthsMadeMoney: u.monthsUp, holdingBitcoin: TESTED.hold.BTC.total },
        };
      } catch { return null; }
    })(),
    // Trade coach: repeated mistakes measured from the closed trades, plus the rules the user set.
    coach: (() => {
      try {
        const mode = st.mode === 'live' ? 'live' : 'paper';
        const tz = ruleTz(st);
        const rules = normalizeRules(st.rules).items.filter((r) => r.on).map((r) => `${describeRule(r, tz)} (${r.type === 'custom' ? 'checklist' : 'auto-checked'})`);
        return coachSummary(analyzeMistakes(s.plans.filter((p) => (p.mode || 'paper') === mode), { tz, riskPct: risk.risk_pct }), rules);
      } catch { return null; }
    })(),
  };
}

export function tradeSuggestions() {
  try { return suggestTrade(tradeContext()); } catch (e) { console.warn('suggestions', e); return []; }
}
