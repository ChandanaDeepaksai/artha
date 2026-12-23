// Performance statistics for closed trades. Pure.

/** Where a trade without an author came from, in words. */
export const sourceLabel = (source) => ({ manual: 'Manual', strategy: 'Quant lab' }[source] || source);

export function tradeStats(plans, { startEquity = 0 } = {}) {
  const closed = plans.filter((p) => p.status === 'closed' || (p.status === 'cancelled' && p.realized_pnl)).sort((a, b) => String(a.closed_at).localeCompare(String(b.closed_at)));
  const pnl = closed.map((p) => Number(p.realized_pnl) || 0);
  const wins = pnl.filter((x) => x > 0);
  const losses = pnl.filter((x) => x < 0);
  const grossProfit = wins.reduce((a, b) => a + b, 0);
  const grossLoss = -losses.reduce((a, b) => a + b, 0);
  const rs = closed.map((p) => (p.risk_usd > 0 ? (Number(p.realized_pnl) || 0) / p.risk_usd : null)).filter((x) => x != null);
  let peak = startEquity;
  let eq = startEquity;
  let maxDd = 0;
  const curve = [];
  for (const p of closed) {
    eq += Number(p.realized_pnl) || 0;
    peak = Math.max(peak, eq);
    maxDd = Math.max(maxDd, peak > 0 ? (peak - eq) / peak : 0);
    curve.push({ time: p.closed_at, equity: eq });
  }
  const group = (key) => {
    const m = {};
    for (const p of closed) {
      const k = (typeof key === 'function' ? key(p) : p[key]) || '—';
      const g = m[k] || (m[k] = { trades: 0, wins: 0, pnl: 0 });
      g.trades += 1;
      g.pnl += Number(p.realized_pnl) || 0;
      if ((Number(p.realized_pnl) || 0) > 0) g.wins += 1;
    }
    for (const g of Object.values(m)) g.winRate = g.trades ? g.wins / g.trades : 0;
    return m;
  };
  return {
    trades: closed.length,
    wins: wins.length,
    losses: losses.length,
    winRate: closed.length ? wins.length / closed.length : 0,
    totalPnl: grossProfit - grossLoss,
    grossProfit,
    grossLoss,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    avgWin: wins.length ? grossProfit / wins.length : 0,
    avgLoss: losses.length ? grossLoss / losses.length : 0,
    expectancy: closed.length ? (grossProfit - grossLoss) / closed.length : 0,
    avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null,
    best: pnl.length ? Math.max(...pnl) : 0,
    worst: pnl.length ? Math.min(...pnl) : 0,
    maxDrawdown: maxDd,
    curve,
    bySource: group((p) => (p.author ? `@${p.author}` : sourceLabel(p.source))),
    byAsset: group('asset'),
    bySide: group('side'),
  };
}

/** Daily realized P&L map { 'YYYY-MM-DD': pnl } */
export function dailyPnl(plans) {
  const m = {};
  for (const p of plans) {
    for (const f of p.fills || []) {
      if (f.pnl == null && !f.fee) continue;
      const d = String(f.at || p.closed_at || p.updated_at).slice(0, 10);
      m[d] = (m[d] || 0) + (Number(f.pnl) || 0) - (f.type === 'entry' ? Number(f.fee) || 0 : 0);
    }
  }
  return m;
}

// ------------------------------------------------------------------ when (and how long) you trade best
const WEEKDAYS = [['Mon', 'Monday'], ['Tue', 'Tuesday'], ['Wed', 'Wednesday'], ['Thu', 'Thursday'], ['Fri', 'Friday'], ['Sat', 'Saturday'], ['Sun', 'Sunday']];
const SESSIONS = ['00–04', '04–08', '08–12', '12–16', '16–20', '20–24'];
const HOLDS = [[0, 1, '< 1 h'], [1, 4, '1–4 h'], [4, 24, '4–24 h'], [24, 72, '1–3 d'], [72, Infinity, '3 d +']];
const localParts = (ms) => { const d = new Date(ms); return { day: (d.getDay() + 6) % 7, hour: d.getHours() }; };
const usdSigned = (v) => `${v >= 0 ? '+' : '−'}$${Math.abs(v).toFixed(2)}`;

