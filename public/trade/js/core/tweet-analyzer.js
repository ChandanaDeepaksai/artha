// Artha Trade — tweet analyzer.
// Classifies trader tweets as a NEW trade plan, an UPDATE to an open plan, or COMMENTARY; extracts
// levels (entry / stop / targets / leverage / timeframe), validates them and scores sentiment.
// Conservative by design: anything doubtful is reported in `issues`, which blocks auto-execution.
// Pure ES2020, zero dependencies, no globals at import time — used by the browser and by Node 18+.

export const DEFAULT_ASSETS = ['BTC', 'ETH', 'XRP', 'SOL'];
export const KINDS = ['trade_plan', 'update', 'commentary', 'irrelevant'];
export const UPDATE_ACTIONS = ['cancel', 'close', 'move_sl', 'breakeven', 'move_tp', 'partial_close', 'add', 'tp_hit', 'sl_hit', 'hold'];

/** Stable issue messages (the UI and tests match on these; some get a ': detail' suffix). */
export const ISSUES = Object.freeze({
  NO_SL: 'no stop loss',
  SL_SIDE: 'stop loss on wrong side of entry',
  SL_FAR: 'stop loss far from entry',
  TP_SIDE: 'take profit on wrong side of entry',
  FAR: 'entry far from market price',
  LEVERAGE: 'very high leverage',
  NO_ENTRY: 'no entry price',
  SIDE: 'ambiguous side',
  CONTRADICT: 'contradictory side words',
  UNSUPPORTED: 'unsupported asset',
  MULTI: 'multiple assets mentioned',
  CONDITIONAL: 'conditional entry',
  TENTATIVE: 'tentative wording',
  INFERRED: 'asset inferred from context',
  TARGET: 'ambiguous target plan',
  NO_PLAN: 'no open plan to update',
  MULTI_ACTION: 'multiple update actions',
  DISAGREE: 'analyzers disagree',
});
const VALIDATION_ISSUES = [ISSUES.NO_SL, ISSUES.SL_SIDE, ISSUES.SL_FAR, ISSUES.TP_SIDE, ISSUES.FAR, ISSUES.LEVERAGE, ISSUES.NO_ENTRY, ISSUES.SIDE];

// ------------------------------------------------------------------------------------------ assets

const NAMES = {
  BTC: ['bitcoin'], ETH: ['ether', 'ethereum'], XRP: ['ripple'], SOL: ['solana'],
  DOGE: ['dogecoin'], BNB: [], ADA: ['cardano'], AVAX: [], LINK: ['chainlink'], SUI: [], PEPE: [], TON: ['toncoin'],
  HYPE: ['hyperliquid'], LTC: ['litecoin'], DOT: ['polkadot'], TRX: ['tron'], SHIB: [], NEAR: [], APT: ['aptos'],
  ARB: ['arbitrum'], OP: [], INJ: ['injective'], TIA: ['celestia'], SEI: [], WIF: ['dogwifhat'], BONK: [], ENA: ['ethena'],
  TAO: ['bittensor'], ONDO: [], BCH: [], MATIC: [], POL: [], ATOM: [], UNI: ['uniswap'], AAVE: [], FET: [], RENDER: [],
  JUP: [], PYTH: [], STX: [], FIL: ['filecoin'], ICP: [], XLM: [], HBAR: ['hedera'], WLD: ['worldcoin'], KAS: ['kaspa'],
  FTM: ['fantom'], TRUMP: [], XMR: ['monero'],
};
const ALT_TICKERS = { BTC: ['xbt'] };
// Tickers that are also common words ('link', 'ton', 'hype', 'near', 'op'…) only count when written
// as $TICKER / #TICKER or in capitals; these are safe in lower case too.
const LOWER_OK = new Set(['BTC', 'ETH', 'XRP', 'SOL', 'DOGE', 'BNB', 'ADA', 'AVAX', 'SUI', 'PEPE', 'SHIB', 'LTC', 'MATIC',
  'AAVE', 'BONK', 'XLM', 'HBAR', 'TRX', 'BCH', 'XMR', 'WIF', 'ONDO', 'KAS', 'TAO']);
const NAME_SET = new Set(Object.values(NAMES).flat());
const QUOTE_SUFFIXES = ['usd', 'usdt', 'usdc', 'perp', '.p', '-perp', '/usd', '/usdt', '/usdc', '-usd', '-usdt', 'usdt.p', 'usdt-perp'];
const SUFFIX_STRIP = /(?:[.\-/:](?:usdt|usdc|usd|perp|p|swap)|usdt|usdc|usd|perp)+$/;

/** alias (lower case) -> base symbol, e.g. 'btc', '$btc', '#btc', 'bitcoin', 'xbt', 'btcusdt', 'btc.p', 'btc-perp' -> 'BTC'. */
export const ASSET_ALIASES = (() => {
  const map = {};
  for (const [base, names] of Object.entries(NAMES)) {
    for (const t of [base.toLowerCase(), ...(ALT_TICKERS[base] || [])]) {
      for (const s of ['', ...QUOTE_SUFFIXES]) for (const p of ['', '$', '#']) map[p + t + s] = base;
    }
    for (const n of names) for (const p of ['', '$', '#']) map[p + n] = base;
  }
  return Object.freeze(map);
})();

/** Resolve one token ('$BTC', 'BTCUSDT.P', 'Solana', …) to its base symbol, or null. */
export function resolveAsset(token) {
  if (typeof token !== 'string') return null;
  const k = token.trim().toLowerCase();
  if (!k) return null;
  if (Object.prototype.hasOwnProperty.call(ASSET_ALIASES, k)) return ASSET_ALIASES[k];
  const stripped = k.replace(SUFFIX_STRIP, '');
  return stripped && stripped !== k && Object.prototype.hasOwnProperty.call(ASSET_ALIASES, stripped) ? ASSET_ALIASES[stripped] : null;
}

const ASSET_WORD_RE = /[$#]?[A-Za-z][A-Za-z0-9]*(?:[.\-/:](?:p|perp|usdt|usdc|usd|swap)(?![A-Za-z0-9]))*/g;

function findAssets(t) {
  const out = [];
  ASSET_WORD_RE.lastIndex = 0;
  let m;
  while ((m = ASSET_WORD_RE.exec(t))) {
    const raw = m[0];
    const base = resolveAsset(raw);
    if (!base) continue;
    const bare = raw.replace(/^[$#]/, '');
    const word = bare.toLowerCase().replace(SUFFIX_STRIP, '');
    const tagged = raw[0] === '$' || raw[0] === '#';
    if (!NAME_SET.has(word) && !LOWER_OK.has(base) && !tagged && bare !== bare.toUpperCase()) continue;
    out.push({ symbol: base, start: m.index, end: m.index + raw.length });
  }
  return out;
}

// ----------------------------------------------------------------------------------------- helpers

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, d = 8) => { const f = 10 ** d; return Math.round(v * f) / f; };
const posNum = (v) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return isNum(n) && n > 0 ? n : null;
};
const uniq = (arr) => [...new Set(arr)];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const upper = (s) => (typeof s === 'string' ? s.trim().toUpperCase() : '');

const NUM_RE = /^(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)(k|m|mn|mil|b|bn)?$/;

/**
 * '95k'->95000, '95.2k'->95200, '$95,200'->95200, '2.35'->2.35, '1.2m'->1200000. With `refPrice`, a bare value
 * < 1000 is multiplied by 1000 when that lands within 40% of the reference and the raw value does not
 * (BTC '95' @ 95,500 -> 95000; XRP '2.31' @ 2.3 stays 2.31). Returns null for anything that is not a number.
 */
export function normalizeNumber(token, refPrice) {
  try {
    let value;
    let suffixed = false;
    if (typeof token === 'number') {
      if (!Number.isFinite(token) || token < 0) return null;
      value = token;
    } else if (typeof token === 'string') {
      const s = token.trim().toLowerCase().replace(/[\s\u00a0]+/g, '')
        .replace(/^[~≈@]+/, '').replace(/^\$/, '').replace(/(?:usdt|usdc|usd|\$)$/, '');
      const m = NUM_RE.exec(s);
      if (!m) return null;
      value = Number(m[1].replace(/,/g, ''));
      const suf = m[2];
      if (suf === 'k') { value *= 1e3; suffixed = true; } else if (suf === 'm' || suf === 'mn' || suf === 'mil') { value *= 1e6; suffixed = true; } else if (suf === 'b' || suf === 'bn') { value *= 1e9; suffixed = true; }
    } else return null;
    if (!Number.isFinite(value)) return null;
    const ref = posNum(refPrice);
    if (!suffixed && ref && value > 0 && value < 1000) {
      const within = (x) => Math.abs(x - ref) / ref <= 0.4;
      if (!within(value) && within(value * 1000)) value *= 1000;
    }
    return round(value, 8);
  } catch (_) {
    return null;
  }
}

// ------------------------------------------------------------------------------------- text basics

const DASHES = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;

function clean(text) {
  let t = typeof text === 'string' ? text : text == null ? '' : String(text);
  if (t.length > 4000) t = t.slice(0, 4000);
  return t
    .replace(DASHES, '-')
    .replace(/[\u2018\u2019\u2032]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u00a0\u2000-\u200b]/g, ' ')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/(^|[^\w])@(?=[A-Za-z_])\w{1,30}/g, '$1 ')
    .replace(/@/g, ' at ')
    .replace(/[→⟶➡]/g, ' to ');
}

/** Sentence-ish segments: [start, end, terminator]. Decimal points are not boundaries. */
function segments(t) {
  const out = [];
  const re = /[.!?]+(?=\s|$)|[\n;|•]+/g;
  let last = 0;
  let m;
  while ((m = re.exec(t))) {
    out.push([last, m.index + m[0].length, m[0]]);
    last = m.index + m[0].length;
  }
  if (last < t.length) out.push([last, t.length, '']);
  return out;
}
const segIndex = (segs, pos) => {
  for (let i = 0; i < segs.length; i++) if (pos < segs[i][1]) return i;
  return segs.length - 1;
};

// ----------------------------------------------------------------------------------- number tokens

