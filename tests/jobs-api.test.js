// Artha Jobs server (/api/jobs, the Jobs part of /api/ingest) and the Gmail script it generates, run end to end: the real
// script text is executed against a pretend Gmail, talking to the real handler, on an in-memory database. No network.
import { eq, ok } from './assert.js';
import { fakePostgrest, jobTables } from './fake-postgrest.js';
import { createJobsHandler, sha256Hex, LIMITS } from '../api/jobs.js';
import { createJobs } from '../api/_lib/jobs-server.js';
import { cleanEdits, cleanRead, keepFacts } from '../api/_lib/jobs-ai.js';
import { boardFromUrl, allowedUrl, tokensFor, pickJob, htmlText } from '../api/_lib/jobs-boards.js';
import { gmailScript, newKey, keyHash } from '../public/jobs/js/core/gmail-script.js';
import { parseResume } from '../public/jobs/js/core/resume.js';
import { SAMPLE_RESUMES } from '../public/jobs/js/demo.js';

const SB = 'https://unit-test.supabase.co';
const SITE = 'https://artha.example.com';
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const T0 = Date.parse('2026-12-22T04:30:00Z'); // Tuesday 22 Dec 2026, 10:00 IST
const ENV = { SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.service.key', CRON_SECRET: 'cron-secret-5678', TELEGRAM_BOT_TOKEN: '1:tg', LLM_API_KEY: 'llm-secret-key-1234' };
const jsonRes = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const MIN = 60000;

const RESUME_AI = 'aaaaaaaa-0000-4000-8000-000000000001';
const RESUME_DE = 'aaaaaaaa-0000-4000-8000-000000000002';
const parsedOf = (label) => parseResume(SAMPLE_RESUMES.find((r) => r.label === label).text, { now: new Date(T0) });

function makeWorld({ rules = {}, profile = {}, watch = [], greenhouse = {}, llm = null } = {}) {
  const w = { t: T0, tables: jobTables(), telegram: [], calls: [], key: 'ab'.repeat(32), llm };
  w.tables.profiles.rows.push({ id: U1, name: 'Aarav Mehta', telegram_chat_id: '42', settings: {}, ingest_token: 'c0ffee'.repeat(8), email_token: 'jobtoken1234567890', email_status: {} }, { id: U2, name: 'Other', telegram_chat_id: null, settings: {} });
  w.tables.job_resumes.rows.push(
    { id: RESUME_AI, user_id: U1, label: 'AI Engineer', parsed: parsedOf('AI Engineer'), active: true, for_job: null, file_name: 'ai.pdf', mime: 'application/pdf' },
    { id: RESUME_DE, user_id: U1, label: 'Data Engineer', parsed: parsedOf('Data Engineer'), active: true, for_job: null, file_name: 'de.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  );
  w.tables.job_resume_files.rows.push({ resume_id: RESUME_AI, user_id: U1, data: btoa('AI RESUME FILE') }, { resume_id: RESUME_DE, user_id: U1, data: btoa('DE RESUME FILE') });
  w.tables.job_settings.rows.push({ user_id: U1, data: { profile: { name: 'Aarav Mehta', phone: '+91 90000 12345', cities: ['Bengaluru', 'Hyderabad'], relocate: true, ctc: 12, ectc: 18, noticeDays: 30, location: 'Bengaluru', ...profile }, rules: { mode: 'auto', minScore: 70, ...rules }, watch }, connector: {}, connector_hash: null });
  w.rest = fakePostgrest(w.tables, { now: () => w.t });
  w.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    w.calls.push({ url, method: init.method || 'GET', body });
    if (url === `${SB}/auth/v1/user`) { const id = { 'Bearer tok-1': U1, 'Bearer tok-2': U2 }[init.headers.Authorization]; return id ? jsonRes(200, { id }) : jsonRes(401, {}); }
    if (u.origin === SB) { const r = w.rest(u.pathname.replace('/rest/v1/', '') + u.search, { method: init.method, body, prefer: init.headers.Prefer || '' }); return jsonRes(r.status, r.body); }
    if (u.host === 'api.telegram.org') { w.telegram.push(body.text); return jsonRes(200, { ok: true }); }
    if (u.host === 'boards-api.greenhouse.io') { const hit = greenhouse[u.pathname]; return hit ? jsonRes(200, hit) : jsonRes(404, {}); }
    if (url.endsWith('/chat/completions')) return jsonRes(200, { choices: [{ message: { content: JSON.stringify(w.llm ? w.llm(body) : {}) } }] });
    return jsonRes(404, {}); // the other careers APIs don't know these made-up companies
  };
  w.handler = createJobsHandler({ fetchImpl: w.fetch, env: ENV, now: () => w.t });
  w.call = async (body, headers = {}, { method = 'POST', query = {} } = {}) => {
    const out = { status: 200, headers: {}, text: '' };
    const res = { setHeader(k, v) { out.headers[k] = v; }, end(t) { out.text = t || ''; }, set statusCode(s) { out.status = s; }, get statusCode() { return out.status; } };
    await w.handler({ method, query, headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])), body }, res);
    return { status: out.status, json: out.text ? JSON.parse(out.text) : null };
  };
  w.user = (body, tok = 'tok-1') => w.call(body, { authorization: `Bearer ${tok}` });
  w.connect = async () => { w.tables.job_settings.rows[0].connector_hash = await keyHash(w.key); };
  w.jobs = () => w.tables.job_posts.rows;
  w.apps = () => w.tables.job_applications.rows;
  return w;
}

