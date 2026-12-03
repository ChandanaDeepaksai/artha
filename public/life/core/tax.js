// Artha Tax — Indian FY 2025-26 / 2026-27 income tax, capital gains (STCG/LTCG), crypto VDA (115BBH/194S),
// Old vs New Regime comparison, HRA exemption, tax-loss harvesting and Advance Tax schedule. Pure.
// Section numbers follow the Income-tax Act, 1961 (the Income-tax Act, 2025 renumbers them from FY 2026-27 with the
// same slabs, rebate and limits).
import { marketFor } from '../../trade/js/core/markets.js';

const r0 = (n) => Math.round(Number(n) || 0);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Number(v) || 0));

function slabTax(taxable, slabs) {
  let tax = 0;
  let prev = 0;
  for (const [upto, rate] of slabs) {
    if (taxable <= prev) break;
    const slice = Math.min(taxable, upto) - prev;
    tax += slice * rate;
    prev = upto;
  }
  return r0(tax);
}

/** HRA exemption = min(actual HRA, rent paid - 10% basic, 50% basic in metro or 40% non-metro). */
export function hraExemption({ basic = 0, hraReceived = 0, rentPaid = 0, metro = true } = {}) {
  if (!(basic > 0 && hraReceived > 0 && rentPaid > 0)) return 0;
  return r0(Math.max(0, Math.min(hraReceived, rentPaid - 0.1 * basic, (metro ? 0.5 : 0.4) * basic)));
}

/**
 * Crypto / Virtual Digital Assets (Section 115BBH + 194S):
 * 30% flat tax on each profitable trade; crypto losses CANNOT be set off against crypto gains or other income.
 * 1% TDS applies to transfer consideration — estimated from the trade's notional: contracts × contract value
 * (Delta: 0.001 BTC, 0.01 ETH per contract) × fill price. Exchanges usually don't deduct it on futures; check your AIS.
 */
export function vdaTax(closedPlans = [], fxUsdInr = 88) {
  const fx = Number(fxUsdInr) || 88;
  let grossGainsInr = 0;
  let grossLossesInr = 0;
  let winningTrades = 0;
  let losingTrades = 0;
  let turnoverInr = 0;
  for (const p of closedPlans || []) {
    if (!p || (p.status !== 'closed' && !(p.status === 'cancelled' && Number(p.realized_pnl)))) continue;
    const pnlInr = (Number(p.realized_pnl) || 0) * fx;
    const m = marketFor(p.asset || p.product_symbol);
    const contractValue = Number(p.contract_value) || (m ? m.contractValue : 1);
    const notional = Math.abs((Number(p.size_contracts) || 0) * contractValue * (Number(p.entry_fill) || 0)) * fx;
    turnoverInr += notional;
    if (pnlInr > 0) { grossGainsInr += pnlInr; winningTrades += 1; }
    else if (pnlInr < 0) { grossLossesInr += Math.abs(pnlInr); losingTrades += 1; }
  }
  const taxableGains = r0(grossGainsInr);
  const taxBeforeCess = r0(taxableGains * 0.3);
  const tdsEstimate = r0(turnoverInr * 0.01);
  return {
    taxableGains,
    disallowedLosses: r0(grossLossesInr),
    netPnlInr: r0(grossGainsInr - grossLossesInr),
    winningTrades,
    losingTrades,
    taxBeforeCess,
    tdsEstimate,
  };
}

/**
 * Equity Capital Gains (post-Finance Act 2024 Indian rules):
 * - STCG (Section 111A, held ≤12 months): 20%
 * - LTCG (Section 112A, held >12 months): 12.5% on gains above ₹1,25,000 exemption.
 */
export function capitalGainsTax({ stcg = 0, ltcg = 0 } = {}) {
  const s = Math.max(0, Number(stcg) || 0);
  const l = Math.max(0, Number(ltcg) || 0);
  const ltcgExemption = Math.min(l, 125000);
  const ltcgTaxable = Math.max(0, l - 125000);
  const stcgTax = r0(s * 0.2);
  const ltcgTax = r0(ltcgTaxable * 0.125);
  return { stcg: r0(s), ltcg: r0(l), ltcgExemption: r0(ltcgExemption), ltcgTaxable: r0(ltcgTaxable), stcgTax, ltcgTax, totalBeforeCess: stcgTax + ltcgTax };
}

