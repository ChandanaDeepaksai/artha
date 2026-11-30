// Pure helpers for /api/deals: turn Swiggy / Zomato MCP payloads, AI output and coupon text into the Deals
// contract shapes (Quote and Offer, documented at the top of api/deals.js). No I/O and no Node-only imports,
// so the browser test suite can load this file directly.

export const QUOTE_PLATFORMS = ['swiggy', 'zomato', 'instamart', 'dineout', 'scenes'];
export const CATEGORIES = ['food', 'groceries', 'dining', 'events', 'shopping', 'rides', 'medicines'];
export const OFFER_KINDS = ['coupon', 'bank', 'wallet', 'membership', 'delivery'];
export const OFFER_TYPES = ['percent', 'flat', 'free_delivery', 'cashback_percent', 'cashback_flat'];
export const NETWORKS = ['Visa', 'Mastercard', 'RuPay', 'Amex', 'Diners'];
export const MEMBERSHIPS = ['swiggy_one', 'zomato_gold', 'amazon_prime', 'flipkart_plus', 'blinkit_plus', 'zepto_pass', 'bb_star', 'district_pass', 'uber_one', 'ola_prime'];

// ---------------------------------------------------------------- small value helpers

const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
export const round2 = (n) => Math.round(n * 100) / 100;

/** Number from a number or a display string ("₹1,249.50", "4.3", "2.1 km"); null when there is none. */
export function num(v) {
  if (v == null || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(String(v));
  if (!m) return null;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
}

/** Rupee amount in [0, max] rounded to paise, else null. */
export function money(v, max = 1e6) {
  const n = num(v);
  return n == null || n < 0 || n > max ? null : round2(n);
}

/** Single-line trimmed text of at most `max` characters ('' when missing). */
export function text(v, max = 200) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Short stable hash (FNV-1a, base 36) for ids. */
export function hash(s) {
  let h = 0x811c9dc5;
  const str = String(s);
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

export function slug(v, max = 40) {
  return text(v, 200).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, max);
}

export function httpsUrl(v, max = 1500) {
  if (typeof v !== 'string' || !v || v.length > max) return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && u.hostname.includes('.') ? u.toString() : null;
  } catch {
    return null;
  }
}

export function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ''); } catch { return ''; }
}

const rating = (v) => {
  const n = num(isObj(v) ? v.value : v);
  return n != null && n > 0 && n <= 5 ? round2(n) : null;
};

/** Distance in km from 2.1 · "2.1 km" · "800 m". */
export function km(v) {
  if (typeof v === 'number') return v >= 0 && v < 500 ? Math.round(v * 10) / 10 : null;
  const s = text(v, 40).toLowerCase();
  const n = num(s);
  if (n == null || n < 0) return null;
  const k = /\d\s*m\b/.test(s) && !/km/.test(s) ? n / 1000 : n;
  return k < 500 ? Math.round(k * 10) / 10 : null;
}

const flag = (v) => (typeof v === 'boolean' ? v : v === 1 || v === '1' || v === 'true' ? true : v === 0 || v === '0' || v === 'false' ? false : null);

/** Lower-case words of a dish / product name without filler words. */
export function tokensOf(s) {
  const stop = new Set(['and', 'with', 'the', 'of', 'a', 'an', 'in', 'for', 'to', 'on', 'or', 'n']);
  return String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w && !stop.has(w));
}

/** Share of the query's words found in `name` (prefix matches count, so "momo" ≈ "momos"). */
export function matchScore(query, name) {
  const q = tokensOf(query);
  const n = tokensOf(name);
  if (!q.length || !n.length) return 0;
  let hits = 0;
  for (const w of q) if (n.some((x) => x === w || (w.length >= 3 && (x.startsWith(w) || w.startsWith(x)) && x.length >= 3))) hits++;
  return hits / q.length;
}

// ---------------------------------------------------------------- contract shapes

export function makeOffer(o) {
  return {
    id: o.id,
    platform: o.platform || 'any',
    category: o.category ?? null,
    title: o.title || '',
    code: o.code ?? null,
    kind: OFFER_KINDS.includes(o.kind) ? o.kind : 'coupon',
    type: OFFER_TYPES.includes(o.type) ? o.type : null,
    value: o.value ?? null,
    max: o.max ?? null,
    minOrder: o.minOrder ?? null,
    appliesTo: o.appliesTo === 'bill' ? 'bill' : 'items',
    card: o.card ?? null,
    payment: o.payment ?? null,
    newUsersOnly: !!o.newUsersOnly,
    membership: o.membership ?? null,
    stacks: typeof o.stacks === 'boolean' ? o.stacks : null, // null = unknown: the front-end applies its platform rules
    validUntil: o.validUntil ?? null,
    days: o.days ?? null,
    source: o.source,
    sourceUrl: o.sourceUrl ?? null,
    verifiedAt: o.verifiedAt ?? null,
    terms: o.terms || '',
    ...(o.description ? { description: o.description } : {}),
    ...(typeof o.applicable === 'boolean' ? { applicable: o.applicable } : {}),
    ...(o.sourceName ? { sourceName: o.sourceName } : {}),
    ...(o.storeId ? { storeId: o.storeId } : {}),
  };
}

export function makeQuote(q) {
  const price = q.price ?? null;
  const mrp = q.mrp != null && price != null && q.mrp > price ? q.mrp : null;
  return {
    id: q.id,
    platform: q.platform,
    category: q.category ?? null,
    source: q.source || 'live',
    title: q.title || '',
    store: q.store || '',
    storeId: q.storeId ?? null,
    itemId: q.itemId ?? null,
    qty: q.qty || 1,
    unit: q.unit ?? null,
    price,
    mrp,
    fees: q.fees ?? null,
    feesExact: !!q.feesExact,
    offers: q.offers || [],
    addOns: q.addOns || [],
    rating: q.rating ?? null,
    eta: q.eta ?? null,
    distanceKm: q.distanceKm ?? null,
    veg: q.veg ?? null,
    image: q.image ?? null,
    link: q.link ?? null,
    capturedAt: q.capturedAt || null,
    note: q.note || '',
    ...(q.cart ? { cart: q.cart } : {}),
    ...(q.bill ? { bill: q.bill } : {}),
  };
}

// ---------------------------------------------------------------- offer text → numbers

const RS = '(?:₹|rs\\.?|inr)\\s*';
const AMT = '(\\d[\\d,]*(?:\\.\\d+)?)';
const amount = (s) => Number(String(s).replace(/,/g, ''));
const RE_PCT = /(\d{1,2}(?:\.\d+)?)\s*%/;
const RE_UPTO = new RegExp(`(?:up\\s*to|upto|max(?:imum)?(?:\\s+(?:discount|cashback|benefit|savings?|off))?(?:\\s+of)?|capped\\s+at)\\s*${RS}${AMT}`, 'i');
const RE_FLAT = new RegExp(`flat\\s*${RS}${AMT}|${RS}${AMT}\\s*(?:off|discount|instant\\s+discount|cash\\s*back)|(?:get|save|flat)\\s+${RS}${AMT}`, 'i');
const RE_MIN = new RegExp(
  `(?:above|over|min(?:imum)?\\.?(?:\\s+(?:order|cart|bill|txn|transaction|spend|purchase|booking))?(?:\\s+(?:value|amount))?(?:\\s+of)?|`
  + `orders?\\s+(?:above|over|of|worth)|(?:bills?|transactions?|txns?|spends?|purchases?)\\s+(?:above|over|of|worth))\\s*(?:of\\s*)?${RS}${AMT}`,
  'i',
);

