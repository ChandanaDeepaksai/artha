// /api/jobs — the server side of Artha Jobs (public/jobs/).
//
// Three callers:
//  1. The page (signed in):      POST { action } with "Authorization: Bearer <Supabase access token>"
//  2. Your Gmail script:         POST { do } with header "x-artha-jobs-key" (its SHA-256 is in job_settings.connector_hash)
//  3. Vercel Cron, once a day:   GET ?cron=1 with "Authorization: Bearer ${CRON_SECRET}"
// Phone notifications and forwarded emails come in through /api/ingest and use the same code (_lib/jobs-server.js).
//
// Page actions (JSON in, JSON out; errors are { error: 'friendly sentence' }):
//   status                                        → { ai, telegram, telegramLinked, server }
//   read    { image: data URL }                   → { text, title, company, location }          (AI; 422 when it isn't a job)
//   tailor  { bullets, resumeText, known, job }   → { edits: [{ before, after, why, confirm }], dropped }   (AI, fact-checked)
//   letter  { draft, resumeText, job }            → { body } · reply { draft, message } → { text }          (AI, fact-checked)
//   enrich  { jobId }                             → { found, job } — looks for the full description on the company's site
//   company { name | url }                        → { company: { name, ats, token, system, jobs } }  (404 when not supported)
//   scan                                          → { found, enriched, more } — checks your companies and new jobs now
// Script calls: mail { mails, version } · work · outbox · take { id } · sent { id, messageId, threadId } ·
//   failed { id, error } · release { id } · watch · replies { items }
//
// Nothing here opens LinkedIn or applies on LinkedIn: that isn't allowed by its terms, and there is no API for it.
// Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEY); optional LLM_API_KEY,
//   LLM_BASE_URL, LLM_MODEL, TELEGRAM_BOT_TOKEN, CRON_SECRET. Run supabase/jobs-schema.sql once.
import { fetchText, scrub } from './_lib/mcp.js';
import { extractJson } from './_lib/deal-normalize.js';
import { redact } from './_lib/health-util.js';
import { createJobs } from './_lib/jobs-server.js';
import { READ_PROMPT, TAILOR_PROMPT, LETTER_PROMPT, REPLY_PROMPT, quoted, cleanRead, cleanEdits, keepFacts } from './_lib/jobs-ai.js';
import { boardFromUrl, boardName, listJobs } from './_lib/jobs-boards.js';
import { arr, isObj, line, block, uniq } from '../public/jobs/js/core/text.js';

export const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const DEFAULT_MODEL = 'gemini-2.5-flash';
export const MAX_IMAGE_CHARS = 4 * 1024 * 1024;
const MAX_BODY = 4.5 * 1024 * 1024;
const WINDOW_MS = 10 * 60 * 1000;
export const LIMITS = { status: 60, ai: 15, look: 30, script: 600, scriptFail: 20 };
const BUCKET = { status: 'status', read: 'ai', tailor: 'ai', letter: 'ai', reply: 'ai', enrich: 'look', company: 'look', scan: 'look' };

const clean = (v) => (typeof v === 'string' ? v.trim() : '');
const processEnv = () => (typeof process !== 'undefined' && process.env ? process.env : {});
const enc = encodeURIComponent;
const safeJson = (t) => { try { return t ? JSON.parse(t) : null; } catch { return null; } };

class HttpError extends Error { constructor(status, message, extra = {}) { super(message); this.status = status; this.extra = extra; } }

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}
function header(req, name) {
  const h = (req && req.headers) || {};
  const v = typeof h.get === 'function' ? h.get(name) : h[name] ?? h[name.toLowerCase()];
  return Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '');
}
const bearer = (req) => { const m = /^Bearer\s+(\S+)\s*$/i.exec(header(req, 'authorization')); return m && m[1].length <= 4096 ? m[1] : ''; };
const queryOf = (req) => { if (isObj(req.query)) return req.query; try { return Object.fromEntries(new URL(req.url || '/', 'http://localhost').searchParams); } catch { return {}; } };

