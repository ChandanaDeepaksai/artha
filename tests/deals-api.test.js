// Deals API (/api/deals): status, Swiggy / Zomato OAuth (DCR + PKCE), MCP search and exact-bill quotes, AI
// screenshot reading, grounded card offers and the cron refresh — against in-memory fakes of Supabase (auth +
// PostgREST), the Swiggy and Zomato OAuth + MCP servers (JSON and SSE replies), the OpenAI-compatible LLM and
// Gemini's grounded generateContent. No network. Runs in the browser test runner (and Node 18+).
import { eq, ok } from './assert.js';
import { createDealsHandler, checkRedirectUri, groundingConfig, offersPrompt, DEFAULT_OFFER_PLATFORMS, MAX_IMAGE_CHARS, RECIPE_PROMPT } from '../api/deals.js';
import { parseSseMessages, parseRpcBody, readToolData, scrub } from '../api/_lib/mcp.js';
import { parseOfferText, swiggyCartBill, attachSources, extractJson, matchScore, zomatoMenuMatch, cleanSharedRead, packSize, needOf, parseOrderedItems, repeatDishes, cleanRecipe } from '../api/_lib/deal-normalize.js';

// ---------------------------------------------------------------- fixtures

const SB = 'https://unit-test.supabase.co';
const SITE = 'https://artha.example.com';
const T0 = Date.parse('2026-11-29T13:00:00Z');
const ENV = {
  SUPABASE_URL: SB, SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'eyJ.service.key', LLM_API_KEY: 'llm-key',
  SWIGGY_MCP_ENABLED: 'true', ZOMATO_MCP_ENABLED: 'true', CRON_SECRET: 'cron-secret', TELEGRAM_BOT_TOKEN: 'tg-token',
};
const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM';
const VERIFIER = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';

