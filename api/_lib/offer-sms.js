// Brand/bank promo SMS detection & parsing for /api/ingest (kind: 'offer').
import { parseValidUntil as _parseValidUntil } from '../../public/js/core/deals.js';
import { COUPON_PATTERNS } from '../../public/js/core/deal-catalog.js';

export const parseValidUntil = _parseValidUntil;

export const BRAND_SENDERS = {
  SWIGGY: 'swiggy',
  ZOMATO: 'zomato',
  BLINKT: 'blinkit',
  ZEPTO: 'zepto',
  BIGBKT: 'bigbasket',
  AMAZON: 'amazon',
  FLPKRT: 'flipkart',
  MYNTRA: 'myntra',
  AJIO: 'ajio',
  BMSHOW: 'bookmyshow',
  DSTRCT: 'district',
  UBER: 'uber',
  OLACAB: 'ola',
  RAPIDO: 'rapido',
  HDFCBK: 'hdfc',
  ICICIB: 'icici',
  AXISBK: 'axis',
  SBIINB: 'sbi',
};

const EXCLUDE_RE = /\b(?:otp|one\s*time\s*password|pin\b|debited|credited|a\/c|acct|upi\s*ref|order\s*(?:delivered|confirmed|placed)|invoice|receipt)\b/i;
const OFFER_EVIDENCE_RE = /\b(?:use\s+code|promo\s*code|coupon|%\s*off|flat\s*(?:₹|rs\.?)|cashback|discount|voucher)\b/i;

function normalizeSender(sender = '') {
  const s = String(sender).toUpperCase().replace(/^[A-Z]{2}-/, '').replace(/[^A-Z0-9]/g, '');
  for (const key of Object.keys(BRAND_SENDERS)) {
    if (s.includes(key)) return key;
  }
  return null;
}

export function isOfferSms(text = '', sender = '') {
  if (!text || typeof text !== 'string') return false;
  if (EXCLUDE_RE.test(text)) return false;
  if (!OFFER_EVIDENCE_RE.test(text)) return false;
  if (sender && !normalizeSender(sender)) return false;
  return true;
}

export function parseOfferSms(text = '', sender = '', now = new Date()) {
  if (!isOfferSms(text, sender)) return null;
  const senderKey = normalizeSender(sender);
  const app = senderKey ? BRAND_SENDERS[senderKey] : null;
  const codeM = COUPON_PATTERNS.code.exec(text) || /\b([A-Z0-9]{5,14})\b/.exec(text);
  const flatM = COUPON_PATTERNS.flat.exec(text);
  const pctM = COUPON_PATTERNS.percent.exec(text);
  const minM = COUPON_PATTERNS.minSpend.exec(text);

  const type = pctM ? 'percent' : 'flat';
  const value = pctM ? Number(pctM[1]) : flatM ? Number(flatM[1].replace(/,/g, '')) : 0;
  const max = pctM && pctM[2] ? Number(pctM[2]) : null;
  const minSpend = minM ? Number(minM[1] || minM[2]) : 0;
  const validUntil = parseValidUntil(text, now);

  return {
    app: app || 'other',
    code: codeM ? codeM[1].toUpperCase() : null,
    type,
    value,
    max,
    minSpend,
    validUntil,
    raw: text.slice(0, 500),
  };
}
