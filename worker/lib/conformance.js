// Testnet-only API conformance run (see worker/scripts/testnet-conformance.js for usage).
//
// It places and cancels the smallest possible orders on Delta's DEMO exchange to check, with the
// operator's own key, the exchange behaviours ARTHA's live-trading safety logic depends on and that
// cannot be verified from public endpoints (docs/LIVE_TRADING_READINESS_AUDIT.md §3):
//   * a market entry with an exchange bracket fills and says so in its response;
//   * the real-time position endpoint reflects the fill at once (the margined list may lag);
//   * the bracket's stop-loss leg is recognised by ARTHA's protection monitor (isProtectiveStop);
//   * moving the stop of an open position by editing that leg works (PUT /v2/orders);
//   * ARTHA's own protection stop (a reduce-only stop-market order for its contracts) is accepted and
//     recognised;
//   * finished orders can be found again by client order id, directly or in the order history;
//   * an unknown client order id, a repeated cancel and a cancel of a filled order are reported in a way
//     ARTHA recognises (leftover cancels must resolve when a trade ends);
//   * order ids increase over time (realized P&L skips fills of orders older than the trade's entry);
//   * the leverage endpoint confirms the requested leverage; the account has a USD wallet row.
// It refuses to run anywhere but testnet and always tries to leave the demo account flat.
import { MARKETS, roundToTick } from '../../public/trade/js/core/markets.js';
import { isNotFoundError, isProtectiveStop, MAX_CLOCK_SKEW_MS } from '../live.js';

const describe = (e) => `HTTP ${e && e.status != null ? e.status : '?'} ${(e && e.code) || ''} ${(e && e.message) || e}`.replace(/\s+/g, ' ').trim();

