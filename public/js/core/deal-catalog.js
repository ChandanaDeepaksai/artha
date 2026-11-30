// Deals catalog: supported apps (14), credit/debit cards with verified rewards (15),
// and regex patterns for parsing coupon SMS/text. Pure ES module.

export const APPS = [
  { id: 'swiggy', name: 'Swiggy', categories: ['food'], color: '#fc8019' },
  { id: 'zomato', name: 'Zomato', categories: ['food'], color: '#e23744' },
  { id: 'instamart', name: 'Swiggy Instamart', categories: ['groceries'], color: '#fc8019', parent: 'swiggy' },
  { id: 'blinkit', name: 'Blinkit', categories: ['groceries'], color: '#f8cb46' },
  { id: 'zepto', name: 'Zepto', categories: ['groceries'], color: '#3b006a' },
  { id: 'bigbasket', name: 'BigBasket', categories: ['groceries'], color: '#84c225' },
  { id: 'amazon_now', name: 'Amazon Now', categories: ['groceries'], color: '#ff9900', parent: 'amazon' },
  { id: 'flipkart_minutes', name: 'Flipkart Minutes', categories: ['groceries'], color: '#2874f0', parent: 'flipkart' },
  { id: 'amazon', name: 'Amazon', categories: ['shopping'], color: '#ff9900' },
  { id: 'flipkart', name: 'Flipkart', categories: ['shopping'], color: '#2874f0' },
  { id: 'myntra', name: 'Myntra', categories: ['shopping'], color: '#ff3f6c' },
  { id: 'ajio', name: 'AJIO', categories: ['shopping'], color: '#2c4152' },
  { id: 'bookmyshow', name: 'BookMyShow', categories: ['movies'], color: '#c4242b' },
  { id: 'district', name: 'District', categories: ['movies'], color: '#6c2bd9', parent: 'zomato' },
];

