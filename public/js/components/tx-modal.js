// Add / edit transaction modal (with SMS paste, auto-categorisation and budget impact).
import { html, useState, useMemo, useEffect, useRef, cx } from '../lib/ui.js';
import { Modal, Button, Icon, Field, Segmented, CatIcon, Toggle } from './common.js';
import {
  useStore, closeModal, addTransaction, updateTransaction, deleteTransaction, learnRule, learnImpact, today, confirmDialog,
} from '../data/store.js';
import { money, pct, parseMoneyInput, currencySymbol } from '../lib/format.js';
import { periodFor, nowParts } from '../lib/dates.js';
import { byId } from '../lib/util.js';
import {
  categorize, buildTransaction, suggestTransaction, learnPolicy, paymentAppOf, paymentContext, findCardPaymentMatch, NOT_CARD_BILL_TAG,
} from '../core/categorize.js';
import { parseSms } from '../core/sms-parser.js';
import { summarize, inRange } from '../core/analytics.js';
import { UPI_APPS, METHODS, ACCOUNT_TYPES } from '../core/defaults.js';

const TYPE_OPTS = [
  { value: 'expense', label: 'Expense', icon: 'north_east', class: 't-expense' },
  { value: 'income', label: 'Income', icon: 'south_west', class: 't-income' },
  { value: 'transfer', label: 'Transfer', icon: 'swap_horiz', class: 't-transfer' },
];

// Money that leaves an account without being spending: one tap switches the type to Transfer.
const NOT_SPENDING = {
  expense: [['cc_bill', 'Credit card bill'], ['self', 'To my own account'], ['invest', 'Investment'], ['atm', 'Cash withdrawal']],
  income: [['self', 'From my own account']],
};

export function CategoryGrid({ categories, value, onChange, suggested }) {
  return html`<div class="pick-grid">
    ${categories.map((c) => html`<button type="button" key=${c.id} class=${cx('pick', value === c.id && 'on')} style=${`--c:${c.color}`} onClick=${() => onChange(c.id)}>
      <${CatIcon} cat=${c} />
      <span>${c.name}</span>
      ${suggested === c.id && value !== c.id && html`<span class="xs" style="color:var(--brand)">Suggested</span>`}
    </button>`)}
  </div>`;
}

export function AccountSelect({ accounts, value, onChange, id, placeholder = 'No account', filter }) {
  const list = accounts.filter((a) => !a.archived && (!filter || filter(a)));
  return html`<select id=${id} class="select" value=${value || ''} onChange=${(e) => onChange(e.currentTarget.value || null)}>
    <option value="">${placeholder}</option>
    ${list.map((a) => html`<option value=${a.id}>${a.name}${a.last4 ? ` ••${a.last4}` : ''} · ${ACCOUNT_TYPES[a.type]?.label || a.type}</option>`)}
  </select>`;
}

