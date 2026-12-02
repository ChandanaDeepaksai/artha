// Artha — SMS parser for Indian bank / card / UPI / wallet transaction alerts.
// Pure ES2020 module: zero dependencies and no DOM access, so it runs both in
// the browser and in Node 18+ (Vercel serverless functions).

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const MON = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';

// Issuer detection on lower-cased text (VPAs/URLs removed); earliest mention wins.
const BANKS = [
  [/\bhdfc\b/, 'HDFC Bank'],
  [/\bicici\b/, 'ICICI Bank'],
  [/\bsbi\b|state bank of india/, 'SBI'],
  [/\baxis\b/, 'Axis Bank'],
  [/\bkotak\b/, 'Kotak Mahindra Bank'],
  [/\bidfc\b/, 'IDFC FIRST Bank'],
  [/\byes ?bank\b/, 'Yes Bank'],
  [/\bindusind\b/, 'IndusInd Bank'],
  [/\bau (?:small finance )?bank\b|\bau sfb\b/, 'AU Small Finance Bank'],
  [/\bfi money\b|\bfi\.money\b/, 'Fi'],
  [/\bfederal bank\b/, 'Federal Bank'],
  [/\bpnb\b|punjab national/, 'Punjab National Bank'],
  [/bank of baroda|\bbobcard\b|\bbob financial\b/, 'Bank of Baroda'],
  [/\bcanara\b/, 'Canara Bank'],
  [/\bunion bank\b/, 'Union Bank of India'],
  [/\bidbi\b/, 'IDBI Bank'],
  [/indian overseas bank|\biob\b/, 'Indian Overseas Bank'],
  [/central bank of india/, 'Central Bank of India'],
  [/\bbank of india\b/, 'Bank of India'],
  [/south indian bank/, 'South Indian Bank'],
  [/\bindian bank\b/, 'Indian Bank'],
  [/\brbl\b/, 'RBL Bank'],
  [/standard chartered|stanchart/, 'Standard Chartered'],
  [/\bhsbc\b/, 'HSBC'],
  [/\bciti(?:bank)?\b/, 'Citi'],
  [/american express|\bamex\b/, 'American Express'],
  [/\bone ?card\b/, 'OneCard'],
  [/\bslice\b/, 'Slice'],
  [/paytm payments bank|paytm bank|\bppbl\b|paytm wallet/, 'Paytm Payments Bank'],
  [/airtel payments bank|airtel bank/, 'Airtel Payments Bank'],
  [/\bjupiter\b/, 'Jupiter'],
  [/\bdbs bank\b|\bdigibank\b/, 'DBS Bank'],
  [/\bbandhan bank\b/, 'Bandhan Bank'],
  [/\bequitas\b/, 'Equitas Small Finance Bank'],
  [/karnataka bank/, 'Karnataka Bank'],
  [/karur vysya|\bkvb\b/, 'Karur Vysya Bank'],
];

// DLT sender cores, e.g. 'HDFCBK' from 'VM-HDFCBK-S'.
const SENDER_BANKS = [
  [/HDFC/, 'HDFC Bank'], [/ICICI/, 'ICICI Bank'], [/IDFC/, 'IDFC FIRST Bank'], [/IDBI/, 'IDBI Bank'],
  [/AXIS|UTIB/, 'Axis Bank'], [/KOTAK|KMBL/, 'Kotak Mahindra Bank'], [/YESB/, 'Yes Bank'], [/INDUS/, 'IndusInd Bank'],
  [/AUBANK|AUSFB/, 'AU Small Finance Bank'], [/FIMONY|FIBANK/, 'Fi'], [/FEDBK|FEDBNK|FEDFIB/, 'Federal Bank'],
  [/PNB/, 'Punjab National Bank'], [/BOBTXN|BOBSMS|BOBCRD|BOBCARD|BARODA/, 'Bank of Baroda'],
  [/CANBNK|CANARA/, 'Canara Bank'], [/UNIONB|UBOI|UBINB/, 'Union Bank of India'],
  [/BOIIND|BOISMS|BOIBNK/, 'Bank of India'], [/INDBNK|INDIANB/, 'Indian Bank'], [/IOBCHN|IOBBNK|IOBSMS/, 'Indian Overseas Bank'],
  [/RBL/, 'RBL Bank'], [/SCBANK|STANCB|SCBL/, 'Standard Chartered'], [/HSBC/, 'HSBC'], [/CITI/, 'Citi'],
  [/AMEX/, 'American Express'], [/ONECRD|ONECARD/, 'OneCard'], [/SLICE|SLCEIT/, 'Slice'],
  [/PAYTM|PYTMBK/, 'Paytm Payments Bank'], [/AIRBNK|AIRPBL|AIRTLB/, 'Airtel Payments Bank'],
  [/JUPITR|JUPTER|JUPITER/, 'Jupiter'], [/SBI/, 'SBI'],
];
const FIN_SENDER_RE = /BNK|BANK|BK$|CARD|CRD|UPI|TXN|ATM|PHONPE|PHONEPE|GPAY|CRED|MOBIKW|FCHRGE|AMZPAY|LAZYPY|SIMPL|NAVI|CAMS|KFIN|NSDL|CDSL|ZERODH|GROWW|UPSTOX/;

const CARD_ONLY_ISSUERS = new Set(['OneCard', 'American Express', 'Slice']);

