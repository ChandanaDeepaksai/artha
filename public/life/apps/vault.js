// Artha Vault — insurance policies, gadget warranties (auto-spotted from Money transactions),
// ID/vehicle renewals, coverage-gap checks and a printable "In Case of Emergency" family binder.
import { html, useState, useMemo, cx } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Modal, Empty, Bar } from '../../js/components/common.js';
import { money } from '../../js/lib/format.js';
import { todayStr, addDays } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { ACCOUNT_TYPES } from '../../js/core/defaults.js';
import { useL, updateData, openModal, closeModal, confirmL } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { classifyVault, spotWarrantyCandidates, spotOtherBigPurchases, coverageCheck, emergencyBinder } from '../core/vault.js';
import { detectFromTransactions } from '../core/tax.js';

const CATS = [
  { id: 'insurance', label: 'Insurance', icon: 'health_and_safety' },
  { id: 'warranty', label: 'Warranty', icon: 'devices' },
  { id: 'vehicle', label: 'Vehicle', icon: 'directions_car' },
  { id: 'id', label: 'ID & Docs', icon: 'badge' },
  { id: 'home', label: 'Rent & Home', icon: 'home' },
];

function seedVault(bridge, { empty } = {}) {
  if (empty) return { familySize: 1, items: [] };
  const t0 = todayStr();
  return {
    familySize: 2,
    items: [
      { id: 'v1', category: 'insurance', subType: 'Health', title: 'HDFC Ergo Optima Secure', provider: 'HDFC Ergo', refNumber: 'HE-2025-88421', coverAmount: 1000000, premium: 18500, nominee: 'Meera Sharma', expiryDate: addDays(t0, 24), notes: 'Cashless network · ₹10L base + 2× secure' },
      { id: 'v2', category: 'insurance', subType: 'Term Life', title: 'ICICI Pru iProtect Smart', provider: 'ICICI Prudential', refNumber: 'IP-9931042', coverAmount: 15000000, premium: 16200, nominee: 'Meera Sharma', expiryDate: addDays(t0, 145), notes: 'Till age 60 · regular pay' },
      { id: 'v3', category: 'warranty', title: 'MacBook Air M3 (13")', provider: 'Apple India', refNumber: 'INV-APL-4402', amount: 114900, expiryDate: addDays(t0, 62), notes: '1-year AppleCare warranty · invoice on Drive' },
      { id: 'v4', category: 'vehicle', title: 'Honda City — PUC Certificate', provider: 'Karnataka RTO', refNumber: 'KA-01-MQ-4821', expiryDate: addDays(t0, 11), notes: '6-month pollution check' },
      { id: 'v5', category: 'vehicle', title: 'Car Comprehensive Insurance', provider: 'Acko', refNumber: 'ACK-774129', coverAmount: 950000, premium: 14800, expiryDate: addDays(t0, 118), notes: 'Zero dep + engine protect' },
      { id: 'v6', category: 'id', title: 'Indian Passport', provider: 'MEA', refNumber: 'Z481****', expiryDate: addDays(t0, 920), notes: 'Renew 9 months before expiry' },
      { id: 'v7', category: 'home', title: 'Indiranagar 2BHK Rent Agreement', provider: 'NoBroker', refNumber: 'NB-2026-119', expiryDate: addDays(t0, 48), notes: '11-month lease · ₹1.2L security deposit' },
    ],
  };
}

