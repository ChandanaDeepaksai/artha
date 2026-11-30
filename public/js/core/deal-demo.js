// Sample Deals results for the demo and the preview (clearly labelled "Sample prices" in the UI).
// Prices are deterministic per query so screenshots and tests are stable.
import { titleCase } from '../lib/format.js';
import { demoPrice as basketDemoPrice } from './basket.js';

const hash = (s) => { let h = 2166136261; for (const ch of String(s || '').toLowerCase()) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return Math.abs(h); };
const r = (n) => Math.round(n);
const fees = (delivery, packaging, platform, taxes, other = 0) => ({ delivery, packaging, platform, taxes, other });
const offer = (platform, title, extra = {}) => ({ id: `demo:${platform}:${title.slice(0, 40)}`, platform, title, source: 'demo', ...extra });

function base(category, query, fallback) {
  const q = String(query || '').trim();
  return { title: titleCase(q || fallback), seed: hash(`${category}:${q || fallback}`) };
}

function quote(o) {
  return {
    qty: 1, unit: null, mrp: null, feesExact: true, offers: [], addOns: [], rating: null, eta: null, distanceKm: null, veg: null, image: null,
    capturedAt: new Date().toISOString(), note: '', source: 'demo', storeId: null, itemId: null, ...o,
  };
}

const FOOD_ADDONS = [{ name: 'Raita', price: 25 }, { name: 'Gulab Jamun (2 pcs)', price: 49 }, { name: 'Coke 250 ml', price: 45 }];

