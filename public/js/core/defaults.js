// Default categories, auto-categorisation rules and reference data.
// Everything here is seeded into the user's own tables on first sign-in,
// so it is fully editable from Settings → Categories / Rules.

/**
 * type:    'expense' | 'income' | 'transfer'  (transfers never count as spending)
 * bucket:  'needs' | 'wants' | null            (used for the 50/30/20 view)
 * limit:   default monthly budget in INR (null = no budget)
 * restricted: "diet / cut-back" categories get stricter nudges and streak tracking
 * weekly:  max number of transactions per week for restricted categories
 */
export const DEFAULT_CATEGORIES = [
  { key: 'eating_out', name: 'Eating Out & Delivery', type: 'expense', icon: 'restaurant', color: '#E2734F', bucket: 'wants', limit: 4000, restricted: true, weekly: 2 },
  { key: 'groceries', name: 'Food & Groceries', type: 'expense', icon: 'local_grocery_store', color: '#3F9B68', bucket: 'needs', limit: 9000 },
  { key: 'shopping', name: 'Shopping', type: 'expense', icon: 'shopping_bag', color: '#8667D0', bucket: 'wants', limit: 6000 },
  { key: 'entertainment', name: 'Entertainment', type: 'expense', icon: 'movie', color: '#D4507F', bucket: 'wants', limit: 2000 },
  { key: 'subscriptions', name: 'Subscriptions', type: 'expense', icon: 'subscriptions', color: '#5B6CDB', bucket: 'wants', limit: 1500 },
  { key: 'transport', name: 'Transport & Fuel', type: 'expense', icon: 'directions_car', color: '#2E86C1', bucket: 'needs', limit: 4000 },
  { key: 'travel', name: 'Travel & Stays', type: 'expense', icon: 'flight', color: '#18A0A8', bucket: 'wants', limit: 6000 },
  { key: 'bills', name: 'Bills & Utilities', type: 'expense', icon: 'bolt', color: '#D99A29', bucket: 'needs', limit: 5000 },
  { key: 'rent', name: 'Rent & Home', type: 'expense', icon: 'home', color: '#8D6A55', bucket: 'needs', limit: null },
  { key: 'health', name: 'Health & Fitness', type: 'expense', icon: 'favorite', color: '#E05666', bucket: 'needs', limit: 3000 },
  { key: 'personal', name: 'Personal Care', type: 'expense', icon: 'spa', color: '#C06BB0', bucket: 'wants', limit: 1500 },
  { key: 'education', name: 'Education & Books', type: 'expense', icon: 'school', color: '#3B5BA5', bucket: 'needs', limit: null },
  { key: 'emi', name: 'EMI & Loans', type: 'expense', icon: 'account_balance', color: '#66758A', bucket: 'needs', limit: null },
  { key: 'insurance', name: 'Insurance', type: 'expense', icon: 'shield', color: '#4E8F7F', bucket: 'needs', limit: null },
  { key: 'gifts', name: 'Gifts & Donations', type: 'expense', icon: 'redeem', color: '#E58A3C', bucket: 'wants', limit: null },
  { key: 'people', name: 'Friends & Family', type: 'expense', icon: 'group', color: '#9C7D5B', bucket: 'wants', limit: null },
  { key: 'misc', name: 'Miscellaneous', type: 'expense', icon: 'category', color: '#9AA1A9', bucket: 'wants', limit: null },
  // Transfers (excluded from spending & income)
  { key: 'invest', name: 'Investments', type: 'transfer', icon: 'trending_up', color: '#0E6B57', bucket: null, limit: null },
  { key: 'cc_bill', name: 'Credit Card Bill', type: 'transfer', icon: 'credit_score', color: '#5F6F80', bucket: null, limit: null },
  { key: 'atm', name: 'Cash Withdrawal', type: 'transfer', icon: 'local_atm', color: '#7B8794', bucket: null, limit: null },
  { key: 'self', name: 'Self Transfer', type: 'transfer', icon: 'swap_horiz', color: '#8E99A8', bucket: null, limit: null },
  // Income
  { key: 'salary', name: 'Salary', type: 'income', icon: 'work', color: '#13805F', bucket: null, limit: null },
  { key: 'interest', name: 'Interest & Dividends', type: 'income', icon: 'percent', color: '#2E9C7A', bucket: null, limit: null },
  { key: 'refund', name: 'Refunds & Cashback', type: 'income', icon: 'currency_exchange', color: '#3A8FD6', bucket: null, limit: null },
  { key: 'business', name: 'Freelance & Business', type: 'income', icon: 'storefront', color: '#6B9E3A', bucket: null, limit: null },
  { key: 'other_income', name: 'Other Income', type: 'income', icon: 'savings', color: '#7FA37B', bucket: null, limit: null },
];

