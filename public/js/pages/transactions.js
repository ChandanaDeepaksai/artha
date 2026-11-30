// Transactions: search, filters, grouped list, quick re-categorise, import.
import { html, useState, useMemo, useEffect, useRef } from '../lib/ui.js';
import { Card, Icon, Button, Segmented, Empty, Badge } from '../components/common.js';
import { TxRow } from './dashboard.js';
import { useStore, useDerived, openModal, applyRulesToUncategorized, today } from '../data/store.js';
import { useRoute, setQuery } from '../lib/router.js';
import { money, plural } from '../lib/format.js';
import { fmtRelative, addDays, addMonths, periodLabel } from '../lib/dates.js';
import { spendValue, incomeValue } from '../core/analytics.js';

const RANGES = [
  { value: 'period', label: 'This period' },
  { value: '90d', label: '90 days' },
  { value: 'year', label: '12 months' },
  { value: 'all', label: 'All time' },
];
const TYPES = [
  { value: 'all', label: 'All' },
  { value: 'expense', label: 'Spent' },
  { value: 'income', label: 'Received' },
  { value: 'transfer', label: 'Transfers' },
];

export function Transactions() {
  const s = useStore();
  const D = useDerived();
  const { query } = useRoute();
  const [limit, setLimit] = useState(150);
  const searchRef = useRef(null);
  const q = query.q || '';
  const type = query.type || 'all';
  const range = query.range || (query.category || query.q ? 'all' : 'period');
  const category = query.category || '';
  const account = query.account || '';
  const method = query.method || '';

  useEffect(() => {
    if (query.add) openModal('tx', { preset: { type: query.add } });
    if (query.import) openModal('import', { tab: query.import });
    if (query.add || query.import) setQuery({ add: null, import: null });
  }, [query.add, query.import]);

  useEffect(() => {
    const focus = () => searchRef.current && searchRef.current.focus();
    window.addEventListener('artha:search', focus);
    return () => window.removeEventListener('artha:search', focus);
  }, []);

  const filtered = useMemo(() => {
    let from = null;
    let to = null;
    if (range === 'period') { from = D.period.start; to = D.period.end; }
    else if (range === '90d') from = addDays(D.today, -89);
    else if (range === 'year') from = addMonths(D.today, -12);
    const needle = q.trim().toLowerCase();
    return s.transactions.filter((t) => {
      if (from && t.date < from) return false;
      if (to && t.date > to) return false;
      if (type !== 'all' && t.type !== type) return false;
      if (category === 'none' ? !!t.category_id || t.type === 'transfer' : category && t.category_id !== category) return false;
      if (account && t.account_id !== account && t.to_account_id !== account) return false;
      if (method && (method === 'sms' ? t.source !== 'sms' : t.method !== method && t.app !== method)) return false;
      if (needle) {
        const cat = t.category_id ? D.catMap.get(t.category_id) : null;
        const hay = `${t.merchant} ${t.note} ${cat ? cat.name : ''} ${t.app || ''} ${t.amount}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  }, [s.transactions, q, type, range, category, account, method, D.period.start, s.dataVersion]);

  const totals = useMemo(() => {
    let spent = 0;
    let received = 0;
    for (const t of filtered) {
      spent += spendValue(t, D.catMap);
      received += incomeValue(t, D.catMap);
    }
    return { spent, received };
  }, [filtered]);

  const groups = useMemo(() => {
    const out = [];
    let cur = null;
    for (const t of filtered.slice(0, limit)) {
      if (!cur || cur.date !== t.date) {
        cur = { date: t.date, items: [], spent: 0 };
        out.push(cur);
      }
      cur.items.push(t);
      cur.spent += spendValue(t, D.catMap);
    }
    return out;
  }, [filtered, limit]);

  const activeCats = s.categories.filter((c) => !c.archived);
  const anyFilter = q || type !== 'all' || category || account || method;

  return html`<div class="page">
    ${(D.uncategorized > 0 || D.unlinkedAccounts > 0) && html`<div class="triage-strip" data-test="tx-triage-strip">
      <${Icon} name="auto_awesome" />
      <span class="grow"><b>Needs review:</b> ${[
        D.uncategorized > 0 ? `${plural(D.uncategorized, 'uncategorised transaction')}` : '',
        D.unlinkedAccounts > 0 ? `${plural(D.unlinkedAccounts, 'missing account')}` : '',
      ].filter(Boolean).join(' · ')}.</span>
      ${D.uncategorized > 0 && category !== 'none' && html`<${Button} variant="ghost" size="sm" onClick=${() => setQuery({ category: 'none', range: 'all' })}>Filter<//>`}
      <${Button} size="sm" icon="bolt" onClick=${() => openModal('review')}>Quick review (${D.uncategorized + D.unlinkedAccounts})<//>
    </div>`}
    <${Card} class="pad-0" style="padding:18px 18px 8px">
      <div class="toolbar">
        <div class="input-group search">
          <${Icon} name="search" />
          <input ref=${searchRef} id="tx-search" class="input" placeholder="Search merchant, note, category, amount…" value=${q} onInput=${(e) => setQuery({ q: e.currentTarget.value })} />
          ${q && html`<button class="icon-btn sm clear" aria-label="Clear search" onClick=${() => setQuery({ q: null })}><${Icon} name="close" /></button>`}
        </div>
        <select class="select" style="width:auto;min-width:150px" value=${range} onChange=${(e) => setQuery({ range: e.currentTarget.value })} aria-label="Date range">
          ${RANGES.map((r) => html`<option value=${r.value}>${r.value === 'period' ? periodLabel(D.period) : r.label}</option>`)}
        </select>
        <select class="select" style="width:auto;min-width:170px" value=${category} onChange=${(e) => setQuery({ category: e.currentTarget.value })} aria-label="Category">
          <option value="">All categories</option>
          <option value="none">Uncategorised</option>
          ${activeCats.map((c) => html`<option value=${c.id}>${c.name}</option>`)}
        </select>
        <select class="select hide-sm" style="width:auto;min-width:150px" value=${account} onChange=${(e) => setQuery({ account: e.currentTarget.value })} aria-label="Account">
          <option value="">All accounts</option>
          ${s.accounts.filter((a) => !a.archived).map((a) => html`<option value=${a.id}>${a.name}</option>`)}
        </select>
        <select class="select hide-sm" style="width:auto;min-width:140px" value=${method} onChange=${(e) => setQuery({ method: e.currentTarget.value })} aria-label="Payment method">
          <option value="">Any method</option>
          <option value="sms">Auto-captured (SMS)</option>
          <option value="upi">UPI</option><option value="card">Card</option><option value="cash">Cash</option><option value="netbanking">Net banking</option><option value="auto_debit">Auto-debit</option>
          <option value="PhonePe">PhonePe</option><option value="Google Pay">Google Pay</option><option value="Paytm">Paytm</option><option value="CRED">CRED</option>
        </select>
      </div>
      <div class="row between wrap" style="padding:0 2px 6px">
        <${Segmented} options=${TYPES} value=${type} onChange=${(v) => setQuery({ type: v === 'all' ? null : v })} label="Type" />
        <div class="row gap-8">
          ${anyFilter && html`<button class="link-btn small" onClick=${() => setQuery({ q: null, type: null, category: null, account: null, method: null })}>Clear filters</button>`}
          ${category === 'none' && filtered.length > 0 && html`<${Button} size="sm" variant="soft" icon="auto_awesome" onClick=${applyRulesToUncategorized}>Auto-categorise<//>`}
        </div>
      </div>
      <div class="summary-strip">
        <div><span class="label">Transactions</span><span class="v">${filtered.length}</span></div>
        <div><span class="label">Spent</span><span class="v">${money(totals.spent)}</span></div>
        <div><span class="label">Received</span><span class="v pos">${money(totals.received)}</span></div>
        <div><span class="label">Net</span><span class=${`v ${totals.received - totals.spent >= 0 ? 'pos' : 'neg'}`}>${money(totals.received - totals.spent, { sign: true })}</span></div>
      </div>
    <//>

    <${Card} class="mt-20" style="padding:6px 10px 12px">
      ${groups.length === 0 ? html`<${Empty} icon=${anyFilter ? 'search_off' : 'receipt_long'} title=${anyFilter ? 'No matching transactions' : 'No transactions in this range'}
          action=${html`<div class="row gap-8"><${Button} icon="add" onClick=${() => openModal('tx')}>Add transaction<//><${Button} variant="secondary" icon="download" onClick=${() => openModal('import')}>Import<//></div>`}>
          ${anyFilter ? 'Try a different search or clear the filters.' : 'Add one manually, paste bank SMS, or import a statement.'}<//>`
        : groups.map((g) => html`<div key=${g.date}>
          <div class="day-head"><span>${fmtRelative(g.date, D.today)}</span>${g.spent > 0 && html`<span class="num">${money(g.spent)}</span>`}</div>
          ${g.items.map((t) => html`<${TxRow} tx=${t} D=${D} key=${t.id} />`)}
        </div>`)}
      ${filtered.length > limit && html`<div class="center mt-16"><${Button} variant="secondary" onClick=${() => setLimit(limit + 200)}>Show more (${filtered.length - limit} left)<//></div>`}
    <//>
  </div>`;
}
