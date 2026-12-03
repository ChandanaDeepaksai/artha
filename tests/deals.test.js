// Deals: offer engine, coupon parsing, add-on suggestions and the platform catalogue.
import { eq, ok } from './assert.js';
import {
  parseOfferText, normalizeOffer, priceQuote, addOnSuggestions, rankQuotes, priceGap, cardMatches, cardsFromAccounts, mergeCards,
  stacksWithCoupon, manualQuote, matchesQuery, etaMinutes, parseValidUntil, describeOffer, DEFAULT_MAX_ADDON,
} from '../public/js/core/deals.js';
import { DEAL_CATEGORIES, DEAL_PLATFORMS, CARD_REWARDS, catalogOffers, platformLink, estimatedFees, normalizeBank } from '../public/js/core/deal-catalog.js';

const TODAY = '2026-11-29';
const fees = (o = {}) => ({ delivery: 30, packaging: 20, platform: 10, taxes: 15, other: 0, ...o });
const swiggyQuote = (o = {}) => ({
  id: 'swiggy:r1:i1', platform: 'swiggy', category: 'food', source: 'live', title: 'Mushroom Biryani', store: 'Behrouz', price: 300, fees: fees(),
  offers: [{ title: '50% OFF UPTO ₹100', description: 'Use code SAVE50NOW on orders above ₹159', platform: 'swiggy', source: 'live' }], ...o,
});
const swiggyCard = (owned = true) => ({ id: 'c-swiggy', bank: 'HDFC Bank', name: 'Swiggy HDFC Bank', type: 'credit', owned });