function surchargeRate(totalIncome, isNew) {
  if (totalIncome <= 5000000) return 0;
  if (totalIncome <= 10000000) return 0.1;
  if (totalIncome <= 20000000) return 0.15;
  if (totalIncome <= 50000000) return 0.25;
  return isNew ? 0.25 : 0.37;
}

/**
 * Tax on special-rate income for one regime. Residents may use any unused basic exemption (₹4L New / ₹2.5L Old)
 * against STCG u/s 111A and then LTCG u/s 112A (provisos to 111A(1) and 112A(4)); applied to the 20% STCG first,
 * which is the taxpayer-favourable order. VDA gains get no such adjustment (115BBH).
 */
function specialRateTax(normalTaxable, basicLimit, stcg, ltcg, vdaGains) {
  let shortfall = Math.max(0, basicLimit - normalTaxable);
  const stcgTaxed = Math.max(0, stcg - shortfall);
  shortfall = Math.max(0, shortfall - stcg);
  const ltcgTaxed = Math.max(0, ltcg - 125000 - shortfall);
  const equity = r0(stcgTaxed * 0.2) + r0(ltcgTaxed * 0.125);
  const vda = r0(vdaGains * 0.3);
  return { equity, vda, total: equity + vda };
}

/** Surcharge on total income; the rate on STCG 111A / LTCG 112A tax is capped at 15%. */
function surchargeFor(totalIncome, isNew, slabPart, special) {
  const rate = surchargeRate(totalIncome, isNew);
  return r0(slabPart * rate + special.equity * Math.min(rate, 0.15) + special.vda * rate);
}

/**
 * Full Old vs New Regime comparison (FY 2025-26 / FY 2026-27 Indian slabs, resident individual below 60).
 * New Regime (Budget 2025): std ded ₹75,000; 0-4L 0%, 4-8L 5%, 8-12L 10%, 12-16L 15%, 16-20L 20%, 20-24L 25%, >24L 30%.
 * Sec 87A: eligibility is tested on TOTAL income including STCG/LTCG/VDA (₹12L New, ₹5L Old); the rebate (₹60,000 /
 * ₹12,500, with marginal relief just above ₹12L in the New Regime) only offsets tax on normal slab income, never the
 * special-rate tax. Special-rate incomes (STCG, LTCG, VDA) are taxed at their statutory rates on top of slab tax.
 * Not modelled: surcharge marginal relief, ₹10 rounding (288A/288B), senior-citizen slabs.
 */
