// Proactive, risk-first trading suggestions for Artha Trade, computed from the assistant context
// (positions, P&L, settings, markets, news mood, stats, alerts). Pure: browser + Node, no I/O.
//
//   suggestTrade(context) → [{ id, tone: 'good'|'warn'|'bad'|'info', title, body, prompt }]
//
// At most 6, most important first: sorted by severity, then id, so the order is deterministic.
// `prompt` is a natural follow-up question the user can send to the AI. A rule only fires when
// the context has the data it needs, and ideas are framed as scenarios, never "buy" calls.
// Units: prices and P&L in USD; markets[asset].funding is Delta's funding rate in % per 8h
// (0.01 = 0.01%); dailyLossLimitPct, riskPct and atrPct are percentages; win rates are 0…1
// fractions (percentages above 1 are accepted too); mood scores run from −1 to 1.

export const MAX_SUGGESTIONS = 6;
export const FUNDING_ALERT_PCT = 0.03;
const MOOD_ALERT = 0.3;
const NEAR_STOP_R = 0.3;
const DAILY_LOSS_WARN = 0.7;
const MAX_EXPOSURE = 3;
const SOURCE_MIN_TRADES = 8;
const SOURCE_MIN_WIN_RATE = 0.35;
const STRONG_LEAN = 6 / 9;
const RECENT_ALERT_MIN = 60;
const OPTION_ASSETS = new Set(['BTC', 'ETH']);

// Higher = more important. A daily loss limit that is already hit outranks everything (100).
const SEVERITY = {
  'no-stop': 95, 'daily-loss': 90, 'near-stop': 85, 'big-move': 80, exposure: 75, mood: 70,
  breakeven: 65, 'kill-switch': 60, mistake: 55, funding: 50, source: 45, hedge: 30, setup: 20,
};

const MINUS = '\u2212';
const ASSET_WORDS = {
  BTC: /\b(btc|bitcoin|xbt)\b/i,
  ETH: /\b(eth|ether|ethereum)\b/i,
  XRP: /\b(xrp|ripple)\b/i,
  SOL: /\b(sol|solana)\b/i,
};
const BIG_MOVE_WORDS = /\b(spik\w*|dump\w*|pump\w*|surg\w*|plung\w*|crash\w*|tank\w*|soar\w*|jump\w*|rall(y|ied|ies)|wick\w*|breakout|breakdown|liquidat\w*|big move|sharp\w*|volatil\w*)/i;
const MOVE_CONTEXT = /\b(up|down|moved?|moves|moving|fell|fall|drop\w*|rose|in \d+\s*(m|min|mins|minutes|h|hr|hours?))\b/i;

// ---------------------------------------------------------------- shared helpers (also used by the offline assistant)

/** Finite number or null. Accepts numeric strings such as '95,000' or '$2.15'; null/''/booleans → null. */
export function toNum(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string' || !v.trim()) return null;
  const n = Number(v.replace(/[,\s$₹%]/g, '').replace(MINUS, '-'));
  return Number.isFinite(n) ? n : null;
}

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const group3 = (digits) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** usd(1234.5) → '$1,234.50'; usd(-12, { sign: true }) → '−$12.00'; usd(5, { sign: true }) → '+$5.00' */
export function usd(v, { sign = false, dp = 2 } = {}) {
  const n = toNum(v) || 0;
  const fixed = Math.abs(n).toFixed(dp);
  const [int, dec] = fixed.split('.');
  const body = `$${group3(int)}${dec ? `.${dec}` : ''}`;
  const zero = Number(fixed) === 0;
  if (n < 0 && !zero) return MINUS + body;
  return sign && n > 0 && !zero ? `+${body}` : body;
}

/** Price with sensible precision: 4 decimals under $10 (XRP), 2 otherwise. */
export function px(v) {
  const n = toNum(v);
  if (n == null) return '—';
  return usd(n, { dp: Math.abs(n) < 10 ? 4 : 2 });
}

export const signed = (n, dp = 2) => `${n > 0 ? '+' : n < 0 ? MINUS : ''}${Math.abs(n).toFixed(dp)}`;
export const fmtR = (r) => `${signed(r, 1)}R`;
export const fmtFunding = (f) => `${signed(f, 4)}%`;
const pct = (ratio, dp = 0) => `${ratio < 0 ? MINUS : ''}${Math.abs(ratio * 100).toFixed(dp)}%`;

