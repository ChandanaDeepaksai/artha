// Core Deals pricing engine: fee models, coupon/card evaluation, BOGO & Nth-ticket offers,
// expiry parsing, and cap/spend-threshold tracking. Pure ES module (browser + Node).

export const FEE_MODELS = {
  food: { delivery: 35, platform: 10, packaging: 15, freeOver: 199 },
  groceries: { delivery: 25, handling: 5, freeOver: 199 },
  movies: { conveniencePerTicket: 30 },
  shopping: { delivery: 40, freeOver: 499 },
  travel: { convenience: 150 },
};

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function pad2(n) { return String(n).padStart(2, '0'); }
function fmtIso(y, m, d) { return `${y}-${pad2(m)}-${pad2(d)}`; }

/**
 * Parse a "valid until" / expiry date from coupon or SMS text.
 * Returns YYYY-MM-DD or null.
 */
export function parseValidUntil(text, now = new Date()) {
  if (!text || typeof text !== 'string') return null;
  const s = text.trim();
  const ref = now instanceof Date ? now : new Date(now);
  const yNow = ref.getUTCFullYear();
  const mNow = ref.getUTCMonth() + 1;
  const dNow = ref.getUTCDate();

  if (/\b(?:today\s+only|ends?\s+tonight|valid\s+today)\b/i.test(s)) {
    return fmtIso(yNow, mNow, dNow);
  }
  const inDays = /\bvalid\s+for\s+(\d{1,2})\s+days?\b/i.exec(s);
  if (inDays) {
    const dt = new Date(Date.UTC(yNow, mNow - 1, dNow + Number(inDays[1])));
    return fmtIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  // ISO YYYY-MM-DD
  const iso = /\b(20\d{2})-(0?[1-9]|1[0-2])-(0?[1-9]|[12]\d|3[01])\b/.exec(s);
  if (iso) return fmtIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));

  // DD/MM/YYYY or DD-MM-YYYY or DD/MM/YY
  const dmy = /\b(0?[1-9]|[12]\d|3[01])[\/\-](0?[1-9]|1[0-2])[\/\-](20\d{2}|\d{2})\b/.exec(s);
  if (dmy) {
    const yr = dmy[3].length === 2 ? 2000 + Number(dmy[3]) : Number(dmy[3]);
    return fmtIso(yr, Number(dmy[2]), Number(dmy[1]));
  }

  // "30 Nov", "30 Nov 2026", "Nov 30", "30th November"
  const dMon = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(20\d{2}))?\b/i.exec(s);
  if (dMon) {
    const d = Number(dMon[1]);
    const m = MONTHS[dMon[2].toLowerCase()];
    let y = dMon[3] ? Number(dMon[3]) : yNow;
    if (!dMon[3] && m < mNow) y += 1;
    return fmtIso(y, m, d);
  }
  const monD = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d{2}))?\b/i.exec(s);
  if (monD) {
    const m = MONTHS[monD[1].toLowerCase()];
    const d = Number(monD[2]);
    let y = monD[3] ? Number(monD[3]) : yNow;
    if (!monD[3] && m < mNow) y += 1;
    return fmtIso(y, m, d);
  }
  return null;
}

/**
 * Remaining cashback cap for a reward given cardUsage map or numeric used amount.
 */
export function capFor(reward, cardUsage) {
  if (!reward || reward.cap == null) return Infinity;
  const cap = Number(reward.cap);
  if (!Number.isFinite(cap)) return Infinity;
  let used = 0;
  if (typeof cardUsage === 'number') used = cardUsage;
  else if (cardUsage && typeof cardUsage === 'object') {
    const key = reward.cardId || reward.card || reward.id;
    const entry = cardUsage[key];
    used = typeof entry === 'number' ? entry : (entry && typeof entry.used === 'number' ? entry.used : 0);
  }
  return Math.max(0, cap - used);
}

function spendFor(reward, cardSpend) {
  if (!reward || !reward.minSpend) return true;
  if (cardSpend == null) return true; // unknown spend -> don't block
  const key = reward.cardId || reward.card || reward.id;
  const spent = typeof cardSpend === 'number' ? cardSpend : (cardSpend[key] ?? null);
  if (spent == null) return true;
  return spent >= reward.minSpend;
}

function evalOfferDiscount(offer, subtotal, qty = 1, unitPrice = subtotal) {
  if (!offer) return 0;
  if (offer.minSpend && subtotal < offer.minSpend) return 0;
  if (offer.minQty && qty < offer.minQty) return 0;
  const type = offer.type || 'flat';
  if (type === 'flat') {
    return Math.min(subtotal, Math.max(0, Number(offer.value || offer.amount || 0)));
  }
  if (type === 'percent') {
    const raw = subtotal * (Number(offer.value || offer.pct || 0) / 100);
    const capped = offer.max != null ? Math.min(raw, Number(offer.max)) : raw;
    return Math.min(subtotal, Math.max(0, Math.round(capped)));
  }
  if (type === 'bogo') {
    if (qty < 2) return 0;
    const freeUnits = Math.min(Math.floor(qty / 2), offer.maxUnits != null ? Number(offer.maxUnits) : 1);
    const perUnit = offer.maxPerUnit != null ? Math.min(unitPrice, Number(offer.maxPerUnit)) : unitPrice;
    const raw = freeUnits * perUnit;
    const capped = offer.max != null ? Math.min(raw, Number(offer.max)) : raw;
    return Math.min(subtotal, Math.max(0, Math.round(capped)));
  }
  if (type === 'percent_nth') {
    const nth = Number(offer.nth || 2);
    if (qty < nth) return 0;
    const perUnit = unitPrice * (Number(offer.value || offer.pct || 0) / 100);
    const cappedUnit = offer.maxPerUnit != null ? Math.min(perUnit, Number(offer.maxPerUnit)) : perUnit;
    const capped = offer.max != null ? Math.min(cappedUnit, Number(offer.max)) : cappedUnit;
    return Math.min(subtotal, Math.max(0, Math.round(capped)));
  }
  return 0;
}