export function compareRegimes(input = {}) {
  const salary = Math.max(0, Number(input.salary) || 0);
  const otherIncome = Math.max(0, Number(input.otherIncome) || 0); // FD/savings interest, dividends, freelance
  const grossNormal = salary + otherIncome;
  const cg = capitalGainsTax({ stcg: input.stcg, ltcg: input.ltcg });
  const vdaGains = Math.max(0, Number(input.vdaGains) || 0);
  const vdaBaseTax = r0(vdaGains * 0.3);
  const specialIncome = cg.stcg + cg.ltcg + vdaGains;
  const totalGross = grossNormal + specialIncome;
  const basic = Number(input.basic) || salary * 0.4;
  const employerNps = Math.max(0, Number(input.employerNps) || 0); // 80CCD(2): 14% of basic (New) / 10% (Old)

  // --- New Regime (FY 2025-26 / 2026-27) ---
  const newStdDed = salary > 0 ? Math.min(salary, 75000) : 0;
  const newNpsEmployer = Math.min(employerNps, Math.max(0, basic * 0.14));
  const newTaxable = Math.max(0, r0(grossNormal - newStdDed - newNpsEmployer));
  const newTotalIncome = newTaxable + specialIncome;
  const NEW_SLABS = [
    [400000, 0], [800000, 0.05], [1200000, 0.1], [1600000, 0.15], [2000000, 0.2], [2400000, 0.25], [Infinity, 0.3],
  ];
  const newSpecial = specialRateTax(newTaxable, 400000, cg.stcg, cg.ltcg, vdaGains);
  let newSlab = slabTax(newTaxable, NEW_SLABS);
  let newRebate = 0;
  if (newTotalIncome <= 1200000) {
    newRebate = Math.min(newSlab, 60000);
  } else if (newSlab + newSpecial.total > newTotalIncome - 1200000) {
    // Section 87A marginal relief just above ₹12L: tax can't exceed the income above ₹12L (relief only from slab tax)
    newRebate = Math.min(newSlab, newSlab + newSpecial.total - (newTotalIncome - 1200000));
  }
  newSlab = Math.max(0, newSlab - newRebate);
  const newBase = newSlab + newSpecial.total;
  const newSurcharge = surchargeFor(newTotalIncome, true, newSlab, newSpecial);
  const newCess = r0((newBase + newSurcharge) * 0.04);
  const newTotal = newBase + newSurcharge + newCess;

  // --- Old Regime ---
  const oldStdDed = salary > 0 ? Math.min(salary, 50000) : 0;
  const hra = hraExemption({
    basic,
    hraReceived: Number(input.hraReceived) || 0,
    rentPaid: Number(input.rentPaid) || 0,
    metro: input.metro !== false,
  });
  const sec80c = clamp(input.sec80c || 0, 0, 150000);
  const sec80ccd1b = clamp(input.sec80ccd1b || 0, 0, 50000);
  const sec80ccd2 = Math.min(employerNps, Math.max(0, basic * 0.1));
  const sec80d = clamp(input.sec80d || 0, 0, 100000); // self (25k/50k) + parents (25k/50k)
  const homeLoanInt = clamp(input.homeLoanInterest || 0, 0, 200000);
  const sec80tta = clamp(input.savingsInterest || 0, 0, Math.min(10000, otherIncome)); // only interest you declared
  const oldDeductions = r0(oldStdDed + hra + sec80c + sec80ccd1b + sec80ccd2 + sec80d + homeLoanInt + sec80tta);
  const oldTaxable = Math.max(0, r0(grossNormal - oldDeductions));
  const oldTotalIncome = oldTaxable + specialIncome;
  const OLD_SLABS = [[250000, 0], [500000, 0.05], [1000000, 0.2], [Infinity, 0.3]];
  const oldSpecial = specialRateTax(oldTaxable, 250000, cg.stcg, cg.ltcg, vdaGains);
  let oldSlab = slabTax(oldTaxable, OLD_SLABS);
  let oldRebate = 0;
  if (oldTotalIncome <= 500000) {
    oldRebate = Math.min(oldSlab, 12500);
    oldSlab = Math.max(0, oldSlab - oldRebate);
  }
  const oldBase = oldSlab + oldSpecial.total;
  const oldSurcharge = surchargeFor(oldTotalIncome, false, oldSlab, oldSpecial);
  const oldCess = r0((oldBase + oldSurcharge) * 0.04);
  const oldTotal = oldBase + oldSurcharge + oldCess;

  const recommended = newTotal <= oldTotal ? 'new' : 'old';
  const savings = Math.abs(oldTotal - newTotal);
  const tdsPaid = Math.max(0, r0(input.tdsPaid || 0));
  const bestTotal = Math.min(newTotal, oldTotal);

  return {
    recommended,
    savings,
    cg,
    vda: { gains: r0(vdaGains), taxBeforeCess: vdaBaseTax },
    newRegime: {
      deductions: r0(newStdDed + newNpsEmployer),
      taxableNormal: newTaxable,
      totalIncome: newTotalIncome,
      slabTax: newSlab,
      rebate: newRebate,
      specialTax: newSpecial.total,
      surcharge: newSurcharge,
      cess: newCess,
      totalTax: newTotal,
      effectiveRate: totalGross > 0 ? newTotal / totalGross : 0,
    },
    oldRegime: {
      deductions: oldDeductions,
      breakdown: { stdDed: oldStdDed, hra, sec80c, sec80ccd1b, sec80ccd2, sec80d, homeLoanInt, sec80tta },
      taxableNormal: oldTaxable,
      totalIncome: oldTotalIncome,
      slabTax: oldSlab,
      rebate: oldRebate,
      specialTax: oldSpecial.total,
      surcharge: oldSurcharge,
      cess: oldCess,
      totalTax: oldTotal,
      effectiveRate: totalGross > 0 ? oldTotal / totalGross : 0,
    },
    tdsPaid,
    balanceDue: r0(bestTotal - tdsPaid),
  };
}

