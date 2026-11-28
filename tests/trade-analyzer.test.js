// Tests for the Artha Trade tweet analyzer: trade plans, plan updates, commentary, number parsing,
// validation, the LLM request builder and the LLM merge.
import { eq, ok, near } from './assert.js';
import {
  DEFAULT_ASSETS, ASSET_ALIASES, ISSUES, KINDS, UPDATE_ACTIONS, normalizeNumber, resolveAsset, analyzeTweet, validatePlan,
  buildLlmRequest, mergeWithLlm,
} from '../public/trade/js/core/tweet-analyzer.js';

const PRICES = { BTC: 95500, ETH: 3620, XRP: 2.3, SOL: 242 };
const PLANS = [
  { id: 'a', symbol: 'BTC', side: 'long', entry_low: 95000, entry_high: 95800, stop_loss: 93900, take_profits: [97000, 99000], status: 'open', tweet_id: 't1', author: 'Aleks_LUNAtic', created_at: '2026-11-27T10:00:00Z' },
  { id: 'b', symbol: 'ETH', side: 'long', entry_low: 3550, entry_high: 3600, stop_loss: 3480, take_profits: [3800], status: 'filled', tweet_id: 't2', author: 'Aleks_LUNAtic', created_at: '2026-11-28T09:00:00Z' },
  { id: 'c', symbol: 'BTC', side: 'long', entry_low: 96000, entry_high: 96500, stop_loss: 95000, take_profits: [99000], status: 'pending', tweet_id: 't3', author: 'aleks_lunatic', created_at: '2026-11-28T11:00:00Z' },
  { id: 'd', symbol: 'SOL', side: 'long', entry_low: 240, entry_high: 245, stop_loss: 229, take_profits: [260], status: 'closed', tweet_id: 't4', author: 'Aleks_LUNAtic', created_at: '2026-11-28T12:00:00Z' },
  { id: 'e', symbol: 'XRP', side: 'short', entry_low: 2.45, entry_high: 2.5, stop_loss: 2.62, take_profits: [2.2], status: 'open', tweet_id: 't5', author: 'blockchainedbb', created_at: '2026-11-28T12:30:00Z' },
];
const ONE_PLAN = [PLANS[0]];

const A = (text, extra = {}) => analyzeTweet(text, { prices: PRICES, ...extra });
const why = (r) => `${r.kind}: ${r.summary} | ${r.reasons.join('; ')} | issues: ${r.issues.join(', ')}`;
const plan = (text, extra) => {
  const r = A(text, extra);
  eq(r.kind, 'trade_plan', `kind for "${text}" (${why(r)})`);
  return r;
};
const notPlan = (text, extra) => {
  const r = A(text, extra);
  ok(r.kind === 'commentary' || r.kind === 'irrelevant', `expected commentary/irrelevant for "${text}", got ${why(r)}`);
  return r;
};
const upd = (text, extra = {}) => {
  const r = A(text, { openPlans: PLANS, author: 'Aleks_LUNAtic', ...extra });
  eq(r.kind, 'update', `kind for "${text}" (${why(r)})`);
  return r;
};
const entry = (r, type, low, high) => eq(r.entry, { type, low, high }, 'entry');
const noIssues = (r) => eq(r.issues, [], `issues (${why(r)})`);
const hasIssue = (r, issue) => ok(r.issues.includes(issue), `expected issue "${issue}" in ${JSON.stringify(r.issues)} (${r.summary})`);
const lacksIssue = (r, issue) => ok(!r.issues.includes(issue), `unexpected issue "${issue}" in ${JSON.stringify(r.issues)}`);
const RESULT_KEYS = ['kind', 'symbol', 'supported', 'side', 'entry', 'stopLoss', 'takeProfits', 'leverage', 'timeframe', 'update', 'sentiment',
  'sentimentBySymbol', 'confidence', 'issues', 'reasons', 'summary'];
const shapeOk = (r, label) => {
  eq(Object.keys(r).sort(), RESULT_KEYS.slice().sort(), `keys ${label}`);
  ok(KINDS.includes(r.kind), `kind ${label}`);
  ok(Array.isArray(r.issues) && Array.isArray(r.reasons) && Array.isArray(r.takeProfits), `arrays ${label}`);
  ok(typeof r.sentiment === 'number' && r.sentiment >= -1 && r.sentiment <= 1, `sentiment ${label}`);
  ok(typeof r.confidence === 'number' && r.confidence >= 0 && r.confidence <= 1, `confidence ${label}`);
  ok(typeof r.summary === 'string', `summary ${label}`);
};

