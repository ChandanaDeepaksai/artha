// Stocks: every holding from every broker, valued with the latest available prices.
import { html, useState, useMemo, useEffect, useRef, cx } from '../lib/ui.js';
import { Card, Icon, Button, Badge, Empty, Modal, Field, Segmented } from '../components/common.js';
import { Donut } from '../components/charts.js';
import {
  useStore, getPortfolio, getQuotes, refreshQuotes, saveBrokerHoldings, removeBroker, openModal, closeModal, confirmDialog, toast,
  startBrokerLogin, completeBrokerLogin, connectWithToken,
} from '../data/store.js';
import { useRoute, setQuery } from '../lib/router.js';
import { money, pct, plural, moneyParts } from '../lib/format.js';
import { parseCSV } from '../core/csv.js';
import { readXlsx, isZip } from '../core/xlsx.js';
import {
  BROKERS, brokerById, brokerInitials, parseHoldingsRows, parseHoldingsSheets, portfolioSummary, cleanSymbol, toNumber, holdingKind,
} from '../core/holdings.js';
import { timeAgo } from './settings.js';

const PALETTE = ['#0E5A4A', '#1A7A63', '#5FAE8F', '#B88A2E', '#E9CF8F', '#3460A8', '#8667D0', '#D4507F', '#E2734F', '#66758A'];
const signed = (v, opts = {}) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${money(Math.abs(v), opts)}`;
const signedPct = (r) => (r == null ? '—' : `${r > 0 ? '+' : r < 0 ? '−' : ''}${pct(Math.abs(r), 2)}`);
const tone = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');

/** Refreshes prices (and the linked account balances) when the app opens, at most every 15 minutes. */
export function refreshHoldingsInBackground() {
  const q = getQuotes();
  if (Date.now() - (q.savedAt || 0) > 15 * 60 * 1000) setTimeout(() => refreshQuotes(), 2500);
}

export function BrokerLogo({ id, size = 36 }) {
  const b = brokerById(id);
  return html`<span class="broker-logo" style=${`--c:${b.color};width:${size}px;height:${size}px;font-size:${Math.round(size * 0.36)}px`} aria-hidden="true">${brokerInitials(b)}</span>`;
}

function useSummary(s) {
  const q = getQuotes();
  const pf = getPortfolio();
  return useMemo(() => portfolioSummary(pf.brokers, q.quotes, q.resolved), [s.dataVersion, q.at, q.savedAt, q.loading]);
}

// ------------------------------------------------------------------ page
export function Stocks() {
  const s = useStore();
  const route = useRoute();
  const q = getQuotes();
  const pf = getPortfolio();
  const sum = useSummary(s);
  const hasBrokers = Object.keys(pf.brokers).length > 0;

  useEffect(() => {
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'hidden') refreshQuotes();
    };
    refreshQuotes();
    const timer = setInterval(refreshWhenVisible, 5 * 60 * 1000);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
    };
  }, []);
  useEffect(() => {
    if (route.query.connect) completeBrokerLogin(route.query).finally(() => setQuery({ connect: null, code: null, state: null, error: null, request_token: null, auth_code: null, auth_token: null, status: null }));
  }, [route.query.connect]);

  if (!hasBrokers) return html`<div class="page"><${ConnectIntro} /></div>`;
  const p = moneyParts(sum.value);
  const liveCount = sum.combined.filter((r) => r.live).length; // same unit as the "N holdings" label (combined across brokers)
  const top = sum.combined.slice(0, 7);
  const rest = sum.combined.slice(7);
  const alloc = [...top.map((r, i) => ({ label: r.symbol || r.name, value: r.value, share: r.weight, color: PALETTE[i % PALETTE.length] })),
    ...(rest.length ? [{ label: `${rest.length} more`, value: rest.reduce((a, r) => a + r.value, 0), share: rest.reduce((a, r) => a + r.weight, 0), color: '#C9CFD6' }] : [])];

  return html`<div class="page">
    <div class="grid">
      <section class="card hero span-12 stocks-hero">
        <div class="row between start wrap gap-16">
          <div>
            <span class="label">Stocks & ETFs · ${plural(sum.count, 'holding')}</span>
            <div class="hero-amount num">${p.sign}<span class="sym">${p.symbol}</span>${p.int}</div>
            <div class="row gap-8 mt-12 wrap">
              <span class="chip-glass"><${Icon} name=${sum.pnl >= 0 ? 'trending_up' : 'trending_down'} />${signed(sum.pnl, { compact: true })} (${signedPct(sum.pnlPct)}) overall</span>
              <span class="chip-glass"><${Icon} name="today" />${signed(sum.day, { compact: true })} today${sum.dayPct != null ? ` (${signedPct(sum.dayPct)})` : ''}</span>
              <span class="chip-glass"><${Icon} name="savings" />${money(sum.invested, { compact: true })} invested</span>
            </div>
          </div>
          <div class="row gap-8 wrap">
            <button class="btn btn-sm btn-glass" onClick=${() => refreshQuotes({ force: true })} disabled=${q.loading}><${Icon} name="refresh" />${q.loading ? 'Updating…' : 'Refresh prices'}</button>
            <button class="btn btn-sm btn-glass" onClick=${() => openModal('broker')}><${Icon} name="add_link" />Add broker</button>
          </div>
        </div>
        <p class="xs mt-16" style="color:rgba(244,247,245,.7)">${q.loading ? 'Getting the latest prices…' : q.error ? q.error : liveCount ? `Latest available prices for ${liveCount} of ${sum.combined.length} holdings · updated ${timeAgo(q.savedAt)} · may be delayed up to 15 minutes` : 'Showing the last known prices from your broker'} · Counted in your net worth under Portfolio → Investments.</p>
      </section>

      <${Card} class="span-5" title="Allocation" sub="Share of your stock portfolio">
        <div class="col gap-16" style="align-items:center">
          <${AllocDonut} data=${alloc} total=${sum.value} />
        </div>
      <//>

      <div class="span-7 stack">
      <${Card} title="Your brokers" sub="Each broker is also an investment account in your net worth"
        action=${html`<${Button} size="sm" variant="secondary" icon="add_link" onClick=${() => openModal('broker')}>Add broker<//>`}>
        <div class="list" style="margin:-6px">${sum.byBroker.map((b) => html`<div class="list-row broker-row" key=${b.id}>
          <${BrokerLogo} id=${b.id} />
          <div class="grow" style="min-width:0">
            <b>${b.broker.name}</b>
            <div class="xs muted truncate">${plural(b.count, 'holding')} · ${b.meta.method === 'api' ? 'connected' : 'from file'} · synced ${timeAgo(b.meta.synced_at) || '—'}</div>
          </div>
          <div class="col" style="align-items:flex-end;gap:2px">
            <b class="num">${money(b.value)}</b>
            <span class=${`xs num ${tone(b.pnl)}`}>${signed(b.pnl, { compact: true })} · ${signedPct(b.pnlPct)}</span>
          </div>
          <div class="row gap-4">
            <button class="icon-btn sm" title=${`Update ${b.broker.name} holdings`} aria-label=${`Update ${b.broker.name} holdings`} onClick=${() => openModal('broker', { brokerId: b.id })}><${Icon} name="sync" /></button>
            <button class="icon-btn sm" title=${`Disconnect ${b.broker.name}`} aria-label=${`Disconnect ${b.broker.name}`} onClick=${async () => { if (await confirmDialog({ title: `Disconnect ${b.broker.name}?`, body: `Removes its ${plural(b.count, 'holding')} and the “${b.meta.name || b.broker.name} · Stocks” account from your net worth. You can connect again anytime.`, confirmLabel: 'Disconnect', tone: 'danger' })) removeBroker(b.id); }}><${Icon} name="link_off" /></button>
          </div>
        </div>`)}</div>
        <div class="row wrap gap-8 mt-12 xs muted"><span>Add another:</span>${BROKERS.filter((x) => x.id !== 'other' && !pf.brokers[x.id]).slice(0, 5).map((x) => html`<button type="button" class="chip" onClick=${() => openModal('broker', { brokerId: x.id })}>${x.name}</button>`)}<button type="button" class="link-btn xs" onClick=${() => openModal('broker')}>All brokers</button></div>
      <//>
      <${Movers} sum=${sum} />
      </div>

      <${HoldingsTable} sum=${sum} />
    </div>
  </div>`;
}

function Movers({ sum }) {
  const withDay = sum.combined.filter((r) => r.dayPct != null && r.dayPct !== 0);
  if (!withDay.length) return null;
  const up = withDay.filter((r) => r.dayPct > 0).sort((a, b) => b.dayPct - a.dayPct).slice(0, 3);
  const down = withDay.filter((r) => r.dayPct < 0).sort((a, b) => a.dayPct - b.dayPct).slice(0, 3);
  const Row = (r) => html`<div class="list-row" key=${r.symbol || r.isin}>
    <span class=${`mover-dot ${tone(r.dayPct)}`}><${Icon} name=${r.dayPct > 0 ? 'trending_up' : 'trending_down'} /></span>
    <div class="grow" style="min-width:0"><b>${r.symbol || r.name}</b><div class="xs muted truncate">${money(r.ltp, { decimals: 2 })}</div></div>
    <div class="col" style="align-items:flex-end;gap:2px"><b class=${`num ${tone(r.dayPct)}`}>${signedPct(r.dayPct)}</b><span class=${`xs num ${tone(r.day)}`}>${signed(r.day)}</span></div>
  </div>`;
  return html`<${Card} title="Today's movers" sub=${`${signed(sum.day)} today across your stocks`}>
    <div class="movers">
      <div><div class="label" style="padding:0 10px 6px">Up</div><div class="list" style="margin:0 -4px">${up.length ? up.map(Row) : html`<p class="xs muted" style="padding:6px 10px">Nothing up today</p>`}</div></div>
      <div><div class="label" style="padding:0 10px 6px">Down</div><div class="list" style="margin:0 -4px">${down.length ? down.map(Row) : html`<p class="xs muted" style="padding:6px 10px">Nothing down today</p>`}</div></div>
    </div>
  <//>`;
}

