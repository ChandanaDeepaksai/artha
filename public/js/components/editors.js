// Editors for categories, rules, accounts, goals and recurring payments.
import { html, useState, useMemo, cx } from '../lib/ui.js';
import { Modal, Button, Icon, Field, Segmented, Toggle, CatIcon } from './common.js';
import { CategoryGrid, AccountSelect } from './tx-modal.js';
import {
  useStore, closeModal, saveCategory, deleteCategory, saveRule, deleteRule, saveAccount, deleteAccount, setAccountBalance,
  saveGoal, deleteGoal, contributeGoal, saveBill, deleteBill, updateTransaction, learnRule, confirmDialog, today,
} from '../data/store.js';
import { CATEGORY_ICONS, COLOR_SWATCHES, ACCOUNT_TYPES, ACCOUNT_SUBTYPES, GOAL_ICONS } from '../core/defaults.js';
import { testPattern, splitPattern } from '../core/categorize.js';
import { parseMoneyInput, currencySymbol, money } from '../lib/format.js';
import { nextMonthlyDate } from '../lib/dates.js';

const numOrNull = (v) => {
  const n = parseMoneyInput(v);
  return Number.isFinite(n) ? n : null;
};

function IconPicker({ icons, value, onChange }) {
  return html`<div class="icon-grid">${icons.map((i) => html`<button type="button" class=${value === i ? 'on' : ''} onClick=${() => onChange(i)} aria-label=${i}><${Icon} name=${i} /></button>`)}</div>`;
}
function Swatches({ value, onChange }) {
  return html`<div class="swatches">${COLOR_SWATCHES.map((c) => html`<button type="button" class=${value === c ? 'on' : ''} style=${`background:${c}`} onClick=${() => onChange(c)} aria-label=${c}></button>`)}</div>`;
}
function MoneyInput({ id, value, onInput, placeholder = '0' }) {
  return html`<div class="input-group"><span class="prefix">${currencySymbol()}</span>
    <input id=${id} class="input num" inputmode="decimal" placeholder=${placeholder} value=${value ?? ''} onInput=${(e) => onInput(e.currentTarget.value)} /></div>`;
}