function AddVaultModal({ preset = {} }) {
  const [f, setF] = useState({
    category: preset.category || 'warranty',
    subType: preset.subType || '',
    title: preset.title || '',
    provider: preset.provider || preset.vendor || '',
    refNumber: preset.refNumber || '',
    coverAmount: preset.coverAmount ? String(preset.coverAmount) : '',
    premium: preset.premium ? String(preset.premium) : '',
    nominee: preset.nominee || '',
    expiryDate: preset.expiryDate || preset.suggestedExpiry || addDays(todayStr(), 365),
    notes: preset.notes || '',
  });
  const [err, setErr] = useState('');
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function save(e) {
    e.preventDefault();
    if (!f.title.trim()) { setErr('Enter a title'); return; }
    await updateData((d) => {
      d.items = [{
        id: uuid(), txId: preset.txId || null, category: f.category, subType: f.subType.trim(), title: f.title.trim(),
        provider: f.provider.trim(), refNumber: f.refNumber.trim(), coverAmount: Number(f.coverAmount) || 0,
        premium: Number(f.premium) || 0, nominee: f.nominee.trim(), expiryDate: f.expiryDate, notes: f.notes.trim(),
      }, ...(d.items || [])];
      return d;
    }, `Saved "${f.title.trim()}" to Vault`);
    closeModal();
  }
  return html`<${Modal} title="Add to Vault" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" onClick=${save}>Save<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <div class="form-grid">
        <${Field} label="Category"><select class="select" value=${f.category} onChange=${(e) => set({ category: e.currentTarget.value })}>
          ${CATS.map((c) => html`<option value=${c.id}>${c.label}</option>`)}
        </select><//>
        <${Field} label="Title" error=${err}><input class="input" placeholder="e.g. Sony WH-1000XM5 warranty" value=${f.title} onInput=${(e) => { set({ title: e.currentTarget.value }); setErr(''); }} /><//>
        <${Field} label="Provider / Brand"><input class="input" placeholder="HDFC Ergo, Apple, RTO…" value=${f.provider} onInput=${(e) => set({ provider: e.currentTarget.value })} /><//>
        <${Field} label="Policy / Invoice / ID no."><input class="input" placeholder="Optional reference" value=${f.refNumber} onInput=${(e) => set({ refNumber: e.currentTarget.value })} /><//>
        <${Field} label="Renewal / Expiry date"><input class="input" type="date" value=${f.expiryDate} onInput=${(e) => set({ expiryDate: e.currentTarget.value })} /><//>
        ${f.category === 'insurance' && html`<${Field} label="Policy type"><input class="input" placeholder="Term Life / Health / Motor" value=${f.subType} onInput=${(e) => set({ subType: e.currentTarget.value })} /><//>`}
        ${f.category === 'insurance' && html`<${Field} label="Cover amount (₹)"><input class="input" type="number" value=${f.coverAmount} onInput=${(e) => set({ coverAmount: e.currentTarget.value })} /><//>`}
        ${f.category === 'insurance' && html`<${Field} label="Annual premium (₹)"><input class="input" type="number" value=${f.premium} onInput=${(e) => set({ premium: e.currentTarget.value })} /><//>`}
        ${f.category === 'insurance' && html`<${Field} label="Nominee"><input class="input" placeholder="Who is listed as nominee?" value=${f.nominee} onInput=${(e) => set({ nominee: e.currentTarget.value })} /><//>`}
      </div>
      <${Field} label="Notes"><input class="input" placeholder="Where the PDF/invoice is kept, claim helpline…" value=${f.notes} onInput=${(e) => set({ notes: e.currentTarget.value })} /><//>
    </form>
  <//>`;
}