export function estimateItemFees(item, memberships = {}) {
  if (item.fees != null) return Number(item.fees) || 0;
  const cat = item.category || 'food';
  const model = FEE_MODELS[cat] || FEE_MODELS.food;
  const qty = Number(item.qty || 1);
  const sub = Number(item.subtotal != null ? item.subtotal : (Number(item.price || 0) * qty));
  if (cat === 'movies') return (model.conveniencePerTicket || 0) * qty;
  if (cat === 'travel') return model.convenience || 0;
  const hasPass = memberships && (memberships[item.app] || memberships[item.platform]);
  let fee = 0;
  if (model.delivery && (!model.freeOver || sub < model.freeOver) && !hasPass) fee += model.delivery;
  if (model.platform) fee += model.platform;
  if (model.packaging) fee += model.packaging;
  if (model.handling) fee += model.handling;
  return fee;
}

/**
 * Compute full price breakdown for a single app option.
 */
export function priceQuote(item, ctx = {}) {
  const qty = Math.max(1, Number(item.qty || 1));
  const unitPrice = Number(item.price || 0);
  const subtotal = item.subtotal != null ? Number(item.subtotal) : unitPrice * qty;
  const fees = estimateItemFees(item, ctx.memberships);
  const appId = (item.app || item.platform || '').toLowerCase();

  // 1. Best coupon for this app
  const allCoupons = [
    ...(Array.isArray(item.coupons) ? item.coupons : []),
    ...(Array.isArray(ctx.coupons) ? ctx.coupons : []),
  ].filter((c) => !c.app || c.app.toLowerCase() === appId);

  let bestCoupon = null;
  let couponDiscount = 0;
  for (const c of allCoupons) {
    const d = evalOfferDiscount(c, subtotal, qty, unitPrice);
    if (d > couponDiscount) {
      couponDiscount = d;
      bestCoupon = c;
    }
  }

  const afterCoupon = Math.max(0, subtotal + fees - couponDiscount);

  // 2. Best card offer (instant discount or cashback)
  const ownedCards = Array.isArray(ctx.cards) ? ctx.cards : [];
  let bestCard = null;
  let cardInstant = 0;
  let cardCashback = 0;
  let capped = false;
  let capNote = null;

  for (const card of ownedCards) {
    const rewards = Array.isArray(card.rewards) ? card.rewards : [];
    for (const r of rewards) {
      if (r.apps && !r.apps.includes(appId) && !r.apps.includes('*')) continue;
      if (r.categories && !r.categories.includes(item.category || 'food') && !r.categories.includes('*')) continue;
      if (!spendFor({ ...r, cardId: card.id }, ctx.cardSpend)) continue;

      const rawBenefit = evalOfferDiscount(r, afterCoupon, qty, unitPrice);
      if (rawBenefit <= 0) continue;

      if (r.mode === 'instant' || r.type === 'bogo' || r.type === 'percent_nth') {
        if (rawBenefit > cardInstant + cardCashback) {
          bestCard = { ...card, reward: r };
          cardInstant = rawBenefit;
          cardCashback = 0;
          capped = false;
          capNote = null;
        }
      } else {
        const rem = capFor({ ...r, cardId: card.id }, ctx.cardUsage);
        if (rem <= 0) {
          capped = true;
          capNote = `Your ${card.name} cashback (up to ₹${r.cap}) is used up for this period, so it isn't counted here.`;
          continue;
        }
        const cb = Math.min(rawBenefit, rem);
        if (cb < rawBenefit) capped = true;
        if (cb > cardInstant + cardCashback) {
          bestCard = { ...card, reward: r };
          cardInstant = 0;
          cardCashback = cb;
        }
      }
    }
  }

  const payNow = Math.max(0, afterCoupon - cardInstant);
  const effectivePrice = Math.max(0, payNow - cardCashback);
  const savings = Math.max(0, subtotal + fees - effectivePrice);

  return {
    ...item,
    app: appId,
    qty,
    unitPrice,
    subtotal,
    fees,
    couponDiscount,
    appliedCoupon: bestCoupon,
    cardDiscount: cardInstant,
    cashback: cardCashback,
    appliedCard: bestCard,
    payNow,
    effectivePrice,
    capped,
    capNote,
    savings,
  };
}

/**
 * Quote all items and sort from lowest effectivePrice to highest.
 */
export function compareAll(items = [], ctx = {}) {
  return (Array.isArray(items) ? items : [])
    .map((item) => priceQuote(item, ctx))
    .sort((a, b) => a.effectivePrice - b.effectivePrice || a.payNow - b.payNow);
}
