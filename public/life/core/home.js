// Artha Home & Vehicle — fuel mileage (km/L & ₹/km), petrol-pump transaction detector, service/PUC due tracker
// and utility bill spike detector. Pure.
const r0 = (n) => Math.round(Number(n) || 0);
const r1 = (n) => Math.round((Number(n) || 0) * 10) / 10;
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

const FUEL_RE = /indian\s*oil|iocl|hpcl|hindustan\s*petro|bpcl|bharat\s*petro|shell\s*(india|fuel|petrol)|nayara|jio[\s-]*bp|petrol|fuel|fastag/i;
const UTILITY_RE = {
  electricity: /bescom|tata\s*power|adani\s*elec|mseb|mahavitaran|tneb|bses|electricity|power\s*bill/i,
  broadband: /act\s*fibernet|airtel\s*(xstream|broadband|fiber)|jio\s*fiber|hathway|excitel|broadband|wifi/i,
  gas: /indane|bharat\s*gas|hp\s*gas|igl|mgl|piped\s*gas|lpg/i,
  society: /mygate|nobrokerhood|adda|society|maintenance/i,
};

/** Compute real tank-to-tank km/L mileage, cost per km and total fuel spend for a vehicle's fill logs. */
export function vehicleStats(fuelLogs = []) {
  const sorted = [...(fuelLogs || [])].filter((x) => x && Number(x.odometer) > 0 && Number(x.litres) > 0)
    .sort((a, b) => Number(a.odometer) - Number(b.odometer));
  const totalCost = r0(sorted.reduce((a, x) => a + (Number(x.amount) || 0), 0));
  const totalLitres = r1(sorted.reduce((a, x) => a + (Number(x.litres) || 0), 0));
  if (sorted.length < 2) {
    return { avgKmPerL: null, lastKmPerL: null, costPerKm: null, totalKm: 0, totalCost, totalLitres, legs: [] };
  }
  const legs = [];
  for (let i = 1; i < sorted.length; i++) {
    const km = Number(sorted[i].odometer) - Number(sorted[i - 1].odometer);
    const l = Number(sorted[i].litres);
    if (km > 0 && l > 0) {
      legs.push({ date: sorted[i].date, km, litres: l, amount: Number(sorted[i].amount) || 0, kmPerL: r1(km / l), costPerKm: r2((Number(sorted[i].amount) || 0) / km) });
    }
  }
  const totalKm = legs.reduce((a, x) => a + x.km, 0);
  const legLitres = legs.reduce((a, x) => a + x.litres, 0);
  const legCost = legs.reduce((a, x) => a + x.amount, 0);
  return {
    avgKmPerL: legLitres > 0 ? r1(totalKm / legLitres) : null,
    lastKmPerL: legs.length ? legs[legs.length - 1].kmPerL : null,
    costPerKm: totalKm > 0 ? r2(legCost / totalKm) : null,
    totalKm: r0(totalKm),
    totalCost,
    totalLitres,
    legs,
  };
}

/** Spot petrol-pump / FASTag expenses in Artha Money (plus user-taught custom stations) not yet in fuel log. */
export function detectFuelTransactions(transactions = [], existingLogs = [], customFuelMerchants = []) {
  const used = new Set((existingLogs || []).map((l) => l.txId).filter(Boolean));
  const custom = (customFuelMerchants || []).map((s) => String(s || '').toLowerCase().trim()).filter(Boolean);
  return (transactions || [])
    .filter((t) => {
      if (!t || t.type !== 'expense' || used.has(t.id)) return false;
      const hay = `${t.merchant || ''} ${t.note || t.notes || ''}`;
      if (FUEL_RE.test(hay)) return true;
      const low = hay.toLowerCase();
      return custom.some((c) => low.includes(c));
    })
    .slice(0, 10)
    .map((t) => ({ txId: t.id, date: t.date, station: t.merchant, amount: r0(t.amount), estLitres: r1((Number(t.amount) || 0) / 103) }));
}

/**
 * Group utility bills by type & month, flagging spikes ≥ 25% above the 3-month average (e.g. summer AC bill).
 * customUtilities: { [merchantKeywordLower]: 'electricity'|'broadband'|'gas'|'society' }
 */
export function utilityTrends(bills = [], transactions = [], customUtilities = {}) {
  const manualByKind = {};
  for (const b of bills || []) {
    if (!b || !b.kind || !b.month) continue;
    const m = (manualByKind[b.kind] = manualByKind[b.kind] || {});
    m[b.month] = r0((m[b.month] || 0) + (Number(b.amount) || 0));
  }
  const moneyByKind = {};
  const customEntries = Object.entries(customUtilities || {}).filter(([k, v]) => k && v);
  for (const t of transactions || []) {
    if (!t || t.type !== 'expense' || !t.date) continue;
    const text = `${t.merchant || ''} ${t.note || t.notes || ''}`;
    let matchedKind = null;
    for (const [kind, re] of Object.entries(UTILITY_RE)) {
      if (re.test(text)) { matchedKind = kind; break; }
    }
    if (!matchedKind && customEntries.length) {
      const low = text.toLowerCase();
      const hit = customEntries.find(([kw]) => low.includes(kw.toLowerCase()));
      if (hit) matchedKind = hit[1];
    }
    if (matchedKind) {
      const m = (moneyByKind[matchedKind] = moneyByKind[matchedKind] || {});
      const mo = t.date.slice(0, 7);
      m[mo] = r0((m[mo] || 0) + (Number(t.amount) || 0));
    }
  }
  // Prefer Money transactions for any (kind, month) they cover, so seeded/saved rows never double-count the same bill.
  const kinds = new Set([...Object.keys(manualByKind), ...Object.keys(moneyByKind)]);
  const byKind = {};
  for (const kind of kinds) {
    byKind[kind] = { ...(manualByKind[kind] || {}), ...(moneyByKind[kind] || {}) };
  }
  const out = [];
  for (const [kind, monthsMap] of Object.entries(byKind)) {
    const months = Object.entries(monthsMap).sort((a, b) => a[0].localeCompare(b[0]));
    if (!months.length) continue;
    const latest = months[months.length - 1];
    const prev = months.slice(0, -1).slice(-3);
    const avgPrev = prev.length ? r0(prev.reduce((a, x) => a + x[1], 0) / prev.length) : latest[1];
    const deltaPct = avgPrev > 0 ? (latest[1] - avgPrev) / avgPrev : 0;
    out.push({ kind, latestMonth: latest[0], latestAmount: latest[1], avgPrev, deltaPct, spike: prev.length > 0 && deltaPct >= 0.25, series: months.slice(-6) });
  }
  return out;
}
