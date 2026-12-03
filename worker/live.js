// Live execution on Delta Exchange: maps engine actions to real orders.
// Entry orders carry an exchange-side bracket (stop loss + final target), so protection
// stays in place even if this worker goes offline. Intermediate targets are reduce-only limits.
// Realized P&L comes from Delta's own fills (price, size, commission) once a position closes.
//
// Safety model (see docs/LIVE_TRADING_READINESS_AUDIT.md):
//  * Ambiguous writes: any order request that may have reached Delta without a confirmed
//    response (timeout, network reset, 5xx, empty body) is reconciled by its deterministic
//    client order id. It is never blindly retried.
//  * One product, one owner: ARTHA only acts on the contracts its own plan can account for.
//    Reconciliation locks when an exchange position cannot be attributed to exactly one plan
//    (several plans, opposite side, duplicate rows, or more contracts than the plan owns).
//  * Idempotent cancellation: an order Delta no longer has open is treated as gone, so a
//    bracket that already closed the position can never lock live trading permanently.
//  * Close intents are persisted before submission and resolved here from Delta's own order
//    record; a close that Delta never received is released after a grace period.
import { MARKETS, roundToTick } from '../public/trade/js/core/markets.js';
import { mergeRisk, entryRef } from '../public/trade/js/core/risk.js';

/** A close request with no matching Delta order is released after this long. */
export const CLOSE_INTENT_GRACE_MS = 60000;
/** An entry with an unknown outcome is only declared "not received" after this long. */
export const ENTRY_UNKNOWN_GRACE_MS = 120000;
/** Re-placing a missing exchange stop is attempted at most this often per plan. */
export const PROTECT_RETRY_MS = 30000;
/**
 * Delta rejects signed requests whose timestamp is more than 5 s old (SignatureExpired), so a drifting
 * server clock would lock the worker out of its own positions. Live entries pause beyond this skew.
 */
export const MAX_CLOCK_SKEW_MS = 2000;
const MAX_FILL_PAGES = 20;
const MAX_ORDER_PAGES = 10;
const MAX_HISTORY_PAGES = 10;
/**
 * A position change seen within this long after a plan opened is re-checked on the next sync before
 * ARTHA acts on it (finalizing as flat, booking a target fill).
 */
export const POSITION_SETTLE_MS = 15000;
/** Fills are read from this long before the plan's own entry was sent (clock skew margin). */
export const FILL_WINDOW_MARGIN_MS = 5000;
/**
 * A closed position whose fills cannot be read is kept open (P&L pending) and retried for this long;
 * then it is closed with a conservative estimate (exit at the stop) so the daily-loss limit sees it.
 */
export const PNL_PENDING_MAX_MS = 10 * 60000;
const NOTICE_EVERY_MS = 10 * 60000;

const opposite = (side) => (side === 'long' ? 'sell' : 'buy');
const dirOf = (side) => (side === 'long' ? 1 : -1);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const finite = (v) => v != null && v !== '' && Number.isFinite(Number(v));
const reasonKey = (reason) => String(reason || 'manual_close').toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_+|_+$/g, '') || 'manual_close';

/**
 * Deterministic client order id (Delta allows at most 32 characters). Versions 0/1 keep the
 * original id so orders submitted by earlier worker versions still reconcile; later versions
 * get a suffix so a replacement order never reuses the id of an older one.
 */
export function clientOrderId(planId, tag, version = 0) {
  const v = Math.floor(Number(version) || 0);
  return `ar${String(planId).replace(/-/g, '').slice(0, 14)}${tag}${v > 1 ? `v${v}` : ''}`.slice(0, 32);
}

const AMBIGUOUS_TEXT = /timed out|timeout|may have accepted|fetch failed|network|ECONNRESET|ECONNABORTED|EPIPE|EAI_AGAIN|socket hang up|other side closed|UND_ERR|aborted|empty or non-JSON/i;

/**
 * True when a failed write may still have been executed by Delta. Definite exchange
 * rejections (4xx with an error code) and rate limiting (429) are not ambiguous.
 */
export function isAmbiguousError(e) {
  if (!e) return false;
  if (e.ambiguous === true) return true;
  if (e.ambiguous === false) return false;
  if (e.code === 'ETIMEDOUT') return true;
  const status = Number(e.status);
  if (status === 429) return false;
  if (status >= 500 || status === 408) return true;
  if (status >= 400 && status < 500) return false;
  return AMBIGUOUS_TEXT.test(String(e.message || ''));
}

// Delta's own "no such (open) order" error codes, word-bounded so transport failures such as ENOTFOUND
// (DNS) never match. Only the exchange's JSON error code counts: a bare HTTP 404 from a CDN, a proxy or a
// wrong path proves nothing about an order (treating it as "gone" could orphan a resting order).
const NOT_FOUND_CODE = /(^|[^a-z0-9])(open_order_not_found|order_not_found|not_found|no_such_order|order_does_not_exist)([^a-z0-9]|$)/i;
/** True when Delta definitely says the order does not exist (or is no longer open). */
export function isNotFoundError(e) {
  if (!e || isAmbiguousError(e)) return false;
  if (e.status === 0) return false; // transport failure: Delta never answered
  return NOT_FOUND_CODE.test(String(e.code || ''));
}

