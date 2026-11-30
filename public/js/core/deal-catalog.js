// Deals catalogue: categories, the apps in each, deep links, typical fees and well-known card rewards.
// Plain data shared by the Deals page, the offer engine and tests.
//
// Deep links: `search(q)` only where the public search URL format is known; otherwise `home` + the query is
// copied so the user can paste it in the app. Card rewards were checked against the issuers' own pages
// (see `sourceUrl`, `verifiedAt`); they change often, so the UI always says "check before paying".

const enc = encodeURIComponent;
const r2 = (n) => Math.round(n * 100) / 100;

/** Typical fees when an app doesn't tell us (shown as "≈ est."; replaced by real numbers from a cart or screenshot). */
export const FEE_MODELS = {
  food: (items) => ({ delivery: items >= 199 ? 25 : 35, packaging: Math.min(40, Math.max(10, Math.round(items * 0.05))), platform: 12, taxes: r2(items * 0.05), other: 0 }),
  groceries: (items) => ({ delivery: items >= 199 ? 0 : 30, packaging: 0, platform: 10, taxes: 0, other: items < 99 ? 15 : 0 }),
  dining: () => ({ delivery: 0, packaging: 0, platform: 0, taxes: 0, other: 0 }),
  events: (items) => ({ delivery: 0, packaging: 0, platform: r2(items * 0.11), taxes: 0, other: 0 }),
  shopping: (items) => ({ delivery: items >= 499 ? 0 : 40, packaging: 0, platform: 0, taxes: 0, other: 0 }),
  rides: () => ({ delivery: 0, packaging: 0, platform: 0, taxes: 0, other: 0 }),
  medicines: (items) => ({ delivery: items >= 299 ? 0 : 49, packaging: 0, platform: 0, taxes: 0, other: 0 }),
};

export const DEAL_CATEGORIES = [
  { id: 'food', name: 'Food delivery', icon: 'restaurant', color: '#E2734F', noun: 'dish',
    placeholder: 'Search a dish, e.g. mushroom biryani', examples: ['Mushroom biryani', 'Margherita pizza', 'Paneer butter masala', 'Masala dosa'],
    platforms: ['swiggy', 'zomato', 'magicpin', 'eatsure'] },
  { id: 'groceries', name: 'Groceries', sub: '10-minute delivery', icon: 'shopping_basket', color: '#2E9E6A', noun: 'product',
    placeholder: 'Search a product, e.g. Amul milk 1 L', examples: ['Amul Taaza milk 1 L', 'Aashirvaad atta 5 kg', 'Eggs 12 pack', 'Coca-Cola 750 ml'],
    platforms: ['instamart', 'blinkit', 'zepto', 'bigbasket', 'amazon_now', 'flipkart_minutes', 'jiomart'] },
  { id: 'dining', name: 'Dining out', sub: 'Table deals', icon: 'dinner_dining', color: '#B8842A', noun: 'restaurant',
    placeholder: 'Search a restaurant or cuisine', examples: ['Italian', 'Rooftop dinner', 'Buffet', 'Sushi'],
    platforms: ['dineout', 'district_dining', 'eazydiner'] },
  { id: 'events', name: 'Movies & events', icon: 'theaters', color: '#7353A8', noun: 'show',
    placeholder: 'Search a movie, show or event', examples: ['Movies this weekend', 'Stand-up comedy', 'Concerts', 'IMAX'],
    platforms: ['bookmyshow', 'district', 'scenes'] },
  { id: 'shopping', name: 'Shopping', icon: 'shopping_bag', color: '#3460A8', noun: 'product',
    placeholder: 'Search a product, e.g. boAt Airdopes 141', examples: ['boAt Airdopes 141', 'Running shoes', 'Mixer grinder', 'Kurta set'],
    platforms: ['amazon', 'flipkart', 'myntra', 'ajio', 'meesho'] },
  { id: 'rides', name: 'Rides', icon: 'local_taxi', color: '#3D4552', noun: 'ride',
    placeholder: 'Where to? e.g. Airport', examples: ['Airport', 'Railway station', 'Office', 'Mall'],
    platforms: ['uber', 'ola', 'rapido', 'namma_yatri'] },
  { id: 'medicines', name: 'Medicines', icon: 'medication', color: '#C2492A', noun: 'medicine',
    placeholder: 'Search a medicine, e.g. Dolo 650', examples: ['Dolo 650', 'Vitamin D3', 'ORS', 'Cetirizine'],
    platforms: ['tata1mg', 'pharmeasy', 'apollo247', 'netmeds'] },
];