// ---------------------------------------------------------------- category
export function CategoryEditor({ cat, preset = {} }) {
  const editing = !!cat;
  const [f, setF] = useState(() => ({
    name: '', type: 'expense', icon: 'category', color: '#5B6CDB', monthly_limit: '', alert_at: 80, is_restricted: false, weekly_limit: '', bucket: 'wants',
    ...(cat || preset),
    monthly_limit: cat && cat.monthly_limit != null ? String(cat.monthly_limit) : preset.monthly_limit || '',
    weekly_limit: cat && cat.weekly_limit != null ? String(cat.weekly_limit) : '',
  }));
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function submit(e) {
    if (e) e.preventDefault();
    if (!f.name.trim()) return;
    setBusy(true);
    try {
      await saveCategory({
        ...(cat || {}), name: f.name.trim(), type: f.type, icon: f.icon, color: f.color,
        monthly_limit: f.type === 'expense' ? numOrNull(f.monthly_limit) : null,
        alert_at: Number(f.alert_at) || 80, is_restricted: f.type === 'expense' && !!f.is_restricted,
        weekly_limit: f.is_restricted ? numOrNull(f.weekly_limit) : null, bucket: f.type === 'expense' ? f.bucket : null,
      });
      closeModal();
    } finally { setBusy(false); }
  }
  async function remove() {
    if (await confirmDialog({ title: `Delete "${cat.name}"?`, body: 'Its transactions become uncategorised and its rules are removed.', confirmLabel: 'Delete', tone: 'danger' })) {
      closeModal();
      deleteCategory(cat.id);
    }
  }
  return html`<${Modal} title=${editing ? 'Edit category' : 'New category'} onClose=${closeModal} footer=${html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove}>Delete<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${submit}>Save<//>`}>
    <form class="col gap-16" onSubmit=${submit}>
      <div class="row gap-16">
        <${CatIcon} cat=${{ icon: f.icon, color: f.color }} size="lg" />
        <${Field} class="grow" label="Name"><input class="input" id="cat-name" value=${f.name} onInput=${(e) => set({ name: e.currentTarget.value })} placeholder="e.g. Pets" /><//>
      </div>
      <${Segmented} block options=${[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfer' }]} value=${f.type} onChange=${(v) => set({ type: v })} />
      ${f.type === 'expense' && html`<div class="form-grid">
        <${Field} label="Monthly budget" hint="Leave empty for no limit"><${MoneyInput} id="cat-limit" value=${f.monthly_limit} onInput=${(v) => set({ monthly_limit: v })} /><//>
        <${Field} label="Warn me at">
          <select class="select" value=${f.alert_at} onChange=${(e) => set({ alert_at: Number(e.currentTarget.value) })}>
            ${[50, 60, 70, 80, 90].map((v) => html`<option value=${v}>${v}% of budget</option>`)}
          </select>
        <//>
        <${Field} label="Type of spend">
          <select class="select" value=${f.bucket || 'wants'} onChange=${(e) => set({ bucket: e.currentTarget.value })}>
            <option value="needs">Need (essential)</option><option value="wants">Want (discretionary)</option>
          </select>
        <//>
        <div class="field"><span class="field-label">Cut-back mode</span><${Toggle} id="cat-restrict" checked=${f.is_restricted} onChange=${(v) => set({ is_restricted: v })} label="Track streaks & nudge me" /></div>
        ${f.is_restricted && html`<${Field} label="Max payments per week" hint="e.g. 2 food orders a week"><input class="input" type="number" min="0" value=${f.weekly_limit} onInput=${(e) => set({ weekly_limit: e.currentTarget.value })} /><//>`}
      </div>`}
      <${Field} label="Colour"><${Swatches} value=${f.color} onChange=${(c) => set({ color: c })} /><//>
      <${Field} label="Icon"><${IconPicker} icons=${CATEGORY_ICONS} value=${f.icon} onChange=${(i) => set({ icon: i })} /><//>
    </form>
  <//>`;
}

// ---------------------------------------------------------------- rule
export function RuleEditor({ rule, preset = {} }) {
  const s = useStore();
  const editing = !!rule;
  const [pattern, setPattern] = useState(rule ? rule.pattern : preset.pattern || '');
  const [categoryId, setCategoryId] = useState(rule ? rule.category_id : preset.category_id || null);
  const [priority, setPriority] = useState(rule ? Number(rule.priority) || 0 : 10);
  const [sample, setSample] = useState('');
  const [busy, setBusy] = useState(false);
  const hit = sample ? testPattern(pattern, sample) : null;
  async function submit() {
    if (!splitPattern(pattern).length || !categoryId) return;
    setBusy(true);
    try {
      await saveRule({ ...(rule || {}), pattern: splitPattern(pattern).join('|'), category_id: categoryId, priority });
      closeModal();
    } finally { setBusy(false); }
  }
  async function remove() {
    if (await confirmDialog({ title: 'Delete this rule?', body: 'Existing transactions keep their category.', confirmLabel: 'Delete', tone: 'danger' })) { closeModal(); deleteRule(rule.id); }
  }
  return html`<${Modal} title=${editing ? 'Edit rule' : 'New auto-categorisation rule'} onClose=${closeModal} footer=${html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove}>Delete<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} disabled=${!pattern.trim() || !categoryId} onClick=${submit}>Save rule<//>`}>
    <div class="col gap-16">
      <${Field} label="When the merchant or SMS contains" hint="Separate keywords with | or commas. Short keywords (≤4 letters) match whole words only. Use /regex/ for advanced patterns.">
        <textarea class="textarea" rows="3" id="rule-pattern" value=${pattern} onInput=${(e) => setPattern(e.currentTarget.value)} placeholder="swiggy | zomato | eatsure"></textarea>
      <//>
      <div class="field"><span class="field-label">Put it in</span>
        <${CategoryGrid} categories=${s.categories.filter((c) => !c.archived)} value=${categoryId} onChange=${setCategoryId} />
      </div>
      <${Field} label="Priority">
        <${Segmented} options=${[{ value: 10, label: 'High — beats built-in rules' }, { value: 0, label: 'Normal' }]} value=${priority} onChange=${setPriority} />
      <//>
      <${Field} label="Test it" hint=${sample ? (hit ? `✓ Matches "${hit}"` : '✗ No match') : 'Type a merchant name or paste an SMS'}>
        <input class="input" value=${sample} onInput=${(e) => setSample(e.currentTarget.value)} placeholder="e.g. BUNDL TECHNOLOGIES" />
      <//>
    </div>
  <//>`;
}

// ---------------------------------------------------------------- pick category (from lists)
export function CategoryPickModal({ tx }) {
  const s = useStore();
  const [remember, setRemember] = useState(true);
  const cats = s.categories.filter((c) => !c.archived && (tx.type === 'transfer' ? c.type === 'transfer' : tx.type === 'income' ? c.type !== 'transfer' : c.type !== 'income'));
  async function pick(id) {
    const cat = s.categories.find((c) => c.id === id);
    closeModal();
    const patch = { category_id: id };
    if (cat.type === 'transfer' && tx.type !== 'transfer') patch.type = 'transfer';
    if (cat.type === 'expense' && tx.type === 'transfer') patch.type = 'expense';
    await updateTransaction(tx.id, patch, { silent: remember });
    if (remember && tx.merchant) await learnRule(tx.merchant, id, { applyToPast: true });
  }
  return html`<${Modal} title="Choose a category" onClose=${closeModal}>
    <div class="col gap-16">
      <div class="row gap-8"><span class="muted small">For</span><b>${tx.merchant}</b><span class="muted small">· ${money(tx.amount)}</span></div>
      <${CategoryGrid} categories=${cats} value=${tx.category_id} onChange=${pick} />
      ${tx.merchant && html`<${Toggle} id="pick-remember" checked=${remember} onChange=${setRemember} label=${`Remember for "${tx.merchant}" and update similar transactions`} />`}
    </div>
  <//>`;
}

// ---------------------------------------------------------------- account
const BAL_LABEL = { bank: 'Current balance', cash: 'Cash in hand', wallet: 'Wallet balance', credit_card: 'Outstanding (amount you owe)', investment: 'Current value', asset: 'Current value', loan: 'Outstanding principal' };

export function AccountEditor({ account, preset = {} }) {
  const editing = !!account;
  const [f, setF] = useState(() => ({
    type: 'bank', name: '', institution: '', subtype: '', last4: '', balance: '', credit_limit: '', due_day: '', interest_rate: '', include_in_networth: true,
    ...preset, ...(account || {}),
  }));
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const meta = ACCOUNT_TYPES[f.type];
  async function submit(e) {
    if (e) e.preventDefault();
    if (!f.name.trim()) return;
    setBusy(true);
    try {
      await saveAccount({
        ...(account || {}), type: f.type, name: f.name.trim(), institution: (f.institution || '').trim() || null, subtype: f.subtype || null,
        last4: (String(f.last4 || '').replace(/\D/g, '').slice(-6)) || null, balance: numOrNull(f.balance) || 0,
        credit_limit: f.type === 'credit_card' ? numOrNull(f.credit_limit) : null,
        due_day: f.type === 'credit_card' && f.due_day ? Math.min(31, Math.max(1, Number(f.due_day))) : null,
        interest_rate: numOrNull(f.interest_rate), include_in_networth: !!f.include_in_networth,
      });
      closeModal();
    } finally { setBusy(false); }
  }
  async function remove() {
    if (await confirmDialog({ title: `Remove "${account.name}"?`, body: 'Transactions stay but are unlinked from this account.', confirmLabel: 'Remove', tone: 'danger' })) { closeModal(); deleteAccount(account.id); }
  }
  const showLast4 = ['bank', 'credit_card', 'wallet'].includes(f.type);
  return html`<${Modal} title=${editing ? 'Edit account' : 'Add account'} onClose=${closeModal} footer=${html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove}>Remove<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} disabled=${!f.name.trim()} onClick=${submit}>Save<//>`}>
    <form class="col gap-16" onSubmit=${submit}>
      ${!editing && html`<div class="pick-grid" style="grid-template-columns:repeat(auto-fill,minmax(112px,1fr))">
        ${Object.entries(ACCOUNT_TYPES).map(([k, m]) => html`<button type="button" class=${cx('pick', f.type === k && 'on')} style=${`--c:${m.color}`} onClick=${() => set({ type: k, subtype: '' })}>
          <${CatIcon} icon=${m.icon} color=${m.color} /><span>${m.label}</span></button>`)}
      </div>`}
      <div class="form-grid">
        <${Field} label="Name" class="full"><input class="input" id="acc-name" value=${f.name} onInput=${(e) => set({ name: e.currentTarget.value })} placeholder=${{ bank: 'e.g. HDFC Savings', credit_card: 'e.g. HDFC Regalia', investment: 'e.g. Zerodha stocks', loan: 'e.g. Home loan', asset: 'e.g. Apartment', cash: 'Cash in wallet', wallet: 'e.g. Paytm wallet' }[f.type]} /><//>
        ${f.type !== 'cash' && html`<${Field} label="Bank / provider"><input class="input" value=${f.institution || ''} onInput=${(e) => set({ institution: e.currentTarget.value })} placeholder="e.g. HDFC Bank" /><//>`}
        ${ACCOUNT_SUBTYPES[f.type] && html`<${Field} label="Kind"><select class="select" value=${f.subtype || ''} onChange=${(e) => set({ subtype: e.currentTarget.value })}>
          <option value="">—</option>${ACCOUNT_SUBTYPES[f.type].map((o) => html`<option value=${o}>${o}</option>`)}</select><//>`}
        ${showLast4 && html`<${Field} label=${f.type === 'credit_card' ? 'Last 4 digits of card' : 'Last 4 digits of account'} hint="Used to match bank SMS automatically"><input class="input num" inputmode="numeric" maxlength="6" value=${f.last4 || ''} onInput=${(e) => set({ last4: e.currentTarget.value })} placeholder="4521" /><//>`}
        <${Field} label=${BAL_LABEL[f.type]}><${MoneyInput} id="acc-balance" value=${f.balance} onInput=${(v) => set({ balance: v })} /><//>
        ${f.type === 'credit_card' && html`<${Field} label="Credit limit"><${MoneyInput} value=${f.credit_limit} onInput=${(v) => set({ credit_limit: v })} /><//>`}
        ${f.type === 'credit_card' && html`<${Field} label="Payment due day" hint="Day of month the bill is due"><input class="input" type="number" min="1" max="31" value=${f.due_day || ''} onInput=${(e) => set({ due_day: e.currentTarget.value })} placeholder="e.g. 22" /><//>`}
        ${(f.type === 'loan' || (f.type === 'investment' && /deposit|PPF|EPF|NPS|Bonds/i.test(f.subtype || ''))) && html`<${Field} label="Interest rate (% p.a.)"><input class="input" inputmode="decimal" value=${f.interest_rate || ''} onInput=${(e) => set({ interest_rate: e.currentTarget.value })} placeholder="7.1" /><//>`}
        <div class="full"><${Toggle} id="acc-nw" checked=${f.include_in_networth} onChange=${(v) => set({ include_in_networth: v })} label="Include in net worth" /></div>
      </div>
      ${meta && meta.liability && html`<div class="callout info"><${Icon} name="info" /><span>For ${meta.plural.toLowerCase()}, enter the amount you owe as a positive number. Card spends increase it; bill payments reduce it.</span></div>`}
    </form>
  <//>`;
}

