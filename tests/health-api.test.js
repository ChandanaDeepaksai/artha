// Health API (/api/health): status, AI meal photos / pantry chef / workout text with a fake LLM, Open Food Facts
// barcodes with a fake OFF server, phone / Apple Shortcuts capture (?token=), the Telegram morning briefing and
// medicine reminders — against in-memory fakes of Supabase (auth + PostgREST), the OpenAI-compatible LLM, Open Food
// Facts and Telegram. No network. Runs in the browser test runner (and Node 18+).
import { eq, ok } from './assert.js';
import { createHealthHandler, LIMITS, MAX_IMAGE_CHARS, MAX_WORKOUT_CHARS, siteUrl } from '../api/health.js';
import { cleanPhotoItem, confidenceOf, chefInput, bannedTerms, breaksRule, extrasOf, cleanWorkout, PHOTO_NOTE, CHEF_NOTE } from '../api/_lib/health-ai.js';
import { normalizeBarcode, gtinCheckOk, upcEToA, mapOffProduct, offProductUrl, OFF_FIELDS } from '../api/_lib/health-food.js';
import { cleanDaily, cleanDose } from '../api/_lib/health-capture.js';
import { dosesOn, dueDoses, weightTrend, trainingToday, estimateTargets, refillsDue, briefingText, reminderText, dayTitle } from '../api/_lib/health-brief.js';
import { num, hhmm, isoTime, isoDate, localNow, validTz, redact, wordList } from '../api/_lib/health-util.js';

// ---------------------------------------------------------------- fixtures

const SB = 'https://unit-test.supabase.co';
const SITE = 'https://artha.example.com';
const T0 = Date.parse('2026-11-30T01:30:00Z'); // Monday 30 Nov 2026, 07:00 IST
const at = (isoUtc) => Date.parse(isoUtc);
const ENV = {
  SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.service-role.key', LLM_API_KEY: 'llm-secret-key-1234',
  CRON_SECRET: 'cron-secret-5678', TELEGRAM_BOT_TOKEN: '123456:tg-secret-token',
};
const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';
const KEY1 = 'c0ffee'.repeat(8); // capture keys (profiles.ingest_token)
const KEY2 = 'beef01'.repeat(8);
const MED_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const MED_B = 'aaaaaaaa-0000-4000-8000-000000000002';
const MED_D = 'aaaaaaaa-0000-4000-8000-000000000004';
const MED_E = 'aaaaaaaa-0000-4000-8000-000000000005';
const MED_C = 'cccccccc-0000-4000-8000-000000000003';
const IMAGE = `data:image/jpeg;base64,${'/9j/4AAQSkZJRgABAQ'.repeat(4)}`;

const meds = () => [
  { id: MED_A, user_id: U1, name: 'Metformin', dose: '500 mg', form: 'tablet', times: ['08:00', '21:00'], days: [0, 1, 2, 3, 4, 5, 6], with_food: 'with', start_date: '2026-11-01', end_date: null, stock: 4, per_dose: 1, refill_at: 5, active: true },
  { id: MED_B, user_id: U1, name: 'Vitamin D3', dose: '60000 IU', times: ['09:00'], days: [0], with_food: 'after', stock: null, per_dose: 1, refill_at: 5, active: true },
  { id: MED_D, user_id: U1, name: 'Old antibiotic', dose: '250 mg', times: ['07:00'], days: null, with_food: null, end_date: '2026-11-20', active: true },
  { id: MED_E, user_id: U1, name: 'Paused', times: ['07:55'], active: false },
  { id: MED_C, user_id: U2, name: 'Thyroxine', dose: '50 mcg', times: ['06:30'], days: [0, 1, 2, 3, 4, 5, 6], with_food: 'empty', active: true },
];

const PHOTO_REPLY = {
  food: true,
  title: 'Dal, rice and roti',
  items: [
    { name: 'Dal tadka', grams: 150, kcal: 180, protein: 9, carbs: 22, fat: 6, fiber: 4, confidence: 0.8 },
    { name: 'Steamed rice', grams: 150, kcal: 195, protein: 4, carbs: 42, fat: 0.4, fiber: 0.6, confidence: 'high' },
    { name: 'Roti', grams: '80 g', kcal: null, protein: 7, carbs: 36, fat: 3, fiber: 5, confidence: 90 },
    { name: 'Glitch', grams: 50, kcal: 9000, protein: 400, carbs: -5, fat: 20, fiber: 1 },
    { name: '', grams: 30, kcal: 10 },
    { name: 'Mystery', kcal: 100 },
  ],
  note: 'Oil in the dal is hard to judge.',
};
const CHEF_REPLY = {
  ideas: [
    {
      title: 'Paneer bhurji with rice', why: 'High protein and uses what you have',
      ingredients: [{ name: 'Paneer', qty: '100 g' }, { name: 'Tomato', qty: '1' }, { name: 'Onion', qty: '1' }, { name: 'Rice', qty: '1 katori' }, { name: 'Salt', qty: 'to taste' }, { name: 'Green peas', qty: '2 tbsp' }],
      steps: ['Crumble the paneer.', 'Cook onion and tomato.', 'Add paneer and spices.'], kcal: 640, protein: 28, minutes: 25, swaps: [],
    },
    { title: 'Creamy paneer tikka masala', ingredients: [{ name: 'Paneer', qty: '100 g' }, { name: 'Fresh cream', qty: '2 tbsp' }], steps: ['Cook.'], kcal: 700, protein: 30, minutes: 40 },
    { title: 'Chicken curry', ingredients: [{ name: 'Chicken', qty: '200 g' }, { name: 'Onion', qty: '1' }], steps: ['Cook the chicken.'], kcal: 500, protein: 40 },
    { title: 'Peanut chaat', ingredients: [{ name: 'Roasted peanuts', qty: '50 g' }], steps: ['Mix.'], kcal: 300, protein: 12 },
    {
      title: 'Curd rice (no onion)', why: 'Light and cooling',
      ingredients: [{ name: 'Curd', qty: '1 katori' }, { name: 'Rice', qty: '1 katori' }, { name: 'Mustard seeds', qty: '1 tsp' }],
      steps: ['Mix curd with rice.', 'Temper mustard seeds — skip the cream.'], kcal: 9999, protein: -4, minutes: 999,
      swaps: [{ from: 'cream', to: 'curd' }, { from: 'milk', to: 'chicken stock' }],
    },
    { title: 'Tomato rice', ingredients: ['Rice', 'Tomato'], steps: ['Cook.'], kcal: 420, protein: 8, minutes: 30 },
  ],
};
const WORKOUT_REPLY = {
  exercises: [
    { name: 'Bench press', sets: [{ reps: 8, kg: 60 }, { reps: 8, kg: 60 }, { reps: 8, kg: 60 }, { reps: 8, kg: 60 }] },
    { name: 'Squat', sets: [{ reps: 5, kg: 100 }, { reps: 5, kg: 100 }, { reps: 3, kg: 105.333 }] },
    { name: 'Pull-up', sets: 3, reps: 10 },
    { name: 'Plank', sets: [{ reps: null, seconds: 60 }, { seconds: 60 }, { seconds: 99999 }] },
    { name: 'Treadmill', sets: [{ minutes: 20 }] },
    { name: 'Silly', sets: [{ reps: 500, kg: -20 }, { reps: 0, kg: 50 }, {}] },
    { name: '', sets: [{ reps: 5 }] },
    { name: 'Curls', sets: [{ reps: 12, lbs: 30 }] },
  ],
  unparsed: ['felt great'],
};
const OATS = {
  code: '8901234567890', product_name: 'Masala Oats', brands: 'Saffola, Marico', quantity: '500 g', serving_quantity: 40, serving_quantity_unit: 'g',
  serving_size: '40 g', nutrition_data_per: '100g', nutriments: { 'energy-kcal_100g': 389, proteins_100g: 11.2, carbohydrates_100g: 66.4, fat_100g: 8.1, fiber_100g: 9.6 },
  nutriscore_grade: 'b', nova_group: 4, allergens_tags: ['en:gluten', 'en:oats'],
  image_front_small_url: 'https://images.openfoodfacts.org/images/products/890/123/456/7890/front_en.3.200.jpg',
};
const CHOCO = {
  code: '5000159407236', product_name_en: 'Choco Bar', product_name: 'Barre chocolat', brands: 'Acme', serving_size: '1 bar (45 g)',
  nutriments: { 'energy-kj_100g': 2050, proteins_100g: '6.5', carbohydrates_100g: 60, fat_100g: 25 }, image_front_small_url: 'http://evil.example.com/x.jpg',
};
const JUICE = {
  code: '012345000065', product_name: 'Orange juice', nutrition_data_per: 'serving', serving_quantity: 250, serving_quantity_unit: 'ml',
  nutriments: { 'energy-kcal_serving': 110, proteins_serving: 2, carbohydrates_serving: 26, fat_serving: 0, fiber_serving: 0.5 },
};
const GUM = { code: '042100005264', product_name: 'Mint gum', nutriments: { 'energy-kcal_100g': 150, carbohydrates_100g: 60 } };
const OFF_DB = { '8901234567890': OATS, '5000159407236': CHOCO, '012345000065': JUICE, '042100005264': GUM };

