// Deals insights (pure: no DOM, no fetch): what the user's own transactions say about deals.
//
//   platformOfTransaction(tx)                 → 'swiggy' | 'instamart' | 'zomato' | … | null
//   rewardPeriod(reward, account, today)      → { start, end, label, kind } — calendar month, statement cycle or quarter
//   rewardUsage({ cards, accounts, … })       → cashback already earned per card reward this period (caps)
//   capFor(usage, offer, card)                → ₹ left under a card reward's cap (the engine's ctx.capFor hook)
//   cardAdvice({ … })                         → which card to use where + cards you don't have that would earn more
//   MEMBERSHIP_PLANS, membershipValue({ … })  → is Swiggy One / Zomato Gold / Amazon Prime worth it on your orders
//   matchPicks(picks, txs), savingsSummary()  → "Deals saved you ₹X": deals opened in an app matched to the payment
//   itemKey(category, title), priceStats()    → price memory ("₹40 below your usual")
//
// Money is in rupees. Dates are 'YYYY-MM-DD' in the user's calendar (IST); `today` / `now` default to the clock.
import { CARD_REWARDS, POPULAR_CARDS, platformById, estimatedFees, normalizeBank } from './deal-catalog.js';
import { cardMatches, cardsFromAccounts } from './deals.js';
import { addDays, addMonths, diffDays, daysInMonth, pad, todayStr, monthShort } from '../lib/dates.js';

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const lc = (s) => String(s || '').toLowerCase();
const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const amountOf = (t) => Math.abs(Number(t && t.amount) || 0);
const dateOf = (t) => String((t && t.date) || '').slice(0, 10);
const isSpend = (t) => !!t && t.type === 'expense' && amountOf(t) > 0;
const defaultToday = () => todayStr('Asia/Kolkata');
const HOUR = 3600e3;
const IST_MS = 5.5 * HOUR;

// ------------------------------------------------------------------ which app a transaction was on
// Order matters: names that contain another brand come first ("Swiggy Instamart" before "Swiggy").
const PLATFORM_PATTERNS = [
  ['instamart', /instamart/],
  ['swiggy', /swiggy|bundl\s*tech/],
  ['blinkit', /blinkit|blink\s*commerce|grofers/],
  ['district', /\bdistrict\b|orbgen|paytm\s*insider/],
  ['zomato', /zomato|\beternal\s*(?:ltd|limited)\b/],
  ['zepto', /zepto|kiranakart/],
  ['bigbasket', /big\s*basket|bbdaily|\bbb\s*(?:daily|now)\b|innovative\s*retail|supermarket\s*grocery/],
  ['flipkart', /flipkart|\bekart\b/],
  ['myntra', /myntra/],
  ['ajio', /\bajio\b/],
  ['meesho', /meesho|fashnear/],
  ['amazon', /amazon|\bamzn\b/],
  ['bookmyshow', /book\s*my\s*show|bigtree/],
  ['uber', /\buber\b/],
  ['ola', /\bola\b(?!\s*electric)|olacabs|ani\s*technologies/],
  ['rapido', /rapido|roppen/],
  ['namma_yatri', /namma\s*yatri/],
  ['tata1mg', /tata\s*1\s*mg|\b1mg\b/],
  ['pharmeasy', /pharm\s*easy/],
  ['apollo247', /apollo\s*24|apollo\s*pharmacy/],
  ['netmeds', /netmeds/],
  ['magicpin', /magic\s*pin/],
  ['eatsure', /eat\s*sure|rebel\s*foods/],
];
// Card and wallet names that mention a brand without being a purchase there ("Swiggy HDFC Bank Credit Card used at …").
const NOT_A_MERCHANT = /swiggy\s*hdfc|amazon\s*pay\s*icici|flipkart\s*axis|airtel\s*axis|tata\s*neu|amazon\s*pay\s*(?:balance|later|upi|wallet)|(?:via|using|through)\s+amazon\s*pay/g;
const PAYMENT_APPS = /amazon\s*pay|paytm|phone\s*pe|google\s*pay|\bgpay\b|\bcred\b|bhim|mobikwik|\bnavi\b|super\.?\s*money|whatsapp|\bupi\b/;
const MEMBERSHIP_FEE = /amazon\s*prime|prime\s*(?:video|lite|membership|shopping)|swiggy\s*one|one\s*lite|zomato\s*gold/;

function scanPlatform(text) {
  const t = lc(text).replace(NOT_A_MERCHANT, ' ');
  if (!t.trim()) return null;
  for (const [id, re] of PLATFORM_PATTERNS) if (re.test(t)) return id;
  return null;
}

/**
 * The app a transaction was paid on, from its merchant / note, then the raw SMS text, then a non-payment `app` value.
 * "Swiggy Instamart" → 'instamart', "Bundl Technologies" → 'swiggy', "Bigtree Entertainment" → 'bookmyshow',
 * "AMAZON PAY INDIA" → 'amazon'; unknown merchants → null. Swiggy Dineout / Scenes payments read as 'swiggy'.
 * @param {{ merchant?: string, note?: string, raw?: string, app?: string }} tx
 * @returns {string|null}
 */
export function platformOfTransaction(tx) {
  if (!tx || typeof tx !== 'object') return null;
  const app = lc(tx.app);
  return scanPlatform(`${tx.merchant || ''} ${tx.note || ''}`) || scanPlatform(tx.raw)
    || (app && !PAYMENT_APPS.test(app) ? scanPlatform(app) : null);
}

/** Orders only: membership fees ("Amazon Prime", "Swiggy One") are Amazon/Swiggy payments but not orders. */
const orderPlatform = (t) => (MEMBERSHIP_FEE.test(lc(`${t.merchant || ''} ${t.note || ''}`)) ? null : platformOfTransaction(t));

