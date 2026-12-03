// Grocery basket: type your list (or turn a recipe into one) and compare the whole basket across grocery apps — one
// delivery fee per app, each app's order offer (with its minimum order) and your card cashback — plus a split-cart
// suggestion when two or three apps together are at least ₹20 cheaper. Live Instamart prices come from the official
// Swiggy connection, the demo uses sample prices, and any price can be typed in by hand. Nothing is scraped.
//
// Mounted by the Deals page inside the Groceries category: <${BasketView} status=${status} />
//   status: the Deals status ({ demo, ai, platforms: { instamart: { connected } } }) — live Instamart when connected
//   ctx (optional): extra engine context merged into pricing (e.g. { capFor })
//   class (optional): extra class on the root (e.g. 'span-12' when placed straight in the page grid)
import { html, useState, useEffect, useMemo, useRef, cx } from '../lib/ui.js';
import { Card, Icon, Button, Toggle, Field, Empty } from '../components/common.js';
import { useStore, openModal, toast } from '../data/store.js';
import { moneyExact, plural } from '../lib/format.js';
import { platformById, platformInitials, platformLink } from '../core/deal-catalog.js';
import { matchesQuery } from '../core/deals.js';
import { getDeals, allCards, knownOffers, dealsApi } from '../data/deals.js';
import {
  parseBasketText, normalizeLine, formatLine, qtyLabel, lineKey, optimiseSplit, splitSummary, demoBasketTable, demoBasketOffers,
  demoRecipe, recipeItems, DEMO_RECIPES, BASKET_APPS, BASKET_MAX_ITEMS, SPLIT_MIN_SAVING,
} from '../core/basket.js';

/** localStorage key of the last basket (text, compared lines, apps, prices you typed, live Instamart prices). */
export const BASKET_KEY = 'artha.deals.basket';
const EMPTY = [];
const LIVE_STALE_MS = 6 * 3600 * 1000;
const EXAMPLES = [
  { label: 'Weekly staples', text: 'milk 2, eggs 12 pack, atta 5 kg, rice 5 kg, onions 1 kg, tomatoes 1 kg, bread, butter 100 g, curd 400 g, bananas 1 dozen' },
  { label: 'Breakfast', text: 'milk 2, bread, eggs 6, butter 100 g, bananas 6, oats 1 kg, coffee 100 g, honey' },
  { label: 'Monthly stock-up', text: 'atta 5 kg, rice 5 kg, dal 2 kg, oil 2 L, ghee 1 L, sugar 2 kg, tea 500 g' },
  { label: 'Party snacks', text: 'chips 4, 2 x Coke 750 ml, paneer 400 g, namkeen 2, ice cream 1 L, biscuits 3' },
];
const SRC_TEXT = { sample: 'Sample price (demo)', live: 'Live from Instamart', manual: 'Typed by you', saved: 'From a screenshot or price you saved' };
const WALLET_NAMES = { 'wallet:amazonpay': 'Amazon Pay', 'wallet:paytm': 'Paytm', 'wallet:mobikwik': 'MobiKwik', 'wallet:phonepe': 'PhonePe', 'wallet:cred': 'CRED', upi: 'UPI' };

const appName = (id) => { const p = platformById(id); return p.short || p.name; };
const pos = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
const r2 = (n) => Math.round(n * 100) / 100;

function AppMark({ id, size = 36 }) {
  const p = platformById(id);
  return html`<span class="app-logo" style=${`--c:${p.color};--fg:${p.ink || '#fff'};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.34)}px`} aria-hidden="true">${platformInitials(id)}</span>`;
}

function shortLabel(o) {
  if (o.code) return o.code;
  if (o.card) return o.card.cardName ? `${o.card.cardName} card` : `${o.card.bank || o.card.network || 'Bank'} card`;
  if (o.payment) return WALLET_NAMES[o.payment] || 'Wallet';
  return o.title.length > 34 ? `${o.title.slice(0, 33)}…` : o.title;
}

