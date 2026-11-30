// Artha Split — pure core logic: equal/exact/percent/share splits, pairwise balances, minimum-transfer
// debt simplification, UPI deep-link generator, auto-settle matching from incoming UPI SMS transactions,
// and true-personal-share summary for Artha Money budgets.
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * Compute each participant's share of an expense:
 * mode: 'equal' | 'exact' | 'percent' | 'shares'
 * participants: [{ id, value? }] -> [{ id, share }]
 */
export function computeShares(amount, mode = 'equal', participants = []) {
  const amt = Math.max(0, Number(amount) || 0);
  const list = (participants || []).filter((p) => p && p.id);
  if (!list.length || amt <= 0) return [];
  if (mode === 'exact') {
    return list.map((p) => ({ id: p.id, share: r2(Math.max(0, Number(p.value) || 0)) }));
  }
  if (mode === 'percent') {
    let assigned = 0;
    return list.map((p, i) => {
      const sh = i === list.length - 1 ? r2(amt - assigned) : r2((amt * (Number(p.value) || 0)) / 100);
      assigned += sh;
      return { id: p.id, share: Math.max(0, sh) };
    });
  }
  if (mode === 'shares') {
    const totalW = list.reduce((a, p) => a + Math.max(0, Number(p.value) || 0), 0) || list.length;
    let assigned = 0;
    return list.map((p, i) => {
      const w = Number(p.value) > 0 ? Number(p.value) : 0;
      const sh = i === list.length - 1 ? r2(amt - assigned) : r2((amt * w) / totalW);
      assigned += sh;
      return { id: p.id, share: Math.max(0, sh) };
    });
  }
  // Equal split: distribute paise rounding remainder fairly to the first people.
  const base = Math.floor((amt * 100) / list.length) / 100;
  let rem = Math.round((amt - base * list.length) * 100);
  return list.map((p) => {
    const add = rem > 0 ? 0.01 : 0;
    if (rem > 0) rem -= 1;
    return { id: p.id, share: r2(base + add) };
  });
}

/**
 * Net balances for every person across expenses + settlements.
 * Positive = others owe this person; negative = this person owes others.
 * Optionally filter by groupId.
 */
export function netBalances(expenses = [], settlements = [], { groupId = null } = {}) {
  const bal = {};
  const add = (id, delta) => { bal[id] = r2((bal[id] || 0) + delta); };
  for (const e of expenses || []) {
    if (!e || (groupId && e.groupId !== groupId)) continue;
    const amt = Number(e.amount) || 0;
    if (!(amt > 0) || !e.paidBy) continue;
    add(e.paidBy, amt);
    for (const sh of e.shares || []) if (sh && sh.id) add(sh.id, -(Number(sh.share) || 0));
  }
  for (const s of settlements || []) {
    if (!s || (groupId && s.groupId && s.groupId !== groupId)) continue;
    const amt = Number(s.amount) || 0;
    if (!(amt > 0) || !s.from || !s.to) continue;
    // `from` paid `to`: `from`'s debt decreases (+amt), `to`'s receivable decreases (-amt).
    add(s.from, amt);
    add(s.to, -amt);
  }
  for (const k of Object.keys(bal)) if (Math.abs(bal[k]) < 0.01) bal[k] = 0;
  return bal;
}

/**
 * Minimum-transfer debt simplification: turns net balances into the fewest possible payments [{ from, to, amount }].
 */
export function simplifyDebts(balances = {}) {
  const debtors = [];
  const creditors = [];
  for (const [id, v] of Object.entries(balances)) {
    const amt = r2(v);
    if (amt < -0.01) debtors.push({ id, amt: -amt });
    else if (amt > 0.01) creditors.push({ id, amt });
  }
  debtors.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
  creditors.sort((a, b) => b.amt - a.amt || (a.id < b.id ? -1 : 1));
  const out = [];
  let i = 0;
  let j = 0;
  while (i < debtors.length && j < creditors.length) {
    const pay = r2(Math.min(debtors[i].amt, creditors[j].amt));
    if (pay >= 0.01) out.push({ from: debtors[i].id, to: creditors[j].id, amount: pay });
    debtors[i].amt = r2(debtors[i].amt - pay);
    creditors[j].amt = r2(creditors[j].amt - pay);
    if (debtors[i].amt < 0.01) i += 1;
    if (creditors[j].amt < 0.01) j += 1;
  }
  return out;
}

/**
 * Unsimplified pairwise debts (direct person-to-person balances before cycle elimination),
 * so users can compare raw debts vs Simplified Debts side by side.
 */