export const BANKS = [
  ['HDFC Bank', /\bhdfc\b/i, 'hdfc'],
  ['ICICI Bank', /\bicici\b/i, 'icici'],
  ['SBI Card', /\bsbi\b|state bank/i, 'sbi'],
  ['Axis Bank', /\baxis\b/i, 'axis'],
  ['Kotak Mahindra Bank', /\bkotak\b/i, 'kotak'],
  ['IndusInd Bank', /\bindusind\b/i, 'indusind'],
  ['Yes Bank', /\byes\s*bank\b/i, 'yesbank'],
  ['RBL Bank', /\brbl\b/i, 'rbl'],
  ['IDFC FIRST Bank', /\bidfc\b/i, 'idfc'],
  ['AU Small Finance Bank', /\bau\s+(?:small\s+finance\s+)?bank\b/i, 'aubank'],
  ['Federal Bank', /\bfederal\s+bank\b/i, 'federalbank'],
  ['Bank of Baroda', /\bbob(?:card)?\b|bank of baroda/i, 'bankofbaroda'],
  ['HSBC', /\bhsbc\b/i, 'hsbc'],
  ['Standard Chartered', /standard chartered|\bstanchart\b/i, 'sc'],
  ['American Express', /\bamex\b|american express/i, 'americanexpress'],
  ['Citi', /\bciti(?:bank)?\b/i, 'citi'],
  ['OneCard', /\bone\s*card\b/i, 'onecard'],
  ['Punjab National Bank', /\bpnb\b|punjab national/i, 'pnb'],
  ['Canara Bank', /\bcanara\b/i, 'canara'],
  ['Union Bank of India', /\bunion bank\b/i, 'unionbank'],
  ['DBS Bank', /\bdbs\b/i, 'dbs'],
];
const WALLETS = [
  ['amazonpay', /amazon\s*pay/i],
  ['paytm', /\bpaytm\b/i],
  ['mobikwik', /\bmobikwik\b/i],
  ['phonepe', /\bphone\s*pe\b/i],
  ['freecharge', /\bfreecharge\b/i],
  ['airtel', /airtel\s*(?:payments|money|thanks)/i],
  ['cred', /\bcred\b/i],
  ['simpl', /\bsimpl\b/i],
  ['lazypay', /\blazy\s*pay\b/i],
  ['jiomoney', /jio\s*money/i],
  ['slice', /\bslice\b/i],
  ['gpay', /google\s*pay|\bgpay\b/i],
];

export function normBank(v) {
  const s = text(v, 60);
  if (!s) return null;
  const hit = BANKS.find(([, re]) => re.test(s));
  return hit ? hit[0] : s;
}

export function normNetwork(v) {
  const s = text(v, 30).toLowerCase();
  if (!s) return null;
  if (/visa/.test(s)) return 'Visa';
  if (/master/.test(s)) return 'Mastercard';
  if (/rupay/.test(s)) return 'RuPay';
  if (/amex|american/.test(s)) return 'Amex';
  if (/diners/.test(s)) return 'Diners';
  return null;
}

export function normPayment(v) {
  const s = text(v, 40).toLowerCase();
  if (!s) return null;
  const w = WALLETS.find(([, re]) => re.test(s));
  if (w) return `wallet:${w[0]}`;
  if (/^wallet:[a-z0-9]{2,20}$/.test(s)) return s;
  if (/\bupi\b/.test(s)) return 'upi';
  return null;
}

function cardOf(s) {
  const bank = BANKS.find(([, re]) => re.test(s));
  const network = normNetwork((/\bvisa\b|master\s*card|\brupay\b|\bamex\b|american express|\bdiners\b/i.exec(s) || [''])[0]);
  if (!bank && !network) return null;
  if (!bank && !/card/i.test(s)) return null;
  const type = /credit/i.test(s) ? 'credit' : /debit/i.test(s) ? 'debit' : null;
  return { bank: bank ? bank[0] : null, network, type, cardName: null };
}

/**
 * Reads the numbers out of offer wording: "60% OFF UPTO ₹120", "FLAT ₹100 OFF", "ABOVE ₹299", "10% cashback up to
 * ₹150 with HDFC Bank credit cards", "Free delivery", "Paytm UPI". Unknown parts stay null.
 */