async function readBody(req) {
  let b;
  try { b = req.body; } catch { throw new HttpError(400, 'Send a JSON body.'); }
  const bytes = b instanceof Uint8Array;
  if (b != null && typeof b === 'object' && !bytes && typeof b.pipe !== 'function' && typeof b.getReader !== 'function') return b;
  let raw = typeof b === 'string' ? b : bytes ? new TextDecoder().decode(b) : '';
  if (!raw && b == null && typeof req[Symbol.asyncIterator] === 'function') {
    const dec = new TextDecoder();
    let size = 0;
    for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, 'That’s too large.'); raw += typeof c === 'string' ? c : dec.decode(c, { stream: true }); }
    raw += dec.decode();
  }
  if (raw.length > MAX_BODY) throw new HttpError(413, 'That’s too large.');
  try { return raw.trim() ? JSON.parse(raw) : {}; } catch { throw new HttpError(400, 'Send a JSON body.'); }
}

function safeEqual(a, b) {
  const x = String(a); const y = String(b);
  let d = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) d |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return d === 0 && x.length > 0;
}
export async function sha256Hex(s) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function createLimiter() {
  const hits = new Map();
  const recent = (k, t) => (hits.get(k) || []).filter((x) => t - x < WINDOW_MS);
  return {
    take(k, max, t) { const l = recent(k, t); if (l.length >= max) { hits.set(k, l); return false; } l.push(t); hits.delete(k); hits.set(k, l); if (hits.size > 5000) hits.delete(hits.keys().next().value); return true; },
    full: (k, max, t) => recent(k, t).length >= max,
  };
}