function ago(at) {
  const m = Math.round((Date.now() - Number(at || 0)) / 60000);
  if (!(m >= 1)) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} days ago`;
}

// ------------------------------------------------------------------ storage
function cleanManual(m) {
  const out = {};
  if (!m || typeof m !== 'object') return out;
  for (const p of BASKET_APPS) {
    const row = m[p];
    if (!row || typeof row !== 'object') continue;
    for (const [k, v] of Object.entries(row)) {
      if (v === 'na' || pos(v)) (out[p] = out[p] || {})[k] = v === 'na' ? 'na' : r2(Number(v));
    }
  }
  return out;
}
function cleanLive(l) {
  if (!l || typeof l !== 'object' || !l.cells || typeof l.cells !== 'object') return null;
  const cells = {};
  for (const [k, c] of Object.entries(l.cells)) {
    if (c && typeof c === 'object') cells[k] = { price: pos(c.price), title: typeof c.title === 'string' ? c.title.slice(0, 140) : null, note: typeof c.note === 'string' ? c.note.slice(0, 140) : null };
  }
  return { at: Number(l.at) || 0, cells, offers: Array.isArray(l.offers) ? l.offers.filter((o) => o && typeof o === 'object').slice(0, 20) : [] };
}

/** The last basket saved in this browser (with defaults). */
export function loadBasket() {
  let v = null;
  try { v = JSON.parse(localStorage.getItem(BASKET_KEY) || 'null'); } catch { v = null; }
  const o = v && typeof v === 'object' ? v : {};
  const apps = Array.isArray(o.apps) ? BASKET_APPS.filter((p) => o.apps.includes(p)) : [];
  return {
    text: typeof o.text === 'string' ? o.text.slice(0, 4000) : '',
    lines: Array.isArray(o.lines) ? o.lines.map(normalizeLine).filter(Boolean).slice(0, BASKET_MAX_ITEMS) : [],
    more: Math.max(0, Number(o.more) || 0),
    apps: apps.length ? apps : [...BASKET_APPS],
    manual: cleanManual(o.manual),
    live: cleanLive(o.live),
    subs: !!o.subs,
  };
}
function saveBasket(b) {
  try { localStorage.setItem(BASKET_KEY, JSON.stringify({ v: 1, ...b, at: Date.now() })); } catch { /* private mode / full */ }
}

// ------------------------------------------------------------------ table
/** Prices you saved for groceries (shared screenshots, typed prices) that match a basket item. */
function savedCells(lines, apps, saved) {
  const out = {};
  for (const q of saved || EMPTY) {
    if (!q || q.category !== 'groceries' || !apps.includes(q.platform) || !pos(q.price)) continue;
    for (const l of lines) {
      const key = lineKey(l);
      if ((out[q.platform] && out[q.platform][key]) || !matchesQuery(q, l.name)) continue;
      (out[q.platform] = out[q.platform] || {})[key] = { price: r2(pos(q.price)), source: 'saved', title: [q.title, q.unit].filter(Boolean).join(' · '), offers: Array.isArray(q.offers) ? q.offers : [] };
      break;
    }
  }
  return out;
}

/** Every cell: what you typed > live Instamart > a price you saved > the demo's sample. */
function buildTable(lines, apps, { demo, live, manual, saved }) {
  const sample = demo ? demoBasketTable(lines, apps) : null;
  const fromSaved = savedCells(lines, apps, saved);
  const cells = {};
  const base = {};
  const prices = {};
  const offers = [];
  for (const p of apps) {
    cells[p] = {};
    base[p] = {};
    prices[p] = [];
    lines.forEach((l, i) => {
      const key = lineKey(l);
      let c = { price: null, source: null };
      if (p === 'instamart' && live && live.cells && live.cells[key]) c = { ...live.cells[key], source: 'live' };
      else if (fromSaved[p] && fromSaved[p][key]) { c = fromSaved[p][key]; offers.push(...c.offers.map((o) => ({ ...o, platform: o.platform || p }))); }
      else if (sample) c = { price: sample[p][i].price, source: 'sample' };
      base[p][key] = c;
      const m = manual && manual[p] && manual[p][key];
      if (m === 'na') c = { price: null, source: 'manual' };
      else if (pos(m)) c = { price: m, source: 'manual' };
      cells[p][key] = { ...c, na: c.price == null && !!c.source };
      prices[p].push({ name: l.name, qty: l.qty, unit: l.unit, price: c.price });
    });
  }
  return { cells, base, prices, offers };
}

function errorText(errors) {
  if (!errors) return '';
  const list = Array.isArray(errors) ? errors : typeof errors === 'object' ? Object.values(errors) : [errors];
  return list.map((e) => (typeof e === 'string' ? e : e && (e.message || e.error))).filter(Boolean).slice(0, 2).join(' · ');
}

// ------------------------------------------------------------------ view
export function BasketView({ status, ctx: extra, class: klass }) {
  const s = useStore();
  const demo = s.mode !== 'cloud';
  const st = status || {};
  const live = !demo && !!(st.platforms && st.platforms.instamart && st.platforms.instamart.connected);
  const [b, setB] = useState(loadBasket);
  const update = (patch) => setB((x) => ({ ...x, ...(typeof patch === 'function' ? patch(x) : patch) }));
  useEffect(() => { saveBasket(b); }, [b]);
  const [err, setErr] = useState('');
  const [cellErr, setCellErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [liveErr, setLiveErr] = useState('');
  const [recipeText, setRecipeText] = useState('');
  const [recipeBusy, setRecipeBusy] = useState(false);
  const [recipeErr, setRecipeErr] = useState('');
  const [recipe, setRecipe] = useState(null);

  const d = getDeals();
  const saved = d.saved.length ? d.saved : EMPTY;
  const table = useMemo(() => buildTable(b.lines, b.apps, { demo, live: b.live, manual: b.manual, saved }), [b.lines, b.apps, b.live, b.manual, demo, saved]);
  const ctx = useMemo(() => ({
    offers: [...knownOffers(), ...(demo ? demoBasketOffers() : []), ...((b.live && b.live.offers) || []), ...table.offers],
    cards: allCards(), memberships: d.memberships, newUser: d.newUser, allowSubstitutes: !!b.subs, ...(extra || {}),
  }), [s.profile, s.accounts, extra, demo, b.live, table, b.subs]);
  const result = useMemo(() => (b.lines.length ? optimiseSplit(table.prices, ctx) : null), [table, ctx]);

  async function fetchLive(lines) {
    setBusy(true);
    setLiveErr('');
    try {
      const data = await dealsApi({ action: 'basket', items: lines.map(({ name, qty, unit }) => ({ name, qty, unit })), platforms: ['instamart'] });
      const cells = {};
      const offers = [];
      (Array.isArray(data.lines) ? data.lines : []).forEach((row, i) => {
        if (!row) return;
        const l = lines.find((x) => x.name.toLowerCase() === String(row.name || '').toLowerCase()) || lines[i];
        if (!l) return;
        const q = row.quote && typeof row.quote === 'object' ? row.quote : null;
        const price = q ? pos(q.price) : null;
        cells[lineKey(l)] = { price: price ? r2(price) : null, title: q && q.title ? [q.title, q.unit].filter(Boolean).join(' · ') : null, note: row.note || (price ? null : 'Not found on Instamart') };
        if (q && Array.isArray(q.offers)) for (const o of q.offers) if (o && typeof o === 'object') offers.push({ ...o, platform: o.platform || 'instamart' });
      });
      const msg = errorText(data.errors);
      if (msg) setLiveErr(msg);
      update({ live: { at: Date.now(), cells, offers: offers.slice(0, 20) } });
    } catch (e) {
      setLiveErr(e.message || 'Couldn’t get Instamart prices');
    }
    setBusy(false);
  }

  async function compare(e, nextText) {
    if (e && e.preventDefault) e.preventDefault();
    const text = nextText != null ? nextText : b.text;
    if (!text.trim()) { setErr('Type your list first — e.g. milk 2, eggs 12 pack, atta 5 kg'); return; }
    const all = parseBasketText(text, { max: Infinity });
    if (!all.length) { setErr('Couldn’t find any items in that. Try “milk 2, eggs 12 pack, atta 5 kg”.'); return; }
    setErr('');
    setCellErr('');
    const lines = all.slice(0, BASKET_MAX_ITEMS);
    update({ text, lines, more: all.length - lines.length });
    if (live && b.apps.includes('instamart')) await fetchLive(lines);
  }

  function clearAll() {
    update({ text: '', lines: [], more: 0, manual: {}, live: null });
    setErr(''); setCellErr(''); setLiveErr(''); setRecipe(null);
  }

  function toggleApp(p) {
    const on = b.apps.includes(p);
    if (on && b.apps.length === 1) { toast('Keep at least one app to compare', { icon: 'info' }); return; }
    update({ apps: on ? b.apps.filter((x) => x !== p) : BASKET_APPS.filter((x) => x === p || b.apps.includes(x)) });
    if (!on && p === 'instamart' && live && b.lines.length && !b.live) fetchLive(b.lines);
  }

  /** A typed cell: number → your price; "–"/"x"/"0" → not on this app; empty → back to the app's price. */
  function commitCell(p, key, raw) {
    const t = String(raw == null ? '' : raw).trim();
    const was = table.base[p] && table.base[p][key];
    let v;
    if (!t) v = undefined;
    else if (/^(?:-+|–|—|x|na|n\/a|none|0+)$/i.test(t)) v = 'na';
    else {
      const n = Number(t.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, ''));
      if (!Number.isFinite(n) || n <= 0 || n > 100000) { setCellErr(`“${t.slice(0, 24)}” isn’t a price. Type a number like 64, or – if the app doesn’t have it.`); return; }
      v = r2(n);
    }
    setCellErr('');
    update((x) => {
      const manual = { ...x.manual, [p]: { ...((x.manual || {})[p] || {}) } };
      const same = v === undefined || (typeof v === 'number' && was && was.price === v) || (v === 'na' && was && was.source && was.price == null);
      if (same) delete manual[p][key]; else manual[p][key] = v;
      if (!Object.keys(manual[p]).length) delete manual[p];
      return { manual };
    });
  }

  const onList = () => new Set(parseBasketText(b.text, { max: Infinity }).map((l) => l.name.toLowerCase()));
  const showRecipe = (r) => {
    const have = onList();
    setRecipe({ ...r, items: r.items.map((it) => { const already = have.has(it.name.toLowerCase()); return { ...it, already, on: !it.pantry && !already }; }) });
  };
  async function getRecipe(e) {
    if (e && e.preventDefault) e.preventDefault();
    const t = recipeText.trim();
    if (!t) { setRecipeErr('Type a dish, e.g. paneer butter masala for 4'); return; }
    setRecipeErr('');
    if (demo) {
      const r = demoRecipe(t);
      if (r) showRecipe(r);
      else setRecipeErr(`In the demo, try ${DEMO_RECIPES.map((x) => x.name).join(', ')}. Once you sign in, any dish works.`);
      return;
    }
    setRecipeBusy(true);
    try {
      const r = recipeItems(await dealsApi({ action: 'recipe', text: t.slice(0, 300) }));
      if (r.items.length) showRecipe(r);
      else setRecipeErr('Couldn’t get ingredients for that. Try the dish name, e.g. “veg pulao for 4”.');
    } catch (e2) {
      setRecipeErr(e2.message || 'Couldn’t get the ingredients');
    }
    setRecipeBusy(false);
  }
  function addRecipe() {
    const have = onList();
    const fresh = recipe.items.filter((it) => it.on && !have.has(it.name.toLowerCase()));
    if (!fresh.length) { toast('Those are already on your list', { icon: 'info' }); return; }
    const text = [b.text.trim(), ...fresh.map(formatLine)].filter(Boolean).join('\n');
    toast(`${plural(fresh.length, 'item')} added from ${recipe.title}`, { tone: 'success', icon: 'shopping_basket' });
    setRecipe(null);
    setRecipeText('');
    update({ text });
    compare(null, text);
  }

  const scrollToConnect = (e) => {
    const el = document.getElementById('deal-connect');
    if (!el) return;
    e.preventDefault();
    el.scrollIntoView({ behavior: 'smooth' });
  };

  const lines = b.lines;
  const priced = result ? new Map(result.ranked.map((r) => [r.platform, r])) : new Map();
  const cheapest = result ? new Map(result.items.map((it) => [it.key, it.cheapest])) : new Map();
  const picks = new Set();
  if (result && result.split) for (const part of result.split.parts) for (const it of part.items) picks.add(`${part.platform}|${lineKey(it)}`);
  const usesLive = !!(b.live && b.apps.includes('instamart') && lines.some((l) => b.live.cells[lineKey(l)]));
  const usesSaved = b.apps.some((p) => lines.some((l) => table.cells[p] && table.cells[p][lineKey(l)] && table.cells[p][lineKey(l)].source === 'saved'));
  const typed = Object.keys(b.manual).length > 0;

  const tableSub = [
    demo ? 'Sample prices in the demo — sign in and connect Swiggy for live Instamart prices' : null,
    usesLive ? `Live Instamart prices · ${ago(b.live.at)}` : null,
    !demo && !usesLive ? 'Type the prices you see in each app' : null,
    'tap any price to change it',
  ].filter(Boolean).join(' · ');

  return html`<div class=${cx('basket col gap-16', klass)}>
    <${Card} class="bk-input" title="Grocery basket" sub="Your whole list on every app: one delivery fee per app, the best offer and your card’s cashback — and whether splitting the order is worth it.">
      <form class="bk-form" noValidate onSubmit=${compare}>
        <${Field} label="Your list" htmlFor="bk-list" error=${err} hint="Comma-separated or one per line. Quantities like 2, 500 g, 1 L or 12 pack are understood.">
          <textarea id="bk-list" class="textarea bk-text" rows="3" aria-invalid=${!!err} placeholder="milk 2, eggs 12 pack, atta 5 kg — or one item per line"
            value=${b.text} onInput=${(e) => { update({ text: e.currentTarget.value }); if (err) setErr(''); }}></textarea>
        <//>
        <div class="row wrap gap-6 bk-examples"><span class="xs muted">Try:</span>${EXAMPLES.map((ex) => html`<button type="button" class="chip" onClick=${() => { update({ text: ex.text }); compare(null, ex.text); }}>${ex.label}</button>`)}</div>
        <div class="bk-apps" role="group" aria-label="Apps to compare">
          <span class="xs muted">Apps:</span>
          ${BASKET_APPS.map((p) => {
            const on = b.apps.includes(p);
            return html`<button type="button" class=${cx('bk-app', on && 'on')} aria-pressed=${on} style=${`--c:${platformById(p).color}`} onClick=${() => toggleApp(p)}>
              <${AppMark} id=${p} size=${18} />${appName(p)}${on && html`<${Icon} name="check" size=${14} />`}</button>`;
          })}
        </div>
        <div class="bk-actions">
          <${Button} type="submit" icon="shopping_cart" loading=${busy}>Compare basket<//>
          <${Button} variant="secondary" icon="add_photo_alternate" onClick=${() => openModal('deal-share', { category: 'groceries', basket: true })}>Share cart screenshot<//>
          ${(b.text || lines.length > 0) && html`<${Button} variant="ghost" icon="close" onClick=${clearAll}>Clear<//>`}
        </div>
      </form>

      <form class="bk-recipe" noValidate onSubmit=${getRecipe}>
        <label class="bk-label" for="bk-recipe"><${Icon} name="menu_book" size=${18} />Recipe → basket</label>
        <div class="bk-recipe-row">
          <input id="bk-recipe" class="input" aria-invalid=${!!recipeErr} placeholder="e.g. paneer butter masala for 4" value=${recipeText}
            onInput=${(e) => { setRecipeText(e.currentTarget.value); if (recipeErr) setRecipeErr(''); }} />
          <${Button} type="submit" variant="secondary" icon="auto_awesome" loading=${recipeBusy}>Get ingredients<//>
        </div>
        ${recipeErr && html`<span class="field-error" role="alert">${recipeErr}</span>`}
        ${demo && !recipe && html`<div class="row wrap gap-6"><span class="xs muted">Sample recipes:</span>${DEMO_RECIPES.map((r) => html`<button type="button" class="chip" onClick=${() => { setRecipeText(r.name); setRecipeErr(''); showRecipe(demoRecipe(r.name)); }}>${r.name}</button>`)}</div>`}
        ${recipe && html`<div class="bk-recipe-result">
          <div class="row between gap-8"><b class="small">${recipe.title}</b>${recipe.sample && html`<span class="badge">Sample recipe</span>`}</div>
          <div class="row wrap gap-6 mt-8">${recipe.items.map((it, i) => (it.already
            ? html`<span class="chip ghost" title="Already on your list"><${Icon} name="check_circle" />${it.name} (on your list)</span>`
            : html`<button type="button" class=${cx('chip', it.on ? 'sel' : 'ghost')} style="--c:#2E9E6A" aria-pressed=${it.on}
              onClick=${() => setRecipe((r) => ({ ...r, items: r.items.map((x, j) => (j === i ? { ...x, on: !x.on } : x)) }))}>
            <${Icon} name=${it.on ? 'check' : 'add'} />${it.name}${qtyLabel(it) ? ` · ${qtyLabel(it)}` : ''}${it.pantry ? ' (pantry)' : ''}</button>`))}</div>
          ${recipe.items.some((it) => it.pantry && !it.already) && html`<p class="xs faint mt-8">Pantry staples are left out — tap one to add it.</p>`}
          <div class="row wrap gap-8 mt-8">
            <${Button} size="sm" icon="add" disabled=${!recipe.items.some((it) => it.on && !it.already)} onClick=${addRecipe}>Add ${plural(recipe.items.filter((it) => it.on && !it.already).length, 'item')} to the basket<//>
            <${Button} size="sm" variant="ghost" onClick=${() => setRecipe(null)}>Cancel<//>
          </div>
        </div>`}
      </form>
    <//>

    ${lines.length > 0 && html`<${Card} class="bk-prices" title=${`${plural(lines.length, 'item')} on ${plural(b.apps.length, 'app')}`} sub=${tableSub}
        action=${live && b.apps.includes('instamart') && html`<${Button} size="sm" variant="ghost" icon="sync" loading=${busy} onClick=${() => fetchLive(lines)}>${b.live ? 'Refresh Instamart' : 'Get Instamart prices'}<//>`}>
      ${!demo && !live && b.apps.includes('instamart') && html`<div class="callout info mb-12"><${Icon} name="bolt" /><span>Live Instamart prices need a one-time Swiggy connection (<a href="#/deals" onClick=${scrollToConnect}>Live prices</a>). Until then, type what you see in each app or share a cart screenshot.</span></div>`}
      ${liveErr && html`<div class="callout warn mb-12"><${Icon} name="info" /><span>Instamart: ${liveErr}</span></div>`}
      ${usesLive && Date.now() - b.live.at > LIVE_STALE_MS && html`<p class="xs warn-text mb-12">Instamart prices are from ${ago(b.live.at)} — refresh before you order.</p>`}
      <div class="bk-table-wrap">
        <table class="bk-table">
          <thead><tr>
            <th scope="col" class="bk-item">Item</th>
            ${b.apps.map((p) => html`<th scope="col"><span class="bk-app-h"><${AppMark} id=${p} size=${22} /><span>${appName(p)}</span></span></th>`)}
          </tr></thead>
          <tbody>${lines.map((l) => {
            const key = lineKey(l);
            return html`<tr key=${key}>
              <th scope="row" class="bk-item"><span class="bk-name">${l.name}</span>${qtyLabel(l) && html`<small>${qtyLabel(l)}</small>`}</th>
              ${b.apps.map((p) => html`<td><${PriceCell} key=${`${p}|${key}`} cell=${table.cells[p][key]} label=${`${l.name} on ${appName(p)}`}
                best=${cheapest.get(key) === p && b.apps.length > 1} pick=${picks.has(`${p}|${key}`)} onCommit=${(raw) => commitCell(p, key, raw)} /></td>`)}
            </tr>`;
          })}</tbody>
          <tfoot><tr>
            <th scope="row" class="bk-item">After fees & offers</th>
            ${b.apps.map((p) => {
              const r = priced.get(p);
              return html`<td class="bk-total">${r ? html`<b class="num">${moneyExact(r.final)}</b>${!r.complete && html`<small class="warn-text">${r.missing.length} missing</small>`}` : html`<span class="faint">—</span>`}</td>`;
            })}
          </tr></tfoot>
        </table>
      </div>
      ${cellErr && html`<span class="field-error mt-8" role="alert">${cellErr}</span>`}
      <div class="bk-legend xs muted">
        ${demo && html`<span><i class="bk-dot sample"></i>Sample price</span>`}
        ${usesLive && html`<span><i class="bk-dot live"></i>Live Instamart · Powered by Swiggy</span>`}
        ${usesSaved && html`<span><i class="bk-dot saved"></i>From your screenshot / saved price</span>`}
        ${typed && html`<span><i class="bk-dot manual"></i>Typed by you</span>`}
        <span><i class="bk-dot best"></i>Cheapest for the item</span>
        ${result && result.split && html`<span><i class="bk-dot pick"></i>In the suggested split</span>`}
        <span>Type – if an app doesn’t have it; clear a box to undo.</span>
        ${b.apps.length > 3 && html`<span class="bk-swipe">Swipe the table sideways for more apps →</span>`}
      </div>
      ${b.more > 0 && html`<p class="xs warn-text mt-8">Only the first ${BASKET_MAX_ITEMS} items are compared (${plural(b.more, 'more item')} left out).</p>`}
    <//>`}

    ${result && html`<${BasketResults} result=${result} lines=${lines} subs=${b.subs} onSubs=${(v) => update({ subs: v })} maxAddOn=${d.maxAddOn} demo=${demo} usesLive=${usesLive} />`}
  </div>`;
}

function PriceCell({ cell, label, best, pick, onCommit }) {
  const [draft, setDraft] = useState(null);
  const dirty = useRef(false); // refs, not state: a quick type-then-blur must still commit
  const skip = useRef(false);
  const c = cell || { price: null, source: null };
  const value = draft != null ? draft : c.price != null ? String(c.price) : '';
  const title = [label, c.title, c.note, SRC_TEXT[c.source]].filter(Boolean).join(' · ');
  return html`<span class="bk-cellbox">
    <input class=${cx('bk-cell num', best && 'best', pick && 'pick', c.na && 'na', c.source && `src-${c.source}`)} inputmode="decimal" enterkeyhint="done" autocomplete="off"
      aria-label=${label} title=${title} value=${value} placeholder=${c.na ? '—' : '₹'}
      onFocus=${(e) => e.currentTarget.select()}
      onInput=${(e) => { dirty.current = true; setDraft(e.currentTarget.value); }}
      onBlur=${(e) => {
        const commit = dirty.current && !skip.current;
        dirty.current = false;
        skip.current = false;
        setDraft(null);
        if (commit) onCommit(e.currentTarget.value);
      }}
      onKeyDown=${(e) => {
        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); }
        else if (e.key === 'Escape') { skip.current = true; e.currentTarget.blur(); }
      }} />
    ${c.source && c.source !== 'sample' && html`<i class=${cx('bk-dot', c.source)} title=${SRC_TEXT[c.source]}></i>`}
  </span>`;
}

function OpenLink({ platform, names, variant = 'secondary' }) {
  const link = platformLink(platform, names[0] || '');
  if (!link.url) return null;
  const onClick = async (e) => {
    e.preventDefault();
    try { await navigator.clipboard.writeText(names.join(', ')); } catch { /* clipboard blocked */ }
    toast(`Your ${appName(platform)} list is copied — search each item in the app`, { icon: 'content_copy' });
    window.open(link.url, '_blank', 'noopener');
  };
  return html`<a class=${`btn btn-sm btn-${variant}`} href=${link.url} target="_blank" rel="noopener" onClick=${onClick}><${Icon} name="open_in_new" />Open in ${appName(platform)}</a>`;
}

function BasketResults({ result, lines, subs, onSubs, maxAddOn, demo, usesLive }) {
  const { best, split, bestSplit, ranked, unpriced, empty } = result;
  if (!ranked.length) {
    return html`<${Card} class="bk-results"><${Empty} icon="shopping_basket" title="No prices yet">${demo ? 'Pick at least one app above.' : 'Type the prices you see in each app in the table above, or share a cart screenshot — Artha does the maths.'}<//><//>`;
  }
  const incomplete = ranked.some((r) => !r.complete);
  const winner = best ? ranked.find((r) => r.platform === best.platform) : null;
  const runnerUp = winner ? ranked.find((r) => r !== winner && r.eligible) : null;
  const title = best ? `Cheapest: ${platformById(best.platform).name} · ${moneyExact(best.final)}` : 'No app has everything on your list';
  const sub = best
    ? [runnerUp ? `${moneyExact(Math.max(0, runnerUp.compare - best.compare))} less than ${appName(runnerUp.platform)}` : null, best.complete ? 'everything on your list' : `missing ${best.missing.join(', ')}`, 'after fees, the best offer and card cashback'].filter(Boolean).join(' · ')
    : split ? 'Splitting the order gets you everything — see below.' : 'Turn on substitutes below, or add the missing prices.';
  return html`<${Card} class="bk-results" title=${title} sub=${sub}>
    ${split && html`<div class="bk-split" role="note">
      <div class="bk-split-head"><${Icon} name="savings" />
        <div class="grow min0">
          <b>${split.reason === 'cheaper' ? `Split your order — ${moneyExact(split.saving)} less` : 'Split your order to get everything'}</b>
          <div class="small">${splitSummary(split)}</div>
        </div>
      </div>
      <div class="bk-parts">${split.parts.map((part) => html`<div class="bk-part">
        <div class="bk-part-head">
          <${AppMark} id=${part.platform} size=${30} />
          <b class="small grow min0">${platformById(part.platform).name}<span class="xs muted"> · ${plural(part.items.length, 'item')}</span></b>
          <b class="num bk-part-price">${moneyExact(part.final)}</b>
        </div>
        <div class="xs bk-part-items">${part.items.map((i) => `${i.name}${qtyLabel(i) ? ` (${qtyLabel(i)})` : ''}`).join(', ')}</div>
        <div class="xs faint">${moneyExact(part.subtotal)} + ${moneyExact(part.feesTotal)} fees${part.feesExact ? '' : ' est.'}${part.instant ? ` − ${moneyExact(part.instant)} off` : ''}${part.cashback ? ` · ${moneyExact(part.cashback)} back` : ''}</div>
        <div><${OpenLink} platform=${part.platform} names=${part.items.map((i) => i.name)} variant="ghost" /></div>
      </div>`)}</div>
      <p class="xs mt-8">${split.reason === 'cheaper' && best
        ? `${moneyExact(split.final)} in all vs ${moneyExact(best.compare)} on ${appName(best.platform)} alone — extra delivery and platform fees included.`
        : `${moneyExact(split.final)} in all for everything on your list.`}</p>
    </div>`}
    ${!split && bestSplit && best && html`<p class="bk-note xs muted"><${Icon} name="info" size=${16} /><span>${bestSplit.saving > 0
      ? `Splitting across ${bestSplit.parts.map((p) => appName(p.platform)).join(' + ')} would save only ${moneyExact(bestSplit.saving)} — not worth a second delivery (we suggest it from ₹${SPLIT_MIN_SAVING}).`
      : 'Splitting the order wouldn’t save anything once the extra delivery and platform fees are added.'}</span></p>`}

    <div class="deal-list">${ranked.map((row, i) => html`<${AppRow} key=${row.platform} row=${row} first=${i === 0 && row.eligible} maxAddOn=${maxAddOn} demo=${demo} live=${usesLive && row.platform === 'instamart'} />`)}</div>

    ${incomplete && html`<div class="mt-12 deal-toggles"><${Toggle} id="bk-subs" checked=${subs} onChange=${onSubs} label="Also rank apps that miss an item (I’ll pick a substitute there)" /></div>`}
    ${subs && incomplete && html`<p class="xs faint mt-4">Missing items are counted at the typical price on the other apps, so totals stay comparable.</p>`}
    ${unpriced.length > 0 && html`<p class="xs warn-text mt-8">No price yet for ${unpriced.join(', ')} — type one in the table to include ${unpriced.length === 1 ? 'it' : 'them'}.</p>`}
    ${empty.length > 0 && html`<p class="xs muted mt-8">No prices yet from ${empty.map(appName).join(', ')}.</p>`}
    <p class="xs faint mt-12">Fees marked est. are typical amounts until you type the app’s real bill. Offers change at checkout — check the total in the app before paying.</p>
  <//>`;
}

