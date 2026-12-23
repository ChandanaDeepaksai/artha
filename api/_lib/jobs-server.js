// The server side of Artha Jobs: files what LinkedIn emailed or notified you about, scores new jobs, applies the
// auto-apply rules, hands ready emails to your Gmail script one at a time and records what happened. Shared by /api/jobs
// (Gmail script, daily check) and /api/ingest (phone notifications, forwarded emails).
//
// Sending is claim-based: an email is marked "sending" before the script may have it, and only the script's report moves
// it to "sent". If the script disappears in between, the next run looks in Gmail's Sent folder first and never sends blind.
import { arr, isObj, line, cut, sameCompany, companyKey, uniq, plural, hash, block } from '../../public/jobs/js/core/text.js';
import { readLinkedInEmail, readLinkedInPush, readHiringEmail, noticeKey, replyKind, stageAfter, appStatusText, REPLY_LABELS } from '../../public/jobs/js/core/linkedin.js';
import { readSearchAlert } from '../../public/jobs/js/core/search-alert.js';
import { rowFrom, jobFrom, resumeFrom } from '../../public/jobs/js/core/rows.js';
import { bestMatch } from '../../public/jobs/js/core/match.js';
import { titleCloseness, roleLabel } from '../../public/jobs/js/core/roles.js';
import { applicationEmail, resumeFileName } from '../../public/jobs/js/core/letters.js';
import { cleanRules, decide, stopBeforeSend, sendTime, localTime } from '../../public/jobs/js/core/autopilot.js';
import { followUps } from '../../public/jobs/js/core/insights.js';
import { jsonGetter, listJobs, fullJob, findBoard, pickJob, boardFromUrl } from './jobs-boards.js';

const DAY = 864e5;
const enc = encodeURIComponent;
const RANK = { applied: 1, replied: 2, interview: 3, offer: 4 };
const NEW_COLS = 'id,source,title,company,linkedin_id,url,method,apply_to,apply_url,description,facts,status,posted_at,found_at,score,enriched_at';
const APP_COLS = 'id,kind,parent_id,job_id,resume_id,title,company,method,auto,status,stage,to_email,subject,send_after,sent_at,created_at,thread_id,followed_up_at,events,last_reply';

/**
 * db(path, { method, body, prefer }) → parsed JSON from PostgREST (service role). notify(chatId, text) sends a Telegram
 * message (optional). now() → ms.
 */