// ------------------------------------------------------------------ card rewards, caps and periods
/** How often each catalogue reward's cap resets (from the issuers' terms, see CARD_REWARDS[].terms). */
const CAP_PERIODS = {
  'card:swiggy-hdfc': 'cycle', 'card:swiggy-hdfc-online': 'cycle', 'card:millennia': 'month',
  'card:flipkart-axis': 'quarter', 'card:flipkart-axis-myntra': 'quarter', 'card:airtel-axis': 'month',
  'card:sbi-cashback': 'cycle', 'card:hsbc-live': 'cycle',
};
/** Rewards whose cap applies to each app separately ("₹200 a month per app"). */
const PER_APP_CAP = new Set(['card:airtel-axis']);
/** Artha category keys that card categories cover when the app is unknown (e.g. HSBC Live+ at a restaurant). */
const ARTHA_TO_DEAL = { eating_out: ['food', 'dining'], groceries: ['groceries'] };

/** 'card:swiggy-hdfc:swiggy' (catalogOffers id) → 'card:swiggy-hdfc' (CARD_REWARDS id). */
const baseId = (id) => {
  const s = String(id || '');
  return s.startsWith('card:') ? s.split(':').slice(0, 2).join(':') : s;
};

function capPeriodOf(r) {
  if (!r || !(Number(r.max) > 0)) return null;
  if (r.capPeriod) return r.capPeriod;
  const known = CAP_PERIODS[baseId(r.id)];
  if (known) return known;
  const t = lc(r.terms);
  return /quarter/.test(t) ? 'quarter' : /cycle|statement/.test(t) ? 'cycle' : 'month';
}

/** CARD_REWARDS (or catalogOffers() rows) → one entry per reward with all its platforms and categories. */
function rewardList(rewards) {
  const byId = new Map();
  for (const r of rewards || CARD_REWARDS) {
    if (!r || !r.card || (r.type && r.type !== 'cashback_percent') || !(Number(r.value) > 0)) continue;
    const id = baseId(r.id);
    const platforms = Array.isArray(r.platforms) ? r.platforms : [r.platform || 'any'];
    const categories = Array.isArray(r.categories) ? r.categories : r.category ? [r.category] : null;
    const prev = byId.get(id);
    if (prev) {
      for (const p of platforms) if (!prev.platforms.includes(p)) prev.platforms.push(p);
      if (categories) prev.categories = [...new Set([...(prev.categories || []), ...categories])];
      continue;
    }
    const max = Number(r.max) > 0 ? Number(r.max) : null;
    byId.set(id, {
      id, title: r.title || '', terms: r.terms || '', card: r.card, membership: r.membership || null,
      value: Number(r.value), max, minOrder: Number(r.minOrder) > 0 ? Number(r.minOrder) : null,
      platforms: [...platforms], categories: categories ? [...categories] : null,
      capPeriod: max ? capPeriodOf({ ...r, id, max }) : null,
    });
  }
  return [...byId.values()];
}

const applies = (r, card, memberships) => cardMatches(card, r.card) && (!r.membership || !!(memberships && memberships[r.membership]));

function covers(r, platform, cats) {
  if (platform && r.platforms.includes(platform)) return true;
  if (!r.platforms.includes('any')) return false;
  if (r.categories) return (cats || []).some((c) => r.categories.includes(c));
  return !!platform; // "online spends": the apps we recognise
}

function dealCategories(t, platform, keyOfCat) {
  if (platform) { const c = platformById(platform).category; return c ? [c] : []; }
  return ARTHA_TO_DEAL[keyOfCat.get(t.category_id)] || [];
}

/** The reward a card pays on one purchase: the highest rate whose app/category and minimum order fit. */
function rewardFor(rewards, platform, cats, amount) {
  let best = null;
  for (const r of rewards) {
    if ((r.minOrder && amount < r.minOrder) || !covers(r, platform, cats)) continue;
    if (!best || r.value > best.value) best = r;
  }
  return best;
}

const cardKey = (c) => `${normalizeBank(c.bank) || ''}|${lc(c.name).replace(/\b(credit|card|bank)\b/g, '').replace(/[^a-z0-9+]/g, '')}`;

/** The user's cards (default: credit-card accounts), with accountId filled in for saved twins of an account card. */
function withAccounts(cards, accounts) {
  const linked = cardsFromAccounts(accounts || []);
  if (!Array.isArray(cards)) return linked;
  return cards.filter(Boolean).map((c) => {
    if (c.accountId != null) return c;
    const twin = linked.find((l) => cardKey(l) === cardKey(c));
    return twin ? { ...c, accountId: twin.accountId } : c;
  });
}