export function parseOfferText(input) {
  const s = String(input || '').replace(/\s+/g, ' ').trim();
  const out = { type: null, value: null, max: null, minOrder: null, kind: 'coupon', card: null, payment: null, membership: null, newUsersOnly: false, stacks: null };
  if (!s) return out;
  const cashback = /cash\s*back/i.test(s);
  const pct = RE_PCT.exec(s);
  const upto = RE_UPTO.exec(s);
  const flat = RE_FLAT.exec(s);
  const min = RE_MIN.exec(s);
  if (pct && Number(pct[1]) > 0 && Number(pct[1]) <= 100) {
    out.type = cashback ? 'cashback_percent' : 'percent';
    out.value = Number(pct[1]);
    if (upto) out.max = amount(upto[1]);
  } else if (flat) {
    out.type = cashback ? 'cashback_flat' : 'flat';
    out.value = amount(flat[1] || flat[2] || flat[3]);
  } else if (/free\s+deliver/i.test(s)) {
    out.type = 'free_delivery';
  }
  if (min) out.minOrder = amount(min[1]);
  if (out.type === 'flat' && out.minOrder != null && out.value === out.minOrder && !/off|flat|discount|cash\s*back/i.test(s.replace(min[0], ''))) {
    out.type = null; // "ABOVE ₹299" alone is a condition, not a discount
    out.value = null;
  }
  out.card = cardOf(s);
  const wallet = WALLETS.find(([, re]) => re.test(s));
  out.payment = wallet ? `wallet:${wallet[0]}` : /\bupi\b/i.test(s) ? 'upi' : null;
  if (/swiggy\s*one|\bone\s+(?:lite\s+)?members?/i.test(s)) out.membership = 'swiggy_one';
  else if (/zomato\s*gold|\bgold\s+members?/i.test(s)) out.membership = 'zomato_gold';
  else if (/\bprime\s+members?|amazon\s*prime/i.test(s)) out.membership = 'amazon_prime';
  out.newUsersOnly = /new\s+users?|first\s+order|first\s+\d+\s+orders|new\s+to\s+\w+|new\s+customers?/i.test(s);
  // true / false only when the wording says so; null = unknown (the front-end applies its platform rules)
  out.stacks = /can(?:not|'t|’t) be (?:clubbed|combined)|not (?:be )?(?:clubbed|combined)|not (?:valid|applicable) with (?:any )?other/i.test(s)
    ? false
    : /\bclub(?:bed|bable)?\b|combin|\bstack|along with (?:a |any )?coupon|over and above/i.test(s) ? true : null;
  out.kind = out.card ? 'bank' : out.payment ? 'wallet' : out.membership ? 'membership' : out.type === 'free_delivery' ? 'delivery' : 'coupon';
  return out;
}

function couponCode(v) {
  const s = text(v, 40);
  return /^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/.test(s) ? s : null;
}

/** An Offer from free text plus fixed fields (`base` wins over what the text parser found). */
export function offerFromText(words, base) {
  const p = parseOfferText(words);
  const kind = base.kind && base.kind !== 'coupon' ? base.kind : p.kind;
  return makeOffer({
    type: p.type,
    value: p.value,
    max: p.max,
    minOrder: p.minOrder,
    card: p.card,
    payment: p.payment,
    membership: p.membership,
    newUsersOnly: p.newUsersOnly,
    stacks: p.stacks,
    ...base,
    kind,
  });
}

// ---------------------------------------------------------------- Swiggy Food

/** Price of the default variant selection plus the cart hint update_food_cart needs for it. */
export function swiggyDefaultSelection(it) {
  const base = money(it && it.price);
  const combination = it && it.priceModel === 'combination';
  const pick = (list) => {
    const vs = arr(list).filter(isObj);
    return vs.find((v) => v.default === 1 || v.default === true) || vs.find((v) => v.inStock !== 0 && v.inStock !== false) || vs[0] || null;
  };
  if (arr(it && it.variantsV2).length) {
    const sel = [];
    let add = 0;
    let combo = null;
    for (const g of it.variantsV2) {
      if (!isObj(g)) continue;
      const v = pick(g.variations);
      if (!v || v.id == null) continue;
      sel.push({ group_id: text(g.groupId, 64), variation_id: text(v.id, 64) });
      const p = money(v.price);
      if (p != null) { add += p; combo = p; }
    }
    const price = combination ? combo ?? base : base != null ? round2(base + add) : add ? round2(add) : null;
    return { price, cart: sel.length ? { variantsV2: sel } : null };
  }
  if (arr(it && it.variations).length) {
    const v = pick(it.variations);
    if (v && v.id != null) {
      const p = money(v.price);
      const price = combination ? p ?? base : base != null ? round2(base + (p || 0)) : p;
      return { price, cart: { variants: [{ group_id: text(v.groupId, 64), variation_id: text(v.id, 64) }] } };
    }
  }
  return { price: base, cart: null };
}

export function swiggyMenuQuote(it, { capturedAt } = {}) {
  if (!isObj(it)) return null;
  const storeId = text(it.restaurant_id ?? it.restaurantId, 64);
  const itemId = text(it.menu_item_id ?? it.id ?? it.itemId, 64);
  const title = text(it.name, 120);
  if (!storeId || !itemId || !title) return null;
  if (it.inStock === 0 || it.inStock === false) return null;
  const { price, cart } = swiggyDefaultSelection(it);
  return makeQuote({
    id: `swiggy:${storeId}:${itemId}`,
    platform: 'swiggy',
    category: 'food',
    source: 'live',
    title,
    store: text(it.restaurant_name ?? it.restaurantName, 80) || 'Swiggy restaurant',
    storeId,
    itemId,
    price,
    rating: rating(it.rating),
    veg: flag(it.isVeg),
    image: httpsUrl(it.imageUrl),
    capturedAt,
    note: [it.isBestseller ? 'Bestseller' : '', it.hasVariants ? 'Default size/option' : '', it.hasAddons ? 'Add-ons available' : ''].filter(Boolean).join(' · '),
    cart,
  });
}

/** search_menu data → Quotes (in Swiggy's relevance order, de-duplicated, out-of-stock dropped). */
export function swiggyMenuQuotes(data, { capturedAt, limit = 20 } = {}) {
  const out = [];
  const seen = new Set();
  for (const it of arr(data && (data.items || data.dishes || data.menuItems))) {
    const q = swiggyMenuQuote(it, { capturedAt });
    if (!q || seen.has(q.id)) continue;
    seen.add(q.id);
    out.push(q);
    if (out.length >= limit) break;
  }
  return out;
}

/** fetch_food_coupons data → Offers (raw title/description/terms and code kept; numbers parsed when obvious). */
export function swiggyCouponOffers(data, { storeId = null, capturedAt = null } = {}) {
  const out = [];
  const seen = new Set();
  for (const section of arr(data && (data.coupon_sections || data.couponSections))) {
    if (!isObj(section)) continue;
    const paymentSection = /pay|bank|card|wallet|upi/i.test(`${section.title || ''} ${section.type || ''}`);
    for (const c of arr(section.coupons)) {
      if (!isObj(c)) continue;
      const title = text(c.title, 140);
      const subtitle = text(c.subtitle, 200);
      const description = text(c.description, 300);
      const ribbon = text(c.ribbon_text, 60);
      const shown = title || description || subtitle;
      if (!shown) continue;
      const bullets = arr(c.terms_and_conditions && c.terms_and_conditions.bullet_texts).map((b) => text(b, 300)).filter(Boolean);
      const code = couponCode(c.code ?? c.couponCode ?? c.id);
      const p = parseOfferText([title, subtitle, description, ribbon].filter(Boolean).join(' · '));
      if (bullets.length) {
        const t = parseOfferText(bullets.join(' · '));
        if (p.minOrder == null) p.minOrder = t.minOrder;
        if (p.max == null && (p.type === 'percent' || p.type === 'cashback_percent')) p.max = t.max;
        if (!p.card && t.card) { p.card = t.card; p.kind = 'bank'; }
        if (!p.newUsersOnly) p.newUsersOnly = t.newUsersOnly;
      }
      let kind = p.kind;
      if (paymentSection && (kind === 'coupon' || kind === 'delivery')) kind = p.payment ? 'wallet' : 'bank';
      const id = `swiggy:${code || hash(shown)}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(makeOffer({
        id,
        platform: 'swiggy',
        category: 'food',
        title: shown,
        code,
        kind,
        type: p.type,
        value: p.value,
        max: p.max,
        minOrder: p.minOrder,
        appliesTo: 'items',
        card: p.card,
        payment: p.payment,
        newUsersOnly: p.newUsersOnly,
        membership: p.membership,
        stacks: p.stacks,
        source: 'live',
        verifiedAt: capturedAt,
        terms: bullets.join(' • ').slice(0, 600),
        description: [subtitle, description, ribbon].filter(Boolean).join(' · ').slice(0, 300),
        applicable: typeof c.applicable === 'boolean' ? c.applicable : undefined,
        storeId,
      }));
    }
  }
  return out;
}

const cartRoot = (raw) => {
  if (isObj(raw) && isObj(raw.data) && (raw.data.pricing || raw.data.items || raw.data.cart_id || raw.data.restaurant)) return raw.data;
  return isObj(raw) ? raw : {};
};

/** Items in a get_food_cart / update_food_cart payload. */
export function swiggyCartItems(raw) {
  const c = cartRoot(raw);
  return arr(c.items).filter(isObj).map((it) => ({
    itemId: text(it.menu_item_id ?? it.itemId ?? it.id, 64),
    name: text(it.name, 120),
    qty: Math.max(1, Math.round(num(it.quantity) || 1)),
    total: money(it.final_price ?? it.total ?? it.subtotal),
  }));
}

/** get_food_cart payload → exact bill: { itemTotal, fees, total, discount, couponApplied, freeDelivery, ... }. */
export function swiggyCartBill(raw) {
  const c = cartRoot(raw);
  const pricing = isObj(c.pricing) ? c.pricing : isObj(c.bill) ? c.bill : {};
  const offers = isObj(c.offers) ? c.offers : {};
  const items = swiggyCartItems(raw);
  const itemTotal = money(pricing.item_total ?? pricing.itemTotal) ?? (items.length ? round2(items.reduce((s, i) => s + (i.total || 0), 0)) : null);
  const delivery = money(pricing.delivery_charge ?? pricing.deliveryFee ?? pricing.delivery_fee) ?? 0;
  const taxes = money(pricing.taxes_and_charges ?? pricing.taxes) ?? 0;
  const total = money(pricing.to_pay ?? pricing.toPay ?? pricing.total);
  const couponDiscount = money(offers.coupon_discount) || 0; // coupon_discount 0 = only suggested, not applied
  let other = 0;
  let extraDiscount = 0;
  if (total != null && itemTotal != null) {
    const residual = round2(total - (itemTotal + delivery + taxes - couponDiscount));
    if (residual > 0.5) other = residual;
    else if (residual < -0.5) extraDiscount = -residual;
  }
  const restaurant = isObj(c.restaurant) ? c.restaurant : {};
  return {
    itemTotal,
    fees: { delivery, packaging: 0, platform: 0, taxes, other },
    total,
    discount: round2(couponDiscount + extraDiscount),
    couponApplied: couponDiscount > 0 ? text(offers.coupon_applied, 40) || null : null,
    freeDelivery: !!offers.free_delivery_applied,
    deliveryStrikeoff: money(pricing.delivery_charge_strikeoff),
    restaurantId: text(restaurant.id ?? c.restaurantId ?? c.restaurant_id, 64) || null,
    restaurantName: text(restaurant.name, 80) || null,
    items,
    itemCount: Math.max(items.reduce((s, i) => s + i.qty, 0), Math.round(num(c.item_count) || 0)),
    note: text(c.modifier_issue, 200) || '',
  };
}

/** Cheapest simple dishes of a get_restaurant_menu page → addOns for "add ₹X to unlock". */
export function swiggyAddOns(menu, { excludeId = null, maxPrice = 150, limit = 6 } = {}) {
  const items = [];
  const visit = (cat) => {
    if (!isObj(cat)) return;
    for (const it of arr(cat.items)) {
      if (!isObj(it) || it.inStock === 0 || it.inStock === false || it.hasVariants) continue;
      const price = money(it.price);
      const itemId = text(it.id ?? it.menu_item_id, 64);
      if (price == null || price <= 0 || price > maxPrice || !itemId || itemId === excludeId) continue;
      items.push({ name: text(it.name, 80), price, itemId });
    }
    arr(cat.subcategories).forEach(visit);
  };
  arr(menu && menu.categories).forEach(visit);
  const seen = new Set();
  return items.sort((a, b) => a.price - b.price).filter((i) => (seen.has(i.itemId) ? false : seen.add(i.itemId))).slice(0, limit);
}

// ---------------------------------------------------------------- Instamart

const etaOf = (sla) => {
  if (!isObj(sla)) return text(sla, 30) || null;
  const v = text(sla.value, 10);
  return v ? `${v} ${text(sla.unit, 10).toLowerCase() || 'mins'}` : null;
};
const vegOf = (v) => {
  const s = text(v, 20).toLowerCase();
  if (!s) return null;
  if (/non|egg/.test(s)) return false;
  return /veg/.test(s) ? true : null;
};

/** search_products data → one Quote per in-stock pack size (at most 3 per product). */
export function instamartQuotes(data, { capturedAt, limit = 20 } = {}) {
  const out = [];
  for (const p of arr(data && data.products)) {
    if (!isObj(p) || p.inStock === false || p.isAvail === false) continue;
    for (const v of arr(p.variations).filter((x) => isObj(x) && x.isInStockAndAvailable !== false).slice(0, 3)) {
      const spinId = text(v.spinId, 64);
      if (!spinId) continue;
      const pr = isObj(v.price) ? v.price : {};
      const price = money(pr.offerPrice ?? pr.mrp);
      out.push(makeQuote({
        id: `instamart:${spinId}`,
        platform: 'instamart',
        category: 'groceries',
        source: 'live',
        title: text(v.displayName || p.displayName, 120),
        store: 'Instamart',
        storeId: text(p.productId, 64) || null,
        itemId: spinId,
        unit: text(v.quantityDescription, 30) || null,
        price,
        mrp: money(pr.mrp),
        rating: rating(v.rating),
        eta: etaOf(v.sla),
        veg: vegOf(v.vegClassifier),
        image: httpsUrl(v.imageUrl),
        capturedAt,
        note: arr(p.badges).map((b) => text(b && b.text, 40)).filter(Boolean).slice(0, 2).join(' · '),
        cart: { skuId: text(v.skuId, 64) || null, spinId },
      }));
      if (out.length >= limit) return out;
    }
  }
  return out;
}

/** Instamart get_cart / update_cart payload → bill from billBreakdown lines. */
export function instamartCartBill(data) {
  const d = isObj(data) ? data : {};
  const bd = isObj(d.billBreakdown) ? d.billBreakdown : {};
  const fees = { delivery: 0, packaging: 0, platform: 0, taxes: 0, other: 0 };
  let itemTotal = null;
  let discount = 0;
  for (const line of arr(bd.lineItems)) {
    if (!isObj(line)) continue;
    const label = text(line.label, 60).toLowerCase();
    const raw = text(line.value, 40);
    const value = /free/i.test(raw) && num(raw) == null ? 0 : money(Math.abs(num(raw) ?? NaN), 1e6);
    if (value == null) continue;
    const negative = /^\s*[-−–]/.test(raw);
    if (/item|sub\s*total|mrp total|cart value/.test(label) && !/discount|saving/.test(label)) itemTotal = value;
    else if (negative || /discount|saving|coupon|offer/.test(label)) discount += value;
    else if (/deliver/.test(label)) fees.delivery += value;
    else if (/handling|platform|convenience|service/.test(label)) fees.platform += value;
    else if (/packag|bag/.test(label)) fees.packaging += value;
    else if (/gst|tax/.test(label)) fees.taxes += value;
    else fees.other += value;
  }
  const items = arr(d.items).filter(isObj).map((it) => ({
    itemId: text(it.spinId, 64),
    name: text(it.itemName, 120),
    qty: Math.max(1, Math.round(num(it.quantity) || 1)),
    total: money(it.discountedFinalPrice),
  }));
  for (const k of Object.keys(fees)) fees[k] = round2(fees[k]);
  return {
    itemTotal,
    fees,
    total: money(isObj(bd.toPay) ? bd.toPay.value : null) ?? money(d.cartTotalAmount),
    discount: round2(discount),
    items,
    itemCount: items.reduce((s, i) => s + i.qty, 0),
    note: text((isObj(d.cartWarning) && d.cartWarning.message) || d.addressWarning, 200) || '',
  };
}

// ---------------------------------------------------------------- Dineout / Scenes

/** search_restaurants_dineout data → Quotes (price = cost for two, offers apply to the bill). */
export function dineoutQuotes(data, { capturedAt, limit = 15 } = {}) {
  const out = [];
  for (const r of arr(data && data.restaurants)) {
    if (!isObj(r)) continue;
    const id = text(r.id, 64);
    const name = text(r.name, 120);
    if (!id || !name) continue;
    const offers = [];
    for (const o of arr(r.offers)) {
      const title = text(isObj(o) ? o.offerTitle : o, 140);
      if (!title) continue;
      const desc = text(isObj(o) ? o.offerDescription : '', 300);
      offers.push(offerFromText(`${title} ${desc}`, { id: `dineout:${id}:${hash(title)}`, platform: 'dineout', category: 'dining', title, appliesTo: 'bill', source: 'live', verifiedAt: capturedAt, terms: desc, storeId: id }));
    }
    for (const o of arr(r.bankOffers)) {
      const title = text(isObj(o) ? o.offerTitle : o, 140);
      if (!title) continue;
      offers.push(offerFromText(title, { id: `dineout:${id}:${hash(title)}`, platform: 'dineout', category: 'dining', title, kind: 'bank', appliesTo: 'bill', source: 'live', verifiedAt: capturedAt, storeId: id }));
    }
    out.push(makeQuote({
      id: `dineout:${id}`,
      platform: 'dineout',
      category: 'dining',
      source: 'live',
      title: name,
      store: [text(r.locality, 60), text(r.area, 60)].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(', ') || name,
      storeId: id,
      unit: 'for two',
      price: money(r.costForTwo),
      rating: rating(r.rating),
      distanceKm: km(r.distance),
      image: httpsUrl(r.imageUrl),
      capturedAt,
      offers,
      note: ['Cost for two (estimate)', arr(r.cuisine).map((c) => text(c, 30)).filter(Boolean).slice(0, 3).join(', '), arr(r.availableDeals).map((d) => text(isObj(d) ? d.dealTitle : d, 60)).filter(Boolean).slice(0, 2).join(' · ')].filter(Boolean).join(' · '),
    }));
    if (out.length >= limit) break;
  }
  return out;
}

/** Scenes events (search_events suggestions or discover_events cards, plus get_event_details) → Quotes. */
export function scenesQuotes(events, details = new Map(), { capturedAt, limit = 8 } = {}) {
  const out = [];
  for (const e of arr(events)) {
    if (!isObj(e)) continue;
    const eventId = text(e.eventId, 64);
    if (!eventId) continue;
    const d = details.get(eventId) || {};
    const title = text(d.eventName || e.eventName, 120);
    if (!title) continue;
    const priceText = text(d.price || e.price, 40);
    out.push(makeQuote({
      id: `scenes:${eventId}`,
      platform: 'scenes',
      category: 'events',
      source: 'live',
      title,
      store: text(d.venueName || e.venueName || e.location || d.area || e.area, 80),
      storeId: text(d.venueId, 64) || null,
      itemId: eventId,
      unit: 'per ticket',
      price: money(priceText),
      capturedAt,
      note: [text(d.upcomingDate || e.date, 40), /onward|starting|from/i.test(priceText) ? 'Starting price' : ''].filter(Boolean).join(' · '),
    }));
    if (out.length >= limit) break;
  }
  return out;
}

// ---------------------------------------------------------------- Zomato

function zomatoInlineOffers(r, resId, capturedAt) {
  const words = [];
  for (const o of [...arr(r.offers), r.offer, r.offer_text, r.discount_text, r.promo_text]) {
    const t = text(isObj(o) ? o.title || o.text || o.offer_text || o.description : o, 140);
    if (t && /%|₹|rs\.?|off|free/i.test(t)) words.push(t);
  }
  return words.slice(0, 3).map((t) => offerFromText(t, { id: `zomato:${resId}:${hash(t)}`, platform: 'zomato', category: 'food', title: t, source: 'live', verifiedAt: capturedAt, storeId: resId }));
}

const platformLink = (v, domain) => {
  const u = httpsUrl(v);
  return u && (hostOf(u) === domain || hostOf(u).endsWith(`.${domain}`)) ? u : null;
};

/** get_restaurants_for_keyword data → restaurant-level Quotes (price unknown until a dish is matched). */
export function zomatoRestaurantQuotes(data, { capturedAt, limit = 10 } = {}) {
  const out = [];
  for (const r of arr(data && (data.results || data.restaurants))) {
    if (!isObj(r) || r.res_id == null) continue;
    if (/unserviceable|closed|not.?deliver/i.test(text(r.serviceability_status, 40))) continue;
    const resId = text(r.res_id, 32);
    const name = text(r.name, 120);
    if (!resId || !name) continue;
    out.push(makeQuote({
      id: `zomato:${resId}`,
      platform: 'zomato',
      category: 'food',
      source: 'live',
      title: name,
      store: name,
      storeId: resId,
      rating: rating(r.rating),
      eta: text(r.eta, 30) || null,
      distanceKm: km(r.distance),
      image: httpsUrl(r.res_image || r.image),
      link: platformLink(r.url || r.deeplink || r.deep_link, 'zomato.com'),
      capturedAt,
      offers: zomatoInlineOffers(r, resId, capturedAt),
      note: 'Zomato didn’t share a dish price for this restaurant — get the exact bill or open Zomato.',
    }));
    if (out.length >= limit) break;
  }
  return out;
}

function zomatoItem(d) {
  const discounted = money(d.discounted_price);
  const base = money(d.price);
  return {
    variantId: text(d.variant_id, 64),
    name: text(d.name, 120),
    price: discounted ?? base,
    mrp: discounted != null && base != null && base > discounted ? base : null,
    veg: flag(d.is_veg),
    inStock: d.in_stock == null ? true : !!d.in_stock,
  };
}

/**
 * Best dish for `query` in a get_menu_items_listing payload: { item } when prices are included, { mapping } when
 * only item_mappings are (fetch its category next), else null. Every query word must match.
 */
export function zomatoMenuMatch(listing, query) {
  let best = null;
  for (const d of arr(listing && (listing.menu_items || listing.items))) {
    if (!isObj(d) || !d.variant_id || d.in_stock === false) continue;
    const s = matchScore(query, d.name);
    if (s >= 1 && (!best || text(d.name, 120).length < best.name.length)) best = { ...zomatoItem(d) };
  }
  if (best && best.price != null) return { item: best };
  let bm = null;
  for (const m of arr(listing && listing.item_mappings)) {
    if (!isObj(m) || !m.variant_id) continue;
    const name = text(m.item_name || m.name, 120);
    if (matchScore(query, name) >= 1 && (!bm || name.length < bm.name.length)) bm = { variantId: text(m.variant_id, 64), name, category: text(arr(m.categories)[0], 80) };
  }
  return bm && bm.category ? { mapping: bm } : best ? { item: best } : null;
}

/** The item (or variant) `variantId` in a get_restaurant_menu_by_categories payload. */
export function zomatoFindVariant(resp, variantId) {
  for (const d of arr(resp && (resp.menu_items || resp.items))) {
    if (!isObj(d)) continue;
    if (String(d.variant_id) === String(variantId)) return zomatoItem(d);
    for (const v of arr(d.variants)) {
      if (isObj(v) && String(v.variant_id) === String(variantId)) return zomatoItem({ ...d, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)), discounted_price: v.discounted_price });
    }
  }
  return null;
}

/** create_cart response → exact bill from charge_breakdown. */
export function zomatoCartBill(res, { capturedAt = null } = {}) {
  const cart = isObj(res) && isObj(res.cart) ? res.cart : isObj(res) ? res : {};
  const fees = { delivery: 0, packaging: 0, platform: 0, taxes: 0, other: 0 };
  const bd = isObj(cart.charge_breakdown) ? cart.charge_breakdown : {};
  for (const c of arr(bd.base_charges)) {
    if (!isObj(c)) continue;
    const label = `${c.charge_type || ''} ${c.type || ''} ${c.name || ''} ${c.title || ''}`.toLowerCase();
    const amt = money(c.amount) || 0;
    if (/deliver/.test(label)) fees.delivery += amt;
    else if (/packag/.test(label)) fees.packaging += amt;
    else if (/platform|convenience|service|handling/.test(label)) fees.platform += amt;
    else if (/tax|gst/.test(label)) fees.taxes += amt;
    else fees.other += amt;
    for (const t of arr(c.taxes)) fees.taxes += (isObj(t) && money(t.tax_amount)) || 0;
  }
  for (const t of arr(bd.taxes)) fees.taxes += (isObj(t) && money(t.tax_amount)) || 0;
  for (const k of Object.keys(fees)) fees[k] = round2(fees[k]);
  const itemTotal = money(cart.item_total);
  const total = money(cart.final_amount);
  const discount = money(cart.promo_discount_amount) || 0;
  if (itemTotal != null && total != null) {
    const residual = round2(total - (itemTotal + fees.delivery + fees.packaging + fees.platform + fees.taxes + fees.other - discount));
    if (residual > 0.5) fees.other = round2(fees.other + residual);
  }
  let offersRaw = cart.offers;
  if (isObj(offersRaw)) offersRaw = offersRaw.offers || offersRaw.coupons || [];
  const offers = [];
  for (const o of arr(offersRaw)) {
    if (!isObj(o)) continue;
    const title = text(o.title || o.name || o.description, 140);
    if (!title) continue;
    const code = couponCode(o.coupon_code ?? o.couponCode ?? o.code);
    offers.push(offerFromText(`${title} ${text(o.description || o.subtitle, 200)}`, {
      id: `zomato:${code || hash(title)}`,
      platform: 'zomato',
      category: 'food',
      title,
      code,
      source: 'live',
      verifiedAt: capturedAt,
      terms: text(o.terms || o.description || o.subtitle, 400),
      applicable: typeof (o.applicable ?? o.is_applicable) === 'boolean' ? (o.applicable ?? o.is_applicable) : undefined,
    }));
  }
  const items = arr(cart.items).filter(isObj).map((e) => {
    const it = isObj(e.item) ? e.item : e;
    return { itemId: text(it.variant_id ?? it.item_id, 64), name: text(it.name, 120), qty: Math.max(1, Math.round(num(e.quantity) || 1)), total: money(it.discounted_price ?? it.price) };
  });
  return { itemTotal, fees, total, discount, couponApplied: null, items, offers };
}

// ---------------------------------------------------------------- AI output (shared screenshots, grounded offers)

/** First JSON object/array in a model reply (tolerates code fences and prose around it). */
export function extractJson(reply) {
  let t = String(reply || '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(t);
  if (fence) t = fence[1].trim();
  try { return JSON.parse(t); } catch { /* try the outermost braces */ }
  const i = t.indexOf('{');
  const j = t.lastIndexOf('}');
  if (i >= 0 && j > i) { try { return JSON.parse(t.slice(i, j + 1)); } catch { /* fall through */ } }
  const a = t.indexOf('[');
  const b = t.lastIndexOf(']');
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch { /* fall through */ } }
  return null;
}

const PLATFORM_ALIASES = {
  swiggy_instamart: 'instamart', swiggy_dineout: 'dineout', swiggy_scenes: 'scenes', swiggy_food: 'swiggy', district_by_zomato: 'district',
  zomato_district: 'district', '1mg': 'tata1mg', tata_1mg: 'tata1mg', apollo: 'apollo247', apollo_24_7: 'apollo247', apollo_pharmacy: 'apollo247',
  big_basket: 'bigbasket', bb_now: 'bigbasket', book_my_show: 'bookmyshow', ola_cabs: 'ola', amazon_in: 'amazon', amazon_india: 'amazon',
  jio_mart: 'jiomart', zepto_now: 'zepto', flipkart_minute: 'flipkart_minutes', namma_yatri_app: 'namma_yatri', pharm_easy: 'pharmeasy',
};
const platformSlug = (v) => {
  const s = slug(v, 30).replace(/-/g, '_');
  const id = PLATFORM_ALIASES[s] || s;
  return /^[a-z][a-z0-9_]{1,23}$/.test(id) && !['null', 'none', 'unknown', 'other'].includes(id) ? id : null;
};
const isoDate = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);

function cleanFees(f) {
  if (!isObj(f)) return null;
  const out = {};
  let any = false;
  for (const k of ['delivery', 'packaging', 'platform', 'taxes', 'other']) {
    const v = money(f[k], 10000);
    if (v != null) any = true;
    out[k] = v ?? 0;
  }
  return any ? out : null;
}

/** Validates and clamps one AI-produced offer. Returns null for anything unusable or already expired. */
export function cleanOffer(raw, { source, platform: defaultPlatform = null, allowed = null, category = null, today = null, verifiedAt = null, idPrefix = null } = {}) {
  if (!isObj(raw)) return null;
  const title = text(raw.title, 140);
  if (!title) return null;
  const named = platformSlug(raw.platform);
  const platform = named || (allowed && allowed.length === 1 ? allowed[0] : defaultPlatform) || 'any';
  if (allowed && platform !== 'any' && !allowed.includes(platform)) return null; // an offer for some other app
  const terms = text(raw.terms, 400);
  const p = parseOfferText(`${title} ${terms}`);
  const type = OFFER_TYPES.includes(raw.type) ? raw.type : p.type;
  const pctType = type === 'percent' || type === 'cashback_percent';
  const inRange = (v) => (v != null && v > 0 && v <= (pctType ? 100 : 100000) ? round2(v) : null);
  let value = inRange(num(raw.value)) ?? (p.type === type ? inRange(p.value) : null); // fall back to the wording
  if (!type || type === 'free_delivery') value = null;
  const max = money(raw.max ?? (p.type === type ? p.max : null), 100000);
  const minOrder = money(raw.minOrder ?? raw.min_order ?? p.minOrder, 1e6);
  const rc = isObj(raw.card) ? raw.card : {};
  const bankText = rc.bank ?? raw.bank;
  let card = null;
  if (text(bankText, 60) || normNetwork(rc.network ?? raw.cardNetwork)) {
    const ctype = text(rc.type ?? raw.cardType, 10).toLowerCase();
    card = { bank: normBank(bankText), network: normNetwork(rc.network ?? raw.cardNetwork), type: ctype === 'credit' || ctype === 'debit' ? ctype : null, cardName: text(rc.cardName ?? raw.cardName, 60) || null };
  } else if (p.card) card = p.card;
  const payment = normPayment(raw.payment) || (card ? null : p.payment);
  const kind = OFFER_KINDS.includes(raw.kind) ? raw.kind : card ? 'bank' : payment ? 'wallet' : p.kind;
  const validUntil = isoDate(raw.validUntil ?? raw.valid_until);
  if (validUntil && today && validUntil < today) return null;
  const days = Array.isArray(raw.days) ? [...new Set(raw.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => a - b) : null;
  const membership = MEMBERSHIPS.includes(raw.membership) ? raw.membership : p.membership;
  const code = couponCode(raw.code);
  const prefix = idPrefix || source;
  return makeOffer({
    id: `${prefix}:${platform}:${hash([platform, card && card.bank, title.toLowerCase(), code].join('|'))}`,
    platform,
    category: CATEGORIES.includes(raw.category) ? raw.category : category,
    title,
    code,
    kind,
    type,
    value,
    max,
    minOrder,
    appliesTo: raw.appliesTo === 'bill' ? 'bill' : 'items',
    card,
    payment,
    newUsersOnly: typeof raw.newUsersOnly === 'boolean' ? raw.newUsersOnly : p.newUsersOnly,
    membership,
    stacks: typeof raw.stacks === 'boolean' ? raw.stacks : p.stacks,
    validUntil,
    days: days && days.length ? days : null,
    source,
    sourceUrl: httpsUrl(raw.sourceUrl ?? raw.source_url ?? raw.url),
    verifiedAt,
    terms,
  });
}

/** AI reading of a shared screenshot / text → { kind, platform, category, quotes, offers } (validated, clamped). */
export function cleanSharedRead(raw, { platform: hintPlatform = null, category: hintCategory = null, capturedAt = null } = {}) {
  const r = isObj(raw) ? raw : {};
  const platform = platformSlug(r.platform) || platformSlug(hintPlatform) || 'other';
  const category = CATEGORIES.includes(r.category) ? r.category : CATEGORIES.includes(hintCategory) ? hintCategory : null;
  const kind = ['cart', 'listing', 'product', 'offers', 'other'].includes(r.kind) ? r.kind : r.kind === 'bill' ? 'cart' : 'other';
  const isCart = kind === 'cart';
  const quotes = [];
  const seenQ = new Set();
  for (const q of arr(r.quotes).slice(0, 20)) {
    if (!isObj(q)) continue;
    const title = text(q.title, 120);
    if (!title) continue;
    const price = money(q.price);
    const store = text(q.store, 80);
    const fees = cleanFees(q.fees);
    const total = money(q.total);
    const qty = Math.min(99, Math.max(1, Math.round(num(q.qty) || 1)));
    const feeSum = fees ? Object.values(fees).reduce((s, v) => s + v, 0) : 0;
    const id = `shared:${hash([platform, store, title, price, qty].join('|'))}`;
    if (seenQ.has(id)) continue;
    seenQ.add(id);
    quotes.push(makeQuote({
      id,
      platform,
      category,
      source: 'shared',
      title,
      store,
      qty,
      unit: text(q.unit, 30) || null,
      price,
      mrp: money(q.mrp),
      fees,
      feesExact: !!(isCart && fees),
      rating: rating(q.rating),
      eta: text(q.eta, 30) || null,
      veg: flag(q.veg),
      capturedAt,
      note: isCart ? 'Read from your shared cart / bill' : 'Read from what you shared',
      bill: isCart && (total != null || fees)
        ? { itemTotal: price, total, discount: price != null && total != null ? Math.max(0, round2(price + feeSum - total)) : null }
        : null,
    }));
  }
  const offers = [];
  const seenO = new Set();
  for (const o of arr(r.offers).slice(0, 30)) {
    const off = cleanOffer(o, { source: 'shared', platform, category, verifiedAt: capturedAt, today: capturedAt ? String(capturedAt).slice(0, 10) : null });
    if (!off || seenO.has(off.id)) continue;
    off.platform = off.platform === 'any' ? platform : off.platform;
    seenO.add(off.id);
    offers.push(off);
  }
  return { kind, platform, category, quotes, offers };
}

// ---------------------------------------------------------------- Google Search grounding → source URLs

const SOURCE_KEYS = {
  swiggy: ['swiggy'], instamart: ['swiggy'], dineout: ['swiggy', 'dineout'], scenes: ['swiggy'], zomato: ['zomato'], blinkit: ['blinkit'],
  district: ['district', 'zomato'], district_dining: ['district', 'zomato'], magicpin: ['magicpin'], eatsure: ['eatsure'], eazydiner: ['eazydiner'],
  zepto: ['zepto'], bigbasket: ['bigbasket'], amazon: ['amazon'], amazon_now: ['amazon'], flipkart: ['flipkart'], flipkart_minutes: ['flipkart'],
  myntra: ['myntra'], meesho: ['meesho'], bookmyshow: ['bookmyshow'], uber: ['uber'], ola: ['olacabs', 'ola'], rapido: ['rapido'],
  namma_yatri: ['nammayatri'], jiomart: ['jiomart'], pharmeasy: ['pharmeasy'], netmeds: ['netmeds'], tata1mg: ['1mg'],
  apollo247: ['apollo'], nykaa: ['nykaa'], ajio: ['ajio'],
};

/** groundingMetadata.groundingChunks → [{ uri, domain } | null] (index-aligned with the chunks). */
export function groundingChunks(gm) {
  return arr(gm && gm.groundingChunks).map((c) => {
    const w = isObj(c) && isObj(c.web) ? c.web : null;
    const uri = w && httpsUrl(w.uri);
    if (!uri) return null;
    const raw = text(w.domain || w.title, 120).toLowerCase();
    const domain = /^[a-z0-9.-]+\.[a-z]{2,}$/.test(raw.replace(/^www\./, '')) ? raw.replace(/^www\./, '') : hostOf(raw.startsWith('http') ? raw : '') || '';
    return { uri, domain };
  });
}

/**
 * Gives every offer a verifiable source: its own URL when that site was among the search results, else the
 * search result whose cited text contains the offer, else a result from the bank's / platform's own site.
 * Offers with no source are dropped.
 */
export function attachSources(offers, gm) {
  const all = groundingChunks(gm);
  const chunks = all.filter(Boolean);
  if (!chunks.length) return [];
  const supports = arr(gm && gm.groundingSupports).filter(isObj);
  const labelHit = (domain, key) => domain.split('.').some((label) => label.startsWith(key));
  const out = [];
  for (const o of offers) {
    let pickUrl = null;
    let name = null;
    const own = o.sourceUrl ? hostOf(o.sourceUrl) : '';
    if (own && chunks.some((c) => c.domain && (own === c.domain || own.endsWith(`.${c.domain}`)))) {
      pickUrl = o.sourceUrl;
      name = own;
    }
    if (!pickUrl) {
      const needle = o.title.toLowerCase().slice(0, 48);
      for (const s of supports) {
        const seg = text(isObj(s.segment) ? s.segment.text : '', 4000).toLowerCase();
        if (!seg || !(seg.includes(needle) || (o.code && seg.includes(o.code.toLowerCase())))) continue;
        const idx = arr(s.groundingChunkIndices).map(Number).find((i) => all[i]);
        if (idx != null) { pickUrl = all[idx].uri; name = all[idx].domain || null; break; }
      }
    }
    if (!pickUrl) {
      const bank = o.card && o.card.bank ? BANKS.find(([n]) => n === o.card.bank) : null;
      const keys = [...(bank ? [bank[2]] : []), ...(SOURCE_KEYS[o.platform] || (o.platform !== 'any' ? [o.platform] : []))];
      const hit = chunks.find((c) => c.domain && keys.some((k) => labelHit(c.domain, k)));
      if (hit) { pickUrl = hit.uri; name = hit.domain; }
    }
    if (!pickUrl) continue;
    out.push({ ...o, sourceUrl: pickUrl, ...(name ? { sourceName: name } : {}) });
  }
  return out;
}

// ---------------------------------------------------------------- grocery basket (Instamart packs)

const UNIT_DIMS = {
  g: ['g', 1], gm: ['g', 1], gms: ['g', 1], gram: ['g', 1], grams: ['g', 1], kg: ['g', 1000], kgs: ['g', 1000], kilo: ['g', 1000],
  ml: ['ml', 1], l: ['ml', 1000], lt: ['ml', 1000], ltr: ['ml', 1000], ltrs: ['ml', 1000], litre: ['ml', 1000], litres: ['ml', 1000],
  liter: ['ml', 1000], liters: ['ml', 1000], pc: ['pc', 1], pcs: ['pc', 1], piece: ['pc', 1], pieces: ['pc', 1], nos: ['pc', 1],
  unit: ['pc', 1], units: ['pc', 1], egg: ['pc', 1], eggs: ['pc', 1], dozen: ['pc', 12], bunch: ['pc', 1], bunches: ['pc', 1],
  pack: ['pack', 1], packs: ['pack', 1], packet: ['pack', 1], packets: ['pack', 1],
};
const sizeOf = (n, u) => (UNIT_DIMS[u] ? { amount: Number(n) * UNIT_DIMS[u][1], dim: UNIT_DIMS[u][0] } : null);

/** "500 g", "1.5 l", "2 x 500 ml", "200 g x 2", "pack of 6", "1 dozen" → { amount, dim: 'g'|'ml'|'pc'|'pack' } or null. */
export function packSize(desc) {
  const s = String(desc || '').toLowerCase().replace(/,/g, '').trim();
  if (!s) return null;
  let m = /(\d+)\s*[x×]\s*(\d+(?:\.\d+)?)\s*([a-z]+)/.exec(s);
  if (m && UNIT_DIMS[m[3]]) return { amount: Number(m[1]) * sizeOf(m[2], m[3]).amount, dim: UNIT_DIMS[m[3]][0] };
  m = /(\d+(?:\.\d+)?)\s*([a-z]+)\s*[x×]\s*(\d+)/.exec(s);
  if (m && UNIT_DIMS[m[2]]) return { amount: sizeOf(m[1], m[2]).amount * Number(m[3]), dim: UNIT_DIMS[m[2]][0] };
  m = /pack\s*of\s*(\d+)/.exec(s);
  if (m) return { amount: Number(m[1]), dim: 'pc' };
  m = /(\d+(?:\.\d+)?)\s*([a-z]+)/.exec(s);
  return m ? sizeOf(m[1], m[2]) : null;
}

/** Like packSize, but prefers a size in the wanted dimension ("1 pc (approx. 450-500 g)" → 450 g). */
function packSizeIn(desc, dim) {
  const whole = packSize(desc);
  if (!whole || whole.dim === dim) return whole;
  const re = /(\d+(?:\.\d+)?)\s*(?:-\s*\d+(?:\.\d+)?\s*)?([a-z]+)/g;
  const s = String(desc || '').toLowerCase();
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const size = sizeOf(m[1], m[2]);
    if (size && size.dim === dim) return size;
  }
  return whole;
}

/** What to buy: qty + unit ("1", "kg") or "1 kg" → { amount, dim }; a bare count means that many packs. */
export function needOf(qty, unit) {
  const u = String(unit || '').toLowerCase().trim();
  if (typeof qty === 'string' && !u) {
    const size = packSize(qty);
    if (size) return size;
  }
  const n = num(qty);
  const amount = n != null && n > 0 && n <= 100000 ? n : 1;
  return (u && sizeOf(amount, u)) || { amount, dim: 'pack' };
}

/**
 * Best Instamart pick for one basket line: the best-matching products' cheapest in-stock pack that covers the
 * quantity (several packs when one is too small). → { quote, note } or null when nothing matches.
 */
export function instamartBasketPick(data, item, { capturedAt = null } = {}) {
  const name = text(item && item.name, 80);
  if (!name) return null;
  const need = needOf(item.qty, item.unit);
  const products = arr(data && data.products).filter((p) => isObj(p) && p.inStock !== false && p.isAvail !== false);
  const scored = products.map((p) => ({ p, s: matchScore(name, `${p.displayName || ''} ${p.brand || ''}`) })).filter((x) => x.s >= 0.5);
  if (!scored.length) return null;
  const top = Math.max(...scored.map((x) => x.s));
  // The best match in Instamart's own relevance order (a cheaper but different product is not "the same item").
  const product = scored.find((x) => x.s >= top - 1e-9).p;
  let best = null;
  for (const p of [product]) {
    for (const v of arr(p.variations)) {
      if (!isObj(v) || v.isInStockAndAvailable === false || !text(v.spinId, 64)) continue;
      const pr = isObj(v.price) ? v.price : {};
      const unitPrice = money(pr.offerPrice ?? pr.mrp);
      if (!unitPrice) continue;
      let count = 1;
      let size = null;
      let comparable = true;
      if (need.dim === 'pack') count = Math.max(1, Math.min(50, Math.round(need.amount)));
      else {
        size = packSizeIn(v.quantityDescription || v.displayName, need.dim);
        if (size && size.dim === need.dim && size.amount > 0) count = Math.max(1, Math.ceil(need.amount / size.amount - 1e-9));
        else comparable = false;
      }
      if (count > 50) continue;
      const total = round2(count * unitPrice);
      const waste = size && comparable ? count * size.amount - need.amount : 0;
      const cand = { p, v, count, total, unitPrice, comparable, waste };
      const better = !best
        || (cand.comparable && !best.comparable)
        || (cand.comparable === best.comparable && (cand.total < best.total - 0.004 || (Math.abs(cand.total - best.total) <= 0.004 && (cand.count < best.count || (cand.count === best.count && cand.waste < best.waste)))));
      if (better) best = cand;
    }
  }
  if (!best) return null;
  const [q] = instamartQuotes({ products: [{ ...best.p, variations: [best.v] }] }, { capturedAt, limit: 1 });
  if (!q) return null;
  const mrp = money(isObj(best.v.price) ? best.v.price.mrp : null);
  const unit = q.unit || text(best.v.quantityDescription, 30) || null;
  Object.assign(q, {
    qty: best.count,
    price: best.total,
    unitPrice: best.unitPrice,
    mrp: mrp && mrp > best.unitPrice ? round2(mrp * best.count) : null,
    note: [best.count > 1 ? `${best.count} × ${unit || 'pack'}` : unit, best.comparable ? '' : 'pack size not comparable — check the quantity'].filter(Boolean).join(' · '),
  });
  return { quote: q, note: q.note };
}

// ---------------------------------------------------------------- Swiggy order history (usual orders)

/** "1 x Chicken Biryani, Raita x 2" → [{ name, qty }]. */
export function parseOrderedItems(s) {
  return String(s || '').split(/,(?![^()]*\))|\n|;/).map((x) => x.trim()).filter(Boolean).map((part) => {
    let m = /^(\d+)\s*[x×]\s*(.+)$/i.exec(part);
    if (m) return { name: text(m[2], 120), qty: Number(m[1]) };
    m = /^(.+?)\s*[x×]\s*(\d+)$/i.exec(part);
    if (m) return { name: text(m[1], 120), qty: Number(m[2]) };
    m = /^(.+?)\s*\((\d+)\)$/.exec(part);
    if (m) return { name: text(m[1], 120), qty: Number(m[2]) };
    return { name: text(part, 120), qty: 1 };
  }).filter((i) => i.name.length >= 2);
}

const orderTime = (v) => {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(String(v).replace(/(\d)(st|nd|rd|th)\b/, '$1'));
  return Number.isFinite(n) ? new Date(n).toISOString() : null;
};

/**
 * get_food_orders → dishes ordered more than once first, then recent ones:
 * [{ title, store, storeId, platform: 'swiggy', count, lastOrderedAt, price: null, itemId, qty, orderIds }].
 * Cancelled / failed orders are skipped; a dish counts once per order.
 */
export function repeatDishes(orders, { limit = 10 } = {}) {
  const map = new Map();
  for (const o of arr(orders)) {
    if (!isObj(o) || /cancel|fail|refund|reject/i.test(`${o.orderStatus || ''} ${o.orderDeliveryStatus || ''}`)) continue;
    const storeId = text(o.restaurantId, 64);
    const store = text(o.restaurantName, 80);
    if (!storeId && !store) continue;
    const at = orderTime(o.orderedTime);
    const reorder = arr(o.actions).map((a) => (isObj(a) && isObj(a.reorderMeta) ? arr(a.reorderMeta.orderItems) : [])).find((l) => l.length) || [];
    const items = reorder.length
      ? reorder.filter(isObj).map((i) => ({ name: text(i.name, 120), qty: Math.max(1, Math.round(num(i.quantity) || 1)), itemId: text(i.menu_item_id ?? i.item_id, 64) || null }))
      : parseOrderedItems(o.orderedItems).map((i) => ({ ...i, itemId: null }));
    const inOrder = new Set();
    for (const it of items) {
      if (!it.name) continue;
      const key = `${storeId || store.toLowerCase()}|${it.name.toLowerCase()}`;
      if (inOrder.has(key)) continue;
      inOrder.add(key);
      const cur = map.get(key) || { title: it.name, store, storeId: storeId || null, platform: 'swiggy', count: 0, lastOrderedAt: null, price: null, itemId: null, qty: it.qty, orderIds: [] };
      cur.count += 1;
      if (at && (!cur.lastOrderedAt || at > cur.lastOrderedAt)) cur.lastOrderedAt = at;
      if (!cur.itemId && it.itemId) cur.itemId = it.itemId;
      if (o.orderId != null) cur.orderIds.push(text(o.orderId, 40));
      map.set(key, cur);
    }
  }
  return [...map.values()]
    .sort((a, b) => b.count - a.count || String(b.lastOrderedAt || '').localeCompare(String(a.lastOrderedAt || '')))
    .slice(0, limit);
}

/** Per-unit price paid for a dish, from get_food_order_details (excl. delivery / taxes); null if not found. */
export function orderItemPrice(details, dish) {
  const order = isObj(details && details.order) ? details.order : isObj(details) ? details : {};
  const items = arr(order.order_items).filter(isObj);
  const want = String(dish && dish.title || '').toLowerCase();
  const hit = items.find((i) => dish && dish.itemId && String(i.item_id) === String(dish.itemId))
    || items.find((i) => String(i.name || '').toLowerCase() === want)
    || items.find((i) => matchScore(want, i.name) >= 1);
  if (!hit) return null;
  const qty = Math.max(1, num(hit.quantity) || 1);
  const total = num(hit.total) ?? num(hit.final_price) ?? num(hit.subtotal);
  const each = total != null ? total / qty : num(hit.base_price);
  return each != null && each > 0 && each < 100000 ? round2(each) : null;
}

// ---------------------------------------------------------------- recipe → shopping list (AI output)

const RECIPE_UNITS = {
  g: 'g', gm: 'g', gms: 'g', gram: 'g', grams: 'g', kg: 'kg', kgs: 'kg', ml: 'ml', l: 'l', lt: 'l', ltr: 'l', litre: 'l', liter: 'l',
  litres: 'l', liters: 'l', pc: 'pcs', pcs: 'pcs', piece: 'pcs', pieces: 'pcs', nos: 'pcs', no: 'pcs', unit: 'pcs', units: 'pcs',
  pack: 'pack', packs: 'pack', packet: 'pack', packets: 'pack', dozen: 'dozen', bunch: 'bunch', bunches: 'bunch', tbsp: 'tbsp',
  tsp: 'tsp', cup: 'cup', cups: 'cup',
};

/** Validates the AI's shopping list: ≤ 25 unique items, sane quantities, known units, pantry staples flagged. */
export function cleanRecipe(raw) {
  const r = isObj(raw) ? raw : {};
  const items = [];
  const seen = new Set();
  for (const it of arr(r.items).slice(0, 40)) {
    if (!isObj(it)) continue;
    const name = text(it.name, 60);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const q = num(it.qty);
    const note = text(it.note, 80);
    const pantry = it.pantry === true || /pantry|staple/i.test(note);
    items.push({
      name,
      qty: q != null && q > 0 && q <= 10000 ? round2(q) : 1,
      unit: RECIPE_UNITS[text(it.unit, 12).toLowerCase().replace(/\.$/, '')] || 'pcs',
      note: note || (pantry ? 'Pantry staple — skip if you have it' : ''),
      pantry,
    });
    if (items.length >= 25) break;
  }
  const servings = num(r.servings);
  return { title: text(r.title, 80) || 'Shopping list', servings: servings != null && servings >= 1 && servings <= 50 ? Math.round(servings) : null, items };
}
