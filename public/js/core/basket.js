// Grocery basket comparison, split-cart optimiser, and recipe-to-basket helpers.
// Pure ES module.
import { priceQuote } from './deals.js';

export const DEMO_GROCERIES = {
  milk: { name: 'Toned Milk 1L', instamart: 56, blinkit: 58, zepto: 54, bigbasket: 55, amazon_now: 57, flipkart_minutes: 56 },
  bread: { name: 'Whole Wheat Bread', instamart: 45, blinkit: 42, zepto: 45, bigbasket: 44, amazon_now: 46, flipkart_minutes: 45 },
  eggs: { name: 'Farm Eggs (12 pack)', instamart: 96, blinkit: 92, zepto: 98, bigbasket: 90, amazon_now: 95, flipkart_minutes: 94 },
  atta: { name: 'Chakki Atta 5 kg', instamart: 245, blinkit: 239, zepto: 249, bigbasket: 235, amazon_now: 240, flipkart_minutes: 242 },
  rice: { name: 'Basmati Rice 1 kg', instamart: 115, blinkit: 110, zepto: 118, bigbasket: 108, amazon_now: 112, flipkart_minutes: 114 },
  curd: { name: 'Fresh Curd 400g', instamart: 35, blinkit: 36, zepto: 34, bigbasket: 35, amazon_now: 36, flipkart_minutes: 35 },
  paneer: { name: 'Malai Paneer 200g', instamart: 92, blinkit: 89, zepto: 95, bigbasket: 88, amazon_now: 90, flipkart_minutes: 92 },
  tomato: { name: 'Tomatoes 1 kg', instamart: 42, blinkit: 40, zepto: 44, bigbasket: 38, amazon_now: 45, flipkart_minutes: 41 },
  onion: { name: 'Onions 1 kg', instamart: 48, blinkit: 46, zepto: 50, bigbasket: 44, amazon_now: 49, flipkart_minutes: 47 },
};

export const DEMO_RECIPES = {
  'paneer butter masala': ['paneer 2', 'tomato 1 kg', 'onion 1 kg', 'curd 1'],
  'breakfast staples': ['milk 2', 'bread 1', 'eggs 12 pack'],
  'weekly essentials': ['milk 2', 'atta 5 kg', 'rice 1 kg', 'eggs 12 pack', 'tomato 1 kg', 'onion 1 kg'],
};

const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75 };

/**
 * Parse a multiline or comma-separated grocery list into [{ raw, key, name, qty, unit }].
 */
export function parseList(text = '') {
  if (!text || typeof text !== 'string') return [];
  return text
    .split(/[\n,;]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((raw) => {
      let s = raw.replace(/^[•\-*]\s*/, '');
      for (const [f, val] of Object.entries(FRACTIONS)) {
        s = s.replace(new RegExp(f, 'g'), String(val));
      }
      const m = /^(.*?)\s+(\d+(?:\.\d+)?)\s*(kg|g|l|ml|pack|pcs|pc|dozen)?$/i.exec(s);
      let name = s;
      let qty = 1;
      let unit = '';
      if (m) {
        name = m[1].trim();
        qty = Math.max(0.25, Number(m[2]));
        unit = (m[3] || '').toLowerCase();
      }
      const key = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
      return { raw, key, name, qty, unit };
    });
}

/**
 * Price a parsed basket across a list of grocery apps.
 */
export function priceBasket(items = [], apps = [], priceGrid = DEMO_GROCERIES, ctx = {}) {
  return apps.map((app) => {
    let subtotal = 0;
    let missing = 0;
    const lines = items.map((it) => {
      const row = priceGrid[it.key] || Object.values(priceGrid).find((g) => g.name.toLowerCase().includes(it.name.toLowerCase()));
      const unitPrice = row && row[app] != null ? Number(row[app]) : null;
      if (unitPrice == null) {
        missing += 1;
        return { ...it, unitPrice: null, lineTotal: null };
      }
      const lineTotal = Math.round(unitPrice * it.qty);
      subtotal += lineTotal;
      return { ...it, unitPrice, lineTotal };
    });
    const q = priceQuote({ app, category: 'groceries', subtotal, price: subtotal, qty: 1 }, ctx);
    return {
      app,
      lines,
      missing,
      subtotal,
      fees: q.fees,
      couponDiscount: q.couponDiscount,
      cashback: q.cashback,
      payNow: q.payNow,
      effectivePrice: q.effectivePrice,
    };
  }).sort((a, b) => a.missing - b.missing || a.effectivePrice - b.effectivePrice);
}

/**
 * Suggest a 2-app split if it saves at least ₹20 (or fills missing items).
 */
export function optimiseSplit(items = [], apps = [], priceGrid = DEMO_GROCERIES, ctx = {}) {
  const single = priceBasket(items, apps, priceGrid, ctx);
  const bestSingle = single.find((s) => s.missing === 0) || single[0];
  if (!bestSingle || apps.length < 2 || items.length < 2) return null;

  let bestSplit = null;
  for (let i = 0; i < apps.length; i++) {
    for (let j = i + 1; j < apps.length; j++) {
      const a1 = apps[i];
      const a2 = apps[j];
      const bag1 = [];
      const bag2 = [];
      for (const it of items) {
        const row = priceGrid[it.key] || Object.values(priceGrid).find((g) => g.name.toLowerCase().includes(it.name.toLowerCase()));
        const p1 = row && row[a1] != null ? Number(row[a1]) : Infinity;
        const p2 = row && row[a2] != null ? Number(row[a2]) : Infinity;
        if (p1 === Infinity && p2 === Infinity) continue;
        if (p1 <= p2) bag1.push(it);
        else bag2.push(it);
      }
      if (!bag1.length || !bag2.length) continue;
      const q1 = priceBasket(bag1, [a1], priceGrid, ctx)[0];
      const q2 = priceBasket(bag2, [a2], priceGrid, ctx)[0];
      const total = q1.effectivePrice + q2.effectivePrice;
      const saving = bestSingle.effectivePrice - total;
      if (saving >= 20 && (!bestSplit || saving > bestSplit.saving)) {
        bestSplit = {
          apps: [a1, a2],
          bags: { [a1]: q1, [a2]: q2 },
          total,
          saving,
        };
      }
    }
  }
  return bestSplit;
}

/**
 * Extract ingredient list for a dish/recipe name from DEMO_RECIPES.
 */
export function recipeItems(dish = '') {
  const key = String(dish).toLowerCase().trim();
  const found = DEMO_RECIPES[key] || Object.entries(DEMO_RECIPES).find(([k]) => key.includes(k))?.[1];
  return found ? parseList(found.join('\n')) : [];
}
