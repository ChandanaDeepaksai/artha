// POST /api/ingest — receives a bank / card SMS from your phone, turns it into a categorised
// transaction in Supabase, updates balances and replies with a budget alert.
//
// Auth:  ?token=<capture key>   (or header "Authorization: Bearer <key>" / "x-artha-token", or JSON "token")
// Body:  JSON { "text": "<sms>", "sender"?: "VM-HDFCBK", "receivedStamp"?: 1732780000000 }
//        (also accepts message/body/sms/content keys, form-encoded bodies or raw text/plain)
// Reply: { ok, message, level: 'ok'|'warn'|'over', budget, transaction } — show `message` as a phone notification.
//
// Brand promo SMS (Deals → personal coupons, opt-in on the phone): the same endpoint with JSON
// { text, sender: 'VM-SWIGGY-P', receivedAt, kind: 'offer' } saves the coupon (code, validity, app) in
// deal_user_offers and replies { ok: true, offer: { title, code, validUntil, platform } } or { ok: true, ignored: true, reason }.
//
// Bank alert EMAILS (?source=email): posted by the Cloudflare Email Worker (cloudflare/email-worker.js) with
// the raw message as the body and headers x-artha-email-secret (= EMAIL_INGEST_SECRET) and x-artha-recipient
// (u-<email_token>@<EMAIL_INGEST_DOMAIN>). Only the extracted alert sentence is stored, never the email.
// See docs/EMAIL_CAPTURE.md.
//
// LinkedIn (Artha Jobs): forwarded emails from linkedin.com or a company's hiring system, and notifications of the LinkedIn
// app posted by the Android app as { kind: 'linkedin', title, text, receivedAt }, are handed to _lib/jobs-server.js. They
// never become transactions. Needs supabase/jobs-schema.sql.
//
// Credit card bills: when a bank debit and the card's own "payment received" message pair up (same amount,
// within 3 days), the debit becomes a Credit Card Bill transfer — a bill paid through Amazon Pay, CRED or
// net banking is never counted as spending.
import { parseSms } from '../public/js/core/sms-parser.js';
import { buildTransaction, stripPrivate, linkCardPayments } from '../public/js/core/categorize.js';
import { parseEmail, parseMime, senderAddress, emailTokenFromRecipient, gmailForwardingConfirmation } from '../public/js/core/email-parser.js';
import { periodFor, startOfWeek, nowParts, addDays } from '../public/js/lib/dates.js';
import { setCurrency, money, pct } from '../public/js/lib/format.js';
import { uuid, hashString } from '../public/js/lib/util.js';
import { HIRING_SENDERS } from '../public/jobs/js/core/linkedin.js';
import { ALERT_SENDER } from '../public/jobs/js/core/search-alert.js';
import { parseOfferSms } from './_lib/offer-sms.js';
import { createJobs } from './_lib/jobs-server.js';

const SB_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SB_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
const TELEGRAM = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const EMAIL_SECRET = (process.env.EMAIL_INGEST_SECRET || '').trim();

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}

