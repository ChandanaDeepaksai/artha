// Artha Split — free Splitwise, auto-linked to your Artha Money transactions, with minimum-transfer
// simplification, scannable UPI QR settle-up links, auto-match incoming UPI credits and true personal share.
import { html, useState, useEffect, useMemo, cx } from '../../js/lib/ui.js';
import { useRoute, navigate } from '../../js/lib/router.js';
import { Card, Icon, Button, Badge, Field, Modal, Segmented, Empty, useCopy } from '../../js/components/common.js';
import { moneyExact, plural } from '../../js/lib/format.js';
import { todayStr, addDays, fmtDayMonth, fmtFull } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { useL, updateData, openModal, closeModal, toast, confirmL, loadQr, qrSvgData } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { computeShares, shareGap, netBalances, simplifyDebts, rawPairwiseDebts, upiPayLink, findSettlementMatches, unmatchedIncomingCredits, suggestPayer, personalShareSummary, debtAging } from '../core/split.js';

function seedSplit(bridge, { empty } = {}) {
  if (empty) {
    return { myUpiId: '', people: [{ id: 'me', name: 'You', upiId: '' }], groups: [{ id: 'general', name: 'General', icon: 'group' }], expenses: [], settlements: [] };
  }
  const t0 = todayStr();
  const people = [
    { id: 'me', name: 'Aarav (You)', upiId: 'aarav@okhdfcbank' },
    { id: 'rahul', name: 'Rahul', upiId: 'rahul.k@okicici' },
    { id: 'priya', name: 'Priya', upiId: 'priya.s@ybl' },
    { id: 'kabir', name: 'Kabir', upiId: 'kabir99@okaxis' },
  ];
  const groups = [
    { id: 'goa', name: 'Goa Weekend', icon: 'beach_access' },
    { id: 'flat', name: 'Indiranagar Flat', icon: 'apartment' },
    { id: 'food', name: 'Dinners & Outings', icon: 'restaurant' },
  ];
  const expenses = [
    { id: 'sp1', date: addDays(t0, -9), title: 'Villa Airbnb (2 nights)', amount: 18000, paidBy: 'me', groupId: 'goa', mode: 'equal', shares: computeShares(18000, 'equal', people) },
    { id: 'sp2', date: addDays(t0, -8), title: 'Thalassa dinner & drinks', amount: 6400, paidBy: 'rahul', groupId: 'goa', mode: 'equal', shares: computeShares(6400, 'equal', people) },
    { id: 'sp3', date: addDays(t0, -7), title: 'Scooter rentals & petrol', amount: 2800, paidBy: 'me', groupId: 'goa', mode: 'equal', shares: computeShares(2800, 'equal', people) },
    { id: 'sp4', date: addDays(t0, -4), title: 'Electricity + ACT Fibernet', amount: 3800, paidBy: 'me', groupId: 'flat', mode: 'equal', shares: computeShares(3800, 'equal', [people[0], people[1]]) },
    { id: 'sp5', date: addDays(t0, -2), title: 'Swiggy Instamart groceries', amount: 1560, paidBy: 'priya', groupId: 'food', mode: 'equal', shares: computeShares(1560, 'equal', [people[0], people[2], people[3]]) },
    { id: 'sp6', date: addDays(t0, -1), title: 'Third Wave Coffee brunch', amount: 1890, paidBy: 'me', groupId: 'food', mode: 'equal', shares: computeShares(1890, 'equal', [people[0], people[1], people[2]]) },
  ];
  return { myUpiId: 'aarav@okhdfcbank', people, groups, expenses, settlements: [] };
}

const nameOf = (people, id) => ((people || []).find((p) => p.id === id) || { name: id }).name;
// Split amounts can carry paise (₹1,000 ÷ 3 = ₹333.34 + ₹333.33 + ₹333.33): show them, so the screen matches the UPI request.
const rs = (v, opts) => moneyExact(v, opts);

