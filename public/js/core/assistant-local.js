// Offline "brain" for the Artha and Artha Trade assistants. Used when the AI endpoint is
// unavailable (demo mode, local preview, no key, errors): it answers common questions from the
// app context alone. Every number comes from the context; nothing is invented.
// Pure ES module (browser + Node): no window, document or process.
//
//   localAnswer(question, context) → markdown string (never throws)
//   detectIntent(question, context) → intent id such as 'budget', 'positions' or 'unknown'
//   QUICK_PROMPTS = { artha: [...6], trade: [...6] }
//
// Context shapes are documented with the /api/chat endpoint; every field is optional.
import {
  suggestTrade, describeSetup, normalizePosition, parseScore, toNum, usd, px, signed, fmtR, fmtFunding, rate,
  cleanAsset, assetPattern,
} from '../../trade/js/core/suggestions.js';

export const QUICK_PROMPTS = {
  artha: [
    'How am I doing this month?',
    'Am I over budget?',
    'How much did I spend on food?',
    'What are my biggest expenses?',
    'Which bills are due soon?',
    'How can I save more?',
  ],
  trade: [
    'How is my P&L today?',
    'Explain my open positions',
    'How is BTC looking?',
    'Any important news?',
    "What's my win rate?",
    'What should I do now?',
  ],
};

const MINUS = '\u2212';

// ---------------------------------------------------------------- safe accessors & formatting

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === 'object') : []);
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const tip = (s) => `_${s}_`;
const sum = (xs) => xs.reduce((a, b) => a + (b || 0), 0);

/** Short single-line text from a string/number field ('' for anything else). */
function text(v, max = 80) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** inr(124856) → '₹1,24,856' (Indian grouping, whole rupees); negatives use a real minus sign. */
export function inr(v, { sign = false } = {}) {
  const n = toNum(v) ?? 0;
  const r = Math.round(Math.abs(n));
  const digits = String(r);
  const head = digits.slice(0, -3);
  const body = `₹${head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : ''}${digits.slice(-3)}`;
  if (n < 0 && r) return MINUS + body;
  return sign && n > 0 && r ? `+${body}` : body;
}