export function createJobs({ db, now = Date.now, fetchImpl = globalThis.fetch, notify = null, log = () => {} }) {
  const iso = (ms = now()) => new Date(ms).toISOString();
  const mine = (table, uid, q = '') => `${table}?user_id=eq.${enc(uid)}${q ? `&${q}` : ''}`;
  const patch = (table, uid, q, body, back = false) => db(mine(table, uid, q), { method: 'PATCH', body, prefer: back ? 'return=representation' : 'return=minimal' });

  /** Everything needed to judge a job for one person. */
  async function load(uid) {
    const [set, resumes, files, apps, prof] = await Promise.all([
      db(mine('job_settings', uid, 'select=data,connector')), db(mine('job_resumes', uid, 'active=eq.true&for_job=is.null&select=id,label,parsed,active,for_job')), db(mine('job_resume_files', uid, 'select=resume_id')),
      db(mine('job_applications', uid, `created_at=gte.${enc(iso(now() - 200 * DAY))}&select=${APP_COLS}&order=created_at.desc&limit=2000`)), db(`profiles?id=eq.${enc(uid)}&select=name,telegram_chat_id,settings`),
    ]);
    const s = (arr(set)[0] || {});
    const data = isObj(s.data) ? s.data : {};
    const account = arr(prof)[0] || {};
    return {
      uid, data, connector: isObj(s.connector) ? s.connector : {}, profile: { ...(isObj(data.profile) ? data.profile : {}) }, rules: cleanRules(data.rules), tz: data.tz || (account.settings && account.settings.timezone) || 'Asia/Kolkata',
      resumes: arr(resumes).map(resumeFrom), hasFile: new Set(arr(files).map((f) => f.resume_id)), applications: arr(apps), chat: isObj(data.notify) && data.notify.telegram === false ? null : account.telegram_chat_id || null,
    };
  }
  const tell = async (ws, text) => { if (notify && ws.chat) { try { await notify(ws.chat, text); } catch (e) { log('telegram', e); } } };

  // ---------------------------------------------------------------- jobs
  /** Saves jobs that aren't known yet → the new rows. */
  async function saveJobs(ws, found, source) {
    const rows = [];
    for (const f of found.slice(0, 60)) {
      const { row } = rowFrom(f, { source, at: now(), resumes: ws.resumes });
      if (row.title && !rows.some((r) => r.key === row.key || (r.linkedin_id && r.linkedin_id === row.linkedin_id))) rows.push(row);
    }
    if (!rows.length) return [];
    // The same LinkedIn job can come back with a slightly different title: its id decides.
    const ids = rows.map((r) => r.linkedin_id).filter(Boolean);
    const known = ids.length ? new Set(arr(await db(mine('job_posts', ws.uid, `linkedin_id=in.(${ids.map(enc).join(',')})&select=linkedin_id`))).map((r) => r.linkedin_id)) : new Set();
    const fresh = rows.filter((r) => !known.has(r.linkedin_id)).map((r) => ({ user_id: ws.uid, ...r }));
    if (!fresh.length) return [];
    return arr(await db(`job_posts?on_conflict=user_id,key&select=${NEW_COLS}`, { method: 'POST', body: fresh, prefer: 'resolution=ignore-duplicates,return=representation' }));
  }

  /** Scores jobs with your résumés and rules; queues the emails that may go out by themselves. */
  async function evaluate(ws, rows) {
    const out = { strong: [], queued: [], review: [] };
    for (const row of rows) {
      const job = jobFrom(row);
      const { best } = bestMatch(job, ws.resumes, ws.profile, ws.rules, now());
      const resume = best && ws.resumes.find((r) => r.id === best.resumeId);
      const letter = best && job.method === 'email' ? applicationEmail({ job, resume, profile: ws.profile, match: best, extraLine: ws.rules.extraLine }) : null;
      const d = decide({ job, match: best, letter, rules: ws.rules, applications: ws.applications.filter((a) => a.kind !== 'follow'), hasFile: !!(best && ws.hasFile.has(best.resumeId)), now: now(), tz: ws.tz, connected: !!ws.connector.last_sync_at });
      let action = d.action;
      if (d.action === 'send') {
        const app = { user_id: ws.uid, job_id: row.id, resume_id: best.resumeId, title: job.title, company: job.company, method: 'email', auto: true, status: 'queued', to_email: letter.to, subject: letter.subject, body: letter.body, send_after: d.sendAfter, events: [{ at: iso(), type: 'queued', text: `Queued by your auto-apply rules (${best.score}% match)` }] };
        try {
          const made = arr(await db(`job_applications?select=${APP_COLS}`, { method: 'POST', body: app, prefer: 'return=representation' }));
          if (made[0]) { ws.applications.unshift(made[0]); out.queued.push({ job, best, app: made[0] }); }
        } catch (e) { log('queue', e); action = 'review'; } // already applied in another tab, or the address was refused
      }
      if (action === 'review') out.review.push({ job, best });
      if (best && best.score >= 80 && !best.blockers.some((b) => b.hard)) out.strong.push({ job, best });
      await patch('job_posts', ws.uid, `id=eq.${enc(row.id)}`, { score: best ? best.score : null, resume_id: best ? best.resumeId : null, decision: { action, reasons: d.reasons.slice(0, 8), at: iso() }, needs_review: action === 'review' });
    }
    return out;
  }

  // ---------------------------------------------------------------- application progress
  /** Moves an application along (or records one made on LinkedIn or a company site). */
  async function progress(ws, u) {
    const apps = ws.applications.filter((a) => a.kind !== 'follow' && a.status !== 'cancelled');
    let app = null;
    let jobId = null;
    if (u.linkedinId) {
      const j = arr(await db(mine('job_posts', ws.uid, `linkedin_id=eq.${enc(u.linkedinId)}&select=id&limit=1`)))[0];
      if (j) { jobId = j.id; app = apps.find((a) => a.job_id === j.id) || null; }
    }
    if (!app && u.company) {
      const same = apps.filter((a) => a.company && sameCompany(a.company, u.company));
      const named = u.title && same.find((a) => titleCloseness(a.title, u.title) >= 0.8);
      // A new application to a company you applied to before is a new entry; an update belongs to the one it can mean.
      app = named || (['applied', 'received'].includes(u.status) && u.title ? null : same.length === 1 || !u.title ? same[0] : null) || null;
    }
    const at = u.at || iso();
    const event = { at, type: u.status, text: cut(u.text || '', 300) };
    if (!app) {
      if (!['applied', 'received'].includes(u.status) || !(u.title || u.company)) return null;
      const row = { user_id: ws.uid, job_id: jobId, title: line(u.title, 160), company: line(u.company, 120), method: u.method || 'linkedin', status: 'done', stage: 'applied', sent_at: at, events: [event] };
      const made = arr(await db(`job_applications?select=${APP_COLS}`, { method: 'POST', body: row, prefer: 'return=representation' }))[0];
      if (made) ws.applications.unshift(made);
      if (jobId) await patch('job_posts', ws.uid, `id=eq.${enc(jobId)}`, { status: 'applied', needs_review: false });
      return made;
    }
    const next = u.status === 'rejected' ? 'rejected' : stageAfter(u.status) || null;
    const body = { events: [...arr(app.events), event].slice(-40) };
    if (next === 'rejected' ? app.stage !== 'offer' : next && (RANK[next] || 0) > (RANK[app.stage] || 0)) { body.stage = next; event.stage = next; }
    if (u.reply) body.last_reply = u.reply;
    await patch('job_applications', ws.uid, `id=eq.${enc(app.id)}`, body);
    Object.assign(app, body);
    return app;
  }

  // ---------------------------------------------------------------- LinkedIn email and phone notifications
  async function saveNotices(ws, items) {
    if (!items.length) return [];
    const rows = items.map((x) => ({ user_id: ws.uid, key: x.key, kind: x.n.kind, title: cut(x.n.title, 240), body: cut(x.n.body, 4000), person: line(x.n.person, 100), role: line(x.n.role, 160), recruiter: !!x.n.recruiter, important: !!x.n.important, url: x.n.url || '', jobs: arr(x.n.jobs).length, application: x.n.application || null, channel: x.channel, at: x.at }));
    const saved = arr(await db('job_notices?on_conflict=user_id,key&select=key', { method: 'POST', body: rows, prefer: 'resolution=ignore-duplicates,return=representation' }));
    const isNew = new Set(saved.map((r) => r.key));
    return items.filter((x) => isNew.has(x.key));
  }

  async function act(ws, fresh) {
    const found = [];
    for (const x of fresh) {
      for (const j of arr(x.n.jobs)) found.push({ ...j, postedAt: x.at, source: x.source || (x.channel === 'phone' ? 'phone' : j.text ? 'post' : 'linkedin') });
      if (x.n.application) await progress(ws, { ...x.n.application, at: x.at, text: x.n.title, method: x.method || 'linkedin' });
    }
    const rows = [];
    for (const src of ['linkedin', 'phone', 'post', 'search']) { const list = found.filter((f) => f.source === src); if (list.length) rows.push(...await saveJobs(ws, list, src)); }
    const done = await evaluate(ws, rows);
    const msgs = fresh.filter((x) => x.n.recruiter);
    const lines = [];
    if (done.strong.length) lines.push(`${plural(done.strong.length, 'strong match', 'strong matches')} from LinkedIn:`, ...done.strong.slice(0, 5).map(({ job, best }) => `• ${best.score}% ${job.title}${job.company ? ` — ${job.company}` : ''}${job.url ? `\n  ${job.url}` : ''}`));
    if (done.queued.length) lines.push(...done.queued.map(({ job, app }) => `📨 Applying to ${job.company || job.title} at ${new Date(app.send_after).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: ws.tz })} — open Artha to change or cancel.`));
    lines.push(...msgs.slice(0, 3).map((x) => `💬 ${x.n.person || 'A recruiter'} messaged you on LinkedIn`));
    if (lines.length) await tell(ws, `Artha Jobs\n${lines.join('\n')}`);
    return { jobs: rows.length, queued: done.queued.length, review: done.review.length };
  }

  /** Emails from LinkedIn or a company's hiring system: [{ id, from, subject, date, text, html }]. */
  async function saveMail(uid, mails, given = null) {
    const ws = given || await load(uid);
    const items = [];
    let skipped = 0;
    for (const m of arr(mails).slice(0, 25)) {
      if (!isObj(m)) continue;
      const at = Number.isFinite(Date.parse(m.date)) ? iso(Math.min(Date.parse(m.date), now())) : iso();
      const n = readLinkedInEmail(m);
      if (n) { items.push({ n, at, channel: 'email', key: noticeKey(n, at) }); continue; }
      const g = readSearchAlert(m);
      if (g) { items.push({ n: g, at, channel: 'email', key: noticeKey(g, at), source: 'search' }); continue; }
      const h = readHiringEmail(m);
      if (!h || !(h.company || h.title)) { skipped++; continue; }
      const status = h.kind === 'received' || h.kind === 'auto' || h.kind === 'reply' ? 'received' : h.kind;
      const note = { kind: 'application', title: `${h.company || 'An employer'}: ${status === 'received' ? 'application received' : REPLY_LABELS[h.kind]}`, body: h.body, person: '', role: '', jobs: [], application: { status, company: h.company, title: h.title, linkedinId: null }, url: '', recruiter: false, important: status !== 'received' };
      items.push({ n: note, at, channel: 'email', key: noticeKey(note, at), method: 'site' });
    }
    const seen = new Set();
    const uniqItems = items.filter((x) => !seen.has(x.key) && seen.add(x.key));
    const fresh = await saveNotices(ws, uniqItems);
    const did = await act(ws, fresh);
    return { ok: true, read: items.length, saved: fresh.length, skipped, ...did };
  }

  /** A notification shown by the LinkedIn app on the phone: { title, text, bigText, at }. */
  async function savePush(uid, push) {
    const n = readLinkedInPush(push);
    if (!n) return { ok: true, ignored: true, message: '' };
    const at = Number.isFinite(Number(push.at)) ? iso(Math.min(Number(push.at), now())) : iso();
    const ws = await load(uid);
    // LinkedIn often sends the same thing by email too: keep one.
    const recent = arr(await db(mine('job_notices', uid, `kind=eq.${n.kind}&at=gte.${enc(iso(now() - 12 * 3600e3))}&select=title,body,person,application&limit=60`)));
    const twin = recent.find((r) => (n.application ? r.application && r.application.status === n.application.status && sameCompany(r.application.company, n.application.company) : n.person ? r.person && r.person.split(' ')[0] === n.person.split(' ')[0] && cut(r.body, 60) === cut(n.body, 60) : r.title === n.title && cut(r.body, 80) === cut(n.body, 80)));
    if (twin) return { ok: true, duplicate: true, message: '' };
    const fresh = await saveNotices(ws, [{ n, at, channel: 'phone', key: noticeKey(n, at) }]);
    const did = await act(ws, fresh);
    return { ok: true, saved: fresh.length, ...did, kind: n.kind, message: n.application ? appStatusText(n.application) : '' };
  }

  // ---------------------------------------------------------------- finding full descriptions, watching companies
  const getJson = jsonGetter(fetchImpl);

  async function boardFor(company, hint) {
    const key = companyKey(company);
    if (!key) return null;
    const c = arr(await db(`job_boards?company_key=eq.${enc(key)}&select=ats,token,name,checked_at`))[0];
    if (c && now() - Date.parse(c.checked_at) < (c.ats ? 60 : 14) * DAY) return c.ats ? { ats: c.ats, token: c.token, company: c.name } : null;
    const hit = await findBoard(getJson, company, hint);
    await db('job_boards?on_conflict=company_key', { method: 'POST', body: { company_key: key, ats: hit ? hit.ats : null, token: hit ? hit.token : null, name: hit ? hit.company || company : null, checked_at: iso() }, prefer: 'resolution=merge-duplicates,return=minimal' });
    return hit;
  }

  /** Looks for the full description of a job on the company's own careers page. → the updated row or null. */
  async function enrich(ws, row) {
    const job = jobFrom(row);
    const linked = boardFromUrl(row.apply_url);
    const hint = { title: job.title, location: job.location };
    const board = linked || (job.company ? await boardFor(job.company, hint) : null);
    let item = null;
    if (board) {
      if (linked && linked.id) item = await fullJob(getJson, linked, { id: linked.id, title: job.title, location: job.location, url: row.apply_url, applyUrl: row.apply_url, text: '' });
      if (!item || !item.text) { const l = board.jobs ? board : await listJobs(getJson, board); const p = l && pickJob(l.jobs, hint); item = p ? await fullJob(getJson, board, p) : item; }
    }
    const body = { enriched_at: iso() };
    if (item && item.text) {
      const { row: r } = rowFrom({ title: job.title, company: job.company, location: item.location || job.location, url: row.url, applyUrl: item.applyUrl || item.url, linkedinId: row.linkedin_id, text: item.text, mode: item.mode }, { source: row.source, at: Date.parse(row.found_at) });
      Object.assign(body, { description: r.description, facts: r.facts, method: r.method, apply_to: r.apply_to, apply_url: r.apply_url, ...(item.postedAt ? { posted_at: item.postedAt } : {}) });
    }
    const back = arr(await patch('job_posts', ws.uid, `id=eq.${enc(row.id)}&select=${NEW_COLS}`, body, true))[0];
    return item && item.text ? back || { ...row, ...body } : null;
  }

  /** New openings at a company you watch that fit the kinds of jobs you're after. */
  async function scanCompany(ws, w) {
    const board = w.ats && w.token ? { ats: w.ats, token: w.token } : await boardFor(w.name, {});
    const list = board && await listJobs(getJson, board);
    if (!list) return 0;
    const targets = uniq([...arr(ws.profile.roles), ...ws.resumes.flatMap((r) => [r.label, r.parsed && r.parsed.title, r.parsed && roleLabel(r.parsed.role)])].filter(Boolean));
    const fits = list.jobs.filter((j) => (!j.postedAt || now() - Date.parse(j.postedAt) < 45 * DAY) && targets.some((t) => titleCloseness(j.title, t) >= 0.8)).slice(0, 12);
    const full = [];
    for (const j of fits) full.push(await fullJob(getJson, board, j));
    const rows = await saveJobs(ws, full.map((j) => ({ title: j.title, company: w.name || list.company, location: j.location, url: j.url, applyUrl: j.applyUrl, text: j.text, postedAt: j.postedAt, mode: j.mode })), 'site');
    const done = await evaluate(ws, rows);
    if (done.strong.length) await tell(ws, `Artha Jobs\nNew at ${w.name}:\n${done.strong.slice(0, 5).map(({ job, best }) => `• ${best.score}% ${job.title}\n  ${job.url}`).join('\n')}`);
    return rows.length;
  }

  /** One slice of background work (kept short: the Gmail script calls it again while there's more). */
  async function work(uid, { budgetMs = 30000, given = null } = {}) {
    const t0 = now();
    const ws = given || await load(uid);
    const left = () => budgetMs - (now() - t0);
    let enriched = 0;
    const due = arr(await db(mine('job_posts', uid, `status=eq.new&enriched_at=is.null&description=eq.&source=in.(linkedin,phone)&found_at=gte.${enc(iso(now() - 14 * DAY))}&select=${NEW_COLS}&order=score.desc.nullslast&limit=7`)));
    for (const row of due.slice(0, 6)) {
      if (left() < 9000) break;
      const r = await enrich(ws, row);
      if (r) { enriched++; await evaluate(ws, [r]); }
    }
    let found = 0;
    const seen = isObj(ws.connector.watched) ? { ...ws.connector.watched } : {};
    const stale = arr(ws.data.watch).filter((w) => w && w.name && !(now() - Date.parse(seen[companyKey(w.name)] || 0) < 12 * 3600e3));
    for (const w of stale) {
      if (left() < 12000) break;
      found += await scanCompany(ws, w);
      seen[companyKey(w.name)] = iso();
      await touch(ws, { watched: seen });
    }
    return { ok: true, enriched, found, more: due.length > 6 || (stale.length > 0 && left() < 12000) };
  }

  /** The script's status line shown in Connections. */
  async function touch(ws, extra = {}) {
    ws.connector = { ...ws.connector, ...extra };
    await patch('job_settings', ws.uid, '', { connector: ws.connector });
  }

  // ---------------------------------------------------------------- outbox (Gmail script)
  async function outbox(uid) {
    const t = iso();
    const [ready, stuck] = await Promise.all([
      db(mine('job_applications', uid, `status=eq.queued&method=eq.email&or=(send_after.is.null,send_after.lte.${enc(t)})&select=id&order=send_after.asc.nullsfirst&limit=5`)),
      db(mine('job_applications', uid, `status=eq.sending&claimed_at=lte.${enc(iso(now() - 8 * 60000))}&select=id,to_email,subject&limit=10`)),
    ]);
    return { ok: true, items: arr(ready).map((r) => ({ id: r.id })), check: arr(stuck).map((r) => ({ id: r.id, to: r.to_email, subject: r.subject })) };
  }

  const one = async (uid, id, cols = '*') => arr(await db(mine('job_applications', uid, `id=eq.${enc(String(id))}&select=${cols}&limit=1`)))[0] || null;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /** Claims one email and returns it with the résumé attached; { mail: null, reason } when it must not go out now. */
  async function take(uid, id) {
    if (!UUID.test(String(id))) return { ok: false, mail: null, reason: 'Unknown email' };
    const app = await one(uid, id);
    if (!app) return { ok: false, mail: null, reason: 'Unknown email' };
    const ws = await load(uid);
    const job = app.job_id ? arr(await db(mine('job_posts', uid, `id=eq.${enc(app.job_id)}&select=${NEW_COLS}&limit=1`)))[0] : null;
    const why = stopBeforeSend({ application: app, job: job ? jobFrom(job) : { company: app.company }, rules: ws.rules, applications: ws.applications, now: now(), tz: ws.tz });
    if (why) {
      if (/^Daily limit/.test(why)) await patch('job_applications', uid, `id=eq.${enc(id)}&status=eq.queued`, { send_after: iso(sendTime(now(), ws.rules, ws.applications.filter((a) => a.id !== id), ws.tz)) });
      if (/^You asked to skip/.test(why)) await patch('job_applications', uid, `id=eq.${enc(id)}&status=eq.queued`, { status: 'cancelled', error: why });
      return { ok: true, mail: null, reason: why };
    }
    const claimed = arr(await patch('job_applications', uid, `id=eq.${enc(id)}&status=eq.queued&select=id`, { status: 'sending', claimed_at: iso() }, true));
    if (!claimed.length) return { ok: true, mail: null, reason: 'Already being sent' };
    const files = [];
    let resume = null;
    if (app.resume_id && app.kind !== 'follow') {
      const [r, f] = await Promise.all([db(mine('job_resumes', uid, `id=eq.${enc(app.resume_id)}&select=id,label,file_name,mime,parsed&limit=1`)), db(mine('job_resume_files', uid, `resume_id=eq.${enc(app.resume_id)}&select=data&limit=1`))]);
      resume = arr(r)[0] || null;
      const data = arr(f)[0] && arr(f)[0].data;
      if (resume && data) files.push({ name: resumeFileName(ws.profile, resume.parsed, resume, /\.docx$/i.test(resume.file_name || '') ? 'docx' : 'pdf'), mime: resume.mime || 'application/pdf', data });
    }
    if (app.kind !== 'follow' && !files.length) {
      await patch('job_applications', uid, `id=eq.${enc(id)}`, { status: 'failed', error: 'The résumé file is missing — upload it again and resend.' });
      return { ok: true, mail: null, reason: 'Résumé file missing' };
    }
    let threadId = null;
    if (app.kind === 'follow' && app.parent_id) { const p = await one(uid, app.parent_id, 'thread_id'); threadId = p && p.thread_id; }
    return { ok: true, mail: { id, to: app.to_email, subject: app.subject, body: app.body, fromName: line(ws.profile.name || (resume && resume.parsed && resume.parsed.name), 80), threadId, files } };
  }

  async function sent(uid, id, { messageId = '', threadId = '' } = {}) {
    if (!UUID.test(String(id))) return { ok: false };
    const app = await one(uid, id, APP_COLS);
    if (!app || !['sending', 'queued'].includes(app.status)) return { ok: true, already: true };
    const at = iso();
    await patch('job_applications', uid, `id=eq.${enc(id)}`, { status: 'sent', sent_at: at, message_id: line(messageId, 200) || null, thread_id: line(threadId, 200) || null, error: null, events: [...arr(app.events), { at, type: 'sent', text: `Emailed to ${app.to_email}` }].slice(-40) });
    if (app.kind === 'follow') { if (app.parent_id) { const p = await one(uid, app.parent_id, 'events'); await patch('job_applications', uid, `id=eq.${enc(app.parent_id)}`, { followed_up_at: at, events: [...arr(p && p.events), { at, type: 'follow', text: 'Follow-up sent' }].slice(-40) }); } } else if (app.job_id) await patch('job_posts', uid, `id=eq.${enc(app.job_id)}`, { status: 'applied', needs_review: false });
    if (app.auto) { const ws = await load(uid); await tell(ws, `Artha Jobs\n✅ Applied to ${app.title}${app.company ? ` at ${app.company}` : ''} (${app.to_email})`); }
    return { ok: true };
  }

  async function failed(uid, id, error) {
    if (!UUID.test(String(id))) return { ok: false };
    const e = cut(line(error, 300), 300);
    const quota = /too many times for one day|quota|limit exceeded/i.test(e);
    await patch('job_applications', uid, `id=eq.${enc(id)}&status=eq.sending`, quota ? { status: 'queued', send_after: iso(now() + 12 * 3600e3), error: 'Gmail’s daily sending limit was reached — trying again tomorrow.' } : { status: 'failed', error: e || 'Gmail refused to send it' });
    return { ok: true };
  }

  /** The script looked in Sent and it isn't there: safe to try again. */
  async function release(uid, id) {
    if (!UUID.test(String(id))) return { ok: false };
    await patch('job_applications', uid, `id=eq.${enc(id)}&status=eq.sending`, { status: 'queued', send_after: iso() });
    return { ok: true };
  }

  async function watch(uid) {
    const rows = arr(await db(mine('job_applications', uid, `status=eq.sent&kind=eq.apply&thread_id=not.is.null&stage=in.(applied,replied,interview)&sent_at=gte.${enc(iso(now() - 60 * DAY))}&select=id,thread_id,sent_at,last_reply&order=checked_at.asc.nullsfirst&limit=15`)));
    if (rows.length) await patch('job_applications', uid, `id=in.(${rows.map((r) => enc(r.id)).join(',')})`, { checked_at: iso() });
    return { ok: true, items: rows.map((r) => ({ id: r.id, threadId: r.thread_id, after: (r.last_reply && r.last_reply.at) || r.sent_at })) };
  }

  /** Answers in the threads Artha started: [{ id, from, date, text }]. */
  async function replies(uid, items) {
    const ws = await load(uid);
    let saved = 0;
    for (const x of arr(items).slice(0, 20)) {
      const app = isObj(x) && UUID.test(String(x.id)) ? await one(uid, x.id, APP_COLS) : null;
      if (!app) continue;
      const at = Number.isFinite(Date.parse(x.date)) ? iso(Math.min(Date.parse(x.date), now())) : iso();
      if (app.last_reply && Date.parse(app.last_reply.at) >= Date.parse(at)) continue;
      const text = block(String(x.text || ''), 6000);
      const kind = replyKind(text, x.from);
      const reply = { at, from: line(x.from, 160), kind, text: cut(text, 2500) };
      const events = [...arr(app.events), { at, type: kind, text: cut(line(text, 300), 300), ...(stageAfter(kind) ? { stage: stageAfter(kind) } : {}) }].slice(-40);
      const next = stageAfter(kind);
      const body = { last_reply: reply, events };
      if (kind === 'bounce') { body.status = 'failed'; body.error = 'The email address doesn’t exist or refused the message.'; } else if (next === 'rejected' || (next && (RANK[next] || 0) > (RANK[app.stage] || 0))) body.stage = next;
      await patch('job_applications', uid, `id=eq.${enc(app.id)}`, body);
      saved++;
      if (kind === 'auto') continue;
      const title = kind === 'bounce' ? `Your email to ${app.to_email} wasn’t delivered` : `${app.company || app.to_email}: ${REPLY_LABELS[kind].toLowerCase()}`;
      await db('job_notices?on_conflict=user_id,key', { method: 'POST', body: { user_id: uid, key: `reply:${hash(`${app.id}|${at}`)}`, kind: 'application', title, body: reply.text, person: line(String(x.from || '').replace(/<.*$/, '').replace(/"/g, ''), 100), important: kind !== 'received', application: { status: kind, company: app.company, title: app.title, applicationId: app.id, threadId: app.thread_id }, channel: 'email', at }, prefer: 'resolution=ignore-duplicates,return=minimal' });
      await tell(ws, `Artha Jobs\n${kind === 'interview' || kind === 'offer' ? '🎉 ' : ''}${title}${app.title ? ` (${app.title})` : ''}\n“${cut(line(text, 200), 200)}”`);
    }
    return { ok: true, saved };
  }

  // ---------------------------------------------------------------- once a day
  async function daily(uid) {
    const ws = await load(uid);
    const w = await work(uid, { budgetMs: 20000, given: ws });
    const old = iso(now() - 60 * DAY);
    await db(mine('job_posts', uid, `status=in.(new,skipped,closed)&found_at=lt.${enc(old)}`), { method: 'DELETE', prefer: 'return=minimal' });
    await db(mine('job_notices', uid, `at=lt.${enc(iso(now() - 180 * DAY))}`), { method: 'DELETE', prefer: 'return=minimal' });
    if (!ws.chat || !notify) return w;
    const today = localTime(now(), ws.tz).date;
    const review = arr(await db(mine('job_posts', uid, 'needs_review=eq.true&status=eq.new&select=id&limit=200'))).length;
    const due = followUps(ws.applications.filter((a) => a.kind !== 'follow'), { days: ws.rules.followUpDays, now: now() }).length;
    const talks = arr(await db(mine('job_applications', uid, `interview_at=gte.${enc(iso(now() - DAY / 2))}&interview_at=lt.${enc(iso(now() + DAY))}&select=title,company,interview_at&order=interview_at.asc`))).filter((a) => localTime(Date.parse(a.interview_at), ws.tz).date === today);
    const bits = [...talks.map((a) => `🗓 Interview today ${new Date(a.interview_at).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: ws.tz })}: ${a.title}${a.company ? ` at ${a.company}` : ''}`), review && `${plural(review, 'job')} waiting for your OK`, due && `${plural(due, 'application')} to follow up`].filter(Boolean);
    if (bits.length) await tell(ws, `Artha Jobs — today\n${bits.join('\n')}`);
    return w;
  }

  return { load, saveMail, savePush, saveJobs, evaluate, progress, enrich, work, touch, outbox, take, sent, failed, release, watch, replies, daily, boardFor, getJson, scanCompany };
}