// ------------------------------------------------------------------ Modals
function AddExpenseModal({ preset = {} }) {
  const s = useL();
  const { people = [], groups = [] } = s.data;
  const [title, setTitle] = useState(preset.title || '');
  const [amount, setAmount] = useState(preset.amount ? String(preset.amount) : '');
  const [date, setDate] = useState(preset.date || todayStr());
  const [groupId, setGroupId] = useState(preset.groupId || (groups[0] && groups[0].id) || 'general');
  const [paidBy, setPaidBy] = useState(preset.paidBy || 'me');
  const [mode, setMode] = useState('equal');
  const [picked, setPicked] = useState(() => people.map((p) => p.id));
  const [vals, setVals] = useState({});
  const [errs, setErrs] = useState({});

  const toggle = (id) => setPicked((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));
  const numAmt = Math.round((Number(amount) || 0) * 100) / 100;
  // A typed 0 means 0 (e.g. 0 shares); only an untouched field falls back to the default (1 share each).
  const valOf = (id) => (vals[id] == null || vals[id] === '' ? (mode === 'shares' ? 1 : 0) : Number(vals[id]) || 0);
  const preview = computeShares(numAmt, mode, picked.map((id) => ({ id, value: valOf(id) })));

  async function save(e) {
    e.preventDefault();
    const next = {};
    if (!title.trim()) next.title = 'Give this expense a name';
    if (!(numAmt > 0)) next.amount = 'Enter an amount greater than 0';
    if (picked.length < 2) next.picked = people.length < 2 ? 'Add the friends you share bills with first' : 'Pick at least 2 people to split between';
    // Exact shares must add up to the paisa, or balances stop netting to zero.
    if (mode === 'exact' && picked.length >= 2 && Math.abs(shareGap(numAmt, preview)) >= 0.01) next.picked = `Exact shares add up to ${rs(numAmt + shareGap(numAmt, preview))}, not ${rs(numAmt)}`;
    if (mode === 'percent') {
      const pctSum = Math.round(picked.reduce((a, id) => a + valOf(id), 0) * 100) / 100;
      if (Math.abs(pctSum - 100) > 0.5) next.picked = `Percentages add up to ${pctSum}% (need 100%)`;
    }
    if (mode === 'shares' && picked.length >= 2 && !(picked.reduce((a, id) => a + Math.max(0, valOf(id)), 0) > 0)) next.picked = 'Give at least one person a share';
    setErrs(next);
    if (Object.keys(next).length) return;
    await updateData((d) => {
      d.expenses = [{ id: uuid(), date, title: title.trim(), amount: numAmt, paidBy, groupId, mode, shares: preview, txId: preset.txId || null }, ...(d.expenses || [])];
      return d;
    }, `Split ${rs(numAmt)} between ${picked.length} people`);
    closeModal();
  }

  return html`<${Modal} title="Split an expense" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" onClick=${save}>Save split<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <div class="form-grid">
        <${Field} label="What was it for?" htmlFor="sp-title" error=${errs.title}>
          <input id="sp-title" class="input" placeholder="e.g. Dinner at Toit, Goa cab" value=${title} aria-invalid=${!!errs.title} onInput=${(e) => setTitle(e.currentTarget.value)} />
        <//>
        <${Field} label="Amount (₹)" htmlFor="sp-amt" error=${errs.amount}>
          <input id="sp-amt" class="input" type="number" min="1" step="0.01" placeholder="1200" value=${amount} aria-invalid=${!!errs.amount} onInput=${(e) => setAmount(e.currentTarget.value)} />
        <//>
        <${Field} label="Paid by" htmlFor="sp-paid">
          <select id="sp-paid" class="select" value=${paidBy} onChange=${(e) => setPaidBy(e.currentTarget.value)}>
            ${people.map((p) => html`<option value=${p.id}>${p.name}</option>`)}
          </select>
        <//>
        <${Field} label="Group" htmlFor="sp-grp">
          <select id="sp-grp" class="select" value=${groupId} onChange=${(e) => setGroupId(e.currentTarget.value)}>
            ${groups.map((g) => html`<option value=${g.id}>${g.name}</option>`)}
          </select>
        <//>
        <${Field} label="Date" htmlFor="sp-date">
          <input id="sp-date" class="input" type="date" value=${date} onInput=${(e) => setDate(e.currentTarget.value)} />
        <//>
        <${Field} label="Split type">
          <${Segmented} options=${[{ value: 'equal', label: 'Equal' }, { value: 'exact', label: 'Exact ₹' }, { value: 'percent', label: '%' }, { value: 'shares', label: 'Shares' }]} value=${mode} onChange=${setMode} />
        <//>
      </div>
      <${Field} label="Split between" error=${errs.picked}>
        <div class="l-chips">${people.map((p) => html`<button type="button" class=${cx('l-chip-btn', picked.includes(p.id) && 'on')} aria-pressed=${picked.includes(p.id)} onClick=${() => toggle(p.id)}>
          <${Icon} name=${picked.includes(p.id) ? 'check' : 'add'} size=${15} />${p.name}
        </button>`)}
        ${people.length < 2 && html`<button type="button" class="l-chip-btn" onClick=${() => openModal('add-person')}><${Icon} name="person_add" size=${15} />Add a person</button>`}</div>
      <//>
      ${mode !== 'equal' && picked.length > 0 && html`<div class="form-grid">${picked.map((id) => html`
        <${Field} label=${`${nameOf(people, id)} (${mode === 'exact' ? '₹' : mode === 'percent' ? '%' : 'shares'})`} key=${id}>
          <input class="input" type="number" step="any" min="0" value=${vals[id] ?? (mode === 'shares' ? 1 : '')} onInput=${(e) => setVals((x) => ({ ...x, [id]: e.currentTarget.value }))} />
        <//>`)}</div>`}
      ${preview.length > 0 && html`<div class="l-note"><${Icon} name="calculate" /><div><b>Preview:</b> ${preview.map((x) => `${nameOf(people, x.id).split(' ')[0]} ${rs(x.share)}`).join(' · ')}</div></div>`}
    </form>
  <//>`;
}

