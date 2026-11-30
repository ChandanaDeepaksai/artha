// Artha Travel — trip budget vs actual auto-matched from Money transactions, Indian credit-card lounge & forex
// optimiser, multi-currency converter and Split hand-off. Pure.
const r0 = (n) => Math.round(Number(n) || 0);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Reference Indian credit card travel & lounge perks (published terms; users can also check spend thresholds). */
export const TRAVEL_CARDS = [
  { id: 'hdfc_infinia', match: /infinia/i, name: 'HDFC Infinia', domesticLoungesYr: 999, intlLoungesYr: 999, spendReqQtr: 0, forexPct: 2.0, portalNote: 'HDFC SmartBuy: 16.5% flights / 33% hotels', bestFor: 'Hotels & flights via SmartBuy' },
  { id: 'hdfc_dcb', match: /diners\s*(club)?\s*black|dcb/i, name: 'HDFC Diners Club Black', domesticLoungesYr: 999, intlLoungesYr: 999, spendReqQtr: 0, forexPct: 2.0, portalNote: 'Unlimited lounges + SmartBuy 16.5%–33%', bestFor: 'Unlimited domestic & intl lounges' },
  { id: 'hdfc_regalia_gold', match: /regalia\s*gold|regalia/i, name: 'HDFC Regalia Gold', domesticLoungesYr: 12, intlLoungesYr: 6, spendReqQtr: 0, forexPct: 2.0, portalNote: 'SmartBuy: 5× points on flights & hotels (~6.5%)', bestFor: 'Domestic & intl lounges without spend cap' },
  { id: 'axis_atlas', match: /atlas/i, name: 'Axis Atlas', domesticLoungesYr: 8, intlLoungesYr: 4, spendReqQtr: 0, forexPct: 3.5, portalNote: 'Direct airline/hotel bookings: 5 EDGE Miles / ₹100 (~10% partner value)', bestFor: 'Direct airline & hotel spends' },
  { id: 'amex_plat_travel', match: /amex.*plat|platinum\s*travel/i, name: 'Amex Platinum Travel', domesticLoungesYr: 8, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 3.5, portalNote: 'Milestone bonus at ₹4L/yr (~8–10% Taj/Marriott value)', bestFor: '₹4L annual milestone + domestic lounges' },
  { id: 'icici_sapphiro', match: /sapphiro/i, name: 'ICICI Sapphiro', domesticLoungesYr: 16, intlLoungesYr: 2, spendReqQtr: 75000, forexPct: 3.5, portalNote: 'Dreamfolks domestic lounges (needs ₹75k previous quarter spend)', bestFor: 'High-spend lounge access' },
  { id: 'idfc_wealth', match: /idfc.*wealth|idfc.*select/i, name: 'IDFC First Wealth / Select', domesticLoungesYr: 8, intlLoungesYr: 8, spendReqQtr: 20000, forexPct: 1.5, portalNote: 'Low 1.5% forex markup + railway & airport lounges', bestFor: 'Low forex + LTF lounges' },
  { id: 'onecard', match: /one\s*card/i, name: 'OneCard', domesticLoungesYr: 0, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 1.0, portalNote: 'Low 1% forex markup (often 0% with offers)', bestFor: 'Low forex international spends' },
  { id: 'tata_neu_infinity', match: /tata\s*neu.*infinity|neu\s*infinity/i, name: 'Tata Neu Infinity', domesticLoungesYr: 8, intlLoungesYr: 4, spendReqQtr: 50000, forexPct: 2.0, portalNote: 'Air India / IHCL Taj NeuCoins + 2% forex', bestFor: 'Tata / Air India ecosystem' },
  { id: 'sbi_elite', match: /sbi.*(elite|prime)/i, name: 'SBI Card Elite / Prime', domesticLoungesYr: 8, intlLoungesYr: 6, spendReqQtr: 0, forexPct: 1.99, portalNote: 'Priority Pass intl lounges + 1.99% forex (Elite)', bestFor: 'International lounges + lower forex' },
  { id: 'indusind_legend', match: /indusind.*(legend|pinnacle|tiger)/i, name: 'IndusInd Travel / Tiger', domesticLoungesYr: 8, intlLoungesYr: 2, spendReqQtr: 0, forexPct: 1.8, portalNote: 'Low 1.5%–1.8% forex markup on IndusInd Tiger/Legend', bestFor: 'Low forex & no spend-cap lounges' },
  { id: 'hsbc_live', match: /hsbc\s*live/i, name: 'HSBC Live+', domesticLoungesYr: 4, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 3.5, portalNote: '10% dining/groceries (up to ₹1k/mo) · 4 dom lounges', bestFor: 'Domestic dining & lounges' },
  { id: 'icici_amazon', match: /amazon\s*pay.*icici|icici.*amazon/i, name: 'Amazon Pay ICICI', domesticLoungesYr: 0, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 1.99, portalNote: '2% on Amazon Flights/Hotels (Prime) · low 1.99% forex', bestFor: 'No-fee card with lower forex markup' },
  { id: 'hdfc_millennia', match: /millennia/i, name: 'HDFC Millennia', domesticLoungesYr: 4, intlLoungesYr: 0, spendReqQtr: 100000, forexPct: 3.5, portalNote: '1 lounge/qtr after ₹1L quarterly spend', bestFor: 'Everyday cashback; weak on forex' },
  { id: 'swiggy_hdfc', match: /swiggy.*hdfc/i, name: 'Swiggy HDFC', domesticLoungesYr: 0, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 3.5, portalNote: 'No lounge access; avoid abroad (3.5% + GST)', bestFor: 'Local food/grocery only' },
  { id: 'sbi_cashback', match: /sbi\s*cashback/i, name: 'SBI Cashback', domesticLoungesYr: 0, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 3.5, portalNote: '5% online on MMT / Cleartrip / Agoda (up to ₹5,000/mo)', bestFor: 'Online flight/hotel portals' },
  { id: 'au_ixigo', match: /ixigo|scapia|niyo|uni\s*gold|zero\s*forex/i, name: 'Zero-Forex Card (AU Ixigo / Scapia / Niyo)', domesticLoungesYr: 8, intlLoungesYr: 1, spendReqQtr: 0, forexPct: 0.0, portalNote: '0% forex markup abroad + 10% off on ixigo flights/trains', bestFor: 'International spends (0% forex)' },
];