/** Win rates may arrive as 0.56 or 56. */
export function rate(v) {
  const n = toNum(v);
  return n == null ? null : n > 1 ? n / 100 : n;
}

export function cleanAsset(v) {
  return String(v || '').toUpperCase().replace(/USDT?$|USD$/, '').replace(/[^A-Z0-9]/g, '').slice(0, 10);
}

/** Regex that finds an asset in free text (tickers and common names). */
export function assetPattern(asset) {
  return ASSET_WORDS[asset] || new RegExp(`\\b${asset}\\b`, 'i');
}

/** '7/9' → { n: 7, d: 9 }; a bare number counts out of 9. */
export function parseScore(v) {
  if (typeof v === 'number' && Number.isFinite(v)) return { n: v, d: 9 };
  const m = /(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)/.exec(String(v ?? ''));
  if (!m || !(Number(m[2]) > 0)) return null;
  return { n: Number(m[1]), d: Number(m[2]) };
}

/** '8m' / '5 min ago' / '2h' / 'just now' → minutes (null when unknown). */
export function agoMinutes(ago) {
  if (typeof ago === 'number' && Number.isFinite(ago)) return ago;
  const s = String(ago || '').toLowerCase();
  if (/just now|^\s*now\s*$/.test(s)) return 0;
  const m = /(\d+(?:\.\d+)?)\s*(s|sec|m|min|h|hr|hour|d|day)/.exec(s);
  if (!m) return null;
  const v = Number(m[1]);
  return { s: v / 60, m: v, h: v * 60, d: v * 1440 }[m[2][0]];
}

/** Normalises one context position; computes R when the context doesn't carry it. */
export function normalizePosition(p) {
  const o = obj(p);
  const s = String(o.side || '').toLowerCase();
  const side = s === 'long' || s === 'buy' ? 'long' : s === 'short' || s === 'sell' ? 'short' : null;
  const asset = cleanAsset(o.asset || o.symbol);
  const entry = toNum(o.entry);
  const mark = toNum(o.mark) ?? entry;
  const stop = toNum(o.stop);
  const size = toNum(o.size);
  const stopLosing = stop != null && entry != null && (side === 'long' ? stop < entry : side === 'short' ? stop > entry : false);
  const riskPx = stopLosing ? Math.abs(entry - stop) : null;
  let r = toNum(o.rMultiple);
  if (r == null && riskPx && mark != null) r = ((mark - entry) * (side === 'short' ? -1 : 1)) / riskPx;
  const notional = toNum(o.notional) ?? (size != null && mark != null ? Math.abs(size * mark) : null);
  return {
    id: String(o.id ?? `${asset}-${side}`), asset, side, entry, mark, stop, size, riskPx, stopLosing, r, notional,
    upnl: toNum(o.upnl), leverage: toNum(o.leverage), hedge: typeof o.hedge === 'string' || o.hedge ? o.hedge : null,
    source: typeof o.source === 'string' ? o.source : null,
    targets: (Array.isArray(o.targets) ? o.targets : []).map(toNum).filter((x) => x != null),
  };
}

/**
 * Plain-words scenario for the selected chart's technical lean, with an invalidation level
 * (200-EMA when it sits on the right side of price, otherwise 1.5× ATR). Null when the lean is mixed.
 */