export async function runConformance({
  delta, asset = 'BTC', log = { info() {} }, now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  randomId = () => Math.random().toString(36).slice(2, 8), lagPollMs = 500, lagMaxMs = 12000,
}) {
  if (!delta || delta.env !== 'testnet') throw new Error('The conformance run places real orders, so it only runs against Delta testnet (DELTA_ENV=testnet).');
  const checks = [];
  const add = (name, status, detail, critical = false) => {
    checks.push({ name, status, detail, critical });
    log.info(`${status.toUpperCase().padEnd(4)}  ${name}: ${detail}`);
  };
  await delta.refreshProducts();
  const m = MARKETS[asset];
  if (!m || m.verifiedEnv !== 'testnet') throw new Error(`${asset} product metadata for testnet could not be loaded`);
  const pid = m.productId;
  const tag = `arcf${String(randomId()).replace(/[^a-z0-9]/gi, '').slice(0, 8)}`;
  const startedAt = now();
  const onProduct = (o) => o && (o.product_symbol === m.symbol || (o.product_id != null && Number(o.product_id) === Number(pid)));
  const openOrders = async () => {
    const rows = await delta.get('/v2/orders', { product_ids: String(pid), states: 'open,pending' });
    if (!Array.isArray(rows)) throw new Error('open orders response is not a list');
    return rows.filter(onProduct);
  };
  const position = async () => {
    const p = await delta.get('/v2/positions', { product_id: pid });
    const row = Array.isArray(p) ? p.find(onProduct) : p;
    return Number(row && row.size) || 0;
  };
  const lookup = async (clientId) => {
    try {
      const o = await delta.get(`/v2/orders/client_order_id/${encodeURIComponent(clientId)}`);
      if (o == null || (typeof o === 'object' && !Array.isArray(o) && !Object.keys(o).length)) return { notFound: true, how: 'an empty result' };
      return { order: o };
    } catch (e) {
      return isNotFoundError(e) ? { notFound: true, how: describe(e) } : { error: describe(e) };
    }
  };
  const inHistory = async (clientId) => {
    if (typeof delta.getPage !== 'function') return false;
    const res = await delta.getPage('/v2/orders/history', { product_ids: String(pid), start_time: String(Math.max(0, startedAt - 120000) * 1000), page_size: 50 });
    return Array.isArray(res && res.result) && res.result.some((o) => o && o.client_order_id === clientId);
  };
  const filledNow = (o) => !!(o && Number(o.unfilled_size) === 0 && Number(o.average_fill_price) > 0);

  if ((await position()) !== 0 || (await openOrders()).length) {
    throw new Error(`The demo account already has a ${m.symbol} position or open ${m.symbol} orders. Close/cancel them (or use a clean demo account) and run again.`);
  }
  try {
    const tickers = await delta.tickers();
    const px = Number(tickers && tickers[asset] && tickers[asset].mark_price);
    if (!(px > 0)) throw new Error(`no mark price for ${m.symbol}`);

    try {
      const c = await delta.clockSkew();
      const excess = Math.abs(Number(c.skewMs)) - (Number(c.uncertaintyMs) || 0);
      add('server clock', excess > MAX_CLOCK_SKEW_MS ? 'fail' : 'pass', `${c.skewMs} ms vs Delta (±${c.uncertaintyMs} ms)`, true);
    } catch (e) { add('server clock', 'warn', `not measured: ${e.message}`); }

    const wallet = await delta.get('/v2/wallet/balances');
    const usd = Array.isArray(wallet) && wallet.find((w) => String(w.asset_symbol || '').toUpperCase() === 'USD');
    add('USD wallet row', usd ? 'pass' : 'fail', usd ? `balance ${usd.balance}, available ${usd.available_balance}` : `none (assets: ${Array.isArray(wallet) ? wallet.map((w) => w.asset_symbol).join(', ') : 'invalid response'}) — live reconciliation would lock`, true);

    const lev = await delta.post(`/v2/products/${pid}/orders/leverage`, { leverage: '2' });
    const levOk = lev && lev.leverage != null && Number(lev.leverage) === 2;
    add('leverage confirmation', levOk ? 'pass' : 'warn', `requested 2x, Delta answered ${JSON.stringify(lev && lev.leverage)}${levOk ? '' : ' — ARTHA refuses entries when the answer differs from the request'}`);

    // A resting limit entry with a bracket, far from the market: lookup, bracket edit, cancel, lookups again.
    const far = roundToTick(px * 0.8, m.tick);
    const restingId = `${tag}l`;
    const resting = await delta.post('/v2/orders', {
      product_id: pid, product_symbol: m.symbol, size: 1, side: 'buy', order_type: 'limit_order', limit_price: String(far), time_in_force: 'gtc',
      client_order_id: restingId, bracket_stop_loss_price: String(roundToTick(far * 0.9, m.tick)), bracket_take_profit_price: String(roundToTick(px * 1.2, m.tick)), bracket_stop_trigger_method: 'mark_price',
    });
    add('resting limit entry with a bracket', resting && resting.id != null && ['open', 'pending'].includes(String(resting.state)) ? 'pass' : 'fail', `id ${resting && resting.id}, state ${resting && resting.state}`, true);
    const l1 = await lookup(restingId);
    add('client order id lookup (open order)', l1.order && String(l1.order.id) === String(resting.id) ? 'pass' : 'fail', l1.order ? `state ${l1.order.state}` : (l1.how || l1.error), true);
    try {
      await delta.put('/v2/orders/bracket', { id: resting.id, product_id: pid, product_symbol: m.symbol, bracket_stop_loss_price: String(roundToTick(far * 0.92, m.tick)), bracket_stop_trigger_method: 'mark_price' });
      add('moving the stop of a resting entry (PUT /v2/orders/bracket)', 'pass', 'accepted', true);
    } catch (e) { add('moving the stop of a resting entry (PUT /v2/orders/bracket)', 'fail', describe(e), true); }
    await delta.del('/v2/orders', { id: resting.id, product_id: pid });
    const l2 = await lookup(restingId);
    const h2 = l2.order ? null : await inHistory(restingId);
    add('finding a cancelled order again', l2.order || h2 ? 'pass' : 'fail', l2.order ? `direct lookup: state ${l2.order.state}` : h2 ? `direct lookup: ${l2.how || l2.error}; found in the order history (ARTHA's fallback)` : `neither the direct lookup (${l2.how || l2.error}) nor the order history has it`, true);
    try {
      await delta.del('/v2/orders', { id: resting.id, product_id: pid });
      add('cancelling an order that is already cancelled', 'pass', 'accepted again (treated as gone)', true);
    } catch (e) {
      add('cancelling an order that is already cancelled', isNotFoundError(e) ? 'pass' : 'fail', `${describe(e)}${isNotFoundError(e) ? ' — recognised as "order gone"' : ' — NOT recognised: ARTHA would keep retrying leftover cancels; update isNotFoundError() before go-live'}`, true);
    }
    const unknown = await lookup(`${tag}zz`);
    add('unknown client order id', unknown.notFound ? 'pass' : 'fail', unknown.notFound ? `reported as ${unknown.how}` : (unknown.error || 'returned an order'), true);

    // A 1-contract market entry with a bracket: fill report, real-time position, protection detection.
    const sl = roundToTick(px * 0.95, m.tick);
    const tp = roundToTick(px * 1.05, m.tick);
    const entry = await delta.post('/v2/orders', {
      product_id: pid, product_symbol: m.symbol, size: 1, side: 'buy', order_type: 'market_order', client_order_id: `${tag}e`,
      bracket_stop_loss_price: String(sl), bracket_take_profit_price: String(tp), bracket_stop_trigger_method: 'mark_price',
    });
    add('market entry with a bracket reports its fill', filledNow(entry) ? 'pass' : 'fail', `state ${entry && entry.state}, unfilled ${entry && entry.unfilled_size}, average price ${entry && entry.average_fill_price}`, true);
    const t0 = now();
    let rtAt = null;
    let mgAt = null;
    while (now() - t0 <= lagMaxMs && (rtAt == null || mgAt == null)) {
      if (rtAt == null && (await position()) === 1) rtAt = now() - t0;
      if (mgAt == null) {
        const rows = await delta.get('/v2/positions/margined');
        if (Array.isArray(rows) && rows.some((r) => (r.product_symbol || (r.product && r.product.symbol)) === m.symbol && Number(r.size) === 1)) mgAt = now() - t0;
      }
      if (rtAt == null || mgAt == null) await sleep(lagPollMs);
    }
    add('real-time position shows the fill', rtAt != null && rtAt <= 2000 ? 'pass' : 'fail', rtAt == null ? `not within ${lagMaxMs} ms` : `after ${rtAt} ms`, true);
    add('margined positions delay', 'info', mgAt == null ? `more than ${lagMaxMs} ms` : `${mgAt} ms (ARTHA only uses this list for the account view)`);
    const legsOpen = await openOrders();
    const stops = legsOpen.filter((o) => isProtectiveStop(o, 'long'));
    const shape = legsOpen.map((o) => ({ id: o.id, side: o.side, state: o.state, order_type: o.order_type, stop_order_type: o.stop_order_type, reduce_only: o.reduce_only, size: o.size, stop_price: o.stop_price, limit_price: o.limit_price }));
    add('stop-loss leg recognised by the protection monitor', stops.length === 1 ? 'pass' : 'fail', `${stops.length} protective stop(s) among the open orders ${JSON.stringify(shape)}${stops.length === 1 ? '' : ' — ARTHA would raise false "no stop-loss" alarms or miss a stop; update isProtectiveStop() before go-live'}`, true);

    try {
      await delta.del('/v2/orders', { id: entry.id, product_id: pid });
      add('cancelling an order that already filled', 'pass', 'accepted (treated as gone)', true);
    } catch (e) {
      add('cancelling an order that already filled', isNotFoundError(e) ? 'pass' : 'fail', `${describe(e)}${isNotFoundError(e) ? ' — recognised as "order gone"' : ' — NOT recognised: leftover target cancels would never resolve after a trade ends; update isNotFoundError() before go-live'}`, true);
    }
    try {
      await delta.put('/v2/orders/bracket', { id: entry.id, product_id: pid, product_symbol: m.symbol, bracket_stop_loss_price: String(roundToTick(px * 0.94, m.tick)), bracket_stop_trigger_method: 'mark_price' });
      add('bracket edit on the filled entry', 'info', 'accepted (ARTHA edits the stop leg instead)');
    } catch (e) { add('bracket edit on the filled entry', 'info', `refused as expected: ${describe(e)}`); }
    if (stops.length === 1) {
      const leg = stops[0];
      const target = roundToTick(px * 0.94, m.tick);
      try {
        await delta.put('/v2/orders', { id: leg.id, product_id: pid, product_symbol: m.symbol, size: Number(leg.size) >= 1 ? Math.floor(Number(leg.size)) : 1, stop_price: String(target) });
        const after = (await openOrders()).find((o) => String(o.id) === String(leg.id));
        add('moving the stop of an open position (PUT /v2/orders on the leg)', after && Number(after.stop_price) === target ? 'pass' : 'fail', after ? `stop now ${after.stop_price} (wanted ${target})` : 'the leg is gone after the edit', true);
      } catch (e) { add('moving the stop of an open position (PUT /v2/orders on the leg)', 'fail', describe(e), true); }
    }

    // ARTHA's own protection stop (live.js placePlanStop): reduce-only stop-market order for its contracts.
    try {
      const ps = await delta.post('/v2/orders', {
        product_id: pid, product_symbol: m.symbol, size: 1, side: 'sell', order_type: 'market_order', stop_order_type: 'stop_loss_order',
        stop_price: String(roundToTick(px * 0.93, m.tick)), stop_trigger_method: 'mark_price', reduce_only: true, client_order_id: `${tag}s`,
      });
      const listed = (await openOrders()).find((o) => String(o.id) === String(ps && ps.id));
      add('ARTHA\'s own reduce-only stop is accepted and recognised', listed && isProtectiveStop(listed, 'long') ? 'pass' : 'fail', listed ? `state ${listed.state}, stop ${listed.stop_price}, size ${listed.size}` : 'not listed among the open orders', true);
      if (ps && ps.id != null) await delta.del('/v2/orders', { id: ps.id, product_id: pid });
    } catch (e) { add('ARTHA\'s own reduce-only stop is accepted and recognised', 'fail', describe(e), true); }

    const closeId = `${tag}c`;
    const close = await delta.post('/v2/orders', { product_id: pid, product_symbol: m.symbol, size: 1, side: 'sell', order_type: 'market_order', reduce_only: true, client_order_id: closeId });
    add('reduce-only market close reports its fill', filledNow(close) ? 'pass' : 'fail', `state ${close && close.state}, unfilled ${close && close.unfilled_size}, average price ${close && close.average_fill_price}`, true);
    const ids = [resting.id, entry.id, ...stops.map((o) => o.id), close && close.id].map(Number);
    const increasing = ids.every((v) => Number.isFinite(v)) && Number(resting.id) < Number(entry.id) && Number(entry.id) < Number(close.id) && stops.every((o) => Number(o.id) > Number(entry.id));
    add('order ids increase over time', increasing ? 'pass' : 'fail', `resting ${resting.id} < entry ${entry.id} < stop leg(s) ${stops.map((o) => o.id).join(', ') || '—'} / close ${close && close.id}${increasing ? '' : ' — realized P&L attribution (skipping fills of orders older than the entry) must be changed before go-live'}`, true);
    const l3 = await lookup(closeId);
    const h3 = l3.order ? null : await inHistory(closeId);
    add('finding a filled close again', l3.order || h3 ? 'pass' : 'fail', l3.order ? `direct lookup: state ${l3.order.state}` : h3 ? `found in the order history (direct lookup: ${l3.how || l3.error})` : 'not found anywhere — a lost close response could never be reconciled', true);
    await sleep(1000);
    const left = await openOrders();
    add('bracket legs removed once the position is flat', left.length ? 'warn' : 'pass', left.length ? `${left.length} order(s) still open (ARTHA cancels its own leftovers)` : 'none left');
    if (typeof delta.getPage === 'function') {
      const page = await delta.getPage('/v2/fills', { product_ids: String(pid), page_size: 1 });
      add('fill pagination', Array.isArray(page && page.result) ? 'pass' : 'fail', page && page.meta && page.meta.after ? 'cursor present' : 'no further pages', true);
    }
  } catch (e) {
    add('run', 'fail', `stopped early: ${describe(e)}`, true);
  } finally {
    // Leave the demo account as we found it: no open orders, no position on this product.
    try {
      for (const o of await openOrders()) {
        try { await delta.del('/v2/orders', { id: o.id, product_id: pid }); } catch (e) { if (!isNotFoundError(e)) throw e; }
      }
      const size = await position();
      if (size) await delta.post('/v2/orders', { product_id: pid, product_symbol: m.symbol, size: Math.abs(size), side: size > 0 ? 'sell' : 'buy', order_type: 'market_order', reduce_only: true, client_order_id: `${tag}x` });
      if ((await position()) !== 0) throw new Error('position still open');
    } catch (e) {
      add('cleanup', 'fail', `the demo account may still hold ${m.symbol} orders or contracts (${e.message}) — check it on Delta`, true);
    }
  }
  return { ok: !checks.some((c) => c.status === 'fail'), checks };
}
