// Artha Jobs storage: your own Supabase tables (row-level security: only you can read your rows) when signed in, or this
// browser's localStorage in the demo. Both offer the same small interface to the store.
import { uuid } from '../../js/lib/util.js';

export const TABLES = { jobs: 'job_posts', applications: 'job_applications', notices: 'job_notices', resumes: 'job_resumes', contacts: 'job_contacts' };
// Everything about a job except its long description, which is loaded when you open it.
const JOB_COLS = 'id,key,source,title,company,linkedin_id,url,method,apply_to,apply_url,facts,status,score,resume_id,decision,needs_review,note,posted_at,found_at,enriched_at,updated_at';
const DAYS = 120;

const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString();

export function cloudRepo(sb) {
  const check = ({ data, error }) => {
    if (!error) return data;
    const e = new Error(error.message || 'Database error');
    e.code = error.code;
    e.setup = /does not exist|schema cache|relation/i.test(String(error.message || '')) && !/violates/i.test(String(error.message));
    throw e;
  };
  /** All pages of a query (PostgREST returns at most 1,000 rows at a time). */
  async function all(build, cap = 5000) {
    const out = [];
    for (let from = 0; from < cap; from += 1000) {
      const page = check(await build().range(from, from + 999));
      out.push(...page);
      if (page.length < 1000) break;
    }
    return out;
  }
  return {
    mode: 'cloud',
    async load() {
      const set = check(await sb.from('job_settings').select('data,connector_hash,connector').maybeSingle());
      const [resumes, jobs, applications, notices, contacts] = await Promise.all([
        all(() => sb.from('job_resumes').select('*').order('created_at', { ascending: true })),
        all(() => sb.from('job_posts').select(JOB_COLS).or(`found_at.gte."${daysAgo(DAYS)}",status.in.(saved,applied)`).order('found_at', { ascending: false }), 3000),
        all(() => sb.from('job_applications').select('*').order('created_at', { ascending: false })),
        all(() => sb.from('job_notices').select('*').gte('at', daysAgo(DAYS)).order('at', { ascending: false }), 2000),
        all(() => sb.from('job_contacts').select('*').order('id', { ascending: true }), 20000),
      ]);
      return { settings: (set && set.data) || {}, connector: (set && set.connector) || {}, hasConnector: !!(set && set.connector_hash), resumes, jobs, applications, notices, contacts };
    },
    async saveSettings(data) { check(await sb.from('job_settings').upsert({ data }, { onConflict: 'user_id' })); },
    async saveConnector(hash) { check(await sb.from('job_settings').upsert({ connector_hash: hash }, { onConflict: 'user_id' })); },
    async connector() { const r = check(await sb.from('job_settings').select('connector_hash,connector').maybeSingle()); return { hasConnector: !!(r && r.connector_hash), connector: (r && r.connector) || {} }; },
    async insert(key, rows) { return check(await sb.from(TABLES[key]).insert(rows).select()); },
    async update(key, id, patch) { return check(await sb.from(TABLES[key]).update(patch).eq('id', id).select()); },
    async remove(key, id) { check(await sb.from(TABLES[key]).delete().eq('id', id)); },
    async upsert(key, rows, onConflict) { return check(await sb.from(TABLES[key]).upsert(rows, { onConflict }).select()); },
    async clear(key) { check(await sb.from(TABLES[key]).delete().not('id', 'is', null)); },
    async description(id) { const r = check(await sb.from('job_posts').select('description').eq('id', id).maybeSingle()); return (r && r.description) || ''; },
    async file(id) { const r = check(await sb.from('job_resume_files').select('data').eq('resume_id', id).maybeSingle()); return r ? r.data : null; },
    async saveFile(id, data) { check(await sb.from('job_resume_files').upsert({ resume_id: id, data }, { onConflict: 'resume_id' })); },
    async saveResume(row, data) {
      const saved = check(await sb.from('job_resumes').insert(row).select())[0];
      try { check(await sb.from('job_resume_files').insert({ resume_id: saved.id, data })); } catch (e) { await sb.from('job_resumes').delete().eq('id', saved.id); throw e; }
      return saved;
    },
    /** Your Artha account: whether Telegram is linked, and the capture key the phone app uses. */
    async account(userId) { return check(await sb.from('profiles').select('telegram_chat_id,ingest_token,settings').eq('id', userId).maybeSingle()) || {}; },
  };
}

/** Demo: the same rows in localStorage (nothing leaves the browser). Sample dates go stale, so it starts afresh after 3 days. */
export function localRepo(seed) {
  const KEY = 'artha.jobs.demo.v1';
  let db = null;
  try { db = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { db = null; }
  if (!db || !db.at || Date.now() - db.at > 3 * 864e5) { db = { at: Date.now(), ...seed() }; persist(); }
  function persist() { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* storage full or blocked: this visit still works */ } }
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const list = (key) => (db[key] = db[key] || []);
  return {
    mode: 'demo',
    async load() { return copy({ settings: db.settings || {}, connector: db.connector || {}, hasConnector: !!db.connector, resumes: list('resumes'), jobs: list('jobs'), applications: list('applications'), notices: list('notices'), contacts: list('contacts') }); },
    async saveSettings(data) { db.settings = copy(data); persist(); },
    async saveConnector() { /* the demo has no mailbox */ },
    async connector() { return { hasConnector: true, connector: db.connector || {} }; },
    async insert(key, rows) { const made = rows.map((r) => ({ id: r.id || uuid(), created_at: new Date().toISOString(), ...copy(r) })); list(key).push(...made); persist(); return copy(made); },
    async update(key, id, patch) { const row = list(key).find((r) => r.id === id); if (row) Object.assign(row, copy(patch)); persist(); return row ? [copy(row)] : []; },
    async remove(key, id) { db[key] = list(key).filter((r) => r.id !== id); if (key === 'resumes' && db.files) delete db.files[id]; persist(); },
    async upsert(key, rows, onConflict) {
      const cols = String(onConflict).split(',').filter((c) => c !== 'user_id');
      const same = (a, b) => cols.every((c) => String(a[c] ?? '') === String(b[c] ?? ''));
      const out = rows.map((r) => { const hit = list(key).find((x) => same(x, r)); if (hit) return Object.assign(hit, copy(r)); const made = { id: uuid(), ...copy(r) }; list(key).push(made); return made; });
      persist();
      return copy(out);
    },
    async clear(key) { db[key] = []; persist(); },
    async description(id) { return (list('jobs').find((r) => r.id === id) || {}).description || ''; },
    async file(id) { return (db.files || {})[id] || null; },
    async saveFile(id, data) { db.files = { ...(db.files || {}), [id]: data }; persist(); },
    async saveResume(row, data) { const made = { id: uuid(), created_at: new Date().toISOString(), updated_at: new Date().toISOString(), ...copy(row) }; list('resumes').push(made); db.files = { ...(db.files || {}), [made.id]: data }; persist(); return copy(made); },
    async account() { return {}; },
    reset() { try { localStorage.removeItem(KEY); } catch { /* ignore */ } },
  };
}
