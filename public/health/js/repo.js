// Storage layer for Artha Health: Supabase tables or localStorage in demo mode.
const DEMO_KEY = 'artha_health_demo_v1';

function getClient() {
  return window.supabaseClient || null;
}

export function isDemo() {
  return new URLSearchParams(location.search).has('demo') || !getClient();
}

function readLocal() {
  try { return JSON.parse(localStorage.getItem(DEMO_KEY) || '{}'); } catch { return {}; }
}

function writeLocal(data) {
  try { localStorage.setItem(DEMO_KEY, JSON.stringify(data)); } catch {}
}

export async function loadAll(userId) {
  if (isDemo()) return { mode: 'demo', data: readLocal() };
  const sb = getClient();
  try {
    const [prof, wt, food, wk, meds, doses, daily, plans] = await Promise.all([
      sb.from('health_profile').select('*').eq('user_id', userId).maybeSingle(),
      sb.from('health_weight').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(90),
      sb.from('health_food_log').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(200),
      sb.from('health_workouts').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(60),
      sb.from('health_meds').select('*').eq('user_id', userId),
      sb.from('health_doses').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(120),
      sb.from('health_daily').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(60),
      sb.from('health_plans').select('*').eq('user_id', userId).order('date', { ascending: false }).limit(14),
    ]);
    if (prof.error && prof.error.code === '42P01') return { mode: 'not_setup' };
    return {
      mode: 'cloud',
      data: {
        profile: prof.data || null,
        weights: wt.data || [],
        foodLog: food.data || [],
        workouts: wk.data || [],
        meds: meds.data || [],
        doses: doses.data || [],
        daily: daily.data || [],
        plans: plans.data || [],
      },
    };
  } catch (e) {
    return { mode: 'error', error: e.message };
  }
}

export async function saveProfile(userId, profile) {
  if (isDemo()) {
    const d = readLocal();
    d.profile = profile;
    writeLocal(d);
    return profile;
  }
  const sb = getClient();
  const { data, error } = await sb.from('health_profile').upsert({ ...profile, user_id: userId }).select().single();
  if (error) throw error;
  return data;
}

export async function addRow(table, userId, row) {
  if (isDemo()) {
    const d = readLocal();
    d[table] = [row, ...(d[table] || [])];
    writeLocal(d);
    return row;
  }
  const sb = getClient();
  const { data, error } = await sb.from(table).insert({ ...row, user_id: userId }).select().single();
  if (error) throw error;
  return data;
}

export async function deleteRow(table, id) {
  if (isDemo()) {
    const d = readLocal();
    d[table] = (d[table] || []).filter((r) => r.id !== id);
    writeLocal(d);
    return;
  }
  const sb = getClient();
  await sb.from(table).delete().eq('id', id);
}