function AddPersonModal() {
  const [name, setName] = useState('');
  const [upiId, setUpiId] = useState('');
  const [err, setErr] = useState('');
  const [upiErr, setUpiErr] = useState('');
  async function save(e) {
    e.preventDefault();
    if (!name.trim()) { setErr('Enter their name'); return; }
    // A VPA without "name@bank" can't build a UPI link or QR later, so catch typos here.
    if (upiId.trim() && !/^[^\s@]+@[^\s@]+$/.test(upiId.trim())) { setUpiErr('UPI IDs look like name@bank (e.g. sneha@okicici)'); return; }
    await updateData((d) => { d.people = [...(d.people || []), { id: uuid(), name: name.trim(), upiId: upiId.trim() }]; return d; }, `${name.trim()} added`);
    closeModal();
  }
  return html`<${Modal} title="Add a person" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="person_add" onClick=${save}>Add<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <${Field} label="Name" htmlFor="pr-name" error=${err}><input id="pr-name" class="input" placeholder="e.g. Sneha" value=${name} onInput=${(e) => { setName(e.currentTarget.value); setErr(''); }} /><//>
      <${Field} label="UPI ID (optional)" htmlFor="pr-upi" hint="Used to build a one-tap payment link & QR" error=${upiErr}><input id="pr-upi" class="input" placeholder="sneha@okicici" autocapitalize="off" value=${upiId} onInput=${(e) => { setUpiId(e.currentTarget.value); setUpiErr(''); }} /><//>
    </form>
  <//>`;
}

function AddGroupModal() {
  const [name, setName] = useState('');
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault();
    if (!name.trim()) { setErr('Enter a group name'); return; }
    await updateData((d) => { d.groups = [...(d.groups || []), { id: uuid(), name: name.trim(), icon: 'group' }]; return d; }, `Group "${name.trim()}" created`);
    closeModal();
  }
  return html`<${Modal} title="New group" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="add" onClick=${save}>Create<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <${Field} label="Group name" htmlFor="gr-name" error=${err}><input id="gr-name" class="input" placeholder="e.g. Manali Trip, Flat 402" value=${name} onInput=${(e) => { setName(e.currentTarget.value); setErr(''); }} /><//>
    </form>
  <//>`;
}

