// Artha Split — free Splitwise, auto-linked to your Artha Money transactions, with minimum-transfer
// simplification, scannable UPI QR settle-up links, auto-match incoming UPI credits and true personal share.
import { html, useState, useEffect, useMemo, cx } from '../../js/lib/ui.js';
import { useRoute, navigate } from '../../js/lib/router.js';
import { Card, Icon, Button, Badge, Field, Modal, Segmented, Empty, useCopy } from '../../js/components/common.js';
import { money } from '../../js/lib/format.js';
import { todayStr, addDays } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { useL, updateData, openModal, closeModal, toast, confirmL, loadQr, qrSvgData } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { computeShares, netBalances, simplifyDebts, rawPairwiseDebts, upiPayLink, findSettlementMatches, unmatchedIncomingCredits, personalShareSummary } from '../core/split.js';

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
  const numAmt = Number(amount) || 0;
  const preview = computeShares(numAmt, mode, picked.map((id) => ({ id, value: Number(vals[id]) || (mode === 'shares' ? 1 : 0) })));
  const sumPreview = Math.round(preview.reduce((a, x) => a + x.share, 0) * 100) / 100;

  async function save(e) {
    e.preventDefault();
    const next = {};
    if (!title.trim()) next.title = 'Give this expense a name';
    if (!(numAmt > 0)) next.amount = 'Enter an amount greater than 0';
    if (picked.length < 2) next.picked = 'Pick at least 2 people to split between';
    if (mode === 'exact' && Math.abs(sumPreview - numAmt) > 1) next.picked = `Exact shares add up to ${money(sumPreview)}, not ${money(numAmt)}`;
    if (mode === 'percent') {
      const pctSum = picked.reduce((a, id) => a + (Number(vals[id]) || 0), 0);
      if (Math.abs(pctSum - 100) > 0.5) next.picked = `Percentages add up to ${pctSum}% (need 100%)`;
    }
    setErrs(next);
    if (Object.keys(next).length) return;
    await updateData((d) => {
      d.expenses = [{ id: uuid(), date, title: title.trim(), amount: numAmt, paidBy, groupId, mode, shares: preview, txId: preset.txId || null }, ...(d.expenses || [])];
      return d;
    }, `Split ${money(numAmt)} between ${picked.length} people`);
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
        <div class="l-chips">${people.map((p) => html`<button type="button" class=${cx('l-chip-btn', picked.includes(p.id) && 'on')} onClick=${() => toggle(p.id)}>
          <${Icon} name=${picked.includes(p.id) ? 'check' : 'add'} size=${15} />${p.name}
        </button>`)}</div>
      <//>
      ${mode !== 'equal' && picked.length > 0 && html`<div class="form-grid">${picked.map((id) => html`
        <${Field} label=${`${nameOf(people, id)} (${mode === 'exact' ? '₹' : mode === 'percent' ? '%' : 'shares'})`} key=${id}>
          <input class="input" type="number" step="any" value=${vals[id] ?? (mode === 'shares' ? 1 : '')} onInput=${(e) => setVals((x) => ({ ...x, [id]: e.currentTarget.value }))} />
        <//>`)}</div>`}
      ${preview.length > 0 && html`<div class="l-note"><${Icon} name="calculate" /><div><b>Preview:</b> ${preview.map((x) => `${nameOf(people, x.id).split(' ')[0]} ${money(x.share)}`).join(' · ')}</div></div>`}
    </form>
  <//>`;
}

function AddPersonModal() {
  const [name, setName] = useState('');
  const [upiId, setUpiId] = useState('');
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault();
    if (!name.trim()) { setErr('Enter their name'); return; }
    await updateData((d) => { d.people = [...(d.people || []), { id: uuid(), name: name.trim(), upiId: upiId.trim() }]; return d; }, `${name.trim()} added`);
    closeModal();
  }
  return html`<${Modal} title="Add a person" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="person_add" onClick=${save}>Add<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <${Field} label="Name" htmlFor="pr-name" error=${err}><input id="pr-name" class="input" placeholder="e.g. Sneha" value=${name} onInput=${(e) => { setName(e.currentTarget.value); setErr(''); }} /><//>
      <${Field} label="UPI ID (optional)" htmlFor="pr-upi" hint="Used to build a one-tap payment link & QR"><input id="pr-upi" class="input" placeholder="sneha@okicici" value=${upiId} onInput=${(e) => setUpiId(e.currentTarget.value)} /><//>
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

function SettleModal({ transfer }) {
  const s = useL();
  const { people = [] } = s.data;
  const fromP = people.find((p) => p.id === transfer.from) || { name: transfer.from };
  const toP = people.find((p) => p.id === transfer.to) || { name: transfer.to };
  const [amt, setAmt] = useState(String(transfer.amount));
  const [upi, setUpi] = useState(toP.upiId || s.data.myUpiId || '');
  const [qr, setQr] = useState(null);
  const { copied, copy } = useCopy();
  const link = upiPayLink({ upiId: upi, name: toP.name, amount: Number(amt) || 0, note: `Artha Split: ${fromP.name} to ${toP.name}` });
  const shareText = `Hi ${fromP.name.split(' ')[0]}, settling up ${money(Number(amt) || 0)} via UPI: ${upi || '(add UPI ID)'}${link ? `\n${link}` : ''}`;

  useEffect(() => {
    if (!link) { setQr(null); return; }
    loadQr().then((q) => setQr(qrSvgData(q, link, 168))).catch(() => setQr(null));
  }, [link]);

  async function markSettled() {
    const n = Number(amt) || 0;
    if (!(n > 0)) return;
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: todayStr(), from: transfer.from, to: transfer.to, amount: n, via: 'upi' }, ...(d.settlements || [])];
      return d;
    }, `Recorded ${money(n)} from ${fromP.name} → ${toP.name}`);
    closeModal();
  }

  return html`<${Modal} title="Settle up via UPI" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Close<//><${Button} icon="check_circle" onClick=${markSettled}>Mark as settled<//>`}>
    <div class="col gap-12">
      <div class="l-note pos"><${Icon} name="payments" /><span><b>${fromP.name}</b> pays <b>${toP.name}</b></span></div>
      <div class="form-grid">
        <${Field} label="Amount (₹)" htmlFor="st-amt"><input id="st-amt" class="input" type="number" step="0.01" value=${amt} onInput=${(e) => setAmt(e.currentTarget.value)} /><//>
        <${Field} label=${`${toP.name.split(' ')[0]}’s UPI ID`} htmlFor="st-upi"><input id="st-upi" class="input" placeholder="name@upi" value=${upi} onInput=${(e) => setUpi(e.currentTarget.value)} /><//>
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

  const bal = useMemo(() => netBalances(expenses, settlements, { groupId: grp === 'all' ? null : grp }), [expenses, settlements, grp]);
  const plan = useMemo(() => simplifyDebts(bal), [bal]);
  const rawPlan = useMemo(() => rawPairwiseDebts(expenses, settlements, { groupId: grp === 'all' ? null : grp }), [expenses, settlements, grp]);
  const shownPlan = debtView === 'pairwise' ? rawPlan : plan;
  const matches = useMemo(() => findSettlementMatches(s.bridge.money.transactions, bal, people, 'me', settlements), [s.bridge.money.transactions, bal, people, settlements]);
  const share = useMemo(() => personalShareSummary(expenses, 'me'), [expenses]);

  const myBal = bal.me || 0;
  const owedToMe = plan.filter((x) => x.to === 'me').reduce((a, x) => a + x.amount, 0);
  const iOwe = plan.filter((x) => x.from === 'me').reduce((a, x) => a + x.amount, 0);

  async function acceptMatch(m) {
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: m.tx.date || todayStr(), from: m.from, to: m.to, amount: m.amount, via: 'sms-auto', txId: m.tx.id }, ...(d.settlements || [])];
      return d;
    }, `Settled ${money(m.amount)} from ${nameOf(people, m.from)}`);
  }

  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Your net balance" value=${money(myBal, { sign: true })} sub=${myBal > 0 ? 'Overall, friends owe you' : myBal < 0 ? 'Overall, you owe friends' : 'All squared up'} icon="account_balance_wallet" tone=${myBal > 0 ? 'pos' : myBal < 0 ? 'neg' : ''} />
      <${Kpi} label="Owed to you" value=${money(owedToMe)} sub=${`${plan.filter((x) => x.to === 'me').length} payment(s) coming in`} icon="south_west" tone=${owedToMe > 0 ? 'pos' : ''} />
      <${Kpi} label="You owe" value=${money(iOwe)} sub=${`${plan.filter((x) => x.from === 'me').length} payment(s) to send`} icon="north_east" tone=${iOwe > 0 ? 'neg' : ''} />
      <${Kpi} label="Your true spend" value=${money(share.myShare)} sub=${`Paid ${money(share.paidByMe)} · ${money(share.reimbursable)} reimbursable`} icon="pie_chart" />
    </div>

    ${matches.length > 0 && html`<${Card} title="Auto-matched incoming UPI payments" sub="Spotted in your Artha Money transactions — one tap to mark settled">
      <div class="list">${matches.map((m) => html`<div class="list-row" key=${m.tx.id}>
        <${Icon} name="bolt" class="pos" />
        <div class="grow"><b>${nameOf(people, m.from)} · ${money(m.amount)}</b><div class="xs muted">${m.reason} · ${m.tx.merchant} (${m.tx.date})</div></div>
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
        ${shownPlan.length ? html`<div class="list">${shownPlan.map((t, i) => html`<div class="list-row" key=${`${t.from}-${t.to}-${i}`}>
          <${Icon} name="swap_horiz" />
          <div class="grow">
            <b>${nameOf(people, t.from)} → ${nameOf(people, t.to)}</b>
            <div class="xs muted">${t.to === 'me' ? 'Send UPI QR / WhatsApp reminder' : t.from === 'me' ? 'Pay via UPI and mark done' : 'Direct transfer between friends'}</div>
          </div>
          <b class=${`num ${t.to === 'me' ? 'pos' : t.from === 'me' ? 'neg' : ''}`}>${money(t.amount)}</b>
          <${Button} size="sm" variant=${t.to === 'me' ? 'primary' : 'secondary'} icon="qr_code_2" onClick=${() => openModal('settle', { transfer: t })}>Settle<//>
        </div>`)}</div>` : html`<${Empty} icon="celebration" title="All settled up!">Everyone is square. Add a split expense whenever you share a bill.<//>`}
      <//>

      <${Card} class="span-5" title="People" sub="Everyone’s running balance"
        action=${html`<${Button} size="sm" variant="secondary" icon="person_add" onClick=${() => openModal('add-person')}>Add person<//>`}>
        <div class="list">${people.map((p) => {
          const b = bal[p.id] || 0;
          return html`<div class="list-row" key=${p.id}>
            <div class="grow"><b>${p.name}</b><div class="xs muted">${p.upiId || 'No UPI ID saved'}</div></div>
            <b class=${`num ${b > 0 ? 'pos' : b < 0 ? 'neg' : 'muted'}`}>${b === 0 ? 'Settled' : money(b, { sign: true })}</b>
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

  async function del(id) {
    if (!(await confirmL({ title: 'Delete this split?', body: 'Balances will recalculate automatically.', confirmLabel: 'Delete', tone: 'danger' }))) return;
    await updateData((d) => { d.expenses = (d.expenses || []).filter((e) => e.id !== id); return d; }, 'Split removed');
  }

  return html`<div class="stack">
    <${Card} title="Shared expenses" sub=${`${expenses.length} split bills`}
      action=${html`<${Button} size="sm" icon="add" onClick=${() => openModal('add-expense')}>Split bill<//>`}>
      ${expenses.length ? html`<div class="l-tbl-wrap"><table class="l-tbl">
        <thead><tr><th>Date</th><th>Bill</th><th>Group</th><th>Paid by</th><th class="r">Total</th><th class="r">Your share</th><th></th></tr></thead>
        <tbody>${expenses.map((e) => {
          const mine = ((e.shares || []).find((x) => x.id === 'me') || {}).share || 0;
          return html`<tr key=${e.id}>
            <td class="xs muted">${e.date}</td>
            <td><b>${e.title}</b><div class="xs muted">${(e.shares || []).length} people · ${e.mode}</div></td>
            <td><${Badge}>${gName(e.groupId)}<//></td>
            <td>${nameOf(people, e.paidBy)}</td>
            <td class="r num"><b>${money(e.amount)}</b></td>
            <td class="r num">${money(mine)}</td>
            <td class="r"><button class="icon-btn sm" aria-label="Delete" onClick=${() => del(e.id)}><${Icon} name="delete" /></button></td>
          </tr>`;
        })}</tbody>
      </table></div>` : html`<${Empty} icon="receipt_long" title="No shared expenses yet">Tap Split bill or pick a recent payment from Artha Money.<//>`}
    <//>

    ${settlements.length > 0 && html`<${Card} title="Settlement history" sub="Recorded UPI & cash settlements">
      <div class="list">${settlements.map((x) => html`<div class="list-row" key=${x.id}>
        <${Icon} name="check_circle" class="pos" />
        <div class="grow"><b>${nameOf(people, x.from)} paid ${nameOf(people, x.to)}</b><div class="xs muted">${x.date} · ${x.via || 'manual'}</div></div>
        <b class="num pos">${money(x.amount)}</b>
      </div>`)}</div>
    <//>`}
  </div>`;
}

function FromMoneyPage() {
  const s = useL();
  const [linkFrom, setLinkFrom] = useState({});
  const already = new Set((s.data.expenses || []).map((e) => e.txId).filter(Boolean));
  const friends = (s.data.people || []).filter((p) => p.id !== 'me');
  const txs = (s.bridge.money.transactions || []).filter((t) => t && t.type === 'expense' && Number(t.amount) >= 200).slice(0, 25);
  const credits = useMemo(() => unmatchedIncomingCredits(s.bridge.money.transactions, s.data.settlements), [s.bridge.money.transactions, s.data.settlements]);

  async function linkCredit(tx) {
    const pid = linkFrom[tx.id] || (friends[0] && friends[0].id);
    if (!pid) return;
    await updateData((d) => {
      d.settlements = [{ id: uuid(), date: tx.date || todayStr(), from: pid, to: 'me', amount: Number(tx.amount) || 0, via: 'upi-linked', txId: tx.id }, ...(d.settlements || [])];
      return d;
    }, `Linked ${money(tx.amount)} payback from ${nameOf(s.data.people, pid)}`);
  }

  return html`<div class="stack">
    <${Card} title="Split straight from Artha Money" sub="Every UPI and credit-card payment captured from your bank SMS appears here — tap Split to share it">
      ${txs.length ? html`<div class="list">${txs.map((t) => html`<div class="list-row" key=${t.id}>
        <div class="grow"><b>${t.merchant || 'Payment'}</b><div class="xs muted">${t.date}${t.app ? ` · ${t.app}` : ''}${(t.note || t.notes) ? ` · ${t.note || t.notes}` : ''}</div></div>
        <b class="num">${money(t.amount)}</b>
        ${already.has(t.id)
          ? html`<${Badge} tone="pos" icon="check">Already split<//>`
          : html`<${Button} size="sm" variant="secondary" icon="call_split" onClick=${() => openModal('add-expense', { preset: { title: t.merchant, amount: t.amount, date: t.date, txId: t.id } })}>Split<//>`}
      </div>`)}</div>` : html`<${Empty} icon="sms" title="No recent expenses found">Once Artha Money records expenses from your bank SMS or manual entries, they’ll show up here.<//>`}
    <//>

    ${credits.length > 0 && friends.length > 0 && html`<${Card} title="Unmatched incoming UPI credits" sub="Received money from a friend with an unfamiliar VPA or partial payback? Link it here">
      <div class="list">${credits.map((t) => html`<div class="list-row" key=${t.id}>
        <${Icon} name="south_west" class="pos" />
        <div class="grow"><b>${t.merchant || 'Incoming credit'}</b><div class="xs muted">${t.date}${(t.note || t.notes) ? ` · ${t.note || t.notes}` : ''}</div></div>
        <b class="num pos">+${money(t.amount)}</b>
        <select class="select select-sm" style="width:auto;min-width:110px" aria-label="Who sent this" value=${linkFrom[t.id] || friends[0].id} onChange=${(e) => setLinkFrom((m) => ({ ...m, [t.id]: e.currentTarget.value }))}>
          ${friends.map((f) => html`<option value=${f.id}>${f.name}</option>`)}
        </select>
        <${Button} size="sm" variant="secondary" icon="check" onClick=${() => linkCredit(t)}>Mark settled<//>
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
          <div class="row between"><b>${g.name}</b><${Badge} tone=${my > 0 ? 'pos' : my < 0 ? 'neg' : ''}>${my === 0 ? 'Settled' : money(my, { sign: true })}<//></div>
          <div class="xs muted mt-8">${list.length} bill${list.length === 1 ? '' : 's'} · total ${money(tot)}</div>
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
      return inAmt > 0 ? [{ title: `${money(inAmt)} owed to you`, body: 'Tap Settle to generate a UPI QR link', prompt: 'Who owes me money right now?' }] : [];
    },
    answer: (q, ctx) => {
      const people = ctx.people || [];
      const tr = ctx.transfers || [];
      if (/true|share|spend|reimburs/i.test(q)) {
        const sh = ctx.share || {};
        return `You paid **${money(sh.paidByMe || 0)}** in group bills, but your true personal share is **${money(sh.myShare || 0)}** — **${money(sh.reimbursable || 0)}** is reimbursable by friends.`;
      }
      if (!tr.length) return 'Everyone is settled up right now — no pending transfers.';
      return `To clear all balances in **${tr.length} transfer${tr.length === 1 ? '' : 's'}**:\n${tr.map((t) => `- **${nameOf(people, t.from)}** → **${nameOf(people, t.to)}**: **${money(t.amount)}**`).join('\n')}`;
    },
  },
});