// Canonical merchant brands incl. legal-entity names. Order matters (specific first).
const BRANDS = [
  [/instamart/, 'Swiggy Instamart'], [/swiggy|bundl tech/, 'Swiggy'], [/zomato/, 'Zomato'],
  [/blinkit|grofers|blink commerce/, 'Blinkit'], [/zepto|kiranakart/, 'Zepto'],
  [/big ?basket|innovative retail|supermarket grocery/, 'BigBasket'],
  [/bookmyshow|book my show|^bms$|bigtree/, 'BookMyShow'], [/amazon ?fresh/, 'Amazon Fresh'],
  [/amazon web services|^aws$/, 'AWS'], [/prime ?video|amazon ?prime/, 'Amazon Prime'], [/amazon|\bamzn/, 'Amazon'],
  [/flipkart/, 'Flipkart'], [/myntra/, 'Myntra'], [/\buber\b/, 'Uber'], [/ola electric/, 'Ola Electric'],
  [/^ola\b|\bola ?cabs\b|ani technologies|\bola money\b/, 'Ola'], [/rapido|roppen/, 'Rapido'],
  [/\bcred\b|dreamplug/, 'CRED'], [/phonepe/, 'PhonePe'], [/paytm|one97/, 'Paytm'],
  [/nykaa|fsn e-?commerce/, 'Nykaa'], [/meesho|fashnear/, 'Meesho'], [/urban ?company|urbanclap/, 'Urban Company'],
  [/netflix/, 'Netflix'], [/spotify/, 'Spotify'], [/hotstar|novi digital/, 'JioHotstar'],
  [/licious|delightful gourmet/, 'Licious'], [/irctc/, 'IRCTC'], [/makemytrip|make my trip/, 'MakeMyTrip'],
  [/goibibo/, 'Goibibo'], [/cleartrip/, 'Cleartrip'], [/\bredbus/, 'redBus'], [/zerodha/, 'Zerodha'],
  [/groww|nextbillion/, 'Groww'], [/upstox|rksv/, 'Upstox'], [/airtel/, 'Airtel'], [/jiomart/, 'JioMart'],
  [/reliance jio|\bjio\b/, 'Jio'], [/\bd ?mart\b|avenue supermarts/, 'DMart'], [/domino|jubilant food/, "Domino's"],
  [/starbucks/, 'Starbucks'], [/mcdonald|hardcastle|westlife/, "McDonald's"], [/\bkfc\b/, 'KFC'],
  [/burger king/, 'Burger King'], [/pizza hut/, 'Pizza Hut'], [/\bpvr\b|\binox\b/, 'PVR INOX'],
  [/apollo pharm/, 'Apollo Pharmacy'], [/pharmeasy/, 'PharmEasy'], [/\b1 ?mg\b/, 'Tata 1mg'],
  [/cult\.? ?fit|curefit/, 'Cult.fit'], [/\bajio\b/, 'AJIO'], [/tata ?cliq/, 'Tata CLiQ'], [/croma/, 'Croma'],
  [/decathlon/, 'Decathlon'], [/\bikea\b/, 'IKEA'], [/lenskart/, 'Lenskart'], [/youtube/, 'YouTube'],
  [/google ?play/, 'Google Play'], [/apple\.com|itunes|apple services/, 'Apple'], [/indigo|interglobe/, 'IndiGo'],
  [/air india/, 'Air India'], [/\boyo\b/, 'OYO'], [/dunzo/, 'Dunzo'], [/\blic\b|life insurance corp/, 'LIC'],
  [/indian oil|\biocl\b/, 'Indian Oil'], [/bharat petroleum|\bbpcl\b/, 'Bharat Petroleum'],
  [/hindustan petroleum|\bhpcl\b/, 'HPCL'],
];

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const pad = (n) => String(n).padStart(2, '0');

function canonicalBrand(s) {
  const l = String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (!l) return null;
  for (const [re, name] of BRANDS) if (re.test(l)) return name;
  return null;
}

