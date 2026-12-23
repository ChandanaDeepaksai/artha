// A small in-memory stand-in for Supabase's REST API (PostgREST) used by the Jobs tests: filters, or=(), order, limit,
// upserts, unique indexes, column defaults. It understands exactly what the server code sends and throws on anything else,
// so an unsupported query can't pass silently.

const parts = (s) => { const out = []; let depth = 0; let cur = ''; for (const c of s) { if (c === '(') depth++; if (c === ')') depth--; if (c === ',' && !depth) { out.push(cur); cur = ''; } else cur += c; } if (cur) out.push(cur); return out; };
const cmp = (a, b) => { if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; return typeof a === 'number' && typeof b === 'number' ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0; };

function test(row, col, expr) {
  let v = expr;
  let not = false;
  if (v.startsWith('not.')) { not = true; v = v.slice(4); }
  const i = v.indexOf('.');
  const op = v.slice(0, i);
  const arg = v.slice(i + 1);
  const x = row[col];
  const val = x === true ? 'true' : x === false ? 'false' : x;
  let r;
  if (op === 'eq') r = val != null && String(val) === arg;
  else if (op === 'neq') r = val != null && String(val) !== arg;
  else if (op === 'is') r = arg === 'null' ? x == null : String(val) === arg;
  else if (op === 'in') r = val != null && arg.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')).includes(String(val));
  else if (['gt', 'gte', 'lt', 'lte'].includes(op)) { const c = x == null ? null : typeof x === 'number' ? x - Number(arg) : Date.parse(x) - Date.parse(arg) || (Number.isNaN(Date.parse(arg)) ? cmp(String(x), arg) : 0); r = c != null && { gt: c > 0, gte: c >= 0, lt: c < 0, lte: c <= 0 }[op]; } else throw new Error(`fake PostgREST: unsupported operator ${op}`);
  return not ? !r : r;
}

