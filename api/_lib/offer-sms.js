// Brand promo SMS → a personal coupon (Deals feature 5). Pure helpers used by api/ingest.js: who sent it (sender
// header → platform / bank), the coupon code, how long it's valid and a short title. The offer numbers come from the
// front-end engine (public/js/core/deals.js → parseOfferText / normalizeOffer), so the app and the server agree.
// No Node-only imports (the browser test suite loads this file).
import { parseOfferText, normalizeOffer } from '../../public/js/core/deals.js';

/** 6-character sender headers (after "XX-") of brands → platform id. */
export const SENDER_PLATFORMS = {
  SWIGGY: 'swiggy', INSTMT: 'instamart', ZOMATO: 'zomato', BLINKT: 'blinkit', BLNKIT: 'blinkit', ZEPTON: 'zepto', ZEPTO: 'zepto',
  AMAZON: 'amazon', AMAZIN: 'amazon', AMZNIN: 'amazon', FLPKRT: 'flipkart', FLIPKT: 'flipkart', MYNTRA: 'myntra',
  BMSHOW: 'bookmyshow', BKMYSH: 'bookmyshow', DSTRCT: 'district', UBERIN: 'uber', UBER: 'uber', OLACAB: 'ola', RAPIDO: 'rapido',
  BIGBKT: 'bigbasket', BBASKT: 'bigbasket', PHRMEZ: 'pharmeasy', PHMESY: 'pharmeasy', TATA1M: 'tata1mg', ONEMGT: 'tata1mg',
  APOLLO: 'apollo247', NETMED: 'netmeds', MAGICP: 'magicpin', EATSUR: 'eatsure',
};

/** Bank sender headers → card bank (offer platform comes from the text, else 'any'). */
export const SENDER_BANKS = {
  HDFCBK: 'HDFC Bank', ICICIB: 'ICICI Bank', SBICRD: 'SBI Card', SBIINB: 'SBI Card', AXISBK: 'Axis Bank', KOTAKB: 'Kotak Mahindra Bank',
  IDFCFB: 'IDFC FIRST Bank', INDUSB: 'IndusInd Bank', YESBNK: 'Yes Bank', RBLBNK: 'RBL Bank', HSBCIN: 'HSBC', SCBANK: 'Standard Chartered',
  AMEXIN: 'American Express', ONECRD: 'OneCard',
};

const TEXT_PLATFORMS = [
  [/\bswiggy\s*instamart\b|\binstamart\b/i, 'instamart'], [/\bswiggy\s*dineout\b|\bdineout\b/i, 'dineout'], [/\bswiggy\b/i, 'swiggy'],
  [/\bzomato\b/i, 'zomato'], [/\bblinkit\b/i, 'blinkit'], [/\bzepto\b/i, 'zepto'], [/\bbig\s*basket\b|\bbb\s*now\b/i, 'bigbasket'],
  [/\bamazon\b(?!\s*pay)/i, 'amazon'], [/\bflipkart\b/i, 'flipkart'], [/\bmyntra\b/i, 'myntra'], [/\bajio\b/i, 'ajio'], [/\bmeesho\b/i, 'meesho'],
  [/\bbook\s*my\s*show\b/i, 'bookmyshow'], [/\bdistrict\b/i, 'district'], [/\buber\b/i, 'uber'], [/\bola\b/i, 'ola'], [/\brapido\b/i, 'rapido'],
  [/\bpharm\s*easy\b/i, 'pharmeasy'], [/\b(?:tata\s*)?1\s*mg\b/i, 'tata1mg'], [/\bapollo\b/i, 'apollo247'], [/\bnetmeds\b/i, 'netmeds'],
  [/\bmagicpin\b/i, 'magicpin'], [/\beatsure\b/i, 'eatsure'], [/\bjio\s*mart\b/i, 'jiomart'],
];

