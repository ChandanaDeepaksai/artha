// Artha Tax — Indian FY 2025-26 / 2026-27 income tax, capital gains (STCG/LTCG), crypto VDA (115BBH/194S),
// Old vs New Regime comparison, HRA exemption, tax-loss harvesting and Advance Tax schedule. Pure.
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
 * 1% TDS applies to transfer consideration (estimated from notional/proceeds when available).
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
    const notional = Math.abs((Number(p.size_contracts) || 0) * (Number(p.entry_fill) || 0)) * fx;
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
 * Full Old vs New Regime comparison (FY 2025-26 / FY 2026-27 Indian slabs).
 * New Regime (Budget 2025): std ded ₹75,000; 0-4L 0%, 4-8L 5%, 8-12L 10%, 12-16L 15%, 16-20L 20%, 20-24L 25%, >24L 30%;
 * Sec 87A rebate makes slab tax ₹0 up to ₹12,00,000 taxable normal income (with marginal relief above ₹12L).
 * Special-rate incomes (STCG, LTCG, VDA) are taxed at their statutory rates on top of normal slab tax.
 */
export function compareRegimes(input = {}) {
  const salary = Math.max(0, Number(input.salary) || 0);
  const otherIncome = Math.max(0, Number(input.otherIncome) || 0); // FD/savings interest, dividends, freelance
  const grossNormal = salary + otherIncome;
  const cg = capitalGainsTax({ stcg: input.stcg, ltcg: input.ltcg });
  const vdaGains = Math.max(0, Number(input.vdaGains) || 0);
  const vdaBaseTax = r0(vdaGains * 0.3);
  const specialTax = cg.totalBeforeCess + vdaBaseTax;
  const totalGross = grossNormal + cg.stcg + cg.ltcg + vdaGains;

  // --- New Regime (FY 2025-26 / 2026-27) ---
  const newStdDed = salary > 0 ? Math.min(salary, 75000) : 0;
  const newNpsEmployer = clamp(input.employerNps || 0, 0, Math.max(0, salary * 0.14));
  const newTaxable = Math.max(0, r0(grossNormal - newStdDed - newNpsEmployer));
  const NEW_SLABS = [
    [400000, 0], [800000, 0.05], [1200000, 0.1], [1600000, 0.15], [2000000, 0.2], [2400000, 0.25], [Infinity, 0.3],
  ];
  let newSlab = slabTax(newTaxable, NEW_SLABS);
  let newRebate = 0;
  if (newTaxable <= 1200000) {
    newRebate = Math.min(newSlab, 60000);
    newSlab = Math.max(0, newSlab - newRebate);
  } else if (newTaxable > 1200000 && newSlab > newTaxable - 1200000) {
    // Section 87A marginal relief just above ₹12L
    const excess = newTaxable - 1200000;
    newRebate = newSlab - excess;
    newSlab = excess;
  }
  const newBase = newSlab + specialTax;
  const newSurcharge = r0(newBase * surchargeRate(totalGross, true));
  const newCess = r0((newBase + newSurcharge) * 0.04);
  const newTotal = newBase + newSurcharge + newCess;

  // --- Old Regime ---
  const oldStdDed = salary > 0 ? Math.min(salary, 50000) : 0;
  const hra = hraExemption({
    basic: Number(input.basic) || salary * 0.4,
    hraReceived: Number(input.hraReceived) || 0,
    rentPaid: Number(input.rentPaid) || 0,
    metro: input.metro !== false,
  });
  const sec80c = clamp(input.sec80c || 0, 0, 150000);
  const sec80ccd1b = clamp(input.sec80ccd1b || 0, 0, 50000);
  const sec80d = clamp(input.sec80d || 0, 0, 100000); // self (25k/50k) + parents (25k/50k)
  const homeLoanInt = clamp(input.homeLoanInterest || 0, 0, 200000);
  const sec80tta = clamp(input.savingsInterest || 0, 0, 10000);
  const oldDeductions = r0(oldStdDed + hra + sec80c + sec80ccd1b + sec80d + homeLoanInt + sec80tta);
  const oldTaxable = Math.max(0, r0(grossNormal - oldDeductions));
  const OLD_SLABS = [[250000, 0], [500000, 0.05], [1000000, 0.2], [Infinity, 0.3]];
  let oldSlab = slabTax(oldTaxable, OLD_SLABS);
  let oldRebate = 0;
  if (oldTaxable <= 500000) {
    oldRebate = Math.min(oldSlab, 12500);
    oldSlab = Math.max(0, oldSlab - oldRebate);
  }
  const oldBase = oldSlab + specialTax;
  const oldSurcharge = r0(oldBase * surchargeRate(totalGross, false));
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
      slabTax: newSlab,
      rebate: newRebate,
      specialTax,
      surcharge: newSurcharge,
      cess: newCess,
      totalTax: newTotal,
      effectiveRate: totalGross > 0 ? newTotal / totalGross : 0,
    },
    oldRegime: {
      deductions: oldDeductions,
      breakdown: { stdDed: oldStdDed, hra, sec80c, sec80ccd1b, sec80d, homeLoanInt, sec80tta },
      taxableNormal: oldTaxable,
      slabTax: oldSlab,
      rebate: oldRebate,
      specialTax,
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
  const potentialTaxSaved = r0(Math.min(totalHarvestableLoss, Math.max(0, realizedStcg) + Math.max(0, realizedLtcg - 125000)) * 0.2);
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

/** Auto-detect salary, rent, 80C, 80D and NPS hints from Artha Money transactions (annualised / FY sum). */
export function detectFromTransactions(transactions = []) {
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
    if (t.type === 'income' && /salary|payroll|employer|stipend/.test(txt)) salary += amt;
    if (t.type === 'expense') {
      if (/\brent\b|nobroker|mygate.*rent|landlord/.test(txt)) rent += amt;
      if (/ppf|elss|lic|epf|tax saver/.test(txt)) sec80c += amt;
      if (/health insurance|hdfc ergo|star health|niva bupa|care health|acko health/.test(txt)) sec80d += amt;
      if (/\bnps\b|national pension/.test(txt)) nps += amt;
    }
  }
  const scale = months.size > 0 && months.size < 12 ? 12 / months.size : 1;
  return {
    monthsSeen: months.size,
    salaryAnnual: r0(salary * scale),
    rentAnnual: r0(rent * scale),
    sec80c: r0(Math.min(150000, sec80c * scale)),
    sec80d: r0(Math.min(100000, sec80d * scale)),
    nps: r0(Math.min(50000, nps * scale)),
  };
}