/** Supabase REST with the service role: db(path, { method, body, prefer }) → JSON. */
export function serviceDb({ url, key, fetchImpl }) {
  return async (path, { method = 'GET', body, prefer } = {}) => {
    const headers = { apikey: key, 'Content-Type': 'application/json', Accept: 'application/json' };
    if (key.startsWith('eyJ')) headers.Authorization = `Bearer ${key}`;
    if (prefer) headers.Prefer = prefer;
    const r = await fetchText(fetchImpl, `${url}/rest/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, { timeoutMs: 9000 });
    if (r.ok) return safeJson(r.text);
    const missing = /42P01|PGRST205|schema cache|does not exist/.test(r.text);
    const e = new HttpError(missing ? 503 : r.status === 409 ? 409 : 502, missing ? 'Artha Jobs isn’t set up yet: run supabase/jobs-schema.sql in Supabase.' : 'The database didn’t accept that. Please try again.');
    e.detail = `${method} ${path.split('?')[0]} ${r.status} ${r.text}`;
    throw e;
  };
}

/** Builds the request handler. Tests inject `fetchImpl`, `env` and `now` (→ ms). */
export function createJobsHandler({ fetchImpl, env, now = Date.now } = {}) {
  const limiter = createLimiter();
  const sessions = new Map();
  return async function jobsHandler(req, res) {
    const E = env || processEnv();
    const doFetch = fetchImpl || globalThis.fetch;
    const url = clean(E.SUPABASE_URL || E.NEXT_PUBLIC_SUPABASE_URL).replace(/\/+$/, '');
    const key = clean(E.SUPABASE_SERVICE_ROLE_KEY || E.SUPABASE_SECRET_KEY);
    const anon = clean(E.SUPABASE_ANON_KEY || E.NEXT_PUBLIC_SUPABASE_ANON_KEY || E.SUPABASE_PUBLISHABLE_KEY || E.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY);
    const scriptKey = header(req, 'x-artha-jobs-key').trim();
    const secrets = [E.LLM_API_KEY, key, E.TELEGRAM_BOT_TOKEN, E.CRON_SECRET, bearer(req), scriptKey].map(clean).filter(Boolean);
    const log = (...p) => console.warn('[jobs]', ...p.map((x) => redact(scrub(x && x.detail ? x.detail : x && x.message ? x.message : x), secrets)));
    const db = url && key ? serviceDb({ url, key, fetchImpl: doFetch }) : null;
    const bot = clean(E.TELEGRAM_BOT_TOKEN);
    const notify = bot ? async (chat, text) => { await fetchText(doFetch, `https://api.telegram.org/bot${bot}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text: text.slice(0, 3900), disable_web_page_preview: true }) }, { timeoutMs: 5000 }); } : null;
    const jobs = db ? createJobs({ db, now, fetchImpl: doFetch, notify, log }) : null;
    const needDb = () => { if (!jobs) throw new HttpError(503, 'This needs SUPABASE_SERVICE_ROLE_KEY on the server.'); return jobs; };

    async function ai(messages, temperature, what) {
      if (!clean(E.LLM_API_KEY)) throw new HttpError(503, 'AI isn’t switched on for this site yet. Everything else works without it.', { ai: false });
      const payload = { model: clean(E.LLM_MODEL) || DEFAULT_MODEL, messages, temperature, response_format: { type: 'json_object' } };
      const post = (p) => fetchText(doFetch, `${(clean(E.LLM_BASE_URL) || DEFAULT_BASE_URL).replace(/\/+$/, '')}/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${clean(E.LLM_API_KEY)}` }, body: JSON.stringify(p) }, { timeoutMs: 45000 });
      let r;
      try {
        r = await post(payload);
        if (r.status === 400 && /response_format|json/i.test(r.text)) { const { response_format: _f, ...plain } = payload; r = await post(plain); } // eslint-disable-line no-unused-vars
      } catch (e) { throw new HttpError(e && e.kind === 'timeout' ? 504 : 502, e && e.kind === 'timeout' ? 'The AI took too long — please try again.' : 'Couldn’t reach the AI — please try again.'); }
      if (!r.ok) { log('llm', r.status, r.text); throw new HttpError(r.status === 429 ? 503 : 502, r.status === 429 ? 'The AI is busy — please try again in a minute.' : `The AI couldn’t ${what} — please try again.`); }
      const c = (((safeJson(r.text) || {}).choices || [])[0] || {}).message;
      const out = extractJson(typeof (c && c.content) === 'string' ? c.content : arr(c && c.content).map((p) => p.text || '').join(''));
      if (!out) throw new HttpError(502, 'The AI’s answer wasn’t readable — please try again.');
      return out;
    }

    const actions = {
      async status(uid) {
        let telegramLinked = false;
        let server = !!db;
        if (db) { try { const p = arr(await db(`profiles?id=eq.${enc(uid)}&select=telegram_chat_id`))[0]; telegramLinked = !!(p && p.telegram_chat_id); await db(`job_settings?user_id=eq.${enc(uid)}&select=user_id`); } catch { server = false; } }
        return { ai: !!clean(E.LLM_API_KEY), telegram: !!bot, telegramLinked, server };
      },
      async read(uid, b) {
        const image = typeof b.image === 'string' ? b.image.replace(/\s+/g, '') : '';
        if (!image) throw new HttpError(400, 'Add a screenshot of the post.');
        if (image.length > MAX_IMAGE_CHARS) throw new HttpError(413, 'That picture is too large — use one under 4 MB.');
        if (!/^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(image)) throw new HttpError(400, 'Use a JPEG, PNG or WebP picture.');
        const out = cleanRead(await ai([{ role: 'system', content: READ_PROMPT }, { role: 'user', content: [{ type: 'text', text: 'Read the job post in this screenshot.' }, { type: 'image_url', image_url: { url: image } }] }], 0, 'read that picture'));
        if (!out) throw new HttpError(422, 'That doesn’t look like a job post. Try a clearer screenshot, or paste the text.', { notJob: true });
        return out;
      },
      async tailor(uid, b) {
        const bullets = uniq(arr(b.bullets).map((x) => line(x, 600)).filter((x) => x.length > 25)).slice(0, 30);
        const j = isObj(b.job) ? b.job : {};
        const resumeText = block(String(b.resumeText || ''), 20000);
        if (!bullets.length || !resumeText) throw new HttpError(400, 'Choose a résumé first.');
        const ask = `Job: ${line(j.title, 140)}\nWanted skills: ${arr(j.must).map((s) => line(s, 40)).slice(0, 16).join(', ') || 'not listed'}\nJob post:\n${quoted(j.text, 6000)}\n\nRésumé points:\n${quoted(bullets.map((x) => `- ${x}`).join('\n'), 12000)}`;
        return cleanEdits(await ai([{ role: 'system', content: TAILOR_PROMPT }, { role: 'user', content: ask }], 0.3, 'suggest changes'), { resumeText, jobTitle: line(j.title, 140), known: arr(b.known).map((s) => line(s, 40)).slice(0, 200) });
      },
      async letter(uid, b) {
        const draft = block(String(b.draft || ''), 6000);
        if (draft.length < 60) throw new HttpError(400, 'Nothing to polish yet.');
        const j = isObj(b.job) ? b.job : {};
        const out = await ai([{ role: 'system', content: LETTER_PROMPT }, { role: 'user', content: `Job: ${line(j.title, 140)}${j.company ? ` at ${line(j.company, 100)}` : ''}\nJob post:\n${quoted(j.text, 5000)}\n\nDraft:\n${quoted(draft, 6000)}` }], 0.4, 'polish that');
        const text = keepFacts(isObj(out) ? out.body : '', draft);
        if (!text) throw new HttpError(422, 'The AI changed some facts, so its version was thrown away. Your draft is unchanged.');
        return { body: text };
      },
      async reply(uid, b) {
        const draft = block(String(b.draft || ''), 4000);
        if (draft.length < 40) throw new HttpError(400, 'Nothing to polish yet.');
        const out = await ai([{ role: 'system', content: REPLY_PROMPT }, { role: 'user', content: `Their message:\n${quoted(b.message, 3000)}\n\nDraft reply:\n${quoted(draft, 4000)}` }], 0.4, 'polish that');
        const text = keepFacts(isObj(out) ? out.text : '', draft);
        if (!text) throw new HttpError(422, 'The AI changed some facts, so its version was thrown away. Your draft is unchanged.');
        return { text };
      },
      async enrich(uid, b) {
        const s = needDb();
        const id = String(b.jobId || '');
        if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Unknown job.');
        const row = arr(await db(`job_posts?id=eq.${enc(id)}&user_id=eq.${enc(uid)}&select=*&limit=1`))[0];
        if (!row) throw new HttpError(404, 'That job isn’t in your list any more.');
        const ws = await s.load(uid);
        const r = await s.enrich(ws, row);
        if (r) await s.evaluate(ws, [r]);
        return { found: !!r, job: r || null };
      },
      async company(uid, b) {
        const s = needDb();
        const link = boardFromUrl(b.url || b.name);
        const name = link ? '' : line(b.name, 100);
        if (!link && name.length < 2) throw new HttpError(400, 'Type a company name or paste its careers page link.');
        const hit = link ? { ...link, ...(await listJobs(s.getJson, link)) } : await s.boardFor(name, {});
        if (!hit || (link && !hit.jobs)) throw new HttpError(404, link ? 'That careers page didn’t answer. Check the link and try again.' : `Couldn’t find a readable careers page for ${name}. Many large companies don’t offer one — open their careers page and paste the link if it’s on Greenhouse, Lever, Ashby, SmartRecruiters, Workable or Recruitee.`, { notFound: true });
        const l = hit.jobs ? hit : await listJobs(s.getJson, hit);
        return { company: { name: name || hit.company || hit.token, ats: hit.ats, token: hit.token, system: boardName(hit.ats), jobs: l ? l.jobs.length : 0 } };
      },
      async scan(uid) { return needDb().work(uid, { budgetMs: 40000 }); },
    };

    async function script(b) {
      const s = needDb();
      const ip = header(req, 'x-forwarded-for').split(',')[0].trim() || 'unknown';
      if (limiter.full(`bad:${ip}`, LIMITS.scriptFail, now())) throw new HttpError(429, 'Too many wrong keys — wait ten minutes.');
      const row = /^[0-9a-f]{64}$/i.test(scriptKey) ? arr(await db(`job_settings?connector_hash=eq.${await sha256Hex(scriptKey.toLowerCase())}&select=user_id&limit=1`))[0] : null;
      if (!row) { limiter.take(`bad:${ip}`, LIMITS.scriptFail, now()); throw new HttpError(401, 'This script was replaced or disconnected. Copy the current one from Artha → Jobs → Connections.'); }
      const uid = row.user_id;
      if (!limiter.take(`script:${uid}`, LIMITS.script, now())) throw new HttpError(429, 'Too many calls — the next run will continue.');
      switch (clean(b.do)) {
        case 'mail': {
          const ws = await s.load(uid);
          await s.touch(ws, { last_sync_at: new Date(now()).toISOString(), version: Number(b.version) || 1, address: line(b.address, 120) || ws.connector.address || '' });
          const out = await s.saveMail(uid, b.mails, ws);
          if (out.saved) await s.touch(ws, { saved: (Number(ws.connector.saved) || 0) + out.saved, last_mail_at: new Date(now()).toISOString() });
          return out;
        }
        case 'work': return s.work(uid);
        case 'outbox': return s.outbox(uid);
        case 'take': return s.take(uid, b.id);
        case 'sent': return s.sent(uid, b.id, b);
        case 'failed': return s.failed(uid, b.id, b.error);
        case 'release': return s.release(uid, b.id);
        case 'watch': return s.watch(uid);
        case 'replies': return s.replies(uid, b.items);
        default: throw new HttpError(400, 'Unknown call.');
      }
    }

    async function cron() {
      const secret = clean(E.CRON_SECRET);
      if (!secret) throw new HttpError(503, 'Set CRON_SECRET to enable the daily check.');
      if (!safeEqual(bearer(req), secret)) throw new HttpError(401, 'Not authorised.');
      const s = needDb();
      const t0 = now();
      const users = arr(await db('job_settings?select=user_id&order=updated_at.desc&limit=200'));
      const out = { ok: true, users: users.length, done: 0, failed: 0, skipped: 0 };
      for (const u of users) {
        if (now() - t0 > 32000) { out.skipped++; continue; }
        try { await s.daily(u.user_id); out.done++; } catch (e) { out.failed++; log('daily', e); }
      }
      return out;
    }

    async function user() {
      const token = bearer(req);
      if (!token) throw new HttpError(401, 'Please sign in to use Artha Jobs.');
      if (!url || !anon) throw new HttpError(503, 'Sign-in isn’t set up on this site yet.');
      const hit = sessions.get(token);
      if (hit && hit.exp > now()) return hit.id;
      let r;
      try { r = await fetchText(doFetch, `${url}/auth/v1/user`, { method: 'GET', headers: { Authorization: `Bearer ${token}`, apikey: anon } }, { timeoutMs: 8000 }); } catch { throw new HttpError(503, 'Couldn’t check your sign-in. Please try again.'); }
      const id = r.ok ? (safeJson(r.text) || {}).id : null;
      if (typeof id !== 'string' || !id) throw new HttpError(r.status >= 500 ? 503 : 401, r.status >= 500 ? 'Couldn’t check your sign-in. Please try again.' : 'Please sign in again.');
      sessions.set(token, { id, exp: now() + 60000 });
      if (sessions.size > 2000) sessions.delete(sessions.keys().next().value);
      return id;
    }

    try {
      const method = String(req.method || 'GET').toUpperCase();
      if (method === 'GET') {
        const q = queryOf(req);
        if (q.cron) return send(res, 200, await cron());
        return send(res, 200, { ok: true, service: 'artha-jobs' });
      }
      if (method !== 'POST') { res.setHeader('Allow', 'GET, POST'); throw new HttpError(405, 'Use POST.'); }
      const body = await readBody(req);
      if (!isObj(body)) throw new HttpError(400, 'Send a JSON body.');
      if (scriptKey || body.do) return send(res, 200, await script(body));
      const action = clean(body.action);
      if (!Object.prototype.hasOwnProperty.call(actions, action)) throw new HttpError(400, 'Unknown action.');
      const uid = await user();
      if (!limiter.take(`${BUCKET[action]}:${uid}`, LIMITS[BUCKET[action]], now())) { res.setHeader('Retry-After', '120'); throw new HttpError(429, 'That’s a lot of requests — please wait a few minutes.'); }
      return send(res, 200, await actions[action](uid, body));
    } catch (e) {
      if (e instanceof HttpError) { if (e.detail) log(e); return send(res, e.status, { error: redact(e.message, secrets), ...e.extra }); }
      console.error('[jobs]', redact(scrub(e && (e.stack || e.message)), secrets));
      return res.headersSent ? res.end() : send(res, 500, { error: 'Something went wrong. Please try again.' });
    }
  };
}

const defaultHandler = createJobsHandler();
export default function handler(req, res) { return defaultHandler(req, res); }