const ymShift = (y, m, k) => { const i = y * 12 + (m - 1) + k; return [Math.floor(i / 12), (i % 12) + 1]; };
const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(Math.min(d, daysInMonth(y, m)))}`;
const dayMonth = (s) => `${Number(s.slice(8, 10))} ${monthShort(s)}`;

/**
 * The period a card reward's cap is counted in, for the day `today`.
 * capPeriod (reward.capPeriod, else known per catalogue reward, else read from its terms):
 *   'month'   → calendar month;
 *   'cycle'   → statement cycle: statement day ≈ account.due_day − 20 days (calendar month when there's no due_day);
 *   'quarter' → statement quarter: the 3 cycles whose statements fall in Jan–Mar / Apr–Jun / … (calendar quarter
 *               without a due_day). Uncapped rewards count by calendar month.
 * @param {object} reward CARD_REWARDS entry or catalogue offer ({ id, max, terms, capPeriod? })
 * @param {object|null} account Artha account ({ due_day })
 * @param {string} [today] 'YYYY-MM-DD'
 * @returns {{ start: string, end: string, label: string, kind: 'month'|'cycle'|'quarter', statementDay: number|null }}
 */
export function rewardPeriod(reward, account, today = defaultToday()) {
  const kind = capPeriodOf(reward) || 'month';
  const [y, m] = String(today).split('-').map(Number);
  const due = parseInt(account && account.due_day, 10);
  const statementDay = kind !== 'month' && due >= 1 && due <= 31 ? (due > 20 ? due - 20 : due + 10) : null;
  if (!statementDay) {
    const firstMonth = kind === 'quarter' ? Math.floor((m - 1) / 3) * 3 + 1 : m;
    const lastMonth = kind === 'quarter' ? firstMonth + 2 : m;
    const start = ymd(y, firstMonth, 1);
    const end = ymd(y, lastMonth, 31);
    const label = kind === 'quarter' ? `${monthShort(start)}–${monthShort(end)} ${y}` : `${monthShort(start)} ${y}`;
    return { start, end, label, kind: kind === 'cycle' ? 'month' : kind, statementDay: null };
  }
  let [ey, em] = [y, m];
  if (ymd(y, m, statementDay) < today) [ey, em] = ymShift(y, m, 1);
  const lastMonth = kind === 'quarter' ? Math.ceil(em / 3) * 3 : em;
  const end = ymd(ey, lastMonth, statementDay);
  const [py, pm] = ymShift(ey, lastMonth, kind === 'quarter' ? -3 : -1);
  const start = addDays(ymd(py, pm, statementDay), 1);
  return { start, end, label: `${dayMonth(start)} – ${dayMonth(end)}`, kind, statementDay };
}

/**
 * Cashback each card has already earned in its reward's current period, from the expense transactions on the card's
 * account (SMS / imports). Only cards linked to an account count; a purchase earns the card's best matching reward
 * (app in reward.platforms, or the app's category / Artha category for 'any' rewards; orders below minOrder earn 0).
 * Membership rewards (Amazon Pay ICICI 5% for Prime) count only when memberships[id] is true.
 * @param {{ cards?: object[], accounts?: object[], transactions?: object[], rewards?: object[], today?: string,
 *   memberships?: object, categories?: object[] }} args  cards default to the credit-card accounts
 * @returns {Object<string, { cardId, rewardId, rate, cap: number|null, capPeriod, earned: number, remaining: number|null,
 *   spend: number, orders: number, period: { start, end, label, kind }, perApp: boolean,
 *   byPlatform?: Object<string, { earned, remaining, spend, orders }> }>} keyed `${card.id}|${rewardId}`; with
 *   perApp (cap per app) the top-level remaining is null and each app's remaining is in byPlatform.
 */
export function rewardUsage({ cards, accounts = [], transactions = [], rewards = CARD_REWARDS, today = defaultToday(), memberships = {}, categories = null } = {}) {
  const list = rewardList(rewards);
  const accById = new Map((accounts || []).map((a) => [a.id, a]));
  const keyOfCat = new Map((categories || []).map((c) => [c.id, c.key]));
  const out = {};
  for (const card of withAccounts(cards, accounts)) {
    if (card.accountId == null) continue;
    const mine = list.filter((r) => applies(r, card, memberships));
    if (!mine.length) continue;
    const account = accById.get(card.accountId) || null;
    const rows = new Map(mine.map((r) => [r.id, {
      cardId: card.id, rewardId: r.id, rate: r.value, cap: r.max, capPeriod: r.capPeriod, perApp: PER_APP_CAP.has(r.id),
      period: rewardPeriod(r, account, today), raw: 0, spend: 0, orders: 0, apps: {},
    }]));
    for (const t of transactions || []) {
      if (!isSpend(t) || t.account_id !== card.accountId) continue;
      const platform = orderPlatform(t);
      const r = rewardFor(mine, platform, dealCategories(t, platform, keyOfCat), amountOf(t));
      if (!r) continue;
      const row = rows.get(r.id);
      const d = dateOf(t);
      if (d < row.period.start || d > row.period.end || d > today) continue;
      const amt = amountOf(t);
      const cashback = (amt * r.value) / 100;
      row.raw += cashback; row.spend += amt; row.orders += 1;
      const a = row.apps[platform || 'other'] || (row.apps[platform || 'other'] = { raw: 0, spend: 0, orders: 0 });
      a.raw += cashback; a.spend += amt; a.orders += 1;
    }
    for (const row of rows.values()) {
      const { raw, apps, ...rest } = row;
      const capped = (x) => r2(row.cap == null ? x : Math.min(row.cap, x));
      const left = (earned) => (row.cap == null ? null : r2(Math.max(0, row.cap - earned)));
      const entry = { ...rest, spend: r2(row.spend), earned: capped(raw), remaining: left(capped(raw)) };
      if (row.perApp) {
        entry.byPlatform = {};
        for (const [p, a] of Object.entries(apps)) entry.byPlatform[p] = { earned: capped(a.raw), remaining: left(capped(a.raw)), spend: r2(a.spend), orders: a.orders };
        entry.earned = r2(Object.values(entry.byPlatform).reduce((s, a) => s + a.earned, 0));
        entry.remaining = null;
      }
      out[`${card.id}|${row.rewardId}`] = entry;
    }
  }
  return out;
}

/**
 * Rupees left under the cap for this card reward offer this period: the engine's `ctx.capFor(offer, card)` hook
 * (bind it: `(o, c) => capFor(usage, o, c)`). 0 = cap used up; null = uncapped, not a catalogue card reward, or no
 * usage known for this card (what-if cards, cards without an account).
 * @param {object} usage rewardUsage() result
 * @param {{ id: string, platform?: string }} offer catalogue offer, e.g. id 'card:swiggy-hdfc:swiggy'
 * @param {{ id: string }} card
 * @returns {number|null}
 */
export function capFor(usage, offer, card) {
  if (!usage || !offer || !card) return null;
  const u = usage[`${card.id}|${baseId(offer.id)}`];
  if (!u || u.cap == null) return null;
  if (u.perApp) { const a = u.byPlatform && u.byPlatform[offer.platform]; return a ? a.remaining : u.cap; }
  return u.remaining;
}

function monthsCovered(txs, today, months) {
  let first = null;
  for (const t of txs) { const d = dateOf(t); if (d && (!first || d < first)) first = d; }
  if (!first) return months;
  return Math.min(months, Math.max(1, (diffDays(first, today) + 1) / 30.4375));
}

/**
 * Which card to use where, from the last `months` months of app spend (shorter history → its own length, ≥ 1 month).
 * perApp: per app the user paid on — what they used (the card behind most of the spend: account_id → card; UPI,
 * debit or cash → card null) and its rate, what they earn now, the best card they own for it and the yearly gain.
 * Rates are effective % after caps (a cap shared by several apps is shared out) and minimum orders.
 * missing: catalogue cards they don't own, with `yearly` = extra ₹ a year over their own best cards on the apps
 * where it beats them (`total` = everything it would earn there), before annual fees; sorted by yearly.
 * @param {{ cards?: object[], accounts?: object[], transactions?: object[], rewards?: object[], today?: string,
 *   months?: number, memberships?: object }} args
 * @returns {{ perApp: { platform, name, monthlySpend, orders, used: { card: object|null, rate, nominal, share, known },
 *   currentPerYear, best: { card: object|null, rate, nominal, yearly, rewardId }, gainPerYear }[],
 *   missing: { card: { bank, name }, yearly, total, apps: string[] }[], months: number, since: string, note: string }}
 */
export function cardAdvice({ cards, accounts = [], transactions = [], rewards = CARD_REWARDS, today = defaultToday(), months = 6, memberships = {} } = {}) {
  const list = rewardList(rewards);
  const owned = withAccounts(cards, accounts).filter((c) => c.owned !== false);
  const since = addDays(addMonths(today, -months), 1);
  const txs = (transactions || []).filter((t) => t && dateOf(t) >= since && dateOf(t) <= today);
  const span = monthsCovered(txs, today, months);
  const apps = new Map();
  for (const t of txs) {
    const platform = isSpend(t) ? orderPlatform(t) : null;
    if (!platform) continue;
    if (!apps.has(platform)) apps.set(platform, { platform, spend: 0, orders: 0, amounts: [], byAccount: new Map() });
    const a = apps.get(platform);
    const amt = amountOf(t);
    a.spend += amt; a.orders += 1; a.amounts.push(amt);
    a.byAccount.set(t.account_id ?? null, (a.byAccount.get(t.account_id ?? null) || 0) + amt);
  }
  const catOf = (p) => { const c = platformById(p).category; return c ? [c] : []; };
  const memo = new Map();
  const eligible = (r, p) => { // monthly spend on app p that earns reward r
    const k = `${r.id}|${p}`;
    if (!memo.has(k)) memo.set(k, (apps.get(p)?.amounts || []).reduce((s, x) => s + (r.minOrder && x < r.minOrder ? 0 : x), 0) / span);
    return memo.get(k);
  };
  const yearlyOf = (r, p) => {
    const mine = eligible(r, p);
    if (!(mine > 0)) return 0;
    const pool = PER_APP_CAP.has(r.id) ? mine : [...apps.keys()].filter((q) => covers(r, q, catOf(q))).reduce((s, q) => s + eligible(r, q), 0);
    const capMonthly = r.max == null ? Infinity : r.capPeriod === 'quarter' ? r.max / 3 : r.max;
    return 12 * mine * Math.min(r.value / 100, capMonthly / pool);
  };
  const cardOn = (card, p) => {
    let best = null;
    for (const r of list) {
      if (!applies(r, card, memberships) || !covers(r, p, catOf(p))) continue;
      const yearly = yearlyOf(r, p);
      if (!best || yearly > best.yearly) best = { reward: r, yearly };
    }
    return best;
  };

  const bestOwned = new Map();
  const perApp = [...apps.values()].map((a) => {
    const annual = (a.spend / span) * 12;
    const rateOf = (v) => (v && annual > 0 ? r2((v.yearly / annual) * 100) : 0);
    let current = 0;
    let used = null;
    for (const [accountId, spent] of a.byAccount) {
      const card = accountId == null ? null : owned.find((c) => c.accountId === accountId) || null;
      const v = card ? cardOn(card, a.platform) : null;
      current += (spent / a.spend) * (v ? v.yearly : 0);
      if (!used || spent > used.spent) used = { card, v, spent };
    }
    let best = null;
    for (const c of [used.card, ...owned.filter((o) => o !== used.card)]) {
      const v = c && cardOn(c, a.platform);
      if (v && v.yearly > 0 && (!best || v.yearly > best.v.yearly + 0.005)) best = { card: c, v };
    }
    bestOwned.set(a.platform, best ? best.v.yearly : 0);
    return {
      platform: a.platform, name: platformById(a.platform).name, monthlySpend: Math.round(a.spend / span), orders: a.orders,
      used: { card: used.card, rate: rateOf(used.v), nominal: used.v ? used.v.reward.value : 0, share: r2(used.spent / a.spend), known: !!used.v },
      currentPerYear: Math.round(current),
      best: best ? { card: best.card, rate: rateOf(best.v), nominal: best.v.reward.value, yearly: Math.round(best.v.yearly), rewardId: best.v.reward.id }
        : { card: null, rate: 0, nominal: 0, yearly: 0, rewardId: null },
      gainPerYear: Math.max(0, Math.round((best ? best.v.yearly : 0) - current)),
    };
  }).sort((x, y) => y.gainPerYear - x.gainPerYear || y.monthlySpend - x.monthlySpend);

  const missing = [];
  const seen = new Set();
  for (const r of list) {
    const key = `${normalizeBank(r.card.bank) || ''}|${lc(r.card.cardName)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (owned.some((c) => cardMatches(c, r.card))) continue;
    const popular = POPULAR_CARDS.find((p) => cardMatches(p, r.card));
    const card = { bank: normalizeBank(r.card.bank), name: popular ? popular.name : r.card.cardName || r.card.bank };
    let total = 0;
    let extra = 0;
    const gains = [];
    for (const p of apps.keys()) {
      const v = cardOn(card, p);
      if (!v || !(v.yearly > 0)) continue;
      total += v.yearly;
      const more = v.yearly - (bestOwned.get(p) || 0);
      if (more >= 0.5) { extra += more; gains.push([p, more]); }
    }
    if (extra >= 1) missing.push({ card, yearly: Math.round(extra), total: Math.round(total), apps: gains.sort((x, y) => y[1] - x[1]).map(([p]) => p) });
  }
  missing.sort((x, y) => y.yearly - x.yearly || y.total - x.total);
  const span1 = Math.round(span * 10) / 10;
  return {
    perApp, missing, months: span1, since,
    note: `Estimated from ${span1} month${span1 === 1 ? '' : 's'} of app spend in your transactions, with each card's cashback caps. `
      + 'Before annual and joining fees; card terms change, so check the issuer\'s page before applying.',
  };
}