/**
 * Keyword rules. Alternatives are separated by "|". Matching is case-insensitive.
 * Keywords of 4 characters or fewer must match as a whole word (so "ola" does not
 * match "motorola", "cred" does not match "credit"); longer keywords match anywhere.
 * When several rules match, user rules (priority 10) beat defaults (priority 0), and
 * otherwise the longest keyword wins ("amazon prime" beats "amazon").
 */
export const DEFAULT_RULES = {
  eating_out: "swiggy|bundl technologies|zomato|eatsure|eat sure|faasos|behrouz|ovenstory|box8|freshmenu|rebel foods|magicpin|dominos|domino's|jubilant foodworks|pizza hut|kfc|mcdonald|hardcastle|burger king|subway|starbucks|chaayos|chai point|third wave|blue tokai|cafe coffee day|ccd|haldiram|barbeque nation|bbq|wow momo|biryani|restaurant|cafe|dhaba|bistro|eatery|food court|dineout|taco bell|krispy kreme|baskin|theobroma|truffles|meghana|paradise biryani|bakery|sweets|swiggy dineout",
  // Amazon is mapped to groceries as requested — change it in Settings → Rules if you shop for other things there.
  groceries: "amazon|amzn|amazon fresh|amazon pantry|bigbasket|big basket|bbdaily|bb daily|innovative retail|supermarket grocery|blinkit|grofers|blink commerce|zepto|kiranakart|instamart|swiggy instamart|dmart|d mart|avenue supermarts|jiomart|reliance fresh|reliance smart|smart bazaar|more retail|spencer|nature's basket|natures basket|star bazaar|ratnadeep|nilgiris|licious|delightful gourmet|freshtohome|fresh to home|country delight|milkbasket|supr daily|akshayakalpa|nandini|mother dairy|metro cash|kirana|grocery|grocer|supermarket|hypermarket|vegetable|fruits|provision|dunzo",
  shopping: "flipkart|myntra|ajio|nykaa|fsn e-commerce|meesho|fashnear|tata cliq|tatacliq|croma|reliance digital|vijay sales|decathlon|ikea|h&m|zara|uniqlo|lifestyle|westside|pantaloons|shoppers stop|max fashion|reliance trends|lenskart|firstcry|pepperfry|urban ladder|snapdeal|bewakoof|souled store|boat|apple store|samsung|xiaomi|oneplus|puma|nike|adidas|bata|metro shoes|mokobara|fabindia|biba|mall",
  entertainment: "bookmyshow|book my show|bms|bigtree|pvr|inox|cinepolis|carnival cinemas|district|paytm insider|insider.in|ticketnew|steam|playstation|xbox|nintendo|wonderla|imagica|smaaash|timezone|gaming|concert|movie|cinema|theatre|bowling|amusement",
  subscriptions: "netflix|spotify|hotstar|jiohotstar|novi digital|disney|prime video|primevideo|amazon prime|youtube premium|youtube|google one|google play|apple.com|apple services|itunes|icloud|sonyliv|sony liv|zee5|gaana|wynk|jiosaavn|jio saavn|linkedin|chatgpt|openai|anthropic|notion|canva|adobe|microsoft|audible|kindle unlimited|substack|patreon|dropbox|github|figma|times prime|swiggy one|zomato gold|mubi|apple music|youtube music",
  transport: "uber|ola|olacabs|olamoney|ani technologies|rapido|roppen|blusmart|blu smart|namma yatri|nammayatri|meru|quick ride|metro|bmrcl|dmrc|mmrcl|bmtc|best bus|fastag|fastag recharge|toll|nhai|parking|park+|park plus|petrol|diesel|fuel|hpcl|bpcl|iocl|indian oil|indianoil|bharat petroleum|hindustan petroleum|shell|nayara|jio-bp|jio bp|cng|filling station|service station|yulu|bounce|vogo|car wash|tyre",
  travel: "makemytrip|make my trip|mmt|goibibo|cleartrip|ixigo|easemytrip|ease my trip|yatra|irctc|redbus|abhibus|indigo|interglobe|air india|airindia|vistara|akasa|spicejet|airasia|air asia|emirates|airbnb|oyo|booking.com|agoda|expedia|treebo|fabhotels|zostel|taj hotels|ihcl|marriott|hyatt|itc hotels|lemon tree|radisson|thomas cook|hotel|resort|duty free|travel",
  bills: "electricity|bescom|tneb|tangedco|msedcl|mahadiscom|mahavitaran|adani electricity|tata power|bses|torrent power|cesc|kseb|uppcl|apspdcl|tsspdcl|tgspdcl|jvvnl|pspcl|wbsedcl|airtel|jio|reliance jio|vodafone|vodafone idea|vi postpaid|vi prepaid|bsnl|act fibernet|actcorp|act broadband|hathway|excitel|tata play|tata sky|dish tv|dishtv|d2h|sun direct|broadband|fibernet|recharge|postpaid|prepaid|indane|hp gas|bharat gas|bharatgas|mahanagar gas|igl|adani gas|gujarat gas|piped gas|lpg|water bill|bwssb|hmwssb|municipal|property tax|bbps|bill payment|utility",
  rent: "rent|house rent|nobroker|no broker|housing.com|nestaway|stanza living|zolo|maintenance|society|mygate|my gate|nobrokerhood|apna complex|landlord|furlenco|rentomojo|cityfurnish|pg rent|hostel",
  health: "apollo|pharmeasy|1mg|tata 1mg|netmeds|medplus|wellness forever|practo|cult.fit|cultfit|curefit|cult fit|healthifyme|fitpass|gym|fitness|yoga|hospital|clinic|diagnostic|pathlab|path lab|thyrocare|lal path|dr lal|metropolis|redcliffe|healthians|medical|pharmacy|chemist|medicos|dental|dentist|eye care|optical|max healthcare|fortis|manipal|narayana|cloudnine|physio",
  personal: "urban company|urbanclap|urban clap|salon|saloon|spa|lakme|naturals salon|jawed habib|toni&guy|enrich|barber|parlour|parlor|beauty|grooming|bodycraft|looks salon|green trends|haircut|massage|laundry|dry clean|uclean",
  education: "udemy|coursera|byju|byjus|unacademy|upgrad|simplilearn|great learning|skillshare|educative|leetcode|scaler|physics wallah|vedantu|duolingo|school|college|university|tuition|coaching|academy|institute|exam fee|books|bookstore|crossword|sapna book|kindle|masterclass|edx",
  emi: "emi|loan|bajaj finserv|bajaj finance|home credit|hdb financial|tata capital|fullerton|l&t finance|lic housing|kreditbee|moneyview|money view|navi loan|lazypay|zestmoney|kissht|paysense|mpokket|instalment|installment",
  insurance: "lic|lic of india|insurance|policybazaar|policy bazaar|acko|go digit|digit insurance|hdfc ergo|icici lombard|icici pru|star health|niva bupa|care health|max life|tata aia|sbi life|sbi general|hdfc life|bajaj allianz|kotak life|aditya birla health|new india assurance|premium|policy",
  gifts: "donation|donate|charity|temple|church|mosque|gurudwara|foundation|ngo|giveindia|ketto|milaap|cry|akshaya patra|unicef|gift|gifts|ferns n petals|fnp|igp|archies|winni|flowers|florist",
  invest: "zerodha|groww|nextbillion|upstox|rksv|angel one|angel broking|angelone|kuvera|paytm money|smallcase|indmoney|ind money|et money|etmoney|dhan|fyers|5paisa|icici direct|icicidirect|hdfc securities|kotak securities|motilal|sharekhan|mutual fund|mutualfund|mf utilities|bse star|nse clearing|nsccl|iccl|indian clearing|camsonline|cams|kfintech|kfin|karvy|sip|systematic investment|nps|ppf|public provident|sukanya|recurring deposit|fixed deposit|digital gold|safegold|augmont|mmtc-pamp|wint wealth|jar app",
  cc_bill: "cred|cred club|cred.club|dreamplug|credit card bill|credit card payment|cc bill|cc payment|card bill|billdesk cc|onecard bill|amex payment|sbi card payment",
  atm: "atm|cash withdrawal|cash wdl|atw|nwd|atm wdl|cardless cash",
  self: "self transfer|own account|to self|self a/c|own a/c",
  salary: "salary|sal cr|sal credit|payroll|salary credit|stipend|wages|bonus",
  interest: "interest|int.pd|int pd|int cr|int.cr|sb int|fd int|dividend|div cr",
  refund: "refund|refunded|cashback|cash back|reversal|reversed|chargeback|money back",
  business: "invoice|freelance|consulting|upwork|fiverr|payoneer|wise|stripe|client payment",
};

