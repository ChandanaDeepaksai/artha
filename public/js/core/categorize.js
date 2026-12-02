// Auto-categorisation engine + account matching + SMS → transaction builder.
// Pure module shared by the browser app and the serverless ingest API.
import { hashString, round2 } from '../lib/util.js';

const ESC = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(ESC, '\\$&');
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();

// Boilerplate that must never trigger a rule when we fall back to matching the raw text.
const TEXT_NOISE = /(airtel payments bank|paytm payments bank|jio payments bank|fino payments bank|india post payments bank|not you\?.*$|call \d[\d ]+|sms block.*$)/gi;

// ---------------------------------------------------------------- payment apps (intermediaries)
// When the payee is a payment app or gateway, its name says nothing about what was paid for: an
// "Amazon Pay" UPI payment can be a credit card bill, an electricity bill, a wallet top-up or an
// Amazon order. Keyword rules on the app's name ("amazon" → groceries) must not decide those.
export const INTERMEDIARIES = [
  { name: 'Amazon Pay', re: /^amazon ?pay\b|^amazonpay\b/i, store: 'Amazon', wallet: /amazon ?pay/i, words: /amazon\s*pay|amazonpay|amzn\s*pay|\bamazon\b/gi },
  { name: 'Paytm', re: /^paytm\b/i, wallet: /paytm/i, words: /paytm|one97/gi },
  { name: 'PhonePe', re: /^phone ?pe\b/i, wallet: /phone ?pe/i, words: /phone\s*pe/gi },
  { name: 'Google Pay', re: /^(?:google ?pay|g ?pay)\b/i, words: /google\s*pay|\bg\s*pay\b/gi },
  { name: 'MobiKwik', re: /^mobikwik\b/i, wallet: /mobikwik/i, words: /mobikwik/gi },
  { name: 'Freecharge', re: /^freecharge\b/i, wallet: /freecharge/i, words: /freecharge/gi },
  { name: 'BHIM', re: /^bhim\b/i, words: /\bbhim\b/gi },
  { name: 'BillDesk', re: /^bill ?desk\b/i, words: /bill\s*desk/gi },
  { name: 'Razorpay', re: /^razorpay\b/i, words: /razorpay/gi },
  { name: 'PayU', re: /^payu\b/i, words: /\bpayu\b/gi },
  { name: 'CCAvenue', re: /^cc ?avenue\b/i, words: /cc\s*avenue/gi },
  { name: 'Cashfree', re: /^cashfree\b/i, words: /cashfree/gi },
  { name: 'Juspay', re: /^juspay\b/i, words: /juspay/gi },
  { name: 'BBPS', re: /^(?:bbps|bharat ?bill ?pay(?:ment)?)\b/i, words: /\bbbps\b|bharat\s*bill\s*pay(?:ment)?/gi },
];

/** The payment app a merchant name stands for (e.g. 'Amazon Pay'), or null for a real merchant. */
export function intermediaryOf(merchant) {
  const m = String(merchant || '').trim();
  if (!m) return null;
  return INTERMEDIARIES.find((i) => i.re.test(m)) || null;
}

const AMAZON_PAY_TEXT = /amazon\s*pay|amazonpay|amzn\s*pay/i;

// Stores that sell many kinds of things: one rule for every order is rarely right.
const MARKETPLACE_RE = /^(?:amazon|flipkart|meesho|snapdeal|jiomart|tata cliq|dmart|paytm mall|reliance digital|croma|myntra|ajio)$/i;

/**
 * Should "Always categorise <merchant>" be offered, and switched on by default?
 * Returns { allowed, defaultOn, why }.
 */
export function learnPolicy(merchant, { type = 'expense' } = {}) {
  const m = String(merchant || '').trim();
  if (!m || /^(?:unknown|untitled|upi merchant)$/i.test(m) || /@/.test(m) || /^\+?\d[\d\s-]{6,}$/.test(m)) {
    return { allowed: false, defaultOn: false, why: '' };
  }
  if (type === 'transfer') return { allowed: false, defaultOn: false, why: '' };
  const via = intermediaryOf(m);
  if (via) {
    return { allowed: false, defaultOn: false, why: `${via.name} is a payment app, so Artha can’t tell what each ${via.name} payment was for — only this one changes.` };
  }
  if (MARKETPLACE_RE.test(m)) {
    return { allowed: true, defaultOn: false, why: `${m} sells many kinds of things — switch this on only if every ${m} order belongs here.` };
  }
  return { allowed: true, defaultOn: true, why: '' };
}

