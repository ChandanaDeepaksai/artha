// End-to-end test of the serverless SMS ingest endpoint (api/ingest.js) against an in-memory
// fake of Supabase's REST API. Runs in Node 18+ and in the browser test runner.
import { eq, ok } from './assert.js';
import { seedCategoriesAndRules } from '../public/js/core/defaults.js';
import { applyBalanceEffect } from '../public/js/data/balance.js';

const SB = 'https://unit-test.supabase.co';
const TOKEN = 'a'.repeat(48);
let db;
let calls;

function resetDb() {
  let i = 0;
  const { categories, rules } = seedCategoriesAndRules(() => `c${++i}`);
  const uid = 'user-1';
  db = {
    profiles: [{ id: uid, name: 'Test', currency: 'INR', locale: 'en-IN', month_start_day: 1, default_upi_app: 'Google Pay', ingest_token: TOKEN, telegram_chat_id: null, settings: { timezone: 'Asia/Kolkata' } }],
    categories: categories.map((c) => ({ ...c, user_id: uid })),
    rules: rules.map((r) => ({ ...r, user_id: uid })),
    accounts: [
      { id: 'hdfc', user_id: uid, name: 'HDFC Savings', type: 'bank', institution: 'HDFC Bank', last4: '4521', balance: 50000 },
      { id: 'card', user_id: uid, name: 'HDFC Regalia', type: 'credit_card', institution: 'HDFC Bank', last4: '7788', balance: 1000, credit_limit: 100000 },
    ],
    transactions: [],
  };
  calls = [];
}

function filterRows(rows, params) {
  let out = rows;
  for (const [k, v] of params) {
    if (['select', 'on_conflict', 'order', 'limit'].includes(k)) continue;
    const [op, ...rest] = v.split('.');
    const val = decodeURIComponent(rest.join('.'));
    out = out.filter((r) => {
      const x = r[k] == null ? '' : String(r[k]);
      if (op === 'eq') return x === val;
      if (op === 'gte') return x >= val;
      if (op === 'lte') return x <= val;
      return true;
    });
  }
  return out;
}

async function fakeFetch(url, init = {}) {
  const u = new URL(url);
  ok(u.origin === SB, `unexpected host ${u.origin}`);
  ok(init.headers && init.headers.apikey, 'apikey header sent');
  const table = u.pathname.replace('/rest/v1/', '');
  const params = [];
  u.searchParams.forEach((v, k) => params.push([k, v]));
  const method = init.method || 'GET';
  calls.push(`${method} ${table}`);
  const reply = (status, body) => ({ ok: status < 300, status, text: async () => (body == null ? '' : JSON.stringify(body)) });
  if (method === 'GET') return reply(200, filterRows(db[table], params));
  if (method === 'POST') {
    const row = JSON.parse(init.body);
    if (table === 'transactions' && row.ref && db.transactions.some((t) => t.user_id === row.user_id && t.ref === row.ref)) return reply(201, []);
    db[table].push(row);
    if (table === 'transactions') applyBalanceEffect(db.accounts, row, 1); // emulate the DB trigger
    return reply(201, [row]);
  }
  if (method === 'PATCH') {
    const patch = JSON.parse(init.body);
    filterRows(db[table], params).forEach((r) => Object.assign(r, patch));
    return reply(204, null);
  }
  return reply(405, { error: 'unsupported' });
}

let handler = null;
async function call({ method = 'POST', token = TOKEN, body = {}, headers = {} } = {}) {
  if (!handler) {
    if (typeof globalThis.process === 'undefined') globalThis.process = { env: {} };
    if (typeof globalThis.Buffer === 'undefined') globalThis.Buffer = { isBuffer: () => false };
    process.env.SUPABASE_URL = SB;
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'eyJ.fake.service.key';
    handler = (await import('../api/ingest.js')).default;
  }
  const real = globalThis.fetch;
  globalThis.fetch = fakeFetch;
  const res = {
    statusCode: 200, headers: {}, body: '',
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    end(s) { this.body = s || ''; },
  };
  try {
    await handler({ method, headers, query: token ? { token } : {}, body, url: '/api/ingest' }, res);
  } finally {
    globalThis.fetch = real;
  }
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}

