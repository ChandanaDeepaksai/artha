// Grocery basket (pure, no DOM): reads a typed shopping list, prices the whole basket on each grocery app — one
// delivery/handling/small-cart fee per app, the app's best order offer (with its minimum order) and your card
// cashback, using the same engine as single items — and checks whether splitting the order across 2–3 apps is worth
// it (at least ₹20 less than the best single app that has everything).
//
//   parseBasketText('milk 2, eggs 12 pack, atta 5 kg')
//     → [{ name:'milk', qty:2, unit:null }, { name:'eggs', qty:12, unit:'pack' }, { name:'atta', qty:5, unit:'kg' }]
//   priceBasket([{ name, qty, unit, price|null }], 'blinkit', ctx)
//     → { items, missing, complete, subtotal, fees, feesTotal, bill, offersApplied, instant, payNow, cashback, final, locked, card }
//   optimiseSplit({ blinkit: [{ name, qty, price|null }], zepto: […] }, ctx)
//     → { best, bestComplete, split, bestSplit, ranked, unpriced, empty, apps, items }
//   demoBasketTable(lines) → { instamart: [{ name, qty, unit, price|null }], … }   (sample prices, deterministic)
//
// ctx is the engine's ctx ({ offers, cards, memberships, newUser, whatIf, today, capFor }) plus, for the basket:
// fees: { [platform]: fees | (subtotal) => fees } (exact fees, e.g. from a cart screenshot; otherwise
// estimatedFees('groceries', subtotal)), allowSubstitutes (apps missing items can win; the missing items are counted
// at the median price seen on other apps), minSaving (default ₹20) and maxParts (default 3).
import { priceQuote, normalizeOffer } from './deals.js';
import { categoryById, platformById } from './deal-catalog.js';