const tests = [
  { name: 'parseOfferText reads coupon and bank-offer wording', fn() {
    const a = parseOfferText('60% OFF UPTO ₹120 on orders above ₹159');
    eq([a.type, a.value, a.max, a.minOrder, a.kind], ['percent', 60, 120, 159, 'coupon']);
    const b = parseOfferText('FLAT ₹100 OFF ON ORDERS ABOVE ₹399');
    eq([b.type, b.value, b.minOrder], ['flat', 100, 399]);
    const c = parseOfferText('Get 10% off up to ₹100 on HDFC Bank Credit Cards on orders above ₹500');
    eq([c.type, c.value, c.max, c.minOrder, c.kind, c.card.bank, c.card.type], ['percent', 10, 100, 500, 'bank', 'HDFC Bank', 'credit']);
    const d = parseOfferText('₹75 cashback with Amazon Pay');
    eq([d.type, d.value, d.kind, d.payment], ['cashback_flat', 75, 'wallet', 'wallet:amazonpay']);
    const e = parseOfferText('Free delivery on orders above ₹199');
    eq([e.type, e.minOrder, e.kind], ['free_delivery', 199, 'delivery']);
    eq(parseOfferText('TRYNEW · 60% off up to ₹120 on your first order').code, 'TRYNEW');
    ok(parseOfferText('60% off up to ₹120 on your first order').newUsersOnly, 'first order → new users only');
    eq(parseOfferText('Use code HDFC150 to get ₹150 off on ₹999+').code, 'HDFC150');
    eq(parseOfferText('₹150 off on ₹999+').minOrder, 999);
    eq(parseOfferText('Free delivery for Swiggy One members').membership, 'swiggy_one');
    eq(parseOfferText('Buy 1 Get 1 free').type, 'bogo', 'buy-1-get-1 is modelled');
    eq([parseOfferText('50% off on the 2nd ticket').type, parseOfferText('50% off on the 2nd ticket').value, parseOfferText('50% off on the 2nd ticket').nth], ['percent_nth', 50, 2]);
    eq(parseOfferText('Free dessert with every order'), null);
    eq(parseOfferText('Items at ₹99'), null);
    eq(parseOfferText('Up to ₹150 off'), null, 'no rate → not modelled (shown as text)');
    ok(!parseOfferText('FLAT ₹100 OFF').code, 'FLAT is not a coupon code');
  } },
  { name: 'normalizeOffer fills numbers from live coupon text and keeps explicit fields', fn() {
    const o = normalizeOffer({ title: '50% OFF UPTO ₹100', description: 'Use code SAVE50NOW on orders above ₹159', platform: 'swiggy', source: 'live' });
    eq([o.type, o.value, o.max, o.minOrder, o.code, o.platform, o.source, o.id], ['percent', 50, 100, 159, 'SAVE50NOW', 'swiggy', 'live', 'swiggy:SAVE50NOW']);
    const x = normalizeOffer({ id: 'x', title: 'Weekend deal', type: 'flat', value: 40, platform: 'zomato' });
    eq([x.type, x.value, x.kind, x.minOrder], ['flat', 40, 'coupon', null]);
    eq(normalizeOffer({ title: 'Buy 1 Get 1', platform: 'zomato' }).type, 'bogo');
    eq(normalizeOffer({ title: 'Free dessert', platform: 'zomato' }), null);
    eq(normalizeOffer({ title: 'Broken', type: 'percent', value: 140 }), null, 'percent above 100 rejected');
  } },
  { name: 'Your example: ₹120 item, offer above ₹140 → add ₹20 (cap ₹50) and pay less', fn() {
    const quote = {
      id: 'z1', platform: 'zomato', category: 'food', title: 'Veg Fried Rice', store: 'Wok Express', price: 120, fees: fees({ delivery: 20, packaging: 10, taxes: 6 }),
      offers: [{ title: 'Flat ₹30 off on orders above ₹140', platform: 'zomato' }],
      addOns: [{ name: 'Gulab Jamun (2 pcs)', price: 25 }, { name: 'Coke 250 ml', price: 45 }, { name: 'Brownie', price: 90 }],
    };
    const p = priceQuote(quote, { today: TODAY });
    eq([p.items, p.feesTotal, p.bill, p.final], [120, 46, 166, 166]);
    eq(p.locked.map((l) => [l.offer.value, l.gap]), [[30, 20]]);
    const s = addOnSuggestions(quote, p, { today: TODAY });
    eq(s.length, 1);
    eq([s[0].add, s[0].item.name, s[0].finalAfter, s[0].extra, s[0].free], [25, 'Gulab Jamun (2 pcs)', 162.25, -3.75, true]);
    const generic = addOnSuggestions({ ...quote, addOns: [] }, p, { today: TODAY });
    eq([generic[0].add, generic[0].item, generic[0].finalAfter, generic[0].extra], [20, null, 157, -9]);
    eq(addOnSuggestions(quote, p, { today: TODAY, maxAddOn: 10 }), [], 'gap above the cap → no suggestion');
    eq(DEFAULT_MAX_ADDON, 50);
  } },
  { name: 'Gap larger than ₹50 only suggested when you raise the cap', fn() {
    const quote = { id: 'q', platform: 'swiggy', category: 'food', title: 'Idli', price: 90, fees: fees({ taxes: 4.5 }), offers: [{ title: '₹60 off on orders above ₹169', platform: 'swiggy' }] };
    const p = priceQuote(quote, { today: TODAY });
    eq(p.locked[0].gap, 79);
    eq(addOnSuggestions(quote, p, { today: TODAY }).length, 0);
    const s = addOnSuggestions(quote, p, { today: TODAY, maxAddOn: 100 });
    eq([s.length, s[0].add], [1, 79]);
  } },
  { name: 'Coupon + card cashback stack; the card is the user’s own', fn() {
    const p = priceQuote(swiggyQuote(), { today: TODAY, offers: catalogOffers(), cards: [swiggyCard()] });
    eq([p.bill, p.instant, p.payNow, p.cashback, p.final], [375, 100, 275, 27.5, 247.5]);
    eq(p.applied.map((a) => a.offer.code || a.offer.id), ['SAVE50NOW', 'card:swiggy-hdfc:swiggy']);
    eq(p.card.name, 'Swiggy HDFC Bank');
    const none = priceQuote(swiggyQuote(), { today: TODAY, offers: catalogOffers(), cards: [] });
    eq(none.final, 275);
  } },
  { name: 'Food apps: a bank coupon and a platform coupon don’t combine — the bigger one wins', fn() {
    const offers = [{ title: 'Flat ₹80 off above ₹299', platform: 'swiggy' }, { title: '10% off up to ₹120 on ICICI Bank credit cards', platform: 'swiggy' }];
    const cards = [{ id: 'i', bank: 'ICICI Bank', name: 'Coral', type: 'credit', owned: true }];
    const small = priceQuote(swiggyQuote({ price: 400, offers }), { today: TODAY, cards });
    eq(small.applied.map((a) => a.instant), [80]);
    const big = priceQuote(swiggyQuote({ price: 1000, offers }), { today: TODAY, cards });
    eq(big.applied.map((a) => [a.offer.kind, a.instant]), [['bank', 100]]);
    ok(!stacksWithCoupon(normalizeOffer(offers[1], { platform: 'swiggy' }), 'swiggy'), 'bank offer is exclusive on Swiggy');
  } },
  { name: 'Shopping sites: bank instant discount + coupon + card cashback all stack on one card', fn() {
    const quote = { id: 'a1', platform: 'amazon', category: 'shopping', title: 'Mixer grinder', price: 5000, fees: null,
      offers: [{ title: '₹200 off coupon', type: 'flat', value: 200, kind: 'coupon', platform: 'amazon' }, { title: '10% instant discount up to ₹1,500 on HDFC Bank credit cards', platform: 'amazon' }] };
    const cards = [{ id: 'm', bank: 'HDFC Bank', name: 'Millennia', type: 'credit', owned: true }];
    const p = priceQuote(quote, { today: TODAY, offers: catalogOffers(), cards });
    eq([p.exact, p.feesTotal, p.instant, p.payNow, p.cashback, p.final], [false, 0, 700, 4300, 215, 4085]);
    eq(p.card.name, 'Millennia');
  } },
  { name: 'What-if cards: “with Swiggy HDFC you’d pay ₹27.50 less”', fn() {
    const rows = rankQuotes([swiggyQuote()], { today: TODAY, offers: catalogOffers(), cards: [swiggyCard(false)] });
    eq(rows[0].pricing.final, 275);
    eq([rows[0].pricing.whatIf.final, rows[0].pricing.whatIf.saving, rows[0].pricing.whatIf.card.name], [247.5, 27.5, 'Swiggy HDFC Bank']);
  } },
  { name: 'Membership perks and new-user coupons need the right status', fn() {
    const offers = [{ title: 'Free delivery for Swiggy One members', platform: 'swiggy' }];
    const base = swiggyQuote({ offers: [...swiggyQuote().offers, ...offers] });
    eq(priceQuote(base, { today: TODAY }).final, 275);
    eq(priceQuote(base, { today: TODAY, memberships: { swiggy_one: true } }).final, 245);
    const nu = swiggyQuote({ offers: [{ title: '60% off up to ₹120 on your first order', platform: 'swiggy' }] });
    eq(priceQuote(nu, { today: TODAY }).final, 375);
    eq(priceQuote(nu, { today: TODAY, newUser: true }).final, 255);
  } },
  { name: 'One payment method per order: a wallet offer and a card offer never combine', fn() {
    const quote = swiggyQuote({ offers: [...swiggyQuote().offers, { title: '₹50 cashback with Paytm', platform: 'swiggy' }] });
    const p = priceQuote(quote, { today: TODAY, offers: catalogOffers(), cards: [swiggyCard()] });
    eq([p.final, p.applied.map((a) => a.offer.payment || a.offer.card?.cardName || a.offer.code)], [225, ['SAVE50NOW', 'wallet:paytm']]);
  } },
  { name: 'A restaurant’s own coupon only applies to that restaurant', fn() {
    const own = { title: 'Flat ₹100 off', type: 'flat', value: 100, platform: 'swiggy', storeId: 'r1', source: 'live' };
    eq(priceQuote(swiggyQuote({ storeId: 'r1', offers: [] }), { today: TODAY, offers: [own] }).final, 275);
    eq(priceQuote(swiggyQuote({ storeId: 'r2', offers: [] }), { today: TODAY, offers: [own] }).final, 375, 'other restaurant: not applied');
    eq(normalizeOffer(own).storeId, 'r1');
  } },
  { name: 'Movie offers: buy-1-get-1 and % off the 2nd ticket count in the price', fn() {
    const show = (o = {}) => ({ id: 'bms1', platform: 'bookmyshow', category: 'events', title: 'Movie · 2 tickets', price: 500, qty: 2, unitPrice: 250, fees: { delivery: 0, packaging: 0, platform: 55, taxes: 0, other: 0 }, offers: [], ...o });
    const icici = [{ id: 'i', bank: 'ICICI Bank', name: 'Coral', type: 'credit', owned: true }];
    const bogo = { title: 'Buy 1 Get 1 (up to ₹200 off) with ICICI Bank credit cards', platform: 'bookmyshow' };
    const p = priceQuote(show({ offers: [bogo] }), { today: TODAY, cards: icici });
    eq([p.instant, p.final], [200, 355]);
    eq(priceQuote(show({ offers: [bogo] }), { today: TODAY, cards: [] }).final, 555, 'needs the ICICI card');
    eq(priceQuote(show({ qty: 1, price: 250, offers: [bogo] }), { today: TODAY, cards: icici }).instant, 0, 'one ticket → nothing free');
    const nth = priceQuote(show({ offers: [{ title: '50% off on the 2nd ticket', platform: 'bookmyshow' }] }), { today: TODAY });
    eq(nth.instant, 125);
  } },
  { name: 'Bank movie offers from the catalogue: 2+ tickets, per-ticket caps and spend-unlocked offers', fn() {
    const show = (o = {}) => ({ id: 'bms2', platform: 'bookmyshow', category: 'events', title: 'Movie · 2 tickets', price: 700, qty: 2, unitPrice: 350, fees: { delivery: 0, packaging: 0, platform: 70, taxes: 0, other: 0 }, offers: [], ...o });
    const coral = [{ id: 'k', bank: 'ICICI Bank', name: 'ICICI Coral', type: 'credit', owned: true, accountId: 'acc-coral' }];
    const base = { today: TODAY, offers: catalogOffers(), cards: coral };
    const two = priceQuote(show(), base);
    eq([two.instant, two.applied[0].offer.id], [175, 'card:icici-coral-bms:bookmyshow'], '25% of ₹700 = ₹175, under ₹100 a ticket');
    eq(priceQuote(show({ price: 1000, unitPrice: 500 }), base).instant, 200, 'capped at ₹100 a ticket → ₹200 for 2');
    eq(priceQuote(show({ qty: 1, price: 350, unitPrice: 350 }), base).instant, 0, 'needs 2 or more tickets');
    eq(priceQuote(show(), { ...base, spendFor: () => 18000 }).instant, 0, 'needs ₹25,000 card spend in 3 months');
    eq(priceQuote(show(), { ...base, spendFor: () => 31000 }).instant, 175, 'spend unlocked');
    eq(priceQuote(show(), { ...base, spendFor: () => null }).instant, 175, 'unknown spend → assumed fine');
    const zone = [{ id: 'z', bank: 'Axis Bank', name: 'Axis MY Zone', type: 'credit', owned: true }];
    const d = priceQuote(show({ id: 'dst', platform: 'district' }), { today: TODAY, offers: catalogOffers(), cards: zone });
    eq([d.instant, d.applied[0].offer.type], [200, 'bogo'], 'District: 2nd ticket free, up to ₹200');
    ok(normalizeOffer({ title: '25% off', type: 'percent', value: 25, maxPerUnit: 100, minQty: 2, minSpend: { amount: 25000 } }).minSpend.months === 3, 'minSpend defaults to 3 months');
  } },
  { name: 'Card caps: a used-up monthly cap stops the cashback; a partly used cap limits it', fn() {
    const ctx = (left) => ({ today: TODAY, offers: catalogOffers(), cards: [swiggyCard()], capFor: (o) => (o.id.startsWith('card:swiggy-hdfc') ? left : null) });
    const full = priceQuote(swiggyQuote(), ctx(null));
    eq(full.cashback, 27.5);
    const used = priceQuote(swiggyQuote(), ctx(0));
    eq([used.cashback, used.final, used.capped.length, used.capped[0].card.name], [0, 275, 1, 'Swiggy HDFC Bank']);
    eq(priceQuote(swiggyQuote(), ctx(10)).cashback, 10, '₹10 left this cycle');
  } },
  { name: 'A card earns one reward rate per order: Amazon Pay ICICI pays 5% with Prime instead of 3%, never 8%', fn() {
    const icici = [{ id: 'acct:7', bank: 'ICICI Bank', name: 'Amazon Pay ICICI', type: 'credit', owned: true, accountId: 7 }];
    const mixer = { id: 'amz', platform: 'amazon', category: 'shopping', title: 'Mixer grinder', price: 2000, fees: { delivery: 0, packaging: 0, platform: 0, taxes: 0, other: 0 }, offers: [] };
    const base = { today: TODAY, offers: catalogOffers(), cards: icici };
    const plain = priceQuote(mixer, base);
    eq([plain.cashback, plain.final, plain.applied.map((a) => a.offer.id)], [60, 1940, ['card:amazon-icici:amazon']]);
    const prime = priceQuote(mixer, { ...base, memberships: { amazon_prime: true } });
    eq([prime.cashback, prime.final, prime.applied.map((a) => a.offer.id)], [100, 1900, ['card:amazon-icici-prime:amazon']]);
    const now = priceQuote({ ...mixer, id: 'now', platform: 'amazon_now', category: 'groceries', price: 500, fees: null }, { ...base, memberships: { amazon_prime: true } });
    eq(now.applied.filter((a) => a.cashback > 0).length, 1, 'Amazon Now: one card reward');
    // A bank's own promo still adds to the card's reward (it isn't one of the card's reward rates).
    const promo = priceQuote({ ...mixer, offers: [{ title: '₹150 cashback on ICICI Bank credit cards', platform: 'amazon' }] }, { ...base, memberships: { amazon_prime: true } });
    eq([promo.cashback, promo.applied.length], [250, 2]);
  } },
  { name: 'Coupon validity dates are read from the text', fn() {
    eq(parseValidUntil('Use ZOMATO60, valid till 30 Nov', TODAY), '2026-11-30');
    eq(parseValidUntil('Offer valid till 05/12', TODAY), '2026-12-05');
    eq(parseValidUntil('Expires on 3-Jan-27', TODAY), '2027-01-03');
    eq(parseValidUntil('Hurry, valid today only!', TODAY), TODAY);
    eq(parseValidUntil('Ends Dec 31', TODAY), '2026-12-31');
    eq(parseValidUntil('valid till 2 Jan', TODAY), '2027-01-02', 'past month/day → next year');
    eq(parseValidUntil('60% off on your next order', TODAY), null);
    eq(normalizeOffer({ title: 'Use ZOMATO60: 60% off up to ₹120, valid till 30 Nov', platform: 'zomato' }, { today: TODAY }).validUntil, '2026-11-30');
  } },
  { name: 'Expired and wrong-day offers are skipped; fees are estimated when unknown', fn() {
    const offers = [{ title: 'Flat ₹100 off', type: 'flat', value: 100, platform: 'swiggy', validUntil: '2026-11-01' }];
    eq(priceQuote(swiggyQuote({ offers }), { today: TODAY }).final, 375);
    const est = priceQuote({ platform: 'swiggy', category: 'food', price: 300, offers: [] }, { today: TODAY });
    eq([est.exact, est.fees.delivery, est.fees.platform, est.fees.taxes], [false, 25, 12, 15]);
    eq(estimatedFees('groceries', 80).other, 15, 'small-cart fee below ₹99');
    eq(priceQuote({ platform: 'zomato', price: null }).available, false);
  } },
  { name: 'rankQuotes: cheapest first, options without a price last, badges', fn() {
    const a = swiggyQuote({ id: 'a', price: 300, eta: '35 min', rating: 4.1 });
    const b = { id: 'b', platform: 'zomato', category: 'food', title: 'Mushroom Biryani', store: 'X', price: null, rating: 4.6 };
    const c = { id: 'c', platform: 'zomato', category: 'food', title: 'Mushroom Biryani', store: 'Y', price: 200, fees: fees({ taxes: 10 }), offers: [], eta: '25 min', rating: 3.9 };
    const rows = rankQuotes([a, b, c], { today: TODAY });
    eq(rows.map((r) => r.quote.id), ['c', 'a', 'b']);
    eq(rows[0].badges, ['cheapest']);
    eq(rows[1].badges, ['top-rated']);
    eq([etaMinutes('25–30 min'), etaMinutes('9 min'), etaMinutes('In 2 hours'), etaMinutes('Tomorrow 7–9 am'), etaMinutes('In 2 days')], [25, 9, 120, Infinity, Infinity]);
  } },
  { name: 'Cards: matching, from Artha accounts and merged without duplicates', fn() {
    ok(cardMatches(swiggyCard(), { bank: 'HDFC', cardName: 'Swiggy' }), 'co-brand match');
    ok(!cardMatches({ bank: 'HDFC Bank', name: 'Regalia' }, { bank: 'HDFC Bank', cardName: 'Swiggy' }), 'other HDFC card');
    ok(cardMatches({ bank: 'HDFC Bank', name: 'Regalia' }, { bank: 'hdfc bank', type: 'credit' }), 'any HDFC credit card');
    ok(!cardMatches({ bank: 'ICICI Bank', name: 'Coral', network: 'Visa' }, { bank: 'ICICI Bank', network: 'RuPay' }), 'network must match when known');
    const accounts = [
      { id: 'a1', type: 'credit_card', name: 'HDFC Regalia Gold', institution: 'HDFC Bank', last4: '7788' },
      { id: 'a2', type: 'credit_card', name: 'Amazon Pay ICICI', institution: 'ICICI Bank' },
      { id: 'a3', type: 'bank', name: 'HDFC Savings' },
    ];
    eq(cardsFromAccounts(accounts).map((c) => [c.bank, c.name, c.owned, c.last4]), [['HDFC Bank', 'HDFC Regalia Gold', true, '7788'], ['ICICI Bank', 'Amazon Pay ICICI', true, null]]);
    const merged = mergeCards([{ id: 's', bank: 'ICICI', name: 'Amazon Pay ICICI Credit Card', owned: true }, swiggyCard(false)], accounts);
    eq(merged.map((c) => [c.bank, c.name, c.owned]), [['ICICI Bank', 'Amazon Pay ICICI Credit Card', true], ['HDFC Bank', 'Swiggy HDFC Bank', false], ['HDFC Bank', 'HDFC Regalia Gold', true]]);
    eq([normalizeBank('sbi card'), normalizeBank('Kotak'), normalizeBank('My Bank')], ['SBI Card', 'Kotak Mahindra Bank', 'My Bank']);
  } },
  { name: 'Catalogue: every category’s apps exist, card rewards cite the issuer and were checked', fn() {
    for (const c of DEAL_CATEGORIES) for (const p of c.platforms) ok(DEAL_PLATFORMS[p], `${c.id} → ${p}`);
    for (const r of CARD_REWARDS) ok(/^https:\/\//.test(r.sourceUrl) && r.verifiedAt && r.card && r.card.bank && (r.value > 0 || r.type === 'bogo'), r.id);
    const offers = catalogOffers();
    ok(offers.some((o) => o.id === 'card:hsbc-live:groceries' && o.platform === 'any' && o.category === 'groceries'), 'category-wide rewards expand per category');
    ok(offers.every((o) => normalizeOffer(o)), 'catalogue offers normalise');
    eq(platformLink('swiggy', 'mushroom biryani'), { url: 'https://www.swiggy.com/search?query=mushroom%20biryani', copy: false });
    eq(platformLink('zomato', 'mushroom biryani'), { url: 'https://www.zomato.com/', copy: true });
    eq(platformLink('amazon', '').copy, false);
  } },
  { name: 'Manual quotes and query matching', fn() {
    const q = manualQuote({ platform: 'blinkit', title: 'Amul Taaza 1 L', price: '68', delivery: '0', offersText: 'Flat ₹25 off above ₹199\nBuy 1 Get 1\nFree dessert' });
    eq([q.category, q.price, q.feesExact, q.offers.length, q.offers[0].value, q.offers[1].type], ['groceries', 68, true, 2, 25, 'bogo']);
    eq(manualQuote({ platform: 'blinkit', title: 'x', price: '' }), null);
    ok(matchesQuery({ title: 'Mushroom Biryani', store: 'Behrouz' }, 'mushroom biryani'), 'match');
    ok(matchesQuery({ title: 'Mushroom Biryani (Serves 1)', store: 'Behrouz' }, 'mushrooms'), 'plural');
    ok(!matchesQuery({ title: 'Chicken Biryani', store: 'Paradise' }, 'mushroom biryani'), 'no match');
  } },
  { name: 'describeOffer: plain words for every offer type (movie offers too), ₹ with digit grouping', fn() {
    const d = (title, platform = 'swiggy') => describeOffer(normalizeOffer({ title, platform }));
    eq(d('Flat ₹1,500 off on orders above ₹4,999', 'amazon'), '₹1,500 off on orders above ₹4,999');
    eq(d('10% off up to ₹100 on HDFC Bank credit cards'), '10% (up to ₹100) off with HDFC Bank credit cards');
    eq(d('Buy 1 Get 1 free (up to ₹200 off)', 'bookmyshow'), 'Buy 1 Get 1 (up to ₹200 off)', 'not “₹null off”');
    eq(d('50% off on the 2nd ticket (up to ₹150)', 'district'), '50% off the 2nd ticket (up to ₹150)', 'not “₹50 off”');
    eq(d('₹75 cashback with Amazon Pay', 'amazon'), '₹75 cashback with Amazon Pay');
    eq(d('₹50 cashback with Paytm'), '₹50 cashback with Paytm');
    eq(d('Free delivery on orders above ₹199'), 'free delivery on orders above ₹199');
    eq(d('60% off up to ₹120 on your first order'), '60% (up to ₹120) off (first order)');
  } },
  { name: 'priceGap: splits the gap into items, fees and offers; null when an option has no price', fn() {
    const a = priceQuote(swiggyQuote(), { cards: [swiggyCard()], offers: catalogOffers(), today: TODAY });
    const b = priceQuote(swiggyQuote({ id: 'z1', platform: 'zomato', offers: [] }), { cards: [], today: TODAY });
    const g = priceGap(a, b);
    eq([g.gap, g.items, g.fees, g.offers, g.main], [127.5, 0, 0, 127.5, 'offers'], 'identical items & fees → offers carry the gap');
    const cheaperItem = priceQuote(swiggyQuote({ price: 200, offers: [] }), { cards: [], today: TODAY });
    const g2 = priceGap(cheaperItem, b);
    eq([g2.gap, g2.items, g2.main], [100, 100, 'items']);
    eq(priceGap(a, a), { gap: 0, items: 0, fees: 0, offers: 0, main: null }, 'tie has main: null');
    eq(priceGap(a, { available: false }), null, 'unavailable option → null');
    eq(priceGap(null, b), null, 'missing option → null');
  } },
];

export default { name: 'deals', tests };