export function describeSetup(selected, { price, riskPct } = {}) {
  const s = obj(selected);
  const asset = cleanAsset(s.asset);
  const lean = String(s.lean || '').toLowerCase();
  if (!asset || (lean !== 'bullish' && lean !== 'bearish')) return null;
  const bull = lean === 'bullish';
  const p = toNum(s.price) ?? toNum(price);
  const ema = toNum(s.ema200);
  const atrPct = toNum(s.atrPct);
  const rsi = toNum(s.rsi);
  let level = null;
  let hold = `the Supertrend stays ${bull ? 'up' : 'down'}`;
  if (p != null && ema != null && (bull ? ema < p : ema > p)) {
    level = ema;
    hold = `price stays ${bull ? 'above' : 'below'} the 200-EMA (${px(ema)})`;
  } else if (p != null && atrPct > 0) {
    level = p * (1 + ((bull ? -1.5 : 1.5) * atrPct) / 100);
    hold = `price holds ${bull ? 'above' : 'below'} ${px(level)} (1.5× ATR from here)`;
  }
  const parts = [`Scenario, not a signal: the ${lean} case holds while ${hold}.`];
  if (level != null) parts.push(`A close ${bull ? 'below' : 'above'} ${px(level)} invalidates it.`);
  if (rsi != null && (bull ? rsi >= 70 : rsi <= 30)) parts.push(`RSI ${Math.round(rsi)} is stretched, so chasing here is riskier.`);
  const risk = toNum(riskPct);
  parts.push(`Size any trade so its stop risks ${risk > 0 ? `no more than ${risk}%` : 'a small, fixed share'} of equity.`);
  return { asset, lean, score: parseScore(bull ? s.longScore : s.shortScore), level, text: parts.join(' ') };
}

// ---------------------------------------------------------------- rules

const label = (p) => `${p.asset} ${p.side}`;
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function make(kind, key, tone, title, body, prompt, sev = SEVERITY[kind]) {
  return { id: key ? `${kind}-${key}` : kind, sev, tone, title, body, prompt };
}

function noStopRule(p, c) {
  if (p.stop != null) return null;
  const risk = toNum(c.riskPct);
  return make('no-stop', p.id, 'bad', `${label(p)} has no stop`,
    `There's no exit if this idea is wrong${p.leverage ? `, and it runs at ${p.leverage}x` : ''}. Add a stop at the level that invalidates the trade${risk > 0 ? ` and keep the loss there to about ${risk}% of equity` : ''}.`,
    `Where should the stop go on my ${label(p)}${p.entry != null ? ` from ${px(p.entry)}` : ''}?`);
}

function breakevenRule(p) {
  if (p.r == null || p.r < 1 || !p.stopLosing) return null;
  return make('breakeven', p.id, 'good', `Protect your ${label(p)} profit`,
    `It's ${fmtR(p.r)} in profit${p.upnl != null ? ` (${usd(p.upnl, { sign: true })})` : ''}. Moving the stop from ${px(p.stop)} to your entry at ${px(p.entry)} means a reversal can no longer turn it into a loss (fees aside).`,
    `My ${label(p)} is ${fmtR(p.r)} — should I move the stop to breakeven at ${px(p.entry)}?`);
}

function nearStopRule(p) {
  if (!p.stopLosing || !p.riskPx || p.mark == null) return null;
  const dist = p.side === 'long' ? p.mark - p.stop : p.stop - p.mark;
  if (dist > NEAR_STOP_R * p.riskPx) return null;
  const body = dist <= 0
    ? `The mark (${px(p.mark)}) is already through the stop at ${px(p.stop)} — check that the stop order is live.`
    : `The mark (${px(p.mark)}) is only ${(dist / p.riskPx).toFixed(2)}R from the stop at ${px(p.stop)}. Let the stop do its job; widening it only adds risk.`;
  return make('near-stop', p.id, 'warn', `${label(p)} is close to its stop`, body,
    `My ${label(p)} is near its stop at ${px(p.stop)}. What are my options?`);
}

function hedgeRule(p, c) {
  if (obj(c.hedge).enabled !== false || p.hedge || !OPTION_ASSETS.has(p.asset)) return null;
  const opt = p.side === 'long' ? 'put' : 'call';
  return make('hedge', p.id, 'info', `Consider protecting your ${label(p)}`,
    `Options protection is off and this position has no hedge. A ${opt} near your stop caps the damage from a sudden gap for a known premium (Options → Protect).`,
    `Should I hedge my ${label(p)} with a ${opt}, and what would it cost?`);
}