const SWIGGY = 'Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808';

const tests = [
  { name: 'GET is a health check', fn: async () => { resetDb(); const r = await call({ method: 'GET' }); eq(r.status, 200); eq(r.json.service, 'artha-ingest'); eq(r.json.configured, true); } },
  { name: 'Rejects a missing / unknown capture key', fn: async () => {
    resetDb();
    eq((await call({ token: null, body: { text: SWIGGY } })).status, 401);
    eq((await call({ token: 'b'.repeat(48), body: { text: SWIGGY } })).status, 401);
  } },
  { name: 'Rejects an empty body', fn: async () => { resetDb(); eq((await call({ body: {} })).status, 400); } },
  { name: 'Records a UPI SMS with category, account, app and balance effect', fn: async () => {
    resetDb();
    const r = await call({ body: { text: SWIGGY, from: 'VM-HDFCBK-S', receivedStamp: Date.UTC(2026, 10, 26, 9, 0) } });
    eq(r.status, 200); ok(r.json.ok, 'ok');
    eq(db.transactions.length, 1);
    const t = db.transactions[0];
    const cat = db.categories.find((c) => c.id === t.category_id);
    eq([t.type, t.amount, t.merchant, cat && cat.key, t.account_id, t.method, t.app, t.source, t.ref], ['expense', 450, 'Swiggy', 'eating_out', 'hdfc', 'upi', 'Google Pay', 'sms', '633012345678']);
    eq(db.accounts.find((a) => a.id === 'hdfc').balance, 49550);
    ok(/Swiggy → Eating Out/.test(r.json.message), r.json.message);
  } },
  { name: 'De-duplicates the same SMS', fn: async () => {
    resetDb();
    await call({ body: { text: SWIGGY } });
    const r = await call({ body: { text: SWIGGY } });
    eq(r.json.duplicate, true); eq(db.transactions.length, 1);
  } },
  { name: 'Ignores OTPs and payment requests', fn: async () => {
    resetDb();
    const r = await call({ body: { text: '123456 is your OTP for txn of Rs 500.00 at AMAZON. Valid for 10 mins. Do not share. -HDFC Bank' } });
    eq(r.json.ignored, true); eq(db.transactions.length, 0);
  } },
  { name: 'Warns when a budget is exceeded', fn: async () => {
    resetDb();
    const eatOut = db.categories.find((c) => c.key === 'eating_out');
    eatOut.weekly_limit = null;
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
    db.transactions.push({ id: 'old', user_id: 'user-1', date: today, type: 'expense', amount: 3800, category_id: eatOut.id, ref: 'x1' });
    const sms = `Sent Rs.450.00 From HDFC Bank A/C *4521 To ZOMATO On ${today.slice(8, 10)}/${today.slice(5, 7)}/${today.slice(2, 4)} Ref 633012349999`;
    const r = await call({ body: { text: sms } });
    eq(r.json.level, 'over'); ok(/exceeded/.test(r.json.message), r.json.message); eq(r.json.budget.limit, 4000);
  } },
  { name: 'Syncs the exact balance when the SMS has one', fn: async () => {
    resetDb();
    await call({ body: { text: 'Rs.5000.00 withdrawn from A/c XX4521 at ATM on 25-11-26. Avl Bal Rs.12,345.00' } });
    eq(db.accounts.find((a) => a.id === 'hdfc').balance, 12345);
    eq(db.transactions[0].type, 'transfer');
  } },
  { name: 'Card SMS updates the card outstanding', fn: async () => {
    resetDb();
    await call({ body: { text: "ALERT: You've spent Rs.1,299.00 on CREDIT Card xx7788 at BIGTREE ENTERTAINMENT on 2026-11-22:21:05:44. Avl bal - Rs.98,701.00, curr o/s - Rs.12,299.00." } });
    eq(db.accounts.find((a) => a.id === 'card').balance, 12299);
  } },
  { name: 'Accepts raw text bodies and Bearer tokens', fn: async () => {
    resetDb();
    const r = await call({ token: null, headers: { authorization: `Bearer ${TOKEN}` }, body: SWIGGY });
    eq(r.status, 200); eq(db.transactions.length, 1);
  } },
];

export default { name: 'ingest-api', tests };