async function sb(path, { method = 'GET', body, prefer } = {}) {
  const headers = { apikey: SB_KEY, 'Content-Type': 'application/json' };
  // Legacy service_role keys are JWTs; new sb_secret_ keys go in the apikey header only.
  if (SB_KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${SB_KEY}`;
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(`${SB_URL}/rest/v1/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  if (!r.ok) throw new Error(`Supabase ${r.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

async function readBody(req) {
  const b = req.body;
  if (b !== undefined && b !== null && !(typeof b === 'object' && typeof b.pipe === 'function')) {
    const asText = typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : null;
    if (asText == null) return b;
    return parseText(asText);
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 32000) break;
    chunks.push(c);
  }
  return parseText(Buffer.concat(chunks).toString('utf8'));
}

function parseText(s) {
  if (!s) return {};
  try { return JSON.parse(s); } catch { /* not JSON */ }
  if (/^[\w%.+-]+=/.test(s) && !/\s/.test(s.slice(0, 40))) return Object.fromEntries(new URLSearchParams(s));
  return { text: s };
}

const pick = (o, keys) => {
  for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k];
  return null;
};

function toMillis(v) {
  if (v == null || v === '') return Date.now();
  if (typeof v === 'number' || /^\d{10,13}$/.test(String(v))) {
    const n = Number(v);
    return n < 1e12 ? n * 1000 : n;
  }
  const d = Date.parse(v);
  return Number.isFinite(d) ? d : Date.now();
}

/** Constant-time string comparison (no node:crypto, so this file also runs in the browser test runner). */
function safeEqual(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0 && x.length > 0;
}

/** Raw request body as text (emails can be large: up to ~1 MB). */
async function readRaw(req, limit = 1100000) {
  const b = req.body;
  if (typeof b === 'string') return b.slice(0, limit);
  if (b && typeof b === 'object' && typeof b.pipe !== 'function') {
    if (typeof Buffer !== 'undefined' && Buffer.isBuffer(b)) return b.toString('utf8').slice(0, limit);
    if (b instanceof Uint8Array) return new TextDecoder().decode(b).slice(0, limit);
    if (typeof b.raw === 'string') return b.raw.slice(0, limit);
    return '';
  }
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return '';
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) break;
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const minutesOf = (t) => (/^\d{2}:\d{2}/.test(String(t || '')) ? Number(String(t).slice(0, 2)) * 60 + Number(String(t).slice(3, 5)) : null);
const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The same payment already recorded from the other channel (bank SMS vs bank email)? Banks usually send both.
 * Same amount and kind, same account when both are known, and within 20 minutes when both times are known
 * (otherwise the same day and the same payee).
 */
async function crossSourceDuplicate(uid, row) {
  const near = await sb(`transactions?user_id=eq.${uid}&date=gte.${addDays(row.date, -1)}&date=lte.${addDays(row.date, 1)}&select=id,type,amount,date,time,account_id,to_account_id,merchant,source&limit=400`);
  const mine = minutesOf(row.time);
  return (near || []).find((t) => {
    if (!t || t.source === row.source || !['sms', 'email'].includes(t.source)) return false;
    if (Math.abs((Number(t.amount) || 0) - Number(row.amount)) > 0.01 || t.type !== row.type) return false;
    if (row.account_id && t.account_id && row.account_id !== t.account_id) return false;
    if (row.to_account_id && t.to_account_id && row.to_account_id !== t.to_account_id) return false;
    const theirs = minutesOf(t.time);
    if (mine != null && theirs != null) {
      const dayGap = Math.round((Date.parse(`${t.date}T00:00:00Z`) - Date.parse(`${row.date}T00:00:00Z`)) / 864e5);
      return Math.abs(theirs + dayGap * 1440 - mine) <= 20;
    }
    return t.date === row.date && normName(t.merchant) === normName(row.merchant);
  }) || null;
}

/**
 * A bank debit and the card's "payment received" credit (same amount, within 3 days) are one credit card bill:
 * turn the debit into a Credit Card Bill transfer. Works whichever of the two arrives first.
 * Returns the changes made ([{ id, patch, reason }]).
 */
async function pairCardBills(uid, row, categories, accounts) {
  const cc = (categories || []).find((c) => c.key === 'cc_bill' && !c.archived);
  if (!cc) return [];
  const cardSide = row.type === 'transfer' && row.category_id === cc.id && !row.account_id;
  if (row.type !== 'expense' && !cardSide) return [];
  const near = await sb(`transactions?user_id=eq.${uid}&date=gte.${addDays(row.date, -6)}&date=lte.${addDays(row.date, 6)}&select=id,type,category_id,account_id,to_account_id,amount,date,merchant,method,raw,tags&limit=1000`);
  const list = (near || []).some((t) => t.id === row.id) ? near : [...(near || []), row];
  const ids = new Set(cardSide
    ? list.filter((t) => t.type === 'expense' && Math.abs((Number(t.amount) || 0) - Number(row.amount)) <= 1).map((t) => t.id)
    : [row.id]);
  const found = linkCardPayments(list, categories, accounts, { ids });
  for (const f of found) {
    await sb(`transactions?id=eq.${f.id}&user_id=eq.${uid}`, { method: 'PATCH', body: f.patch, prefer: 'return=minimal' });
  }
  return found;
}

/**
 * Save one parsed bank message (SMS or email) as a transaction, pair card bills, sync balances and build the
 * phone-notification reply. Returns the JSON reply.
 */
async function recordParsed({ profile, parsed, text, source, ref = null }) {
  const uid = profile.id;
  const settings = profile.settings || {};
  const tz = settings.timezone || 'Asia/Kolkata';
  const [categories, rules, accounts] = await Promise.all([
    sb(`categories?user_id=eq.${uid}&select=*`),
    sb(`rules?user_id=eq.${uid}&select=*`),
    sb(`accounts?user_id=eq.${uid}&select=*`),
  ]);
  const draft = buildTransaction(parsed, { rules, categories, accounts, defaultUpiApp: profile.default_upi_app, raw: text, source });
  const account = draft._account;
  const via = draft._via;
  // Emails: the Message-ID identifies a re-delivered copy (the relay retries on errors) when there's no bank ref.
  if (ref && !parsed.ref) draft.ref = ref;
  const row = { ...stripPrivate(draft), id: uuid(), user_id: uid };
  if (await crossSourceDuplicate(uid, row)) {
    return { ok: true, duplicate: true, level: 'ok', message: `Already recorded from your bank ${source === 'email' ? 'SMS' : 'email'}.` };
  }
  const inserted = await sb('transactions?on_conflict=user_id,ref', { method: 'POST', body: row, prefer: 'resolution=ignore-duplicates,return=representation' });
  if (!inserted || !inserted.length) return { ok: true, duplicate: true, level: 'ok', message: 'Already recorded.' };

  // When the bank tells us the exact balance / outstanding, trust it over our running total.
  if (account) {
    let patch = null;
    if (account.type === 'credit_card') {
      if (parsed.outstanding != null) patch = { balance: parsed.outstanding };
      else if (parsed.availableLimit != null && Number(account.credit_limit) > 0) patch = { balance: Math.max(0, Number(account.credit_limit) - parsed.availableLimit) };
    } else if (parsed.balance != null && (account.type === 'bank' || account.type === 'wallet')) {
      patch = { balance: parsed.balance };
    }
    if (patch) await sb(`accounts?id=eq.${account.id}&user_id=eq.${uid}`, { method: 'PATCH', body: patch, prefer: 'return=minimal' }).catch(() => {});
  }

  // A credit card bill paid from the bank (through any app) pairs with the card's own payment message.
  let paired = [];
  try { paired = await pairCardBills(uid, row, categories, accounts); } catch (e) { console.warn('[artha-ingest] pairing', String((e && e.message) || e).slice(0, 160)); }
  const self = paired.find((p) => p.id === row.id);
  if (self) Object.assign(row, self.patch);

  const cat = categories.find((c) => c.id === row.category_id);
  let alert = null;
  let level = 'ok';
  let budget = null;
  if (row.type === 'expense' && cat) {
    const today = nowParts(tz).date;
    const p = periodFor(today, profile.month_start_day || 1);
    if (row.date >= p.start && row.date <= p.end) {
      const lim = Number(cat.monthly_limit) || 0;
      if (lim > 0) {
        const txs = await sb(`transactions?user_id=eq.${uid}&category_id=eq.${cat.id}&date=gte.${p.start}&date=lte.${p.end}&select=amount,type`);
        const spent = txs.reduce((a, t) => a + (t.type === 'expense' ? Number(t.amount) : t.type === 'income' ? -Number(t.amount) : 0), 0);
        const ratio = spent / lim;
        const alertAt = (Number(cat.alert_at) || 80) / 100;
        budget = { category: cat.name, spent, limit: lim, ratio: Math.round(ratio * 1000) / 1000 };
        if (ratio >= 1) { level = 'over'; alert = `⚠️ ${cat.name} budget exceeded: ${money(spent)} of ${money(lim)} (${pct(ratio)}).`; }
        else if (ratio >= alertAt) { level = 'warn'; alert = `Heads up: ${pct(ratio)} of your ${cat.name} budget used — ${money(lim - spent)} left.`; }
      }
      if (cat.is_restricted && Number(cat.weekly_limit) > 0) {
        const ws = startOfWeek(today);
        const wk = await sb(`transactions?user_id=eq.${uid}&category_id=eq.${cat.id}&type=eq.expense&date=gte.${ws}&date=lte.${today}&select=id`);
        if (wk.length > Number(cat.weekly_limit)) {
          level = 'over';
          alert = `${alert ? `${alert} ` : ''}${wk.length} ${cat.name} payments this week (your limit is ${cat.weekly_limit}).`;
        }
      }
    }
  }

  const amountText = money(row.amount, { decimals: row.amount % 1 ? 2 : 0 });
  const head = `${row.type === 'income' ? '+' : ''}${amountText} · ${row.merchant}${cat ? ` → ${cat.name}` : ' (uncategorised)'}`;
  const notes = [];
  if (self) notes.push('Matched your credit card’s payment — counted as a card bill, not spending.');
  else if (paired.length) notes.push(`Matched ${paired.length === 1 ? 'a bank payment' : `${paired.length} bank payments`} to this card bill — not counted as spending.`);
  else if (via && !cat) notes.push(`Paid through ${via} — open Artha to say what it was for (card bill, bill, shopping…).`);
  if (alert) notes.push(alert);
  const message = notes.length ? `${head}\n${notes.join(' ')}` : head;

  if (TELEGRAM && profile.telegram_chat_id && (level !== 'ok' || settings.telegram_all)) {
    await fetch(`https://api.telegram.org/bot${TELEGRAM}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: profile.telegram_chat_id, text: `Artha · ${message}` }),
    }).catch(() => {});
  }

  return {
    ok: true, message, level, budget,
    transaction: { id: row.id, date: row.date, time: row.time, amount: row.amount, type: row.type, merchant: row.merchant, category: cat ? cat.name : null, account: account ? account.name : null, source },
    pairedCardBills: paired.length,
  };
}

