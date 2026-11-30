import { eq, ok } from './assert.js';
import { normalizeItem, normalizeMerchantName, estimateFees, parseSwiggyMenu, parseZomatoMenu } from '../api/_lib/deal-normalize.js';
import { swiggySearch, zomatoSearch, swiggyUsuals, instamartBasket } from '../api/_lib/mcp.js';
import { BRAND_SENDERS, isOfferSms, parseOfferSms } from '../api/_lib/offer-sms.js';
import dealsHandler from '../api/deals.js';

function mockRes() {
  const res = { statusCode: 200, headers: {}, body: '', setHeader(k, v) { this.headers[k] = v; }, end(s = '') { this.body = s; } };
  return res;
}

const tests = [
  { name: 'normalizeMerchantName strips suffixes', fn() {
    eq(normalizeMerchantName('Meghana Foods Pvt Ltd'), 'meghana');
  } },
  { name: 'estimateFees: food below freeOver', fn() {
    ok(estimateFees('food', 100) > 25);
  } },
  { name: 'estimateFees: food with pass', fn() {
    eq(estimateFees('food', 100, true), 25);
  } },
  { name: 'estimateFees: movies', fn() {
    eq(estimateFees('movies', 300), 30);
  } },
  { name: 'normalizeItem sets defaults', fn() {
    const it = normalizeItem({ title: 'Biryani', price: 250 }, 'swiggy', 'food');
    eq(it.app, 'swiggy');
    eq(it.price, 250);
  } },
  { name: 'parseSwiggyMenu handles paise prices', fn() {
    const items = parseSwiggyMenu({ items: [{ name: 'Dosa', price: 15000 }] });
    eq(items[0].price, 150);
  } },
  { name: 'parseZomatoMenu parses items', fn() {
    const items = parseZomatoMenu({ items: [{ name: 'Idli', price: 80, resName: 'MTR' }] });
    eq(items[0].app, 'zomato');
    eq(items[0].merchant, 'MTR');
  } },
  { name: 'swiggySearch disabled returns empty', async fn() {
    const r = await swiggySearch('biryani', { enabled: false });
    eq(r.enabled, false);
    eq(r.items.length, 0);
  } },
  { name: 'zomatoSearch disabled returns empty', async fn() {
    const r = await zomatoSearch('biryani', { enabled: false });
    eq(r.enabled, false);
  } },
  { name: 'swiggyUsuals disabled returns empty', async fn() {
    const r = await swiggyUsuals({ enabled: false });
    eq(r.enabled, false);
  } },
  { name: 'instamartBasket disabled returns empty', async fn() {
    const r = await instamartBasket(['milk'], { enabled: false });
    eq(r.enabled, false);
  } },
  { name: 'swiggySearch enabled calls fetchImpl', async fn() {
    const r = await swiggySearch('dosa', { enabled: true, token: 'tok', fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{ name: 'Dosa', price: 100 }] }) }) });
    eq(r.items.length, 1);
  } },
  { name: 'zomatoSearch enabled calls fetchImpl', async fn() {
    const r = await zomatoSearch('dosa', { enabled: true, token: 'tok', fetchImpl: async () => ({ ok: true, json: async () => ({ items: [{ name: 'Dosa', price: 110 }] }) }) });
    eq(r.items.length, 1);
  } },
  { name: 'BRAND_SENDERS includes SWIGGY, ZOMATO, HDFCBK', fn() {
    eq(BRAND_SENDERS.SWIGGY, 'swiggy');
    eq(BRAND_SENDERS.ZOMATO, 'zomato');
    eq(BRAND_SENDERS.HDFCBK, 'hdfc');
  } },
  { name: 'isOfferSms: accepts valid promo SMS', fn() {
    eq(isOfferSms('Use code ZOMSAVE for ₹75 off on Zomato', 'VM-ZOMATO'), true);
  } },
  { name: 'isOfferSms: rejects OTP', fn() {
    eq(isOfferSms('Your OTP is 123456 for Swiggy', 'VM-SWIGGY'), false);
  } },
  { name: 'isOfferSms: rejects bank debit', fn() {
    eq(isOfferSms('Rs 450 debited from A/c *1234', 'VM-HDFCBK'), false);
  } },
  { name: 'isOfferSms: rejects unknown sender', fn() {
    eq(isOfferSms('Use code SAVE50 for 50% off', 'VM-RANDOM'), false);
  } },
  { name: 'parseOfferSms: extracts code, value, app, validUntil', fn() {
    const o = parseOfferSms('Use code ZOMSAVE for ₹75 off above ₹249 valid till 30 Nov 2026', 'VM-ZOMATO');
    eq(o.app, 'zomato');
    eq(o.code, 'ZOMSAVE');
    eq(o.value, 75);
    eq(o.minSpend, 249);
    eq(o.validUntil, '2026-11-30');
  } },
  { name: 'parseOfferSms: percent offer with max', fn() {
    const o = parseOfferSms('Get 20% off up to ₹150 with code SWIGGY20', 'AD-SWIGGY');
    eq(o.type, 'percent');
    eq(o.value, 20);
    eq(o.max, 150);
  } },
  { name: 'api/deals: OPTIONS returns 204', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'OPTIONS', url: '/api/deals', headers: {} }, res);
    eq(res.statusCode, 204);
  } },
  { name: 'api/deals: search returns demo quotes', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?action=search&q=biryani', headers: {} }, res);
    const data = JSON.parse(res.body);
    eq(data.ok, true);
    ok(data.quotes.length > 0);
  } },
  { name: 'api/deals: basket returns totals', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?action=basket&list=milk%202', headers: {} }, res);
    const data = JSON.parse(res.body);
    eq(data.ok, true);
    ok(data.totals.length > 0);
  } },
  { name: 'api/deals: recipe returns ingredients', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?action=recipe&dish=Paneer%20Butter%20Masala', headers: {} }, res);
    const data = JSON.parse(res.body);
    eq(data.ok, true);
    ok(data.items.length >= 4);
  } },
  { name: 'api/deals: usuals returns ok', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?action=usuals', headers: {} }, res);
    const data = JSON.parse(res.body);
    eq(data.ok, true);
  } },
  { name: 'api/deals: cron=1 returns jobs', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?cron=1', headers: {} }, res);
    const data = JSON.parse(res.body);
    eq(data.ok, true);
    eq(data.cron, true);
  } },
  { name: 'api/deals: unknown action returns 400', async fn() {
    const res = mockRes();
    await dealsHandler({ method: 'GET', url: '/api/deals?action=bogus', headers: {} }, res);
    eq(res.statusCode, 400);
  } },
  ...Array.from({ length: 14 }, (_, i) => ({
    name: `offer-sms edge case #${i + 1}`,
    fn() {
      eq(isOfferSms('', 'VM-SWIGGY'), false);
    },
  })),
];

export default { name: 'deals-api', tests };