// live: which official connection serves it ('swiggy' = Swiggy MCP, one login for Food/Instamart/Dineout/Scenes;
// 'zomato' = Zomato MCP, personal use only). bankStacks: card instant discounts combine with coupons on this app.
export const DEAL_PLATFORMS = {
  swiggy: { name: 'Swiggy', color: '#FC8019', category: 'food', live: 'swiggy', search: (q) => `https://www.swiggy.com/search?query=${enc(q)}`, home: 'https://www.swiggy.com/' },
  zomato: { name: 'Zomato', color: '#E23744', category: 'food', live: 'zomato', home: 'https://www.zomato.com/' },
  magicpin: { name: 'magicpin', color: '#EF3F6B', category: 'food', home: 'https://magicpin.in/' },
  eatsure: { name: 'EatSure', color: '#F26A21', category: 'food', home: 'https://www.eatsure.com/' },
  instamart: { name: 'Swiggy Instamart', short: 'Instamart', color: '#E23E7B', category: 'groceries', live: 'swiggy', search: (q) => `https://www.swiggy.com/instamart/search?custom_back=true&query=${enc(q)}`, home: 'https://www.swiggy.com/instamart' },
  blinkit: { name: 'Blinkit', color: '#F2B705', ink: '#1F1F1F', category: 'groceries', search: (q) => `https://blinkit.com/s/?q=${enc(q)}`, home: 'https://blinkit.com/' },
  zepto: { name: 'Zepto', color: '#4B1D8F', category: 'groceries', home: 'https://www.zeptonow.com/' },
  bigbasket: { name: 'BigBasket', color: '#6FA31E', category: 'groceries', search: (q) => `https://www.bigbasket.com/ps/?q=${enc(q)}`, home: 'https://www.bigbasket.com/' },
  amazon_now: { name: 'Amazon Now', color: '#E88A00', category: 'groceries', home: 'https://www.amazon.in/' },
  flipkart_minutes: { name: 'Flipkart Minutes', short: 'FK Minutes', color: '#2874F0', category: 'groceries', home: 'https://www.flipkart.com/' },
  jiomart: { name: 'JioMart', color: '#0A75B5', category: 'groceries', home: 'https://www.jiomart.com/' },
  dineout: { name: 'Swiggy Dineout', short: 'Dineout', color: '#FC8019', category: 'dining', live: 'swiggy', home: 'https://www.swiggy.com/dineout' },
  district_dining: { name: 'District', color: '#2B2B2B', category: 'dining', home: 'https://www.district.in/' },
  eazydiner: { name: 'EazyDiner', color: '#B8862E', category: 'dining', home: 'https://www.eazydiner.com/' },
  bookmyshow: { name: 'BookMyShow', color: '#E23B55', category: 'events', home: 'https://in.bookmyshow.com/' },
  district: { name: 'District', color: '#2B2B2B', category: 'events', home: 'https://www.district.in/' },
  scenes: { name: 'Swiggy Scenes', short: 'Scenes', color: '#FC8019', category: 'events', live: 'swiggy', home: 'https://www.swiggy.com/' },
  amazon: { name: 'Amazon', color: '#E88A00', category: 'shopping', bankStacks: true, search: (q) => `https://www.amazon.in/s?k=${enc(q)}`, home: 'https://www.amazon.in/' },
  flipkart: { name: 'Flipkart', color: '#2874F0', category: 'shopping', bankStacks: true, search: (q) => `https://www.flipkart.com/search?q=${enc(q)}`, home: 'https://www.flipkart.com/' },
  myntra: { name: 'Myntra', color: '#E8406B', category: 'shopping', bankStacks: true, home: 'https://www.myntra.com/' },
  ajio: { name: 'AJIO', color: '#2C4152', category: 'shopping', bankStacks: true, search: (q) => `https://www.ajio.com/search/?text=${enc(q)}`, home: 'https://www.ajio.com/' },
  meesho: { name: 'Meesho', color: '#9F2089', category: 'shopping', search: (q) => `https://www.meesho.com/search?q=${enc(q)}`, home: 'https://www.meesho.com/' },
  uber: { name: 'Uber', color: '#111111', category: 'rides', home: 'https://m.uber.com/' },
  ola: { name: 'Ola', color: '#2E8B3E', category: 'rides', home: 'https://www.olacabs.com/' },
  rapido: { name: 'Rapido', color: '#E5B800', ink: '#1F1F1F', category: 'rides', home: 'https://www.rapido.bike/' },
  namma_yatri: { name: 'Namma Yatri', color: '#E8A400', ink: '#1F1F1F', category: 'rides', home: 'https://nammayatri.in/' },
  tata1mg: { name: 'Tata 1mg', color: '#EE5A4B', category: 'medicines', search: (q) => `https://www.1mg.com/search/all?name=${enc(q)}`, home: 'https://www.1mg.com/' },
  pharmeasy: { name: 'PharmEasy', color: '#10847E', category: 'medicines', search: (q) => `https://pharmeasy.in/search/all?name=${enc(q)}`, home: 'https://pharmeasy.in/' },
  apollo247: { name: 'Apollo 24|7', short: 'Apollo', color: '#02475B', category: 'medicines', search: (q) => `https://www.apollopharmacy.in/search-medicines/${enc(q)}`, home: 'https://www.apollopharmacy.in/' },
  netmeds: { name: 'Netmeds', color: '#1E9EA3', category: 'medicines', search: (q) => `https://www.netmeds.com/catalogsearch/result/${enc(q)}/all`, home: 'https://www.netmeds.com/' },
};