// ---------------------------------------------------------------- a pretend Google account
/**
 * Runs the generated script unchanged. Apps Script calls are synchronous but the handler isn't, so the script is replayed:
 * at an unanswered request it is stopped, the real handler answers, Gmail is rewound and the script starts again with the
 * answers so far. Every request still reaches the handler exactly once.
 */
function makeGmail(w, me = 'aarav.mehta@example.com') {
  let st = { threads: [], props: {}, triggers: [], seq: 0 };
  const g = { failNextSent: false, quota: false, get triggers() { return st.triggers; } };
  const wrapMsg = (th, m) => ({ getId: () => m.id, getFrom: () => m.from, getSubject: () => m.subject, getDate: () => new Date(m.at), getPlainBody: () => m.text || '', getBody: () => m.html || '', getThread: () => wrap(th) });
  const wrap = (th) => ({
    getId: () => th.id, getMessages: () => th.messages.map((m) => wrapMsg(th, m)),
    replyAll(body, o) { th.messages.push({ id: `m${++st.seq}`, from: me, to: th.messages[0].to, subject: `Re: ${th.messages[0].subject}`, text: body, at: w.t, files: o.attachments, name: o.name, sent: true }); return wrap(th); },
  });
  g.receive = ({ from, subject, text = '', html = '', at = w.t, threadId }) => {
    const m = { id: `m${++st.seq}`, from, subject, text, html, at };
    const th = st.threads.find((x) => x.id === threadId);
    if (th) th.messages.push(m); else st.threads.push({ id: `t${st.seq}`, messages: [m] });
  };
  g.sent = () => st.threads.flatMap((t) => t.messages.filter((m) => m.sent).map((m) => ({ ...m, threadId: t.id })));
  class Clock extends Date { constructor(...a) { super(...(a.length ? a : [w.t])); } static now() { return w.t; } }
  const env = {
    GmailApp: {
      search(q, start, max) {
        let list;
        if (/^in:sent/.test(q)) { const to = /to:\(([^)]+)\)/.exec(q)[1]; const sub = /subject:\("([^"]*)"\)/.exec(q)[1]; list = st.threads.filter((t) => t.messages.some((m) => m.sent && m.to === to && m.subject.includes(sub))); } else {
          const after = Number(/after:(\d+)/.exec(q)[1]) * 1000;
          const froms = /from:\(([^)]*)\)/.exec(q)[1].split(' OR ');
          list = st.threads.filter((t) => t.messages.some((m) => m.at >= after && froms.some((f) => m.from.includes(f))));
        }
        return list.slice(start, start + max).map(wrap);
      },
      getThreadById: (id) => { const t = st.threads.find((x) => x.id === id); return t ? wrap(t) : null; },
      createDraft: (to, subject, body, o) => ({ send() {
        if (g.quota) throw new Error('Service invoked too many times for one day: email.');
        const m = { id: `m${++st.seq}`, from: me, to, subject, text: body, at: w.t, files: o.attachments, name: o.name, sent: true };
        const th = { id: `t${++st.seq}`, messages: [m] };
        st.threads.push(th);
        return wrapMsg(th, m);
      } }),
    },
    PropertiesService: { getUserProperties: () => ({ getProperty: (k) => st.props[k] ?? null, setProperty: (k, v) => { st.props[k] = v; }, deleteProperty: (k) => { delete st.props[k]; } }) },
    ScriptApp: {
      getProjectTriggers: () => st.triggers.map((t) => ({ getHandlerFunction: () => t.fn, t })), deleteTrigger: (x) => { st.triggers = st.triggers.filter((t) => t !== x.t); },
      newTrigger: (fn) => ({ timeBased: () => ({ everyMinutes: (n) => ({ create: () => { st.triggers.push({ fn, n }); } }) }) }),
    },
    LockService: { getUserLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: { newBlob: (data, mime, name) => ({ data, mime, name }), base64Decode: (s) => atob(s), sleep: () => {} },
    UrlFetchApp: { fetch: (url, o) => g.fetch(url, o) },
    console: { log: () => {} }, Date: Clock,
  };
  const src = gmailScript({ url: `${SITE}/api/jobs`, key: w.key });
  const script = new Function(...Object.keys(env), `${src}\nreturn { connectArtha, stopArtha, arthaSync };`)(...Object.values(env)); // eslint-disable-line no-new-func
  const run = async (name) => {
    const answers = [];
    const before = structuredClone(st);
    for (;;) {
      st = structuredClone(before);
      let i = 0;
      let waiting = null;
      g.fetch = (url, o) => {
        if (i < answers.length) { const a = answers[i++]; if (a.error) throw new Error(a.error); return { getResponseCode: () => a.status, getContentText: () => JSON.stringify(a.json) }; }
        waiting = { url, o };
        throw new Error('waiting for the server');
      };
      let failure = null;
      try { script[name](); } catch (e) { failure = e; }
      if (!waiting) { if (failure) throw failure; return; }
      eq(waiting.url, `${SITE}/api/jobs`, 'the script only talks to your own Artha');
      const body = JSON.parse(waiting.o.payload);
      if (g.failNextSent && body.do === 'sent') { g.failNextSent = false; answers.push({ error: 'Address unavailable' }); continue; }
      answers.push(await w.call(body, waiting.o.headers));
    }
  };
  g.script = { connectArtha: () => run('connectArtha'), stopArtha: () => run('stopArtha'), arthaSync: () => run('arthaSync') };
  return g;
}

