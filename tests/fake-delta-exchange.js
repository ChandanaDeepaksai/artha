// A stateful, deterministic simulator of the Delta Exchange India REST surface used by worker/live.js
// and worker/bot.js — the exchange under tests/trade-chaos.test.js.
//
// It is a drop-in `delta` client (env, authed, get, getPage, post, put, del, publicGet, tickers, candles,
// optionChain, refreshProducts, clockSkew) backed by a small matching model:
//  * per product (ids, contract values and ticks from MARKETS): a seeded mark-price random walk with
//    jumps, best bid/ask around it and a synthetic L2 book that market orders walk;
//  * orders: market (walks the book), limit (crosses as taker, otherwise rests and fills as maker when the
//    market trades through it, sometimes partially), reduce-only (can only reduce; cancelled when it
//    cannot), gtc/ioc, client_order_id (≤32 chars, unique), stop orders triggered by the mark price;
//  * entry brackets: bracket_stop_loss_price / bracket_take_profit_price become standalone reduce-only
//    stop orders (new ids) when the entry fills, sized to the filled amount and growing with it, OCO;
//  * position-level brackets (POST /v2/orders/bracket): one per product, close the whole position;
//  * Delta-style netting (one position per product, average entry), fills with commissions and cursor
//    pagination, a USD wallet that moves with realized P&L and commissions;
//  * an ownership ledger: every fill is attributed to the ARTHA plan (by client order id prefix) or to
//    the user ("manual"), so tests can tell whose contracts an order closed and what each plan really made.
//
// Fault injection (per call, seeded): request lost before acceptance, timeout / 5xx / empty 2xx AFTER
// acceptance (executed but the caller can't tell), gateway errors before acceptance, 429, transient GET
// failures and empty GET bodies, lagging position snapshots, duplicate / malformed position rows, thin
// books (partial market fills), plus a race knob that lets the market move between two of ARTHA's calls.
// Errors are shaped exactly like worker/lib/delta.js errors ({ status, code, ambiguous }, same messages).
//
// ASSUMPTIONS about Delta behaviour that could not be verified without an authenticated account (see
// docs/LIVE_TRADING_READINESS_AUDIT.md §3). Each is a knob where the alternative is plausible:
//  A1 After an entry fills, its bracket legs live on as standalone orders with their own ids; PUT
//     /v2/orders/bracket with the (now closed) entry id answers 400 open_order_not_found
//     (opts.bracketEditAfterFill = 'not_found', default) — or edits the live legs ('edit').
//  A2 POST /v2/orders/bracket attaches one stop-loss/take-profit to the whole position; a second call
//     replaces the first; it needs an open position (400 no_position_for_bracket_order otherwise); a stop
//     that would trigger immediately is rejected (400 immediate_execution_stop_order).
//  A3 Reduce-only orders never open or increase a position: their fills are capped at the position, and
//     they (and bracket / position-level legs) are cancelled when the position goes flat or flips.
//  A4 Bracket prices on the wrong side of the entry reference are rejected (400 invalid_bracket_order).
//  A5 A duplicate client_order_id (any earlier order of the account) is rejected (400
//     duplicate_client_order_id); more than 32 characters is rejected (400 client_order_id_too_long).
//  A6 Unknown client order id → 404 order_not_found; cancelling an order that is not open/pending →
//     400 open_order_not_found. opts.clientLookup = 'all' (default): GET /v2/orders/client_order_id/:id
//     also returns finished orders; 'open': only live ones, finished orders only via /v2/orders/history.
//  A7 Untriggered stop orders have state "pending"; resting orders "open"; filled "closed"; a cancelled
//     order (even partly filled) is "cancelled". Standalone stop orders (stop_order_type) are accepted
//     unless they would trigger immediately (400 immediate_execution_stop_order).
//  A8 Market orders walk the visible book; whatever the book cannot absorb is cancelled (partial fill).
//  A9 /v2/orders, /v2/orders/history and /v2/fills are newest first with an opaque meta.after cursor;
//     default page sizes 100/50/50. Order ids and fill ids increase monotonically.
//  A10 No funding payments, no liquidations, no price bands; commissions: taker 0.05 %, maker 0.02 %.
//  A11 GET /v2/positions is real time; /v2/positions/margined can lag (fault 'stale', Delta documents up
//     to 10 s). Fault 'stale_rt' lags the real-time endpoint too — beyond the documented contract.
import { MARKETS, roundToTick } from '../public/trade/js/core/markets.js';

const ACTIVE = new Set(['open', 'pending']);
const sideSign = (side) => (side === 'buy' ? 1 : -1);
const otherSide = (side) => (side === 'buy' ? 'sell' : 'buy');
const r8 = (n) => Math.round(n * 1e8) / 1e8;
const clone = (x) => (x == null ? x : JSON.parse(JSON.stringify(x)));
const isoOf = (t) => new Date(t).toISOString();
const decimalsOf = (tick) => Math.max(0, (String(tick).split('.')[1] || '').length);
const floorTick = (x, tick) => roundToTick(Math.floor(x / tick + 1e-9) * tick, tick);
const ceilTick = (x, tick) => roundToTick(Math.ceil(x / tick - 1e-9) * tick, tick);
const onTick = (x, tick) => Number.isFinite(x) && Math.abs(roundToTick(x, tick) - x) <= tick * 1e-6;

export const FAKE_START_PRICES = Object.freeze({ BTC: 60000, ETH: 3000, XRP: 0.6, SOL: 150 });
const VOL_PER_SQRT_SEC = { BTC: 0.0004, ETH: 0.0005, XRP: 0.0006, SOL: 0.0006 };
const BOOK_DEPTH_USD = 15000; // visible size per level (both sides), before the thin-book factor