const MENU_ITEMS = [
  { name: 'Mushroom Biryani', price: 249, isVeg: true, menu_item_id: 'item-9', inStock: 1, restaurant_id: 'rest-42', restaurant_name: 'Behrouz Biryani', imageUrl: 'https://media.example.com/biryani.jpg', rating: '4.3', isBestseller: true },
  {
    name: 'Mushroom Dum Biryani', price: 0, isVeg: true, menu_item_id: 'item-11', inStock: 1, restaurant_id: 'rest-7', restaurant_name: 'Biryani Blues', rating: 4.1,
    hasVariants: true, priceModel: 'combination',
    variantsV2: [{ groupId: 'g1', name: 'Size', variations: [{ id: 'v-half', name: 'Half', price: 199, default: 1 }, { id: 'v-full', name: 'Full', price: 329 }] }],
  },
  { name: 'Mushroom Biryani Family Pack', price: 450, menu_item_id: 'item-0', inStock: 0, restaurant_id: 'rest-9', restaurant_name: 'Closed Kitchen' },
];
const COUPONS = {
  'rest-42': {
    coupon_sections: [
      {
        title: 'Best coupons',
        coupons: [
          { id: 'TRYNEW', applicable: true, title: '60% OFF UPTO ₹120', subtitle: 'USE TRYNEW | ABOVE ₹159', description: 'Valid on your first order', terms_and_conditions: { title: 'T&C', bullet_texts: ['Valid for new users only', 'Minimum order value ₹159'] } },
          { id: 'FLAT100', applicable: false, title: 'FLAT ₹100 OFF', subtitle: 'ABOVE ₹499' },
        ],
      },
      { title: 'Payment offers', type: 'PAYMENT_OFFERS', coupons: [{ id: 'HDFC10', applicable: false, title: '10% off up to ₹150 with HDFC Bank Credit Cards', description: 'on orders above ₹400' }] },
    ],
    summary: { total_coupons: 3, applicable_coupons: 1, sections_count: 2, filter_applied: 'COD only' },
  },
  'rest-7': { coupon_sections: [{ title: 'Best coupons', coupons: [{ id: 'FREEDEL', title: 'Free delivery', subtitle: 'on orders above ₹199' }] }], summary: { total_coupons: 1 } },
};
const RESTAURANT_MENU = {
  restaurant: { id: 'rest-42', name: 'Behrouz Biryani' },
  categories: [
    { title: 'Sides', items: [{ id: 'side-1', name: 'Raita', price: 49, inStock: 1 }, { id: 'side-2', name: 'Gulab Jamun', price: 79 }, { id: 'item-9', name: 'Mushroom Biryani', price: 249 }, { id: 'side-3', name: 'Salan', price: 20, inStock: 0 }] },
    { title: 'Drinks', subcategories: [{ title: 'Cold', items: [{ id: 'd1', name: 'Coke', price: 40 }, { id: 'd2', name: 'Party Platter', price: 499 }, { id: 'd3', name: 'Shake', price: 99, hasVariants: true }] }] },
  ],
  totalCategories: 2, page: 1, pageSize: 8, hasMore: false,
};
const NAMES = { 'item-9': 'Mushroom Biryani', 'item-11': 'Mushroom Dum Biryani', p1: 'Margherita' };
const PRICES = { 'item-9': 249, 'item-11': 199, p1: 199 };
const ZOMATO_LISTINGS = {
  101: { menu_items: [{ variant_id: 'v_501', name: 'Mushroom Biryani', price: 280, discounted_price: 259, is_veg: true, in_stock: true }, { variant_id: 'v_502', name: 'Chicken Biryani', price: 320 }] },
  102: { item_mappings: [{ variant_id: 'v_601', item_name: 'Mushroom Biryani Combo', categories: ['Biryanis'] }, { variant_id: 'v_602', item_name: 'Paneer Roll', categories: ['Rolls'] }] },
};
const ZOMATO_CART = {
  cart: {
    res_id: 101,
    items: [{ item: { variant_id: 'v_501', name: 'Mushroom Biryani', price: 280, discounted_price: 259 }, quantity: 1 }],
    item_total: 259,
    final_amount: 312.95,
    promo_discount_amount: 0,
    charge_breakdown: {
      base_charges: [{ charge_type: 'DELIVERY_CHARGE', amount: 25, taxes: [{ tax_amount: 4.5 }] }, { charge_type: 'PACKAGING_CHARGE', amount: 10 }, { charge_type: 'PLATFORM_FEE', amount: 10 }],
      taxes: [{ tax_amount: 4.45 }],
    },
    offers: [{ title: '50% OFF up to ₹100', coupon_code: 'ZOMATO50', description: 'on orders above ₹199' }],
  },
  success: true,
  message: 'Cart created',
};
const READ_REPLY = {
  platform: 'zomato',
  category: 'food',
  kind: 'cart',
  quotes: [
    { title: 'Paneer Tikka + 1 more', store: 'Punjab Grill', qty: 1, price: 540, mrp: null, fees: { delivery: 35, packaging: 20, platform: 10, taxes: 28.5, other: null }, total: 583.5, rating: 4.4 },
    { title: 'Glitch', price: 99999999, qty: 500, fees: { delivery: -3 } },
  ],
  offers: [
    { title: '60% OFF up to ₹120', code: 'ZOMATO', kind: 'coupon', type: 'percent', value: 600, max: 120, minOrder: 159, newUsersOnly: false, terms: 'Valid once per user' },
    { title: 'Flat ₹75 cashback using Amazon Pay', kind: 'wallet', type: 'cashback_flat', value: 75, payment: 'Amazon Pay' },
    { title: '' },
  ],
};
const GEMINI_OFFERS = {
  offers: [
    { platform: 'swiggy', title: '10% off up to ₹100 on HDFC Bank credit cards', kind: 'bank', type: 'percent', value: 10, max: 100, minOrder: 299, appliesTo: 'bill', card: { bank: 'HDFC Bank', network: null, type: 'credit', cardName: null }, days: [5, 6, 9], validUntil: '2026-12-31', sourceUrl: 'https://www.hdfcbank.com/personal/offers/swiggy' },
    { platform: 'zomato', title: 'Flat ₹75 off with ICICI Bank cards', kind: 'bank', type: 'flat', value: 75, card: { bank: 'ICICI Bank' } },
    { platform: 'swiggy', title: '15% cashback with Axis Bank', kind: 'bank', type: 'cashback_percent', value: 15, card: { bank: 'Axis Bank' }, sourceUrl: 'https://made-up.example.org/axis' },
    { platform: 'swiggy', title: 'Old festive deal', type: 'flat', value: 50, validUntil: '2020-01-01', sourceUrl: 'https://www.hdfcbank.com/old' },
    { platform: 'myntra', title: 'Wrong platform', sourceUrl: 'https://www.hdfcbank.com/m' },
  ],
};
const geminiReply = (offers = GEMINI_OFFERS) => ({
  candidates: [{
    content: { role: 'model', parts: [{ text: `Here you go:\n\`\`\`json\n${JSON.stringify(offers)}\n\`\`\`` }] },
    groundingMetadata: {
      webSearchQueries: ['swiggy hdfc bank offer', 'zomato icici offer'],
      searchEntryPoint: { renderedContent: '<div class="container">Google Search suggestions</div>' },
      groundingChunks: [
        { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AAA', title: 'hdfcbank.com' } },
        { web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB', title: 'icicibank.com' } },
      ],
      groundingSupports: [{ segment: { startIndex: 0, endIndex: 50, text: '"title":"Flat ₹75 off with ICICI Bank cards"' }, groundingChunkIndices: [1] }],
    },
  }],
});

const PANEER_PRODUCTS = [
  {
    displayName: 'Amul Malai Paneer', brand: 'Amul', inStock: true, isAvail: true, productId: 'P2', parentProductId: 'PP2',
    variations: [
      { spinId: 'S21', skuId: 'K21', quantityDescription: '200 g', displayName: 'Amul Malai Paneer', price: { mrp: 95, offerPrice: 90 }, isInStockAndAvailable: true },
      { spinId: 'S22', skuId: 'K22', quantityDescription: '500 g', displayName: 'Amul Malai Paneer', price: { mrp: 210, offerPrice: 199 }, isInStockAndAvailable: true },
    ],
  },
  { displayName: 'Paneer Tikka Masala Ready Mix', brand: 'MTR', inStock: true, isAvail: true, productId: 'P3', variations: [{ spinId: 'S31', skuId: 'K31', quantityDescription: '100 g', price: { mrp: 45, offerPrice: 40 }, isInStockAndAvailable: true }] },
];
const FOOD_ORDERS = [
  {
    orderId: 'o3', restaurantId: 'rest-42', restaurantName: 'Behrouz Biryani', orderTotal: '₹311', orderStatus: 'DELIVERED', orderType: 'DELIVERY', orderedItems: '1 x Mushroom Biryani, 1 x Raita',
    orderedTime: '2026-11-25T19:30:00+05:30', isActiveOrder: false,
    actions: [{ type: 'REORDER', priority: 1, title: 'Reorder', isEnabled: true, reorderMeta: { orderItems: [{ menu_item_id: 'item-9', name: 'Mushroom Biryani', quantity: 1 }, { menu_item_id: 'side-1', name: 'Raita', quantity: 1 }] } }],
  },
  { orderId: 'o2', restaurantId: 'rest-42', restaurantName: 'Behrouz Biryani', orderStatus: 'DELIVERED', orderedItems: '2 x Mushroom Biryani', orderedTime: '2026-11-18T20:00:00+05:30', isActiveOrder: false, actions: [] },
  { orderId: 'o1', restaurantId: 'rest-5', restaurantName: 'Punjab Grill', orderStatus: 'CANCELLED', orderedItems: '1 x Paneer Tikka', orderedTime: '2026-11-10T20:00:00+05:30', isActiveOrder: false, actions: [] },
  { orderId: 'o0', restaurantId: 'rest-8', restaurantName: 'Dosa Corner', orderStatus: 'DELIVERED', orderedItems: 'Masala Dosa x 2', orderedTime: '2026-11-05T09:00:00+05:30', isActiveOrder: false, actions: [] },
];
const ORDER_DETAILS = {
  o3: { order_id: 3, restaurant_id: 'rest-42', order_items: [{ item_id: 'item-9', name: 'Mushroom Biryani', quantity: '1', total: '249', final_price: '249', base_price: '249' }, { item_id: 'side-1', name: 'Raita', quantity: '1', total: '49' }] },
  o0: { order_id: 0, restaurant_id: 'rest-8', order_items: [{ item_id: 'd-9', name: 'Masala Dosa', quantity: '2', total: '180', final_price: '180' }] },
};
const RECIPE_REPLY = {
  title: 'Paneer butter masala',
  servings: 3,
  items: [
    { name: 'Paneer', qty: 400, unit: 'grams', note: '', pantry: false },
    { name: 'Tomato', qty: 0.5, unit: 'kg', note: 'ripe, red', pantry: false },
    { name: 'Fresh cream', qty: 1, unit: 'packet', note: '' },
    { name: 'Butter', qty: 100, unit: 'g' },
    { name: 'Salt', qty: 1, unit: 'pinch', note: 'Pantry staple — skip if you have it', pantry: true },
    { name: 'paneer', qty: 200, unit: 'g' },
    { name: '', qty: 1 },
    { name: 'Kasuri methi', qty: -2, unit: 'tbsp' },
  ],
};
const watchRow = (extra) => ({
  id: 'w1', user_id: 'user-1', kind: 'price', category: 'food', query: 'mushroom biryani', platform: null, store: null, target: 250, bank: null, card_name: null,
  active: true, last_value: null, last_checked: null, last_alerted: null, created_at: '2026-11-20T00:00:00.000Z', ...extra,
});

// ---------------------------------------------------------------- fake world (Supabase + OAuth + MCP + AI)

const jsonRes = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const sseRes = (messages) => new Response(messages.map((m) => `event: message\ndata: ${JSON.stringify(m)}\n\n`).join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
const textResult = (obj) => ({ __raw: { content: [{ type: 'text', text: JSON.stringify(obj) }] } });
const MCP_URLS = {
  'https://mcp.swiggy.com/food': 'food', 'https://mcp.swiggy.com/im': 'im', 'https://mcp.swiggy.com/dineout': 'dineout',
  'https://mcp.swiggy.com/scenes': 'scenes', 'https://mcp-server.zomato.com/mcp': 'zomato',
};
const SWIGGY_ADDRESSES = {
  success: true,
  data: {
    addresses: [{ id: 'addr-home', addressLine: 'Home, Koramangala', phoneNumber: '****', addressCategory: 'Home' }, { id: 'addr-work', addressLine: 'Office', phoneNumber: '****' }],
    pagination: { page: 1, pageSize: 10, total: 2, totalPages: 1, hasMore: false },
    resolution: { defaultAddressId: 'addr-home', resolutionSource: 'ranked_saved_address', needsUserClarification: true, candidateAddressIds: ['addr-home', 'addr-work'] },
  },
};

function swiggyCartPayload(w) {
  const c = w.swiggyCart;
  if (!c || !c.items.length) return { success: true, data: { data: { result: 'Cart is empty', items: [], item_count: 0 }, addressId: 'addr-home' } };
  const items = c.items.map((i) => {
    const total = PRICES[i.menu_item_id] * i.quantity;
    return { menu_item_id: i.menu_item_id, name: NAMES[i.menu_item_id], quantity: i.quantity, subtotal: total, total, final_price: total };
  });
  const itemTotal = items.reduce((s, i) => s + i.total, 0);
  const taxes = Math.round(itemTotal * 10) / 100;
  return {
    success: true,
    data: {
      data: {
        cart_id: 'cart-1', restaurant: { id: c.restaurantId, name: c.restaurantName || 'Pizza Hut' }, items, item_count: items.reduce((s, i) => s + i.quantity, 0),
        pricing: { item_total: itemTotal, delivery_charge: 30, delivery_charge_strikeoff: 50, taxes_and_charges: taxes, to_pay: Math.round((itemTotal + 30 + taxes) * 100) / 100 },
        offers: { coupon_applied: 'TRYNEW', coupon_discount: 0, free_delivery_applied: false },
      },
      addressId: 'addr-home',
    },
  };
}

function imCartPayload(w) {
  const items = (w.imCart || []).map((i) => ({ spinId: i.spinId, skuId: i.skuId, productId: 'P1', itemName: 'Amul Taaza Toned Milk', quantity: i.quantity, isInStockAndAvailable: true, mrp: 29, discountedFinalPrice: 27 * i.quantity }));
  if (!items.length) return { success: true, data: { cartAbsent: true, items: [], cartTotalAmount: '0', billBreakdown: { lineItems: [], toPay: { label: 'To Pay', value: '₹0' } } } };
  return {
    success: true,
    data: {
      cartId: 'im-1', items, cartTotalAmount: '82.5',
      billBreakdown: {
        lineItems: [{ label: 'Item Total', value: '₹27' }, { label: 'Delivery Fee', value: '₹30' }, { label: 'Handling Fee', value: '₹9' }, { label: 'Small Cart Fee', value: '₹15' }, { label: 'GST', value: '₹1.50' }],
        toPay: { label: 'To Pay', value: '₹82.50' },
      },
    },
  };
}

function defaultTools() {
  return {
    food: {
      get_addresses: () => SWIGGY_ADDRESSES,
      search_menu: (a) => ({ items: MENU_ITEMS, query: a.query, totalItems: MENU_ITEMS.length, hasMore: false }),
      fetch_food_coupons: (a) => ({ success: true, data: COUPONS[a.restaurantId] || { coupon_sections: [], summary: { total_coupons: 0 } } }),
      get_food_cart: (a, w) => swiggyCartPayload(w),
      update_food_cart: (a, w) => {
        w.swiggyCart = { restaurantId: a.restaurantId, restaurantName: a.restaurantName, items: a.cartItems };
        return swiggyCartPayload(w);
      },
      flush_food_cart: (a, w) => {
        w.swiggyCart = null;
        return { success: true, data: { statusCode: 0, statusMessage: 'Cart flushed', success: true } };
      },
      get_restaurant_menu: () => ({ success: true, data: RESTAURANT_MENU }),
      get_food_orders: (a, w) => { w.ordersArgs = a; return { success: true, data: { orders: FOOD_ORDERS } }; },
      get_food_order_details: (a) => ({ success: true, data: { order: ORDER_DETAILS[a.orderId] || { order_items: [] } } }),
    },
    im: {
      get_addresses: () => SWIGGY_ADDRESSES,
      search_products: (a) => (/paneer/i.test(a.query) ? { success: true, data: { nextOffset: '20', products: PANEER_PRODUCTS } } : !/milk/i.test(a.query) ? { success: true, data: { nextOffset: '0', products: [] } } : {
        success: true,
        data: {
          nextOffset: '20',
          products: [{
            displayName: 'Amul Taaza Toned Milk', brand: 'Amul', inStock: true, isAvail: true, productId: 'P1', parentProductId: 'PP1', badges: [{ type: 'offer', text: '₹2 OFF' }],
            variations: [
              { spinId: 'S1', skuId: 'K1', quantityDescription: '500 ml', displayName: 'Amul Taaza Toned Milk', brandName: 'Amul', price: { mrp: 29, offerPrice: 27 }, isInStockAndAvailable: true, imageUrl: 'https://img.example.com/milk.jpg', sla: { value: '10', unit: 'MINS' }, vegClassifier: 'VEG', rating: { value: '4.5', count: '2k' } },
              { spinId: 'S2', skuId: 'K2', quantityDescription: '1 l', displayName: 'Amul Taaza Toned Milk', brandName: 'Amul', price: { mrp: 56, offerPrice: 56 }, isInStockAndAvailable: true },
              { spinId: 'S3', skuId: 'K3', quantityDescription: '6 x 1 l', displayName: 'Amul Taaza (pack)', brandName: 'Amul', price: { mrp: 330, offerPrice: 320 }, isInStockAndAvailable: false },
            ],
          }],
        },
      }),
      get_cart: (a, w) => imCartPayload(w),
      update_cart: (a, w) => {
        w.imCart = a.items;
        return imCartPayload(w);
      },
    },
    dineout: {
      search_restaurants_dineout: () => textResult({
        success: true,
        message: 'ok',
        data: {
          restaurants: [{
            id: 'd1', name: 'Toit', cuisine: ['Brewery', 'Continental'], locality: 'Indiranagar', area: 'Indiranagar', rating: { value: '4.6', count: 12000 }, costForTwo: '₹2,000 for two', distance: '1.2 km',
            offers: [{ offerTitle: 'Flat 20% off on total bill', offerDescription: 'Pre-book required' }], bankOffers: [{ offerTitle: 'Extra 10% off up to ₹500 with HDFC Bank credit cards' }],
            availableDeals: [{ dealTitle: 'Pre-book: 20% off', ticketId: 9 }],
          }],
          latitude: 12.97, longitude: 77.64, total: 1, offset: 0,
        },
      }),
    },
    scenes: {
      search_events: () => textResult({ success: true, data: { suggestions: [{ eventId: 'e1', eventName: 'Zakir Khan Live', location: 'Bengaluru' }] } }),
      get_event_details: () => textResult({ success: true, data: { eventId: 'e1', eventName: 'Zakir Khan Live', venueId: 'v9', venueName: 'Phoenix Marketcity', area: 'Whitefield', formattedAddress: 'Whitefield', venueLat: '12.99', venueLng: '77.69', upcomingDate: 'Sat, 6 Dec', price: '₹999 onwards' } }),
      get_saved_locations: () => ({ success: true, data: { locations: [{ index: 1, id: 'loc-1', addressLine: 'Home, Indiranagar', phoneNumber: '****', addressCategory: 'Home' }] } }),
      discover_events: () => ({
        __raw: {
          content: [{ type: 'text', text: 'Found 1 event near you.\nLocation context: latitude=12.9716, longitude=77.6412' }],
          structuredContent: {
            events: [{ eventId: 'e2', eventName: 'Comedy Night', venueName: 'The Humming Tree', area: 'Indiranagar', date: 'Fri, 5 Dec', price: '₹499' }],
            collectionChips: [{ collectionIdentifier: '12', label: 'Comedy' }],
          },
        },
      }),
    },
    zomato: {
      get_saved_addresses_for_user: () => textResult({ addresses: [{ address_id: 777, location_name: 'Home' }] }),
      get_restaurants_for_keyword: () => ({
        results: [
          { res_id: 101, name: 'Paradise Biryani', rating: 4.4, eta: '30 mins', distance: '2.4 km', res_image: 'https://img.example.com/p.jpg', serviceability_status: 'serviceable' },
          { res_id: 102, name: 'Meghana Foods', rating: 4.5, eta: '35-40 mins', distance: 3.1 },
          { res_id: 103, name: 'Far Away Kitchen', serviceability_status: 'unserviceable' },
          { res_id: 104, name: 'Biryani Zone', rating: '4.0' },
        ],
        postback_params: {},
      }),
      get_menu_items_listing: (a) => ZOMATO_LISTINGS[a.res_id] || { categories: ['Mains'] },
      get_restaurant_menu_by_categories: () => ({ menu_items: [{ variant_id: 'v_600', name: 'Mushroom Biryani Combo', price: 300, variants: [{ variant_id: 'v_601', name: 'Mushroom Biryani Combo', price: 300, discounted_price: 270 }] }] }),
      create_cart: (a, w) => {
        w.zomatoCartArgs = a;
        return ZOMATO_CART;
      },
    },
  };
}

function bodyOf(init) {
  if (typeof init.body !== 'string') return null;
  const ct = String((init.headers && (init.headers['Content-Type'] || init.headers['content-type'])) || '');
  if (/x-www-form-urlencoded/.test(ct)) return Object.fromEntries(new URLSearchParams(init.body));
  try { return JSON.parse(init.body); } catch { return init.body; }
}

function pgFilter(rows, params) {
  let out = rows;
  for (const [k, v] of params) {
    if (['select', 'on_conflict', 'order', 'limit'].includes(k)) continue;
    const dot = v.indexOf('.');
    const op = v.slice(0, dot);
    const val = v.slice(dot + 1);
    out = out.filter((r) => {
      const x = r[k] == null ? '' : String(r[k]);
      if (op === 'eq') return x === val;
      if (op === 'neq') return x !== val;
      if (op === 'gte') return x >= val;
      if (op === 'gt') return x > val;
      if (op === 'lte') return x <= val;
      if (op === 'lt') return x < val;
      if (op === 'is') return val === 'null' ? r[k] == null : String(r[k]) === val;
      if (op === 'in') return val.replace(/^\(|\)$/g, '').split(',').map((s) => s.replace(/^"|"$/g, '')).includes(x);
      throw new Error(`unsupported filter ${op}`);
    });
  }
  return out;
}

function makeWorld(over = {}) {
  const w = {
    db: {
      deal_links: [], deal_clients: [], deal_offers: [], deal_watches: [], deal_alerts: [], deal_user_offers: [], accounts: [],
      profiles: [{ id: 'user-1', telegram_chat_id: '4242', settings: { deals: {} } }, { id: 'user-2', telegram_chat_id: null, settings: {} }],
    },
    seq: 0,
    calls: [],
    problems: [],
    tokens: { swiggy: new Set(['sw-access-1']), zomato: new Set(['zo-access-1']) },
    refresh: { swiggy: { 'sw-refresh-1': { access: 'sw-access-2', refresh: 'sw-refresh-2' } }, zomato: { 'zo-refresh-1': { access: 'zo-access-2', refresh: 'zo-refresh-2' } } },
    authStyle: { swiggy: 'http', zomato: 'rpc' }, // how each server reports an expired token
    sseTools: new Set(['search_menu']),
    tools: defaultTools(),
    registerCount: 0,
    zomatoFormFails: false,
    swiggyCart: null,
    imCart: null,
    llm: null,
    gemini: null,
    t: T0,
    ...over,
  };
  const check = (cond, msg) => { if (!cond) w.problems.push(msg); };

  function rest(u, method, headers, body) {
    check(headers.apikey === ENV.SUPABASE_SERVICE_ROLE_KEY, 'REST call without the service key');
    check(headers.Authorization === `Bearer ${ENV.SUPABASE_SERVICE_ROLE_KEY}`, 'JWT service key should also be the bearer');
    const table = u.pathname.slice('/rest/v1/'.length);
    const rows = w.db[table];
    if (!rows) return jsonRes(404, { code: '42P01', message: `relation "public.${table}" does not exist` });
    const params = [...u.searchParams.entries()];
    if (method === 'GET') {
      let out = pgFilter(rows, params);
      const sel = u.searchParams.get('select');
      if (sel && sel !== '*') out = out.map((r) => Object.fromEntries(sel.split(',').map((k) => [k, r[k] ?? null])));
      const lim = Number(u.searchParams.get('limit'));
      return jsonRes(200, lim ? out.slice(0, lim) : out);
    }
    if (method === 'POST') {
      const keys = (u.searchParams.get('on_conflict') || '').split(',').filter(Boolean);
      for (const row of [].concat(body)) {
        const hit = keys.length ? rows.find((r) => keys.every((k) => String(r[k]) === String(row[k]))) : null;
        if (hit) Object.assign(hit, row);
        else rows.push({ ...(table === 'deal_alerts' ? { id: `alert-${++w.seq}`, read_at: null } : {}), created_at: new Date(w.t).toISOString(), ...row }); // column defaults
      }
      return new Response(null, { status: 201 });
    }
    if (method === 'PATCH') {
      pgFilter(rows, params).forEach((r) => Object.assign(r, body));
      return new Response(null, { status: 204 });
    }
    if (method === 'DELETE') {
      const gone = new Set(pgFilter(rows, params));
      w.db[table] = rows.filter((r) => !gone.has(r));
      return new Response(null, { status: 204 });
    }
    return jsonRes(405, { message: 'unsupported' });
  }

  function mcp(server, rec) {
    const login = server === 'zomato' ? 'zomato' : 'swiggy';
    const msg = rec.body || {};
    Object.assign(rec, { kind: 'mcp', server, method: msg.method, tool: msg.params && msg.params.name, args: msg.params && msg.params.arguments });
    check(/application\/json/.test(rec.headers.Accept) && /text\/event-stream/.test(rec.headers.Accept), 'MCP Accept header must allow JSON and SSE');
    check(rec.headers['Content-Type'] === 'application/json', 'MCP Content-Type');
    const token = String(rec.headers.Authorization || '').replace(/^Bearer /, '');
    if (!w.tokens[login].has(token)) {
      if (w.authStyle[login] === 'rpc') return jsonRes(200, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'Session token expired' } });
      return jsonRes(401, { error: 'unauthorized' });
    }
    if (msg.method === 'initialize') {
      check(msg.params && msg.params.protocolVersion && msg.params.clientInfo, 'initialize params');
      return jsonRes(200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: `fake-${server}`, version: '1.0.0' } } }, server === 'zomato' ? { 'Mcp-Session-Id': 'zo-session-1' } : {});
    }
    if (msg.method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (msg.method !== 'tools/call') return jsonRes(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    if (server === 'zomato' && rec.headers['Mcp-Session-Id'] !== 'zo-session-1') return jsonRes(400, { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Bad Request: No valid session ID provided' } });
    check(rec.headers['MCP-Protocol-Version'] === '2025-06-18', 'MCP-Protocol-Version on tools/call');
    const fn = (w.tools[server] || {})[rec.tool];
    if (!fn) return jsonRes(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `Unknown tool ${rec.tool}` } });
    const out = fn(rec.args || {}, w);
    const result = out && out.__raw ? out.__raw : { content: [{ type: 'text', text: 'A short summary for the model.' }], structuredContent: out };
    const reply = { jsonrpc: '2.0', id: msg.id, result };
    if (w.sseTools.has(rec.tool)) return sseRes([{ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } }, reply]);
    return jsonRes(200, reply);
  }

  w.fetch = async (url, init = {}) => {
    const u = new URL(url);
    const method = init.method || 'GET';
    const headers = init.headers || {};
    const rec = { url, method, headers, body: bodyOf(init) };
    w.calls.push(rec);
    if (url === `${SB}/auth/v1/user`) {
      rec.kind = 'auth';
      const users = { 'tok-1': 'user-1', 'tok-2': 'user-2' };
      const id = users[String(headers.Authorization || '').replace(/^Bearer /, '')];
      check(headers.apikey === 'anon-key', 'auth check uses the anon key');
      return id ? jsonRes(200, { id, email: `${id}@example.com` }) : jsonRes(401, { msg: 'invalid JWT' });
    }
    if (u.origin === SB && u.pathname.startsWith('/rest/v1/')) {
      rec.kind = 'rest';
      return rest(u, method, headers, rec.body);
    }
    const login = u.host === 'mcp.swiggy.com' ? 'swiggy' : u.host === 'mcp-server.zomato.com' ? 'zomato' : null;
    if (login && /\/register$/.test(u.pathname)) {
      rec.kind = 'register';
      w.registerCount++;
      if (w.registerFails) return jsonRes(400, { error: 'invalid_redirect_uri', error_description: 'redirect_uri is not allowed' });
      return jsonRes(201, { client_id: `${login === 'swiggy' ? 'sw' : 'zo'}-client-${w.registerCount}`, redirect_uris: rec.body.redirect_uris, token_endpoint_auth_method: 'none' });
    }
    if (login && /\/token$/.test(u.pathname)) {
      rec.kind = 'token';
      rec.contentType = headers['Content-Type'];
      if (login === 'zomato' && w.zomatoFormFails && /form/.test(rec.contentType)) return jsonRes(400, { error: 'invalid_request', error_description: 'Send JSON' });
      const b = rec.body || {};
      const pre = login === 'swiggy' ? 'sw' : 'zo';
      if (b.grant_type === 'authorization_code') {
        if (b.code !== 'good-code') return jsonRes(400, { error: 'invalid_grant', error_description: 'Authorization code expired' });
        w.tokens[login].add(`${pre}-access-1`);
        return jsonRes(200, { access_token: `${pre}-access-1`, refresh_token: `${pre}-refresh-1`, token_type: 'Bearer', expires_in: 432000, scope: 'mcp:tools' });
      }
      if (b.grant_type === 'refresh_token') {
        const next = w.refresh[login][b.refresh_token];
        if (!next) return jsonRes(400, { error: 'invalid_grant', error_description: 'Refresh token revoked' });
        w.tokens[login].add(next.access);
        return jsonRes(200, { access_token: next.access, refresh_token: next.refresh, token_type: 'Bearer', expires_in: 2592000 });
      }
      return jsonRes(400, { error: 'unsupported_grant_type' });
    }
    if (u.host === 'api.telegram.org') {
      rec.kind = 'telegram';
      return jsonRes(200, { ok: true, result: { message_id: w.calls.length } });
    }
    if (url === 'https://mcp.swiggy.com/auth/logout') {
      rec.kind = 'logout';
      return jsonRes(200, { ok: true });
    }
    if (MCP_URLS[url]) return mcp(MCP_URLS[url], rec);
    if (url.endsWith('/chat/completions')) {
      rec.kind = 'llm';
      const recipe = /grocery list/.test(String(rec.body && rec.body.messages && rec.body.messages[0] && rec.body.messages[0].content));
      return w.llm ? w.llm(rec) : jsonRes(200, { choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(recipe ? RECIPE_REPLY : READ_REPLY) } }] });
    }
    if (url.includes(':generateContent')) {
      rec.kind = 'gemini';
      return w.gemini ? w.gemini(rec) : jsonRes(200, geminiReply());
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };
  w.of = (kind) => w.calls.filter((c) => c.kind === kind);
  w.tool = (name) => w.calls.filter((c) => c.kind === 'mcp' && c.method === 'tools/call' && c.tool === name);
  w.rpc = (server, method) => w.calls.filter((c) => c.kind === 'mcp' && c.server === server && c.method === method);
  w.link = (platform, user = 'user-1') => w.db.deal_links.find((r) => r.user_id === user && r.platform === platform);
  return w;
}