/** Default INR exchange rates (user can edit per trip). */
export const FX_TO_INR = { INR: 1, USD: 88, EUR: 95, GBP: 112, AED: 24, SGD: 65, THB: 2.55, JPY: 0.58, VND: 0.0035, MYR: 20 };

/** Match a user's Artha accounts/cards against TRAVEL_CARDS (+ custom per-card overrides) and check spend unlock + forex cost. */
export function optimiseTravelCards({ accounts = [], transactions = [], foreignBudgetInr = 100000, overrides = {}, todayIso = new Date().toISOString().slice(0, 10) } = {}) {
  const cards = (accounts || []).filter((a) => a && (a.type === 'credit_card' || a.type === 'credit'));
  const qtrCutoff = new Date(Date.parse(`${todayIso}T00:00:00Z`) - 90 * 86400000).toISOString().slice(0, 10);
  const spendByAcc = {};
  for (const t of transactions || []) {
    if (t && t.type === 'expense' && t.account_id && t.date >= qtrCutoff) spendByAcc[t.account_id] = (spendByAcc[t.account_id] || 0) + (Number(t.amount) || 0);
  }
  const matched = cards.map((acc) => {
    const known = TRAVEL_CARDS.find((c) => c.match.test(`${acc.name || ''} ${acc.institution || ''}`));
    const custom = (overrides || {})[acc.id] || null;
    const base = known || {
      id: acc.id, name: acc.name, domesticLoungesYr: 0, intlLoungesYr: 0, spendReqQtr: 0, forexPct: 3.5,
      portalNote: 'Unrecognised card — tap “Set perks” once to add its lounges & forex %', bestFor: 'Custom card',
    };
    const ref = custom ? {
      ...base,
      domesticLoungesYr: Number(custom.domesticLoungesYr) || 0,
      intlLoungesYr: Number(custom.intlLoungesYr) || 0,
      spendReqQtr: Number(custom.spendReqQtr) || 0,
      forexPct: Number(custom.forexPct) >= 0 ? Number(custom.forexPct) : base.forexPct,
      portalNote: custom.portalNote || 'Custom perks saved by you',
    } : base;
    const qtrSpend = r0(spendByAcc[acc.id] || 0);
    const loungeUnlocked = ref.domesticLoungesYr > 0 && (ref.spendReqQtr === 0 || qtrSpend >= ref.spendReqQtr);
    const forexFeeInr = r0(foreignBudgetInr * (ref.forexPct / 100) * 1.18); // includes 18% GST on forex markup
    return {
      accountId: acc.id, accountName: acc.name, ...ref, qtrSpend, loungeUnlocked,
      spendShortfall: Math.max(0, ref.spendReqQtr - qtrSpend), forexFeeInr,
      unrecognised: !known && !custom, customized: !!custom,
    };
  });
  matched.sort((a, b) => a.forexFeeInr - b.forexFeeInr);
  const zeroForexSave = matched.length ? matched[0].forexFeeInr : r0(foreignBudgetInr * 0.035 * 1.18);
  return {
    cards: matched,
    bestLounge: matched.find((c) => c.loungeUnlocked) || matched.find((c) => c.domesticLoungesYr > 0) || null,
    bestForex: matched[0] || null,
    zeroForexSavings: zeroForexSave,
  };
}

/** Auto-match Artha Money transactions that fall inside a trip's [startDate, endDate] (plus any manual trip expenses). */
export function tripSpendSummary(trip, transactions = []) {
  if (!trip) return { budget: 0, spent: 0, remaining: 0, pct: 0, matchedTx: [], byCategory: {} };
  const matchedTx = (transactions || []).filter((t) => {
    if (!t || t.type !== 'expense' || !t.date) return false;
    if (trip.startDate && t.date < trip.startDate) return false;
    if (trip.endDate && t.date > trip.endDate) return false;
    return true;
  });
  const manual = trip.expenses || [];
  const autoSum = matchedTx.reduce((a, t) => a + (Number(t.amount) || 0), 0);
  const manualSum = manual.reduce((a, e) => a + (Number(e.amountInr ?? e.amount) || 0), 0);
  const spent = r0(autoSum + manualSum);
  const budget = Math.max(0, r0(trip.budget || 0));
  const byCategory = {};
  for (const e of manual) byCategory[e.category || 'Other'] = r0((byCategory[e.category || 'Other'] || 0) + (Number(e.amountInr ?? e.amount) || 0));
  if (autoSum > 0) byCategory['Card / UPI on trip'] = r0((byCategory['Card / UPI on trip'] || 0) + autoSum);
  return {
    budget,
    spent,
    remaining: r0(budget - spent),
    pct: budget > 0 ? Math.min(1.5, spent / budget) : 0,
    matchedTx,
    byCategory,
  };
}

export function convertFx(amount, from = 'USD', to = 'INR', rates = FX_TO_INR) {
  const a = Number(amount) || 0;
  const rFrom = Number(rates[from]) || 1;
  const rTo = Number(rates[to]) || 1;
  return r2((a * rFrom) / rTo);
}