/** Remember the last forwarded email on the profile (shown in Settings → Capture sources). */
async function saveEmailStatus(profile, patch) {
  const prev = profile.email_status && typeof profile.email_status === 'object' ? profile.email_status : {};
  const next = { ...prev, ...patch, last_email_at: new Date().toISOString() };
  await sb(`profiles?id=eq.${profile.id}`, { method: 'PATCH', body: { email_status: next }, prefer: 'return=minimal' }).catch((e) => {
    console.warn('[artha-ingest] email status', String((e && e.message) || e).slice(0, 160));
  });
}

// ---------------------------------------------------------------- Artha Jobs
const isJobMail = (from) => { const d = String(from || '').split('@')[1] || ''; return ['linkedin.com', ...HIRING_SENDERS].some((x) => d === x || d.endsWith(`.${x}`)) || String(from).toLowerCase() === ALERT_SENDER; };
const jobs = () => createJobs({
  db: sb, log: (...p) => console.warn('[artha-ingest] jobs', ...p.map((x) => String((x && x.message) || x).slice(0, 160))),
  notify: TELEGRAM ? (chat, text) => fetch(`https://api.telegram.org/bot${TELEGRAM}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }) }) : null,
});
/** Runs a Jobs call; when jobs-schema.sql hasn't been run the message is ignored instead of being retried for days. */
async function toJobs(fn) {
  try { return await fn(jobs()); } catch (e) {
    if (/job_\w+/.test(String(e && e.message)) && /does not exist|schema cache|PGRST205|42P01/.test(String(e.message))) return { ok: true, ignored: true, reason: 'jobs-not-set-up' };
    throw e;
  }
}

/** POST /api/ingest?source=email — a bank alert email relayed by the Cloudflare Email Worker. */
async function handleEmail(req, res) {
  if (!EMAIL_SECRET) return send(res, 503, { ok: false, error: 'Email capture is not configured: set EMAIL_INGEST_SECRET in Vercel (see docs/EMAIL_CAPTURE.md)' });
  if (!safeEqual(req.headers['x-artha-email-secret'], EMAIL_SECRET)) return send(res, 401, { ok: false, error: 'Bad email relay secret' });
  const token = emailTokenFromRecipient(String(req.headers['x-artha-recipient'] || ''));
  if (!token) return send(res, 400, { ok: false, reject: true, error: 'Not an Artha forwarding address' });
  let raw;
  try { raw = await readRaw(req); } catch { return send(res, 400, { ok: false, error: 'Could not read the email' }); }
  if (!raw || !raw.trim()) return send(res, 400, { ok: false, error: 'Empty email' });

  let profile;
  try {
    const rows = await sb(`profiles?email_token=eq.${encodeURIComponent(token)}&select=*`);
    profile = rows && rows[0];
  } catch (e) {
    const msg = String((e && e.message) || e);
    if (/email_token/.test(msg)) return send(res, 500, { ok: false, error: 'Run supabase/migrations/20261204_email_capture.sql in Supabase first' });
    throw e;
  }
  if (!profile) return send(res, 404, { ok: false, reject: true, error: 'Unknown forwarding address' });
  const tz = (profile.settings && profile.settings.timezone) || 'Asia/Kolkata';
  setCurrency(profile.currency || 'INR', profile.locale || undefined);

  // Gmail asks the new forwarding address to confirm: show the code in Artha → Settings.
  const confirm = gmailForwardingConfirmation(raw);
  if (confirm) {
    await saveEmailStatus(profile, { last_result: 'gmail_confirmation', last_subject: 'Gmail forwarding confirmation', gmail_confirmation: { ...confirm, at: new Date().toISOString() } });
    return send(res, 200, { ok: true, gmailConfirmation: true });
  }

  const mime = parseMime(raw);
  if (isJobMail(senderAddress(mime.headers.from))) {
    const h = mime.headers;
    const out = await toJobs((j) => j.saveMail(profile.id, [{ id: h['message-id'] || '', from: h.from, subject: h.subject, date: h.date, text: mime.text, html: mime.html }]));
    await saveEmailStatus(profile, { last_result: out.ignored ? out.reason : 'linkedin', last_subject: String(h.subject || '').slice(0, 140) });
    return send(res, 200, out);
  }

  const r = parseEmail(raw, { receivedAt: Date.now(), timeZone: tz });
  if (!r || !r.ok) {
    await saveEmailStatus(profile, { last_result: (r && r.reason) || 'unreadable', last_subject: String((r && r.subject) || '').slice(0, 140) });
    return send(res, 200, { ok: true, ignored: true, reason: (r && r.reason) || 'unreadable', message: 'Not a transaction — ignored.' });
  }
  const ref = r.messageId ? `m${hashString(String(r.messageId).toLowerCase())}` : null;
  const out = await recordParsed({ profile, parsed: r.parsed, text: r.alertText, source: 'email', ref });
  await saveEmailStatus(profile, { last_result: out.duplicate ? 'duplicate' : 'recorded', last_subject: String(r.subject || '').slice(0, 140) });
  return send(res, 200, out);
}

/** Brand promo SMS → personal coupon in deal_user_offers (never a transaction). */
async function saveOffer(res, { profile, text, sender, receivedAt, timeZone }) {
  const deals = profile.settings && profile.settings.deals;
  if (deals && deals.offerSms === false) return send(res, 200, { ok: true, ignored: true, reason: 'opted-out' });
  const r = parseOfferSms({ text, sender: sender ? String(sender) : '', receivedAt, timeZone });
  if (r.ignored) return send(res, 200, { ok: true, ignored: true, reason: r.ignored });
  try {
    await sb('deal_user_offers?on_conflict=user_id,id', {
      method: 'POST',
      body: { id: r.offer.id, user_id: profile.id, offer: r.offer, source: 'sms', sender: r.sender, valid_until: r.validUntil },
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  } catch (e) {
    console.error('[artha-ingest] offer', String((e && e.message) || e).slice(0, 200));
    return send(res, 500, { ok: false, error: 'Could not save the offer — run supabase/deals-schema.sql in Supabase' });
  }
  return send(res, 200, { ok: true, offer: { title: r.title, code: r.code, validUntil: r.validUntil, platform: r.platform } });
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-artha-token, x-artha-email-secret, x-artha-recipient, x-artha-format');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method === 'GET') return send(res, 200, { ok: true, service: 'artha-ingest', configured: !!(SB_URL && SB_KEY) });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST' });
  if (!SB_URL || !SB_KEY) return send(res, 500, { ok: false, error: 'Server not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel' });

  const query = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
  if (String(query.source || '').toLowerCase() === 'email') {
    try { return await handleEmail(req, res); } catch (e) {
      console.error('[artha-ingest] email', e);
      return send(res, 500, { ok: false, error: 'Could not record the email', detail: String((e && e.message) || e).slice(0, 200) });
    }
  }
  let body;
  try { body = await readBody(req); } catch { return send(res, 400, { ok: false, error: 'Could not read request body' }); }
  const authz = String(req.headers.authorization || '');
  const token = String(
    pick(query, ['token', 'key']) || req.headers['x-artha-token'] || (authz.startsWith('Bearer ') ? authz.slice(7) : '') || pick(body, ['token', 'key']) || '',
  ).trim();
  if (!/^[a-f0-9]{32,128}$/i.test(token)) return send(res, 401, { ok: false, error: 'Missing or invalid capture key' });

  const text = String(pick(body, ['text', 'message', 'body', 'sms', 'content', 'msg']) || '').slice(0, 2000);
  if (!text.trim()) return send(res, 400, { ok: false, error: 'No SMS text found — send JSON with a "text" field' });
  const sender = pick(body, ['from', 'sender', 'address', 'phone']);
  const receivedAt = toMillis(pick(body, ['receivedStamp', 'received_at', 'receivedAt', 'timestamp', 'date', 'sentStamp']));

  try {
    const profiles = await sb(`profiles?ingest_token=eq.${encodeURIComponent(token)}&select=*`);
    const profile = profiles && profiles[0];
    if (!profile) return send(res, 401, { ok: false, error: 'Unknown capture key' });
    const settings = profile.settings || {};
    const tz = settings.timezone || 'Asia/Kolkata';
    setCurrency(profile.currency || 'INR', profile.locale || undefined);

    if (String(pick(body, ['kind']) || pick(query, ['kind']) || '').toLowerCase() === 'offer') {
      return await saveOffer(res, { profile, text, sender, receivedAt, timeZone: tz });
    }

    if (String(pick(body, ['kind']) || '').toLowerCase() === 'linkedin') {
      return send(res, 200, await toJobs((j) => j.savePush(profile.id, { title: String(pick(body, ['title']) || '').slice(0, 300), text, at: receivedAt })));
    }

    const parsed = parseSms(text, { receivedAt, timeZone: tz, sender: sender ? String(sender) : undefined });
    if (!parsed) return send(res, 200, { ok: true, ignored: true, level: 'ok', message: 'Not a transaction — ignored.' });

    return send(res, 200, await recordParsed({ profile, parsed, text, source: 'sms' }));
  } catch (e) {
    console.error('[artha-ingest]', e);
    return send(res, 500, { ok: false, error: 'Could not record the transaction', detail: String((e && e.message) || e).slice(0, 200) });
  }
}