export const ACCOUNT_TYPES = {
  bank: { label: 'Bank account', plural: 'Bank accounts', icon: 'account_balance', group: 'cash', liability: false, color: '#2E86C1' },
  cash: { label: 'Cash', plural: 'Cash', icon: 'payments', group: 'cash', liability: false, color: '#3F9B68' },
  wallet: { label: 'Wallet', plural: 'Wallets', icon: 'account_balance_wallet', group: 'cash', liability: false, color: '#8667D0' },
  credit_card: { label: 'Credit card', plural: 'Credit cards', icon: 'credit_card', group: 'credit', liability: true, color: '#D4507F' },
  investment: { label: 'Investment', plural: 'Investments', icon: 'trending_up', group: 'invest', liability: false, color: '#0E6B57' },
  asset: { label: 'Asset', plural: 'Other assets', icon: 'diamond', group: 'asset', liability: false, color: '#D99A29' },
  loan: { label: 'Loan', plural: 'Loans', icon: 'real_estate_agent', group: 'loan', liability: true, color: '#66758A' },
};

export const ACCOUNT_SUBTYPES = {
  bank: ['Savings', 'Salary', 'Current'],
  investment: ['Stocks', 'Mutual funds', 'Fixed deposit', 'PPF', 'EPF', 'NPS', 'Gold', 'Crypto', 'Bonds', 'Other'],
  asset: ['Real estate', 'Vehicle', 'Gold & jewellery', 'Other'],
  loan: ['Home loan', 'Car loan', 'Personal loan', 'Education loan', 'Other'],
  wallet: ['Paytm', 'Amazon Pay', 'PhonePe', 'Other'],
};