export const CARDS = [
  {
    id: 'hdfc_swiggy',
    name: 'Swiggy HDFC Bank',
    bank: 'HDFC',
    network: 'Mastercard',
    cycle: 'billing',
    rewards: [
      { apps: ['swiggy', 'instamart'], type: 'percent', value: 10, cap: 1500, mode: 'cashback', note: '10% cashback on Swiggy & Instamart, up to ₹1,500/cycle' },
      { apps: ['amazon', 'flipkart', 'myntra', 'ajio'], type: 'percent', value: 5, cap: 1500, mode: 'cashback', note: '5% cashback on online shopping' },
    ],
  },
  {
    id: 'hdfc_millennia',
    name: 'HDFC Millennia',
    bank: 'HDFC',
    network: 'Visa',
    cycle: 'calendar',
    rewards: [
      { apps: ['amazon', 'flipkart', 'myntra', 'swiggy', 'zomato', 'bookmyshow'], type: 'percent', value: 5, cap: 1000, mode: 'cashback', note: '5% cashback on partner merchants, up to ₹1,000/month' },
    ],
  },
  {
    id: 'amazon_icici',
    name: 'Amazon Pay ICICI',
    bank: 'ICICI',
    network: 'Visa',
    cycle: 'billing',
    rewards: [
      { apps: ['amazon', 'amazon_now'], type: 'percent', value: 5, cap: null, mode: 'cashback', note: '5% back for Prime (3% non-Prime), uncapped' },
    ],
  },
  {
    id: 'flipkart_axis',
    name: 'Flipkart Axis Bank',
    bank: 'Axis',
    network: 'Visa',
    cycle: 'quarterly',
    rewards: [
      { apps: ['flipkart', 'flipkart_minutes', 'myntra'], type: 'percent', value: 5, cap: 4000, mode: 'cashback', note: '5% cashback on Flipkart & Myntra, up to ₹4,000/quarter' },
      { apps: ['swiggy'], type: 'percent', value: 4, cap: null, mode: 'cashback', note: '4% cashback on Swiggy' },
    ],
  },
  {
    id: 'airtel_axis',
    name: 'Airtel Axis Bank',
    bank: 'Axis',
    network: 'Mastercard',
    cycle: 'calendar',
    rewards: [
      { apps: ['swiggy', 'zomato', 'bigbasket'], type: 'percent', value: 10, cap: 500, mode: 'cashback', note: '10% cashback on Swiggy, Zomato & BigBasket, up to ₹500/month' },
    ],
  },
  {
    id: 'sbi_cashback',
    name: 'SBI Cashback',
    bank: 'SBI',
    network: 'Visa',
    cycle: 'billing',
    rewards: [
      { apps: ['*'], type: 'percent', value: 5, cap: 5000, mode: 'cashback', note: '5% cashback on online spends, up to ₹5,000/cycle' },
    ],
  },
  {
    id: 'hsbc_live_plus',
    name: 'HSBC Live+',
    bank: 'HSBC',
    network: 'Visa',
    cycle: 'billing',
    rewards: [
      { apps: ['swiggy', 'zomato', 'instamart', 'blinkit', 'zepto', 'bigbasket'], type: 'percent', value: 10, cap: 1000, mode: 'cashback', note: '10% cashback on dining & groceries, up to ₹1,000/cycle' },
    ],
  },
  {
    id: 'tata_neu_infinity',
    name: 'Tata Neu Infinity HDFC',
    bank: 'HDFC',
    network: 'RuPay',
    cycle: 'calendar',
    rewards: [
      { apps: ['bigbasket'], type: 'percent', value: 5, cap: null, mode: 'cashback', note: '5% NeuCoins on BigBasket' },
    ],
  },
  {
    id: 'axis_my_zone',
    name: 'Axis MY Zone',
    bank: 'Axis',
    network: 'Visa',
    cycle: 'calendar',
    rewards: [
      { apps: ['district'], type: 'bogo', maxUnits: 1, maxPerUnit: 200, minQty: 2, mode: 'instant', note: 'Buy 1 Get 1 on District movies up to ₹200' },
      { apps: ['swiggy'], type: 'flat', value: 120, minSpend: 500, mode: 'instant', note: '₹120 off on Swiggy above ₹500' },
    ],
  },
  {
    id: 'axis_neo',
    name: 'Axis Neo',
    bank: 'Axis',
    network: 'Mastercard',
    cycle: 'calendar',
    rewards: [
      { apps: ['bookmyshow'], type: 'percent', value: 10, max: 100, mode: 'instant', note: '10% off on BookMyShow up to ₹100' },
      { apps: ['zomato'], type: 'percent', value: 40, max: 120, minSpend: 200, mode: 'instant', note: '40% off on Zomato up to ₹120' },
    ],
  },
  {
    id: 'icici_sapphiro',
    name: 'ICICI Sapphiro',
    bank: 'ICICI',
    network: 'Amex/Mastercard',
    cycle: 'calendar',
    rewards: [
      { apps: ['bookmyshow'], type: 'bogo', maxUnits: 1, maxPerUnit: 500, minQty: 2, minSpend: 25000, mode: 'instant', note: 'BOGO on BookMyShow up to ₹500 (₹25k quarterly spend)' },
    ],
  },
  {
    id: 'icici_rubyx',
    name: 'ICICI Rubyx',
    bank: 'ICICI',
    network: 'Mastercard',
    cycle: 'calendar',
    rewards: [
      { apps: ['bookmyshow'], type: 'bogo', maxUnits: 1, maxPerUnit: 150, minQty: 2, minSpend: 25000, mode: 'instant', note: '25% / BOGO on BookMyShow up to ₹150' },
    ],
  },
  {
    id: 'icici_coral',
    name: 'ICICI Coral',
    bank: 'ICICI',
    network: 'Visa',
    cycle: 'calendar',
    rewards: [
      { apps: ['bookmyshow'], type: 'percent_nth', nth: 2, value: 25, maxPerUnit: 100, minQty: 2, minSpend: 25000, mode: 'instant', note: '25% off up to ₹100 on BookMyShow' },
    ],
  },
  {
    id: 'indusind_legend',
    name: 'IndusInd Signature Legend',
    bank: 'IndusInd',
    network: 'Visa',
    cycle: 'calendar',
    rewards: [
      { apps: ['bookmyshow'], type: 'bogo', maxUnits: 1, maxPerUnit: 200, minQty: 2, mode: 'instant', note: 'BOGO on BookMyShow up to ₹200' },
    ],
  },
  {
    id: 'hdfc_regalia_gold',
    name: 'HDFC Regalia Gold',
    bank: 'HDFC',
    network: 'Visa',
    cycle: 'calendar',
    rewards: [
      { apps: ['myntra', 'ajio'], type: 'percent', value: 5, cap: 2000, mode: 'cashback', note: 'Accelerated rewards on Myntra & AJIO' },
    ],
  },
];

export const COUPON_PATTERNS = {
  code: /\b(?:use\s+code|promo\s*code|coupon\s*code|code)\s*[:\-]?\s*([A-Z0-9]{4,16})\b/i,
  flat: /(?:₹|rs\.?|inr)\s*(\d+(?:,\d+)*)\s*off\b/i,
  percent: /(\d{1,2})\s*%\s*off(?:\s*(?:up\s*to|max)\s*(?:₹|rs\.?|inr)?\s*(\d+))?/i,
  minSpend: /(?:min(?:imum)?\s*(?:order|spend|cart)?\s*(?:of\s*)?(?:₹|rs\.?|inr)?\s*(\d+)|above\s*(?:₹|rs\.?|inr)?\s*(\d+))/i,
};