function fundingRule(p, c, notional) {
  const f = toNum(obj(obj(c.markets)[p.asset]).funding);
  if (f == null || !(p.side === 'long' ? f > FUNDING_ALERT_PCT : f < -FUNDING_ALERT_PCT)) return null;
  const cost = notional > 0 ? ` On ${usd(notional)} that is about ${usd((notional * Math.abs(f)) / 100)} every 8 hours.` : '';
  return make('funding', p.asset, 'info', `Funding is working against your ${label(p)}`,
    `${p.asset} funding is ${fmtFunding(f)} per 8h and ${p.side}s pay it.${cost} It adds up on trades held for days.`,
    `${p.asset} funding is ${fmtFunding(f)} — how much is it costing my ${p.side}, and does it matter?`);
}

function moodRule(p, c) {
  const m = obj(obj(obj(c.mood).byAsset)[p.asset]);
  const score = toNum(m.score);
  if (score == null || !(p.side === 'long' ? score <= -MOOD_ALERT : score >= MOOD_ALERT)) return null;
  const count = toNum(m.count);
  const word = typeof m.label === 'string' && m.label ? m.label : score < 0 ? 'bearish' : 'bullish';
  return make('mood', p.asset, 'warn', `News mood is against your ${label(p)}`,
    `${p.asset} sentiment is ${word} (${signed(score, 2)}${count ? ` from ${count} items` : ''}). ${p.stop != null ? `Make sure the stop at ${px(p.stop)} still marks where the idea is wrong` : 'Set a stop'}, and consider reducing size.`,
    `How could the latest ${p.asset} news affect my ${p.side}?`);
}

function isBigMove(msg) {
  if (BIG_MOVE_WORDS.test(msg)) return true;
  const moves = [...msg.matchAll(/([+\-−]?\d+(?:\.\d+)?)\s*%/g)].map((m) => Math.abs(toNum(m[1]) || 0));
  return moves.some((x) => x >= 2) && MOVE_CONTEXT.test(msg);
}

function bigMoveRule(p, c) {
  const re = assetPattern(p.asset);
  for (const a of list(c.alerts)) {
    const msg = typeof a.message === 'string' ? a.message : '';
    if (!re.test(msg) || !isBigMove(msg)) continue;
    const mins = agoMinutes(a.ago);
    if (mins != null && mins > RECENT_ALERT_MIN) continue;
    const ago = typeof a.ago === 'string' && a.ago ? ` (${clip(a.ago, 20)})` : '';
    return make('big-move', p.asset, 'warn', `Big move on ${p.asset} while you hold a ${p.side}`,
      `“${clip(msg, 120)}”${ago}. Check that the stop${p.stop != null ? ` at ${px(p.stop)}` : ''} still makes sense and that size fits the new volatility.`,
      `${p.asset} just moved sharply — what does it mean for my ${p.side}?`);
  }
  return null;
}

function dailyLossRule(c) {
  const equity = toNum(c.equity);
  const limitPct = toNum(c.dailyLossLimitPct);
  const realized = toNum(c.realizedToday);
  const open = toNum(c.unrealized);
  if (!(equity > 0) || !(limitPct > 0) || (realized == null && open == null)) return null;
  const limit = (equity * limitPct) / 100;
  const day = (realized || 0) + (open || 0);
  if (day > -DAILY_LOSS_WARN * limit) return null;
  const used = Math.round((-day / limit) * 100);
  const hit = -day >= limit;
  const status = `Today's P&L is ${usd(day)} (realized ${usd(realized || 0, { sign: true })}, open ${usd(open || 0, { sign: true })}) against a ${usd(limit)} daily limit (${limitPct}% of equity).`;
  return hit
    ? make('daily-loss', '', 'bad', 'Daily loss limit reached', `${status} New trades are blocked at the limit — step away and review before the next session.`,
      'I hit my daily loss limit. What should I review before trading again?', 100)
    : make('daily-loss', '', 'warn', `${used}% of today's loss limit used`, `${status} Slow down: skip marginal setups and cut size for the rest of the day.`,
      `I've used ${used}% of my daily loss limit. How should I handle the rest of the day?`);
}