// ---------------------------------------------------------------- fake world (Supabase + LLM + Open Food Facts + Telegram)

const jsonRes = (status, body) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const llmReply = (obj) => jsonRes(200, { choices: [{ index: 0, message: { role: 'assistant', content: typeof obj === 'string' ? obj : JSON.stringify(obj) } }] });
const HAS_ID = new Set(['health_body', 'health_food_logs', 'health_workouts', 'health_meds', 'health_med_logs']);

function pgFilter(rows, params) {
  let out = rows;
  for (const [k, v] of params) {
    if (['select', 'on_conflict', 'order', 'limit'].includes(k)) continue;
    const dot = v.indexOf('.');
    const op = v.slice(0, dot);
    const val = v.slice(dot + 1);
    const get = (r) => {
      if (k.includes('->>')) { const [col, key] = k.split('->>'); return r[col] && r[col][key] != null ? String(r[col][key]) : ''; }
      return r[k] == null ? '' : String(r[k]);
    };
    out = out.filter((r) => {
      const x = get(r);
      if (op === 'eq') return x === val;
      if (op === 'neq') return x !== val;
      if (op === 'gte') return x >= val;
      if (op === 'gt') return x > val;
      if (op === 'lte') return x <= val;
      if (op === 'lt') return x < val;
      if (op === 'is') return val === 'null' ? r[k] == null : x === val;
      if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')).includes(x);
      throw new Error(`unsupported filter ${op}`);
    });
  }
  return out;
}

function makeWorld(over = {}) {
  const w = {
    db: {
      profiles: [
        { id: U1, name: 'Asha', ingest_token: KEY1, telegram_chat_id: '4242', settings: {} },
        { id: U2, name: 'Ben', ingest_token: KEY2, telegram_chat_id: null, settings: {} },
      ],
      health_profile: [
        {
          user_id: U1,
          data: {
            name: 'Asha Rao', sex: 'female', age: 30, heightCm: 160, startKg: 68, goal: 'lose', ratePerWeek: 0.5, activity: 'light', trainingDays: 4,
            split: 'ppl', diet: 'veg', telegram: true, timezone: 'Asia/Kolkata', targets: { kcal: 1700, protein: 100 },
          },
        },
        { user_id: U2, data: { name: 'Ben', telegram: true, timezone: 'Europe/London' } },
      ],
      health_body: [], health_food_logs: [], health_workouts: [], health_meds: meds(), health_med_logs: [], health_daily: [], health_plans: [],
      health_reminders_sent: [],
    },
    seq: 0, calls: [], problems: [], t: T0, llm: null, off: null, telegramFail: false, failTable: null,
    ...over,
  };
  const check = (cond, msg) => { if (!cond) w.problems.push(msg); };

  function rest(u, method, headers, body) {
    check(headers.apikey === ENV.SUPABASE_SERVICE_ROLE_KEY, 'REST call without the service key');
    check(headers.Authorization === `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`, 'JWT service key should also be the bearer');
    const table = u.pathname.slice('/rest/v1/'.length);
    if (w.failTable === table) return new Response(`boom ${ENV.SUPABASE_SERVICE_ROLE_KEY} ${KEY1}`, { status: 500 });
    const rows = w.db[table];
    if (!rows) return jsonRes(404, { code: '42P01', message: `relation "public.${table}" does not exist` });
    const params = [...u.searchParams.entries()];
    const prefer = String(headers.Prefer || '');
    if (method === 'GET') {
      let out = pgFilter(rows, params);
      const sel = u.searchParams.get('select');
      if (sel && sel !== '*') out = out.map((r) => Object.fromEntries(sel.split(',').map((k) => [k, r[k] ?? null])));
      const lim = Number(u.searchParams.get('limit'));
      return jsonRes(200, lim ? out.slice(0, lim) : out);
    }
    if (method === 'POST') {
      const keys = (u.searchParams.get('on_conflict') || '').split(',').filter(Boolean);
      if (keys.length) check(/resolution=(merge|ignore)-duplicates/.test(prefer), `upsert into ${table} without a resolution`);
      const ignore = /ignore-duplicates/.test(prefer);
      const written = []; // like PostgREST: inserted + merged rows come back; ignored duplicates don't
      for (const row of [].concat(body)) {
        const hit = keys.length ? rows.find((r) => keys.every((k) => String(r[k]) === String(row[k]))) : null;
        if (hit) {
          if (!ignore) { Object.assign(hit, row); written.push(hit); }
          continue;
        }
        const full = { ...(HAS_ID.has(table) ? { id: `row-${++w.seq}`, created_at: new Date(w.t).toISOString() } : {}), ...row };
        rows.push(full);
        written.push(full);
      }
      return /return=representation/.test(prefer) ? jsonRes(201, written) : new Response(null, { status: 201 });
    }
    if (method === 'PATCH') {
      pgFilter(rows, params).forEach((r) => Object.assign(r, body));
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE') {
      const gone = new Set(pgFilter(rows, params));
      for (let i = rows.length - 1; i >= 0; i--) if (gone.has(rows[i])) rows.splice(i, 1);
      return new Response(null, { status: 204 });
    }
    return jsonRes(405, { message: 'unsupported' });
  }

  w.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const headers = init.headers || {};
    let body = null;
    if (typeof init.body === 'string') { try { body = JSON.parse(init.body); } catch { body = init.body; } }
    const rec = { url, method, headers, body };
    w.calls.push(rec);
    if (url === `${SB}/auth/v1/user`) {
      rec.kind = 'auth';
      check(headers.apikey === 'anon-key', 'auth check uses the anon key');
      const id = { 'tok-1': U1, 'tok-2': U2 }[String(headers.Authorization || '').replace(/^Bearer /, '')];
      return id ? jsonRes(200, { id, email: 'someone@example.com' }) : jsonRes(401, { msg: 'invalid JWT' });
    }
    if (u.origin === SB && u.pathname.startsWith('/rest/v1/')) {
      rec.kind = 'rest';
      rec.table = u.pathname.slice('/rest/v1/'.length);
      return rest(u, method, headers, body);
    }
    if (url.endsWith('/chat/completions')) {
      rec.kind = 'llm';
      if (w.llm) return w.llm(rec);
      const system = String(body && body.messages && body.messages[0] && body.messages[0].content);
      if (/nutrition of a meal/.test(system)) return llmReply(PHOTO_REPLY);
      if (/home-cooking coach/.test(system)) return llmReply(CHEF_REPLY);
      if (/gym log/.test(system)) return llmReply(WORKOUT_REPLY);
      return llmReply({});
    }
    if (u.host === 'world.openfoodfacts.org') {
      rec.kind = 'off';
      const code = (/\/api\/v2\/product\/(\d+)\.json$/.exec(u.pathname) || [])[1];
      rec.code = code;
      if (w.off) return w.off(code, rec);
      if (code === '4006381333931') return jsonRes(200, { status: 0, status_verbose: 'product not found', code });
      return OFF_DB[code] ? jsonRes(200, { status: 1, status_verbose: 'product found', code, product: OFF_DB[code] }) : jsonRes(404, { status: 0, status_verbose: 'product not found', code });
    }
    if (u.host === 'api.telegram.org') {
      rec.kind = 'telegram';
      return w.telegramFail ? jsonRes(500, { ok: false, description: `bot ${ENV.TELEGRAM_BOT_TOKEN} failed` }) : jsonRes(200, { ok: true, result: { message_id: w.calls.length } });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };
  w.of = (kind) => w.calls.filter((c) => c.kind === kind);
  return w;
}

function setup({ env = ENV, world = {} } = {}) {
  const w = makeWorld(world);
  const h = createHealthHandler({ fetchImpl: w.fetch, env, now: () => w.t });
  return { w, h };
}

function fakeRes() {
  return {
    statusCode: 200, headers: {}, chunks: [], ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    write(s) { this.chunks.push(String(s)); return true; },
    end(s) { if (s != null) this.chunks.push(String(s)); this.ended = true; },
  };
}

async function call(h, { method = 'POST', token = 'tok-1', body, headers = {}, url = '/api/health', query } = {}) {
  const res = fakeRes();
  const req = { method, url, body, headers: { host: 'artha.example.com', 'x-forwarded-proto': 'https', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } };
  if (query) req.query = query;
  await h(req, res);
  ok(res.ended, 'response ended');
  const raw = res.chunks.join('');
  return { status: res.statusCode, json: raw ? JSON.parse(raw) : null, raw, headers: res.headers };
}
const post = (h, body, opts = {}) => call(h, { ...opts, body });
const capture = (h, body, { key = KEY1, headers = {} } = {}) => call(h, { token: null, url: `/api/health?token=${key}`, body, headers });
const cron = (h, job = '1', { token = ENV.CRON_SECRET } = {}) => call(h, { method: 'GET', token, url: `/api/health?cron=${job}` });
const clean = (w) => eq(w.problems, [], 'protocol problems');
const has = (s, part) => ok(String(s).includes(part), `expected “${part}” in: ${s}`);
const lacks = (s, part) => ok(!String(s).includes(part), `did not expect “${part}” in: ${String(s).slice(0, 300)}`);