const tests = [
  // ------------------------------------------------------------------------------ normalizeNumber
  { name: 'normalizeNumber: k suffix', fn: () => { eq(normalizeNumber('95k'), 95000); eq(normalizeNumber('95.2k'), 95200); eq(normalizeNumber('95K'), 95000); eq(normalizeNumber('3.65k'), 3650); } },
  { name: 'normalizeNumber: commas, $ and plain integers', fn: () => { eq(normalizeNumber('$95,200'), 95200); eq(normalizeNumber('95200'), 95200); eq(normalizeNumber('95,200.50'), 95200.5); eq(normalizeNumber('$1,234,567'), 1234567); eq(normalizeNumber(' 95200 '), 95200); } },
  { name: 'normalizeNumber: decimals', fn: () => { eq(normalizeNumber('2.35'), 2.35); eq(normalizeNumber('0.62'), 0.62); eq(normalizeNumber('.62'), 0.62); eq(normalizeNumber('2.6usdt'), 2.6); } },
  { name: 'normalizeNumber: m suffix', fn: () => { eq(normalizeNumber('1.2m'), 1200000); eq(normalizeNumber('2M'), 2000000); } },
  { name: 'normalizeNumber: thousands inferred from refPrice', fn: () => { eq(normalizeNumber('95', 95500), 95000); eq(normalizeNumber('96', 95500), 96000); eq(normalizeNumber('93.5', 95500), 93500); eq(normalizeNumber('3.6', 3620), 3600); } },
  { name: 'normalizeNumber: XRP/SOL-sized prices are never scaled', fn: () => { eq(normalizeNumber('2.31', 2.3), 2.31); eq(normalizeNumber('240', 242), 240); eq(normalizeNumber('0.62', 0.6), 0.62); eq(normalizeNumber('250', 242), 250); } },
  { name: 'normalizeNumber: no scaling when already plausible or still implausible', fn: () => { eq(normalizeNumber('3600', 3620), 3600); eq(normalizeNumber('5', 95500), 5); eq(normalizeNumber('95k', 95500), 95000); eq(normalizeNumber('95', null), 95); eq(normalizeNumber('95', 'abc'), 95); } },
  { name: 'normalizeNumber: rejects junk', fn: () => { for (const v of [null, undefined, '', 'abc', '-5', NaN, Infinity, {}, [], '12abc', '1.2.3']) eq(normalizeNumber(v), null, `for ${String(v)}`); eq(normalizeNumber(95000), 95000); eq(normalizeNumber(96, 95500), 96000); } },

  // --------------------------------------------------------------------------------------- assets
  { name: 'DEFAULT_ASSETS', fn: () => eq(DEFAULT_ASSETS, ['BTC', 'ETH', 'XRP', 'SOL']) },
  { name: 'ASSET_ALIASES: names, cashtags and hashtags', fn: () => {
    for (const k of ['btc', '$btc', '#btc', 'bitcoin', 'xbt']) eq(ASSET_ALIASES[k], 'BTC', k);
    for (const k of ['eth', 'ether', 'ethereum', '$eth']) eq(ASSET_ALIASES[k], 'ETH', k);
    for (const k of ['xrp', 'ripple', '#xrp']) eq(ASSET_ALIASES[k], 'XRP', k);
    for (const k of ['sol', 'solana', '$sol']) eq(ASSET_ALIASES[k], 'SOL', k);
  } },
  { name: 'ASSET_ALIASES: exchange tickers and unsupported coins', fn: () => {
    for (const k of ['btcusd', 'btcusdt', 'btc.p', 'btc-perp', 'xbtusd']) eq(ASSET_ALIASES[k], 'BTC', k);
    eq(resolveAsset('BTCUSDT.P'), 'BTC'); eq(resolveAsset('$SOL'), 'SOL'); eq(resolveAsset('ETH-PERP'), 'ETH'); eq(resolveAsset('hello'), null); eq(resolveAsset(42), null);
    for (const k of ['DOGE', 'BNB', 'ADA', 'AVAX', 'LINK', 'SUI', 'PEPE', 'TON', 'HYPE']) eq(ASSET_ALIASES[k.toLowerCase()], k, k);
  } },

  // ------------------------------------------------------------------------------ spec trade plans
  { name: 'plan: Long BTC here, SL 93.5k, TP 97k / 99k', fn: () => {
    const r = plan('Long BTC here, SL 93.5k, TP 97k / 99k');
    eq(r.symbol, 'BTC'); eq(r.side, 'long'); eq(r.supported, true); entry(r, 'market', null, null);
    eq(r.stopLoss, 93500); eq(r.takeProfits, [97000, 99000]); eq(r.update, null); noIssues(r);
    ok(r.sentiment > 0.5 && r.sentimentBySymbol.BTC > 0.5, 'bullish'); ok(r.confidence >= 0.8, 'confident');
  } },
  { name: 'plan: Shorting ETH 3600-3650, stop 3720, targets 3450/3300', fn: () => {
    const r = plan('Shorting ETH 3600-3650, stop 3720, targets 3450/3300');
    eq(r.side, 'short'); eq(r.symbol, 'ETH'); entry(r, 'zone', 3600, 3650); eq(r.stopLoss, 3720); eq(r.takeProfits, [3450, 3300]); noIssues(r);
    ok(r.sentiment < -0.5, 'bearish');
  } },
  { name: 'plan: $SOL long 240-245 sl 229 tp1 260 tp2 275 10x', fn: () => {
    const r = plan('$SOL long 240-245 sl 229 tp1 260 tp2 275 10x');
    eq(r.symbol, 'SOL'); eq(r.side, 'long'); entry(r, 'zone', 240, 245); eq(r.stopLoss, 229); eq(r.takeProfits, [260, 275]); eq(r.leverage, 10); noIssues(r);
    eq(r.summary, 'LONG SOL 240–245 · SL 229 · TP 260 / 275 · 10x');
  } },
  { name: 'plan: Bought XRP at 2.31, invalidation below 2.18, target 2.6', fn: () => {
    const r = plan('Bought XRP at 2.31, invalidation below 2.18, target 2.6');
    eq(r.symbol, 'XRP'); eq(r.side, 'long'); entry(r, 'limit', 2.31, 2.31); eq(r.stopLoss, 2.18); eq(r.takeProfits, [2.6]); noIssues(r);
  } },
  { name: 'plan: BTC short from 97.2k. Stop above 98.4k. TP 94k', fn: () => {
    const r = plan('BTC short from 97.2k. Stop above 98.4k. TP 94k');
    eq(r.side, 'short'); entry(r, 'limit', 97200, 97200); eq(r.stopLoss, 98400); eq(r.takeProfits, [94000]); noIssues(r);
  } },
  { name: 'plan: Opened a long on $ETH at market (no stop -> issue)', fn: () => {
    const r = plan('Opened a long on $ETH at market');
    eq(r.symbol, 'ETH'); eq(r.side, 'long'); entry(r, 'market', null, null); eq(r.stopLoss, null); eq(r.issues, [ISSUES.NO_SL]);
    ok(r.confidence < 0.7, 'lower confidence without stop'); eq(r.summary, 'LONG ETH @ market · no SL');
  } },
  { name: 'plan: Longing the dip into 94,800–95,200 on BTC; SL 93,900; TPs 96.5k, 98k, 100k', fn: () => {
    const r = plan('Longing the dip into 94,800–95,200 on BTC; SL 93,900; TPs 96.5k, 98k, 100k');
    eq(r.symbol, 'BTC'); eq(r.side, 'long'); entry(r, 'zone', 94800, 95200); eq(r.stopLoss, 93900); eq(r.takeProfits, [96500, 98000, 100000]); noIssues(r);
  } },
  { name: 'plan: SOL 4h: long above 250 breakout, SL 238', fn: () => {
    const r = plan('SOL 4h: long above 250 breakout, SL 238');
    eq(r.symbol, 'SOL'); eq(r.side, 'long'); entry(r, 'limit', 250, 250); eq(r.stopLoss, 238); eq(r.takeProfits, []); eq(r.timeframe, '4h'); noIssues(r);
  } },
  { name: 'plan: Short XRP 2.45 - 2.5 | SL 2.62 | TP 2.2 2.05', fn: () => {
    const r = plan('Short XRP 2.45 - 2.5 | SL 2.62 | TP 2.2 2.05');
    eq(r.symbol, 'XRP'); eq(r.side, 'short'); entry(r, 'zone', 2.45, 2.5); eq(r.stopLoss, 2.62); eq(r.takeProfits, [2.2, 2.05]); noIssues(r);
  } },
  { name: 'plan: summary line format', fn: () => {
    const r = plan('Long BTC 95-95.8k SL 93.9k TP 97k 99k 10x');
    eq(r.summary, 'LONG BTC 95,000–95,800 · SL 93,900 · TP 97,000 / 99,000 · 10x');
  } },
  { name: 'plan: take profits ordered by side', fn: () => {
    eq(plan('Long BTC 95k SL 94k TP 99k, 97k').takeProfits, [97000, 99000]);
    eq(plan('Short ETH 3600 SL 3700 TP 3300, 3450').takeProfits, [3450, 3300]);
  } },
  { name: 'plan: BTC "95-96" scaled with and without prices', fn: () => {
    for (const ctx of [{ prices: PRICES }, { prices: {} }]) {
      const r = analyzeTweet('BTC long 95-96, SL 94, TP 98', ctx);
      eq(r.kind, 'trade_plan'); entry(r, 'zone', 95000, 96000); eq(r.stopLoss, 94000); eq(r.takeProfits, [98000]);
    }
    const s = plan('BTC short from 97.2k. Stop 98.4. TP 94');
    eq(s.stopLoss, 98400); eq(s.takeProfits, [94000]);
  } },
  { name: 'plan: range separators "to", en dash, spaced hyphen', fn: () => {
    entry(plan('Long BTC 94k to 95k sl 93k'), 'zone', 94000, 95000);
    entry(plan('Long ETH 3,600 – 3,650 SL 3,500'), 'zone', 3600, 3650);
    entry(plan('Long ETH 3.6k-3.65k, SL 3.5k, TP 4k'), 'zone', 3600, 3650);
    entry(plan('Long $BTC 95.2k-95.8k SL 94.1k'), 'zone', 95200, 95800);
  } },
  { name: 'plan: exchange tickers and hashtags', fn: () => {
    eq(plan('BTCUSDT.P long 95k sl 94k').symbol, 'BTC');
    eq(plan('BTC-PERP short 97k sl 98k').symbol, 'BTC');
    const r = plan('Long #ETH entry 3600 stop loss 3500 tp 3800 swing');
    eq(r.symbol, 'ETH'); entry(r, 'limit', 3600, 3600); eq(r.stopLoss, 3500); eq(r.takeProfits, [3800]); eq(r.timeframe, 'swing');
  } },
];