// ------------------------------------------------------------------ memberships
const VERIFIED = '2026-11-29';
const AMAZON_PLANS_URL = 'https://www.aboutamazon.in/news/retail/new-amazon-prime-membership-plans-in-india';
/**
 * Food & shopping memberships, checked on `verifiedAt` against `sourceUrl` (official; `sources` adds where a price
 * came from when the app is the only official place that shows it — see `priceNote`). Users can override prices.
 * `delivery` models free delivery only, conservatively: per app, orders at or above `minOrder` save the delivery fee
 * a non-member typically pays at that order size (FEE_MODELS via estimatedFees), at most `freeOrders` per plan term
 * when the plan limits them. `cardUplift`: extra cashback a co-branded card pays members. `notCounted` / `caveat` go into
 * the note. `feeText`: regex source that recognises the membership fee in transactions (amount within 15% of the price).
 */
export const MEMBERSHIP_PLANS = [
  {
    id: 'swiggy_one', membership: 'swiggy_one', name: 'Swiggy One', price: 299, months: 3,
    priceNote: 'List price for 3 months; Swiggy shows prices only in the app and often offers less (e.g. ₹150).',
    platforms: ['swiggy', 'instamart', 'dineout'],
    delivery: [{ platforms: ['swiggy'], category: 'food', minOrder: 149 }, { platforms: ['instamart'], category: 'groceries', minOrder: 199 }],
    benefits: ['Unlimited free food delivery within 10 km on orders above ₹149', 'Free Instamart delivery above a minimum order (₹99–₹199, varies)',
      'Up to 30% extra off at partner restaurants', 'Member discounts on Dineout'],
    notCounted: 'restaurant and Dineout discounts', caveat: 'Free food delivery is only within 10 km.', feeText: 'swiggy\\s*one(?!\\s*lite)',
    sourceUrl: 'https://blog.swiggy.com/news/__swiggyone/',
    sources: ['https://subspace.money/blog/subspace-blogs-discounts-swiggy-one-3-months-plan-coupon-codes-in-may-2026-or-50-off'],
    verifiedAt: VERIFIED,
  },
  {
    id: 'swiggy_one_lite', membership: 'swiggy_one', name: 'Swiggy One Lite', price: 99, months: 3,
    priceNote: 'Launch price (Oct 2023); may not be offered to every account.',
    platforms: ['swiggy', 'instamart'],
    delivery: [{ platforms: ['swiggy'], category: 'food', minOrder: 149, freeOrders: 10 }, { platforms: ['instamart'], category: 'groceries', minOrder: 199, freeOrders: 10 }],
    benefits: ['10 free food deliveries on orders above ₹149', '10 free Instamart deliveries on orders above ₹199', 'Up to 30% extra off at 20,000+ restaurants'],
    notCounted: 'restaurant discounts', caveat: '10 free deliveries each for food and Instamart per 3 months.', feeText: 'one\\s*lite',
    sourceUrl: 'https://blog.swiggy.com/news/swiggy-launches-swiggy-one-lite-membership-for-consumers-free-delivery-extra-benefits-in-food-grocery-and-more-at-rs-99/',
    verifiedAt: VERIFIED,
  },
  {
    id: 'zomato_gold', membership: 'zomato_gold', name: 'Zomato Gold', price: 299, months: 3,
    priceNote: '₹99–₹299 for 3 months depending on the city (₹999 a year); shown only in the app.',
    platforms: ['zomato'],
    delivery: [{ platforms: ['zomato'], category: 'food', minOrder: 99 }],
    benefits: ['Free delivery from restaurants within 7 km on orders above ₹99, no limit on deliveries', 'Up to 30% extra off at 20,000+ partner restaurants'],
    notCounted: 'restaurant discounts', caveat: 'Free delivery is only from restaurants within 7 km.', feeText: 'zomato\\s*gold',
    sourceUrl: 'https://www.zomato.com/gold',
    sources: ['https://www.grabon.in/indulge/food/zomato-gold-membership-plan/'],
    verifiedAt: VERIFIED,
  },
  {
    id: 'amazon_prime', membership: 'amazon_prime', name: 'Amazon Prime', price: 1499, months: 12,
    platforms: ['amazon', 'amazon_now'],
    delivery: [{ platforms: ['amazon', 'amazon_now'], category: 'shopping', minOrder: 0 }],
    cardUplift: { card: { bank: 'ICICI Bank', cardName: 'Amazon Pay' }, platforms: ['amazon', 'amazon_now'], extraPercent: 2 },
    benefits: ['Free delivery with no minimum order, same-day and 1-day on eligible items', 'Prime Video, Amazon Music, Prime Reading',
      'Early access to Prime Day and festival deals', 'Amazon Pay ICICI card: 5% back instead of 3%'],
    notCounted: 'Prime Video, Music and faster delivery', feeText: 'amazon\\s*prime|prime\\s*membership',
    sourceUrl: AMAZON_PLANS_URL, verifiedAt: VERIFIED,
  },
  {
    id: 'amazon_prime_lite', membership: 'amazon_prime', name: 'Amazon Prime Lite', price: 799, months: 12,
    platforms: ['amazon', 'amazon_now'],
    delivery: [{ platforms: ['amazon', 'amazon_now'], category: 'shopping', minOrder: 0 }],
    benefits: ['Free standard delivery on eligible items', 'Prime Video on 1 device (HD, with ads)', 'Early access to Prime Day deals'],
    notCounted: 'Prime Video', feeText: 'prime\\s*lite|amazon\\s*prime',
    sourceUrl: 'https://www.aboutamazon.in/amazon-prime-lite-subscription', verifiedAt: VERIFIED,
  },
  {
    id: 'amazon_prime_shopping', membership: 'amazon_prime', name: 'Prime Shopping Edition', price: 399, months: 12,
    platforms: ['amazon', 'amazon_now'],
    delivery: [{ platforms: ['amazon', 'amazon_now'], category: 'shopping', minOrder: 0 }],
    benefits: ['Prime delivery and shopping benefits only (no Prime Video or Music)'],
    notCounted: 'early deal access', feeText: 'prime\\s*shopping|amazon\\s*prime',
    sourceUrl: AMAZON_PLANS_URL, verifiedAt: VERIFIED,
  },
];