export const platformById = (id) => DEAL_PLATFORMS[id] || { name: id ? String(id) : 'Other app', color: '#66758A', category: null, home: null };
export const categoryById = (id) => DEAL_CATEGORIES.find((c) => c.id === id) || null;
export const platformInitials = (id) => {
  const p = platformById(id);
  return String(p.short || p.name).replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
};

/** Link that opens this search in the app (or its home page when the search URL format isn't public). */
export function platformLink(id, query) {
  const p = platformById(id);
  const q = String(query || '').trim();
  if (q && typeof p.search === 'function') return { url: p.search(q), copy: false };
  return { url: p.home || null, copy: !!q };
}

/** Fees to assume when the app didn't tell us. */
export function estimatedFees(category, itemTotal) {
  const model = FEE_MODELS[category] || FEE_MODELS.shopping;
  return model(Math.max(0, Number(itemTotal) || 0));
}

// ------------------------------------------------------------------ cards
export const BANKS = [
  'HDFC Bank', 'ICICI Bank', 'SBI Card', 'Axis Bank', 'Kotak Mahindra Bank', 'IDFC FIRST Bank', 'IndusInd Bank', 'Yes Bank',
  'RBL Bank', 'AU Small Finance Bank', 'HSBC', 'Standard Chartered', 'Federal Bank', 'Bank of Baroda', 'American Express', 'OneCard',
];
export const NETWORKS = ['Visa', 'Mastercard', 'RuPay', 'American Express', 'Diners Club'];

/** Quick picks for "Add a card". */
export const POPULAR_CARDS = [
  { bank: 'HDFC Bank', name: 'Swiggy HDFC Bank' },
  { bank: 'HDFC Bank', name: 'Millennia' },
  { bank: 'HDFC Bank', name: 'Tata Neu Infinity' },
  { bank: 'ICICI Bank', name: 'Amazon Pay ICICI' },
  { bank: 'Axis Bank', name: 'Flipkart Axis Bank' },
  { bank: 'Axis Bank', name: 'Airtel Axis Bank' },
  { bank: 'SBI Card', name: 'SBI Cashback' },
  { bank: 'HSBC', name: 'Live+' },
];

const BANK_ALIASES = [
  [/\bhdfc\b/i, 'HDFC Bank'], [/\bicici\b/i, 'ICICI Bank'], [/\bsbi\b|state bank/i, 'SBI Card'], [/\baxis\b/i, 'Axis Bank'],
  [/\bkotak\b/i, 'Kotak Mahindra Bank'], [/\bidfc\b/i, 'IDFC FIRST Bank'], [/\bindusind\b/i, 'IndusInd Bank'], [/\byes\s*bank\b/i, 'Yes Bank'],
  [/\brbl\b/i, 'RBL Bank'], [/\bau\s*(small finance|bank)\b/i, 'AU Small Finance Bank'], [/\bhsbc\b/i, 'HSBC'],
  [/standard\s*chartered|\bsc\s*bank\b/i, 'Standard Chartered'], [/\bfederal\b/i, 'Federal Bank'], [/bank of baroda|\bbob\s*(card|financial)?\b/i, 'Bank of Baroda'],
  [/american\s*express|\bamex\b/i, 'American Express'], [/\bone\s*card\b/i, 'OneCard'],
];
/** "hdfc", "HDFC Bank Ltd" → "HDFC Bank"; unknown names pass through trimmed (or null). */
export function normalizeBank(name) {
  const s = String(name || '').trim();
  if (!s) return null;
  for (const [re, canonical] of BANK_ALIASES) if (re.test(s)) return canonical;
  return s;
}

