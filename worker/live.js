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
const MAX_FILL_PAGES = 20;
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

// Word-bounded so transport failures such as ENOTFOUND (DNS) never read as "order not found".
const NOT_FOUND_TEXT = /(^|[^a-z0-9])(open_order_not_found|order_not_found|not_found|not found)([^a-z0-9]|$)|does not exist|no such order/i;
/** True when Delta definitely says the order does not exist (or is no longer open). */
export function isNotFoundError(e) {
  if (!e || isAmbiguousError(e)) return false;
  if (e.status === 0) return false; // transport failure: Delta never answered
  return Number(e.status) === 404 || NOT_FOUND_TEXT.test(`${e.code || ''} ${e.message || ''}`);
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
  const marketOf = (plan) => {
    const m = MARKETS[plan.asset];
    if (!m) throw new Error(`No market for ${plan.asset}`);
    return m;
  };

  async function ensureLeverage(m, lev) {
    // Never submit an entry if the exchange did not confirm the requested leverage.
    await delta.post(`/v2/products/${m.productId}/orders/leverage`, { leverage: String(lev) });
  }

  async function fetchFills(m, sinceMs) {
    const query = { product_ids: String(m.productId), start_time: String(Math.max(0, sinceMs - 120000) * 1000), page_size: 50 };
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

  /** Realized P&L of the position from Delta fills since it opened (reducing fills minus all commissions). */
  async function realizedFromFills(plan) {
    const m = MARKETS[plan.asset];
    const since = Date.parse(plan.opened_at || plan.created_at || '') || 0;
    let fills;
    try {
      fills = await fetchFills(m, since);
    } catch (e) {
      log.warn(`[live] fills ${m.symbol}: ${e.message}`);
      return null;
    }
    const entry = Number(plan.entry_fill) || 0;
    let gross = 0;
    let fees = 0;
    let closed = 0;
    let notional = 0;
    for (const f of fills) {
      if (f.product_id != null && Number(f.product_id) !== Number(m.productId)) continue;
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
    for (let i = (Number(plan.tp_index) || 0); i < tps.length - 1; i++) {
      const size = Math.floor((plan.size_contracts * (risk.tp_split[i] || 0)) / 100);
      if (size < 1) continue;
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
    const tps = plan.take_profits || [];
    if (tps.length) body.bracket_take_profit_price = String(roundToTick(tps[tps.length - 1], m.tick));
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
            orders: { ...(plan.orders || {}), entry_client_id: body.client_order_id, submission_unknown: true, entry_submitted_at: at },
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
      orders: { ...(plan.orders || {}), entry: order.id, entry_client_id: body.client_order_id },
      entry_fill: filled ? Number(order.average_fill_price) : null,
      remaining: Math.floor(plan.size_contracts),
      opened_at: filled ? at : null,
      fills: [...(plan.fills || []), ...(filled ? [{ type: 'entry', price: Number(order.average_fill_price), contracts: body.size, at }] : [])],
      updated_at: at,
    };
    const events = [{ kind: 'order', message: `LIVE ${body.order_type === 'market_order' ? 'market' : 'limit'} ${body.side} ${body.size} ${m.symbol}${body.limit_price ? ` @ ${body.limit_price}` : ''} · SL ${body.bracket_stop_loss_price || '—'} · TP ${body.bracket_take_profit_price || '—'} (order ${order.id})` }];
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

  /** Mark a plan closed, booking realized P&L from Delta fills (or the estimate we already have). */
  async function finalize(plan, reason, fallbackExit = null) {
    const rz = await realizedFromFills(plan);
    const before = Number(plan.realized_pnl) || 0;
    const realized = rz ? rz.pnl : before;
    return {
      ...plan,
      status: 'closed', remaining: 0, closed_at: iso(), close_reason: reason, updated_at: iso(),
      orders: { ...(plan.orders || {}), close_intent: null, pending_cancel: [] },
      exit_price: rz ? rz.exit : fallbackExit,
      realized_pnl: realized,
      fees: rz ? rz.fees : plan.fees,
      fills: [...(plan.fills || []), { type: reason, price: rz ? rz.exit : fallbackExit, contracts: Number(plan.remaining) || null, pnl: r2(realized - before), at: iso() }],
    };
  }

  /**
   * The plan owns no contracts any more: cancel its leftover orders, then finalize.
   * Orders whose cancellation cannot be confirmed are kept for retry and the plan stays open,
   * so a stale reduce-only order can never silently act on a later position.
   */
  async function settleFlat(plan, reason, fallbackExit = null) {
    const m = MARKETS[plan.asset];
    const orders = plan.orders || {};
    const { unresolved } = await cancelIds(plan, [...(orders.tps || []), ...(orders.pending_cancel || [])]);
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
    return { plan: done, events: [], changed: true, final: true };
  }

  async function close(plan, percent = 100, reason = 'manual_close', riskSettings, closeClientId = null) {
    const risk = mergeRisk(riskSettings);
    const m = marketOf(plan);
    if (!(percent > 0 && percent <= 100)) throw new Error('Close percentage must be greater than 0 and no more than 100');
    const pos = await positionFor(plan);
    const clearIntent = (p) => ({ ...p, orders: { ...(p.orders || {}), close_intent: null } });
    if (!pos) {
      const flat = await settleFlat(clearIntent(plan), reason);
      return {
        plan: flat.plan,
        events: [{ kind: 'close', message: `No open ${m.symbol} position on Delta — exchange state confirmed flat` }, ...flat.events],
      };
    }
    const signedSize = Number(pos.size);
    if (Math.sign(signedSize) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position side does not match this ${plan.side} plan; manual reconciliation required`);
    }
    const total = Math.abs(signedSize);
    // Only ever close the contracts this plan owns; manual contracts on the same market stay untouched.
    const own = ownedContracts(plan, total);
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
    const filled = Math.min(size, total - afterAbs);
    const remaining = Math.max(0, own.owned - filled);
    const est = px && plan.entry_fill ? (px - Number(plan.entry_fill)) * dirOf(plan.side) * filled * m.contractValue - px * filled * m.contractValue * risk.taker_fee : 0;
    const events = [{ kind: 'close', message: `LIVE close ${filled}/${own.owned} ${m.symbol} (${reason}) — order ${o.id || 'confirmed'}${own.excess ? `; ${own.excess} contract(s) on Delta are not ARTHA's and were left untouched` : ''}` }];
    const closedPart = {
      ...plan, remaining, updated_at: iso(), orders: { ...(plan.orders || {}), close_intent: null },
      realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
      fills: [...(plan.fills || []), { type: reason, price: px, contracts: filled, pnl: r2(est), at: iso() }],
    };
    if (!remaining) {
      // The partial-close fill is already booked above; finalize corrects it from Delta fills.
      const flat = await settleFlat({ ...closedPart, remaining: 0 }, reason, px);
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
    try {
      await delta.put('/v2/orders/bracket', { id: plan.orders && plan.orders.entry, product_id: m.productId, product_symbol: m.symbol, bracket_stop_loss_price: stop, bracket_stop_trigger_method: 'mark_price' });
    } catch (e) {
      // Only a definite "bracket not found" response permits the position-level fallback.
      // A timeout/network failure is ambiguous: the PUT may already have succeeded.
      if (!isNotFoundError(e)) throw e;
      await delta.post('/v2/orders/bracket', {
        product_id: m.productId,
        product_symbol: m.symbol,
        stop_loss_order: { order_type: 'market_order', stop_price: stop },
        bracket_stop_trigger_method: 'mark_price',
      });
    }
    return { plan: { ...plan, stop_loss: Number(stop), updated_at: iso() }, events: [{ kind: 'modify', message: `LIVE stop for ${m.symbol} moved to ${stop}` }] };
  }

  /** Cancel a resting entry. A partly filled entry becomes an open position, never "cancelled". */
  async function cancelEntry(plan, action = {}) {
    const m = marketOf(plan);
    const orders = plan.orders || {};
    const ids = [orders.entry, ...(orders.tps || [])];
    if (orders.entry == null && orders.submission_unknown && orders.entry_client_id) {
      // The entry id is unknown: find the order by its client id before declaring anything cancelled.
      const found = await lookupClientOrder(orders.entry_client_id);
      if (found.order) {
        if (['open', 'pending'].includes(String(found.order.state || '').toLowerCase())) ids.unshift(found.order.id);
      } else {
        const age = nowMs() - (Date.parse(orders.entry_submitted_at || plan.updated_at || plan.created_at || '') || 0);
        if (!(age >= ENTRY_UNKNOWN_GRACE_MS)) {
          throw new Error(`The ${m.symbol} entry is still being reconciled with Delta (client order ${orders.entry_client_id}); try cancelling again in a minute`);
        }
      }
    }
    await cancelOrders(plan, ids);
    const pos = await positionFor(plan);
    const at = iso();
    if (pos) {
      const signed = Number(pos.size);
      if (Math.sign(signed) !== dirOf(plan.side)) throw new Error(`Delta ${m.symbol} position side does not match this ${plan.side} plan; manual reconciliation required`);
      const abs = Math.abs(signed);
      const owned = Math.min(abs, Math.floor(Number(plan.size_contracts) || abs));
      return {
        plan: {
          ...plan, status: 'open', remaining: owned, entry_fill: Number(pos.entry_price) || plan.entry_fill || null, opened_at: plan.opened_at || at,
          orders: { ...orders, submission_unknown: false, entry_cancelled_at: at },
          fills: [...(plan.fills || []), { type: 'entry', price: Number(pos.entry_price) || null, contracts: owned, at }],
          notes: `Entry cancelled after a partial fill; ${owned} contract(s) remain open on Delta.`,
          updated_at: at,
        },
        events: [{ kind: 'risk', message: `LIVE ${plan.asset} entry was cancelled after ${owned} contract(s) filled. They remain open and tracked by ARTHA${abs > owned ? `; ${abs - owned} more contract(s) on Delta are not ARTHA's` : ''}. Check the exchange stop on Delta or close the position.` }],
      };
    }
    return {
      plan: { ...plan, status: 'cancelled', closed_at: at, close_reason: action.reason || 'cancelled', updated_at: at, orders: { ...orders, submission_unknown: false } },
      events: [{ kind: 'cancel', message: `LIVE cancelled ${plan.side} ${plan.asset} (${action.reason || 'manual'})` }],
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
      found = await lookupClientOrder(id);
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
    const reduction = Math.max(0, tracked - Math.min(freshAbs, tracked));
    if (filled > reduction) {
      return hold(`Close order ${id} for ${plan.asset} filled ${filled} contract(s) but the ${m.symbol} position only reflects ${reduction}; waiting for Delta's position to catch up.`, 'lag');
    }
    const at = iso();
    const est = plan.entry_fill ? (px - Number(plan.entry_fill)) * dirOf(plan.side) * filled * m.contractValue - px * filled * m.contractValue * risk.taker_fee : 0;
    const remaining = tracked - reduction;
    const fills = [...(plan.fills || []), { type: reason, price: px, contracts: filled, pnl: r2(est), at }];
    if (reduction > filled) fills.push({ type: 'exchange_reduce', price: null, contracts: reduction - filled, pnl: 0, at });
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

  /** Reconcile plans with exchange state. Returns { plans, state, events } */
  async function sync(plans, riskSettings) {
    const risk = mergeRisk(riskSettings);
    // Reconciliation must fail closed. Treating a failed positions request as [] would
    // incorrectly mark every tracked live position as closed and corrupt the local ledger.
    const [positions, orders, wallet] = await Promise.all([
      delta.get('/v2/positions/margined'),
      delta.get('/v2/orders', { states: 'open,pending' }),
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
    const events = [];
    const preUpdated = new Map();
    // Resolve ambiguous entry POST outcomes by Delta's stable client order ID.
    // A lookup failure is NOT proof that the POST was rejected.
    for (const plan of plans.filter((p) => p.mode === 'live' && p.status === 'placed' && p.orders && p.orders.submission_unknown && p.orders.entry_client_id)) {
      const m = MARKETS[plan.asset];
      let found;
      try {
        found = await lookupClientOrder(plan.orders.entry_client_id);
      } catch (e) {
        if (notice(`entry-lookup:${plan.id}`)) events.push({ kind: 'risk', message: `Entry ${plan.asset} client-order lookup failed: ${e.message}. Outcome remains unknown; no retry was sent.` });
        continue;
      }
      if (found.notFound) {
        const age = nowMs() - (Date.parse(plan.orders.entry_submitted_at || plan.updated_at || plan.created_at || '') || 0);
        const pos = m && bySymbol[m.symbol];
        const flat = !pos || Number(pos.size) === 0;
        if (m && age >= ENTRY_UNKNOWN_GRACE_MS && flat && !ordersOn(m).length) {
          const at = iso();
          preUpdated.set(plan.id, {
            ...plan, status: 'cancelled', close_reason: 'entry_not_received', closed_at: at, updated_at: at,
            orders: { ...plan.orders, submission_unknown: false },
            notes: 'Delta has no record of this entry and the market is flat; nothing was executed.',
          });
          events.push({ kind: 'cancel', message: `Delta has no record of the ${plan.asset} entry (client order ${plan.orders.entry_client_id}) ${Math.round(age / 1000)}s after submission, and ${m.symbol} is flat with no open orders. Nothing was executed; it is safe to place the trade again.` });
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
    for (const [symbol, list] of activeBySymbol) {
      if (list.length > 1) throw new Error(`Multiple active ARTHA plans exist for ${symbol}; exchange position ownership is ambiguous and reconciliation is locked`);
      const position = bySymbol[symbol];
      const size = position ? Number(position.size) : 0;
      if (size && Math.sign(size) !== dirOf(list[0].side)) {
        throw new Error(`Delta ${symbol} position side conflicts with the active ARTHA plan; reconciliation is locked`);
      }
      const own = ownedContracts(list[0], Math.abs(size));
      if (size && own.excess > 0) {
        throw new Error(`Delta ${symbol} position (${Math.abs(size)} contracts) is larger than the ARTHA plan can account for (${own.limit}); manual contracts on the same market make ownership ambiguous, so reconciliation is locked. Close the extra contracts on Delta to unlock.`);
      }
    }

    const updated = [];
    for (const originalPlan of plans.filter((p) => p.mode === 'live' && (p.status === 'placed' || p.status === 'open'))) {
      let plan = current(originalPlan);
      let changed = preUpdated.has(plan.id);
      if (plan.status === 'cancelled') { updated.push(plan); continue; }
      const m = MARKETS[plan.asset];
      let pos = bySymbol[m.symbol];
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
      if (plan.status === 'placed' && abs && Math.sign(size) === dirOf(plan.side)) {
        const at = iso();
        const owned = ownedContracts(plan, abs).owned;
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
        // A reduce-only target (or a manual trim on Delta) filled.
        const reduced = tracked - abs;
        const tpIndex = Number(plan.tp_index) || 0;
        const tpPrice = Number((plan.take_profits || [])[tpIndex]) || null;
        const entry = Number(plan.entry_fill) || 0;
        const est = tpPrice && entry > 0 ? (tpPrice - entry) * dirOf(plan.side) * reduced * m.contractValue - tpPrice * reduced * m.contractValue * risk.maker_fee : 0;
        const at = iso();
        let next = {
          ...plan, remaining: abs, tp_index: tpIndex + 1, updated_at: at,
          realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
          fills: [...(plan.fills || []), { type: 'take_profit', price: tpPrice, contracts: reduced, pnl: r2(est), at, estimated: true }],
        };
        events.push({ kind: 'fill', message: `LIVE ${m.symbol} reduced to ${abs} contracts (target hit)` });
        if (risk.breakeven_after_tp1 && tpIndex === 0 && entry > 0) {
          try {
            const r = await moveStop(next, entry);
            next = r.plan;
            events.push({ ...r.events[0], message: `${r.events[0].message} (breakeven after TP1)` });
          } catch (e) {
            events.push({ kind: 'error', message: `Breakeven stop failed: ${e.message}` });
          }
        }
        updated.push(next);
      } else if (plan.status === 'open' && abs > tracked) {
        // The entry kept filling after the plan opened (bounded by the ownership check above).
        const at = iso();
        updated.push({
          ...plan, remaining: abs, entry_fill: Number(pos.entry_price) || plan.entry_fill, updated_at: at,
          fills: [...(plan.fills || []), { type: 'entry', price: Number(pos.entry_price) || null, contracts: abs - tracked, at }],
        });
        events.push({ kind: 'fill', message: `LIVE ${m.symbol} entry filled further: ${abs}/${plan.size_contracts} contracts` });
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
    return {
      plans: updated,
      events,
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

  return { apply, sync, execute, close, moveStop, cancelEntry, placePartialTargets, realizedFromFills };
}
