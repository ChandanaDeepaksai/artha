// Deals insights: platform attribution, card reward periods & cap usage, card advisor,
// membership worth-it verdicts, payment-verified savings, and price memory. Pure ES module.
import { CARDS } from './deal-catalog.js';
import { priceQuote } from './deals.js';

export const MEMBERSHIP_PLANS = [
  { id: 'swiggy_one', app: 'swiggy', name: 'Swiggy One', price: 299, months: 3, deliverySaving: 35, minOrder: 149, note: '₹299 / 3 mo' },
  { id: 'swiggy_one_lite', app: 'swiggy', name: 'Swiggy One Lite', price: 99, months: 3, deliverySaving: 25, minOrder: 149, note: '₹99 / 3 mo' },
  { id: 'zomato_gold', app: 'zomato', name: 'Zomato Gold', price: 299, months: 3, deliverySaving: 35, minOrder: 199, note: '₹299 / 3 mo' },
  { id: 'amazon_prime', app: 'amazon', name: 'Amazon Prime', price: 1499, months: 12, deliverySaving: 40, minOrder: 0, cardUpliftCard: 'amazon_icici', cardUpliftPct: 2, note: '₹1,499 / yr' },
  { id: 'amazon_prime_lite', app: 'amazon', name: 'Prime Lite', price: 799, months: 12, deliverySaving: 40, minOrder: 0, note: '₹799 / yr' },
  { id: 'amazon_prime_shopping', app: 'amazon', name: 'Prime Shopping Edition', price: 399, months: 12, deliverySaving: 40, minOrder: 0, note: '₹399 / yr' },
];

const PLATFORM_RULES = [
  [/\b(?:instamart|swiggy\s*instamart)\b/i, 'instamart'],
  [/\b(?:swiggy|bundl\s*technologies|dineout|scenes)\b/i, 'swiggy'],
  [/\b(?:zomato)\b/i, 'zomato'],
  [/\b(?:district)\b/i, 'district'],
  [/\b(?:blinkit|blink\s*commerce|grofers)\b/i, 'blinkit'],
  [/\b(?:zepto|kiranakart)\b/i, 'zepto'],
  [/\b(?:bigbasket|innovative\s*retail)\b/i, 'bigbasket'],
  [/\b(?:amazon\s*now|amazon\s*fresh)\b/i, 'amazon_now'],
  [/\b(?:amazon)\b/i, 'amazon'],
  [/\b(?:flipkart\s*minutes)\b/i, 'flipkart_minutes'],
  [/\b(?:flipkart)\b/i, 'flipkart'],
  [/\b(?:myntra)\b/i, 'myntra'],
  [/\b(?:ajio)\b/i, 'ajio'],
  [/\b(?:bookmyshow|bigtree\s*entertainment)\b/i, 'bookmyshow'],
  [/\b(?:ola|ani\s*technologies)\b/i, 'ola'],
  [/\b(?:uber)\b/i, 'uber'],
];

/**
 * Map a transaction's merchant/app string to a canonical platform id.
 * Strips co-brand card names (e.g. "Swiggy HDFC Bank") before matching.
 */
export function platformOfTransaction(tx) {
  if (!tx) return null;
  if (tx.app) return String(tx.app).toLowerCase();
  const raw = String(tx.merchant || tx.description || '')
    .replace(/\b(?:swiggy\s+hdfc|flipkart\s+axis|amazon\s+pay\s+icici|airtel\s+axis|tata\s+neu)\b/gi, '')
    .trim();
  for (const [re, id] of PLATFORM_RULES) {
    if (re.test(raw)) return id;
  }
  return null;
}