/** A Delta timestamp (ISO string, or s/ms/µs since the epoch) as ISO, or null. */
function deltaIso(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  const ms = Number.isFinite(n) ? (n > 1e17 ? n / 1e6 : n > 1e14 ? n / 1e3 : n > 1e11 ? n : n * 1e3) : Date.parse(String(v));
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

/**
 * Is this open exchange order a stop-loss that protects a `side` position? Bracket stop-losses
 * (attached to the entry or placed on the position) carry stop_order_type "stop_loss_order"; a plain
 * reduce-only stop order on the closing side also counts.
 */
export function isProtectiveStop(order, side) {
  if (!order) return false;
  const state = String(order.state || 'open').toLowerCase();
  if (!['open', 'pending', 'untriggered'].includes(state)) return false;
  if (order.side && order.side !== opposite(side)) return false;
  const type = String(order.stop_order_type || '').toLowerCase();
  if (type === 'stop_loss_order' || type === 'trailing_stop_order') return true;
  return !!(order.stop_price != null && order.stop_price !== '' && (order.reduce_only || order.bracket_order) && type !== 'take_profit_order');
}

const validOrder = (o) => !!(o && o.id != null && finite(o.size) && finite(o.unfilled_size)
  && Number(o.size) >= 1 && Number(o.unfilled_size) >= 0 && Number(o.unfilled_size) <= Number(o.size));

/**
 * Contracts of an exchange position this plan can account for. Growth up to the entry size
 * (minus what the plan already closed) is the entry still filling; anything beyond that
 * belongs to someone else (a manual trade on the same market).
 */
export function ownedContracts(plan, absPosition) {
  const size = Math.floor(Number(plan.size_contracts) || 0);
  const reduced = (Array.isArray(plan.fills) ? plan.fills : [])
    .filter((f) => f && f.type !== 'entry' && f.type !== 'hedge')
    .reduce((a, f) => a + (Number(f.contracts) || 0), 0);
  const ceiling = Math.max(0, size - reduced);
  const tracked = Math.max(0, Math.floor(Number(plan.remaining) || 0));
  const limit = Math.max(tracked, ceiling);
  const abs = Math.max(0, Number(absPosition) || 0);
  return { owned: Math.min(abs, limit), limit, tracked, ceiling, excess: Math.max(0, abs - limit) };
}

export function createLive(delta, { log = console, now = () => new Date() } = {}) {
  const iso = () => now().toISOString();
  const nowMs = () => now().getTime();
  const cid = (plan, tag, version) => clientOrderId(plan.id, tag, version);
  const noticed = new Map();
  /** Rate-limits repeated warnings for an unchanged condition (sync runs every few seconds). */
  const notice = (key, every = NOTICE_EVERY_MS) => {
    const t = nowMs();
    const last = noticed.get(key);
    if (last != null && t - last < every) return false;
    noticed.set(key, t);
    return true;
  };
  let stopSeq = 0;
  // Exit orders (stop/target legs on the closing side) last seen for each open plan, so that a shrink of the
  // position can be attributed to a leg that filled between two syncs rather than to the net position.
  const seenLegs = new Map(); // planId -> Set(order id)
  const marketOf = (plan) => {
    const m = MARKETS[plan.asset];
    if (!m) throw new Error(`No market for ${plan.asset}`);
    return m;
  };

  async function ensureLeverage(m, lev) {
    // Never submit an entry if the exchange did not confirm the requested leverage.
    const res = await delta.post(`/v2/products/${m.productId}/orders/leverage`, { leverage: String(lev) });
    if (res && res.leverage != null && res.leverage !== '' && Number(res.leverage) !== Number(lev)) {
      throw new Error(`Delta set ${m.symbol} leverage to ${res.leverage}x instead of the requested ${lev}x; the entry was not sent`);
    }
  }

  /** Take-profit prices on the profit side of `ref` (others would fill at once as reduce-only orders). */
  const profitSide = (plan, ref) => (t) => Number(t) > 0 && (!(Number(ref) > 0) || (Number(t) - Number(ref)) * dirOf(plan.side) > 0);

  async function fetchFills(m, sinceMs, marginMs = 120000) {
    const query = { product_ids: String(m.productId), start_time: String(Math.max(0, Math.floor(sinceMs - marginMs)) * 1000), page_size: 50 };
    if (typeof delta.getPage !== 'function') {
      const rows = await delta.get('/v2/fills', query);
      if (rows != null && !Array.isArray(rows)) throw new Error('fills response is invalid');
      return rows || [];
    }
    const out = [];
    let after = null;
    for (let page = 0; page < MAX_FILL_PAGES; page++) {
      const res = await delta.getPage('/v2/fills', after ? { ...query, after } : query);
      const rows = res && res.result;
      if (rows != null && !Array.isArray(rows)) throw new Error('fills response is invalid');
      out.push(...(rows || []));
      after = res && res.meta && res.meta.after;
      if (!after || !(rows || []).length) return out;
    }
    throw new Error(`more than ${MAX_FILL_PAGES} pages of fills; using the local estimate`);
  }

  /**
   * Realized P&L of the position from Delta fills (reducing fills minus all commissions). Only fills from
   * this plan's own trade count: the window starts when its entry was sent (FILL_WINDOW_MARGIN_MS earlier
   * for clock skew), and fills of orders older than its entry order are skipped (Delta order ids increase
   * over time; the testnet conformance run checks this) — so the previous trade on the same market, which
   * may have closed seconds earlier, is never booked again. Returns null when no closing fill is visible
   * and { error } when the fills could not be read.
   */
  async function realizedFromFills(plan) {
    const m = MARKETS[plan.asset];
    const orders = plan.orders || {};
    const submitted = Date.parse(orders.entry_submitted_at || '');
    const since = Number.isFinite(submitted) ? submitted : (Date.parse(plan.opened_at || plan.created_at || '') || 0);
    let fills;
    try {
      fills = await fetchFills(m, since, Number.isFinite(submitted) ? FILL_WINDOW_MARGIN_MS : 120000);
    } catch (e) {
      log.warn(`[live] fills ${m.symbol}: ${e.message}`);
      return { error: e.message };
    }
    const entryOrder = Number(orders.entry);
    const older = (f) => Number.isFinite(entryOrder) && entryOrder > 0 && f.order_id != null && f.order_id !== '' && Number.isFinite(Number(f.order_id)) && Number(f.order_id) < entryOrder;
    const entry = Number(plan.entry_fill) || 0;
    let gross = 0;
    let fees = 0;
    let closed = 0;
    let notional = 0;
    for (const f of fills) {
      if (f.product_id != null && Number(f.product_id) !== Number(m.productId)) continue;
      if (older(f)) continue;
      fees += Number(f.commission) || 0;
      if (f.side === opposite(plan.side)) {
        const size = Number(f.size) || 0;
        gross += (Number(f.price) - entry) * dirOf(plan.side) * size * m.contractValue;
        closed += size;
        notional += Number(f.price) * size;
      }
    }
    if (!closed || !(entry > 0)) return null;
    return { pnl: r2(gross - fees), fees: r2(fees), closed, exit: notional / closed };
  }

  async function placePartialTargets(plan, riskSettings) {
    const risk = mergeRisk(riskSettings);
    const m = MARKETS[plan.asset];
    const tps = plan.take_profits || [];
    if (tps.length < 2 || (plan.orders && plan.orders.tps && plan.orders.tps.length)) return { plan, events: [] };
    const version = Number(plan.orders && plan.orders.tp_ver) || 0;
    const ids = [];
    const events = [];
    const valid = profitSide(plan, plan.entry_fill);
    for (let i = (Number(plan.tp_index) || 0); i < tps.length - 1; i++) {
      const size = Math.floor((plan.size_contracts * (risk.tp_split[i] || 0)) / 100);
      if (size < 1) continue;
      if (!valid(tps[i])) {
        events.push({ kind: 'risk', message: `TP${i + 1} ${tps[i]} is on the wrong side of the ${plan.side} entry ${plan.entry_fill} and was not placed (it would close part of the position at once)` });
        continue;
      }
      try {
        const o = await delta.post('/v2/orders', {
          product_id: m.productId, product_symbol: m.symbol, size, side: opposite(plan.side), order_type: 'limit_order',
          limit_price: String(roundToTick(tps[i], m.tick)), reduce_only: true, time_in_force: 'gtc', client_order_id: cid(plan, `t${i + 1}`, version),
        });
        if (!o || o.id == null) throw Object.assign(new Error('Delta returned no order details'), { ambiguous: true });
        ids.push(o.id);
        events.push({ kind: 'order', message: `LIVE TP${i + 1}: reduce-only ${opposite(plan.side)} ${size} ${m.symbol} @ ${tps[i]}` });
      } catch (e) {
        events.push({ kind: 'error', message: `TP${i + 1} order failed${isAmbiguousError(e) ? ' with an unknown outcome (check Delta for a resting reduce-only order)' : ''}: ${e.message}` });
      }
    }
    return { plan: { ...plan, orders: { ...(plan.orders || {}), tps: ids } }, events };
  }

  async function execute(plan, price, riskSettings) {
    const risk = mergeRisk(riskSettings);
    const m = marketOf(plan);
    if (!(plan.size_contracts >= 1)) throw new Error('Size is zero');
    // Real-time check (the margined positions list can lag by up to 10 s): never open on a market where
    // Delta already holds contracts — they are not ARTHA's (one product, one owner).
    const existing = await positionFor(plan);
    if (existing) throw new Error(`Delta already holds ${existing.size} ${m.symbol} contract(s) that ARTHA does not manage; nothing was sent`);
    await ensureLeverage(m, plan.leverage || risk.default_leverage);
    const body = {
      product_id: m.productId,
      product_symbol: m.symbol,
      size: Math.floor(plan.size_contracts),
      side: plan.side === 'long' ? 'buy' : 'sell',
      client_order_id: cid(plan, 'e'),
    };
    if (plan.entry_type === 'market' || plan.entry_low == null) body.order_type = 'market_order';
    else {
      body.order_type = 'limit_order';
      body.limit_price = String(roundToTick(entryRef(plan, price, risk.zone_entry), m.tick));
      body.time_in_force = 'gtc';
    }
    if (plan.stop_loss) {
      body.bracket_stop_loss_price = String(roundToTick(plan.stop_loss, m.tick));
      body.bracket_stop_trigger_method = 'mark_price';
    }
    const ref = Number(body.limit_price) || Number(price) || 0;
    const tps = (plan.take_profits || []).filter(profitSide(plan, ref));
    if (tps.length) body.bracket_take_profit_price = String(roundToTick(Number(tps[tps.length - 1]), m.tick));
    const skippedTps = (plan.take_profits || []).length - tps.length;
    const submittedAt = iso();
    let order;
    try {
      order = await delta.post('/v2/orders', body);
      // A 2xx without order details is not proof of rejection: Delta may have accepted it.
      if (!order || order.id == null) throw Object.assign(new Error('Delta POST /v2/orders returned no order details'), { ambiguous: true });
    } catch (e) {
      // Timeouts, resets and gateway errors can happen after Delta accepted the order. Keep the
      // plan active with the deterministic client id so reconciliation can find it; never blind-retry.
      if (isAmbiguousError(e)) {
        const at = iso();
        return {
          plan: {
            ...plan,
            status: 'placed',
            remaining: Math.floor(plan.size_contracts),
            orders: { ...(plan.orders || {}), entry_client_id: body.client_order_id, submission_unknown: true, entry_submitted_at: submittedAt },
            notes: 'Delta order submission outcome is unknown. Reconcile with Delta before retrying.',
            updated_at: at,
          },
          events: [{ kind: 'risk', message: `LIVE entry submission outcome unknown for ${m.symbol} (${e.message}); client order id ${body.client_order_id}. Do not retry until reconciled.` }],
        };
      }
      throw e;
    }
    const filled = Number(order.unfilled_size) === 0 && Number(order.average_fill_price) > 0;
    const at = iso();
    let next = {
      ...plan,
      status: filled ? 'open' : 'placed',
      orders: { ...(plan.orders || {}), entry: order.id, entry_client_id: body.client_order_id, entry_submitted_at: submittedAt },
      entry_fill: filled ? Number(order.average_fill_price) : null,
      remaining: Math.floor(plan.size_contracts),
      opened_at: filled ? at : null,
      fills: [...(plan.fills || []), ...(filled ? [{ type: 'entry', price: Number(order.average_fill_price), contracts: body.size, at }] : [])],
      updated_at: at,
    };
    const events = [{ kind: 'order', message: `LIVE ${body.order_type === 'market_order' ? 'market' : 'limit'} ${body.side} ${body.size} ${m.symbol}${body.limit_price ? ` @ ${body.limit_price}` : ''} · SL ${body.bracket_stop_loss_price || '—'} · TP ${body.bracket_take_profit_price || '—'} (order ${order.id})` }];
    if (skippedTps) events.push({ kind: 'risk', message: `${skippedTps} take-profit(s) on the wrong side of the ${plan.side} entry (${ref}) were not sent to Delta` });
    if (filled) {
      events.push({ kind: 'fill', message: `LIVE ${plan.side} ${m.symbol} filled at ${order.average_fill_price}` });
      const tp = await placePartialTargets(next, riskSettings);
      next = tp.plan;
      events.push(...tp.events);
    }
    return { plan: next, events };
  }

  /** Cancel orders idempotently: "not found" means the order can no longer execute. */
  async function cancelIds(plan, ids) {
    const m = MARKETS[plan.asset];
    const resolved = [];
    const unresolved = [];
    for (const id of [...new Set((ids || []).filter((x) => x != null && x !== ''))]) {
      try {
        await delta.del('/v2/orders', { id, product_id: m.productId });
        resolved.push(id);
      } catch (e) {
        if (isNotFoundError(e)) { resolved.push(id); continue; }
        log.warn(`[live] cancel ${id}: ${e.message}`);
        unresolved.push({ id, message: String((e && e.message) || e), ambiguous: isAmbiguousError(e) });
      }
    }
    return { resolved, unresolved };
  }

  async function cancelOrders(plan, ids) {
    const { unresolved } = await cancelIds(plan, ids);
    if (unresolved.length) {
      throw new Error(`Could not confirm cancellation of live orders (${unresolved.map((u) => `${u.id}: ${u.message}`).join('; ')}); plan state was not changed`);
    }
  }

  async function positionFor(plan) {
    const m = marketOf(plan);
    const res = await delta.get('/v2/positions', { product_id: m.productId });
    if (Array.isArray(res)) {
      const rows = res.filter((row) => Number(row.product_id) === Number(m.productId) || row.product_symbol === m.symbol);
      const nonZero = rows.filter((row) => Number(row.size));
      if (nonZero.length > 1) throw new Error(`Delta returned duplicate position rows for ${m.symbol}; refusing to guess the position`);
      const p = nonZero[0] || rows[0] || null;
      if (!p) return null;
      if (!finite(p.size)) throw new Error(`Delta position response for ${m.symbol} has an invalid size`);
      return Number(p.size) ? p : null;
    }
    if (!res || typeof res !== 'object' || !finite(res.size)) {
      throw new Error(`Delta position response for ${m.symbol} is invalid; refusing to assume the position is flat`);
    }
    return Number(res.size) ? res : null;
  }

  async function lookupClientOrder(clientId) {
    try {
      const order = await delta.get(`/v2/orders/client_order_id/${encodeURIComponent(clientId)}`);
      if (order == null || (typeof order === 'object' && !Array.isArray(order) && Object.keys(order).length === 0)) return { notFound: true };
      return { order };
    } catch (e) {
      if (isNotFoundError(e)) return { notFound: true };
      throw e;
    }
  }

  /**
   * Find an order by client order id, including closed and cancelled ones. Delta documents client ids as
   * unique among *open* orders and the direct lookup may not return finished orders, so "not found" is only
   * trusted after the order history (cancelled and closed orders) since `sinceMs` was searched as well.
   * Lookup failures throw: they are never proof that an order does not exist.
   */
  async function findClientOrder(clientId, { m = null, sinceMs = null } = {}) {
    const direct = await lookupClientOrder(clientId);
    if (direct.order || typeof delta.getPage !== 'function') return direct;
    const since = Number.isFinite(Number(sinceMs)) && Number(sinceMs) > 0 ? Number(sinceMs) : nowMs() - 24 * 3600000;
    const query = { start_time: String(Math.max(0, Math.floor(since) - 120000) * 1000), page_size: 50, ...(m ? { product_ids: String(m.productId) } : {}) };
    let after = null;
    for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
      const res = await delta.getPage('/v2/orders/history', after ? { ...query, after } : query);
      const rows = res && res.result;
      if (!Array.isArray(rows)) throw new Error('Delta order history response is invalid');
      const hit = rows.find((o) => o && o.client_order_id === clientId);
      if (hit) return { order: hit, fromHistory: true };
      after = res.meta && res.meta.after;
      if (!after || !rows.length) return { notFound: true, searchedHistory: true };
    }
    throw new Error(`more than ${MAX_HISTORY_PAGES} pages of Delta order history to search for client order ${clientId}`);
  }

  /**
   * Mark a plan closed, booking realized P&L from Delta fills. When contracts closed outside ARTHA's own
   * close (exchange stop/target, manual) and Delta's fills cannot be read yet, the plan is kept open with
   * orders.pnl_pending_since and retried; after PNL_PENDING_MAX_MS it is closed with a conservative
   * estimate (exit at the stop) so the daily-loss limit is never blind. Returns { plan, pending, estimated }.
   */
  async function finalize(plan, reason, fallbackExit = null) {
    const rz = await realizedFromFills(plan);
    const before = Number(plan.realized_pnl) || 0;
    const orders = plan.orders || {};
    const unbooked = Math.max(0, Math.floor(Number(plan.remaining) || 0));
    const entryPx = Number(plan.entry_fill) || 0;
    let realized = rz && !rz.error ? rz.pnl : before;
    let exit = rz && !rz.error ? rz.exit : fallbackExit;
    let estimated = false;
    if ((!rz || rz.error) && entryPx > 0) {
      // Fills unreadable (or not visible yet): even ARTHA's own close estimates miss the entry commission,
      // so the plan waits for Delta's fills before it is closed.
      const since = Date.parse(orders.pnl_pending_since || '');
      if (!Number.isFinite(since) || nowMs() - since < PNL_PENDING_MAX_MS) {
        const next = Number.isFinite(since) ? plan : { ...plan, orders: { ...orders, pnl_pending_since: iso() }, updated_at: iso() };
        return { plan: next, pending: true, error: rz && rz.error };
      }
      if (unbooked > 0) {
        const m = MARKETS[plan.asset];
        const stop = Number(plan.stop_loss);
        exit = stop > 0 ? stop : (Number(fallbackExit) || entryPx);
        const est = (exit - entryPx) * dirOf(plan.side) * unbooked * m.contractValue - exit * unbooked * m.contractValue * mergeRisk().taker_fee;
        realized = r2(before + est);
      }
      estimated = true;
    }
    return {
      pending: false,
      estimated,
      plan: {
        ...plan,
        status: 'closed', remaining: 0, closed_at: iso(), close_reason: reason, updated_at: iso(),
        orders: { ...orders, close_intent: null, pending_cancel: [], pnl_pending_since: null },
        exit_price: exit,
        realized_pnl: realized,
        fees: rz && !rz.error ? rz.fees : plan.fees,
        fills: [...(plan.fills || []), { type: reason, price: exit, contracts: unbooked || null, pnl: r2(realized - before), at: iso(), ...(estimated ? { estimated: true } : {}) }],
        ...(estimated ? { notes: `Realized P&L is an estimate (${unbooked > 0 ? 'exit at the stop' : 'from ARTHA\'s close prices'}): Delta's fills could not be read. Check the exchange statement.` } : {}),
      },
    };
  }

  /**
   * A stop-loss for exactly the plan's own contracts: a reduce-only stop-market order. Unlike a
   * position-level bracket (which closes the WHOLE position and is limited to one per position), it can
   * never close contracts that are not ARTHA's.
   */
  async function placePlanStop(plan, stop) {
    const m = marketOf(plan);
    const size = Math.floor(Number(plan.remaining) || 0);
    if (!(size >= 1)) throw new Error(`The ${m.symbol} plan has no contracts to protect`);
    const o = await delta.post('/v2/orders', {
      product_id: m.productId, product_symbol: m.symbol, size, side: opposite(plan.side), order_type: 'market_order',
      stop_order_type: 'stop_loss_order', stop_price: String(roundToTick(Number(stop), m.tick)), stop_trigger_method: 'mark_price',
      reduce_only: true, client_order_id: cid(plan, 's', 2 + (Math.floor(nowMs() / 1000) % 100000) * 1000 + (stopSeq = (stopSeq + 1) % 1000)),
    });
    return o;
  }

  /** The plan's entry order id when it still rests on Delta (a partly filled limit entry), else none. */
  async function restingEntry(plan) {
    const id = plan.orders && plan.orders.entry;
    if (id == null || plan.entry_type === 'market') return [];
    try {
      const o = await delta.get(`/v2/orders/${encodeURIComponent(id)}`);
      return o && ['open', 'pending'].includes(String(o.state || '').toLowerCase()) ? [id] : [];
    } catch (e) {
      if (isNotFoundError(e)) return [];
      throw e;
    }
  }

  /**
   * The plan owns no contracts any more: cancel its leftover orders, then finalize.
   * Orders whose cancellation cannot be confirmed are kept for retry and the plan stays open,
   * so a stale reduce-only order can never silently act on a later position.
   */
  async function settleFlat(plan, reason, fallbackExit = null) {
    const m = MARKETS[plan.asset];
    const orders = plan.orders || {};
    // Everything of this plan that may still rest is cancelled before it is closed: a partly filled limit
    // entry (a later fill would open a position nobody manages), leftover targets, and any other open
    // order carrying this plan's client-order-id prefix (e.g. a protection stop whose id was never
    // recorded) — a stale reduce-only stop must never act on a later position.
    let entryIds;
    let leftovers;
    try {
      entryIds = await restingEntry(plan);
      const open = await openOrders();
      if (!Array.isArray(open)) throw new Error('the open orders response is invalid');
      const prefix = clientOrderId(plan.id, '');
      leftovers = open.filter((o) => o && (o.product_symbol === m.symbol || (o.product_id != null && Number(o.product_id) === Number(m.productId)))
        && typeof o.client_order_id === 'string' && o.client_order_id.startsWith(prefix)).map((o) => o.id);
    } catch (e) {
      const events = notice(`entry-check:${plan.id}`) ? [{ kind: 'risk', message: `${m.symbol}: ARTHA's position is closed but Delta could not confirm which of its orders still rest (${e.message}); the plan stays open and this is retried automatically.` }] : [];
      return { plan, events, changed: false, final: false };
    }
    const { unresolved } = await cancelIds(plan, [...entryIds, ...(orders.tps || []), ...(orders.pending_cancel || []), ...leftovers]);
    if (unresolved.length) {
      const pending = unresolved.map((u) => u.id);
      const prev = (orders.pending_cancel || []).map(String).sort().join(',');
      const same = prev === pending.map(String).sort().join(',');
      const next = same ? plan : { ...plan, orders: { ...orders, pending_cancel: pending }, updated_at: iso() };
      const events = !same || notice(`pending-cancel:${plan.id}`)
        ? [{ kind: 'risk', message: `${m.symbol}: ARTHA's position is closed but ${pending.length} of its order(s) could not be confirmed cancelled (${unresolved.map((u) => `${u.id}: ${u.message}`).join('; ')}). The plan stays open and cancellation is retried automatically; new ${plan.asset} entries stay blocked until it is resolved.` }]
        : [];
      return { plan: next, events, changed: !same, final: false };
    }
    const done = await finalize({ ...plan, orders: { ...orders, pending_cancel: [] } }, reason, fallbackExit);
    if (done.pending) {
      const first = !orders.pnl_pending_since;
      const events = first || notice(`pnl-pending:${plan.id}`) ? [{ kind: 'risk', message: `${m.symbol}: ARTHA's position is closed, but Delta's fills could not be read yet (${done.error || 'no closing fill visible yet'}). The result is booked as soon as they can be read; meanwhile the plan stays open.` }] : [];
      return { plan: done.plan, events, changed: first, final: false };
    }
    const events = done.estimated ? [{ kind: 'risk', message: `${m.symbol}: Delta's fills could not be read for ${Math.round(PNL_PENDING_MAX_MS / 60000)} minutes, so the trade was closed with an estimate (${Number(plan.remaining) > 0 ? 'a conservative exit at the stop' : 'ARTHA\'s close prices, without the entry commission'}: ${done.plan.realized_pnl} USD). Check Delta's statement.` }] : [];
    return { plan: done.plan, events, changed: true, final: true };
  }

  /**
   * New fills of the plan's own reduce-only target orders since they were last booked, from Delta's order
   * records (orders.tp_filled remembers what was booked per order; plans from older versions are allocated
   * their booked target contracts in order).
   */
  async function targetFills(plan) {
    const ids = ((plan.orders && plan.orders.tps) || []).filter((x) => x != null && x !== '');
    let booked = plan.orders && plan.orders.tp_filled;
    const out = [];
    const records = [];
    for (const id of ids) {
      const o = await delta.get(`/v2/orders/${encodeURIComponent(id)}`);
      if (!validOrder(o)) throw new Error(`Delta returned no valid details for target order ${id}`);
      records.push({ id, filled: Number(o.size) - Number(o.unfilled_size), price: Number(o.average_fill_price) || null });
    }
    if (!booked || typeof booked !== 'object') {
      let left = (plan.fills || []).filter((f) => f && f.type === 'take_profit').reduce((a, f) => a + (Number(f.contracts) || 0), 0);
      booked = {};
      for (const r of records) { const take = Math.min(left, r.filled); booked[r.id] = take; left -= take; }
    }
    for (const r of records) {
      const fresh = Math.max(0, r.filled - (Number(booked[r.id]) || 0));
      if (fresh > 0) out.push({ ...r, contracts: fresh });
    }
    return { fills: out, contracts: out.reduce((a, f) => a + f.contracts, 0), booked };
  }

  /** Contracts the plan's own entry order has filled, from Delta's order record (null if its id is unknown). */
  async function entryFilledSize(plan) {
    const id = plan.orders && plan.orders.entry;
    if (id == null) return null;
    const rec = await delta.get(`/v2/orders/${encodeURIComponent(id)}`);
    if (!validOrder(rec)) throw new Error(`Delta returned no valid details for the ${plan.asset} entry order ${id}; live reconciliation is locked until it does`);
    return Number(rec.size) - Number(rec.unfilled_size);
  }

  async function close(plan, percent = 100, reason = 'manual_close', riskSettings, closeClientId = null) {
    const risk = mergeRisk(riskSettings);
    const m = marketOf(plan);
    if (!(percent > 0 && percent <= 100)) throw new Error('Close percentage must be greater than 0 and no more than 100');
    const pos = await positionFor(plan);
    const clearIntent = (p) => ({ ...p, orders: { ...(p.orders || {}), close_intent: null } });
    const tracked = Math.max(0, Math.floor(Number(plan.remaining) || 0));
    if (!pos || !tracked) {
      const flat = await settleFlat(clearIntent(plan), reason);
      return {
        plan: flat.plan,
        events: [{ kind: 'close', message: !pos ? `No open ${m.symbol} position on Delta — exchange state confirmed flat` : `ARTHA holds no ${m.symbol} contracts any more; the ${Math.abs(Number(pos.size))} on Delta are not ARTHA's and were left untouched` }, ...flat.events],
      };
    }
    const signedSize = Number(pos.size);
    if (Math.sign(signedSize) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position side does not match this ${plan.side} plan; manual reconciliation required`);
    }
    const total = Math.abs(signedSize);
    // Only ever close what ARTHA holds (its tracked remainder): anything else on that market is the user's,
    // even when the plan's planned size would allow more (e.g. a resting entry that may still fill).
    const own = { owned: Math.min(total, tracked), excess: Math.max(0, total - tracked) };
    if (!(own.owned >= 1)) throw new Error(`The ARTHA plan for ${m.symbol} has no contracts left to close`);
    const size = percent >= 100 ? own.owned : Math.max(1, Math.floor((own.owned * percent) / 100));
    const o = await delta.post('/v2/orders', { product_id: m.productId, product_symbol: m.symbol, size, side: signedSize > 0 ? 'sell' : 'buy', order_type: 'market_order', reduce_only: true, client_order_id: closeClientId || cid(plan, 'c') });
    const px = Number(o && o.average_fill_price) || null;
    if (!o || !finite(o.unfilled_size) || Number(o.unfilled_size) !== 0 || !(px > 0)) {
      throw new Error(`Delta close order outcome is not fully confirmed for ${m.symbol}; reconciliation required before retrying`);
    }
    const after = await positionFor(plan);
    const afterAbs = after ? Math.abs(Number(after.size)) : 0;
    if (after && Math.sign(Number(after.size)) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position changed side during close; manual reconciliation required`);
    }
    if (afterAbs >= total) {
      throw new Error(`Delta close order reported filled but the ${m.symbol} position did not decrease; reconciliation required`);
    }
    // Delta confirmed the whole order filled (unfilled 0): that, not the change of the net position (the user
    // may trade on the same market at the same moment), is what ARTHA closed.
    const filled = Math.min(size, finite(o.size) && Number(o.size) >= 1 ? Number(o.size) - Number(o.unfilled_size) : size);
    let remaining = Math.max(0, own.owned - filled);
    const extraReduce = Math.max(0, remaining - afterAbs);
    remaining -= extraReduce;
    const est = px && plan.entry_fill ? (px - Number(plan.entry_fill)) * dirOf(plan.side) * filled * m.contractValue - px * filled * m.contractValue * risk.taker_fee : 0;
    const events = [{ kind: 'close', message: `LIVE close ${filled}/${own.owned} ${m.symbol} (${reason}) — order ${o.id || 'confirmed'}${own.excess ? `; ${own.excess} contract(s) on Delta are not ARTHA's and were left untouched` : ''}` }];
    const closedPart = {
      ...plan, remaining, updated_at: iso(), orders: { ...(plan.orders || {}), close_intent: null },
      realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
      fills: [...(plan.fills || []), { type: reason, price: px, contracts: filled, pnl: r2(est), at: iso() },
        ...(extraReduce > 0 ? [{ type: 'exchange_reduce', price: null, contracts: extraReduce, pnl: 0, at: iso(), estimated: true }] : [])],
    };
    if (!remaining) {
      // The partial-close fill is already booked above; finalize corrects it from Delta fills.
      const flat = await settleFlat({ ...closedPart, remaining: 0, close_reason: reason }, reason, px);
      return { plan: flat.plan, events: [...events, ...flat.events] };
    }
    return { plan: closedPart, events };
  }

  async function moveStop(plan, price) {
    const m = marketOf(plan);
    const p = Number(price);
    if (price == null || price === '' || !Number.isFinite(p) || !(p > 0)) throw new Error(`Invalid stop price ${price}; nothing was sent to Delta`);
    const stop = String(roundToTick(p, m.tick));
    if (!(Number(stop) > 0)) throw new Error(`Invalid stop price ${price}; nothing was sent to Delta`);
    const entryId = plan.orders && plan.orders.entry;
    if (plan.status === 'open' && (!(Math.floor(Number(plan.remaining) || 0) >= 1) || (plan.orders && plan.orders.pnl_pending_since))) {
      // Already flat on Delta (its result may still be being read): there is no stop to move.
      return { plan, events: [{ kind: 'info', message: `${m.symbol}: the position is already closed on Delta, so there is no stop to move` }] };
    }
    if (plan.status !== 'open' && entryId != null) {
      // The entry is still resting: its bracket stop is a parameter of the entry order.
      await delta.put('/v2/orders/bracket', { id: entryId, product_id: m.productId, product_symbol: m.symbol, bracket_stop_loss_price: stop, bracket_stop_trigger_method: 'mark_price' });
    } else {
      // Once the entry has filled, its bracket becomes separate order legs on the position, and
      // PUT /v2/orders/bracket on the filled entry answers open_order_not_found. Edit the stop leg itself;
      // place a position stop only when none exists (Delta allows a single bracket per position).
      const open = await openOrders();
      if (!Array.isArray(open)) throw new Error(`Delta orders response is invalid; the ${m.symbol} stop was not moved`);
      const legs = open.filter((o) => o && (o.product_symbol === m.symbol || (o.product_id != null && Number(o.product_id) === Number(m.productId))) && isProtectiveStop(o, plan.side));
      if (legs.length > 1) throw new Error(`${legs.length} stop-loss orders rest on Delta for ${m.symbol}; ARTHA will not guess which one to move — fix it on Delta`);
      if (legs.length === 1) {
        const leg = legs[0];
        const size = finite(leg.size) && Number(leg.size) >= 1 ? Math.floor(Number(leg.size)) : Math.floor(Number(plan.remaining) || 0);
        await delta.put('/v2/orders', { id: leg.id, product_id: m.productId, product_symbol: m.symbol, size, stop_price: stop });
      } else {
        await placePlanStop(plan, stop);
      }
    }
    return { plan: { ...plan, stop_loss: Number(stop), updated_at: iso() }, events: [{ kind: 'modify', message: `LIVE stop for ${m.symbol} moved to ${stop}` }] };
  }

  /** Cancel a resting entry. A partly filled entry becomes an open position, never "cancelled". */
  async function cancelEntry(plan, action = {}) {
    const m = marketOf(plan);
    const orders = plan.orders || {};
    const ids = [orders.entry, ...(orders.tps || [])];
    let entryId = orders.entry != null ? orders.entry : null;
    if (orders.entry == null && orders.submission_unknown && orders.entry_client_id) {
      // The entry id is unknown: find the order by its client id before declaring anything cancelled.
      const found = await findClientOrder(orders.entry_client_id, { m, sinceMs: Date.parse(orders.entry_submitted_at || plan.updated_at || plan.created_at || '') });
      if (found.order) {
        entryId = found.order.id;
        if (['open', 'pending'].includes(String(found.order.state || '').toLowerCase())) ids.unshift(found.order.id);
      } else {
        const age = nowMs() - (Date.parse(orders.entry_submitted_at || plan.updated_at || plan.created_at || '') || 0);
        if (!(age >= ENTRY_UNKNOWN_GRACE_MS)) {
          throw new Error(`The ${m.symbol} entry is still being reconciled with Delta (client order ${orders.entry_client_id}); try cancelling again in a minute`);
        }
      }
    }
    await cancelOrders(plan, ids);
    // What ARTHA's own entry order filled decides what it keeps — a position the user holds on this market
    // is never adopted (Delta's order record, read after the cancel, is final).
    let filled = 0;
    let record = null;
    if (entryId != null) {
      record = await delta.get(`/v2/orders/${encodeURIComponent(entryId)}`);
      if (!validOrder(record)) throw new Error(`Delta returned no valid details for the ${m.symbol} entry order ${entryId}; reconciliation required before the plan can change`);
      filled = Number(record.size) - Number(record.unfilled_size);
    }
    const pos = await positionFor(plan);
    const at = iso();
    if (filled > 0 && !pos) {
      if (!(Number(record.average_fill_price) > 0)) throw new Error(`The ${m.symbol} entry order ${entryId} reports a fill without a valid average price; reconciliation required before the plan can change`);
      return bookClosedEntry(plan, record, filled);
    }
    if (filled > 0) {
      const signed = Number(pos.size);
      if (Math.sign(signed) !== dirOf(plan.side)) throw new Error(`Delta ${m.symbol} position side does not match this ${plan.side} plan; manual reconciliation required`);
      const abs = Math.abs(signed);
      const owned = Math.min(abs, filled);
      const px = Number(record.average_fill_price) || Number(pos.entry_price) || plan.entry_fill || null;
      return {
        plan: {
          ...plan, status: 'open', remaining: owned, entry_fill: px, opened_at: plan.opened_at || at,
          orders: { ...orders, entry: entryId, submission_unknown: false, entry_cancelled_at: at },
          fills: [...(plan.fills || []), { type: 'entry', price: px, contracts: owned, at }],
          notes: `Entry cancelled after a partial fill; ${owned} contract(s) remain open on Delta.`,
          updated_at: at,
        },
        events: [{ kind: 'risk', message: `LIVE ${plan.asset} entry was cancelled after ${owned} contract(s) filled. They remain open and tracked by ARTHA${abs > owned ? `; ${abs - owned} more contract(s) on Delta are not ARTHA's` : ''}. Check the exchange stop on Delta or close the position.` }],
      };
    }
    const foreign = pos ? ` The ${Math.abs(Number(pos.size))} ${m.symbol} contract(s) on Delta are not ARTHA's (its entry never filled) and were left untouched.` : '';
    return {
      plan: { ...plan, status: 'cancelled', closed_at: at, close_reason: action.reason || 'cancelled', updated_at: at, orders: { ...orders, submission_unknown: false } },
      events: [{ kind: 'cancel', message: `LIVE cancelled ${plan.side} ${plan.asset} (${action.reason || 'manual'}).${foreign}` }],
    };
  }

  async function apply(plan, action, price, riskSettings) {
    switch (action.type) {
      case 'execute': return execute(plan, price, riskSettings);
      case 'cancel':
        if (plan.status === 'open') return close(plan, 100, 'cancelled_by_author', riskSettings, action.clientOrderId);
        return cancelEntry(plan, action);
      case 'close': return close(plan, action.percent || 100, action.reason ? reasonKey(action.reason) : 'manual_close', riskSettings, action.clientOrderId);
      case 'move_sl': return moveStop(plan, action.price);
      case 'set_tps': {
        const prices = (action.prices || []).map(Number);
        if (!prices.length || prices.some((p) => !Number.isFinite(p) || !(p > 0))) throw new Error('Invalid take-profit prices; nothing was sent to Delta');
        await cancelOrders(plan, (plan.orders && plan.orders.tps) || []);
        // Replacement targets get fresh client ids so they can never be confused with the old ones.
        const version = Math.max(1, Number(plan.orders && plan.orders.tp_ver) || 1) + 1;
        const next = { ...plan, take_profits: prices, tp_index: 0, orders: { ...(plan.orders || {}), tps: [], tp_ver: version } };
        return placePartialTargets(next, riskSettings);
      }
      default: return { plan, events: [] };
    }
  }

  /** Resolve a persisted close intent from Delta's own order record. */
  async function resolveCloseIntent(plan, risk) {
    const m = MARKETS[plan.asset];
    const intent = plan.orders.close_intent;
    const id = intent.client_order_id;
    const reason = reasonKey(intent.reason);
    const age = nowMs() - (Date.parse(intent.requested_at || '') || 0);
    const clear = (p) => ({ ...p, orders: { ...p.orders, close_intent: null }, updated_at: iso() });
    const hold = (message, key) => ({ hold: true, events: message && notice(`close:${key}:${plan.id}:${id}`) ? [{ kind: 'risk', message }] : [] });
    if (!id) return { hold: false, plan: clear(plan), events: [{ kind: 'risk', message: `Close request for ${plan.asset} had no client order id and was cleared. It is safe to retry the close.` }] };
    let found;
    try {
      found = await findClientOrder(id, { m, sinceMs: Date.parse(intent.requested_at || '') });
    } catch (e) {
      return hold(`Close order ${id} for ${plan.asset} could not be looked up on Delta (${e.message}); it stays unresolved and no second close was sent.`, 'lookup');
    }
    if (found.notFound) {
      if (!(age >= CLOSE_INTENT_GRACE_MS)) return hold(null, 'grace');
      return { hold: false, plan: clear(plan), events: [{ kind: 'risk', message: `Close request for ${plan.asset} (client order ${id}) was not found on Delta ${Math.round(age / 1000)}s after it was requested, so no close was executed. It is safe to retry the close.` }] };
    }
    const order = found.order;
    const state = String(order.state || '').toLowerCase();
    if (!validOrder(order) || !['open', 'pending', 'closed', 'cancelled'].includes(state)) {
      return hold(`Close order ${id} for ${plan.asset} returned unexpected details from Delta; it stays unresolved.`, 'invalid');
    }
    if (state === 'open' || state === 'pending') return hold(null, 'working');
    const filled = Number(order.size) - Number(order.unfilled_size);
    if (!(filled > 0)) {
      return { hold: false, plan: clear(plan), events: [{ kind: 'risk', message: `Close order ${id} for ${plan.asset} ended ${state} without executing. It is safe to retry the close.` }] };
    }
    const px = Number(order.average_fill_price);
    if (!(px > 0)) return hold(`Close order ${id} for ${plan.asset} reports a fill without a valid average price; it stays unresolved.`, 'price');
    let fresh;
    try {
      fresh = await positionFor(plan);
    } catch (e) {
      return hold(`The ${m.symbol} position could not be re-read while reconciling close order ${id} (${e.message}).`, 'position');
    }
    if (fresh && Math.sign(Number(fresh.size)) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position changed side while a close was being reconciled; manual reconciliation required`);
    }
    const freshAbs = fresh ? Math.abs(Number(fresh.size)) : 0;
    const tracked = Math.max(0, Math.floor(Number(plan.remaining) || 0));
    // What ARTHA still holds follows from Delta's record of its close order, not from the net position: the
    // user may have traded on the same market at the same time. A position below that is an extra reduction;
    // a position above it holds contracts that are not ARTHA's (the ownership check then locks).
    const byClose = Math.min(filled, tracked);
    const afterClose = tracked - byClose;
    const extraReduce = Math.max(0, afterClose - freshAbs);
    const at = iso();
    const est = plan.entry_fill ? (px - Number(plan.entry_fill)) * dirOf(plan.side) * byClose * m.contractValue - px * byClose * m.contractValue * risk.taker_fee : 0;
    const remaining = afterClose - extraReduce;
    const fills = [...(plan.fills || []), { type: reason, price: px, contracts: byClose, pnl: r2(est), at }];
    if (extraReduce > 0) fills.push({ type: 'exchange_reduce', price: null, contracts: extraReduce, pnl: 0, at });
    const next = {
      ...plan, remaining, fills, realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
      orders: { ...plan.orders, close_intent: null }, updated_at: at,
      ...(remaining <= 0 ? { close_reason: reason } : {}),
    };
    return {
      hold: false, plan: next, position: fresh,
      events: [{ kind: 'close', message: `LIVE close order ${id} reconciled: ${filled} ${m.symbol} contract(s) closed at ${px} (${reason})${remaining > 0 ? `; ${remaining} remain open` : ''}.` }],
    };
  }

  /**
   * A known resting entry is no longer open on Delta while ARTHA's market is flat: it was cancelled, or it
   * filled and the position was already closed by its bracket between two syncs. Delta's order record (by
   * id) decides which; a filled-and-closed trade is booked from Delta's fills so the daily loss counts it.
   */
  async function resolveVanishedEntry(plan) {
    const m = MARKETS[plan.asset];
    const id = plan.orders.entry;
    const say = (key, message) => (notice(`entry-gone:${key}:${plan.id}`) ? [{ kind: 'risk', message }] : []);
    let order;
    try {
      order = await delta.get(`/v2/orders/${encodeURIComponent(id)}`);
    } catch (e) {
      return { plan: null, events: say('lookup', `The ${m.symbol} entry order ${id} is no longer open on Delta and its record could not be read (${e.message}); the plan stays placed until it can.`) };
    }
    const state = String((order && order.state) || '').toLowerCase();
    if (!validOrder(order) || !['open', 'pending', 'closed', 'cancelled'].includes(state)) {
      return { plan: null, events: say('invalid', `The ${m.symbol} entry order ${id} returned unexpected details from Delta; the plan stays placed.`) };
    }
    if (state === 'open' || state === 'pending') return { plan: null, events: [] };
    const filled = Number(order.size) - Number(order.unfilled_size);
    const at = iso();
    if (!(filled > 0)) {
      return {
        plan: { ...plan, status: 'cancelled', close_reason: 'exchange_entry_cancelled', closed_at: at, updated_at: at, orders: { ...plan.orders, entry_order_state: state } },
        events: [{ kind: 'cancel', message: `The resting ${plan.side} ${plan.asset} entry was cancelled on Delta${order.cancellation_reason ? ` (${order.cancellation_reason})` : ''} before anything filled.` }],
      };
    }
    if (!(Number(order.average_fill_price) > 0)) return { plan: null, events: say('price', `The ${m.symbol} entry order ${id} reports a fill without a valid average price; the plan stays placed.`) };
    return bookClosedEntry(plan, order, filled);
  }

  /** The entry filled but ARTHA's market is already flat (closed by its bracket): book it from Delta's fills. */
  async function bookClosedEntry(plan, order, filled) {
    const m = MARKETS[plan.asset];
    const px = Number(order.average_fill_price);
    const at = iso();
    const opened = {
      ...plan, status: 'open', entry_fill: px, remaining: filled,
      opened_at: deltaIso(order.created_at) || plan.created_at || at, updated_at: at,
      orders: { ...(plan.orders || {}), entry: order.id, submission_unknown: false, entry_order_state: String(order.state || '').toLowerCase() },
      fills: [...(plan.fills || []), { type: 'entry', price: px, contracts: filled, at }],
    };
    const r = await settleFlat(opened, 'exchange_closed');
    const events = [{ kind: 'fill', message: `LIVE ${plan.side} ${m.symbol} entry filled at ${px} (${filled} contracts) and the position was already closed on Delta before ARTHA's next check` }, ...r.events];
    if (r.final) events.push({ kind: 'close', message: `LIVE ${plan.side} ${m.symbol} closed on Delta (stop/target) · ${r.plan.realized_pnl >= 0 ? '+' : ''}${Number(r.plan.realized_pnl).toFixed(2)} USD` });
    return { plan: r.plan, events };
  }

  /**
   * Every open/pending order on ARTHA's markets, across all pages. A missing page must never read as
   * "no orders" (that could release an unknown entry while it still rests on Delta), so this fails
   * closed when the list is longer than MAX_ORDER_PAGES pages.
   */
  async function openOrders() {
    const ids = Object.values(MARKETS).map((m) => m.productId).filter((id) => id != null);
    const query = { states: 'open,pending', product_ids: ids.join(','), page_size: 100 };
    if (typeof delta.getPage !== 'function') return delta.get('/v2/orders', query);
    const out = [];
    let after = null;
    for (let page = 0; page < MAX_ORDER_PAGES; page++) {
      const res = await delta.getPage('/v2/orders', after ? { ...query, after } : query);
      const rows = res && res.result;
      if (!Array.isArray(rows)) return rows; // validated (and rejected) by the caller
      out.push(...rows);
      after = res.meta && res.meta.after;
      if (!after || !rows.length) return out;
    }
    throw new Error(`Delta returned more than ${MAX_ORDER_PAGES} pages of open orders; live reconciliation aborted`);
  }

  /**
   * Put a stop-loss back on a position that has none: a reduce-only stop for the plan's own contracts at
   * the plan's stop. Returns { breached } when the market is already through the stop (the caller must
   * close instead).
   */
  async function protect(plan, price) {
    const m = marketOf(plan);
    const stop = Number(plan.stop_loss);
    if (!(stop > 0)) throw new Error(`The ${m.symbol} plan has no stop price to protect with`);
    const px = Number(price);
    if (px > 0 && (stop - px) * dirOf(plan.side) >= 0) return { breached: true, placed: false };
    await placePlanStop(plan, stop);
    return { breached: false, placed: true };
  }

  /** Reconcile plans with exchange state. Returns { plans, state, events, protection } */
  async function sync(plans, riskSettings) {
    const risk = mergeRisk(riskSettings);
    // Reconciliation must fail closed. Treating a failed positions request as [] would
    // incorrectly mark every tracked live position as closed and corrupt the local ledger.
    const [positions, orders, wallet] = await Promise.all([
      delta.get('/v2/positions/margined'),
      openOrders(),
      delta.get('/v2/wallet/balances'),
    ]);
    for (const [name, rows] of [['positions', positions], ['orders', orders], ['wallet balances', wallet]]) {
      if (!Array.isArray(rows)) throw new Error(`Delta ${name} response is invalid; live reconciliation aborted`);
    }
    const symbolOf = (p) => p.product_symbol || (p.product && p.product.symbol);
    for (const p of positions) {
      if (!p || !finite(p.size) || !symbolOf(p)) {
        throw new Error('Delta positions contain a malformed row; live reconciliation aborted');
      }
    }
    // Duplicate rows for one product must never silently overwrite each other.
    const rowsBySymbol = new Map();
    for (const p of positions) rowsBySymbol.set(symbolOf(p), [...(rowsBySymbol.get(symbolOf(p)) || []), p]);
    const bySymbol = {};
    for (const [symbol, rows] of rowsBySymbol) {
      const nonZero = rows.filter((r) => Number(r.size) !== 0);
      if (nonZero.length > 1) throw new Error(`Delta returned ${nonZero.length} position rows for ${symbol}; the exchange position is ambiguous (duplicate rows), so reconciliation is locked`);
      bySymbol[symbol] = nonZero[0] || rows[0];
    }
    const ordersOn = (m) => orders.filter((o) => o && (o.product_symbol === m.symbol || (o.product_id != null && Number(o.product_id) === Number(m.productId))));
    // Decisions about ARTHA's own positions use GET /v2/positions, which Delta documents as real-time.
    // /v2/positions/margined "may take up to 10 s" to reflect a fill, so it only feeds the account view
    // (equity, margin, liquidation); acting on it could finalize a just-filled entry as closed.
    const realtime = new Map();
    for (const plan of plans.filter((p) => p.mode === 'live' && ['placed', 'open'].includes(p.status) && MARKETS[p.asset])) {
      const symbol = MARKETS[plan.asset].symbol;
      if (!realtime.has(symbol)) realtime.set(symbol, await positionFor(plan)); // throws on malformed data: fail closed
    }
    const posOf = (symbol) => (realtime.has(symbol) ? realtime.get(symbol) : bySymbol[symbol]);
    const events = [];
    const preUpdated = new Map();
    const stopTouched = new Set(); // plans whose stop this sync placed or moved (not in the orders read above)
    // Resolve ambiguous entry POST outcomes by Delta's stable client order ID.
    // A lookup failure is NOT proof that the POST was rejected.
    for (const plan of plans.filter((p) => p.mode === 'live' && p.status === 'placed' && p.orders && p.orders.submission_unknown && p.orders.entry_client_id)) {
      const m = MARKETS[plan.asset];
      let found;
      try {
        found = await findClientOrder(plan.orders.entry_client_id, { m, sinceMs: Date.parse(plan.orders.entry_submitted_at || plan.updated_at || plan.created_at || '') });
      } catch (e) {
        if (notice(`entry-lookup:${plan.id}`)) events.push({ kind: 'risk', message: `Entry ${plan.asset} client-order lookup failed: ${e.message}. Outcome remains unknown; no retry was sent.` });
        continue;
      }
      if (found.notFound) {
        const age = nowMs() - (Date.parse(plan.orders.entry_submitted_at || plan.updated_at || plan.created_at || '') || 0);
        const pos = m && posOf(m.symbol);
        const flat = !pos || Number(pos.size) === 0;
        const restingWithId = orders.some((o) => o && o.client_order_id === plan.orders.entry_client_id);
        // Neither the direct lookup nor the order history (finished orders) knows the client id: Delta never
        // received it, whatever else is on that market. Without a history search, require a flat market.
        if (m && age >= ENTRY_UNKNOWN_GRACE_MS && !restingWithId && (found.searchedHistory || (flat && !ordersOn(m).length))) {
          const at = iso();
          preUpdated.set(plan.id, {
            ...plan, status: 'cancelled', close_reason: 'entry_not_received', closed_at: at, updated_at: at,
            orders: { ...plan.orders, submission_unknown: false },
            notes: 'Delta has no record of this entry and the market is flat; nothing was executed.',
          });
          const where = flat && !ordersOn(m).length ? `, and ${m.symbol} is flat with no open orders` : ` (neither its open orders nor its order history has it)${flat ? '' : `; the ${Math.abs(Number(pos.size))} ${m.symbol} contract(s) on Delta are not ARTHA's and were left untouched`}`;
          events.push({ kind: 'cancel', message: `Delta has no record of the ${plan.asset} entry (client order ${plan.orders.entry_client_id}) ${Math.round(age / 1000)}s after submission${where}. Nothing was executed; it is safe to place the trade again.` });
        } else if (notice(`entry-unknown:${plan.id}`)) {
          events.push({ kind: 'risk', message: `Entry ${plan.asset} remains unresolved: Delta returned no order for client id ${plan.orders.entry_client_id}; no retry was sent.` });
        }
        continue;
      }
      const order = found.order;
      if (!validOrder(order)) {
        if (notice(`entry-invalid:${plan.id}`)) events.push({ kind: 'risk', message: `Entry ${plan.asset} remains unresolved: Delta returned no valid order details for client id ${plan.orders.entry_client_id}; no retry was sent.` });
        continue;
      }
      const state = String(order.state || '').toLowerCase();
      if (!['open', 'pending', 'closed', 'cancelled'].includes(state)) {
        if (notice(`entry-state:${plan.id}`)) events.push({ kind: 'risk', message: `Entry ${plan.asset} remains unresolved: unexpected Delta order state ${state || '(missing)'}; no retry was sent.` });
        continue;
      }
      const next = {
        ...plan,
        orders: { ...plan.orders, entry: order.id, submission_unknown: false, entry_order_state: state },
        notes: state === 'open' || state === 'pending'
          ? 'Entry order found on Delta and is being monitored.'
          : 'Entry submission reconciled with Delta; waiting for position snapshot before changing plan status.',
        updated_at: iso(),
      };
      if (state === 'cancelled' && Number(order.size) === Number(order.unfilled_size)) {
        next.status = 'cancelled';
        next.close_reason = 'exchange_entry_cancelled';
        next.closed_at = iso();
        events.push({ kind: 'cancel', message: `Delta confirms unfilled entry order for ${plan.asset} was cancelled.` });
      } else {
        const filled = Number(order.size) - Number(order.unfilled_size);
        if (filled > 0 && !(Number(order.average_fill_price) > 0)) {
          if (notice(`entry-price:${plan.id}`)) events.push({ kind: 'risk', message: `Entry ${plan.asset} has a reported fill but no valid average fill price; reconciliation remains locked.` });
          continue;
        }
        if (filled > 0) {
          next.orders.entry_filled_size = filled;
          next.orders.entry_average_fill_price = Number(order.average_fill_price);
        }
        events.push({ kind: 'info', message: `Delta entry order ${order.id} reconciled (${state}); waiting for the position snapshot. No replacement order was sent.` });
      }
      preUpdated.set(plan.id, next);
    }

    // Ownership: every exchange position on a market with an active plan must be attributable to it.
    const current = (p) => preUpdated.get(p.id) || p;
    const activePlans = plans.filter((p) => p.mode === 'live' && ['placed', 'open'].includes(p.status)).map(current).filter((p) => ['placed', 'open'].includes(p.status));
    const activeBySymbol = new Map();
    for (const plan of activePlans) {
      const symbol = MARKETS[plan.asset] && MARKETS[plan.asset].symbol;
      if (!symbol) throw new Error(`Live plan ${plan.id} has an unknown market; reconciliation aborted`);
      activeBySymbol.set(symbol, [...(activeBySymbol.get(symbol) || []), plan]);
    }
    // Before locking on someone else's contracts, ARTHA cancels its own resting entry on that market: while
    // locked it cannot manage a fill, and a fill would net against (close) the user's position.
    const cancelRestingEntry = async (plan) => {
      const o = plan.orders || {};
      const m = MARKETS[plan.asset];
      const resting = orders.find((x) => x && (String(x.id) === String(o.entry) || (o.entry_client_id && x.client_order_id === o.entry_client_id)));
      if (!resting || !['open', 'pending'].includes(String(resting.state || 'open').toLowerCase())) return '';
      try {
        await delta.del('/v2/orders', { id: resting.id, product_id: m.productId });
        return `; ARTHA cancelled its resting ${m.symbol} entry so it cannot fill against them`;
      } catch (e) {
        return isNotFoundError(e) ? '' : `; ARTHA could not cancel its resting ${m.symbol} entry (${e.message}) — cancel it on Delta`;
      }
    };
    for (const [symbol, list] of activeBySymbol) {
      if (list.length > 1) throw new Error(`Multiple active ARTHA plans exist for ${symbol}; exchange position ownership is ambiguous and reconciliation is locked`);
      const position = posOf(symbol);
      const size = position ? Number(position.size) : 0;
      if (size && Math.sign(size) !== dirOf(list[0].side)) {
        const note = await cancelRestingEntry(list[0]);
        throw new Error(`Delta ${symbol} position side conflicts with the active ARTHA plan; reconciliation is locked${note}`);
      }
      const own = ownedContracts(list[0], Math.abs(size));
      if (size && own.excess > 0) {
        const note = await cancelRestingEntry(list[0]);
        throw new Error(`Delta ${symbol} position (${Math.abs(size)} contracts) is larger than the ARTHA plan can account for (${own.limit}); manual contracts on the same market make ownership ambiguous, so reconciliation is locked. Close the extra contracts on Delta to unlock${note}.`);
      }
    }

    const updated = [];
    for (const originalPlan of plans.filter((p) => p.mode === 'live' && (p.status === 'placed' || p.status === 'open'))) {
      let plan = current(originalPlan);
      let changed = preUpdated.has(plan.id);
      if (plan.status === 'cancelled') { updated.push(plan); continue; }
      const m = MARKETS[plan.asset];
      let pos = posOf(m.symbol);
      if (plan.status === 'open' && plan.orders && plan.orders.close_intent) {
        const r = await resolveCloseIntent(plan, risk);
        events.push(...r.events);
        // While a close is unresolved, position changes cannot be attributed to targets.
        if (r.hold) { if (changed) updated.push(plan); continue; }
        plan = r.plan;
        changed = true;
        if (r.position !== undefined) pos = r.position;
      }
      const size = pos ? Number(pos.size) : 0;
      const abs = Math.abs(size);
      const tracked = Math.max(0, Math.floor(Number(plan.remaining) || 0));
      // A reduction right after opening is re-checked on the next sync before ARTHA acts on it.
      const settling = plan.status === 'open' && abs < tracked && nowMs() - (Date.parse(plan.opened_at || '') || 0) < POSITION_SETTLE_MS;
      if (settling) {
        if (changed) updated.push(plan);
      } else if (plan.status === 'placed' && abs && Math.sign(size) === dirOf(plan.side)) {
        // Only contracts ARTHA's own entry order filled are adopted: a manual position opened on the same
        // market while the entry rests must never be taken over (or closed) by ARTHA.
        const entryFilled = await entryFilledSize(plan);
        if (entryFilled == null) {
          if (notice(`placed-unknown:${plan.id}`)) events.push({ kind: 'risk', message: `Delta shows a ${m.symbol} position while ARTHA's entry order is not identified yet; ARTHA does not adopt it until the entry is reconciled.` });
          if (changed) updated.push(plan);
          continue;
        }
        if (abs > entryFilled) {
          throw new Error(`Delta ${m.symbol} position (${abs} contracts) is larger than what ARTHA's entry order has filled (${entryFilled}); manual contracts on the same market make ownership ambiguous, so reconciliation is locked. Close the extra contracts on Delta to unlock.`);
        }
        const at = iso();
        const owned = Math.min(ownedContracts(plan, abs).owned, entryFilled);
        let next = { ...plan, status: 'open', entry_fill: Number(pos.entry_price) || plan.entry_fill, remaining: owned, opened_at: at, updated_at: at, fills: [...(plan.fills || []), { type: 'entry', price: Number(pos.entry_price) || null, contracts: owned, at }] };
        events.push({ kind: 'fill', message: `LIVE ${plan.side} ${m.symbol} filled at ${pos.entry_price}${owned < Number(plan.size_contracts) ? ` (${owned}/${plan.size_contracts} contracts so far)` : ''}` });
        const tp = await placePartialTargets(next, riskSettings);
        next = tp.plan;
        events.push(...tp.events);
        updated.push(next);
      } else if (plan.status === 'open' && (!abs || tracked <= 0)) {
        const reason = plan.close_reason || 'exchange_closed';
        const r = await settleFlat(plan, reason);
        events.push(...r.events);
        if (r.final) {
          events.push({ kind: 'close', message: `LIVE ${plan.side} ${m.symbol} ${reason === 'exchange_closed' ? 'closed on Delta (stop/target)' : `closed (${reason})`} · ${r.plan.realized_pnl >= 0 ? '+' : ''}${Number(r.plan.realized_pnl).toFixed(2)} USD` });
          updated.push(r.plan);
        } else if (r.changed || changed) updated.push(r.plan);
      } else if (plan.status === 'open' && abs < tracked) {
        // The position shrank. What ARTHA's own target orders filled is known from their order records; the
        // net position alone could hide contracts the user holds on this market, which must never become
        // ARTHA's. Extra contracts beyond what ARTHA still holds keep reconciliation locked.
        let tp;
        try {
          tp = await targetFills(plan);
        } catch (e) {
          if (notice(`target-lookup:${plan.id}`)) events.push({ kind: 'risk', message: `${m.symbol} position shrank to ${abs} contracts but ARTHA's target orders could not be read (${e.message}); the change is booked once they can.` });
          if (changed) updated.push(plan);
          continue;
        }
        // Exit legs (exchange stop/target orders) that were resting at the last sync and are gone now: what
        // they filled closed ARTHA's contracts. A resting entry may also have kept filling since the last sync.
        const tpIds = new Set(((plan.orders && plan.orders.tps) || []).map(String));
        const vanished = [...(seenLegs.get(plan.id) || [])].filter((id) => !tpIds.has(String(id)) && !ordersOn(m).some((o) => String(o.id) === String(id)));
        const legFills = [];
        let ownBefore = tracked;
        try {
          for (const id of vanished) {
            const o = await delta.get(`/v2/orders/${encodeURIComponent(id)}`);
            if (!validOrder(o)) throw new Error(`Delta returned no valid details for exit order ${id}`);
            const filledLeg = Number(o.size) - Number(o.unfilled_size);
            if (filledLeg > 0) legFills.push({ id, contracts: filledLeg, price: Number(o.average_fill_price) || null });
          }
          if (plan.entry_type !== 'market' && plan.orders && plan.orders.entry != null) {
            let entryFilled = null;
            try { entryFilled = await entryFilledSize(plan); } catch (e) { if (!isNotFoundError(e)) throw e; }
            const booked = (plan.fills || []).filter((x) => x && x.type !== 'entry' && x.type !== 'hedge').reduce((a, x) => a + (Number(x.contracts) || 0), 0);
            if (entryFilled != null) ownBefore = Math.max(tracked, entryFilled - booked);
          }
        } catch (e) {
          if (notice(`leg-lookup:${plan.id}`)) events.push({ kind: 'risk', message: `${m.symbol} position shrank to ${abs} contracts but ARTHA's orders could not be read (${e.message}); the change is booked once they can.` });
          if (changed) updated.push(plan);
          continue;
        }
        const growth = ownBefore - tracked;
        const byTargets = Math.min(tp.contracts, ownBefore);
        const byLegs = Math.min(legFills.reduce((a, f) => a + f.contracts, 0), ownBefore - byTargets);
        const stillHeld = ownBefore - byTargets - byLegs;
        if (abs > stillHeld) {
          // Fail closed: never adopt contracts ARTHA cannot prove are its own (and never abandon its own on a guess).
          throw new Error(`Delta ${m.symbol} position (${abs} contracts) is larger than what ARTHA still holds after its exits (${stillHeld}); manual contracts on the same market make ownership ambiguous, so reconciliation is locked. Close the extra contracts on Delta to unlock.`);
        }
        const other = stillHeld - abs; // closed by something else: a manual trim on Delta
        const tpIndex = Number(plan.tp_index) || 0;
        const entry = Number(plan.entry_fill) || 0;
        const at = iso();
        const newFills = growth > 0 ? [{ type: 'entry', price: Number(pos && pos.entry_price) || null, contracts: growth, at }] : [];
        let est = 0;
        let left = byTargets;
        for (const f of tp.fills) {
          const contracts = Math.min(f.contracts, left);
          if (!(contracts > 0)) break;
          left -= contracts;
          const px = f.price || Number((plan.take_profits || [])[tpIndex]) || null;
          const pnl = px && entry > 0 ? (px - entry) * dirOf(plan.side) * contracts * m.contractValue - px * contracts * m.contractValue * risk.maker_fee : 0;
          est += pnl;
          newFills.push({ type: 'take_profit', price: px, contracts, pnl: r2(pnl), at, estimated: true, order: f.id });
        }
        for (const f of legFills) {
          const contracts = Math.min(f.contracts, byLegs - newFills.filter((x) => x.type === 'exchange_exit').reduce((a, x) => a + x.contracts, 0));
          if (!(contracts > 0)) break;
          const pnl = f.price && entry > 0 ? (f.price - entry) * dirOf(plan.side) * contracts * m.contractValue - f.price * contracts * m.contractValue * risk.taker_fee : 0;
          est += pnl;
          newFills.push({ type: 'exchange_exit', price: f.price, contracts, pnl: r2(pnl), at, estimated: true, order: f.id });
        }
        if (other > 0) newFills.push({ type: 'exchange_reduce', price: null, contracts: other, pnl: 0, at, estimated: true });
        const filledIds = (plan.orders.tps || []).filter((id) => tp.fills.some((f) => String(f.id) === String(id)));
        const tpFilled = { ...tp.booked };
        for (const f of tp.fills) tpFilled[f.id] = (Number(tpFilled[f.id]) || 0) + f.contracts;
        let next = {
          ...plan, remaining: abs, tp_index: tpIndex + (byTargets > 0 ? Math.max(1, filledIds.length) : 0), updated_at: at,
          ...(growth > 0 ? { entry_fill: Number(pos && pos.entry_price) || plan.entry_fill } : {}),
          orders: { ...plan.orders, tp_filled: tpFilled },
          realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
          fills: [...(plan.fills || []), ...newFills],
        };
        events.push({ kind: 'fill', message: `LIVE ${m.symbol} reduced to ${abs} contracts (${[byTargets > 0 ? `target hit (${byTargets})` : '', byLegs > 0 ? `exchange exit order (${byLegs})` : '', other > 0 ? `${other} closed on Delta outside ARTHA's orders` : ''].filter(Boolean).join('; ')})` });
        if (risk.breakeven_after_tp1 && tpIndex === 0 && byTargets > 0 && entry > 0) {
          try {
            const r = await moveStop(next, entry);
            next = r.plan;
            stopTouched.add(plan.id);
            events.push({ ...r.events[0], message: `${r.events[0].message} (breakeven after TP1)` });
          } catch (e) {
            events.push({ kind: 'error', message: `Breakeven stop failed: ${e.message}` });
          }
        }
        updated.push(next);
      } else if (plan.status === 'open' && abs > tracked) {
        // The entry kept filling after the plan opened — but never beyond what the entry order itself filled.
        const entryFilled = await entryFilledSize(plan);
        if (entryFilled != null) {
          const reducedSoFar = (plan.fills || []).filter((x) => x && x.type !== 'entry' && x.type !== 'hedge').reduce((a, x) => a + (Number(x.contracts) || 0), 0);
          const limit = Math.max(0, entryFilled - reducedSoFar);
          if (abs > limit) throw new Error(`Delta ${m.symbol} position (${abs} contracts) is larger than ARTHA's entry has filled net of exits (${limit}); manual contracts on the same market make ownership ambiguous, so reconciliation is locked. Close the extra contracts on Delta to unlock.`);
        }
        const at = iso();
        updated.push({
          ...plan, remaining: abs, entry_fill: Number(pos.entry_price) || plan.entry_fill, updated_at: at,
          fills: [...(plan.fills || []), { type: 'entry', price: Number(pos.entry_price) || null, contracts: abs - tracked, at }],
        });
        events.push({ kind: 'fill', message: `LIVE ${m.symbol} entry filled further: ${abs}/${plan.size_contracts} contracts` });
      } else if (plan.status === 'placed' && !abs && plan.orders && plan.orders.entry != null && !plan.orders.submission_unknown
        && !orders.some((o) => o && String(o.id) === String(plan.orders.entry))) {
        const r = await resolveVanishedEntry(plan);
        events.push(...r.events);
        if (r.plan) updated.push(r.plan);
        else if (changed) updated.push(plan);
      } else if (changed) {
        updated.push(plan);
      }
    }
    const usd = wallet.find((w) => String(w.asset_symbol || '').toUpperCase() === 'USD');
    if (!usd || !finite(usd.balance) || !(Number(usd.balance) > 0)) {
      throw new Error('Delta USD wallet balance is missing or invalid; live reconciliation aborted');
    }
    if (!finite(usd.available_balance) || Number(usd.available_balance) < 0) {
      throw new Error('Delta USD available balance is missing or invalid; live reconciliation aborted');
    }
    const unrealized = positions.reduce((a, p) => a + (Number(p.unrealized_pnl) || 0), 0);
    const equity = Number(usd.balance) + unrealized;
    if (!Number.isFinite(equity) || !(equity > 0)) throw new Error('Delta account equity is invalid; live reconciliation aborted');

    // Remember the exit legs resting on each open plan's market for the next sync's attribution.
    const stillOpen = new Set();
    for (const original of plans.filter((p) => p.mode === 'live' && ['open', 'placed'].includes(p.status))) {
      const plan = (updated.find((p) => p.id === original.id)) || current(original);
      if (plan.status !== 'open') continue;
      const m = MARKETS[plan.asset];
      stillOpen.add(plan.id);
      // Stop-type exit orders only (exchange bracket legs, ARTHA's protection stops); plain reduce-only limits
      // may be the user's, and ARTHA's own targets are attributed through orders.tps.
      const legs = ordersOn(m).filter((o) => o && o.side === opposite(plan.side) && o.stop_order_type).map((o) => String(o.id));
      seenLegs.set(plan.id, new Set(legs));
    }
    for (const id of [...seenLegs.keys()]) if (!stillOpen.has(id)) seenLegs.delete(id);

    // Protection: every open ARTHA position must have a stop-loss resting on Delta.
    const latest = new Map(updated.map((p) => [p.id, p]));
    const protection = [];
    for (const original of plans.filter((p) => p.mode === 'live' && p.status === 'open')) {
      const plan = latest.get(original.id) || current(original);
      if (plan.status !== 'open') continue;
      const m = MARKETS[plan.asset];
      const pos = posOf(m.symbol);
      const abs = pos ? Math.abs(Number(pos.size)) : 0;
      if (!abs || !(Number(plan.remaining) > 0)) continue;
      const stops = ordersOn(m).filter((o) => isProtectiveStop(o, plan.side));
      const touched = stopTouched.has(plan.id);
      protection.push({ planId: plan.id, asset: plan.asset, symbol: m.symbol, side: plan.side, protected: stops.length > 0 || touched, stops: stops.length + (touched && !stops.length ? 1 : 0), contracts: abs, stop: Number(plan.stop_loss) || null });
    }
    return {
      plans: updated,
      events,
      protection,
      state: {
        equity,
        available: Number(usd.available_balance),
        unrealized,
        positions: positions.filter((p) => Number(p.size)).map((p) => ({ symbol: symbolOf(p), product_id: p.product_id != null ? Number(p.product_id) : null, size: Number(p.size), entry: Number(p.entry_price), liq: Number(p.liquidation_price) || null, margin: Number(p.margin) || null, upnl: Number(p.unrealized_pnl) || null })),
        orders: orders.map((o) => ({ id: o.id, symbol: o.product_symbol, product_id: o.product_id != null ? Number(o.product_id) : null, client_order_id: o.client_order_id || null, side: o.side, size: o.size, type: o.order_type, stop: o.stop_order_type, price: o.limit_price || o.stop_price, state: o.state, reduce_only: !!o.reduce_only })),
      },
    };
  }

  // Portfolio-wide cancellation/close is intentionally unavailable to automatic code.
  // It can affect manual positions and orders unrelated to ARTHA. Use only a separately
  // designed, explicitly confirmed account-level emergency workflow if ever required.

  return { apply, sync, execute, close, moveStop, cancelEntry, placePartialTargets, realizedFromFills, protect, findClientOrder };
}
