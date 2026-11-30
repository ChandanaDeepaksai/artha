// Auto-categorisation engine + account matching + SMS → transaction builder.
// Pure module shared by the browser app and the serverless ingest API.
import { hashString, round2 } from '../lib/util.js';

const ESC = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(ESC, '\\$&');
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Boilerplate that must never trigger a rule when we fall back to matching the raw text.
const TEXT_NOISE = /(airtel payments bank|paytm payments bank|jio payments bank|fino payments bank|india post payments bank|not you\?.*$|call \d[\d ]+|sms block.*$)/gi;

export function splitPattern(pattern) {
  return String(pattern || '')
    .split(/[|,\n]/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function compileAlt(alt) {
  if (alt.length > 2 && alt.startsWith('/') && alt.lastIndexOf('/') > 0) {
    const last = alt.lastIndexOf('/');
    try {
      return { re: new RegExp(alt.slice(1, last), alt.slice(last + 1) || 'i'), len: last - 1, alt };
    } catch {
      return null;
    }
  }
  if (alt.length <= 4) {
    return { re: new RegExp(`(?:^|[^a-z0-9])${esc(alt)}(?:[^a-z0-9]|$)`), len: alt.length, alt };
  }
  return { re: new RegExp(esc(alt)), len: alt.length, alt };
}

const compiledCache = new WeakMap();

export function compileRules(rules) {
  if (compiledCache.has(rules)) return compiledCache.get(rules);
  const out = (rules || []).map((r) => ({
    rule: r,
    alts: splitPattern(r.pattern).map(compileAlt).filter(Boolean),
    priority: Number(r.priority) || 0,
  }));
  compiledCache.set(rules, out);
  return out;
}

function allowed(catType, direction, tier) {
  if (direction === 'credit') {
    return tier === 'primary' ? true : catType === 'income' || catType === 'transfer';
  }
  return catType === 'expense' || catType === 'transfer';
}

function bestMatch(haystack, compiled, catMap, direction, tier) {
  let best = null;
  if (!haystack) return null;
  for (const c of compiled) {
    const cat = catMap.get(c.rule.category_id);
    if (!cat || cat.archived || !allowed(cat.type, direction, tier)) continue;
    for (const a of c.alts) {
      if (a.re.test(haystack)) {
        const score = c.priority * 1000 + a.len;
        if (!best || score > best.score) best = { score, rule: c.rule, category: cat, keyword: a.alt };
      }
    }
  }
  return best;
}

/**
 * Pick the best category for a transaction.
 * input: { merchant, merchantRaw, vpa, note, text, direction: 'debit'|'credit' }
 * Returns { category, rule, keyword, tier } or null.
 */
export function categorize(input, rules, categories) {
  const compiled = compileRules(rules);
  const catMap = new Map((categories || []).map((c) => [c.id, c]));
  const direction = input.direction === 'credit' ? 'credit' : 'debit';
  const primary = norm([input.merchant, input.merchantRaw, input.vpa, input.note].filter(Boolean).join(' '));
  const p = bestMatch(primary, compiled, catMap, direction, 'primary');
  if (p) return { ...p, tier: 'primary' };
  const text = norm(String(input.text || '').replace(TEXT_NOISE, ' '));
  const s = bestMatch(text, compiled, catMap, direction, 'secondary');
  return s ? { ...s, tier: 'secondary' } : null;
}

/** Does a rule pattern match a piece of text? (used by the rule tester UI) */
export function testPattern(pattern, text) {
  const t = norm(text);
  return splitPattern(pattern).map(compileAlt).filter(Boolean).find((a) => a.re.test(t))?.alt || null;
}

/** Keyword to remember when the user re-categorises a merchant. */
export function suggestKeyword(merchant) {
  const m = norm(merchant);
  if (!m) return '';
  if (m.includes('@')) return m.split(/\s+/)[0];
  return m.replace(/[^a-z0-9&.' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Find the user's account referenced by a parsed SMS (by masked digits, then bank). */
export function matchAccount(parsed, accounts) {
  const active = (accounts || []).filter((a) => !a.archived);
  const l4 = parsed && parsed.accountLast4 ? String(parsed.accountLast4) : '';
  if (l4) {
    const cands = active.filter((a) => a.last4 && (String(a.last4).endsWith(l4) || l4.endsWith(String(a.last4))));
    if (cands.length === 1) return cands[0];
    if (cands.length > 1) {
      const pref = cands.filter((a) => (parsed.isCard ? a.type === 'credit_card' : a.type !== 'credit_card'));
      return pref[0] || cands[0];
    }
  }
  if (parsed && parsed.bank) {
    const want = parsed.isCreditCard ? ['credit_card'] : parsed.method === 'wallet' ? ['wallet'] : ['bank'];
    const first = norm(parsed.bank).split(' ')[0];
    const byBank = active.filter((a) => want.includes(a.type) && first && norm(`${a.institution} ${a.name}`).includes(first));
    if (byBank.length === 1) return byBank[0];
  }
  return null;
}

function findTransferCounterpart(category, parsed, accounts, account) {
  const active = (accounts || []).filter((a) => !a.archived && a.id !== (account && account.id));
  if (category.key === 'atm') return active.find((a) => a.type === 'cash') || null;
  if (category.key === 'invest' && parsed.direction !== 'credit') {
    const name = norm(parsed.merchant);
    if (!name) return null;
    return active.find((a) => a.type === 'investment' && (norm(a.name).includes(name) || (a.institution && (norm(a.institution).includes(name) || name.includes(norm(a.institution)))))) || null;
  }
  // Credit-card bill payments: leave the card side to the card's own SMS to avoid double counting.
  return null;
}

/**
 * Turn a parsed SMS (see sms-parser.js) into a transaction row (without id/user_id).
 * ctx: { rules, categories, accounts, defaultUpiApp, raw, source }
 */
export function buildTransaction(parsed, ctx = {}) {
  const { rules = [], categories = [], accounts = [], defaultUpiApp = null, raw = '', source = 'sms' } = ctx;
  const byKey = (k) => categories.find((c) => c.key === k && !c.archived) || null;
  const account = matchAccount(parsed, accounts);

  let category = null;
  if (parsed.isAtmWithdrawal) category = byKey('atm');
  else if (parsed.isCardBillPayment) category = byKey('cc_bill');
  let matchedBy = category ? 'system' : null;
  if (!category) {
    const m = categorize({
      merchant: parsed.merchant, merchantRaw: parsed.merchantRaw, vpa: parsed.vpa,
      text: raw, direction: parsed.direction,
    }, rules, categories);
    if (m) { category = m.category; matchedBy = m.keyword; }
  }

  let type = parsed.direction === 'credit' ? 'income' : 'expense';
  let accountId = account ? account.id : null;
  let toAccountId = null;
  if (category && category.type === 'transfer') {
    type = 'transfer';
    const other = findTransferCounterpart(category, parsed, accounts, account);
    if (parsed.direction === 'credit') {
      toAccountId = accountId;
      accountId = other ? other.id : null;
    } else {
      toAccountId = other ? other.id : null;
    }
  }

  let method = parsed.isAtmWithdrawal ? 'atm' : (parsed.method || 'other');
  // A 12-digit reference on a "sent/paid to" debit is a UPI RRN (e.g. HDFC's newer UPI format).
  if (method === 'other' && /^\d{12}$/.test(String(parsed.ref || '')) && !parsed.isCard) method = 'upi';
  const cleanRaw = String(raw || '').replace(/\s+/g, ' ').trim();
  return {
    date: parsed.date,
    time: parsed.time || null,
    amount: round2(parsed.amount),
    type,
    category_id: category ? category.id : null,
    account_id: accountId,
    to_account_id: toAccountId,
    merchant: parsed.merchant || (category && category.type === 'transfer' ? category.name : null) || parsed.vpa || 'Unknown',
    note: parsed.currency && parsed.currency !== 'INR' ? `Foreign currency (${parsed.currency})` : '',
    method,
    app: parsed.app || (method === 'upi' ? defaultUpiApp || null : null),
    source,
    ref: parsed.ref ? String(parsed.ref) : (cleanRaw ? `h${hashString(cleanRaw.toLowerCase())}` : null),
    raw: cleanRaw || null,
    affects_balance: true,
    tags: [],
    _matchedBy: matchedBy,
    _account: account || null,
  };
}

/** Strip helper-only fields before persisting. */
export function stripPrivate(tx) {
  const out = {};
  for (const [k, v] of Object.entries(tx)) if (!k.startsWith('_')) out[k] = v;
  return out;
}

/**
 * Re-run rules over existing transactions. Returns [{ id, category_id, type }] changes.
 * opts: { onlyUncategorized = true, merchant } — merchant limits to one merchant (case-insensitive).
 */
export function recategorize(transactions, rules, categories, opts = {}) {
  const { onlyUncategorized = true, merchant = null } = opts;
  const catMap = new Map(categories.map((c) => [c.id, c]));
  const m = merchant ? norm(merchant) : null;
  const changes = [];
  for (const t of transactions) {
    if (t.type === 'transfer') continue;
    if (onlyUncategorized && t.category_id) continue;
    if (m && norm(t.merchant) !== m) continue;
    const res = categorize({ merchant: t.merchant, note: t.note, text: t.raw, direction: t.type === 'income' ? 'credit' : 'debit' }, rules, categories);
    if (!res || res.category.id === t.category_id) continue;
    const cat = catMap.get(res.category.id);
    changes.push({ id: t.id, category_id: cat.id, type: cat.type === 'transfer' ? 'transfer' : t.type });
  }
  return changes;
}

const GENERIC_TOKENS = new Set(['upi', 'paytm', 'gpay', 'phonepe', 'bharatpe', 'razorpay', 'billdesk', 'india', 'indian', 'pvt', 'ltd', 'private', 'limited', 'services', 'online', 'digital', 'payments', 'payment', 'bank', 'store', 'shop', 'traders', 'enterprises', 'unknown', 'merchant', 'transfer', 'debit', 'credit']);

function significantTokens(str) {
  return norm(str).replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !GENERIC_TOKENS.has(w) && !/^\d+$/.test(w));
}

const BUSINESS_HINTS = [
  { key: 'groceries', re: /\b(mart|super\s*market|supermart|provision|provisions|kirana|dairy|milk|fruit|fruits|veg|vegetable|sabzi|fresh|meat|chicken|fish|mutton|egg|eggs|general\s*store|bazaar|bazar|organic|agro|farms?)\b/i, reason: 'Looks like a grocery or provision store' },
  { key: 'eating_out', re: /\b(hotel|restro|restaurant|kitchen|foods?|tiffins?|darshini|sagar|bhavan|udupi|meals|canteen|mess|chai|tea|coffee|cafe|juice|juices|chaat|rolls?|momos?|shawarma|ice\s*cream|sweets?|mithai|bakery|bakes|cake|bar|pub|brew|grill|tandoor|diner|biryani|dosa|idli)\b/i, reason: 'Looks like a restaurant, cafe or eatery' },
  { key: 'health', re: /\b(medicals?|medicos|pharma|pharmacy|chemist|clinic|clinics|hospital|hospitals|lab|labs|diag|diagnostic|diagnostics|dental|optical|opticals|ortho|physio|health|wellness|ayurved|gym|fitness|yoga)\b/i, reason: 'Looks like a pharmacy, clinic or fitness merchant' },
  { key: 'transport', re: /\b(fuel|fuels|petrol|diesel|filling|auto|motors?|garage|tyre|tyres|parking|cab|cabs|taxi|transport|travels|toll|fastag|metro)\b/i, reason: 'Looks like fuel, vehicle or transport' },
  { key: 'personal', re: /\b(salon|saloon|spa|hair|beauty|barber|grooming|laundry|dry\s*clean|tailor|parlour|parlor)\b/i, reason: 'Looks like salon, grooming or laundry' },
  { key: 'shopping', re: /\b(garments?|textiles?|fashion|cloth|apparel|shoe|shoes|footwear|electronics?|mobile|mobiles|computer|laptop|watch|jewel|jewellers|furniture|hardware|plaza|emporium|boutique|gifts?|toys?|decors?|furnishing|retail)\b/i, reason: 'Looks like a retail store' },
  { key: 'education', re: /\b(school|college|class|classes|tuition|academy|institute|book|books|stationery|xerox|print|course|exam)\b/i, reason: 'Looks like education, books or printing' },
  { key: 'bills', re: /\b(fibernet|broadband|cable|telecom|power|electric|electricity|water\s*supply|piped\s*gas|gas\s*agency|municip|society|welfare\s*assoc|maintenance)\b/i, reason: 'Looks like a utility or local bill' },
  { key: 'entertainment', re: /\b(cinema|cinemas|talkies|multiplex|bowling|arcade|club|event|events|ticket|tickets|gaming)\b/i, reason: 'Looks like entertainment or tickets' },
];

const BIZ_SUFFIX_RE = /\b(pvt|ltd|llp|inc|corp|enterprises?|traders?|solutions?|technologies|tech|foods?|mart|store|shop|motors?|pharma|clinic|hospital|hotel|cafe|restaurant|travels|services|agency|agencies|india|retail|ventures|systems|studios?|labs?)\b/i;

/** Extract masked account last-4 digits from raw SMS text when account matching failed. */
export function extractLast4(tx) {
  const raw = String((tx && (tx.raw || tx.note)) || '');
  const m = /(?:a\/c|acct?|account|card)[^0-9]{0,12}(?:x+|\*+)?(\d{3,4})\b/i.exec(raw) || /(?:xx+|x\*|\*\*+)(\d{3,4})\b/i.exec(raw);
  return m ? m[1] : '';
}

/**
 * Smart offline suggestion for an uncategorised transaction (history similarity + India-first heuristics).
 * Returns { category, type, confidence: 'high'|'medium'|'low', reason, source: 'history'|'heuristic', splitHint? } or null.
 */
export function suggestTransaction(tx, categories = [], transactions = [], { userName = '' } = {}) {
  if (!tx) return null;
  const active = (categories || []).filter((c) => !c.archived);
  const byKey = (k) => active.find((c) => c.key === k) || null;
  const byId = new Map(active.map((c) => [c.id, c]));
  const amt = Number(tx.amount) || 0;
  const hay = `${tx.merchant || ''} ${tx.note || ''} ${tx.raw || ''}`.trim();
  const mText = `${tx.merchant || ''} ${tx.note || ''}`.trim();

  // 1. Check user's own categorised history for similar merchant tokens or VPA prefix
  const toks = significantTokens(tx.merchant);
  if (toks.length) {
    const counts = new Map();
    for (const past of transactions || []) {
      if (!past || past.id === tx.id || !past.category_id) continue;
      if (past.type !== tx.type && !(tx.type === 'expense' && past.type === 'transfer')) continue;
      const pm = norm(past.merchant);
      if (!pm) continue;
      const hit = toks.some((w) => pm.includes(w));
      if (!hit) continue;
      const cur = counts.get(past.category_id) || { n: 0, sample: past.merchant, type: past.type };
      cur.n += 1;
      counts.set(past.category_id, cur);
    }
    let best = null;
    for (const [cid, info] of counts.entries()) {
      const cat = byId.get(cid);
      if (cat && (!best || info.n > best.n)) best = { cat, ...info };
    }
    if (best) {
      return {
        category: best.cat,
        type: best.cat.type === 'transfer' ? 'transfer' : tx.type,
        confidence: 'high',
        reason: `Matches past “${best.sample}”`,
        source: 'history',
      };
    }
  }

  // 2. Self-transfer check (own name in merchant/note)
  const firstOwn = norm(userName).split(/\s+/)[0];
  if (firstOwn && firstOwn.length >= 3 && norm(mText).includes(firstOwn) && !BIZ_SUFFIX_RE.test(mText)) {
    const selfCat = byKey('self');
    if (selfCat) {
      return { category: selfCat, type: 'transfer', confidence: 'medium', reason: 'Matches your own name — transfer between your accounts?', source: 'heuristic' };
    }
  }

  // 3. Income heuristics
  if (tx.type === 'income') {
    const refundHit = amt > 0 && (transactions || []).find((p) => p && p.type === 'expense' && p.id !== tx.id && Math.abs((Number(p.amount) || 0) - amt) <= 2 && p.date && tx.date && p.date <= tx.date);
    if (refundHit && byKey('refund')) {
      return { category: byKey('refund'), type: 'income', confidence: 'high', reason: `Matches your ₹${Math.round(amt)} payment to ${refundHit.merchant} — refund or payback?`, source: 'heuristic' };
    }
    if (/\b(refund|return|reversal|cashback|cb|chargeback|rev)\b/i.test(hay) && byKey('refund')) {
      return { category: byKey('refund'), type: 'income', confidence: 'high', reason: 'Looks like a refund or cashback credit', source: 'heuristic' };
    }
    const day = Number(String(tx.date || '').slice(8, 10)) || 15;
    if (amt >= 25000 && (day >= 25 || day <= 5) && byKey('salary')) {
      return { category: byKey('salary'), type: 'income', confidence: 'medium', reason: 'Large month-end/start credit — salary?', source: 'heuristic' };
    }
    if (/\b(int|interest|div|dividend|ach\s*cr|neft.*int)\b/i.test(hay) && byKey('interest')) {
      return { category: byKey('interest'), type: 'income', confidence: 'high', reason: 'Looks like bank interest or a dividend', source: 'heuristic' };
    }
    if (byKey('other_income')) {
      return { category: byKey('other_income'), type: 'income', confidence: 'low', reason: 'Incoming credit — or switch to Transfer if from your own account', source: 'heuristic' };
    }
    return null;
  }

  // 4. Business-keyword hints for unknown local merchants
  for (const h of BUSINESS_HINTS) {
    if (h.re.test(mText) && byKey(h.key)) {
      return { category: byKey(h.key), type: 'expense', confidence: 'medium', reason: h.reason, source: 'heuristic' };
    }
  }

  // 5. Monthly round rent heuristic (day 1–7, ≥ ₹8,000, multiple of ₹500)
  const day = Number(String(tx.date || '').slice(8, 10)) || 15;
  if (amt >= 8000 && amt % 500 === 0 && day >= 1 && day <= 7 && !BIZ_SUFFIX_RE.test(mText) && byKey('rent')) {
    return { category: byKey('rent'), type: 'expense', confidence: 'medium', reason: 'Round payment near the 1st of the month — rent or society?', source: 'heuristic' };
  }

  // 6. Person-to-person UPI heuristic (10-digit phone VPA or personal name)
  const merch = String(tx.merchant || '').trim();
  const isPhoneVpa = /\b\d{10}@/.test(hay);
  const words = merch.split(/\s+/).filter(Boolean);
  const looksLikePerson = isPhoneVpa || (words.length >= 1 && words.length <= 3 && words.every((w) => /^[A-Za-z][A-Za-z.]{1,18}$/.test(w)) && !BIZ_SUFFIX_RE.test(merch) && merch.toLowerCase() !== 'unknown');
  if (looksLikePerson && (tx.method === 'upi' || isPhoneVpa || /@/.test(hay)) && byKey('people')) {
    return { category: byKey('people'), type: 'expense', confidence: 'medium', reason: 'Looks like a person-to-person UPI payment — Friends & Family, Transfer or Split?', source: 'heuristic', splitHint: amt >= 100 };
  }

  // 7. Late-night modest spend heuristic
  const hr = tx.time ? Number(String(tx.time).slice(0, 2)) : null;
  if (hr != null && (hr >= 21 || hr <= 3) && amt >= 80 && amt <= 1500 && byKey('eating_out')) {
    return { category: byKey('eating_out'), type: 'expense', confidence: 'low', reason: 'Late-night payment — food delivery or snack?', source: 'heuristic' };
  }

  // 8. Safe fallback
  const misc = byKey('misc');
  return misc ? { category: misc, type: 'expense', confidence: 'low', reason: 'Unfamiliar merchant — pick a category once so Artha learns it', source: 'heuristic' } : null;
}