const alertMail = (jobs) => ({ from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: `${jobs.length}+ new jobs match your preferences`, text: `Your job alert for you\n${jobs.length} new jobs match your preferences.\n\n${jobs.map(([id, title, company, place]) => `${title}\n${company}\n${place}\nView job: https://www.linkedin.com/comm/jobs/view/${id}/?trackingId=abc&refId=x\n\n---------------------------------------------------------\n`).join('\n')}\nSee all jobs on LinkedIn: https://www.linkedin.com/comm/jobs/search` });
const POST = `Kavya Rao posted: We're hiring: AI Engineer (1-3 years)\nLocation: Bengaluru (Hybrid)\nMust have: Python, LLMs, RAG, LangGraph, FastAPI\nGood to have: Docker, AWS\nShare your CV at kavya@lotusailabs.com with Current CTC, Expected CTC and Notice Period.\nCompany: Lotus AI Labs`;
const postMail = () => ({ from: 'LinkedIn <notifications-noreply@linkedin.com>', subject: 'Kavya Rao shared a post: We’re hiring', text: POST });

const tests = [
  { name: 'page actions need a sign-in; unknown actions, bad bodies and other methods are refused', async fn() {
    const w = makeWorld();
    eq((await w.call({ action: 'status' })).status, 401);
    eq((await w.user({ action: 'nope' })).status, 400);
    eq((await w.user({ action: 'constructor' })).status, 400);
    eq((await w.call(null, {}, { method: 'DELETE' })).status, 405);
    eq((await w.call(null, {}, { method: 'GET' })).json, { ok: true, service: 'artha-jobs' });
    eq((await w.user({ action: 'status' })).json, { ai: true, telegram: true, telegramLinked: true, server: true });
  } },
  { name: 'the script key: only its hash is stored, wrong or replaced keys are refused and slowed down', async fn() {
    const w = makeWorld();
    const key = newKey();
    ok(/^[0-9a-f]{64}$/.test(key) && key !== newKey(), 'random key');
    eq(await keyHash(key), await sha256Hex(key), 'page and server hash the same way');
    await w.connect();
    ok(!JSON.stringify(w.tables.job_settings.rows).includes(w.key), 'the key itself is never in the database');
    eq((await w.call({ do: 'outbox' }, { 'x-artha-jobs-key': 'cd'.repeat(32) })).status, 401);
    eq((await w.call({ do: 'outbox' }, { 'x-artha-jobs-key': w.key })).json, { ok: true, items: [], check: [] });
    eq((await w.call({ do: 'outbox' })).status, 401, 'a script call without a key');
    for (let i = 0; i < LIMITS.scriptFail; i++) await w.call({ do: 'outbox' }, { 'x-artha-jobs-key': 'ee'.repeat(32) });
    eq((await w.call({ do: 'outbox' }, { 'x-artha-jobs-key': 'ee'.repeat(32) })).status, 429);
  } },
  { name: 'the whole loop: LinkedIn mail is read, the matching post is applied to with the right résumé, the reply is noticed', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(alertMail([['4001234567', 'Data Engineer', 'Nimbus Analytics', 'Bengaluru, Karnataka, India'], ['4009876543', 'Sales Manager', 'Kaveri Foods', 'Chennai, India']]));
    g.receive(postMail());
    g.receive({ from: 'Priya Nair via LinkedIn <messages-noreply@linkedin.com>', subject: 'Priya just messaged you', text: 'Priya Nair\nTalent Acquisition at Orbit Health\n\nHi Aarav, we have an opening for an ML Engineer. Could you share your resume and notice period?\n\nView message: https://www.linkedin.com/comm/messaging/thread/2-abc/' });
    g.receive({ from: 'Mum <mum@example.com>', subject: 'Dinner?', text: 'PRIVATE FAMILY EMAIL' });
    await g.script.connectArtha();
    eq(g.triggers.map((t) => [t.fn, t.n]), [['arthaSync', 10]], 'runs every ten minutes');
    ok(!JSON.stringify(w.calls).includes('PRIVATE FAMILY'), 'other emails never leave Gmail');
    eq(w.tables.job_notices.rows.map((n) => n.kind).sort(), ['job_alert', 'message', 'post']);
    ok(w.tables.job_notices.rows.some((n) => n.recruiter && n.person === 'Priya Nair'), 'recruiter message flagged');
    const post = w.jobs().find((j) => j.company === 'Lotus AI Labs');
    const de = w.jobs().find((j) => j.company === 'Nimbus Analytics');
    const sales = w.jobs().find((j) => j.company === 'Kaveri Foods');
    eq([post.method, post.apply_to, post.resume_id], ['email', 'kavya@lotusailabs.com', RESUME_AI], 'the AI résumé suits the AI job');
    eq(de.resume_id, RESUME_DE, 'the Data Engineer résumé suits the data job');
    eq([de.decision.action, de.needs_review], ['review', true], 'a LinkedIn-only job waits for you');
    eq(sales.decision.action, 'list', 'an unrelated job is only listed');
    eq(w.apps().length, 1);
    const app = w.apps()[0];
    eq([app.status, app.auto, app.to_email, app.resume_id], ['queued', true, 'kavya@lotusailabs.com', RESUME_AI]);
    ok(/Current CTC: ₹12 LPA/.test(app.body) && /Notice period: 30 days/.test(app.body), 'includes what the post asked for');
    eq(g.sent().length, 0, 'nothing leaves during the undo time');

    w.t += 20 * MIN;
    await g.script.arthaSync();
    eq(g.sent().length, 1);
    const mail = g.sent()[0];
    eq([mail.to, mail.name, mail.files.length, mail.files[0].data, mail.files[0].name], ['kavya@lotusailabs.com', 'Aarav Mehta', 1, 'AI RESUME FILE', 'Aarav-Mehta-AI-Engineer.pdf']);
    eq([app.status, app.thread_id, w.jobs().find((j) => j.id === post.id).status], ['sent', mail.threadId, 'applied']);
    ok(w.telegram.some((t) => /Applied to AI Engineer at Lotus AI Labs/.test(t)), 'told on Telegram');
    w.t += 10 * MIN;
    await g.script.arthaSync();
    eq(g.sent().length, 1, 'never sent twice');

    w.t += 24 * 60 * MIN;
    g.receive({ from: 'Kavya Rao <kavya@lotusailabs.com>', subject: `Re: ${mail.subject}`, text: 'Hi Aarav, your profile looks good. Can we schedule an interview on Thursday at 4 pm?\n\nOn Tue, 22 Dec 2026 Aarav wrote:\n> unfortunately old text', threadId: mail.threadId });
    await g.script.arthaSync();
    eq([app.stage, app.last_reply.kind], ['interview', 'interview']);
    ok(w.tables.job_notices.rows.some((n) => /interview invite/.test(n.title) && n.important));
    const before = w.tables.job_notices.rows.length;
    await g.script.arthaSync();
    eq(w.tables.job_notices.rows.length, before, 'the same reply is reported once');
  } },
  { name: 'ask-first mode never sends by itself; pausing or lowering the limit stops emails that were already queued', async fn() {
    const ask = makeWorld({ rules: { mode: 'ask' } });
    await ask.connect();
    const g1 = makeGmail(ask);
    g1.receive(postMail());
    await g1.script.connectArtha();
    eq([ask.apps().length, ask.jobs()[0].decision.action, ask.jobs()[0].needs_review], [0, 'review', true]);

    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    eq(w.apps()[0].status, 'queued');
    w.tables.job_settings.rows[0].data.rules.paused = true;
    w.t += 20 * MIN;
    await g.script.arthaSync();
    eq([g.sent().length, w.apps()[0].status], [0, 'queued'], 'the pause switch holds everything back');
    w.tables.job_settings.rows[0].data.rules.paused = false;
    w.tables.job_settings.rows[0].data.rules.exclude = ['Lotus AI Labs'];
    await g.script.arthaSync();
    eq([g.sent().length, w.apps()[0].status], [0, 'cancelled'], 'a company you exclude later is dropped');
  } },
  { name: 'cut off between sending and reporting: the script checks Sent first and never sends the email twice', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    w.t += 20 * MIN;
    g.failNextSent = true;
    let threw = false;
    try { await g.script.arthaSync(); } catch { threw = true; }
    ok(threw, 'the report failed');
    eq([g.sent().length, w.apps()[0].status], [1, 'sending']);
    w.t += 10 * MIN;
    await g.script.arthaSync();
    eq([g.sent().length, w.apps()[0].status, w.apps()[0].thread_id], [1, 'sent', g.sent()[0].threadId]);
  } },
  { name: 'cut off before sending: the email is released and goes out on the next run', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    w.t += 20 * MIN;
    eq((await w.call({ do: 'take', id: w.apps()[0].id }, { 'x-artha-jobs-key': w.key })).json.mail.to, 'kavya@lotusailabs.com');
    eq((await w.call({ do: 'take', id: w.apps()[0].id }, { 'x-artha-jobs-key': w.key })).json.mail, null, 'claimed once only');
    w.t += 10 * MIN;
    await g.script.arthaSync();
    eq([g.sent().length, w.apps()[0].status], [1, 'sent']);
  } },
  { name: 'Gmail’s daily quota postpones, a refused address fails with a reason, a replaced key switches the script off', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    w.t += 20 * MIN;
    g.quota = true;
    await g.script.arthaSync();
    eq(w.apps()[0].status, 'queued');
    ok(/daily sending limit/.test(w.apps()[0].error) && Date.parse(w.apps()[0].send_after) > w.t + 11 * 3600e3);
    g.quota = false;
    w.t += 13 * 3600e3;
    await g.script.arthaSync();
    eq(w.apps()[0].status, 'sent');
    g.receive({ from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', subject: 'Delivery Status Notification (Failure)', text: 'Address not found. Your message wasn’t delivered to kavya@lotusailabs.com', threadId: g.sent()[0].threadId, at: w.t + MIN });
    w.t += 10 * MIN;
    await g.script.arthaSync();
    eq([w.apps()[0].status, w.apps()[0].last_reply.kind], ['failed', 'bounce']);
    w.tables.job_settings.rows[0].connector_hash = 'f'.repeat(64);
    let msg = '';
    try { await g.script.arthaSync(); } catch (e) { msg = e.message; }
    ok(/Copy the new one/.test(msg), msg);
    eq(g.triggers.length, 0, 'an old script stops itself');
  } },
  { name: 'Google Alerts: only the ones about LinkedIn posts are passed on, and what they find waits for your OK', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    const link = (u) => `<https://www.google.com/url?rct=j&sa=t&url=${u}&ct=ga&usg=x>`;
    g.receive({ from: 'Google Alerts <googlealerts-noreply@google.com>', subject: 'Google Alert - site:linkedin.com/posts hiring "AI Engineer"', text: `=== Web - 1 new result for [site:linkedin.com/posts hiring "AI Engineer"] ===\n\nTara Iyer on LinkedIn: We are hiring an AI Engineer\nLinkedIn\nWe are hiring an AI Engineer in Bengaluru, 1-3 years. Python, LLMs, RAG, LangGraph, FastAPI. CV to tara@peepallearning.com\n${link('https://www.linkedin.com/posts/tara-demo_hiring-activity-7301')}` });
    g.receive({ from: 'Google Alerts <googlealerts-noreply@google.com>', subject: 'Google Alert - knee surgery', text: `PRIVATE TOPIC\n${link('https://health.example/knee')}` });
    g.receive({ from: '"jobs@linkedin.com" <someone@else.example>', subject: 'Hello', text: 'NOT LINKEDIN' });
    await g.script.connectArtha();
    ok(!/PRIVATE TOPIC|NOT LINKEDIN/.test(JSON.stringify(w.calls)), 'other alerts and look-alike senders never leave Gmail');
    const [job] = w.jobs();
    eq([w.jobs().length, job.source, job.title, job.method, job.apply_to, job.url], [1, 'search', 'AI Engineer', 'email', 'tara@peepallearning.com', 'https://www.linkedin.com/posts/tara-demo_hiring-activity-7301']);
    eq([job.decision.action, job.needs_review, w.apps().length], ['review', true, 0], 'found by a search engine: never sent by itself');
  } },
  { name: 'the daily limit spreads emails over the next days', async fn() {
    const w = makeWorld({ rules: { perDay: 2 } });
    await w.connect();
    const g = makeGmail(w);
    for (const [i, c] of ['Lotus AI Labs', 'Nimbus Analytics', 'Tidal Commerce', 'Orbit Health'].entries()) g.receive({ from: 'LinkedIn <notifications-noreply@linkedin.com>', subject: `Post ${i}`, text: POST.replace(/Lotus AI Labs/g, c).replace('kavya@lotusailabs.com', `jobs@company${i}.com`) });
    await g.script.connectArtha();
    const days = w.apps().map((a) => a.send_after.slice(0, 10)).sort();
    eq(days, ['2026-12-22', '2026-12-22', '2026-12-23', '2026-12-23']);
    const times = w.apps().map((a) => Date.parse(a.send_after)).sort((a, b) => a - b);
    ok(times[1] - times[0] >= 6 * MIN, 'spaced out');
  } },
  { name: 'LinkedIn’s own confirmations build the tracker: applied → viewed → not selected, and hiring systems too', async fn() {
    const w = makeWorld({ rules: { mode: 'ask' } });
    await w.connect();
    const g = makeGmail(w);
    g.receive(alertMail([['4001234567', 'Data Engineer', 'Nimbus Analytics', 'Bengaluru, India']]));
    await g.script.connectArtha();
    w.t += 60 * MIN;
    g.receive({ from: 'jobs-noreply@linkedin.com', subject: 'Aarav, your application was sent to Nimbus Analytics', text: 'Your application was sent to Nimbus Analytics\n\nData Engineer\nNimbus Analytics\nBengaluru, Karnataka, India\nView job: https://www.linkedin.com/comm/jobs/view/4001234567/?x=1' });
    await g.script.arthaSync();
    eq(w.apps().map((a) => [a.status, a.method, a.stage, a.title, a.job_id === w.jobs()[0].id]), [['done', 'linkedin', 'applied', 'Data Engineer', true]]);
    eq(w.jobs()[0].status, 'applied');
    w.t += 60 * MIN;
    g.receive({ from: 'jobs-noreply@linkedin.com', subject: 'Your application was viewed by Nimbus Analytics', text: 'Your application was viewed by Nimbus Analytics' });
    g.receive({ from: 'Orbit Health <no-reply@us.greenhouse-mail.io>', subject: 'Thank you for applying to Orbit Health', text: 'Thank you for applying to the ML Engineer role at Orbit Health. We have received your application.' });
    await g.script.arthaSync();
    eq(w.apps().length, 2);
    eq(w.apps().find((a) => a.company === 'Nimbus Analytics').events.map((e) => e.type), ['applied', 'viewed']);
    eq([w.apps()[1].company, w.apps()[1].title, w.apps()[1].method], ['Orbit Health', 'ML Engineer', 'site']);
    w.t += 60 * MIN;
    g.receive({ from: 'jobs-noreply@linkedin.com', subject: 'Your application to Data Engineer at Nimbus Analytics', text: 'Your update from Nimbus Analytics\nUnfortunately, we will not be moving forward with your application.' });
    await g.script.arthaSync();
    eq(w.apps().find((a) => a.company === 'Nimbus Analytics').stage, 'rejected');
  } },
  { name: 'a LinkedIn alert gets its full description from the company’s own careers page, then a real score', async fn() {
    const greenhouse = {
      '/v1/boards/nimbusanalytics/jobs': { jobs: [{ id: 77, title: 'Data Engineer', location: { name: 'Bengaluru' }, absolute_url: 'https://boards.greenhouse.io/nimbusanalytics/jobs/77', company_name: 'Nimbus Analytics', first_published: '2026-12-20T00:00:00Z' }, { id: 78, title: 'Data Engineer', location: { name: 'London' }, absolute_url: 'https://boards.greenhouse.io/nimbusanalytics/jobs/78', company_name: 'Nimbus Analytics' }] },
      '/v1/boards/nimbusanalytics/jobs/77': { id: 77, title: 'Data Engineer', location: { name: 'Bengaluru' }, absolute_url: 'https://boards.greenhouse.io/nimbusanalytics/jobs/77', content: `&lt;h2&gt;Requirements&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;2-4 years of experience&lt;/li&gt;&lt;li&gt;SQL, Python, Spark, Airflow and Kafka&lt;/li&gt;&lt;li&gt;AWS and dbt&lt;/li&gt;&lt;/ul&gt;&lt;p&gt;${'We build data products for retailers. '.repeat(12)}&lt;/p&gt;` },
    };
    const w = makeWorld({ greenhouse });
    await w.connect();
    const g = makeGmail(w);
    g.receive(alertMail([['4001234567', 'Data Engineer', 'Nimbus Analytics Pvt Ltd', 'Bengaluru, Karnataka, India']]));
    await g.script.connectArtha();
    const j = w.jobs()[0];
    eq([j.method, j.apply_url], ['site', 'https://boards.greenhouse.io/nimbusanalytics/jobs/77'], 'the opening in the right city');
    ok(/2-4 years/.test(j.description) && j.facts.full && j.facts.years.min === 2, 'description read');
    ok(!j.decision.reasons.some((r) => r.code === 'title-only') && j.decision.reasons.some((r) => r.code === 'manual'), JSON.stringify(j.decision));
    eq(w.tables.job_boards.rows.map((b) => [b.company_key, b.ats, b.token]), [['nimbus analytics', 'greenhouse', 'nimbusanalytics']]);
    ok(!w.calls.some((c) => /linkedin\.com/.test(new URL(c.url).host)), 'LinkedIn’s site is never contacted');
  } },
  { name: 'companies you watch: new openings that fit are added, others aren’t', async fn() {
    const greenhouse = { '/v1/boards/tidalcommerce/jobs': { jobs: [{ id: 1, title: 'AI Engineer', location: { name: 'Hyderabad' }, absolute_url: 'https://boards.greenhouse.io/tidalcommerce/jobs/1', company_name: 'Tidal Commerce', first_published: '2026-12-21T00:00:00Z' }, { id: 2, title: 'Office Chef', location: { name: 'Hyderabad' }, absolute_url: 'x' }, { id: 3, title: 'AI Engineer', location: { name: 'Pune' }, first_published: '2025-01-01T00:00:00Z' }] }, '/v1/boards/tidalcommerce/jobs/1': { id: 1, title: 'AI Engineer', location: { name: 'Hyderabad' }, absolute_url: 'https://boards.greenhouse.io/tidalcommerce/jobs/1', content: '<p>Python, LLMs, RAG, FastAPI. 1-3 years of experience.</p>' } };
    const w = makeWorld({ greenhouse, watch: [{ name: 'Tidal Commerce', ats: 'greenhouse', token: 'tidalcommerce' }] });
    const r = await w.user({ action: 'scan' });
    eq([r.status, r.json.found], [200, 1]);
    eq(w.jobs().map((j) => [j.title, j.source, j.company]), [['AI Engineer', 'site', 'Tidal Commerce']]);
    const again = await w.user({ action: 'scan' });
    eq(again.json.found, 0, 'checked at most twice a day');
    eq((await w.user({ action: 'company', name: 'https://boards.greenhouse.io/tidalcommerce' })).json.company, { name: 'Tidal Commerce', ats: 'greenhouse', token: 'tidalcommerce', system: 'Greenhouse', jobs: 3 });
    eq((await w.user({ action: 'company', name: 'Nobody Knows Us' })).status, 404);
  } },
  { name: 'one person can never touch another person’s jobs or emails', async fn() {
    const w = makeWorld();
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    const job = w.jobs()[0];
    eq((await w.user({ action: 'enrich', jobId: job.id }, 'tok-2')).status, 404);
    w.tables.job_settings.rows.push({ user_id: U2, data: {}, connector: {}, connector_hash: await keyHash('12'.repeat(32)) });
    w.t += 30 * MIN;
    const theirs = { 'x-artha-jobs-key': '12'.repeat(32) };
    eq((await w.call({ do: 'outbox' }, theirs)).json.items, []);
    eq((await w.call({ do: 'take', id: w.apps()[0].id }, theirs)).json.mail, null);
    await w.call({ do: 'sent', id: w.apps()[0].id }, theirs);
    await w.call({ do: 'replies', items: [{ id: w.apps()[0].id, text: 'x', date: new Date(w.t).toISOString() }] }, theirs);
    eq([w.apps()[0].status, w.apps()[0].last_reply], ['queued', null]);
    eq((await w.call({ do: 'take', id: "x' or 1=1" }, theirs)).json.mail, null);
  } },
  { name: 'phone notifications: kept once, codes never stored, the email copy isn’t a duplicate', async fn() {
    const w = makeWorld({ rules: { mode: 'ask' } });
    const s = createJobs({ db: async (p, o) => { const r = w.rest(p, o); if (r.status >= 300) throw new Error(JSON.stringify(r.body)); return r.body; }, now: () => w.t, fetchImpl: w.fetch });
    eq((await s.savePush(U1, { title: 'LinkedIn', text: 'Your verification code is 482913' })).ignored, true);
    eq((await s.savePush(U1, { title: 'Your application was viewed by Orbit Health', text: '' })).saved, 1);
    eq((await s.saveMail(U1, [{ from: 'jobs-noreply@linkedin.com', subject: 'Your application was viewed by Orbit Health', text: 'Your application was viewed by Orbit Health', date: new Date(w.t).toISOString() }])).saved, 1);
    eq((await s.savePush(U1, { title: 'LinkedIn', text: 'Your application was viewed by Orbit Health' })).duplicate, true);
    await s.savePush(U1, { title: 'New job for you', text: 'Data Engineer at Banyan Data in Hyderabad and 12 others' });
    eq(w.jobs().map((j) => [j.title, j.company, j.source, j.resume_id]), [['Data Engineer', 'Banyan Data', 'phone', RESUME_DE]]);
    ok(!JSON.stringify(w.tables.job_notices.rows).includes('482913'));
  } },
  { name: '/api/ingest: LinkedIn notifications from the phone and forwarded LinkedIn emails reach Jobs, quietly skipped before setup', async fn() {
    const secret = 'e'.repeat(64); // the same settings as ingest.test.js: the endpoint reads them once
    if (typeof globalThis.process === 'undefined') globalThis.process = { env: {} };
    Object.assign(process.env, { SUPABASE_URL: SB, SUPABASE_SERVICE_ROLE_KEY: 'eyJ.fake.service.key', EMAIL_INGEST_SECRET: secret });
    const ingest = (await import('../api/ingest.js')).default;
    const w = makeWorld({ rules: { mode: 'ask' } });
    w.t = Date.now();
    w.tables.profiles.rows[0].email_token = '0123456789abcdef01234567';
    const post = async (body, { headers = {}, query = { token: 'c0ffee'.repeat(8) } } = {}) => {
      const out = { status: 200, text: '' };
      const res = { setHeader() {}, end(t) { out.text = t || ''; }, set statusCode(s) { out.status = s; }, get statusCode() { return out.status; } };
      const real = globalThis.fetch;
      globalThis.fetch = w.fetch;
      try { await ingest({ method: 'POST', headers, query, body, url: '/api/ingest' }, res); } finally { globalThis.fetch = real; }
      return { status: out.status, json: out.text ? JSON.parse(out.text) : null };
    };
    const push = await post({ kind: 'linkedin', title: 'LinkedIn', text: 'Banyan Data is hiring a Data Engineer in Hyderabad', receivedAt: Date.now() });
    eq([push.status, push.json.saved, push.json.jobs], [200, 1, 1], JSON.stringify(push.json));
    eq(w.jobs().map((j) => [j.user_id, j.title, j.company, j.source]), [[U1, 'Data Engineer', 'Banyan Data', 'phone']]);
    eq((await post({ kind: 'linkedin', title: 'x', text: 'y' }, { query: { token: 'f'.repeat(48) } })).status, 401);
    const eml = ['From: LinkedIn <messages-noreply@linkedin.com>', 'To: u-0123456789abcdef01234567@in.example.com', 'Subject: Priya just messaged you', `Date: ${new Date().toUTCString()}`, 'Content-Type: text/plain; charset=utf-8', '', 'Priya Nair', 'Recruiter at Nimbus Analytics', '', 'Hi Aarav, we have an opening for a Data Engineer role. Could you share your resume and notice period?'].join('\r\n');
    const mail = await post(eml, { headers: { 'x-artha-email-secret': secret, 'x-artha-recipient': 'u-0123456789abcdef01234567@in.example.com' }, query: { source: 'email' } });
    eq([mail.status, mail.json.saved], [200, 1], JSON.stringify(mail.json));
    const note = w.tables.job_notices.rows.find((n) => n.kind === 'message');
    eq([note.person, note.recruiter, note.channel], ['Priya Nair', true, 'email']); eq(w.tables.profiles.rows[0].email_status.last_result, 'linkedin');
    const fetchOk = w.fetch;
    w.fetch = async (url, init) => (/\/rest\/v1\/job_/.test(url) ? jsonRes(404, { code: 'PGRST205', message: "Could not find the table 'public.job_settings' in the schema cache" }) : fetchOk(url, init));
    eq([(await post({ kind: 'linkedin', title: 'x', text: 'Nimbus is hiring a Data Engineer' })).json.reason], ['jobs-not-set-up']);
  } },
  { name: 'daily check: needs the cron secret, tidies up old jobs and sends one summary', async fn() {
    const w = makeWorld({ rules: { mode: 'ask' } });
    await w.connect();
    const g = makeGmail(w);
    g.receive(postMail());
    await g.script.connectArtha();
    w.tables.job_posts.rows.push({ id: 'old', user_id: U1, key: 'old', status: 'new', found_at: new Date(w.t - 80 * 864e5).toISOString(), source: 'manual', description: 'x' });
    eq((await w.call(null, {}, { method: 'GET', query: { cron: '1' } })).status, 401);
    w.telegram.length = 0;
    const r = await w.call(null, { authorization: 'Bearer cron-secret-5678' }, { method: 'GET', query: { cron: '1' } });
    eq([r.status, r.json.done, r.json.failed], [200, 1, 0]);
    ok(!w.jobs().some((j) => j.id === 'old'));
    ok(w.telegram.length === 1 && /1 job waiting for your OK/.test(w.telegram[0]), JSON.stringify(w.telegram));
  } },
  { name: 'AI rewrites are fact-checked: new numbers and names are dropped, new skills need your yes', async fn() {
    const resumeText = 'Built REST APIs in Python for 40 teams.\nReduced costs by 20% with caching.';
    const r = cleanEdits({ edits: [
      { before: 'Built REST APIs in Python for 40 teams.', after: 'Designed REST APIs in Python used by 40 internal teams.', why: 'Clearer' },
      { before: 'Reduced costs by 20% with caching.', after: 'Reduced costs by 45% with caching across teams.', why: 'x' },
      { before: 'Reduced costs by 20% with caching.', after: 'Cut costs by 20% with Redis caching for busy teams.', why: 'y' },
      { before: 'Never said this.', after: 'Something else entirely that sounds nice here.', why: 'z' },
      { before: 'Built REST APIs in Python for 40 teams.', after: 'Same line twice is ignored completely here.', why: '' },
    ] }, { resumeText, jobTitle: 'Backend Engineer', known: [] });
    eq(r.edits.map((e) => [e.after.slice(0, 12), e.confirm]), [['Designed RES', []]]);
    eq(r.dropped, 2);
    const w = makeWorld({ llm: () => ({ edits: [{ before: 'Built REST APIs in Python for 40 teams.', after: 'Built Kafka-backed REST APIs in Python for 40 teams.', why: 'k' }] }) });
    const api = await w.user({ action: 'tailor', bullets: ['Built REST APIs in Python for 40 teams.'], resumeText, job: { title: 'Backend', must: ['Kafka'], text: 'Kafka' } });
    eq(api.json.edits.map((e) => e.confirm), [['Kafka']]);
  } },
  { name: 'AI text is used only when every fact of the draft survived', async fn() {
    const draft = 'Hi Kavya,\n\nI have 1.4 years of experience. CTC: ₹8 LPA.\nhttps://www.linkedin.com/in/x\nRegards,\nAarav';
    ok(keepFacts(draft.replace('I have', 'I bring'), draft));
    eq([keepFacts(draft.replace('1.4', '4'), draft), keepFacts(draft.replace('CTC: ₹8 LPA.', ''), draft), keepFacts(`${draft} [Your Name]`, draft), keepFacts(`${draft} https://evil.example`, draft), keepFacts('', draft)], [null, null, null, null, null]);
    eq(cleanRead({ job: false }), null);
    eq(cleanRead({ job: true, text: 'Hiring Data Engineer in Pune, mail hr@acme.com', title: 'Data Engineer', company: 'Google' }), { text: 'Hiring Data Engineer in Pune, mail hr@acme.com', title: 'Data Engineer', company: '', location: '' });
    const w = makeWorld({ llm: () => ({ body: 'Totally different with 99% numbers and enough length to pass the checks.' }) });
    eq((await w.user({ action: 'letter', draft, job: { title: 'AI Engineer' } })).status, 422);
    eq((await w.user({ action: 'read', image: 'data:text/html;base64,AAAA' })).status, 400);
  } },
  { name: 'careers links: only known hiring systems are ever contacted', async fn() {
    eq(boardFromUrl('https://job-boards.greenhouse.io/acme/jobs/123?gh_src=x'), { ats: 'greenhouse', token: 'acme', id: '123' });
    eq(boardFromUrl('https://boards.greenhouse.io/embed/job_app?for=acme&token=9'), { ats: 'greenhouse', token: 'acme', id: '9' });
    eq([boardFromUrl('https://jobs.lever.co/acme/ab-12/apply').ats, boardFromUrl('https://jobs.ashbyhq.com/Acme%20Co/1'), boardFromUrl('https://acme.recruitee.com/o/dev').id, boardFromUrl('https://evil.example/x')], ['lever', null, 'dev', null]);
    eq(['https://api.lever.co/v0/postings/x', 'http://api.lever.co/x', 'https://api.lever.co.evil.example/x', 'https://169.254.169.254/latest', 'https://a@api.lever.co/x', 'https://api.lever.co:8443/x', 'https://x.y.recruitee.com/'].map(allowedUrl), [true, false, false, false, false, false, false]);
    eq(tokensFor('Nimbus Analytics Pvt. Ltd.'), ['nimbusanalytics', 'nimbus-analytics', 'NimbusAnalytics']);
    const list = [{ title: 'Data Engineer', location: 'London', mode: '' }, { title: 'Senior Data Engineer', location: 'Bengaluru', mode: '' }];
    eq(pickJob(list, { title: 'Data Engineer', location: 'Bengaluru, India' }).location, 'Bengaluru');
    eq(pickJob([list[0]], { title: 'Data Engineer', location: 'Bengaluru, India' }), null, 'same title in another city is another job');
    eq(htmlText('&lt;h2&gt;You&lt;/h2&gt;&lt;ul&gt;&lt;li&gt;SQL &amp;amp; Python&lt;/li&gt;&lt;li&gt;dbt&lt;/li&gt;&lt;/ul&gt;'), 'You\n\n- SQL & Python\n- dbt');
  } },
];

export default { name: 'jobs-api', tests };
