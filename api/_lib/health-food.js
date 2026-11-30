// Barcodes and Open Food Facts for /api/health: GS1 check digits (EAN-8, UPC-A, EAN-13, GTIN-14, UPC-E), the official
// product API URL and the mapping of an Open Food Facts product to the Health app's per-100 g nutrition. Open Food
// Facts is open data (ODbL) — answers carry the source and a link. Pure ESM with no I/O (the handler fetches).
import { isObj, arr, round, text, num } from './health-util.js';

export const OFF_PRODUCT_API = 'https://world.openfoodfacts.org/api/v2/product/';
export const OFF_FIELDS = [
  'code', 'product_name', 'product_name_en', 'generic_name', 'brands', 'quantity', 'serving_size', 'serving_quantity',
  'serving_quantity_unit', 'nutrition_data_per', 'nutriments', 'image_front_small_url', 'nutriscore_grade', 'nova_group', 'allergens_tags',
];
export const OFF_SOURCE = 'Open Food Facts';
export const OFF_ATTRIBUTION = 'Data from Open Food Facts contributors (ODbL) — check the pack label.';

/** GS1 mod-10 check digit (EAN-8 / UPC-A / EAN-13 / GTIN-14). */
export function gtinCheckOk(digits) {
  if (!/^\d{8,14}$/.test(String(digits))) return false;
  const d = String(digits).split('').map(Number);
  const check = d.pop();
  let sum = 0;
  for (let i = d.length - 1, w = 3; i >= 0; i--, w = 4 - w) sum += d[i] * w;
  return (10 - (sum % 10)) % 10 === check;
}

/** 8-digit UPC-E → 12-digit UPC-A (null when it isn't a UPC-E code). */
export function upcEToA(code) {
  const s = String(code || '');
  if (!/^[01]\d{7}$/.test(s)) return null;
  const [n, d1, d2, d3, d4, d5, d6, c] = s;
  let body;
  if ('012'.includes(d6)) body = `${d1}${d2}${d6}0000${d3}${d4}${d5}`;
  else if (d6 === '3') body = `${d1}${d2}${d3}00000${d4}${d5}`;
  else if (d6 === '4') body = `${d1}${d2}${d3}${d4}00000${d5}`;
  else body = `${d1}${d2}${d3}${d4}${d5}0000${d6}`;
  return `${n}${body}${c}`;
}

/** Typed / scanned code → { code, alt? } (digits to look up) or { error: 'digits' | 'length' | 'check' }. */
export function normalizeBarcode(input) {
  const raw = String(input ?? '').replace(/[\s-]+/g, '');
  if (!raw || !/^\d+$/.test(raw)) return { error: 'digits' };
  if (![8, 12, 13, 14].includes(raw.length)) return { error: 'length' };
  if (raw.length === 8) { // EAN-8, or UPC-E (some codes are valid as both: then `alt` is tried when the first misses)
    const upcA = upcEToA(raw);
    const upcOk = !!upcA && gtinCheckOk(upcA);
    if (gtinCheckOk(raw)) return upcOk ? { code: raw, alt: upcA } : { code: raw };
    return upcOk ? { code: upcA } : { error: 'check' };
  }
  return gtinCheckOk(raw) ? { code: raw } : { error: 'check' };
}

export const offProductUrl = (code) => `${OFF_PRODUCT_API}${encodeURIComponent(code)}.json?fields=${OFF_FIELDS.join(',')}`;

function servingGrams(p) {
  const unit = text(p.serving_quantity_unit, 8).toLowerCase();
  const q = num(p.serving_quantity);
  if (q != null && q > 0 && q <= 2000 && (!unit || unit === 'g' || unit === 'ml')) return round(q, 1);
  const m = /(\d+(?:[.,]\d+)?)\s*(?:g|gm|gms|grams?|ml)\b/i.exec(text(p.serving_size, 80));
  const g = m ? num(m[1].replace(',', '.')) : null;
  return g != null && g > 0 && g <= 2000 ? round(g, 1) : null;
}

const NUTRIENTS = { protein: 'proteins', carbs: 'carbohydrates', fat: 'fat', fiber: 'fiber' };

/**
 * Open Food Facts API payload → the Health app's product, or null when there is no product.
 * per100 values are per 100 g (100 ml for drinks); a nutrient the label doesn't list is 0 and named in `missing`;
 * kcal comes from kJ (÷ 4.184) when only kJ is given, or from the macros (4 / 4 / 9) as a last resort (`estimated`).
 */
export function mapOffProduct(payload, code) {
  const p = isObj(payload) && isObj(payload.product) ? payload.product : null;
  if (!p || payload.status === 0 || payload.status === '0') return null;
  const n = isObj(p.nutriments) ? p.nutriments : {};
  const servingG = servingGrams(p);
  const per = text(p.nutrition_data_per, 12).toLowerCase();
  const read = (key, max) => {
    const ok = (v) => (v != null && v >= 0 && v <= max ? v : null);
    let v = ok(num(n[`${key}_100g`]));
    if (v == null && (!per || per === '100g')) v = ok(num(n[key]));
    if (v == null && servingG) { const s = num(n[`${key}_serving`]); if (s != null) v = ok((s * 100) / servingG); }
    return v;
  };
  const estimated = [];
  let kcal = read('energy-kcal', 950);
  if (kcal == null) { const kj = read('energy-kj', 4000) ?? read('energy', 4000); if (kj != null) kcal = kj / 4.184; }
  const values = {};
  for (const [k, offKey] of Object.entries(NUTRIENTS)) values[k] = read(offKey, 100);
  if (kcal == null && (values.protein != null || values.carbs != null || values.fat != null)) {
    kcal = 4 * (values.protein || 0) + 4 * (values.carbs || 0) + 9 * (values.fat || 0);
    estimated.push('kcal');
  }
  const missing = [kcal == null ? 'kcal' : null, ...Object.keys(NUTRIENTS).filter((k) => values[k] == null)].filter(Boolean);
  const digits = /^\d{8,14}$/.test(String(p.code || '')) ? String(p.code) : code;
  const image = text(p.image_front_small_url, 400);
  const grade = text(p.nutriscore_grade, 2).toLowerCase();
  const nova = num(p.nova_group);
  return {
    code: digits,
    name: text(p.product_name_en, 100) || text(p.product_name, 100) || text(p.generic_name, 100) || `Product ${digits}`,
    brand: text(String(p.brands || '').split(',')[0], 60) || null,
    quantity: text(p.quantity, 40) || null,
    servingG,
    per100: {
      kcal: kcal == null ? 0 : Math.round(kcal),
      protein: round(values.protein ?? 0, 1),
      carbs: round(values.carbs ?? 0, 1),
      fat: round(values.fat ?? 0, 1),
      fiber: round(values.fiber ?? 0, 1),
    },
    missing,
    estimated,
    complete: missing.length === 0,
    allergens: arr(p.allergens_tags).map((t) => text(String(t).replace(/^[a-z]{2}:/, ''), 30)).filter(Boolean).slice(0, 12),
    nutriscore: /^[a-e]$/.test(grade) ? grade.toUpperCase() : null,
    novaGroup: nova >= 1 && nova <= 4 ? Math.round(nova) : null,
    image: /^https:\/\/([a-z0-9-]+\.)*openfoodfacts\.(org|net)\//i.test(image) ? image : null,
    source: OFF_SOURCE,
    url: `https://world.openfoodfacts.org/product/${digits}`,
  };
}