const MONTHS = 'jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december';
const MONTH_BEFORE = new RegExp(`\\b(?:${MONTHS})\\.?\\s*$`, 'i');
const MONTH_AFTER = new RegExp(`^\\s*(?:of\\s+)?(?:${MONTHS})\\b`, 'i');
const UNIT_AFTER = /^\s*(?:mins?|minutes?|hours?|hrs?|days?|weeks?|wks?|months?|years?|yrs?|am|pm|candles?|bars?|secs?|seconds?|percent|pct|%|x\b|times|lots?|contracts?|sats?|bps|r\b|people|followers|likes|retweets)/i;
const RANGE_PCT_AFTER = /^\s*(?:-|to)\s*\d+(?:\.\d+)?\s*%/;
const LEV_BEFORE = /\b(?:lev|leverage|leveraged|lvg)\s*[:=]?\s*(?:of\s*|at\s*)?x?$/i;
const YEAR_BEFORE = /\b(?:in|by|since|until|till|eoy|of|q[1-4]|year)\s*$/i;
const TIME_SUFFIX = new Set(['h', 'hr', 'hrs', 'hour', 'hours', 'd', 'day', 'days', 'w', 'wk', 'wks', 'week', 'weeks', 'min', 'mins',
  'mo', 'month', 'months', 'y', 'yr', 'yrs', 's', 'sec', 'secs', 'am', 'pm']);
const NUM_TOKEN_RE = /(\$?)(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)([a-zA-Z%]*)/g;

function dateSpans(t) {
  const spans = [];
  const re = /\b\d{4}-\d{1,2}-\d{1,2}\b|\b\d{1,2}([/.-])\d{1,2}\1\d{2,4}\b|(?<![\d.,])\d{1,2}\/\d{1,2}(?![\d.,])|\b\d{1,2}:\d{2}(?::\d{2})?\b/g;
  let m;
  while ((m = re.exec(t))) {
    const s = m[0];
    if (/^\d{1,2}\/\d{1,2}$/.test(s)) {
      const [a, b] = s.split('/').map(Number);
      if (!(a >= 1 && b >= 1 && a <= 31 && b <= 31 && (a <= 12 || b <= 12))) continue;
    }
    spans.push([m.index, m.index + s.length]);
  }
  return spans;
}