function AllocDonut({ data, total }) {
  const [hover, setHover] = useState(null);
  if (!data.length) return html`<${Empty} icon="pie_chart" title="Nothing to chart yet" />`;
  return html`<${Donut} data=${data} size=${190} thickness=${22} active=${hover} onHover=${setHover}
      center=${hover != null && data[hover] ? { label: data[hover].label, value: money(data[hover].value, { compact: true }), sub: pct(data[hover].share) } : { label: 'Value', value: money(total, { compact: true }) }} />
    <div class="legend-list" style="width:100%">${data.map((a, i) => html`<div class=${hover === i ? 'legend-row on' : 'legend-row'} onMouseEnter=${() => setHover(i)} onMouseLeave=${() => setHover(null)}>
      <i style=${`background:${a.color}`}></i><span class="truncate">${a.label}</span><span class="p">${pct(a.share)}</span><b>${money(a.value, { compact: true })}</b></div>`)}</div>`;
}

function HoldingsTable({ sum }) {
  const [combine, setCombine] = useState(true);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('value');
  const many = sum.byBroker.length > 1;
  const base = combine || !many ? sum.combined : sum.rows;
  const needle = q.trim().toLowerCase();
  const list = base
    .filter((r) => !needle || `${r.symbol || ''} ${r.name || ''} ${r.isin || ''}`.toLowerCase().includes(needle))
    .sort((a, b) => (sort === 'pnl' ? b.pnl - a.pnl : sort === 'day' ? (b.dayPct ?? -9) - (a.dayPct ?? -9) : sort === 'name' ? String(a.symbol || a.name).localeCompare(String(b.symbol || b.name)) : b.value - a.value));
  return html`<${Card} class="span-12" title="Holdings" sub=${`${plural(list.length, 'holding')} · tap a column to sort`}
    action=${html`<div class="row gap-8 wrap">
      <input class="input" style="height:36px;width:180px" placeholder="Search stocks" aria-label="Search holdings" value=${q} onInput=${(e) => setQ(e.currentTarget.value)} />
      ${many && html`<${Segmented} options=${[{ value: true, label: 'Combined' }, { value: false, label: 'By broker' }]} value=${combine} onChange=${setCombine} label="Group holdings" />`}
    </div>`}>
    <div class="table-wrap">
      <table class="table holdings-table">
        <thead><tr>
          <th><button class="th-sort" onClick=${() => setSort('name')}>Stock</button></th>
          <th class="num hide-sm">Qty</th>
          <th class="num hide-sm">Avg cost</th>
          <th class="num"><button class="th-sort" onClick=${() => setSort('day')}>Price · today</button></th>
          <th class="num"><button class="th-sort" onClick=${() => setSort('value')}>Value</button></th>
          <th class="num"><button class="th-sort" onClick=${() => setSort('pnl')}>Profit / loss</button></th>
        </tr></thead>
        <tbody>${list.map((r) => html`<tr key=${`${r.broker || ''}${r.symbol || r.isin || r.name}`}>
          <td>
            <div class="row gap-8" style="min-width:150px">
              <div style="min-width:0">
                <b>${r.symbol || r.name}</b>${r.kind === 'etf' ? html` <${Badge}>ETF<//>` : r.kind === 'mf' ? html` <${Badge}>Fund<//>` : ''}
                <div class="xs muted truncate" style="max-width:260px">${[r.symbol && r.name && r.name !== r.symbol ? r.name : r.symbol ? '' : r.isin, (r.brokers || [r.broker]).filter(Boolean).map((id) => brokerById(id).name).join(', ')].filter(Boolean).join(' · ')}</div>
              </div>
            </div>
          </td>
          <td class="num hide-sm">${Number(r.qty).toLocaleString('en-IN', { maximumFractionDigits: 3 })}</td>
          <td class="num hide-sm">${money(r.avg, { decimals: 2 })}</td>
          <td class="num">${money(r.ltp, { decimals: 2 })}<div class=${`xs ${tone(r.dayPct)}`}>${r.dayPct != null ? signedPct(r.dayPct) : r.live ? '' : 'last known'}</div></td>
          <td class="num"><b>${money(r.value)}</b><div class="xs muted">${pct(r.weight || 0, 1)} of stocks</div></td>
          <td class=${`num ${tone(r.pnl)}`}><b>${signed(r.pnl)}</b><div class="xs">${signedPct(r.pnlPct)}</div></td>
        </tr>`)}</tbody>
      </table>
      ${!list.length && html`<p class="muted small" style="padding:12px">No holdings match “${q}”.</p>`}
    </div>
  <//>`;
}

