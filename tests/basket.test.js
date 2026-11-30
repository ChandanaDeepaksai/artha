// Grocery basket: list parsing, whole-basket pricing per app (one fee per app, min-order offers, card cashback),
// missing items, the split-cart decision and the deterministic demo data.
import { eq, ok } from './assert.js';
import {
  parseBasketText, splitBasketText, normalizeLine, formatLine, qtyLabel, lineKey, priceBasket, optimiseSplit, splitSummary,
  demoBasketTable, demoBasketOffers, demoPrice, demoRecipe, recipeItems, isPantry, DEMO_RECIPES, BASKET_APPS, BASKET_MAX_ITEMS,
  SPLIT_MIN_SAVING,
} from '../public/js/core/basket.js';
import { catalogOffers, estimatedFees } from '../public/js/core/deal-catalog.js';
import { normalizeOffer } from '../public/js/core/deals.js';

const TODAY = '2026-11-29';
const line = (name, price, qty = 1, unit = null) => ({ name, qty, unit, price });
const offer = (platform, title) => ({ id: `t:${platform}:${title}`, platform, title, source: 'user' });
const swiggyCard = (owned = true) => ({ id: 'c-swiggy', bank: 'HDFC Bank', name: 'Swiggy HDFC Bank', type: 'credit', owned });
// Four staples on two apps: Blinkit is cheaper for milk, eggs and ghee; Zepto for atta.
const twoApps = (z = {}) => ({
  blinkit: [line('milk', 60, 2), line('eggs', 80, 12, 'pack'), line('atta', 330, 5, 'kg'), line('ghee', 300, 500, 'ml')],
  zepto: [line('milk', 75, 2), line('eggs', 100, 12, 'pack'), line('atta', z.atta ?? 210, 5, 'kg'), line('ghee', z.ghee === undefined ? 340 : z.ghee, 500, 'ml')],
});
const names = (part) => part.items.map((i) => i.name);