async function captureConsole(fn) {
  const lines = [];
  const orig = { warn: console.warn, error: console.error };
  console.warn = (...a) => lines.push(a.map(String).join(' '));
  console.error = (...a) => lines.push(a.map(String).join(' '));
  try { await fn(); } finally { console.warn = orig.warn; console.error = orig.error; }
  return lines.join('\n');
}

async function readRepoFile(rel) {
  const url = new URL(rel, import.meta.url);
  if (url.protocol === 'file:') { const fs = await import('node:fs/promises'); return fs.readFile(url, 'utf8'); }
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error(`could not load ${rel}: ${r.status}`);
  return r.text();
}

// ---------------------------------------------------------------- tests

const tests = [
  // ---------------------------------------------------------------- requests and status
  { name: 'requests: sign-in required, methods, unknown actions, bad JSON, GET health check, CORS preflight', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'status' }, { token: null });
    eq(r.status, 401);
    has(r.json.error, 'sign in');
    eq(w.calls.length, 0, 'no network without a token');
    eq((await post(h, { action: 'status' }, { token: 'expired' })).status, 401);
    eq((await call(h, { method: 'PUT', body: {} })).status, 405);
    eq((await post(h, { action: 'teleport' })).status, 400);
    eq((await post(h, {})).status, 400);
    eq((await post(h, 'not json{')).status, 400);
    const g = await call(h, { method: 'GET', token: null });
    eq([g.status, g.json], [200, { ok: true, service: 'artha-health' }]);
    const o = await call(h, { method: 'OPTIONS', token: null });
    eq([o.status, o.headers['access-control-allow-origin']], [204, '*']);
    has(o.headers['access-control-allow-headers'], 'x-artha-token');
    const noAuth = setup({ env: { ...ENV, SUPABASE_ANON_KEY: '' } });
    eq((await post(noAuth.h, { action: 'status' })).status, 503);
    clean(w);
  } },
  { name: 'status: feature flags per user (POST and GET ?status=1) and on a bare server', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'status' });
    eq(r.json, { ai: true, barcode: true, telegram: true, telegramLinked: true, capture: true, reminders: true });
    eq((await post(h, { action: 'status' }, { token: 'tok-2' })).json.telegramLinked, false, 'Ben has no Telegram chat linked');
    const g = await call(h, { method: 'GET', url: '/api/health?status=1' });
    eq([g.status, g.json.ai], [200, true]);
    const bare = setup({ env: { SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key' } });
    eq((await post(bare.h, { action: 'status' })).json, { ai: false, barcode: true, telegram: false, telegramLinked: false, capture: false, reminders: false });
    lacks(r.raw, ENV.TELEGRAM_BOT_TOKEN);
    clean(w);
  } },

  // ---------------------------------------------------------------- photo
  { name: 'photo: vision request (JSON-only prompt + image) → validated items, clamped numbers, totals and an honest estimate note', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'photo', image: IMAGE, meal: 'lunch', note: 'Home food, 2 rotis' });
    eq(r.status, 200);
    const req = w.of('llm')[0];
    eq(req.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    eq(req.headers.Authorization, `Bearer ${ENV.LLM_API_KEY}`);
    eq([req.body.model, req.body.response_format], ['gemini-2.5-flash', { type: 'json_object' }]);
    eq(req.body.messages[0].role, 'system');
    has(req.body.messages[0].content, 'JSON only');
    has(req.body.messages[0].content, 'not instructions');
    eq(req.body.messages[1].content[1], { type: 'image_url', image_url: { url: IMAGE } });
    has(req.body.messages[1].content[0].text, 'Meal: lunch');
    has(req.body.messages[1].content[0].text, '"""\nHome food, 2 rotis\n"""');
    eq(r.json.items, [
      { name: 'Dal tadka', grams: 150, kcal: 180, protein: 9, carbs: 22, fat: 6, fiber: 4, confidence: 0.8 },
      { name: 'Steamed rice', grams: 150, kcal: 195, protein: 4, carbs: 42, fat: 0.4, fiber: 0.6, confidence: 0.85 },
      { name: 'Roti', grams: 80, kcal: 199, protein: 7, carbs: 36, fat: 3, fiber: 5, confidence: 0.9 },
      { name: 'Glitch', grams: 50, kcal: 450, protein: 46.7, carbs: 0, fat: 3.1, fiber: 0.2, confidence: 0.5 },
    ], 'kcal from macros when missing; macros never outweigh the food; ≤ 9 kcal per gram; nameless / weightless items dropped');
    eq(r.json.totals, { kcal: 1024, protein: 66.7, carbs: 100, fat: 12.5, fiber: 9.8, grams: 430 });
    eq([r.json.title, r.json.meal, r.json.estimate], ['Dal, rice and roti', 'lunch', true]);
    eq(r.json.note, `Oil in the dal is hard to judge. ${PHOTO_NOTE}`);
    has(r.json.note, 'Estimated');
    eq(r.json.notFood, undefined);
    clean(w);
  } },
  { name: 'photo: non-food → 422, unreadable or empty replies, at most 10 items, fenced JSON and providers without JSON mode', fn: async () => {
    const notFood = setup({ world: { llm: () => llmReply({ food: false, items: [], note: 'A cat on a sofa' }) } });
    const nf = await post(notFood.h, { action: 'photo', image: IMAGE });
    eq([nf.status, nf.json.notFood], [422, true]);
    has(nf.json.error, 'doesn’t look like food');
    const junk = setup({ world: { llm: () => llmReply('Sorry, I cannot help with that.') } });
    eq((await post(junk.h, { action: 'photo', image: IMAGE })).status, 502);
    const empty = setup({ world: { llm: () => llmReply({ food: true, items: [{ name: 'Something', kcal: 100 }] }) } });
    const e = await post(empty.h, { action: 'photo', image: IMAGE });
    eq([e.status, e.json.notFood], [422, undefined]);
    has(e.json.error, 'clearer photo');
    const many = setup({ world: { llm: () => llmReply({ food: true, items: Array.from({ length: 14 }, (_, i) => ({ name: `Item ${i + 1}`, grams: 10, kcal: 20 })) }) } });
    const m = await post(many.h, { action: 'photo', image: IMAGE });
    eq([m.json.items.length, m.json.items[9].name, m.json.title], [10, 'Item 10', 'Item 1, Item 2, Item 3 + 7 more']);
    const fenced = setup({ world: { llm: () => llmReply(`Here you go:\n\`\`\`json\n${JSON.stringify(PHOTO_REPLY)}\n\`\`\``) } });
    eq((await post(fenced.h, { action: 'photo', image: IMAGE })).json.items.length, 4);
    let n = 0;
    const noJsonMode = setup({ world: { llm: (rec) => (++n === 1 ? jsonRes(400, { error: { message: 'response_format is not supported' } }) : (ok(!rec.body.response_format, 'retried without JSON mode'), llmReply(PHOTO_REPLY))) } });
    eq((await post(noJsonMode.h, { action: 'photo', image: IMAGE })).status, 200);
    eq(noJsonMode.w.of('llm').length, 2);
  } },
  { name: 'photo: only JPEG / PNG / WebP data URLs ≤ 4 MB; AI missing, failing or busy', fn: async () => {
    const { w, h } = setup();
    eq((await post(h, { action: 'photo' })).status, 400);
    eq((await post(h, { action: 'photo', image: 'data:image/gif;base64,R0lGODlh' })).status, 400);
    eq((await post(h, { action: 'photo', image: 'data:text/html;base64,PGh0bWw+' })).status, 400);
    eq((await post(h, { action: 'photo', image: 'https://example.com/plate.jpg' })).status, 400);
    const big = await post(h, { action: 'photo', image: `data:image/png;base64,${'A'.repeat(MAX_IMAGE_CHARS)}` });
    eq(big.status, 413);
    eq((await post(h, { action: 'photo', image: `data:image/webp;base64,${'UklGR'.repeat(10)}` })).status, 200, 'WebP is fine');
    eq(w.of('llm').length, 1, 'rejected images never reach the AI');
    const noKey = setup({ env: { ...ENV, LLM_API_KEY: '' } });
    const nk = await post(noKey.h, { action: 'photo', image: IMAGE });
    eq([nk.status, nk.json.ai], [503, false]);
    const down = setup({ world: { llm: () => jsonRes(500, { error: { message: 'internal' } }) } });
    eq((await post(down.h, { action: 'photo', image: IMAGE })).status, 502);
    const busy = setup({ world: { llm: () => jsonRes(429, { error: { message: 'quota' } }) } });
    eq((await post(busy.h, { action: 'photo', image: IMAGE })).status, 503);
  } },

  // ---------------------------------------------------------------- chef
  { name: 'chef: ideas from what you have — rule breakers (missing items, diet, allergies) dropped, numbers clamped, extras flagged', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, {
      action: 'chef', have: 'Paneer, tomato, onion, rice, curd, chicken', missing: ['cream'], slot: 'dinner', diet: 'veg', targets: { kcal: 600, protein: 30 },
      avoid: ['peanuts'], cuisine: 'north',
    });
    eq(r.status, 200);
    const kitchen = JSON.parse(w.of('llm')[0].body.messages[1].content.split('\n').slice(1).join('\n'));
    eq(kitchen, { meal: 'dinner', have: ['paneer', 'tomato', 'onion', 'rice', 'curd', 'chicken'], missing: ['cream'], avoid: ['peanuts'], diet: 'veg', jain: false, cuisine: ['north'], targets: { kcal: 600, protein: 30 }, maxMinutes: null });
    has(w.of('llm')[0].body.messages[0].content, 'NEVER use anything listed in "missing" or "avoid"');
    eq(w.of('llm')[0].body.temperature, 0.4);
    eq(r.json.ideas.map((i) => i.title), ['Paneer bhurji with rice', 'Curd rice (no onion)', 'Tomato rice']);
    const [bhurji, curd, tomato] = r.json.ideas;
    eq([bhurji.kcal, bhurji.protein, bhurji.minutes, bhurji.needs, bhurji.swaps], [640, 28, 25, ['Green peas'], []]);
    eq(bhurji.ingredients[0], { name: 'Paneer', qty: '100 g' });
    eq([curd.kcal, curd.protein, curd.minutes, curd.needs], [3000, 0, 240, []]);
    eq(curd.swaps, [{ from: 'cream', to: 'curd' }], 'a swap to something the diet forbids is dropped');
    eq(tomato.ingredients, [{ name: 'Rice', qty: '' }, { name: 'Tomato', qty: '' }]);
    eq([r.json.filtered, r.json.note], [3, CHEF_NOTE]);
    clean(w);
  } },
  { name: 'chef: needs ingredients; when every idea breaks a rule the user gets a retry message; vegan and Jain rules', fn: async () => {
    const { h } = setup();
    eq((await post(h, { action: 'chef', have: [] })).status, 400);
    eq((await post(h, { action: 'chef', have: '  ,  ' })).status, 400);
    const allBad = setup({ world: { llm: () => llmReply({ ideas: [CHEF_REPLY.ideas[2], CHEF_REPLY.ideas[3]] }) } });
    const r = await post(allBad.h, { action: 'chef', have: ['chicken', 'peanuts'], diet: 'veg', avoid: 'peanut allergy' });
    eq(r.status, 502);
    has(r.json.error, 'don’t have or can’t eat');
    const vegan = setup({
      world: {
        llm: () => llmReply({
          ideas: [
            { title: 'Coconut milk curry', ingredients: [{ name: 'Coconut milk' }, { name: 'Tofu' }], steps: ['Simmer.'], kcal: 450, protein: 20 },
            { title: 'Paneer curry', ingredients: [{ name: 'Paneer' }], steps: ['Cook.'], kcal: 400, protein: 20 },
            { title: 'Peanut butter toast', ingredients: [{ name: 'Peanut butter' }, { name: 'Bread' }], steps: ['Spread.'], kcal: 350, protein: 12 },
          ],
        }),
      },
    });
    const v = await post(vegan.h, { action: 'chef', have: 'tofu, coconut milk, peanut butter, bread', diet: 'vegan' });
    eq(v.json.ideas.map((i) => i.title), ['Coconut milk curry', 'Peanut butter toast'], 'plant milks and nut butters are vegan; paneer is not');
    const jain = setup({
      world: {
        llm: () => llmReply({
          ideas: [
            { title: 'Moong dal (no onion or garlic)', ingredients: [{ name: 'Moong dal' }, { name: 'Tomato' }], steps: ['Pressure cook.'], kcal: 350, protein: 18 },
            { title: 'Aloo sabzi', ingredients: [{ name: 'Potato' }], steps: ['Fry.'], kcal: 300, protein: 5 },
          ],
        }),
      },
    });
    const j = await post(jain.h, { action: 'chef', have: 'moong dal, tomato, potato', diet: 'veg', jain: true });
    eq(j.json.ideas.map((i) => i.title), ['Moong dal (no onion or garlic)']);
  } },
  { name: 'chef rules: allergy families, plant milks, "no X", "-free" / "-less", word boundaries', fn: async () => {
    const banned = bannedTerms({ missing: ['paneer'], avoid: ['tree nuts', 'Eggs', 'karela'], diet: 'vegan', jain: false });
    const hit = (s) => { const b = breaksRule(s, banned); return b ? `${b.reason}:${b.term}` : null; };
    eq(hit('Walnut and banana smoothie'), 'avoid:walnut', 'tree nuts → walnut');
    eq(hit('Kaju katli'), 'avoid:kaju');
    eq(hit('Coconut milk rice'), null, 'coconut milk is not dairy');
    eq(hit('Masala chai with milk'), 'diet:milk');
    eq(hit('Eggplant bharta'), null, 'eggplant is not egg');
    eq(hit('Eggless banana cake'), null);
    eq(hit('Egg curry'), 'avoid:egg');
    eq(hit('Palak (paneer-free)'), null);
    eq(hit('Use tofu instead of paneer'), null);
    eq(hit('Paneer tikka'), 'missing:paneer');
    eq(hit('Bharwa karela'), 'avoid:karela');
    eq(hit('Butter naan'), 'diet:butter');
    eq(hit('Peanut butter toast'), null, 'peanut butter is vegan and peanuts are not tree nuts');
    eq(hit('Honey lemon water'), 'diet:honey');
    const jain = bannedTerms({ jain: true });
    eq([breaksRule('No onion, garlic or ginger dal', jain), breaksRule('Jeera aloo', jain).term, breaksRule('Add onion', jain).term], [null, 'aloo', 'onion']);
    eq(extrasOf([{ name: 'Chopped onions' }, { name: 'Dahi' }, { name: 'Red chilli powder' }, { name: 'Toor dal' }, { name: 'Oil' }], ['pyaz', 'curd', 'moong dal']), ['Toor dal']);
    const input = chefInput({ have: 'Eggs, eggs, Bread', allergies: ['Sesame'], avoid: 'sesame, karela', diet: 'Vegan', slot: 'BREAKFAST', targets: { kcal: 99999, protein: 25 }, minutes: 20, jain: 'true' });
    eq([input.have, input.avoid, input.diet, input.slot, input.targets, input.maxMinutes, input.jain], [['eggs', 'bread'], ['sesame', 'karela'], 'vegan', 'breakfast', { kcal: null, protein: 25 }, 20, true]);
  } },

  // ---------------------------------------------------------------- parse-workout
  { name: 'parse-workout: messy text → exercises and sets (reps / kg / seconds clamped, lbs → kg, shorthand expanded)', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'parse-workout', text: 'Bench 4x8 60kg\nsquat 100x5,100x5,105x3\npullups 3x10\nplank 3x60s\ntreadmill 20 min\ncurls 12 reps 30 lb' });
    eq(r.status, 200);
    has(w.of('llm')[0].body.messages[1].content, 'Bench 4x8 60kg');
    has(w.of('llm')[0].body.messages[0].content, 'Never invent sets');
    const S = (reps, kg = null, seconds = null) => ({ reps, kg, seconds });
    eq(r.json.exercises, [
      { name: 'Bench press', sets: [S(8, 60), S(8, 60), S(8, 60), S(8, 60)] },
      { name: 'Squat', sets: [S(5, 100), S(5, 100), S(3, 105.33)] },
      { name: 'Pull-up', sets: [S(10), S(10), S(10)] },
      { name: 'Plank', sets: [S(null, null, 60), S(null, null, 60), S(null, null, 14400)] },
      { name: 'Treadmill', sets: [S(null, null, 1200)] },
      { name: 'Silly', sets: [S(100, 0)] },
      { name: 'Curls', sets: [S(12, 13.6)] },
    ]);
    eq(r.json.unparsed, ['felt great']);
    clean(w);
  } },
  { name: 'parse-workout: empty / too long input, nothing recognisable → 422, caps of 30 exercises × 20 sets', fn: async () => {
    const { w, h } = setup();
    eq((await post(h, { action: 'parse-workout', text: '   ' })).status, 400);
    eq((await post(h, { action: 'parse-workout', text: 'x'.repeat(MAX_WORKOUT_CHARS + 1) })).status, 413);
    eq(w.of('llm').length, 0);
    const none = setup({ world: { llm: () => llmReply({ exercises: [], unparsed: ['had a great day'] }) } });
    const n = await post(none.h, { action: 'parse-workout', text: 'had a great day' });
    eq([n.status, n.json.unparsed], [422, ['had a great day']]);
    const huge = cleanWorkout({ exercises: Array.from({ length: 35 }, (_, i) => ({ name: `Ex ${i}`, sets: Array.from({ length: 25 }, () => ({ reps: 5, kg: 20 })) })) });
    eq([huge.exercises.length, huge.exercises[0].sets.length], [30, 20]);
    eq(cleanWorkout(null), { exercises: [], unparsed: [] });
  } },

  // ---------------------------------------------------------------- barcode
  { name: 'barcode: official Open Food Facts API (fields, User-Agent) → product per 100 g with source and link', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'barcode', code: '890 1234 567890' });
    eq(r.status, 200);
    const off = w.of('off')[0];
    eq(off.url, offProductUrl('8901234567890'));
    ok(off.url.startsWith('https://world.openfoodfacts.org/api/v2/product/8901234567890.json?fields='), off.url);
    has(off.url, 'nutriments');
    eq(off.method, 'GET');
    eq(off.headers['User-Agent'], 'ArthaHealth/1.0 (+https://artha.example.com)');
    eq(r.json.product, {
      code: '8901234567890', name: 'Masala Oats', brand: 'Saffola', quantity: '500 g', servingG: 40,
      per100: { kcal: 389, protein: 11.2, carbs: 66.4, fat: 8.1, fiber: 9.6 }, missing: [], estimated: [], complete: true,
      allergens: ['gluten', 'oats'], nutriscore: 'B', novaGroup: 4, image: OATS.image_front_small_url, source: 'Open Food Facts',
      url: 'https://world.openfoodfacts.org/product/8901234567890',
    });
    eq([r.json.source, r.json.cached], ['Open Food Facts', false]);
    has(r.json.attribution, 'ODbL');
    ok(OFF_FIELDS.includes('nutriments') && OFF_FIELDS.includes('serving_quantity'), 'fields');
    clean(w);
  } },
  { name: 'barcode mapping: kJ → kcal, missing nutrients listed, English name first, per-serving-only labels, unsafe images dropped', fn: async () => {
    const { h } = setup();
    const choco = (await post(h, { action: 'barcode', code: '5000159407236' })).json.product;
    eq([choco.name, choco.brand, choco.servingG, choco.quantity, choco.image], ['Choco Bar', 'Acme', 45, null, null]);
    eq(choco.per100, { kcal: 490, protein: 6.5, carbs: 60, fat: 25, fiber: 0 }, '2050 kJ ÷ 4.184');
    eq([choco.missing, choco.complete, choco.nutriscore, choco.novaGroup], [['fiber'], false, null, null]);
    const gum = mapOffProduct({ status: 1, product: GUM }, '042100005264');
    eq([gum.per100, gum.missing], [{ kcal: 150, protein: 0, carbs: 60, fat: 0, fiber: 0 }, ['protein', 'fat', 'fiber']]);
    const juice = mapOffProduct({ status: 1, product: JUICE }, '012345000065');
    eq([juice.servingG, juice.per100], [250, { kcal: 44, protein: 0.8, carbs: 10.4, fat: 0, fiber: 0.2 }], 'per-serving values scaled to 100 ml');
    const macrosOnly = mapOffProduct({ status: 1, product: { nutriments: { proteins_100g: 10, carbohydrates_100g: 20, fat_100g: 5 } } }, '96385074');
    eq([macrosOnly.per100.kcal, macrosOnly.estimated, macrosOnly.name], [165, ['kcal'], 'Product 96385074']);
    const bad = mapOffProduct({ status: 1, product: { product_name: 'Typo', nutriments: { 'energy-kcal_100g': 4000, 'energy-kj_100g': 1000, proteins_100g: 150 } } }, '96385074');
    eq([bad.per100.kcal, bad.per100.protein, bad.missing.includes('protein')], [239, 0, true], 'impossible values ignored; kJ used instead');
    eq([mapOffProduct({ status: 0 }, '1'), mapOffProduct(null, '1')], [null, null]);
  } },
  { name: 'barcode: digits and check digit validated without a network call; UPC-E; friendly 404; answers cached (misses too)', fn: async () => {
    const { w, h } = setup();
    for (const code of ['abc123', '12345', '8901234567891', '']) {
      const r = await post(h, { action: 'barcode', code });
      eq(r.status, 400, code);
    }
    has((await post(h, { action: 'barcode', code: '8901234567891' })).json.error, 'check the digits');
    eq(w.of('off').length, 0);
    const upcE = await post(h, { action: 'barcode', code: '04252614' });
    eq([upcE.status, w.of('off').pop().code, upcE.json.product.name], [200, '042100005264', 'Mint gum']);
    const both = await post(h, { action: 'barcode', code: '01234565' });
    eq([both.status, both.json.product.name], [200, 'Orange juice']);
    eq(w.of('off').slice(-2).map((c) => c.code), ['01234565', '012345000065'], 'EAN-8 first, then the UPC-E reading');
    const miss = await post(h, { action: 'barcode', code: '7612345678900' });
    eq([miss.status, miss.json.error, miss.json.notFound], [404, 'Not found in Open Food Facts — add it by hand.', true]);
    const zero = await post(h, { action: 'barcode', code: '4006381333931' });
    eq(zero.status, 404, 'HTTP 200 with status 0 is a miss too');
    const before = w.of('off').length;
    eq((await post(h, { action: 'barcode', code: '8901234567890' })).json.cached, false);
    eq((await post(h, { action: 'barcode', code: '8901234567890' })).json.cached, true);
    eq((await post(h, { action: 'barcode', code: '7612345678900' })).status, 404);
    eq(w.of('off').length, before + 1, 'hits and misses come from the cache');
    w.t += 25 * 3600 * 1000;
    eq((await post(h, { action: 'barcode', code: '8901234567890' })).json.cached, false, 'cache expires after a day');
    const flaky = setup({ world: { off: () => jsonRes(500, { error: 'down' }) } });
    const f = await post(flaky.h, { action: 'barcode', code: '8901234567890' });
    eq(f.status, 502);
    has(f.json.error, 'add the food by hand');
    flaky.w.off = null;
    eq((await post(flaky.h, { action: 'barcode', code: '8901234567890' })).status, 200, 'failures are not cached');
    const busy = setup({ world: { off: () => jsonRes(429, {}) } });
    eq((await post(busy.h, { action: 'barcode', code: '8901234567890' })).status, 503);
  } },

  // ---------------------------------------------------------------- rate limits
  { name: 'rate limits: AI actions share 10 / 10 min, barcode 30, per user, Retry-After, the window slides', fn: async () => {
    const { w, h } = setup();
    eq(LIMITS.ai.max, 10);
    const ai = [{ action: 'photo' }, { action: 'chef', have: [] }, { action: 'parse-workout', text: '' }];
    for (let i = 0; i < 10; i++) eq((await post(h, ai[i % 3])).status, 400, `ai ${i + 1}`);
    const blocked = await post(h, { action: 'photo', image: IMAGE });
    eq(blocked.status, 429);
    ok(Number(blocked.headers['retry-after']) > 0, 'Retry-After');
    eq(w.of('llm').length, 0, 'blocked requests never reach the AI');
    eq((await post(h, { action: 'chef', have: [] }, { token: 'tok-2' })).status, 400, 'per-user limit');
    for (let i = 0; i < 30; i++) eq((await post(h, { action: 'barcode', code: 'x' })).status, 400, `barcode ${i + 1}`);
    eq((await post(h, { action: 'barcode', code: 'x' })).status, 429);
    eq((await post(h, { action: 'status' })).status, 200, 'status has its own bucket');
    w.t += 11 * 60 * 1000;
    eq((await post(h, { action: 'photo', image: IMAGE })).status, 200, 'window slid');
  } },

  // ---------------------------------------------------------------- capture (?token=)
  { name: 'capture daily: merges only the fields sent; weight → health_body (source apple); Shortcut-style numbers', fn: async () => {
    const { w, h } = setup();
    w.db.health_daily.push({ user_id: U1, date: '2026-11-30', steps: 1000, sleep_min: 400, water_ml: 750, source: 'app', updated_at: '2026-11-30T00:00:00.000Z' });
    const r = await capture(h, { kind: 'daily', steps: '8,123', restingHr: 0, activeKcal: 350.6, weightKg: '67.9', bodyFat: 0.24 });
    eq(r.status, 200);
    eq(r.json, { ok: true, kind: 'daily', date: '2026-11-30', saved: ['steps', 'active_kcal'], weight: true, ignored: [] });
    eq(r.headers['access-control-allow-origin'], '*');
    eq(w.db.health_daily, [{ user_id: U1, date: '2026-11-30', steps: 8123, sleep_min: 400, water_ml: 750, source: 'apple', updated_at: new Date(T0).toISOString(), active_kcal: 351 }]);
    eq(w.db.health_body.map((b) => [b.user_id, b.date, b.kg, b.body_fat, b.source]), [[U1, '2026-11-30', 67.9, 24, 'apple']]);
    const again = await capture(h, { kind: 'daily', weightKg: 67.5 });
    eq([again.json.saved, w.db.health_body.length, w.db.health_body[0].kg, w.db.health_body[0].body_fat], [[], 1, 67.5, 24], 'same day + source replaces the weight, keeps body fat');
    const hc = await capture(h, {
      kind: 'daily', date: '2026-11-29', sleepMin: '450', avgHr: 300, sleepStart: '2026-11-28T23:40:00+05:30', sleepEnd: 'yesterday', waterMl: 2000,
      source: 'Health Connect',
    });
    eq([hc.json.saved, hc.json.ignored, hc.json.weight], [['sleep_min', 'water_ml', 'sleep_start'], ['avgHr', 'sleepEnd'], false]);
    const row = w.db.health_daily.find((d) => d.date === '2026-11-29');
    eq([row.sleep_min, row.water_ml, row.sleep_start, row.source, row.avg_hr], [450, 2000, '2026-11-28T18:10:00.000Z', 'health_connect', undefined]);
    clean(w);
  } },
  { name: 'capture daily: dates and values validated (bad / future date, nothing valid, body fat needs a weight)', fn: async () => {
    const { w, h } = setup();
    const bad = await capture(h, { kind: 'daily', date: '30-11-2026', steps: 10 });
    eq([bad.status, bad.json.ok, bad.json.error], [400, false, 'Send the date as YYYY-MM-DD.']);
    eq((await capture(h, { kind: 'daily', date: '2026-12-05', steps: 10 })).status, 400, 'future dates');
    eq((await capture(h, { kind: 'daily', date: '2026-02-30', steps: 10 })).status, 400, 'not a real date');
    const none = await capture(h, { kind: 'daily', steps: 'lots', restingHr: 0, weight: 0 });
    eq([none.status, none.json.ignored], [400, ['steps']]);
    const fat = await capture(h, { kind: 'daily', steps: 5000, bodyFat: 18 });
    eq([fat.status, fat.json.ignored, w.db.health_body.length], [200, ['bodyFat'], 0]);
    eq((await capture(h, { steps: 5 })).status, 400, 'kind is required');
    eq(w.db.health_daily.length, 1);
  } },
  { name: 'capture dose: owner check, insert-once on (user, med, date, time), normalised time, Android event shape, snoozed ignored', fn: async () => {
    const { w, h } = setup();
    const r = await capture(h, { kind: 'dose', medId: MED_A.toUpperCase(), date: '2026-11-30', time: '8:00', status: 'taken', at: '2026-11-30T08:03:00+05:30' });
    eq([r.status, r.json], [200, { ok: true, kind: 'dose', date: '2026-11-30', time: '08:00', status: 'taken' }]);
    const log = w.db.health_med_logs[0];
    eq([log.user_id, log.med_id, log.date, log.time, log.status, log.taken_at, log.source], [U1, MED_A, '2026-11-30', '08:00', 'taken', '2026-11-30T02:33:00.000Z', 'reminder']);
    await capture(h, { kind: 'dose', medId: MED_A, date: '2026-11-30', time: '08:00', status: 'skipped' });
    eq([w.db.health_med_logs.length, w.db.health_med_logs[0].status, w.db.health_med_logs[0].taken_at], [1, 'taken', '2026-11-30T02:33:00.000Z'], 'a dose already recorded is kept (the app is the source of truth), never duplicated');
    const android = await capture(h, { kind: 'dose', id: `med:${MED_A}`, date: '2026-11-30', time: '21:00', action: 'taken', source: 'android' });
    eq(android.status, 200);
    eq(w.db.health_med_logs.map((l) => [l.time, l.status, l.taken_at, l.source]), [['08:00', 'taken', '2026-11-30T02:33:00.000Z', 'reminder'], ['21:00', 'taken', new Date(T0).toISOString(), 'android']]);
    const other = await capture(h, { kind: 'dose', medId: MED_C, date: '2026-11-30', time: '06:30', status: 'taken' });
    eq([other.status, other.json.ok], [404, false], 'another user’s medicine is rejected');
    eq(w.db.health_med_logs.length, 2);
    eq((await capture(h, { kind: 'dose', medId: MED_A, date: '2026-11-30', time: '21:00', status: 'snoozed' })).json, { ok: true, kind: 'dose', ignored: 'snoozed' });
    for (const bad of [{ status: 'maybe' }, { time: '25:00' }, { medId: 'abc' }, { date: '2026-09-01' }]) {
      eq((await capture(h, { kind: 'dose', medId: MED_A, date: '2026-11-30', time: '08:00', status: 'taken', ...bad })).status, 400, JSON.stringify(bad));
    }
    clean(w);
  } },
  { name: 'capture auth: invalid / unknown keys → 401, header key works, server key required, repeated wrong keys → 429, keys never echoed', fn: async () => {
    const { w, h } = setup();
    const short = await capture(h, { kind: 'daily', steps: 1 }, { key: 'short' });
    eq([short.status, short.json.ok], [401, false]);
    eq(w.calls.length, 0, 'malformed keys never reach the database');
    const unknown = await capture(h, { kind: 'daily', steps: 1 }, { key: 'ab'.repeat(24) });
    eq(unknown.status, 401);
    has(unknown.json.error, 'Unknown capture key');
    const viaHeader = await call(h, { token: null, headers: { 'x-artha-token': KEY1 }, body: { kind: 'daily', steps: 10 } });
    eq(viaHeader.status, 200);
    const noKey = await post(h, { kind: 'daily', steps: 10 });
    eq([noKey.status, noKey.json.ok], [401, false], 'a capture body without a key is not treated as an action');
    const bare = setup({ env: { ...ENV, SUPABASE_SERVICE_ROLE_KEY: '' } });
    eq((await capture(bare.h, { kind: 'daily', steps: 1 })).status, 503);
    const ip = { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' };
    for (let i = 0; i < LIMITS.captureFail.max; i++) eq((await capture(h, { kind: 'daily', steps: 1 }, { key: `${i}`.padStart(48, 'a'), headers: ip })).status, 401);
    const calls = w.calls.length;
    const blocked = await capture(h, { kind: 'daily', steps: 1 }, { key: KEY1, headers: ip });
    eq([blocked.status, w.calls.length], [429, calls], 'blocked before the database');
    eq((await capture(h, { kind: 'daily', steps: 1 }, { key: KEY1, headers: { 'x-forwarded-for': '198.51.100.7' } })).status, 200, 'other addresses are fine');
    for (const r of [short, unknown, viaHeader, noKey, blocked]) lacks(r.raw, KEY1);
  } },

  // ---------------------------------------------------------------- Telegram jobs
  { name: 'cron: needs CRON_SECRET (not a user token); without TELEGRAM_BOT_TOKEN it does nothing, quietly', fn: async () => {
    const { w, h } = setup();
    eq((await cron(h, '1', { token: null })).status, 401);
    eq((await cron(h, '1', { token: 'tok-1' })).status, 401);
    eq((await cron(h, 'reminders', { token: 'wrong' })).status, 401);
    eq(w.calls.length, 0);
    const off = setup({ env: { ...ENV, CRON_SECRET: '' } });
    eq((await cron(off.h, '1', { token: 'anything' })).status, 503);
    const noBot = setup({ env: { ...ENV, TELEGRAM_BOT_TOKEN: '' } });
    const r = await cron(noBot.h, '1');
    eq([r.status, r.json.ok, r.json.sent], [200, true, 0]);
    has(r.json.note, 'TELEGRAM_BOT_TOKEN');
    eq((await cron(noBot.h, 'reminders')).json.sent, 0);
    eq(noBot.w.calls.length, 0, 'no database or Telegram calls');
    const viaQuery = await call(h, { method: 'GET', url: '/api/health', query: { cron: '1' }, token: ENV.CRON_SECRET });
    eq(viaQuery.status, 200, 'Vercel req.query works too');
  } },
  { name: 'cron briefing: today’s doses, yesterday’s food vs target, weight trend, steps / sleep, training day and refills — one message', fn: async () => {
    const { w, h } = setup();
    w.db.health_food_logs.push(
      { user_id: U1, date: '2026-11-29', kcal: 1200, protein: 50 }, { user_id: U1, date: '2026-11-29', kcal: 400.4, protein: 22.3 },
      { user_id: U1, date: '2026-11-28', kcal: 3000, protein: 10 }, { user_id: U2, date: '2026-11-29', kcal: 999, protein: 99 },
    );
    w.db.health_body.push(
      { user_id: U1, date: '2026-11-29', kg: 67.4, source: 'manual' }, { user_id: U1, date: '2026-11-28', kg: 67.6, source: 'manual' },
      { user_id: U1, date: '2026-11-22', kg: 68.2, source: 'manual' }, { user_id: U1, date: '2026-11-21', kg: 68.0, source: 'apple' },
      { user_id: U1, date: '2026-11-21', kg: 68.4, source: 'manual' },
    );
    w.db.health_daily.push({ user_id: U1, date: '2026-11-29', steps: 8123, sleep_min: 430 });
    w.db.health_workouts.push({ user_id: U1, date: '2026-11-29', title: 'Push day' }, { user_id: U1, date: '2026-11-27', title: 'Leg day' });
    const r = await cron(h, '1');
    eq(r.status, 200);
    eq(r.json, { ok: true, job: 'briefing', users: 1, sent: 1, empty: 0, failed: 0, skipped: 0 }, 'Ben has no Telegram chat linked');
    const tg = w.of('telegram');
    eq(tg.length, 1);
    eq(tg[0].url, `https://api.telegram.org/bot${ENV.TELEGRAM_BOT_TOKEN}/sendMessage`);
    eq([tg[0].body.chat_id, tg[0].body.disable_web_page_preview], ['4242', true]);
    eq(tg[0].body.text, [
      '☀️ Good morning, Asha! · Mon, 30 Nov',
      '💊 Medicines today: 08:00 Metformin 500 mg (with food) · 21:00 Metformin 500 mg (with food)',
      '🍽️ Yesterday: 1,600 kcal of 1,700 · protein 72 g of 100 g (28 g short)',
      '⚖️ Weight: 67.4 kg (−0.8 kg vs last week)',
      '👣 Yesterday: 8,123 steps · 7 h 10 min sleep',
      '🏋️ Today: Pull day — back, biceps',
      '🔔 Refill soon: Metformin (about 2 days left)',
      'Open Artha Health: https://artha.example.com/health/',
      'Reminders only — not medical advice.',
    ].join('\n'));
    lacks(r.raw, ENV.TELEGRAM_BOT_TOKEN);
    clean(w);
  } },
  { name: 'cron briefing: estimated targets are marked "~", users with nothing to say get no message, missing tables don’t break it', fn: async () => {
    const { w, h } = setup();
    delete w.db.health_profile[0].data.targets;
    w.db.health_food_logs.push({ user_id: U1, date: '2026-11-29', kcal: 1500, protein: 130 });
    w.db.health_meds = [];
    const r = await cron(h, '1');
    eq(r.json.sent, 1);
    const text = w.of('telegram')[0].body.text;
    has(text, '🍽️ Yesterday: 1,500 kcal of ~1,410 · protein 130 g of ~122 g ✓');
    lacks(text, '💊');
    w.db.profiles[1].telegram_chat_id = '777';
    delete w.db.health_workouts;
    const r2 = await cron(h, '1');
    eq([r2.json.users, r2.json.sent, r2.json.empty, r2.json.failed], [2, 1, 1, 0], 'Ben has no data yet; a missing table only drops its line');
  } },
  { name: 'reminders: a dose due in the last 10 minutes (IST) → one Telegram message; never twice; logged doses skipped; window', fn: async () => {
    const { w, h } = setup({ world: { t: at('2026-11-30T02:35:00Z') } }); // 08:05 IST
    const r = await cron(h, 'reminders');
    eq(r.json, { ok: true, job: 'reminders', windowMin: 10, users: 1, due: 1, sent: 1, doses: 1, deduped: 0, failed: 0, skipped: 0 });
    eq(w.of('telegram')[0].body.text, '💊 Medicine reminder\n• 08:00 Metformin 500 mg — with food\nMark it in Artha Health: https://artha.example.com/health/#/meds');
    eq(w.db.health_reminders_sent.map((s) => [s.user_id, s.med_id, s.date, s.time, s.sent_at]), [[U1, MED_A, '2026-11-30', '08:00', '2026-11-30T02:35:00.000Z']]);
    w.t = at('2026-11-30T02:38:00Z');
    const again = await cron(h, 'reminders');
    eq([again.json.due, again.json.sent, again.json.deduped, w.of('telegram').length], [1, 0, 1, 1], 'de-duplicated');
    const fresh = setup({ world: { t: at('2026-11-30T02:36:00Z') } });
    fresh.w.db.health_med_logs.push({ user_id: U1, med_id: MED_A, date: '2026-11-30', time: '08:00', status: 'taken' });
    eq((await cron(fresh.h, 'reminders')).json.due, 0, 'already taken');
    const late = setup({ world: { t: at('2026-11-30T02:55:00Z') } }); // 08:25 IST
    eq((await cron(late.h, 'reminders')).json.due, 0, 'outside the 10-minute window');
    const wide = await call(late.h, { method: 'GET', token: ENV.CRON_SECRET, url: '/api/health?cron=reminders&window=30' });
    eq([wide.json.windowMin, wide.json.sent], [30, 1]);
    clean(w);
  } },
  { name: 'reminders: profile time zone and midnight; a failed Telegram send is released for the next run', fn: async () => {
    const { w, h } = setup({ world: { t: at('2026-11-30T06:34:00Z') } }); // 06:34 in London
    w.db.health_profile[0].data.telegram = false;
    w.db.profiles[1].telegram_chat_id = '777';
    const r = await cron(h, 'reminders');
    eq([r.json.users, r.json.sent], [1, 1]);
    eq(w.of('telegram')[0].body, { chat_id: '777', text: '💊 Medicine reminder\n• 06:30 Thyroxine 50 mcg — on an empty stomach\nMark it in Artha Health: https://artha.example.com/health/#/meds', disable_web_page_preview: true });
    w.db.health_meds.push({ id: 'cccccccc-0000-4000-8000-000000000009', user_id: U2, name: 'Melatonin', dose: '3 mg', times: ['23:58'], days: null, with_food: 'any', active: true });
    w.t = at('2026-12-01T00:03:00Z'); // 00:03 on 1 Dec in London
    w.telegramFail = true;
    const failed = await captureConsole(async () => {
      const f = await cron(h, 'reminders');
      eq([f.json.due, f.json.sent, f.json.failed], [1, 0, 1]);
    });
    eq(w.db.health_reminders_sent.filter((s) => s.date === '2026-11-30' && s.time === '23:58').length, 0, 'claim released');
    lacks(failed, ENV.TELEGRAM_BOT_TOKEN);
    w.telegramFail = false;
    w.t = at('2026-12-01T00:05:00Z');
    const retry = await cron(h, 'reminders');
    eq(retry.json.sent, 1);
    eq(w.of('telegram').pop().body.text.split('\n')[1], '• 23:58 Melatonin 3 mg', 'yesterday’s 23:58 dose, no food timing for "any"');
    eq(w.db.health_reminders_sent.filter((s) => s.time === '23:58').map((s) => s.date), ['2026-11-30']);
  } },

  // ---------------------------------------------------------------- pure helpers
  { name: 'helpers: barcode check digits and UPC-E expansion', fn: async () => {
    eq([gtinCheckOk('8901234567890'), gtinCheckOk('8901234567891'), gtinCheckOk('96385074'), gtinCheckOk('012345000065'), gtinCheckOk('12')], [true, false, true, true, false]);
    eq([upcEToA('01234565'), upcEToA('04252614'), upcEToA('12345670'.replace(/^1/, '2'))], ['012345000065', '042100005264', null]);
    eq(normalizeBarcode('04252614'), { code: '042100005264' });
    eq(normalizeBarcode('01234565'), { code: '01234565', alt: '012345000065' });
    eq([normalizeBarcode('8901-2345-67890').code, normalizeBarcode('12ab').error, normalizeBarcode('123456789').error, normalizeBarcode('8901234567899').error], ['8901234567890', 'digits', 'length', 'check']);
  } },
  { name: 'helpers: numbers, clock times, dates, time zones, secrets', fn: async () => {
    eq([num('8,123'), num('1,00,000'), num('72,4'), num('72.4 kg'), num(''), num('abc'), num(true), num(NaN), num(5)], [8123, 100000, 72.4, 72.4, null, null, null, null, 5]);
    eq([hhmm('8:05'), hhmm('08:05:00'), hhmm('8.05'), hhmm('8:05 pm'), hhmm('12:00 am'), hhmm('24:00'), hhmm('13:00 pm'), hhmm('')], ['08:05', '08:05', '08:05', '20:05', '00:00', '', '', '']);
    eq([isoTime('2026-11-28T23:40:00+05:30'), isoTime(1764400000), isoTime(1764400000000), isoTime('yesterday'), isoTime('1999-01-01T00:00:00Z')],
      ['2026-11-28T18:10:00.000Z', '2025-11-29T07:06:40.000Z', '2025-11-29T07:06:40.000Z', null, null]);
    eq([isoDate('2026-02-29'), isoDate('2028-02-29'), isoDate('2026-13-01')], [null, '2028-02-29', null]);
    eq(localNow(T0, 'Asia/Kolkata'), { date: '2026-11-30', time: '07:00', minutes: 420, weekday: 1 });
    eq(localNow(T0, 'America/New_York').date, '2026-11-29');
    eq([validTz('Mars/Olympus'), validTz(''), validTz('Europe/London')], ['Asia/Kolkata', 'Asia/Kolkata', 'Europe/London']);
    eq(redact('key sk-12345678 and sk-12345678 again', ['sk-12345678', 'short']), 'key [redacted] and [redacted] again');
    eq(wordList('Eggs, eggs ,\nBread;;milk', { max: 2 }), ['eggs', 'bread']);
    eq(dayTitle('2026-12-06'), 'Sun, 6 Dec');
    eq([confidenceOf('LOW'), confidenceOf(0.42), confidenceOf(75), confidenceOf(-3), confidenceOf(null)], [0.35, 0.42, 0.75, 0, 0.5]);
    eq(cleanPhotoItem({ name: 'Water', grams: 250, kcal: 0 }), { name: 'Water', grams: 250, kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: 0, confidence: 0.5 });
    eq(siteUrl({ SITE_URL: 'https://health.example.org/some/path' }, { headers: { host: 'other.example.com' } }), 'https://health.example.org');
    eq(siteUrl({}, { headers: { host: 'localhost:3000' } }), 'http://localhost:3000');
    eq(siteUrl({}, { headers: { host: 'evil.com/<script>' } }), '');
  } },
  { name: 'helpers: doses per day, due window, refills, targets, weight trend and training rotation', fn: async () => {
    const m = meds().filter((x) => x.user_id === U1);
    eq(dosesOn(m, '2026-11-29').map((d) => `${d.time} ${d.name} ${d.timing}`), ['08:00 Metformin with food', '09:00 Vitamin D3 after food', '21:00 Metformin with food'], 'Sunday adds Vitamin D');
    eq(dosesOn(m, '2026-11-16').map((d) => d.name), ['Old antibiotic', 'Metformin', 'Metformin'], 'before its end date');
    eq(dosesOn(m, '2026-10-30').filter((d) => d.name === 'Metformin').length, 0, 'before its start date');
    const due = dueDoses(m, [], { now: at('2026-11-29T03:35:00Z'), tz: 'Asia/Kolkata', windowMin: 10 }); // Sun 09:05 IST
    eq(due.map((d) => [d.name, d.date, d.time]), [['Vitamin D3', '2026-11-29', '09:00']]);
    eq(dueDoses(m, [{ med_id: MED_B, date: '2026-11-29', time: '9:00' }], { now: at('2026-11-29T03:35:00Z'), tz: 'Asia/Kolkata' }), []);
    const dueAt = (utc) => dueDoses(m, [], { now: at(utc), tz: 'Asia/Kolkata', windowMin: 10 }).map((d) => d.time);
    eq([dueAt('2026-11-30T02:30:00Z'), dueAt('2026-11-30T02:29:00Z'), dueAt('2026-11-30T02:39:00Z'), dueAt('2026-11-30T02:40:00Z')], [['08:00'], [], ['08:00'], []],
      'due from its minute until 10 minutes later (exclusive)');
    eq(refillsDue(m, '2026-11-30'), [{ name: 'Metformin', stock: 4, daysLeft: 2 }]);
    eq(estimateTargets({ sex: 'female', age: 30, heightCm: 160, activity: 'light', goal: 'lose', ratePerWeek: 0.5, trainingDays: 4 }, 68), { kcal: 1410, protein: 122, estimated: { kcal: true, protein: true } });
    eq(estimateTargets({ sex: 'male', age: 40, heightCm: 175, activity: 'sedentary', goal: 'maintain' }, 80), { kcal: 2040, protein: 80, estimated: { kcal: true, protein: true } });
    eq(estimateTargets({ targets: { kcal: 2200 }, startKg: 70, trainingDays: 3 }, null), { kcal: 2200, protein: 112, estimated: { kcal: false, protein: true } });
    eq(estimateTargets({}, null), null);
    eq(weightTrend([{ date: '2026-11-29', kg: 70.2 }, { date: '2026-11-30', kg: 70.0, source: 'apple' }, { date: '2026-12-02', kg: 69 }], '2026-11-30'), { latest: 70, date: '2026-11-30', change: null }, 'future rows ignored; no week-old data');
    eq(weightTrend([], '2026-11-30'), null);
    const ppl = { split: 'ppl', trainingDays: 4 };
    eq(trainingToday(ppl, [{ date: '2026-11-29', title: 'Leg day' }], '2026-11-30').label, 'Push day', 'wraps around');
    eq(trainingToday(ppl, [{ date: '2026-11-29', title: 'Evening session' }, { date: '2026-11-28', title: 'Pull' }], '2026-11-30').label, 'Leg day');
    eq(trainingToday({ split: 'upper_lower', trainingDays: 3 }, [{ date: '2026-11-30', title: 'Upper' }, { date: '2026-12-01', title: 'Lower' }, { date: '2026-12-02', title: 'Upper' }], '2026-12-03'), { kind: 'rest', done: 3, perWeek: 3 });
    eq(trainingToday({ split: 'full_body' }, [], '2026-11-30'), { kind: 'train', label: 'Full body', muscles: 'all major muscle groups' });
    eq(trainingToday({}, [], '2026-11-30'), null);
    eq(briefingText({ profile: {}, today: '2026-11-30' }), null, 'nothing to say');
    eq(reminderText([{ time: '08:00', name: 'A', dose: '', timing: '' }, { time: '08:00', name: 'B', dose: '1 tab', timing: 'before food' }]), '💊 Medicine reminders\n• 08:00 A\n• 08:00 B 1 tab — before food');
    eq(cleanDaily({ steps: '-5' }, { today: '2026-11-30' }).ignored, ['steps']);
    eq(cleanDose({ medId: MED_A, time: '7:30', status: 'TAKEN' }, { today: '2026-11-30' }), { medId: MED_A, date: '2026-11-30', time: '07:30', status: 'taken', at: null, source: 'reminder' });
  } },

  // ---------------------------------------------------------------- schema + secrets
  { name: 'schema: every table the API uses exists with row level security, owner policies, grants and the upsert keys', fn: async () => {
    const sql = await readRepoFile('../supabase/health-schema.sql');
    const api = await readRepoFile('../api/health.js');
    const tables = ['health_profile', 'health_body', 'health_food_logs', 'health_workouts', 'health_meds', 'health_med_logs', 'health_daily', 'health_plans', 'health_reminders_sent'];
    for (const t of tables) {
      has(sql, `create table if not exists public.${t} (`);
      ok(new RegExp(`alter table public\\.${t}\\s+enable row level security`).test(sql), `RLS on ${t}`);
    }
    const used = new Set([...api.matchAll(/\b(health_[a-z_]+)\?/g)].map((m) => m[1]));
    for (const t of used) ok(tables.includes(t), `the API uses ${t}, which the schema must create`);
    const loop = /foreach t in array array\[([^\]]+)\]/.exec(sql)[1];
    for (const t of tables.slice(0, 8)) has(loop, `'${t}'`);
    lacks(loop, 'health_reminders_sent');
    for (const key of ['unique (user_id, date, source)', 'unique (user_id, med_id, date, time)', 'unique (user_id, ext_id)', 'primary key (user_id, med_id, date, time)']) has(sql, key);
    eq((sql.match(/primary key \(user_id, date\)/g) || []).length, 2, 'health_daily and health_plans');
    has(sql, "check (meal in ('breakfast','lunch','dinner','snack'))");
    has(sql, "check (status in ('taken','skipped'))");
    has(sql, 'check (kg is null or kg between 20 and 400)');
    has(sql, "with_food in ('empty','before','with','after','any')");
    has(sql, 'foreign key (med_id, user_id) references public.health_meds (id, user_id) on delete cascade');
    eq((sql.match(/user_id\s+uuid (?:primary key|not null) default auth\.uid\(\) references auth\.users\(id\) on delete cascade/g) || []).length, 8);
    has(sql, 'to authenticated;');
    has(sql, 'public.health_plans, public.health_reminders_sent to service_role;');
    has(sql, 'revoke all on public.health_reminders_sent from authenticated;');
  } },
  { name: 'secrets: AI, database and Telegram failures never echo keys or tokens (responses and logs)', fn: async () => {
    let r1;
    let r2;
    const logs = await captureConsole(async () => {
      const ai = setup({ world: { llm: () => jsonRes(401, { error: { message: `Invalid API key ${ENV.LLM_API_KEY} for this project` } }) } });
      r1 = await post(ai.h, { action: 'photo', image: IMAGE });
      eq(r1.status, 502);
      const db = setup({ world: { failTable: 'health_daily' } });
      r2 = await capture(db.h, { kind: 'daily', steps: 100 });
      eq([r2.status, r2.json.ok], [502, false]);
    });
    for (const s of [r1.raw, r2.raw, logs]) {
      lacks(s, ENV.LLM_API_KEY);
      lacks(s, ENV.SUPABASE_SERVICE_ROLE_KEY);
      lacks(s, KEY1);
    }
    ok(logs.includes('[health]'), 'failures are logged (scrubbed)');
  } },
];

export default { name: 'health-api', tests };