function pad2(n) { return String(n).padStart(2, '0'); }
function fmtDate(d) { return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`; }

/**
 * Compute the active reward period { start, end, label } for a card.
 * Supports cycle: 'calendar' | 'billing' (due_day - 20) | 'quarterly'.
 */
export function rewardPeriod(card = {}, todayStr = new Date().toISOString().slice(0, 10)) {
  const [y, m, d] = todayStr.split('-').map(Number);
  const cycle = card.cycle || 'calendar';
  if (cycle === 'calendar') {
    const start = new Date(Date.UTC(y, m - 1, 1));
    const end = new Date(Date.UTC(y, m, 0));
    return { start: fmtDate(start), end: fmtDate(end), label: `${fmtDate(start)} – ${fmtDate(end)}` };
  }
  if (cycle === 'quarterly') {
    const qStartMonth = Math.floor((m - 1) / 3) * 3;
    const start = new Date(Date.UTC(y, qStartMonth, 1));
    const end = new Date(Date.UTC(y, qStartMonth + 3, 0));
    return { start: fmtDate(start), end: fmtDate(end), label: `${fmtDate(start)} – ${fmtDate(end)}` };
  }
  // billing cycle: due_day - 20 (default cycle start day 3 if due_day=23)
  const dueDay = Number(card.due_day || 23);
  const startDay = Math.max(1, ((dueDay - 20 + 30) % 30) || 1);
  let startMonth = m - 1;
  let startYear = y;
  if (d < startDay) {
    startMonth -= 1;
    if (startMonth < 0) { startMonth = 11; startYear -= 1; }
  }
  const start = new Date(Date.UTC(startYear, startMonth, startDay));
  const end = new Date(Date.UTC(startYear, startMonth + 1, startDay - 1));
  return { start: fmtDate(start), end: fmtDate(end), label: `${fmtDate(start)} – ${fmtDate(end)}` };
}

/**
 * Estimate cashback/reward usage in the current period for each card from transactions.
 */
export function rewardUsage(transactions = [], cards = [], todayStr) {
  const usage = {};
  for (const card of cards) {
    const period = rewardPeriod(card, todayStr);
    const txns = transactions.filter((t) => {
      if (t.type !== 'expense') return false;
      if (t.account_id && card.account_id && t.account_id !== card.account_id) return false;
      if (!t.account_id && card.id && t.card_id !== card.id) return false;
      return t.date >= period.start && t.date <= period.end;
    });
    let used = 0;
    let spend = 0;
    for (const t of txns) {
      const amt = Math.abs(Number(t.amount || 0));
      spend += amt;
      const plat = platformOfTransaction(t);
      const q = priceQuote({ app: plat || 'other', subtotal: amt, price: amt, qty: 1, fees: 0 }, { cards: [card] });
      used += q.cashback || 0;
    }
    const maxCap = (card.rewards || []).reduce((m, r) => (r.cap != null ? Math.max(m, r.cap) : m), 0) || null;
    usage[card.id] = {
      used: Math.round(used),
      spend: Math.round(spend),
      cap: maxCap,
      remaining: maxCap != null ? Math.max(0, maxCap - Math.round(used)) : Infinity,
      period,
    };
  }
  return usage;
}

/**
 * Advise best owned card per app and missing cards sorted by extra ₹/year.
 */
export function cardAdvice(transactions = [], ownedCards = [], allCards = CARDS) {
  const byApp = {};
  for (const t of transactions) {
    if (t.type !== 'expense') continue;
    const app = platformOfTransaction(t);
    if (!app) continue;
    if (!byApp[app]) byApp[app] = { app, spend: 0, count: 0, usedCardCounts: {} };
    byApp[app].spend += Math.abs(Number(t.amount || 0));
    byApp[app].count += 1;
    const cid = t.account_id || t.card_id || 'other';
    byApp[app].usedCardCounts[cid] = (byApp[app].usedCardCounts[cid] || 0) + 1;
  }

  const ownedIds = new Set(ownedCards.map((c) => c.id));
  const perApp = Object.values(byApp).map((row) => {
    const monthlySpend = Math.round(row.spend / 6);
    let bestOwned = null;
    let bestOwnedRate = 0;
    for (const c of ownedCards) {
      const q = priceQuote({ app: row.app, subtotal: 1000, price: 1000, qty: 1, fees: 0 }, { cards: [c] });
      const earn = q.cashback + q.cardDiscount;
      if (earn > bestOwnedRate) {
        bestOwnedRate = earn;
        bestOwned = c;
      }
    }
    return {
      app: row.app,
      monthlySpend,
      count: row.count,
      bestOwned,
      bestOwnedMonthly: Math.round((monthlySpend * bestOwnedRate) / 1000),
    };
  }).sort((a, b) => b.monthlySpend - a.monthlySpend);

  const missingCards = allCards
    .filter((c) => !ownedIds.has(c.id))
    .map((c) => {
      let extraAnnual = 0;
      for (const row of perApp) {
        const q = priceQuote({ app: row.app, subtotal: 1000, price: 1000, qty: 1, fees: 0 }, { cards: [c] });
        const earn = (row.monthlySpend * 12 * (q.cashback + q.cardDiscount)) / 1000;
        const current = row.bestOwnedMonthly * 12;
        if (earn > current) extraAnnual += earn - current;
      }
      return { card: c, extraAnnual: Math.round(extraAnnual) };
    })
    .filter((x) => x.extraAnnual > 0)
    .sort((a, b) => b.extraAnnual - a.extraAnnual);

  return { perApp, missingCards };
}

/**
 * Evaluate whether each membership plan is worth its price based on recent transactions.
 */
export function membershipValue(transactions = [], customPrices = {}, ownedCards = []) {
  const ownedIds = new Set(ownedCards.map((c) => c.id));
  return MEMBERSHIP_PLANS.map((plan) => {
    const price = customPrices[plan.id] != null ? Number(customPrices[plan.id]) : plan.price;
    const qualifying = transactions.filter((t) => {
      if (t.type !== 'expense') return false;
      const p = platformOfTransaction(t);
      const matchApp = p === plan.app || (plan.app === 'swiggy' && p === 'instamart') || (plan.app === 'amazon' && p === 'amazon_now');
      return matchApp && Math.abs(Number(t.amount || 0)) >= plan.minOrder;
    });
    const orderCount = qualifying.length;
    const totalSpend = qualifying.reduce((s, t) => s + Math.abs(Number(t.amount || 0)), 0);
    let estimatedSaving = orderCount * plan.deliverySaving;
    if (plan.cardUpliftCard && ownedIds.has(plan.cardUpliftCard) && plan.cardUpliftPct) {
      estimatedSaving += Math.round((totalSpend * plan.cardUpliftPct) / 100);
    }
    const net = estimatedSaving - price;
    return {
      ...plan,
      price,
      orderCount,
      estimatedSaving,
      net,
      worthIt: net >= 0,
      verdict: net >= 0 ? `Worth it (+₹${net} est.)` : `Skip (−₹${Math.abs(net)} est.)`,
    };
  });
}

function sameFamily(a, b) {
  const norm = (x) => {
    if (!x) return '';
    const s = String(x).toLowerCase();
    if (s === 'instamart' || s === 'dineout' || s === 'scenes') return 'swiggy';
    if (s === 'district') return 'zomato';
    if (s === 'amazon_now') return 'amazon';
    if (s === 'flipkart_minutes') return 'flipkart';
    return s;
  };
  return norm(a) === norm(b);
}

/**
 * Match recorded deal picks against actual payment transactions.
 * Window: -15 min to +3 h; amount within ±15% or ±₹40 of payNow.
 */
export function matchPicks(picks = [], transactions = []) {
  return picks.map((pick) => {
    const pickTs = pick.ts || Date.parse(pick.date || '') || 0;
    const target = Number(pick.payNow || pick.effectivePrice || 0);
    const tol = Math.max(40, target * 0.15);
    const match = transactions.find((t) => {
      if (t.type !== 'expense') return false;
      const plat = platformOfTransaction(t);
      if (!sameFamily(plat, pick.app)) return false;
      const amt = Math.abs(Number(t.amount || 0));
      if (Math.abs(amt - target) > tol) return false;
      if (pickTs && t.ts) {
        const diffMin = (t.ts - pickTs) / 60000;
        if (diffMin < -15 || diffMin > 180) return false;
      }
      return true;
    });
    return {
      ...pick,
      matched: !!match,
      matchedTx: match || null,
      paidAmount: match ? Math.abs(Number(match.amount)) : null,
      overpaid: match ? Math.abs(Number(match.amount)) > target + 5 : false,
    };
  });
}

/**
 * Summarize payment-verified savings across matched picks.
 */
export function savingsSummary(matchedPicks = []) {
  const verified = matchedPicks.filter((p) => p.matched);
  const saved = verified.reduce((s, p) => s + Math.max(0, Number(p.saved || 0)), 0);
  const vsNextBest = verified.reduce((s, p) => s + Math.max(0, Number(p.vsNextBest || 0)), 0);
  const overpaidCount = verified.filter((p) => p.overpaid).length;
  return {
    count: verified.length,
    saved: Math.round(saved),
    vsNextBest: Math.round(vsNextBest),
    overpaidCount,
  };
}

export function itemKey(name = '') {
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, '-');
}

/**
 * Compute 90-day median final price and badge for an item's price history.
 */
export function priceStats(history = [], currentPrice = null) {
  const prices = history
    .map((h) => Number(h.price ?? h.effectivePrice ?? h.payNow))
    .filter((n) => Number.isFinite(n) && n > 0)
    .sort((a, b) => a - b);
  if (!prices.length) return { median: null, min: null, max: null, count: 0, badge: null };
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 ? prices[mid] : Math.round((prices[mid - 1] + prices[mid]) / 2);
  const min = prices[0];
  const max = prices[prices.length - 1];
  let badge = null;
  if (currentPrice != null && median > 0) {
    const diff = median - currentPrice;
    if (diff >= 10 && diff / median >= 0.04) {
      badge = `₹${Math.round(diff)} below your usual`;
    } else if (currentPrice - median >= 15 && (currentPrice - median) / median >= 0.08) {
      badge = `₹${Math.round(currentPrice - median)} above usual`;
    }
  }
  return { median, min, max, count: prices.length, badge };
}