/** tables: { name: { rows, defaults, unique: [[cols] | { cols, where }] } } */
export function fakePostgrest(tables, { now = Date.now } = {}) {
  let seq = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  const clash = (t, row, skip) => (t.unique || []).find((u) => { const cols = Array.isArray(u) ? u : u.cols; const where = Array.isArray(u) ? null : u.where; if (where && !where(row)) return false; if (cols.some((c) => row[c] == null)) return false; return t.rows.some((r) => r !== skip && (!where || where(r)) && cols.every((c) => String(r[c]) === String(row[c]))); });
  function select(rows, params) {
    let out = rows;
    for (const [k, v] of params) {
      if (['select', 'on_conflict', 'order', 'limit'].includes(k)) continue;
      if (k === 'or') { const alts = parts(v.replace(/^\(|\)$/g, '')).map((a) => { const i = a.indexOf('.'); return [a.slice(0, i), a.slice(i + 1)]; }); out = out.filter((r) => alts.some(([c, e]) => test(r, c, e))); } else out = out.filter((r) => { if (!(k in r) && !rows.some((x) => k in x)) throw new Error(`fake PostgREST: no column ${k}`); return test(r, k, v); });
    }
    return out;
  }
  const shape = (rows, sel) => (!sel || sel === '*' ? rows : rows.map((r) => Object.fromEntries(sel.split(',').map((c) => [c, r[c] ?? null])))).map((r) => JSON.parse(JSON.stringify(r)));
  /** → { status, body } */
  return function rest(path, { method = 'GET', body, prefer = '' } = {}) {
    const u = new URL(path, 'http://db/');
    const name = u.pathname.slice(1);
    const t = tables[name];
    if (!t) return { status: 404, body: { code: 'PGRST205', message: `Could not find the table 'public.${name}' in the schema cache` } };
    const params = [...u.searchParams.entries()];
    const sel = u.searchParams.get('select');
    if (method === 'GET') {
      let out = [...select(t.rows, params)];
      const order = u.searchParams.get('order');
      if (order) { const keys = order.split(',').map((o) => o.split('.')); out.sort((a, b) => { for (const [c, dir, nulls] of keys) { const an = a[c] == null; const bn = b[c] == null; if (an !== bn) return (nulls === 'nullsfirst' ? an : bn) ? -1 : 1; const d = cmp(a[c], b[c]); if (d) return dir === 'desc' ? -d : d; } return 0; }); }
      const lim = Number(u.searchParams.get('limit'));
      if (lim) out = out.slice(0, lim);
      return { status: 200, body: shape(out, sel) };
    }
    const back = /return=representation/.test(prefer);
    if (method === 'POST') {
      const conflict = (u.searchParams.get('on_conflict') || '').split(',').filter(Boolean);
      const written = [];
      for (const raw of [].concat(body)) {
        const row = { ...(t.id === false ? {} : { id: uuid() }), ...(typeof t.defaults === 'function' ? t.defaults(now()) : t.defaults || {}), ...JSON.parse(JSON.stringify(raw)) };
        const hit = conflict.length ? t.rows.find((r) => conflict.every((c) => String(r[c]) === String(row[c]))) : null;
        if (hit) { if (/merge-duplicates/.test(prefer)) { Object.assign(hit, raw); written.push(hit); } continue; }
        if (t.check) { const bad = t.check(row); if (bad) return { status: 400, body: { code: '23514', message: bad } }; }
        if (clash(t, row, null)) return { status: 409, body: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        t.rows.push(row);
        written.push(row);
      }
      return { status: 201, body: back ? shape(written, sel) : null };
    }
    const hits = select(t.rows, params);
    if (method === 'PATCH') { for (const r of hits) Object.assign(r, JSON.parse(JSON.stringify(body))); return { status: 200, body: back ? shape(hits, sel) : null }; }
    if (method === 'DELETE') { for (const r of hits) t.rows.splice(t.rows.indexOf(r), 1); return { status: 204, body: null }; }
    throw new Error(`fake PostgREST: ${method}`);
  };
}

const iso = (t) => new Date(t).toISOString();
/** Empty Artha Jobs tables with the defaults and unique indexes of supabase/jobs-schema.sql. */
export function jobTables() {
  const live = (r) => r.job_id != null && r.kind === 'apply' && ['queued', 'sending', 'sent', 'done'].includes(r.status);
  return {
    profiles: { rows: [] },
    job_settings: { id: false, rows: [], defaults: { data: {}, connector: {}, connector_hash: null }, unique: [['user_id'], ['connector_hash']] },
    job_resumes: { rows: [], defaults: { active: true, for_job: null, parent_id: null, parsed: {}, file_info: {} } },
    job_resume_files: { id: false, rows: [], unique: [['resume_id']] },
    job_notices: { rows: [], defaults: (t) => ({ body: '', person: '', role: '', recruiter: false, important: false, handled: false, url: '', jobs: 0, application: null, channel: 'email', at: iso(t) }), unique: [['user_id', 'key']] },
    job_posts: { rows: [], defaults: (t) => ({ linkedin_id: null, status: 'new', score: null, resume_id: null, decision: null, needs_review: false, note: '', posted_at: null, found_at: iso(t), enriched_at: null, description: '' }), unique: [['user_id', 'key']] },
    job_applications: { rows: [], defaults: (t) => ({ kind: 'apply', parent_id: null, job_id: null, resume_id: null, auto: false, status: 'queued', stage: 'applied', to_email: null, subject: '', body: '', send_after: null, claimed_at: null, sent_at: null, message_id: null, thread_id: null, checked_at: null, followed_up_at: null, interview_at: null, last_reply: null, events: [], error: null, note: '', created_at: iso(t) }), unique: [{ cols: ['user_id', 'job_id'], where: live }], check: (r) => (r.method === 'email' && r.status !== 'cancelled' && !r.to_email ? 'job_applications_email_target' : '') },
    job_contacts: { rows: [], unique: [['user_id', 'name', 'company_key']] },
    job_boards: { id: false, rows: [], unique: [['company_key']] },
  };
}