const CATEGORY = {
  swiggy: 'food', zomato: 'food', magicpin: 'food', eatsure: 'food', instamart: 'groceries', blinkit: 'groceries', zepto: 'groceries',
  bigbasket: 'groceries', jiomart: 'groceries', dineout: 'dining', district: 'events', bookmyshow: 'events', amazon: 'shopping',
  flipkart: 'shopping', myntra: 'shopping', ajio: 'shopping', meesho: 'shopping', uber: 'rides', ola: 'rides', rapido: 'rides',
  pharmeasy: 'medicines', tata1mg: 'medicines', apollo247: 'medicines', netmeds: 'medicines',
};

/** "VM-SWIGGY-P" / "AD-HDFCBK" / "SWIGGY" → "SWIGGY" (DLT prefix and the -P/-S/-T/-G suffix removed). */
export function senderHeader(sender) {
  return String(sender || '').toUpperCase().trim().replace(/^[A-Z]{2}-/, '').replace(/-[A-Z]$/, '').replace(/[^A-Z0-9]/g, '').slice(0, 12);
}

/** → { header, platform? , bank? } (platform for brands, bank for bank headers) or { header } when unknown. */
export function senderInfo(sender) {
  const header = senderHeader(sender);
  if (!header) return { header: '' };
  if (SENDER_PLATFORMS[header]) return { header, platform: SENDER_PLATFORMS[header] };
  if (SENDER_BANKS[header]) return { header, bank: SENDER_BANKS[header] };
  for (const [k, v] of Object.entries(SENDER_PLATFORMS)) if (k.length < 6 && header.startsWith(k)) return { header, platform: v };
  return { header };
}

/** The first app named in the text (Instamart before Swiggy, Amazon but not "Amazon Pay"). */
export function platformInText(text) {
  const hit = TEXT_PLATFORMS.find(([re]) => re.test(String(text || '')));
  return hit ? hit[1] : null;
}

const CODE_STOP = new Set(['VALID', 'TILL', 'UNTIL', 'CODE', 'COUPON', 'VOUCHER', 'APPLY', 'OFFER', 'OFFERS', 'NOW', 'TODAY', 'ONLY', 'FLAT',
  'FREE', 'OFF', 'UPTO', 'EXTRA', 'ORDER', 'ORDERS', 'APP', 'HERE', 'LINK', 'CHECKOUT', 'THIS', 'THAT', 'YOUR', 'WITH', 'AND', 'FOR', 'THE', 'AT', 'ON']);