/**
 * Tax-loss harvesting & ₹1.25L LTCG exemption opportunities from stock broker holdings.
 */
export function harvestingIdeas(holdings = [], realizedStcg = 0, realizedLtcg = 0) {
  const losers = [];
  const gainers = [];
  for (const h of holdings || []) {
    const qty = Number(h.qty) || 0;
    const avg = Number(h.avg) || 0;
    const ltp = Number(h.ltp ?? h.price ?? h.avg) || 0;
    if (!(qty > 0 && avg > 0 && ltp > 0)) continue;
    const pnl = r0((ltp - avg) * qty);
    if (pnl < -1000) losers.push({ symbol: h.symbol, name: h.name || h.symbol, qty, avg, ltp, unrealizedLoss: -pnl });
    else if (pnl > 2000) gainers.push({ symbol: h.symbol, name: h.name || h.symbol, qty, avg, ltp, unrealizedGain: pnl });
  }
  losers.sort((a, b) => b.unrealizedLoss - a.unrealizedLoss);
  gainers.sort((a, b) => b.unrealizedGain - a.unrealizedGain);
  const ltcgRoom = Math.max(0, 125000 - Math.max(0, Number(realizedLtcg) || 0));
  const totalHarvestableLoss = losers.reduce((a, x) => a + x.unrealizedLoss, 0);
  // Booked losses offset STCG first (taxed at 20%), then LTCG above the ₹1.25L exemption (taxed at 12.5%).
  const againstStcg = Math.min(totalHarvestableLoss, Math.max(0, Number(realizedStcg) || 0));
  const againstLtcg = Math.min(totalHarvestableLoss - againstStcg, Math.max(0, (Number(realizedLtcg) || 0) - 125000));
  const potentialTaxSaved = r0(againstStcg * 0.2 + againstLtcg * 0.125);
  return { losers: losers.slice(0, 8), gainers: gainers.slice(0, 8), ltcgRoom, totalHarvestableLoss, potentialTaxSaved };
}

/** Indian Advance Tax instalments (applies when net tax payable after TDS ≥ ₹10,000). */
export function advanceTaxSchedule(netTaxPayable, todayIso = new Date().toISOString().slice(0, 10)) {
  const payable = Math.max(0, r0(netTaxPayable));
  const y = Number(todayIso.slice(0, 4));
  const m = Number(todayIso.slice(5, 7));
  const fyStart = m >= 4 ? y : y - 1;
  const rows = [
    { id: 'q1', label: '15 Jun', date: `${fyStart}-06-15`, cumPct: 0.15 },
    { id: 'q2', label: '15 Sep', date: `${fyStart}-09-15`, cumPct: 0.45 },
    { id: 'q3', label: '15 Dec', date: `${fyStart}-12-15`, cumPct: 0.75 },
    { id: 'q4', label: '15 Mar', date: `${fyStart + 1}-03-15`, cumPct: 1.0 },
  ];
  let prev = 0;
  return {
    required: payable >= 10000,
    fyLabel: `FY ${fyStart}–${String((fyStart + 1) % 100).padStart(2, '0')}`,
    instalments: rows.map((row) => {
      const cumAmt = r0(payable * row.cumPct);
      const due = cumAmt - prev;
      prev = cumAmt;
      const status = todayIso > row.date ? 'past' : (Date.parse(row.date) - Date.parse(todayIso)) / 86400000 <= 30 ? 'soon' : 'upcoming';
      return { ...row, due, cumAmt, status };
    }),
  };
}