function ConnectIntro() {
  const s = useStore();
  return html`<div class="grid">
    <section class="card span-12 connect-hero">
      <div class="row gap-16 start wrap">
        <span class="ch-icon"><${Icon} name="monitoring" fill /></span>
        <div class="grow" style="min-width:240px">
          <h2 class="display" style="font-size:30px">See all your stocks in one place</h2>
          <p class="muted mt-8" style="max-width:640px">Pick the broker you use. Connect it securely or upload the holdings file from its app — Artha values every stock live, shows your profit and loss, and adds it to your net worth.</p>
        </div>
      </div>
      <div class="broker-grid mt-20">${BROKERS.map((b) => html`<button type="button" class="broker-pick" onClick=${() => openModal('broker', { brokerId: b.id })}>
        <${BrokerLogo} id=${b.id} size=${40} /><span>${b.name}</span>${b.api && (s.config.brokers || []).includes(b.id) ? html`<small class="pos">Connect</small>` : html`<small class="muted">Import</small>`}
      </button>`)}</div>
      <div class="row wrap gap-16 mt-20 xs muted">
        <span class="row gap-4"><${Icon} name="lock" size=${16} />Read-only — Artha can never place orders or move money</span>
        <span class="row gap-4"><${Icon} name="visibility_off" size=${16} />Your broker password is never shared with Artha</span>
      </div>
    </section>
  </div>`;
}

