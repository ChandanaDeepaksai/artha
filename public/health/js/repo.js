// Artha Health storage: your own Supabase tables (row-level security: only you can read your rows) when signed in,
// or this browser's localStorage in the demo. Both expose the same small interface to the store.
import { uuid } from '../../js/lib/util.js';

export const TABLES = {
  body: 'health_body', foods: 'health_food_logs', workouts: 'health_workouts', meds: 'health_meds',
  medLogs: 'health_med_logs', daily: 'health_daily', plans: 'health_plans',
};
// How far back each list is loaded (days).
const WINDOW = { body: 400, foods: 120, workouts: 365, medLogs: 120, daily: 180, plans: 14 };
const ORDER = { body: 'date', foods: 'date', workouts: 'date', medLogs: 'date', daily: 'date', plans: 'date' };

const isoDaysAgo = (n) => { const d = new Date(); d.setDate(d.getDate() - n); return d.toISOString().slice(0, 10); };

/** Signed in: Supabase (the user's own rows; user_id is filled in by the database). */
export function cloudRepo(sb) {
  const check = ({ data, error }) => {
    if (error) {
      const e = new Error(error.message || 'Database error');
      e.code = error.code;
      e.setup = /does not exist|schema cache|relation/i.test(String(error.message || ''));
      throw e;
    }
    return data;
  };
  async function list(key) {
    const build = () => {
      let q = sb.from(TABLES[key]).select('*');
      if (WINDOW[key]) q = q.gte(ORDER[key], isoDaysAgo(WINDOW[key]));
      return q.order(ORDER[key] || 'created_at', { ascending: true });
    };
    const out = [];
    for (let from = 0; ; from += 1000) {
      const page = check(await build().range(from, from + 999));
      out.push(...page);
      if (page.length < 1000) break;
    }
    return out;
  }
  return {
    mode: 'cloud',
    async load() {
      const prof = check(await sb.from('health_profile').select('data').maybeSingle());
      const [body, foods, workouts, meds, medLogs, daily, plans] = await Promise.all([
        list('body'), list('foods'), list('workouts'), check(await sb.from(TABLES.meds).select('*').order('created_at', { ascending: true })), list('medLogs'),
        list('daily'), list('plans'),
      ]);
      return { profile: (prof && prof.data) || {}, body, foods, workouts, meds, medLogs, daily, plans };
    },
    async saveProfile(data) {
      check(await sb.from('health_profile').upsert({ data, updated_at: new Date().toISOString() }, { onConflict: 'user_id' }));
    },
    async insert(key, rows) {
      return check(await sb.from(TABLES[key]).insert(rows).select());
    },
    async update(key, id, patch) {
      return check(await sb.from(TABLES[key]).update(patch).eq('id', id).select());
    },
    async remove(key, id) {
      check(await sb.from(TABLES[key]).delete().eq('id', id));
    },
    /** Insert-or-update on a unique key (e.g. body on user_id,date,source; daily on user_id,date). */
    async upsert(key, rows, onConflict) {
      return check(await sb.from(TABLES[key]).upsert(rows, { onConflict }).select());
    },
  };
}

/** Demo: the same rows in localStorage (nothing leaves the browser). */
export function localRepo(seed) {
  const KEY = 'artha.health.demo.v1';
  let db = null;
  try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { db = null; }
  if (!db || !db.version) {
    db = { version: 1, ...seed() };
    persist();
  }
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full or blocked */ }
  }
  const keyOf = (key, row, cols) => cols.map((c) => String(row[c] ?? '')).join('|');
  return {
    mode: 'demo',
    async load() {
      const { profile = {}, body = [], foods = [], workouts = [], meds = [], medLogs = [], daily = [], plans = [] } = db;
      return JSON.parse(JSON.stringify({ profile, body, foods, workouts, meds, medLogs, daily, plans }));
    },
    async saveProfile(data) { db.profile = data; persist(); },
    async insert(key, rows) {
      const list = (db[key] = db[key] || []);
      const out = rows.map((r) => ({ id: r.id || uuid(), created_at: new Date().toISOString(), ...r }));
      list.push(...out);
      persist();
      return out;
    },
    async update(key, id, patch) {
      const list = db[key] || [];
      const row = list.find((r) => r.id === id);
      if (row) Object.assign(row, patch);
      persist();
      return row ? [row] : [];
    },
    async remove(key, id) {
      db[key] = (db[key] || []).filter((r) => r.id !== id);
      persist();
    },
    async upsert(key, rows, onConflict) {
      const cols = String(onConflict || 'id').split(',').map((c) => c.trim()).filter((c) => c !== 'user_id');
      const list = (db[key] = db[key] || []);
      const out = [];
      for (const r of rows) {
        const existing = list.find((x) => keyOf(key, x, cols) === keyOf(key, r, cols));
        if (existing) { Object.assign(existing, r); out.push(existing); } else {
          const row = { id: r.id || uuid(), created_at: new Date().toISOString(), ...r };
          list.push(row);
          out.push(row);
        }
      }
      persist();
      return out;
    },
    reset() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
  };
}