function linkRow(platform, extra = {}) {
  const pre = platform === 'swiggy' ? 'sw' : 'zo';
  return {
    user_id: 'user-1', platform, client_id: `${pre}-client-1`, client_secret: null, access_token: `${pre}-access-1`, refresh_token: `${pre}-refresh-1`,
    expires_at: '2026-12-04T13:00:00.000Z', address_id: null, updated_at: '2026-11-29T12:00:00.000Z', ...extra,
  };
}

function setup({ env = ENV, links = ['swiggy', 'zomato'], world = {} } = {}) {
  const w = makeWorld(world);
  for (const l of links) w.db.deal_links.push(typeof l === 'string' ? linkRow(l) : l);
  const h = createDealsHandler({ fetchImpl: w.fetch, env, now: () => w.t });
  return { w, h };
}

function fakeRes() {
  return {
    statusCode: 200, headers: {}, chunks: [], ended: false,
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    getHeader(k) { return this.headers[k.toLowerCase()]; },
    write(s) { this.chunks.push(String(s)); return true; },
    end(s) { if (s != null) this.chunks.push(String(s)); this.ended = true; },
  };
}

async function call(h, { method = 'POST', token = 'tok-1', body, headers = {}, url = '/api/deals', query } = {}) {
  const res = fakeRes();
  const req = { method, url, body, headers: { host: 'artha.example.com', 'x-forwarded-proto': 'https', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers } };
  if (query) req.query = query;
  await h(req, res);
  ok(res.ended, 'response ended');
  const raw = res.chunks.join('');
  return { status: res.statusCode, json: raw ? JSON.parse(raw) : null, raw, headers: res.headers };
}
const post = (h, body, opts = {}) => call(h, { ...opts, body });
const clean = (w) => eq(w.problems, [], 'protocol problems');
const has = (s, part) => ok(String(s).includes(part), `expected “${part}” in: ${s}`);

const IMAGE = `data:image/jpeg;base64,${'/9j/4AAQSkZJRgABAQ'.repeat(4)}`;

// ---------------------------------------------------------------- tests