/**
 * P&L of closed trades by weekday and time of day of the entry (local time), by holding time, plus
 * win/loss streaks and a few plain-English take-aways. `local(ms)` → { day: 0 = Monday … 6, hour } (injectable for tests).
 */
export function timingStats(plans, { local = localParts, minTrades = 3 } = {}) {
  const closed = (plans || []).filter((p) => p.status === 'closed' || (p.status === 'cancelled' && p.realized_pnl))
    .sort((a, b) => String(a.closed_at).localeCompare(String(b.closed_at)));
  const blank = (label, name) => ({ label, name: name || label, trades: 0, wins: 0, pnl: 0, winRate: 0 });
  const byDay = WEEKDAYS.map(([l, n]) => blank(l, n));
  const bySession = SESSIONS.map((l) => blank(l));
  const byHold = HOLDS.map(([, , l]) => blank(l));
  const add = (g, pnl) => { g.trades += 1; g.pnl += pnl; if (pnl > 0) g.wins += 1; };
  let run = 0;
  let last = 0;
  let longestWin = 0;
  let longestLoss = 0;
  for (const p of closed) {
    const pnl = Number(p.realized_pnl) || 0;
    const t0 = Date.parse(p.opened_at || p.created_at);
    const t1 = Date.parse(p.closed_at);
    if (Number.isFinite(t0)) {
      const { day, hour } = local(t0);
      if (byDay[day]) add(byDay[day], pnl);
      add(bySession[Math.min(5, Math.max(0, Math.floor(hour / 4)))], pnl);
      if (Number.isFinite(t1) && t1 >= t0) {
        const h = (t1 - t0) / 36e5;
        add(byHold[HOLDS.findIndex(([a, b]) => h >= a && h < b)], pnl);
      }
    }
    const sign = pnl > 0 ? 1 : pnl < 0 ? -1 : 0;
    if (!sign) continue; // break-even neither extends nor breaks a streak
    run = sign === last ? run + 1 : 1;
    last = sign;
    if (sign > 0) longestWin = Math.max(longestWin, run);
    else longestLoss = Math.max(longestLoss, run);
  }
  const all = [...byDay, ...bySession, ...byHold];
  for (const g of all) { g.pnl = Math.round(g.pnl * 100) / 100; g.winRate = g.trades ? g.wins / g.trades : 0; }
  const enough = (list) => list.filter((g) => g.trades >= minTrades);
  const best = (list) => enough(list).sort((a, b) => b.pnl - a.pnl)[0];
  const worst = (list) => enough(list).sort((a, b) => a.pnl - b.pnl)[0];
  const notes = [];
  const bs = best(bySession);
  const ws = worst(bySession);
  const wd = worst(byDay);
  const bh = best(byHold);
  const wh = worst(byHold);
  if (bs && bs.pnl > 0) notes.push(`Your best entries come ${bs.label} (local time): ${usdSigned(bs.pnl)} over ${bs.trades} trades.`);
  if (ws && ws.pnl < 0 && ws !== bs) notes.push(`Trades opened ${ws.label} lose on balance (${usdSigned(ws.pnl)}) — consider sitting that window out.`);
  if (wd && wd.pnl < 0) notes.push(`${wd.name} is your weakest day: ${usdSigned(wd.pnl)} with ${Math.round(wd.winRate * 100)}% winners.`);
  if (wh && wh.pnl < 0 && bh && bh !== wh && bh.pnl > 0) notes.push(`Holding ${wh.label} has cost ${usdSigned(wh.pnl)}; your sweet spot is ${bh.label}.`);
  if (longestLoss >= 4) notes.push(`Longest losing streak: ${longestLoss} trades — the daily loss limit is what keeps a streak like that small.`);
  return { trades: closed.length, byDay, bySession, byHold, streaks: { current: last ? { kind: last > 0 ? 'win' : 'loss', count: run } : null, longestWin, longestLoss }, notes };
}
