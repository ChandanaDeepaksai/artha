// Artha Vault — warranties, insurance policies, ID/vehicle renewals, electronics purchase spotter,
// coverage-gap calculator and "In Case of Emergency" family binder composer. Pure.
const DAY = 86400000;
const r0 = (n) => Math.round(Number(n) || 0);

/** Days until `dateIso` from `todayIso` (negative = expired). */
export function daysUntil(dateIso, todayIso = new Date().toISOString().slice(0, 10)) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(dateIso || ''))) return null;
  const a = Date.parse(`${String(todayIso).slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${String(dateIso).slice(0, 10)}T00:00:00Z`);
  return Math.round((b - a) / DAY);
}

/** Classify every item by urgency: overdue | urgent (≤30d) | soon (≤90d) | ok | none. */
export function classifyVault(items = [], todayIso = new Date().toISOString().slice(0, 10)) {
  const enriched = (items || []).map((it) => {
    const days = daysUntil(it.expiryDate, todayIso);
    const urgency = days == null ? 'none' : days < 0 ? 'overdue' : days <= 30 ? 'urgent' : days <= 90 ? 'soon' : 'ok';
    return { ...it, daysLeft: days, urgency };
  });
  enriched.sort((a, b) => (a.daysLeft ?? 99999) - (b.daysLeft ?? 99999));
  return {
    items: enriched,
    overdue: enriched.filter((x) => x.urgency === 'overdue'),
    urgent: enriched.filter((x) => x.urgency === 'urgent'),
    soon: enriched.filter((x) => x.urgency === 'soon'),
    // Every saved premium counts — motor insurance is usually filed under Vehicle, not Insurance.
    annualPremiums: r0(enriched.reduce((a, x) => a + (Number(x.premium) || 0), 0)),
  };
}

// Artha Money categories that are never a warranty-worthy purchase (stays, bills, food, EMIs, fees, transfers).
const NON_ASSET_KEYS = new Set(['travel', 'rent', 'emi', 'insurance', 'bills', 'education', 'health', 'eating_out', 'groceries', 'transport', 'invest', 'cc_bill', 'atm', 'self', 'people', 'subscriptions', 'personal', 'entertainment']);
const nonAssetCategoryIds = (categories) => new Set((categories || []).filter((c) => c && NON_ASSET_KEYS.has(c.key)).map((c) => c.id));

/**
 * Scan Artha Money transactions for electronics / appliance purchases ≥ ₹5,000 not yet tracked in Vault.
 */
const TECH_RE = /apple|croma|reliance digital|vijay sales|samsung|sony|lg|bosch|dyson|oneplus|dell|lenovo|hp store|macbook|iphone|ipad|airpods|laptop|tv|fridge|ac |washing machine|amazon|flipkart/i;
export function spotWarrantyCandidates(transactions = [], existingItems = [], dismissedTxIds = [], categories = []) {
  const seenTx = new Set([...(existingItems || []).map((x) => x.txId), ...(dismissedTxIds || [])].filter(Boolean));
  const seenNames = new Set((existingItems || []).map((x) => String(x.title || '').toLowerCase()));
  const skipCats = nonAssetCategoryIds(categories);
  const out = [];
  for (const t of transactions || []) {
    if (!t || t.type !== 'expense' || seenTx.has(t.id) || (t.category_id && skipCats.has(t.category_id))) continue;
    const amt = Number(t.amount) || 0;
    if (amt < 5000) continue;
    const note = t.note || t.notes || '';
    const text = `${t.merchant || ''} ${note}`;
    if (!TECH_RE.test(text)) continue;
    const title = note.length >= 4 ? `${t.merchant} — ${note}` : t.merchant;
    if (seenNames.has(title.toLowerCase())) continue;
    const buy = t.date || new Date().toISOString().slice(0, 10);
    const exp = `${Number(buy.slice(0, 4)) + 1}${buy.slice(4)}`;
    out.push({ txId: t.id, title, vendor: t.merchant, amount: r0(amt), purchaseDate: buy, suggestedExpiry: exp });
  }
  return out.slice(0, 8);
}