function SettleModal({ transfer, groupId = null }) {
  const s = useL();
  const { people = [] } = s.data;
  const fromP = people.find((p) => p.id === transfer.from) || { name: transfer.from };
  const toP = people.find((p) => p.id === transfer.to) || { name: transfer.to };
  const toMe = transfer.to === 'me';
  const [amt, setAmt] = useState(String(transfer.amount));
  // Only your own saved UPI ID may stand in when *you* are the payee — never pre-fill it for a friend's payment.
  const [upi, setUpi] = useState(toMe ? (toP.upiId || s.data.myUpiId || '') : (toP.upiId || ''));
  const [qr, setQr] = useState(null);
  const { copied, copy } = useCopy();
  const first = (p) => String(p.name || '').split(' ')[0];
  const link = upiPayLink({ upiId: upi, name: toP.name, amount: Number(amt) || 0, note: `Artha Split: ${fromP.name} to ${toP.name}` });
  const shareText = transfer.from === 'me'
    ? `Hi ${first(toP)}, sending you ${rs(Number(amt) || 0)} via UPI to ${upi || '(add your UPI ID)'} to settle up on Artha Split.`
    : `Hi ${first(fromP)}, settling up ${rs(Number(amt) || 0)} via UPI: ${upi || '(add UPI ID)'}${link ? `\n${link}` : ''}`;

  useEffect(() => {
    if (!link) { setQr(null); return; }
    loadQr().then((q) => setQr(qrSvgData(q, link, 168))).catch(() => setQr(null));
  }, [link]);

  async function markSettled() {
    const n = Math.round((Number(amt) || 0) * 100) / 100;
    if (!(n > 0)) return;
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: todayStr(), from: transfer.from, to: transfer.to, amount: n, via: 'upi', ...(groupId ? { groupId } : {}) }, ...(d.settlements || [])];
      return d;
    }, `Recorded ${rs(n)} from ${fromP.name} → ${toP.name}`);
    closeModal();
  }

  return html`<${Modal} title="Settle up via UPI" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Close<//><${Button} icon="check_circle" onClick=${markSettled}>Mark as settled<//>`}>
    <div class="col gap-12">
      <div class="l-note pos"><${Icon} name="payments" /><span><b>${fromP.name}</b> pays <b>${toP.name}</b></span></div>
      <div class="form-grid">
        <${Field} label="Amount (₹)" htmlFor="st-amt"><input id="st-amt" class="input" type="number" step="0.01" value=${amt} onInput=${(e) => setAmt(e.currentTarget.value)} /><//>
        <${Field} label=${toMe ? 'Your UPI ID' : `${first(toP)}’s UPI ID`} htmlFor="st-upi"><input id="st-upi" class="input" placeholder="name@upi" value=${upi} onInput=${(e) => setUpi(e.currentTarget.value)} /><//>
      </div>
      ${qr && html`<div class="l-qr-wrap">
        <svg width=${qr.size} height=${qr.size} viewBox=${qr.viewBox} role="img" aria-label="UPI QR code"><path d=${qr.d} fill="#0e5a4a" /></svg>
        <div class="xs muted center">Scan with GPay, PhonePe, Paytm or BHIM</div>
        <div class="row gap-8 wrap">
          <a class="btn btn-secondary btn-sm" href=${link}><${Icon} name="open_in_new" />Open UPI app</a>
          <${Button} size="sm" variant="ghost" icon="content_copy" onClick=${() => copy(shareText)}>${copied ? 'Copied!' : 'Copy WhatsApp message'}<//>
        </div>
      </div>`}
    </div>
  <//>`;
}

