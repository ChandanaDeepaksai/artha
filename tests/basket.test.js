import { eq, ok } from './assert.js';
import { parseList, priceBasket, optimiseSplit, recipeItems, DEMO_GROCERIES, DEMO_RECIPES } from '../public/js/core/basket.js';

const tests = [
  { name: 'parseList: basic items', fn() {
    const items = parseList('milk 2\nbread 1');
    eq(items.length, 2);
    eq(items[0].key, 'milk');
    eq(items[0].qty, 2);
  } },
  { name: 'parseList: units kg and pack', fn() {
    const items = parseList('atta 5 kg\neggs 12 pack');
    eq(items[0].qty, 5);
    eq(items[0].unit, 'kg');
    eq(items[1].qty, 12);
    eq(items[1].unit, 'pack');
  } },
  { name: 'parseList: unicode fraction ½', fn() {
    const items = parseList('paneer ½ kg');
    eq(items[0].qty, 0.5);
    eq(items[0].unit, 'kg');
  } },
  { name: 'parseList: comma separated', fn() {
    const items = parseList('milk 2, bread 1, curd 1');
    eq(items.length, 3);
  } },
  { name: 'parseList: empty string', fn() {
    eq(parseList('').length, 0);
  } },
  { name: 'DEMO_GROCERIES has 9 staples', fn() {
    eq(Object.keys(DEMO_GROCERIES).length, 9);
  } },
  { name: 'DEMO_RECIPES has 3 recipes', fn() {
    eq(Object.keys(DEMO_RECIPES).length, 3);
  } },
  { name: 'priceBasket: computes totals per app', fn() {
    const items = parseList('milk 2\nbread 1');
    const res = priceBasket(items, ['zepto', 'blinkit'], DEMO_GROCERIES);
    eq(res.length, 2);
    ok(res[0].effectivePrice <= res[1].effectivePrice);
  } },
  { name: 'priceBasket: tracks missing items', fn() {
    const items = parseList('dragonfruit 1');
    const res = priceBasket(items, ['zepto'], DEMO_GROCERIES);
    eq(res[0].missing, 1);
  } },
  { name: 'priceBasket: includes delivery fee below freeOver', fn() {
    const items = parseList('curd 1');
    const res = priceBasket(items, ['zepto'], DEMO_GROCERIES);
    ok(res[0].fees > 0);
  } },
  { name: 'optimiseSplit: suggests split when saving >= ₹20', fn() {
    const grid = {
      a: { name: 'A', app1: 100, app2: 200 },
      b: { name: 'B', app1: 200, app2: 100 },
      c: { name: 'C', app1: 200, app2: 100 },
    };
    const items = parseList('a 1\nb 1\nc 1');
    const split = optimiseSplit(items, ['app1', 'app2'], grid);
    ok(split && split.saving >= 20);
  } },
  { name: 'optimiseSplit: returns null when saving < ₹20', fn() {
    const grid = { a: { name: 'A', app1: 100, app2: 101 }, b: { name: 'B', app1: 101, app2: 100 } };
    const items = parseList('a 1\nb 1');
    eq(optimiseSplit(items, ['app1', 'app2'], grid), null);
  } },
  { name: 'optimiseSplit: returns null for single item', fn() {
    const items = parseList('milk 1');
    eq(optimiseSplit(items, ['zepto', 'blinkit'], DEMO_GROCERIES), null);
  } },
  { name: 'recipeItems: paneer butter masala', fn() {
    const items = recipeItems('Paneer Butter Masala');
    ok(items.length >= 4);
    eq(items[0].key, 'paneer');
  } },
  { name: 'recipeItems: breakfast staples', fn() {
    const items = recipeItems('breakfast staples');
    eq(items.length, 3);
  } },
  { name: 'recipeItems: unknown dish returns empty', fn() {
    eq(recipeItems('xyzzy').length, 0);
  } },
];

export default { name: 'basket', tests };
