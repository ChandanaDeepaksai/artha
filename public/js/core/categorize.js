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