tests.push(
  // -------------------------------------------------------------------- numbers that are not prices
  { name: 'plan: leverage forms are parsed and never used as prices', fn: () => {
    const a = plan('Long ETH 3600 lev 5 SL 3500 TP 3800'); eq(a.leverage, 5); entry(a, 'limit', 3600, 3600); eq(a.takeProfits, [3800]);
    eq(plan('Long BTC 95k SL 94k TP 97k, 5x leverage').leverage, 5);
    eq(plan('Short SOL 250 SL 260 TP 230 x20').leverage, 20);
    eq(plan('Long XRP 2.3 SL 2.2 TP 2.6 leverage: 25x').leverage, 25);
    eq(plan('Long BTC here SL 94k').leverage, null);
  } },
  { name: 'plan: timeframes', fn: () => {
    eq(plan('Long BTC 95k SL 94k TP 97k, 4h chart').timeframe, '4h');
    eq(plan('Long SOL 240 SL 230 TP 260 (scalp, 15m)').timeframe, '15m');
    eq(plan('ETH daily: long 3600 SL 3400').timeframe, '1d');
    eq(plan('H4 long BTC 95k sl 94k').timeframe, '4h');
    eq(plan('Scalp long BTC here sl 95k').timeframe, 'scalp');
  } },
  { name: 'plan: percentages are ignored', fn: () => {
    const r = plan('Long BTC 95k SL 94k TP 97k, risking 1% (2-3% move), 50% size');
    entry(r, 'limit', 95000, 95000); eq(r.stopLoss, 94000); eq(r.takeProfits, [97000]); noIssues(r);
  } },
  { name: 'plan: dates and clock times are ignored', fn: () => {
    const r = plan('Short BTC 97k SL 98k TP 94k on Nov 30 at 10:30, posted 11/28');
    entry(r, 'limit', 97000, 97000); eq(r.stopLoss, 98000); eq(r.takeProfits, [94000]); noIssues(r);
  } },
  { name: 'plan: handles and URLs are ignored', fn: () => {
    const r = plan('@trader2024 Long SOL 240 SL 230 TP 260 https://t.co/x9y8z7 via @Aleks_LUNAtic');
    eq(r.symbol, 'SOL'); entry(r, 'limit', 240, 240); eq(r.stopLoss, 230); eq(r.takeProfits, [260]); noIssues(r);
  } },
  { name: 'plan: ordinals and TP index labels are ignored', fn: () => {
    eq(plan('Long BTC 95k SL 94k. 1st target 97k, 2nd target 99k').takeProfits, [97000, 99000]);
    eq(plan('Long BTC 95k SL 94k TP 1: 97k TP 2: 99k').takeProfits, [97000, 99000]);
  } },
  { name: 'plan: position size quantities are not prices', fn: () => {
    const r = plan('Bought 0.5 BTC at 95k, SL 93k');
    entry(r, 'limit', 95000, 95000); eq(r.stopLoss, 93000);
  } },
  { name: 'plan: "stop 3720" is a stop loss even with open plans around', fn: () => {
    const r = A('Shorting ETH 3600-3650, stop 3720, targets 3450/3300', { openPlans: PLANS, author: 'Aleks_LUNAtic' });
    eq(r.kind, 'trade_plan'); eq(r.stopLoss, 3720); eq(r.update, null);
  } },
  { name: 'plan: "take profit 97k" is a target, not a partial close', fn: () => {
    const r = A('Long BTC from 95k take profit 97k sl 94k', { openPlans: PLANS, author: 'Aleks_LUNAtic' });
    eq(r.kind, 'trade_plan'); eq(r.takeProfits, [97000]); eq(r.stopLoss, 94000);
  } },
  { name: 'plan: prediction after "here" is not an entry', fn: () => {
    const r = plan('Long BTC here, could see 100k. SL 93k');
    entry(r, 'market', null, null); eq(r.stopLoss, 93000); lacksIssue(r, ISSUES.TENTATIVE);
  } },
  { name: 'plan: side inferred from levels is flagged', fn: () => {
    const r = plan('BTC 95k SL 94k TP 97k');
    eq(r.side, 'long'); hasIssue(r, ISSUES.SIDE);
  } },
  { name: 'plan: conditional invalidation sentence is not an update', fn: () => {
    const r = A('Short BTC 97k sl 98k tp 94k. If 99k breaks, setup is invalidated', { openPlans: PLANS, author: 'Aleks_LUNAtic' });
    eq(r.kind, 'trade_plan', why(r)); eq(r.side, 'short');
  } },

  { name: 'plan: "close below" is the invalidation level', fn: () => {
    const r = plan('Long BTC 95k. Daily close below 93k invalidates. TP 99k');
    entry(r, 'limit', 95000, 95000); eq(r.stopLoss, 93000); eq(r.takeProfits, [99000]); noIssues(r);
  } },
  { name: 'plan: future management instructions stay part of the new plan', fn: () => {
    for (const text of ['Long BTC 95k SL 94k TP 97k. Will move SL to BE at 96k', 'Long BTC 95k SL 94k TP1 97k (take 50% off there), TP2 99k']) {
      const r = A(text, { openPlans: PLANS, author: 'Aleks_LUNAtic' });
      eq(r.kind, 'trade_plan', `${text} -> ${why(r)}`); eq(r.stopLoss, 94000); eq(r.takeProfits[0], 97000);
    }
    eq(upd('Moved SL to 95k on my BTC long here').update.action, 'move_sl');
  } },

  // ------------------------------------------------------------------------------ plan validation
  { name: 'issue: entry more than 15% from market', fn: () => {
    hasIssue(plan('Long BTC 80k SL 79k TP 85k'), ISSUES.FAR);
    lacksIssue(plan('Long BTC 90k SL 89k TP 92k'), ISSUES.FAR);
  } },
  { name: 'issue: stop loss on the wrong side', fn: () => {
    hasIssue(plan('Long BTC 95k SL 96k TP 97k'), ISSUES.SL_SIDE);
    hasIssue(plan('Short ETH 3600 SL 3550 TP 3400'), ISSUES.SL_SIDE);
    hasIssue(plan('Long BTC 95k-96k SL 95.5k'), ISSUES.SL_SIDE);
  } },
  { name: 'issue: take profit on the wrong side', fn: () => {
    hasIssue(plan('Short ETH 3600 SL 3700 TP 3800'), ISSUES.TP_SIDE);
    hasIssue(plan('Long SOL 240 SL 230 TP 220'), ISSUES.TP_SIDE);
  } },
  { name: 'issue: very high leverage', fn: () => {
    const r = plan('Long BTC 95k SL 94k TP 97k 100x');
    eq(r.leverage, 100); hasIssue(r, ISSUES.LEVERAGE);
    lacksIssue(plan('Long BTC 95k SL 94k TP 97k 50x'), ISSUES.LEVERAGE);
  } },
  { name: 'issue: missing stop loss', fn: () => {
    const r = plan('Long BTC here');
    eq(r.issues, [ISSUES.NO_SL]); entry(r, 'market', null, null);
  } },
  { name: 'issue: unsupported asset', fn: () => {
    const r = plan('Long DOGE 0.40 SL 0.36 TP 0.48');
    eq(r.symbol, 'DOGE'); eq(r.supported, false); hasIssue(r, ISSUES.UNSUPPORTED); entry(r, 'limit', 0.4, 0.4);
    const custom = analyzeTweet('Long DOGE 0.40 SL 0.36 TP 0.48', { assets: ['btc', 'DOGE'] });
    eq(custom.supported, true); lacksIssue(custom, ISSUES.UNSUPPORTED);
    eq(analyzeTweet('Long SOL 240 SL 230', { assets: ['BTC'] }).supported, false);
  } },
  { name: 'issue: contradictory side words and multiple assets', fn: () => {
    const r = plan('Long BTC, short ETH here SL 3700');
    hasIssue(r, ISSUES.CONTRADICT); hasIssue(r, ISSUES.MULTI);
    ok(r.confidence < 0.6, 'low confidence');
  } },
  { name: 'issue: conditional and tentative plans', fn: () => {
    const c = plan('If 95k holds, long BTC with SL 94k');
    hasIssue(c, ISSUES.CONDITIONAL); entry(c, 'limit', 95000, 95000);
    notPlan("If BTC reclaims 100k I'll long");
    hasIssue(plan('Might long BTC here, SL 93k'), ISSUES.TENTATIVE);
    notPlan('I might long BTC here');
  } },
  { name: 'assets: ambiguous lower-case tickers are ignored', fn: () => {
    const r = plan('link in bio, long btc here sl 93k');
    eq(r.symbol, 'BTC'); lacksIssue(r, ISSUES.MULTI);
    const l = plan('LINK long 14.2 sl 13.5');
    eq(l.symbol, 'LINK'); eq(l.supported, false);
    eq(notPlan('a ton of hype near the top').symbol, null);
  } },

  // ------------------------------------------------------------------------------------ commentary
  { name: 'commentary: GM', fn: () => { const r = notPlan('GM'); eq(r.kind, 'irrelevant'); eq(r.symbol, null); eq(r.sentiment, 0); } },
  { name: 'commentary: BTC looking strong today', fn: () => {
    const r = notPlan('BTC looking strong today');
    eq(r.kind, 'commentary'); eq(r.symbol, 'BTC'); eq(r.side, null); eq(r.entry, null); ok(r.sentiment > 0.2 && r.sentimentBySymbol.BTC > 0.2, 'bullish'); eq(r.issues, []);
  } },
  { name: "commentary: Long term I'm very bullish on ETH", fn: () => {
    const r = notPlan("Long term I'm very bullish on ETH");
    eq(r.kind, 'commentary'); eq(r.symbol, 'ETH'); eq(r.side, null); ok(r.sentiment > 0.5, `sentiment ${r.sentiment}`);
  } },
  { name: 'commentary: Would you long BTC here?', fn: () => { const r = notPlan('Would you long BTC here?'); eq(r.kind, 'commentary'); eq(r.update, null); } },
  { name: 'commentary: If BTC loses 90k, we probably see 85k', fn: () => {
    const r = notPlan('If BTC loses 90k, we probably see 85k');
    eq(r.kind, 'commentary'); ok(r.sentiment < -0.2 && r.sentimentBySymbol.BTC < -0.2, `bearish ${r.sentiment}`);
    ok(analyzeTweet('If BTC loses 90k, we probably see 85k', {}).sentiment < 0, 'bearish without prices');
  } },
  { name: 'commentary: Not financial advice but SOL ecosystem is booming', fn: () => {
    const r = notPlan('Not financial advice but SOL ecosystem is booming');
    eq(r.kind, 'commentary'); eq(r.symbol, 'SOL'); ok(r.sentimentBySymbol.SOL > 0.2, 'bullish SOL');
  } },
  { name: 'commentary: retweets are never plans', fn: () => {
    eq(notPlan('RT @Aleks_LUNAtic: Long BTC here, SL 93.5k, TP 97k').kind, 'commentary');
    eq(notPlan('Retweeted: Short ETH 3600 SL 3700 TP 3400').kind, 'commentary');
  } },
  { name: 'commentary: price predictions without an entry', fn: () => {
    ok(notPlan('BTC to 100k 🚀').sentiment > 0.2, 'bullish prediction');
    notPlan('ETH 5k soon');
    notPlan('SOL target 300 this cycle');
    ok(notPlan('XRP heading to 1.5 next').sentiment < 0, 'below current price is bearish');
  } },
  { name: 'commentary: memes still get sentiment', fn: () => {
    const m = notPlan('🚀🚀🚀 wen lambo');
    eq(m.kind, 'commentary'); ok(m.sentiment > 0.3, 'rockets are bullish');
    ok(notPlan('ngmi 💀📉').sentiment < -0.3, 'bearish meme');
  } },
  { name: 'commentary: negated side words', fn: () => {
    const r = notPlan('Not longing here, BTC looks weak');
    ok(r.sentiment < 0, 'bearish'); ok(r.reasons.some((x) => /negated/.test(x)), 'reason mentions negation');
    notPlan("I wouldn't short ETH here");
  } },
  { name: 'commentary: bare side word without levels; executed past tense is a plan', fn: () => {
    notPlan('Long BTC');
    notPlan('Sold my BTC');
    eq(plan('Longed BTC').issues, [ISSUES.NO_SL]);
  } },
  { name: 'commentary: per-symbol sentiment', fn: () => {
    const r = notPlan('BTC looks strong. ETH looks weak.');
    ok(r.sentimentBySymbol.BTC > 0.2, 'BTC bullish'); ok(r.sentimentBySymbol.ETH < -0.2, 'ETH bearish');
    eq(Object.keys(r.sentimentBySymbol).sort(), ['BTC', 'ETH']);
  } },
);