// ------------------------------------------------------------------ connect / import modal
async function readHoldingsFile(file) {
  const name = String(file.name || '').toLowerCase();
  const buf = await file.arrayBuffer();
  if (isZip(buf) || name.endsWith('.xlsx')) return parseHoldingsSheets(await readXlsx(buf));
  if (/\.xls$/.test(name)) throw new Error('Old .xls files can’t be read here — open it and “Save as” .xlsx or .csv, then upload again.');
  return parseHoldingsRows(parseCSV(new TextDecoder().decode(buf)));
}

export function BrokerModal({ brokerId: initial = null }) {
  const s = useStore();
  const [brokerId, setBrokerId] = useState(initial);
  const [step, setStep] = useState(initial ? 'connect' : 'pick');
  const [rows, setRows] = useState([]);
  const [info, setInfo] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [find, setFind] = useState('');
  const b = brokerId ? brokerById(brokerId) : null;
  const existing = brokerId ? getPortfolio().brokers[brokerId] : null;

  function choose(id) { setBrokerId(id); setStep('connect'); setErr(''); }
  function toPreview(holdings, meta) {
    setRows(holdings.map((h) => ({ ...h, _key: Math.random().toString(36).slice(2), _sel: true })));
    setInfo(meta);
    setStep('preview');
  }
  async function onFile(file) {
    if (!file) return;
    setErr('');
    setBusy(true);
    try {
      const r = await readHoldingsFile(file);
      if (!r.holdings.length) { setErr('No holdings found in that file. Make sure it’s the Holdings export (it should have Quantity and Average price columns).'); return; }
      toPreview(r.holdings, { source: file.name, skipped: r.skipped });
    } catch (e) {
      setErr((e && e.message) || 'Could not read that file');
    } finally {
      setBusy(false);
    }
  }
  const selected = rows.filter((r) => r._sel);
  async function save() {
    const bad = selected.find((r) => !(r.qty > 0) || !(r.symbol || r.isin || r.name));
    if (!selected.length) { setErr('Select at least one holding to save'); return; }
    if (bad) { setErr('Every holding needs a stock and a quantity above 0'); return; }
    setBusy(true);
    try {
      await saveBrokerHoldings(brokerId, selected.map(({ _key, _sel, ...h }) => h), { method: info && info.method === 'api' ? 'api' : 'file' });
      closeModal();
    } catch (e) {
      setErr((e && e.message) || 'Could not save');
    } finally {
      setBusy(false);
    }
  }

  const title = step === 'pick' ? 'Connect your broker' : step === 'preview' ? `Review ${b.name} holdings` : b.name;
  const footer = step === 'preview'
    ? html`<span class="left xs muted">${plural(selected.length, 'holding')} selected</span><${Button} variant="ghost" onClick=${() => setStep('connect')}>Back<//><${Button} icon="check" loading=${busy} onClick=${save}>${existing ? 'Replace holdings' : 'Save holdings'}<//>`
    : step === 'connect' && !initial ? html`<${Button} variant="ghost" onClick=${() => setStep('pick')}>All brokers<//>` : null;

  return html`<${Modal} title=${title} size="wide" onClose=${closeModal} footer=${footer}>
    ${step === 'pick' && html`<div class="col gap-12">
      <p class="muted small">Which broker or trading app do you use? You can add more than one.</p>
      <input class="input" placeholder="Search brokers" aria-label="Search brokers" value=${find} onInput=${(e) => setFind(e.currentTarget.value)} />
      <div class="broker-grid">${BROKERS.filter((x) => !find.trim() || x.name.toLowerCase().includes(find.trim().toLowerCase())).map((x) => html`<button type="button" class="broker-pick" onClick=${() => choose(x.id)}>
        <${BrokerLogo} id=${x.id} size=${40} /><span>${x.name}</span>${getPortfolio().brokers[x.id] ? html`<small class="pos">Added</small>` : ''}
      </button>`)}</div>
    </div>`}
    ${step === 'connect' && b && html`<${ConnectStep} b=${b} s=${s} busy=${busy} setBusy=${setBusy} err=${err} setErr=${setErr} onFile=${onFile} onManual=${() => toPreview([{ symbol: '', exchange: 'NSE', isin: null, name: null, qty: 0, avg: 0, ltp: null, prev: null, kind: 'equity' }], { source: 'manual' })} onHoldings=${toPreview} existing=${existing} />`}
    ${step === 'preview' && html`<${PreviewStep} rows=${rows} setRows=${setRows} info=${info} err=${err} setErr=${setErr} />`}
  <//>`;
}

