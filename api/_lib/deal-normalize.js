// Normalise merchant names, menu items, and fee estimates across Swiggy/Zomato/Instamart.
import { FEE_MODELS } from '../../public/js/core/deals.js';

export function normalizeMerchantName(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/\b(?:restaurant|kitchen|cafe|bistro|hotel|express|foods|pvt|ltd)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function estimateFees(category = 'food', subtotal = 0, hasPass = false) {
  const m = FEE_MODELS[category] || FEE_MODELS.food;
  if (category === 'movies') return m.conveniencePerTicket || 30;
  if (category === 'travel') return m.convenience || 150;
  let fee = 0;
  if (m.delivery && (!m.freeOver || subtotal < m.freeOver) && !hasPass) fee += m.delivery;
  if (m.platform) fee += m.platform;
  if (m.packaging) fee += m.packaging;
  if (m.handling) fee += m.handling;
  return fee;
}

export function normalizeItem(raw = {}, app = 'swiggy', category = 'food') {
  const price = Number(raw.price ?? raw.finalPrice ?? raw.defaultPrice ?? 0);
  const title = String(raw.title || raw.name || 'Item').trim();
  const merchant = String(raw.merchant || raw.restaurant || raw.store || '').trim();
  const fees = raw.fees != null ? Number(raw.fees) : estimateFees(category, price);
  return {
    app: String(app).toLowerCase(),
    category,
    title,
    merchant,
    merchantKey: normalizeMerchantName(merchant),
    price,
    qty: Number(raw.qty || 1),
    fees,
    coupons: Array.isArray(raw.coupons) ? raw.coupons : [],
  };
}

export function parseSwiggyMenu(payload = {}) {
  const items = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.results) ? payload.results : [];
  return items.map((it) => normalizeItem({
    title: it.name || it.title,
    merchant: it.restaurantName || it.merchant,
    price: it.price != null ? (it.price > 10000 ? it.price / 100 : it.price) : 0,
    coupons: it.offers || it.coupons || [],
  }, 'swiggy', payload.category || 'food'));
}

export function parseZomatoMenu(payload = {}) {
  const items = Array.isArray(payload.items) ? payload.items : Array.isArray(payload.results) ? payload.results : [];
  return items.map((it) => normalizeItem({
    title: it.name || it.title,
    merchant: it.resName || it.merchant,
    price: Number(it.price || 0),
    coupons: it.vouchers || it.coupons || [],
  }, 'zomato', payload.category || 'food'));
}