function exposureRule(c, positions) {
  const equity = toNum(c.equity);
  const notional = positions.reduce((a, p) => a + (p.notional || 0), 0);
  if (!(equity > 0) || !(notional > 0) || notional / equity <= MAX_EXPOSURE) return null;
  const x = (notional / equity).toFixed(1);
  return make('exposure', '', 'warn', `Exposure is ${x}× your equity`,
    `Open positions add up to ${usd(notional)} notional on ${usd(equity)} equity, so a 5% move against all of them would cost about ${usd(notional * 0.05)}. Consider trimming the weakest one.`,
    `My open exposure is ${x}× equity — is that too much, and what should I trim first?`);
}

function killSwitchRule(c) {
  if (c.killSwitch !== true) return null;
  return make('kill-switch', '', 'info', 'Kill switch is on',
    'New trades are blocked until you release it (header or Autopilot). Before resuming, review what tripped it and consider a smaller risk per trade.',
    'The kill switch is on — what should I check before I resume trading?');
}

function sourceRules(c) {
  const by = obj(obj(c.stats).bySource);
  return Object.keys(by).sort().map((handle) => {
    const s = obj(by[handle]);
    const trades = toNum(s.trades);
    const wr = rate(s.winRate);
    if (!handle.startsWith('@') || trades == null || trades < SOURCE_MIN_TRADES || wr == null || wr >= SOURCE_MIN_WIN_RATE) return null;
    const pnl = toNum(s.pnl);
    const name = clip(handle, 40);
    return make('source', handle, 'warn', `${name} is struggling: ${pct(wr)} win rate`,
      `${trades} trades, ${pct(wr)} winners${pnl != null ? `, ${usd(pnl, { sign: true })} P&L` : ''}. Consider switching ${name} to ask-first (approval) mode in Autopilot until results recover.`,
      `Should I switch ${name} to approval mode with a ${pct(wr)} win rate?`);
  }).filter(Boolean);
}

function setupRule(c, positions) {
  if (positions.length || c.killSwitch === true) return null;
  const setup = describeSetup(c.selected, { price: toNum(obj(obj(c.markets)[cleanAsset(obj(c.selected).asset)]).price), riskPct: c.riskPct });
  if (!setup || !setup.score || setup.score.n / setup.score.d < STRONG_LEAN - 1e-9) return null;
  const res = typeof obj(c.selected).resolution === 'string' ? ` ${clip(obj(c.selected).resolution, 8)}` : '';
  return make('setup', setup.asset, 'info', `${setup.asset}${res}: ${setup.score.n}/${setup.score.d} checks lean ${setup.lean}`, setup.text,
    `Walk me through the ${setup.asset} ${setup.lean} setup — where is it invalidated and how should I size it?`);
}

/** The costliest habit the trade coach found in the closed trades (context.coach, see core/mistakes.js). */
function mistakeRule(c) {
  const m = list(obj(c.coach).mistakes)[0];
  if (!m || typeof m.title !== 'string' || !m.title) return null;
  const title = clip(m.title, 80);
  return make('mistake', title, m.severity === 'high' ? 'bad' : 'warn', `Repeated mistake: ${title}`, clip(String(m.detail || ''), 240),
    `I keep making this mistake: "${title}". Why does it happen and what rule should I add to stop it?`);
}

// ---------------------------------------------------------------- entry point

export function suggestTrade(context) {
  const c = obj(context);
  const positions = list(c.positions).map(normalizePosition).filter((p) => p.side && p.asset);
  const found = new Map();
  const add = (s) => { if (s && !found.has(s.id)) found.set(s.id, s); };
  for (const p of positions) [noStopRule(p, c), breakevenRule(p), nearStopRule(p), hedgeRule(p, c)].forEach(add);
  const seen = new Set();
  for (const p of positions) {
    if (seen.has(p.asset)) continue;
    seen.add(p.asset);
    const sameSide = positions.filter((x) => x.asset === p.asset && x.side === p.side).reduce((a, x) => a + (x.notional || 0), 0);
    [fundingRule(p, c, sameSide), moodRule(p, c), bigMoveRule(p, c)].forEach(add);
  }
  [dailyLossRule(c), exposureRule(c, positions), killSwitchRule(c), setupRule(c, positions), mistakeRule(c)].forEach(add);
  sourceRules(c).forEach(add);
  return [...found.values()]
    .sort((a, b) => b.sev - a.sev || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ id, tone, title, body, prompt }) => ({ id, tone, title, body, prompt }));
}