export function BalanceEditor({ account }) {
  const [v, setV] = useState(String(account.balance ?? ''));
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    if (e) e.preventDefault();
    setBusy(true);
    try { await setAccountBalance(account.id, numOrNull(v) || 0); closeModal(); } finally { setBusy(false); }
  }
  return html`<${Modal} title=${`Update ${account.name}`} size="narrow" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${submit}>Update<//>`}>
    <form onSubmit=${submit} class="col gap-12">
      <p class="muted small">${BAL_LABEL[account.type]} — use this to reconcile with your bank app or update market value.</p>
      <div class="amount-field"><span class="cur">${currencySymbol()}</span><input id="bal-input" inputmode="decimal" value=${v} style=${`width:${Math.max(1, v.length) + 0.6}ch`} onInput=${(e) => setV(e.currentTarget.value)} autofocus /></div>
    </form>
  <//>`;
}

// ---------------------------------------------------------------- goals
export function GoalEditor({ goal, preset = {} }) {
  const s = useStore();
  const editing = !!goal;
  const [f, setF] = useState(() => ({ name: '', target_amount: '', saved_amount: '', target_date: '', icon: 'savings', color: '#0E6B57', account_id: null, ...preset, ...(goal || {}) }));
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  async function submit(e) {
    if (e) e.preventDefault();
    if (!f.name.trim() || !(numOrNull(f.target_amount) > 0)) return;
    setBusy(true);
    try {
      await saveGoal({ ...(goal || {}), name: f.name.trim(), target_amount: numOrNull(f.target_amount), saved_amount: numOrNull(f.saved_amount) || 0, target_date: f.target_date || null, icon: f.icon, color: f.color, account_id: f.account_id || null });
      closeModal();
    } finally { setBusy(false); }
  }
  async function remove() {
    if (await confirmDialog({ title: `Delete "${goal.name}"?`, body: 'This only removes the goal, not any money.', confirmLabel: 'Delete', tone: 'danger' })) { closeModal(); deleteGoal(goal.id); }
  }
  return html`<${Modal} title=${editing ? 'Edit goal' : 'New savings goal'} onClose=${closeModal} footer=${html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove}>Delete<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${submit}>Save goal<//>`}>
    <form class="col gap-16" onSubmit=${submit}>
      <div class="row gap-16"><${CatIcon} icon=${f.icon} color=${f.color} size="lg" />
        <${Field} class="grow" label="Goal"><input class="input" id="goal-name" value=${f.name} onInput=${(e) => set({ name: e.currentTarget.value })} placeholder="e.g. Emergency fund, Goa trip" /><//></div>
      <div class="form-grid">
        <${Field} label="Target amount"><${MoneyInput} id="goal-target" value=${f.target_amount} onInput=${(v) => set({ target_amount: v })} /><//>
        <${Field} label="Already saved"><${MoneyInput} value=${f.saved_amount} onInput=${(v) => set({ saved_amount: v })} /><//>
        <${Field} label="Target date"><input class="input" type="date" min=${today()} value=${f.target_date || ''} onInput=${(e) => set({ target_date: e.currentTarget.value })} /><//>
        <${Field} label="Kept in (optional)"><${AccountSelect} accounts=${s.accounts} value=${f.account_id} onChange=${(v) => set({ account_id: v })} placeholder="—" /><//>
      </div>
      <${Field} label="Colour"><${Swatches} value=${f.color} onChange=${(c) => set({ color: c })} /><//>
      <${Field} label="Icon"><${IconPicker} icons=${GOAL_ICONS} value=${f.icon} onChange=${(i) => set({ icon: i })} /><//>
    </form>
  <//>`;
}

