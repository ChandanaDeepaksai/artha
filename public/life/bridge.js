// Cross-app data bridge: lets Split, Tax, Vault, Focus, Travel and Home read live data from
// Artha Money, Artha Trade and Artha Health — from localStorage in demo mode, or from your own
// RLS-protected Supabase tables when signed in. Read-only; never fails if another module isn't set up.
import { generateDemo } from '../js/core/demo-data.js';
import { todayStr } from '../js/lib/dates.js';
import { demoSeed as healthDemoSeed } from '../health/js/demo.js';
import { createDemoEngine } from '../trade/js/demo-engine.js';

const MONEY_KEY = 'artha.demo.v3';
const HEALTH_KEY = 'artha.health.demo.v1';

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}

/** Demo snapshot across Money, Trade and Health (generates deterministic sample data if you haven't opened them yet). */
export function loadDemoBridge() {
  let money = readJson(MONEY_KEY);
  if (!money || !Array.isArray(money.transactions)) {
    try { money = generateDemo(todayStr()); } catch { money = { accounts: [], categories: [], transactions: [], goals: [], bills: [], profile: {} }; }
  }
  let health = readJson(HEALTH_KEY);
  if (!health || !health.profile) {
    try { health = healthDemoSeed(); } catch { health = { profile: {}, body: [], foods: [], workouts: [], meds: [], medLogs: [], daily: [] }; }
  }
  let trade = { plans: [], settings: { fx_usd_inr: 88 } };
  try {
    const eng = createDemoEngine({ getPrices: () => ({ BTC: 59500, ETH: 1650, XRP: 0.94, SOL: 71 }), onUpdate: () => {}, toast: () => {} });
    const snap = eng.snapshot();
    trade = { plans: snap.plans || [], settings: snap.settings || { fx_usd_inr: 88 } };
  } catch { /* optional */ }
  return {
    money: {
      accounts: money.accounts || [],
      categories: money.categories || [],
      transactions: money.transactions || [],
      goals: money.goals || [],
      bills: money.bills || [],
      profile: money.profile || {},
    },
    trade,
    health: {
      profile: health.profile || {},
      body: health.body || [],
      foods: health.foods || [],
      workouts: health.workouts || [],
      meds: health.meds || [],
      medLogs: health.medLogs || [],
      daily: health.daily || [],
    },
  };
}

/** Signed-in bridge: reads your own rows from Supabase (tables that aren't installed yet quietly return empty). */
export async function loadCloudBridge(sb) {
  const safe = async (q, fallback) => {
    try {
      const { data, error } = await q;
      if (error || data == null) return fallback;
      return data;
    } catch { return fallback; }
  };
  const cutoff = new Date(Date.now() - 400 * 86400000).toISOString().slice(0, 10);
  const [accounts, categories, transactions, goals, bills, profileRow, tradePlans, tradeSettings, hProf, hBody, hFoods, hWorkouts, hMeds, hMedLogs, hDaily] = await Promise.all([
    safe(sb.from('accounts').select('*'), []),
    safe(sb.from('categories').select('*'), []),
    safe(sb.from('transactions').select('*').gte('date', cutoff).order('date', { ascending: false }).limit(2000), []),
    safe(sb.from('goals').select('*'), []),
    safe(sb.from('bills').select('*'), []),
    safe(sb.from('profiles').select('*').maybeSingle(), null),
    safe(sb.from('trade_plans').select('*').order('closed_at', { ascending: false }).limit(500), []),
    safe(sb.from('trade_settings').select('*').maybeSingle(), null),
    safe(sb.from('health_profile').select('data').maybeSingle(), null),
    safe(sb.from('health_body').select('*').gte('date', cutoff), []),
    safe(sb.from('health_food_logs').select('*').gte('date', cutoff).limit(1000), []),
    safe(sb.from('health_workouts').select('*').gte('date', cutoff), []),
    safe(sb.from('health_meds').select('*'), []),
    safe(sb.from('health_med_logs').select('*').gte('date', cutoff), []),
    safe(sb.from('health_daily').select('*').gte('date', cutoff), []),
  ]);
  return {
    money: { accounts, categories, transactions, goals, bills, profile: profileRow || {} },
    trade: { plans: tradePlans, settings: tradeSettings || { fx_usd_inr: 88 } },
    health: { profile: (hProf && hProf.data) || {}, body: hBody, foods: hFoods, workouts: hWorkouts, meds: hMeds, medLogs: hMedLogs, daily: hDaily },
  };
}