/** Other high-value purchases (≥ ₹8,000) from unrecognised stores so local electronics/furniture warranties aren't missed. */
const NON_ASSET_RE = /rent|landlord|nobroker|emi|loan|insurance|tax|swiggy|zomato|makemytrip|indigo|air india|irctc|school|college|hospital|salary|airbnb|oyo|hotel|resort|booking\.com|goibibo|cleartrip|agoda|vistara|akasa|spicejet|uber|rapido|redbus|bigbasket|blinkit|zepto|instamart|dmart/i;
export function spotOtherBigPurchases(transactions = [], existingItems = [], dismissedTxIds = [], categories = []) {
  const seenTx = new Set([...(existingItems || []).map((x) => x.txId), ...(dismissedTxIds || [])].filter(Boolean));
  const skipCats = nonAssetCategoryIds(categories);
  const out = [];
  for (const t of transactions || []) {
    if (!t || t.type !== 'expense' || seenTx.has(t.id) || (t.category_id && skipCats.has(t.category_id))) continue;
    const amt = Number(t.amount) || 0;
    if (amt < 8000) continue;
    const note = t.note || t.notes || '';
    const text = `${t.merchant || ''} ${note}`;
    if (TECH_RE.test(text) || NON_ASSET_RE.test(text)) continue;
    const title = note.length >= 4 ? `${t.merchant} — ${note}` : (t.merchant || 'High-value purchase');
    const buy = t.date || new Date().toISOString().slice(0, 10);
    const exp = `${Number(buy.slice(0, 4)) + 1}${buy.slice(4)}`;
    out.push({ txId: t.id, title, vendor: t.merchant, amount: r0(amt), purchaseDate: buy, suggestedExpiry: exp });
  }
  return out.slice(0, 6);
}

/**
 * Term & Health insurance adequacy check using real Artha income/loans + Vault policies.
 * Guideline (general thumb-rule, not advice): Term ≥ 12× annual income + loans; Health ≥ ₹10L (individual) / ₹15L (family).
 */
export function coverageCheck({ items = [], annualIncome = 0, totalLoans = 0, familySize = 1 } = {}) {
  const ins = (items || []).filter((x) => x.category === 'insurance');
  const termCover = ins.filter((x) => /term|life/i.test(`${x.subType || ''} ${x.title || ''}`)).reduce((a, x) => a + (Number(x.coverAmount) || 0), 0);
  const healthCover = ins.filter((x) => /health|mediclaim|medical/i.test(`${x.subType || ''} ${x.title || ''}`)).reduce((a, x) => a + (Number(x.coverAmount) || 0), 0);
  const recommendedTerm = r0(Math.max(0, annualIncome * 12 + totalLoans));
  const recommendedHealth = familySize > 1 ? 1500000 : 1000000;
  return {
    termCover: r0(termCover),
    recommendedTerm,
    termGap: r0(Math.max(0, recommendedTerm - termCover)),
    healthCover: r0(healthCover),
    recommendedHealth,
    healthGap: r0(Math.max(0, recommendedHealth - healthCover)),
    missingNominees: ins.filter((x) => !String(x.nominee || '').trim()).map((x) => x.title),
  };
}

/** Compose an "In Case of Emergency" summary uniting Vault policies/contacts, Money accounts and Health Medical ID. */
export function emergencyBinder({ vaultItems = [], money = {}, health = {} } = {}) {
  const med = (health.profile && health.profile.medicalId) || {};
  const accounts = (money.accounts || []).map((a) => ({
    name: a.name,
    type: a.type,
    institution: a.institution || '',
    last4: a.last4 || '',
    balance: r0(a.balance || 0),
  }));
  const policies = (vaultItems || []).filter((x) => x.category === 'insurance').map((p) => ({
    title: p.title,
    provider: p.provider || '',
    number: p.refNumber || '',
    coverAmount: r0(p.coverAmount || 0),
    nominee: p.nominee || 'Not recorded',
    expiryDate: p.expiryDate || '',
  }));
  const docs = (vaultItems || []).filter((x) => x.category === 'id' || x.category === 'vehicle').map((d) => ({
    title: d.title,
    number: d.refNumber || '',
    expiryDate: d.expiryDate || '',
  }));
  const meds = (health.meds || []).filter((m) => m.active !== false).map((m) => `${m.name}${m.dose ? ` (${m.dose})` : ''}`);
  return {
    owner: (health.profile && health.profile.name) || (money.profile && money.profile.name) || 'Account holder',
    bloodGroup: med.bloodGroup || 'Not set',
    conditions: med.conditions || 'None listed',
    allergies: med.allergies || ((health.profile && health.profile.allergies) || []).join(', ') || 'None listed',
    emergencyContact: med.emergencyName ? `${med.emergencyName}${med.emergencyPhone ? ` · ${med.emergencyPhone}` : ''}` : 'Not set (add in Artha Health → Profile → Medical ID)',
    activeMeds: meds,
    policies,
    accounts,
    docs,
  };
}