// What a payment was for, read from the SMS / email text (order matters: most specific first).
const CONTEXT_RULES = [
  ['cc_bill', /credit\s*card\s*(?:bill|payment|dues?|repay)|\bcc\s*(?:bill|payment|pymt)\b|\bcard\s*bill\b|\bcredit\s*card\b.{0,40}\b(?:bill|repay)|(?:bill\s*pay(?:ment)?|payment)\s+(?:for|of|towards|to)\s+(?:your\s+|ur\s+)?(?:[a-z]+\s+){0,3}credit\s*card|\b(?:to|towards)\s+(?:your\s+|ur\s+)?(?:[a-z]+\s+){0,3}credit\s*card\b/],
  ['wallet', /\badd(?:ed|ing)?\s+money\b|wallet\s*(?:top[\s-]?up|load|recharge)|\b(?:top[\s-]?up|load(?:ed|ing)?)\s+(?:of\s+|to\s+|your\s+)*(?:amazon\s*pay|paytm|phone\s*pe|mobikwik|freecharge)?\s*(?:balance|wallet)\b|amazon\s*pay\s*balance|paytm\s*(?:wallet|balance)|\badded\s+to\s+(?:your\s+)?(?:wallet|amazon\s*pay|paytm|phone\s*pe)\b|\bgift\s*card\b/],
  ['transport', /fastag|fast\s*tag/],
  ['insurance', /\binsurance\b|\bpremium\b/],
  ['emi', /\bemi\b|loan\s*(?:repayment|emi|instal|payment)|\bpay\s*later\b|\blazypay\b/],
  ['invest', /mutual\s*fund|\bsip\b|digital\s*gold|safegold|digigold/],
  ['bills', /electricity|power\s*bill|\brecharge\b|broadband|fibernet|\bdth\b|postpaid|prepaid|mobile\s*bill|water\s*bill|gas\s*bill|piped\s*gas|\blpg\b|cylinder|municipal|property\s*tax|\bbbps\b|bill\s*pay(?:ment)?|\butility\b/],
];

/**
 * What a payment was for, from its text: 'cc_bill' | 'wallet' | 'transport' | 'insurance' | 'emi' |
 * 'invest' | 'bills' | null. cardSpend: the money left a credit card (then it can't be a card bill).
 */
export function paymentContext(text, { cardSpend = false } = {}) {
  const t = norm(String(text || '').replace(TEXT_NOISE, ' '));
  if (!t) return null;
  for (const [kind, re] of CONTEXT_RULES) {
    if (kind === 'cc_bill' && cardSpend) continue;
    if (re.test(t)) return kind;
  }
  return null;
}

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
 * input: { merchant, merchantRaw, vpa, note, text, direction: 'debit'|'credit', via? }
 * via: name of the payment app that was the payee (see intermediaryOf). Then the app's own name never
 * decides the category (only a user rule naming the app explicitly, the note, or other words in the text).
 * Returns { category, rule, keyword, tier } or null.
 */