tests.push(
  // --------------------------------------------------------------------------------------- updates
  { name: 'update: Cancel that (reply to plan tweet)', fn: () => {
    const r = upd('Cancel that', { inReplyToId: 't1' });
    eq(r.update, { action: 'cancel', value: null, percent: null, targetPlanId: 'a' }); eq(r.symbol, 'BTC'); eq(r.side, 'long'); noIssues(r);
    ok(r.confidence >= 0.8, 'confident'); eq(r.summary, 'UPDATE BTC: cancel order (plan a)');
  } },
  { name: 'update: Cancel the BTC order -> most recent open BTC plan of the author', fn: () => {
    const r = upd('Cancel the BTC order');
    eq(r.update.action, 'cancel'); eq(r.update.targetPlanId, 'c'); eq(r.symbol, 'BTC'); eq(r.entry, null);
  } },
  { name: 'update: Stop -> cancel only when an open plan exists', fn: () => {
    const r = upd('Stop', { openPlans: ONE_PLAN });
    eq(r.update.action, 'cancel'); eq(r.update.targetPlanId, 'a');
    eq(upd('STOP!', { openPlans: PLANS, author: 'blockchainedbb' }).update.targetPlanId, 'e');
    eq(notPlan('Stop', { openPlans: [], author: 'Aleks_LUNAtic' }).kind, 'commentary');
    eq(notPlan('Stop', { openPlans: PLANS, author: 'someone_else' }).kind, 'commentary');
  } },
  { name: 'update: Closed the ETH long', fn: () => {
    const r = upd('Closed the ETH long');
    eq(r.update.action, 'close'); eq(r.update.targetPlanId, 'b'); eq(r.symbol, 'ETH'); eq(r.side, 'long');
    eq(upd('Closed the ETH long at 3,700').update.value, 3700);
  } },
  { name: 'update: Stopped out', fn: () => {
    const r = upd('Stopped out', { inReplyToId: 't2' });
    eq(r.update.action, 'sl_hit'); eq(r.update.targetPlanId, 'b');
  } },
  { name: 'update: Move SL to entry / SL to BE -> breakeven', fn: () => {
    const a = upd('Move SL to entry', { inReplyToId: 't1' });
    eq(a.update.action, 'breakeven'); eq(a.update.targetPlanId, 'a'); eq(a.update.value, null);
    const b = upd('SL to BE', { openPlans: ONE_PLAN });
    eq(b.update.action, 'breakeven'); eq(b.update.targetPlanId, 'a');
  } },
  { name: 'update: Moving stop to 95.5k / Raise stop to 96k', fn: () => {
    const a = upd('Moving stop to 95.5k', { inReplyToId: 't1' });
    eq(a.update, { action: 'move_sl', value: 95500, percent: null, targetPlanId: 'a' }); eq(a.summary, 'UPDATE BTC: move stop to 95,500 (plan a)');
    const b = upd('Raise stop to 96k', { openPlans: ONE_PLAN });
    eq(b.update.action, 'move_sl'); eq(b.update.value, 96000);
  } },
  { name: 'update: stop value without thousands is scaled', fn: () => {
    eq(upd('Moving stop to 96', { inReplyToId: 't1' }).update.value, 96000);
    eq(analyzeTweet('Moving stop to 96', { openPlans: ONE_PLAN }).update.value, 96000);
  } },
  { name: 'update: TP1 hit, taking 50% off', fn: () => {
    const r = upd('TP1 hit, taking 50% off', { openPlans: ONE_PLAN });
    eq(r.update, { action: 'partial_close', value: null, percent: 50, targetPlanId: 'a' }); noIssues(r);
  } },
  { name: 'update: Take half profit here', fn: () => {
    const r = upd('Take half profit here', { openPlans: ONE_PLAN });
    eq(r.update.action, 'partial_close'); eq(r.update.percent, 50);
  } },
  { name: 'update: Trail stop', fn: () => { const r = upd('Trail stop', { openPlans: ONE_PLAN }); eq(r.update.action, 'move_sl'); eq(r.update.value, null); } },
  { name: 'update: Adding more here', fn: () => { const r = upd('Adding more here', { openPlans: ONE_PLAN }); eq(r.update.action, 'add'); eq(r.update.targetPlanId, 'a'); } },
  { name: 'update: New TP 102k', fn: () => { const r = upd('New TP 102k', { openPlans: ONE_PLAN }); eq(r.update.action, 'move_tp'); eq(r.update.value, 102000); } },
  { name: 'update: Holding', fn: () => {
    eq(upd('Holding', { openPlans: ONE_PLAN }).update.action, 'hold');
    eq(notPlan('Holding', { openPlans: [] }).kind, 'commentary');
  } },
  { name: 'update: Invalidated, out', fn: () => { const r = upd('Invalidated, out', { openPlans: ONE_PLAN }); eq(r.update.action, 'close'); eq(r.update.targetPlanId, 'a'); } },
  { name: 'update: TP hit without a percentage', fn: () => { eq(upd('TP1 hit ✅', { openPlans: ONE_PLAN }).update.action, 'tp_hit'); } },
  { name: 'update: sold my bag closes an open plan', fn: () => { eq(upd('Sold my BTC', { openPlans: ONE_PLAN }).update.action, 'close'); } },
  { name: 'update: reply target beats author and symbol rules', fn: () => {
    const r = upd('Moving stop to 95.5k', { inReplyToId: 't1', author: 'blockchainedbb' });
    eq(r.update.targetPlanId, 'a'); ok(r.reasons.some((x) => /reply/.test(x)), 'reason mentions reply');
  } },
  { name: 'update: ambiguous target -> null + issue', fn: () => {
    const r = upd('Cancel that');
    eq(r.update.targetPlanId, null); hasIssue(r, ISSUES.TARGET); ok(r.confidence < 0.7, 'lower confidence');
  } },
  { name: 'update: closed plans and other authors are ignored', fn: () => {
    const r = upd('SOL stopped out');
    eq(r.update.targetPlanId, null); hasIssue(r, ISSUES.NO_PLAN); eq(r.symbol, 'SOL');
    eq(upd('Cancel that', { author: '@BlockchainedBB' }).update.targetPlanId, 'e');
    eq(upd('Cancel the order', { openPlans: [{ ...PLANS[0], status: 'cancelled' }, PLANS[2]] }).update.targetPlanId, 'c');
  } },
  { name: 'update: strong update without any open plan is still reported', fn: () => {
    const r = A('Stopped out', { openPlans: [] });
    eq(r.kind, 'update'); eq(r.update.targetPlanId, null); hasIssue(r, ISSUES.NO_PLAN);
  } },
  { name: 'update: several actions in one tweet are flagged', fn: () => {
    const r = upd('Closed half, moved SL to entry', { openPlans: ONE_PLAN });
    eq(r.update.action, 'partial_close'); eq(r.update.percent, 50); hasIssue(r, ISSUES.MULTI_ACTION);
  } },
  { name: 'update: "adding" with full levels and no open plan is a new plan', fn: () => {
    const r = A('Adding a BTC long here, SL 93k', { openPlans: [] });
    eq(r.kind, 'trade_plan', why(r)); eq(r.stopLoss, 93000);
  } },

  // ------------------------------------------------------------------------------------ robustness
  { name: 'robust: empty and non-string input never throws', fn: () => {
    for (const v of ['', '   ', null, undefined, 12345, {}, [], true, NaN]) {
      const r = analyzeTweet(v);
      shapeOk(r, String(v));
    }
    eq(analyzeTweet('').kind, 'irrelevant'); eq(analyzeTweet(null).kind, 'irrelevant');
  } },
  { name: 'robust: emojis, Hindi and URLs', fn: () => {
    eq(analyzeTweet('आज बाजार बहुत अच्छा है').kind, 'irrelevant');
    eq(analyzeTweet('https://t.co/abc123').kind, 'irrelevant');
    for (const t of ['🚀', '😂😂😂', '👉 https://t.co/x', 'बिटकॉइन 🚀 BTC']) shapeOk(analyzeTweet(t), t);
  } },
  { name: 'robust: malformed context', fn: () => {
    for (const ctx of [null, 'x', 42, { openPlans: 'nope', prices: 'bad', assets: 'BTC' }, { openPlans: [null, 1, {}], prices: { BTC: 'abc' } }, { inReplyToId: {} }]) {
      shapeOk(analyzeTweet('Long BTC 95k SL 94k TP 97k', ctx), JSON.stringify(ctx));
      shapeOk(analyzeTweet('Cancel that', ctx), 'cancel');
    }
  } },
  { name: 'robust: long and random text', fn: () => {
    shapeOk(analyzeTweet('Long BTC 95k SL 94k '.repeat(800)), 'long');
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const alphabet = 'abc xyz BTC ETH sol $ # @ 0123456789 . , - – / k K m % x : ; | ? ! \n long short sl tp stop 🚀 ₹ é';
    for (let i = 0; i < 200; i++) {
      let s = '';
      const n = Math.floor(rnd() * 60);
      for (let j = 0; j < n; j++) s += alphabet[Math.floor(rnd() * alphabet.length)];
      shapeOk(analyzeTweet(s, { prices: PRICES, openPlans: PLANS, author: 'Aleks_LUNAtic' }), JSON.stringify(s));
    }
  } },

  // ---------------------------------------------------------------------------------- validatePlan
  { name: 'validatePlan: valid long and short', fn: () => {
    eq(validatePlan({ side: 'long', entry: { type: 'zone', low: 95000, high: 95800 }, stopLoss: 93900, takeProfits: [97000, 99000], leverage: 10 }, 95500), []);
    eq(validatePlan({ side: 'short', entry: { type: 'limit', low: 3600, high: 3600 }, stopLoss: 3720, takeProfits: [3450] }, 3620), []);
  } },
  { name: 'validatePlan: missing fields', fn: () => {
    eq(validatePlan({ side: 'long', entry: null, stopLoss: null, takeProfits: [] }), [ISSUES.NO_ENTRY, ISSUES.NO_SL]);
    ok(validatePlan({ entry: { type: 'market' }, stopLoss: 1 }).includes(ISSUES.SIDE), 'side');
    eq(validatePlan({ side: 'long', entry: { type: 'market', low: null, high: null }, stopLoss: 93000 }), []);
  } },
  { name: 'validatePlan: market entry checked against current price', fn: () => {
    const p = { side: 'long', entry: { type: 'market', low: null, high: null }, stopLoss: 96000, takeProfits: [94000] };
    eq(validatePlan(p, 95500), [ISSUES.SL_SIDE, ISSUES.TP_SIDE]);
    eq(validatePlan(p), []);
  } },
  { name: 'validatePlan: zone, distance, leverage, far stop', fn: () => {
    const base = { side: 'short', entry: { type: 'zone', low: 3600, high: 3650 }, stopLoss: 3720 };
    eq(validatePlan({ ...base, takeProfits: [3620] }, 3620), [ISSUES.TP_SIDE]);
    eq(validatePlan({ ...base, takeProfits: [3400] }, 3000), [ISSUES.FAR]);
    eq(validatePlan({ ...base, leverage: 75 }), [ISSUES.LEVERAGE]);
    eq(validatePlan({ ...base, leverage: 50 }), []);
    eq(validatePlan({ side: 'long', entry: { type: 'limit', low: 95000, high: 95000 }, stopLoss: 93.9 }), [ISSUES.SL_FAR]);
    eq(validatePlan({ side: 'long', entry: { type: 'zone', low: 95800, high: 95000 }, stopLoss: 95400 }), [ISSUES.SL_SIDE]);
  } },
  { name: 'validatePlan: garbage input', fn: () => {
    for (const v of [null, undefined, 'plan', 42, []]) ok(Array.isArray(validatePlan(v)) && validatePlan(v).length > 0, String(v));
    ok(Array.isArray(validatePlan({ side: 'long', entry: { type: 'limit', low: 'x', high: {} }, stopLoss: 'y', takeProfits: 'z' }, 'p')), 'odd fields');
  } },

  // ------------------------------------------------------------------------------- buildLlmRequest
  { name: 'buildLlmRequest: shape and schema', fn: () => {
    const { system, user, schema } = buildLlmRequest('Long BTC here', { prices: PRICES });
    ok(typeof system === 'string' && system.length > 300, 'system'); ok(typeof user === 'string' && user.includes('Long BTC here'), 'user');
    eq(schema.type, 'object');
    for (const k of ['kind', 'symbol', 'side', 'entry', 'stopLoss', 'takeProfits', 'leverage', 'timeframe', 'update', 'sentiment', 'confidence', 'summary']) {
      ok(schema.properties[k], `property ${k}`); ok(schema.required.includes(k), `required ${k}`);
    }
    eq(schema.properties.kind.enum, KINDS); eq(schema.properties.update.properties.action.enum, UPDATE_ACTIONS);
    eq(schema.properties.entry.properties.type.enum, ['market', 'limit', 'zone']);
    ok(JSON.parse(JSON.stringify(schema)).properties.side, 'serialisable');
  } },
  { name: 'buildLlmRequest: system prompt explains assets, rules and update resolution', fn: () => {
    const { system } = buildLlmRequest('x', { assets: ['BTC', 'ETH'] });
    ok(system.includes('BTC, ETH'), 'assets'); ok(/conservative/i.test(system), 'conservative');
    ok(/targetPlanId/.test(system) && /in-reply-to/i.test(system), 'update resolution'); ok(/commentary/.test(system), 'kinds');
  } },
  { name: 'buildLlmRequest: user message carries context compactly', fn: () => {
    const { user } = buildLlmRequest('Cancel that', { author: '@Aleks_LUNAtic', openPlans: PLANS, prices: PRICES, inReplyToId: 't1', quotedText: 'Long BTC 95k' });
    for (const s of ['@aleks_lunatic', 'In reply to tweet id: t1', 'BTC=95500', 'XRP=2.3', 'Long BTC 95k', '- a | BTC long', '- e | XRP short']) ok(user.includes(s), `contains ${s}`);
    ok(!user.includes('- d |'), 'closed plan omitted');
  } },
  { name: 'buildLlmRequest: tolerates missing context', fn: () => {
    for (const ctx of [undefined, null, 'x', { openPlans: 'x', prices: 5 }]) {
      const r = buildLlmRequest(null, ctx);
      ok(r.user.includes('Open plans: none') && r.user.includes('Current prices: unknown'), JSON.stringify(ctx));
    }
  } },

  // ---------------------------------------------------------------------------------- mergeWithLlm
  { name: 'mergeWithLlm: tolerates null / garbage', fn: () => {
    const det = A('Long BTC here, SL 93.5k, TP 97k / 99k');
    for (const llm of [null, undefined, 'lol not json', '{bad json', 42, [], ['x'], true]) {
      const m = mergeWithLlm(det, llm, { prices: PRICES });
      eq(m.kind, 'trade_plan'); eq(m.stopLoss, 93500); eq(m.confidence, det.confidence); shapeOk(m, String(llm));
    }
    shapeOk(mergeWithLlm(null, null), 'null det'); shapeOk(mergeWithLlm('x', { kind: 'trade_plan' }, 'ctx'), 'odd det');
  } },
  { name: 'mergeWithLlm: fills missing fields from a fenced JSON string', fn: () => {
    const det = A('Long BTC here', { prices: PRICES });
    hasIssue(det, ISSUES.NO_SL);
    const llm = '```json\n{"kind":"trade_plan","symbol":"BTC","side":"long","entry":{"type":"market","low":null,"high":null},"stopLoss":93500,"takeProfits":[99000,97000],"leverage":5,"timeframe":"1h","update":null,"sentiment":0.7,"confidence":0.9,"summary":"x"}\n```';
    const m = mergeWithLlm(det, llm, { prices: PRICES });
    eq(m.stopLoss, 93500); eq(m.takeProfits, [97000, 99000]); eq(m.leverage, 5); eq(m.timeframe, '1h'); eq(m.issues, []);
    near(m.sentiment, 0.7, 1e-9); ok(m.confidence > det.confidence, 'agreement raises confidence');
    eq(m.summary, 'LONG BTC @ market · SL 93,500 · TP 97,000 / 99,000 · 5x · 1h');
  } },
  { name: 'mergeWithLlm: kind disagreement lowers confidence and is an issue', fn: () => {
    const det = A('Long BTC here, SL 93.5k, TP 97k / 99k');
    const m = mergeWithLlm(det, { kind: 'commentary', symbol: 'BTC', side: null, sentiment: 0.4, confidence: 0.9 }, { prices: PRICES });
    eq(m.kind, 'commentary'); hasIssue(m, ISSUES.DISAGREE); ok(m.confidence <= 0.5, `confidence ${m.confidence}`);
    eq(m.entry, null); eq(m.stopLoss, null); eq(m.takeProfits, []);
  } },
  { name: 'mergeWithLlm: side disagreement is an issue', fn: () => {
    const det = A('Long BTC 95k SL 94k TP 97k');
    const m = mergeWithLlm(det, { kind: 'trade_plan', symbol: 'BTC', side: 'short', confidence: 0.8 }, { prices: PRICES });
    hasIssue(m, ISSUES.DISAGREE); ok(m.confidence < det.confidence, 'lower'); ok(m.issues.length >= 2, 'validation re-run flags the flipped side');
  } },
  { name: 'mergeWithLlm: implausible LLM numbers are rejected', fn: () => {
    const det = A('Long BTC 95k SL 94k TP 97k');
    const m = mergeWithLlm(det, { kind: 'trade_plan', symbol: 'BTC', side: 'long', entry: { type: 'limit', low: 9.5, high: 9.5 }, stopLoss: 9, takeProfits: [10], confidence: 0.95 }, { prices: PRICES });
    entry(m, 'limit', 95000, 95000); eq(m.stopLoss, 94000); eq(m.takeProfits, [97000]); ok(m.confidence <= det.confidence, 'not raised');
  } },
  { name: 'mergeWithLlm: LLM plan without symbol or side is not accepted', fn: () => {
    const det = A('BTC looking strong today');
    const m = mergeWithLlm(det, { kind: 'trade_plan', symbol: null, side: null, confidence: 0.9 }, { prices: PRICES });
    eq(m.kind, 'commentary'); hasIssue(m, ISSUES.DISAGREE);
  } },
  { name: 'mergeWithLlm: update target ids are validated against open plans', fn: () => {
    const ctx = { prices: PRICES, openPlans: PLANS, author: 'Aleks_LUNAtic' };
    const det = A('Cancel that', ctx);
    hasIssue(det, ISSUES.TARGET);
    const bad = mergeWithLlm(det, { kind: 'update', update: { action: 'cancel', value: null, percent: null, targetPlanId: 'zzz' }, confidence: 0.9 }, ctx);
    eq(bad.update.targetPlanId, null); hasIssue(bad, ISSUES.TARGET);
    const good = mergeWithLlm(det, { kind: 'update', update: { action: 'cancel', value: null, percent: null, targetPlanId: 'c' }, confidence: 0.9 }, ctx);
    eq(good.update.targetPlanId, 'c'); eq(good.issues, []); eq(good.symbol, 'BTC'); eq(good.summary, 'UPDATE BTC: cancel order (plan c)');
    const other = mergeWithLlm(det, { kind: 'update', update: { action: 'close', value: null, percent: null, targetPlanId: 'c' } }, ctx);
    hasIssue(other, ISSUES.DISAGREE);
  } },
);

export default { name: 'trade-analyzer', tests };