export function rawPairwiseDebts(expenses = [], settlements = [], { groupId = null } = {}) {
  const pair = new Map();
  const key = (a, b) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const add = (from, to, amt) => {
    if (!from || !to || from === to || !(amt > 0)) return;
    const k = key(from, to);
    const sign = from < to ? 1 : -1;
    pair.set(k, r2((pair.get(k) || 0) + sign * amt));
  };
  for (const e of expenses || []) {
    if (!e || (groupId && e.groupId !== groupId) || !e.paidBy) continue;
    for (const sh of e.shares || []) {
      if (sh && sh.id && sh.id !== e.paidBy) add(sh.id, e.paidBy, Number(sh.share) || 0);
    }
  }
  for (const s of settlements || []) {
    if (!s || (groupId && s.groupId && s.groupId !== groupId)) continue;
    add(s.to, s.from, Number(s.amount) || 0);
  }
  const out = [];
  for (const [k, v] of pair.entries()) {
    if (Math.abs(v) < 0.01) continue;
    const [a, b] = k.split('|');
    out.push(v > 0 ? { from: a, to: b, amount: r2(v) } : { from: b, to: a, amount: r2(-v) });
  }
  out.sort((a, b) => b.amount - a.amount);
  return out;
}

/** Incoming non-salary credits from Artha Money not yet linked to a settlement (for manual 1-tap friend linking). */
export function unmatchedIncomingCredits(transactions = [], existingSettlements = []) {
  const used = new Set((existingSettlements || []).map((s) => s.txId).filter(Boolean));
  const SKIP = /salary|payroll|stipend|dividend|interest|cashback|credit card|bill pay|self transfer/i;
  return (transactions || [])
    .filter((t) => t && t.type === 'income' && !used.has(t.id) && Number(t.amount) >= 50 && !SKIP.test(`${t.merchant || ''} ${t.note || t.notes || ''}`))
    .slice(0, 12);
}

/** Standard NPCI UPI payment link (opens GPay / PhonePe / Paytm / BHIM and encodes cleanly as a QR code). */
export function upiPayLink({ upiId, name, amount, note }) {
  const pa = String(upiId || '').trim();
  if (!pa || !pa.includes('@')) return '';
  const qs = new URLSearchParams({
    pa,
    pn: String(name || 'Artha Split').trim().slice(0, 40),
    cu: 'INR',
  });
  if (Number(amount) > 0) qs.set('am', r2(amount).toFixed(2));
  if (note) qs.set('tn', String(note).trim().slice(0, 50));
  return `upi://pay?${qs.toString()}`;
}

/**
 * Scans Artha Money incoming credits/transfers and matches them to people who currently owe `meId`.
 * Returns suggested auto-settlements [{ tx, from, amount, reason }].
 */
export function findSettlementMatches(transactions = [], balances = {}, people = [], meId = 'me', existingSettlements = []) {
  const usedTx = new Set((existingSettlements || []).map((s) => s.txId).filter(Boolean));
  const byId = Object.fromEntries((people || []).map((p) => [p.id, p]));
  const debts = simplifyDebts(balances).filter((d) => d.to === meId);
  if (!debts.length) return [];
  const matches = [];
  const IGNORE_RE = /credit card|cc bill|card bill|bill pay|self transfer|own account|salary|payroll|dividend|interest|sip|mutual fund|atm|cashback|refund|emi|loan|icici bill|hdfc bill|axis bill|sbi card/i;
  for (const tx of transactions || []) {
    if (!tx || usedTx.has(tx.id) || (tx.type !== 'income' && tx.type !== 'transfer')) continue;
    const amt = Number(tx.amount) || 0;
    if (!(amt > 0)) continue;
    const text = `${tx.merchant || ''} ${tx.note || tx.notes || ''} ${tx.raw || tx.raw_sms || ''}`.toLowerCase();
    if (IGNORE_RE.test(text)) continue;
    for (const d of debts) {
      const person = byId[d.from];
      if (!person) continue;
      const first = String(person.name || '').toLowerCase().split(/\s+/)[0];
      const nameHit = first.length >= 3 && text.includes(first);
      const exactAmt = Math.abs(amt - d.amount) <= Math.max(2, d.amount * 0.02);
      if (exactAmt && nameHit) {
        matches.push({ tx, from: d.from, to: meId, amount: r2(amt), confidence: 'high', reason: `Matches ${person.name} and ₹${Math.round(d.amount)} owed` });
        break;
      } else if (tx.type === 'income' && exactAmt && amt >= 100) {
        matches.push({ tx, from: d.from, to: meId, amount: r2(amt), confidence: 'medium', reason: `Exact amount match for ${person.name}’s ₹${Math.round(d.amount)} balance` });
        break;
      }
    }
  }
  return matches;
}

/**
 * True personal spend summary: shows total bills you paid vs your own share vs reimbursable share
 * so group dinners & trips don't make your Artha Money budgets look bloated.
 */
export function personalShareSummary(expenses = [], meId = 'me') {
  let paidByMe = 0;
  let myShare = 0;
  let othersPaidForMe = 0;
  for (const e of expenses || []) {
    const amt = Number(e.amount) || 0;
    const mine = ((e.shares || []).find((s) => s.id === meId) || {}).share || 0;
    myShare += Number(mine) || 0;
    if (e.paidBy === meId) paidByMe += amt;
    else othersPaidForMe += Number(mine) || 0;
  }
  return {
    paidByMe: r2(paidByMe),
    myShare: r2(myShare),
    reimbursable: r2(Math.max(0, paidByMe - (myShare - othersPaidForMe))),
    othersPaidForMe: r2(othersPaidForMe),
  };
}