export function demoQuotes(category, query) {
  switch (category) {
    case 'food': {
      const { title, seed } = base('food', query, 'Mushroom Biryani');
      const p = 260 + (seed % 90); // 260–349
      return [
        quote({ id: 'demo:swiggy:behrouz', platform: 'swiggy', category, title, store: 'Behrouz Biryani', price: p, fees: fees(25, 20, 12, r(p * 0.05)),
          rating: 4.3, eta: '35–40 min', veg: true, addOns: FOOD_ADDONS,
          offers: [offer('swiggy', 'TRYNEW · 60% off up to ₹120 on your first order'), offer('swiggy', 'Flat ₹125 off on orders above ₹449'), offer('swiggy', 'Free delivery for Swiggy One members'),
            offer('swiggy', '10% off up to ₹100 on HDFC Bank credit cards on orders above ₹299')] }),
        quote({ id: 'demo:zomato:behrouz', platform: 'zomato', category, title, store: 'Behrouz Biryani', price: p - 10, fees: fees(30, 20, 12, r((p - 10) * 0.05)),
          rating: 4.2, eta: '30–35 min', veg: true, addOns: FOOD_ADDONS, offers: [offer('zomato', 'Flat ₹75 off on orders above ₹299')] }),
        quote({ id: 'demo:zomato:paradise-mini', platform: 'zomato', category, title: `${title} (Mini)`, store: 'Paradise', price: 120, fees: fees(20, 10, 12, 6),
          rating: 4.1, eta: '25–30 min', veg: true, addOns: FOOD_ADDONS, offers: [offer('zomato', 'Flat ₹40 off on orders above ₹140')] }),
        quote({ id: 'demo:swiggy:kilo', platform: 'swiggy', category, title, store: 'Biryani By Kilo', price: p + 70, fees: fees(0, 25, 12, r((p + 70) * 0.05)),
          rating: 4.4, eta: '40–45 min', veg: true, addOns: [{ name: 'Salan', price: 59 }],
          offers: [offer('swiggy', '₹100 off on orders above ₹449')] }),
        quote({ id: 'demo:magicpin:meghana', platform: 'magicpin', category, title, store: 'Meghana Foods', price: p - 25, fees: fees(35, 15, 5, r((p - 25) * 0.05)),
          rating: 4.5, eta: '45–50 min', veg: true, offers: [offer('magicpin', '20% off up to ₹100')] }),
        quote({ id: 'demo:eatsure:behrouz', platform: 'eatsure', category, title, store: 'Behrouz Biryani', price: p, fees: fees(30, 20, 10, r(p * 0.05)),
          rating: 4.3, eta: '35–40 min', veg: true, offers: [offer('eatsure', 'Flat ₹100 off on orders above ₹349')] }),
      ];
    }
    case 'groceries': {
      const { title, seed } = base('groceries', query, 'Amul Taaza Milk 1 L');
      // Typical shelf prices for everyday items (same sample catalogue as the basket), else a stable made-up price.
      const p = basketDemoPrice({ name: String(query || title), qty: 1, unit: null }, 'instamart') || 40 + (seed % 360);
      const mk = (platform, k, extra = {}) => quote({ id: `demo:${platform}`, platform, category, title, store: null, price: r(p * k), unit: '1 pack', eta: extra.eta || '10 min', ...extra });
      return [
        mk('instamart', 1, { fees: fees(p >= 199 ? 0 : 30, 0, 10, 0, p < 99 ? 15 : 0), eta: '12 min', offers: [offer('instamart', 'Flat ₹50 off on orders above ₹499')] }),
        mk('blinkit', 1.02, { fees: fees(p >= 199 ? 0 : 25, 0, 9, 0, p < 99 ? 20 : 0), eta: '9 min', offers: [offer('blinkit', '₹30 off on orders above ₹299')] }),
        mk('zepto', 0.98, { fees: fees(p >= 99 ? 0 : 30, 0, 12, 0), eta: '11 min', offers: [offer('zepto', 'Flat ₹25 off on orders above ₹199')] }),
        mk('bigbasket', 0.95, { fees: fees(p >= 200 ? 0 : 40, 0, 0, 0), eta: 'Tomorrow 7–9 am', offers: [] }),
        mk('amazon_now', 1, { fees: fees(p >= 149 ? 0 : 29, 0, 5, 0), eta: '15 min', offers: [] }),
        mk('flipkart_minutes', 0.99, { fees: fees(p >= 199 ? 0 : 29, 0, 5, 0), eta: '14 min', offers: [offer('flipkart_minutes', '10% off up to ₹50 on orders above ₹249')] }),
      ];
    }
    case 'dining': {
      const { title, seed } = base('dining', query, 'Dinner for 2');
      const p = 1400 + (seed % 900);
      return [
        quote({ id: 'demo:dineout', platform: 'dineout', category, title: `${title} · est. bill for 2`, store: 'Toscano', price: p, fees: fees(0, 0, 0, 0), rating: 4.4,
          offers: [offer('dineout', 'Flat 25% off on the total bill', { appliesTo: 'bill', type: 'percent', value: 25, kind: 'coupon' }), offer('dineout', 'Extra 10% off up to ₹750 with HDFC Bank credit cards', { stacks: true })] }),
        quote({ id: 'demo:district-dining', platform: 'district_dining', category, title: `${title} · est. bill for 2`, store: 'Toscano', price: p, fees: fees(0, 0, 0, 0), rating: 4.4,
          offers: [offer('district_dining', 'Flat 20% off on the total bill', { appliesTo: 'bill', type: 'percent', value: 20, kind: 'coupon' })] }),
        quote({ id: 'demo:eazydiner', platform: 'eazydiner', category, title: `${title} · est. bill for 2`, store: 'Toscano', price: p, fees: fees(0, 0, 0, 0), rating: 4.4,
          offers: [offer('eazydiner', 'Flat 15% off on the total bill', { appliesTo: 'bill', type: 'percent', value: 15, kind: 'coupon' })] }),
      ];
    }
    case 'events': {
      const { title, seed } = base('events', query, 'Movie · 2 tickets');
      const p = 2 * (220 + (seed % 160));
      return [
        quote({ id: 'demo:bms', platform: 'bookmyshow', category, title: `${title} · 2 tickets`, store: 'PVR Orion Mall', price: p, qty: 2, unitPrice: p / 2, fees: fees(0, 0, r(p * 0.11), 0), eta: 'Tonight 7:30 pm',
          offers: [offer('bookmyshow', 'Flat ₹100 off on 2 or more tickets above ₹500'), offer('bookmyshow', 'Buy 1 Get 1 (up to ₹200 off) with ICICI Bank credit cards')] }),
        quote({ id: 'demo:district', platform: 'district', category, title: `${title} · 2 tickets`, store: 'PVR Orion Mall', price: p, qty: 2, unitPrice: p / 2, fees: fees(0, 0, r(p * 0.09), 0), eta: 'Tonight 7:30 pm',
          offers: [offer('district', '₹75 off on orders above ₹399'), offer('district', '50% off on the 2nd ticket (up to ₹150)')] }),
        quote({ id: 'demo:scenes', platform: 'scenes', category, title: `${title} · 2 tickets`, store: 'PVR Orion Mall', price: p + 20, qty: 2, unitPrice: (p + 20) / 2, fees: fees(0, 0, r(p * 0.08), 0), eta: 'Tonight 7:30 pm', offers: [] }),
      ];
    }
    case 'shopping': {
      const { title, seed } = base('shopping', query, 'boAt Airdopes 141');
      const p = 899 + (seed % 2200);
      return [
        quote({ id: 'demo:amazon', platform: 'amazon', category, title, store: 'Amazon', price: p, fees: fees(0, 0, 0, 0), eta: 'Tomorrow', rating: 4.1,
          offers: [offer('amazon', '₹100 off coupon', { type: 'flat', value: 100, kind: 'coupon' }), offer('amazon', '10% instant discount up to ₹750 on HDFC Bank credit cards on orders above ₹1,500')] }),
        quote({ id: 'demo:flipkart', platform: 'flipkart', category, title, store: 'Flipkart', price: r(p * 0.97), fees: fees(0, 0, 7, 0), eta: 'In 2 days', rating: 4.2,
          offers: [offer('flipkart', '10% instant discount up to ₹1,000 on Axis Bank credit cards')] }),
        quote({ id: 'demo:myntra', platform: 'myntra', category, title, store: 'Myntra', price: r(p * 1.04), fees: fees(0, 0, 20, 0), eta: 'In 3 days', offers: [] }),
        quote({ id: 'demo:ajio', platform: 'ajio', category, title, store: 'AJIO', price: r(p * 1.02), fees: fees(0, 0, 0, 0), eta: 'In 4 days', offers: [offer('ajio', 'Flat 10% off up to ₹300')] }),
      ];
    }
    case 'rides': {
      const { title, seed } = base('rides', query, 'Airport');
      const p = 260 + (seed % 400);
      return [
        quote({ id: 'demo:uber', platform: 'uber', category, title: `To ${title} · Uber Go`, store: null, price: p, fees: fees(0, 0, 0, 0), eta: '4 min away', offers: [] }),
        quote({ id: 'demo:ola', platform: 'ola', category, title: `To ${title} · Mini`, store: null, price: r(p * 0.94), fees: fees(0, 0, 0, 0), eta: '6 min away', offers: [offer('ola', '10% off up to ₹50 on your ride')] }),
        quote({ id: 'demo:rapido', platform: 'rapido', category, title: `To ${title} · Cab Economy`, store: null, price: r(p * 0.86), fees: fees(0, 0, 0, 0), eta: '5 min away', offers: [] }),
        quote({ id: 'demo:nammayatri', platform: 'namma_yatri', category, title: `To ${title} · Cab`, store: null, price: r(p * 0.9), fees: fees(0, 0, 0, 0), eta: '7 min away', offers: [] }),
      ];
    }
    case 'medicines': {
      const { title, seed } = base('medicines', query, 'Dolo 650 · strip of 15');
      const p = 30 + (seed % 400);
      return [
        quote({ id: 'demo:1mg', platform: 'tata1mg', category, title, store: null, price: p, fees: fees(p >= 299 ? 0 : 49, 0, 0, 0), eta: 'Today', offers: [offer('tata1mg', 'Flat 15% off on orders above ₹299')] }),
        quote({ id: 'demo:pharmeasy', platform: 'pharmeasy', category, title, store: null, price: r(p * 0.97), fees: fees(p >= 299 ? 0 : 39, 0, 0, 0), eta: 'Tomorrow', offers: [offer('pharmeasy', 'Flat 20% off up to ₹150 on orders above ₹399')] }),
        quote({ id: 'demo:apollo', platform: 'apollo247', category, title, store: null, price: p, fees: fees(p >= 300 ? 0 : 40, 0, 0, 0), eta: 'In 2 hours', offers: [] }),
        quote({ id: 'demo:netmeds', platform: 'netmeds', category, title, store: null, price: r(p * 0.95), fees: fees(p >= 349 ? 0 : 49, 0, 0, 0), eta: 'In 2 days', offers: [offer('netmeds', 'Flat ₹50 off on orders above ₹349')] }),
      ];
    }
    default:
      return [];
  }
}

/**
 * Demo only: a few weeks of sample price history for an item you just searched, so "₹40 below your usual" has
 * something to compare with. rows: today's price rows for ONE item key → older rows (deterministic per item).
 */
export function demoPriceHistory(rows, today) {
  const list = (rows || []).filter((x) => x && Number(x.final) > 0);
  if (!list.length || !/^\d{4}-\d{2}-\d{2}$/.test(String(today || ''))) return [];
  const finals = list.map((x) => Number(x.final)).sort((a, b) => a - b);
  const mid = finals[Math.floor(finals.length / 2)];
  const seed = hash(list[0].item_key);
  const out = [];
  for (let i = 0; i < 6; i++) {
    const daysAgo = 5 + i * 6 + ((seed >> i) % 4);
    const d = new Date(`${today}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() - daysAgo);
    const k = 1.02 + (((seed >> (i * 2)) % 13) / 100); // 2–14% above today's middle price
    const src = list[(seed + i) % list.length];
    out.push({ item_key: src.item_key, category: src.category, platform: src.platform, store: src.store || '', title: src.title, price: Math.round(Number(src.price) * k), final: Math.round(mid * k), source: 'demo', seen_on: d.toISOString().slice(0, 10) });
  }
  return out;
}