const tests = [
  // ---------------------------------------------------------------- status
  { name: 'status: needs a signed-in user', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'status' }, { token: null });
    eq(r.status, 401);
    has(r.json.error, 'sign in');
    eq(w.calls.length, 0, 'no network without a token');
    eq((await post(h, { action: 'status' }, { token: 'expired' })).status, 401);
  } },
  { name: 'status: AI flags and one shared Swiggy login (POST and GET ?status=1)', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const r = await post(h, { action: 'status' });
    eq(r.status, 200);
    eq([r.json.ai, r.json.grounding], [true, true]);
    for (const p of ['swiggy', 'instamart', 'dineout', 'scenes']) eq(r.json.platforms[p], { live: true, enabled: true, connected: true, login: 'swiggy' }, p);
    eq(r.json.platforms.zomato, { live: true, enabled: true, connected: false, login: 'zomato' });
    const g = await call(h, { method: 'GET', url: '/api/deals?status=1' });
    eq(g.status, 200);
    eq(g.json.platforms.swiggy.connected, true);
    ok(!g.raw.includes('sw-access-1') && !g.raw.includes('sw-refresh-1'), 'tokens never leave the server');
    clean(w);
  } },
  { name: 'status: not-approved until the env flag is set, except on loopback origins; not-configured without the service key', fn: async () => {
    const env = { ...ENV, SWIGGY_MCP_ENABLED: '', ZOMATO_MCP_ENABLED: 'false' };
    const { h } = setup({ env, links: [] });
    const r = await post(h, { action: 'status' });
    eq(r.json.platforms.swiggy, { live: true, enabled: false, connected: false, login: 'swiggy', reason: 'not-approved' });
    eq(r.json.platforms.zomato.reason, 'not-approved');
    const local = await post(h, { action: 'status' }, { headers: { host: 'localhost:3000', 'x-forwarded-proto': '' } });
    eq([local.json.platforms.swiggy.enabled, local.json.platforms.zomato.enabled], [true, true]);
    const viaOrigin = await post(h, { action: 'status' }, { headers: { origin: 'http://127.0.0.1:8080' } });
    eq(viaOrigin.json.platforms.dineout.enabled, true);
    const bare = setup({ env: { ...ENV, SUPABASE_SERVICE_ROLE_KEY: '' }, links: [] });
    const nk = await post(bare.h, { action: 'status' });
    eq(nk.json.platforms.swiggy, { live: false, enabled: false, connected: false, login: 'swiggy', reason: 'not-configured' });
    const noAi = setup({ env: { ...ENV, LLM_BASE_URL: 'https://api.openai.com/v1' }, links: [] });
    eq((await post(noAi.h, { action: 'status' })).json.grounding, false, 'grounding needs a Gemini base URL');
  } },

  // ---------------------------------------------------------------- connect / finish / disconnect
  { name: 'connect: registers the client once (DCR) and returns a PKCE authorize URL', fn: async () => {
    const { w, h } = setup({ links: [] });
    const body = { action: 'connect', platform: 'swiggy', redirectUri: `${SITE}/connect/`, codeChallenge: CHALLENGE, state: 'deal-swiggy.k3J9x_2Q' };
    const r = await post(h, body);
    eq(r.status, 200);
    const u = new URL(r.json.url);
    eq(`${u.origin}${u.pathname}`, 'https://mcp.swiggy.com/auth/authorize');
    const q = Object.fromEntries(u.searchParams);
    eq(q, { response_type: 'code', client_id: 'sw-client-1', redirect_uri: `${SITE}/connect/`, code_challenge: CHALLENGE, code_challenge_method: 'S256', state: 'deal-swiggy.k3J9x_2Q', scope: 'mcp:tools' });
    const reg = w.of('register')[0];
    eq(reg.url, 'https://mcp.swiggy.com/auth/register');
    eq([reg.body.redirect_uris, reg.body.token_endpoint_auth_method, reg.body.grant_types], [[`${SITE}/connect/`], 'none', ['authorization_code', 'refresh_token']]);
    eq(w.db.deal_clients.map((c) => [c.platform, c.redirect_uri, c.client_id]), [['swiggy', `${SITE}/connect/`, 'sw-client-1']]);
    await post(h, { ...body, platform: 'instamart', state: 'deal-swiggy.again' });
    const fresh = createDealsHandler({ fetchImpl: w.fetch, env: ENV, now: () => w.t }); // a cold instance reads deal_clients
    const r3 = await post(fresh, body);
    eq(new URL(r3.json.url).searchParams.get('client_id'), 'sw-client-1');
    eq(w.registerCount, 1, 'registered only once per platform + redirect URI');
    const z = await post(h, { ...body, platform: 'zomato', state: 'deal-zomato.x1' });
    eq(new URL(z.json.url).origin + new URL(z.json.url).pathname, 'https://mcp-server.zomato.com/authorize');
    eq(w.registerCount, 2);
    clean(w);
  } },
  { name: 'connect: validates redirect URI, PKCE challenge and approval', fn: async () => {
    const { w, h } = setup({ links: [] });
    const base = { action: 'connect', platform: 'swiggy', redirectUri: `${SITE}/connect/`, codeChallenge: CHALLENGE, state: 'deal-swiggy.abc' };
    eq((await post(h, { ...base, redirectUri: 'https://evil.example.com/connect/' })).status, 400);
    eq((await post(h, { ...base, redirectUri: `${SITE}/elsewhere/` })).status, 400);
    eq((await post(h, { ...base, codeChallenge: 'short' })).status, 400);
    eq((await post(h, { ...base, state: '' })).status, 400);
    eq((await post(h, { ...base, platform: 'ubereats' })).status, 400);
    const loop = await post(h, { ...base, redirectUri: 'http://localhost:5173/connect/' });
    eq(loop.status, 200, 'loopback redirect URIs are allowed for development');
    const locked = setup({ env: { ...ENV, SWIGGY_MCP_ENABLED: '' }, links: [] });
    const r = await post(locked.h, base);
    eq([r.status, r.json.reason], [403, 'not-approved']);
    has(r.json.error, 'approved');
    eq(locked.w.registerCount, 0);
    const devHost = await post(locked.h, { ...base, redirectUri: 'http://localhost:3000/connect/' }, { headers: { host: 'localhost:3000', 'x-forwarded-proto': 'http' } });
    eq(devHost.status, 200, 'a loopback site may always connect');
    w.registerFails = true;
    const rejected = await post(h, { ...base, platform: 'zomato' });
    eq([rejected.status, rejected.json.reason], [502, 'redirect-rejected']);
  } },
  { name: 'finish: exchanges the code (Swiggy JSON body) and stores tokens server-side only', fn: async () => {
    const { w, h } = setup({ links: [] });
    await post(h, { action: 'connect', platform: 'swiggy', redirectUri: `${SITE}/connect/`, codeChallenge: CHALLENGE, state: 'deal-swiggy.s1' });
    const r = await post(h, { action: 'finish', platform: 'swiggy', code: 'good-code', codeVerifier: VERIFIER, redirectUri: `${SITE}/connect/` });
    eq(r.status, 200);
    eq(r.json, { ok: true, platform: 'swiggy' });
    ok(!/sw-access|sw-refresh/.test(r.raw), 'no tokens in the response');
    const tok = w.of('token')[0];
    eq(tok.contentType, 'application/json');
    eq(tok.body, { grant_type: 'authorization_code', code: 'good-code', code_verifier: VERIFIER, redirect_uri: `${SITE}/connect/`, client_id: 'sw-client-1' });
    const row = w.link('swiggy');
    eq([row.access_token, row.refresh_token, row.client_id, row.address_id], ['sw-access-1', 'sw-refresh-1', 'sw-client-1', null]);
    eq(row.expires_at, new Date(T0 + 432000 * 1000).toISOString());
    const s = await post(h, { action: 'status' });
    eq(s.json.platforms.instamart.connected, true);
    const bad = await post(h, { action: 'finish', platform: 'swiggy', code: 'stale-code', codeVerifier: VERIFIER, redirectUri: `${SITE}/connect/` });
    eq(bad.status, 400);
    has(bad.json.error, 'expired');
    eq((await post(h, { action: 'finish', platform: 'swiggy', code: 'good-code', codeVerifier: 'x', redirectUri: `${SITE}/connect/` })).status, 400, 'bad verifier');
    clean(w);
  } },
  { name: 'finish: Zomato uses form encoding and falls back to JSON', fn: async () => {
    const { w, h } = setup({ links: [], world: { zomatoFormFails: true } });
    await post(h, { action: 'connect', platform: 'zomato', redirectUri: `${SITE}/connect/`, codeChallenge: CHALLENGE, state: 'deal-zomato.z1' });
    const r = await post(h, { action: 'finish', platform: 'zomato', code: 'good-code', codeVerifier: VERIFIER, redirectUri: `${SITE}/connect/` });
    eq(r.status, 200);
    eq(w.of('token').map((c) => c.contentType), ['application/x-www-form-urlencoded', 'application/json']);
    eq(w.of('token')[0].body.code_verifier, VERIFIER);
    eq(w.link('zomato').access_token, 'zo-access-1');
    const unknown = await post(h, { action: 'finish', platform: 'zomato', code: 'good-code', codeVerifier: VERIFIER, redirectUri: 'http://localhost:9999/cb' });
    eq(unknown.status, 400, 'no registered client for that redirect URI');
  } },
  { name: 'disconnect: deletes the link and ends the Swiggy session', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'disconnect', platform: 'dineout' });
    eq(r.json, { ok: true });
    eq(w.link('swiggy'), undefined);
    ok(w.link('zomato'), 'zomato untouched');
    eq(w.of('logout')[0].headers.Authorization, 'Bearer sw-access-1');
    eq((await post(h, { action: 'status' })).json.platforms.swiggy.connected, false);
  } },
  { name: 'oauth clients: re-registered after 30 days; a rejected registration is forgotten', fn: async () => {
    const { w, h } = setup({ links: [] });
    const body = { action: 'connect', platform: 'swiggy', redirectUri: `${SITE}/connect/`, codeChallenge: CHALLENGE, state: 'deal-swiggy.t1' };
    await post(h, body);
    w.t = T0 + 31 * 24 * 3600 * 1000;
    const later = await post(h, body);
    eq(new URL(later.json.url).searchParams.get('client_id'), 'sw-client-2');
    eq(w.db.deal_clients.map((c) => [c.client_id, c.created_at]), [['sw-client-2', new Date(w.t).toISOString()]], 'row replaced');
    const real = w.fetch;
    w.fetch = async (url, init) => (/\/auth\/token$/.test(url) ? jsonRes(401, { error: 'invalid_client', error_description: 'Unknown client' }) : real(url, init));
    const h2 = createDealsHandler({ fetchImpl: (u, i) => w.fetch(u, i), env: ENV, now: () => w.t });
    const r = await post(h2, { action: 'finish', platform: 'swiggy', code: 'good-code', codeVerifier: VERIFIER, redirectUri: `${SITE}/connect/` });
    eq(r.status, 400);
    has(r.json.error, 'connect again');
    eq(w.db.deal_clients.length, 0, 'stale registration removed');
  } },
  { name: 'status: missing tables read as not configured', fn: async () => {
    const { w, h } = setup({ links: [] });
    delete w.db.deal_links;
    const r = await post(h, { action: 'status' });
    eq([r.status, r.json.platforms.swiggy.live, r.json.platforms.swiggy.reason], [200, false, 'not-configured']);
    const c = await post(h, { action: 'search', category: 'food', query: 'biryani' });
    eq(c.status, 503);
    has(c.json.error, 'deals-schema.sql');
  } },

  // ---------------------------------------------------------------- search
  { name: 'search food: Swiggy menu + coupons and Zomato dishes → normalised quotes and offers', fn: async () => {
    const { w, h } = setup();
    const r = await post(h, { action: 'search', category: 'food', query: 'mushroom biryani', lat: 12.93, lng: 77.62 });
    eq(r.status, 200);
    eq(r.json.errors, {});
    eq(r.json.searched, ['swiggy', 'zomato']);
    const sw = r.json.quotes.filter((q) => q.platform === 'swiggy');
    eq(sw.length, 2, 'out-of-stock dish dropped');
    const a = sw[0];
    eq([a.id, a.category, a.source, a.title, a.store, a.storeId, a.itemId, a.price, a.rating, a.veg, a.feesExact, a.fees], ['swiggy:rest-42:item-9', 'food', 'live', 'Mushroom Biryani', 'Behrouz Biryani', 'rest-42', 'item-9', 249, 4.3, true, false, null]);
    eq([a.link, a.image, a.capturedAt], ['https://www.swiggy.com/menu/rest-42', 'https://media.example.com/biryani.jpg', '2026-11-29T13:00:00.000Z']);
    eq([sw[1].price, sw[1].cart], [199, { variantsV2: [{ group_id: 'g1', variation_id: 'v-half' }] }], 'default variant price (combination model)');
    const offer = (id) => r.json.offers.find((o) => o.id === id);
    const t = offer('swiggy:TRYNEW');
    eq([t.code, t.kind, t.type, t.value, t.max, t.minOrder, t.newUsersOnly, t.applicable, t.source, t.title], ['TRYNEW', 'coupon', 'percent', 60, 120, 159, true, true, 'live', '60% OFF UPTO ₹120']);
    has(t.terms, 'Valid for new users only');
    has(t.description, 'USE TRYNEW');
    const f = offer('swiggy:FLAT100');
    eq([f.type, f.value, f.minOrder, f.applicable], ['flat', 100, 499, false]);
    const b = offer('swiggy:HDFC10');
    eq([b.kind, b.type, b.value, b.max, b.minOrder, b.card], ['bank', 'percent', 10, 150, 400, { bank: 'HDFC Bank', network: null, type: 'credit', cardName: null }]);
    eq(offer('swiggy:FREEDEL').type, 'free_delivery');
    eq(a.offers.map((o) => o.code), ['TRYNEW', 'FLAT100', 'HDFC10'], 'coupons attached to their restaurant');
    eq(a.offers.map((o) => [o.storeId, o.stacks]), [['rest-42', null], ['rest-42', null], ['rest-42', null]], 'store-specific; stacking left to the engine');
    eq(sw[1].offers.map((o) => o.code), ['FREEDEL']);
    eq(w.tool('fetch_food_coupons').map((c) => c.args), [{ restaurantId: 'rest-42', addressId: 'addr-home' }, { restaurantId: 'rest-7', addressId: 'addr-home' }]);
    eq(w.tool('search_menu')[0].args, { query: 'mushroom biryani', addressId: 'addr-home' });
    eq(w.tool('get_addresses')[0].args, { latitude: 12.93, longitude: 77.62 });
    eq(w.link('swiggy').address_id, 'addr-home', 'default address cached');
    const zo = r.json.quotes.filter((q) => q.platform === 'zomato');
    eq(zo.map((q) => q.storeId), ['101', '102', '104'], 'unserviceable restaurant dropped');
    eq([zo[0].id, zo[0].title, zo[0].itemId, zo[0].price, zo[0].mrp, zo[0].veg, zo[0].eta, zo[0].distanceKm], ['zomato:101:v_501', 'Mushroom Biryani', 'v_501', 259, 280, true, '30 mins', 2.4]);
    eq([zo[1].title, zo[1].itemId, zo[1].price, zo[1].mrp], ['Mushroom Biryani Combo', 'v_601', 270, 300], 'item_mappings → category lookup');
    eq(w.tool('get_restaurant_menu_by_categories')[0].args, { res_id: 102, categories: ['Biryanis'], address_id: '777' });
    eq([zo[2].price, zo[2].itemId], [null, null]);
    has(zo[2].note, 'exact bill');
    eq(w.tool('get_restaurants_for_keyword')[0].args, { keyword: 'mushroom biryani', address_id: '777' });
    eq(w.link('zomato').address_id, '777');
    clean(w);
  } },
  { name: 'search: MCP handshake once per server (initialize → initialized), SSE replies and session ids', fn: async () => {
    const { w, h } = setup();
    await post(h, { action: 'search', category: 'food', query: 'biryani' });
    const food = w.calls.filter((c) => c.kind === 'mcp' && c.server === 'food');
    eq(food.slice(0, 3).map((c) => c.method), ['initialize', 'notifications/initialized', 'tools/call']);
    ok(food[0].headers['MCP-Protocol-Version'] === undefined, 'initialize goes without a negotiated version');
    eq(food[1].headers['MCP-Protocol-Version'], '2025-06-18');
    eq(w.rpc('zomato', 'notifications/initialized')[0].headers['Mcp-Session-Id'], 'zo-session-1');
    ok(w.rpc('zomato', 'tools/call').every((c) => c.headers['Mcp-Session-Id'] === 'zo-session-1'), 'session id echoed');
    await post(h, { action: 'search', category: 'food', query: 'paneer' });
    eq([w.rpc('food', 'initialize').length, w.rpc('zomato', 'initialize').length], [1, 1], 'handshake cached on a warm instance');
    eq(w.tool('get_addresses').length, 1, 'address resolved once');
    eq(w.tool('search_menu').length, 2);
    clean(w);
  } },
  { name: 'search: groceries (Instamart), dining (Dineout) and events (Scenes)', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const g = await post(h, { action: 'search', category: 'groceries', query: 'milk' });
    eq(g.json.quotes.length, 2, 'out-of-stock pack dropped');
    const m = g.json.quotes[0];
    eq([m.id, m.platform, m.category, m.title, m.store, m.unit, m.price, m.mrp, m.eta, m.veg, m.rating, m.itemId, m.storeId], ['instamart:S1', 'instamart', 'groceries', 'Amul Taaza Toned Milk', 'Instamart', '500 ml', 27, 29, '10 mins', true, 4.5, 'S1', 'P1']);
    eq(m.cart, { skuId: 'K1', spinId: 'S1' });
    eq(g.json.quotes[1].mrp, null, 'no strike-through when MRP = price');
    has(m.link, 'https://www.swiggy.com/instamart/search?query=');
    eq(w.tool('search_products')[0].args, { query: 'milk', addressId: 'addr-home' });
    const saved = w.tools.scenes.get_saved_locations;
    delete w.tools.scenes.get_saved_locations;
    const noLoc = await post(h, { action: 'search', category: 'dining', query: 'brewery' });
    eq(noLoc.json.quotes, []);
    has(noLoc.json.errors.dineout, 'location');
    w.tools.scenes.get_saved_locations = saved;
    const d = await post(h, { action: 'search', category: 'dining', query: 'brewery', lat: 12.97, lng: 77.64 });
    const t = d.json.quotes[0];
    eq([t.id, t.title, t.store, t.price, t.unit, t.rating, t.distanceKm], ['dineout:d1', 'Toit', 'Indiranagar', 2000, 'for two', 4.6, 1.2]);
    eq(t.offers.map((o) => [o.kind, o.type, o.value, o.max, o.appliesTo, o.card && o.card.bank]), [['coupon', 'percent', 20, null, 'bill', null], ['bank', 'percent', 10, 500, 'bill', 'HDFC Bank']]);
    eq(w.tool('search_restaurants_dineout')[0].args, { query: 'brewery', latitude: 12.97, longitude: 77.64, limit: 15 });
    const e = await post(h, { action: 'search', category: 'events', query: 'Zakir Khan', lat: 12.97, lng: 77.64 });
    const ev = e.json.quotes[0];
    eq([ev.id, ev.platform, ev.category, ev.title, ev.store, ev.storeId, ev.itemId, ev.price, ev.unit], ['scenes:e1', 'scenes', 'events', 'Zakir Khan Live', 'Phoenix Marketcity', 'v9', 'e1', 999, 'per ticket']);
    has(ev.note, 'Sat, 6 Dec');
    const none = await post(h, { action: 'search', category: 'food', query: 'dosa', platforms: ['zomato'] });
    eq([none.json.searched, none.json.notConnected, none.json.quotes], [[], ['zomato'], []]);
    const other = await post(h, { action: 'search', category: 'rides', query: 'airport' });
    eq([other.status, other.json.quotes, other.json.searched], [200, [], []], 'no live source for this category');
    eq((await post(h, { action: 'search', category: 'food', query: '  ' })).status, 400);
    clean(w);
  } },
  { name: 'search: without browser location, Dineout and Scenes use the saved Swiggy location', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const d = await post(h, { action: 'search', category: 'dining', query: 'rooftop' });
    eq([d.status, d.json.errors], [200, {}]);
    eq(w.tool('discover_events')[0].args, { addressId: 'loc-1' });
    eq(w.tool('search_restaurants_dineout')[0].args, { query: 'rooftop', latitude: 12.9716, longitude: 77.6412, limit: 15 });
    eq(d.json.quotes[0].id, 'dineout:d1');
    await post(h, { action: 'search', category: 'dining', query: 'buffet' });
    eq([w.tool('get_saved_locations').length, w.tool('discover_events').length], [1, 1], 'coordinates cached on a warm instance');
    const e = await post(h, { action: 'search', category: 'events', query: 'Zakir Khan' });
    eq(w.tool('search_events')[0].args, { query: 'Zakir Khan', addressId: 'loc-1' });
    eq(w.tool('get_event_details')[0].args, { eventId: 'e1' });
    eq(e.json.quotes[0].price, 999);
    w.tools.scenes.search_events = () => textResult({ success: true, data: { suggestions: [] } });
    const g = await post(h, { action: 'search', category: 'events', query: 'comedy', lat: 12.97, lng: 77.64 });
    eq(g.json.quotes.map((q) => [q.id, q.title, q.store, q.price, q.note]), [['scenes:e2', 'Comedy Night', 'The Humming Tree', 499, 'Fri, 5 Dec']], 'genre search falls back to nearby events');
    eq(w.tool('discover_events')[1].args, { latitude: 12.97, longitude: 77.64 });
    clean(w);
  } },
  { name: 'search: one platform failing does not hide the others', fn: async () => {
    const { w, h } = setup();
    w.tools.zomato.get_restaurants_for_keyword = () => ({ success: false, error_message: 'Address not serviceable', error_code: 'E_UNSERVICEABLE' });
    const r = await post(h, { action: 'search', category: 'food', query: 'biryani' });
    eq(r.status, 200);
    ok(r.json.quotes.some((q) => q.platform === 'swiggy'), 'swiggy still answers');
    eq(r.json.errors.zomato, 'Zomato: Address not serviceable');
  } },

  // ---------------------------------------------------------------- quote
  { name: 'quote (Swiggy): a non-empty cart needs confirmation; replaceCart gives the exact bill', fn: async () => {
    const { w, h } = setup({ world: { swiggyCart: { restaurantId: 'rest-1', restaurantName: 'Pizza Hut', items: [{ menu_item_id: 'p1', quantity: 2 }] } } });
    const s = await post(h, { action: 'search', category: 'food', query: 'mushroom biryani' });
    const pick = s.json.quotes[0];
    const first = await post(h, { action: 'quote', platform: 'swiggy', quote: pick });
    eq(first.status, 409);
    eq(first.json.needsConfirm, true);
    eq(first.json.cart, { store: 'Pizza Hut', items: [{ name: 'Margherita', qty: 2 }], total: 467.8 });
    has(first.json.error, 'Pizza Hut');
    eq([w.tool('update_food_cart').length, w.tool('flush_food_cart').length], [0, 0], 'cart untouched without consent');
    const r = await post(h, { action: 'quote', platform: 'swiggy', quote: pick, replaceCart: true });
    eq(r.status, 200);
    const q = r.json.quote;
    eq(w.tool('flush_food_cart').length, 1);
    eq(w.tool('update_food_cart')[0].args, { restaurantId: 'rest-42', cartItems: [{ menu_item_id: 'item-9', quantity: 1, addons: [] }], addressId: 'addr-home', restaurantName: 'Behrouz Biryani' });
    eq([q.id, q.platform, q.price, q.feesExact, q.store], ['swiggy:rest-42:item-9', 'swiggy', 249, true, 'Behrouz Biryani']);
    eq(q.fees, { delivery: 30, packaging: 0, platform: 0, taxes: 24.9, other: 0 });
    eq(q.bill, { itemTotal: 249, discount: 0, total: 303.9, couponApplied: null, freeDelivery: false, deliveryStrikeoff: 50 });
    eq(q.offers.map((o) => o.code), ['TRYNEW', 'FLAT100', 'HDFC10']);
    eq(q.addOns, [{ name: 'Coke', price: 40, itemId: 'd1' }, { name: 'Raita', price: 49, itemId: 'side-1' }, { name: 'Gulab Jamun', price: 79, itemId: 'side-2' }]);
    has(q.note, 'waiting in your cart');
    const again = await post(h, { action: 'quote', platform: 'swiggy', quote: pick });
    eq(again.status, 200, 'the cart already holds exactly this item');
    eq([w.tool('update_food_cart').length, w.tool('flush_food_cart').length], [1, 1]);
    clean(w);
  } },
  { name: 'quote (Swiggy): empty cart goes straight in; variant hints are sent back', fn: async () => {
    const { w, h } = setup();
    const s = await post(h, { action: 'search', category: 'food', query: 'mushroom biryani' });
    const pick = s.json.quotes.find((q) => q.itemId === 'item-11');
    const r = await post(h, { action: 'quote', platform: 'swiggy', quote: pick });
    eq(r.status, 200);
    eq(w.tool('flush_food_cart').length, 0);
    eq(w.tool('update_food_cart')[0].args.cartItems, [{ menu_item_id: 'item-11', quantity: 1, addons: [], variantsV2: [{ group_id: 'g1', variation_id: 'v-half' }] }]);
    eq([r.json.quote.price, r.json.quote.cart], [199, { variantsV2: [{ group_id: 'g1', variation_id: 'v-half' }] }]);
    eq((await post(h, { action: 'quote', platform: 'swiggy', quote: { title: 'x' } })).status, 400);
    eq((await post(h, { action: 'quote', platform: 'dineout', quote: pick })).status, 400);
    const nolink = setup({ links: ['zomato'] });
    const r2 = await post(nolink.h, { action: 'quote', platform: 'swiggy', quote: pick });
    eq([r2.status, r2.json.needsConnect], [409, true]);
  } },
  { name: 'quote (Zomato): create_cart → exact fees from charge_breakdown', fn: async () => {
    const { w, h } = setup();
    const s = await post(h, { action: 'search', category: 'food', query: 'mushroom biryani' });
    const pick = s.json.quotes.find((q) => q.id === 'zomato:101:v_501');
    const r = await post(h, { action: 'quote', platform: 'zomato', quote: pick });
    eq(r.status, 200);
    eq(w.zomatoCartArgs, { res_id: 101, address_id: '777', items: [{ variant_id: 'v_501', quantity: 1, add_ons: null }], payment_type: 'upi' });
    const q = r.json.quote;
    eq([q.price, q.feesExact, q.bill], [259, true, { itemTotal: 259, discount: 0, total: 312.95 }]);
    eq(q.fees, { delivery: 25, packaging: 10, platform: 10, taxes: 8.95, other: 0 });
    eq(q.offers.map((o) => [o.code, o.type, o.value, o.max, o.minOrder]), [['ZOMATO50', 'percent', 50, 100, 199]]);
    const restaurantOnly = s.json.quotes.find((x) => x.id === 'zomato:104');
    eq((await post(h, { action: 'quote', platform: 'zomato', quote: restaurantOnly })).status, 400, 'needs a dish');
    clean(w);
  } },
  { name: 'quote (Instamart): replaces nothing without consent and reads the bill breakdown', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const s = await post(h, { action: 'search', category: 'groceries', query: 'milk' });
    const r = await post(h, { action: 'quote', platform: 'instamart', quote: s.json.quotes[0] });
    eq(r.status, 200);
    eq(w.tool('update_cart')[0].args, { selectedAddressId: 'addr-home', items: [{ skuId: 'K1', spinId: 'S1', quantity: 1 }] });
    const q = r.json.quote;
    eq([q.price, q.feesExact, q.fees, q.bill.total], [27, true, { delivery: 30, packaging: 0, platform: 9, taxes: 1.5, other: 15 }, 82.5]);
    const other = await post(h, { action: 'quote', platform: 'instamart', quote: s.json.quotes[1] });
    eq([other.status, other.json.needsConfirm], [409, true]);
    eq(w.tool('update_cart').length, 1);
    clean(w);
  } },

  // ---------------------------------------------------------------- token refresh
  { name: 'tokens: 401 → one refresh (rotated tokens saved) → retry succeeds', fn: async () => {
    const { w, h } = setup({ links: [linkRow('swiggy', { access_token: 'sw-old', address_id: 'addr-home' })] });
    const r = await post(h, { action: 'search', category: 'food', query: 'biryani' });
    eq(r.status, 200);
    eq(r.json.errors, {});
    ok(r.json.quotes.length > 0, 'quotes after refresh');
    const refreshes = w.of('token');
    eq(refreshes.length, 1, 'refreshed exactly once');
    eq([refreshes[0].contentType, refreshes[0].body], ['application/json', { grant_type: 'refresh_token', refresh_token: 'sw-refresh-1', client_id: 'sw-client-1' }]);
    const row = w.link('swiggy');
    eq([row.access_token, row.refresh_token, row.expires_at], ['sw-access-2', 'sw-refresh-2', new Date(T0 + 2592000 * 1000).toISOString()]);
    clean(w);
  } },
  { name: 'tokens: JSON-RPC -32001 also refreshes; a revoked refresh token unlinks the account', fn: async () => {
    const { w, h } = setup({ links: [linkRow('zomato', { access_token: 'zo-old', address_id: '777' })] });
    const r = await post(h, { action: 'search', category: 'food', query: 'biryani' });
    eq(r.json.errors, {});
    eq(w.link('zomato').access_token, 'zo-access-2');
    eq(w.of('token')[0].contentType, 'application/x-www-form-urlencoded');
    const dead = setup({ links: [linkRow('swiggy', { access_token: 'sw-old', refresh_token: 'sw-revoked' })] });
    const d = await post(dead.h, { action: 'search', category: 'food', query: 'biryani' });
    has(d.json.errors.swiggy, 'connect Swiggy again');
    eq(dead.w.link('swiggy'), undefined, 'dead link removed');
    const expiring = setup({ links: [linkRow('swiggy', { access_token: 'sw-old', expires_at: '2026-11-29T12:59:30.000Z', address_id: 'addr-home' })] });
    await post(expiring.h, { action: 'search', category: 'food', query: 'biryani' });
    eq(expiring.w.calls.filter((c) => c.kind === 'mcp' && c.headers.Authorization === 'Bearer sw-old').length, 0, 'refreshed before calling when about to expire');
  } },

  // ---------------------------------------------------------------- read (AI vision)
  { name: 'read: screenshot → shared quote with exact cart fees and clamped numbers', fn: async () => {
    const { w, h } = setup({ links: [] });
    const r = await post(h, { action: 'read', image: IMAGE, platform: 'zomato', category: 'food' });
    eq(r.status, 200);
    const req = w.of('llm')[0];
    eq(req.url, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    eq(req.headers.Authorization, 'Bearer llm-key');
    eq([req.body.model, req.body.response_format], ['gemini-2.5-flash', { type: 'json_object' }]);
    eq(req.body.messages[0].role, 'system');
    has(req.body.messages[0].content, 'JSON only');
    eq(req.body.messages[1].content[1], { type: 'image_url', image_url: { url: IMAGE } });
    has(req.body.messages[1].content[0].text, 'Platform hint: zomato');
    eq(r.json.kind, 'cart');
    const [cart, glitch] = r.json.quotes;
    eq([cart.platform, cart.category, cart.source, cart.title, cart.store, cart.price, cart.feesExact], ['zomato', 'food', 'shared', 'Paneer Tikka + 1 more', 'Punjab Grill', 540, true]);
    eq(cart.fees, { delivery: 35, packaging: 20, platform: 10, taxes: 28.5, other: 0 });
    eq(cart.bill, { itemTotal: 540, total: 583.5, discount: 50 });
    eq([glitch.price, glitch.qty, glitch.fees], [null, 99, null], 'absurd numbers clamped / dropped');
    eq(r.json.offers.length, 2, 'offer without a title dropped');
    const [coupon, wallet] = r.json.offers;
    eq([coupon.source, coupon.code, coupon.type, coupon.value, coupon.max, coupon.minOrder, coupon.platform], ['shared', 'ZOMATO', 'percent', 60, 120, 159, 'zomato']);
    eq([wallet.kind, wallet.type, wallet.value, wallet.payment], ['wallet', 'cashback_flat', 75, 'wallet:amazonpay']);
  } },
  { name: 'read: text input, size caps and configuration errors', fn: async () => {
    const { w, h } = setup({ links: [] });
    const t = await post(h, { action: 'read', text: 'Use code SAVE50 for 50% off up to ₹100 on Swiggy' });
    eq(t.status, 200);
    const msg = w.of('llm')[0].body.messages[1].content;
    eq(typeof msg, 'string');
    has(msg, 'SAVE50');
    eq((await post(h, { action: 'read' })).status, 400);
    eq((await post(h, { action: 'read', image: 'data:text/html;base64,PGh0bWw+' })).status, 400);
    const big = `data:image/jpeg;base64,${'A'.repeat(MAX_IMAGE_CHARS)}`;
    const r = await post(h, { action: 'read', image: big });
    eq(r.status, 413);
    eq(w.of('llm').length, 1, 'oversized image never reaches the AI');
    const longText = await post(h, { action: 'read', text: 'x'.repeat(30000) });
    eq(longText.status, 200);
    ok(w.of('llm')[1].body.messages[1].content.length < 20300, 'text capped at 20k characters');
    const noKey = setup({ env: { ...ENV, LLM_API_KEY: '' }, links: [] });
    eq((await post(noKey.h, { action: 'read', text: 'hi' })).status, 503);
    const junk = setup({ links: [], world: { llm: () => jsonRes(200, { choices: [{ message: { content: 'Sorry, I cannot help.' } }] }) } });
    eq((await post(junk.h, { action: 'read', text: 'hi' })).status, 502);
  } },

  // ---------------------------------------------------------------- offers (grounding)
  { name: 'offers: grounded results keep only offers with a verifiable source URL', fn: async () => {
    const { w, h } = setup({ links: [] });
    const cards = [{ id: 'c1', bank: 'HDFC Bank', name: 'Millennia', network: 'Mastercard', type: 'credit', owned: true, last4: '1234' }];
    const r = await post(h, { action: 'offers', platforms: ['swiggy', 'zomato'], cards });
    eq(r.status, 200);
    const g = w.of('gemini')[0];
    eq(g.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
    eq(g.headers['x-goog-api-key'], 'llm-key');
    eq(g.body.tools, [{ google_search: {} }]);
    has(g.body.contents[0].parts[0].text, 'HDFC Bank Millennia Mastercard credit card');
    ok(!g.body.contents[0].parts[0].text.includes('1234'), 'card numbers never sent');
    eq(r.json.offers.map((o) => o.title), ['10% off up to ₹100 on HDFC Bank credit cards', 'Flat ₹75 off with ICICI Bank cards']);
    const [hdfc, icici] = r.json.offers;
    eq([hdfc.source, hdfc.sourceUrl, hdfc.sourceName, hdfc.kind, hdfc.type, hdfc.value, hdfc.max, hdfc.minOrder, hdfc.appliesTo, hdfc.days, hdfc.validUntil], ['ai', 'https://www.hdfcbank.com/personal/offers/swiggy', 'hdfcbank.com', 'bank', 'percent', 10, 100, 299, 'bill', [5, 6], '2026-12-31']);
    eq(hdfc.card, { bank: 'HDFC Bank', network: null, type: 'credit', cardName: null });
    eq([hdfc.stacks, hdfc.verifiedAt], [null, '2026-11-29T13:00:00.000Z']);
    has(g.body.contents[0].parts[0].text, 'stacks: true only if');
    eq([icici.platform, icici.sourceUrl], ['zomato', 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/BBB']);
    eq(r.json.cached, false);
    eq(r.json.refreshedAt, '2026-11-29T13:00:00.000Z');
    eq(r.json.searchSuggestions, { html: '<div class="container">Google Search suggestions</div>', queries: ['swiggy hdfc bank offer', 'zomato icici offer'] });
    eq(w.db.deal_offers.filter((o) => o.source === 'ai').length, 2);
    eq(w.db.deal_offers.filter((o) => o.source === 'run').map((o) => o.id).sort(), ['run:b:hdfc-bank', 'run:p:swiggy', 'run:p:zomato']);
  } },
  { name: 'offers: cached 12 h and shared with other users; refresh after expiry', fn: async () => {
    const { w, h } = setup({ links: [] });
    await post(h, { action: 'offers', platforms: ['swiggy', 'zomato'] });
    const again = await post(h, { action: 'offers', platforms: ['zomato', 'swiggy'] }, { token: 'tok-2' });
    eq(again.status, 200);
    eq(again.json.cached, true);
    eq(again.json.offers.length, 2);
    eq(again.json.searchSuggestions.queries.length, 2, 'search suggestions kept with the cache');
    eq(w.of('gemini').length, 1, 'served from deal_offers');
    const sub = await post(h, { action: 'offers', platforms: ['zomato'] });
    eq(sub.json.offers.map((o) => o.platform), ['zomato']);
    eq(w.of('gemini').length, 1);
    await post(h, { action: 'offers', platforms: ['swiggy'], cards: [{ bank: 'axis' }] });
    eq(w.of('gemini').length, 2, 'a new bank triggers a focused lookup');
    has(w.of('gemini')[1].body.contents[0].parts[0].text, 'Only look for offers on these cards');
    w.t = T0 + 13 * 3600 * 1000;
    const later = await post(h, { action: 'offers', platforms: ['swiggy'] });
    eq([later.json.cached, w.of('gemini').length], [false, 3]);
  } },
  { name: 'offers: needs a Gemini key; failures fall back to the cache', fn: async () => {
    const { h } = setup({ env: { ...ENV, LLM_BASE_URL: 'https://api.groq.com/openai/v1' }, links: [] });
    const r = await post(h, { action: 'offers', platforms: ['swiggy'] });
    eq([r.status, r.json.grounding], [503, false]);
    has(r.json.error, 'Gemini');
    const ok1 = setup({ env: { ...ENV, LLM_BASE_URL: 'https://generativelanguage.googleapis.com/v1beta/openai/', LLM_MODEL: 'models/gemini-2.5-pro' }, links: [] });
    await post(ok1.h, { action: 'offers', platforms: ['swiggy'] });
    has(ok1.w.of('gemini')[0].url, '/models/gemini-2.5-pro:generateContent');
    eq((await post(ok1.h, { action: 'offers', platforms: [] })).status, 400);
    const flaky = setup({ links: [] });
    await post(flaky.h, { action: 'offers', platforms: ['swiggy'] });
    flaky.w.t = T0 + 13 * 3600 * 1000;
    flaky.w.gemini = () => jsonRes(500, { error: { code: 500, message: 'Internal error' } });
    const stale = await post(flaky.h, { action: 'offers', platforms: ['swiggy'] });
    eq(stale.status, 502, 'nothing fresh to fall back to');
    const fresh = setup({ links: [], world: { gemini: () => jsonRes(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(GEMINI_OFFERS) }] } }] }) } });
    const ungrounded = await post(fresh.h, { action: 'offers', platforms: ['swiggy'] });
    eq([ungrounded.status, ungrounded.json.offers], [200, []], 'no grounding metadata → no verifiable offers');
  } },

  // ---------------------------------------------------------------- cron
  { name: 'cron: needs CRON_SECRET; refreshes the default platforms and cleans old rows', fn: async () => {
    const { w, h } = setup({ links: [] });
    w.db.deal_offers.push({ id: 'ai:swiggy:old', platform: 'swiggy', offer: {}, source: 'ai', source_url: 'https://x.example.com', refreshed_at: '2026-11-01T00:00:00.000Z' });
    eq((await call(h, { method: 'GET', url: '/api/deals?cron=1', token: null })).status, 401);
    eq((await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'tok-1' })).status, 401);
    eq(w.of('gemini').length, 0);
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(r.status, 200);
    eq(r.json.ok, true);
    eq(r.json.refreshed.slice().sort(), DEFAULT_OFFER_PLATFORMS.slice().sort());
    eq(w.of('gemini').length, Math.ceil(DEFAULT_OFFER_PLATFORMS.length / 4));
    eq(r.json.offers, 2);
    ok(!w.db.deal_offers.some((o) => o.id === 'ai:swiggy:old'), 'week-old offers removed');
    ok(DEFAULT_OFFER_PLATFORMS.every((p) => w.db.deal_offers.some((o) => o.id === `run:p:${p}`)), 'run markers for every platform');
    const withQuery = await call(h, { method: 'GET', url: '/api/deals', query: { cron: '1' }, token: 'cron-secret' });
    eq(withQuery.status, 200, 'Vercel req.query works too');
    const off = setup({ env: { ...ENV, CRON_SECRET: '' }, links: [] });
    eq((await call(off.h, { method: 'GET', url: '/api/deals?cron=1', token: 'anything' })).status, 503);
  } },

  // ---------------------------------------------------------------- misc
  { name: 'requests: methods, unknown actions, rate limits', fn: async () => {
    const { h, w } = setup({ links: [] });
    eq((await call(h, { method: 'PUT', body: {} })).status, 405);
    eq((await call(h, { method: 'GET' })).status, 400);
    eq((await post(h, { action: 'teleport' })).status, 400);
    eq((await post(h, 'not json{')).status, 400);
    for (let i = 0; i < 10; i++) eq((await post(h, { action: 'read' })).status, 400, `read ${i + 1}`);
    const blocked = await post(h, { action: 'read' });
    eq(blocked.status, 429);
    ok(Number(blocked.headers['retry-after']) > 0, 'Retry-After');
    eq((await post(h, { action: 'read' }, { token: 'tok-2' })).status, 400, 'per-user limit');
    eq((await post(h, { action: 'status' })).status, 200, 'other buckets unaffected');
    w.t += 11 * 60 * 1000;
    eq((await post(h, { action: 'read' })).status, 400, 'window slid');
  } },
  { name: 'helpers: offer text parsing', fn: async () => {
    const p = (s) => { const o = parseOfferText(s); return [o.type, o.value, o.max, o.minOrder]; };
    eq(p('60% OFF UPTO ₹120'), ['percent', 60, 120, null]);
    eq(p('FLAT ₹100 OFF | ABOVE ₹499'), ['flat', 100, null, 499]);
    eq(p('₹125 OFF on orders above Rs. 1,299'), ['flat', 125, null, 1299]);
    eq(p('ABOVE ₹299'), [null, null, null, 299]);
    eq(p('Get 10% cashback up to ₹150'), ['cashback_percent', 10, 150, null]);
    eq(p('Flat ₹50 cashback'), ['cashback_flat', 50, null, null]);
    eq(p('Free delivery on orders above ₹199'), ['free_delivery', null, null, 199]);
    eq(p('Items at ₹99'), [null, null, null, null]);
    const card = parseOfferText('10% Instant Discount on ICICI Bank Credit Cards, min txn ₹2,000, max ₹1,500');
    eq([card.kind, card.card, card.minOrder, card.max], ['bank', { bank: 'ICICI Bank', network: null, type: 'credit', cardName: null }, 2000, 1500]);
    eq(parseOfferText('₹30 cashback on Paytm UPI').payment, 'wallet:paytm');
    eq(parseOfferText('Pay via UPI, get ₹20 off').payment, 'upi');
    eq(parseOfferText('Extra 10% off for Swiggy One members').membership, 'swiggy_one');
    eq(parseOfferText('50% off on your first order').newUsersOnly, true);
    eq(parseOfferText('RuPay credit card offer: 5% off').card, { bank: null, network: 'RuPay', type: 'credit', cardName: null });
    eq([parseOfferText('Can be clubbed with restaurant coupons').stacks, parseOfferText('Cannot be clubbed with any other offer').stacks, parseOfferText('Flat ₹50 off').stacks], [true, false, null], 'stacks only when the wording says so');
  } },
  { name: 'helpers: MCP transport parsing and tool results', fn: async () => {
    const sse = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\n\nid: 2\ndata: {"jsonrpc":"2.0",\ndata: "id":7,"result":{"ok":true}}\n\n';
    eq(parseSseMessages(sse).length, 2, 'multi-line data joined');
    eq(parseRpcBody(sse, 'text/event-stream', 7), { jsonrpc: '2.0', id: 7, result: { ok: true } });
    eq(parseRpcBody('{"jsonrpc":"2.0","id":3,"result":{}}', 'application/json', 3).id, 3);
    eq(readToolData({ structuredContent: { success: true, data: { a: 1 }, extra: 2 } }), { extra: 2, a: 1 });
    eq(readToolData({ content: [{ type: 'text', text: '{"success":true,"data":{"b":1},"latitude":12.9}' }] }), { latitude: 12.9, b: 1 });
    eq(readToolData({ structuredContent: { result: { c: 3 } } }), { c: 3 }, 'FastMCP result wrapper');
    let err = null;
    try { readToolData({ isError: true, content: [{ type: 'text', text: 'Restaurant is closed' }] }); } catch (e) { err = e; }
    eq([err && err.kind, err && err.message], ['tool', 'Restaurant is closed']);
    err = null;
    try { readToolData({ structuredContent: { success: false, error: { message: 'Invalid addressId' } } }); } catch (e) { err = e; }
    eq(err && err.message, 'Invalid addressId');
    err = null;
    try { readToolData({ content: [{ type: 'text', text: 'Found 3 restaurants near you' }] }); } catch (e) { err = e; }
    ok(err && err.kind === 'tool', 'prose is not data');
    eq(scrub('Bad token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijkl here'), 'Bad token [token] here');
  } },
  { name: 'helpers: redirect URIs, grounding config, sources, JSON extraction, dish matching', fn: async () => {
    eq(checkRedirectUri(`${SITE}/connect/`, SITE), `${SITE}/connect/`);
    eq(checkRedirectUri('http://127.0.0.1:8790/callback', SITE), 'http://127.0.0.1:8790/callback');
    for (const bad of [`${SITE}/connect/?x=1`, `${SITE}/connect/#a`, 'https://evil.example/connect/', 'javascript:alert(1)', '']) {
      let threw = false;
      try { checkRedirectUri(bad, SITE); } catch { threw = true; }
      ok(threw, `rejects ${bad}`);
    }
    eq(groundingConfig({ LLM_API_KEY: 'k' }), { ok: true, key: 'k', model: 'gemini-2.5-flash' });
    eq(groundingConfig({ LLM_API_KEY: 'k', LLM_BASE_URL: 'https://openrouter.ai/api/v1' }).ok, false);
    eq(groundingConfig({}).ok, false);
    const offers = [{ id: 'a', title: 'Deal A', platform: 'amazon', card: null, sourceUrl: null }, { id: 'b', title: 'Deal B', platform: 'zomato', card: null, sourceUrl: 'https://zomato.com/x' }];
    eq(attachSources(offers, {}), [], 'nothing without grounding');
    const out = attachSources(offers, { groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/r/1', title: 'amazon.in' } }] });
    eq(out.map((o) => [o.id, o.sourceUrl, o.sourceName]), [['a', 'https://vertexaisearch.cloud.google.com/r/1', 'amazon.in']]);
    eq(extractJson('Sure!\n```json\n{"offers":[]}\n```'), { offers: [] });
    eq(extractJson('noise {"a":1} noise'), { a: 1 });
    eq(extractJson('nothing here'), null);
    eq([matchScore('mushroom biryani', 'Mushroom Dum Biryani'), matchScore('mushroom biryani', 'Chicken Biryani'), matchScore('momo', 'Veg Momos')], [1, 0.5, 1]);
    eq(zomatoMenuMatch({ menu_items: [{ variant_id: 'v1', name: 'Chicken Biryani', price: 300 }] }, 'mushroom biryani'), null, 'different dish is not a match');
    has(offersPrompt({ platforms: ['swiggy'], today: '2026-11-29' }), 'JSON only');
    const bill = swiggyCartBill({ data: { pricing: { item_total: 300, delivery_charge: 0, taxes_and_charges: 30, to_pay: 250 }, offers: { coupon_applied: 'SAVE80', coupon_discount: 80 }, items: [{ menu_item_id: 'x', quantity: 1, final_price: 300 }] } });
    eq([bill.discount, bill.couponApplied, bill.fees.other], [80, 'SAVE80', 0]);
    const shared = cleanSharedRead({ platform: 'Swiggy Instamart', kind: 'listing', quotes: [{ title: 'Amul Milk 500 ml', price: 27, unit: '500 ml' }] }, { capturedAt: '2026-11-29T13:00:00.000Z' });
    eq([shared.platform, shared.quotes[0].platform, shared.quotes[0].feesExact, shared.quotes[0].fees], ['instamart', 'instamart', false, null]);
    eq(cleanSharedRead({ platform: 'Tata 1mg' }).platform, 'tata1mg');
    eq(cleanSharedRead({}, { platform: 'blinkit' }).platform, 'blinkit', 'hint used when the AI is unsure');
  } },

  // ---------------------------------------------------------------- basket / recipe / usuals
  { name: 'basket: best Instamart match per item, cheapest packs that cover the quantity', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const r = await post(h, { action: 'basket', items: [{ name: 'Amul milk', qty: 1, unit: 'l' }, { name: 'paneer', qty: 400, unit: 'g' }, { name: 'eggs', qty: 12, unit: 'pcs' }] });
    eq(r.status, 200);
    eq(r.json.errors, {});
    const [milk, paneer, eggs] = r.json.lines;
    eq([milk.name, milk.platform, milk.quote.id, milk.quote.qty, milk.quote.price, milk.quote.unitPrice, milk.quote.mrp, milk.note], ['Amul milk', 'instamart', 'instamart:S1', 2, 54, 27, 58, '2 × 500 ml'], 'two 500 ml packs beat one 1 l pack');
    eq([paneer.quote.title, paneer.quote.qty, paneer.quote.price, paneer.quote.unit, paneer.quote.cart, paneer.note], ['Amul Malai Paneer', 2, 180, '200 g', { skuId: 'K21', spinId: 'S21' }, '2 × 200 g'], 'best match first, not the cheaper ready mix');
    eq([eggs.quote, eggs.note], [null, 'Not found on Instamart']);
    eq(w.tool('search_products').map((c) => c.args), [{ query: 'Amul milk', addressId: 'addr-home' }, { query: 'paneer', addressId: 'addr-home' }, { query: 'eggs', addressId: 'addr-home' }]);
    has(milk.quote.link, 'instamart/search?query=Amul%20milk');
    const other = await post(h, { action: 'basket', items: [{ name: 'milk' }], platforms: ['blinkit'] });
    eq(other.json.lines, []);
    has(other.json.errors.blinkit, 'screenshot');
    eq((await post(h, { action: 'basket', items: [] })).status, 400);
    const off = setup({ links: ['zomato'] });
    const n = await post(off.h, { action: 'basket', items: [{ name: 'milk', qty: 1 }] });
    eq([n.status, n.json.lines[0].quote, n.json.lines[0].note], [200, null, 'Not connected']);
    has(n.json.errors.instamart, 'Connect Swiggy');
    clean(w);
  } },
  { name: 'recipe: AI shopping list, validated (units, duplicates, pantry staples)', fn: async () => {
    const { w, h } = setup({ links: [] });
    const r = await post(h, { action: 'recipe', text: 'Paneer butter masala for 3 people' });
    eq(r.status, 200);
    const req = w.of('llm')[0];
    eq([req.body.messages[0].content, req.body.response_format], [RECIPE_PROMPT, { type: 'json_object' }]);
    has(req.body.messages[1].content, 'Paneer butter masala for 3 people');
    eq([r.json.title, r.json.servings, r.json.items.length], ['Paneer butter masala', 3, 6]);
    eq(r.json.items.map((i) => [i.name, i.qty, i.unit, i.pantry]), [['Paneer', 400, 'g', false], ['Tomato', 0.5, 'kg', false], ['Fresh cream', 1, 'pack', false], ['Butter', 100, 'g', false], ['Salt', 1, 'pcs', true], ['Kasuri methi', 1, 'tbsp', false]]);
    eq(r.json.items[4].note, 'Pantry staple — skip if you have it');
    eq((await post(h, { action: 'recipe', text: ' ' })).status, 400);
    const noKey = setup({ env: { ...ENV, LLM_API_KEY: '' }, links: [] });
    eq((await post(noKey.h, { action: 'recipe', text: 'dal makhani' })).status, 503);
    const empty = setup({ links: [], world: { llm: () => jsonRes(200, { choices: [{ message: { content: '{"title":"x","items":[]}' } }] }) } });
    eq((await post(empty.h, { action: 'recipe', text: 'dal makhani' })).status, 502);
    eq(cleanRecipe({ items: Array.from({ length: 40 }, (_, i) => ({ name: `Item ${i}`, qty: 1, unit: 'kg' })) }).items.length, 25, 'at most 25 items');
  } },
  { name: 'usuals: repeat Swiggy dishes with the price paid last time', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    const r = await post(h, { action: 'usuals' });
    eq(r.status, 200);
    eq(w.ordersArgs, { addressId: 'addr-home', orderCount: 15 });
    const [top, raita, dosa] = r.json.usuals;
    eq([top.title, top.store, top.storeId, top.platform, top.count, top.lastOrderedAt, top.price, top.itemId, top.query], ['Mushroom Biryani', 'Behrouz Biryani', 'rest-42', 'swiggy', 2, '2026-11-25T14:00:00.000Z', 249, 'item-9', 'Mushroom Biryani']);
    eq([raita.title, raita.count, raita.price], ['Raita', 1, 49]);
    eq([dosa.title, dosa.store, dosa.qty, dosa.price], ['Masala Dosa', 'Dosa Corner', 2, 90], 'price per plate');
    eq(r.json.usuals.some((u) => u.title === 'Paneer Tikka'), false, 'cancelled orders are skipped');
    eq(w.tool('get_food_order_details').map((c) => c.args.orderId).sort(), ['o0', 'o3']);
    ok(!('orderIds' in top), 'internal ids stay on the server');
    const off = setup({ links: ['zomato'] });
    const n = await post(off.h, { action: 'usuals' });
    eq([n.status, n.json.needsConnect], [409, true]);
    clean(w);
  } },

  // ---------------------------------------------------------------- cron: watches, reminders, usual orders
  { name: 'cron: price watch → alert + Telegram when the best final price meets the target; at most once in 3 days', fn: async () => {
    const { w, h } = setup();
    w.db.deal_watches.push(watchRow());
    const cron = () => call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    const r = await cron();
    eq(r.status, 200);
    eq(r.json.jobs.priceWatches, { checked: 1, alerts: 1, skipped: 0 });
    eq(r.json.jobs.usuals, { skipped: 'Runs on Fridays (IST).' });
    eq(w.db.deal_alerts.map((a) => [a.user_id, a.watch_id, a.kind, a.title, a.body, a.link]), [['user-1', 'w1', 'price', 'mushroom biryani: ₹230.95 on Swiggy', 'Biryani Blues · pay ₹230.95 · your target ₹250', 'https://www.swiggy.com/menu/rest-7']]);
    const watch = w.db.deal_watches[0];
    eq([watch.last_value, watch.last_checked, watch.last_alerted], [230.95, '2026-11-29T13:00:00.000Z', '2026-11-29T13:00:00.000Z']);
    const tg = w.of('telegram');
    eq(tg.length, 1);
    ok(tg[0].url.endsWith('/sendMessage') && tg[0].url.includes('/bottg-token/'), 'Telegram Bot API');
    eq(tg[0].body.chat_id, '4242');
    has(tg[0].body.text, 'mushroom biryani: ₹230.95 on Swiggy');
    ok(!JSON.stringify(r.json).includes('tg-token') && !JSON.stringify(w.db.deal_alerts).includes('tg-token'), 'the bot token is never echoed');
    w.t = T0 + 24 * 3600 * 1000;
    const again = await cron();
    eq([again.json.jobs.priceWatches.alerts, w.db.deal_alerts.length, w.of('telegram').length], [0, 1, 1], 'no repeat within 3 days');
    eq(w.db.deal_watches[0].last_checked, new Date(w.t).toISOString());
    w.t = T0 + 3 * 24 * 3600 * 1000;
    eq((await cron()).json.jobs.priceWatches.alerts, 1, 'alerts again after 3 days');
    w.db.deal_watches[0].target = 150;
    w.t = T0 + 7 * 24 * 3600 * 1000;
    const high = await cron();
    eq([high.json.jobs.priceWatches.alerts, w.db.deal_watches[0].last_value], [0, 230.95], 'above target: just recorded');
  } },
  { name: 'cron: grocery watches compare the size asked for (enough packs), with estimated fees', fn: async () => {
    const { w, h } = setup({ links: ['swiggy'] });
    w.db.deal_watches.push(watchRow({ id: 'g1', category: 'groceries', query: 'Amul milk 1 l', target: 120 }));
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(r.json.jobs.priceWatches.alerts, 1);
    eq(w.tool('search_products')[0].args.query, 'Amul milk', 'size removed from the search words');
    eq(w.db.deal_alerts.map((a) => [a.title, a.body]), [['Amul milk 1 l: ₹109 on Swiggy Instamart', 'Instamart · pay ₹109 · your target ₹120']]);
    eq(w.db.deal_watches[0].last_value, 109, '2 × 500 ml (₹54) + estimated delivery, handling and small-cart fees');
  } },
  { name: 'cron: offer watch alerts on new matching offers since the last check', fn: async () => {
    const { w, h } = setup({ links: [] });
    w.db.deal_watches.push(watchRow({ id: 'w2', kind: 'offer', category: null, query: null, platform: 'swiggy', target: null, bank: 'hdfc', last_checked: new Date(T0 - 2 * 24 * 3600 * 1000).toISOString() }));
    w.db.deal_watches.push(watchRow({ id: 'w3', kind: 'offer', category: null, query: null, platform: 'zomato', target: null, bank: 'Axis Bank', last_checked: new Date(T0 - 2 * 24 * 3600 * 1000).toISOString() }));
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(r.json.jobs.offerWatches, { checked: 2, alerts: 1 });
    eq(w.db.deal_alerts.map((a) => [a.watch_id, a.kind, a.title, a.body, a.link]), [['w2', 'offer', '1 new offer on Swiggy for HDFC Bank', '10% off up to ₹100 on HDFC Bank credit cards', 'https://www.hdfcbank.com/personal/offers/swiggy']]);
    eq([w.db.deal_watches[0].last_value, w.db.deal_watches[1].last_value], [1, 0]);
    const again = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq([again.json.jobs.offerWatches.alerts, w.db.deal_alerts.length], [0, 1], 'nothing new since the last check');
  } },
  { name: 'cron: coupons expiring within 2 days are reminded once', fn: async () => {
    const { w, h } = setup({ links: [] });
    const coupon = (id, validUntil, extra = {}) => ({
      user_id: 'user-1', id, source: 'sms', sender: 'SWIGGY', valid_until: validUntil, reminded_at: null, created_at: '2026-11-26T06:00:00.000Z',
      offer: { id, platform: 'swiggy', title: 'Flat 50% off up to ₹100', code: id.split(':')[2], type: 'percent', value: 50, max: 100, validUntil, source: 'sms' }, ...extra,
    });
    w.db.deal_user_offers.push(coupon('sms:swiggy:TRY50', '2026-11-30'), coupon('sms:swiggy:LATER', '2026-12-10'), coupon('sms:swiggy:GONE', '2026-11-28'), coupon('sms:swiggy:DONE', '2026-11-29', { reminded_at: '2026-11-28T03:00:00.000Z' }));
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(r.json.jobs.reminders, { reminded: 1 });
    eq(w.db.deal_alerts.map((a) => [a.kind, a.title, a.body]), [['coupon', 'Swiggy code TRY50 expires tomorrow', 'Flat 50% off up to ₹100']]);
    eq(w.db.deal_user_offers.find((c) => c.id === 'sms:swiggy:TRY50').reminded_at, '2026-11-29T13:00:00.000Z');
    has(w.of('telegram')[0].body.text, 'Swiggy code TRY50 expires tomorrow');
    await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(w.db.deal_alerts.length, 1, 'reminded once');
  } },
  { name: 'cron: on Fridays usual orders are re-priced; ₹30+ cheaper elsewhere → one alert', fn: async () => {
    const { w, h } = setup();
    w.db.profiles[0].settings = { deals: { usuals: [{ id: 'u1', category: 'food', query: 'mushroom biryani', store: 'Behrouz Biryani', platform: 'swiggy' }] } };
    w.t = Date.parse('2026-11-27T03:30:00Z'); // Friday, 09:00 IST
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(r.json.jobs.usuals, { users: 1, checked: 1, alerts: 1, skipped: 0 });
    eq(w.db.deal_alerts.map((a) => [a.kind, a.title, a.body, a.link]), [['usual', 'Cheaper than your usual mushroom biryani', 'Biryani Blues on Swiggy: ₹230.95 vs ₹310.45 at Behrouz Biryani — save ₹79.50', 'https://www.swiggy.com/menu/rest-7']]);
    ok(w.tool('get_food_orders').length >= 1, 'repeat dishes from the order history are added');
    await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq(w.db.deal_alerts.length, 1, 'not repeated within 3 days');
  } },
  { name: 'cron: without a Gemini key the watch jobs still run', fn: async () => {
    const { w, h } = setup({ env: { ...ENV, LLM_BASE_URL: 'https://api.openai.com/v1' } });
    w.db.deal_watches.push(watchRow());
    const r = await call(h, { method: 'GET', url: '/api/deals?cron=1', token: 'cron-secret' });
    eq([r.status, r.json.ok, r.json.grounding, r.json.refreshed, r.json.jobs.priceWatches.alerts], [200, true, false, [], 1]);
    has(r.json.errors.grounding, 'Gemini');
    eq(w.of('gemini').length, 0);
  } },
  { name: 'helpers: pack sizes, quantities, order items, repeat dishes', fn: async () => {
    eq([packSize('500 g'), packSize('1.5 l'), packSize('2 x 500 ml'), packSize('200 g x 2'), packSize('Pack of 6'), packSize('1 dozen'), packSize('Large')], [{ amount: 500, dim: 'g' }, { amount: 1500, dim: 'ml' }, { amount: 1000, dim: 'ml' }, { amount: 400, dim: 'g' }, { amount: 6, dim: 'pc' }, { amount: 12, dim: 'pc' }, null]);
    eq([needOf(1, 'kg'), needOf('500 ml'), needOf(3), needOf(2, 'dozen')], [{ amount: 1000, dim: 'g' }, { amount: 500, dim: 'ml' }, { amount: 3, dim: 'pack' }, { amount: 24, dim: 'pc' }]);
    eq(parseOrderedItems('1 x Chicken Biryani, Raita x 2, Gulab Jamun (2 pcs)'), [{ name: 'Chicken Biryani', qty: 1 }, { name: 'Raita', qty: 2 }, { name: 'Gulab Jamun (2 pcs)', qty: 1 }]);
    const dishes = repeatDishes(FOOD_ORDERS);
    eq(dishes.map((d) => [d.title, d.count]), [['Mushroom Biryani', 2], ['Raita', 1], ['Masala Dosa', 1]]);
  } },
];

export default { name: 'deals-api', tests };
