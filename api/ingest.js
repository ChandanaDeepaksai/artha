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
import { parseSms } from '../public/js/core/sms-parser.js';
import { buildTransaction, stripPrivate } from '../public/js/core/categorize.js';
import { periodFor, startOfWeek, nowParts } from '../public/js/lib/dates.js';
import { setCurrency, money, pct } from '../public/js/lib/format.js';
import { uuid } from '../public/js/lib/util.js';
import { parseOfferSms } from './_lib/offer-sms.js';

const SB_URL = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SB_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '').trim();
const TELEGRAM = (process.env.TELEGRAM_BOT_TOKEN || '').trim();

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
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-artha-token');
  res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  if (req.method === 'GET') return send(res, 200, { ok: true, service: 'artha-ingest', configured: !!(SB_URL && SB_KEY) });
  if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST' });
  if (!SB_URL || !SB_KEY) return send(res, 500, { ok: false, error: 'Server not configured: set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel' });

  let body;
  try { body = await readBody(req); } catch { return send(res, 400, { ok: false, error: 'Could not read request body' }); }
  const query = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);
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
    const uid = profile.id;
    const settings = profile.settings || {};
    const tz = settings.timezone || 'Asia/Kolkata';
    setCurrency(profile.currency || 'INR', profile.locale || undefined);

    if (String(pick(body, ['kind']) || pick(query, ['kind']) || '').toLowerCase() === 'offer') {
      return await saveOffer(res, { profile, text, sender, receivedAt, timeZone: tz });
    }

    const parsed = parseSms(text, { receivedAt, timeZone: tz, sender: sender ? String(sender) : undefined });
    if (!parsed) return send(res, 200, { ok: true, ignored: true, level: 'ok', message: 'Not a transaction — ignored.' });

    const [categories, rules, accounts] = await Promise.all([
      sb(`categories?user_id=eq.${uid}&select=*`),
      sb(`rules?user_id=eq.${uid}&select=*`),
      sb(`accounts?user_id=eq.${uid}&select=*`),
    ]);
    const draft = buildTransaction(parsed, { rules, categories, accounts, defaultUpiApp: profile.default_upi_app, raw: text, source: 'sms' });
    const account = draft._account;
    const row = { ...stripPrivate(draft), id: uuid(), user_id: uid };
    const inserted = await sb('transactions?on_conflict=user_id,ref', { method: 'POST', body: row, prefer: 'resolution=ignore-duplicates,return=representation' });
    if (!inserted || !inserted.length) return send(res, 200, { ok: true, duplicate: true, level: 'ok', message: 'Already recorded.' });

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
    const message = alert ? `${head}\n${alert}` : head;

    if (TELEGRAM && profile.telegram_chat_id && (level !== 'ok' || settings.telegram_all)) {
      await fetch(`https://api.telegram.org/bot${TELEGRAM}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: profile.telegram_chat_id, text: `Artha · ${message}` }),
      }).catch(() => {});
    }

    return send(res, 200, {
      ok: true, message, level, budget,
      transaction: { id: row.id, date: row.date, time: row.time, amount: row.amount, type: row.type, merchant: row.merchant, category: cat ? cat.name : null, account: account ? account.name : null },
    });
  } catch (e) {
    console.error('[artha-ingest]', e);
    return send(res, 500, { ok: false, error: 'Could not record the transaction', detail: String((e && e.message) || e).slice(0, 200) });
  }
}