const tests = [
  { name: 'parseBasketText reads a comma list: milk 2, eggs 12 pack, atta 5 kg', fn() {
    eq(parseBasketText('milk 2, eggs 12 pack, atta 5 kg'), [{ name: 'milk', qty: 2, unit: null }, { name: 'eggs', qty: 12, unit: 'pack' }, { name: 'atta', qty: 5, unit: 'kg' }]);
    eq(parseBasketText('Amul Taaza milk 1 L; rice 5kg; oil 1ltr'), [{ name: 'Amul Taaza milk', qty: 1, unit: 'L' }, { name: 'rice', qty: 5, unit: 'kg' }, { name: 'oil', qty: 1, unit: 'L' }]);
    eq(splitBasketText('milk, eggs\nbread • butter + jam'), ['milk', 'eggs', 'bread', 'butter', 'jam']);
    eq(parseBasketText(''), []);
    eq(parseBasketText('  ,\n ; 2 kg ,'), [], 'no item names → nothing');
  } },
  { name: 'parseBasketText: one per line with bullets, multipliers, fractions and words', fn() {
    const text = '- Amul butter 100 g\n• bread\n2 x Coke 750 ml\n1/2 kg onions\na dozen bananas\n3. eggs x 12\nhalf dozen kiwis\ncurd (400 g)\ntomato - 1kg\ntwo packets maggi\nDettol 200\n7up 2\n½ kg paneer';
    eq(parseBasketText(text), [
      { name: 'Amul butter', qty: 100, unit: 'g' }, { name: 'bread', qty: 1, unit: null }, { name: 'Coke 750 ml', qty: 2, unit: null },
      { name: 'onions', qty: 0.5, unit: 'kg' }, { name: 'bananas', qty: 1, unit: 'dozen' }, { name: 'eggs', qty: 12, unit: null },
      { name: 'kiwis', qty: 6, unit: 'pcs' }, { name: 'curd', qty: 400, unit: 'g' }, { name: 'tomato', qty: 1, unit: 'kg' },
      { name: 'maggi', qty: 2, unit: 'pack' }, { name: 'Dettol 200', qty: 1, unit: null }, { name: '7up', qty: 2, unit: null },
      { name: 'paneer', qty: 0.5, unit: 'kg' },
    ]);
  } },
  { name: 'parseBasketText merges repeats and caps the list at 30 items', fn() {
    eq(parseBasketText('milk, milk 2, Milk (1)'), [{ name: 'milk', qty: 4, unit: null }]);
    eq(parseBasketText('milk 1 L, milk 500 ml').length, 2, 'different units stay separate');
    const long = Array.from({ length: 40 }, (_, i) => `item${String.fromCharCode(97 + (i % 26))}${i}`).join(', ');
    eq(parseBasketText(long).length, BASKET_MAX_ITEMS);
    eq(parseBasketText(long, { max: Infinity }).length, 40);
  } },
  { name: 'formatLine round-trips, qtyLabel and normalizeLine for stored / AI items', fn() {
    const lines = parseBasketText('milk 2, eggs 12 pack, 2 x Coke 750 ml, onions 0.5 kg, bread, bananas 1 dozen, Cooking oil 1 L');
    for (const l of lines) eq(parseBasketText(formatLine(l))[0], l, formatLine(l));
    eq(lines.map(qtyLabel), ['× 2', '12 pack', '× 2', '0.5 kg', '', '1 dozen', '1 L']);
    eq(normalizeLine({ name: '  Garlic ', qty: 4, unit: 'cloves' }), { name: 'Garlic', qty: 1, unit: null }, 'unknown unit → one pack');
    eq(normalizeLine({ name: 'Basmati rice', qty: '1', unit: 'Kg' }), { name: 'Basmati rice', qty: 1, unit: 'kg' });
    eq(normalizeLine({ name: 'Milk', qty: 2, unit: 'l' }), { name: 'Milk', qty: 2, unit: 'L' });
    eq(normalizeLine({ name: '42', qty: 1 }), null);
    eq(lineKey({ name: ' Milk ', qty: 2 }), lineKey({ name: 'milk', qty: 2, unit: null }));
  } },
  { name: 'priceBasket: one estimated delivery/handling/small-cart fee for the whole app order', fn() {
    const a = priceBasket([line('milk', 60), line('eggs', 80)], 'blinkit', { today: TODAY });
    eq([a.subtotal, a.feesTotal, a.bill, a.final, a.complete, a.feesExact], [140, 40, 180, 180, true, false]);
    eq(a.fees, { delivery: 30, packaging: 0, platform: 10, taxes: 0, other: 0 });
    eq(a.fees, estimatedFees('groceries', 140), 'same fee model as the engine');
    const small = priceBasket([line('milk', 60)], 'blinkit', { today: TODAY });
    eq([small.feesTotal, small.final], [55, 115], 'small-cart fee under ₹99');
    const big = priceBasket([line('atta', 250)], 'blinkit', { today: TODAY });
    eq([big.feesTotal, big.final], [10, 260], 'free delivery from ₹199');
    const exact = priceBasket([line('atta', 250)], 'zepto', { today: TODAY, fees: { zepto: { delivery: 0, platform: 15, other: 5 } } });
    eq([exact.feesTotal, exact.final, exact.feesExact], [20, 270, true]);
    const fn = priceBasket([line('atta', 250)], 'zepto', { today: TODAY, fees: { zepto: (sub) => ({ delivery: sub > 300 ? 0 : 19 }) } });
    eq(fn.final, 269, 'fees can be a function of the subtotal');
    const none = priceBasket([line('saffron', null)], 'zepto', { today: TODAY });
    eq([none.available, none.final, none.missing], [false, 0, ['saffron']]);
  } },
  { name: 'priceBasket: order offers need the minimum order; one coupon per grocery order', fn() {
    const ctx = { today: TODAY, offers: [offer('blinkit', '₹30 off on orders above ₹299'), offer('blinkit', 'Flat ₹50 off on orders above ₹499'), offer('zepto', 'Flat ₹99 off')] };
    const under = priceBasket([line('rice', 250), line('dal', 40)], 'blinkit', ctx);
    eq([under.subtotal, under.final, under.offersApplied.length], [290, 300, 0]);
    eq(under.locked.map((l) => l.gap), [9, 209], 'just ₹9 short of ₹30 off');
    const over = priceBasket([line('rice', 250), line('dal', 50)], 'blinkit', ctx);
    eq([over.subtotal, over.instant, over.final], [300, 30, 280]);
    const both = priceBasket([line('rice', 400), line('dal', 120)], 'blinkit', ctx);
    eq([both.instant, both.final, both.offersApplied.map((a) => a.offer.value)], [50, 480, [50]], 'best coupon only, not both');
  } },
  { name: 'priceBasket: card cashback stacks with the coupon; cards you only compare don’t count', fn() {
    const lines = [line('atta', 300), line('ghee', 200)];
    const ctx = { today: TODAY, offers: [...catalogOffers(), offer('instamart', 'Flat ₹50 off on orders above ₹499')], cards: [swiggyCard(true)] };
    const p = priceBasket(lines, 'instamart', ctx);
    eq([p.subtotal, p.bill, p.instant, p.payNow, p.cashback, p.final], [500, 510, 50, 460, 46, 414]);
    eq(p.card && p.card.name, 'Swiggy HDFC Bank');
    ok(p.offersApplied.some((a) => a.offer.id === 'card:swiggy-hdfc:instamart' && a.cashback === 46), 'Swiggy HDFC 10% cashback on Instamart');
    eq(priceBasket(lines, 'instamart', { ...ctx, cards: [swiggyCard(false)] }).final, 460);
    eq(priceBasket(lines, 'instamart', { ...ctx, cards: [swiggyCard(false)], whatIf: true }).final, 414, 'what-if counts it');
    eq(priceBasket(lines, 'blinkit', ctx).cashback, 0, 'the card earns nothing on Blinkit');
    const bank = priceBasket([line('atta', 700)], 'bigbasket', { today: TODAY, cards: [{ id: 'r', bank: 'HDFC Bank', name: 'Regalia Gold', type: 'credit', owned: true }],
      offers: [offer('bigbasket', '10% off up to ₹100 on HDFC Bank credit cards on orders above ₹699'), offer('bigbasket', 'Flat ₹60 off')] });
    eq([bank.instant, bank.final], [70, 640], 'a bank discount is the order’s one coupon on grocery apps');
  } },
  { name: 'optimiseSplit recommends a split that beats the best complete app by ≥ ₹20', fn() {
    const r = optimiseSplit(twoApps(), { today: TODAY });
    eq(r.best, { platform: 'zepto', final: 735, payNow: 735, cashback: 0, compare: 735, complete: true, missing: [] });
    eq(r.ranked.map((x) => [x.platform, x.final]), [['zepto', 735], ['blinkit', 780]]);
    ok(r.split, 'split recommended');
    eq([r.split.final, r.split.saving, r.split.reason, r.split.parts.length], [670, 65, 'cheaper', 2]);
    eq(r.split.parts.map((p) => [p.platform, names(p), p.final]), [['blinkit', ['milk', 'eggs', 'ghee'], 450], ['zepto', ['atta'], 220]]);
    eq(splitSummary(r.split), 'Blinkit: milk, eggs, ghee · Zepto: atta → ₹65 less');
    eq(r.items.find((i) => i.name === 'atta').cheapest, 'zepto');
    eq(SPLIT_MIN_SAVING, 20);
  } },
  { name: 'optimiseSplit keeps one app when splitting saves less than ₹20 (extra fees eat it)', fn() {
    const r = optimiseSplit(twoApps({ atta: 315 }), { today: TODAY });
    eq([r.best.platform, r.best.final], ['blinkit', 780]);
    eq(r.split, null);
    eq([r.bestSplit.final, r.bestSplit.saving], [775, 5], 'the split is still reported, as not worth it');
    const custom = optimiseSplit(twoApps({ atta: 315 }), { today: TODAY, minSaving: 5 });
    eq(custom.split && custom.split.saving, 5, 'threshold is configurable');
  } },
  { name: 'optimiseSplit moves items between parts to clear fees (greedy cheapest isn’t always cheapest)', fn() {
    const table = {
      blinkit: [line('ghee', 400), line('coriander', 30), line('paneer', 230)],
      zepto: [line('ghee', 470), line('coriander', 32), line('paneer', 170)],
    };
    const r = optimiseSplit(table, { today: TODAY });
    eq([r.best.platform, r.best.final], ['blinkit', 670]);
    // Greedy: Blinkit ghee + coriander (₹440) and Zepto paneer (₹170 + ₹30 delivery) = ₹650. Moving the ₹32
    // coriander to Zepto takes it past ₹199 (free delivery): ₹410 + ₹212 = ₹622.
    eq([r.split.final, r.split.saving], [622, 48]);
    eq(r.split.parts.map((p) => [p.platform, names(p)]), [['zepto', ['coriander', 'paneer']], ['blinkit', ['ghee']]]);
  } },
  { name: 'optimiseSplit: an app missing items can’t win unless substitutes are accepted', fn() {
    const r = optimiseSplit(twoApps({ ghee: null }), { today: TODAY });
    eq([r.best.platform, r.best.final, r.best.complete], ['blinkit', 780, true]);
    const zepto = r.ranked.find((x) => x.platform === 'zepto');
    eq([zepto.final, zepto.complete, zepto.eligible, zepto.missing, zepto.compare], [395, false, false, ['ghee'], null]);
    eq(r.ranked[r.ranked.length - 1].platform, 'zepto', 'incomplete apps rank last');
    eq([r.split.final, r.split.saving], [670, 110]);
    const subs = optimiseSplit(twoApps({ ghee: null }), { today: TODAY, allowSubstitutes: true });
    eq([subs.best.platform, subs.best.final, subs.best.compare, subs.best.complete], ['zepto', 395, 695, false], 'ghee counted at ₹300 (seen on Blinkit)');
    eq(subs.bestComplete, { platform: 'blinkit', final: 780 });
    eq([subs.split.final, subs.split.saving], [670, 25]);
  } },
  { name: 'optimiseSplit: items no app has are left out; a split can be the only way to get everything', fn() {
    const t = twoApps();
    t.blinkit.push(line('saffron', null));
    t.zepto.push(line('saffron', null));
    const r = optimiseSplit(t, { today: TODAY });
    eq(r.unpriced, ['saffron']);
    eq([r.best.platform, r.best.complete], ['zepto', true]);
    const gaps = { blinkit: [line('milk', 60), line('eggs', 80), line('atta', null), line('ghee', 300)], zepto: [line('milk', 75), line('eggs', 100), line('atta', 210), line('ghee', null)] };
    const g = optimiseSplit(gaps, { today: TODAY });
    eq([g.best, g.bestComplete], [null, null]);
    eq([g.split.reason, g.split.saving, g.split.final], ['complete', null, 670]);
    eq(splitSummary(g.split), 'Blinkit: milk, eggs, ghee · Zepto: atta → ₹670 in all');
    eq(optimiseSplit({ blinkit: [line('milk', null)], zepto: [] }, {}).ranked, [], 'nothing priced → nothing ranked');
  } },
  { name: 'optimiseSplit uses offers per part and at most 3 apps', fn() {
    const offers = [offer('blinkit', '₹30 off on orders above ₹299')];
    const r = optimiseSplit(twoApps(), { today: TODAY, offers });
    const blinkit = r.ranked.find((x) => x.platform === 'blinkit');
    eq([blinkit.instant, blinkit.final], [30, 750]);
    eq(r.split.parts.find((p) => p.platform === 'blinkit').instant, 30, 'Blinkit part (₹440) still clears ₹299');
    // Four apps, each much cheaper for one item: the split may use only three of them.
    const apps = ['instamart', 'blinkit', 'zepto', 'bigbasket'];
    const items = ['atta', 'ghee', 'rice', 'oil'];
    const table = Object.fromEntries(apps.map((p, i) => [p, items.map((n, j) => line(n, i === j ? 200 : 400))]));
    const s = optimiseSplit(table, { today: TODAY });
    ok(s.split && s.split.parts.length === 3, `3 parts (got ${s.split && s.split.parts.length})`);
    // ₹200 + ₹400 on one app, ₹200 on two others, ₹10 platform fee each: ₹1,030 vs ₹1,410 on any single app.
    eq([s.best.final, s.split.final, s.split.saving], [1410, 1030, 380]);
  } },
  { name: 'optimiseSplit handles 7 apps × 30 items and the result is stable', fn() {
    const lines = parseBasketText('milk 2, eggs 12, atta 5 kg, rice 5 kg, sugar 1 kg, salt, dal 1 kg, oil 1 L, ghee 500 ml, butter 100 g, paneer 200 g, curd 400 g, cheese 200 g, cream 200 ml, bread, bananas 6, apples 1 kg, onions 1 kg, potatoes 1 kg, tomatoes 1 kg, carrots 500 g, peas 500 g, beans 250 g, capsicum 250 g, green chillies 100 g, ginger 100 g, garlic 100 g, coriander, lemons 4, tea 250 g');
    eq(lines.length, 30);
    const table = demoBasketTable(lines);
    eq(Object.keys(table), BASKET_APPS);
    eq(BASKET_APPS.length, 7);
    const ctx = { today: TODAY, offers: [...catalogOffers(), ...demoBasketOffers()], cards: [swiggyCard(true)] };
    const a = optimiseSplit(table, ctx);
    const b = optimiseSplit(table, ctx);
    eq([a.best, a.split && a.split.final, a.ranked.map((x) => x.final)], [b.best, b.split && b.split.final, b.ranked.map((x) => x.final)]);
    ok(a.ranked.length === 7 && a.best, 'all apps ranked');
    ok(!a.split || (a.split.parts.length <= 3 && a.split.saving >= 20 && a.split.final <= a.best.compare - 20), 'a recommended split is ≥ ₹20 cheaper');
    if (a.bestSplit) {
      const covered = a.bestSplit.parts.flatMap(names).sort();
      eq(covered, a.items.map((i) => i.name).sort(), 'the split buys every item exactly once');
    }
  } },
  { name: 'Demo prices are deterministic, plausible and independent of the other apps', fn() {
    const lines = parseBasketText('milk 2, eggs 12 pack, atta 5 kg, rice 5 kg, onions 1 kg, saffron 1 g, bread');
    const a = demoBasketTable(lines);
    eq(a, demoBasketTable(lines), 'same list → same sample prices');
    eq(demoBasketTable(lines, ['zepto']).zepto, a.zepto);
    for (const p of BASKET_APPS) for (const row of a[p]) ok(row.price === null || (Number.isInteger(row.price) && row.price >= 5), `${p} ${row.name} ${row.price}`);
    const milk = a.instamart[0].price;
    ok(milk === null || (milk >= 55 && milk <= 72), `2 × 500 ml milk ≈ ₹64 (got ${milk})`);
    const atta = BASKET_APPS.map((p) => a[p][2].price).filter((v) => v != null);
    ok(new Set(atta).size > 2, 'prices differ between apps');
    eq(demoPrice({ name: 'eggs', qty: 12, unit: 'pack' }, 'zepto'), a.zepto[1].price);
    const packs = demoPrice({ name: 'eggs', qty: 2, unit: null }, 'instamart');
    const dozen = demoPrice({ name: 'eggs', qty: 12, unit: 'pcs' }, 'instamart');
    ok(packs && dozen && packs / dozen > 0.8 && packs / dozen < 1.25, `“eggs 2” = two packs of 6 ≈ 12 eggs (${packs} vs ${dozen})`);
    const offers = demoBasketOffers();
    ok(offers.length >= 4 && offers.every((o) => o.source === 'demo' && normalizeOffer(o)), 'sample offers normalise');
    eq(offers.map((o) => o.id), demoBasketOffers().map((o) => o.id));
  } },
  { name: 'Recipes: canned demo recipes and the AI response shape, pantry staples marked', fn() {
    eq(DEMO_RECIPES.length, 3);
    const r = demoRecipe('Paneer butter masala for 4');
    ok(r && /Paneer butter masala/.test(r.title) && r.sample, 'paneer recipe');
    ok(r.items.some((i) => i.name === 'Paneer' && i.qty === 400 && i.unit === 'g' && !i.pantry), 'paneer 400 g');
    eq(r.items.filter((i) => i.pantry).map((i) => i.name), ['Garam masala', 'Salt', 'Cooking oil']);
    eq(demoRecipe('veg pulao').id, 'veg-pulao');
    eq(demoRecipe('masala omelette').id, 'masala-omelette');
    eq(demoRecipe('sushi'), null);
    const ai = recipeItems({ title: 'Dal tadka', items: [{ name: 'Toor dal', qty: 500, unit: 'g' }, { name: 'Ghee', qty: 2, unit: 'tbsp' }, { name: 'Salt', qty: 1, unit: null, note: 'Pantry staple' }, { name: 'toor dal', qty: 1, unit: 'kg' }, { name: '' }] });
    eq(ai, { title: 'Dal tadka', items: [{ name: 'Toor dal', qty: 500, unit: 'g', note: '', pantry: false }, { name: 'Ghee', qty: 1, unit: null, note: '', pantry: false }, { name: 'Salt', qty: 1, unit: null, note: 'Pantry staple', pantry: true }] });
    ok(isPantry({ pantry: true }) && !isPantry({ note: 'fresh' }), 'isPantry');
  } },
];

export default { name: 'basket', tests };