export const isLiability = (account) => account && (account.type === 'credit_card' || account.type === 'loan');

export const UPI_APPS = ['PhonePe', 'Google Pay', 'Paytm', 'CRED', 'Amazon Pay', 'BHIM', 'WhatsApp', 'Navi', 'super.money', 'MobiKwik'];

export const METHODS = [
  { id: 'upi', label: 'UPI', icon: 'qr_code_2' },
  { id: 'card', label: 'Card', icon: 'credit_card' },
  { id: 'cash', label: 'Cash', icon: 'payments' },
  { id: 'netbanking', label: 'Net banking', icon: 'account_balance' },
  { id: 'auto_debit', label: 'Auto-debit', icon: 'autorenew' },
  { id: 'wallet', label: 'Wallet', icon: 'account_balance_wallet' },
  { id: 'atm', label: 'ATM', icon: 'local_atm' },
  { id: 'other', label: 'Other', icon: 'more_horiz' },
];

export const methodLabel = (id) => METHODS.find((m) => m.id === id)?.label || 'Other';

export const CATEGORY_ICONS = [
  'restaurant', 'ramen_dining', 'local_cafe', 'fastfood', 'local_pizza', 'local_bar', 'bakery_dining', 'icecream',
  'local_grocery_store', 'shopping_cart', 'shopping_bag', 'checkroom', 'devices', 'chair',
  'movie', 'theaters', 'sports_esports', 'music_note', 'subscriptions', 'live_tv',
  'directions_car', 'local_taxi', 'two_wheeler', 'train', 'directions_bus', 'local_gas_station', 'flight', 'hotel', 'luggage', 'beach_access',
  'bolt', 'wifi', 'smartphone', 'water_drop', 'home', 'apartment', 'construction',
  'favorite', 'fitness_center', 'medication', 'local_hospital', 'spa', 'content_cut', 'self_improvement',
  'school', 'menu_book', 'account_balance', 'shield', 'redeem', 'volunteer_activism', 'group', 'child_care', 'pets',
  'work', 'storefront', 'percent', 'currency_exchange', 'savings', 'trending_up', 'credit_score', 'local_atm', 'swap_horiz',
  'receipt_long', 'category', 'star', 'celebration', 'park', 'sports_soccer',
];

export const COLOR_SWATCHES = [
  '#E2734F', '#E58A3C', '#D99A29', '#B8A13A', '#6B9E3A', '#3F9B68', '#13805F', '#0E6B57', '#18A0A8',
  '#2E86C1', '#3B5BA5', '#5B6CDB', '#8667D0', '#C06BB0', '#D4507F', '#E05666', '#8D6A55', '#66758A', '#9AA1A9',
];

export const GOAL_ICONS = ['savings', 'shield', 'beach_access', 'flight', 'home', 'directions_car', 'laptop_mac', 'school', 'favorite', 'diamond', 'celebration', 'child_care', 'two_wheeler', 'smartphone', 'trending_up', 'star'];

/** Seed objects for a brand-new user (ids generated by the caller). */
export function seedCategoriesAndRules(makeId) {
  const categories = DEFAULT_CATEGORIES.map((c, i) => ({
    id: makeId(),
    key: c.key,
    name: c.name,
    type: c.type,
    icon: c.icon,
    color: c.color,
    bucket: c.bucket,
    monthly_limit: c.limit,
    is_restricted: !!c.restricted,
    weekly_limit: c.weekly || null,
    alert_at: c.restricted ? 70 : 80,
    sort: i,
    archived: false,
  }));
  const keyToId = Object.fromEntries(categories.map((c) => [c.key, c.id]));
  const rules = Object.entries(DEFAULT_RULES).map(([key, pattern]) => ({
    id: makeId(),
    pattern,
    category_id: keyToId[key],
    priority: 0,
    is_default: true,
  }));
  return { categories, rules };
}