export function categorize(input, rules, categories) {
  const compiled = compileRules(rules);
  const catMap = new Map((categories || []).map((c) => [c.id, c]));
  const direction = input.direction === 'credit' ? 'credit' : 'debit';
  const via = input.via ? INTERMEDIARIES.find((i) => i.name === input.via) || intermediaryOf(input.via) : null;
  if (via) {
    // A rule the user wrote for the app itself ("amazon pay" → Bills) is a deliberate choice: honour it.
    const appName = norm(via.name);
    const own = compiled.filter((c) => !c.rule.is_default && c.alts.some((a) => a.alt.includes(appName) || appName.includes(a.alt) && a.alt.includes(' ')));
    const ownHit = bestMatch(norm([input.merchant, input.merchantRaw].filter(Boolean).join(' ')), own, catMap, direction, 'primary');
    if (ownHit) return { ...ownHit, tier: 'primary' };
    const note = norm(input.note || '');
    const p = note ? bestMatch(note, compiled, catMap, direction, 'primary') : null;
    if (p) return { ...p, tier: 'primary' };
    const text = norm(String(input.text || '').replace(TEXT_NOISE, ' ').replace(via.words, ' '));
    const s = bestMatch(text, compiled, catMap, direction, 'secondary');
    return s ? { ...s, tier: 'secondary' } : null;
  }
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
 * Decide the payee and category of one payment. Tells payment apps (Amazon Pay, Paytm…) apart from real
 * merchants and reads what the text says the money was for, so "a card bill paid in the Amazon Pay app"
 * is a Credit Card Bill transfer and never "Amazon → Groceries". Shared by SMS / email capture and
 * statement import.
 * input: { merchant, merchantRaw, vpa, text, direction: 'debit'|'credit', fromCard, isAtm, isCardBill }
 * Returns { merchant, category, matchedBy, via, walletTopUp }.
 */
export function classifyPayment(input, { rules = [], categories = [] } = {}) {
  const byKey = (k) => (categories || []).find((c) => c.key === k && !c.archived) || null;
  const direction = input.direction === 'credit' ? 'credit' : 'debit';
  const fromCard = !!input.fromCard;
  const text = String(input.text || '');
  // "AMAZON PAY IN" on a card is an Amazon order; "Amazon Pay" as a UPI / net-banking payee is the
  // payment app (credit card bills, utility bills, recharges, wallet top-ups) — keep the two apart.
  let merchant = input.merchant || null;
  if (merchant === 'Amazon' && !fromCard && AMAZON_PAY_TEXT.test(`${input.merchantRaw || ''} ${input.vpa || ''}`)) merchant = 'Amazon Pay';
  const via = fromCard ? null : intermediaryOf(merchant);

  let category = null;
  let matchedBy = null;
  if (input.isAtm) category = byKey('atm');
  else if (input.isCardBill) category = byKey('cc_bill');
  if (category) matchedBy = 'system';
  let walletTopUp = false;
  if (!category && direction === 'debit' && !fromCard) {
    // What the text says the money was for beats the payee's name (a bill paid through any app).
    const kind = paymentContext(`${text} ${input.merchantRaw || ''}`);
    if (kind === 'cc_bill') { category = byKey('cc_bill'); matchedBy = 'context: credit card bill'; }
    else if (via && kind) {
      walletTopUp = kind === 'wallet';
      category = byKey(walletTopUp ? 'self' : kind);
      matchedBy = `context: ${kind}`;
    }
  }
  if (!category) {
    const m = categorize({
      merchant, merchantRaw: input.merchantRaw, vpa: input.vpa, note: input.note,
      text, direction, via: via ? via.name : null,
    }, rules, categories);
    if (m) { category = m.category; matchedBy = m.keyword; }
  }
  return { merchant, category, matchedBy, via, walletTopUp };
}

/**
 * Turn a parsed SMS (see sms-parser.js) into a transaction row (without id/user_id).
 * ctx: { rules, categories, accounts, defaultUpiApp, raw, source }
 */
export function buildTransaction(parsed, ctx = {}) {
  const { rules = [], categories = [], accounts = [], defaultUpiApp = null, raw = '', source = 'sms' } = ctx;
  const account = matchAccount(parsed, accounts);
  const fromCard = !!(parsed.isCard || (account && account.type === 'credit_card'));
  const { merchant, category, matchedBy, via, walletTopUp } = classifyPayment({
    merchant: parsed.merchant, merchantRaw: parsed.merchantRaw, vpa: parsed.vpa, text: raw,
    direction: parsed.direction, fromCard, isAtm: parsed.isAtmWithdrawal, isCardBill: parsed.isCardBillPayment,
  }, { rules, categories });

  let type = parsed.direction === 'credit' ? 'income' : 'expense';
  let accountId = account ? account.id : null;
  let toAccountId = null;
  if (category && category.type === 'transfer') {
    type = 'transfer';
    const other = walletTopUp
      ? (accounts || []).find((a) => !a.archived && a.type === 'wallet' && a.id !== accountId && via.wallet && via.wallet.test(`${a.name} ${a.institution || ''} ${a.subtype || ''}`)) || null
      : findTransferCounterpart(category, parsed, accounts, account);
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
    merchant: merchant || (category && category.type === 'transfer' ? category.name : null) || parsed.vpa || 'Unknown',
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
    _via: via ? via.name : null,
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
    const via = t.type === 'income' ? (t.method !== 'card' ? intermediaryOf(t.merchant) : null) : paymentAppOf(t);
    const res = categorize({ merchant: t.merchant, note: t.note, text: t.raw, direction: t.type === 'income' ? 'credit' : 'debit', via: via ? via.name : null }, rules, categories);
    if (!res || res.category.id === t.category_id) continue;
    const cat = catMap.get(res.category.id);
    changes.push({ id: t.id, category_id: cat.id, type: cat.type === 'transfer' ? 'transfer' : t.type });
  }
  return changes;
}

const dayIndex = (iso) => Math.floor(Date.parse(`${String(iso).slice(0, 10)}T00:00:00Z`) / 864e5);

/**
 * The payment app a saved transaction was paid through (Amazon Pay, Paytm, PhonePe…), or null when the
 * payee is a real merchant or the money left a credit card (a card spend at "AMAZON PAY IN" is an order).
 * Also recognises rows saved before payment apps were told apart: merchant "Amazon" + "Amazon Pay" in the SMS.
 */
export function paymentAppOf(tx, accounts = []) {
  if (!tx || tx.type === 'income' || tx.method === 'card') return null;
  const acc = tx.account_id ? (accounts || []).find((a) => a.id === tx.account_id) : null;
  if (acc && acc.type === 'credit_card') return null;
  const direct = intermediaryOf(tx.merchant);
  if (direct) return direct;
  if (/^amazon$/i.test(String(tx.merchant || '').trim()) && AMAZON_PAY_TEXT.test(String(tx.raw || ''))) return INTERMEDIARIES[0];
  return null;
}

// Card-side "payment received" wording (used when the card itself isn't set up in Artha).
const CARD_CREDIT_WORDS = /\b(?:received|credited|thank you for (?:your |the )?payment)\b/i;
const DEBIT_WORDS = /\b(?:debited|sent|paid from|withdrawn|spent)\b/i;

function cardSideCredit(c, cc, accMap) {
  if (!c || c.type !== 'transfer' || c.category_id !== cc.id || c.account_id) return null;
  const card = c.to_account_id ? accMap.get(c.to_account_id) : null;
  if (card) return card.type === 'credit_card' ? { card } : null;
  const raw = String(c.raw || '');
  if (raw && CARD_CREDIT_WORDS.test(raw) && !DEBIT_WORDS.test(raw)) return { card: null };
  return null;
}

/** Card-side payment credits not yet explained by a bank-side "card bill" transfer. */
function cardCreditPool(transactions, categories, accounts, windowDays) {
  const cc = (categories || []).find((c) => c.key === 'cc_bill' && !c.archived);
  if (!cc) return null;
  const accMap = new Map((accounts || []).map((a) => [a.id, a]));
  const credits = [];
  const debits = [];
  for (const t of transactions || []) {
    const side = cardSideCredit(t, cc, accMap);
    if (side) { credits.push({ tx: t, card: side.card, day: dayIndex(t.date), amount: Number(t.amount) || 0 }); continue; }
    if (t && t.type === 'transfer' && t.category_id === cc.id && t.account_id) {
      const from = accMap.get(t.account_id);
      if (!from || from.type !== 'credit_card') debits.push({ day: dayIndex(t.date), amount: Number(t.amount) || 0 });
    }
  }
  // A card payment that already has its bank-side "card bill" debit is spoken for.
  const claimed = new Set();
  for (const d of debits) {
    let best = null;
    for (const c of credits) {
      if (claimed.has(c.tx.id) || Math.abs(c.amount - d.amount) > 1) continue;
      const gap = Math.abs(c.day - d.day);
      if (gap <= windowDays && (!best || gap < best.gap)) best = { c, gap };
    }
    if (best) claimed.add(best.c.tx.id);
  }
  return { cc, accMap, credits: credits.filter((c) => !claimed.has(c.tx.id)) };
}

function matchInPool(tx, pool, windowDays, exclude) {
  if (!pool || !tx || tx.type === 'income' || tx.method === 'card' || !(Number(tx.amount) > 0)) return null;
  const from = tx.account_id ? pool.accMap.get(tx.account_id) : null;
  if (from && from.type === 'credit_card') return null; // a card can't pay a card bill
  const d = dayIndex(tx.date);
  const amt = Number(tx.amount);
  let best = null;
  for (const c of pool.credits) {
    if (c.tx.id === tx.id || (exclude && exclude.has(c.tx.id))) continue;
    if (Math.abs(c.amount - amt) > 1) continue;
    const gap = Math.abs(c.day - d);
    if (!(gap <= windowDays)) continue;
    if (!best || gap < best.gap || (gap === best.gap && c.card && !best.card)) best = { ...c, gap };
  }
  return best ? { credit: best.tx, card: best.card } : null;
}

const cardLabel = (card) => (card ? `${card.name}${card.last4 ? ` ••${card.last4}` : ''}` : 'your credit card');

/**
 * Find the card-side "payment received" credit that pairs with a bank-side debit: same amount (±₹1),
 * within `windowDays`. A credit card bill paid through any app (Amazon Pay, CRED, PhonePe, net banking)
 * then reads as a transfer, never as spending. Returns { credit, card } (card is null when the card
 * isn't set up in Artha) or null.
 */
export function findCardPaymentMatch(tx, transactions, categories, accounts, { windowDays = 3, exclude = null } = {}) {
  return matchInPool(tx, cardCreditPool(transactions, categories, accounts, windowDays), windowDays, exclude);
}

/**
 * Bank-side debits that are really credit card bill payments (paired with a card-side payment credit).
 * Only debits with no category, paid through a payment app, or whose text says "card bill" change
 * automatically; anything else is left for the user (see suspectCardBills). Returns
 * [{ id, patch: { type: 'transfer', category_id }, reason }].
 */
export function linkCardPayments(transactions, categories, accounts, { windowDays = 3, ids = null } = {}) {
  const pool = cardCreditPool(transactions, categories, accounts, windowDays);
  if (!pool) return [];
  const used = new Set();
  const out = [];
  for (const t of transactions || []) {
    if (!t || t.type !== 'expense' || (ids && !ids.has(t.id))) continue;
    const via = paymentAppOf(t, accounts);
    const saysBill = paymentContext(t.raw) === 'cc_bill';
    if (!(!t.category_id || via || saysBill)) continue;
    const m = matchInPool(t, pool, windowDays, used);
    if (!m || !(m.card || via || saysBill)) continue;
    used.add(m.credit.id);
    out.push({ id: t.id, patch: { type: 'transfer', category_id: pool.cc.id }, reason: `Paid ${cardLabel(m.card)} — matches the card’s payment on ${m.credit.date}` });
  }
  return out;
}

/** Tag a user puts on a transaction after confirming "this was real spending, not a card bill". */
export const NOT_CARD_BILL_TAG = 'not-card-bill';

/**
 * Spending that is probably a credit card bill counted as spending by mistake (the classic: a card bill
 * paid in the Amazon Pay app filed under Groceries). Checks recent non-card expenses that pair with a
 * card-side payment, whose text says "card bill", or that are large payments to a payment app.
 * Returns [{ tx, reason, confidence: 'high'|'medium', card }] (newest first).
 */
export function suspectCardBills(transactions, categories, accounts, { today = null, days = 120, windowDays = 3, minAppAmount = 2000 } = {}) {
  const pool = cardCreditPool(transactions, categories, accounts, windowDays);
  if (!pool) return [];
  const catName = new Map((categories || []).map((c) => [c.id, c.name]));
  const since = today ? dayIndex(today) - days : -Infinity;
  const used = new Set();
  const out = [];
  for (const t of transactions || []) {
    if (!t || t.type !== 'expense' || t.method === 'card') continue;
    if (Array.isArray(t.tags) && t.tags.includes(NOT_CARD_BILL_TAG)) continue;
    if (dayIndex(t.date) < since) continue;
    const from = t.account_id ? pool.accMap.get(t.account_id) : null;
    if (from && from.type === 'credit_card') continue;
    const counted = t.category_id ? `counted as ${catName.get(t.category_id) || 'spending'}` : 'counted as spending';
    const m = matchInPool(t, pool, windowDays, used);
    if (m) {
      used.add(m.credit.id);
      out.push({ tx: t, card: m.card, confidence: 'high', reason: `Same amount as the payment received on ${cardLabel(m.card)} (${m.credit.date}) — ${counted}` });
      continue;
    }
    if (paymentContext(t.raw) === 'cc_bill') {
      out.push({ tx: t, card: null, confidence: 'high', reason: `The SMS says it’s a credit card bill — ${counted}` });
      continue;
    }
    const via = paymentAppOf(t, accounts);
    if (via && t.category_id && (Number(t.amount) || 0) >= minAppAmount && !paymentContext(t.raw)) {
      out.push({ tx: t, card: null, confidence: 'medium', reason: `Paid through ${via.name}, which is also used for card bills — ${counted}` });
    }
  }
  return out;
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
export function suggestTransaction(tx, categories = [], transactions = [], { userName = '', accounts = [] } = {}) {
  if (!tx) return null;
  const active = (categories || []).filter((c) => !c.archived);
  const byKey = (k) => active.find((c) => c.key === k) || null;
  const byId = new Map(active.map((c) => [c.id, c]));
  const amt = Number(tx.amount) || 0;
  const hay = `${tx.merchant || ''} ${tx.note || ''} ${tx.raw || ''}`.trim();
  const mText = `${tx.merchant || ''} ${tx.note || ''}`.trim();

  // 0. A debit that pairs with a card's "payment received" is that card's bill — a transfer, not spending.
  if (tx.type !== 'income' && byKey('cc_bill')) {
    const m = findCardPaymentMatch(tx, transactions, active, accounts);
    if (m) {
      return {
        category: byKey('cc_bill'), type: 'transfer', confidence: m.card ? 'high' : 'medium', source: 'heuristic',
        reason: `Matches the ₹${Math.round(amt).toLocaleString('en-IN')} payment received on ${cardLabel(m.card)} (${m.credit.date}) — a card bill is a transfer, not spending`,
      };
    }
    if (tx.method !== 'card' && paymentContext(tx.raw) === 'cc_bill') {
      return { category: byKey('cc_bill'), type: 'transfer', confidence: 'high', source: 'heuristic', reason: 'The SMS says it’s a credit card bill — a transfer, not spending' };
    }
  }

  // 0b. Paid through a payment app: the app's name says nothing — read what the text says instead.
  const via = paymentAppOf(tx, accounts);
  if (via) {
    const kind = paymentContext(tx.raw || tx.note || '');
    const CTX = {
      cc_bill: ['cc_bill', 'transfer', 'Says it’s a credit card bill — a transfer, not spending'],
      wallet: ['self', 'transfer', `Loads money into your ${via.name} balance — a transfer between your own accounts`],
      bills: ['bills', 'expense', `A bill or recharge paid through ${via.name}`],
      transport: ['transport', 'expense', `A FASTag recharge paid through ${via.name}`],
      insurance: ['insurance', 'expense', `An insurance premium paid through ${via.name}`],
      emi: ['emi', 'expense', `A loan / pay-later repayment through ${via.name}`],
      invest: ['invest', 'transfer', `An investment made through ${via.name}`],
    }[kind];
    if (CTX && byKey(CTX[0])) return { category: byKey(CTX[0]), type: CTX[1], confidence: 'high', reason: CTX[2], source: 'heuristic' };
    if (amt >= 2000 && byKey('cc_bill')) {
      return { category: byKey('cc_bill'), type: 'transfer', confidence: 'low', source: 'heuristic', reason: `Paid through ${via.name} — if this was a credit card bill, mark it as a transfer so it isn’t counted as spending` };
    }
    if (via.store) {
      const store = norm(via.store);
      const past = (transactions || []).filter((p) => p && p.id !== tx.id && p.category_id && p.type === 'expense' && norm(p.merchant) === store);
      const counts = new Map();
      for (const p of past) counts.set(p.category_id, (counts.get(p.category_id) || 0) + 1);
      const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
      if (top && byId.get(top[0])) return { category: byId.get(top[0]), type: 'expense', confidence: 'low', source: 'history', reason: `Paid through ${via.name} — an ${via.store} order? Your ${via.store} orders usually go here` };
    }
    const misc = byKey('misc');
    return misc ? { category: misc, type: 'expense', confidence: 'low', source: 'heuristic', reason: `Paid through ${via.name} — pick what it was for (card bill, bill, shopping…)` } : null;
  }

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