function ConnectStep({ b, s, busy, setBusy, err, setErr, onFile, onManual, onHoldings, existing }) {
  const fileRef = useRef(null);
  const [drag, setDrag] = useState(false);
  const enabled = (s.config.brokers || []).includes(b.id);
  const live = b.api && enabled && s.mode === 'cloud';
  return html`<div class="col gap-16">
    <div class="row gap-12"><${BrokerLogo} id=${b.id} size=${44} /><div><b style="font-size:16px">${b.name}</b><div class="xs muted">${existing ? `${plural((existing.holdings || []).length, 'holding')} · synced ${timeAgo(existing.synced_at) || '—'}` : 'Not added yet'}</div></div></div>
    ${live && b.api === 'oauth' && html`<div class="connect-box">
      <div class="grow"><b>Connect with ${b.name}</b><div class="xs muted mt-4">You log in on ${b.name}'s own page and approve read access. Artha fetches your holdings and never sees your password.</div></div>
      <${Button} icon="open_in_new" loading=${busy} onClick=${async () => { setBusy(true); setErr(''); try { await startBrokerLogin(b.id); } catch (e) { setErr(e.message); setBusy(false); } }}>Continue to ${b.name}<//>
    </div>`}
    ${live && b.api === 'token' && html`<${TokenConnect} b=${b} busy=${busy} setBusy=${setBusy} setErr=${setErr} onHoldings=${onHoldings} />`}
    ${b.api && !live && html`<div class="callout info"><${Icon} name="info" /><span>${s.mode !== 'cloud' ? `Live ${b.name} connection works with your own account. In the demo, upload a holdings file instead.` : `Live ${b.name} connection isn't switched on for this site yet — upload your holdings file below; it takes a minute.`}</span></div>`}
    <div>
      <b>Upload your holdings file</b>
      <p class="xs muted mt-4"><b>Where to find it:</b> ${b.file}</p>
      <div class=${cx('drop mt-8', drag && 'on')} role="button" tabindex="0" onClick=${() => fileRef.current && fileRef.current.click()}
        onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileRef.current && fileRef.current.click(); } }}
        onDragOver=${(e) => { e.preventDefault(); setDrag(true); }} onDragLeave=${() => setDrag(false)}
        onDrop=${(e) => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files[0]); }}>
        <${Icon} name=${busy ? 'hourglass_top' : 'upload_file'} />
        <p class="mt-8"><b>${busy ? 'Reading…' : 'Drop the file here or tap to choose'}</b></p>
        <p class="muted small mt-4">CSV or Excel (.xlsx) · read on your device</p>
        <input ref=${fileRef} type="file" class="hidden" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" onChange=${(e) => { onFile(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
      </div>
      ${err && html`<span class="field-error mt-8" role="alert">${err}</span>`}
    </div>
    <button type="button" class="link-btn small" style="align-self:flex-start" onClick=${onManual}><${Icon} name="edit" size=${16} /> Or type your holdings in yourself</button>
  </div>`;
}