/** Coupon code: "use code TRY50", "Code: ZOMATO50", "coupon 'SAVE20'", "Apply HDFC10". */
export function couponCodeOf(text) {
  const raw = String(text || '');
  const keyword = /\b(?:promo\s*code|coupon\s*code|voucher\s*code|code|coupon|voucher)\s*(?:is\s*)?[:\-–]?\s*["'“‘]?([A-Za-z0-9][A-Za-z0-9_-]{3,19})\b/gi;
  for (let m = keyword.exec(raw); m; m = keyword.exec(raw)) {
    const token = m[1];
    const code = token.toUpperCase();
    if (CODE_STOP.has(code) || !/[A-Z]/.test(code)) continue;
    if (token === code || /\d/.test(token)) return code; // codes are written in capitals (or carry digits)
  }
  const verb = /\b(?:[Uu]se|[Aa]pply|USE|APPLY)\s+(?:the\s+)?["'“‘]?([A-Z][A-Z0-9_-]{3,19})\b/g; // the code itself in capitals
  for (let m = verb.exec(raw); m; m = verb.exec(raw)) if (!CODE_STOP.has(m[1])) return m[1];
  return null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const MONTH_RE = '(jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*\\.?';
const KEY = "(?:valid(?:ity)?(?:\\s+(?:till|until|upto|up\\s+to|thru|through))?|till|until|upto|up\\s+to|expir(?:es|ing|y)?(?:\\s+on)?|ends?(?:\\s+on)?|last\\s+date|before|by)";
const TIME = '(?:(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)|\\d{1,2}:\\d{2})\\s*(?:hrs?\\s*)?(?:on\\s*)?,?\\s*)?';
const LEAD = `${KEY}\\s*[:\\-]?\\s*(?:on\\s+)?${TIME}`;

const pad = (n) => String(n).padStart(2, '0');

/** Calendar date (y, m, d) of `ms` in a time zone. */
function localYmd(ms, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
    const get = (t) => Number(parts.find((p) => p.type === t).value);
    return { y: get('year'), m: get('month'), d: get('day') };
  } catch {
    const d = new Date(ms + 5.5 * 3600 * 1000);
    return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
  }
}

function ymdIso(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? `${y}-${pad(m)}-${pad(d)}` : null;
}

function addDays(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * Last valid day of an offer from its wording, relative to when the SMS arrived: "valid till 30 Nov", "till 30/11",
 * "expires 30-Nov-26", "valid today", "ends tomorrow", "valid for 3 days", "Nov 30th". → 'YYYY-MM-DD' or null.
 * Day-first numeric dates (Indian style). A date without a year that would be > 2 months in the past rolls over.
 */
export function parseValidity(text, receivedAt = Date.now(), timeZone = 'Asia/Kolkata') {
  const t = String(text || '').toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  const base = localYmd(receivedAt, timeZone);
  const today = `${base.y}-${pad(base.m)}-${pad(base.d)}`;
  if (new RegExp(`${KEY}\\s*(?:on\\s+)?${TIME}(?:today|tonight|midnight)\\b|\\b(?:today only|only today|ends tonight|till midnight|valid for today|last day today)\\b`).test(t)) return today;
  if (new RegExp(`${KEY}\\s*(?:on\\s+)?${TIME}tomorrow\\b`).test(t)) return addDays(today, 1);
  const rel = /\bvalid(?:ity)?\s+(?:for|till)\s+(?:the\s+)?(?:next\s+)?(\d{1,2})\s+days?\b|\b(?:ends?|expires?|expiring)\s+in\s+(\d{1,2})\s+days?\b|\b(?:for\s+)?(?:the\s+)?next\s+(\d{1,2})\s+days?\b/.exec(t);
  const relHours = /\b(?:valid\s+(?:for|till)|next|ends?\s+in|expires?\s+in)\s+(?:the\s+next\s+)?(\d{1,3})\s*(?:hours?|hrs?)\b/.exec(t);
  const withYear = (y, m, d) => {
    let year = y == null ? base.y : y < 100 ? 2000 + y : y;
    let iso = ymdIso(year, m, d);
    if (iso && y == null && iso < addDays(today, -60)) iso = ymdIso((year += 1), m, d);
    return iso;
  };
  const candidates = [];
  const isoM = new RegExp(`${LEAD}(\\d{4})-(\\d{1,2})-(\\d{1,2})\\b`).exec(t);
  if (isoM) candidates.push({ at: isoM.index, iso: ymdIso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3])) });
  const dm = new RegExp(`${LEAD}(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-/.,']*${MONTH_RE}(?:[\\s\\-/.,']*(\\d{4}|\\d{2})(?![\\d:]))?`).exec(t);
  if (dm) candidates.push({ at: dm.index, iso: withYear(dm[3] ? Number(dm[3]) : null, MONTHS[dm[2]], Number(dm[1])) });
  const md = new RegExp(`${LEAD}${MONTH_RE}\\s*(\\d{1,2})(?:st|nd|rd|th)?\\b(?:[\\s,']*(\\d{4})\\b)?`).exec(t);
  if (md) candidates.push({ at: md.index, iso: withYear(md[3] ? Number(md[3]) : null, MONTHS[md[1]], Number(md[2])) });
  const nm = new RegExp(`${LEAD}(\\d{1,2})[/\\-.](\\d{1,2})(?:[/\\-.](\\d{4}|\\d{2}))?(?![\\d:])`).exec(t);
  if (nm && Number(nm[2]) >= 1 && Number(nm[2]) <= 12) candidates.push({ at: nm.index, iso: withYear(nm[3] ? Number(nm[3]) : null, Number(nm[2]), Number(nm[1])) });
  const best = candidates.filter((c) => c.iso).sort((a, b) => a.at - b.at)[0];
  if (best) return best.iso;
  if (rel) return addDays(today, Number(rel[1] || rel[2] || rel[3]));
  if (relHours) {
    const end = localYmd(receivedAt + Number(relHours[1]) * 3600 * 1000, timeZone);
    return `${end.y}-${pad(end.m)}-${pad(end.d)}`;
  }
  return null;
}

