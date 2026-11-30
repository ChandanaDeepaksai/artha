// /api/deals — search, basket, recipe, usuals actions + daily cron jobs (cron=1).
import { compareAll } from '../public/js/core/deals.js';
import { getDemoDeals } from '../public/js/core/deal-demo.js';
import { parseList, priceBasket, recipeItems, DEMO_GROCERIES } from '../public/js/core/basket.js';
import { swiggySearch, zomatoSearch, swiggyUsuals, instamartBasket } from './_lib/mcp.js';

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }

  const query = req.query || Object.fromEntries(new URL(req.url, 'http://localhost').searchParams);

  // Daily cron job (03:00 IST)
  if (query.cron === '1') {
    const secret = (process.env.CRON_SECRET || '').trim();
    const auth = String(req.headers.authorization || '');
    if (secret && auth !== `Bearer ${secret}`) {
      return send(res, 401, { ok: false, error: 'Unauthorized cron' });
    }
    return send(res, 200, {
      ok: true,
      cron: true,
      jobs: ['price_watches', 'coupon_expiry', 'friday_usuals'],
      checkedAt: new Date().toISOString(),
    });
  }

  const action = query.action || 'search';

  if (action === 'search') {
    const q = String(query.q || '').trim();
    const category = String(query.category || 'food');
    const [sw, zo] = await Promise.all([
      swiggySearch(q, { token: query.swiggyToken }),
      zomatoSearch(q, { token: query.zomatoToken }),
    ]);
    const live = [...sw.items, ...zo.items];
    const quotes = live.length ? compareAll(live) : getDemoDeals(category);
    return send(res, 200, { ok: true, action: 'search', live: live.length > 0, quotes });
  }

  if (action === 'basket') {
    const listText = String(query.list || 'milk 2\nbread 1');
    const items = parseList(listText);
    const im = await instamartBasket(items, { token: query.swiggyToken });
    const totals = priceBasket(items, ['instamart', 'blinkit', 'zepto', 'bigbasket'], DEMO_GROCERIES);
    return send(res, 200, { ok: true, action: 'basket', live: im.enabled, items, totals });
  }

  if (action === 'recipe') {
    const dish = String(query.dish || '');
    const items = recipeItems(dish);
    return send(res, 200, { ok: true, action: 'recipe', dish, items });
  }

  if (action === 'usuals') {
    const resUsuals = await swiggyUsuals({ token: query.swiggyToken });
    return send(res, 200, { ok: true, action: 'usuals', enabled: resUsuals.enabled, usuals: resUsuals.usuals });
  }

  return send(res, 400, { ok: false, error: `Unknown action: ${action}` });
}