/**
 * Auto-detect salary, rent, 80C, 80D and NPS hints from Artha Money transactions (annualised from the monthly average).
 * Salary is read from Money's "Salary" category first — bank SMS name the employer ("Acme Technologies"), not "salary".
 */
export function detectFromTransactions(transactions = [], categories = []) {
  const salaryCats = new Set((categories || []).filter((c) => c && c.key === 'salary').map((c) => c.id));
  let salary = 0;
  let rent = 0;
  let sec80c = 0;
  let sec80d = 0;
  let nps = 0;
  const months = new Set();
  for (const t of transactions || []) {
    if (!t || !t.date) continue;
    months.add(t.date.slice(0, 7));
    const amt = Number(t.amount) || 0;
    const txt = `${t.merchant || ''} ${t.note || t.notes || ''}`.toLowerCase();
    if (t.type === 'income' && ((t.category_id && salaryCats.has(t.category_id)) || /salary|payroll|employer|stipend/.test(txt))) salary += amt;
    if (t.type === 'expense' && /\brent\b|nobroker|mygate.*rent|landlord/.test(txt)) rent += amt;
    // Investments are usually recorded as transfers; match whole words so "Licious" or "public" aren't LIC.
    if (t.type === 'expense' || t.type === 'transfer') {
      if (/\bppf\b|public provident|\belss\b|\blic\b|\bepf\b|tax saver/.test(txt)) sec80c += amt;
      if (/\bnps\b|national pension/.test(txt)) nps += amt;
    }
    if (t.type === 'expense' && /health insurance|hdfc ergo|star health|niva bupa|care health|acko health/.test(txt)) sec80d += amt;
  }
  const scale = months.size > 0 ? 12 / months.size : 1; // average month × 12 (also trims a 13-month window)
  return {
    monthsSeen: months.size,
    salaryAnnual: r0(salary * scale),
    rentAnnual: r0(rent * scale),
    sec80c: r0(Math.min(150000, sec80c * scale)),
    sec80d: r0(Math.min(100000, sec80d * scale)),
    nps: r0(Math.min(50000, nps * scale)),
  };
}

/**
 * Unused Old-Regime deduction headroom (80C ₹1.5L, 80CCD(1B) ₹50k, 80D ₹25k self + ₹25k parents below 60) and what
 * filling each would save — plus whether filling all of them would make the Old Regime beat the New one. Extra 80C
 * investments save nothing if you stay in the New Regime, so `wouldSwitch` is the number that matters.
 */
export function deductionHeadroom(input = {}) {
  const base = compareRegimes(input);
  const LIMITS = [
    { key: 'sec80c', label: '80C (PF, ELSS, PPF, LIC)', limit: 150000 },
    { key: 'sec80ccd1b', label: '80CCD(1B) NPS', limit: 50000 },
    { key: 'sec80d', label: '80D health insurance', limit: 50000 },
  ];
  const items = LIMITS.map((l) => {
    const used = Math.max(0, Number(input[l.key]) || 0);
    const room = Math.max(0, l.limit - used);
    const filled = room > 0 ? compareRegimes({ ...input, [l.key]: l.limit }).oldRegime.totalTax : base.oldRegime.totalTax;
    return { key: l.key, label: l.label, used: Math.min(used, l.limit), limit: l.limit, room, oldTaxSaved: Math.max(0, base.oldRegime.totalTax - filled) };
  });
  const allFilled = compareRegimes({ ...input, ...Object.fromEntries(items.map((x) => [x.key, Math.max(Number(input[x.key]) || 0, x.limit)])) });
  const oldIfFilled = allFilled.oldRegime.totalTax;
  return {
    items,
    totalRoom: items.reduce((a, x) => a + x.room, 0),
    oldNow: base.oldRegime.totalTax,
    oldIfFilled,
    newTotal: base.newRegime.totalTax,
    wouldSwitch: base.recommended === 'new' && oldIfFilled < base.newRegime.totalTax,
    gainVsBest: Math.max(0, Math.min(base.oldRegime.totalTax, base.newRegime.totalTax) - Math.min(oldIfFilled, base.newRegime.totalTax)),
  };
}