export function TransactionModal({ tx, preset = {} }) {
  const s = useStore();
  const editing = !!tx;
  const now = nowParts();
  const settings = (s.profile && s.profile.settings) || {};
  const defaultAccount = settings.default_account_id || (s.accounts.find((a) => a.type === 'bank' && !a.archived) || {}).id || null;
  const [f, setF] = useState(() => ({
    type: tx ? tx.type : preset.type || 'expense',
    amount: tx ? String(tx.amount) : preset.amount ? String(preset.amount) : '',
    merchant: tx ? tx.merchant || '' : preset.merchant || '',
    category_id: tx ? tx.category_id : preset.category_id || null,
    account_id: tx ? tx.account_id : preset.account_id || defaultAccount,
    to_account_id: tx ? tx.to_account_id : null,
    date: tx ? tx.date : preset.date || today(),
    time: tx ? tx.time || '' : now.time,
    method: tx ? tx.method || 'upi' : preset.method || 'upi',
    app: tx ? tx.app || '' : (s.profile && s.profile.default_upi_app) || '',
    note: tx ? tx.note || '' : '',
    affects_balance: tx ? tx.affects_balance !== false : true,
  }));
  const [manualCat, setManualCat] = useState(editing || !!preset.category_id);
  const [remember, setRemember] = useState(false);
  const [applyPast, setApplyPast] = useState(false);
  const [showSms, setShowSms] = useState(!!preset.sms);
  const [sms, setSms] = useState('');
  const [smsMsg, setSmsMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const amountRef = useRef(null);
  const set = (patch) => setF((x) => ({ ...x, ...patch }));
  const clearErr = (k) => setErrors((x) => (x[k] ? { ...x, [k]: '' } : x));

  useEffect(() => { if (!editing && amountRef.current) amountRef.current.focus(); }, []);

  const cats = useMemo(() => {
    const active = s.categories.filter((c) => !c.archived);
    if (f.type === 'transfer') return active.filter((c) => c.type === 'transfer');
    if (f.type === 'income') return [...active.filter((c) => c.type === 'income'), ...active.filter((c) => c.type === 'expense')];
    return active.filter((c) => c.type === 'expense');
  }, [s.categories, f.type]);

  // The row as it stands (for payment-app and card-bill checks).
  const raw = tx ? tx.raw || '' : f._raw || '';
  const draft = useMemo(() => ({
    id: tx ? tx.id : '_draft', type: f.type, amount: parseMoneyInput(f.amount), date: f.date, time: f.time, method: f.method,
    merchant: f.merchant, note: f.note, raw, account_id: f.account_id, category_id: f.category_id, tags: (tx && tx.tags) || [],
  }), [tx, f.type, f.amount, f.date, f.time, f.method, f.merchant, f.note, raw, f.account_id, f.category_id]);
  // Paid through a payment app (Amazon Pay, Paytm…): its name says nothing about what was bought.
  const via = useMemo(() => paymentAppOf(draft, s.accounts), [draft, s.accounts]);

  const suggestion = useMemo(() => {
    if (!f.merchant || f.merchant.length < 2) return null;
    const m = categorize({ merchant: f.merchant, note: f.note, text: raw, direction: f.type === 'income' ? 'credit' : 'debit', via: via ? via.name : null }, s.rules, s.categories);
    if (m && cats.some((c) => c.id === m.category.id)) return m;
    const h = suggestTransaction(draft, s.categories, s.transactions, { userName: (s.profile && s.profile.name) || '', accounts: s.accounts });
    if (h && h.category && h.confidence !== 'low' && cats.some((c) => c.id === h.category.id)) {
      return { category: h.category, keyword: h.reason, fromHeuristic: true };
    }
    return null;
  }, [draft, via, raw, s.rules, s.categories, s.transactions, s.accounts, cats]);

  useEffect(() => {
    if (!manualCat) set({ category_id: suggestion ? suggestion.category.id : null });
  }, [suggestion, manualCat]);

  useEffect(() => {
    if (f.category_id && !cats.some((c) => c.id === f.category_id)) set({ category_id: null });
  }, [f.type]);

  const merchants = useMemo(() => {
    const seen = new Map();
    for (const t of s.transactions.slice(0, 600)) if (t.merchant && !seen.has(t.merchant)) seen.set(t.merchant, true);
    return [...seen.keys()].slice(0, 80);
  }, [s.transactions]);

  const cat = s.categories.find((c) => c.id === f.category_id) || null;
  const amount = parseMoneyInput(f.amount);
  const impact = useMemo(() => {
    if (f.type !== 'expense' || !cat || !(Number(cat.monthly_limit) > 0) || !(amount > 0)) return null;
    const p = periodFor(today(), (s.profile && s.profile.month_start_day) || 1);
    if (f.date < p.start || f.date > p.end) return null;
    const list = inRange(s.transactions, p.start, p.end).filter((t) => !tx || t.id !== tx.id);
    const spent = (summarize(list, byId(s.categories)).byCat.get(cat.id) || 0) + amount;
    const lim = Number(cat.monthly_limit);
    return { spent, lim, ratio: spent / lim, alertAt: (Number(cat.alert_at) || 80) / 100 };
  }, [f.type, cat, amount, f.date, s.transactions]);

  // "Always categorise": never for payment apps / UPI IDs, off by default for marketplaces (Amazon, Flipkart…).
  const policy = via ? learnPolicy(via.name, { type: f.type }) : learnPolicy(f.merchant, { type: f.type });
  const learnable = !!(policy.allowed && f.merchant.trim() && cat && f.type !== 'transfer' && (!suggestion || suggestion.fromHeuristic || suggestion.category.id !== cat.id));
  const pastCount = useMemo(() => (learnable && remember ? learnImpact(f.merchant.trim(), cat.id, { exceptId: tx ? tx.id : null }) : 0), [learnable, remember, f.merchant, cat, s.transactions, s.rules]);

  // Looks like a credit card bill counted as spending?
  const ccCat = s.categories.find((c) => c.key === 'cc_bill' && !c.archived) || null;
  const cardHint = useMemo(() => {
    if (!ccCat || f.type !== 'expense' || !(draft.amount > 0) || draft.tags.includes(NOT_CARD_BILL_TAG)) return null;
    const m = findCardPaymentMatch(draft, s.transactions, s.categories, s.accounts);
    if (m) return `Same amount as the payment received on ${m.card ? m.card.name : 'your credit card'} (${m.credit.date}).`;
    if (f.method !== 'card' && paymentContext(raw) === 'cc_bill') return 'The SMS says this was a credit card bill.';
    if (via && (draft.amount >= 1000 || !f.category_id)) return `Paid through ${via.name}, which is also used to pay card bills.`;
    return null;
  }, [ccCat, f.type, f.method, f.category_id, draft, raw, via, s.transactions, s.categories, s.accounts]);
  // The card's own "payment received" SMS is already saved: don't add the card as "To account" too.
  const cardSideSaved = useMemo(() => {
    if (!ccCat || f.type !== 'transfer' || f.category_id !== ccCat.id || !(draft.amount > 0)) return false;
    return !!findCardPaymentMatch({ ...draft, type: 'expense' }, s.transactions, s.categories, s.accounts);
  }, [ccCat, f.type, f.category_id, draft, s.transactions, s.categories, s.accounts]);

  function pickCategory(id) {
    setManualCat(true);
    setApplyPast(false);
    set({ category_id: id });
    setRemember(!!(policy.defaultOn && f.merchant.trim() && (!suggestion || suggestion.category.id !== id)));
  }

  function markNotSpending(key) {
    const c = s.categories.find((x) => x.key === key && !x.archived);
    if (!c) return;
    setManualCat(true);
    setRemember(false);
    const fromAcc = f.account_id ? s.accounts.find((a) => a.id === f.account_id) : null;
    // Income → transfer: the account the money came INTO becomes the transfer's "To account". A card bill
    // recorded against the card itself is money INTO the card, too (a card can't pay its own bill).
    if (f.type === 'income' || (key === 'cc_bill' && fromAcc && fromAcc.type === 'credit_card')) set({ type: 'transfer', category_id: c.id, account_id: null, to_account_id: f.account_id || null });
    else set({ type: 'transfer', category_id: c.id, to_account_id: key === 'self' || key === 'atm' ? f.to_account_id : null });
    clearErr('account');
  }

  function fillFromSms() {
    if (!sms.trim()) { setErrors((x) => ({ ...x, sms: 'Paste a bank or card SMS first' })); return; }
    const parsed = parseSms(sms, { timeZone: settings.timezone || undefined });
    if (!parsed) { setErrors((x) => ({ ...x, sms: "That doesn't look like a completed bank transaction (OTPs, requests and reminders are ignored)." })); return; }
    const t = buildTransaction(parsed, { rules: s.rules, categories: s.categories, accounts: s.accounts, defaultUpiApp: s.profile && s.profile.default_upi_app, raw: sms, source: 'manual' });
    setF((x) => ({
      ...x, type: t.type, amount: String(t.amount), merchant: t.merchant || '', category_id: t.category_id,
      account_id: t.account_id || x.account_id, to_account_id: t.to_account_id, date: t.date, time: t.time || x.time,
      method: t.method || x.method, app: t.app || x.app, _ref: t.ref, _raw: t.raw,
    }));
    setManualCat(!!t.category_id);
    setSmsMsg({ tone: 'pos', text: `Filled from SMS${t._account ? ` · matched ${t._account.name}` : ''}${t.category_id ? '' : ' · pick a category'}` });
    setShowSms(false);
  }

  async function submit(e) {
    if (e) e.preventDefault();
    const next = {};
    if (!(amount > 0)) next.amount = 'Enter an amount greater than 0';
    // A transfer needs an account — unless it's a known kind (card bill, own account…) captured without one.
    if (f.type === 'transfer' && !f.account_id && !f.to_account_id && !f.category_id) next.account = 'Pick at least one account for a transfer';
    setErrors(next);
    if (Object.keys(next).length) return;
    setBusy(true);
    const row = {
      type: f.type, amount: Math.round(amount * 100) / 100, merchant: f.merchant.trim() || (cat ? cat.name : 'Untitled'),
      category_id: f.category_id || null, account_id: f.account_id || null, to_account_id: f.type === 'transfer' ? f.to_account_id || null : null,
      date: f.date, time: f.time || null, method: f.method, app: f.method === 'upi' ? f.app || null : null, note: f.note.trim(),
      affects_balance: f.affects_balance,
    };
    if (f._ref) { row.ref = f._ref; row.raw = f._raw; row.source = 'sms'; }
    try {
      if (editing) await updateTransaction(tx.id, row);
      else await addTransaction(row);
      // Learn for the future; rewrite past transactions only when the user asked for it.
      if (remember && learnable) await learnRule(row.merchant, row.category_id, { applyToPast: applyPast && pastCount > 0 });
      closeModal();
    } catch (ex) {
      setErrors({ form: ex.message || 'Could not save' });
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    const ok = await confirmDialog({ title: 'Delete this transaction?', body: `${money(tx.amount)} · ${tx.merchant} on ${tx.date}. Account balances will be adjusted.`, confirmLabel: 'Delete', tone: 'danger' });
    if (!ok) return;
    closeModal();
    deleteTransaction(tx.id);
  }

  const splitHref = editing && tx.type === 'expense'
    ? `split/${s.mode === 'demo' ? '?demo' : ''}#/?fromTx=${encodeURIComponent(tx.id)}`
    : null;

  const footer = html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove} aria-label="Delete transaction" title="Delete transaction"><span class="hide-sm">Delete</span><//>`}
    ${splitHref && html`<a class="btn btn-soft" href=${splitHref} title="Split this expense with friends in Artha Split"><${Icon} name="group" size=${16} /><span>Split<span class="hide-sm"> bill</span></span></a>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//>
    <${Button} variant="primary" icon="check" loading=${busy} onClick=${submit}>${editing ? 'Save changes' : 'Add transaction'}<//>`;

  return html`<${Modal} title=${editing ? 'Edit transaction' : 'New transaction'} onClose=${closeModal} footer=${footer}>
    <form noValidate onSubmit=${submit} class="col gap-16" autocomplete="off">
      <${Segmented} block class="expense" options=${TYPE_OPTS} value=${f.type} onChange=${(v) => { set({ type: v }); clearErr('account'); }} label="Transaction type" />

      <div class="amount-field">
        <span class="cur">${currencySymbol()}</span>
        <input ref=${amountRef} id="tx-amount" inputmode="decimal" placeholder="0" value=${f.amount} aria-label="Amount" aria-invalid=${!!errors.amount}
          style=${`width:${Math.max(1, (f.amount || '0').length) + 0.6}ch`}
          onInput=${(e) => { set({ amount: e.currentTarget.value.replace(/[^0-9.,]/g, '') }); clearErr('amount'); }} />
      </div>
      ${errors.amount && html`<div class="field-err-center" role="alert">${errors.amount}</div>`}

      ${!editing && html`<div class="center" style="margin-top:-8px">
        ${showSms ? html`<div class="col gap-8" style="text-align:left">
          <textarea class="textarea" id="tx-sms" rows="3" aria-label="Bank SMS" aria-invalid=${!!errors.sms} placeholder="Paste a bank / card SMS here, e.g. 'Rs.450.00 debited from A/c XX4521 to VPA swiggy@icici …'" value=${sms} onInput=${(e) => { setSms(e.currentTarget.value); clearErr('sms'); }}></textarea>
          ${errors.sms && html`<span class="field-error" role="alert">${errors.sms}</span>`}
          <div class="row" style="justify-content:flex-end">
            <${Button} variant="ghost" size="sm" onClick=${() => setShowSms(false)}>Cancel<//>
            <${Button} variant="soft" size="sm" icon="auto_awesome" onClick=${fillFromSms}>Fill from SMS<//>
          </div>
        </div>` : html`<button type="button" class="link-btn small" onClick=${() => setShowSms(true)}><span class="row gap-4" style="display:inline-flex"><${Icon} name="sms" size=${16} /> Paste a bank SMS instead</span></button>`}
        ${smsMsg && html`<div class=${cx('callout', smsMsg.tone, 'mt-8')} style="text-align:left"><${Icon} name=${smsMsg.tone === 'pos' ? 'check_circle' : 'info'} /><span>${smsMsg.text}</span></div>`}
      </div>`}

      <${Field} label=${f.type === 'income' ? 'From (payer / source)' : f.type === 'transfer' ? 'Description' : 'Paid to (merchant / person)'} htmlFor="tx-merchant">
        <div class="input-group">
          <${Icon} name=${f.type === 'income' ? 'person' : f.type === 'transfer' ? 'swap_horiz' : 'storefront'} />
          <input id="tx-merchant" class="input" list="merchant-list" placeholder=${f.type === 'income' ? 'e.g. Acme Technologies' : f.type === 'transfer' ? 'e.g. Card bill, SIP, to savings' : 'e.g. Swiggy, BookMyShow, Amazon'} value=${f.merchant} onInput=${(e) => set({ merchant: e.currentTarget.value })} />
          <datalist id="merchant-list">${merchants.map((m) => html`<option value=${m} />`)}</datalist>
        </div>
      <//>

      ${cardHint && html`<div class="callout info" data-test="cardbill-hint">
        <${Icon} name="credit_score" />
        <div class="grow" style="min-width:0">
          <div><b>Was this a credit card bill?</b> ${cardHint}</div>
          <div class="xs mt-4">A card bill only moves money to the card, so it’s a transfer — counting it as spending would count your card purchases twice.</div>
          <div class="mt-8"><${Button} size="sm" variant="secondary" icon="credit_score" onClick=${() => markNotSpending('cc_bill')}>Mark as card bill<//></div>
        </div>
      </div>`}

      <div class="field">
        <div class="row between">
          <span class="field-label">Category</span>
          ${suggestion && !manualCat && html`<span class="badge brand"><${Icon} name="auto_awesome" />Auto-matched "${suggestion.keyword}"</span>`}
        </div>
        <${CategoryGrid} categories=${cats} value=${f.category_id} suggested=${suggestion && suggestion.category.id}
          onChange=${pickCategory} />
        ${NOT_SPENDING[f.type] && html`<div class="not-spending" data-test="not-spending">
          <span class="xs muted">${f.type === 'income' ? 'Not income?' : 'Not spending?'}</span>
          ${NOT_SPENDING[f.type].filter(([k]) => s.categories.some((c) => c.key === k && !c.archived)).map(([k, label]) => html`<button type="button" class="chip" key=${k} style="--c:#5F6F80" data-key=${k} onClick=${() => markNotSpending(k)}>${label}</button>`)}
        </div>`}
      </div>

      ${learnable ? html`<div class="col gap-4" data-test="remember-block">
        <${Toggle} id="tx-remember" checked=${remember} onChange=${setRemember} label=${`Always categorise "${f.merchant.trim()}" as ${cat.name}`} />
        ${policy.why && html`<span class="xs muted remember-note">${policy.why}</span>`}
        ${remember && pastCount > 0 && html`<div class="remember-past"><${Toggle} id="tx-remember-past" checked=${applyPast} onChange=${setApplyPast}
          label=${`Also move ${pastCount} past “${f.merchant.trim()}” ${pastCount === 1 ? 'transaction' : 'transactions'} to ${cat.name}`} /></div>`}
      </div>` : policy.why && cat && f.type !== 'transfer' ? html`<div class="xs muted row gap-6 start" data-test="remember-why"><${Icon} name="info" size=${16} /><span>${policy.why}</span></div>` : null}
      ${cardSideSaved && html`<div class="callout info"><${Icon} name="info" /><span>The card’s own “payment received” SMS is already saved, so leave <b>To account</b> empty — otherwise this payment counts twice on the card.</span></div>`}

      ${impact && html`<div class=${cx('callout', impact.ratio >= 1 ? 'neg' : impact.ratio >= impact.alertAt ? 'warn' : 'pos')}>
        <${Icon} name=${impact.ratio >= 1 ? 'error' : impact.ratio >= impact.alertAt ? 'warning' : 'check_circle'} fill />
        <span>${impact.ratio >= 1
          ? html`This takes <b>${cat.name}</b> to ${money(impact.spent)} — <b>${pct(impact.ratio)}</b> of your ${money(impact.lim)} budget.${cat.is_restricted ? ' This category is on your cut-back watchlist — sure about this one?' : ''}`
          : html`<b>${cat.name}</b> will be at ${money(impact.spent)} of ${money(impact.lim)} (${pct(impact.ratio)}).`}</span>
      </div>`}

      <div class="form-grid">
        <${Field} label=${f.type === 'transfer' ? 'From account' : f.type === 'income' ? 'Into account' : 'Paid from'} htmlFor="tx-account" error=${errors.account}>
          <${AccountSelect} id="tx-account" accounts=${s.accounts} value=${f.account_id} onChange=${(v) => { set({ account_id: v }); clearErr('account'); }} />
        <//>
        ${f.type === 'transfer' ? html`<${Field} label="To account" htmlFor="tx-to">
          <${AccountSelect} id="tx-to" accounts=${s.accounts} value=${f.to_account_id} onChange=${(v) => { set({ to_account_id: v }); clearErr('account'); }} filter=${(a) => a.id !== f.account_id} />
        <//>` : html`<${Field} label="Payment method" htmlFor="tx-method">
          <select id="tx-method" class="select" value=${f.method} onChange=${(e) => set({ method: e.currentTarget.value })}>
            ${METHODS.map((m) => html`<option value=${m.id}>${m.label}</option>`)}
          </select>
        <//>`}
        ${f.method === 'upi' && f.type !== 'transfer' && html`<div class="field full">
          <span class="field-label">UPI app</span>
          <div class="row wrap gap-6">
            ${UPI_APPS.slice(0, 7).map((a) => html`<button type="button" class=${cx('chip', f.app === a && 'sel')} style="--c:#0e5a4a" onClick=${() => set({ app: f.app === a ? '' : a })}>${a}</button>`)}
          </div>
        </div>`}
        <${Field} label="Date" htmlFor="tx-date"><input id="tx-date" type="date" class="input" value=${f.date} max=${today()} onInput=${(e) => set({ date: e.currentTarget.value })} /><//>
        <${Field} label="Time" htmlFor="tx-time"><input id="tx-time" type="time" class="input" value=${f.time} onInput=${(e) => set({ time: e.currentTarget.value })} /><//>
        <${Field} label="Note" class="full" htmlFor="tx-note"><input id="tx-note" class="input" placeholder="Optional" value=${f.note} onInput=${(e) => set({ note: e.currentTarget.value })} /><//>
        <div class="full"><${Toggle} id="tx-affects" checked=${f.affects_balance} onChange=${(v) => set({ affects_balance: v })} label="Update account balances" /></div>
      </div>
      ${errors.form && html`<div class="callout neg"><${Icon} name="error" /><span>${errors.form}</span></div>`}
      <button type="submit" class="hidden">Save</button>
    </form>
  <//>`;
}