// ---------------------------------------------------------------------------- deterministic randomness
/** FNV-1a over the string forms of the parts: a stable 32-bit seed for a named random stream. */
export function hashSeed(...parts) {
  let h = 0x811c9dc5;
  for (const part of parts) {
    const s = String(part);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    h ^= 0x2f; h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32 with helpers. Never touches Math.random, so every episode replays bit-for-bit. */
export function createRng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let spare = null;
  return {
    next,
    float: (lo = 0, hi = 1) => lo + (hi - lo) * next(),
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    chance: (p) => next() < p,
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    normal() {
      if (spare != null) { const s = spare; spare = null; return s; }
      let u = 0;
      while (u === 0) u = next();
      const v = next();
      const r = Math.sqrt(-2 * Math.log(u));
      spare = r * Math.sin(2 * Math.PI * v);
      return r * Math.cos(2 * Math.PI * v);
    },
    uuid() {
      const hex = () => Math.floor(next() * 16).toString(16);
      const s = Array.from({ length: 32 }, hex);
      s[12] = '4';
      s[16] = ['8', '9', 'a', 'b'][Math.floor(next() * 4)];
      const j = s.join('');
      return `${j.slice(0, 8)}-${j.slice(8, 12)}-${j.slice(12, 16)}-${j.slice(16, 20)}-${j.slice(20)}`;
    },
  };
}

// ---------------------------------------------------------------------------- ownership helpers
/** Ledger key of an ARTHA plan: the 14 id characters that worker/live.js clientOrderId() embeds. */
export const planKey = (planId) => `p:${String(planId).replace(/-/g, '').slice(0, 14)}`;
/** Plan key embedded in an ARTHA client order id (`ar` + 14 plan-id characters + tag), else null. */
export const planKeyOfClientId = (cid) => (typeof cid === 'string' && cid.startsWith('ar') && cid.length > 16 ? `p:${cid.slice(2, 16)}` : null);
/** entry / tp / close / other, from the tag after the plan prefix of an ARTHA client order id. */
export function roleOfClientId(cid) {
  const tag = String(cid).slice(16);
  if (/^e(v\d+)?$/.test(tag)) return 'entry';
  if (/^t\d/.test(tag)) return 'tp';
  if (/^c/.test(tag)) return 'close';
  if (/^s/.test(tag)) return 'stop';
  return `other:${tag}`;
}

// ---------------------------------------------------------------------------- fault catalogue
/**
 * scope: which calls a fault can hit. executed: whether the exchange processed the request.
 * Writes are POST/PUT/DELETE; reads are GETs (including the public ticker / L2 endpoints).
 */
export const FAULTS = Object.freeze({
  lost: { scope: 'write', executed: false, note: 'timed out before Delta received it' },
  net_before: { scope: 'write', executed: false, note: 'connection reset before the request was sent' },
  gw_before: { scope: 'write', executed: false, note: '5xx from the gateway, request never forwarded' },
  rate_limit: { scope: 'all', executed: false, note: '429' },
  timeout_after: { scope: 'write', executed: true, note: 'executed, then the response timed out' },
  gw_after: { scope: 'write', executed: true, note: 'executed, then a 5xx came back' },
  empty_after: { scope: 'write', executed: true, note: 'executed, then an empty 2xx body' },
  get_5xx: { scope: 'read', note: '503 on a GET' },
  get_timeout: { scope: 'read', note: 'GET timed out' },
  get_net: { scope: 'read', note: 'GET connection reset' },
  get_empty: { scope: 'read', note: 'empty 2xx body on a GET (client returns null)' },
  stale: { scope: 'margined', note: '/v2/positions/margined lags the matching engine (Delta documents up to 10 s)' },
  stale_rt: { scope: 'position_rt', note: 'GET /v2/positions lags too (beyond Delta\'s documented real-time behaviour)' },
  dup_rows: { scope: 'margined', note: 'a non-zero position row is returned twice' },
  dup_zero: { scope: 'margined', note: 'an extra zero-size row for a product' },
  malformed: { scope: 'margined', note: 'a position row with a null size' },
  thin_book: { scope: 'market_order', note: 'the book cannot absorb a market order (partial fill)' },
});
const THROW_BEFORE = new Set(['lost', 'net_before', 'gw_before', 'rate_limit', 'get_5xx', 'get_timeout', 'get_net']);
const THROW_AFTER = new Set(['timeout_after', 'gw_after', 'empty_after']);

// Error shapes copied from worker/lib/delta.js (same messages, status, code, ambiguous).
function timeoutError(method, path, timeoutMs = 12000) {
  const write = method !== 'GET';
  const e = new Error(`Delta ${method} ${path} timed out after ${timeoutMs}ms${write ? '; the exchange may have accepted the request, so reconcile orders before retrying' : ''}`);
  e.code = 'ETIMEDOUT';
  return Object.assign(e, { status: 0, ambiguous: write });
}
function networkError(method, path, code = 'ECONNRESET') {
  return Object.assign(new Error(`Delta ${method} ${path}: network error (fetch failed: ${code})`), { status: 0, code, ambiguous: method !== 'GET' });
}
function httpError(method, path, status, { code, text = '' } = {}) {
  const e = new Error(`Delta ${method} ${path}: ${code || `${status} ${text}`.slice(0, 200)}`);
  e.status = status;
  e.code = code;
  e.context = undefined;
  e.ambiguous = method !== 'GET' && (status >= 500 || status === 408);
  return e;
}
function emptyBodyError(method, path, status = 200) {
  return Object.assign(new Error(`Delta ${method} ${path}: empty or non-JSON success response (${status}); outcome unknown`), { status, ambiguous: true });
}
/** An exchange-side rejection thrown inside the model; api() turns it into a delta.js-shaped error. */
const reject = (status, code, context) => Object.assign(new Error(code), { __reject: true, status, code, context });

/**
 * createFakeDelta(opts) → a `delta` client plus simulator controls (step, jump, manual.*, truth.*, …).
 * All randomness comes from named streams derived from opts.seed, so the market path does not change
 * when the code under test makes a different number of calls.
 */
export function createFakeDelta(opts = {}) {
  const o0 = {
    seed: 1,
    clock: null,
    env: 'testnet',
    balance: 25000,
    prices: FAKE_START_PRICES,
    vol: VOL_PER_SQRT_SEC,
    volScale: 1,
    drift: 0, // per second, log
    jumpPerSec: 0.0008,
    jumpSize: [0.004, 0.02],
    spreadBps: 2,
    levelStepBps: 0.6,
    depthScale: 1,
    fees: { taker: 0.0005, maker: 0.0002 },
    defaultLeverage: 10,
    ordersPageSize: 100,
    fillsPageSize: 50,
    bracketEditAfterFill: 'not_found',
    clientLookup: 'all',
    raceProb: 0,
    partialFillProb: 0.35,
    faults: {},
    faultScale: 1,
    lagMs: [1500, 12000],
    skewMs: 0,
    subStepMs: 1000,
    trace: null,
    ...opts,
  };
  const clock = o0.clock || { t: Date.parse('2026-12-01T00:00:00Z') };
  const mrng = createRng(hashSeed(o0.seed, 'market'));
  const brng = createRng(hashSeed(o0.seed, 'book'));
  const xrng = createRng(hashSeed(o0.seed, 'exec'));
  const frng = createRng(hashSeed(o0.seed, 'faults'));
  const trace = typeof o0.trace === 'function' ? o0.trace : null;
  const say = (msg) => { if (trace) trace(`[${isoOf(clock.t).slice(11, 23)}] ${msg}`); };

  // ---------------------------------------------------------------- products
  const products = new Map();
  for (const m of Object.values(MARKETS)) {
    const start = Number(o0.prices[m.asset]) || 100;
    const p = {
      asset: m.asset, symbol: m.symbol, productId: m.productId, cv: m.contractValue, tick: m.tick, maxLeverage: m.maxLeverage || 100,
      mark: start, last: start, bid: start, ask: start,
      vol: (o0.vol[m.asset] || 0.0005) * o0.volScale,
      pos: { size: 0, entry: 0 }, hist: [{ t: -Infinity, size: 0, entry: 0 }],
      leverage: o0.defaultLeverage, buckets: new Map(), posBracket: { sl: null, tp: null },
      book: null, status: 'operational', reduceOnlyMode: false, spreadBps: o0.spreadBps, depthScale: o0.depthScale,
      active: new Set(), // open/pending orders (kept in sync by setState)
    };
    quote(p);
    products.set(m.productId, p);
  }
  const plist = [...products.values()];
  const byAsset = (asset) => plist.find((p) => p.asset === asset);
  const bySymbol = (symbol) => plist.find((p) => p.symbol === symbol);
  const productOf = (b) => (b.product_id != null ? products.get(Number(b.product_id)) : null) || (b.product_symbol ? bySymbol(b.product_symbol) : null);

  function quote(p) {
    const half = Math.max(p.tick, (p.mark * p.spreadBps) / 1e4) / 2;
    p.bid = floorTick(p.mark - half, p.tick);
    p.ask = ceilTick(p.mark + half, p.tick);
    if (!(p.ask > p.bid)) p.ask = roundToTick(p.bid + p.tick, p.tick);
    p.book = null; // regenerated lazily
  }
  function bookOf(p) {
    if (p.book) return p.book;
    const step = Math.max(p.tick, roundToTick((p.mark * o0.levelStepBps * (p.depthScale < 1 ? 4 : 1)) / 1e4, p.tick));
    const perLevel = Math.max(1, (BOOK_DEPTH_USD * p.depthScale) / (p.mark * p.cv));
    const side = (from, dir) => Array.from({ length: 15 }, (_, i) => ({ price: roundToTick(from + dir * i * step, p.tick), size: Math.max(1, Math.round(perLevel * brng.float(0.5, 1.5))), used: 0 }));
    p.book = { sell: side(p.ask, 1), buy: side(p.bid, -1) };
    return p.book;
  }

  // ---------------------------------------------------------------- state
  const orders = new Map();
  const byClientId = new Map();
  const fills = [];
  const calls = [];
  const wallet = { balance: o0.balance };
  const registered = new Map(); // plan key -> { id, asset, at }
  const violations = []; // raised by the model when ARTHA touches what isn't its own
  const stats = { calls: {}, faults: {}, rejects: {}, fills: 0, triggered: 0, manual: {}, crossTouch: {}, lagged: 0, staleEffective: 0, race: 0, unattributed: 0 };
  let nextOrderId = 7000001;
  let nextFillId = 9000001;
  let manualSeq = 0;
  const bump = (bag, k, n = 1) => { bag[k] = (bag[k] || 0) + n; };

  const MANUAL = Object.freeze({ kind: 'manual', key: 'manual', via: 'manual' });
  const pub = (o) => {
    const out = {};
    for (const [k, v] of Object.entries(o)) if (k[0] !== '_') out[k] = v;
    out.commission = o.paid_commission;
    return out;
  };
  const filledOf = (o) => o.size - o.unfilled_size;
  const activeOn = (p) => [...p.active];
  const byOwner = new Map(); // owner key -> orders
  /** Every order state change goes through here so the per-product active set stays exact. */
  function setState(o, state) {
    o.state = state;
    const p = products.get(o.product_id);
    if (ACTIVE.has(state)) p.active.add(o); else p.active.delete(o);
  }

  // ---------------------------------------------------------------- ownership ledger
  function bucket(p, key) {
    let b = p.buckets.get(key);
    if (!b) { b = { key, productId: p.productId, symbol: p.symbol, qty: 0, avg: 0, realized: 0, commission: 0, fills: [], externalClose: 0, firstFillT: null, lastFillT: null }; p.buckets.set(key, b); }
    return b;
  }
  /** Most plausible ARTHA owner of an order sent without an ARTHA client id (e.g. a position bracket). */
  function holderKey(p) {
    const holding = [...p.buckets.values()].filter((b) => b.key.startsWith('p:') && b.qty !== 0);
    if (holding.length === 1) return holding[0].key;
    if (holding.length > 1) return holding.sort((a, b) => Math.abs(b.qty) - Math.abs(a.qty))[0].key;
    let best = null;
    for (const [key, r] of registered) if (r.asset === p.asset && (!best || r.at >= best.at)) best = { key, at: r.at };
    return best ? best.key : 'artha:?';
  }
  function apiOwner(p, cid) {
    const key = planKeyOfClientId(cid);
    if (key) return { kind: 'artha', key, via: 'api' };
    stats.unattributed++;
    return { kind: 'artha', key: holderKey(p), via: 'api', unattributed: true };
  }
  function violation(inv, msg, extra = {}) {
    const v = { inv, msg, t: clock.t, ...extra };
    violations.push(v);
    say(`VIOLATION ${inv}: ${msg}`);
  }

  /**
   * Netting with attribution. A fill first reduces its owner's own contracts, then (Delta nets everything)
   * other owners' contracts; whatever is left opens or adds for the owner. Realized P&L of the contracts
   * a bucket loses is booked to that bucket at its own average entry; the commission is split by contracts.
   */
  function attribute(p, o, signedQty, price, commission, fill) {
    const sgn = Math.sign(signedQty);
    let left = Math.abs(signedQty);
    const ownKey = o._owner.key;
    const net = [...p.buckets.values()].reduce((a, b) => a + b.qty, 0);
    const touched = [];
    if (net !== 0 && Math.sign(net) !== sgn) {
      let reduce = Math.min(left, Math.abs(net));
      left -= reduce;
      const others = [...p.buckets.values()].filter((b) => b.key !== ownKey && b.qty !== 0 && Math.sign(b.qty) !== sgn);
      // The owner's contracts go first; then ARTHA's (largest first) and the user's last when ARTHA closes,
      // or ARTHA's when the user closes (the user really is closing ARTHA's contracts on a netted account).
      others.sort((a, b) => (a.key === 'manual') - (b.key === 'manual') || Math.abs(b.qty) - Math.abs(a.qty) || (a.key < b.key ? -1 : 1));
      const own = p.buckets.get(ownKey);
      const order = [...(own && own.qty !== 0 && Math.sign(own.qty) !== sgn ? [own] : []), ...others];
      for (const b of order) {
        if (!reduce) break;
        const take = Math.min(reduce, Math.abs(b.qty));
        const pnl = (price - b.avg) * Math.sign(b.qty) * take * p.cv;
        b.qty += sgn * take;
        b.realized += pnl;
        if (b.qty === 0) b.avg = 0;
        reduce -= take;
        touched.push({ key: b.key, qty: take, reduced: true, pnl });
        if (b.key !== ownKey) crossTouch(p, o, b.key, take);
      }
      if (reduce) throw new Error(`fake-delta ledger out of balance on ${p.symbol} (${reduce} contracts unattributed)`);
    }
    if (left > 0) {
      const b = bucket(p, ownKey);
      b.avg = (Math.abs(b.qty) * b.avg + left * price) / (Math.abs(b.qty) + left);
      b.qty += sgn * left;
      touched.push({ key: ownKey, qty: left, reduced: false, pnl: 0 });
    }
    const total = touched.reduce((a, x) => a + x.qty, 0);
    for (const x of touched) {
      const b = bucket(p, x.key);
      b.commission += (commission * x.qty) / total;
      b.fills.push(fill.id);
      if (b.firstFillT == null) b.firstFillT = clock.t;
      b.lastFillT = clock.t;
    }
    fill._touched = touched;
  }
  function crossTouch(p, o, victimKey, qty) {
    const arthaOrder = o._owner.kind === 'artha';
    if (arthaOrder && victimKey === 'manual') {
      const inv = o._triggered ? 'b-exchange' : 'b';
      bump(stats.crossTouch, inv, qty);
      violation(inv, `ARTHA ${o._triggered ? 'exchange-side ' : ''}${o._role} order ${o.id}${o.client_order_id ? ` (${o.client_order_id})` : ''} closed ${qty} of the user's manual ${p.symbol} contracts`, { plan: o._owner.key, symbol: p.symbol, orderId: o.id, role: o._role, qty });
    } else if (arthaOrder && victimKey.startsWith('p:') && o._owner.key !== victimKey && !o._owner.unattributed) {
      bump(stats.crossTouch, 'c-cross', qty);
      violation('c-cross', `ARTHA plan ${o._owner.key} order ${o.id} (${o._role}) closed ${qty} ${p.symbol} contracts that belong to plan ${victimKey}`, { plan: o._owner.key, victim: victimKey, symbol: p.symbol, qty });
    } else if (!arthaOrder && victimKey.startsWith('p:')) {
      bump(stats.crossTouch, 'user_closed_artha', qty);
      bucket(p, victimKey).externalClose += qty;
    }
  }

  // ---------------------------------------------------------------- orders and fills
  function newOrder(p, f, owner, role) {
    const t = isoOf(clock.t);
    const ord = {
      id: nextOrderId++, user_id: 1, size: f.size, unfilled_size: f.size, side: f.side,
      order_type: f.order_type || 'market_order', limit_price: f.limit_price != null ? String(f.limit_price) : null,
      stop_order_type: f.stop_order_type || null, stop_price: f.stop_price != null ? String(f.stop_price) : null,
      stop_trigger_method: f.stop_order_type ? (f.stop_trigger_method || 'mark_price') : null,
      paid_commission: '0', reduce_only: !!f.reduce_only, client_order_id: f.client_order_id ?? null,
      state: 'open', created_at: t, updated_at: t, product_id: p.productId, product_symbol: p.symbol,
      average_fill_price: null, time_in_force: f.time_in_force || (f.order_type === 'limit_order' ? 'gtc' : 'ioc'),
      bracket_order: !!f.bracket_order, close_on_trigger: !!f.close_on_trigger,
      bracket_stop_loss_price: f.bracket_stop_loss_price != null ? String(f.bracket_stop_loss_price) : null,
      bracket_take_profit_price: f.bracket_take_profit_price != null ? String(f.bracket_take_profit_price) : null,
      bracket_stop_trigger_method: f.bracket_stop_trigger_method || null,
      parent_order_id: f.parent_order_id ?? null, cancellation_reason: null,
      _owner: owner, _role: role, _children: {}, _childBase: 0, _childReset: false, _triggered: false, _t: clock.t,
    };
    orders.set(ord.id, ord);
    p.active.add(ord);
    if (!byOwner.has(owner.key)) byOwner.set(owner.key, []);
    byOwner.get(owner.key).push(ord);
    return ord;
  }
  function cancelOrder(o, reason) {
    if (!ACTIVE.has(o.state)) return false;
    setState(o, 'cancelled');
    o.cancellation_reason = reason;
    o.updated_at = isoOf(clock.t);
    say(`cancel ${o.id} ${o._role} ${o.product_symbol} (${reason})`);
    return true;
  }
  const reducible = (p, side) => (p.pos.size !== 0 && Math.sign(p.pos.size) !== sideSign(side) ? Math.abs(p.pos.size) : 0);

  function applyFill(o, qty, price, role) {
    const p = products.get(o.product_id);
    const sgn = sideSign(o.side);
    const prev = p.pos.size;
    const commission = r8(price * qty * p.cv * (role === 'maker' ? o0.fees.maker : o0.fees.taker));
    let realized = 0;
    if (prev === 0 || Math.sign(prev) === sgn) {
      const size = prev + sgn * qty;
      p.pos.entry = (Math.abs(prev) * p.pos.entry + qty * price) / Math.abs(size);
      p.pos.size = size;
    } else {
      const closing = Math.min(qty, Math.abs(prev));
      realized = (price - p.pos.entry) * Math.sign(prev) * closing * p.cv;
      const size = prev + sgn * qty;
      if (size === 0) p.pos = { size: 0, entry: 0 };
      else if (Math.sign(size) === Math.sign(prev)) p.pos.size = size;
      else p.pos = { size, entry: price };
    }
    wallet.balance = r8(wallet.balance + realized - commission);
    const filledBefore = filledOf(o);
    o.average_fill_price = String(roundToTick((Number(o.average_fill_price || 0) * filledBefore + price * qty) / (filledBefore + qty), p.tick / 1000));
    o.unfilled_size -= qty;
    o.paid_commission = String(r8(Number(o.paid_commission) + commission));
    o.updated_at = isoOf(clock.t);
    if (o.unfilled_size === 0) setState(o, 'closed');
    p.last = price;
    const fill = {
      id: nextFillId++, order_id: o.id, client_order_id: o.client_order_id, product_id: p.productId, product_symbol: p.symbol,
      side: o.side, size: qty, price: String(price), commission: String(commission), role, fill_type: 'normal',
      created_at: isoOf(clock.t), _t: clock.t, _owner: o._owner.key, _orderRole: o._role, _triggered: o._triggered,
    };
    fills.push(fill);
    stats.fills++;
    attribute(p, o, sgn * qty, price, commission, fill);
    p.hist.push({ t: clock.t, size: p.pos.size, entry: p.pos.entry });
    if (p.hist.length > 400) p.hist.splice(1, p.hist.length - 300);
    say(`fill ${o.id} ${o._role}${o._triggered ? '*' : ''} ${o.side} ${qty} ${p.symbol} @ ${price} → pos ${p.pos.size} (${o._owner.key})`);
    if (o.bracket_stop_loss_price || o.bracket_take_profit_price) syncChildren(o, p);
    afterFill(o, p, prev);
  }

  /** Entry brackets: legs sized to what the entry has filled (since the last OCO/flat reset). */
  function syncChildren(parent, p) {
    const amount = filledOf(parent) - parent._childBase;
    if (amount <= 0) return;
    const legs = [['sl', parent.bracket_stop_loss_price, 'stop_loss_order'], ['tp', parent.bracket_take_profit_price, 'take_profit_order']];
    for (const [leg, price, type] of legs) {
      if (!price) continue;
      const cur = parent._children[leg] != null ? orders.get(parent._children[leg]) : null;
      if (cur && ACTIVE.has(cur.state) && !parent._childReset) {
        const done = filledOf(cur);
        cur.size = Math.max(amount, done + 1);
        cur.unfilled_size = cur.size - done;
        continue;
      }
      if (cur && !parent._childReset) continue; // the user cancelled this leg; it is not put back
      const child = newOrder(p, {
        size: amount, side: otherSide(parent.side), order_type: 'market_order', stop_order_type: type, stop_price: price,
        stop_trigger_method: parent.bracket_stop_trigger_method || 'mark_price', reduce_only: true, bracket_order: true, parent_order_id: parent.id,
      }, parent._owner, leg === 'sl' ? 'sl_child' : 'tp_child');
      setState(child, 'pending');
      parent._children[leg] = child.id;
      say(`bracket ${leg} ${child.id} for entry ${parent.id}: ${child.side} ${amount} @ ${price}`);
    }
    parent._childReset = false;
  }

  function afterFill(o, p, prev) {
    if ((o._role === 'sl_child' || o._role === 'tp_child') && o.state === 'closed') {
      const parent = orders.get(o.parent_order_id);
      if (parent) {
        const sib = orders.get(parent._children[o._role === 'sl_child' ? 'tp' : 'sl']);
        if (sib) cancelOrder(sib, 'oco');
        parent._childReset = true;
        parent._childBase = filledOf(parent);
      }
    }
    if ((o._role === 'pos_sl' || o._role === 'pos_tp') && o.state === 'closed') {
      const sib = orders.get(p.posBracket[o._role === 'pos_sl' ? 'tp' : 'sl']);
      if (sib) cancelOrder(sib, 'oco');
      p.posBracket = { sl: null, tp: null };
    }
    const net = p.pos.size;
    if (net === 0 || Math.sign(net) !== Math.sign(prev)) {
      for (const x of activeOn(p)) {
        if (!(x.reduce_only || x.close_on_trigger || x.bracket_order)) continue;
        if (net !== 0 && sideSign(x.side) !== Math.sign(net)) continue; // still reduces the new position
        cancelOrder(x, net === 0 ? 'position_closed' : 'position_flipped');
        if (x.parent_order_id != null) {
          const parent = orders.get(x.parent_order_id);
          if (parent) { parent._childReset = true; parent._childBase = filledOf(parent); }
        }
      }
      if (net === 0) p.posBracket = { sl: null, tp: null };
    }
  }

  /** Walks the visible book (taker). `limit` bounds the price for crossing limit orders. */
  function walkBook(o, p, want, limit) {
    const book = bookOf(p);
    const levels = o.side === 'buy' ? book.sell : book.buy;
    let left = want;
    for (const lvl of levels) {
      if (left <= 0 || !ACTIVE.has(o.state)) break;
      if (limit != null && (o.side === 'buy' ? lvl.price > limit : lvl.price < limit)) break;
      const q = Math.min(left, lvl.size - lvl.used);
      if (q <= 0) continue;
      lvl.used += q;
      applyFill(o, q, lvl.price, 'taker');
      left -= q;
    }
    return want - left;
  }
  function capReduceOnly(o, p, want) {
    if (!(o.reduce_only || o.close_on_trigger)) return want;
    const red = reducible(p, o.side);
    if (o.close_on_trigger && red > 0) {
      const done = filledOf(o);
      o.size = done + red;
      o.unfilled_size = red;
      want = red;
    }
    return Math.min(want, red);
  }
  function executeMarket(o, p, thin = false) {
    let want = capReduceOnly(o, p, o.unfilled_size);
    if (thin && want > 1) want = Math.max(1, Math.floor(want * xrng.float(0.2, 0.8)));
    if (want > 0) walkBook(o, p, want, null);
    if (o.unfilled_size > 0 && ACTIVE.has(o.state)) {
      cancelOrder(o, filledOf(o) ? 'market_remainder' : (o.reduce_only || o.close_on_trigger ? 'reduce_only_no_position' : 'no_liquidity'));
    }
  }
  function executeLimitSubmit(o, p) {
    const lim = Number(o.limit_price);
    const crosses = o.side === 'buy' ? p.ask <= lim : p.bid >= lim;
    if (crosses) {
      const want = capReduceOnly(o, p, o.unfilled_size);
      if (want > 0) walkBook(o, p, want, lim);
      else if (o.reduce_only) { cancelOrder(o, 'reduce_only_no_position'); return; }
    }
    if (!ACTIVE.has(o.state)) return;
    if (o.time_in_force === 'ioc') { cancelOrder(o, filledOf(o) ? 'ioc_remainder' : 'ioc_unfilled'); return; }
    if (o.reduce_only && !reducible(p, o.side)) { cancelOrder(o, 'reduce_only_no_position'); return; }
    setState(o, 'open');
  }

  // ---------------------------------------------------------------- the market
  function processProduct(p) {
    // Resting limits fill as maker when the market trades through them (partly when it only touches).
    for (const o of activeOn(p).filter((x) => x.state === 'open' && x.order_type === 'limit_order' && !x.stop_order_type).sort((a, b) => a.id - b.id)) {
      if (!ACTIVE.has(o.state)) continue;
      const lim = Number(o.limit_price);
      const through = o.side === 'buy' ? p.ask <= lim : p.bid >= lim;
      if (!through) continue;
      const band = Math.max(p.tick, (p.mark * 1) / 1e4);
      const deep = o.side === 'buy' ? p.ask < lim - band : p.bid > lim + band;
      let q = o.unfilled_size;
      if ((!deep && xrng.chance(o0.partialFillProb)) || (deep && xrng.chance(0.05))) q = Math.max(1, Math.floor(q * xrng.float(0.2, 0.8)));
      if (o.reduce_only) {
        const red = reducible(p, o.side);
        if (!red) { cancelOrder(o, 'reduce_only_no_position'); continue; }
        q = Math.min(q, red);
      }
      applyFill(o, q, lim, 'maker');
    }
    // Stops trigger on the mark price (or last traded price when asked) and execute as market orders.
    for (const o of activeOn(p).filter((x) => x.state === 'pending' && x.stop_order_type).sort((a, b) => a.id - b.id)) {
      if (o.state !== 'pending') continue;
      const ref = o.stop_trigger_method === 'last_traded_price' ? p.last : p.mark;
      const sp = Number(o.stop_price);
      const tp = o.stop_order_type === 'take_profit_order';
      const fire = tp ? (o.side === 'sell' ? ref >= sp : ref <= sp) : (o.side === 'sell' ? ref <= sp : ref >= sp);
      if (!fire) continue;
      setState(o, 'open');
      o._triggered = true;
      o.updated_at = isoOf(clock.t);
      stats.triggered++;
      say(`trigger ${o.id} ${o._role} ${o.side} ${p.symbol} stop ${sp} (mark ${p.mark.toFixed(4)})`);
      if (o.order_type === 'limit_order' && o.limit_price != null) executeLimitSubmit(o, p);
      else executeMarket(o, p);
    }
  }
  function movePrice(p, dtMs) {
    const s = dtMs / 1000;
    let r = p.vol * Math.sqrt(s) * mrng.normal() + o0.drift * s;
    if (mrng.chance(o0.jumpPerSec * s)) r += (mrng.chance(0.5) ? 1 : -1) * mrng.float(o0.jumpSize[0], o0.jumpSize[1]);
    p.mark = Math.max(p.tick * 20, p.mark * Math.exp(r));
    quote(p);
  }
  function advance(ms) {
    let left = ms;
    while (left > 0) {
      const dt = Math.min(o0.subStepMs, left);
      clock.t += dt;
      left -= dt;
      for (const p of plist) movePrice(p, dt);
      for (const p of plist) processProduct(p);
    }
  }
  /** A few hundred milliseconds of market between two of ARTHA's calls (opts.raceProb). */
  function microStep() {
    stats.race++;
    const dt = frng.int(50, 400);
    clock.t += dt;
    for (const p of plist) movePrice(p, dt);
    for (const p of plist) processProduct(p);
  }

  // ---------------------------------------------------------------- order entry (shared by API and the user)
  function placeOrder(b, owner, { thin = false } = {}) {
    const p = productOf(b);
    if (!p) throw reject(400, 'invalid_product');
    const size = Number(b.size);
    if (!Number.isInteger(size) || size < 1) throw reject(400, 'invalid_size');
    if (b.side !== 'buy' && b.side !== 'sell') throw reject(400, 'invalid_side');
    const type = b.order_type || 'limit_order';
    if (type !== 'market_order' && type !== 'limit_order') throw reject(400, 'invalid_order_type');
    const cid = b.client_order_id == null || b.client_order_id === '' ? null : String(b.client_order_id);
    if (cid != null && cid.length > 32) throw reject(400, 'client_order_id_too_long');
    if (cid != null && byClientId.has(cid)) throw reject(400, 'duplicate_client_order_id', { client_order_id: cid });
    let limit = null;
    if (type === 'limit_order') {
      limit = Number(b.limit_price);
      if (!(limit > 0) || !onTick(limit, p.tick)) throw reject(400, 'invalid_limit_price');
    }
    const stopType = b.stop_order_type || null;
    if (stopType) {
      const sp = Number(b.stop_price);
      if (!(sp > 0) || !onTick(sp, p.tick)) throw reject(400, 'invalid_stop_price');
      const isTp = stopType === 'take_profit_order';
      const wouldFire = isTp ? (b.side === 'sell' ? p.mark >= sp : p.mark <= sp) : (b.side === 'sell' ? p.mark <= sp : p.mark >= sp);
      if (wouldFire) throw reject(400, 'immediate_execution_stop_order');
    }
    const ref = limit != null ? limit : (b.side === 'buy' ? p.ask : p.bid);
    const dir = sideSign(b.side);
    const priceField = (v) => (v == null || v === '' ? null : Number(v));
    const sl = priceField(b.bracket_stop_loss_price);
    const tp = priceField(b.bracket_take_profit_price);
    if (sl != null && (!(sl > 0) || !onTick(sl, p.tick) || (sl - ref) * dir >= 0)) throw reject(400, 'invalid_bracket_order', { bracket_stop_loss_price: sl, reference: ref });
    if (tp != null && (!(tp > 0) || !onTick(tp, p.tick) || (tp - ref) * dir <= 0)) throw reject(400, 'invalid_bracket_order', { bracket_take_profit_price: tp, reference: ref });
    if (!b.reduce_only && !stopType) {
      const need = (size * p.cv * ref) / p.leverage;
      if (need > available()) throw reject(400, 'insufficient_margin', { required: need, available: available() });
    }
    const role = owner.kind === 'manual' ? 'manual' : (planKeyOfClientId(cid) ? roleOfClientId(cid) : (b.reduce_only ? 'reduce' : 'open'));
    const ord = newOrder(p, {
      size, side: b.side, order_type: type, limit_price: limit, stop_order_type: stopType, stop_price: stopType ? b.stop_price : null,
      stop_trigger_method: b.stop_trigger_method, reduce_only: !!b.reduce_only, client_order_id: cid, time_in_force: b.time_in_force,
      bracket_stop_loss_price: sl, bracket_take_profit_price: tp, bracket_stop_trigger_method: b.bracket_stop_trigger_method,
    }, owner, role);
    if (cid != null) byClientId.set(cid, ord.id);
    say(`order ${ord.id} ${role} ${owner.key} ${b.side} ${size} ${p.symbol} ${type}${limit != null ? ` @ ${limit}` : ''}${b.reduce_only ? ' RO' : ''}${sl ? ` SL ${sl}` : ''}${tp ? ` TP ${tp}` : ''}${cid ? ` [${cid}]` : ''}`);
    if (stopType) { setState(ord, 'pending'); return ord; }
    if (type === 'market_order') executeMarket(ord, p, thin);
    else executeLimitSubmit(ord, p);
    return ord;
  }

  function margins() {
    let position = 0;
    let order = 0;
    for (const p of plist) {
      if (p.pos.size) position += (Math.abs(p.pos.size) * p.pos.entry * p.cv) / p.leverage;
      for (const o of activeOn(p)) if (!o.reduce_only && !o.close_on_trigger && !o.stop_order_type) order += (o.unfilled_size * (Number(o.limit_price) || p.mark) * p.cv) / p.leverage;
    }
    return { position, order };
  }
  const unrealizedOf = (p, size = p.pos.size, entry = p.pos.entry) => (size ? (p.mark - entry) * size * p.cv : 0);
  function available() {
    const m = margins();
    const upnl = plist.reduce((a, p) => a + Math.min(0, unrealizedOf(p)), 0);
    return Math.max(0, wallet.balance + upnl - m.position - m.order);
  }

  // ---------------------------------------------------------------- REST handlers
  const snapAt = (p, t) => {
    for (let i = p.hist.length - 1; i >= 0; i--) if (p.hist[i].t <= t) return p.hist[i];
    return p.hist[0];
  };
  function positionRow(p, s) {
    return {
      user_id: 1, product_id: p.productId, product_symbol: p.symbol, size: s.size,
      entry_price: s.size ? String(roundToTick(s.entry, p.tick / 100)) : null,
      margin: String(r8((Math.abs(s.size) * s.entry * p.cv) / p.leverage)),
      liquidation_price: s.size ? String(roundToTick(s.entry * (1 - Math.sign(s.size) / p.leverage), p.tick)) : null,
      unrealized_pnl: String(r8(unrealizedOf(p, s.size, s.entry))), realized_pnl: '0', commission: '0',
    };
  }
  function lagFor(fault) {
    if (fault !== 'stale' && fault !== 'stale_rt') return 0;
    stats.lagged++;
    return frng.float(o0.lagMs[0], o0.lagMs[1]);
  }
  function marginedRows(fault) {
    const lag = lagFor(fault);
    const rows = [];
    for (const p of plist) {
      const s = lag ? snapAt(p, clock.t - lag) : p.pos;
      if (lag && s.size !== p.pos.size) stats.staleEffective++;
      if (s.size !== 0) rows.push(positionRow(p, s));
    }
    if (fault === 'dup_rows' && rows.length) rows.push({ ...rows[frng.int(0, rows.length - 1)] });
    if (fault === 'dup_zero') { const p = plist[frng.int(0, plist.length - 1)]; rows.push(positionRow(p, { size: 0, entry: 0 })); }
    if (fault === 'malformed') rows.push({ product_symbol: plist[frng.int(0, plist.length - 1)].symbol, size: null });
    return rows;
  }
  function singlePosition(q, fault) {
    const p = productOf(q || {});
    if (!p) throw reject(400, 'invalid_product');
    const lag = lagFor(fault);
    const s = lag ? snapAt(p, clock.t - lag) : p.pos;
    if (lag && s.size !== p.pos.size) stats.staleEffective++;
    return { product_id: p.productId, product_symbol: p.symbol, size: s.size, entry_price: s.size ? String(roundToTick(s.entry, p.tick / 100)) : null };
  }
  function paginate(rows, q, defSize, prefix, idOf) {
    const size = Math.max(1, Math.min(1000, Number(q.page_size) || defSize));
    let start = 0;
    if (q.after != null && q.after !== '') {
      const m = new RegExp(`^${prefix}(\\d+)$`).exec(String(q.after));
      if (!m) throw reject(400, 'invalid_cursor');
      const cut = Number(m[1]);
      start = rows.findIndex((r) => idOf(r) < cut);
      if (start < 0) start = rows.length;
    }
    const page = rows.slice(start, start + size);
    const more = start + size < rows.length;
    return { result: page, meta: { after: more && page.length ? `${prefix}${idOf(page[page.length - 1])}` : null, before: null } };
  }
  const idsFilter = (q) => (q.product_ids != null && q.product_ids !== '' ? new Set(String(q.product_ids).split(',').map(Number)) : null);
  function listOrders(q) {
    const states = new Set(String(q.states || q.state || 'open,pending').split(','));
    const ids = idsFilter(q);
    const rows = [...orders.values()].filter((o) => states.has(o.state) && (!ids || ids.has(o.product_id))).sort((a, b) => b.id - a.id);
    const out = paginate(rows, q, o0.ordersPageSize, 'o', (o) => o.id);
    out.result = out.result.map(pub);
    return out;
  }
  function listFills(q) {
    const ids = idsFilter(q);
    const from = q.start_time != null ? Number(q.start_time) / 1000 : -Infinity;
    const to = q.end_time != null ? Number(q.end_time) / 1000 : Infinity;
    const rows = fills.filter((f) => (!ids || ids.has(f.product_id)) && f._t >= from && f._t <= to).sort((a, b) => b.id - a.id);
    const out = paginate(rows, q, o0.fillsPageSize, 'f', (f) => f.id);
    out.result = out.result.map((f) => { const x = {}; for (const [k, v] of Object.entries(f)) if (k[0] !== '_') x[k] = v; return x; });
    return out;
  }
  function walletRows() {
    const m = margins();
    return [
      { asset_id: 1, asset_symbol: 'BTC', balance: '0', available_balance: '0', order_margin: '0', position_margin: '0', commission: '0' },
      { asset_id: 14, asset_symbol: 'USD', balance: String(r8(wallet.balance)), available_balance: String(r8(available())), order_margin: String(r8(m.order)), position_margin: String(r8(m.position)), commission: '0', blocked_margin: '0' },
    ];
  }
  const markStr = (p) => String(Number(p.mark.toFixed(decimalsOf(p.tick) + 2)));
  function tickerRow(p) {
    const book = bookOf(p);
    return {
      symbol: p.symbol, product_id: p.productId, contract_type: 'perpetual_futures', mark_price: markStr(p), close: String(p.last), spot_price: markStr(p),
      quotes: { best_bid: String(p.bid), best_ask: String(p.ask), bid_size: String(book.buy[0].size), ask_size: String(book.sell[0].size) },
      product_trading_status: p.status, oi_reduce_only_mode: p.reduceOnlyMode, timestamp: clock.t * 1000,
    };
  }
  function l2(symbol, q) {
    const p = bySymbol(symbol);
    if (!p) throw reject(404, 'invalid_product');
    const book = bookOf(p);
    const depth = Math.max(1, Number(q.depth) || 15);
    const side = (levels) => { let cum = 0; return levels.slice(0, depth).filter((l) => l.size > l.used).map((l) => { cum += l.size - l.used; return { price: String(l.price), size: l.size - l.used, depth: String(cum) }; }); };
    return { symbol: p.symbol, buy: side(book.buy), sell: side(book.sell), last_updated_at: clock.t * 1000 };
  }
  function byClient(cid) {
    const id = byClientId.get(cid);
    // opts.clientLookup = 'open': the direct lookup only knows live orders; finished ones are only in
    // /v2/orders/history (Delta's documentation does not say which; both are simulated).
    if (id == null || (o0.clientLookup === 'open' && !ACTIVE.has(orders.get(id).state))) throw reject(404, 'order_not_found');
    return orders.get(id);
  }
  function listHistory(q) {
    const ids = idsFilter(q);
    const from = q.start_time != null ? Number(q.start_time) / 1000 : -Infinity;
    const to = q.end_time != null ? Number(q.end_time) / 1000 : Infinity;
    const rows = [...orders.values()].filter((o) => !ACTIVE.has(o.state) && (!ids || ids.has(o.product_id)) && o._t >= from && o._t <= to).sort((a, b) => b.id - a.id);
    const out = paginate(rows, q, 50, 'h', (o) => o.id);
    out.result = out.result.map(pub);
    return out;
  }
  function placePositionBracket(b) {
    const p = productOf(b);
    if (!p) throw reject(400, 'invalid_product');
    if (p.pos.size === 0) throw reject(400, 'no_position_for_bracket_order');
    const dir = Math.sign(p.pos.size);
    const side = dir > 0 ? 'sell' : 'buy';
    const legs = [['sl', b.stop_loss_order, 'stop_loss_order'], ['tp', b.take_profit_order, 'take_profit_order']].filter(([, spec]) => spec);
    if (!legs.length) throw reject(400, 'bad_schema');
    const trig = b.bracket_stop_trigger_method || 'mark_price';
    const ref = trig === 'last_traded_price' ? p.last : p.mark;
    for (const [leg, spec] of legs) {
      const sp = Number(spec.stop_price);
      if (!(sp > 0) || !onTick(sp, p.tick)) throw reject(400, 'invalid_stop_price');
      if (leg === 'sl' ? (sp - ref) * dir >= 0 : (sp - ref) * dir <= 0) throw reject(400, 'immediate_execution_stop_order', { stop_price: sp, mark: ref });
    }
    const owner = { kind: 'artha', key: holderKey(p), via: 'position' };
    const manualQty = (p.buckets.get('manual') || { qty: 0 }).qty;
    if (manualQty !== 0) violation('b', `ARTHA placed a position-level bracket on ${p.symbol} while the user holds ${manualQty} manual contracts there (it closes the whole position)`, { plan: owner.key, symbol: p.symbol });
    let first = null;
    for (const [leg, spec, type] of legs) {
      const old = p.posBracket[leg] != null ? orders.get(p.posBracket[leg]) : null;
      if (old) cancelOrder(old, 'replaced');
      const ord = newOrder(p, {
        size: Math.abs(p.pos.size), side, order_type: spec.order_type || 'market_order', limit_price: spec.limit_price != null ? Number(spec.limit_price) : null,
        stop_order_type: type, stop_price: spec.stop_price, stop_trigger_method: trig, reduce_only: true, close_on_trigger: true, bracket_order: true,
      }, owner, leg === 'sl' ? 'pos_sl' : 'pos_tp');
      setState(ord, 'pending');
      p.posBracket[leg] = ord.id;
      first = first || ord;
      say(`position bracket ${leg} ${ord.id} ${p.symbol} ${side} @ ${spec.stop_price} (${owner.key})`);
    }
    return first;
  }
  function editBracket(b) {
    if (b.id == null || b.id === '') throw reject(400, 'bad_schema');
    const o = orders.get(Number(b.id));
    if (!o) throw reject(400, 'open_order_not_found');
    const p = products.get(o.product_id);
    if (o._owner.kind !== 'artha') violation('b', `ARTHA edited the bracket of the user's order ${o.id} on ${p.symbol}`, { symbol: p.symbol });
    const sl = b.bracket_stop_loss_price != null && b.bracket_stop_loss_price !== '' ? Number(b.bracket_stop_loss_price) : null;
    const tp = b.bracket_take_profit_price != null && b.bracket_take_profit_price !== '' ? Number(b.bracket_take_profit_price) : null;
    for (const v of [sl, tp]) if (v != null && (!(v > 0) || !onTick(v, p.tick))) throw reject(400, 'invalid_bracket_order');
    const legs = ['sl', 'tp'].map((k) => (o._children[k] != null ? orders.get(o._children[k]) : null)).filter((c) => c && ACTIVE.has(c.state));
    const parentOpen = ACTIVE.has(o.state);
    if (!parentOpen && (o0.bracketEditAfterFill !== 'edit' || !legs.length)) throw reject(400, 'open_order_not_found');
    if (!o.bracket_stop_loss_price && !o.bracket_take_profit_price && !legs.length) throw reject(400, 'open_order_not_found');
    const dir = sideSign(o.side);
    const ref = parentOpen && !filledOf(o) ? (Number(o.limit_price) || (o.side === 'buy' ? p.ask : p.bid)) : p.mark;
    if (sl != null && (sl - ref) * dir >= 0) throw reject(400, filledOf(o) ? 'immediate_execution_stop_order' : 'invalid_bracket_order');
    if (tp != null && (tp - ref) * dir <= 0) throw reject(400, filledOf(o) ? 'immediate_execution_stop_order' : 'invalid_bracket_order');
    if (sl != null) o.bracket_stop_loss_price = String(sl);
    if (tp != null) o.bracket_take_profit_price = String(tp);
    if (b.bracket_stop_trigger_method) o.bracket_stop_trigger_method = b.bracket_stop_trigger_method;
    for (const c of legs) {
      if (c._role === 'sl_child' && sl != null) c.stop_price = String(sl);
      if (c._role === 'tp_child' && tp != null) c.stop_price = String(tp);
    }
    say(`edit bracket ${o.id}: SL ${sl ?? '-'} TP ${tp ?? '-'}`);
    return o;
  }
  function editOrder(b) {
    const o = orders.get(Number(b.id));
    if (!o || !ACTIVE.has(o.state)) throw reject(400, 'open_order_not_found');
    const p = products.get(o.product_id);
    if (o._owner.kind !== 'artha') violation('b', `ARTHA edited the user's order ${o.id} on ${p.symbol}`, { symbol: p.symbol });
    if (b.stop_price != null) {
      const sp = Number(b.stop_price);
      if (!(sp > 0) || !onTick(sp, p.tick)) throw reject(400, 'invalid_stop_price');
      if (o.state === 'pending' && o.stop_order_type) {
        const ref = o.stop_trigger_method === 'last_traded_price' ? p.last : p.mark;
        const tp = o.stop_order_type === 'take_profit_order';
        const wouldFire = tp ? (o.side === 'sell' ? ref >= sp : ref <= sp) : (o.side === 'sell' ? ref <= sp : ref >= sp);
        if (wouldFire) throw reject(400, 'immediate_execution_stop_order', { stop_price: sp, mark: ref });
      }
      o.stop_price = String(sp);
    }
    if (b.limit_price != null) {
      const lp = Number(b.limit_price);
      if (!(lp > 0) || !onTick(lp, p.tick)) throw reject(400, 'invalid_limit_price');
      o.limit_price = String(lp);
    }
    if (b.size != null) {
      const s = Number(b.size);
      if (!Number.isInteger(s) || s < filledOf(o) + 1) throw reject(400, 'invalid_size');
      o.unfilled_size = s - filledOf(o);
      o.size = s;
    }
    return o;
  }
  function cancelViaApi(b) {
    const o = b.id != null ? orders.get(Number(b.id)) : (b.client_order_id != null ? orders.get(byClientId.get(String(b.client_order_id))) : null);
    if (!o || !ACTIVE.has(o.state)) throw reject(400, 'open_order_not_found');
    if (b.product_id != null && Number(b.product_id) !== o.product_id) throw reject(400, 'open_order_not_found');
    if (o._owner.kind !== 'artha') violation('b', `ARTHA cancelled the user's ${o.product_symbol} order ${o.id}`, { symbol: o.product_symbol, orderId: o.id });
    cancelOrder(o, 'cancelled_by_api');
    return o;
  }
  function setLeverage(pid, b) {
    const p = products.get(pid);
    if (!p) throw reject(400, 'invalid_product');
    const lev = Number(b.leverage);
    if (!(lev >= 1 && lev <= p.maxLeverage)) throw reject(400, 'invalid_leverage');
    p.leverage = lev;
    return { leverage: lev, order_margin: '0', product_id: pid };
  }

  function handle(method, path, q, b, fault) {
    let m;
    if (method === 'GET') {
      if (path === '/v2/positions/margined') return { result: marginedRows(fault) };
      if (path === '/v2/positions') return { result: singlePosition(q, fault) };
      if (path === '/v2/orders') return listOrders(q);
      if (path === '/v2/orders/history') return listHistory(q);
      if (path.startsWith('/v2/orders/client_order_id/')) return { result: pub(byClient(decodeURIComponent(path.slice('/v2/orders/client_order_id/'.length)))) };
      if ((m = /^\/v2\/orders\/(\d+)$/.exec(path))) { const o = orders.get(Number(m[1])); if (!o) throw reject(404, 'order_not_found'); return { result: pub(o) }; }
      if (path === '/v2/wallet/balances') return { result: walletRows() };
      if (path === '/v2/fills') return listFills(q);
      if (path === '/v2/tickers') return { result: plist.map(tickerRow) };
      if ((m = /^\/v2\/tickers\/([A-Z0-9]+)$/.exec(path))) { const p = bySymbol(m[1]); if (!p) throw reject(404, 'invalid_product'); return { result: tickerRow(p) }; }
      if ((m = /^\/v2\/l2orderbook\/([A-Z0-9]+)$/.exec(path))) return { result: l2(m[1], q) };
      if (path === '/v2/products') return { result: plist.map((p) => ({ id: p.productId, symbol: p.symbol, contract_value: String(p.cv), tick_size: String(p.tick), contract_type: 'perpetual_futures' })) };
      if (path === '/v2/history/candles') return { result: [] };
      throw reject(404, 'unknown_route_in_fake');
    }
    if (method === 'POST') {
      if (path === '/v2/orders') { const p = productOf(b || {}); const thin = !!(fault === 'thin_book'); return { result: pub(placeOrder(b, apiOwner(p || plist[0], b && b.client_order_id), { thin })) }; }
      if (path === '/v2/orders/bracket') return { result: pub(placePositionBracket(b)) };
      if ((m = /^\/v2\/products\/(\d+)\/orders\/leverage$/.exec(path))) return { result: setLeverage(Number(m[1]), b) };
    }
    if (method === 'PUT') {
      if (path === '/v2/orders/bracket') return { result: pub(editBracket(b)) };
      if (path === '/v2/orders') return { result: pub(editOrder(b)) };
    }
    if (method === 'DELETE' && path === '/v2/orders') return { result: pub(cancelViaApi(b)) };
    if (/all|batch/.test(path)) violation('b', `ARTHA called the account-wide endpoint ${method} ${path}`, {});
    throw reject(404, 'unknown_route_in_fake');
  }

  // ---------------------------------------------------------------- faults
  const queued = [];
  function scopeHit(scope, method, path, b) {
    const write = method !== 'GET';
    switch (scope) {
      case 'all': return true;
      case 'write': return write;
      case 'read': return !write;
      case 'positions': return !write && (path === '/v2/positions' || path === '/v2/positions/margined');
      case 'position_rt': return !write && path === '/v2/positions';
      case 'margined': return !write && path === '/v2/positions/margined';
      case 'market_order': return method === 'POST' && path === '/v2/orders' && b && b.order_type === 'market_order';
      default: return false;
    }
  }
  function decideFault(method, path, b) {
    for (let i = 0; i < queued.length; i++) {
      const f = queued[i];
      if (f.method && f.method !== method) continue;
      if (f.path && !(f.path instanceof RegExp ? f.path.test(path) : f.path === path)) continue;
      if (f.match && !f.match(method, path, b)) continue;
      if (f.skip > 0) { f.skip--; continue; }
      if (--f.times <= 0) queued.splice(i, 1);
      return f.kind;
    }
    const scale = o0.faultScale;
    if (!(scale > 0)) return null;
    for (const [kind, rate] of Object.entries(o0.faults)) {
      if (!(rate > 0) || !FAULTS[kind] || !scopeHit(FAULTS[kind].scope, method, path, b)) continue;
      if (typeof o0.faultFilter === 'function' && !o0.faultFilter(kind, method, path, b)) continue;
      if (frng.chance(rate * scale)) return kind;
    }
    return null;
  }
  function faultError(kind, method, path) {
    let e;
    switch (kind) {
      case 'lost': case 'timeout_after': case 'get_timeout': e = timeoutError(method, path); break;
      case 'net_before': case 'get_net': e = networkError(method, path); break;
      case 'gw_before': case 'gw_after': case 'get_5xx': { const status = frng.pick([502, 503, 504]); e = httpError(method, path, status, { text: status === 502 ? '<html>Bad Gateway</html>' : status === 503 ? 'Service Unavailable' : '<html>Gateway Time-out</html>' }); break; }
      case 'rate_limit': e = httpError(method, path, 429, { text: 'Too Many Requests' }); break;
      case 'empty_after': e = emptyBodyError(method, path); break;
      default: throw new Error(`fake-delta: no error shape for fault ${kind}`);
    }
    e.chaos = { kind, executed: !!(FAULTS[kind] && FAULTS[kind].executed), method, path };
    return e;
  }

  /** One authenticated (or public) REST call: log → maybe race → maybe fault → model → maybe fault. */
  function api(method, path, query, body, page) {
    const call = { seq: calls.length + 1, t: clock.t, method, path, query: clone(query) || null, body: clone(body) || null, fault: null, race: false, outcome: null };
    calls.push(call);
    const routeKey = `${method} ${path.replace(/\/\d+(\/|$)/g, '/:id$1').replace(/client_order_id\/.*/, 'client_order_id/:cid').replace(/(tickers|l2orderbook)\/[A-Z0-9]+/, '$1/:sym')}`;
    bump(stats.calls, routeKey);
    if (typeof o0.onCall === 'function') o0.onCall(method, path, query, body); // e.g. the user trading at the same moment
    if (o0.raceProb > 0 && frng.chance(o0.raceProb)) { call.race = true; microStep(); }
    const fault = decideFault(method, path, body);
    call.fault = fault;
    if (fault) bump(stats.faults, fault);
    if (fault && THROW_BEFORE.has(fault)) {
      call.outcome = 'fault';
      say(`API ${method} ${path} ✗ ${fault} (not executed)`);
      throw faultError(fault, method, path);
    }
    let res;
    let rejection = null;
    try {
      res = handle(method, path, query || {}, body || {}, fault);
    } catch (e) {
      if (!e || !e.__reject) { if (e) e.fakeDeltaBug = true; throw e; }
      rejection = e;
    }
    call.outcome = rejection ? `reject:${rejection.code}` : 'ok';
    if (!rejection && path === '/v2/fills' && res && Array.isArray(res.result)) call.fillIds = res.result.map((f) => f.id); // what the caller saw
    if (rejection) bump(stats.rejects, rejection.code);
    if (method !== 'GET' || rejection) say(`API ${method} ${path} → ${call.outcome}${fault ? ` then ${fault}` : ''}`);
    if (fault && THROW_AFTER.has(fault)) throw faultError(fault, method, path);
    if (fault === 'get_empty') return page ? { result: null, meta: {} } : null;
    if (rejection) {
      const e = httpError(method, path, rejection.status, { code: rejection.code });
      e.context = rejection.context;
      e.chaos = { kind: 'reject', code: rejection.code, method, path };
      throw e;
    }
    const out = clone(res);
    return page ? { result: out.result, meta: out.meta || {} } : out.result;
  }

  // ---------------------------------------------------------------- the user, acting on Delta directly
  function manualOrder(asset, b) {
    const p = byAsset(asset);
    try {
      const ord = placeOrder({ product_id: p.productId, client_order_id: `man${++manualSeq}`, ...b }, MANUAL);
      bump(stats.manual, b.reduce_only ? 'reduce' : b.order_type === 'limit_order' ? 'limit' : 'market');
      return pub(ord);
    } catch (e) {
      if (e && e.__reject) { bump(stats.manual, `rejected:${e.code}`); return null; }
      throw e;
    }
  }
  const manual = {
    market: (asset, side, size) => manualOrder(asset, { side, size, order_type: 'market_order' }),
    limit: (asset, side, size, price) => manualOrder(asset, { side, size, order_type: 'limit_order', limit_price: String(roundToTick(price, byAsset(asset).tick)), time_in_force: 'gtc' }),
    stop: (asset, side, size, stopPrice) => manualOrder(asset, { side, size, order_type: 'market_order', stop_order_type: 'stop_loss_order', stop_price: String(roundToTick(stopPrice, byAsset(asset).tick)), reduce_only: true }),
    /** "Close position" on Delta's UI: a reduce-only market order for the whole net position. */
    closePosition(asset) {
      const p = byAsset(asset);
      if (!p.pos.size) return null;
      return manualOrder(asset, { side: p.pos.size > 0 ? 'sell' : 'buy', size: Math.abs(p.pos.size), order_type: 'market_order', reduce_only: true });
    },
    /** The user cancels any order on Delta's UI (including ARTHA's stop). */
    cancel(id) {
      const o = orders.get(Number(id));
      if (!o || !ACTIVE.has(o.state)) return false;
      bump(stats.manual, o._owner.kind === 'artha' ? `cancel_artha_${o._role}` : 'cancel_own');
      return cancelOrder(o, 'cancelled_by_user_ui');
    },
  };

  // ---------------------------------------------------------------- truth for the invariants
  const internal = (o) => ({ ...pub(o), owner: o._owner.key, ownerKind: o._owner.kind, role: o._role, triggered: o._triggered });
  const truth = {
    plan(planId) {
      const key = planKey(planId);
      const out = { key, qty: 0, avg: 0, realized: 0, commission: 0, pnl: 0, externalClose: 0, fills: [], symbol: null, productId: null, firstFillT: null, lastFillT: null };
      for (const p of plist) {
        const b = p.buckets.get(key);
        if (!b) continue;
        out.qty += b.qty; out.avg = b.avg || out.avg; out.realized += b.realized; out.commission += b.commission; out.externalClose += b.externalClose;
        out.fills.push(...b.fills); out.symbol = p.symbol; out.productId = p.productId;
        out.firstFillT = out.firstFillT == null ? b.firstFillT : Math.min(out.firstFillT, b.firstFillT);
        out.lastFillT = Math.max(out.lastFillT || 0, b.lastFillT || 0);
      }
      out.pnl = out.realized - out.commission;
      return out;
    },
    bucketsOn(asset) { const p = byAsset(asset); return [...p.buckets.values()].map((b) => ({ ...b, fills: b.fills.length })); },
    manualQty: (asset) => (byAsset(asset).buckets.get('manual') || { qty: 0 }).qty,
    arthaQty: (asset) => [...byAsset(asset).buckets.values()].filter((b) => b.key !== 'manual').reduce((a, b) => a + b.qty, 0),
    netQty: (asset) => byAsset(asset).pos.size,
    position: (asset) => ({ ...byAsset(asset).pos }),
    mark: (asset) => byAsset(asset).mark,
    quote: (asset) => { const p = byAsset(asset); return { bid: p.bid, ask: p.ask, mark: p.mark, last: p.last }; },
    orders: (filter = {}) => (filter.planId ? (byOwner.get(planKey(filter.planId)) || []) : [...orders.values()])
      .filter((o) => (!filter.planId || o._owner.key === planKey(filter.planId)) && (!filter.asset || o.product_id === byAsset(filter.asset).productId)
        && (!filter.active || ACTIVE.has(o.state)) && (!filter.role || o._role === filter.role) && (!filter.kind || o._owner.kind === filter.kind))
      .map(internal),
    order: (id) => (orders.get(Number(id)) ? internal(orders.get(Number(id))) : null),
    /** Contracts of a `dir` (+1 long / −1 short) position covered by resting stop-loss orders. */
    protection(asset, dir) {
      const p = byAsset(asset);
      const net = Math.abs(p.pos.size);
      let covered = 0;
      const stops = [];
      for (const o of activeOn(p)) {
        if (o.state !== 'pending' || o.stop_order_type !== 'stop_loss_order' || sideSign(o.side) === dir) continue;
        const eff = o.close_on_trigger ? net : Math.min(o.unfilled_size, net);
        covered += eff;
        stops.push({ id: o.id, role: o._role, stop: Number(o.stop_price), size: eff, owner: o._owner.key });
      }
      return { covered, stops };
    },
    fills: (filter = {}) => fills.filter((f) => (!filter.asset || f.product_id === byAsset(filter.asset).productId) && (filter.from == null || f._t >= filter.from) && (filter.to == null || f._t <= filter.to)),
    wallet: () => ({ balance: wallet.balance, available: available() }),
  };

  // ---------------------------------------------------------------- the client object
  const ex = {
    env: o0.env,
    authed: true,
    get: async (path, query) => api('GET', path, query, null, false),
    getPage: async (path, query) => api('GET', path, query, null, true),
    publicGet: async (path, query) => api('GET', path, query, null, false),
    post: async (path, body) => api('POST', path, null, body, false),
    put: async (path, body) => api('PUT', path, null, body, false),
    del: async (path, body) => api('DELETE', path, null, body, false),
    async tickers() {
      const rows = await ex.publicGet('/v2/tickers', { contract_types: 'perpetual_futures' });
      const out = {};
      for (const m of Object.values(MARKETS)) { const r = (rows || []).find((x) => x.symbol === m.symbol); if (r) out[m.asset] = r; }
      return out;
    },
    async candles() { return []; },
    async optionChain() { return []; },
    async refreshProducts() {
      for (const m of Object.values(MARKETS)) m.verifiedEnv = o0.env;
      return MARKETS;
    },
    async clockSkew() { return { skewMs: o0.skewMs, rttMs: 20, uncertaintyMs: 10, source: 'request-in-time' }; },

    // ---- simulator controls
    clock,
    options: o0,
    stats,
    calls,
    truth,
    manual,
    /** Advance the market by `ms` (sub-steps of opts.subStepMs): prices move, resting and stop orders fire. */
    step: (ms) => advance(ms),
    /** Gap the mark price by `pct` (e.g. -0.03) and let orders react. */
    jump(asset, pct) { const p = byAsset(asset); p.mark *= 1 + pct; quote(p); processProduct(p); say(`JUMP ${asset} ${(pct * 100).toFixed(2)}% → ${p.mark.toFixed(4)}`); },
    setMark(asset, price) { const p = byAsset(asset); p.mark = price; quote(p); processProduct(p); },
    /** Force a maker fill of `qty` contracts of a resting limit order at its limit price (deterministic repros). */
    fillResting(id, qty) {
      const o = orders.get(Number(id));
      if (!o || o.state !== 'open' || o.order_type !== 'limit_order') throw new Error(`fake-delta: order ${id} is not a resting limit order`);
      applyFill(o, Math.min(qty, o.unfilled_size), Number(o.limit_price), 'maker');
      return pub(o);
    },
    setMarket(asset, patch) { Object.assign(byAsset(asset), patch); quote(byAsset(asset)); },
    registerPlan(planId, asset) { registered.set(planKey(planId), { id: planId, asset, at: clock.t }); },
    planIdOfKey: (key) => (registered.get(key) || {}).id || null,
    queueFault(spec) { queued.push({ times: 1, skip: 0, ...spec }); },
    setFaults(faults, scale = o0.faultScale) { o0.faults = { ...faults }; o0.faultScale = scale; },
    setFaultScale(scale) { o0.faultScale = scale; },
    setRace(p) { o0.raceProb = p; },
    /** Hook called before every API call is handled: fn(method, path, query, body). */
    setOnCall(fn) { o0.onCall = fn; },
    drainViolations() { return violations.splice(0); },
    callSeq: () => calls.length,
    callsSince: (seq) => calls.slice(seq),
    /** Internal consistency check of the model itself (positions vs ledger vs fills). Throws on mismatch. */
    selfCheck() {
      for (const p of plist) {
        const sum = [...p.buckets.values()].reduce((a, b) => a + b.qty, 0);
        if (sum !== p.pos.size) throw new Error(`fake-delta: ${p.symbol} ledger ${sum} != position ${p.pos.size}`);
        const signed = fills.filter((f) => f.product_id === p.productId).reduce((a, f) => a + sideSign(f.side) * f.size, 0);
        if (signed !== p.pos.size) throw new Error(`fake-delta: ${p.symbol} fills ${signed} != position ${p.pos.size}`);
        for (const b of p.buckets.values()) if (b.qty !== 0 && Math.sign(b.qty) !== Math.sign(p.pos.size)) throw new Error(`fake-delta: ${p.symbol} bucket ${b.key} has the wrong sign`);
      }
      for (const o of orders.values()) {
        if (ACTIVE.has(o.state) !== products.get(o.product_id).active.has(o)) throw new Error(`fake-delta: order ${o.id} active-set out of sync (${o.state})`);
        if (o.unfilled_size < 0 || o.unfilled_size > o.size) throw new Error(`fake-delta: order ${o.id} sizes ${o.size}/${o.unfilled_size}`);
        if (o.reduce_only && ACTIVE.has(o.state)) {
          const p = products.get(o.product_id);
          if (o.state === 'open' && !reducible(p, o.side)) throw new Error(`fake-delta: reduce-only order ${o.id} open without a position to reduce`);
        }
      }
      return true;
    },
  };
  return ex;
}