const pctText = (r, dp = 0) => (Number.isFinite(r) ? `${r < 0 ? MINUS : ''}${Math.abs(r * 100).toFixed(dp)}%` : '—');
const count = (n) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
const plural = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const qty = (n) => String(Number(n.toFixed(6)));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function dayStamp(s) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(typeof s === 'string' ? s : '');
  return m ? Date.UTC(+m[1], +m[2] - 1, m[3] ? +m[3] : 1) : null;
}
function fmtDay(s) {
  const t = dayStamp(s);
  if (t == null) return text(s, 20);
  const d = new Date(t);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
function fmtMonthYear(s) {
  const t = dayStamp(s);
  if (t == null) return text(s, 20);
  const d = new Date(t);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
function daysUntil(today, s) {
  const a = dayStamp(today);
  const b = dayStamp(s);
  return a == null || b == null ? null : Math.round((b - a) / 86400000);
}
function dueText(days, due) {
  if (days == null) return due ? `due ${fmtDay(due)}` : 'due date not set';
  if (days === 0) return 'due **today**';
  if (days === 1) return `due tomorrow (${fmtDay(due)})`;
  if (days > 1) return `due ${fmtDay(due)} (in ${days} days)`;
  return `**overdue** since ${fmtDay(due)}`;
}
const noData = (what, how) => `I don't have ${what} yet. ${how}`;

// ---------------------------------------------------------------- question normalisation (typo tolerant)

const PHRASES = [
  [/\bp\s*(?:&|and|n|\/)\s*l\b/g, ' pnl '],
  [/\bprofit\s*(?:and|&|\/)\s*loss\b/g, ' pnl '],
  [/\bnet\s*-?\s*worth\b/g, ' networth '],
  [/\bwin(?:ning)?\s*-?\s*(?:rate|ratio|percentage|%)|\bhit\s*rate\b|\bstrike\s*rate\b/g, ' winrate '],
  [/\bcut\s*-?\s*back\b/g, ' cutback '],
  [/\bkill\s*-?\s*switch\b/g, ' killswitch '],
  [/\bstop\s*-?\s*loss(?:es)?\b/g, ' stop '],
  [/\bauto\s*-?\s*pilot\b/g, ' autopilot '],
  [/\bbreak\s*-?\s*even\b/g, ' breakeven '],
  [/\bsafe\s*-?\s*to\s*-?\s*spend\b/g, ' safetospend '],
];

const ALIASES = {
  bitcoin: 'btc', xbt: 'btc', ethereum: 'eth', ether: 'eth', solana: 'sol', ripple: 'xrp',
  u: 'you', ur: 'your', r: 'are', wat: 'what', wht: 'what', hw: 'how', abt: 'about', mch: 'much',
  mnth: 'month', mth: 'month', txn: 'transaction', txns: 'transactions', spnd: 'spend', spnt: 'spent',
  bugdet: 'budget', budjet: 'budget', budgt: 'budget', networh: 'networth', expences: 'expenses', expence: 'expense',
  positons: 'positions', postions: 'positions', pos: 'positions', sl: 'stop', nw: 'networth', bal: 'balance',
};

const VOCAB = `spent spend spending expenses expense money income salary month monthly summary overview doing
budget budgets over limit limits track networth worth assets liabilities wealth portfolio investments goal goals
saving savings save safe bills bill upcoming emergency subscriptions recurring rent biggest largest highest merchants
merchant transactions transaction recent latest history purchases balance balances account accounts bank cash
wallet credit card cards diet delivery orders order weekly streak food groceries grocery eating swiggy zomato
amazon trading trades trade profit loss losses positions position open news headlines sentiment mood winrate
performance stats drawdown looking outlook chart technical analysis trend signal signals tweets sources source
risk exposure leverage funding hedge protect options stop stops alerts alert pending approval autopilot killswitch
should advice suggest suggestions recommend insights tips help today safetospend daily equity market markets
price prices reduce improve unrealized realized margin liquidation entry breakeven happening cutback restricted
settings rules strategy strategies quant vote votes deals deal coupon coupons offer offers cheapest cheaper lowest cashback membership memberships prime gold usual usuals`.split(/\s+/);
const VOCAB_SET = new Set(VOCAB);

/** Optimal-string-alignment edit distance with an early exit once it exceeds `max`. */
function editDistance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let pp = null;
  let p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(p[j] + 1, cur[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (pp && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, pp[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    pp = p;
    p = cur;
  }
  return p[b.length];
}

function fixWord(w) {
  if (ALIASES[w]) return ALIASES[w];
  if (w.length < 4 || VOCAB_SET.has(w) || /[\d@_]/.test(w)) return w;
  const max = w.length >= 8 ? 2 : 1;
  let best = w;
  let bestD = max + 1;
  for (const v of VOCAB) {
    if (v.length < 4 || v[0] !== w[0]) continue;
    const d = editDistance(w, v, max);
    if (d < bestD) {
      best = v;
      bestD = d;
      if (d === 1) break;
    }
  }
  return best;
}

function normalize(question) {
  let s = String(typeof question === 'string' || typeof question === 'number' ? question : '').toLowerCase().slice(0, 500);
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  s = s.replace(/[’'`]/g, '').replace(/[^a-z0-9@_\s]/g, ' ');
  const tokens = s.split(/\s+/).filter(Boolean).map(fixWord);
  return { tokens, text: ` ${tokens.join(' ')} ` };
}

const STOP = new Set(`i me my mine we our a an the on in at for of to is are was were be been am do does did what whats which how
about and or so far this that these those month week today now please tell show give can could would will much many any
some all with by from it its there me spend spent spending budget cost total`.split(/\s+/));
const stem = (w) => w.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})s$/, '');
function sameWord(a, b) {
  if (a === b || stem(a) === stem(b)) return true;
  return b.length >= 5 && a.length >= 4 && a[0] === b[0] && editDistance(stem(a), stem(b), 1) <= 1;
}
function isLone(q, keywords) {
  const words = q.tokens.filter((t) => !STOP.has(t));
  return words.length > 0 && words.length <= 3 && words.every((w) => keywords.some((k) => sameWord(w, k)));
}

// ---------------------------------------------------------------- intents

const GREETING = /^ (hi+|hello|hey|namaste|yo|thanks|thank you|thankyou|thx|ok|okay|cool|great|nice|good (morning|afternoon|evening)) /;
const HELP = / (help|commands|what can you (do|answer|tell)|who are you|how do you work) /;

const A = {
  // Deals: cheapest options, best card per app, memberships, coupons, alerts, usual orders, what Deals saved.
  deals: / (deals?|cheapest|cheaper|lowest price|best price|best deal|coupons?|promo ?codes?|offers?|which card (should i use|to use|for|on)|best card|card (should i|to) use|use (which|what) card|memberships?|swiggy one|zomato gold|amazon prime|prime worth|worth it|usual orders?|my usuals?|price alerts?|price drops?) /,
  // Broker holdings (Stocks page). Checked before trading, which is about crypto futures in Artha Trade.
  stocks: / (stocks?|shares|share (market|prices?|portfolio)|holdings?|demat|brokers?|zerodha|kite|groww|upstox|angel ?one|dhan|fyers|nifty|sensex|equities) /,
  trading: / (trading|trade|trades|pnl|crypto|delta|futures|btc|eth|xrp|sol|positions?) /,
  // Planner questions (cash-flow forecast, debt payoff, financial independence). Kept narrow so the
  // existing intents keep answering everything they did before.
  freedom: / (fire|financial(ly)? (independen\w*|freedom|free)|independen(ce|t)|retire\w*|fi (number|age|date)|stop working|quit (my )?job) /,
  debt: / (debt ?free|debts? free|out of debt|pay ?off (my |the )?(debts?|loans?|cards?|credit cards?|emis?|car loan|home loan)|payoff|clear (my |the )?(debts?|loans?|credit cards?|cards?)|avalanche|snowball|when (will|do|does) (my )?(loans?|emis?|debts?) (end|finish|stop|close)) /,
  forecast: / (run(ning)? (out|short) of (money|cash|funds)|run(ning)? short|go(ing)? broke|cash ?flow|forecast\w*|projected balance|lowest (balance|point)|make it (to|till|until) (my )?(next )?payday|last (till|until|to) (my )?(next )?payday|(till|until|before) (my )?(next )?payday|how long will my (money|cash|savings) last) /,
  savedHowMuch: / how much (did|have) i (save|saved|saving) /,
  goals: / (goals?|saving for|save for|emergency fund|milestones?) /,
  save: / (save more|save money|saving more|save on|ways to save|how (can|do|to|should|could) i save|help me save|spend less|reduce (my )?(spending|expenses|costs?)|cut (my )?(spending|expenses|costs?)|cutback on (my )?(spending|expenses|costs?)|lower (my )?(spending|expenses)|frugal|save) /,
  diet: / (diet|cutback|restricted|orders?|streak|weekly limit|takeout|takeaway|delivery) /,
  advice: / (what should i do|what to do|what now|advice|advise|suggest\w*|recommend\w*|insights?|tips?|next steps?|improve|financial health|health score) /,
  billsStrong: / (dues?|due soon|upcoming|pay next|renewals?|emis?) /,
  spendy: / (spen[dt]\w*|cost\w*|paid|pay|expenses?|budget|limit|how much|total|so far|blow\w*|wast\w*|bought|order\w*) /,
  safe: / (safetospend|safe|can i (still )?spend|left to spend|daily (budget|limit|allowance)|per day|a day|allowance|how much (more )?(can|should) i spend) /,
  budget: / (budgets?|over ?spen\w*|overspen\w*|on track|limits?|exceed\w*|within|over) /,
  networth: / (networth|worth|assets?|liabilit\w*|wealth|portfolio|investments?|loans?|debts?|rich) /,
  accounts: / (balances?|accounts?|bank|banks|cash|wallets?|credit cards?|cards?|utili[sz]ation|owe) /,
  biggest: / (biggest|largest|highest|top|most|major|where (did|does|is|has) (all )?my money|money go(es|ing)?|big (expenses|spends?|purchases?)) /,
  recent: / (recent|latest|last \d* ?(transactions?|payments?|purchases?|spends?)|transactions?|history|purchases?) /,
  billsWeak: / (bills?|subscriptions?|recurring|rent|payments?) /,
  income: / (income|salary|earn\w*|credited|paycheck|payslip|payday) /,
  month: / (month|monthly|summary|overview|how am i doing|how (are|is) (my )?(finances|money|spending)|spent|spend|spending|expenses?|savings?|saved|status|report|so far) /,
};

const T = {
  advice: / (what should i do|what to do|should i|advice|advise|suggest\w*|recommend\w*|ideas?|what now|next move|any trades?|opportunit\w*|game plan|plan for) /,
  bot: / (bot|autopilot|auto ?execute|auto ?trade|killswitch|settings|rules|mode|kill) /,
  news: / (news|headlines?|sentiment|mood|happening|events?|macro|fed|cpi|etfs?) /,
  // Only when the context has the Quant lab's numbers, so "a good strategy?" elsewhere is answered as before.
  quant: / (quant\w*|strateg(y|ies)|votes?|voting) /,
  risk: / (risk|risky|exposure|exposed|leverage|loss limit|daily limit|margin|liquidat\w*|overexpos\w*|overleverag\w*|position siz\w*|too much) /,
  winrate: / (winrate|performance|stats|statistics|profit factor|drawdown|track record|accuracy|best source|worst source|expectancy|edge|history) /,
  signals: / (signals?|tweets?|posts?|sources?|calls|copy|@\w+|aleks\w*|blockchained\w*|demo_\w+) /,
  pending: / (pending|orders?|approvals?|approve|waiting|queued?) /,
  alerts: / (alerts?|notifications?|warnings?) /,
  funding: / (funding|fundings) /,
  hedge: / (hedged?|hedges|hedging|protect\w*|options?|puts?|insurance) /,
  positions: / (positions?|open trades?|holding|holdings|my trades|what am i in|in a trade|my (\w+ )?(long|short)s?) /,
  pnl: / (pnl|profit|profits|loss|losses|lose|made|lost|equity|balance|how am i doing|how did i do|today|account|money|earn\w*|up or down) /,
  outlook: / (look\w*|outlook|chart|technical\w*|analysis|analy[sz]e|trend\w*|setup|levels?|support|resistance|rsi|adx|atr|supertrend|ema|indicators?|bullish|bearish|direction|view|doing) /,
  market: / (markets?|prices?|crypto|coins?|overview|summary) /,
};

function appOf(c) {
  if (c.app === 'trade' || c.app === 'artha') return c.app;
  return c.positions || c.markets || c.selected ? 'trade' : 'artha';
}

function arthaIntent(q, c) {
  const t = q.text;
  if (!q.tokens.length) return 'help';
  if (GREETING.test(t) && q.tokens.length <= 4) return 'greeting';
  if (HELP.test(t)) return 'help';
  if (A.deals.test(t)) return 'deals';
  if (A.stocks.test(t)) return 'stocks';
  if (A.trading.test(t)) return 'trading';
  if (A.freedom.test(t)) return 'freedom';
  if (A.debt.test(t)) return 'debt';
  if (A.forecast.test(t)) return 'forecast';
  if (A.savedHowMuch.test(t)) return 'month';
  if (A.goals.test(t)) return 'goals';
  if (A.save.test(t)) return 'save';
  if (A.diet.test(t)) return 'diet';
  if (A.advice.test(t)) return 'advice';
  if (A.billsStrong.test(t)) return 'bills';
  const spendy = A.spendy.test(t);
  const merchants = matchMerchants(q, c);
  if (merchants.length && (spendy || isLone(q, merchants.flatMap((m) => m.keys)))) return 'merchant';
  const cats = matchCategories(q, c);
  if (cats.length && (spendy || isLone(q, cats.flatMap((x) => categoryKeywords(x.name))))) return 'category';
  for (const k of ['safe', 'budget', 'networth', 'accounts', 'biggest', 'recent']) if (A[k].test(t)) return k;
  if (A.billsWeak.test(t)) return 'bills';
  if (A.income.test(t)) return 'income';
  if (A.month.test(t)) return 'month';
  return 'unknown';
}

function tradeIntent(q, c) {
  const t = q.text;
  if (!q.tokens.length) return 'help';
  if (GREETING.test(t) && q.tokens.length <= 4) return 'greeting';
  if (HELP.test(t)) return 'help';
  if (c.quant && T.quant.test(t)) return 'quant';
  for (const k of ['advice', 'bot', 'news', 'risk', 'winrate', 'signals', 'pending', 'alerts', 'funding', 'hedge', 'positions', 'pnl']) {
    if (T[k].test(t)) return k;
  }
  if (assetIn(q, c) || T.outlook.test(t)) return 'outlook';
  if (T.market.test(t)) return 'market';
  return 'unknown';
}

export function detectIntent(question, context) {
  const c = obj(context);
  const q = normalize(question);
  return appOf(c) === 'trade' ? tradeIntent(q, c) : arthaIntent(q, c);
}

// ---------------------------------------------------------------- Artha (personal finance) helpers

const NAME_STOP = new Set(['and', 'out', 'the', 'for', 'misc', 'other', 'others', 'general', 'expenses', 'expense', 'spend', 'spending', 'payments']);
const CATEGORY_SYNONYMS = [
  [/food|eat|dining|restaurant|deliver|grocer|meal/i, ['food']],
  [/eat|dining|restaurant|deliver|takeaway|takeout/i, ['swiggy', 'zomato', 'delivery', 'dining', 'restaurant', 'takeout', 'eating']],
  [/grocer/i, ['grocery', 'groceries', 'blinkit', 'zepto', 'bigbasket', 'instamart', 'amazon', 'vegetables']],
  [/transport|travel|commute|cab|fuel/i, ['uber', 'ola', 'rapido', 'cab', 'taxi', 'petrol', 'fuel', 'metro', 'transport', 'travel', 'commute']],
  [/shop/i, ['shopping', 'myntra', 'flipkart', 'clothes', 'ajio']],
  [/entertain|movie|leisure/i, ['movies', 'movie', 'bookmyshow', 'entertainment', 'concert']],
  [/subscri|ott/i, ['subscriptions', 'subscription', 'netflix', 'spotify', 'hotstar', 'youtube']],
  [/health|medic|pharm|fitness/i, ['medicine', 'medicines', 'doctor', 'pharmacy', 'health', 'gym', 'hospital']],
  [/rent|housing/i, ['rent', 'housing']],
  [/util|electric|phone|internet|recharge/i, ['electricity', 'utilities', 'wifi', 'broadband', 'recharge', 'mobile', 'internet']],
];
const ESSENTIAL = /rent|emi|loan|insurance|utilit|electric|bill|medic|health|education|school|fee|tax|invest|sip|saving|grocer/i;
const MERCHANT_STOP = new Set(['the', 'pay', 'india', 'pvt', 'ltd', 'private', 'limited', 'store', 'online', 'technologies', 'and', 'upi']);

function categoryKeywords(name) {
  const n = typeof name === 'string' ? name : '';
  const words = n.toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 3 && !NAME_STOP.has(w));
  for (const [re, syn] of CATEGORY_SYNONYMS) if (re.test(n)) words.push(...syn);
  return [...new Set(words)];
}

function matchCategories(q, c) {
  const words = q.tokens.filter((t) => t.length >= 3 && !STOP.has(t));
  if (!words.length) return [];
  return list(c.categories).filter((cat) => {
    const keys = categoryKeywords(cat.name);
    return words.some((w) => keys.some((k) => sameWord(w, k)));
  });
}

function merchantsOf(c) {
  const out = [];
  const byName = new Map();
  const keysOf = (name) => name.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !MERCHANT_STOP.has(w));
  for (const m of list(c.topMerchants)) {
    const name = text(m.merchant, 60);
    if (!name || byName.has(name.toLowerCase())) continue;
    const row = { name, amount: toNum(m.amount), count: toNum(m.count), recent: false, keys: keysOf(name), category: '' };
    byName.set(name.toLowerCase(), row);
    out.push(row);
  }
  for (const t of list(c.recent)) {
    const name = text(t.merchant, 60);
    if (!name || t.type === 'income' || t.type === 'transfer') continue;
    let row = byName.get(name.toLowerCase());
    if (!row) {
      row = { name, amount: 0, count: 0, recent: true, keys: keysOf(name), category: '' };
      byName.set(name.toLowerCase(), row);
      out.push(row);
    }
    if (row.recent) { row.amount += toNum(t.amount) || 0; row.count += 1; }
    if (!row.category) row.category = text(t.category, 60);
  }
  return out;
}

function matchMerchants(q, c) {
  const words = q.tokens.filter((t) => t.length >= 3 && !STOP.has(t));
  if (!words.length) return [];
  return merchantsOf(c).filter((m) => m.keys.length && words.some((w) => m.keys.some((k) => sameWord(w, k))));
}

function budgetRows(c) {
  return list(c.categories).map((x) => {
    const spent = toNum(x.spent) ?? 0;
    const budget = toNum(x.budget);
    return {
      name: text(x.name, 60) || 'Uncategorised', spent, budget,
      ratio: toNum(x.pct) ?? (budget > 0 ? spent / budget : null),
      cutBack: x.cutBack === true, weeklyLimit: toNum(x.weeklyLimit), weeklyCount: toNum(x.weeklyCount),
    };
  });
}

function overBudgetRows(c) {
  const rows = budgetRows(c);
  const named = new Set((Array.isArray(c.overBudget) ? c.overBudget : []).map((n) => text(n, 60)).filter(Boolean));
  const over = rows.filter((r) => (r.budget > 0 && r.spent > r.budget) || named.has(r.name));
  for (const n of named) if (!over.some((r) => r.name === n)) over.push({ name: n, spent: null, budget: null, ratio: null });
  return over;
}

const periodOf = (c) => text(obj(c.month).label, 40) || 'this month';

function categoryLine(r) {
  let s = `**${r.name}**: ${inr(r.spent)} spent`;
  if (r.budget > 0) {
    s += ` of ${inr(r.budget)} (${pctText(r.ratio)})`;
    s += r.spent > r.budget ? ` — **${inr(r.spent - r.budget)} over**` : r.spent === r.budget ? ' — at the limit' : ` — ${inr(r.budget - r.spent)} left`;
  } else {
    s += ' (no budget set)';
  }
  return s;
}

function weeklyText(r) {
  if (r.weeklyCount == null) return r.weeklyLimit != null ? `limit ${plural(r.weeklyLimit, 'payment')} a week` : 'no weekly data yet';
  if (r.weeklyLimit == null) return `${plural(r.weeklyCount, 'payment')} this week`;
  if (r.weeklyCount > r.weeklyLimit) return `${plural(r.weeklyCount, 'payment')} this week vs a limit of ${count(r.weeklyLimit)} — **over your weekly limit**`;
  return `${count(r.weeklyCount)} of ${plural(r.weeklyLimit, 'payment')} this week${r.weeklyCount === r.weeklyLimit ? ' — at the limit' : ''}`;
}

function safeLine(m) {
  const days = toNum(m.daysLeft);
  const safe = toNum(m.safeToSpendPerDay);
  if (safe == null) return days != null ? `${plural(days, 'day')} left in this period.` : '';
  if (safe <= 0) return `You're past your plan for this period${days != null ? ` with ${plural(days, 'day')} left` : ''} — keep spending to essentials.`;
  return `Safe to spend: about **${inr(safe)}/day**${days != null ? ` for the next ${plural(days, 'day')}` : ''}.`;
}

function billsOf(c) {
  return list(c.bills)
    .map((b) => ({ name: text(b.name, 60) || 'Bill', amount: toNum(b.amount), due: b.due, days: daysUntil(c.today, b.due) }))
    .sort((a, b) => (a.days ?? 1e9) - (b.days ?? 1e9) || (a.name < b.name ? -1 : 1));
}

function arthaHighlights(c) {
  const out = list(c.insights).filter((i) => text(i.title)).map((i) => `**${text(i.title, 90)}**${text(i.body, 160) ? ` — ${text(i.body, 160)}` : ''}`);
  if (out.length >= 2) return out;
  for (const r of overBudgetRows(c)) if (r.budget > 0) out.push(`**${r.name} is over budget** — ${inr(r.spent)} of ${inr(r.budget)}.`);
  for (const b of billsOf(c)) if (b.days != null && b.days >= 0 && b.days <= 3 && b.amount != null) out.push(`**${b.name}** ${inr(b.amount)} ${dueText(b.days, b.due)}.`);
  return out;
}

// ---------------------------------------------------------------- Artha answers

function monthAnswer(c) {
  const m = obj(c.month);
  const income = toNum(m.income);
  const spend = toNum(m.spend);
  if (income == null && spend == null) return noData('numbers for this month', 'Add transactions (or turn on SMS capture) and I’ll track the month for you.');
  const savings = toNum(m.savings) ?? (income != null && spend != null ? income - spend : null);
  const sr = toNum(m.savingsRate) ?? (income > 0 && savings != null ? savings / income : null);
  const parts = [
    income != null ? `income ${inr(income)}` : '',
    spend != null ? `spent ${inr(spend)}` : '',
    savings != null ? `saved ${inr(savings)}${sr != null ? ` (${pctText(sr)})` : ''}` : '',
  ].filter(Boolean);
  const lines = [`**${cap(periodOf(c))} so far:** ${parts.join(' · ')}`];
  const safe = safeLine(m);
  if (safe) lines.push(`- ${safe}`);
  const over = overBudgetRows(c);
  if (over.length) lines.push(`- Over budget: ${over.map((r) => `${r.name}${r.budget > 0 ? ` (${inr(r.spent - r.budget)} over)` : ''}`).join(', ')}`);
  const top = budgetRows(c).filter((r) => r.spent > 0).sort((a, b) => b.spent - a.spent)[0];
  if (top) lines.push(`- Biggest category: ${top.name} at ${inr(top.spent)}`);
  if (sr != null) {
    lines.push(sr >= 0.2
      ? `- You're saving ${pctText(sr)} of your income — above the 20% rule of thumb.`
      : `- Savings rate is ${pctText(sr)}; reaching 20% means setting aside ${income > 0 && savings != null ? inr(0.2 * income - savings) : 'a little'} more.`);
  }
  lines.push(tip('Ask “What are my biggest expenses?” to see where it went.'));
  return lines.join('\n');
}

function categoryAnswer(c, q) {
  const rows = budgetRows({ categories: matchCategories(q, c) });
  if (!rows.length) return null;
  const lines = [];
  for (const r of rows) {
    lines.push(`${rows.length > 1 ? '- ' : ''}${categoryLine(r)}`);
    if (r.cutBack) lines.push(`${rows.length > 1 ? '  - ' : '- '}Cut-back mode: ${weeklyText(r)}`);
  }
  if (rows.length > 1) lines.push(`**Together:** ${inr(sum(rows.map((r) => r.spent)))} in ${periodOf(c)}.`);
  const over = rows.find((r) => r.budget > 0 && r.spent > r.budget);
  const weekly = rows.find((r) => r.cutBack && r.weeklyLimit != null && r.weeklyCount > r.weeklyLimit);
  if (weekly) lines.push(tip(`Tip: you're past your ${count(weekly.weeklyLimit)}-payment weekly cap — pause non-essential spends here for a few days.`));
  else if (over) lines.push(tip(`Tip: pausing ${over.name} for the rest of the month is the quickest way back on track.`));
  else lines.push(tip('Ask “How can I save more?” for ideas.'));
  return lines.join('\n');
}

function merchantAnswer(c, q) {
  const ms = matchMerchants(q, c).slice(0, 3);
  if (!ms.length) return null;
  const lines = ms.map((m) => {
    const avg = m.count > 0 && m.amount != null ? ` (avg ${inr(m.amount / m.count)})` : '';
    const where = m.recent ? 'in your recent transactions' : `in ${periodOf(c)}`;
    const what = m.count != null ? ` across ${plural(m.count, 'payment')}${avg}` : '';
    return `- **${m.name}**: ${m.amount != null ? inr(m.amount) : 'amount unknown'}${what} ${where}${m.category ? ` · ${m.category}` : ''}`;
  });
  lines.push(tip('Small, frequent payments add up — a weekly cap helps.'));
  return lines.join('\n');
}

function budgetAnswer(c) {
  const rows = budgetRows(c).filter((r) => r.budget > 0);
  const over = overBudgetRows(c);
  if (!rows.length && !over.length) return noData('any budgets', 'Open **Budgets** and tap *Suggest budgets* — I’ll then tell you how each one is tracking.');
  const lines = [];
  if (over.length) {
    lines.push(`**Yes — ${plural(over.length, 'category', 'categories')} ${over.length === 1 ? 'is' : 'are'} over budget:**`);
    for (const r of over) lines.push(`- ${r.budget > 0 ? `${r.name}: ${inr(r.spent)} of ${inr(r.budget)} (${pctText(r.ratio)}) — ${inr(r.spent - r.budget)} over` : r.name}`);
  } else {
    lines.push('**No — every budget is on track.**');
  }
  const near = rows.filter((r) => !over.some((o) => o.name === r.name) && r.ratio != null && r.ratio >= 0.8);
  if (near.length) lines.push(`**Close to the limit:** ${near.map((r) => `${r.name} ${pctText(r.ratio)}${r.spent >= r.budget ? ' (at the limit)' : ` (${inr(r.budget - r.spent)} left)`}`).join(', ')}`);
  else if (!over.length) {
    const top = rows.filter((r) => r.ratio != null).sort((a, b) => b.ratio - a.ratio)[0];
    if (top) lines.push(`Closest to its limit: ${top.name} at ${pctText(top.ratio)} (${inr(top.budget - top.spent)} left).`);
  }
  const safe = safeLine(obj(c.month));
  if (safe) lines.push(safe);
  lines.push(tip(over.length ? 'Tip: pausing the over-budget categories for the rest of the month resets the habit.' : 'Nice work — keep an eye on the categories above 80%.'));
  return lines.join('\n');
}

function safeAnswer(c) {
  const m = obj(c.month);
  const safe = toNum(m.safeToSpendPerDay);
  const days = toNum(m.daysLeft);
  if (safe != null) {
    const lines = [safeLine(m)];
    if (safe > 0 && days > 0) lines.push(`That's about ${inr(safe * days)} for the rest of ${periodOf(c)}.`);
    lines.push(tip('Bills due soon are worth keeping aside first — ask “Which bills are due?”'));
    return lines.join('\n');
  }
  const income = toNum(m.income);
  const spend = toNum(m.spend);
  if (income != null && spend != null && days > 0) {
    const left = income - spend;
    return `${inr(left)} of this month's income is left (income ${inr(income)} − spent ${inr(spend)}), about ${inr(left / days)}/day for ${plural(days, 'day')}.\n${tip('This ignores bills and savings goals, so treat it as an upper limit.')}`;
  }
  return noData('a safe-to-spend number', 'Set budgets in **Budgets** and record your income, and I’ll work it out daily.');
}

function netWorthAnswer(c) {
  const nw = obj(c.netWorth);
  const accounts = list(c.accounts);
  let net = toNum(nw.net);
  let assets = toNum(nw.assets);
  let liabilities = toNum(nw.liabilities);
  if (net == null && accounts.length) {
    const debt = (a) => /credit|loan|liab/i.test(String(a.type || ''));
    assets = sum(accounts.filter((a) => !debt(a)).map((a) => toNum(a.balance)));
    liabilities = sum(accounts.filter(debt).map((a) => Math.abs(toNum(a.balance) || 0)));
    net = assets - liabilities;
  }
  if (net == null) return noData('your net worth', 'Add your bank accounts, cards and investments in **Portfolio** and I’ll track it daily.');
  const change = toNum(nw.change30d);
  const lines = [`**Net worth: ${inr(net)}**${change != null ? ` (${inr(change, { sign: true })} in 30 days)` : ''}`];
  if (assets != null || liabilities != null) lines.push(`- Assets ${inr(assets)} · liabilities ${inr(liabilities)}`);
  const liquid = toNum(nw.liquid);
  if (liquid != null) lines.push(`- Liquid (bank, cash, wallets): ${inr(liquid)}`);
  const holdings = accounts.filter((a) => !/credit|loan/i.test(String(a.type || '')) && toNum(a.balance) > 0)
    .sort((a, b) => toNum(b.balance) - toNum(a.balance)).slice(0, 3);
  if (holdings.length) lines.push(`- Biggest holdings: ${holdings.map((a) => `${text(a.name, 40) || 'Account'} ${inr(a.balance)}`).join(' · ')}`);
  lines.push(tip('Tip: keep balances fresh in **Portfolio** so this stays accurate.'));
  return lines.join('\n');
}

function accountsAnswer(c) {
  const accounts = list(c.accounts);
  if (!accounts.length) return noData('any accounts', 'Add them in **Portfolio → Add account** (the last 4 digits let SMS capture match them).');
  const lines = ['**Your accounts**'];
  const sorted = [...accounts].sort((a, b) => Math.abs(toNum(b.balance) || 0) - Math.abs(toNum(a.balance) || 0));
  for (const a of sorted.slice(0, 8)) {
    const type = text(a.type, 20).replace(/_/g, ' ');
    const debt = /credit|loan/i.test(type);
    lines.push(`- ${text(a.name, 40) || 'Account'}${type ? ` (${type})` : ''}: ${inr(debt ? Math.abs(toNum(a.balance) || 0) : a.balance)}${debt ? ' outstanding' : ''}`);
  }
  if (sorted.length > 8) lines.push(`…and ${plural(sorted.length - 8, 'more account')}.`);
  const liquid = toNum(obj(c.netWorth).liquid);
  if (liquid != null) lines.push(`**Liquid total:** ${inr(liquid)}`);
  const cards = accounts.filter((a) => /credit/i.test(String(a.type || '')) && toNum(a.balance) > 0);
  lines.push(tip(cards.length ? 'Tip: pay credit cards in full by the due date — card interest is very expensive.' : 'Ask “What’s my net worth?” for the full picture.'));
  return lines.join('\n');
}

function goalsAnswer(c) {
  const goals = list(c.goals);
  if (!goals.length) return noData('any savings goals', 'Create one in **Goals** (an emergency fund of 6 months of expenses is a great first goal).');
  const lines = ['**Your goals**'];
  for (const g of goals.slice(0, 6)) {
    const target = toNum(g.target);
    const saved = toNum(g.saved) ?? 0;
    const ratio = toNum(g.pct) ?? (target > 0 ? saved / target : null);
    const monthly = toNum(g.monthlyNeeded);
    const bits = [`${inr(saved)}${target != null ? ` of ${inr(target)}` : ''}${ratio != null ? ` (${pctText(ratio)})` : ''}`];
    if (ratio != null && ratio >= 1) bits.push('reached!');
    else if (monthly > 0) bits.push(`${inr(monthly)}/month needed`);
    if (g.due) bits.push(`by ${fmtMonthYear(g.due)}`);
    lines.push(`- **${text(g.name, 50) || 'Goal'}**: ${bits.join(' · ')}`);
  }
  const need = sum(goals.map((g) => (toNum(g.monthlyNeeded) > 0 && !(toNum(g.pct) >= 1) ? toNum(g.monthlyNeeded) : 0)));
  const saved = toNum(obj(c.month).savings);
  if (need > 0) lines.push(`**Together:** ${inr(need)}/month${saved != null ? ` — you saved ${inr(saved)} so far in ${periodOf(c)}` : ''}.`);
  lines.push(tip('Tip: automate a transfer on salary day so goals get paid first.'));
  return lines.join('\n');
}

function billsAnswer(c) {
  const bills = billsOf(c);
  if (!bills.length) return noData('upcoming bills', 'Add rent, EMIs, SIPs and subscriptions in **Recurring** and I’ll remind you before they’re due.');
  const lines = ['**Upcoming bills**'];
  for (const b of bills.slice(0, 8)) lines.push(`- **${b.name}** ${b.amount != null ? inr(b.amount) : ''} — ${dueText(b.days, b.due)}`);
  const soon = bills.filter((b) => b.days != null && b.days <= 7 && b.amount != null);
  if (soon.length) lines.push(`**Due in the next 7 days:** ${inr(sum(soon.map((b) => b.amount)))}`);
  lines.push(tip(bills.some((b) => /card|credit/i.test(b.name)) ? 'Tip: pay card bills in full to avoid interest and late fees.' : 'Tip: keep this amount aside before spending on wants.'));
  return lines.join('\n');
}

function biggestAnswer(c) {
  const rows = budgetRows(c).filter((r) => r.spent > 0).sort((a, b) => b.spent - a.spent);
  const merchants = list(c.topMerchants).filter((m) => text(m.merchant) && toNum(m.amount) != null);
  const spend = toNum(obj(c.month).spend);
  const big = list(c.recent).filter((t) => t.type !== 'income' && t.type !== 'transfer' && toNum(t.amount) != null)
    .sort((a, b) => toNum(b.amount) - toNum(a.amount))[0];
  if (!rows.length && !merchants.length && !big) return noData('spending data', 'Once transactions come in, I’ll show where your money goes.');
  const lines = [`**Where your money went in ${periodOf(c)}**`];
  for (const r of rows.slice(0, 3)) lines.push(`- ${r.name}: ${inr(r.spent)}${spend > 0 ? ` (${pctText(r.spent / spend)} of spend)` : ''}`);
  if (merchants.length) lines.push(`**Top merchants:** ${merchants.slice(0, 3).map((m) => `${text(m.merchant, 30)} ${inr(m.amount)}${toNum(m.count) ? ` (${plural(toNum(m.count), 'payment')})` : ''}`).join(' · ')}`);
  if (big) lines.push(`**Largest recent expense:** ${inr(big.amount)} — ${text(big.merchant, 40) || 'unknown merchant'}${big.date ? ` on ${fmtDay(big.date)}` : ''}${text(big.category, 40) ? ` (${text(big.category, 40)})` : ''}`);
  lines.push(tip('Ask “How can I save more?” for ways to trim the big ones.'));
  return lines.join('\n');
}

function saveAnswer(c) {
  const ideas = [];
  const rows = budgetRows(c);
  const wants = rows.filter((r) => !ESSENTIAL.test(r.name) && r.spent > 0).sort((a, b) => b.spent - a.spent);
  const target = wants.find((r) => r.budget > 0 && r.spent > r.budget) || wants[0];
  if (target) ideas.push(`**Trim ${target.name}** — ${inr(target.spent)} so far${target.budget > 0 ? ` against a ${inr(target.budget)} budget` : ''}; halving it frees about ${inr(target.spent / 2)} a month (${inr(target.spent * 6)} a year).`);
  for (const r of rows.filter((x) => x.cutBack && x.weeklyLimit != null && x.weeklyCount > x.weeklyLimit)) {
    ideas.push(`**Stick to ${plural(r.weeklyLimit, 'payment')} a week** for ${r.name} — you're at ${count(r.weeklyCount)} this week. Skipping the extra ones keeps your streak alive.`);
  }
  const frequent = list(c.topMerchants).filter((m) => toNum(m.count) >= 5 && toNum(m.amount) > 0).sort((a, b) => toNum(b.count) - toNum(a.count))[0];
  if (frequent) ideas.push(`**${text(frequent.merchant, 30)}: ${plural(toNum(frequent.count), 'payment')}, ${inr(frequent.amount)}** — frequent small spends add up; try a weekly cap.`);
  const m = obj(c.month);
  const income = toNum(m.income);
  const savings = toNum(m.savings) ?? (income != null && toNum(m.spend) != null ? income - toNum(m.spend) : null);
  const sr = toNum(m.savingsRate) ?? (income > 0 && savings != null ? savings / income : null);
  if (sr != null) {
    ideas.push(sr >= 0.2
      ? `**You're saving ${pctText(sr)}** — above the 20% rule of thumb. Automate a SIP or RD on salary day so the surplus is put to work.`
      : `**Savings rate is ${pctText(sr)}** — getting to 20% means ${income > 0 && savings != null ? inr(0.2 * income - savings) : 'a bit'} more this month.`);
  }
  const goal = list(c.goals).filter((g) => toNum(g.monthlyNeeded) > 0).sort((a, b) => toNum(b.monthlyNeeded) - toNum(a.monthlyNeeded))[0];
  if (goal) ideas.push(`**${text(goal.name, 40) || 'Your goal'} needs ${inr(goal.monthlyNeeded)}/month** — an automatic transfer makes sure it happens first.`);
  if (!ideas.length) {
    return 'Here are good first steps:\n- Track a full month so I can spot the leaks.\n- Set budgets for food delivery, shopping and entertainment.\n- Automate savings on salary day (pay yourself first).\n'
      + tip('Once there is data, ask again and I’ll point to specific categories.');
  }
  return `**Ways to save more**\n${ideas.slice(0, 5).map((i) => `- ${i}`).join('\n')}\n${tip('Small, automatic changes beat big one-off cuts.')}`;
}

function dietAnswer(c, q) {
  const rows = budgetRows(c).filter((r) => r.cutBack);
  if (!rows.length) {
    return categoryAnswer(c, q)
      || 'No categories are in cut-back mode yet. In **Budgets**, enable it for any category you want to limit (e.g. Shopping, Dining Out, or Subscriptions) and set a weekly cap.';
  }
  const lines = ['**Cut-back mode**'];
  for (const r of rows) lines.push(`- **${r.name}**: ${weeklyText(r)} · ${inr(r.spent)}${r.budget > 0 ? ` of ${inr(r.budget)}` : ''} in ${periodOf(c)}`);
  const over = rows.some((r) => r.weeklyLimit != null && r.weeklyCount > r.weeklyLimit);
  lines.push(tip(over ? 'Tip: pause non-essential spends in these categories for a few days to reset your streak.' : 'You’re within your weekly limits — keep the streak going!'));
  return lines.join('\n');
}

function recentAnswer(c) {
  const txs = list(c.recent).slice(0, 6);
  if (!txs.length) return noData('recent transactions', 'Turn on SMS capture or import a statement in **Transactions → Import**.');
  const lines = ['**Recent transactions**'];
  for (const t of txs) {
    const amount = toNum(t.amount);
    const sign = t.type === 'income' ? '+' : '';
    lines.push(`- ${t.date ? `${fmtDay(t.date)} · ` : ''}${text(t.merchant, 40) || 'Unknown'} · ${amount != null ? `${sign}${inr(amount)}` : '—'}${text(t.category, 40) ? ` (${text(t.category, 40)})` : ''}`);
  }
  lines.push(tip('Re-categorise anything wrong once and Artha remembers the merchant.'));
  return lines.join('\n');
}

function incomeAnswer(c) {
  const m = obj(c.month);
  const income = toNum(m.income);
  const credits = list(c.recent).filter((t) => t.type === 'income' && toNum(t.amount) != null).slice(0, 3);
  if (income == null && !credits.length) return noData('any income this period', 'Add your salary (or let SMS capture pick up the credit) so your savings rate stays accurate.');
  const lines = [];
  if (income != null) lines.push(`**Income in ${periodOf(c)}: ${inr(income)}**`);
  for (const t of credits) lines.push(`- ${t.date ? `${fmtDay(t.date)} · ` : ''}${text(t.merchant, 40) || 'Credit'}: +${inr(t.amount)}`);
  const sr = toNum(m.savingsRate);
  if (sr != null) lines.push(`You've kept ${pctText(sr)} of it so far.`);
  lines.push(tip('Tip: move savings out on salary day, before spending starts.'));
  return lines.join('\n');
}

function arthaTradingAnswer(c) {
  const t = obj(c.trading);
  const equity = toNum(t.equity);
  if (!Object.keys(t).length || (equity == null && toNum(t.todayPnl) == null)) {
    return 'Artha Trade isn’t connected yet. Open **Markets → Trading** to set it up — your trading equity then flows into your net worth.';
  }
  const mode = text(t.mode, 10);
  const parts = [];
  if (equity != null) parts.push(`equity ${usd(equity)}${toNum(t.fx) > 0 ? ` (≈ ${inr(equity * toNum(t.fx))})` : ''}`);
  if (toNum(t.todayPnl) != null) parts.push(`today ${usd(t.todayPnl, { sign: true })}`);
  if (toNum(t.mtdPnl) != null) parts.push(`this month ${usd(t.mtdPnl, { sign: true })}`);
  if (rate(t.winRate) != null) parts.push(`win rate ${pctText(rate(t.winRate))}`);
  if (toNum(t.open) != null) parts.push(plural(toNum(t.open), 'open position'));
  return `**Artha Trade${mode ? ` (${mode})` : ''}:** ${parts.join(' · ')}\n${tip('Open Artha Trade and ask its assistant for position-level detail.')}`;
}

/** Stocks from every connected broker: value, returns, today's move, brokers and the biggest positions. */
function stocksAnswer(c) {
  const s = obj(c.stocks);
  const value = toNum(s.value);
  if (value == null) return noData('your stock holdings', 'Open **Stocks** (under Markets), pick your broker and connect it or upload its holdings file — I’ll value it with live prices.');
  const signedPct = (r) => (toNum(r) == null ? '' : `${toNum(r) > 0 ? '+' : ''}${pctText(toNum(r), 1)}`);
  const label = (h) => text(h.symbol || h.name, 30) || 'Holding';
  const live = s.livePrices !== false;
  const pnl = toNum(s.pnl);
  const lines = [`**Stocks: ${inr(value)}**${pnl != null ? ` · ${inr(pnl, { sign: true })}${toNum(s.pnlPct) != null ? ` (${signedPct(s.pnlPct)})` : ''} overall` : ''}`];
  const parts = [];
  if (toNum(s.invested) != null) parts.push(`Invested ${inr(s.invested)}`);
  if (live && toNum(s.today) != null) parts.push(`today ${inr(s.today, { sign: true })}${toNum(s.todayPct) != null ? ` (${signedPct(s.todayPct)})` : ''}`);
  if (parts.length) lines.push(`- ${parts.join(' · ')}`);
  const brokers = list(s.brokers);
  if (brokers.length) {
    lines.push(`- ${brokers.length === 1 ? 'Broker' : 'Brokers'}: ${brokers.map((b) => `${text(b.name, 30) || 'Broker'} ${inr(b.value)} (${plural(toNum(b.holdings) || 0, 'holding')})`).join(' · ')}`);
  }
  const top = list(s.top);
  if (top.length) lines.push(`- Biggest: ${top.slice(0, 3).map((h) => `${label(h)} ${inr(h.value)}${toNum(h.weight) != null ? ` (${pctText(toNum(h.weight))})` : ''}`).join(' · ')}`);
  const moves = top.filter((h) => toNum(h.todayPct)).sort((a, b) => toNum(b.todayPct) - toNum(a.todayPct));
  if (live && moves.length >= 2 && toNum(moves[0].todayPct) > 0 && toNum(moves[moves.length - 1].todayPct) < 0) {
    lines.push(`- Today’s movers: ${label(moves[0])} ${signedPct(moves[0].todayPct)} · ${label(moves[moves.length - 1])} ${signedPct(moves[moves.length - 1].todayPct)}`);
  }
  const big = top.find((h) => toNum(h.weight) >= 0.25);
  if (big) lines.push(tip(`${label(big)} is ${pctText(toNum(big.weight))} of your stocks. One company that large adds risk; spreading out lowers it.`));
  else if (!live) lines.push(tip('These use prices from your last sync. Open **Stocks** to refresh them.'));
  else lines.push(tip('Open **Stocks** to see every holding, by broker.'));
  return lines.join('\n');
}

// ---------------------------------------------------------------- Deals (context.deals)

const rateWord = (r) => (toNum(r) == null ? '' : `${Math.round(toNum(r) * 10) / 10}%`); // context rates are percentages

function dealsCardsAnswer(d, q) {
  const rows = list(d.bestCardByApp).filter((a) => text(a.app));
  if (!rows.length) return noData('enough app orders to compare cards', 'Once payments to Swiggy, Zomato, Amazon and others are recorded, I’ll tell you which card earns most on each. Add your cards in **Deals**.');
  const asked = rows.filter((a) => q.text.includes(` ${text(a.app).toLowerCase().split(' ')[0]} `));
  const show = (asked.length ? asked : rows).slice(0, 4);
  const lines = [asked.length === 1 ? `**On ${text(asked[0].app)}, use ${text(asked[0].card) || 'any card'}**${asked[0].rate != null ? ` — ${rateWord(asked[0].rate)} back` : ''}` : '**Best card for each app:**'];
  for (const a of (asked.length === 1 ? [] : show)) lines.push(`- ${text(a.app)}: ${text(a.card) || 'none of your cards has an offer'}${a.rate != null && a.card ? ` (${rateWord(a.rate)})` : ''}${toNum(a.monthlySpend) ? ` · you spend ${inr(a.monthlySpend)} a month` : ''}`);
  const gain = show.filter((a) => toNum(a.gainPerYear) >= 100 && a.usedCard && a.usedCard !== a.card);
  for (const a of gain.slice(0, 2)) lines.push(`- You mostly pay ${text(a.app)} with ${text(a.usedCard)} — switching earns about ${inr(a.gainPerYear)} more a year.`);
  const missing = list(d.missingCards)[0];
  if (missing && text(missing.card)) lines.push(tip(`A card you don’t have, ${text(missing.card)}, would earn about ${inr(missing.yearly)} a year on your orders. Estimates from your spending; not financial advice.`));
  else lines.push(tip('Estimates from your own spending and the banks’ published rates and caps.'));
  return lines.join('\n');
}

function dealsMembershipAnswer(d) {
  const rows = list(d.memberships);
  if (!rows.length) return noData('membership numbers', 'Open **Deals → My savings** to see whether Swiggy One, Zomato Gold or Amazon Prime pay off for you.');
  const word = { worth: 'worth it', 'not-worth': 'not worth it', close: 'a close call', 'no-data': 'no orders yet' };
  const lines = ['**Do your memberships pay off?**'];
  for (const m of rows.slice(0, 4)) {
    lines.push(`- ${text(m.name)}: **${word[m.verdict] || 'not sure'}**${m.verdict !== 'no-data' && toNum(m.savingsPerMonth) != null ? ` — saves about ${inr(m.savingsPerMonth)} a month vs ${inr(m.costPerMonth)} it costs` : ''}${m.have ? ' (you have it)' : ''}`);
  }
  lines.push(tip('Based on your last 3 months of orders.'));
  return lines.join('\n');
}

function dealsCouponsAnswer(d) {
  const rows = list(d.coupons);
  if (!rows.length) return noData('any saved coupons', 'Paste a promo message in **Deals → Alerts & coupons**, or turn on coupons from brand SMS in the Android app.');
  const lines = [`**You have ${plural(rows.length, 'coupon')}:**`];
  for (const c of rows.slice(0, 5)) lines.push(`- ${text(c.app) || 'Any app'}: ${c.code ? `**${text(c.code, 20)}** · ` : ''}${text(c.title, 90)}${c.validUntil ? ` (till ${fmtDay(String(c.validUntil).slice(0, 10))})` : ''}`);
  lines.push(tip('They’re applied automatically in Deals whenever they’re the best option.'));
  return lines.join('\n');
}

function dealsAlertsAnswer(d) {
  const rows = list(d.watches);
  if (!rows.length) return noData('any price alerts', 'Tap the bell on any deal, or **New alert** in Deals → Alerts & coupons.');
  const lines = [`**${plural(rows.length, 'price alert')}:**`];
  for (const w of rows.slice(0, 5)) {
    lines.push(w.kind === 'offer' ? `- New offers on ${text(w.app) || 'any app'}` : `- ${text(w.query)}${toNum(w.target) ? ` at ${inr(w.target)} or less` : ''}${toNum(w.lastValue) ? ` — now ${inr(w.lastValue)}` : ''}`);
  }
  return lines.join('\n');
}

function dealsUsualsAnswer(d) {
  const rows = list(d.usuals);
  if (!rows.length) return noData('any usual orders', 'Tap the bookmark on any deal to save something you order often — I’ll re-price it every week.');
  const lines = ['**Your usual orders:**'];
  for (const u of rows.slice(0, 5)) {
    const ch = obj(u.cheapest);
    lines.push(`- ${text(u.title)}${text(u.app) ? ` (${text(u.app)})` : ''}${toNum(ch.final) ? ` — cheapest last time ${inr(ch.final)} on ${text(ch.app)}${toNum(u.saving) >= 10 ? `, ${inr(u.saving)} less than usual` : ''}` : ''}`);
  }
  return lines.join('\n');
}

function dealsSavingsAnswer(d) {
  const saved = toNum(d.savedThisMonth) || 0;
  if (!saved && !toNum(d.ordersThisMonth)) return noData('Deals savings this month', 'Pick a deal and tap **Open in app** — when the payment SMS arrives I match it and add up what you saved.');
  const lines = [`**Deals saved you ${inr(saved)} this month** on ${plural(toNum(d.ordersThisMonth) || 0, 'order')}.`];
  if (toNum(d.vsNextBest) > 0) lines.push(`- That’s ${inr(d.vsNextBest)} less than the next cheapest app.`);
  if (toNum(d.overpaid) > 0) lines.push(`- You paid ${inr(d.overpaid)} above the cheapest option once or more.`);
  return lines.join('\n');
}

function dealsCheapestAnswer(d) {
  const s = obj(d.lastSearch);
  const top = list(s.top).filter((r) => toNum(r.final));
  if (!top.length) return noData('a recent price comparison', 'Open **Deals**, search for what you want (e.g. “mushroom biryani”) and ask me again — I’ll use those results.');
  const best = top[0];
  const lines = [`**Cheapest “${text(s.query, 40)}”: ${inr(best.final)} on ${text(best.app)}${best.store ? ` (${text(best.store, 40)})` : ''}**${best.offers ? ` — ${text(best.offers, 120)}` : ''}`];
  for (const r of top.slice(1, 3)) lines.push(`- ${text(r.app)}${r.store ? ` (${text(r.store, 40)})` : ''}: ${inr(r.final)}`);
  if (best.card) lines.push(`- Pay with ${text(best.card)} for that price.`);
  lines.push(tip(best.feesEstimated ? 'Fees are typical amounts (est.) — check the final bill in the app.' : 'Check the final amount in the app before paying.'));
  return lines.join('\n');
}

function dealsAnswer(c, q) {
  const d = obj(c.deals);
  const t = q.text;
  if (!Object.keys(d).length) return noData('anything from Deals yet', 'Open **Deals**, search for something you buy and I’ll compare every app’s final price for you.');
  if (/ (cards?|cashback) /.test(t)) return dealsCardsAnswer(d, q);
  if (/ (memberships?|swiggy one|zomato gold|prime|worth it) /.test(t)) return dealsMembershipAnswer(d);
  if (/ (coupons?|promo|codes?|offers?) /.test(t)) return dealsCouponsAnswer(d);
  if (/ (alerts?|price drops?) /.test(t)) return dealsAlertsAnswer(d);
  if (/ (usual|usuals) /.test(t)) return dealsUsualsAnswer(d);
  if (/ (saved|save|savings|saving) /.test(t)) return dealsSavingsAnswer(d);
  if (/ (cheapest|cheaper|lowest|best price|best deal) /.test(t)) return dealsCheapestAnswer(d);
  const parts = [dealsSavingsAnswer(d)];
  if (list(d.coupons).length) parts.push(`- ${plural(list(d.coupons).length, 'coupon')} saved · ${plural(list(d.watches).length, 'price alert')}`);
  return parts.join('\n');
}

function arthaAdviceAnswer(c) {
  const highlights = arthaHighlights(c).slice(0, 3);
  if (!highlights.length) return saveAnswer(c);
  return `**Here's what stands out:**\n${highlights.map((h) => `- ${h}`).join('\n')}\n${tip('Ask “How can I save more?” for a plan.')}`;
}

// ---------------------------------------------------------------- Artha planner answers (context.forecast / debt / freedom)

function forecastAnswer(c) {
  const f = obj(c.forecast);
  const low = obj(f.lowest);
  if (toNum(low.balance) == null) return noData('a cash-flow forecast', 'Add your bank accounts in **Portfolio** (plus a few weeks of transactions), then open **Planner**.');
  const days = toNum(f.days) || 60;
  const buffer = toNum(f.buffer) || 0;
  const floor = buffer > 0 ? `your ${inr(buffer)} buffer` : 'zero';
  const below = typeof f.firstBelowBuffer === 'string' && f.firstBelowBuffer ? f.firstBelowBuffer : '';
  const lines = [below
    ? `**Heads up — your balance could fall below ${floor} around ${fmtDay(below)}.** The lowest point is ${inr(low.balance)} on ${fmtDay(low.date)}.`
    : `**You shouldn't run out:** your balance stays above ${floor} for the next ${plural(days, 'day')} — the lowest point is ${inr(low.balance)} on ${fmtDay(low.date)}.`];
  if (toNum(f.startBalance) != null) lines.push(`- Today: ${inr(f.startBalance)} across bank, cash and wallets`);
  const pay = obj(f.nextPayday);
  const payDate = typeof pay.date === 'string' && pay.date ? pay.date : '';
  if (payDate && toNum(pay.amount) != null) lines.push(`- Next payday: ${fmtDay(payDate)} (about ${inr(pay.amount)})`);
  if (toNum(f.safePerDay) != null) {
    const sd = toNum(f.safeDays);
    // A per-day figure balloons when payday is only a few days away — give the total instead.
    lines.push(payDate && sd > 0 && sd < 7
      ? `- About **${inr(Math.max(0, toNum(f.safePerDay)) * sd)}** is free to spend in the ${plural(sd, 'day')} before payday, with upcoming bills set aside`
      : `- You can spend about **${inr(f.safePerDay)}/day** ${payDate ? 'until payday' : 'for now'} with upcoming bills set aside`);
  }
  const pe = obj(f.periodEnd);
  if (toNum(pe.balance) != null && typeof pe.date === 'string') lines.push(`- Expected at the end of this period (${fmtDay(pe.date)}): ${inr(pe.balance)}`);
  const big = list(f.upcoming).filter((e) => toNum(e.amount) < 0 && typeof e.date === 'string').slice(0, 3);
  if (big.length) lines.push(`- Coming up: ${big.map((e) => `${text(e.name, 30) || 'Payment'} ${inr(Math.abs(toNum(e.amount)))} on ${fmtDay(e.date)}`).join(' · ')}`);
  lines.push(tip(below ? 'Moving money in, or shifting a payment until after payday, keeps you clear. See **Planner** for the chart.' : 'A projection from your bills, pay pattern and typical spending — not a promise. See **Planner** for the chart.'));
  return lines.join('\n');
}

function debtAnswer(c) {
  const d = obj(c.debt);
  if (!Object.keys(d).length) return noData('your debts', 'Add credit cards and loans in **Portfolio**, then open **Planner → Debt payoff**.');
  const debts = list(d.debts);
  if (!debts.length) return `**Nothing to pay off** — there are no card balances or loans in Artha. 🎉\n${tip('If you do have a loan or card balance, add it in **Portfolio** for a payoff plan.')}`;
  const lines = [`**Debt: ${inr(d.total)}** across ${plural(debts.length, 'balance')}`];
  const av = obj(d.avalanche);
  if (av.neverPaysOff === true) lines.push(`- **At these payments it never gets paid off** — interest (about ${inr(d.interestPerMonth)}/month) outpaces what you pay. Raise a minimum or add an extra payment.`);
  else if (toNum(av.months) != null) {
    const when = typeof av.debtFreeDate === 'string' && av.debtFreeDate ? `by ${fmtMonthYear(av.debtFreeDate)}` : `in ${plural(toNum(av.months), 'month')}`;
    lines.push(`- Paying ${inr(d.monthlyPayment)}/month, highest interest first (avalanche): **debt-free ${when}** (${plural(toNum(av.months), 'month')}), about ${inr(av.interest)} in interest`);
  }
  const mn = obj(d.minimumOnly);
  if (mn.neverPaysOff === true) lines.push('- Paying only the minimums would never clear it');
  else if (toNum(d.interestSavedVsMinimum) > 0) lines.push(`- That's ${inr(d.interestSavedVsMinimum)} less interest than paying only the minimums${toNum(mn.months) != null ? ` (${plural(toNum(mn.months), 'month')})` : ''}`);
  const order = (Array.isArray(d.payoffOrder) ? d.payoffOrder : []).map((n) => text(n, 40)).filter(Boolean);
  if (order.length > 1) lines.push(`- Order: ${order.join(' → ')}`);
  const rates = debts.map((x) => toNum(x.apr)).filter((r) => r != null);
  const maxApr = rates.length ? Math.max(...rates) : null;
  if (maxApr != null && maxApr >= 24) {
    const priciest = debts.filter((x) => toNum(x.apr) === maxApr).map((x) => text(x.name, 40) || 'A card');
    lines.push(priciest.length === 1
      ? `- ${priciest[0]} costs about ${count(maxApr)}% a year — clearing it first is the quickest win`
      : `- ${priciest.join(' and ')} cost about ${count(maxApr)}% a year — clear those first`);
  }
  lines.push(tip('Change rates, minimums and an extra payment in **Planner → Debt payoff**. Not financial advice.'));
  return lines.join('\n');
}

function freedomAnswer(c) {
  const f = obj(c.freedom);
  const fi = toNum(f.fiNumber);
  if (!(fi > 0)) return noData('enough data for a financial-independence estimate', 'Track a few months of spending and add your investments in **Portfolio** — then open **Planner → Financial freedom**.');
  const swr = toNum(f.swrPct) || 3.5;
  const yearly = toNum(f.annualExpenses) ?? (fi * swr) / 100;
  const lines = [`**Your FI number: about ${inr(fi)}** — ${inr(yearly)} a year of spending ÷ a ${count(swr)}% safe withdrawal rate.`];
  const inv = toNum(f.invested);
  if (inv != null) lines.push(`- Invested today: ${inr(inv)} (${pctText(toNum(f.progress) ?? inv / fi)} of the way)`);
  const monthly = toNum(f.monthlySavings);
  if (f.alreadyFI === true) lines.push('- **You are already there** — your investments could fund your current lifestyle.');
  else if (toNum(f.years) != null) {
    const when = typeof f.date === 'string' && f.date ? ` (around ${fmtMonthYear(f.date)}${toNum(f.fiAge) != null ? `, age ${Math.floor(toNum(f.fiAge))}` : ''})` : '';
    lines.push(`- Investing ${inr(monthly)}/month, you could be financially independent in **about ${count(toNum(f.years))} years**${when}.`);
  } else lines.push(`- At ${inr(monthly)}/month it's more than 60 years away — investing more or spending less changes that fastest.`);
  if (toNum(f.yearsSavedPer5kMore) > 0) lines.push(`- Every extra ₹5,000/month brings it about ${count(toNum(f.yearsSavedPer5kMore))} years closer.`);
  lines.push(tip(`Assumes ${count(toNum(f.returnPct) ?? 11)}% returns and ${count(toNum(f.inflationPct) ?? 6)}% inflation, in today's rupees — change them in **Planner**. Not financial advice.`));
  return lines.join('\n');
}

// ---------------------------------------------------------------- Artha Trade helpers

const positionsOf = (c) => list(c.positions).map(normalizePosition).filter((p) => p.side && p.asset);
const label = (p) => `${p.asset} ${p.side}`;

function assetIn(q, c) {
  const known = ['BTC', 'ETH', 'XRP', 'SOL', ...Object.keys(obj(c.markets)).map(cleanAsset)];
  return known.find((a) => a && q.tokens.includes(a.toLowerCase())) || null;
}

function modeText(c) {
  const m = String(c.mode || '').toLowerCase();
  return m === 'live' ? '**live**' : m === 'paper' || m === 'demo' ? m : '';
}

function dailyLimit(c) {
  const equity = toNum(c.equity);
  const limitPct = toNum(c.dailyLossLimitPct);
  if (!(equity > 0) || !(limitPct > 0)) return null;
  const day = (toNum(c.realizedToday) || 0) + (toNum(c.unrealized) || 0);
  const limit = (equity * limitPct) / 100;
  return { pct: limitPct, usd: limit, day, used: day < 0 ? -day / limit : 0 };
}

function positionLine(p) {
  const head = `**${label(p)}**${p.size != null ? ` ${qty(p.size)}` : ''}${p.entry != null ? ` @ ${px(p.entry)}` : ''}${p.mark != null && p.mark !== p.entry ? ` → ${px(p.mark)}` : ''}`;
  const bits = [head];
  if (p.upnl != null || p.r != null) bits.push([p.upnl != null ? `**${usd(p.upnl, { sign: true })}**` : '', p.r != null ? `(${fmtR(p.r)})` : ''].filter(Boolean).join(' '));
  bits.push(p.stop != null ? `stop ${px(p.stop)}` : '**no stop** ⚠️');
  if (p.targets.length) bits.push(`targets ${p.targets.slice(0, 4).map(px).join(', ')}`);
  if (p.leverage) bits.push(`${p.leverage}x`);
  if (p.hedge) bits.push(`hedged${typeof p.hedge === 'string' ? ` (${text(p.hedge, 40)})` : ''}`);
  if (p.source) bits.push(text(p.source, 30));
  return bits.join(' · ');
}

function newsFor(c, asset) {
  const rank = { high: 0, medium: 1, low: 2 };
  return list(c.news)
    .filter((n) => text(n.title))
    .filter((n) => !asset || (Array.isArray(n.assets) && n.assets.map(cleanAsset).includes(asset)) || assetPattern(asset).test(String(n.title)))
    .map((n, i) => ({ n, i }))
    .sort((a, b) => (rank[a.n.impact] ?? 3) - (rank[b.n.impact] ?? 3) || a.i - b.i)
    .map((x) => x.n);
}

function moodText(m) {
  const score = toNum(m.score);
  if (score == null) return '';
  const word = text(m.label, 20) || (score < 0 ? 'bearish' : score > 0 ? 'bullish' : 'neutral');
  return `${word} (${signed(score, 2)}${toNum(m.count) ? ` from ${toNum(m.count)} items` : ''})`;
}

function technicalLines(s, price) {
  const out = [];
  const lean = text(s.lean, 12).toLowerCase();
  const ls = parseScore(s.longScore);
  const ss = parseScore(s.shortScore);
  const tf = text(s.resolution, 8);
  if (lean || ls || ss) {
    const scores = [ls ? `${count(ls.n)}/${count(ls.d)} long checks` : '', ss ? `${count(ss.n)}/${count(ss.d)} short` : ''].filter(Boolean).join(' vs ');
    out.push(`- ${tf ? `${tf} read` : 'Technical read'}: **${lean || 'mixed'} lean**${scores ? ` — ${scores}` : ''}`);
  }
  const bits = [];
  const rsi = toNum(s.rsi);
  if (rsi != null) bits.push(`RSI ${Math.round(rsi)}${rsi >= 70 ? ' (overbought)' : rsi <= 30 ? ' (oversold)' : ''}`);
  const adx = toNum(s.adx);
  if (adx != null) bits.push(`ADX ${Math.round(adx)} (${adx >= 25 ? 'trending' : adx < 20 ? 'weak trend' : 'trend building'})`);
  const atr = toNum(s.atrPct);
  if (atr != null) bits.push(`ATR ${atr.toFixed(1)}% of price`);
  if (s.supertrend === 'up' || s.supertrend === 'down') bits.push(`Supertrend ${s.supertrend}`);
  const ema = toNum(s.ema200);
  if (ema != null && price != null) bits.push(`price ${price >= ema ? 'above' : 'below'} the 200-EMA (${px(ema)})`);
  if (bits.length) out.push(`- ${bits.join(' · ')}`);
  return out;
}

const scenarioLine = (setup) => `**Scenario (not a signal):** ${cap(setup.text.replace(/^Scenario, not a signal: /, ''))}`;

// ---------------------------------------------------------------- Artha Trade answers

function pnlAnswer(c) {
  const equity = toNum(c.equity);
  const realized = toNum(c.realizedToday);
  const open = toNum(c.unrealized);
  const s = obj(c.stats);
  if (equity == null && realized == null && open == null && toNum(s.totalPnl) == null) {
    return noData('P&L data', 'Once your trading account reports equity, I’ll break your day down here.');
  }
  const lines = [];
  if (realized != null || open != null) {
    lines.push(`**Today: ${usd((realized || 0) + (open || 0), { sign: true })}** (realized ${usd(realized || 0, { sign: true })} · open ${usd(open || 0, { sign: true })})`);
  }
  if (equity != null) lines.push(`- Equity: ${usd(equity)}${modeText(c) ? ` (${modeText(c)})` : ''}`);
  const limit = dailyLimit(c);
  if (limit) lines.push(`- Daily loss limit (${limit.pct}%): ${usd(limit.usd)} — ${pctText(limit.used)} used`);
  const total = toNum(s.totalPnl);
  const trades = toNum(s.trades);
  const wr = rate(s.winRate);
  if (total != null) lines.push(`- All closed trades: ${usd(total, { sign: true })}${trades != null ? ` over ${plural(trades, 'trade')}` : ''}${wr != null ? ` (${pctText(wr)} win rate)` : ''}`);
  lines.push(tip(limit && limit.used >= 0.7 ? 'You’re close to the daily loss limit — consider stopping for today.' : 'Ask “Explain my open positions” for the breakdown.'));
  return lines.join('\n');
}

function positionsAnswer(c, q) {
  const asset = assetIn(q, c);
  const all = positionsOf(c);
  const ps = asset ? all.filter((p) => p.asset === asset) : all;
  if (!ps.length) {
    const pending = list(c.pending).length;
    return `${asset ? `No open ${asset} position` : 'No open positions'} right now.${pending ? ` ${plural(pending, 'order')} pending — ask “pending orders” for details.` : ''}\n${tip('Ask “How is BTC looking?” for a technical read.')}`;
  }
  const open = toNum(c.unrealized);
  const lines = [`**${plural(ps.length, 'open position')}**${!asset && open != null ? ` · open P&L ${usd(open, { sign: true })}` : ''}`];
  for (const p of ps.slice(0, 8)) lines.push(`- ${positionLine(p)}`);
  const naked = ps.filter((p) => p.stop == null);
  if (naked.length) lines.push(`⚠️ No stop on ${naked.map(label).join(', ')} — add one so a bad move can't run away from you.`);
  const nearIds = new Set(ps.map((p) => `near-stop-${p.id}`));
  const near = suggestTrade(c).find((s) => nearIds.has(s.id));
  if (near) lines.push(`⚠️ ${near.title}: ${near.body}`);
  else lines.push(tip(ps.some((p) => p.r != null && p.r >= 1 && p.stopLosing) ? 'Tip: positions beyond +1R can have their stop moved to breakeven.' : 'Ask “Am I taking too much risk?” for an exposure check.'));
  return lines.join('\n');
}

function outlookAnswer(c, q) {
  const sel = obj(c.selected);
  const asset = assetIn(q, c) || cleanAsset(sel.asset);
  if (!asset) return marketAnswer(c);
  const m = obj(obj(c.markets)[asset]);
  const isSelected = cleanAsset(sel.asset) === asset;
  const price = toNum(m.price) ?? (isSelected ? toNum(sel.price) : null);
  const change = toNum(m.change24h);
  const funding = toNum(m.funding);
  const extras = [change != null ? `${signed(change * 100, 2)}% 24h` : '', funding != null ? `funding ${fmtFunding(funding)}/8h` : ''].filter(Boolean);
  const lines = [`**${asset}${price != null ? `: ${px(price)}` : ''}**${extras.length ? ` (${extras.join(' · ')})` : ''}`];
  const tech = isSelected ? technicalLines(sel, price) : [];
  lines.push(...tech);
  if (!tech.length) lines.push(`- Open ${asset} on the Terminal for the full technical read.`);
  const mood = moodText(obj(obj(obj(c.mood).byAsset)[asset]));
  if (mood) lines.push(`- News mood: ${mood}`);
  const head = newsFor(c, asset)[0];
  if (head) lines.push(`- Latest: “${text(head.title, 100)}”${text(head.source, 30) ? ` — ${text(head.source, 30)}` : ''}`);
  for (const p of positionsOf(c).filter((x) => x.asset === asset).slice(0, 2)) {
    lines.push(`- You're **${p.side}**${p.size != null ? ` ${qty(p.size)}` : ''}${p.entry != null ? ` from ${px(p.entry)}` : ''}${p.r != null ? ` (${fmtR(p.r)})` : ''}${p.stop != null ? `, stop ${px(p.stop)}` : ', **no stop**'}.`);
  }
  if (lines.length === 2 && price == null && !tech.length) return `I don't have live data for ${asset} yet. Open it on the Terminal and ask again.`;
  if (isSelected) {
    const setup = describeSetup(sel, { price, riskPct: c.riskPct });
    if (setup) lines.push(scenarioLine(setup));
    else if (sel.lean) lines.push('**Mixed signals:** no clear edge right now — waiting is a valid position.');
  }
  lines.push('Not financial advice.');
  return lines.join('\n');
}

function newsAnswer(c, q) {
  const asset = assetIn(q, c);
  const items = newsFor(c, asset).slice(0, 5);
  const mood = moodText(asset ? obj(obj(obj(c.mood).byAsset)[asset]) : obj(obj(c.mood).overall));
  if (!items.length) return `${asset ? `No recent ${asset} headlines` : 'No recent headlines'} in your feed.${mood ? ` Mood: ${mood}.` : ''}\n${tip('News loads on the Signals page; ask again in a minute.')}`;
  const lines = [`**${asset ? `${asset} news` : 'Market news'}**${mood ? ` — mood ${mood}` : ''}`];
  for (const n of items) {
    const meta = [text(n.source, 30), text(n.ago, 12), n.impact ? `${text(n.impact, 10)} impact` : '', text(n.sentiment, 12),
      Array.isArray(n.assets) && n.assets.length ? n.assets.map((a) => text(a, 8)).filter(Boolean).join('/') : ''].filter(Boolean);
    lines.push(`- **${text(n.title, 110)}**${meta.length ? ` — ${meta.join(' · ')}` : ''}`);
  }
  for (const p of positionsOf(c)) {
    const score = toNum(obj(obj(obj(c.mood).byAsset)[p.asset]).score);
    if (score != null && (p.side === 'long' ? score <= -0.3 : score >= 0.3)) lines.push(`⚠️ The ${p.asset} mood leans against your ${p.side}${p.stop != null ? ` — keep the stop at ${px(p.stop)}` : ''}.`);
  }
  lines.push(tip('Headlines are context, not triggers — let your levels decide.'));
  return lines.join('\n');
}

function winrateAnswer(c) {
  const s = obj(c.stats);
  const trades = toNum(s.trades);
  if (trades == null || trades === 0) return noData('closed trades to measure', 'Your win rate, profit factor and drawdown appear here after the first closed trade.');
  const wr = rate(s.winRate);
  const pf = toNum(s.profitFactor);
  const total = toNum(s.totalPnl);
  const dd = toNum(s.maxDrawdown);
  const parts = [`${plural(trades, 'closed trade')}`, wr != null ? `**${pctText(wr)} win rate**` : '', pf != null ? `profit factor ${pf.toFixed(2)}` : '',
    total != null ? `total ${usd(total, { sign: true })}` : '', dd != null ? `max drawdown ${pctText(Math.abs(dd) > 1 ? dd / 100 : dd, 1)}` : ''].filter(Boolean);
  const lines = [`**Performance:** ${parts.join(' · ')}`];
  const by = obj(s.bySource);
  const sources = Object.keys(by).map((k) => ({ k, ...obj(by[k]) })).filter((x) => toNum(x.trades) > 0)
    .sort((a, b) => toNum(b.trades) - toNum(a.trades) || (a.k < b.k ? -1 : 1));
  if (sources.length) {
    lines.push('**By source:**');
    for (const x of sources.slice(0, 6)) {
      lines.push(`- ${text(x.k, 30)}: ${plural(toNum(x.trades), 'trade')}${rate(x.winRate) != null ? `, ${pctText(rate(x.winRate))} wins` : ''}${toNum(x.pnl) != null ? `, ${usd(x.pnl, { sign: true })}` : ''}`);
    }
  }
  const weak = sources.find((x) => x.k.startsWith('@') && toNum(x.trades) >= 8 && rate(x.winRate) != null && rate(x.winRate) < 0.35);
  if (weak) lines.push(tip(`Tip: ${text(weak.k, 30)} is below 35% — consider ask-first (approval) mode for it.`));
  else if (pf != null) lines.push(tip(pf >= 1 ? 'A profit factor above 1 means winners outweigh losers — protect it by keeping losses small.' : 'A profit factor below 1 means losers outweigh winners — review stops and position size.'));
  return lines.join('\n');
}

function riskAnswer(c) {
  const ps = positionsOf(c);
  const equity = toNum(c.equity);
  const notional = sum(ps.map((p) => p.notional));
  const lines = ['**Risk check**'];
  if (ps.length && notional > 0) lines.push(`- Exposure: ${usd(notional)} notional${equity > 0 ? ` = ${(notional / equity).toFixed(2)}× equity (${usd(equity)})` : ''} across ${plural(ps.length, 'position')}`);
  else if (!ps.length) lines.push('- No open positions, so no market exposure right now.');
  const atStops = sum(ps.map((p) => {
    if (p.stop == null || p.mark == null || p.size == null) return 0;
    return Math.max(0, (p.side === 'long' ? p.mark - p.stop : p.stop - p.mark) * Math.abs(p.size));
  }));
  if (atStops > 0) lines.push(`- If every stop is hit from here: about ${usd(-atStops)}${equity > 0 ? ` (${pctText(atStops / equity, 1)} of equity)` : ''}`);
  const limit = dailyLimit(c);
  if (limit) lines.push(`- Today: ${usd(limit.day, { sign: true })} against a ${usd(limit.usd)} daily loss limit (${pctText(limit.used)} used)`);
  const rules = [toNum(c.riskPct) != null ? `${toNum(c.riskPct)}% risk per trade` : '', toNum(c.maxLeverage) != null ? `max ${toNum(c.maxLeverage)}x leverage` : '',
    toNum(c.dailyLossLimitPct) != null ? `daily loss limit ${toNum(c.dailyLossLimitPct)}%` : ''].filter(Boolean);
  if (rules.length) lines.push(`- Rules: ${rules.join(' · ')}`);
  for (const p of ps) if (p.stop == null) lines.push(`- ⚠️ ${label(p)} has no stop.`);
  const maxLev = toNum(c.maxLeverage);
  for (const p of ps) if (p.leverage && maxLev && p.leverage > maxLev) lines.push(`- ⚠️ ${label(p)} runs ${p.leverage}x, above your ${maxLev}x maximum.`);
  if (c.killSwitch === true) lines.push('- Kill switch is **on** — new trades are blocked.');
  if (lines.length === 1) return noData('risk data', 'Open the Terminal so I can see equity, positions and your risk rules.');
  lines.push(tip('Keep total exposure modest and never move a stop further away.'));
  return lines.join('\n');
}

function botAnswer(c) {
  const onOff = (v) => (v === true ? 'on' : v === false ? 'off' : '');
  const parts = [
    onOff(c.botEnabled) ? `bot **${onOff(c.botEnabled)}**` : '',
    onOff(c.autoExecute) ? `auto-execute ${onOff(c.autoExecute)}` : '',
    modeText(c) ? `${modeText(c)} mode` : '',
    onOff(c.killSwitch) ? `kill switch ${c.killSwitch ? '**on**' : 'off'}` : '',
  ].filter(Boolean);
  const h = obj(c.hedge);
  const rules = [toNum(c.riskPct) != null ? `${toNum(c.riskPct)}% risk per trade` : '', toNum(c.maxLeverage) != null ? `max ${toNum(c.maxLeverage)}x` : '',
    toNum(c.dailyLossLimitPct) != null ? `daily loss limit ${toNum(c.dailyLossLimitPct)}%` : ''].filter(Boolean);
  if (!parts.length && !rules.length && typeof h.enabled !== 'boolean') return noData('your autopilot settings', 'Open **Autopilot** to review the bot, sources and risk rules.');
  const lines = [`**Autopilot:** ${parts.join(' · ') || 'status unknown'}`];
  if (rules.length) lines.push(`- Risk rules: ${rules.join(' · ')}`);
  if (typeof h.enabled === 'boolean') lines.push(`- Options protection: ${h.enabled ? `on${toNum(h.budgetPct) != null ? ` (premium budget ${toNum(h.budgetPct)}% of equity)` : ''}` : 'off'}`);
  if (c.autoExecute === true) lines.push('- Plans from auto-trade sources are placed after the risk checks; the rest wait for your approval.');
  if (c.autoExecute === false) lines.push('- Every plan waits for your approval before it is placed.');
  if (c.killSwitch === true) lines.push('- Release the kill switch from the header or Autopilot once you have reviewed what tripped it.');
  if (String(c.mode).toLowerCase() === 'live') lines.push('- ⚠️ Live mode: orders go to Delta Exchange with real money.');
  lines.push(tip('Change any of this in **Autopilot**.'));
  return lines.join('\n');
}

/** The bot's own strategies (Quant lab): what they want to do per coin and why, and what the tests did and didn't show. */
function quantAnswer(c) {
  const x = obj(c.quant);
  const live = String(c.mode).toLowerCase() === 'live';
  const status = x.paused ? 'paused' : !x.on ? 'only watching' : !live ? 'trading on paper' : x.approvedForRealMoney ? 'trading with real money' : 'only watching, not approved for real money';
  const lines = [`**Quant lab:** ${status}`];
  if (x.paused) lines.push(`- ${text(x.paused, 180)}`);
  const votes = Object.entries(obj(x.votes)).map(([a, v]) => ({ a: cleanAsset(a) || text(a, 8), v: toNum(obj(v).vote), now: text(obj(v).now, 200) })).filter((r) => r.v != null);
  for (const r of votes) lines.push(`- **${r.a}:** ${r.now || `${Math.abs(r.v) < 0.005 ? 'no vote' : `${r.v > 0 ? 'long' : 'short'} ${pctText(Math.abs(r.v))}`}`}`);
  if (votes.length) lines.push('- The strategies vote every four hours. A coin is traded only when the average vote passes 20%, always with a stop.');
  else lines.push('- The server hasn’t worked out any votes yet. The Quant lab page shows them as soon as prices are in.');
  const all = list(x.strategies);
  const lost = all.filter((s) => s.state === 'paused').map((s) => text(s.name, 40));
  const trial = all.filter((s) => s.state === 'trial').map((s) => text(s.name, 40));
  if (lost.length) lines.push(`- Lost their vote: ${lost.join(', ')}`);
  if (trial.length) lines.push(`- On trial, watched without a vote: ${trial.join(', ')}`);
  const t = obj(x.tested);
  if (toNum(t.yearly) != null) lines.push(`- In tests on ${text(t.years, 60)}: ${t.yearly >= 0 ? '+' : ''}${pctText(toNum(t.yearly), 1)} a year at ${toNum(t.riskPct)}% risk, worst fall ${pctText(-Math.abs(toNum(t.worstFall) || 0), 1)}, and only ${pctText(toNum(t.monthsMadeMoney))} of the months made money. Real results can be worse.`);
  lines.push(tip('Not financial advice.'));
  return lines.join('\n');
}

function signalsAnswer(c, q) {
  const handle = q.tokens.find((t) => t.startsWith('@'));
  let sigs = list(c.signals);
  if (handle) {
    const mine = sigs.filter((s) => String(s.author || '').toLowerCase().replace(/^@?/, '@') === handle);
    if (mine.length) sigs = mine;
  }
  if (!sigs.length) return noData('any recent signals', 'New posts from your sources appear on the **Signals** page within seconds.');
  const lines = ['**Latest signals**'];
  for (const s of sigs.slice(0, 5)) {
    lines.push(`- **${text(s.author, 30) || 'unknown'}**${text(s.ago, 12) ? ` (${text(s.ago, 12)})` : ''}: ${text(s.summary, 120) || 'no summary'}${text(s.decision, 30) ? ` → _${text(s.decision, 30)}_` : ''}`);
  }
  lines.push(tip('Ask “What’s my win rate?” to see how each source performs.'));
  return lines.join('\n');
}

function pendingAnswer(c) {
  const items = list(c.pending);
  if (!items.length) return `Nothing pending — no orders are waiting to fill or for your approval.\n${tip('Ask “Explain my open positions” to review what is live.')}`;
  const lines = [`**${plural(items.length, 'pending order')}**`];
  for (const p of items.slice(0, 6)) {
    lines.push(`- **${cleanAsset(p.asset) || '?'} ${text(p.side, 6)}**${toNum(p.entry) != null ? ` @ ${px(p.entry)}` : ''} · ${toNum(p.stop) != null ? `stop ${px(p.stop)}` : 'no stop ⚠️'}${text(p.source, 30) ? ` · ${text(p.source, 30)}` : ''}`);
  }
  lines.push(tip('Approve or reject them on the Signals page.'));
  return lines.join('\n');
}

function alertsAnswer(c) {
  const items = list(c.alerts).filter((a) => text(a.message));
  if (!items.length) return 'No recent alerts.';
  return `**Recent alerts**\n${items.slice(0, 6).map((a) => `- ${text(a.message, 140)}${text(a.ago, 12) ? ` (${text(a.ago, 12)})` : ''}`).join('\n')}`;
}

function fundingAnswer(c, q) {
  const asset = assetIn(q, c);
  const markets = obj(c.markets);
  const assets = (asset ? [asset] : Object.keys(markets)).filter((a) => toNum(obj(markets[a]).funding) != null);
  if (!assets.length) return noData('funding rates', 'They load with live market data on the Terminal.');
  const ps = positionsOf(c);
  const lines = ['**Funding (per 8h)**'];
  for (const a of assets) {
    const f = toNum(markets[a].funding);
    const against = ps.filter((p) => p.asset === a && (p.side === 'long' ? f > 0 : f < 0)).map((p) => p.side);
    lines.push(`- **${a}**: ${fmtFunding(f)} — ${f > 0 ? 'longs pay shorts' : f < 0 ? 'shorts pay longs' : 'flat'}${against.length ? ` (you pay on your ${against[0]})` : ''}`);
  }
  lines.push(tip('Funding is charged every 8 hours on open positions; beyond ±0.03% it matters for multi-day holds.'));
  return lines.join('\n');
}

function hedgeAnswer(c) {
  const h = obj(c.hedge);
  const ps = positionsOf(c).filter((p) => p.asset === 'BTC' || p.asset === 'ETH');
  const lines = [`**Options protection:** ${h.enabled === true ? 'on' : h.enabled === false ? 'off' : 'unknown'}${h.enabled === true && toNum(h.budgetPct) != null ? ` (premium budget ${toNum(h.budgetPct)}% of equity)` : ''}`];
  for (const p of ps) lines.push(`- ${label(p)}: ${p.hedge ? `hedged${typeof p.hedge === 'string' ? ` with ${text(p.hedge, 40)}` : ''}` : 'not hedged'}`);
  if (!ps.length) lines.push('- No open BTC or ETH positions to protect (options are available for BTC and ETH).');
  lines.push('A put protects a long and a call protects a short; the premium is the most the protection can cost you.');
  lines.push(tip('Options → Protect shows the exact contract and premium.'));
  return lines.join('\n');
}

function marketAnswer(c) {
  const markets = obj(c.markets);
  const assets = Object.keys(markets).filter((a) => toNum(obj(markets[a]).price) != null);
  if (!assets.length) return noData('live prices', 'They stream in on the Terminal once it is connected to Delta Exchange.');
  const lines = ['**Markets**'];
  for (const a of assets.slice(0, 8)) {
    const m = markets[a];
    const ch = toNum(m.change24h);
    const f = toNum(m.funding);
    lines.push(`- **${cleanAsset(a)}** ${px(m.price)}${ch != null ? ` · ${signed(ch * 100, 2)}% 24h` : ''}${f != null ? ` · funding ${fmtFunding(f)}` : ''}`);
  }
  const mood = moodText(obj(obj(c.mood).overall));
  if (mood) lines.push(`Overall news mood: ${mood}.`);
  lines.push(tip('Ask “How is BTC looking?” for a technical read on one coin.'));
  return lines.join('\n');
}

function tradeAdviceAnswer(c, q) {
  const asset = assetIn(q, c);
  let tips = suggestTrade(c);
  if (asset) {
    const re = assetPattern(asset);
    const mine = tips.filter((s) => re.test(s.title));
    tips = mine.length ? mine : tips.filter((s) => !/^(near-stop|breakeven|no-stop|hedge|funding|mood|big-move)-/.test(s.id));
  }
  const lines = [];
  if (tips.length) lines.push("**Here's what I'd look at first:**", ...tips.slice(0, 4).map((s) => `- **${s.title}** — ${s.body}`));
  else lines.push('**Nothing urgent:** no position needs attention and your risk limits look fine.');
  const sel = obj(c.selected);
  if (asset && cleanAsset(sel.asset) === asset && !tips.some((s) => s.id === `setup-${asset}`)) {
    const setup = describeSetup(sel, { price: toNum(obj(obj(c.markets)[asset]).price), riskPct: c.riskPct });
    if (setup) lines.push(scenarioLine(setup));
  } else if (asset && cleanAsset(sel.asset) !== asset) {
    lines.push(`_Open ${asset} on the Terminal for a full technical scenario._`);
  }
  lines.push('Not financial advice.');
  return lines.join('\n');
}

// ---------------------------------------------------------------- shared answers & entry point

const ARTHA_EXAMPLES = [
  '“How am I doing this month?” · “Am I over budget?”',
  '“How much did I spend on food?” (any category or merchant)',
  '“What’s my net worth?” · “How are my stocks doing?”',
  '“How are my goals?” · “Which bills are due?”',
  '“What are my biggest expenses?” · “How can I save more?”',
  '“Will I run out of money before payday?” · “When will I be debt-free?”',
  '“Which card should I use on Swiggy?” · “How much did Deals save me?”',
];
const TRADE_EXAMPLES = [
  '“How is my P&L today?” · “Explain my open positions”',
  '“How is BTC looking?” (or ETH, XRP, SOL)',
  '“Any important news?” · “What’s my win rate?”',
  '“Am I taking too much risk?” · “Is the bot on?”',
  '“What do the strategies want to do?”',
  '“What should I do now?”',
];

function helpAnswer(c, app, lead) {
  const lines = [lead || 'I can answer these from your data right now:', ...(app === 'trade' ? TRADE_EXAMPLES : ARTHA_EXAMPLES).map((e) => `- ${e}`)];
  let top = [];
  try {
    top = app === 'trade' ? suggestTrade(c).slice(0, 2).map((s) => `**${s.title}** — ${s.body}`) : arthaHighlights(c).slice(0, 2);
  } catch { top = []; }
  if (top.length) lines.push('', '**Worth a look right now:**', ...top.map((t) => `- ${t}`));
  return lines.join('\n');
}

function greetingAnswer(c, app, q) {
  if (/ (thanks|thank you|thankyou|thx) /.test(q.text)) return 'You’re welcome! Ask me anything else about your money.';
  const name = text(obj(c.user).name, 40).split(' ')[0];
  return app === 'trade'
    ? 'Hi! Ask me about your positions, P&L, risk, the news or any coin — for example “How is BTC looking?”'
    : `Hi${name ? ` ${name}` : ''}! Ask me about your spending, budgets, goals, bills or net worth — for example “Am I over budget?”`;
}

const ARTHA_ANSWERS = {
  month: monthAnswer, category: categoryAnswer, merchant: merchantAnswer, budget: budgetAnswer, safe: safeAnswer,
  networth: netWorthAnswer, accounts: accountsAnswer, goals: goalsAnswer, bills: billsAnswer, biggest: biggestAnswer,
  save: saveAnswer, diet: dietAnswer, recent: recentAnswer, income: incomeAnswer, trading: arthaTradingAnswer, advice: arthaAdviceAnswer,
  forecast: forecastAnswer, debt: debtAnswer, freedom: freedomAnswer, stocks: stocksAnswer, deals: dealsAnswer,
};
const TRADE_ANSWERS = {
  pnl: pnlAnswer, positions: positionsAnswer, outlook: outlookAnswer, news: newsAnswer, winrate: winrateAnswer, risk: riskAnswer,
  bot: botAnswer, quant: quantAnswer, signals: signalsAnswer, pending: pendingAnswer, alerts: alertsAnswer, funding: fundingAnswer, hedge: hedgeAnswer,
  market: marketAnswer, advice: tradeAdviceAnswer,
};

/** Markdown answer computed only from `context`. Never throws. */
export function localAnswer(question, context) {
  const c = obj(context);
  const app = appOf(c);
  try {
    const q = normalize(question);
    const intent = app === 'trade' ? tradeIntent(q, c) : arthaIntent(q, c);
    if (intent === 'greeting') return greetingAnswer(c, app, q);
    const fn = (app === 'trade' ? TRADE_ANSWERS : ARTHA_ANSWERS)[intent];
    const answer = fn ? fn(c, q) : null;
    if (answer) return answer;
    return helpAnswer(c, app, intent === 'help' ? null : 'I’m not sure about that one, but here’s what I can answer from your data:');
  } catch {
    try {
      return helpAnswer(c, app, 'Something in your data confused me, but here’s what I can answer:');
    } catch {
      return 'I can answer questions about your data once it has loaded. Try again in a moment.';
    }
  }
}