/** '1,23,456.78' | 'Rs.500' | 'INR 1,299.00' | '₹ 250' | 'Rs 1.5' -> number|null */
export function parseAmount(str) {
  if (str == null) return null;
  if (typeof str === 'number') return Number.isFinite(str) ? round2(str) : null;
  const m = String(str).match(/\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? round2(n) : null;
}

const HONORIFIC = /^(?:mr|mrs|ms|dr|smt|shri|sri)$/i;
function titleCase(s) {
  const words = String(s).trim().split(/\s+/);
  return words.map((w) => {
    const letters = w.replace(/[^a-z]/gi, '');
    if (!letters) return w;
    const upper = w === w.toUpperCase();
    const lower = w === w.toLowerCase();
    if (!upper && !lower) return w; // already mixed case (e.g. 'iPhone')
    const noVowel = !/[aeiouy]/i.test(letters);
    if (upper && letters.length >= 2 && !HONORIFIC.test(letters) &&
        ((letters.length <= 3 && (words.length === 1 || noVowel)) || (letters.length <= 5 && noVowel))) return w; // KFC, PVR, BMS, IBM
    return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  }).join(' ');
}

const GATEWAY_STAR_RE = /^(?:razorpay|raz|pyu|payu|ccavenue|cca|bd|billdesk|paytm|sq|pp|gpay|cf|cashfree|ezetap|pinelabs|ppsl|easebuzz)\s*\*+\s*/i;
const GATEWAY_WORD_RE = /^(?:razorpay|payu|billdesk|ccavenue|cashfree|upi|vpa|pos|ecom|m\/s\.?|ms\.)[\s_\-:\/]+/i;
const NOISE_TAIL_RE = /[\s,.\-_]+(?:pvt|private|ltd|limited|llp|inc|opc|india|in|ind)\.?$/i;
const TRIM_RE = /^[\s"'`.,:;*#\-_\/|]+|[\s"'`.,:;*#\-_\/|]+$/g;

/** Raw merchant text (or a VPA) -> clean canonical display name, or null. */
export function cleanMerchantName(raw) {
  if (raw == null) return null;
  let s = String(raw).replace(/[()[\]{}]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (/^[a-z0-9][\w.\-]*@[a-z][a-z0-9]*$/i.test(s)) return merchantFromVpa(s);
  for (let i = 0; i < 3; i++) s = s.replace(TRIM_RE, '').replace(GATEWAY_STAR_RE, '').replace(GATEWAY_WORD_RE, '');
  s = s.replace(/^www\./i, '').replace(/\.(?:com|co\.in|in|net|org|io)\b/gi, ' ').replace(/\s+/g, ' ').replace(TRIM_RE, '');
  let brand = canonicalBrand(s);
  if (brand) return brand;
  let prev;
  do {
    prev = s;
    s = s.replace(/[\s\-_#*\/]+\d[\d\-\/]*$/, '').replace(NOISE_TAIL_RE, '').replace(TRIM_RE, '');
  } while (s && s !== prev);
  if (!s || !/[a-z]/i.test(s)) return null;
  brand = canonicalBrand(s);
  return brand || titleCase(s);
}

const QR_VPA_RE = /^(?:paytmqr|paytm-?\d|bharatpe|bpe|mab\.?\d|mab\.|q\d{4,}|pay(?:tm)?(?:qr|\d|\.)|stq|ezetap|pinelabs|mswipe|gpay-\d|upiqr|yespay\.|hdfcmerchant|vyapar\.)/;
function merchantFromVpa(vpa) {
  const v = String(vpa || '').toLowerCase().trim();
  const local = v.split('@')[0] || '';
  if (!local) return null;
  if (/^(?:\+?91)?\d{10}$/.test(local.replace(/[.\-]/g, ''))) return v; // phone-number VPA
  if (QR_VPA_RE.test(local)) return 'UPI Merchant';
  const brand = canonicalBrand(local.replace(/[._\-]+/g, ' '));
  if (brand) return brand;
  if (/\d{5,}/.test(local)) return 'UPI Merchant';
  const words = local.replace(/\d+/g, ' ').split(/[._\-\s]+/).filter((w) => w.length > 1);
  return words.length ? titleCase(words.join(' ')) : v;
}

function senderCore(sender) {
  return String(sender || '').toUpperCase().trim().replace(/^[A-Z]{2}-/, '').replace(/-[A-Z]$/, '');
}

/** DLT headers like 'VM-HDFCBK', 'AD-ICICIT', 'JD-SBIUPI', 'BZ-AXISBK-S' -> true. */
export function isLikelyFinancialSender(sender) {
  if (!sender) return false;
  const s = String(sender).toUpperCase().trim();
  if (/^\+?\d[\d\s-]{5,}$/.test(s)) return false; // phone numbers
  const core = senderCore(s);
  if (!/^[A-Z0-9]{3,9}$/.test(core)) return false;
  return SENDER_BANKS.some(([re]) => re.test(core)) || FIN_SENDER_RE.test(core);
}

// ---------------------------------------------------------------- time ----
function toMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) { const t = v.getTime(); return Number.isNaN(t) ? null : t; }
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const s = String(v).trim();
  if (/^\d{10}$/.test(s)) return Number(s) * 1000;
  if (/^\d{11,14}$/.test(s)) return Number(s);
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

function tzParts(ms, timeZone) {
  const o = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };
  let fmt;
  try { fmt = new Intl.DateTimeFormat('en-US', timeZone ? { ...o, timeZone } : o); } catch (e) { fmt = new Intl.DateTimeFormat('en-US', o); }
  const p = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  return { y: +p.year, m: +p.month, d: +p.day, time: `${pad(+p.hour % 24)}:${pad(+p.minute)}` };
}

const dayNum = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 864e5);
function validYmd(y, m, d) {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31)) return false;
  return new Date(Date.UTC(y, m - 1, d)).getUTCDate() === d;
}

const NUMERIC_DATE_RE = /(?<![\d.,:])(\d{1,2})([-\/.])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/;
const DATE_PATTERNS = [
  // yyyy-mm-dd, HDFC '2025-11-12:14:22:10', BoB '2025:11:12 14:22:10'
  [/(?<!\d)(20\d\d)[-\/.:](\d{1,2})[-\/.:](\d{1,2})(?:[:T ] ?(\d{1,2}):(\d{2}))?(?!\d)/,
    (m) => ({ y: +m[1], m: +m[2], d: +m[3], hh: m[4], mi: m[5] })],
  // 12-Nov-25, 12Nov25, 12 Nov 2025, 12 November 2025
  [new RegExp(String.raw`(?<!\d)(\d{1,2})(?:st|nd|rd|th)?[-\/. ]?(${MON})[a-z]*\.?[-\/., ']*(\d{4}|\d{2})?(?!\d)`, 'i'),
    (m) => ({ y: m[3] ? +m[3] : null, m: MONTHS[m[2].toLowerCase()], d: +m[1] })],
  // Nov 12, 2025
  [new RegExp(String.raw`\b(${MON})[a-z]*\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})\b`, 'i'),
    (m) => ({ y: +m[3], m: MONTHS[m[1].toLowerCase()], d: +m[2] })],
  // 12/11/25, 12-11-2025, 12.11.25 (India: day first)
  [NUMERIC_DATE_RE, (m) => ({ y: +m[4], m: +m[3], d: +m[1] })],
  // 'On 13-11' (no year)
  [/\bon\s+(\d{1,2})[-\/](\d{1,2})(?![-\/.]?\d)/i, (m) => ({ y: null, m: +m[2], d: +m[1] })],
];

function findSmsDate(text, refYear) {
  let best = null;
  for (const [re, fn] of DATE_PATTERNS) {
    const m = re.exec(text);
    if (!m || (best && m.index >= best.index)) continue;
    let r = fn(m);
    if (r.y != null && r.y < 100) r.y += 2000;
    if (re === NUMERIC_DATE_RE && r.m > 12 && r.d <= 12) r = { ...r, m: r.d, d: r.m };
    const y = r.y != null ? r.y : refYear;
    if (!validYmd(y, r.m, r.d)) continue;
    const time = r.hh != null && +r.hh < 24 ? `${pad(+r.hh)}:${r.mi}` : null;
    best = { index: m.index, y, m: r.m, d: r.d, noYear: r.y == null, time };
  }
  return best;
}

const TIME_RE = /(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])(?:\s*([ap])\.?m\b\.?)?/i;
function findSmsTime(text) {
  const m = TIME_RE.exec(text);
  if (!m) return null;
  let h = +m[1];
  const ap = (m[3] || '').toLowerCase();
  if (ap === 'p' && h < 12) h += 12;
  if (ap === 'a' && h === 12) h = 0;
  return `${pad(h)}:${m[2]}`;
}

