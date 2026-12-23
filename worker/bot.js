// The trading bot: watches X, analyses tweets, executes / manages trades (paper or live),
// processes dashboard commands and keeps Supabase + Artha in sync. All I/O is injected so the
// whole loop is testable with fakes.
import { analyzeTweet, buildLlmRequest, mergeWithLlm } from '../public/trade/js/core/tweet-analyzer.js';
import { onTweet, buildPlan, ACTIVE_STATUSES, describeAction, findSource, isAutoTradingEnabled, isAutoUpdateEnabled } from '../public/trade/js/core/engine.js';
import { paperStep, applyAction as paperApply, unrealizedPnl } from '../public/trade/js/core/paper.js';
import { mergeRisk, checkPlan, entryRef, sizePosition, takerCostRate } from '../public/trade/js/core/risk.js';
import { confluence as techConfluence } from '../public/trade/js/core/indicators.js';
import { MARKETS } from '../public/trade/js/core/markets.js';
import { planHedge, makeHedge, hedgeMark, closeHedge, hedgeNeedsClose, wantsHedge, hedgePnl, chainRows } from '../public/trade/js/core/hedge.js';
import { priceMove, bigCandle, moveMessage, candleMessage, createCooldown, trimSamples, mergeAlerts, TF_SECONDS, levelHits, levelMessage, markTriggered } from '../public/trade/js/core/alerts.js';
import { analyzeAll } from '../public/trade/js/core/news.js';
import { createLive, clientOrderId as clientOrderIdFor, PROTECT_RETRY_MS, MAX_CLOCK_SKEW_MS } from './live.js';
import { enforceHardLimits, HARD_LIMIT_DEFAULTS } from './limits.js';
import { startOfDayIso, DEFAULT_DAY_TZ } from './lib/day.js';
import { normalizeRules, buildRuleContext, evaluateRules, ruleBlockers, applyRulesToDecision, ruleTz } from '../public/trade/js/core/rules.js';
import { normalizeQuant } from '../public/trade/js/core/quant/settings.js';
import { mayOpen, isStrategy } from '../public/trade/js/core/quant/trader.js';
import { createQuant } from './quant.js';

export const WORKER_VERSION = '1.4.0';

const PLAN_COLUMNS = ['id', 'source', 'author', 'tweet_id', 'asset', 'product_symbol', 'side', 'entry_type', 'entry_low', 'entry_high', 'stop_loss', 'take_profits', 'leverage', 'size_contracts', 'remaining', 'risk_usd', 'confidence', 'confluence', 'status', 'mode', 'blockers', 'orders', 'entry_fill', 'exit_price', 'tp_index', 'realized_pnl', 'fees', 'fills', 'pending_update', 'hedge', 'close_reason', 'notes', 'opened_at', 'closed_at', 'created_at', 'updated_at'];
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const QUOTE_MAX_AGE_MS = 15000;
// Live entries also need a current order book (Delta serves it uncached; tickers are CDN-cached).
export const BOOK_MAX_AGE_MS = 5000;
const SNAPSHOT_ALERT_AFTER_MS = 60000;
const SNAPSHOT_ALERT_REPEAT_MS = 30 * 60000;
// Protection (live): every open position must have a stop-loss resting on Delta.
const UNPROTECTED_ALERT_REPEAT_MS = 10 * 60000;
// Software stop: if the mark price is through a plan's stop by this much for this long and the
// position is still open (the exchange stop did not fire or is missing), ARTHA closes it itself.
export const SOFT_STOP_BUFFER = 0.0015;
export const SOFT_STOP_DELAY_MS = 5000;
// Entry liquidity guards (live): defaults when the risk settings carry none.
export const ENTRY_GUARDS = Object.freeze({ maxSpreadBps: 20, maxSlippageBps: 30 });
// Server clock vs Delta's: checked every 10 minutes (every minute while it is off or unknown).
export const CLOCK_CHECK_MS = 10 * 60000;
const CLOCK_RETRY_MS = 60000;
const CLOCK_ALERT_REPEAT_MS = 60 * 60000;

