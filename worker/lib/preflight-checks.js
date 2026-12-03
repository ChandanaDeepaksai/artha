// Read-only pre-launch checks (browser-safe core of worker/preflight.js; see that file for usage).
import { isNotFoundError, MAX_CLOCK_SKEW_MS } from '../live.js';
import { MARKETS } from '../../public/trade/js/core/markets.js';

/** Wrap a Delta client so that no write can ever leave this process. */
export function readOnly(delta) {
  const refuse = async (path) => { throw new Error(`preflight is read-only: refused to send a write to ${path}`); };
  return { ...delta, post: refuse, put: refuse, del: refuse };
}

const finite = (v) => v != null && v !== '' && Number.isFinite(Number(v));

export async function runPreflight({ delta, ip = null, randomId = () => Math.random().toString(36).slice(2, 12) }) {
  const d = readOnly(delta);
  const checks = [];
  const add = (name, status, detail) => checks.push({ name, status, detail });
  add('server IP', ip ? 'pass' : 'warn', ip ? `${ip} — this must be whitelisted on every Delta key used by the worker` : 'could not determine the public IP');

  // Products (public). Ids differ between prod and testnet; later checks use this environment's ids.
  const envIds = {};
  try {
    const rows = await d.publicGet('/v2/products', { contract_types: 'perpetual_futures', page_size: 500 });
    if (!Array.isArray(rows)) throw new Error('response is not a list');
    for (const m of Object.values(MARKETS)) {
      const p = rows.find((r) => r && r.symbol === m.symbol);
      if (!p) add(`product ${m.symbol}`, 'fail', 'not listed on this Delta environment');
      else {
        envIds[m.symbol] = p.id;
        add(`product ${m.symbol}`, finite(p.contract_value) && finite(p.tick_size) ? 'pass' : 'warn', `id ${p.id}, contract value ${p.contract_value}, tick ${p.tick_size}`);
      }
    }
  } catch (e) {
    add('products', 'fail', e.message);
  }

  // Server clock (public): Delta rejects signatures older than 5 s, so the clock is checked before auth.
  try {
    if (typeof d.clockSkew !== 'function') throw new Error('this client cannot read Delta\'s clock');
    const c = await d.clockSkew();
    const off = Math.abs(Number(c.skewMs));
    if (!Number.isFinite(off)) throw new Error('invalid measurement');
    const excess = Math.max(0, off - (Number(c.uncertaintyMs) || 0));
    const detail = `this server's clock is ${(off / 1000).toFixed(2)}s ${c.skewMs >= 0 ? 'ahead of' : 'behind'} Delta (±${((Number(c.uncertaintyMs) || 0) / 1000).toFixed(2)}s, ${c.source || 'unknown source'})`;
    if (excess > MAX_CLOCK_SKEW_MS) add('server clock', 'fail', `${detail}. Delta rejects signed requests older than 5s and ARTHA pauses live entries beyond ${MAX_CLOCK_SKEW_MS / 1000}s — enable NTP (timedatectl set-ntp true) before go-live.`);
    else if (off > MAX_CLOCK_SKEW_MS / 2) add('server clock', 'warn', `${detail}. Keep NTP enabled; ARTHA pauses live entries beyond ${MAX_CLOCK_SKEW_MS / 1000}s.`);
    else add('server clock', 'pass', detail);
  } catch (e) {
    add('server clock', 'warn', `could not compare this server's clock with Delta's (${e.message}); make sure NTP is enabled`);
  }

  // Authenticated, read-only account checks
  let authOk = false;
  try {
    const wallet = await d.get('/v2/wallet/balances');
    if (!Array.isArray(wallet)) throw new Error('response is not a list');
    authOk = true;
    const usd = wallet.find((w) => String(w.asset_symbol || '').toUpperCase() === 'USD');
    const assets = wallet.map((w) => w.asset_symbol).filter(Boolean).join(', ') || 'none';
    if (usd && finite(usd.balance) && finite(usd.available_balance)) add('USD wallet row', 'pass', `balance ${usd.balance}, available ${usd.available_balance}`);
    else add('USD wallet row', 'fail', `live reconciliation needs a USD wallet row with balance and available_balance; this account shows: ${assets}. Live trading stays locked until the equity source is adapted.`);
  } catch (e) {
    const why = /ip_not_whitelisted/.test(e.message) ? `this server's IP${ip ? ` (${ip})` : ''} is not whitelisted for the key`
      : /SignatureExpired/i.test(`${e.code || ''} ${e.message}`) ? `Delta says the request signature expired (${e.message}) — this server's clock is probably wrong; enable NTP`
        : e.message;
    add('authenticated access', 'fail', why);
  }
  if (!authOk) return { ok: false, checks };

  try {
    const positions = await d.get('/v2/positions/margined');
    if (!Array.isArray(positions)) throw new Error('response is not a list');
    const bad = positions.filter((p) => !p || !finite(p.size) || !(p.product_symbol || (p.product && p.product.symbol)));
    const symbols = positions.map((p) => p && (p.product_symbol || (p.product && p.product.symbol)));
    const dupes = symbols.filter((s, i) => s && symbols.indexOf(s) !== i);
    if (bad.length) add('positions (margined)', 'fail', `${bad.length} row(s) without a numeric size or product symbol`);
    else if (dupes.length) add('positions (margined)', 'warn', `duplicate rows for ${[...new Set(dupes)].join(', ')} — reconciliation will lock`);
    else add('positions (margined)', 'pass', positions.length ? `${positions.length} open position(s), fields present` : 'no open positions (field check needs at least one testnet position)');
    if (positions.length) add('manual positions', 'warn', `this account already holds ${symbols.join(', ')}; ARTHA refuses to open trades on those markets (one product, one owner)`);
  } catch (e) {
    add('positions (margined)', 'fail', e.message);
  }

  try {
    const orders = await d.get('/v2/orders', { states: 'open,pending' });
    if (!Array.isArray(orders)) throw new Error('response is not a list');
    add('open orders', 'pass', `${orders.length} open order(s)`);
  } catch (e) {
    add('open orders', 'fail', e.message);
  }

  try {
    const m = MARKETS.BTC || Object.values(MARKETS)[0];
    const res = await d.get('/v2/positions', { product_id: envIds[m.symbol] != null ? envIds[m.symbol] : m.productId });
    const ok = Array.isArray(res) ? res.every((r) => r && finite(r.size)) : !!(res && finite(res.size));
    add(`position by product (${m.symbol})`, ok ? 'pass' : 'fail', ok ? 'numeric size returned' : 'no numeric size — closes would refuse to run');
  } catch (e) {
    add('position by product', 'fail', e.message);
  }

  const probe = `arpreflight${randomId()}`.slice(0, 32);
  try {
    const res = await d.get(`/v2/orders/client_order_id/${encodeURIComponent(probe)}`);
    const empty = res == null || (typeof res === 'object' && !Array.isArray(res) && Object.keys(res).length === 0);
    add('client order id "not found"', empty ? 'pass' : 'fail', empty ? 'an unknown id returns an empty result, which ARTHA treats as not found' : `an unknown id returned data: ${JSON.stringify(res).slice(0, 120)}`);
  } catch (e) {
    add('client order id "not found"', isNotFoundError(e) ? 'pass' : 'fail', isNotFoundError(e)
      ? `an unknown id returns HTTP ${e.status} ${e.code || ''}, which ARTHA treats as not found`
      : `an unknown id returns HTTP ${e.status} ${e.code || ''} (${e.message}); ARTHA would treat this as a lookup failure, so stuck close requests would never auto-release. Update isNotFoundError() before go-live.`);
  }

  try {
    if (typeof d.getPage !== 'function') throw new Error('client has no pagination support');
    const page = await d.getPage('/v2/fills', { page_size: 1 });
    if (page.result != null && !Array.isArray(page.result)) throw new Error('result is not a list');
    add('fill pagination', 'pass', page.meta && page.meta.after ? 'cursor present (meta.after)' : 'no further pages reported for this account');
  } catch (e) {
    add('fill pagination', 'fail', e.message);
  }
  return { ok: !checks.some((c) => c.status === 'fail'), checks };
}