function resolveDate(flat, opts) {
  const recvMs = toMs(opts.receivedAt);
  const refMs = recvMs != null ? recvMs : (toMs(opts.now) != null ? toMs(opts.now) : Date.now());
  const ref = tzParts(refMs, opts.timeZone);
  let date = `${ref.y}-${pad(ref.m)}-${pad(ref.d)}`;
  let fromSms = false;
  const f = findSmsDate(flat, ref.y);
  if (f) {
    let diff = dayNum(f.y, f.m, f.d) - dayNum(ref.y, ref.m, ref.d);
    if (f.noYear && diff > 1 && validYmd(f.y - 1, f.m, f.d)) { f.y -= 1; diff = dayNum(f.y, f.m, f.d) - dayNum(ref.y, ref.m, ref.d); }
    if (diff <= 1 && diff >= -60) { date = `${f.y}-${pad(f.m)}-${pad(f.d)}`; fromSms = true; }
  }
  const time = (f && f.time) || findSmsTime(flat) || (recvMs != null ? ref.time : null);
  return { date, time, fromSms };
}

// -------------------------------------------------------------- amounts ----
const CURRENCY = {
  rs: 'INR', inr: 'INR', '₹': 'INR', usd: 'USD', 'us$': 'USD', $: 'USD', eur: 'EUR', '€': 'EUR', gbp: 'GBP', '£': 'GBP',
  aed: 'AED', sgd: 'SGD', aud: 'AUD', cad: 'CAD', jpy: 'JPY', chf: 'CHF', thb: 'THB', myr: 'MYR', hkd: 'HKD',
  sar: 'SAR', qar: 'QAR', lkr: 'LKR', npr: 'NPR',
};
const AMT_RE = /(?<![a-z])(rs\.?|inr|₹|usd|us\$|\$|eur|€|gbp|£|aed|sgd|aud|cad|jpy|chf|thb|myr|hkd|sar|qar|lkr|npr)\s*[:.]?\s*(\d[\d,]*(?:\.\d+)?)/gi;
const AMT_AFTER_RE = /(?<![\d.,x*])(\d[\d,]*(?:\.\d{1,2})?)\s*(?:\/-|(?:rs|inr)\b(?!\.?\s*\d))/gi;
const AMT_BARE_RE = /\b(?:debited|credited|withdrawn|spent|paid|sent|received|deposited|transferred|refunded|deducted)\s+(?:by|for|with|of)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?![\d,]|\s*(?:reward|points?|pts|coins|miles|%))/gi;

function amountKind(lower, idx) {
  const w = lower.slice(Math.max(0, idx - 30), idx).replace(/^[\s\S]*(?:\d|[;!?]|\.\s)/, '');
  if (/limit|\blmt/.test(w)) return 'limit';
  if (/o\/s|outstanding|\bdue\b/.test(w)) return 'outstanding';
  if (/\bbal|balance|avl|avbl|available|avail/.test(w)) return 'balance';
  return 'txn';
}

function findTxnAmount(flat, lower) {
  const list = [];
  const spans = [];
  for (const m of flat.matchAll(AMT_RE)) {
    const v = parseAmount(m[2]);
    spans.push([m.index, m.index + m[0].length]);
    if (v == null) continue;
    const cur = CURRENCY[m[1].toLowerCase().replace(/\.$/, '')] || 'INR';
    list.push({ value: v, currency: cur, index: m.index, kind: amountKind(lower, m.index) });
  }
  for (const m of flat.matchAll(AMT_AFTER_RE)) {
    if (spans.some(([a, b]) => m.index < b && m.index + m[0].length > a)) continue;
    const v = parseAmount(m[1]);
    if (v != null) list.push({ value: v, currency: 'INR', index: m.index, kind: amountKind(lower, m.index) });
  }
  list.sort((a, b) => a.index - b.index);
  const txn = list.find((a) => a.kind === 'txn');
  if (txn) return txn;
  for (const m of flat.matchAll(AMT_BARE_RE)) {
    const v = parseAmount(m[1]);
    if (v != null) return { value: v, currency: 'INR', index: m.index, kind: 'txn', bare: true };
  }
  return null;
}

const NUM = String.raw`(?:(?:rs\.?|inr|₹)\s*:?)?\s*(\d[\d,]*(?:\.\d+)?)`;
const BAL_RE = new RegExp(String.raw`\b(?:avl|avbl|available|avail|a\/c|updated|new|clear|closing)?\.?\s*bal(?:ance)?\b\.?\s*(?:is|of)?\s*[:\-]?\s*` + NUM, 'i');
const LIMIT_RE = new RegExp(String.raw`\b(?:avl|avbl|available|avail)?\.?\s*(?:credit\s+|cr\.?\s+)?(?:limit|lmt)\b\.?\s*(?:is|of)?\s*[:\-]?\s*` + NUM, 'i');
const OS_RE = new RegExp(String.raw`(?:\bo\/s|\boutstanding)\b\.?\s*(?:amt|amount|is|of|bal(?:ance)?)?\s*[:\-]?\s*` + NUM, 'i');
function keywordAmount(re, flat) { const m = re.exec(flat); return m ? parseAmount(m[1]) : null; }