const PLAN_APPS = (plan) => plan.platforms.map((p) => platformById(p).short || platformById(p).name);
const joinOr = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs[0] || '');

/**
 * Is each membership worth it on the user's real orders (last `months` months)? Estimates only: free delivery on
 * qualifying orders (see MEMBERSHIP_PLANS) + co-branded card uplift; partner discounts and streaming aren't counted.
 * eligibleOrders = orders on which it would save a delivery fee (after a limited plan's free-delivery quota).
 * verdict: 'worth' (saves ≥ 1.2× its monthly price), 'close' (≥ 0.8×), 'not-worth', or 'no-data' (no orders on its apps).
 * @param {{ transactions?: object[], today?: string, months?: number, owned?: Object<string, boolean>,
 *   prices?: Object<string, number>, cards?: object[], accounts?: object[], plans?: object[] }} args
 *   owned/prices keyed by plan id (or membership id for owned); cards/accounts enable the card uplift
 * @returns {{ id, membership, name, price, months, perMonth, orders, avgOrder, eligibleOrders, estSavingsPerMonth,
 *   cardUpliftPerMonth, verdict: 'worth'|'not-worth'|'close'|'no-data', note, owned, priceNote, sourceUrl, verifiedAt }[]}
 */
export function membershipValue({ transactions = [], today = defaultToday(), months = 3, owned = {}, prices = {}, cards, accounts = [], plans = MEMBERSHIP_PLANS } = {}) {
  const since = addDays(addMonths(today, -months), 1);
  const txs = (transactions || []).filter((t) => t && dateOf(t) >= since && dateOf(t) <= today);
  const span = monthsCovered(txs, today, months);
  const myCards = withAccounts(cards, accounts).filter((c) => c.owned !== false && c.accountId != null);
  // A membership fee paid within the plan's term (merchant matches feeText, amount within 15% of the price).
  const paidFor = (plan, price) => {
    if (!plan.feeText) return false;
    const re = new RegExp(plan.feeText, 'i');
    const from = addDays(addMonths(today, -plan.months), 1);
    return (transactions || []).some((t) => isSpend(t) && dateOf(t) >= from && dateOf(t) <= today
      && re.test(String(t.merchant || '')) && Math.abs(amountOf(t) - price) <= price * 0.15);
  };
  const per = (x) => `₹${Math.round(x).toLocaleString('en-IN')} a month`;
  return (plans || []).map((plan) => {
    const price = num(prices && prices[plan.id]) > 0 ? num(prices[plan.id]) : plan.price;
    const perMonth = r2(price / plan.months);
    const orders = txs.filter((t) => isSpend(t) && plan.platforms.includes(orderPlatform(t)));
    const spend = orders.reduce((s, t) => s + amountOf(t), 0);
    // Free delivery: the fee a non-member pays on each qualifying order; limited plans keep their best `freeOrders` a term.
    let fees = 0;
    let eligibleOrders = 0;
    for (const rule of plan.delivery || []) {
      const saved = orders.filter((t) => rule.platforms.includes(orderPlatform(t)) && amountOf(t) >= (rule.minOrder || 0))
        .map((t) => num(rule.fee) ?? estimatedFees(rule.category, amountOf(t)).delivery).filter((f) => f > 0).sort((a, b) => b - a)
        .slice(0, rule.freeOrders ? Math.round((rule.freeOrders * span) / plan.months) : Infinity);
      fees += saved.reduce((s, f) => s + f, 0);
      eligibleOrders += saved.length;
    }
    // Co-branded card uplift (e.g. Amazon Pay ICICI: 5% for Prime members instead of 3%).
    let uplift = 0;
    const up = plan.cardUplift;
    if (up) {
      const accountIds = new Set(myCards.filter((c) => cardMatches(c, up.card)).map((c) => c.accountId));
      for (const t of orders) if (accountIds.has(t.account_id) && up.platforms.includes(orderPlatform(t))) uplift += (amountOf(t) * up.extraPercent) / 100;
    }
    const estSavingsPerMonth = r2((fees + uplift) / span);
    const ratio = perMonth > 0 ? estSavingsPerMonth / perMonth : estSavingsPerMonth > 0 ? Infinity : 0;
    const verdict = !orders.length ? 'no-data' : ratio >= 1.2 ? 'worth' : ratio >= 0.8 ? 'close' : 'not-worth';
    const parts = [eligibleOrders ? `delivery fees on ${eligibleOrders} of ${orders.length} orders` : '', uplift > 0 ? `${per(uplift / span)} extra card cashback` : ''].filter(Boolean);
    const est = `Estimate: ${uplift > 0 ? 'delivery fees + card cashback' : 'delivery fees only'}${plan.notCounted ? `; not counted: ${plan.notCounted}` : ''}.${plan.caveat ? ` ${plan.caveat}` : ''}`;
    const note = verdict === 'no-data' ? `No ${joinOr(PLAN_APPS(plan))} orders in your last ${months} months of transactions.`
      : !(estSavingsPerMonth > 0) ? `No delivery fees to save on your ${orders.length} order${orders.length === 1 ? '' : 's'}, vs ${per(perMonth)} for the plan. ${est}`
        : `${verdict === 'worth' ? 'Saves about' : 'About'} ${per(estSavingsPerMonth)} (${parts.join(' + ')}) vs ${per(perMonth)} for the plan`
          + `${verdict === 'close' ? ' — roughly breaks even' : ''}. ${est}`;
    return {
      id: plan.id, membership: plan.membership, name: plan.name, price, months: plan.months, perMonth,
      orders: orders.length, avgOrder: orders.length ? Math.round(spend / orders.length) : 0, eligibleOrders,
      estSavingsPerMonth, cardUpliftPerMonth: r2(uplift / span), verdict, note,
      owned: !!(owned && (owned[plan.id] || owned[plan.membership])) || paidFor(plan, price),
      priceNote: plan.priceNote || null, sourceUrl: plan.sourceUrl || null, verifiedAt: plan.verifiedAt || null,
    };
  });
}