function VaultListPage() {
  const s = useL();
  const [cat, setCat] = useState('all');
  const [showOther, setShowOther] = useState(false);
  const vc = useMemo(() => classifyVault(s.data.items, todayStr()), [s.data.items]);
  const spots = useMemo(() => spotWarrantyCandidates(s.bridge.money.transactions, s.data.items, s.data.dismissedTxIds, s.bridge.money.categories), [s.bridge.money, s.data.items, s.data.dismissedTxIds]);
  const otherBig = useMemo(() => spotOtherBigPurchases(s.bridge.money.transactions, s.data.items, s.data.dismissedTxIds, s.bridge.money.categories), [s.bridge.money, s.data.items, s.data.dismissedTxIds]);
  const rows = cat === 'all' ? vc.items : vc.items.filter((x) => x.category === cat);
  const dismissSpot = (txId) => updateData((d) => { d.dismissedTxIds = [...new Set([...(d.dismissedTxIds || []), txId])]; return d; }, 'Dismissed purchase suggestion');

  async function del(id) {
    if (!(await confirmL({ title: 'Remove item from Vault?', body: 'This deletes the record from your Vault.', confirmLabel: 'Remove', tone: 'danger' }))) return;
    await updateData((d) => { d.items = (d.items || []).filter((x) => x.id !== id); return d; }, 'Removed from Vault');
  }

  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Overdue" value=${vc.overdue.length} sub="Needs renewal now" icon="error" tone=${vc.overdue.length ? 'neg' : 'pos'} />
      <${Kpi} label="Due in 30 days" value=${vc.urgent.length} sub="Renew soon" icon="schedule" tone=${vc.urgent.length ? 'warn' : ''} />
      <${Kpi} label="Due in 90 days" value=${vc.soon.length} sub="Keep on your radar" icon="event" />
      <${Kpi} label="Annual premiums" value=${money(vc.annualPremiums)} sub="Across saved policies" icon="health_and_safety" />
    </div>

    ${(spots.length > 0 || otherBig.length > 0) && html`<${Card} title="Spotted in your Money purchases" sub="Track warranties for electronics or other big purchases (≥ ₹8,000) from any store"
      action=${spots.length > 0 && otherBig.length > 0 && html`<${Button} size="sm" variant="ghost" onClick=${() => setShowOther(!showOther)}>${showOther ? 'Hide other stores' : `Other big buys (${otherBig.length})`}<//>`}>
      <div class="list">${[...spots, ...(showOther || !spots.length ? otherBig : [])].map((sp) => html`<div class="list-row" key=${sp.txId}>
        <${Icon} name="devices" />
        <div class="grow"><b>${sp.title}</b><div class="xs muted">Bought ${sp.purchaseDate} · ${money(sp.amount)} · 1-yr warranty till ${sp.suggestedExpiry}</div></div>
        <div class="l-row-end">
          <${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('add-item', { preset: { category: 'warranty', ...sp } })}>Save warranty<//>
          <button class="icon-btn sm" aria-label="Dismiss" title="Not a warranty item" onClick=${() => dismissSpot(sp.txId)}><${Icon} name="close" /></button>
        </div>
      </div>`)}</div>
    <//>`}

    <${Card} title="Documents, warranties & policies" sub="Sorted by earliest expiry"
      action=${html`<div class="l-chips">
        <button class=${cx('l-chip-btn', cat === 'all' && 'on')} onClick=${() => setCat('all')}>All</button>
        ${CATS.map((c) => html`<button class=${cx('l-chip-btn', cat === c.id && 'on')} key=${c.id} onClick=${() => setCat(c.id)}>${c.label}</button>`)}
      </div>`}>
      ${rows.length ? html`<div class="list">${rows.map((it) => html`<div class="list-row" key=${it.id}>
        <${Icon} name=${(CATS.find((c) => c.id === it.category) || { icon: 'description' }).icon} />
        <div class="grow">
          <b>${it.title}</b>${it.refNumber && html` <span class="xs muted">· ${it.refNumber}</span>`}
          <div class="xs muted">${[it.provider, it.coverAmount ? `Cover ${money(it.coverAmount, { compact: true })}` : '', it.nominee ? `Nominee: ${it.nominee}` : '', it.notes].filter(Boolean).join(' · ')}</div>
        </div>
        <div class="l-row-end">
          <${Badge} tone=${it.urgency === 'overdue' ? 'neg' : it.urgency === 'urgent' ? 'warn' : it.urgency === 'soon' ? 'brand' : 'pos'}>
            ${it.daysLeft == null ? 'No expiry' : it.daysLeft < 0 ? `${-it.daysLeft}d overdue` : `${it.daysLeft}d left`}
          <//>
          <button class="icon-btn sm" aria-label="Remove" onClick=${() => del(it.id)}><${Icon} name="delete" /></button>
        </div>
      </div>`)}</div>` : html`<${Empty} icon="verified_user" title="Nothing saved here yet">Add a policy, warranty, passport or rent agreement.<//>`}
    <//>
  </div>`;
}

function annualIncomeFor(s) {
  const custom = Number(s.data.annualIncome);
  if (custom > 0) return { amount: custom, source: 'custom' };
  const det = detectFromTransactions(s.bridge.money.transactions, s.bridge.money.categories).salaryAnnual;
  if (det > 0) return { amount: det, source: 'money' };
  return { amount: 0, source: 'none' };
}

function CoveragePage() {
  const s = useL();
  const loans = (s.bridge.money.accounts || []).filter((a) => a.type === 'loan').reduce((acc, a) => acc + Math.abs(Number(a.balance) || 0), 0);
  const inc = useMemo(() => annualIncomeFor(s), [s.data.annualIncome, s.bridge.money]);
  const cov = useMemo(() => coverageCheck({ items: s.data.items, annualIncome: inc.amount, totalLoans: loans, familySize: s.data.familySize || 1 }), [s.data.items, s.data.familySize, loans, inc.amount]);
  return html`<div class="stack">
    <div class="grid">
      <${Card} class="span-6" title="Term life cover" sub="Thumb-rule: 12× annual income + outstanding loans">
        ${inc.amount > 0 ? html`
          <div class="row between mb-8"><b>${money(cov.termCover, { compact: true })} covered</b><span class="muted">Target ${money(cov.recommendedTerm, { compact: true })}</span></div>
          <${Bar} value=${cov.recommendedTerm ? cov.termCover / cov.recommendedTerm : 1} state=${cov.termGap === 0 ? 'ok' : 'pace'} />
          <p class="small muted mt-12">${cov.termGap > 0 ? `Gap of ${money(cov.termGap, { compact: true })} (based on ${money(inc.amount, { compact: true })}/yr${inc.source === 'money' ? ' from Artha Money' : ''}${loans > 0 ? ` + ${money(loans, { compact: true })} loans` : ''}).` : 'Term cover meets the 12× income + loans thumb-rule.'}</p>
        ` : html`<p class="small muted">Enter your annual income below (or record salary in Artha Money) to calculate your 12× term cover target.</p>`}
        <div class="row gap-8 mt-12">
          <label class="xs muted" for="vl-inc">Annual income (₹)</label>
          <input id="vl-inc" class="input" style="width:140px;height:34px" type="number" min="0" step="50000" inputmode="numeric"
            placeholder=${inc.source === 'money' ? String(inc.amount) : 'e.g. 1200000'}
            value=${s.data.annualIncome || ''} onInput=${(e) => updateData((d) => ({ ...d, annualIncome: Number(e.currentTarget.value) || 0 }))} />
        </div>
      <//>
      <${Card} class="span-6" title="Health insurance cover" sub="General guideline: ₹10L individual · ₹15L+ family floater in metros">
        <div class="row between mb-8"><b>${money(cov.healthCover, { compact: true })} covered</b><span class="muted">Target ${money(cov.recommendedHealth, { compact: true })}</span></div>
        <${Bar} value=${cov.recommendedHealth ? cov.healthCover / cov.recommendedHealth : 1} state=${cov.healthGap === 0 ? 'ok' : 'pace'} />
        <div class="row gap-8 mt-12"><span class="small muted">Household size:</span>
          ${[1, 2, 3, 4].map((n) => html`<button class=${cx('l-chip-btn', (s.data.familySize || 1) === n && 'on')} onClick=${() => updateData((d) => ({ ...d, familySize: n }))}>${n}</button>`)}
        </div>
      <//>
    </div>
    ${cov.missingNominees.length > 0 && html`<div class="l-note warn"><${Icon} name="warning" /><span><b>Missing nominee recorded on:</b> ${cov.missingNominees.join(', ')}. Keep nominees updated on every policy.</span></div>`}
  </div>`;
}

function BinderPage() {
  const s = useL();
  const b = useMemo(() => emergencyBinder({ vaultItems: s.data.items, money: s.bridge.money, health: s.bridge.health }), [s.data.items, s.bridge]);
  return html`<div class="stack">
    <${Card} title="In Case of Emergency (ICE) Family Binder" sub="Unites your Artha Vault policies, Artha Accounts and Artha Health Medical ID — print or save as PDF for family"
      action=${html`<${Button} size="sm" icon="print" onClick=${() => window.print()}>Print / PDF<//>`}>
      <div class="grid">
        <div class="span-6">
          <div class="label mb-8">Medical ID (from Artha Health)</div>
          <div class="l-kv">
            <div><span>Name</span><b>${b.owner}</b></div>
            <div><span>Blood group</span><b>${b.bloodGroup}</b></div>
            <div><span>Emergency contact</span><b>${b.emergencyContact}</b></div>
            <div><span>Allergies</span><b>${b.allergies}</b></div>
            <div><span>Conditions</span><b>${b.conditions}</b></div>
            <div><span>Active medicines</span><b>${b.activeMeds.length ? b.activeMeds.join(', ') : 'None listed'}</b></div>
          </div>
        </div>
        <div class="span-6">
          <div class="label mb-8">Insurance policies & nominees</div>
          ${b.policies.length ? html`<div class="l-kv">${b.policies.map((p) => html`<div><span>${p.title} (${p.number || p.provider})<br/><small class="muted">Nominee: ${p.nominee}</small></span><b>${money(p.coverAmount, { compact: true })}</b></div>`)}</div>` : html`<p class="small muted">No insurance policies saved yet.</p>`}
        </div>
        <div class="span-12">
          <div class="label mb-8">Bank accounts, cards & investments (from Artha Accounts)</div>
          ${b.accounts.length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
            <thead><tr><th>Account</th><th>Type</th><th>Institution</th><th>Last 4</th></tr></thead>
            <tbody>${b.accounts.map((a) => html`<tr><td><b>${a.name}</b></td><td>${(ACCOUNT_TYPES[a.type] || {}).label || a.type}</td><td>${a.institution || '—'}</td><td>${a.last4 ? `••${a.last4}` : '—'}</td></tr>`)}</tbody>
          </table></div>` : html`<p class="small muted">No accounts linked in Artha Money yet.</p>`}
        </div>
      </div>
    <//>
  </div>`;
}

mountLifeApp({
  id: 'vault',
  name: 'Vault',
  seed: seedVault,
  primaryAction: { label: 'Add item', icon: 'add', run: () => openModal('add-item') },
  routes: [
    { path: '/', label: 'Renewals & docs', short: 'Vault', icon: 'verified_user', title: 'Policies, warranties & renewals', sub: 'Never miss an insurance renewal, PUC check or gadget warranty again', page: VaultListPage },
    { path: '/coverage', label: 'Coverage check', short: 'Coverage', icon: 'health_and_safety', title: 'Insurance adequacy check', sub: 'Compares your Term & Health policies against your income, loans and family', page: CoveragePage },
    { path: '/binder', label: 'Emergency binder', short: 'ICE Binder', icon: 'emergency', title: 'Emergency family binder', sub: 'One printable sheet uniting your accounts, policies, nominees and Health Medical ID', page: BinderPage },
  ],
  modals: { 'add-item': AddVaultModal },
  ai: {
    prompts: ['What expires soon?', 'Is my insurance coverage enough?', 'Are any policies missing a nominee?'],
    intro: 'Ask about upcoming renewals, warranty coverage, or insurance gaps.',
    context: (s) => {
      const loans = (s.bridge.money.accounts || []).filter((a) => a.type === 'loan').reduce((acc, a) => acc + Math.abs(Number(a.balance) || 0), 0);
      return { today: todayStr(), vault: classifyVault(s.data.items, todayStr()), coverage: coverageCheck({ items: s.data.items, annualIncome: annualIncomeFor(s).amount, totalLoans: loans, familySize: s.data.familySize || 1 }) };
    },
    suggestions: (s) => {
      const vc = classifyVault(s.data.items, todayStr());
      return vc.urgent.length ? [{ title: `${vc.urgent.length} renewal(s) due within 30 days`, body: vc.urgent.map((x) => x.title).join(', '), prompt: 'What expires soon?' }] : [];
    },
    answer: (q, ctx) => {
      const v = ctx.vault || {};
      if (/insur|cover|gap|nominee/i.test(q)) {
        const c = ctx.coverage || {};
        return `Term cover is **${money(c.termCover || 0, { compact: true })}** (guideline ${money(c.recommendedTerm || 0, { compact: true })}) and Health cover is **${money(c.healthCover || 0, { compact: true })}** (guideline ${money(c.recommendedHealth || 0, { compact: true })}).${c.missingNominees?.length ? ` Missing nominee on: ${c.missingNominees.join(', ')}.` : ''}`;
      }
      const due = [...(v.overdue || []), ...(v.urgent || []), ...(v.soon || [])].slice(0, 5);
      return due.length ? `Upcoming renewals:\n${due.map((x) => `- **${x.title}** — ${x.daysLeft < 0 ? `${-x.daysLeft} days overdue` : `${x.daysLeft} days left`} (${x.expiryDate})`).join('\n')}` : 'Nothing expires in the next 90 days.';
    },
  },
});