/** A short title: the first sentence that carries the offer, without links or a "BRAND:" prefix. */
export function offerTitleOf(text) {
  const clean = String(text || '').replace(/https?:\/\/\S+|www\.\S+|\b[a-z0-9-]+\.(?:in|com|ly|gy|co)\/\S*/gi, '').replace(/\s+/g, ' ').trim();
  const parts = clean.split(/(?<=[.!?])(?<!\b(?:rs|min|max|no|approx|incl|excl|t&c)\.)\s+|\s*[|•]\s*/i).map((p) => p.trim()).filter(Boolean);
  const offerish = /%|₹|\brs\.?\s?\d|\binr\b|\bflat\b|\bfree\b|cash\s*back|\boff\b|\bbogo\b|buy\s*1|b1g1/i;
  const part = parts.find((p) => offerish.test(p)) || parts[0] || clean;
  return part.replace(/^[A-Z][A-Z0-9 &'.-]{1,24}:\s+/, '').replace(/[.!\s]+$/, '').slice(0, 120);
}

const hashOf = (s) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
};

/**
 * Brand promo SMS → { offer, platform, code, validUntil, title, sender } or { ignored: reason }.
 * reasons: 'unknown-sender' (no app in the sender or text), 'not-an-offer', 'expired'.
 */
export function parseOfferSms({ text, sender, receivedAt = Date.now(), timeZone = 'Asia/Kolkata' } = {}) {
  const body = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 1000);
  if (!body) return { ignored: 'not-an-offer' };
  const who = senderInfo(sender);
  const platform = who.platform || platformInText(body) || (who.bank ? 'any' : null);
  if (!platform) return { ignored: 'unknown-sender' };
  const parsed = (() => { try { return parseOfferText(body, { platform }); } catch { return null; } })();
  const code = couponCodeOf(body);
  if (!parsed && !code) return { ignored: 'not-an-offer' };
  const today = localYmd(receivedAt, timeZone);
  const todayIso = `${today.y}-${pad(today.m)}-${pad(today.d)}`;
  const engineDate = parsed && typeof parsed.validUntil === 'string' && /^\d{4}-\d{2}-\d{2}/.test(parsed.validUntil) ? parsed.validUntil.slice(0, 10) : null;
  const validUntil = parseValidity(body, receivedAt, timeZone) || engineDate;
  if (validUntil && validUntil < todayIso) return { ignored: 'expired' };
  const title = offerTitleOf(body) || (parsed && parsed.title) || 'Coupon';
  const id = `sms:${platform}:${code || hashOf(title.toLowerCase())}`;
  let card = parsed && parsed.card ? { ...parsed.card } : null;
  if (who.bank) card = { bank: who.bank, network: (card && card.network) || null, type: (card && card.type) || null, cardName: (card && card.cardName) || null };
  const base = {
    ...(parsed || {}),
    id, platform, category: CATEGORY[platform] || null, title, code, card, validUntil: validUntil || null,
    source: 'sms', terms: body.replace(/https?:\/\/\S+/gi, '').slice(0, 600), ...(who.bank ? { kind: 'bank' } : {}),
  };
  let offer = null;
  try { offer = normalizeOffer(base, { platform }); } catch { offer = null; }
  if (offer) {
    offer = { ...offer, id, platform, title, code, card: card || offer.card || null, validUntil: validUntil || null, source: 'sms', sender: who.header || null };
  } else {
    // A code without numbers we can model ("Free dessert with code SWEET"): kept for the coupon list and reminders.
    offer = {
      id, platform, category: CATEGORY[platform] || null, title, code, kind: who.bank ? 'bank' : 'coupon', type: null, value: null, max: null, minOrder: null,
      appliesTo: 'items', card, payment: null, newUsersOnly: !!(parsed && parsed.newUsersOnly), membership: null, stacks: null,
      validUntil: validUntil || null, days: null, source: 'sms', sourceUrl: null, verifiedAt: null, terms: base.terms, storeId: null, sender: who.header || null,
    };
  }
  return { offer, platform, code, validUntil: validUntil || null, title, sender: who.header || null };
}