// ------------------------------------------------------------ negatives ----
const TXN_PAST_RE = /\b(?:debited|credited|spent|sent|paid|withdrawn|received|deducted|transferred|deposited|refunded|reversed|purchased|charged|used for|used at)\b/;
const MASK_RE = /[x*•#]{1,12}\s?\d{3,6}\b|ending\s*(?:with|in)?\s*\d{3,6}|\b(?:a\/c|acct|card|ac)\b\.?\s*(?:no\.?)?\s*\d{3,6}\b/i;

function isNegative(l) {
  const t = l.replace(/(?:never|do not|don't|dont|please do not|pls do not)\s+share\s+(?:your\s+|the\s+|this\s+)?(?:card details|otp|pin|cvv|password|upi pin)[\w\s\/,]*/g, ' ');
  if (/\botp\b|one[\s-]?time[\s-]?pass(?:word|code)|verification code|\bsecure code\b|\bauth(?:entication)? code\b/.test(t)) return true;
  if (/has requested|requested (?:rs|inr|₹|money|payment|for)|requesting (?:rs|inr|₹|money|payment)|collect request|payment request|money request/.test(l)) return true;
  if (/will be (?:debited|deducted|charged|credited|auto[\s-]?debited|processed|presented)|would be debited|statement (?:is |has been )?generated|\bpre[\s-]?debit\b|\bupcoming\b/.test(l)) return true;
  if (/\b(?:failed|declined|unsuccessful|could not be processed|not processed|rejected|insufficient (?:funds|balance|bal))\b/.test(l) && !/\brefund(?:ed)?\b|\brevers(?:ed|al)\b/.test(l)) return true;
  if (/pre[\s-]?approved|apply now|loan of up to|upgrade your card|cashback (?:of )?up to|click (?:here )?to (?:apply|avail|claim)|limited period|\bavail (?:now|the offer)\b/.test(l)) return true;
  const strong = TXN_PAST_RE.test(l) && (MASK_RE.test(l) || /\bref|\butr\b|\brrn\b|txn id/.test(l));
  if (!strong && /\bis due\b|\bdue (?:on|by|date)\b|\bdue date\b|(?:minimum|min\.?|total) (?:amount|amt)\.? due\b|\bamount due\b|\bscheduled\b|\breminder\b|\boffers?\b|\bexclusive\b|\bvoucher\b/.test(l)) return true;
  if (!TXN_PAST_RE.test(l) && /\b(?:mandate|autopay|auto[\s-]?pay|standing instruction|e-?nach)\b/.test(l)) return true; // setup / notices only
  return false;
}

// ------------------------------------------------ direction / method etc ----
const DEBIT_RE = /\b(?:debited|debit\b(?!\s*card)|spent|sent|paid|withdrawn|withdrawal|purchased?|used\s+(?:for|at)|for\s+using\b|txn\s+(?:of\s+)?(?=rs|inr|₹)|transaction\s+of|dr\b|deducted|transferred|trf\b|charged|payment\s+of\s+.{0,30}?\b(?:made|done|successful))/i;
const CREDIT_RE = /\b(?:credited|credit\b(?!\s*(?:card|limit|lmt|score|line))|received|deposited|refund(?:ed)?|cashback|revers(?:al|ed)|cr\b(?!\.?\s*(?:limit|lmt|card))|added\s+to)/i;
function detectDirection(l) {
  const d = DEBIT_RE.exec(l);
  const c = CREDIT_RE.exec(l);
  if (d && c) return d.index <= c.index ? 'debit' : 'credit';
  if (d || c) return d ? 'debit' : 'credit';
  return /\b(?:has been|was|successfully)\s+processed\b|\b(?:is|was)?\s*successful\b/.test(l) ? 'debit' : null;
}

const VPA_RE = /(?<![a-z0-9.\-_@])([a-z0-9][a-z0-9.\-_]*@[a-z][a-z0-9]+)(?![\w@]|\.[a-z])/i;
// 'UPI-SWIGGY-swiggy@icici' (narration glued to a VPA) -> 'swiggy@icici'
function cleanVpa(raw) {
  const [local, handle] = raw.split('@');
  const segs = local.split('-');
  const mixed = /[a-z]/.test(raw) && /[A-Z]/.test(raw);
  while (segs.length > 1 && (/^(?:upi|neft|imps|rtgs|vpa|p2m|p2a|ref)$/i.test(segs[0]) ||
      (mixed && /^[A-Z0-9]+$/.test(segs[0]) && /[a-z]/.test(segs[segs.length - 1])))) segs.shift();
  return `${segs.join('-')}@${handle}`.toLowerCase();
}
function findVpa(flat) { const m = VPA_RE.exec(flat); return m ? cleanVpa(m[1]) : null; }

function detectMethod(l, isCard) {
  if (/\batm\b|\bwithdrawn\b|\bcash withdrawal\b|\batw\b/.test(l)) return 'atm';
  if (/\bnach\b|\bach\b|\becs\b|mandate|auto-?pay|auto[\s-]?debit|standing instruction|\bumrn\b|\bsip\b/.test(l)) return 'auto_debit';
  if (/\bwallet\b|\bmobikwik\b|\bfreecharge\b|paytm balance|amazon pay balance/.test(l)) return 'wallet';
  if (/\bupi\b|\bvpa\b|\bp2[ma]\b|\bbhim\b/.test(l) || VPA_RE.test(l)) return 'upi';
  if (/\bneft\b|\bimps\b|\brtgs\b|net ?banking|\bnetbank|internet banking|\binb\b|\bmob(?:ile)? ?(?:bk|banking)\b/.test(l)) return 'netbanking';
  return isCard ? 'card' : 'other';
}

function detectBank(flat, sender) {
  const l = flat.toLowerCase().replace(/https?:\/\/\S+|www\.\S+/g, ' ').replace(/[a-z0-9.\-_]+@[a-z0-9.\-]+/g, ' ')
    .replace(/\b[a-z]+\s+(?:prudential|pru|lombard|securities|direct|life|ergo|mutual\s+fund|mf|amc|asset)\b/g, ' '); // AMCs / insurers
  let best = null;
  let bi = Infinity;
  for (const [re, name] of BANKS) { const m = re.exec(l); if (m && m.index < bi) { bi = m.index; best = name; } }
  if (best) return best;
  if (sender) { const core = senderCore(sender); for (const [re, name] of SENDER_BANKS) if (re.test(core)) return name; }
  return null;
}

function findAccount(flat) {
  let m = flat.match(/ending\s*(?:with|in)?\s*[x*]*\s?(\d{3,6})\b/i);
  if (m) return m[1];
  m = flat.match(/(?:^|[^a-z0-9])\d{0,6}(?:[x*•#]{1,12}|\.{2,})\s?(\d{3,6})\b/i);
  if (m) return m[1];
  m = flat.match(/\b(?:card|a\/c|acct|account|ac)\b\.?\s*(?:no\.?|number)?\s*[:\-]?\s*(\d{4,6})\b(?![\d,.]*\s*(?:rs|inr))/i);
  return m ? m[1] : null;
}

const UPI_PATH_REF_RE = /\bupi\/(?:p2[ma]\/|dr\/|cr\/)?(\d{9,})\//i;
const REF_RE = /\b(?:upi\s*ref(?:erence)?|ref(?:erence)?|refno|rrn|utr|txn|transaction|imps\s*ref|upi)(?:\s*(?:no|number|id|#))?\.?\s*(?:is\s*)?[:.\-#]?\s*([a-z]*\d[a-z0-9]{5,})/i;
function findRef(flat, upi) {
  const m = UPI_PATH_REF_RE.exec(flat) || REF_RE.exec(flat);
  if (m) return m[1];
  if (!upi) return null;
  // UPI RRNs are 12 digits; skip phone-like numbers ('SMS BLOCK to 919951860002').
  for (const x of flat.matchAll(/(?<![\d+])(\d{12})(?!\d)/g)) {
    const pre = flat.slice(Math.max(0, x.index - 14), x.index).toLowerCase();
    if (!/(?:to|call|sms|dial|no\.?|number|whatsapp)\s*:?\s*$/.test(pre) && !/^91[6-9]/.test(x[1])) return x[1];
  }
  return null;
}

const APPS = [
  [/phone ?pe/, 'PhonePe'], [/google ?pay|\bg ?pay\b|\btez\b/, 'Google Pay'], [/\bbhim\b/, 'BHIM'],
  [/whatsapp\s*pay|(?:via|using|through|on)\s+whatsapp\b/, 'WhatsApp'], [/mobikwik/, 'MobiKwik'], [/freecharge/, 'Freecharge'], [/paytm wallet/, 'Paytm'],
];
const APP_CTX = { paytm: 'Paytm', 'amazon pay': 'Amazon Pay', amazonpay: 'Amazon Pay', cred: 'CRED', slice: 'Slice', navi: 'Navi', jupiter: 'Jupiter' };
function detectApp(l) {
  for (const [re, name] of APPS) if (re.test(l)) return name;
  const m = l.match(/\b(?:via|using|through|thru|with|from)\s+(?:the\s+)?(paytm|amazon ?pay|cred|slice|navi|jupiter)\b(?!\s*(?:in\b|seller|club|bank|payments))/);
  return m ? APP_CTX[m[1]] || null : null;
}

// ------------------------------------------------------------- merchant ----
const stop = (words, dash) => String.raw`(?=\s+(?:${words})\b|\s*\(|\s*[.;,]\s|\s*[.;,]?\s*$${dash ? String.raw`|\s+-\s` : ''})`;
const STOP = stop('on|at|ref|refno|rrn|upi|via|using|from|to|for|avl|avbl|bal|not|if|info|txn|is|has|was|with|by|dated|date|thru|through|vpa|imps|neft|rtgs|and|in your|in ur|value|towards', true);
const STOP_T = stop('on|ref|refno|upi|via|using|avl|avbl|bal|not|if|info|is|has|was|with|by|dated|date|umrn|vpa', false);
const MERCHANT_PATTERNS = {
  upiPath: [/\bupi\/(?:p2[ma]\/|dr\/|cr\/)?(\d{6,})\/([^\/]{2,60}?)(?=\/|[.;,]\s|\s+(?:not|avl|avbl|bal|ref|on|if|info|call|sms)\b|\s*$)/gi, 2],
  icici: [/;\s*([^;.]{2,60}?)\s+credited\b/gi, 1],
  at: [new RegExp(String.raw`\bat\s+(?!\d)(.{2,60}?)` + STOP, 'gi'), 1],
  to: [new RegExp(String.raw`\bto\s+(?:vpa\s+|a\/c\s+of\s+|beneficiary\s+)?(.{2,60}?)` + STOP, 'gi'), 1],
  timeName: [/\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:ist|hrs|am|pm))?\s+(?!(?:not|if|on|at|by|via|from|to|for|ref|txn|upi|avl|avbl|bal|info)\b)([a-z][^:]{1,60}?)\s+(?:avl|avbl|available|bal\b|limit|not you|if not)/gi, 1],
  onAvl: [/\bon\s+(?!\d)([a-z][a-z0-9&'*.\- ]{1,50}?)\.?\s+(?:avl|avbl|available)\b/gi, 1],
  towards: [new RegExp(String.raw`\btowards\s+(.{2,60}?)` + STOP_T, 'gi'), 1],
  info: [/\binfo\s*[:.\-]?\s*(.{2,80}?)(?=\.\s|\s+(?:avl|avbl|available|bal)\b|\s*$)/gi, 1],
  for: [new RegExp(String.raw`\bfor\s+(?!(?:rs|inr|upi|a|an|the|txn|transaction|dispute|more|any|ach|nach)\b|₹|\d)(.{2,60}?)` + STOP, 'gi'), 1],
  from: [new RegExp(String.raw`\bfrom\s+(?:vpa\s+)?(.{2,60}?)` + STOP, 'gi'), 1],
  by: [new RegExp(String.raw`\bby\s+(?!rs\b|inr\b|₹|\d|\()(.{2,60}?)` + STOP, 'gi'), 1],
};
const DEBIT_ORDER = ['upiPath', 'icici', 'at', 'to', 'timeName', 'onAvl', 'towards', 'info', 'for'];
const CREDIT_ORDER = ['upiPath', 'from', 'info', 'by'];
const BAD_NAME_START = /^(?:your|ur|you|yours|the|a\/c|ac|acct|account|self|block|bank|card|credit card|debit card|mobile|number|no|rs|inr|neft|imps|rtgs|upi|cash|cheque|clg|clearing|transfer|beneficiary|it|this|us|call|visit|click|sms|dial|customer|cust|merchant|amount|txn|transaction|wallet|mob|net ?banking|internet|dispute|more|help|details|order|purchase|payment|date|ref)\b/i;

function validName(c, narr) {
  const s = String(c || '').trim();
  if (s.length < 2 || !/[a-z]{2}/i.test(s)) return false;
  if (narr) return true;
  if (BAD_NAME_START.test(s) || /^(?:rs\.?|inr|₹)\s*\d/i.test(s)) return false;
  return !(/[x*]{2,}\d{3,}/i.test(s) || /\b(?:ref|refno|rrn|txn|a\/c|avl|bal)\b/i.test(s));
}

function extractMerchant(flat, direction) {
  let vpaCand = null;
  for (const key of direction === 'debit' ? DEBIT_ORDER : CREDIT_ORDER) {
    const [re, g] = MERCHANT_PATTERNS[key];
    for (const m of flat.matchAll(re)) {
      const c = (m[g] || '').trim();
      if (c.includes('@')) {
        const v = VPA_RE.exec(c);
        if (!v) continue;
        const raw = cleanVpa(v[1]);
        const name = merchantFromVpa(raw);
        if (name !== 'UPI Merchant' && !name.includes('@')) return { raw, name }; // brand or person
        if (!vpaCand) vpaCand = { raw, name };
        continue;
      }
      const narr = key === 'info' || (/[\/*]/.test(c) && /\b(?:upi|neft|imps|rtgs|ach|nach|ecs|pos)\b/i.test(c));
      if (!validName(c, narr)) continue;
      const name = narr ? merchantFromNarration(c).merchant : cleanMerchantName(c);
      if (name) return { raw: c, name };
    }
  }
  if (vpaCand) return vpaCand;
  const v = findVpa(flat);
  return v ? { raw: v, name: merchantFromVpa(v) } : null;
}

// ------------------------------------------------------------- parseSms ----
const CC_TEXT_RE = /credit\s*card|\bcc\b|\b(?:avl|avbl|available|avail)\.?\s*(?:cr\.?\s*|credit\s*)?(?:limit|lmt)\b|\bcredit\s*limit\b|\bo\/s\b|outstanding/;
const CARD_SIDE_BILL_RE = /\b(?:payment|pymt|amount|amt)\b.{0,40}?\b(?:received|credited|realised|realized|posted)\b|\breceived\b.{0,25}\bpayment\b|thank(?:s| you) for (?:your |the )?payment/;
const BANK_SIDE_BILL_RE = /\bcred\b|credit\s*card\s*(?:bill|payment|dues?)|\bcc\s*(?:bill|payment|pymt)|\bcard bill\b|bill\s?desk.{0,20}\bcc\b|\bcc\b.{0,20}bill\s?desk|towards\s+(?:your\s+|ur\s+)?(?:[a-z]+\s+){0,2}credit\s*card/;
// Money left a bank account ("debited from A/c XX1234", "Sent Rs.X From HDFC Bank A/C *1234") — not a card.
const FROM_BANK_ACCOUNT_RE = /\b(?:debited|deducted|withdrawn|sent|paid|transferred)\b.{0,40}?\bfrom\s+(?:your\s+|ur\s+)?(?:(?!card\b|credit\b)[a-z]+\s+){0,3}(?:a\/c|acct|account|savings|sb\b)|\b(?:a\/c|acct|account)\b\.?\s*(?:no\.?\s*)?[x*•#]*\s?\d{3,6}\s+(?:is\s+|has\s+been\s+|was\s+)?(?:debited|deducted)/;

/**
 * Parse one bank/card/UPI/wallet SMS. Returns null unless it is a completed money movement.
 * opts: { receivedAt?: Date|number|string, timeZone?: string, now?: Date, sender?: string }
 */
export function parseSms(text, opts = {}) {
  if (typeof text !== 'string' || !text.trim()) return null;
  const o = opts || {};
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((s) => s.replace(/[ \t\u00a0]+/g, ' ').trim()).filter(Boolean);
  const flat = lines.join(' ').replace(/\b(a\/c|acct|ac)(?=[x*]+\d)/gi, '$1 ');
  const l = flat.toLowerCase();
  if (isNegative(l)) return null;
  const amt = findTxnAmount(flat, l);
  if (!amt || !(amt.value > 0)) return null;

  const ccText = CC_TEXT_RE.test(l);
  const cardSideBill = ccText && !/refund|revers|cashback/.test(l) && CARD_SIDE_BILL_RE.test(l);
  const direction = cardSideBill ? 'credit' : detectDirection(l);
  if (!direction) return null;

  const bank = detectBank(flat, o.sender);
  // A bank-account debit that names a credit card is paying that card ("towards AMAZON PAY - ICICI
  // CREDIT CARD", "for HDFC credit card via BillDesk"), however many app names sit in between.
  const bankSideBill = !cardSideBill && direction === 'debit'
    && (BANK_SIDE_BILL_RE.test(l) || (/credit\s*card/.test(l) && FROM_BANK_ACCOUNT_RE.test(l) && !/\b(?:spent|used|charged|purchase)\b/.test(l)));
  let isCreditCard = ccText || CARD_ONLY_ISSUERS.has(bank);
  let isCard = isCreditCard || /\bcard\b|\bcc\b|\bpos\b/.test(l);
  if (bankSideBill) { isCard = false; isCreditCard = false; } // paid from a bank account
  const method = detectMethod(l, isCard);
  const isAtmWithdrawal = method === 'atm' && direction === 'debit';

  let merchant = null;
  let merchantRaw = null;
  if (isAtmWithdrawal) merchant = 'ATM Withdrawal';
  else if (cardSideBill) merchant = 'Credit Card Payment';
  else {
    const mc = extractMerchant(flat, direction);
    if (mc) { merchant = mc.name; merchantRaw = mc.raw; }
  }

  let balance = keywordAmount(BAL_RE, flat);
  let availableLimit = keywordAmount(LIMIT_RE, flat);
  const outstanding = keywordAmount(OS_RE, flat);
  if (isCreditCard) { if (availableLimit == null) availableLimit = balance; balance = null; }

  const { date, time, fromSms } = resolveDate(flat, o);
  const accountLast4 = findAccount(flat);
  const ref = findRef(flat, method === 'upi');

  let c = 0.45;
  if (bank) c += 0.15;
  if (accountLast4) c += 0.1;
  if (ref) c += 0.1;
  if (merchant) c += 0.1;
  if (fromSms) c += 0.05;
  if (balance != null || availableLimit != null) c += 0.05;
  if (amt.bare) c -= 0.15;

  return {
    amount: amt.value,
    currency: amt.currency || 'INR',
    direction,
    method,
    isCard,
    isCreditCard,
    isCardBillPayment: cardSideBill || bankSideBill,
    isAtmWithdrawal,
    merchant,
    merchantRaw,
    vpa: findVpa(flat),
    accountLast4,
    bank,
    date,
    time,
    ref,
    balance,
    availableLimit,
    outstanding,
    app: detectApp(l),
    confidence: Math.max(0.05, Math.min(0.99, round2(c))),
  };
}

// ------------------------------------------------ statement narrations ----
const NARR_VPA_RE = /(?:^|[\/\s|:\-])([a-z0-9][a-z0-9._]*@[a-z][a-z0-9]+)(?=$|[\/\s|:\-])/i;
const NARR_SKIP_RE = /^(?:upi|p2m|p2a|dr|cr|neft|imps|rtgs|ach|nach|ecs|pos|ecom|pay|payment|payment from phone|paid via|netbank|netbanking|mb|ib|inb|tpt|trf|transfer|upi payment|sent using paytm upi|na|null|none|remarks?|no remarks|collect|mandate|autopay|sip|ft|mmt|bil|onl|vin|vps|pcd|ref|x+)$/i;
const IFSC_RE = /^[a-z]{4}0[a-z0-9]{6}$/i;
const BANK_CODE_RE = /^(?:hdfc|icic|sbin|utib|kkbk|yesb|idib|idfb|indb|punb|barb|cnrb|ubin|ioba|bkid|ratn|scbl|hsbc|citi|fdrl|aubl|pytm|airp|ybl|axl|ibl|apl|sbi|icici|axis|kotak)$/i;
const LEAD_KW_RE = /^(?:(?:tp|ach|nach|ecs|upi|neft|imps|rtgs|pos|ecom|to|by|transfer|trf|inb|mb|ib)\b[\s.]*)+(?:(?:d|c|dr|cr)\b[\s.]*)?/i;

/** Bank statement (CSV) narration -> { merchant, vpa, ref, method }. */
export function merchantFromNarration(narration) {
  const out = { merchant: null, vpa: null, ref: null, method: 'other' };
  if (narration == null) return out;
  let s = String(narration).replace(/\s+/g, ' ').trim();
  if (!s) return out;
  const u = s.toUpperCase();
  if (/^(?:ATW|NWD|EAW|ATM|CWDR?)\b|\bATM ?(?:WDL|WD|CASH)\b|\bCASH ?(?:WDL|WITHDRAWAL)\b/.test(u)) out.method = 'atm';
  else if (/\b(?:ACH|NACH|ECS|MANDATE|AUTOPAY|SI)\b/.test(u)) out.method = 'auto_debit';
  else if (/\bUPI\b/.test(u)) out.method = 'upi';
  else if (/\b(?:NEFT|IMPS|RTGS|INB|NETBANK|NETBANKING|MB|TPT)\b/.test(u)) out.method = 'netbanking';
  else if (/^(?:POS|ECOM|PCD|VPS|VIN|IPS)\b|\d{4,6}X{4,}\d{3,4}/.test(u)) out.method = 'card';
  else if (/\bWALLET\b/.test(u)) out.method = 'wallet';
  const vm = NARR_VPA_RE.exec(s);
  if (vm) { out.vpa = vm[1].toLowerCase(); s = s.replace(vm[1], ' '); }
  const rm = s.match(/(?<!\d)(\d{12})(?!\d)/) || s.match(/(?<![\dx])(\d{9,18})(?!\d)/i);
  if (rm) out.ref = rm[1];
  if (out.method === 'atm') { out.merchant = 'ATM Withdrawal'; return out; }
  const work = s.replace(/\b\d{0,6}[x*]{3,}\d{2,6}\b/gi, ' ').replace(/^\s*(?:POS|ECOM|PCD|VPS|VIN|IPS)\s+/i, '');
  const tokens = work.split(/[\/*|:]+|-+|\s{2,}/).map((t) => t.trim().replace(LEAD_KW_RE, '').trim()).filter(Boolean);
  for (const t of tokens) {
    if (NARR_SKIP_RE.test(t) || IFSC_RE.test(t) || BANK_CODE_RE.test(t)) continue;
    if (!/[a-z]{2}/i.test(t) || (/\d{5,}/.test(t) && !/\s/.test(t))) continue;
    const name = cleanMerchantName(t);
    if (name) { out.merchant = name; break; }
  }
  if (!out.merchant && out.vpa) out.merchant = merchantFromVpa(out.vpa);
  return out;
}

// ------------------------------------------------------------- bulk input ----
/** Pasted blob with many SMS (separated by blank lines) -> string[] */
export function splitMessages(blob) {
  if (blob == null) return [];
  return String(blob).replace(/\r\n?/g, '\n').split(/\n[ \t]*\n/).map((s) => s.trim()).filter(Boolean);
}

function decodeXml(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const cp = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (err) { return m; }
    }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[k];
  });
}

/** Android "SMS Backup & Restore" XML -> [{ text, sender, receivedAt }] for inbox (type="1") messages. */
export function parseSmsBackupXml(xml) {
  const out = [];
  if (!xml) return out;
  const re = /<sms\b((?:\s+[\w:.\-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*\/?>/gi;
  for (const m of String(xml).matchAll(re)) {
    const a = {};
    for (const at of m[1].matchAll(/([\w:.\-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      a[at[1].toLowerCase()] = decodeXml(at[2] != null ? at[2] : at[3] != null ? at[3] : '');
    }
    if (String(a.type).trim() !== '1' || !a.body || !a.body.trim()) continue;
    out.push({ text: a.body, sender: a.address || null, receivedAt: toMs(a.date) });
  }
  return out;
}