export function ContributeModal({ goal }) {
  const [mode, setMode] = useState('add');
  const [v, setV] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e) {
    if (e) e.preventDefault();
    const n = numOrNull(v);
    if (!(n > 0)) return;
    setBusy(true);
    try { await contributeGoal(goal.id, mode === 'add' ? n : -n); closeModal(); } finally { setBusy(false); }
  }
  return html`<${Modal} title=${goal.name} size="narrow" onClose=${closeModal} footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon=${mode === 'add' ? 'add' : 'remove'} loading=${busy} onClick=${submit}>${mode === 'add' ? 'Add money' : 'Withdraw'}<//>`}>
    <form onSubmit=${submit} class="col gap-12">
      <${Segmented} block options=${[{ value: 'add', label: 'Add', icon: 'add' }, { value: 'withdraw', label: 'Withdraw', icon: 'remove' }]} value=${mode} onChange=${setMode} />
      <div class="amount-field"><span class="cur">${currencySymbol()}</span><input id="goal-amt" inputmode="decimal" placeholder="0" value=${v} style=${`width:${Math.max(1, v.length) + 0.6}ch`} onInput=${(e) => setV(e.currentTarget.value)} autofocus /></div>
      <div class="row wrap gap-6" style="justify-content:center">${[1000, 5000, 10000, 25000].map((q) => html`<button type="button" class="chip ghost" onClick=${() => setV(String(q))}>${money(q)}</button>`)}</div>
    </form>
  <//>`;
}