// ------------------------------------------------------------------ well-known card rewards (cashback; stack with coupons)
const VERIFIED = '2026-11-29';
const reward = (o) => ({
  kind: 'bank', type: 'cashback_percent', appliesTo: 'items', stacks: true, minOrder: null, newUsersOnly: false, membership: null,
  payment: null, code: null, validUntil: null, days: null, source: 'catalog', verifiedAt: VERIFIED, category: null, ...o,
});

const movie = (o) => reward({ appliesTo: 'items', stacks: false, ...o });

export const CARD_REWARDS = [
  reward({ id: 'card:swiggy-hdfc', platforms: ['swiggy', 'instamart', 'dineout'], title: '10% cashback with the Swiggy HDFC Bank card', value: 10, max: 1500,
    card: { bank: 'HDFC Bank', cardName: 'Swiggy' }, terms: 'Food, Instamart and Dineout on the Swiggy app. Capped at ₹1,500 per billing cycle.',
    sourceUrl: 'https://www.hdfc.bank.in/content/dam/hdfcbankpws/in/en/personal-banking/discover-products/cards/credit-cards/swiggy-hdfc-bank-credit-card/pdf/t-and-c-swiggy-hdfc-bank-credit-card-02092026.pdf' }),
  reward({ id: 'card:swiggy-hdfc-online', platforms: ['amazon', 'flipkart', 'myntra'], title: '5% cashback with the Swiggy HDFC Bank card', value: 5, max: 1500,
    card: { bank: 'HDFC Bank', cardName: 'Swiggy' }, terms: 'Online shopping at partner sites. Capped at ₹1,500 per billing cycle.',
    sourceUrl: 'https://www.hdfc.bank.in/content/dam/hdfcbankpws/in/en/personal-banking/discover-products/cards/credit-cards/swiggy-hdfc-bank-credit-card/pdf/t-and-c-swiggy-hdfc-bank-credit-card-02092026.pdf' }),
  reward({ id: 'card:millennia', platforms: ['amazon', 'flipkart', 'swiggy', 'zomato', 'bookmyshow', 'myntra', 'uber'], title: '5% CashPoints with HDFC Millennia', value: 5, max: 1000,
    card: { bank: 'HDFC Bank', cardName: 'Millennia' }, terms: 'Amazon, Flipkart, Swiggy, Zomato, BookMyShow, Myntra, Uber and more. Capped at 1,000 CashPoints a month (1 CashPoint = ₹1).',
    sourceUrl: 'https://www.hdfc.bank.in/content/dam/hdfcbankpws/in/en/personal-banking/discover-products/cards/credit-cards/millennia-credit-card/pdf/faq-millennia.pdf' }),
  reward({ id: 'card:amazon-icici-prime', platforms: ['amazon', 'amazon_now'], title: '5% back with Amazon Pay ICICI (Prime)', value: 5, max: null, membership: 'amazon_prime',
    card: { bank: 'ICICI Bank', cardName: 'Amazon Pay' }, terms: 'Uncapped, credited as Amazon Pay balance. 3% without Prime.',
    sourceUrl: 'https://www.icici.bank.in/about-us/news-room/2025/amazon-pay-and-icici-bank-renew-partnership-enhance-indias-most-adopted-co-branded-credit-card' }),
  reward({ id: 'card:amazon-icici', platforms: ['amazon', 'amazon_now'], title: '3% back with Amazon Pay ICICI', value: 3, max: null,
    card: { bank: 'ICICI Bank', cardName: 'Amazon Pay' }, terms: 'Uncapped, credited as Amazon Pay balance. 5% for Prime members.',
    sourceUrl: 'https://www.icici.bank.in/about-us/news-room/2025/amazon-pay-and-icici-bank-renew-partnership-enhance-indias-most-adopted-co-branded-credit-card' }),
  reward({ id: 'card:flipkart-axis', platforms: ['flipkart', 'flipkart_minutes'], title: '5% cashback with Flipkart Axis Bank', value: 5, max: 4000,
    card: { bank: 'Axis Bank', cardName: 'Flipkart' }, terms: 'Capped at ₹4,000 per statement quarter.',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/terms-and-conditions-flipkart-axis-bank-credit-card.pdf?sfvrsn=5a68a36d_1' }),
  reward({ id: 'card:flipkart-axis-myntra', platforms: ['myntra'], title: '7.5% cashback with Flipkart Axis Bank', value: 7.5, max: 4000,
    card: { bank: 'Axis Bank', cardName: 'Flipkart' }, terms: 'Capped at ₹4,000 per statement quarter.',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/terms-and-conditions-flipkart-axis-bank-credit-card.pdf?sfvrsn=5a68a36d_1' }),
  reward({ id: 'card:flipkart-axis-partners', platforms: ['swiggy', 'uber'], title: '4% cashback with Flipkart Axis Bank', value: 4, max: null,
    card: { bank: 'Axis Bank', cardName: 'Flipkart' }, terms: 'Preferred merchants (Swiggy, Uber, PVR, cult.fit). Uncapped.',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/terms-and-conditions-flipkart-axis-bank-credit-card.pdf?sfvrsn=5a68a36d_1' }),
  reward({ id: 'card:airtel-axis', platforms: ['zomato', 'blinkit', 'district'], title: '10% back in the app wallet with Airtel Axis Bank', value: 10, max: 200, minOrder: 499,
    card: { bank: 'Axis Bank', cardName: 'Airtel' }, terms: 'Credited to the Zomato / Blinkit / District wallet. ₹200 a month per app; orders of ₹499+ on Zomato and Blinkit.',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/terms-and-conditions-for-airtel-cbcc-cvp.pdf?sfvrsn=9deed8c1_5' }),
  reward({ id: 'card:sbi-cashback', platforms: ['any'], title: '5% cashback with SBI Cashback', value: 5, max: 2000,
    card: { bank: 'SBI Card', cardName: 'Cashback' }, terms: 'Online spends. Capped at ₹2,000 per statement cycle; wallet loads, rent and some categories excluded.',
    sourceUrl: 'https://www.sbicard.com/sbi-card-en/assets/docs/pdf/cashback-revised.pdf' }),
  reward({ id: 'card:hsbc-live', platforms: ['any'], categories: ['food', 'groceries', 'dining'], title: '10% cashback with HSBC Live+', value: 10, max: 1000,
    card: { bank: 'HSBC', cardName: 'Live+' }, terms: 'Dining, food delivery and groceries. Monthly cap (about ₹1,000 per billing cycle).',
    sourceUrl: 'https://www.hsbc.bank.in/credit-cards/products/live-plus/' }),
  reward({ id: 'card:tata-neu-infinity', platforms: ['bigbasket', 'tata1mg'], title: '5% NeuCoins with Tata Neu Infinity HDFC', value: 5, max: null,
    card: { bank: 'HDFC Bank', cardName: 'Tata Neu' }, terms: '5% on BigBasket and Tata 1mg (up to 10% when you order through the Tata Neu app). 1 NeuCoin = ₹1.',
    sourceUrl: 'https://www.tataneu.com/creditcard/' }),
  // Movie tickets: bank offers on BookMyShow / District. Instant discounts that replace the app's own coupon; counted
  // only for 2+ tickets, and only when your card's recent spend unlocks them (checked from your card payments).
  movie({ id: 'card:axis-myzone-district', platforms: ['district'], title: 'Buy 1 Get 1 on District with Axis MY Zone (up to ₹200 off)', type: 'bogo', max: 200, maxUnits: 1, minQty: 2,
    minSpend: { amount: 25000, months: 3 }, card: { bank: 'Axis Bank', cardName: 'Zone' },
    terms: 'Second ticket free up to ₹200, once a month (code AXIS200), on 2+ tickets. From 1 Nov 2026 it needs ₹25,000 card spend in the previous 3 calendar months (new cards are exempt for 3 months).',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/terms-and-conditions-for-myzone-cc-bogo-free-district-offer.pdf?sfvrsn=682852de_1' }),
  movie({ id: 'card:icici-sapphiro-bms', platforms: ['bookmyshow'], title: 'Buy 1 Get 1 on BookMyShow with ICICI Sapphiro (up to ₹500 off)', type: 'bogo', max: 500, maxUnits: 1, minQty: 2,
    minSpend: { amount: 25000, months: 3 }, card: { bank: 'ICICI Bank', cardName: 'Sapphiro' },
    terms: 'Free ticket up to ₹500, at most 2 free tickets a month, on 2+ tickets, while the monthly quota lasts. Since 1 Apr 2026 it needs ₹25,000 card spend in the previous quarter.',
    sourceUrl: 'https://www.icici.bank.in/personal-banking/cards/credit-card/experience/bookmyshow-tnc' }),
  movie({ id: 'card:icici-rubyx-bms', platforms: ['bookmyshow'], title: '25% off tickets on BookMyShow with ICICI Rubyx (up to ₹150 a ticket)', type: 'percent', value: 25, maxPerUnit: 150, minQty: 2,
    minSpend: { amount: 25000, months: 3 }, card: { bank: 'ICICI Bank', cardName: 'Rubyx' },
    terms: '25% off each ticket up to ₹150, on 2+ tickets, twice a month. Since 1 Apr 2026 it needs ₹25,000 card spend in the previous quarter.',
    sourceUrl: 'https://www.icici.bank.in/personal-banking/cards/credit-card/experience/bookmyshow-tnc' }),
  movie({ id: 'card:icici-coral-bms', platforms: ['bookmyshow'], title: '25% off tickets on BookMyShow with ICICI Coral (up to ₹100 a ticket)', type: 'percent', value: 25, maxPerUnit: 100, minQty: 2,
    minSpend: { amount: 25000, months: 3 }, card: { bank: 'ICICI Bank', cardName: 'Coral' },
    terms: '25% off each ticket up to ₹100, on 2+ tickets, twice a month. Since 1 Apr 2026 it needs ₹25,000 card spend in the previous quarter.',
    sourceUrl: 'https://www.icici.bank.in/personal-banking/cards/credit-card/experience/bookmyshow-tnc' }),
  movie({ id: 'card:axis-neo-bms', platforms: ['bookmyshow'], title: '10% off on BookMyShow with Axis Neo (up to ₹100)', type: 'percent', value: 10, max: 100,
    minSpend: { amount: 25000, months: 3 }, card: { bank: 'Axis Bank', cardName: 'Neo' },
    terms: '10% off up to ₹100, once a month. From 1 Nov 2026 it needs ₹25,000 card spend in the previous 3 months.',
    sourceUrl: 'https://www.axis.bank.in/docs/default-source/default-document-library/axis-bank-neo-power-of-10.pdf?sfvrsn=1efafb6e_5' }),
  movie({ id: 'card:indusind-legend-bms', platforms: ['bookmyshow'], title: 'Buy 1 Get 1 on BookMyShow with IndusInd Signature Legend (up to ₹200 off)', type: 'bogo', max: 200, maxUnits: 1, minQty: 2,
    card: { bank: 'IndusInd Bank', cardName: 'Legend' }, validUntil: '2027-03-31', terms: 'Free ticket up to ₹200, on 2+ tickets. Valid till 31 Mar 2027.',
    sourceUrl: 'https://www.indusind.bank.in/in/en/personal/tnc-signatureLegend-BMS.html' }),
];

/** Card rewards expanded into one Offer per platform (the engine works on platform-level offers). */
export function catalogOffers() {
  const out = [];
  for (const r of CARD_REWARDS) {
    for (const platform of r.platforms) {
      const { platforms, categories, ...rest } = r;
      if (platform === 'any' && categories) for (const category of categories) out.push({ ...rest, id: `${r.id}:${category}`, platform: 'any', category });
      else out.push({ ...rest, id: platform === 'any' ? r.id : `${r.id}:${platform}`, platform });
    }
  }
  return out;
}

export const MEMBERSHIPS = [
  { id: 'swiggy_one', name: 'Swiggy One', platforms: ['swiggy', 'instamart', 'dineout'] },
  { id: 'zomato_gold', name: 'Zomato Gold', platforms: ['zomato'] },
  { id: 'amazon_prime', name: 'Amazon Prime', platforms: ['amazon', 'amazon_now'] },
];