function TokenConnect({ b, busy, setBusy, setErr, onHoldings }) {
  const cfg = b.token || {};
  const [clientId, setClientId] = useState('');
  const [token, setToken] = useState('');
  const [errors, setErrors] = useState({});
  async function go() {
    const next = {};
    if (cfg.clientId && !clientId.trim()) next.clientId = `Type your ${b.name} client ID`;
    if (!token.trim()) next.token = `Paste your ${b.name} access token`;
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    setErr('');
    try {
      const holdings = await connectWithToken(b.id, { clientId: clientId.trim(), token: token.trim() });
      if (!holdings.length) { setErrors({ token: `${b.name} didn't return any holdings for this account` }); return; }
      onHoldings(holdings, { source: `${b.name} account`, method: 'api' });
    } catch (e) {
      setErrors({ token: (e && e.message) || 'Could not fetch holdings' });
    } finally {
      setBusy(false);
    }
  }
  return html`<div class="connect-box col gap-12" style="align-items:stretch">
    <div><b>Connect with an access token</b><div class="xs muted mt-4">${cfg.help} Artha uses it once to read your holdings and doesn't store it.</div></div>
    <div class="form-grid">
      ${cfg.clientId && html`<${Field} label="Client ID" htmlFor="tok-client" error=${errors.clientId}><input class="input" id="tok-client" autocomplete="off" aria-invalid=${!!errors.clientId} value=${clientId} onInput=${(e) => { setClientId(e.currentTarget.value); setErrors((x) => ({ ...x, clientId: '' })); }} /><//>`}
      <${Field} label=${cfg.label || 'Access token'} class=${cfg.clientId ? '' : 'full'} htmlFor="tok-token" error=${errors.token}><input class="input mono" id="tok-token" type="password" autocomplete="off" aria-invalid=${!!errors.token} value=${token} onInput=${(e) => { setToken(e.currentTarget.value); setErrors((x) => ({ ...x, token: '' })); }} /><//>
    </div>
    <div class="row" style="justify-content:flex-end"><${Button} icon="download" loading=${busy} onClick=${go}>Fetch holdings<//></div>
  </div>`;
}

function PreviewStep({ rows, setRows, info, err, setErr }) {
  const set = (key, patch) => { setRows((list) => list.map((r) => (r._key === key ? { ...r, ...patch } : r))); setErr(''); };
  const invested = rows.filter((r) => r._sel).reduce((a, r) => a + (Number(r.qty) || 0) * (Number(r.avg) || 0), 0);
  return html`<div class="col gap-12">
    <div class="row wrap gap-8">
      <${Badge} tone="brand" icon="monitoring">${plural(rows.length, 'holding')}<//>
      ${info && info.skipped > 0 && html`<${Badge} icon="block">${info.skipped} rows skipped (totals or empty)<//>`}
      <${Badge} icon="savings">${money(invested)} invested<//>
      <span class="grow"></span>
      <button class="link-btn small" onClick=${() => setRows((list) => [...list, { symbol: '', exchange: 'NSE', isin: null, name: null, qty: 0, avg: 0, ltp: null, prev: null, kind: 'equity', _key: Math.random().toString(36).slice(2), _sel: true }])}><${Icon} name="add" size=${16} /> Add a row</button>
    </div>
    <div class="table-wrap"><table class="table">
      <thead><tr><th></th><th>Stock (NSE symbol)</th><th class="num">Quantity</th><th class="num">Avg buy price</th><th class="num hide-sm">Last price</th></tr></thead>
      <tbody>${rows.map((r) => html`<tr key=${r._key}>
        <td><input type="checkbox" checked=${r._sel} onChange=${(e) => set(r._key, { _sel: e.currentTarget.checked })} aria-label="Include" /></td>
        <td style="min-width:170px">${r.symbol || !r.name
          ? html`<input class="input mono" style="text-transform:uppercase" placeholder="e.g. RELIANCE" aria-label="Symbol" aria-invalid=${r._sel && !r.symbol && !r.isin ? 'true' : undefined} value=${r.symbol || ''} onInput=${(e) => { const symbol = cleanSymbol(e.currentTarget.value) || e.currentTarget.value.toUpperCase().trim(); set(r._key, { symbol, kind: holdingKind({ symbol, isin: r.isin, name: r.name }) }); }} />`
          : html`<b>${r.name}</b>`}
          ${r.name && r.symbol ? html`<div class="xs muted truncate" style="max-width:220px">${r.name}</div>` : r.isin ? html`<div class="xs muted">${r.isin}</div>` : ''}</td>
        <td class="num" style="min-width:100px"><input class="input num" inputmode="decimal" aria-label="Quantity" aria-invalid=${r._sel && !(r.qty > 0) ? 'true' : undefined} value=${r.qty || ''} onInput=${(e) => set(r._key, { qty: toNumber(e.currentTarget.value) || 0 })} /></td>
        <td class="num" style="min-width:110px"><input class="input num" inputmode="decimal" aria-label="Average buy price" value=${r.avg || ''} onInput=${(e) => set(r._key, { avg: toNumber(e.currentTarget.value) || 0 })} /></td>
        <td class="num hide-sm">${r.ltp ? money(r.ltp, { decimals: 2 }) : '—'}</td>
      </tr>`)}</tbody>
    </table></div>
    ${err && html`<span class="field-error" role="alert">${err}</span>`}
    <p class="xs muted">Prices update live after you save. Your broker password is never needed — Artha only stores the stock, quantity and average price.</p>
  </div>`;
}