export const BASKET_MAX_ITEMS = 30;
export const BASKET_MAX_APPS = 7;
export const SPLIT_MAX_APPS = 3;
export const SPLIT_MIN_SAVING = 20;
/** Grocery apps, in the catalogue's order (Instamart, Blinkit, Zepto, BigBasket, Amazon Now, Flipkart Minutes, JioMart). */
export const BASKET_APPS = [...((categoryById('groceries') || {}).platforms || [])];

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[₹,\s]/g, '').replace(/^rs\.?/i, ''));
  return Number.isFinite(n) ? n : null;
};
const pos = (v) => { const n = num(v); return n != null && n > 0 ? n : null; };
const lc = (s) => String(s == null ? '' : s).toLowerCase();
const hash = (s) => { let h = 2166136261; for (const ch of lc(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return Math.abs(h); };
const roundQty = (q) => Math.min(99999, Math.round(q * 1000) / 1000);
function median(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return 0;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

// ------------------------------------------------------------------ reading a typed list
const UNIT_MAP = {
  kg: 'kg', kgs: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg',
  g: 'g', gm: 'g', gms: 'g', gr: 'g', grm: 'g', gram: 'g', grams: 'g',
  l: 'L', lt: 'L', ltr: 'L', ltrs: 'L', litre: 'L', litres: 'L', liter: 'L', liters: 'L',
  ml: 'ml', mls: 'ml', millilitre: 'ml', millilitres: 'ml', milliliter: 'ml', milliliters: 'ml',
  pc: 'pcs', pcs: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs',
  pack: 'pack', packs: 'pack', pk: 'pack', pkt: 'pack', pkts: 'pack', packet: 'pack', packets: 'pack',
  bottle: 'pack', bottles: 'pack', can: 'pack', cans: 'pack', box: 'pack', boxes: 'pack', loaf: 'pack', loaves: 'pack',
  bag: 'pack', bags: 'pack', jar: 'pack', jars: 'pack', sachet: 'pack', sachets: 'pack', tray: 'pack', trays: 'pack',
  bunch: 'pack', bunches: 'pack', tin: 'pack', tins: 'pack', tub: 'pack', tubs: 'pack',
  dozen: 'dozen', dozens: 'dozen', doz: 'dozen', dz: 'dozen',
};
const SIZE_UNITS = new Set(['kg', 'g', 'L', 'ml']);
const UNIT_SRC = Object.keys(UNIT_MAP).sort((a, b) => b.length - a.length).join('|');
const NUM_SRC = '\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+)?|\\d*\\s?[½¼¾]';
const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, half: 0.5 };
const FRACTIONS = { '½': 0.5, '¼': 0.25, '¾': 0.75 };
const MEASURE_RE = new RegExp(`(?<![\\w.])(${NUM_SRC})\\s*(${UNIT_SRC})(?![a-z])`, 'i');                 // "5 kg", "500g", "1/2 kg"
const WORD_MEASURE_RE = new RegExp(`(?:^|\\s)(${Object.keys(NUM_WORDS).join('|')})\\s+(${UNIT_SRC})(?![a-z])`, 'i'); // "half kg", "a dozen"
const DOZEN_RE = /(?:^|\s)(dozen)(?![a-z])/i;                                                                 // "dozen bananas"
const MULT_AFTER_RE = /(?:^|\s)[x×*]\s*(\d{1,3})(?![\w.])/i;                                                  // "milk x2"
const MULT_BEFORE_RE = /(?:^|\s)(\d{1,3})\s*[x×*](?=\s|$)/i;                                                  // "2 x milk"
const LEAD_NUM_RE = new RegExp(`^(${NUM_SRC})\\s+(?=\\S)`);                                                   // "2 milk"
const TRAIL_NUM_RE = new RegExp(`(?:\\s|\\()(${NUM_SRC})\\)?$`);                                              // "milk 2", "milk (2)"
const LEAD_WORD_RE = /^(one|two|three|four|five|six|seven|eight|nine|ten|twelve)\s+(?=\S)/i;                  // "two milk"
const MARKER_RE = /^(?:[-*–—▪◦●○✓✔☐☑]+|\[[ xX✓]?\]|\(?\d{1,2}[.)])\s+/;                                      // "- ", "1. ", "[ ] "

function parseNum(s) {
  const t = String(s).replace(/\s+/g, '');
  const f = /([½¼¾])$/.exec(t);
  if (f) return (Number(t.slice(0, -1)) || 0) + FRACTIONS[f[1]];
  const frac = /^(\d+)\/(\d+)$/.exec(t);
  if (frac) return Number(frac[2]) ? Number(frac[1]) / Number(frac[2]) : null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
const cut = (s, m) => `${s.slice(0, m.index)} ${s.slice(m.index + m[0].length)}`.replace(/\s+/g, ' ').trim();

function cleanName(s) {
  let t = String(s || '').replace(/\(\s*\)|\[\s*\]/g, ' ').replace(/\s+/g, ' ').trim();
  t = t.replace(/^[\s\-–—:;,.*•|]+/, '').replace(/[\s\-–—:;,.*•|(]+$/, '').trim();
  t = t.replace(/^(?:of|a|an|some)\s+/i, '').replace(/\s+of$/i, '').trim();
  return t;
}

function parseChunk(chunk) {
  let s = String(chunk || '').replace(/\s+/g, ' ').trim();
  for (let k = 0; k < 2; k++) s = s.replace(MARKER_RE, '').trim();
  if (!s) return null;
  let qty = null;
  let unit = null;
  let m = MULT_AFTER_RE.exec(s) || MULT_BEFORE_RE.exec(s);
  const mult = m ? Number(m[1]) : null;
  if (m) s = cut(s, m);
  let measure = null;
  if ((m = MEASURE_RE.exec(s))) measure = { q: parseNum(m[1]), u: UNIT_MAP[lc(m[2])], m };
  else if ((m = WORD_MEASURE_RE.exec(s))) measure = { q: NUM_WORDS[lc(m[1])], u: UNIT_MAP[lc(m[2])], m };
  else if ((m = DOZEN_RE.exec(s))) measure = { q: 1, u: 'dozen', m };
  if (measure && !(measure.q > 0)) measure = null;
  if (mult && measure && SIZE_UNITS.has(measure.u)) {
    qty = mult; // "2 x Coke 750 ml": the size is part of the product
  } else if (measure) {
    qty = (mult || 1) * measure.q;
    unit = measure.u;
    s = cut(s, measure.m);
  } else if (mult) {
    qty = mult;
  } else {
    let n = LEAD_NUM_RE.exec(s);
    let v = n ? parseNum(n[1]) : null;
    if (!(v > 0)) { n = TRAIL_NUM_RE.exec(s); v = n ? parseNum(n[1]) : null; }
    if (v > 0 && v <= 99) { qty = v; s = cut(s, n); } // bigger bare numbers are sizes/models ("Dettol 200")
    else if ((n = LEAD_WORD_RE.exec(s))) { qty = NUM_WORDS[lc(n[1])]; s = cut(s, n); }
  }
  const name = cleanName(s).slice(0, 60);
  if (!/\p{L}/u.test(name)) return null;
  if (!(qty > 0)) qty = 1;
  if (unit === 'dozen' && qty % 1) { qty *= 12; unit = 'pcs'; } // "half dozen" → 6 pcs
  return { name, qty: roundQty(qty), unit };
}

/** A typed list → item chunks (commas, semicolons, new lines, bullets or " + "). */
export function splitBasketText(text) {
  return String(text || '').slice(0, 8000)
    .replace(/(\d),(\d{3})(?!\d)/g, '$1$2') // "1,000 g"
    .split(/\r?\n|[,;•|\t]|\s\+\s/)
    .map((x) => x.trim()).filter(Boolean);
}

/**
 * "milk 2, eggs 12 pack, atta 5 kg" (or one item per line, with bullets, "2 x Coke 750 ml", "½ kg onions",
 * "a dozen bananas") → [{ name, qty, unit }]. unit is one of kg, g, L, ml, pcs, pack, dozen or null (a count of the
 * usual pack). Repeated items are merged. At most `max` items (default 30).
 */
export function parseBasketText(text, { max = BASKET_MAX_ITEMS } = {}) {
  const out = [];
  const seen = new Map();
  for (const chunk of splitBasketText(text)) {
    const line = parseChunk(chunk);
    if (!line) continue;
    const k = `${lc(line.name)}|${line.unit || ''}`;
    const prev = seen.get(k);
    if (prev) { prev.qty = roundQty(prev.qty + line.qty); continue; }
    seen.set(k, line);
    out.push(line);
  }
  return Number.isFinite(max) ? out.slice(0, Math.max(0, max)) : out;
}

/** Any item-like object (stored line, recipe/AI item) → { name, qty, unit } or null. Unknown units ("2 tbsp") → 1 pack. */
export function normalizeLine(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanName(String(raw.name || raw.title || '')).slice(0, 60);
  if (!/\p{L}/u.test(name)) return null;
  const rawUnit = raw.unit == null ? '' : lc(String(raw.unit).trim()).replace(/\.$/, '');
  const unit = rawUnit ? UNIT_MAP[rawUnit] || null : null;
  let qty = rawUnit && !unit ? 1 : pos(raw.qty) || 1;
  let u = unit;
  if (u === 'dozen' && qty % 1) { qty *= 12; u = 'pcs'; }
  return { name, qty: roundQty(qty), unit: u };
}

/** Identity of a line across apps and edits: name + quantity + unit. */
export const lineKey = (l) => `${lc(l && l.name).replace(/\s+/g, ' ').trim()}|${pos(l && l.qty) || 1}|${(l && l.unit) || ''}`;

const fmtQty = (q) => String(Math.round(q * 100) / 100);
/** "5 kg", "12 pack", "× 2" ('' for a single pack). */
export function qtyLabel(l) {
  const q = pos(l && l.qty) || 1;
  if (!l || !l.unit) return q === 1 ? '' : `× ${fmtQty(q)}`;
  return `${fmtQty(q)} ${l.unit}`;
}
/** A line back as list text that parses to the same line ("atta 5 kg", "milk 2", "2 x Coke 750 ml"). */
export function formatLine(l) {
  const q = pos(l && l.qty) || 1;
  const name = String((l && l.name) || '').trim();
  if (l && l.unit) return `${name} ${fmtQty(q)} ${l.unit}`;
  if (q === 1) return name;
  return /\d/.test(name) ? `${fmtQty(q)} x ${name}` : `${name} ${fmtQty(q)}`;
}

// ------------------------------------------------------------------ pricing one app's basket
/**
 * One app's basket. lines: [{ name, qty, unit?, price|null }] where price is what that app charges for the line
 * (null = the app doesn't have it). Whole-order pricing: ONE delivery/handling/small-cart fee (estimated from the
 * subtotal unless ctx.fees[platform] is given), the best order offer (one coupon per order on grocery apps; minimum
 * order counted on the subtotal) and card cashback on top.
 * → { platform, available, items (priced lines), missing (names), complete, count, subtotal, fees, feesTotal,
 *     feesExact, bill, offersApplied, instant, payNow, cashback, final, saved, locked, card }
 */
export function priceBasket(lines, platform, ctx = {}) {
  const items = [];
  const missing = [];
  for (const l of lines || []) {
    if (!l || !String(l.name || '').trim()) continue;
    const price = pos(l.price);
    if (price == null) missing.push(String(l.name).trim());
    else items.push({ name: String(l.name).trim(), qty: pos(l.qty) || 1, unit: l.unit || null, price: r2(price) });
  }
  const subtotal = r2(items.reduce((a, l) => a + l.price, 0));
  const base = { platform, items, missing, complete: missing.length === 0, count: items.length, subtotal };
  if (!items.length) {
    return { ...base, available: false, fees: null, feesTotal: 0, feesExact: false, bill: 0, offersApplied: [], instant: 0, payNow: 0, cashback: 0, final: 0, saved: 0, locked: [], card: null };
  }
  const given = ctx.fees && ctx.fees[platform];
  const fees = typeof given === 'function' ? given(subtotal) : given && typeof given === 'object' ? given : null;
  const quote = {
    id: `basket:${platform}`, platform, category: 'groceries', source: 'basket', title: `${items.length} items`, store: null, storeId: null,
    qty: 1, unit: null, price: subtotal, fees, offers: [],
  };
  const p = priceQuote(quote, { ...ctx, offers: ctx.offers || [] });
  return {
    ...base, available: true, fees: p.fees, feesTotal: p.feesTotal, feesExact: !!fees, bill: p.bill,
    offersApplied: p.applied, instant: p.instant, payNow: p.payNow, cashback: p.cashback, final: p.final, saved: p.saved,
    locked: p.locked || [], card: p.card || null, capped: p.capped || [],
  };
}

// ------------------------------------------------------------------ comparing apps + split-cart search
function* subsets(n, min, max) {
  const idx = [];
  function* rec(start) {
    if (idx.length >= min) yield [...idx];
    if (idx.length === max) return;
    for (let i = start; i < n; i++) { idx.push(i); yield* rec(i + 1); idx.pop(); }
  }
  yield* rec(0);
}
const IMPROVE_TOP = 6;
const IMPROVE_PASSES = 3;

/**
 * table: { [platform]: [{ name, qty, unit?, price|null }] } (the same list priced on each app).
 * → {
 *   best: { platform, final, payNow, cashback, compare, complete, missing } | null — cheapest app that has everything
 *         (or, with ctx.allowSubstitutes, cheapest counting the missing items at the median price elsewhere),
 *   bestComplete: { platform, final } | null,
 *   split: { parts: [{ platform, items, final, … }], final, payNow, cashback, feesTotal, saving, reason } | null —
 *          only when it beats `best` by ≥ ₹20 (reason 'cheaper'), or when no single app has everything ('complete'),
 *   bestSplit: the cheapest 2–3 app split found even if it isn't worth it (same shape, saving may be ≤ 0) | null,
 *   ranked: every app with at least one price, cheapest first (apps missing items after, unless substitutes are on),
 *   unpriced: item names with no price on any app (left out), empty: apps with no prices, apps, items
 * }
 */
export function optimiseSplit(table, ctx = {}) {
  const minSaving = num(ctx.minSaving) ?? SPLIT_MIN_SAVING;
  const maxParts = Math.max(1, Math.min(SPLIT_MAX_APPS, Math.round(num(ctx.maxParts) ?? SPLIT_MAX_APPS)));
  const platforms = Object.keys(table || {}).filter((p) => Array.isArray(table[p]));
  const all = [];
  const byKey = new Map();
  for (const p of platforms) {
    for (const l of table[p]) {
      if (!l || !String(l.name || '').trim()) continue;
      const key = lineKey(l);
      let it = byKey.get(key);
      if (!it) { it = { key, name: String(l.name).trim(), qty: pos(l.qty) || 1, unit: l.unit || null, prices: {} }; byKey.set(key, it); all.push(it); }
      const price = pos(l.price);
      if (price != null && it.prices[p] == null) it.prices[p] = r2(price);
    }
  }
  const items = all.filter((it) => Object.keys(it.prices).length).slice(0, BASKET_MAX_ITEMS);
  const unpriced = all.filter((it) => !Object.keys(it.prices).length).map((it) => it.name);
  let apps = platforms.filter((p) => items.some((it) => it.prices[p] != null));
  const empty = platforms.filter((p) => !apps.includes(p));
  if (apps.length > BASKET_MAX_APPS) {
    const cover = (p) => items.filter((it) => it.prices[p] != null).length;
    const sub = (p) => items.reduce((a, it) => a + (it.prices[p] || 0), 0);
    const keep = new Set([...apps].sort((a, b) => cover(b) - cover(a) || sub(a) - sub(b)).slice(0, BASKET_MAX_APPS));
    apps = apps.filter((p) => keep.has(p));
  }
  const order = (p) => apps.indexOf(p);
  const cheapestOf = (it, among = apps) => among.reduce((b, p) => (it.prices[p] != null && (b == null || it.prices[p] < it.prices[b] - 1e-9) ? p : b), null);

  // Offers normalised once per app (the engine would otherwise re-read offer text for every part it prices).
  const offerCache = {};
  const offersFor = (p) => offerCache[p] || (offerCache[p] = (ctx.offers || [])
    .map((o) => normalizeOffer(o, { platform: p })).filter((o) => o && (o.platform === p || o.platform === 'any')));
  const memo = new Map();
  const pricePart = (p, idx) => {
    const id = `${p}|${idx.join(',')}`;
    let r = memo.get(id);
    if (!r) {
      r = priceBasket(idx.map((i) => ({ name: items[i].name, qty: items[i].qty, unit: items[i].unit, price: items[i].prices[p] ?? null })), p, { ...ctx, offers: offersFor(p) });
      memo.set(id, r);
    }
    return r;
  };
  const allIdx = items.map((_, i) => i);

  // Single apps.
  const singles = apps.map((p) => {
    const r = pricePart(p, allIdx);
    const missingIdx = allIdx.filter((i) => items[i].prices[p] == null);
    const subEstimate = r2(missingIdx.reduce((a, i) => a + median(Object.values(items[i].prices)), 0));
    const complete = missingIdx.length === 0;
    const eligible = complete || !!ctx.allowSubstitutes;
    return { ...r, platform: p, complete, eligible, subEstimate: complete ? 0 : subEstimate, compare: eligible ? r2(r.final + (complete ? 0 : subEstimate)) : null };
  });
  const ranked = [...singles].sort((a, b) => {
    if (a.eligible !== b.eligible) return a.eligible ? -1 : 1;
    if (a.eligible) return a.compare - b.compare || a.missing.length - b.missing.length || order(a.platform) - order(b.platform);
    return a.missing.length - b.missing.length || a.final - b.final || order(a.platform) - order(b.platform);
  });
  const top = ranked[0] && ranked[0].eligible ? ranked[0] : null;
  const best = top ? { platform: top.platform, final: top.final, payNow: top.payNow, cashback: top.cashback, compare: top.compare, complete: top.complete, missing: top.missing } : null;
  const fullest = ranked.find((r) => r.complete) || null;
  const bestComplete = fullest ? { platform: fullest.platform, final: fullest.final } : null;

  // Splits: every subset of 2–3 apps that covers the basket; each item goes to its cheapest app in the subset, then
  // single items are moved between parts while that lowers the total (reaching a min-order offer, skipping a fee).
  let bestSplit = null;
  if (maxParts >= 2 && apps.length >= 2 && items.length >= 2) {
    const totalOf = (subset, assign) => subset.reduce((a, p) => a + pricePart(p, allIdx.filter((i) => assign[i] === p)).final, 0);
    const candidates = [];
    for (const pick of subsets(apps.length, 2, maxParts)) {
      const subset = pick.map((i) => apps[i]);
      const assign = items.map((it) => cheapestOf(it, subset));
      if (assign.some((p) => p == null) || subset.some((p) => !assign.includes(p))) continue; // can't cover / degenerate
      candidates.push({ subset, assign, total: r2(totalOf(subset, assign)) });
    }
    const rank = (a, b) => a.total - b.total || a.subset.length - b.subset.length || a.subset.join().localeCompare(b.subset.join());
    candidates.sort(rank);
    for (const c of candidates.slice(0, IMPROVE_TOP)) {
      for (let pass = 0; pass < IMPROVE_PASSES; pass++) {
        let moved = false;
        for (let i = 0; i < items.length; i++) {
          const from = c.assign[i];
          for (const to of c.subset) {
            if (to === from || items[i].prices[to] == null) continue;
            const next = c.assign.slice();
            next[i] = to;
            if (!next.includes(from)) continue;
            const t = r2(totalOf(c.subset, next));
            if (t < c.total - 0.004) { c.assign = next; c.total = t; moved = true; break; }
          }
        }
        if (!moved) break;
      }
    }
    candidates.sort(rank);
    const c = candidates[0];
    if (c) {
      const parts = c.subset.map((p) => ({ ...pricePart(p, allIdx.filter((i) => c.assign[i] === p)), platform: p }))
        .sort((a, b) => b.items.length - a.items.length || b.final - a.final || order(a.platform) - order(b.platform));
      const sum = (k) => r2(parts.reduce((a, x) => a + (x[k] || 0), 0));
      bestSplit = { parts, final: sum('final'), payNow: sum('payNow'), cashback: sum('cashback'), feesTotal: sum('feesTotal'), saving: best ? r2(best.compare - sum('final')) : null };
    }
  }
  let split = null;
  if (bestSplit && best && bestSplit.saving >= minSaving - 0.004) split = { ...bestSplit, reason: 'cheaper' };
  else if (bestSplit && !best) split = { ...bestSplit, saving: null, reason: 'complete' };

  return {
    best, bestComplete, split, bestSplit, ranked, unpriced, empty, apps,
    items: items.map((it) => ({ key: it.key, name: it.name, qty: it.qty, unit: it.unit, prices: it.prices, cheapest: cheapestOf(it) })),
  };
}

const shortName = (id) => { const p = platformById(id); return p.short || p.name; };
const rupees = (n) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`;
/** "Blinkit: milk, eggs · Zepto: atta → ₹38 less" (or "→ ₹612 in all" when it's split only to get everything). */
export function splitSummary(split) {
  if (!split || !Array.isArray(split.parts) || !split.parts.length) return '';
  const parts = split.parts.map((p) => `${shortName(p.platform)}: ${p.items.map((i) => i.name).join(', ')}`).join(' · ');
  return split.saving > 0 ? `${parts} → ${rupees(split.saving)} less` : `${parts} → ${rupees(split.final)} in all`;
}

// ------------------------------------------------------------------ recipes
/** Pantry staples (salt, oil, spices…) are marked by the recipe reader: `pantry: true` or a note saying so. */
export const isPantry = (it) => !!(it && (it.pantry === true || /pantry|staple|at home|already have/i.test(String(it.note || ''))));

/** Recipe response ({ title, items: [{ name, qty, unit, note }] }) → { title, items: [{ name, qty, unit, note, pantry }] } (≤ 25). */
export function recipeItems(data) {
  const items = [];
  const seen = new Set();
  for (const raw of (data && Array.isArray(data.items) ? data.items : []).slice(0, 25)) {
    const l = normalizeLine(raw);
    if (!l || seen.has(lc(l.name))) continue;
    seen.add(lc(l.name));
    items.push({ ...l, note: typeof raw.note === 'string' ? raw.note.slice(0, 80) : '', pantry: isPantry(raw) });
  }
  return { title: String((data && data.title) || 'Recipe').trim().slice(0, 80) || 'Recipe', items };
}

const P = { pantry: true, note: 'pantry staple' };
/** Three canned recipes for the demo (the signed-in app asks AI). */
export const DEMO_RECIPES = [
  { id: 'paneer-butter-masala', name: 'Paneer butter masala', title: 'Paneer butter masala · serves 4', match: /paneer|butter masala|makhani/i, items: [
    { name: 'Paneer', qty: 400, unit: 'g' }, { name: 'Tomatoes', qty: 500, unit: 'g' }, { name: 'Onions', qty: 250, unit: 'g' }, { name: 'Butter', qty: 100, unit: 'g' },
    { name: 'Fresh cream', qty: 200, unit: 'ml' }, { name: 'Ginger garlic paste', qty: 1, unit: null }, { name: 'Kasuri methi', qty: 1, unit: null },
    { name: 'Garam masala', qty: 1, unit: null, ...P }, { name: 'Salt', qty: 1, unit: 'kg', ...P }, { name: 'Cooking oil', qty: 1, unit: 'L', ...P },
  ] },
  { id: 'veg-pulao', name: 'Veg pulao', title: 'Veg pulao · serves 4', match: /pulao|pulav|biryani|fried rice|\brice\b/i, items: [
    { name: 'Basmati rice', qty: 1, unit: 'kg' }, { name: 'Carrots', qty: 250, unit: 'g' }, { name: 'Green peas', qty: 250, unit: 'g' }, { name: 'Beans', qty: 250, unit: 'g' },
    { name: 'Onions', qty: 500, unit: 'g' }, { name: 'Ghee', qty: 200, unit: 'ml' }, { name: 'Curd', qty: 400, unit: 'g' },
    { name: 'Whole spices', qty: 1, unit: null, ...P }, { name: 'Salt', qty: 1, unit: 'kg', ...P },
  ] },
  { id: 'masala-omelette', name: 'Masala omelette', title: 'Masala omelette breakfast · serves 2', match: /omelet|omelette|\beggs?\b|breakfast|toast/i, items: [
    { name: 'Eggs', qty: 6, unit: 'pcs' }, { name: 'Bread', qty: 1, unit: null }, { name: 'Butter', qty: 100, unit: 'g' }, { name: 'Onions', qty: 250, unit: 'g' },
    { name: 'Tomatoes', qty: 250, unit: 'g' }, { name: 'Green chillies', qty: 100, unit: 'g' }, { name: 'Coriander', qty: 1, unit: 'pack' }, { name: 'Milk', qty: 1, unit: null },
    { name: 'Salt', qty: 1, unit: 'kg', ...P }, { name: 'Black pepper', qty: 1, unit: null, ...P },
  ] },
];
/** Demo: a canned recipe that matches the text ("paneer butter masala for 4"), or null. */
export function demoRecipe(text) {
  const t = String(text || '').trim();
  const r = t ? DEMO_RECIPES.find((x) => x.match.test(t)) : null;
  return r ? { ...recipeItems({ title: r.title, items: r.items }), id: r.id, sample: true } : null;
}

// ------------------------------------------------------------------ demo prices (labelled "Sample" in the UI)
// [pattern, base unit, ₹ per base unit, usual size in base units for a bare count]. Typical city prices, Nov 2026.
const DEMO_ITEMS = [
  [/\bmilk\b/, 'L', 64, 0.5], [/\beggs?\b/, 'pcs', 7.5, 6], [/\batta\b|wheat flour/, 'kg', 54, 1], [/\brice\b/, 'kg', 95, 1],
  [/\bsugar\b/, 'kg', 48, 1], [/\bsalt\b/, 'kg', 28, 1], [/\bdal\b|\blentils?\b/, 'kg', 160, 1], [/\boil\b/, 'L', 165, 1],
  [/\bghee\b/, 'L', 640, 0.5], [/\bbutter\b/, 'kg', 560, 0.1], [/\bpaneer\b/, 'kg', 420, 0.2], [/\bcurd\b|\bdahi\b|\byogh?urt\b/, 'kg', 150, 0.4],
  [/\bcheese\b/, 'kg', 620, 0.2], [/\bice ?cream\b/, 'L', 260, 0.5], [/\bcream\b/, 'L', 300, 0.2], [/\bbread\b/, 'pack', 50, 1],
  [/\bbananas?\b/, 'pcs', 6, 6], [/\bapples?\b/, 'kg', 220, 1], [/\bonions?\b/, 'kg', 45, 1], [/\bpotato(?:es)?\b|\baloo\b/, 'kg', 38, 1],
  [/\btomato(?:es)?\b/, 'kg', 40, 1], [/\bcarrots?\b/, 'kg', 70, 0.5], [/\bpeas\b/, 'kg', 160, 0.5], [/\bbeans\b/, 'kg', 110, 0.25],
  [/\bcapsicum\b/, 'kg', 120, 0.25], [/\bchill(?:i|y|ies)\b/, 'kg', 120, 0.1], [/ginger garlic paste/, 'pack', 45, 1], [/\bginger\b/, 'kg', 160, 0.1],
  [/\bgarlic\b/, 'kg', 300, 0.1], [/\bcoriander\b|\bdhania\b/, 'pack', 15, 1], [/\bmint\b|\bpudina\b/, 'pack', 15, 1], [/\blemons?\b/, 'pcs', 6, 4],
  [/kasuri methi/, 'pack', 35, 1], [/\bmasala\b|\bspices?\b|\bturmeric\b|\bjeera\b|\bpepper\b/, 'pack', 65, 1], [/\btea\b/, 'kg', 520, 0.25],
  [/\bcoffee\b/, 'kg', 2000, 0.1], [/\boats\b/, 'kg', 190, 1], [/corn ?flakes|\bmuesli\b/, 'kg', 380, 0.5], [/\bbiscuits?\b|\bcookies\b/, 'pack', 30, 1],
  [/\bchips\b|\bkurkure\b/, 'pack', 20, 1], [/\bnamkeen\b|\bbhujia\b/, 'pack', 55, 1], [/\bmaggi\b|\bnoodles\b/, 'pack', 14, 1],
  [/\bcoke\b|coca[- ]?cola|\bpepsi\b|\bsprite\b|thums up|soft drink/, 'L', 54, 0.75], [/\bjuice\b/, 'L', 120, 1], [/\bchocolates?\b/, 'pack', 50, 1],
  [/\bwater\b/, 'L', 20, 1], [/\bdetergent\b|washing powder|\bsurf\b/, 'kg', 150, 1], [/dish ?wash/, 'pack', 110, 1], [/\bsoap\b/, 'pack', 45, 1],
  [/\bshampoo\b/, 'pack', 190, 1], [/\btoothpaste\b/, 'pack', 110, 1], [/\bjam\b/, 'pack', 150, 1], [/\bhoney\b/, 'pack', 230, 1],
  [/\bchicken\b/, 'kg', 280, 0.5], [/\bfish\b/, 'kg', 450, 0.5], [/\bvegetables?\b|\bveggies\b/, 'kg', 100, 0.5],
];
// Sample per-app price levels (not real data): quick-commerce apps a little dearer, BigBasket/JioMart a little cheaper.
const APP_LEVEL = { instamart: 1, blinkit: 1.02, zepto: 0.97, bigbasket: 0.95, amazon_now: 1.01, flipkart_minutes: 0.98, jiomart: 0.94 };
const MEASURES = { kg: ['kg', 1], g: ['kg', 0.001], L: ['L', 1], ml: ['L', 0.001] };

function demoBase(line) {
  const name = lc(line.name);
  const hit = DEMO_ITEMS.find(([re]) => re.test(name));
  if (hit) return { per: hit[1], price: hit[2], size: hit[3] };
  const seed = hash(name);
  return MEASURES[line.unit] ? { per: MEASURES[line.unit][0], price: 80 + (seed % 320), size: 1 } : { per: 'pack', price: 25 + (seed % 175), size: 1 };
}
function demoAmount(line, { per, size }) {
  const q = pos(line.qty) || 1;
  const m = MEASURES[line.unit];
  if (m) return per === 'kg' || per === 'L' ? q * m[1] : size; // weight and volume are treated alike for samples
  if (line.unit === 'dozen') return per === 'pcs' ? q * 12 : q * size;
  if (line.unit === 'pcs') return per === 'pcs' ? q : q * size;
  return per === 'pcs' && q >= size ? q : q * size; // "eggs 12 pack" = 12 eggs; "eggs 2" = 2 packs of 6
}

/** Sample price of one line on one app (whole rupees), or null when the sample says the app doesn't stock it. */
export function demoPrice(line, platform) {
  if (!line || !String(line.name || '').trim()) return null;
  if (hash(`stock|${platform}|${lc(line.name).trim()}`) % 19 === 0) return null;
  const base = demoBase(line);
  const noise = 0.93 + (hash(`${platform}|${lineKey(line)}`) % 15) / 100; // ±7% per item per app
  return Math.max(5, Math.round(base.price * demoAmount(line, base) * (APP_LEVEL[platform] || 1) * noise));
}

/** Deterministic sample price table for the demo: { [platform]: [{ name, qty, unit, price|null }] }. */
export function demoBasketTable(lines, platforms = BASKET_APPS) {
  const out = {};
  for (const p of platforms) out[p] = (lines || []).filter(Boolean).map((l) => ({ name: l.name, qty: pos(l.qty) || 1, unit: l.unit || null, price: demoPrice(l, p) }));
  return out;
}

const DEMO_OFFERS = [
  ['instamart', 'Flat ₹50 off on orders above ₹499'],
  ['blinkit', '₹30 off on orders above ₹299'],
  ['zepto', 'Flat ₹25 off on orders above ₹199'],
  ['bigbasket', '10% off up to ₹100 on HDFC Bank credit cards on orders above ₹699'],
  ['flipkart_minutes', '10% off up to ₹50 on orders above ₹249'],
  ['jiomart', 'Flat ₹40 off on orders above ₹399'],
];
/** Sample order offers for the demo basket (source 'demo'). */
export function demoBasketOffers() {
  return DEMO_OFFERS.map(([platform, title]) => ({ id: `demo:basket:${platform}:${hash(title).toString(36)}`, platform, category: 'groceries', title, source: 'demo' }));
}