function AppRow({ row, first, maxAddOn, demo, live }) {
  const plat = platformById(row.platform);
  const near = (row.locked || []).find((l) => {
    if (!(l.gap > 0 && l.gap <= Math.max(0, Number(maxAddOn) || 0))) return false;
    const o = l.offer;
    const est = o.type === 'flat' ? o.value : o.type === 'percent' ? Math.min(((row.subtotal + l.gap) * o.value) / 100, o.max || Infinity) : 0;
    return est > row.instant;
  });
  return html`<article class=${cx('deal-row bk-row', first && 'best')}>
    <div class="dr-main">
      <${AppMark} id=${row.platform} />
      <div class="grow min0">
        <div class="dr-title"><b>${plat.name}</b>
          ${first && html`<span class="badge pos">Lowest total</span>`}
          ${!row.complete && html`<span class="badge warn">${row.missing.length} missing</span>`}
          ${demo && html`<span class="badge">Sample</span>`}
          ${live && html`<span class="badge pos">Live</span>`}
        </div>
        <div class="xs muted dr-meta">${plural(row.items.length, 'item')} · ${moneyExact(row.subtotal)} + ${moneyExact(row.feesTotal)} fees${row.feesExact ? '' : ' est.'}</div>
        ${row.offersApplied.length > 0 && html`<div class="dr-applied">${row.offersApplied.map((a) => html`<span class="dr-offer" title=${a.offer.title}>
          <${Icon} name=${a.cashback ? 'savings' : a.offer.card ? 'credit_card' : 'local_offer'} size=${14} /><span class="t">${shortLabel(a.offer)}</span>
          <b>${a.instant ? `−${moneyExact(a.instant)}` : `${moneyExact(a.cashback)} back`}</b></span>`)}</div>`}
        ${!row.complete && html`<div class="xs warn-text bk-missing">Missing: ${row.missing.join(', ')}${row.eligible && row.subEstimate ? ` · ≈ ${moneyExact(row.subEstimate)} counted for substitutes` : ''}</div>`}
      </div>
      <div class="dr-price">
        <b class="num">${moneyExact(row.final)}</b>
        <small>${row.cashback ? `pay ${moneyExact(row.payNow)} · ${moneyExact(row.cashback)} back` : row.instant > 0 ? `${moneyExact(row.instant)} off` : 'no offer'}</small>
      </div>
    </div>
    ${near && html`<div class="dr-tip"><${Icon} name="lightbulb" size=${16} /><span>Just <b>${moneyExact(near.gap)}</b> short of <b>${near.offer.code || near.offer.title}</b> on ${appName(row.platform)} — worth it if you need something else anyway.</span></div>`}
    ${row.card && row.offersApplied.some((a) => a.offer.card) && html`<p class="xs mt-8">Pay with <b>${row.card.name}</b>${row.card.owned === false ? ' (a card you’re comparing)' : ''}.</p>`}
    <div class="dr-actions">
      <${OpenLink} platform=${row.platform} names=${row.items.map((i) => i.name)} />
      ${live && html`<span class="xs faint dr-powered">Powered by Swiggy</span>`}
    </div>
  </article>`;
}
