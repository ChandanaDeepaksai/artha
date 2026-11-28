// Summary of Artha Trade (Delta Exchange) for the Portfolio page. Optional: when the trading
// tables don't exist yet it returns null and the card invites you to set the terminal up.
const DEMO_KEY = 'artha.trade.demo.v2';
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const pnlOf = (list) => list.reduce((a, p) => a + (Number(p.realized_pnl) || 0), 0);

function summarise({ mode, equity, unrealized, today, closed, open, fx, online, start, demo = false }) {
  const wins = closed.filter((p) => Number(p.realized_pnl) > 0).length;
  return {
    connected: true, demo, mode, equity: r2(equity), unrealized: r2(unrealized), today: r2(today),
    mtd: r2(pnlOf(closed)), trades: closed.length, winRate: closed.length ? wins / closed.length : null,
    open, fx: Number(fx) || 88, online, start: Number(start) || null,
  };
}

/** source: { mode: 'cloud' | 'demo', sb } */
export async function loadTradingSummary({ mode, sb } = {}) {
  const month = new Date();
  month.setDate(1);
  month.setHours(0, 0, 0, 0);
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const ms = month.toISOString();
  const ds = day.toISOString();
  if (mode === 'cloud' && sb) {
    const [set, st, closed, open] = await Promise.all([
      sb.from('trade_settings').select('mode,fx_usd_inr,paper_equity,paper_start_equity').maybeSingle(),
      sb.from('trade_state').select('equity,unrealized,realized_today,heartbeat_at').maybeSingle(),
      sb.from('trade_plans').select('realized_pnl,mode,closed_at').eq('status', 'closed').gte('closed_at', ms).limit(2000),
      sb.from('trade_plans').select('id,mode').eq('status', 'open').limit(100),
    ]);
    if (set.error) return null; // supabase/trade-schema.sql not run yet
    if (!set.data) return { connected: false };
    const m = set.data.mode || 'paper';
    const s = st.data || {};
    return summarise({
      mode: m,
      equity: s.equity != null ? s.equity : set.data.paper_equity,
      unrealized: s.unrealized,
      today: s.realized_today,
      closed: (closed.data || []).filter((p) => (p.mode || 'paper') === m),
      open: (open.data || []).filter((p) => (p.mode || 'paper') === m).length,
      fx: set.data.fx_usd_inr,
      online: !!(s.heartbeat_at && Date.now() - Date.parse(s.heartbeat_at) < 60000),
      start: set.data.paper_start_equity,
    });
  }
  // Demo: summarise the trading demo saved in this browser (after you've opened it once).
  try {
    const d = JSON.parse(localStorage.getItem(DEMO_KEY) || 'null');
    if (d && d.settings) {
      const plans = d.plans || [];
      return summarise({
        mode: 'paper', demo: true, equity: d.settings.paper_equity, unrealized: 0,
        today: pnlOf(plans.filter((p) => p.status === 'closed' && String(p.closed_at || '') >= ds)),
        closed: plans.filter((p) => p.status === 'closed' && String(p.closed_at || '') >= ms),
        open: plans.filter((p) => p.status === 'open').length,
        fx: d.settings.fx_usd_inr, online: true, start: d.settings.paper_start_equity,
      });
    }
  } catch { /* ignore */ }
  return { connected: false, demo: true };
}

export function usd(v, { sign = false, dp = 2 } = {}) {
  const n = Number(v) || 0;
  const body = `$${Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  if (n < 0) return `\u2212${body}`;
  return sign && n > 0 ? `+${body}` : body;
}