// ------------------------------------------------------------------ Pages
function BalancesPage() {
  const s = useL();
  const { query } = useRoute();
  const { people = [], groups = [], expenses = [], settlements = [] } = s.data;
  const [grp, setGrp] = useState('all');
  const [debtView, setDebtView] = useState('simplified');

  // Deep link from Artha Money Transactions → "Split" button
  useEffect(() => {
    if (query.fromTx) {
      const tx = (s.bridge.money.transactions || []).find((t) => String(t.id) === String(query.fromTx));
      if (tx) openModal('add-expense', { preset: { title: tx.merchant || 'Shared expense', amount: tx.amount, date: tx.date, txId: tx.id } });
    } else if (query.merchant && query.amount) {
      openModal('add-expense', { preset: { title: query.merchant, amount: Number(query.amount), date: query.date || todayStr() } });
    }
  }, [query.fromTx, query.merchant]);

  const gid = grp === 'all' ? null : grp;
  const bal = useMemo(() => netBalances(expenses, settlements, { groupId: gid }), [expenses, settlements, gid]);
  const plan = useMemo(() => simplifyDebts(bal), [bal]);
  const rawPlan = useMemo(() => rawPairwiseDebts(expenses, settlements, { groupId: gid }), [expenses, settlements, gid]);
  const shownPlan = debtView === 'pairwise' ? rawPlan : plan;
  // Auto-matching works on overall balances: an incoming UPI credit settles what a friend owes you across groups.
  const overall = useMemo(() => netBalances(expenses, settlements), [expenses, settlements]);
  const matches = useMemo(() => findSettlementMatches(s.bridge.money.transactions, overall, people, 'me', settlements, { categories: s.bridge.money.categories }), [s.bridge.money, overall, people, settlements]);
  const share = useMemo(() => personalShareSummary(expenses, 'me'), [expenses]);
  const aging = useMemo(() => debtAging(gid ? expenses.filter((e) => e.groupId === gid) : expenses, gid ? settlements.filter((x) => x.groupId === gid) : settlements, todayStr()), [expenses, settlements, gid]);
  const agingOf = Object.fromEntries(aging.map((a) => [a.id, a]));
  const ungroupedSettlements = gid ? settlements.filter((x) => !x.groupId).length : 0;

  const myBal = bal.me || 0;
  const inbound = plan.filter((x) => x.to === 'me');
  const outbound = plan.filter((x) => x.from === 'me');
  const owedToMe = inbound.reduce((a, x) => a + x.amount, 0);
  const iOwe = outbound.reduce((a, x) => a + x.amount, 0);
  const oldest = aging.find((a) => a.id !== 'me' && a.days != null && inbound.some((x) => x.from === a.id));

  async function acceptMatch(m) {
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: m.tx.date || todayStr(), from: m.from, to: m.to, amount: m.amount, via: 'sms-auto', txId: m.tx.id }, ...(d.settlements || [])];
      return d;
    }, `Settled ${rs(m.amount)} from ${nameOf(people, m.from)}`);
  }

  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Your net balance" value=${rs(myBal, { sign: true })} sub=${myBal > 0 ? 'Overall, friends owe you' : myBal < 0 ? 'Overall, you owe friends' : 'All squared up'} icon="account_balance_wallet" tone=${myBal > 0 ? 'pos' : myBal < 0 ? 'neg' : ''} />
      <${Kpi} label="Owed to you" value=${rs(owedToMe)} sub=${`${plural(inbound.length, 'payment')} coming in${oldest && oldest.days > 0 ? ` · oldest ${plural(oldest.days, 'day')}` : ''}`} icon="south_west" tone=${owedToMe > 0 ? 'pos' : ''} />
      <${Kpi} label="You owe" value=${rs(iOwe)} sub=${`${plural(outbound.length, 'payment')} to send`} icon="north_east" tone=${iOwe > 0 ? 'neg' : ''} />
      <${Kpi} label="Your true spend" value=${rs(share.myShare)} sub=${`Paid ${rs(share.paidByMe)} · ${rs(share.reimbursable)} reimbursable`} icon="pie_chart" />
    </div>

    ${matches.length > 0 && html`<${Card} title="Auto-matched incoming UPI payments" sub="Spotted in your Artha Money transactions — one tap to mark settled">
      <div class="list">${matches.map((m) => html`<div class="list-row" key=${m.tx.id}>
        <${Icon} name="bolt" class="pos" />
        <div class="grow"><b>${nameOf(people, m.from)} · ${rs(m.amount)}</b><div class="xs muted">${m.reason} · ${m.tx.merchant} (${m.tx.date ? fmtDayMonth(m.tx.date) : '—'})</div></div>
        <${Button} size="sm" icon="check" onClick=${() => acceptMatch(m)}>Mark settled<//>
      </div>`)}</div>
    <//>`}

    <div class="grid">
      <${Card} class="span-7" title=${debtView === 'pairwise' ? 'Raw pairwise balances' : 'Simplified settle-up plan'}
        sub=${debtView === 'pairwise' ? 'Direct person-to-person balances before simplifying cycles' : rawPlan.length > plan.length ? `Simplified from ${rawPlan.length} raw transfers down to ${plan.length}` : 'Fewest transfers needed to clear everyone’s balances'}
        action=${html`<div class="row gap-8 wrap">
          <${Segmented} options=${[{ value: 'simplified', label: 'Simplified' }, { value: 'pairwise', label: 'Pairwise' }]} value=${debtView} onChange=${setDebtView} label="Debt view" />
          <select class="select select-sm" aria-label="Filter by group" value=${grp} onChange=${(e) => setGrp(e.currentTarget.value)}>
            <option value="all">All groups</option>
            ${groups.map((g) => html`<option value=${g.id}>${g.name}</option>`)}
          </select>
        </div>`}>
        ${ungroupedSettlements > 0 && html`<p class="xs muted mb-8">Only bills and settlements in this group are counted — ${plural(ungroupedSettlements, 'settlement')} recorded under All groups ${ungroupedSettlements === 1 ? 'is' : 'are'} not.</p>`}
        ${shownPlan.length ? html`<div class="list">${shownPlan.map((t, i) => html`<div class="list-row" key=${`${t.from}-${t.to}-${i}`}>
          <${Icon} name="swap_horiz" />
          <div class="grow">
            <b>${nameOf(people, t.from)} → ${nameOf(people, t.to)}</b>
            <div class="xs muted">${t.to === 'me' ? 'Send UPI QR / WhatsApp reminder' : t.from === 'me' ? 'Pay via UPI and mark done' : 'Direct transfer between friends'}</div>
          </div>
          <div class="l-row-end">
            <b class=${`num ${t.to === 'me' ? 'pos' : t.from === 'me' ? 'neg' : ''}`}>${rs(t.amount)}</b>
            <${Button} size="sm" variant=${t.to === 'me' ? 'primary' : 'secondary'} icon="qr_code_2" onClick=${() => openModal('settle', { transfer: t, groupId: gid })}>Settle<//>
          </div>
        </div>`)}</div>` : html`<${Empty} icon="celebration" title="All settled up!">Everyone is square. Add a split expense whenever you share a bill.<//>`}
      <//>

      <${Card} class="span-5" title="People" sub="Everyone’s running balance"
        action=${html`<${Button} size="sm" variant="secondary" icon="person_add" onClick=${() => openModal('add-person')}>Add person<//>`}>
        <div class="list">${people.map((p) => {
          const b = bal[p.id] || 0;
          const ag = b < 0 ? agingOf[p.id] : null;
          return html`<div class="list-row" key=${p.id}>
            <div class="grow"><b>${p.name}</b><div class="xs muted">${p.upiId || 'No UPI ID saved'}${ag && ag.since ? ` · owing since ${fmtDayMonth(ag.since)}${ag.days > 0 ? ` (${plural(ag.days, 'day')})` : ''}` : ''}</div></div>
            <b class=${`num ${b > 0 ? 'pos' : b < 0 ? 'neg' : 'muted'}`}>${b === 0 ? 'Settled' : rs(b, { sign: true })}</b>
          </div>`;
        })}</div>
      <//>
    </div>
  </div>`;
}

function ExpensesPage() {
  const s = useL();
  const { people = [], groups = [], expenses = [], settlements = [] } = s.data;
  const gName = (id) => ((groups || []).find((g) => g.id === id) || { name: 'General' }).name;
  // Newest first (new splits are prepended, but seeded/imported ones may not be in date order).
  const rows = [...expenses].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  const history = [...settlements].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

  async function del(id) {
    if (!(await confirmL({ title: 'Delete this split?', body: 'Balances will recalculate automatically.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    await updateData((d) => { d.expenses = (d.expenses || []).filter((e) => e.id !== id); return d; }, 'Split removed');
  }
  async function delSettlement(x) {
    if (!(await confirmL({ title: 'Remove this settlement?', body: `${nameOf(people, x.from)} → ${nameOf(people, x.to)} · ${rs(x.amount)}. Balances will recalculate automatically.`, confirmLabel: 'Remove', tone: 'danger' }))) return;
    await updateData((d) => { d.settlements = (d.settlements || []).filter((y) => y.id !== x.id); return d; }, 'Settlement removed');
  }

  return html`<div class="stack">
    <${Card} title="Shared expenses" sub=${plural(expenses.length, 'split bill')}
      action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('add-expense')}>Split bill<//>`}>
      ${rows.length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th class="hide-sm">Date</th><th>Bill</th><th class="hide-sm">Group</th><th class="hide-sm">Paid by</th><th class="r">Total</th><th class="r"><span class="hide-sm">Your share</span><span class="show-sm">Yours</span></th><th><span class="sr-only">Actions</span></th></tr></thead>
        <tbody>${rows.map((e) => {
          const mine = ((e.shares || []).find((x) => x.id === 'me') || {}).share || 0;
          return html`<tr key=${e.id}>
            <td class="xs muted hide-sm">${e.date ? fmtFull(e.date) : '—'}</td>
            <td><b>${e.title}</b><div class="xs muted">${(e.shares || []).length} people · ${e.mode}</div>
              <div class="xs muted show-sm">${[e.date ? fmtDayMonth(e.date) : '', gName(e.groupId), `paid by ${nameOf(people, e.paidBy)}`].filter(Boolean).join(' · ')}</div></td>
            <td class="hide-sm"><${Badge}>${gName(e.groupId)}<//></td>
            <td class="hide-sm">${nameOf(people, e.paidBy)}</td>
            <td class="r num"><b>${rs(e.amount)}</b></td>
            <td class="r num">${rs(mine)}</td>
            <td class="r"><button class="icon-btn sm" aria-label=${`Delete ${e.title}`} title="Delete" onClick=${() => del(e.id)}><${Icon} name="delete" /></button></td>
          </tr>`;
        })}</tbody>
      </table></div>` : html`<${Empty} icon="receipt_long" title="No shared expenses yet">Tap Split bill or pick a recent payment from Artha Money.<//>`}
    <//>

    ${history.length > 0 && html`<${Card} title="Settlement history" sub="Recorded UPI & cash settlements">
      <div class="list">${history.map((x) => html`<div class="list-row" key=${x.id}>
        <${Icon} name="check_circle" class="pos" />
        <div class="grow"><b>${nameOf(people, x.from)} paid ${nameOf(people, x.to)}</b><div class="xs muted">${x.date ? fmtFull(x.date) : '—'} · ${x.via || 'manual'}${x.groupId ? ` · ${gName(x.groupId)}` : ''}</div></div>
        <div class="l-row-end">
          <b class="num pos">${rs(x.amount)}</b>
          <button class="icon-btn sm" aria-label="Remove settlement" title="Remove settlement" onClick=${() => delSettlement(x)}><${Icon} name="delete" /></button>
        </div>
      </div>`)}</div>
    <//>`}
  </div>`;
}

function FromMoneyPage() {
  const s = useL();
  const [linkFrom, setLinkFrom] = useState({});
  const expenses = s.data.expenses || [];
  const settlements = s.data.settlements || [];
  const already = new Set(expenses.map((e) => e.txId).filter(Boolean));
  const friends = (s.data.people || []).filter((p) => p.id !== 'me');
  const txs = (s.bridge.money.transactions || []).filter((t) => t && t.type === 'expense' && Number(t.amount) >= 200).slice(0, 25);
  const bal = useMemo(() => netBalances(expenses, settlements), [expenses, settlements]);
  // Only credits that could be a friend paying you back: someone must owe you at least that much (±2%), and the
  // credit can't predate your first shared bill. Salary, interest and freelance credits are left out by category.
  const maxOwed = Math.max(0, ...friends.map((f) => -(bal[f.id] || 0)));
  const firstBill = expenses.reduce((m, e) => (e.date && (!m || e.date < m) ? e.date : m), '');
  const credits = useMemo(() => (maxOwed > 0 ? unmatchedIncomingCredits(s.bridge.money.transactions, settlements, {
    categories: s.bridge.money.categories, maxAmount: maxOwed + Math.max(2, maxOwed * 0.02), since: firstBill,
  }) : []), [s.bridge.money, settlements, maxOwed, firstBill]);
  const payerFor = (tx) => linkFrom[tx.id] || suggestPayer(tx, friends, bal);

  async function linkCredit(tx) {
    const pid = payerFor(tx);
    if (!pid) return;
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: tx.date || todayStr(), from: pid, to: 'me', amount: Number(tx.amount) || 0, via: 'upi-linked', txId: tx.id }, ...(d.settlements || [])];
      return d;
    }, `Linked ${rs(tx.amount)} payback from ${nameOf(s.data.people, pid)}`);
  }

  return html`<div class="stack">
    <${Card} title="Split straight from Artha Money" sub="Every UPI and credit-card payment captured from your bank SMS appears here — tap Split to share it">
      ${txs.length ? html`<div class="list">${txs.map((t) => html`<div class="list-row" key=${t.id}>
        <div class="grow"><b>${t.merchant || 'Payment'}</b><div class="xs muted">${t.date ? fmtDayMonth(t.date) : '—'}${t.app ? ` · ${t.app}` : ''}${(t.note || t.notes) ? ` · ${t.note || t.notes}` : ''}</div></div>
        <div class="l-row-end">
          <b class="num">${rs(t.amount)}</b>
          ${already.has(t.id)
            ? html`<${Badge} tone="pos" icon="check">Already split<//>`
            : html`<${Button} size="sm" variant="secondary" icon="call_split" onClick=${() => openModal('add-expense', { preset: { title: t.merchant, amount: t.amount, date: t.date, txId: t.id } })}>Split<//>`}
        </div>
      </div>`)}</div>` : html`<${Empty} icon="sms" title="No recent expenses found">Once Artha Money records expenses from your bank SMS or manual entries, they’ll show up here.<//>`}
    <//>

    ${credits.length > 0 && friends.length > 0 && html`<${Card} title="Unmatched incoming UPI credits" sub="Received money from a friend with an unfamiliar VPA or partial payback? Link it here">
      <div class="list">${credits.map((t) => html`<div class="list-row" key=${t.id}>
        <${Icon} name="south_west" class="pos" />
        <div class="grow"><b>${t.merchant || 'Incoming credit'}</b><div class="xs muted">${t.date ? fmtDayMonth(t.date) : '—'}${(t.note || t.notes) ? ` · ${t.note || t.notes}` : ''}</div></div>
        <b class="num pos">+${rs(t.amount)}</b>
        <div class="l-row-end">
          <select class="select select-sm" style="width:auto;min-width:110px" aria-label="Who sent this" value=${payerFor(t)} onChange=${(e) => setLinkFrom((m) => ({ ...m, [t.id]: e.currentTarget.value }))}>
            ${friends.map((f) => html`<option value=${f.id}>${f.name}</option>`)}
          </select>
          <${Button} size="sm" variant="secondary" icon="check" onClick=${() => linkCredit(t)}>Mark settled<//>
        </div>
      </div>`)}</div>
    <//>`}
  </div>`;
}

function GroupsPage() {
  const s = useL();
  const { groups = [], expenses = [], settlements = [] } = s.data;
  return html`<div class="stack">
    <${Card} title="Your groups" sub="Trips, flatmates, office lunches"
      action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('add-group')}>New group<//>`}>
      <div class="grid">${groups.map((g) => {
        const list = expenses.filter((e) => e.groupId === g.id);
        const tot = list.reduce((a, e) => a + (Number(e.amount) || 0), 0);
        const bal = netBalances(expenses, settlements, { groupId: g.id });
        const my = bal.me || 0;
        return html`<div class="card flat span-4" key=${g.id}>
          <div class="row between"><b>${g.name}</b><${Badge} tone=${my > 0 ? 'pos' : my < 0 ? 'neg' : ''}>${my === 0 ? 'Settled' : rs(my, { sign: true })}<//></div>
          <div class="xs muted mt-8">${list.length} bill${list.length === 1 ? '' : 's'} · total ${rs(tot)}</div>
          <div class="mt-12"><${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('add-expense', { preset: { groupId: g.id } })}>Add bill<//></div>
        </div>`;
      })}</div>
    <//>
  </div>`;
}

mountLifeApp({
  id: 'split',
  name: 'Split',
  seed: seedSplit,
  primaryAction: { label: 'Split bill', icon: 'call_split', run: () => openModal('add-expense') },
  routes: [
    { path: '/', label: 'Balances', short: 'Balances', icon: 'account_balance_wallet', title: 'Split & settle up', sub: 'Free group bill splitting synced to your Artha Money transactions' },
    { path: '/expenses', label: 'Expenses', short: 'Bills', icon: 'receipt_long', title: 'Shared expenses', sub: 'Every split bill, who paid and your true personal share' },
    { path: '/from-money', label: 'From Money SMS', short: 'From SMS', icon: 'bolt', title: 'Split from bank SMS', sub: 'Pick any expense already captured in Artha Money and split it in one tap' },
    { path: '/groups', label: 'Groups', short: 'Groups', icon: 'group', title: 'Groups & trips', sub: 'Keep flatmates, trips and dinners neatly separated' },
  ].map((r, i) => ({ ...r, page: [BalancesPage, ExpensesPage, FromMoneyPage, GroupsPage][i] })),
  modals: { 'add-expense': AddExpenseModal, 'add-person': AddPersonModal, 'add-group': AddGroupModal, settle: SettleModal },
  ai: {
    prompts: ['Who owes me money right now?', 'What is my true personal spend?', 'How do I settle up in the fewest transfers?'],
    intro: 'Ask about who owes you, simplified transfers, or your real personal share.',
    context: (s) => {
      const bal = netBalances(s.data.expenses, s.data.settlements);
      return { today: todayStr(), people: s.data.people, balances: bal, transfers: simplifyDebts(bal), share: personalShareSummary(s.data.expenses) };
    },
    suggestions: (s) => {
      const plan = simplifyDebts(netBalances(s.data.expenses, s.data.settlements));
      const inAmt = plan.filter((x) => x.to === 'me').reduce((a, x) => a + x.amount, 0);
      return inAmt > 0 ? [{ title: `${rs(inAmt)} owed to you`, body: 'Tap Settle to generate a UPI QR link', prompt: 'Who owes me money right now?' }] : [];
    },
    answer: (q, ctx) => {
      const people = ctx.people || [];
      const tr = ctx.transfers || [];
      if (/true|share|spend|reimburs/i.test(q)) {
        const sh = ctx.share || {};
        return `You paid **${rs(sh.paidByMe || 0)}** in group bills, but your true personal share is **${rs(sh.myShare || 0)}** — **${rs(sh.reimbursable || 0)}** is reimbursable by friends.`;
      }
      if (!tr.length) return 'Everyone is settled up right now — no pending transfers.';
      return `To clear all balances in **${tr.length} transfer${tr.length === 1 ? '' : 's'}**:\n${tr.map((t) => `- **${nameOf(people, t.from)}** → **${nameOf(people, t.to)}**: **${rs(t.amount)}**`).join('\n')}`;
    },
  },
});