// ------------------------------------------------------------------ "Deals saved you ₹X"
// Swiggy Instamart, Dineout and Scenes payments show up as Swiggy (and so on).
const FAMILY = { instamart: 'swiggy', dineout: 'swiggy', scenes: 'swiggy', district_dining: 'district', amazon_now: 'amazon', flipkart_minutes: 'flipkart' };
const familyOf = (p) => (p ? FAMILY[p] || p : null);
const EARLY_MS = 15 * 60e3; // SMS times are to the minute and phone clocks drift

function txTime(t) {
  const d = dateOf(t);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return null;
  const hm = /^(\d{1,2}):(\d{2})/.exec(String(t.time || ''));
  if (hm) { const at = Date.parse(`${d}T${pad(hm[1])}:${hm[2]}:00+05:30`); return { start: at, end: at, at }; }
  const start = Date.parse(`${d}T00:00:00+05:30`);
  return { start, end: start + 24 * HOUR - 1, at: start + 12 * HOUR };
}

/**
 * Match deals the user opened ("Open in app" picks) to their payment: an expense on the same app family
 * (Instamart / Dineout / Scenes → Swiggy) from 15 min before to `windowHours` after `pick.at`, for an amount within
 * ±15% or ±₹40 of pick.payNow (whichever is wider). Each transaction matches one pick; closest amount + time wins.
 * Transaction times are IST. Unmatched picks older than `expireDays` become 'expired' (and can still match later).
 * @param {object[]} picks [{ id, at, platform, payNow, final, bill, nextBest, status, … }]
 * @param {object[]} transactions Artha transactions ({ id, date, time, amount, type, merchant, raw, account_id })
 * @param {{ windowHours?: number, now?: number|string, expireDays?: number }} [opts]
 * @returns {object[]} same order: matched → { ...pick, status: 'matched', txId, paid, matchedAt (payment time, ISO),
 *   accountId }; others → status 'pending' | 'expired'
 */
