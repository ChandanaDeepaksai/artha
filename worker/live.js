// Live execution on Delta Exchange: maps engine actions to real orders.
// Entry orders carry an exchange-side bracket (stop loss + final target), so protection
// stays in place even if this worker goes offline. Intermediate targets are reduce-only limits.
// Realized P&L comes from Delta's own fills (price, size, commission) once a position closes.
import { MARKETS, roundToTick } from '../public/trade/js/core/markets.js';
import { mergeRisk, entryRef } from '../public/trade/js/core/risk.js';

const opposite = (side) => (side === 'long' ? 'sell' : 'buy');
const dirOf = (side) => (side === 'long' ? 1 : -1);
const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const cid = (plan, tag) => `ar${String(plan.id).replace(/-/g, '').slice(0, 14)}${tag}`.slice(0, 32);

export function createLive(delta, { log = console, now = () => new Date() } = {}) {
  const iso = () => now().toISOString();

  async function ensureLeverage(m, lev) {
    // Never submit an entry if the exchange did not confirm the requested leverage.
    await delta.post(`/v2/products/${m.productId}/orders/leverage`, { leverage: String(lev) });
  }

  /** Realized P&L of the position from Delta fills since it opened (reducing fills minus all commissions). */
  async function realizedFromFills(plan) {
    const m = MARKETS[plan.asset];
    const since = Date.parse(plan.opened_at || plan.created_at || '') || 0;
    let fills;
    try {
      fills = (await delta.get('/v2/fills', { product_ids: String(m.productId), start_time: String(Math.max(0, since - 120000) * 1000), page_size: 50 })) || [];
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
    const ids = [];
    const events = [];
    for (let i = (Number(plan.tp_index) || 0); i < tps.length - 1; i++) {
      const size = Math.floor((plan.size_contracts * (risk.tp_split[i] || 0)) / 100);
      if (size < 1) continue;
      try {
        const o = await delta.post('/v2/orders', {
          product_id: m.productId, product_symbol: m.symbol, size, side: opposite(plan.side), order_type: 'limit_order',
          limit_price: String(roundToTick(tps[i], m.tick)), reduce_only: true, time_in_force: 'gtc', client_order_id: cid(plan, `t${i + 1}`),
        });
        ids.push(o.id);
        events.push({ kind: 'order', message: `LIVE TP${i + 1}: reduce-only ${opposite(plan.side)} ${size} ${m.symbol} @ ${tps[i]}` });
      } catch (e) {
        events.push({ kind: 'error', message: `TP${i + 1} order failed: ${e.message}` });
      }
    }
    return { plan: { ...plan, orders: { ...(plan.orders || {}), tps: ids } }, events };
  }

  async function execute(plan, price, riskSettings) {
    const risk = mergeRisk(riskSettings);
    const m = MARKETS[plan.asset];
    if (!m) throw new Error(`No market for ${plan.asset}`);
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
    } catch (e) {
      // A timeout can happen after Delta accepted the order. Keep the plan active with
      // the deterministic client id so reconciliation can find it; never blind-retry.
      if (e && (e.code === 'ETIMEDOUT' || /may have accepted the request|fetch failed|network error/i.test(e.message || ''))) {
        const at = iso();
        return {
          plan: {
            ...plan,
            status: 'placed',
            orders: { ...(plan.orders || {}), entry_client_id: body.client_order_id, submission_unknown: true },
            notes: 'Delta order submission outcome is unknown. Reconcile with Delta before retrying.',
            updated_at: at,
          },
          events: [{ kind: 'risk', message: `LIVE entry submission outcome unknown for ${m.symbol}; client order id ${body.client_order_id}. Do not retry until reconciled.` }],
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

  async function cancelOrders(plan, ids) {
    const m = MARKETS[plan.asset];
    const failures = [];
    for (const id of [...new Set(ids.filter(Boolean))]) {
      try {
        await delta.del('/v2/orders', { id, product_id: m.productId });
      } catch (e) {
        log.warn(`[live] cancel ${id}: ${e.message}`);
        failures.push(`${id}: ${e.message}`);
      }
    }
    if (failures.length) throw new Error(`Could not confirm cancellation of live orders (${failures.join('; ')}); plan state was not changed`);
  }

  async function positionFor(plan) {
    const m = MARKETS[plan.asset];
    const res = await delta.get('/v2/positions', { product_id: m.productId });
    if (Array.isArray(res)) {
      const p = res.find((row) => Number(row.product_id) === Number(m.productId) || row.product_symbol === m.symbol) || null;
      if (!p) return null;
      if (p.size == null || p.size === '' || !Number.isFinite(Number(p.size))) throw new Error(`Delta position response for ${m.symbol} has an invalid size`);
      return Number(p.size) ? p : null;
    }
    if (!res || typeof res !== 'object' || res.size == null || res.size === '' || !Number.isFinite(Number(res.size))) {
      throw new Error(`Delta position response for ${m.symbol} is invalid; refusing to assume the position is flat`);
    }
    return Number(res.size) ? res : null;
  }

  /** Mark a plan closed, booking realized P&L from Delta fills (or the estimate we already have). */
  async function finalize(plan, reason, fallbackExit = null) {
    const rz = await realizedFromFills(plan);
    const before = Number(plan.realized_pnl) || 0;
    const realized = rz ? rz.pnl : before;
    return {
      ...plan,
      status: 'closed', remaining: 0, closed_at: iso(), close_reason: reason, updated_at: iso(),
      orders: { ...(plan.orders || {}), close_intent: null },
      exit_price: rz ? rz.exit : fallbackExit,
      realized_pnl: realized,
      fees: rz ? rz.fees : plan.fees,
      fills: [...(plan.fills || []), { type: reason, price: rz ? rz.exit : fallbackExit, contracts: Number(plan.remaining) || null, pnl: r2(realized - before), at: iso() }],
    };
  }

  async function close(plan, percent = 100, reason = 'manual_close', riskSettings, clientOrderId = null) {
    const risk = mergeRisk(riskSettings);
    const m = MARKETS[plan.asset];
    const pos = await positionFor(plan);
    if (!pos) {
      await cancelOrders(plan, (plan.orders && plan.orders.tps) || []);
      return { plan: await finalize(plan, reason), events: [{ kind: 'close', message: `No open ${m.symbol} position on Delta — exchange state confirmed flat` }] };
    }
    const signedSize = Number(pos.size);
    if (Math.sign(signedSize) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position side does not match this ${plan.side} plan; manual reconciliation required`);
    }
    if (!(percent > 0 && percent <= 100)) throw new Error('Close percentage must be greater than 0 and no more than 100');
    const total = Math.abs(signedSize);
    const size = percent >= 100 ? total : Math.max(1, Math.floor((total * percent) / 100));
    const o = await delta.post('/v2/orders', { product_id: m.productId, product_symbol: m.symbol, size, side: signedSize > 0 ? 'sell' : 'buy', order_type: 'market_order', reduce_only: true, client_order_id: clientOrderId || cid(plan, 'c') });
    const px = Number(o && o.average_fill_price) || null;
    if (!o || !Number.isFinite(Number(o.unfilled_size)) || Number(o.unfilled_size) !== 0 || !(px > 0)) {
      throw new Error(`Delta close order outcome is not fully confirmed for ${m.symbol}; reconciliation required before retrying`);
    }
    const after = await positionFor(plan);
    const remaining = after ? Math.abs(Number(after.size)) : 0;
    if (after && Math.sign(Number(after.size)) !== dirOf(plan.side)) {
      throw new Error(`Delta ${m.symbol} position changed side during close; manual reconciliation required`);
    }
    if (remaining >= total) {
      throw new Error(`Delta close order reported filled but the ${m.symbol} position did not decrease; reconciliation required`);
    }
    const filled = total - remaining;
    const events = [{ kind: 'close', message: `LIVE close ${filled}/${total} ${m.symbol} (${reason}) — order ${o.id || 'confirmed'}` }];
    if (!remaining) {
      await cancelOrders(plan, (plan.orders && plan.orders.tps) || []);
      return { plan: await finalize(plan, reason, px), events };
    }
    const est = px && plan.entry_fill ? (px - Number(plan.entry_fill)) * dirOf(plan.side) * filled * m.contractValue - px * filled * m.contractValue * risk.taker_fee : 0;
    return {
      plan: {
        ...plan, remaining, updated_at: iso(), orders: { ...(plan.orders || {}), close_intent: null },
        realized_pnl: r2((Number(plan.realized_pnl) || 0) + est),
        fills: [...(plan.fills || []), { type: reason, price: px, contracts: filled, pnl: r2(est), at: iso() }],
      },
      events,
    };
  }

  async function moveStop(plan, price) {
    const m = MARKETS[plan.asset];
    const stop = String(roundToTick(price, m.tick));
    try {
      await delta.put('/v2/orders/bracket', { id: plan.orders && plan.orders.entry, product_id: m.productId, product_symbol: m.symbol, bracket_stop_loss_price: stop, bracket_stop_trigger_method: 'mark_price' });
    } catch (e) {
      // Only a definite "bracket not found" response permits the position-level fallback.
      // A timeout/network failure is ambiguous: the PUT may already have succeeded.
      if (!/bracket order not found|not found|404/i.test(String(e && e.message))) throw e;
      await delta.post('/v2/orders/bracket', {
        product_id: m.productId,
        product_symbol: m.symbol,
        stop_loss_order: { order_type: 'market_order', stop_price: stop },
        bracket_stop_trigger_method: 'mark_price',
      });
    }
    return { plan: { ...plan, stop_loss: Number(stop), updated_at: iso() }, events: [{ kind: 'modify', message: `LIVE stop for ${m.symbol} moved to ${stop}` }] };
  }

  async function apply(plan, action, price, riskSettings) {
    switch (action.type) {
      case 'execute': return execute(plan, price, riskSettings);
      case 'cancel':
        if (plan.status === 'open') return close(plan, 100, 'cancelled_by_author', riskSettings, action.clientOrderId);
        await cancelOrders(plan, [plan.orders && plan.orders.entry, ...((plan.orders && plan.orders.tps) || [])]);
        return { plan: { ...plan, status: 'cancelled', closed_at: iso(), close_reason: action.reason || 'cancelled' }, events: [{ kind: 'cancel', message: `LIVE cancelled ${plan.side} ${plan.asset} (${action.reason || 'manual'})` }] };
      case 'close': return close(plan, action.percent || 100, action.reason ? String(action.reason).toLowerCase().replace(/[^a-z]+/g, '_') : 'manual_close', riskSettings, action.clientOrderId);
      case 'move_sl': return moveStop(plan, action.price);
      case 'set_tps': {
        await cancelOrders(plan, (plan.orders && plan.orders.tps) || []);
        const next = { ...plan, take_profits: action.prices, tp_index: 0, orders: { ...(plan.orders || {}), tps: [] } };
        return placePartialTargets(next, riskSettings);
      }
      default: return { plan, events: [] };
    }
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
    for (const p of positions) {
      const rawSize = p && p.size;
      if (!p || rawSize == null || rawSize === '' || !Number.isFinite(Number(rawSize)) || !(p.product_symbol || (p.product && p.product.symbol))) {
        throw new Error('Delta positions contain a malformed row; live reconciliation aborted');
      }
    }
    const bySymbol = Object.fromEntries(positions.map((p) => [p.product_symbol || (p.product && p.product.symbol), p]));
    const events = [];
    const preUpdated = new Map();
    // Resolve ambiguous entry POST outcomes by Delta's stable client order ID.
    // A lookup failure or missing order is NOT proof that the POST was rejected.
    for (const plan of plans.filter((p) => p.mode === 'live' && p.status === 'placed' && p.orders && p.orders.submission_unknown && p.orders.entry_client_id)) {
      try {
        const order = await delta.get(`/v2/orders/client_order_id/${encodeURIComponent(plan.orders.entry_client_id)}`);
        if (!order || order.id == null || order.size == null || order.unfilled_size == null || order.unfilled_size === '' || !Number.isFinite(Number(order.size)) || !Number.isFinite(Number(order.unfilled_size)) || Number(order.size) < 1 || Number(order.unfilled_size) < 0 || Number(order.unfilled_size) > Number(order.size)) {
          events.push({ kind: 'risk', message: `Entry ${plan.asset} remains unresolved: Delta returned no valid order details for client id ${plan.orders.entry_client_id}; no retry was sent.` });
          continue;
        }
        const state = String(order.state || '').toLowerCase();
        if (!['open', 'pending', 'closed', 'cancelled'].includes(state)) {
          events.push({ kind: 'risk', message: `Entry ${plan.asset} remains unresolved: unexpected Delta order state ${state || '(missing)'}; no retry was sent.` });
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
            events.push({ kind: 'risk', message: `Entry ${plan.asset} has a reported fill but no valid average fill price; reconciliation remains locked.` });
            continue;
          }
          if (filled > 0) {
            next.orders.entry_filled_size = filled;
            next.orders.entry_average_fill_price = Number(order.average_fill_price);
          }
          events.push({ kind: 'info', message: `Delta entry order ${order.id} reconciled (${state}); waiting for the position snapshot. No replacement order was sent.` });
        }
        preUpdated.set(plan.id, next);
      } catch (e) {
        events.push({ kind: 'risk', message: `Entry ${plan.asset} client-order lookup failed: ${e.message}. Outcome remains unknown; no retry was sent.` });
      }
    }
    const activePlans = plans.filter((p) => p.mode === 'live' && ['placed', 'open'].includes(p.status));
    const activeBySymbol = new Map();
    for (const plan of activePlans) {
      const symbol = MARKETS[plan.asset] && MARKETS[plan.asset].symbol;
      if (!symbol) throw new Error(`Live plan ${plan.id} has an unknown market; reconciliation aborted`);
      const list = activeBySymbol.get(symbol) || [];
      list.push(plan);
      activeBySymbol.set(symbol, list);
    }
    for (const [symbol, list] of activeBySymbol) {
      if (list.length > 1) throw new Error(`Multiple active ARTHA plans exist for ${symbol}; exchange position ownership is ambiguous and reconciliation is locked`);
      const position = bySymbol[symbol];
      if (position && Number(position.size) !== 0 && Math.sign(Number(position.size)) !== dirOf(list[0].side)) {
        throw new Error(`Delta ${symbol} position side conflicts with the active ARTHA plan; reconciliation is locked`);
      }
    }
    const updated = [];
    for (const originalPlan of plans.filter((p) => p.mode === 'live' && (p.status === 'placed' || p.status === 'open'))) {
      const plan = preUpdated.get(originalPlan.id) || originalPlan;
      if (preUpdated.has(plan.id) && plan.status === 'cancelled') { updated.push(plan); continue; }
      const m = MARKETS[plan.asset];
      const pos = bySymbol[m.symbol];
      const size = pos ? Number(pos.size) : 0;
      if (plan.status === 'placed' && size && Math.sign(size) === dirOf(plan.side)) {
        const at = iso();
        let next = { ...plan, status: 'open', entry_fill: Number(pos.entry_price) || plan.entry_fill, remaining: Math.abs(size), opened_at: at, fills: [...(plan.fills || []), { type: 'entry', price: Number(pos.entry_price) || null, contracts: Math.abs(size), at }] };
        events.push({ kind: 'fill', message: `LIVE ${plan.side} ${m.symbol} filled at ${pos.entry_price}` });
        const tp = await placePartialTargets(next, riskSettings);
        next = tp.plan;
        events.push(...tp.events);
        updated.push(next);
      } else if (plan.status === 'open' && !size) {
        await cancelOrders(plan, (plan.orders && plan.orders.tps) || []);
        const done = await finalize(plan, plan.close_reason || 'exchange_closed');
        updated.push(done);
        events.push({ kind: 'close', message: `LIVE ${plan.side} ${m.symbol} closed on Delta (stop/target) · ${done.realized_pnl >= 0 ? '+' : ''}${Number(done.realized_pnl).toFixed(2)} USD` });
      } else if (plan.status === 'placed' && preUpdated.has(plan.id)) {
        updated.push(plan);
      } else if (plan.status === 'open' && size && Math.abs(size) < Number(plan.remaining)) {
        // A reduce-only target (or a manual trim on Delta) filled.
        let next = { ...plan, remaining: Math.abs(size), tp_index: (Number(plan.tp_index) || 0) + 1, updated_at: iso() };
        events.push({ kind: 'fill', message: `LIVE ${m.symbol} reduced to ${Math.abs(size)} contracts (target hit)` });
        if (risk.breakeven_after_tp1 && (Number(plan.tp_index) || 0) === 0 && Number(plan.entry_fill) > 0) {
          try {
            const r = await moveStop(next, Number(plan.entry_fill));
            next = r.plan;
            events.push({ ...r.events[0], message: `${r.events[0].message} (breakeven after TP1)` });
          } catch (e) {
            events.push({ kind: 'error', message: `Breakeven stop failed: ${e.message}` });
          }
        }
        updated.push(next);
      }
    }
    const usd = wallet.find((w) => String(w.asset_symbol || '').toUpperCase() === 'USD');
    if (!usd || usd.balance == null || usd.balance === '' || !Number.isFinite(Number(usd.balance)) || !(Number(usd.balance) > 0)) {
      throw new Error('Delta USD wallet balance is missing or invalid; live reconciliation aborted');
    }
    if (usd.available_balance == null || usd.available_balance === '' || !Number.isFinite(Number(usd.available_balance)) || Number(usd.available_balance) < 0) {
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
        positions: positions.map((p) => ({ symbol: p.product_symbol, size: Number(p.size), entry: Number(p.entry_price), liq: Number(p.liquidation_price) || null, margin: Number(p.margin) || null, upnl: Number(p.unrealized_pnl) || null })),
        orders: orders.map((o) => ({ id: o.id, symbol: o.product_symbol, side: o.side, size: o.size, type: o.order_type, stop: o.stop_order_type, price: o.limit_price || o.stop_price, state: o.state })),
      },
    };
  }

  // Portfolio-wide cancellation/close is intentionally unavailable to automatic code.
  // It can affect manual positions and orders unrelated to ARTHA. Use only a separately
  // designed, explicitly confirmed account-level emergency workflow if ever required.

  return { apply, sync, execute, close, moveStop, placePartialTargets, realizedFromFills };
}
