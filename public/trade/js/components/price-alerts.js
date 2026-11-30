// Your own price alerts — "tell me when BTC reaches 60,000". Each fires once. The browser checks them
// every few seconds while the site is open; the worker checks them 24/7 and also sends Telegram.
import { html, useState, useEffect, useRef } from '../../../js/lib/ui.js';
import { useT, prices, addPriceAlert, removePriceAlert, closePriceAlert, toast } from '../store.js';
import { Modal, Button, Field, Seg, Icon, Coin, Empty, timeAgo } from '../kit.js';
import { ASSETS, MARKETS, fmtPrice } from '../core/markets.js';
import { activeLevels } from '../core/alerts.js';

const STEPS = [-5, -2, -1, 1, 2, 5];
const roundFor = (asset, v) => Number(Number(v).toFixed((MARKETS[asset] && MARKETS[asset].dp) ?? 2));
const levelsOf = (s) => (s.settings && s.settings.alerts && Array.isArray(s.settings.alerts.levels) ? s.settings.alerts.levels : []);

export function PriceAlertModal({ asset: a0, price: p0 }) {
  const s = useT();
  const [asset, setAsset] = useState(MARKETS[a0] ? a0 : s.selected || 'BTC');
  const now = prices()[asset] || 0;
  const [price, setPrice] = useState(() => (p0 > 0 ? String(roundFor(asset, p0)) : now > 0 ? String(roundFor(asset, now)) : ''));
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const input = useRef(null);
  useEffect(() => { setTimeout(() => input.current && input.current.select(), 60); }, []);
  const target = Number(price);
  const dist = now > 0 && target > 0 ? target / now - 1 : null;
  const up = !(now > 0) || target >= now;

  async function save() {
    if (!(target > 0)) { setErr('Enter a price above zero.'); return; }
    setBusy(true);
    setErr(null);
    try {
      await addPriceAlert({ asset, price: target, note });
      toast(`Alert set: ${asset} ${up ? '≥' : '≤'} ${fmtPrice(asset, target)}`, { tone: 'good', icon: 'notifications_active' });
      closePriceAlert();
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }
  const pick = (a) => { setAsset(a); const p = prices()[a]; if (p > 0) setPrice(String(roundFor(a, p))); };

  return html`<${Modal} title="Price alert" onClose=${closePriceAlert} footer=${html`<${Button} variant="ghost" onClick=${closePriceAlert}>Cancel<//><${Button} variant="primary" icon="notifications_active" loading=${busy} onClick=${save}>Set alert<//>`}>
    <form class="col gap-12" noValidate onSubmit=${(e) => { e.preventDefault(); save(); }}>
      <${Seg} block options=${ASSETS.map((a) => ({ value: a, label: a }))} value=${asset} onChange=${(v) => { pick(v); setErr(null); }} />
      <${Field} label=${`Alert me when ${asset} reaches`} htmlFor="pa-price" error=${err}>
        <div class="ig"><input id="pa-price" ref=${input} class="input mono" type="number" step="any" min="0" inputmode="decimal" aria-invalid=${!!err} value=${price} onInput=${(e) => { setPrice(e.currentTarget.value); setErr(null); }} aria-label="Alert price" /><span class="suffix">USD</span></div>
      <//>
      ${now > 0 && html`<div class="row wrap gap-6">${STEPS.map((st) => html`<button type="button" class="chip" key=${st} onClick=${() => { setPrice(String(roundFor(asset, now * (1 + st / 100)))); setErr(null); }}>${st > 0 ? '+' : '−'}${Math.abs(st)}%</button>`)}</div>`}
      <p class="small text2">${now > 0
        ? html`${asset} is at <b class="num">${fmtPrice(asset, now)}</b>${dist != null ? html` — this fires when it ${up ? 'rises' : 'falls'} to <b class="num">${fmtPrice(asset, target)}</b> (<span class=${up ? 'up' : 'down'}>${dist >= 0 ? '+' : '−'}${Math.abs(dist * 100).toFixed(2)}%</span>).` : '.'}`
        : 'Waiting for the live price…'}</p>
      <${Field} label="Note (optional)"><input class="input" maxlength="80" placeholder="e.g. range high — check the 1h close" value=${note} onInput=${(e) => setNote(e.currentTarget.value)} /><//>
      <p class="xs muted">You get a toast and a chime here (plus a browser notification if you enabled it), and alerts on Telegram when enabled. Each alert fires once.</p>
      <button type="submit" class="hidden" aria-hidden="true" tabindex="-1"></button>
    </form>
  <//>`;
}

/** Active price alerts (and, unless compact, the last few that fired) with distance to the live price. */
export function PriceAlertList({ compact = false }) {
  const s = useT();
  const all = levelsOf(s);
  const act = activeLevels(all);
  const rows = compact ? act : [...act, ...all.filter((l) => !act.includes(l))];
  if (!rows.length) {
    return compact ? null : html`<${Empty} icon="add_alert" title="No price alerts yet">Set one from the chart (“Set alert”), the bell or here — for example “BTC reaches 60,000”.<//>`;
  }
  const px = prices();
  return html`<div class=${`pa-list ${compact ? 'compact' : ''}`}>${rows.map((l) => {
    const on = act.includes(l);
    const p = px[l.asset];
    const d = p > 0 ? l.price / p - 1 : null;
    const status = on ? (d != null ? `${d >= 0 ? '+' : '−'}${Math.abs(d * 100).toFixed(2)}% away` : 'waiting for price') : `fired ${timeAgo(l.triggered_at)} ago`;
    return html`<div class=${`pa-row ${on ? '' : 'done'}`} key=${l.id}>
      <${Coin} asset=${l.asset} size=${compact ? 18 : 22} />
      <div class="pa-main">
        <b class="num">${l.asset} ${l.dir === 'below' ? '≤' : '≥'} ${fmtPrice(l.asset, l.price)}</b>
        <span class="xs muted truncate">${status}${l.note ? ` · ${l.note}` : ''}</span>
      </div>
      <button class="icon-btn" title="Delete alert" aria-label=${`Delete ${l.asset} alert at ${l.price}`} onClick=${() => removePriceAlert(l.id).catch((e) => toast(e.message, { tone: 'bad' }))}><${Icon} name="close" /></button>
    </div>`;
  })}</div>`;
}