export function matchPicks(picks, transactions, { windowHours = 3, now, expireDays = 3 } = {}) {
  const list = Array.isArray(picks) ? picks : [];
  const nowMs = now == null ? Date.now() : typeof now === 'number' ? now : Date.parse(now);
  const taken = new Set(list.filter((p) => p && p.status === 'matched' && p.txId != null).map((p) => String(p.txId)));
  const debits = [];
  for (const t of transactions || []) {
    if (!isSpend(t) || t.id == null || taken.has(String(t.id))) continue;
    const time = txTime(t);
    if (time) debits.push({ t, family: familyOf(platformOfTransaction(t)), ...time });
  }
  const atOf = (p) => Date.parse(p.at);
  const order = list.map((p, i) => i).filter((i) => list[i] && list[i].status !== 'matched')
    .sort((a, b) => (atOf(list[a]) || 0) - (atOf(list[b]) || 0));
  const out = list.slice();
  const win = windowHours * HOUR;
  for (const i of order) {
    const p = list[i];
    const at = atOf(p);
    const target = num(p.payNow) ?? num(p.final);
    const family = familyOf(p.platform);
    let best = null;
    if (Number.isFinite(at) && target > 0 && family) {
      const tolerance = Math.max(40, target * 0.15);
      for (const d of debits) {
        if (d.used || d.family !== family || d.end < at - EARLY_MS || d.start > at + win) continue;
        const diff = Math.abs(amountOf(d.t) - target);
        if (diff > tolerance) continue;
        const score = diff / tolerance + Math.abs(d.at - at) / win;
        if (!best || score < best.score) best = { d, score };
      }
    }
    if (best) {
      best.d.used = true;
      out[i] = { ...p, status: 'matched', txId: best.d.t.id, paid: r2(amountOf(best.d.t)), matchedAt: new Date(best.d.at).toISOString(), accountId: best.d.t.account_id ?? null };
    } else {
      const expired = Number.isFinite(at) && Number.isFinite(nowMs) && nowMs - at > expireDays * 24 * HOUR;
      out[i] = { ...p, status: expired ? 'expired' : 'pending' };
    }
  }
  return out;
}