// ---------------------------------------------------------------- bills
export function BillEditor({ bill, preset = {} }) {
  const s = useStore();
  const editing = !!bill;
  const [f, setF] = useState(() => ({ name: '', amount: '', category_id: null, account_id: null, frequency: 'monthly', due_day: '', next_due: '', autopay: false, active: true, ...preset, ...(bill || {}) }));
  const [busy, setBusy] = useState(false);
  const set = (p) => setF((x) => ({ ...x, ...p }));
  const cats = useMemo(() => s.categories.filter((c) => !c.archived && c.type !== 'income'), [s.categories]);
  async function submit(e) {
    if (e) e.preventDefault();
    if (!f.name.trim() || !(numOrNull(f.amount) > 0)) return;
    setBusy(true);
    const dueDay = f.due_day ? Math.min(31, Math.max(1, Number(f.due_day))) : null;
    try {
      await saveBill({
        ...(bill || {}), name: f.name.trim(), amount: numOrNull(f.amount), category_id: f.category_id || null, account_id: f.account_id || null,
        frequency: f.frequency, due_day: dueDay, next_due: f.next_due || (dueDay ? nextMonthlyDate(dueDay, today()) : today()), autopay: !!f.autopay, active: f.active !== false,
      });
      closeModal();
    } finally { setBusy(false); }
  }
  async function remove() {
    if (await confirmDialog({ title: `Delete "${bill.name}"?`, body: 'Past transactions are not affected.', confirmLabel: 'Delete', tone: 'danger' })) { closeModal(); deleteBill(bill.id); }
  }
  return html`<${Modal} title=${editing ? 'Edit recurring payment' : 'New recurring payment'} onClose=${closeModal} footer=${html`
    ${editing && html`<${Button} variant="danger" class="left" icon="delete" onClick=${remove}>Delete<//>`}
    <${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="check" loading=${busy} onClick=${submit}>Save<//>`}>
    <form class="col gap-16" onSubmit=${submit}>
      <div class="form-grid">
        <${Field} label="Name" class="full"><input class="input" id="bill-name" value=${f.name} onInput=${(e) => set({ name: e.currentTarget.value })} placeholder="e.g. Rent, Netflix, SIP" /><//>
        <${Field} label="Amount"><${MoneyInput} id="bill-amount" value=${f.amount} onInput=${(v) => set({ amount: v })} /><//>
        <${Field} label="Repeats"><select class="select" value=${f.frequency} onChange=${(e) => set({ frequency: e.currentTarget.value })}>
          <option value="weekly">Weekly</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="yearly">Yearly</option></select><//>
        ${(f.frequency === 'monthly' || f.frequency === 'quarterly') && html`<${Field} label="Due on day"><input class="input" type="number" min="1" max="31" value=${f.due_day || ''} onInput=${(e) => set({ due_day: e.currentTarget.value, next_due: '' })} placeholder="e.g. 5" /><//>`}
        <${Field} label="Next due date"><input class="input" type="date" value=${f.next_due || ''} onInput=${(e) => set({ next_due: e.currentTarget.value })} /><//>
        <${Field} label="Category"><select class="select" value=${f.category_id || ''} onChange=${(e) => set({ category_id: e.currentTarget.value || null })}>
          <option value="">—</option>${cats.map((c) => html`<option value=${c.id}>${c.name}</option>`)}</select><//>
        <${Field} label="Paid from"><${AccountSelect} accounts=${s.accounts} value=${f.account_id} onChange=${(v) => set({ account_id: v })} placeholder="—" /><//>
        <div class="full row wrap gap-24">
          <${Toggle} id="bill-auto" checked=${f.autopay} onChange=${(v) => set({ autopay: v })} label="Auto-debit / autopay" />
          <${Toggle} id="bill-active" checked=${f.active !== false} onChange=${(v) => set({ active: v })} label="Active" />
        </div>
      </div>
    </form>
  <//>`;
}