export function createBot({ db, delta, x, llm, notify, userId, liveTrading = false, pollSeconds = 10, log = console, now = () => new Date(), appUrl = '', fetchImpl = (...a) => fetch(...a), limits = HARD_LIMIT_DEFAULTS, stage = null, publicIp = null, research = null, signals = null }) {
  const live = createLive(delta, { log, now });
  let settings = null;
  let plans = [];
  const prices = {};
  const priceAt = {};
  const quotes = {}; // asset -> { bid, ask, at, status, reduceOnly }
  let protection = []; // latest protection report from live.sync
  const unprotectedSince = {};
  let unprotectedAlertAt = 0;
  const softStopSince = {};
  let clock = null; // latest { skewMs, uncertaintyMs, at } from delta.clockSkew()
  let clockCheckedAt = -Infinity;
  let clockOk = false;
  let clockAlertAt = 0;
  const statuses = {};
  let sinceId = null;
  const startTime = now().toISOString();
  let liveState = null;
  let snapshotLostAt = null;
  let snapshotAlertAt = 0;
  let lastClampSignature = '';
  let realizedToday = 0;
  const lastBar = {};
  const timers = { poll: 0, sync: 0, prices: 0, plans: 0, equity: 0, hedges: 0, alerts: 0, news: 0 };
  const samples = {};
  const seenCandles = new Set();
  const seenNews = new Set();
  let newsPrimed = false;
  let alertCool = null;
  let alertCoolMin = null;
  const chains = {}; // asset -> { at, rows } option-chain cache
  let xBackoffUntil = 0;

  const iso = () => now().toISOString();
  const setStatus = (k, ok, message) => { statuses[k] = { ok, message: message || (ok ? 'OK' : 'Error'), at: iso() }; };
  // Product ids/ticks differ between Delta prod and testnet; the built-in defaults are prod values.
  // Live trading only runs on markets whose metadata was loaded for this worker's environment.
  let productsCheckedAt = -Infinity;
  const marketsNeeded = () => [...new Set([...((settings && settings.risk && settings.risk.allowed_assets) || []), ...plans.filter((p) => p.mode === 'live' && ACTIVE_STATUSES.includes(p.status)).map((p) => p.asset)])].filter((a) => MARKETS[a]);
  const unverifiedMarkets = () => marketsNeeded().filter((a) => MARKETS[a].verifiedEnv !== delta.env);
  async function ensureProducts() {
    if (!unverifiedMarkets().length) return true;
    const t = now().getTime();
    if (t - productsCheckedAt < 30000) return false;
    productsCheckedAt = t;
    try { await delta.refreshProducts(); } catch (e) { log.warn(`product refresh failed: ${e.message}`); }
    return !unverifiedMarkets().length;
  }
  const pick = (p) => Object.fromEntries(PLAN_COLUMNS.filter((k) => k in p).map((k) => [k, p[k]]));

  async function event(kind, message, data = null, planId = null) {
    log.info(`[${kind}] ${message}`);
    try {
      await db.insert('trade_events', { user_id: userId, plan_id: planId, kind, message: String(message).slice(0, 1000), data });
    } catch (e) {
      log.warn(`event insert failed: ${e.message}`);
    }
  }

  async function loadSettings() {
    const rows = await db.select('trade_settings', { user_id: `eq.${userId}` });
    settings = rows[0] || (await db.insert('trade_settings', { user_id: userId }));
    // Server-side guard: whatever the browser stored, live risk never exceeds the platform caps.
    const { risk, clamped } = enforceHardLimits(mergeRisk(settings.risk), limits, settings.mode);
    settings.risk = risk;
    const signature = `${settings.mode}|${clamped.join('|')}`;
    if (clamped.length && signature !== lastClampSignature) {
      await event('risk', `Safety limits applied to your ${settings.mode} risk settings: ${clamped.join('; ')}`);
    }
    lastClampSignature = signature;
    return settings;
  }
  async function loadPlans() {
    plans = await db.select('trade_plans', { user_id: `eq.${userId}`, status: `in.(${ACTIVE_STATUSES.join(',')})`, order: 'created_at.desc' });
    return plans;
  }
  async function savePlan(plan) {
    const saved = await db.insert('trade_plans', { ...pick(plan), user_id: userId, updated_at: iso() }, { upsert: true, onConflict: 'id' });
    const row = saved || plan;
    const i = plans.findIndex((p) => p.id === row.id);
    if (ACTIVE_STATUSES.includes(row.status)) {
      if (i >= 0) plans[i] = row;
      else plans.unshift(row);
    } else if (i >= 0) plans.splice(i, 1);
    return row;
  }

  /**
   * A Delta timestamp (s, ms, µs or ns since the epoch, told apart by magnitude) on this server's clock,
   * corrected by the measured skew. Missing or invalid values return `fallback`; the result is never
   * later than `fallback` (data cannot be newer than its arrival).
   */
  function deltaTimeToLocal(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return fallback;
    const ms = n > 1e17 ? n / 1e6 : n > 1e14 ? n / 1e3 : n > 1e11 ? n : n * 1e3;
    return Math.min(fallback, ms + (clock ? clock.skewMs : 0));
  }

  async function refreshPrices() {
    try {
      const t = await delta.tickers();
      const received = now().getTime();
      let updated = 0;
      for (const [asset, row] of Object.entries(t)) {
        // Delta's CDN caches /v2/tickers for up to 10 s, so a quote's age is taken from the ticker's own
        // snapshot timestamp (µs, Delta's clock, corrected by the measured skew), never from arrival time.
        const at = deltaTimeToLocal(row && row.timestamp, received);
        const value = Number(row && row.mark_price) || Number(row && row.close);
        if (Number.isFinite(value) && value > 0) { prices[asset] = value; priceAt[asset] = at; updated++; }
        const q = (row && row.quotes) || {};
        const bid = Number(q.best_bid);
        const ask = Number(q.best_ask);
        quotes[asset] = {
          bid: bid > 0 ? bid : null, ask: ask > 0 ? ask : null, at,
          status: row && row.product_trading_status ? String(row.product_trading_status) : null,
          reduceOnly: !!(row && row.oi_reduce_only_mode === true),
        };
      }
      if (!updated) throw new Error('Delta returned no valid market prices');
      setStatus('market', true, 'Delta market data');
    } catch (e) {
      setStatus('market', false, e.message);
    }
  }

  async function chainFor(asset, maxAgeMs = 30000) {
    const c = chains[asset];
    if (c && now().getTime() - c.at < maxAgeMs) return c.rows;
    const rows = (await delta.optionChain(asset)) || [];
    chains[asset] = { at: now().getTime(), rows };
    return rows;
  }
  const hedgeOpenPnl = (p) => (p.hedge && p.hedge.status === 'open'
    ? hedgePnl(p.hedge, hedgeMark(p.hedge, { chain: (chains[p.asset] || {}).rows, spot: prices[p.asset], nowMs: now().getTime() })) : 0);
  const unrealizedPaper = () => plans.filter((p) => p.mode === 'paper' && p.status === 'open').reduce((a, p) => a + unrealizedPnl(p, prices[p.asset]) + hedgeOpenPnl(p), 0);
  // Never substitute paper equity for a missing live account snapshot.
  const equityNow = () => settings.mode === 'live'
    ? (liveState && Number.isFinite(liveState.equity) && liveState.equity > 0 ? liveState.equity : 0)
    : (Number(settings.paper_equity) || 0) + unrealizedPaper();

  /** Start of the user's trading day (local midnight; India by default). */
  const dayStart = () => startOfDayIso(now(), (settings && settings.risk && settings.risk.day_tz) || DEFAULT_DAY_TZ);
  /** P&L a plan realized since `start`, from its dated exit fills; null when it has no priced exits. */
  const realizedSince = (p, start) => {
    const exits = (Array.isArray(p.fills) ? p.fills : []).filter((f) => f && f.type !== 'entry' && f.pnl != null);
    if (!exits.length) return null;
    return exits.filter((f) => String(f.at || '') >= start).reduce((a, f) => a + (Number(f.pnl) || 0), 0);
  };

  async function dailyPnl() {
    const start = dayStart();
    const closed = await db.select('trade_plans', { user_id: `eq.${userId}`, mode: `eq.${settings.mode}`, closed_at: `gte.${start}`, select: 'id,realized_pnl,fills' });
    // Count only exits dated today. A plan closed today may have booked partial exits on earlier
    // days; summing its cumulative realized_pnl would re-count them (legacy rows fall back to it).
    const closedIds = new Set(closed.map((p) => p.id));
    const closedToday = closed.reduce((sum, p) => {
      const v = realizedSince(p, start);
      return sum + (v == null ? (Number(p.realized_pnl) || 0) : v);
    }, 0);
    const partial = plans.filter((p) => p.mode === settings.mode && !closedIds.has(p.id))
      .reduce((sum, p) => sum + (realizedSince(p, start) || 0), 0);
    realizedToday = closedToday + partial;
    const unreal = settings.mode === 'live' ? (liveState ? liveState.unrealized : 0) : unrealizedPaper();
    return realizedToday + unreal;
  }

  async function confluenceFor(asset, side) {
    try {
      const candles = await delta.candles(MARKETS[asset].symbol, '15m', 220);
      return techConfluence(candles, side);
    } catch {
      return null;
    }
  }

  // ---------------------------------------------------------------- your trading rules (settings.rules)
  /** Recent plans (any status) for the rules: trades today, losing streak, last loss. Null if unreadable. */
  async function recentPlans() {
    try {
      const since = new Date(now().getTime() - 8 * 86400000).toISOString();
      const rows = await db.select('trade_plans', { user_id: `eq.${userId}`, created_at: `gte.${since}`, order: 'created_at.desc', limit: '400' });
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const p of plans) byId.set(p.id, p); // in-memory state is the freshest
      return [...byId.values()];
    } catch (e) {
      log.warn(`trading rules: history unavailable (${e.message})`);
      return null;
    }
  }
  const rulesWithChecks = () => {
    const rules = normalizeRules(settings && settings.rules);
    return { rules, checks: rules.items.some((r) => r.on && r.type !== 'custom') };
  };
  const ruleCtxFor = (recent, plan) => buildRuleContext({ plans: recent, nowMs: now().getTime(), tz: ruleTz(settings), mode: plan.mode || settings.mode, excludeId: plan.id, prices });
  /**
   * Auto-checked rules the plan breaks (empty when none apply). Manual orders and approvals are always
   * checked; autopilot trades unless you turned "Autopilot follows my rules" off. Fails closed.
   */
  async function rulesCheck(plan, { automatic = false } = {}) {
    const { rules, checks } = rulesWithChecks();
    if (!checks || (automatic && !rules.autopilot)) return [];
    const recent = await recentPlans();
    if (!recent) return ['Your trading rules could not be checked (trade history unavailable) — try again in a moment'];
    return ruleBlockers(evaluateRules(rules, { plan, ctx: ruleCtxFor(recent, plan), equity: equityNow(), price: prices[plan.asset], zoneEntry: settings.risk.zone_entry }));
  }
  /** Autopilot decision → blocked by a broken rule, or held for your checklist (engine.onTweet stays untouched). */
  async function withRules(result) {
    if (!result || !result.plan || !['plan_created', 'pending_approval'].includes(result.decision)) return result;
    const { rules, checks } = rulesWithChecks();
    if (!rules.items.some((r) => r.on)) return result;
    const recent = checks && rules.autopilot ? await recentPlans() : [];
    const ctx = recent ? ruleCtxFor(recent, result.plan) : null;
    return applyRulesToDecision(result, { rules, ctx, equity: equityNow(), price: prices[result.plan.asset], zoneEntry: settings.risk.zone_entry });
  }

  function ctxFor(author, extra = {}) {
    const mine = plans.filter((p) => !author || String(p.author || '').toLowerCase() === String(author).toLowerCase());
    return {
      author,
      assets: settings.risk.allowed_assets,
      prices: { ...prices },
      openPlans: mine.map((p) => ({ id: p.id, symbol: p.asset, side: p.side, entry_low: p.entry_low, entry_high: p.entry_high, stop_loss: p.stop_loss, take_profits: p.take_profits, status: p.status, tweet_id: p.tweet_id, author: p.author, created_at: p.created_at })),
      ...extra,
    };
  }

  async function analyze(text, ctx) {
    let a = analyzeTweet(text, ctx);
    if (llm && llm.configured && a.kind !== 'irrelevant') {
      try {
        const out = await llm.json(buildLlmRequest(text, ctx));
        a = mergeWithLlm(a, out, ctx);
        setStatus('llm', true, `Using ${llm.model}`);
      } catch (e) {
        setStatus('llm', false, e.message);
        a = { ...a, reasons: [...(a.reasons || []), `AI analyser unavailable (${e.message}) — rules-based result used`] };
      }
    }
    return a;
  }

  async function handleTweet(t) {
    const dup = await db.select('trade_tweets', { user_id: `eq.${userId}`, tweet_id: `eq.${t.id}`, select: 'id' });
    if (dup.length) return null;
    const analysis = await analyze(t.text, ctxFor(t.author, { inReplyToId: t.in_reply_to_id, quotedText: t.quoted_text }));
    const ageMin = (now().getTime() - Date.parse(t.created_at || iso())) / 60000;
    const tweet = { tweet_id: t.id, author: t.author, in_reply_to_id: t.in_reply_to_id };
    let result;
    if (ageMin > settings.risk.max_tweet_age_min) {
      result = { decision: 'stale', actions: [], events: [{ kind: 'info', message: `@${t.author}: post is ${Math.round(ageMin)} min old — analysed, not traded` }] };
    } else {
      const conf = analysis.kind === 'trade_plan' && MARKETS[analysis.symbol] && analysis.side ? await confluenceFor(analysis.symbol, analysis.side) : null;
      result = onTweet({ tweet, analysis, settings, plans, price: prices[analysis.symbol], equity: equityNow(), dailyPnl: await dailyPnl(), confluence: conf, now: iso() });
      result = await withRules(result);
    }
    await db.insert('trade_tweets', {
      user_id: userId, tweet_id: t.id, author: t.author, text: t.text, url: t.url, tweet_at: t.created_at,
      in_reply_to_id: t.in_reply_to_id, conversation_id: t.conversation_id, analysis, decision: result.decision, plan_id: result.plan ? result.plan.id : null,
    });
    await event('tweet', `@${t.author}: ${String(t.text).slice(0, 200)}`, { tweet_id: t.id, decision: result.decision, summary: analysis.summary });
    if (result.plan && ['plan_created', 'pending_approval', 'blocked'].includes(result.decision)) await savePlan(result.plan);
    if (result.decision === 'update_pending' && result.plan) await savePlan({ ...result.plan, pending_update: result.pendingUpdate });
    for (const e of result.events) await event(e.kind, e.message, e.data || null, result.plan ? result.plan.id : null);
    for (const a of result.actions) await runAction({ ...a, automatic: true });
    await notifyDecision(t, analysis, result);
    return result;
  }

  async function notifyDecision(t, analysis, result) {
    if (!notify || !notify.configured || !settings.telegram_chat_id) return;
    const head = { plan_created: '⚡ Executing', pending_approval: '🕒 Needs your approval', blocked: '⛔ Blocked by risk rules', update_applied: '✏️ Update applied', update_pending: '✏️ Update needs approval' }[result.decision];
    if (!head) return;
    const why = result.plan && result.plan.blockers && result.plan.blockers.length ? `\nWhy: ${result.plan.blockers.join('; ')}` : '';
    try {
      await notify.send(settings.telegram_chat_id, `${head} · ${String(settings.mode).toUpperCase()}\n@${t.author}: ${String(t.text).slice(0, 280)}\n→ ${analysis.summary}${why}`);
      setStatus('telegram', true);
    } catch (e) {
      setStatus('telegram', false, e.message);
    }
  }

  async function bumpPaperEquity(diff) {
    if (!diff) return;
    settings.paper_equity = round2((Number(settings.paper_equity) || 0) + diff);
    await db.update('trade_settings', { user_id: `eq.${userId}` }, { paper_equity: settings.paper_equity });
  }

  async function executionRiskCheck(plan, automatic = false) {
    const market = MARKETS[plan.asset];
    const quoteAge = now().getTime() - (Number(priceAt[plan.asset]) || 0);
    const quoteMaxAgeMs = QUOTE_MAX_AGE_MS;
    const staleQuote = !(prices[plan.asset] > 0) || quoteAge < 0 || quoteAge > quoteMaxAgeMs;
    const ref = entryRef(plan, prices[plan.asset], settings.risk.zone_entry);
    const sizing = sizePosition({
      equity: equityNow(),
      riskPct: settings.risk.risk_pct,
      entry: ref,
      stop: plan.stop_loss,
      contractValue: market ? market.contractValue : 1,
      leverage: plan.leverage,
      maxLeverage: Math.min(settings.risk.max_leverage, market ? market.maxLeverage : settings.risk.max_leverage),
      maxNotional: settings.risk.max_notional_usd,
      feeRate: takerCostRate(settings.risk),
      slippageBps: settings.risk.slippage_bps,
    });
    const check = checkPlan(plan, {
      settings,
      price: prices[plan.asset],
      openPlans: plans,
      dailyPnl: await dailyPnl(),
      equity: equityNow(),
      confluence: plan.confluence,
      auto: automatic,
      // The analyser's confidence is about reading posts; a strategy's vote is judged by the strategy itself.
      analysis: automatic && !isStrategy(plan) ? { confidence: Number(plan.confidence) || 0 } : undefined,
      sizing,
    });
    const extra = [];
    if (staleQuote) extra.push(`Market quote is missing or stale (${Number.isFinite(quoteAge) ? Math.max(0, Math.round(quoteAge / 1000)) : 'unknown'}s old; maximum 15s)`);
    const quantity = Math.floor(Number(plan.size_contracts) || 0);
    const notional = Math.abs(quantity) * (market ? market.contractValue : 1) * (Number(ref) || 0);
    if (Number(plan.leverage) > Number(settings.risk.max_leverage)) extra.push(`Leverage exceeds your current ${settings.risk.max_leverage}x limit`);
    if (quantity < 1 || sizing.contracts < 1 || quantity > sizing.contracts) extra.push('Trade size exceeds your current risk-based position limit');
    if (settings.risk.max_notional_usd > 0 && notional > settings.risk.max_notional_usd) extra.push('Trade notional exceeds your current maximum');
    // One product, one owner: Delta nets every position per market, so ARTHA never opens a trade on
    // a market where the account already holds contracts or resting orders that ARTHA does not manage.
    if (plan.mode === 'live' && market && liveState) {
      const onMarket = (row) => row && (row.symbol === market.symbol || (row.product_id != null && Number(row.product_id) === Number(market.productId)));
      const managed = plans.some((p) => p.id !== plan.id && p.mode === 'live' && p.asset === plan.asset && ['placed', 'open'].includes(p.status));
      if (!managed) {
        const pos = (liveState.positions || []).find((row) => onMarket(row) && Number(row.size));
        if (pos) extra.push(`Delta already has a ${market.symbol} position (${pos.size} contracts) that ARTHA does not manage — close it on Delta first; ARTHA never mixes its trades with manual positions`);
        const resting = (liveState.orders || []).filter(onMarket);
        if (resting.length) extra.push(`Delta has ${resting.length} open ${market.symbol} order(s) that ARTHA does not manage — cancel them on Delta first`);
      }
    }
    if (plan.mode === 'live') extra.push(...(await liveEntryGuards(plan, market, quantity)));
    extra.push(...(await rulesCheck(plan, { automatic })));
    check.blockers = [...new Set([...check.blockers, ...extra])];
    check.ok = check.blockers.length === 0;
    return check;
  }

  /**
   * Live entries only go out into an orderly market: the product is trading normally (not reduce-only),
   * the spread is tight, and — for market orders — the visible order book can absorb the size without
   * excessive slippage. Every open live position must also still have its exchange stop.
   */
  async function liveEntryGuards(plan, market, quantity) {
    const out = [];
    if (!market) return out;
    const risk = settings.risk || {};
    const maxSpreadBps = Number(risk.max_spread_bps) > 0 ? Number(risk.max_spread_bps) : ENTRY_GUARDS.maxSpreadBps;
    const maxSlippageBps = Number(risk.max_slippage_bps) > 0 ? Number(risk.max_slippage_bps) : ENTRY_GUARDS.maxSlippageBps;
    const q = quotes[plan.asset];
    const t = now().getTime();
    const fresh = q && t - q.at <= QUOTE_MAX_AGE_MS;
    if (!fresh || !(q.bid > 0) || !(q.ask > 0) || q.ask < q.bid) out.push(`No fresh best bid/ask for ${market.symbol}; live entries need a two-sided market`);
    else {
      if (q.status && q.status !== 'operational') out.push(`${market.symbol} is not trading normally on Delta (status: ${q.status})`);
      if (q.reduceOnly) out.push(`${market.symbol} is in reduce-only mode on Delta; new positions are not allowed`);
      // Spread, depth and slippage come from the live order book (uncached), not the CDN-cached ticker.
      let book = null;
      try {
        if (typeof delta.publicGet !== 'function') throw new Error('this Delta client cannot read order books');
        book = await delta.publicGet(`/v2/l2orderbook/${market.symbol}`, { depth: 50 });
      } catch (e) {
        out.push(`${market.symbol} order book is unavailable (${e.message}); live entries need a current order book`);
      }
      if (book) {
        const side = (rows) => (Array.isArray(rows) ? rows : [])
          .map((l) => ({ price: Number(l && l.price), size: Number(l && l.size) }))
          .filter((l) => l.price > 0 && l.size > 0);
        const bids = side(book.buy).sort((a, b) => b.price - a.price);
        const asks = side(book.sell).sort((a, b) => a.price - b.price);
        const bookAt = deltaTimeToLocal(book.last_updated_at, t);
        if (!bids.length || !asks.length || asks[0].price <= bids[0].price) out.push(`${market.symbol} order book is one-sided or crossed; live entries need a two-sided market`);
        else if (t - bookAt > BOOK_MAX_AGE_MS) out.push(`${market.symbol} order book is ${Math.round((t - bookAt) / 1000)}s old (maximum ${BOOK_MAX_AGE_MS / 1000}s)`);
        else {
          const mid = (bids[0].price + asks[0].price) / 2;
          const spreadBps = ((asks[0].price - bids[0].price) / mid) * 10000;
          if (spreadBps > maxSpreadBps) out.push(`${market.symbol} spread is ${spreadBps.toFixed(1)} bps (maximum ${maxSpreadBps} bps)`);
          if (plan.entry_type === 'market' || plan.entry_low == null) {
            let left = Math.max(0, Math.floor(quantity));
            let cost = 0;
            for (const l of plan.side === 'long' ? asks : bids) {
              if (left <= 0) break;
              const take = Math.min(left, l.size);
              cost += take * l.price;
              left -= take;
            }
            if (left > 0) out.push(`Not enough visible liquidity on ${market.symbol} for ${quantity} contracts`);
            else {
              const vwap = cost / Math.max(1, Math.floor(quantity));
              const slipBps = (Math.abs(vwap - mid) / mid) * 10000;
              if (slipBps > maxSlippageBps) out.push(`Estimated slippage for ${quantity} ${market.symbol} contracts is ${slipBps.toFixed(1)} bps (maximum ${maxSlippageBps} bps)`);
            }
          }
        }
      }
    }
    const bare = protection.filter((r) => !r.protected);
    if (bare.length) out.push(`${bare.map((r) => r.symbol).join(', ')} position(s) have no stop-loss on Delta; new live entries wait until every open position is protected`);
    if (clockExcess(clock) > MAX_CLOCK_SKEW_MS) out.push(`This server's clock is ${(clock.skewMs / 1000).toFixed(1)}s off Delta's; live entries wait until NTP fixes it (Delta rejects signed requests older than 5s)`);
    return out;
  }

  /**
   * Stop/target changes must make sense against a fresh price before anything is sent: a stop on the
   * wrong side of the market (or a target already passed) would execute immediately. Automatic
   * updates from a signal may only tighten a stop; widening it adds risk the position was not sized for.
   */
  function protectionProblem(plan, action) {
    const px = prices[plan.asset];
    const age = now().getTime() - (Number(priceAt[plan.asset]) || 0);
    const fresh = px > 0 && age >= 0 && age <= QUOTE_MAX_AGE_MS;
    const dir = plan.side === 'long' ? 1 : -1;
    const staleMsg = 'the market quote is missing or stale, so the change cannot be checked against the current price';
    if (action.type === 'move_sl') {
      const stop = Number(action.price);
      if (action.price == null || action.price === '' || !Number.isFinite(stop) || !(stop > 0)) return `stop price ${action.price} is not a valid positive number`;
      if (plan.status === 'open') {
        if (!fresh) return staleMsg;
        if ((stop - px) * dir >= 0) return `a ${plan.side} stop at ${stop} is ${dir > 0 ? 'at or above' : 'at or below'} the current price ${px} and would trigger immediately — use Close instead`;
      } else if (plan.status === 'placed') {
        const ref = entryRef(plan, px, settings.risk.zone_entry);
        if (ref > 0 && (stop - ref) * dir >= 0) return `a ${plan.side} stop at ${stop} is on the wrong side of the entry ${ref}`;
      }
      const old = Number(plan.stop_loss);
      if (action.automatic && old > 0 && (old - stop) * dir > 0) return `automatic updates may only tighten the stop (current ${old}); widening it adds risk the position was not sized for`;
    }
    if (action.type === 'set_tps') {
      const tps = (action.prices || []).map(Number);
      if (!tps.length || tps.some((t) => !Number.isFinite(t) || !(t > 0))) return 'take-profit prices must be positive numbers';
      if (plan.status === 'open') {
        if (!fresh) return staleMsg;
        const wrong = tps.filter((t) => (t - px) * dir <= 0);
        if (wrong.length) return `target(s) ${wrong.join(', ')} are on the wrong side of the current price ${px} and would fill immediately`;
      }
    }
    return null;
  }

  async function runAction(action) {
    let plan = plans.find((p) => p.id === action.planId);
    if (!plan) plan = (await db.select('trade_plans', { id: `eq.${action.planId}`, user_id: `eq.${userId}` }))[0];
    if (!plan) return null;
    const price = prices[plan.asset];
    // Signal-originated actions must still be authorised at execution time; settings may have changed since analysis.
    if (action.automatic && isStrategy(plan)) {
      // Strategy trades (worker/quant.js) have their own permission. Closing or trimming only lowers risk, so it always may.
      if (!['close', 'cancel'].includes(action.type)) {
        const gate = mayOpen(settings, normalizeQuant(settings.quant), { liveReady: quant.liveReady() });
        if (!gate.ok) {
          await event('risk', `Strategy trade not opened (${plan.side} ${plan.asset}): ${gate.why}`, null, plan.id);
          if (plan.status === 'approved') await savePlan({ ...plan, status: 'cancelled', close_reason: 'strategy_not_allowed', closed_at: iso() });
          return null;
        }
      }
    } else if (action.automatic) {
      const source = findSource(settings, plan.author);
      if (action.type === 'execute') {
        if (!isAutoTradingEnabled(settings, source)) {
          await event('risk', `Automatic execution permission is off — ${describeAction(action, plan)} remains unexecuted`, null, plan.id);
          return null;
        }
      } else if (!isAutoUpdateEnabled(settings, source)) {
        await event('risk', `Automatic update permission is off — ${describeAction(action, plan)} was not applied`, null, plan.id);
        return null;
      }
    }
    if (action.type === 'move_sl' || action.type === 'set_tps') {
      const problem = protectionProblem(plan, action);
      if (problem) {
        await event('risk', `${describeAction(action, plan)} was not applied: ${problem}`, null, plan.id);
        return null;
      }
    }
    if (plan.mode === 'live' && liveTrading && delta.authed && (!liveState || !(Number(liveState.equity) > 0))) {
      await event('risk', `Live account snapshot is unavailable — ${describeAction(action, plan)} was not sent`, null, plan.id);
      throw new Error('Live account reconciliation is unavailable; no live order or position change was sent');
    }
    if (plan.mode === 'live' && (action.type === 'close' || (action.type === 'cancel' && plan.status === 'open')) && liveTrading && delta.authed) {
      const existingIntent = plan.orders && plan.orders.close_intent;
      if (existingIntent) {
        await event('risk', `Close request for ${plan.asset} is already unresolved (client order ${existingIntent.client_order_id}); no second close order was sent. ARTHA is reconciling it with Delta and will release it automatically if Delta never received it.`, null, plan.id);
        return null;
      }
      // Persist the intent (with a fresh, unique client order id) before anything reaches Delta.
      const seq = (Number(plan.orders && plan.orders.close_seq) || 0) + 1;
      const clientOrderId = clientOrderIdFor(plan.id, `c${seq}`);
      const reason = String(action.reason || 'manual_close').toLowerCase().replace(/[^a-z]+/g, '_');
      plan = await savePlan({
        ...plan,
        orders: { ...(plan.orders || {}), close_seq: seq, close_intent: { client_order_id: clientOrderId, percent: Number(action.percent) || 100, requested_at: iso(), reason } },
      });
      action = { ...action, clientOrderId };
    }
    if (action.type === 'execute') {
      const check = await executionRiskCheck(plan, !!action.automatic);
      if (!check.ok) {
        const blocked = await savePlan({ ...plan, status: 'blocked', blockers: check.blockers, notes: check.blockers.join('; ') });
        await event('risk', `Trade blocked at execution: ${check.blockers.join('; ')}`, { blockers: check.blockers }, plan.id);
        return blocked;
      }
    }
    let res;
    try {
      if (plan.mode === 'live') {
        if (!liveTrading || !delta.authed) {
          await event('risk', `Live trading is switched off on the worker (needs LIVE_TRADING=true and Delta keys) — "${describeAction(action, plan)}" was not sent`, null, plan.id);
          return action.type === 'execute' ? savePlan({ ...plan, status: 'error', notes: 'Live trading disabled on the worker' }) : null;
        }
        res = await live.apply(plan, action, price, settings.risk);
      } else {
        if (!(price > 0) && action.type !== 'cancel') throw new Error(`No live price for ${plan.asset}`);
        res = paperApply(plan, action, price, settings.risk, iso());
      }
    } catch (e) {
      await event('error', `${describeAction(action, plan)} failed: ${e.message}`, { code: e.code || null }, plan.id);
      if (action.type === 'execute') await savePlan({ ...plan, status: 'error', notes: String(e.message).slice(0, 300) });
      return null;
    }
    const before = Number(plan.realized_pnl) || 0;
    const saved = await savePlan({ ...res.plan, pending_update: null });
    for (const e of res.events) await event(e.kind, e.message, e.data || null, plan.id);
    if (plan.mode === 'paper') await bumpPaperEquity((Number(saved.realized_pnl) || 0) - before);
    return afterSave(plan, saved);
  }

  // ---------------------------------------------------------------- options hedges
  // Versioned per hedge cycle: a second hedge on the same plan never reuses (or reconciles against) an old id.
  const hedgeOrderId = (planId, action, seq = 1) => `ah${action}${String(planId).replace(/-/g, '').slice(0, 18)}${Number(seq) > 1 ? `v${Math.floor(Number(seq))}` : ''}`.slice(0, 32);
  const confirmedHedgeFill = (order, expectedSize) => {
    const size = Number(order && order.size);
    const unfilled = Number(order && order.unfilled_size);
    const price = Number(order && order.average_fill_price);
    return !!(order && order.id != null && order.size != null && order.unfilled_size != null && order.unfilled_size !== ''
      && order.average_fill_price != null && order.average_fill_price !== '' && order.state === 'closed'
      && Number.isFinite(size) && size === Number(expectedSize)
      && Number.isFinite(unfilled) && unfilled === 0
      && Number.isFinite(price) && price > 0);
  };
  async function findHedgeOrder(clientOrderId, sinceIso) {
    if (!clientOrderId) return null;
    // Finished orders may only be visible in Delta's order history; findClientOrder searches both.
    const r = await live.findClientOrder(clientOrderId, { sinceMs: Date.parse(sinceIso || '') });
    return r.order || null;
  }
  function hedgeFromPending(pending, order) {
    const sug = pending.suggestion;
    const hedge = makeHedge(sug, {
      asset: pending.asset, mode: 'live', now: iso(),
      fillPremium: Number(order.average_fill_price), iv: pending.iv,
      orderId: String(order.id),
    });
    return pending.seq ? { ...hedge, seq: pending.seq } : hedge;
  }
  async function attachHedge(plan, { force = false } = {}) {
    // A timed-out submission is reconciled by client_order_id; it is never blindly resubmitted.
    if (plan.hedge && plan.hedge.status === 'submission_unknown') {
      const pending = plan.hedge;
      try {
        const order = await findHedgeOrder(pending.client_order_id, pending.requested_at);
        if (!confirmedHedgeFill(order, pending.suggestion.contracts)) {
          await event('risk', `Hedge buy ${pending.symbol} remains unconfirmed on Delta; no retry was sent.`, { order }, plan.id);
          return plan;
        }
        const hedge = hedgeFromPending(pending, order);
        const saved = await savePlan({ ...plan, hedge });
        await event('order', `Hedge buy reconciled: ${hedge.contracts}× ${hedge.symbol} at ${hedge.entry_premium}`, { hedge }, plan.id);
        return saved;
      } catch (e) {
        await event('risk', `Hedge buy ${pending.symbol} could not yet be reconciled: ${e.message}; no retry was sent.`, null, plan.id);
        return plan;
      }
    }
    let chain;
    try { chain = await chainFor(plan.asset, 0); } catch (e) {
      await event('error', `Hedge for ${plan.side} ${plan.asset} skipped — option chain unavailable: ${e.message}`, null, plan.id);
      if (force) throw e;
      return plan;
    }
    const res = planHedge(plan, chain, { hedgeSettings: settings.hedge, equity: equityNow(), nowMs: now().getTime(), force });
    if (res.skip) {
      await event('risk', `Hedge skipped for ${plan.side} ${plan.asset}: ${res.skip}`, null, plan.id);
      if (force) throw new Error(res.skip);
      return plan;
    }
    const sug = res.suggestion;
    const row = chainRows(chain).find((r) => r.symbol === sug.symbol);
    if (plan.mode === 'live') {
      if (stage === 'canary') {
        // Options hedges add a second instrument (partial fills, expiry settlement) — not during the canary.
        const msg = 'Live options hedges are off during the real-money canary stage; the position is protected by its exchange stop';
        await event('risk', msg, null, plan.id);
        if (force) throw new Error(msg);
        return plan;
      }
      if (!liveTrading || !delta.authed) {
        const msg = 'Live hedge not sent — live trading is switched off on the worker';
        await event('risk', msg, null, plan.id);
        if (force) throw new Error(msg);
        return plan;
      }
      const seq = (Number(plan.orders && plan.orders.hedge_seq) || 0) + 1;
      const clientOrderId = hedgeOrderId(plan.id, 'b', seq);
      const pending = {
        status: 'submission_unknown', mode: 'live', symbol: sug.symbol, type: sug.type,
        strike: sug.strike, expiry: sug.expiry, contracts: sug.contracts,
        client_order_id: clientOrderId, seq, suggestion: sug, asset: plan.asset, iv: row && row.iv,
        requested_at: iso(),
      };
      // Persist the intent before the network call so a timeout/restart cannot cause a duplicate buy.
      let saved = await savePlan({ ...plan, orders: { ...(plan.orders || {}), hedge_seq: seq }, hedge: pending });
      try {
        const order = await delta.post('/v2/orders', {
          product_symbol: sug.symbol, size: sug.contracts, side: 'buy',
          order_type: 'market_order', client_order_id: clientOrderId,
        });
        if (!confirmedHedgeFill(order, sug.contracts)) {
          await event('risk', `Delta did not confirm a complete hedge buy for ${sug.symbol}; order remains under reconciliation and will not be retried.`, { order }, plan.id);
          return saved;
        }
        const hedge = hedgeFromPending(pending, order);
        saved = await savePlan({ ...saved, hedge });
        await event('order', `Hedge bought: ${hedge.contracts}× ${hedge.symbol} at ${hedge.entry_premium} (cost ${hedge.cost.toFixed(2)}) — ${sug.note}`, { hedge }, plan.id);
        return saved;
      } catch (e) {
        await event('risk', `Hedge buy submission for ${sug.symbol} is unconfirmed: ${e.message}. Reconciliation is required; no retry will be sent.`, { client_order_id: clientOrderId }, plan.id);
        return saved;
      }
    }
    const hedge = makeHedge(sug, { asset: plan.asset, mode: plan.mode, now: iso(), fillPremium: sug.premium, iv: row && row.iv });
    const saved = await savePlan({ ...plan, hedge });
    await event('order', `Hedge bought: ${hedge.contracts}× ${hedge.symbol} at ${hedge.entry_premium} (cost ${hedge.cost.toFixed(2)}) — ${sug.note}`, { hedge }, plan.id);
    return saved;
  }

  /** Sell (or settle at expiry) a plan's hedge and book P&L only after a confirmed exchange fill. */
  async function settleHedge(plan, reason = 'position_closed') {
    let h = plan.hedge;
    if (!h || !['open', 'closing_unknown'].includes(h.status)) return plan;
    const expired = Date.parse(h.expiry) <= now().getTime();
    let exit = hedgeMark(h, { chain: (chains[plan.asset] || {}).rows, spot: prices[plan.asset], nowMs: now().getTime() });
    if (h.mode === 'live' && (!expired || h.status === 'closing_unknown')) {
      if (!liveTrading || !delta.authed) {
        await event('risk', `Hedge ${h.symbol} could not be sold — live trading is off on the worker. Close it on Delta.`, null, plan.id);
        return plan;
      }
      if (h.status === 'closing_unknown') {
        try {
          const order = await findHedgeOrder(h.close_client_order_id, h.close_requested_at);
          if (!confirmedHedgeFill(order, h.contracts)) {
            await event('risk', `Hedge sale ${h.symbol} remains unconfirmed on Delta; no retry was sent.`, { order }, plan.id);
            return plan;
          }
          exit = Number(order.average_fill_price);
        } catch (e) {
          await event('risk', `Hedge sale ${h.symbol} could not yet be reconciled: ${e.message}; no retry was sent.`, null, plan.id);
          return plan;
        }
      } else {
        const clientOrderId = hedgeOrderId(plan.id, 's', h.seq);
        h = { ...h, status: 'closing_unknown', close_client_order_id: clientOrderId, close_requested_at: iso() };
        plan = await savePlan({ ...plan, hedge: h });
        try {
          const order = await delta.post('/v2/orders', {
            product_symbol: h.symbol, size: h.contracts, side: 'sell',
            order_type: 'market_order', reduce_only: true, client_order_id: clientOrderId,
          });
          if (!confirmedHedgeFill(order, h.contracts)) {
            await event('risk', `Delta did not confirm a complete hedge sale for ${h.symbol}; hedge remains open pending reconciliation and will not be resold automatically.`, { order }, plan.id);
            return plan;
          }
          exit = Number(order.average_fill_price);
        } catch (e) {
          await event('risk', `Hedge sale submission for ${h.symbol} is unconfirmed: ${e.message}. Reconciliation is required; no retry will be sent.`, { client_order_id: clientOrderId }, plan.id);
          return plan;
        }
      }
    }
    const { hedge, pnl } = closeHedge(h, exit, { now: iso(), reason: expired ? 'expired' : reason });
    const saved = await savePlan({ ...plan, hedge, realized_pnl: round2((Number(plan.realized_pnl) || 0) + pnl), fills: [...(plan.fills || []), { type: 'hedge', price: hedge.exit_premium, contracts: h.contracts, pnl, at: iso() }] });
    await event('close', `Hedge ${h.symbol} ${expired ? 'settled at expiry' : 'sold'} at ${hedge.exit_premium} (${pnl >= 0 ? '+' : ''}${pnl.toFixed(2)} USD)`, { hedge }, plan.id);
    if (plan.mode === 'paper') await bumpPaperEquity(pnl);
    return saved;
  }

  /** Lifecycle hook after any plan change: open a hedge on fill, close it when the position ends. */
  async function afterSave(prev, saved) {
    if (!saved) return saved;
    let p = saved;
    try {
      // Strategies were tested without option hedges, so none are bought for their trades.
      if (!isStrategy(p) && wantsHedge(prev, p, settings.hedge)) p = await attachHedge(p);
      if (hedgeNeedsClose(p, now().getTime()) || (p.hedge && p.hedge.status === 'closing_unknown')) p = await settleHedge(p, p.close_reason || 'position_closed');
      if (p.hedge && p.hedge.status === 'submission_unknown') p = await attachHedge(p);
    } catch (e) {
      await event('error', `Hedge handling failed: ${e.message}`, null, saved.id);
    }
    return p;
  }

  /** Reconcile ambiguous hedge orders; never submit a second order for the same intent. */
  async function sweepHedges() {
    const rows = await db.select('trade_plans', { user_id: `eq.${userId}`, 'hedge->>status': 'in.(open,closing_unknown,submission_unknown)', status: `not.in.(${ACTIVE_STATUSES.join(',')})` });
    for (const p of rows) {
      if (p.hedge.status === 'submission_unknown') await attachHedge(p);
      else await settleHedge(p, p.close_reason || 'position_closed');
    }
    for (const p of plans) {
      if (p.hedge && p.hedge.status === 'submission_unknown') await attachHedge(p);
      else if (hedgeNeedsClose(p, now().getTime()) || (p.hedge && p.hedge.status === 'closing_unknown')) await settleHedge(p, p.close_reason || 'expired');
    }
  }

  // ---------------------------------------------------------------- alerts: sudden moves, big candles, news
  async function sendAlert(kind, asset, direction, message, extra = {}) {
    await event(kind === 'news' ? 'news' : 'alert', message, { kind, asset, direction, ...extra });
    const a = mergeAlerts(settings.alerts);
    if (!a.telegram || !notify || !notify.configured || !settings.telegram_chat_id) return;
    const icon = kind === 'news' ? '📰' : kind === 'candle' ? '🕯️' : kind === 'level' ? '🔔' : direction === 'up' ? '🚀' : '🔻';
    try {
      await notify.send(settings.telegram_chat_id, `${icon} ${message}`);
      setStatus('telegram', true);
    } catch (e) {
      setStatus('telegram', false, e.message);
    }
  }

  function samplePrices() {
    const t = now().getTime();
    for (const [asset, p] of Object.entries(prices)) {
      if (!(p > 0)) continue;
      const arr = (samples[asset] ||= []);
      arr.push({ t, p });
      trimSamples(arr, t, 130);
    }
  }

  /** Your price alerts (set in the app): checked on every price refresh, fired once, recorded, sent to Telegram. */
  async function levelsTick() {
    const hits = levelHits(mergeAlerts(settings.alerts).levels, prices);
    if (!hits.length) return;
    const at = now().toISOString();
    // Re-read the row so an alert added in the app a moment ago isn't overwritten.
    const fresh = (await db.select('trade_settings', { user_id: `eq.${userId}` }))[0] || settings;
    const alerts = { ...mergeAlerts(fresh.alerts) };
    alerts.levels = markTriggered(alerts.levels, hits.map((h) => h.level.id), at);
    await db.update('trade_settings', { user_id: `eq.${userId}` }, { alerts });
    settings.alerts = alerts;
    for (const { level, price } of hits) {
      await sendAlert('level', level.asset, level.dir === 'below' ? 'down' : 'up', levelMessage(level, price), { title: `level:${level.id}`, levelId: level.id, price });
    }
  }

  async function alertsTick() {
    const a = mergeAlerts(settings.alerts);
    if (!a.enabled) return;
    if (a.cooldown_min !== alertCoolMin) { alertCoolMin = a.cooldown_min; alertCool = createCooldown(alertCoolMin); }
    const t = now().getTime();
    for (const asset of Object.keys(samples)) {
      const mv = priceMove(samples[asset], { windowMin: a.move_window_min, pct: a.move_pct, now: t });
      if (mv && alertCool(`${asset}:move:${mv.direction}`, t)) await sendAlert('move', asset, mv.direction, moveMessage(asset, mv), mv);
    }
    const nowSec = Math.floor(t / 1000);
    for (const asset of settings.risk.allowed_assets.filter((k) => MARKETS[k])) {
      for (const tf of a.timeframes || []) {
        const tfSec = TF_SECONDS[tf];
        if (!tfSec) continue;
        try {
          const bc = bigCandle(await delta.candles(MARKETS[asset].symbol, tf, 40), { atrMult: a.big_candle_atr, minPct: a.big_candle_min_pct, tfSec, nowSec });
          if (!bc) continue;
          const key = `${asset}:${tf}:${bc.time}`;
          if (seenCandles.has(key)) continue;
          seenCandles.add(key);
          if (nowSec - (bc.time + tfSec) > tfSec) continue;
          await sendAlert('candle', asset, bc.direction, candleMessage(asset, tf, bc), { tf });
        } catch (e) {
          log.warn(`big-candle check ${asset} ${tf}: ${e.message}`);
        }
      }
    }
  }

  /** High-impact headlines from your deployed site's /api/news (set APP_URL on the worker). */
  async function newsTick() {
    const a = mergeAlerts(settings.alerts);
    if (!appUrl || !a.enabled || !a.news) return;
    try {
      const r = await fetchImpl(`${String(appUrl).replace(/\/+$/, '')}/api/news`, { headers: { accept: 'application/json' } });
      if (!r.ok) throw new Error(`news ${r.status}`);
      const items = analyzeAll((await r.json()).items || []);
      const fresh = items.filter((n) => !seenNews.has(n.id));
      for (const n of items) seenNews.add(n.id);
      setStatus('news', true, `${items.length} headlines`);
      if (!newsPrimed) { newsPrimed = true; return; }
      for (const n of fresh.filter((k) => k.impact === 'high' && now().getTime() - Date.parse(k.published || 0) < 45 * 60000).slice(0, 3)) {
        const assets = (n.assets || []).filter((k) => settings.risk.allowed_assets.includes(k));
        await sendAlert('news', assets[0] || 'Market', n.sentimentLabel === 'bullish' ? 'up' : n.sentimentLabel === 'bearish' ? 'down' : 'flat', `${n.title} — ${n.effect || n.source}`, { title: n.title, link: n.link });
      }
    } catch (e) {
      setStatus('news', false, e.message);
    }
  }

  async function pollTweets() {
    // X (Twitter) is optional: without a token or accounts, manual trading, risk checks, options and alerts run normally.
    if (!x || !x.configured) { setStatus('x', null, 'Optional — not connected'); return; }
    if (Date.now() < xBackoffUntil) return;
    const handles = (settings.sources || []).filter((s) => s.enabled !== false).map((s) => s.handle);
    if (!handles.length) { setStatus('x', null, 'Optional — no X accounts added'); return; }
    try {
      const { tweets, newestId } = await x.recentFromUsers(handles, sinceId ? { sinceId } : { startTime });
      for (const t of tweets) await handleTweet(t);
      if (newestId) sinceId = newestId;
      setStatus('x', true, `Watching ${handles.map((h) => `@${h}`).join(', ')}`);
    } catch (e) {
      setStatus('x', false, e.message);
      if (e.retryAt) xBackoffUntil = e.retryAt;
    }
  }

  async function paperTick() {
    for (const p of plans.filter((q) => q.mode === 'paper' && (q.status === 'placed' || q.status === 'open'))) {
      const m = MARKETS[p.asset];
      const since = lastBar[p.id] || Math.floor(Date.parse(p.opened_at || p.created_at) / 1000);
      let bar = null;
      try {
        const candles = (await delta.candles(m.symbol, '1m', 0, since - 60)).filter((c) => c.time + 60 > since);
        if (candles.length) bar = { high: Math.max(...candles.map((c) => c.high)), low: Math.min(...candles.map((c) => c.low)), close: candles[candles.length - 1].close };
      } catch { /* fall back to the ticker */ }
      const px = prices[p.asset];
      if (px) bar = bar ? { high: Math.max(bar.high, px), low: Math.min(bar.low, px), close: px } : { high: px, low: px, close: px };
      if (!bar) continue;
      lastBar[p.id] = Math.floor(now().getTime() / 1000);
      const before = Number(p.realized_pnl) || 0;
      const { plan, events } = paperStep(p, bar, settings.risk, iso());
      if (JSON.stringify(plan) !== JSON.stringify(p)) {
        const saved = await savePlan(plan);
        for (const e of events) await event(e.kind, e.message, e.data || null, p.id);
        await bumpPaperEquity((Number(saved.realized_pnl) || 0) - before);
        await afterSave(p, saved);
      }
    }
  }

  async function tellUser(text) {
    if (!notify || !notify.configured || !settings || !settings.telegram_chat_id) return;
    try {
      await notify.send(settings.telegram_chat_id, text);
      setStatus('telegram', true);
    } catch (e) {
      setStatus('telegram', false, e.message);
    }
  }

  const clockExcess = (c) => (c ? Math.max(0, Math.abs(Number(c.skewMs) || 0) - (Number(c.uncertaintyMs) || 0)) : 0);
  /**
   * Delta rejects signed requests older than 5 s, so a drifting clock would lock ARTHA out of its own
   * positions. Measured against Delta's server time; beyond MAX_CLOCK_SKEW_MS new live entries pause
   * and the user is told (hourly) to fix NTP. A failed measurement is retried and never blocks.
   */
  async function clockTick() {
    if (typeof delta.clockSkew !== 'function') return;
    const t = now().getTime();
    if (t - clockCheckedAt < (clockOk ? CLOCK_CHECK_MS : CLOCK_RETRY_MS)) return;
    clockCheckedAt = t;
    try {
      const c = await delta.clockSkew();
      if (!Number.isFinite(Number(c && c.skewMs))) throw new Error('invalid measurement');
      clock = { skewMs: Number(c.skewMs), uncertaintyMs: Number(c.uncertaintyMs) || 0, at: t };
    } catch (e) {
      clockOk = false;
      setStatus('clock', false, `Could not compare the server clock with Delta's: ${e.message}`);
      return;
    }
    const off = `${(clock.skewMs / 1000).toFixed(1)}s`;
    if (clockExcess(clock) > MAX_CLOCK_SKEW_MS) {
      clockOk = false;
      setStatus('clock', false, `Server clock is ${off} off Delta's — enable NTP; new live entries are paused`);
      if (!clockAlertAt || t - clockAlertAt >= CLOCK_ALERT_REPEAT_MS) {
        clockAlertAt = t;
        await event('risk', `This server's clock is ${off} off Delta's. Delta rejects signed requests older than 5s, so ARTHA could lose access to its own positions. New live entries are paused until the clock is fixed (enable NTP: timedatectl set-ntp true).`);
        await tellUser(`⚠️ Artha Trade: the worker server's clock is ${off} off Delta's. New live entries are paused until it is fixed — enable NTP on the server.`);
      }
      return;
    }
    clockOk = true;
    if (clockAlertAt) await event('info', `The server clock is back in sync with Delta (${off}); live entries can resume.`);
    clockAlertAt = 0;
    setStatus('clock', true, `Server clock within ${Math.abs(clock.skewMs / 1000).toFixed(1)}s of Delta`);
  }

  async function liveTick() {
    if (!delta.authed) { setStatus('delta', false, 'Delta API key/secret not set on the worker'); return; }
    await clockTick();
    try {
      if (!(await ensureProducts())) {
        throw new Error(`Delta ${delta.env} product metadata (ids, contract sizes, ticks) is not loaded for ${unverifiedMarkets().join(', ')}; live trading stays locked until it is`);
      }
      const res = await live.sync(plans, settings.risk);
      if (!res.state || !(Number(res.state.equity) > 0) || !Number.isFinite(Number(res.state.equity))) {
        throw new Error('Delta returned no valid positive account equity; live trading is locked');
      }
      liveState = res.state;
      for (const p of res.plans) {
        const prev = plans.find((q) => q.id === p.id);
        await afterSave(prev, await savePlan(p));
      }
      for (const e of res.events) await event(e.kind, e.message);
      protection = Array.isArray(res.protection) ? res.protection : [];
      await protectionTick();
      await softStopTick();
      setStatus('delta', true, `${delta.env === 'testnet' ? 'Demo' : 'Live'} account connected${liveTrading ? '' : ' (orders disabled: LIVE_TRADING≠true)'}`);
      if (snapshotAlertAt) {
        await event('info', 'Live account reconciliation restored; ARTHA can manage live positions again.');
        await tellUser('✅ Artha Trade: live account reconciliation restored. ARTHA can manage live positions again.');
      }
      snapshotLostAt = null;
      snapshotAlertAt = 0;
    } catch (e) {
      // A failed refresh invalidates the previous snapshot. Never trade on stale account state.
      liveState = null;
      setStatus('delta', false, /ip_not_whitelisted/.test(e.message) ? `This server's IP is not whitelisted for your Delta API key ${e.context ? JSON.stringify(e.context) : ''}` : e.message);
      // Exchange-side stops still protect open positions, but the user must know ARTHA is blind.
      const t = now().getTime();
      if (snapshotLostAt == null) snapshotLostAt = t;
      const exposed = plans.some((p) => p.mode === 'live' && ['placed', 'open'].includes(p.status));
      if (exposed && t - snapshotLostAt >= SNAPSHOT_ALERT_AFTER_MS && (!snapshotAlertAt || t - snapshotAlertAt >= SNAPSHOT_ALERT_REPEAT_MS)) {
        snapshotAlertAt = t;
        const secs = Math.round((t - snapshotLostAt) / 1000);
        await event('risk', `Live reconciliation has failed for ${secs}s: ${e.message}. ARTHA is not changing live positions (closes, the daily-loss kill switch and stop moves are paused); exchange-side stops stay active. Check Delta now.`);
        await tellUser(`⚠️ Artha Trade cannot reconcile your live Delta account (${secs}s): ${String(e.message).slice(0, 300)}\nARTHA is not changing live positions; the exchange-side stops remain active. Check your positions on Delta now.`);
      }
    }
  }

  /**
   * Every open live position must have a stop-loss on Delta. A missing one is put back (a reduce-only
   * stop for the plan's own contracts at the plan's stop); if the market is already through the stop, the
   * position is closed. The user is told every time protection is missing, and new entries wait until it is back.
   */
  async function protectionTick() {
    const t = now().getTime();
    const open = new Set(protection.map((r) => r.planId));
    for (const id of Object.keys(unprotectedSince)) if (!open.has(id)) delete unprotectedSince[id];
    const bare = [];
    for (const r of protection) {
      const plan = plans.find((p) => p.id === r.planId);
      if (!plan) continue;
      if (r.protected) {
        if (unprotectedSince[r.planId]) {
          delete unprotectedSince[r.planId];
          await event('info', `${r.symbol}: the stop-loss is resting on Delta again — the position is protected.`, null, r.planId);
        }
        continue;
      }
      bare.push(r);
      const first = !unprotectedSince[r.planId];
      if (first) unprotectedSince[r.planId] = { at: t, tried: 0 };
      const st = unprotectedSince[r.planId];
      if (!liveTrading || !delta.authed) continue; // read-only session: alert only
      if (st.tried && t - st.tried < PROTECT_RETRY_MS) continue;
      st.tried = t;
      const fresh = prices[plan.asset] > 0 && t - (Number(priceAt[plan.asset]) || 0) <= QUOTE_MAX_AGE_MS;
      try {
        const out = await live.protect(plan, fresh ? prices[plan.asset] : null);
        if (out.breached) {
          await event('risk', `${r.symbol}: no stop-loss on Delta and the price is already through the plan's stop ${plan.stop_loss} — closing the position.`, null, plan.id);
          await runAction({ type: 'close', planId: plan.id, percent: 100, reason: 'unprotected_stop_breached' });
        } else {
          await event('risk', `${r.symbol}: the position had no stop-loss on Delta — a stop at ${plan.stop_loss} was placed again.`, null, plan.id);
        }
      } catch (e) {
        await event('error', `${r.symbol}: the position has NO stop-loss on Delta and re-placing it failed: ${e.message}`, null, plan.id);
      }
    }
    if (bare.length && (!unprotectedAlertAt || t - unprotectedAlertAt >= UNPROTECTED_ALERT_REPEAT_MS)) {
      unprotectedAlertAt = t;
      await tellUser(`⚠️ Artha Trade: ${bare.map((r) => `${r.symbol} ${r.side}`).join(', ')} has no stop-loss resting on Delta. ARTHA is re-placing it and will close the position itself if the price reaches the stop. New entries are paused until it's protected. Check Delta now.`);
    }
    if (!bare.length) unprotectedAlertAt = 0;
  }

  /**
   * Software stop (backup for the exchange stop): if the mark price stays through a plan's stop by
   * SOFT_STOP_BUFFER for SOFT_STOP_DELAY_MS and the position is still open, close it (reduce-only).
   */
  async function softStopTick() {
    if (!liveTrading || !delta.authed || !liveState) return;
    const t = now().getTime();
    // Only positions Delta still holds (the protection report is built from real-time positions); a plan
    // whose position is already flat and whose result is still being read is never "closed" again.
    const held = new Set(protection.map((r) => r.planId));
    for (const plan of plans.filter((p) => p.mode === 'live' && p.status === 'open' && Number(p.stop_loss) > 0 && Number(p.remaining) > 0 && held.has(p.id) && !(p.orders && p.orders.pnl_pending_since))) {
      const px = prices[plan.asset];
      const fresh = px > 0 && t - (Number(priceAt[plan.asset]) || 0) <= QUOTE_MAX_AGE_MS;
      const stop = Number(plan.stop_loss);
      const through = fresh && (plan.side === 'long' ? px <= stop * (1 - SOFT_STOP_BUFFER) : px >= stop * (1 + SOFT_STOP_BUFFER));
      if (!through) { delete softStopSince[plan.id]; continue; }
      if (!softStopSince[plan.id]) { softStopSince[plan.id] = t; continue; }
      if (t - softStopSince[plan.id] < SOFT_STOP_DELAY_MS) continue;
      if (plan.orders && plan.orders.close_intent) continue; // a close is already being reconciled
      delete softStopSince[plan.id];
      await event('risk', `${plan.asset}: the mark price ${px} is through the stop ${stop} and the position is still open on Delta — ARTHA is closing it (software stop).`, null, plan.id);
      await tellUser(`🛑 Artha Trade: ${plan.asset} ${plan.side} is through its stop (${stop}) but still open on Delta — ARTHA is closing it now.`);
      await runAction({ type: 'close', planId: plan.id, percent: 100, reason: 'software_stop' });
    }
  }

  async function expirePending() {
    for (const p of plans.filter((q) => q.status === 'pending_approval')) {
      if ((now().getTime() - Date.parse(p.created_at)) / 60000 > settings.risk.entry_timeout_min) {
        await savePlan({ ...p, status: 'expired', close_reason: 'approval_timeout', closed_at: iso() });
        await event('cancel', `Approval for ${p.side} ${p.asset} expired`, null, p.id);
      }
    }
  }

  /** Why the kill switch could not resolve a plan, in words the user can act on. */
  function killBlocker(p) {
    if (p.mode === 'live' && (!liveTrading || !delta.authed)) return 'live trading is switched off on this worker';
    if (p.mode === 'live' && !liveState) return 'the live account snapshot is unavailable (reconciliation is locked)';
    if (p.orders && p.orders.close_intent) return 'a close order is still being reconciled with Delta';
    if (p.orders && Array.isArray(p.orders.pending_cancel) && p.orders.pending_cancel.length) return 'leftover orders could not be confirmed cancelled';
    return 'see the activity log';
  }

  /**
   * Halt trading and close/cancel every ARTHA plan. Positions and orders the user opened outside ARTHA
   * are never touched (Delta's portfolio-wide close_all/cancel_all are deliberately not used).
   * Returns { resolved, unresolved } so the caller can tell the user exactly what is still exposed.
   */
  async function killSwitch(reason) {
    settings.kill_switch = true;
    await db.update('trade_settings', { user_id: `eq.${userId}` }, { kill_switch: true });
    await event('risk', `KILL SWITCH — ${reason}`);
    let resolved = 0;
    // Two passes: cancelling a resting entry can reveal a partial fill that must then be closed.
    for (let pass = 0; pass < 2; pass++) {
      for (const p of [...plans]) {
        try {
          if (p.status === 'pending_approval' || p.status === 'approved') {
            await savePlan({ ...p, status: 'cancelled', close_reason: 'kill_switch', closed_at: iso() });
            resolved++;
          } else if (p.status === 'placed' || p.status === 'open') {
            const out = await runAction({ type: p.status === 'open' ? 'close' : 'cancel', planId: p.id, percent: 100, reason: 'kill_switch' });
            if (out && !ACTIVE_STATUSES.includes(out.status)) resolved++;
          }
        } catch (e) {
          await event('error', `Kill switch could not resolve ARTHA plan ${p.id}: ${e.message}`, null, p.id);
        }
      }
      if (!plans.some((p) => p.status === 'placed' || p.status === 'open')) break;
    }
    // Plans whose position is already flat on Delta but whose result is still being read are not exposure.
    const settling = plans.filter((p) => ACTIVE_STATUSES.includes(p.status) && p.orders && p.orders.pnl_pending_since);
    const unresolved = plans.filter((p) => ACTIVE_STATUSES.includes(p.status) && !(p.orders && p.orders.pnl_pending_since))
      .map((p) => ({ planId: p.id, asset: p.asset, side: p.side, mode: p.mode, status: p.status, reason: killBlocker(p) }));
    const untouched = 'Positions and orders you opened outside ARTHA were not touched.';
    const pendingNote = settling.length ? ` ${settling.map((p) => `${p.asset} ${p.side}`).join(', ')}: already closed on Delta; the result is booked as soon as Delta's fills can be read.` : '';
    const text = unresolved.length
      ? `🛑 Artha Trade kill switch ON (${reason}). New trades are blocked. ARTHA could NOT close ${unresolved.length} plan(s): ${unresolved.map((u) => `${u.asset} ${u.side} (${u.mode}, ${u.status}) — ${u.reason}`).join('; ')}. Close them on Delta now.${pendingNote} ${untouched}`
      : `🛑 Artha Trade kill switch ON (${reason}). All ARTHA plans are closed or cancelled and new trades are blocked.${pendingNote} ${untouched}`;
    await event(unresolved.length ? 'error' : 'risk', text);
    await tellUser(text);
    return { ok: unresolved.length === 0, resolved, unresolved };
  }

  async function riskMonitor() {
    if (settings.kill_switch) return;
    const eq = equityNow();
    const pnl = await dailyPnl();
    if (eq > 0 && pnl <= -(eq * settings.risk.max_daily_loss_pct) / 100) await killSwitch(`daily loss limit hit (${pnl.toFixed(2)} USD)`);
  }

  async function writeState() {
    const paperPositions = plans.filter((p) => p.mode === 'paper' && p.status === 'open').map((p) => ({
      symbol: MARKETS[p.asset].symbol, size: (p.side === 'long' ? 1 : -1) * Number(p.remaining), entry: Number(p.entry_fill), upnl: round2(unrealizedPnl(p, prices[p.asset])), plan_id: p.id, paper: true,
    }));
    const isLive = settings.mode === 'live' && liveState;
    await db.insert('trade_state', {
      user_id: userId, heartbeat_at: iso(), worker_version: WORKER_VERSION, mode: settings.mode,
      equity: round2(equityNow()), available: isLive ? liveState.available : null,
      unrealized: round2(isLive ? liveState.unrealized : unrealizedPaper()), realized_today: round2(realizedToday),
      positions: isLive ? [...liveState.positions, ...paperPositions] : paperPositions, orders: isLive ? liveState.orders : [],
      statuses: {
        ...statuses, prices: { ...prices }, price_at: { ...priceAt }, live_enabled: !!(liveTrading && delta.authed), delta_env: delta.env,
        live_stage: stage, caps: limits, protection: protection.map((r) => ({ symbol: r.symbol, side: r.side, protected: r.protected })),
        ...(publicIp ? { worker_ip: publicIp } : {}),
      },
      x_since_id: sinceId, updated_at: iso(),
    }, { upsert: true, onConflict: 'user_id' });
  }

  async function equitySnapshot() {
    await db.insert('trade_equity', { user_id: userId, date: iso().slice(0, 10), mode: settings.mode, equity: round2(equityNow()), realized: round2(realizedToday), unrealized: round2(settings.mode === 'live' && liveState ? liveState.unrealized : unrealizedPaper()) }, { upsert: true, onConflict: 'user_id,date,mode' });
  }

  async function syncArtha() {
    if (!settings.sync_to_artha || settings.mode !== 'live' || !liveState) return;
    const inr = Math.round(liveState.equity * (Number(settings.fx_usd_inr) || 88));
    try {
      if (settings.artha_account_id) {
        const rows = await db.update('accounts', { id: `eq.${settings.artha_account_id}`, user_id: `eq.${userId}` }, { balance: inr });
        if (rows && rows.length) { setStatus('artha', true, 'Net worth synced'); return; }
      }
      const acc = await db.insert('accounts', { user_id: userId, name: 'Delta Exchange (trading)', type: 'investment', subtype: 'Crypto', institution: 'Delta Exchange', balance: inr, include_in_networth: true, sort: 99 });
      settings.artha_account_id = acc.id;
      await db.update('trade_settings', { user_id: `eq.${userId}` }, { artha_account_id: acc.id });
      setStatus('artha', true, 'Net worth synced');
    } catch (e) {
      setStatus('artha', false, e.message);
    }
  }

  async function testConnections() {
    const out = {};
    try { await delta.tickers(); out.market = 'ok'; } catch (e) { out.market = e.message; }
    if (delta.authed) { try { await delta.get('/v2/wallet/balances'); out.delta = 'ok'; } catch (e) { out.delta = e.message; } } else out.delta = 'not configured';
    if (x && x.configured) {
      try { await x.recentFromUsers([(settings.sources[0] || {}).handle || 'x'], { startTime: new Date(Date.now() - 120000).toISOString() }); out.x = 'ok'; } catch (e) { out.x = e.message; }
    } else out.x = 'not configured';
    if (llm && llm.configured) { try { await llm.json({ system: 'Reply with {"ok":true}.', user: 'ping', schema: { type: 'object' } }); out.llm = 'ok'; } catch (e) { out.llm = e.message; } } else out.llm = 'not configured';
    if (notify && notify.configured && settings.telegram_chat_id) { try { await notify.send(settings.telegram_chat_id, '✅ Artha Trade worker connected'); out.telegram = 'ok'; } catch (e) { out.telegram = e.message; } } else out.telegram = 'not configured';
    return out;
  }

  async function handleCommand(type, p) {
    switch (type) {
      case 'reload_settings': await loadSettings(); return { ok: true };
      case 'place_order': {
        const analysis = {
          kind: 'trade_plan', symbol: p.asset, side: p.side,
          entry: p.entry_type === 'market' ? { type: 'market', low: null, high: null } : { type: p.entry_type || 'limit', low: Number(p.entry_low), high: Number(p.entry_high || p.entry_low) },
          stopLoss: p.stop_loss ? Number(p.stop_loss) : null, takeProfits: (p.take_profits || []).map(Number).filter(Boolean), leverage: Number(p.leverage) || null, confidence: 1, summary: 'Manual order',
        };
        // A per-order risk override is allowed, but never above the platform cap in live mode.
        const rp = Number(p.risk_pct);
        const s2 = rp > 0 ? { ...settings, risk: { ...settings.risk, risk_pct: settings.mode === 'live' ? Math.min(rp, limits.maxRiskPct) : rp } } : settings;
        const { plan, sizing } = buildPlan(analysis, { settings: s2, price: prices[p.asset], equity: equityNow(), source: 'manual', now: iso() });
        if (Number(p.size_contracts) >= 1) plan.size_contracts = plan.remaining = Math.floor(Number(p.size_contracts));
        const check = checkPlan(plan, { settings, price: prices[p.asset], openPlans: plans, dailyPnl: await dailyPnl(), equity: equityNow(), sizing: { ...sizing, contracts: plan.size_contracts } });
        if (!check.ok) throw new Error(check.blockers.join('; '));
        const broken = await rulesCheck(plan);
        if (broken.length) throw new Error(broken.join('; '));
        plan.status = 'approved';
        plan.notes = check.warnings.join(' · ') || null;
        await savePlan(plan);
        await event('command', `Manual ${plan.side} ${plan.asset}: ${plan.size_contracts} contracts`, null, plan.id);
        const saved = await runAction({ type: 'execute', planId: plan.id });
        return { planId: plan.id, status: saved ? saved.status : 'error' };
      }
      case 'approve_plan': {
        const plan = plans.find((q) => q.id === p.planId);
        if (!plan || plan.status !== 'pending_approval') throw new Error('This plan is no longer awaiting approval');
        const check = checkPlan(plan, { settings, price: prices[plan.asset], openPlans: plans, dailyPnl: await dailyPnl(), equity: equityNow() });
        if (!check.ok) throw new Error(check.blockers.join('; '));
        const broken = await rulesCheck(plan);
        if (broken.length) throw new Error(broken.join('; '));
        await savePlan({ ...plan, status: 'approved', mode: settings.mode });
        const saved = await runAction({ type: 'execute', planId: plan.id });
        return { status: saved ? saved.status : 'error' };
      }
      case 'reject_plan': {
        const plan = plans.find((q) => q.id === p.planId);
        if (plan) await savePlan({ ...plan, status: 'rejected', close_reason: 'rejected', closed_at: iso() });
        return { ok: true };
      }
      case 'apply_update': {
        const plan = plans.find((q) => q.id === p.planId);
        if (!plan || !plan.pending_update) throw new Error('No pending update for this plan');
        await runAction(plan.pending_update);
        return { ok: true };
      }
      case 'dismiss_update': {
        const plan = plans.find((q) => q.id === p.planId);
        if (plan) await savePlan({ ...plan, pending_update: null });
        return { ok: true };
      }
      case 'cancel_plan': await runAction({ type: 'cancel', planId: p.planId, reason: 'manual' }); return { ok: true };
      case 'close_plan': await runAction({ type: 'close', planId: p.planId, percent: Number(p.percent) || 100, reason: 'manual_close' }); return { ok: true };
      case 'move_sl': await runAction({ type: 'move_sl', planId: p.planId, price: Number(p.price), reason: 'manual' }); return { ok: true };
      case 'set_tps': await runAction({ type: 'set_tps', planId: p.planId, prices: (p.prices || []).map(Number), reason: 'manual' }); return { ok: true };
      case 'kill_switch':
        if (p.on === false) {
          settings.kill_switch = false;
          await db.update('trade_settings', { user_id: `eq.${userId}` }, { kill_switch: false });
          await event('risk', 'Kill switch released');
          return { ok: true };
        }
        return killSwitch('manual');
      case 'analyze_text': {
        const a = await analyze(String(p.text || ''), ctxFor(p.author || null));
        const conf = a.kind === 'trade_plan' && MARKETS[a.symbol] && a.side ? await confluenceFor(a.symbol, a.side) : null;
        return { analysis: a, confluence: conf };
      }
      case 'reset_paper': {
        for (const q of plans.filter((r) => r.mode === 'paper')) await savePlan({ ...q, status: 'cancelled', close_reason: 'paper_reset', closed_at: iso() });
        const eq = Number(p.equity) || 10000;
        settings.paper_equity = eq;
        await db.update('trade_settings', { user_id: `eq.${userId}` }, { paper_equity: eq, paper_start_equity: eq });
        await event('info', `Paper account reset to $${eq}`);
        return { ok: true };
      }
      case 'test_connections': return testConnections();
      case 'quant_research':
      case 'quant_close':
      case 'quant_resume': return quant.command(type);
      case 'simulate_post': {
        if (settings.mode === 'live') throw new Error('Simulated posts only run in paper mode');
        const author = String(p.author || ((settings.sources || [])[0] || {}).handle || 'sim').replace(/^@/, '');
        const r = await handleTweet({ id: `sim-${now().getTime()}`, author, text: String(p.text || ''), created_at: iso(), url: null, in_reply_to_id: null });
        return { decision: r ? r.decision : 'duplicate', planId: r && r.plan ? r.plan.id : null };
      }
      case 'hedge_quote': {
        const plan = plans.find((q) => q.id === p.planId);
        if (!plan) throw new Error('Plan not found');
        const res = planHedge(plan, await chainFor(plan.asset, 15000), { hedgeSettings: settings.hedge, equity: equityNow(), nowMs: now().getTime(), force: true });
        if (res.skip) throw new Error(res.skip);
        return { suggestion: res.suggestion };
      }
      case 'add_hedge': {
        const plan = plans.find((q) => q.id === p.planId);
        if (!plan || plan.status !== 'open') throw new Error('Hedges can only be added to open positions');
        if (plan.hedge && plan.hedge.status === 'open') throw new Error('This position is already hedged');
        const saved = await attachHedge(plan, { force: true });
        return { hedge: saved.hedge };
      }
      case 'close_hedge': {
        const plan = plans.find((q) => q.id === p.planId);
        if (!plan || !plan.hedge || !['open', 'closing_unknown'].includes(plan.hedge.status)) throw new Error('No open hedge on this plan');
        const saved = await settleHedge(plan, 'manual');
        return { hedge: saved.hedge };
      }
      default: throw new Error(`Unknown command "${type}"`);
    }
  }

  async function processCommands() {
    const cmds = await db.select('trade_commands', { user_id: `eq.${userId}`, status: 'eq.pending', order: 'created_at.asc', limit: 10 });
    for (const c of cmds) {
      // Conditional claim is atomic at the database row: only one worker can move
      // a pending command to running. A stale select must never execute twice.
      const claimed = await db.update('trade_commands', { id: `eq.${c.id}`, status: 'eq.pending', user_id: `eq.${userId}` }, { status: 'running' });
      if (!claimed || !claimed.length) continue;
      try {
        const result = await handleCommand(c.type, c.payload || {});
        await db.update('trade_commands', { id: `eq.${c.id}` }, { status: 'done', result: result || {}, completed_at: iso() });
      } catch (e) {
        await db.update('trade_commands', { id: `eq.${c.id}` }, { status: 'error', result: { error: e.message }, completed_at: iso() });
        await event('error', `${c.type.replace(/_/g, ' ')} failed: ${e.message}`);
      }
    }
  }

  // ---------------------------------------------------------------- strategies (Quant lab)
  const quant = createQuant({
    // Signals always come from the real market's candles, also when orders go to Delta's demo exchange.
    db, delta: signals || delta, userId, now, log, research,
    host: {
      settings: () => settings, plans: () => plans, prices: () => prices, equity: equityNow, setStatus, event, tell: tellUser, savePlan, runAction,
      check: (plan) => executionRiskCheck(plan, true),
      // Strategy orders only use a price that is current, and in live mode only a reconciled account.
      fresh: (asset) => {
        const age = now().getTime() - (Number(priceAt[asset]) || 0);
        return prices[asset] > 0 && age >= 0 && age <= QUOTE_MAX_AGE_MS && (settings.mode !== 'live' || !liveTrading || !delta.authed || !!liveState);
      },
    },
  });

  async function start() {
    await loadSettings();
    const st = (await db.select('trade_state', { user_id: `eq.${userId}` }))[0];
    if (st && st.x_since_id) sinceId = st.x_since_id;
    await loadPlans();
    await ensureProducts();
    await refreshPrices();
    await event('info', `Worker ${WORKER_VERSION} started · ${settings.mode} mode · bot ${settings.bot_enabled ? 'ON' : 'off'} · live orders ${liveTrading && delta.authed ? 'ENABLED' : 'disabled'} (${delta.env})`);
  }

  async function tick() {
    const t = now().getTime();
    await loadSettings();
    if (t - timers.plans > 30000) { timers.plans = t; await loadPlans(); }
    if (t - timers.prices > 2500) {
      timers.prices = t;
      await refreshPrices();
      samplePrices();
      try { await levelsTick(); } catch (e) { log.warn(`price alerts failed: ${e.message}`); }
    }
    if (t - timers.alerts >= 60000) { timers.alerts = t; try { await alertsTick(); } catch (e) { log.warn(`alerts failed: ${e.message}`); } }
    if (t - timers.news >= 5 * 60000) { timers.news = t; await newsTick(); }
    if (settings.bot_enabled && t - timers.poll >= pollSeconds * 1000) { timers.poll = t; await pollTweets(); }
    if (!settings.bot_enabled) setStatus('x', null, x && x.configured ? 'Paused — not reading posts' : 'Optional — not connected');
    if (t - timers.sync >= 5000) {
      timers.sync = t;
      // Live positions are reconciled (and protected) even if the account was switched to paper mode.
      if (settings.mode === 'live' || plans.some((p) => p.mode === 'live' && ACTIVE_STATUSES.includes(p.status))) await liveTick();
      // Commands run after the live snapshot attempt, but before paper advancement so
      // a manually approved resting paper entry can be evaluated in this same tick.
      await processCommands();
      await paperTick();
      try { await quant.tick(); } catch (e) { setStatus('quant', false, e.message); log.warn(`strategies failed: ${e.message}`); }
      await expirePending();
      await riskMonitor();
    }
    await writeState();
    if (t - timers.hedges >= 60000) { timers.hedges = t; try { await sweepHedges(); } catch (e) { log.warn(`hedge sweep failed: ${e.message}`); } }
    if (t - timers.equity >= 60000) { timers.equity = t; await equitySnapshot(); await syncArtha(); }
  }

  return { start, tick, handleTweet, handleCommand, processCommands, runAction, pollTweets, paperTick, attachHedge, settleHedge, alertsTick, levelsTick, newsTick, samplePrices, liveTick, protectionTick, softStopTick, clockTick, quant, state: () => ({ settings, plans, prices, statuses, sinceId, liveState, protection, quotes, clock }) };
}