const istDate = (iso) => { const ms = Date.parse(iso); return Number.isFinite(ms) ? new Date(ms + IST_MS).toISOString().slice(0, 10) : ''; };

/**
 * Savings from deals between `from` and `to` (IST dates of pick.at, inclusive; open-ended when omitted).
 * Counts matched picks only. Per order: cost = paid − expected cashback (payNow − final); saved = bill − cost
 * (offers and cashback vs. the undiscounted bill); vsNextBest = nextBest.final − cost; overpaid = paid − payNow when
 * the payment was more than ₹1 above what the Deals page showed (coupon not applied, fees changed…).
 * @param {object[]} picks matchPicks() output
 * @param {{ from?: string, to?: string }} [range]
 * @returns {{ saved: number, vsNextBest: number, overpaid: number, orders: number, matched: number,
 *   list: { id, at, platform, title, store, bill, payNow, final, paid, saved, vsNextBest, overpaid }[] }}
 *   orders = deals opened in the range, matched = how many a payment confirmed; list newest first
 */
export function savingsSummary(picks, { from, to } = {}) {
  const inRange = (picks || []).filter((p) => p && p.at && (!from || istDate(p.at) >= from) && (!to || istDate(p.at) <= to));
  const list = inRange.filter((p) => p.status === 'matched' && num(p.paid) != null).map((p) => {
    const paid = num(p.paid);
    const payNow = num(p.payNow) ?? paid;
    const final = num(p.final) ?? payNow;
    const bill = num(p.bill) ?? payNow;
    const cost = paid - Math.max(0, payNow - final);
    const next = p.nextBest ? num(p.nextBest.final) : null;
    return {
      id: p.id, at: p.at, platform: p.platform, title: p.title || '', store: p.store || '', bill, payNow, final, paid,
      saved: r2(Math.max(0, bill - cost)), vsNextBest: next == null ? 0 : r2(Math.max(0, next - cost)), overpaid: paid - payNow > 1 ? r2(paid - payNow) : 0,
    };
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const total = (k) => r2(list.reduce((s, x) => s + x[k], 0));
  return { saved: total('saved'), vsNextBest: total('vsNextBest'), overpaid: total('overpaid'), orders: inRange.length, matched: list.length, list };
}

// ------------------------------------------------------------------ price memory
const UNITS = { kg: 'kg', kgs: 'kg', g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', l: 'l', ltr: 'l', litre: 'l', litres: 'l', liter: 'l', liters: 'l', ml: 'ml', pc: 'pc', pcs: 'pc', piece: 'pc', pieces: 'pc' };

/**
 * Stable key for "the same item" across searches: category + lower-case title without punctuation, '&' → 'and',
 * units spaced and unified ("1L" → "1 l", "500gm" → "500 g"). itemKey('food', 'Mushroom Biryani!') → 'food:mushroom biryani'.
 * @param {string} category
 * @param {string} title
 * @returns {string}
 */
export function itemKey(category, title) {
  const t = lc(title).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/(\d)\.(\d)/g, '$1§$2')
    .replace(/(\d+(?:§\d+)?)\s*(kgs?|gms?|grams?|g|ltr|litres?|liters?|l|ml|pcs?|pieces?)(?![a-z])/g, (m, n, u) => ` ${n} ${UNITS[u] || u} `)
    .replace(/[^a-z0-9§]+/g, ' ').replace(/§/g, '.').replace(/\s+/g, ' ').trim();
  return `${lc(category).trim() || 'other'}:${t}`;
}

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Price memory for one item from observations (deal_prices rows: { item_key, platform, store, price, final, seen_on })
 * in the last `days` days up to `today`. usual = median final price (price when final is missing).
 * deltaFn(final) → final − usual (negative = cheaper; null without data); labelFn(final) → "₹40 below your usual" /
 * "₹15 above your usual" / "Your usual price" ('' with fewer than 2 observations).
 * @param {object[]} observations
 * @param {string} key itemKey()
 * @param {{ today?: string, days?: number }} [opts]
 * @returns {{ key, usual: number|null, count: number, min: number|null, max: number|null, last: number|null,
 *   lastSeen: string|null, firstSeen: string|null, deltaFn: (final: number) => number|null, labelFn: (final: number) => string }}
 */
export function priceStats(observations, key, { today = defaultToday(), days = 90 } = {}) {
  const since = addDays(today, -days);
  const rows = (observations || [])
    .map((o) => (o ? { o, day: String(o.seen_on || '').slice(0, 10), value: num(o.final) ?? num(o.price) } : null))
    .filter((r) => r && r.o.item_key === key && r.day > since && r.day <= today && r.value > 0)
    .sort((a, b) => (a.day === b.day ? String(a.o.created_at || '').localeCompare(String(b.o.created_at || '')) : a.day < b.day ? -1 : 1));
  const values = rows.map((r) => r.value);
  const usual = values.length ? r2(median(values)) : null;
  const deltaFn = (final) => (usual == null || num(final) == null ? null : r2(num(final) - usual));
  const labelFn = (final) => {
    const d = deltaFn(final);
    if (d == null || values.length < 2) return '';
    if (Math.abs(d) < Math.max(1, usual * 0.01)) return 'Your usual price';
    return `₹${Math.round(Math.abs(d)).toLocaleString('en-IN')} ${d < 0 ? 'below' : 'above'} your usual`;
  };
  return {
    key, usual, count: values.length,
    min: values.length ? Math.min(...values) : null, max: values.length ? Math.max(...values) : null,
    last: values.length ? values[values.length - 1] : null, lastSeen: rows.length ? rows[rows.length - 1].day : null, firstSeen: rows.length ? rows[0].day : null,
    deltaFn, labelFn,
  };
}