/** All numeric tokens with positions; non-price numbers (%, times, dates, leverage, labels…) get `skip`. */
function extractNumbers(t) {
  const out = [];
  const dates = dateSpans(t);
  NUM_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = NUM_TOKEN_RE.exec(t))) {
    const start = m.index;
    const end = start + m[0].length;
    const numStart = start + m[1].length;
    const prev = t[start - 1] || ' ';
    const before = t.slice(Math.max(0, start - 16), start);
    const after = t.slice(end, end + 24);
    const digits = m[2];
    const suffix = m[3].toLowerCase();
    let value = Number(digits.replace(/,/g, ''));
    if (!Number.isFinite(value)) continue;
    let suffixed = false;
    let skip = null;
    const small = /^\d{1,2}$/.test(digits);
    if (/[A-Za-z_#]/.test(prev)) skip = 'label';
    else if (dates.some(([a, b]) => numStart < b && end > a)) skip = 'date';
    else if (/^:\d/.test(after) || /\d:$/.test(before)) skip = 'time';
    else if (suffix === '%' || /^\s*%/.test(after) || RANGE_PCT_AFTER.test(after)) skip = 'percent';
    else if (suffix === 'k') { value *= 1e3; suffixed = true; } else if ((suffix === 'm' && (digits.includes('.') || m[1])) || suffix === 'mn' || suffix === 'mil' || suffix === 'million') { value *= 1e6; suffixed = true; } else if (suffix === 'x') skip = 'leverage';
    else if (suffix === 'm' || TIME_SUFFIX.has(suffix)) skip = 'time';
    else if (/^(?:st|nd|rd|th)$/.test(suffix)) skip = 'ordinal';
    else if (suffix && !/^(?:usd|usdt|usdc)$/.test(suffix)) skip = 'word';
    if (!skip && !suffix && UNIT_AFTER.test(after)) skip = 'unit';
    if (!skip && LEV_BEFORE.test(before)) skip = 'leverage';
    if (!skip && /^(?:19|20)\d\d$/.test(digits) && (YEAR_BEFORE.test(before) || MONTH_BEFORE.test(before))) skip = 'date';
    if (!skip && !suffixed && small && (MONTH_BEFORE.test(before) || MONTH_AFTER.test(after))) skip = 'date';
    if (!skip && /^[1-9]$/.test(digits) && !suffix && /^\s*[:)]/.test(after)) skip = 'label';
    if (!skip && !suffixed && !m[1] && value < 1000) {
      const w = /^\s+([$#]?[A-Za-z][\w.\-/]*)/.exec(after);
      if (w && resolveAsset(w[1].replace(/[.,;:!?]+$/, ''))) skip = 'quantity';
    }
    out.push({ start, end, raw: m[0], value: round(value, 8), suffixed, kSuffix: suffix === 'k', skip, section: 'none', price: null, next: null, prev: null });
  }
  linkRanges(t, out.filter((x) => !x.skip));
  return out;
}

/** Link neighbours joined by '-', 'to', 'and' or '/', and share a 'k' suffix inside a pair ('95-96k'). */
function linkRanges(t, toks) {
  for (let i = 0; i + 1 < toks.length; i++) {
    const a = toks[i];
    const b = toks[i + 1];
    const gap = t.slice(a.end, b.start);
    if (!/^\s*(?:-|to|and|\/)\s*$/i.test(gap)) continue;
    a.next = b;
    b.prev = a;
    for (const [x, y] of [[a, b], [b, a]]) {
      if (y.kSuffix && !x.suffixed && x.value < 1000) {
        const r = (x.value * 1000) / y.value;
        if (r > 0.5 && r < 2) { x.value = round(x.value * 1000); x.suffixed = true; }
      }
    }
  }
}

// --------------------------------------------------------------------------------- field sections

const FIELD_RE = new RegExp([
  '(?<sl>\\bs\\/l\\b|\\bsl\\b|\\b(?:daily\\s+|weekly\\s+|candle\\s+)?close\\s+(?:below|above|under|over)\\b|\\blos(?:e|es|ing)\\b|\\bstop[\\s-]?loss(?:es)?\\b|\\bstops?\\b|\\bstopped\\b|\\binvalidat(?:ion|ed|es)?\\b|\\binvalid\\b|\\binval\\b)',
  '(?<tp>\\btp[1-5]?s?\\b|\\btake[\\s-]?profits?\\b|\\btarget(?:s|ing)?\\b|\\btgts?\\b|\\bt[1-5]\\b|\\bobjectives?\\b|\\bexits?\\b|\\baiming\\s+for\\b|\\bpt[1-5]\\b)',
  '(?<entry>\\bentry\\b|\\bentries\\b|\\benter(?:ing|ed)?\\b|\\bbuy(?:ing)?\\b|\\bbought\\b|\\bsell(?:ing)?\\b|\\bsold\\b|\\blong(?:ed|ing)?\\b|\\bshort(?:ed|ing)?\\b|\\bbids?\\b|\\bladder(?:ing)?\\b|\\bfilled\\b|\\bopened\\b|\\bdca\\b|\\baccumulat(?:e|ing)\\b)',
  '(?<prep>\\bfrom\\b|\\bat\\b|\\binto\\b|\\baround\\b|\\bbetween\\b|\\babove\\b|\\bbelow\\b|\\bunder\\b|\\bover\\b|\\bnear\\b|\\bzone\\b|\\blimit\\b|\\bretest(?:ing)?\\b|\\breclaim(?:ing)?\\b)',
].join('|'), 'gi');

/** Tag every price token with the field it belongs to ('entry' | 'sl' | 'tp' | 'none'); returns keywords. */
function assignSections(lc, segs, toks) {
  const kws = [];
  FIELD_RE.lastIndex = 0;
  let m;
  while ((m = FIELD_RE.exec(lc))) {
    const g = m.groups || {};
    kws.push({ pos: m.index, end: m.index + m[0].length, type: g.sl ? 'sl' : g.tp ? 'tp' : g.entry ? 'entry' : 'prep' });
  }
  const events = [...kws.map((k) => ({ pos: k.pos, kw: k })), ...toks.filter((x) => !x.skip).map((x) => ({ pos: x.start, tk: x }))];
  events.sort((a, b) => a.pos - b.pos || (a.kw ? -1 : 1));
  let seg = -1;
  let state = 'none';
  for (const ev of events) {
    const si = segIndex(segs, ev.pos);
    if (si !== seg) { seg = si; state = 'none'; }
    if (ev.kw) {
      if (ev.kw.type !== 'prep') state = ev.kw.type;
      else if (state === 'none') state = 'entry';
    } else ev.tk.section = state;
  }
  return kws;
}

// ------------------------------------------------------------------------- leverage and timeframe

function findLeverage(lc) {
  let m = /\b(?:lev|leverage|leveraged|lvg)\s*[:=]?\s*(?:of\s*|at\s*)?x?(\d{1,3}(?:\.\d+)?)\s*x?(?![\w.])/.exec(lc);
  if (m && +m[1] >= 1) return +m[1];
  const re = /(?:^|[^\w.$])(\d{1,3}(?:\.\d+)?)\s?x(?![a-z0-9])/g;
  while ((m = re.exec(lc))) {
    const before = lc.slice(Math.max(0, m.index - 16), m.index + 1);
    const after = lc.slice(m.index + m[0].length, m.index + m[0].length + 16);
    if (/\b(?:could|can|will|would|might|may|to|easy|easily|another|a|potential|next|possible)\s*$/.test(before)) continue;
    if (/^\s*(?:from|more|in\b|this|soon|gains?|returns?|potential|moves?|bagger|higher|up\b)/.test(after)) continue;
    if (+m[1] >= 1) return +m[1];
  }
  m = /(?:^|[^\w])x\s?(\d{1,3})(?![\w.])/.exec(lc);
  return m && +m[1] >= 1 ? +m[1] : null;
}

const TF_RULES = [
  [/(?<![\w$.,])(1|2|3|5|15|30|45)\s?(?:m|min|mins)(?![a-z0-9])/, (x) => `${x[1]}m`],
  [/(?<![\w$.,])(1|2|3|4|6|8|12)\s?(?:h|hr|hrs)(?![a-z0-9])/, (x) => `${x[1]}h`],
  [/\b[hH](1|2|4|6|8|12)\b/, (x) => `${x[1]}h`],
  [/\b[mM](1|5|15|30)\b/, (x) => `${x[1]}m`],
  [/(?<![\w$.,])(1|2|3)d(?![a-z0-9])/, (x) => `${x[1]}d`],
  [/(?<![\w$.,])1w(?![a-z0-9])|\bweekly\b|\bw1\b/, () => '1w'],
  [/\bdaily\b|\bd1\b/, () => '1d'],
  [/\bhourly\b/, () => '1h'],
];

function findTimeframe(lc) {
  let best = null;
  for (const [re, fmt] of TF_RULES) {
    const m = re.exec(lc);
    if (m && (!best || m.index < best.index)) best = { index: m.index, tf: fmt(m) };
  }
  if (best) return best.tf;
  if (/\bscalp(?:s|ing|er)?\b/.test(lc)) return 'scalp';
  if (/\bswing\b/.test(lc)) return 'swing';
  if (/\bposition(?:al)?\s+trade\b|\blong[\s-]term\s+(?:trade|position)\b/.test(lc)) return 'position';
  return null;
}

// ------------------------------------------------------------------------------------- side words

const SIDE_RE = /\b(?:(?:going|go|went|flip(?:ped|ping)?)\s+)?(long(?:ed|ing)?|short(?:ed|ing)?|buy(?:ing)?|bought|bid(?:ding|s)?|sell(?:ing)?|sold)\b/g;
const SIDE_EXCLUDE_AFTER = /^[\s-]*(?:term|terms|time|times|run|way|story|ago|wicks?|weekend|squeezes?|liquidations?|lived|while|of|ratio|interest|pressure|walls?|volume|side|signals?|the\s+news|off|out|programs?|back|in\b|order\s*book|positioning|setups?|candidate|bias|and\s+short|or\s+short|and\s+long|or\s+long|vs\.?\s)/i;
const SIDE_EXCLUDE_BEFORE = /\b(?:as|how|so|too|in|fall|fell|falls|falling|came\s+up|come\s+up|very|that|not\s+for|long\s+(?:and|or|vs\.?)|short\s+(?:and|or|vs\.?))\s*$/i;
const NEGATION_BEFORE = /\b(?:not|no|never|don'?t|didn'?t|won'?t|wouldn'?t|isn'?t|aren'?t|wasn'?t|can'?t|cannot|avoid|stop|without|zero|nobody)\b(?:\s+[\w']+){0,2}\s*$/i;
const HEDGE_RE = /\b(?:would|might|maybe|perhaps|possibly|considering|consider|thinking\s+(?:of|about)|tempted|could|wondering|hypothetically|wish)\b/;
const COND_RE = /\b(?:if|once|when|unless|provided|assuming)\b/;
const MARKET_RE = /\b(?:here|now|at\s+market|market\s+(?:order|price|buy|sell|entry)|mkt|cmp|current\s+(?:price|levels?)|these\s+levels|this\s+level|spot\s+price)\b|\bat\s+(?:the\s+)?market\b/;
const PREDICT_BEFORE = /\b(?:see|seeing|towards?|heading\s+(?:to|for)|going\s+to|reach(?:ing)?|hit(?:ting)?|tap(?:ping)?|revisit(?:ing)?|(?:pump|dump|moon|rally|drop|fall|run)(?:s|ing)?\s+to)\s+\$?$/;
const EXEC_RE = /\b(?:opened|entered|longed|shorted|took\s+(?:a\s+)?(?:long|short)|in\s+a\s+(?:long|short)|aped(?:\s+into)?|went\s+(?:long|short))\b/;
const FINANCE_RE = /\b(?:crypto|markets?|price|charts?|trade|trades|trading|trader|long|short|longs|shorts|bulls?|bears?|bullish|bearish|pump\w*|dump\w*|alts?|altcoins?|altseason|coins?|tokens?|defi|liquidat\w*|leverage|futures|perps?|spot|fomc|cpi|fed|etf|etfs|halving|sats|hodl\w*|whales?|ath|support|resistance|breakout|rally|dip|moon\w*|rekt|fud|fomo|portfolio|profits?|loss|candles?|wick|volume|exchange|binance|bybit|coinbase|stablecoins?|usdt|usdc|tp|sl|entry|stop|stopped|lambo|wagmi|ngmi|wen|nfa|dyor)\b|[🚀📈📉🐂🐻💎🩸]/u;

function findSides(lc, segs) {
  const out = [];
  SIDE_RE.lastIndex = 0;
  let m;
  while ((m = SIDE_RE.exec(lc))) {
    const word = m[1];
    const pos = m.index + m[0].length - word.length;
    const end = m.index + m[0].length;
    const side = /^(?:long|buy|bought|bid)/.test(word) ? 'long' : 'short';
    const weak = !/^(?:long|short)/.test(word);
    const si = segIndex(segs, pos);
    const [segStart, , term] = segs[si] || [0, lc.length, ''];
    const before = lc.slice(Math.max(segStart, pos - 30), pos);
    const after = lc.slice(end, end + 24);
    const excluded = SIDE_EXCLUDE_AFTER.test(after) || SIDE_EXCLUDE_BEFORE.test(before);
    out.push({ side, weak, word, pos, seg: si, excluded, negated: NEGATION_BEFORE.test(before), question: term.includes('?') });
  }
  return out;
}

// ---------------------------------------------------------------------------------------- updates

const conditionalSeg = (lc, m) => {
  const re = /[.!?]+(?=\s|$)|[\n;|•]/g;
  let s = 0;
  let b;
  while ((b = re.exec(lc)) && b.index < m.index) s = b.index + b[0].length;
  return COND_RE.test(lc.slice(s, m.index + m[0].length + 30));
};
const UPDATE_RULES = [
  { action: 'partial_close', strong: true, re: /\b(?:tak(?:e|ing|en)|took|secur(?:e|ing|ed)|lock(?:ing|ed)?\s+in|book(?:ing|ed)?|bank(?:ing|ed)?)\s+(?:some\s+|partial\s+|partials\s+|half\s+|a\s+third\s+|a\s+quarter\s+|\d{1,3}(?:\.\d+)?\s?%\s+(?:of\s+)?(?:the\s+|my\s+)?(?:position\s+)?)?(?:profits?|off|partials?|gains?)\b(?!\s*(?:at|@|:|=|-|around|near|between|from|zone)?\s*\$?\d)|\bpartials?\b(?!\s+fill)|\bscal(?:e|ed|ing)\s+out\b|\btrim(?:med|ming|s)?\b|\bclos(?:e|ed|ing)\s+(?:\d{1,3}(?:\.\d+)?\s?%|half|some|a\s+third|part)|\bsold\s+(?:half|some|\d{1,3}\s?%)|\bhalf\s+(?:off|out|profits?)\b/ },
  { action: 'breakeven', strong: true, re: /\b(?:sl|stops?|stop[\s-]?loss|s\/l)\s+(?:moved\s+|now\s+|is\s+|set\s+)?(?:to|at|@)?\s*(?:be|b\/e|b\.e\b|break[\s-]?even|breakeven|entry)\b(?!\s+(?:placed|set|moved|honest|safe|determined|confirmed))|\b(?:mov(?:e|ed|ing)|set(?:ting)?|put(?:ting)?)\s+(?:my\s+|the\s+|our\s+)?(?:sl|stops?|stop[\s-]?loss|s\/l)\s+(?:to\s+|at\s+)?(?:be|b\/e|break[\s-]?even|breakeven|entry)\b|\brisk[\s-]?free\b|\bbreak[\s-]?even\s+stop\b/ },
  { action: 'move_sl', strong: true, re: /\b(?:mov(?:e|ed|ing)|rais(?:e|ed|ing)|lower(?:ed|ing)?|trail(?:ed|ing)?|tighten(?:ed|ing)?|adjust(?:ed|ing)?|updat(?:e|ed|ing)|bump(?:ed|ing)?|shift(?:ed|ing)?)\s+(?:my\s+|the\s+|our\s+)?(?:sl|stops?|stop[\s-]?loss(?:es)?|s\/l)\b|\b(?:new|updated|tighter)\s+(?:sl|stop(?:[\s-]?loss)?|s\/l)\b|\b(?:sl|stops?|stop[\s-]?loss|s\/l)\s+(?:now\s+)?to\s+\$?\d|\b(?:sl|stop)\s+now\s+(?:at\s+)?\$?\d|\btrailing\s+(?:the\s+|my\s+)?(?:sl|stop)\b|\b(?:sl|stops?)\s+(?:moved|raised|lowered|trailed|updated|adjusted|tightened)\b/ },
  { action: 'move_tp', strong: true, re: /\b(?:new|updated|extended|raised|lowered)\s+tps?\d?\b|\b(?:mov(?:e|ed|ing)|rais(?:e|ed|ing)|lower(?:ed|ing)?|extend(?:ed|ing)?|adjust(?:ed|ing)?|updat(?:e|ed|ing)|chang(?:e|ed|ing)|push(?:ed|ing)?)\s+(?:my\s+|the\s+|our\s+)?(?:tp|target|tgt)s?\d?\b|\btps?\d?\s+(?:moved|raised|lowered|extended|updated|changed)\b/ },
  { action: 'move_tp', strong: false, re: /\b(?:new|updated)\s+(?:target|tgt)s?\b/ },
  { action: 'sl_hit', strong: true, re: /\bstopped\s+out\b|\bgot\s+stopped\b|\b(?:sl|stop(?:[\s-]?loss)?)\s+(?:got\s+|was\s+|has\s+been\s+)?(?:hit|triggered|taken)\b|\bhit\s+(?:my|the|our)\s+(?:sl|stop)\b|\bliquidated\b/ },
  { action: 'cancel', strong: true, re: /\bcancel(?:l?ed|l?ing|s|lation)?\b|\bscrap(?:ped|ping)?\s+(?:that|this|it|the)\b|\bignore\s+(?:that|this|the\s+(?:last|previous))\b|\bnever\s?mind\b|\bpull(?:ed|ing)?\s+(?:my\s+|the\s+|our\s+)(?:order|orders|bids?|limits?)\b|\bremov(?:e|ed|ing)\s+(?:my\s+|the\s+)?(?:order|orders|bids?|limits?)\b|\bno\s+longer\s+valid\b|\bdisregard\b|\bnot\s+(?:taking|entering)\s+(?:it|this|that)\b/ },
  { action: 'close', strong: true, guard: (lc, m) => !/^invalidated$/.test(m[0]) || !conditionalSeg(lc, m), re: /\bclos(?:e|ed|ing)\s+(?:my\s+|the\s+|our\s+|this\s+|that\s+|it\b|out\b|all\b|everything\b|(?:the\s+)?position\b|\$?[a-z]{2,6}\s+(?:long|short|position|trade)\b)|\bclosed\b(?!\s+(?:below|above|under|over|at|the\s+(?:day|week|month|candle|gap)|green|red|higher|lower))|\bexit(?:ed|ing)\b|\bout\s+of\s+(?:the|my|this)\s+(?:trade|position|long|short)\b|\b(?:i'?m|im|we'?re|all|fully|now)\s+out\b|\bflat\s+now\b|\bwent\s+flat\b|\b(?:i'?m|im)\s+flat\b|\bsold\s+(?:it|all|everything|the\s+(?:rest|position))\b|\bfull\s+close\b|\bcut\s+(?:it|the\s+(?:trade|position|loss|losses))\b|\btook\s+the\s+loss\b|\binvalidated\b(?!\s+(?:below|above|under|over|on|if|at|by|with|when|once)\b)/ },
  { action: 'add', strong: false, re: /\badd(?:ed|ing)?\s+(?:more|some|to\s+(?:my|the|our)\b|here|again|a\s+(?:bit|little))|\badding\b|\bdca(?:'?d|ed|ing)?\b|\bdoubl(?:e|ed|ing)\s+(?:down|up)\b|\bloaded\s+(?:up\s+)?more\b|\b(?:bought|longed|shorted)\s+more\b|\bscal(?:e|ed|ing)\s+in(?:to)?\b|\bmore\s+here\b|\breload(?:ed|ing)?\b/ },
  { action: 'tp_hit', strong: true, re: /\b(?:tp|target|tgt)\s?[1-5]?\s+(?:was\s+|got\s+|has\s+been\s+|is\s+|now\s+)?(?:hit|reached|done|filled|tagged|smashed|achieved|met|taken|printed|secured)\b|\bt[1-5]\s+(?:hit|reached|done|tagged)\b|\b(?:first|second|third|1st|2nd|3rd|final|all)\s+(?:tp|target)s?\s+(?:hit|reached|done|filled|tagged|smashed|achieved)\b|\b(?:hit|reached|tagged)\s+(?:the\s+|our\s+|my\s+)?(?:first\s+|1st\s+|final\s+)?(?:tp|target)\s?[1-5]?\b/ },
  { action: 'hold', strong: false, re: /^\W*(?:still\s+)?hold(?:ing)?\W*$|\bholding\s+(?:it|this|the\s+\w+|my\s+\w+|strong|firm|tight|position|for\s+now|steady)\b|\bstill\s+(?:holding|in\s+(?:it|the\s+trade|this)|long|short)\b|\bno\s+changes?\b|\bsitting\s+tight\b|\bletting\s+(?:it|this|them)\s+(?:run|ride|play)\b/ },
  { action: 'close', strong: false, re: /^\W*(?:out|closed|exit)\W*$|\bsold\s+my\b/ },
  { action: 'cancel', strong: false, re: /^\W*stop\W*$/ },
];
// Management instructions inside a new plan ("will move SL to BE at 96k", "take 50% off there").
const FUTURE_RE = /\b(?:will|then|after|once|when|if|later|there|plan(?:ning)?\s+to|going\s+to|at\s+tp\s?\d?)\b/;
const PLAN_INSTRUCTIONS = new Set(['breakeven', 'move_sl', 'move_tp', 'partial_close', 'tp_hit', 'hold', 'add']);
const PRIORITY = ['partial_close', 'breakeven', 'move_sl', 'move_tp', 'sl_hit', 'cancel', 'close', 'add', 'tp_hit', 'hold'];
const INFORMATIONAL = new Set(['tp_hit', 'hold']);
const COMPATIBLE = { sl_hit: ['close', 'cancel'], close: ['cancel'], cancel: ['close'], breakeven: ['move_sl'], partial_close: ['close'] };

function detectUpdate(lc) {
  const found = [];
  for (const r of UPDATE_RULES) {
    const m = r.re.exec(lc);
    if (m && (!r.guard || r.guard(lc, m))) found.push({ action: r.action, strong: r.strong, index: m.index, end: m.index + m[0].length, text: m[0] });
  }
  if (!found.length) return null;
  found.sort((a, b) => PRIORITY.indexOf(a.action) - PRIORITY.indexOf(b.action) || Number(b.strong) - Number(a.strong));
  const p = found[0];
  const others = uniq(found.filter((f) => f.action !== p.action && !INFORMATIONAL.has(f.action) && !(COMPATIBLE[p.action] || []).includes(f.action)).map((f) => f.action));
  return { ...p, all: uniq(found.map((f) => f.action)), others };
}

function percentOf(lc) {
  const m = /(\d{1,3}(?:\.\d+)?)\s?%/.exec(lc);
  if (m) return clamp(+m[1], 0, 100);
  if (/\bhalf\b|\b1\/2\b/.test(lc)) return 50;
  if (/\bthird\b|\b1\/3\b/.test(lc)) return 33;
  if (/\bquarter\b|\b1\/4\b/.test(lc)) return 25;
  if (/\b3\/4\b|\bmost\b/.test(lc)) return 75;
  return null;
}

// --------------------------------------------------------------------------------- target plans

const TERMINAL = /^(?:closed|cancel+ed|stopped(?:_out)?|sl_hit|completed|done|expired|invalidated|rejected|failed|archived|deleted)$/i;
const normAuthor = (a) => (typeof a === 'string' ? a.trim().replace(/^@/, '').toLowerCase() : '');
const planTime = (p) => {
  if (isNum(p.created_at)) return p.created_at;
  const v = typeof p.created_at === 'string' ? Date.parse(p.created_at) : NaN;
  return Number.isFinite(v) ? v : 0;
};
const openPlansOf = (plans) => plans.filter((p) => isObj(p) && p.id != null && !TERMINAL.test(String(p.status || '').trim()));

function mostRecent(list) {
  let best = list[0];
  for (const p of list) if (planTime(p) >= planTime(best)) best = p;
  return best;
}

/** Reply target first, then the author's most recent open plan for the symbol, then the author's only open plan. */
function resolveTarget(plans, ctx, symbol) {
  const open = openPlansOf(plans);
  if (ctx.inReplyToId != null && ctx.inReplyToId !== '') {
    const r = open.find((p) => p.tweet_id != null && String(p.tweet_id) === String(ctx.inReplyToId));
    if (r && (!symbol || upper(r.symbol) === symbol)) return { plan: r, reason: 'replying to the plan tweet', candidates: 1 };
  }
  const author = normAuthor(ctx.author);
  const mine = author ? open.filter((p) => normAuthor(p.author) === author) : open;
  if (symbol) {
    const c = mine.filter((p) => upper(p.symbol) === symbol);
    if (c.length) return { plan: mostRecent(c), reason: c.length > 1 ? `most recent open ${symbol} plan` : `open ${symbol} plan`, candidates: c.length };
    return { plan: null, issue: ISSUES.NO_PLAN, reason: `no open ${symbol} plan${author ? ' from this author' : ''}`, candidates: mine.length };
  }
  if (mine.length === 1) return { plan: mine[0], reason: 'only open plan from this author', candidates: 1 };
  if (mine.length > 1) return { plan: null, issue: ISSUES.TARGET, candidates: mine.length };
  return { plan: null, issue: ISSUES.NO_PLAN, candidates: 0 };
}

// -------------------------------------------------------------------------------------- sentiment

const LEX = Object.fromEntries(('bullish:1.5 bull:1 bulls:0.6 moon:1.2 mooning:1.2 pump:1 pumping:1 ripping:1 breakout:1 strong:1 ' +
  'strength:0.8 higher:0.6 rally:1 rallying:1 ath:1 booming:1.2 boom:0.8 green:0.6 accumulate:0.8 accumulating:0.8 reclaim:0.8 ' +
  'reclaimed:0.8 bounce:0.6 bouncing:0.6 upside:0.8 explode:1 exploding:1 uptrend:1 undervalued:1 sending:1 lfg:1 wagmi:0.8 ' +
  'parabolic:1.2 support:0.3 up:0.4 buy:0.6 buying:0.6 bought:0.6 long:0.8 longing:0.8 longed:0.8 good:0.4 great:0.6 love:0.5 ' +
  'fly:0.8 flying:0.8 soar:1 soaring:1 gains:0.6 recovery:0.6 recovering:0.6 squeeze:0.3 send:0.6 rocket:1 outperform:0.8 ' +
  'bearish:-1.5 bear:-1 bears:-0.6 dump:-1 dumping:-1.2 crash:-1.5 crashing:-1.5 weak:-1 weakness:-0.8 lower:-0.6 drop:-0.8 ' +
  'dropping:-0.8 sell:-0.6 selling:-0.6 sold:-0.4 short:-0.8 shorting:-0.8 shorted:-0.8 breakdown:-1 loses:-0.8 lose:-0.6 ' +
  'lost:-0.6 losing:-0.8 loss:-0.4 rejection:-0.8 rejected:-0.8 red:-0.6 blood:-1 bloodbath:-1.5 capitulation:-1.2 rekt:-1 ' +
  'resistance:-0.3 overvalued:-1 topped:-1 distribution:-0.6 downtrend:-1 fear:-0.6 panic:-1 scam:-1.2 rug:-1.2 ngmi:-1 ' +
  'bleed:-1 bleeding:-1 correction:-0.6 pullback:-0.4 down:-0.4 fall:-0.6 falling:-0.8 plunge:-1.2 tank:-1 tanking:-1.2 ' +
  'liquidated:-0.5 ugly:-0.8 bad:-0.4 worried:-0.6 underperform:-0.8 dead:-0.8 careful:-0.6 caution:-0.6 cautious:-0.5 ' +
  'frothy:-0.8 overheated:-0.8 overextended:-0.6 overleveraged:-0.6 euphoria:-0.4 trap:-0.8 risky:-0.4')
  .split(/\s+/).filter(Boolean).map((p) => { const [k, v] = p.split(':'); return [k, Number(v)]; }));
const PHRASES = [[/\bup\s+only\b/g, 1.2], [/\ball[\s-]time[\s-]highs?\b/g, 1], [/\bshort\s+squeeze\b/g, 0.8], [/\blong\s+squeeze\b/g, -0.8],
  [/\bhigher\s+highs\b/g, 1], [/\blower\s+lows\b/g, -1], [/\bgolden\s+cross\b/g, 1], [/\bdeath\s+cross\b/g, -1], [/\bsell[\s-]?off\b/g, -1],
  [/\bbuy\s+the\s+dip\b/g, 0.8], [/\bbreak(?:s|ing)?\s+down\b/g, -1], [/\bbreak(?:s|ing)?\s+out\b/g, 1], [/\bto\s+the\s+moon\b/g, 1.5],
  [/\b(?:long|short)[\s-]term\b/g, 0], [/\bnot\s+financial\s+advice\b|\bnfa\b/g, 0], [/\bstop[\s-]?loss\b/g, 0], [/\btake[\s-]?profits?\b/g, 0],
  [/\bstopped\s+out\b/g, -0.3], [/\b(?:careful|don'?t|do\s+not|stop)\s+chas(?:e|ing)\b/g, -0.8], [/\bbull\s+trap\b/g, -1], [/\bbear\s+trap\b/g, 1]];
const EMOJI = [['🚀', 1], ['📈', 1], ['🟢', 0.6], ['💚', 0.5], ['🐂', 1], ['🔥', 0.4], ['💎', 0.3], ['📉', -1], ['🔴', -0.6], ['🩸', -1], ['🐻', -1], ['💀', -0.6], ['😱', -0.6]];
const NEGATOR = /^(?:not|no|never|nor|without|hardly|isn'?t|aren'?t|wasn'?t|weren'?t|don'?t|doesn'?t|didn'?t|won'?t|wouldn'?t|can'?t|cannot|shouldn'?t|ain'?t|nothing)$/;
const INTENSIFIER = /^(?:very|super|extremely|really|so|insanely|massively|hugely|incredibly|mega|ultra)$/;
const DIR_RE = /\b(?:to|see|towards?|target(?:s|ing)?|heading\s+(?:to|for)|going\s+to|retest(?:ing)?|revisit(?:ing)?|tap(?:ping)?)\s+\$?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(k)?(?![\w%])/g;
const squash = (x) => (x === 0 ? 0 : round(x / Math.sqrt(x * x + 3), 3));

function lexScore(seg) {
  let x = 0;
  let s = seg;
  for (const [re, w] of PHRASES) s = s.replace(re, () => { x += w; return ' '; });
  for (const [e, w] of EMOJI) x += Math.min(3, s.split(e).length - 1) * w;
  const words = s.split(/[^a-z0-9'$#]+/).filter(Boolean);
  words.forEach((w, i) => {
    const v = LEX[w.replace(/^[$#]/, '')];
    if (!v) return;
    let k = v;
    const prev = words.slice(Math.max(0, i - 3), i);
    if (prev.some((p) => NEGATOR.test(p))) k *= -0.7;
    if (prev.length && INTENSIFIER.test(prev[prev.length - 1])) k *= 1.5;
    x += k;
  });
  return x;
}

/** "we probably see 85k" is bearish when price (or the previous level mentioned) is above 85k. */
function directionScore(seg, sym, ctx) {
  let x = 0;
  const ctxRef = ctxPrice(ctx, sym);
  DIR_RE.lastIndex = 0;
  let m;
  while ((m = DIR_RE.exec(seg))) {
    const v = normalizeNumber(m[1] + (m[2] || ''), ctxRef);
    let ref = ctxRef;
    if (!ref) {
      const nums = [...seg.slice(0, m.index).matchAll(/\$?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)(k)?(?![\w%])/g)];
      if (nums.length) { const n = nums[nums.length - 1]; ref = normalizeNumber(n[1] + (n[2] || ''), v); }
    }
    if (v && ref && Math.abs(v - ref) / ref > 0.005) x += v > ref ? 0.8 : -0.8;
  }
  return x;
}

function sentimentOf(lc, segs, mentions, ctx, bias) {
  const by = {};
  const all = uniq(mentions.map((m) => m.symbol));
  let total = 0;
  let last = [];
  for (const [s, e, term] of segs) {
    let syms = uniq(mentions.filter((m) => m.start >= s && m.start < e).map((m) => m.symbol));
    if (syms.length) last = syms;
    else syms = last.length ? last : all.length === 1 ? all : [];
    const seg = lc.slice(s, e);
    const x = (lexScore(seg) + directionScore(seg, syms[0], ctx)) * (term.includes('?') ? 0.5 : 1);
    total += x;
    for (const sy of syms) by[sy] = (by[sy] || 0) + x;
  }
  for (const sy of all) if (!(sy in by)) by[sy] = 0;
  if (bias && bias.symbol) { total += bias.x; by[bias.symbol] = (by[bias.symbol] || 0) + bias.x; }
  const bySymbol = {};
  for (const [k, v] of Object.entries(by)) bySymbol[k] = squash(v);
  return { overall: squash(total), bySymbol };
}

// ------------------------------------------------------------------------------------- validation

/**
 * Problems that should block auto-execution of a plan ({ side, entry:{type,low,high}, stopLoss, takeProfits,
 * leverage }) given the current `price` (optional). Messages come from ISSUES.
 */
export function validatePlan(plan, price) {
  if (!isObj(plan)) return [ISSUES.SIDE, ISSUES.NO_ENTRY, ISSUES.NO_SL];
  const issues = [];
  const side = plan.side === 'long' || plan.side === 'short' ? plan.side : null;
  const e = isObj(plan.entry) ? plan.entry : null;
  const px = posNum(price);
  let lo = posNum(e && e.low);
  let hi = posNum(e && e.high);
  if (lo == null) lo = hi;
  if (hi == null) hi = lo;
  if (lo != null && lo > hi) [lo, hi] = [hi, lo];
  const market = !!e && e.type === 'market';
  const refLo = lo != null ? lo : market ? px : null;
  const refHi = hi != null ? hi : market ? px : null;
  if (!side) issues.push(ISSUES.SIDE);
  if (!e || (!market && lo == null)) issues.push(ISSUES.NO_ENTRY);
  const sl = posNum(plan.stopLoss);
  if (sl == null) issues.push(ISSUES.NO_SL);
  else if (side && refLo != null) {
    const mid = (refLo + refHi) / 2;
    if (side === 'long' ? sl >= refLo : sl <= refHi) issues.push(ISSUES.SL_SIDE);
    else if (Math.abs(sl - mid) / mid > 0.5) issues.push(ISSUES.SL_FAR);
  }
  const tps = Array.isArray(plan.takeProfits) ? plan.takeProfits.map(posNum).filter((v) => v != null) : [];
  if (side && refLo != null && tps.some((tp) => (side === 'long' ? tp <= refHi : tp >= refLo))) issues.push(ISSUES.TP_SIDE);
  if (px && lo != null && Math.abs((lo + hi) / 2 - px) / px > 0.15) issues.push(ISSUES.FAR);
  const lev = posNum(plan.leverage);
  if (lev != null && lev > 50) issues.push(ISSUES.LEVERAGE);
  return issues;
}

// ------------------------------------------------------------------------------------- formatting

/** 95000 -> '95,000'; 2.31 -> '2.31'; 0.000123 -> '0.000123'. Locale independent. */
export function formatPrice(v) {
  if (!isNum(v)) return '?';
  const a = Math.abs(v);
  const d = a >= 1000 ? 2 : a >= 1 ? 4 : 6;
  const [i, f] = round(v, d).toFixed(d).replace(/\.?0+$/, '').split('.');
  const ii = i.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return f ? `${ii}.${f}` : ii;
}

const ACTION_TEXT = { cancel: 'cancel order', close: 'close position', move_sl: 'move stop', breakeven: 'stop to breakeven',
  move_tp: 'new take profit', partial_close: 'take partial profit', add: 'add to position', tp_hit: 'take profit hit',
  sl_hit: 'stop loss hit', hold: 'hold' };

function summarize(r) {
  if (r.kind === 'trade_plan') {
    const e = r.entry;
    let head = `${(r.side || '?').toUpperCase()} ${r.symbol || '?'}`;
    if (e && e.type === 'market') head += e.low != null ? ` @ market (~${formatPrice(e.low)}${e.high != null && e.high !== e.low ? `–${formatPrice(e.high)}` : ''})` : ' @ market';
    else if (e && e.low != null) head += e.high != null && e.high !== e.low ? ` ${formatPrice(e.low)}–${formatPrice(e.high)}` : ` ${formatPrice(e.low)}`;
    const parts = [head, r.stopLoss != null ? `SL ${formatPrice(r.stopLoss)}` : 'no SL'];
    if (r.takeProfits.length) parts.push(`TP ${r.takeProfits.map(formatPrice).join(' / ')}`);
    if (r.leverage != null) parts.push(`${r.leverage}x`);
    if (r.timeframe) parts.push(r.timeframe);
    return parts.join(' · ');
  }
  if (r.kind === 'update' && r.update) {
    const u = r.update;
    let s = `UPDATE${r.symbol ? ` ${r.symbol}` : ''}: ${ACTION_TEXT[u.action] || u.action}`;
    if (u.value != null) s += `${u.action === 'move_sl' || u.action === 'move_tp' ? ' to' : ' at'} ${formatPrice(u.value)}`;
    if (u.percent != null) s += ` ${u.percent}%`;
    return s + (u.targetPlanId ? ` (plan ${u.targetPlanId})` : ' (no target plan)');
  }
  if (r.kind === 'commentary') {
    const label = r.sentiment > 0.2 ? 'bullish' : r.sentiment < -0.2 ? 'bearish' : 'neutral';
    const syms = Object.keys(r.sentimentBySymbol || {});
    return `Commentary${syms.length ? ` on ${syms.join(', ')}` : ''} · ${label} (${r.sentiment >= 0 ? '+' : ''}${r.sentiment.toFixed(2)})`;
  }
  return 'Not trading related';
}

// ---------------------------------------------------------------------------------------- analyze

const TYPICAL_MIN = { BTC: 5000, ETH: 100 }; // only used to restore a dropped 'k' when no price is known
const ctxAssets = (ctx) => (Array.isArray(ctx.assets) && ctx.assets.length ? ctx.assets.map(upper).filter(Boolean) : DEFAULT_ASSETS.slice());

function ctxPrice(ctx, sym) {
  if (!sym || !ctx || !isObj(ctx.prices)) return null;
  return posNum(ctx.prices[sym]) || posNum(ctx.prices[sym.toLowerCase()]) || null;
}

function baseResult() {
  return { kind: 'irrelevant', symbol: null, supported: false, side: null, entry: null, stopLoss: null, takeProfits: [], leverage: null,
    timeframe: null, update: null, sentiment: 0, sentimentBySymbol: {}, confidence: 0.5, issues: [], reasons: [], summary: '' };
}

/** Turn raw tokens into price levels for `symbol` (thousands inference + plausibility vs the current price). */
function priceTokens(toks, symbol, ctx, extraRef) {
  const ctxRef = ctxPrice(ctx, symbol);
  const kTok = toks.find((x) => !x.skip && x.suffixed);
  const ref = ctxRef || posNum(extraRef) || (kTok ? kTok.value : null);
  const typical = TYPICAL_MIN[symbol];
  const out = [];
  for (const tk of toks) {
    if (tk.skip) continue;
    let v = tk.value;
    if (!tk.suffixed && v < 1000) {
      if (ref) v = normalizeNumber(v, ref);
      else if (typical && v < typical && v * 1000 >= typical) v = round(v * 1000);
    }
    if (!(v > 0) || (ctxRef && (v < ctxRef * 0.2 || v > ctxRef * 5))) continue;
    tk.price = v;
    out.push(tk);
  }
  return out;
}

function geometrySide(mid, sl, tps) {
  if (!(mid > 0)) return null;
  const votes = [];
  if (sl != null) votes.push(sl < mid ? 'long' : 'short');
  for (const tp of tps) votes.push(tp > mid ? 'long' : 'short');
  return votes.length && votes.every((v) => v === votes[0]) ? votes[0] : null;
}

/** Classify one tweet. Never throws. See the module header for the result shape. */
export function analyzeTweet(text, ctx = {}) {
  try {
    return analyze(text, isObj(ctx) ? ctx : {});
  } catch (e) {
    const r = baseResult();
    r.issues.push('analyzer error');
    r.reasons.push(`analyzer error: ${(e && e.message) || e}`);
    r.confidence = 0;
    r.summary = 'Could not analyze tweet';
    return r;
  }
}

function analyze(text, ctx) {
  const r = baseResult();
  const assets = ctxAssets(ctx);
  const plans = Array.isArray(ctx.openPlans) ? ctx.openPlans.filter(isObj) : [];
  const rawText = typeof text === 'string' ? text : text == null ? '' : String(text);
  const t = clean(rawText);
  const lc = t.toLowerCase();
  if (!lc.trim()) {
    r.confidence = 0.99;
    r.reasons.push('empty tweet');
    r.summary = 'Empty tweet';
    return r;
  }
  const segs = segments(t);
  const mentions = findAssets(t);
  const symbols = uniq(mentions.map((m) => m.symbol));
  const quoted = typeof ctx.quotedText === 'string' ? uniq(findAssets(clean(ctx.quotedText)).map((m) => m.symbol)) : [];
  const toks = extractNumbers(t);
  const kws = assignSections(lc, segs, toks);
  const sides = findSides(lc, segs);
  const isRT = /^\s*(?:rt\b|retweeted\b)/i.test(rawText) || /\bretweeted\b/i.test(rawText);
  const upd = isRT ? null : detectUpdate(lc);
  const finance = symbols.length > 0 || sides.length > 0 || !!upd || FINANCE_RE.test(lc) || /\$\d/.test(t);
  if (symbols.length) r.reasons.push(`assets: ${symbols.join(', ')}`);
  if (isRT) r.reasons.push("retweet — not the author's own call");

  // ---- side words
  const live = sides.filter((s) => !s.excluded && !s.negated && !s.question);
  const strongSides = live.filter((s) => !s.weak);
  const pool = strongSides.length ? strongSides : live;
  const anchor = pool[0] || null;
  let side = anchor ? anchor.side : null;
  const contradictory = pool.some((s) => s.side === 'long') && pool.some((s) => s.side === 'short');
  const anySide = sides.some((s) => !s.excluded);
  if (sides.some((s) => s.question && !s.excluded)) r.reasons.push('side word is inside a question');
  if (sides.some((s) => s.negated && !s.excluded)) r.reasons.push('side word is negated');

  // ---- symbol: the mention nearest the side word (same sentence first)
  let symbol = null;
  if (mentions.length) {
    if (anchor) {
      const d = (m) => Math.abs(m.start - anchor.pos) + (segIndex(segs, m.start) === anchor.seg ? 0 : 1e4);
      symbol = mentions.slice().sort((a, b) => d(a) - d(b))[0].symbol;
    } else symbol = mentions[0].symbol;
  }
  const open = openPlansOf(plans);
  const replyPlan = ctx.inReplyToId != null && ctx.inReplyToId !== '' ? open.find((p) => p.tweet_id != null && String(p.tweet_id) === String(ctx.inReplyToId)) : null;
  let planSymbol = symbol;
  let inferred = false;
  if (!planSymbol && side) {
    const s2 = replyPlan ? upper(replyPlan.symbol) : quoted.length === 1 ? quoted[0] : null;
    if (s2) { planSymbol = s2; inferred = true; }
  }

  // ---- levels
  const priced = priceTokens(toks, planSymbol, ctx);
  const firstLevel = kws.find((k) => k.type === 'sl' || k.type === 'tp');
  const levelPos = firstLevel ? firstLevel.pos : Infinity;
  const market = MARKET_RE.test(lc);
  // "could see 100k" / "heading to 100k" are predictions, not entries ("94k to 95k" stays a range)
  const isPrediction = (x) => {
    const pre = lc.slice(Math.max(0, x.start - 24), x.start);
    return PREDICT_BEFORE.test(pre) || (/\bto\s+\$?$/.test(pre) && !x.prev);
  };
  let entryToks = priced.filter((x) => x.section === 'entry' && !isPrediction(x));
  if (!entryToks.length && !market) {
    const cand = priced.filter((x) => x.section === 'none' && x.start < levelPos && !isPrediction(x));
    if (cand.length) entryToks = cand[0].next && cand.includes(cand[0].next) ? [cand[0], cand[0].next] : [cand[0]];
  }
  if (entryToks.length > 1) {
    const f = entryToks[0].price;
    const kept = entryToks.filter((x) => Math.abs(x.price - f) / f <= 0.3);
    if (kept.length < entryToks.length) r.reasons.push('ignored outlier entry numbers');
    entryToks = kept;
  }
  const entryVals = entryToks.map((x) => x.price);
  const slTok = priced.find((x) => x.section === 'sl');
  const sl = slTok ? slTok.price : null;
  const tps = uniq(priced.filter((x) => x.section === 'tp').map((x) => x.price)).filter((v) => v !== sl);
  const exec = EXEC_RE.test(lc);
  const entryMid = entryVals.length ? (Math.min(...entryVals) + Math.max(...entryVals)) / 2 : ctxPrice(ctx, planSymbol);
  const geo = geometrySide(entryMid, sl, tps);
  if (contradictory) {
    r.reasons.push('both long and short wording');
    if (geo) side = geo;
  }
  const geometryOnly = !side && !anySide && !isRT && !upd && !!geo && entryVals.length > 0 && sl != null && tps.length > 0 && !!planSymbol;
  if (geometryOnly) { side = geo; r.reasons.push(`no side word; ${geo} inferred from levels`); }
  if (side === 'long') tps.sort((a, b) => a - b);
  else if (side === 'short') tps.sort((a, b) => b - a);

  // ---- wording around the side word
  let conditional = false;
  let hedged = false;
  if (anchor) {
    const prevSeg = segs[Math.max(0, anchor.seg - 1)];
    const seg = segs[anchor.seg];
    conditional = COND_RE.test(lc.slice(prevSeg[0], seg[1]));
    hedged = HEDGE_RE.test(lc.slice(prevSeg[0], anchor.pos));
  }
  const structure = entryVals.length > 0 || market || sl != null || tps.length > 0 || exec;
  const weakOnly = !strongSides.length && live.length > 0;
  const why = [];
  let planOk = (!!side && !isRT && structure) || geometryOnly;
  if (planOk && weakOnly && side === 'short' && sl == null) { planOk = false; why.push('sell wording without a stop'); }
  if (planOk && weakOnly && side === 'long' && sl == null && !entryVals.length && !market) { planOk = false; why.push('buy wording without levels'); }
  if (planOk && (conditional || hedged) && sl == null) { planOk = false; why.push(conditional ? 'conditional idea without a stop' : 'tentative idea without a stop'); }
  if (planOk && !planSymbol) { planOk = false; why.push('no asset mentioned'); }
  if (side && !structure && !isRT) why.push('side mentioned without entry or levels');
  const planStrong = planOk && (entryVals.length > 0 || market) && sl != null;

  // ---- updates to open plans
  if (upd) {
    let updSymbol = null;
    if (mentions.length) updSymbol = mentions.slice().sort((a, b) => Math.abs(a.start - upd.index) - Math.abs(b.start - upd.index))[0].symbol;
    else if (quoted.length === 1) updSymbol = quoted[0];
    const target = resolveTarget(plans, ctx, updSymbol);
    const author = normAuthor(ctx.author);
    const candidate = !!target.plan || open.some((p) => !author || normAuthor(p.author) === author);
    const updSeg = segs[segIndex(segs, upd.index)] || [0, lc.length];
    const instruction = planStrong && PLAN_INSTRUCTIONS.has(upd.action) && FUTURE_RE.test(lc.slice(updSeg[0], updSeg[1]));
    const takePlan = instruction || (planStrong && !target.plan && upd.action === 'add');
    if (!takePlan && (upd.strong || candidate)) {
      const plan = target.plan;
      const sym = updSymbol || (plan ? upper(plan.symbol) || null : null);
      const ref = plan ? posNum(plan.entry_low) || posNum(plan.entry_high) || posNum(plan.stop_loss) : null;
      const after = priceTokens(toks, sym, ctx, ref).filter((x) => x.start >= upd.index);
      const valued = ['move_sl', 'move_tp', 'add', 'close', 'partial_close', 'sl_hit'].includes(upd.action);
      r.kind = 'update';
      r.symbol = sym;
      r.supported = !!sym && assets.includes(sym);
      r.side = plan && (plan.side === 'long' || plan.side === 'short') ? plan.side : side;
      r.update = { action: upd.action, value: valued && after.length ? after[0].price : null,
        percent: upd.action === 'partial_close' ? percentOf(lc) : null, targetPlanId: plan ? String(plan.id) : null };
      r.reasons.push(`update: ${upd.action} ("${upd.text.trim()}")`);
      if (upd.all.length > 1) r.reasons.push(`also mentions: ${upd.all.filter((a) => a !== upd.action).join(', ')}`);
      if (plan) r.reasons.push(`target plan ${plan.id}: ${target.reason}`);
      else {
        r.issues.push(target.issue);
        r.reasons.push(target.reason || (target.candidates > 1 ? `${target.candidates} open plans could match` : 'no open plan'));
      }
      if (upd.others.length) { r.issues.push(ISSUES.MULTI_ACTION); r.reasons.push(`actions: ${[upd.action, ...upd.others].join(', ')}`); }
      if (sym && !r.supported) r.issues.push(ISSUES.UNSUPPORTED);
      const s = sentimentOf(lc, segs, mentions, ctx);
      r.sentiment = s.overall;
      r.sentimentBySymbol = s.bySymbol;
      r.issues = uniq(r.issues.filter(Boolean));
      r.confidence = round(clamp(0.5 + (upd.strong ? 0.15 : 0) + (plan ? 0.25 : 0) - 0.1 * r.issues.length, 0.05, 0.97), 2);
      r.summary = summarize(r);
      return r;
    }
    r.reasons.push(takePlan ? `"${upd.text.trim()}" but no open plan — treated as a new plan` : `"${upd.text.trim()}" looks like an update but there is no open plan`);
  }

  // ---- new trade plan
  if (planOk) {
    r.kind = 'trade_plan';
    r.symbol = planSymbol;
    r.supported = assets.includes(planSymbol);
    r.side = side;
    if (entryVals.length) {
      const lo = Math.min(...entryVals);
      const hi = Math.max(...entryVals);
      r.entry = { type: market ? 'market' : lo === hi ? 'limit' : 'zone', low: lo, high: hi };
    } else {
      r.entry = { type: 'market', low: null, high: null };
      if (!market) r.reasons.push('no entry price given — treated as market');
    }
    r.stopLoss = sl;
    r.takeProfits = tps;
    r.leverage = findLeverage(lc);
    r.timeframe = findTimeframe(lc);
    const price = ctxPrice(ctx, planSymbol);
    r.issues.push(...validatePlan(r, price));
    if (contradictory) r.issues.push(ISSUES.CONTRADICT);
    if (geometryOnly) r.issues.push(ISSUES.SIDE);
    if (!r.supported) r.issues.push(ISSUES.UNSUPPORTED);
    if (symbols.length > 1) r.issues.push(ISSUES.MULTI);
    if (inferred) r.issues.push(ISSUES.INFERRED);
    if (conditional) r.issues.push(ISSUES.CONDITIONAL);
    if (hedged) r.issues.push(ISSUES.TENTATIVE);
    r.reasons.push(`${side} ${planSymbol}${anchor ? ` ("${anchor.word}")` : ''}`);
    if (r.entry.low != null && price) r.reasons.push(`entry is ${round((Math.abs((r.entry.low + r.entry.high) / 2 - price) / price) * 100, 1)}% from the current price`);
    if (!r.supported) r.reasons.push(`${planSymbol} is not in the supported assets (${assets.join(', ')})`);
    const s = sentimentOf(lc, segs, mentions, ctx, { symbol: planSymbol, x: side === 'long' ? 2 : -2 });
    r.sentiment = s.overall;
    r.sentimentBySymbol = s.bySymbol;
    r.issues = uniq(r.issues);
    const levels = (entryVals.length || market ? 0.15 : 0) + (sl != null ? 0.15 : 0) + (tps.length ? 0.1 : 0) + (strongSides.length ? 0.05 : 0);
    r.confidence = round(clamp(0.45 + levels - 0.08 * r.issues.length, 0.05, 0.97), 2);
    r.summary = summarize(r);
    return r;
  }

  // ---- commentary / irrelevant
  const s = sentimentOf(lc, segs, mentions, ctx);
  r.sentiment = s.overall;
  r.sentimentBySymbol = s.bySymbol;
  if (!finance) {
    r.kind = 'irrelevant';
    r.confidence = 0.85;
    r.reasons.push('no trading content');
  } else {
    r.kind = 'commentary';
    r.symbol = symbols[0] || null;
    r.supported = !!r.symbol && assets.includes(r.symbol);
    r.reasons.push(...why);
    r.confidence = anySide || upd ? 0.6 : 0.75;
  }
  r.summary = summarize(r);
  return r;
}

// -------------------------------------------------------------------------------------------- LLM

function llmSchema() {
  const numOrNull = () => ({ type: ['number', 'null'] });
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    title: 'TweetAnalysis',
    type: 'object',
    additionalProperties: false,
    required: ['kind', 'symbol', 'side', 'entry', 'stopLoss', 'takeProfits', 'leverage', 'timeframe', 'update', 'sentiment', 'confidence', 'summary'],
    properties: {
      kind: { type: 'string', enum: KINDS.slice() },
      symbol: { type: ['string', 'null'], description: 'Base asset ticker such as BTC; null if none' },
      side: { type: ['string', 'null'], enum: ['long', 'short', null] },
      entry: {
        type: ['object', 'null'],
        additionalProperties: false,
        required: ['type', 'low', 'high'],
        properties: { type: { type: 'string', enum: ['market', 'limit', 'zone'] }, low: numOrNull(), high: numOrNull() },
      },
      stopLoss: numOrNull(),
      takeProfits: { type: 'array', items: { type: 'number' } },
      leverage: numOrNull(),
      timeframe: { type: ['string', 'null'] },
      update: {
        type: ['object', 'null'],
        additionalProperties: false,
        required: ['action', 'value', 'percent', 'targetPlanId'],
        properties: {
          action: { type: 'string', enum: UPDATE_ACTIONS.slice() },
          value: numOrNull(),
          percent: { type: ['number', 'null'], minimum: 0, maximum: 100 },
          targetPlanId: { type: ['string', 'null'] },
        },
      },
      sentiment: { type: 'number', minimum: -1, maximum: 1 },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      summary: { type: 'string' },
    },
  };
}

/** Prompt + JSON schema for an LLM second opinion on the same tweet. */
export function buildLlmRequest(text, ctx = {}) {
  const c = isObj(ctx) ? ctx : {};
  const assets = ctxAssets(c);
  const tweet = (typeof text === 'string' ? text : text == null ? '' : String(text)).slice(0, 2000);
  const system = [
    'You classify tweets from crypto traders for a personal trading dashboard that can place orders automatically. Mistakes cost real money: be conservative and never guess.',
    `Supported assets: ${assets.join(', ')}. Other assets may be reported with their ticker as symbol, but they cannot be traded here.`,
    'Reply with ONLY one JSON object that matches the provided JSON schema: no prose, no markdown fences.',
    '',
    'kind:',
    '- "trade_plan": the author clearly states a NEW directional trade (long or short) on ONE specific asset, with an entry (price, range, or here/now/at market) and/or a stop loss / targets.',
    '- "update": the author changes a plan that is already open: cancel, close, move_sl, breakeven, move_tp, partial_close, add, tp_hit, sl_hit, hold.',
    '- "commentary": opinions, analysis, questions, conditional ideas ("if BTC loses 90k we see 85k"), price predictions without an entry, retweets, memes.',
    '- "irrelevant": nothing about markets or trading.',
    '',
    'Rules:',
    '- Questions ("would you long here?"), negations ("not shorting this"), hypotheticals and "long term" talk are never trade plans.',
    '- "stop 3720" inside a plan is its stop loss. A bare "Stop" replying to an open plan is an update with action "cancel"; with no open plan it is commentary.',
    '- Numbers: 95k = 95000, 1.2m = 1200000; strip $ and commas. Ignore percentages, timeframes (4h, 15m), dates, @handles, ordinals (1st target) and leverage numbers. If a price is missing its thousands (BTC "95-96" while BTC trades near 95,500) scale it using the current prices. Never scale XRP or SOL prices that are already plausible.',
    '- entry.type: "market" for here/now/at market/cmp (low/high null unless a price is given), "zone" for a range (low < high), "limit" for one price (low = high).',
    '- takeProfits in the order they would be hit: ascending for longs, descending for shorts. leverage as a number (10x -> 10). timeframe as "15m", "1h", "4h", "1d", "1w" or "scalp" / "swing" / "position".',
    '- Updates: update.targetPlanId is the id of the open plan being changed: first the plan whose tweet_id equals the in-reply-to tweet id, else the most recent open plan by the same author for the mentioned asset, else the only open plan by that author. If it is still ambiguous use null. update.value is the new price (stop, target, add or exit price) or null; update.percent is the share being closed (half = 50) or null.',
    '- For kinds other than trade_plan set entry and stopLoss to null and takeProfits to []; update is null unless kind is "update".',
    '- sentiment: -1 very bearish .. 1 very bullish. confidence: 0..1, how sure you are about kind and fields. summary: one plain-English line such as "LONG BTC 95,000–95,800 · SL 93,900 · TP 97,000 / 99,000 · 10x".',
  ].join('\n');
  const lines = [`Tweet${c.author ? ` by @${normAuthor(c.author)}` : ''}:`, '"""', tweet, '"""'];
  if (c.inReplyToId != null && c.inReplyToId !== '') lines.push(`In reply to tweet id: ${c.inReplyToId}`);
  if (typeof c.quotedText === 'string' && c.quotedText.trim()) lines.push('Quoted tweet (context only):', '"""', c.quotedText.slice(0, 1000), '"""');
  const prices = isObj(c.prices) ? Object.entries(c.prices).filter(([, v]) => posNum(v)).map(([k, v]) => `${upper(k)}=${posNum(v)}`) : [];
  lines.push(`Current prices: ${prices.length ? prices.join(', ') : 'unknown'}`);
  const open = openPlansOf(Array.isArray(c.openPlans) ? c.openPlans : []).sort((a, b) => planTime(b) - planTime(a)).slice(0, 20);
  if (open.length) {
    lines.push('Open plans (id | asset side | entry | SL | TPs | status | tweet_id | author | created_at):');
    for (const p of open) {
      const tp = Array.isArray(p.take_profits) && p.take_profits.length ? p.take_profits.join('/') : '-';
      lines.push(`- ${p.id} | ${upper(p.symbol) || '?'} ${p.side || '?'} | ${p.entry_low ?? '?'}-${p.entry_high ?? '?'} | SL ${p.stop_loss ?? '-'} | TP ${tp} | ${p.status || 'open'} | ${p.tweet_id ?? '-'} | @${normAuthor(p.author) || '?'} | ${p.created_at ?? '-'}`);
    }
  } else lines.push('Open plans: none');
  return { system, user: lines.join('\n'), schema: llmSchema() };
}

function parseLlm(llm) {
  if (typeof llm === 'string') {
    const s = llm.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
    for (const cand of [s, (/\{[\s\S]*\}/.exec(s) || [])[0]]) {
      if (!cand) continue;
      try {
        const v = JSON.parse(cand);
        if (isObj(v)) return v;
      } catch (_) { /* try the next candidate */ }
    }
    return null;
  }
  return isObj(llm) ? llm : null;
}

/**
 * Combine the deterministic result with an LLM answer (object or JSON string; null/garbage tolerated).
 * LLM fields win when present and plausible; validation, issues, summary and confidence are recomputed.
 */
export function mergeWithLlm(deterministic, llm, ctx = {}) {
  const c = isObj(ctx) ? ctx : {};
  try {
    return merge(deterministic, llm, c);
  } catch (e) {
    const out = { ...baseResult(), ...(isObj(deterministic) ? deterministic : {}) };
    out.reasons = [...(Array.isArray(out.reasons) ? out.reasons : []), `merge failed: ${(e && e.message) || e}`];
    return out;
  }
}

function merge(det0, llm, ctx) {
  const det = isObj(det0) ? det0 : analyzeTweet('', ctx);
  const out = JSON.parse(JSON.stringify({ ...baseResult(), ...det }));
  if (!KINDS.includes(out.kind)) out.kind = 'commentary';
  out.issues = Array.isArray(out.issues) ? out.issues.filter((i) => typeof i === 'string') : [];
  out.reasons = Array.isArray(out.reasons) ? out.reasons : [];
  out.takeProfits = Array.isArray(out.takeProfits) ? out.takeProfits : [];
  out.sentimentBySymbol = isObj(out.sentimentBySymbol) ? out.sentimentBySymbol : {};
  if (!isNum(out.sentiment)) out.sentiment = 0;
  const L = parseLlm(llm);
  if (!L) {
    out.reasons.push('LLM result unavailable — deterministic only');
    return out;
  }
  const assets = ctxAssets(ctx);
  const disagree = [];
  const lk = KINDS.includes(L.kind) ? L.kind : null;
  const ls = typeof L.symbol === 'string' ? resolveAsset(L.symbol) || (/^[A-Za-z]{2,10}$/.test(L.symbol.trim()) ? upper(L.symbol) : null) : null;
  const lside = L.side === 'long' || L.side === 'short' ? L.side : null;
  if (lk && lk !== out.kind) disagree.push(`kind (${out.kind} vs ${lk})`);
  if (lside && out.side && lside !== out.side) disagree.push(`side (${out.side} vs ${lside})`);
  if (ls && out.symbol && ls !== out.symbol) disagree.push(`symbol (${out.symbol} vs ${ls})`);

  let kind = lk || out.kind;
  const symbol = ls || out.symbol;
  const side = lside || out.side;
  if (kind === 'trade_plan' && (!symbol || !side)) kind = out.kind === 'trade_plan' ? 'commentary' : out.kind;
  const detUpdate = isObj(out.update) ? out.update : null;
  const lu = isObj(L.update) && UPDATE_ACTIONS.includes(L.update.action) ? L.update : null;
  if (kind === 'update' && !lu && !detUpdate) kind = out.kind === 'update' ? 'commentary' : out.kind;
  out.kind = kind;
  out.symbol = symbol || null;
  out.supported = !!out.symbol && assets.includes(out.symbol);
  const price = ctxPrice(ctx, out.symbol);
  const detEntry = isObj(out.entry) ? posNum(out.entry.low) || posNum(out.entry.high) : null;
  const ref = price || detEntry;
  const [minR, maxR] = price ? [0.5, 1.5] : [0.2, 5];
  let rejected = 0;
  const plausible = (v) => {
    const n = posNum(v);
    return n == null || (ref && (n < ref * minR || n > ref * maxR)) ? null : n;
  };

  if (kind === 'trade_plan') {
    out.side = side;
    out.update = null;
    if (isObj(L.entry) && ['market', 'limit', 'zone'].includes(L.entry.type)) {
      let lo = plausible(L.entry.low);
      let hi = plausible(L.entry.high);
      if ((L.entry.low != null && lo == null) || (L.entry.high != null && hi == null)) { rejected++; out.reasons.push('LLM entry implausible — kept deterministic entry'); }
      else {
        if (lo == null) lo = hi;
        if (hi == null) hi = lo;
        if (lo != null && lo > hi) [lo, hi] = [hi, lo];
        if (L.entry.type === 'market' || lo != null) out.entry = { type: L.entry.type === 'market' ? 'market' : lo === hi ? 'limit' : 'zone', low: lo, high: hi };
      }
    }
    if (!isObj(out.entry)) out.entry = { type: 'market', low: null, high: null };
    if (L.stopLoss != null) {
      const v = plausible(L.stopLoss);
      if (v != null) out.stopLoss = v;
      else { rejected++; out.reasons.push('LLM stop loss implausible — kept deterministic stop'); }
    }
    if (Array.isArray(L.takeProfits) && L.takeProfits.length) {
      const v = L.takeProfits.map(plausible).filter((x) => x != null);
      if (v.length === L.takeProfits.length) out.takeProfits = uniq(v);
      else { rejected++; out.reasons.push('LLM targets implausible — kept deterministic targets'); }
    }
    const lev = posNum(L.leverage);
    if (lev != null && lev <= 200) out.leverage = lev;
    if (typeof L.timeframe === 'string' && L.timeframe.trim() && L.timeframe.trim().length <= 12) out.timeframe = L.timeframe.trim();
    out.takeProfits = out.takeProfits.filter((v) => posNum(v) != null);
    if (out.side === 'long') out.takeProfits.sort((a, b) => a - b);
    else if (out.side === 'short') out.takeProfits.sort((a, b) => b - a);
  } else if (kind === 'update') {
    const openIds = new Set(openPlansOf(Array.isArray(ctx.openPlans) ? ctx.openPlans : []).map((p) => String(p.id)));
    const ltid = lu && lu.targetPlanId != null && openIds.has(String(lu.targetPlanId)) ? String(lu.targetPlanId) : null;
    if (lu && detUpdate && lu.action !== detUpdate.action) disagree.push(`update action (${detUpdate.action} vs ${lu.action})`);
    if (ltid && detUpdate && detUpdate.targetPlanId && ltid !== detUpdate.targetPlanId) disagree.push('target plan');
    const action = lu ? lu.action : detUpdate.action;
    const value = lu && lu.value != null ? plausible(lu.value) : null;
    out.update = {
      action,
      value: value != null ? value : detUpdate ? detUpdate.value : null,
      percent: lu && isNum(lu.percent) ? clamp(lu.percent, 0, 100) : detUpdate ? detUpdate.percent : null,
      targetPlanId: (detUpdate && detUpdate.targetPlanId) || ltid,
    };
    const plan = out.update.targetPlanId ? openPlansOf(ctx.openPlans || []).find((p) => String(p.id) === out.update.targetPlanId) : null;
    if (plan) {
      if (!out.symbol) { out.symbol = upper(plan.symbol) || null; out.supported = !!out.symbol && assets.includes(out.symbol); }
      if (plan.side === 'long' || plan.side === 'short') out.side = plan.side;
    }
    out.entry = null;
    out.stopLoss = null;
    out.takeProfits = [];
    out.leverage = null;
  } else {
    Object.assign(out, { side: null, entry: null, stopLoss: null, takeProfits: [], leverage: null, timeframe: null, update: null });
  }

  if (isNum(L.sentiment)) {
    out.sentiment = round(clamp(L.sentiment, -1, 1), 3);
    const keys = Object.keys(out.sentimentBySymbol);
    if (out.symbol && (!keys.length || (keys.length === 1 && keys[0] === out.symbol))) out.sentimentBySymbol = { [out.symbol]: out.sentiment };
  }

  // issues: keep the text-level ones that still apply, recompute validation
  const isValidation = (i) => VALIDATION_ISSUES.includes(i);
  const updateIssue = (i) => i === ISSUES.TARGET || i === ISSUES.NO_PLAN || i === ISSUES.MULTI_ACTION;
  const keep = out.issues.filter((i) => !isValidation(i) && i !== ISSUES.UNSUPPORTED && i !== ISSUES.DISAGREE);
  let issues = [];
  if (kind === 'trade_plan') {
    issues = [...keep.filter((i) => !updateIssue(i)), ...validatePlan(out, price)];
    if (out.symbol && !out.supported) issues.push(ISSUES.UNSUPPORTED);
  } else if (kind === 'update') {
    issues = keep.filter(updateIssue);
    if (out.update.targetPlanId) issues = issues.filter((i) => i !== ISSUES.TARGET && i !== ISSUES.NO_PLAN);
    else if (!issues.includes(ISSUES.TARGET) && !issues.includes(ISSUES.NO_PLAN)) issues.push(openIds(ctx).length ? ISSUES.TARGET : ISSUES.NO_PLAN);
    if (out.symbol && !out.supported) issues.push(ISSUES.UNSUPPORTED);
  }
  if (disagree.length) {
    issues.push(ISSUES.DISAGREE);
    out.reasons.push(`analyzers disagree on ${disagree.join(', ')}`);
  }
  out.issues = uniq(issues);

  const dc = isNum(det.confidence) ? clamp(det.confidence, 0, 1) : 0.5;
  const lc = isNum(L.confidence) ? clamp(L.confidence, 0, 1) : null;
  let conf = lc == null ? dc : (dc + lc) / 2;
  if (disagree.length) conf = Math.min(conf, 0.5) - 0.1 * disagree.length;
  else if (rejected) conf = Math.min(conf, dc) - 0.1 * rejected;
  else if (lc != null && lk === det.kind) conf += 0.1;
  out.confidence = round(clamp(conf, 0, 1), 2);
  out.reasons.push('merged with LLM');
  out.summary = summarize(out);
  return out;
}

const openIds = (ctx) => openPlansOf(Array.isArray(ctx.openPlans) ? ctx.openPlans : []).map((p) => String(p.id));
