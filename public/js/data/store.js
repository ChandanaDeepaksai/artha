// Global app store: state, derived model, and every mutation the UI performs.
import { useEffect, useReducer } from '../lib/ui.js';
import { createLocalRepo, DEMO_USER } from './local-repo.js';
import { createCloudRepo } from './cloud-repo.js';
import { uuid, debounce, byId, randomToken } from '../lib/util.js';
import { todayStr, periodFor, startOfWeek, advanceByFrequency, nextMonthlyDate, addDays } from '../lib/dates.js';
import { setCurrency, money, pct, plural } from '../lib/format.js';
import { derive, netWorth, summarize, inRange } from '../core/analytics.js';
import { generateInsights } from '../core/insights.js';
import { suggestKeyword, recategorize, stripPrivate, learnPolicy, linkCardPayments, NOT_CARD_BILL_TAG } from '../core/categorize.js';
import { connectAndroid, readSmsHistory } from '../lib/android.js';
import { brokerById, valueHoldings, quoteSymbol } from '../core/holdings.js';

const EMPTY = { profile: null, accounts: [], categories: [], rules: [], transactions: [], goals: [], bills: [], snapshots: [] };

const state = {
  phase: 'boot', // boot | auth | loading | ready | error
  mode: null, // 'demo' | 'cloud'
  cloudEnabled: false,
  config: {},
  user: null,
  ...EMPTY,
  toasts: [],
  dialog: null,
  modal: null,
  periodOffset: 0,
  error: null,
  recovery: false,
  dataVersion: 0,
  version: 0,
};

const listeners = new Set();
let cloud = null;
let local = null;
let repo = null;
let stopRealtime = null;
let loadingFor = null;

export const getState = () => state;
/** Where the Portfolio page reads Artha Trade data from (cloud client or the browser demo). */
export const tradingSource = () => ({ mode: state.mode, sb: state.mode === 'cloud' && cloud ? cloud.sb : null });
function emit() {
  state.version += 1;
  for (const l of [...listeners]) l();
}
export function setState(patch) {
  Object.assign(state, patch);
  emit();
}
function setData(patch) {
  Object.assign(state, patch);
  state.dataVersion += 1;
  emit();
}

export function useStore() {
  const [, force] = useReducer((x) => x + 1, 0);
  const seen = state.version;
  useEffect(() => {
    listeners.add(force);
    // State may have changed between render and subscription (e.g. during boot).
    if (state.version !== seen) force();
    return () => listeners.delete(force);
  }, []);
  return state;
}

export function today() {
  const tz = state.profile && state.profile.settings && state.profile.settings.timezone;
  return todayStr(tz || undefined);
}

let dcache = { key: null, value: null };
export function getDerived() {
  const t = today();
  const key = `${state.dataVersion}|${t}|${state.periodOffset}`;
  if (dcache.key !== key) {
    const D = derive(state, t, state.periodOffset);
    D.insights = generateInsights(D, state);
    dcache = { key, value: D };
  }
  return dcache.value;
}
export function useDerived() {
  useStore();
  return getDerived();
}

const cmpTx = (a, b) => {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const t = String(b.time || '').localeCompare(String(a.time || ''));
  if (t) return t;
  return String(b.created_at || '').localeCompare(String(a.created_at || ''));
};
const sortTx = (list) => list.sort(cmpTx);

// ---------------------------------------------------------------- toasts & dialogs
let toastSeq = 0;
export function toast(message, opts = {}) {
  const id = ++toastSeq;
  const t = { id, message, tone: opts.tone || 'info', icon: opts.icon || null, action: opts.action || null };
  setState({ toasts: [...state.toasts.slice(-2), t] });
  setTimeout(() => dismissToast(id), opts.duration || 3800);
  return id;
}
export function dismissToast(id) {
  if (state.toasts.some((t) => t.id === id)) setState({ toasts: state.toasts.filter((t) => t.id !== id) });
}
export function confirmDialog(opts) {
  return new Promise((resolve) => {
    setState({ dialog: { ...opts, resolve: (v) => { setState({ dialog: null }); resolve(v); } } });
  });
}
export const openModal = (type, props = {}) => setState({ modal: { type, props } });
export const closeModal = () => setState({ modal: null });
export const setPeriodOffset = (n) => setState({ periodOffset: Math.min(0, n) });

// ---------------------------------------------------------------- boot & auth
function cleanAuthHash() {
  if (/access_token|error_description|type=recovery/.test(location.hash)) {
    history.replaceState(null, '', location.pathname + location.search + '#/');
  }
}

export async function boot() {
  const cfg = window.__ARTHA_CONFIG__ || {};
  const cloudEnabled = !!(cfg.supabaseUrl && cfg.supabaseAnonKey);
  local = createLocalRepo();
  setState({ cloudEnabled, config: cfg });
  if (cloudEnabled) {
    try {
      cloud = await createCloudRepo(cfg);
      cloud.onAuth((event, session) => {
        if (event === 'PASSWORD_RECOVERY') setState({ recovery: true });
        if ((event === 'SIGNED_IN' || event === 'INITIAL_SESSION') && session && state.mode !== 'demo') enterCloud(session.user);
        if (event === 'SIGNED_OUT' && state.mode === 'cloud') resetToAuth();
      });
      const session = await cloud.session();
      cleanAuthHash();
      if (session && localStorage.getItem('artha.mode') !== 'demo') return enterCloud(session.user);
    } catch (e) {
      console.error(e);
      setState({ error: "Couldn't connect to your account right now. Check your internet connection and try again." });
    }
  }
  if (new URLSearchParams(location.search).has('demo')) {
    history.replaceState(null, '', location.pathname + (location.hash || '#/'));
    return enterDemo();
  }
  if (localStorage.getItem('artha.mode') === 'demo' && local.hasData()) return enterDemo();
  setState({ phase: 'auth' });
}

async function enterCloud(user) {
  if (loadingFor === user.id || (state.mode === 'cloud' && state.user && state.user.id === user.id && state.phase === 'ready')) return;
  loadingFor = user.id;
  repo = cloud;
  localStorage.removeItem('artha.mode');
  setState({ phase: 'loading', mode: 'cloud', user });
  try {
    const data = await cloud.loadAll(user);
    applyLoaded(data);
    if (stopRealtime) stopRealtime();
    stopRealtime = cloud.subscribe(onRealtime);
  } catch (e) {
    console.error(e);
    setState({ phase: 'error', error: e.message || String(e) });
  } finally {
    loadingFor = null;
  }
}

export async function enterDemo() {
  repo = local;
  await local.start();
  localStorage.setItem('artha.mode', 'demo');
  setState({ phase: 'loading', mode: 'demo', user: DEMO_USER });
  applyLoaded(await local.loadAll());
}

function applyLoaded(data) {
  const p = data.profile || {};
  setCurrency(p.currency || 'INR', p.locale || undefined);
  setData({ ...EMPTY, ...data, transactions: sortTx(data.transactions || []), phase: 'ready', error: null });
  scheduleSnapshot();
  // Card bills paid through an app (Amazon Pay, CRED…) that were counted as spending: fix the safe ones.
  setTimeout(() => { linkCardBills({ days: 60 }).catch((e) => console.warn('card bills', e)); }, 0);
}

function resetToAuth() {
  if (stopRealtime) stopRealtime();
  stopRealtime = null;
  setData({ ...EMPTY, phase: 'auth', mode: null, user: null, modal: null, periodOffset: 0 });
}

export const auth = {
  signIn: (email, password) => cloud.signIn(email, password),
  signUp: (email, password, name) => cloud.signUp(email, password, name),
  magicLink: (email) => cloud.magicLink(email),
  resetPassword: (email) => cloud.resetPassword(email),
  async updatePassword(password) {
    await cloud.updatePassword(password);
    setState({ recovery: false });
    toast('Password updated', { tone: 'success' });
  },
};

export async function signOut() {
  if (state.mode === 'cloud' && cloud) {
    await cloud.signOut();
    resetToAuth();
  } else {
    localStorage.removeItem('artha.mode');
    resetToAuth();
  }
}

function onRealtime(table, payload) {
  const { eventType } = payload;
  const row = payload.new;
  const old = payload.old;
  if (table === 'transactions') {
    if (eventType === 'INSERT') {
      if (state.transactions.some((t) => t.id === row.id)) return;
      setData({ transactions: sortTx([row, ...state.transactions]) });
      if (row.source === 'sms') {
        toast(`${row.type === 'income' ? 'Received' : 'Paid'} ${money(row.amount)} · ${row.merchant}`, { tone: 'info', icon: 'sms' });
        budgetCheck(row);
      }
    } else if (eventType === 'UPDATE') {
      setData({ transactions: sortTx(state.transactions.map((t) => (t.id === row.id ? { ...t, ...row } : t))) });
    } else if (eventType === 'DELETE' && old && old.id) {
      setData({ transactions: state.transactions.filter((t) => t.id !== old.id) });
    }
  } else if (table === 'accounts') {
    if (eventType === 'INSERT' && !state.accounts.some((a) => a.id === row.id)) setData({ accounts: [...state.accounts, row] });
    else if (eventType === 'UPDATE') setData({ accounts: state.accounts.map((a) => (a.id === row.id ? { ...a, ...row } : a)) });
    else if (eventType === 'DELETE' && old && old.id) setData({ accounts: state.accounts.filter((a) => a.id !== old.id) });
  }
}

// ---------------------------------------------------------------- helpers
async function refreshAccounts() {
  try {
    const accounts = await repo.fetchAccounts();
    setData({ accounts });
    scheduleSnapshot();
  } catch (e) {
    console.warn(e);
  }
}

const scheduleSnapshot = debounce(async () => {
  if (!repo || state.phase !== 'ready') return;
  const nw = netWorth(state.accounts);
  const snap = { date: today(), assets: Math.round(nw.assets), liabilities: Math.round(nw.liabilities), net_worth: Math.round(nw.net) };
  const others = state.snapshots.filter((s) => s.date !== snap.date);
  const existing = state.snapshots.find((s) => s.date === snap.date);
  if (existing && existing.net_worth === snap.net_worth && existing.assets === snap.assets) return;
  setData({ snapshots: [...others, { id: (existing && existing.id) || uuid(), ...snap }].sort((a, b) => (a.date < b.date ? -1 : 1)) });
  try { await repo.upsertSnapshot(snap); } catch (e) { console.warn('snapshot', e); }
}, 1200);

function fail(e, fallback = 'Something went wrong') {
  console.error(e);
  toast((e && e.message) || fallback, { tone: 'error', icon: 'error' });
}

/** Warn when a new expense crosses a budget threshold. Returns the message (if any). */
export function budgetCheck(row) {
  if (!row || row.type !== 'expense' || !row.category_id) return null;
  const cat = state.categories.find((c) => c.id === row.category_id);
  if (!cat) return null;
  const t = today();
  const p = periodFor(t, (state.profile && state.profile.month_start_day) || 1);
  if (row.date < p.start || row.date > p.end) return null;
  const parts = [];
  let tone = 'warn';
  const lim = Number(cat.monthly_limit) || 0;
  if (lim > 0) {
    const spent = summarize(inRange(state.transactions, p.start, p.end), byId(state.categories)).byCat.get(cat.id) || 0;
    const before = spent - Number(row.amount);
    const alertAt = (Number(cat.alert_at) || 80) / 100;
    if (spent >= lim && before < lim) { parts.push(`${cat.name} budget exceeded: ${money(spent)} of ${money(lim)}`); tone = 'error'; }
    else if (spent >= lim) { parts.push(`Over budget on ${cat.name}: ${money(spent)} of ${money(lim)} (${pct(spent / lim)})`); tone = 'error'; }
    else if (spent >= lim * alertAt && before < lim * alertAt) parts.push(`Heads up: ${pct(spent / lim)} of your ${cat.name} budget is used`);
  }
  if (cat.is_restricted && cat.weekly_limit) {
    const ws = startOfWeek(t);
    const n = state.transactions.filter((x) => x.category_id === cat.id && x.type === 'expense' && x.date >= ws && x.date <= t).length;
    if (n > cat.weekly_limit) { parts.push(`${n} payments this week (your limit is ${cat.weekly_limit})`); tone = 'error'; }
  }
  const msg = parts.length ? `${parts.join(' · ')}.` : null;
  if (msg) toast(msg, { tone, icon: tone === 'error' ? 'error' : 'warning', duration: 7000 });
  return msg;
}

// ---------------------------------------------------------------- transactions
export async function addTransaction(draft, { silent = false } = {}) {
  const row = stripPrivate({ id: uuid(), created_at: new Date().toISOString(), source: 'manual', affects_balance: true, tags: [], ...draft });
  const prev = state.transactions;
  setData({ transactions: sortTx([row, ...prev]) });
  try {
    await repo.insert('transactions', row);
    if (row.affects_balance !== false && (row.account_id || row.to_account_id)) await refreshAccounts();
    linkCardBills({ days: 10 }).catch((e) => console.warn('card bills', e));
    if (!silent) {
      if (!budgetCheck(row)) toast(`${row.type === 'income' ? 'Income' : row.type === 'transfer' ? 'Transfer' : 'Expense'} of ${money(row.amount)} saved`, { tone: 'success', icon: 'check_circle' });
    }
    return row;
  } catch (e) {
    setData({ transactions: prev });
    fail(e, 'Could not save transaction');
    throw e;
  }
}

/** Bulk import. Returns { inserted, skipped }. */
export async function addTransactions(drafts) {
  const rows = drafts.map((d) => stripPrivate({ id: uuid(), created_at: new Date().toISOString(), affects_balance: false, tags: [], ...d }));
  const existingRefs = new Set(state.transactions.filter((t) => t.ref).map((t) => t.ref));
  const fresh = rows.filter((r) => !r.ref || !existingRefs.has(r.ref));
  try {
    const inserted = await repo.insert('transactions', fresh, { ignoreDuplicateRefs: true });
    const ids = new Set(inserted.map((r) => r.id));
    setData({ transactions: sortTx([...fresh.filter((r) => ids.has(r.id)), ...state.transactions]) });
    if (fresh.some((r) => r.affects_balance !== false)) await refreshAccounts();
    await linkCardBills({ days: 400 }).catch((e) => console.warn('card bills', e));
    return { inserted: inserted.length, skipped: rows.length - inserted.length };
  } catch (e) {
    fail(e, 'Import failed');
    throw e;
  }
}

export async function updateTransaction(id, patch, { silent = false } = {}) {
  const prev = state.transactions;
  const clean = stripPrivate(patch);
  setData({ transactions: sortTx(prev.map((t) => (t.id === id ? { ...t, ...clean } : t))) });
  try {
    await repo.update('transactions', id, clean);
    const touchesBalance = ['amount', 'type', 'account_id', 'to_account_id', 'affects_balance'].some((k) => k in clean);
    if (touchesBalance) await refreshAccounts();
    if (!silent) toast('Transaction updated', { tone: 'success', icon: 'check_circle' });
  } catch (e) {
    setData({ transactions: prev });
    fail(e, 'Could not update');
  }
}

export async function deleteTransaction(id) {
  const row = state.transactions.find((t) => t.id === id);
  if (!row) return;
  const prev = state.transactions;
  setData({ transactions: prev.filter((t) => t.id !== id) });
  try {
    await repo.remove('transactions', id);
    if (row.affects_balance !== false) await refreshAccounts();
    toast('Transaction deleted', {
      icon: 'delete', duration: 6000,
      action: { label: 'Undo', onClick: () => addTransaction(row, { silent: true }).then(() => toast('Restored', { tone: 'success' })) },
    });
  } catch (e) {
    setData({ transactions: prev });
    fail(e, 'Could not delete');
  }
}

export async function deleteTransactions(ids) {
  const set = new Set(ids);
  const prev = state.transactions;
  setData({ transactions: prev.filter((t) => !set.has(t.id)) });
  try {
    await repo.removeMany('transactions', ids);
    await refreshAccounts();
    toast(`Deleted ${ids.length} transactions`, { icon: 'delete' });
  } catch (e) {
    setData({ transactions: prev });
    fail(e);
  }
}

export async function bulkUpdateTransactions(changes, { message } = {}) {
  if (!changes.length) return;
  const map = new Map(changes.map((c) => [c.id, c]));
  const prev = state.transactions;
  setData({ transactions: prev.map((t) => (map.has(t.id) ? { ...t, ...map.get(t.id) } : t)) });
  try {
    await repo.updateMany('transactions', changes);
    if (changes.some((c) => 'type' in c)) await refreshAccounts();
    if (message) toast(message, { tone: 'success', icon: 'check_circle' });
  } catch (e) {
    setData({ transactions: prev });
    fail(e);
  }
}

// ---------------------------------------------------------------- categories & rules
async function saveRow(table, row, { toastMsg } = {}) {
  const list = state[table];
  const isNew = !row.id || !list.some((r) => r.id === row.id);
  const clean = stripPrivate({ ...row });
  try {
    if (isNew) {
      const [saved] = await repo.insert(table, { id: uuid(), ...clean });
      setData({ [table]: [...state[table], saved] });
      if (toastMsg) toast(toastMsg, { tone: 'success', icon: 'check_circle' });
      return saved;
    }
    const saved = await repo.update(table, row.id, clean);
    setData({ [table]: state[table].map((r) => (r.id === row.id ? { ...r, ...saved } : r)) });
    if (toastMsg) toast(toastMsg, { tone: 'success', icon: 'check_circle' });
    return saved;
  } catch (e) {
    fail(e);
    throw e;
  }
}

async function removeRow(table, id, msg) {
  const prev = state[table];
  setData({ [table]: prev.filter((r) => r.id !== id) });
  try {
    await repo.remove(table, id);
    if (msg) toast(msg, { icon: 'delete' });
  } catch (e) {
    setData({ [table]: prev });
    fail(e);
  }
}

export const saveCategory = (c) => saveRow('categories', { sort: state.categories.length, archived: false, ...c }, { toastMsg: 'Category saved' });
export async function deleteCategory(id) {
  await removeRow('categories', id, 'Category deleted');
  setData({
    transactions: state.transactions.map((t) => (t.category_id === id ? { ...t, category_id: null } : t)),
    rules: state.rules.filter((r) => r.category_id !== id),
  });
}
export const saveRule = (r) => saveRow('rules', { priority: 10, is_default: false, ...r }, { toastMsg: 'Rule saved' });
export const deleteRule = (id) => removeRow('rules', id, 'Rule deleted');

/** Remember "merchant → category" and optionally re-categorise past transactions. */
export async function learnRule(merchant, categoryId, { applyToPast = true } = {}) {
  // Never for payment apps (Amazon Pay, Paytm…), phone numbers or UPI IDs: one rule can't be right there.
  if (!learnPolicy(merchant).allowed) return;
  const keyword = suggestKeyword(merchant);
  if (!keyword) return;
  const existing = state.rules.find((r) => !r.is_default && String(r.pattern).toLowerCase() === keyword);
  if (existing) await saveRow('rules', { ...existing, category_id: categoryId });
  else await saveRow('rules', { pattern: keyword, category_id: categoryId, priority: 10, is_default: false });
  const catName = state.categories.find((c) => c.id === categoryId)?.name;
  if (applyToPast) {
    const changes = recategorize(state.transactions, state.rules, state.categories, { onlyUncategorized: false, merchant });
    await bulkUpdateTransactions(changes);
    toast(`Got it — "${merchant}" will always go to ${catName}${changes.length ? ` (${changes.length} past ${changes.length === 1 ? 'transaction' : 'transactions'} updated)` : ''}`, { tone: 'success', icon: 'auto_awesome', duration: 5000 });
  } else {
    toast(`Got it — new "${merchant}" payments will go to ${catName}`, { tone: 'success', icon: 'auto_awesome', duration: 4000 });
  }
}

/** How many past transactions "Always categorise <merchant> as <category>" would change. */
export function learnImpact(merchant, categoryId, { exceptId = null } = {}) {
  if (!merchant || !categoryId || !learnPolicy(merchant).allowed) return 0;
  const keyword = suggestKeyword(merchant);
  if (!keyword) return 0;
  const rules = [...state.rules.filter((r) => r.is_default || String(r.pattern).toLowerCase() !== keyword), { id: '_preview', pattern: keyword, category_id: categoryId, priority: 10, is_default: false }];
  return recategorize(state.transactions.filter((t) => t.id !== exceptId), rules, state.categories, { onlyUncategorized: false, merchant }).length;
}

/**
 * Credit card bills paid from a bank account / through an app that were counted as spending, paired with
 * the card's own "payment received" SMS: turn the safe ones into Credit Card Bill transfers.
 * days: only look at the last N days. Returns the number of transactions changed.
 */
export async function linkCardBills({ days = 60, silent = false } = {}) {
  if (!repo || state.phase !== 'ready') return 0;
  const from = addDays(today(), -Math.max(1, days));
  const recent = state.transactions.filter((t) => t.date >= addDays(from, -3));
  const ids = new Set(recent.filter((t) => t.date >= from).map((t) => t.id));
  const found = linkCardPayments(recent, state.categories, state.accounts, { ids });
  if (!found.length) return 0;
  await bulkUpdateTransactions(found.map((c) => ({ id: c.id, ...c.patch })), {
    message: silent ? undefined : found.length === 1
      ? `Marked a credit card bill as a transfer, not spending — ${found[0].reason}`
      : `Marked ${found.length} credit card bill payments as transfers, not spending`,
  });
  return found.length;
}

/** One tap from review: "yes, this was my credit card bill" (a transfer out of the bank, not spending). */
export async function markCardBill(tx) {
  const cc = state.categories.find((c) => c.key === 'cc_bill' && !c.archived);
  if (!tx || !cc) return;
  const onCard = tx.account_id && (state.accounts.find((a) => a.id === tx.account_id) || {}).type === 'credit_card';
  // Bank side: money leaves the bank (the card's own SMS records the card side). Card side: money into the card.
  const patch = onCard ? { type: 'transfer', category_id: cc.id, account_id: null, to_account_id: tx.account_id } : { type: 'transfer', category_id: cc.id, to_account_id: null };
  await updateTransaction(tx.id, patch, { silent: true });
  toast(`${money(tx.amount)} to ${tx.merchant || 'card'} is now a credit card bill — no longer counted as spending`, { tone: 'success', icon: 'credit_score' });
}

/** "No, this really was spending": stop asking about it. */
export async function markNotCardBill(tx) {
  if (!tx) return;
  const tags = Array.isArray(tx.tags) ? tx.tags : [];
  if (tags.includes(NOT_CARD_BILL_TAG)) return;
  await updateTransaction(tx.id, { tags: [...tags, NOT_CARD_BILL_TAG] }, { silent: true });
}

export async function applyRulesToUncategorized() {
  const changes = recategorize(state.transactions, state.rules, state.categories, { onlyUncategorized: true });
  await bulkUpdateTransactions(changes, { message: changes.length ? `Categorised ${changes.length} transactions` : undefined });
  if (!changes.length) toast('No matches found — add a rule for these merchants', { icon: 'info' });
  return changes.length;
}

// ---------------------------------------------------------------- accounts
export async function saveAccount(a) {
  const saved = await saveRow('accounts', { include_in_networth: true, archived: false, sort: state.accounts.length, ...a }, { toastMsg: 'Account saved' });
  scheduleSnapshot();
  return saved;
}
export async function deleteAccount(id) {
  await removeRow('accounts', id, 'Account removed');
  setData({
    transactions: state.transactions.map((t) => ({ ...t, account_id: t.account_id === id ? null : t.account_id, to_account_id: t.to_account_id === id ? null : t.to_account_id })),
  });
  scheduleSnapshot();
}
export async function setAccountBalance(id, balance) {
  await saveRow('accounts', { ...state.accounts.find((a) => a.id === id), balance }, { toastMsg: 'Balance updated' });
  scheduleSnapshot();
}

// ---------------------------------------------------------------- goals
export const saveGoal = (g) => saveRow('goals', { archived: false, saved_amount: 0, ...g }, { toastMsg: 'Goal saved' });
export const deleteGoal = (id) => removeRow('goals', id, 'Goal deleted');
export async function contributeGoal(id, amount) {
  const g = state.goals.find((x) => x.id === id);
  if (!g) return;
  const saved_amount = Math.max(0, (Number(g.saved_amount) || 0) + Number(amount));
  await saveRow('goals', { ...g, saved_amount });
  const done = saved_amount >= Number(g.target_amount);
  toast(done ? `🎉 "${g.name}" is fully funded!` : `${amount >= 0 ? 'Added' : 'Withdrew'} ${money(Math.abs(amount))} ${amount >= 0 ? 'to' : 'from'} ${g.name}`, { tone: 'success', icon: done ? 'celebration' : 'savings' });
}

// ---------------------------------------------------------------- bills
export function saveBill(b) {
  const next_due = b.next_due || (b.due_day ? nextMonthlyDate(Number(b.due_day), today()) : today());
  return saveRow('bills', { frequency: 'monthly', active: true, autopay: false, ...b, next_due }, { toastMsg: 'Recurring payment saved' });
}
export const deleteBill = (id) => removeRow('bills', id, 'Recurring payment deleted');
export async function markBillPaid(bill, { amount, accountId, date } = {}) {
  const cat = state.categories.find((c) => c.id === bill.category_id);
  const isTransfer = cat && cat.type === 'transfer';
  await addTransaction({
    date: date || today(), time: null, amount: Number(amount || bill.amount), type: isTransfer ? 'transfer' : 'expense',
    category_id: bill.category_id || null, account_id: accountId || bill.account_id || null, to_account_id: null,
    merchant: bill.name, note: 'Recurring payment', method: bill.autopay ? 'auto_debit' : 'upi', app: null, source: 'manual', affects_balance: true,
  }, { silent: true });
  await saveRow('bills', { ...bill, last_paid: date || today(), next_due: advanceByFrequency(bill.next_due || today(), bill.frequency, bill.due_day) });
  toast(`${bill.name} marked as paid`, { tone: 'success', icon: 'check_circle' });
}
export async function skipBill(bill) {
  await saveRow('bills', { ...bill, next_due: advanceByFrequency(bill.next_due || today(), bill.frequency, bill.due_day) });
  toast(`Skipped ${bill.name} this time`, { icon: 'skip_next' });
}

// ---------------------------------------------------------------- profile & data
export async function updateProfile(patch, { silent = false } = {}) {
  try {
    const profile = await repo.updateProfile(patch);
    if ('currency' in patch || 'locale' in patch) setCurrency(profile.currency || 'INR', profile.locale || undefined);
    setData({ profile: { ...state.profile, ...profile } });
    if (!silent) toast('Settings saved', { tone: 'success', icon: 'check_circle' });
  } catch (e) {
    fail(e);
  }
}
export async function updateSettings(patch) {
  const settings = { ...((state.profile && state.profile.settings) || {}), ...patch };
  await updateProfile({ settings }, { silent: true });
}
/** Reload the profile (e.g. to see the last forwarded bank email in Settings). Cloud only. */
export async function refreshProfile() {
  if (!repo || typeof repo.fetchProfile !== 'function') return;
  try {
    const profile = await repo.fetchProfile();
    if (profile) setData({ profile: { ...state.profile, ...profile } });
  } catch (e) {
    fail(e, 'Could not refresh');
  }
}

/** Create (or replace) the private email-forwarding address token: u-<token>@<EMAIL_INGEST_DOMAIN>. */
export async function makeEmailAddress() {
  const email_token = randomToken(12); // 24 hex chars (96 bits)
  try {
    const profile = await repo.updateProfile({ email_token });
    setData({ profile: { ...state.profile, ...profile, email_token } });
    toast('Your forwarding address is ready — copy it into Gmail or Outlook', { tone: 'success', icon: 'alternate_email' });
  } catch (e) {
    console.error(e);
    const needsMigration = /email_token|email_status/.test(String(e && e.message));
    toast(needsMigration ? 'Email capture needs the latest database update — run supabase/migrations/20261204_email_capture.sql' : (e && e.message) || 'Could not create the address', { tone: 'error', icon: 'error' });
  }
}

export async function regenerateToken() {
  const token = await repo.regenerateToken();
  setData({ profile: { ...state.profile, ingest_token: token } });
  // The Android app (if this page runs inside it) switches to the new link right away.
  const app = connectAndroid(token);
  toast(app ? 'New capture link made — this phone is already using it' : 'New capture link made — update any other SMS app that uses it', { tone: 'success', icon: 'key' });
}

/** Android app only: read the last `days` days of bank SMS from the phone and open the import preview. */
export async function importFromPhone(days = 90) {
  try {
    const items = await readSmsHistory(days);
    if (!items.length) { toast(`No bank or card SMS found in the last ${days} days`, { icon: 'info' }); return 0; }
    openModal('import', { messages: items, title: 'Import from this phone' });
    return items.length;
  } catch (e) {
    toast((e && e.message) || 'Could not read messages', { tone: 'error', icon: 'error' });
    return 0;
  }
}

export function exportJSON() {
  const data = { app: 'artha', version: 1, exported_at: new Date().toISOString() };
  for (const k of Object.keys(EMPTY)) data[k] = state[k];
  download(`artha-backup-${today()}.json`, JSON.stringify(data, null, 2), 'application/json');
}
export function exportCSV() {
  const cats = byId(state.categories);
  const accs = byId(state.accounts);
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['Date', 'Time', 'Type', 'Amount', 'Merchant', 'Category', 'Account', 'To account', 'Method', 'App', 'Note', 'Source'];
  const lines = [head.join(',')];
  for (const t of state.transactions) {
    lines.push([t.date, t.time, t.type, t.amount, t.merchant, cats.get(t.category_id)?.name, accs.get(t.account_id)?.name, accs.get(t.to_account_id)?.name, t.method, t.app, t.note, t.source].map(esc).join(','));
  }
  download(`artha-transactions-${today()}.csv`, lines.join('\n'), 'text/csv');
}
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
export async function importJSON(data) {
  if (!data || data.app !== 'artha') throw new Error('This is not an Artha backup file');
  await repo.replaceAll(data);
  const fresh = await repo.loadAll(state.user);
  applyLoaded(fresh);
  toast('Backup restored', { tone: 'success', icon: 'cloud_done' });
}
export async function resetDemo() {
  if (state.mode !== 'demo') return;
  await local.reset();
  applyLoaded(await local.loadAll());
  toast('Demo data reset', { icon: 'refresh' });
}
export async function wipeAllData() {
  if (state.mode === 'demo') {
    await local.replaceAll({ ...EMPTY, categories: state.categories, rules: state.rules, profile: state.profile, accounts: [] });
    applyLoaded(await local.loadAll());
  } else {
    await repo.replaceAll({ categories: state.categories, rules: state.rules, accounts: [], profile: null });
    applyLoaded(await repo.loadAll(state.user));
  }
  toast('All transactions, accounts, goals and bills were deleted', { icon: 'delete_forever' });
}

// ---------------------------------------------------------------- stocks (broker holdings)
// Holdings live in profile.settings.portfolio.brokers[brokerId] = { name, method, account_id, synced_at, holdings: [...] }.
// Each broker also gets an "investment" account (e.g. "Zerodha · Stocks") whose balance follows the live value,
// so stocks count towards net worth, allocation, the planner and the assistant automatically.
export const getPortfolio = () => {
  const p = (state.profile && state.profile.settings && state.profile.settings.portfolio) || {};
  return { ...p, brokers: p.brokers || {} };
};

let quoteState = (() => {
  try {
    const c = JSON.parse(localStorage.getItem('artha.quotes') || 'null');
    if (c && Date.now() - c.at < 12 * 3600 * 1000) return { quotes: c.quotes || {}, resolved: c.resolved || {}, at: 0, savedAt: c.at, loading: false, error: null };
  } catch { /* ignore */ }
  return { quotes: {}, resolved: {}, at: 0, savedAt: 0, loading: false, error: null };
})();
export const getQuotes = () => quoteState;

const HOLDING_KEYS = ['symbol', 'exchange', 'isin', 'name', 'qty', 'avg', 'ltp', 'prev', 'kind'];
const cleanHolding = (h) => Object.fromEntries(HOLDING_KEYS.map((k) => [k, h[k] ?? null]));

/** Fetch the latest available prices for every holding (at most every 5 minutes unless forced). */
export async function refreshQuotes({ force = false } = {}) {
  const all = Object.values(getPortfolio().brokers).flatMap((b) => b.holdings || []);
  if (!all.length || quoteState.loading) return quoteState;
  if (!force && Date.now() - quoteState.at < 5 * 60 * 1000) return quoteState;
  const symbols = [...new Set(all.map(quoteSymbol).filter(Boolean))];
  const isins = [...new Set(all.filter((h) => !quoteSymbol(h) && h.isin).map((h) => h.isin))];
  quoteState = { ...quoteState, loading: true, error: null };
  emit();
  try {
    const qs = new URLSearchParams();
    if (symbols.length) qs.set('symbols', symbols.join(','));
    if (isins.length) qs.set('isins', isins.join(','));
    const r = await fetch(`api/quotes?${qs}`);
    if (!r.ok) throw new Error(r.status === 404 ? 'Price updates aren’t available on this preview — showing the last known prices.' : 'Price updates are unavailable right now — showing the last known prices.');
    const d = await r.json();
    quoteState = { quotes: { ...quoteState.quotes, ...(d.quotes || {}) }, resolved: { ...quoteState.resolved, ...(d.resolved || {}) }, at: Date.now(), savedAt: Date.now(), loading: false, error: null };
    try { localStorage.setItem('artha.quotes', JSON.stringify({ quotes: quoteState.quotes, resolved: quoteState.resolved, at: quoteState.at })); } catch { /* full */ }
    await syncStockAccounts();
  } catch (e) {
    quoteState = { ...quoteState, loading: false, error: (e && e.message) || 'Prices unavailable', at: Date.now() };
  }
  emit();
  return quoteState;
}

/** Keep each broker's investment account in step with the live value of its holdings. */
async function syncStockAccounts() {
  if (!repo || state.phase !== 'ready') return;
  for (const b of Object.values(getPortfolio().brokers)) {
    const acc = b.account_id && state.accounts.find((a) => a.id === b.account_id);
    if (!acc) continue;
    const value = Math.round(valueHoldings(b.holdings || [], quoteState.quotes, quoteState.resolved).reduce((a, r) => a + r.value, 0));
    if (Math.abs((Number(acc.balance) || 0) - value) < Math.max(1, value * 0.001)) continue;
    try { await saveRow('accounts', { ...acc, balance: value }); } catch { /* shown by saveRow */ }
  }
  scheduleSnapshot();
}

/** Save (replace) a broker's holdings and its linked investment account. */
export async function saveBrokerHoldings(brokerId, holdings, { method = 'file' } = {}) {
  const b = brokerById(brokerId);
  const pf = getPortfolio();
  const prev = pf.brokers[brokerId] || {};
  const list = holdings.map(cleanHolding);
  const value = Math.round(valueHoldings(list, quoteState.quotes, quoteState.resolved).reduce((a, r) => a + r.value, 0));
  let account = prev.account_id && state.accounts.find((a) => a.id === prev.account_id);
  if (!account) account = state.accounts.find((a) => a.type === 'investment' && /stock|equit|share/i.test(a.subtype || a.name || '') && String(a.institution || '').toLowerCase() === b.name.toLowerCase());
  if (account) account = await saveRow('accounts', { ...account, balance: value });
  else account = await saveRow('accounts', { type: 'investment', subtype: 'Stocks', institution: b.name, name: `${b.name} · Stocks`, balance: value, include_in_networth: true, archived: false, sort: state.accounts.length });
  const entry = { name: b.name, method, account_id: account.id, synced_at: new Date().toISOString(), holdings: list };
  await updateSettings({ portfolio: { ...pf, brokers: { ...pf.brokers, [brokerId]: entry } } });
  scheduleSnapshot();
  toast(`${b.name}: ${plural(list.length, 'holding')} saved · ${money(value)}`, { tone: 'success', icon: 'monitoring' });
  refreshQuotes({ force: true });
  return entry;
}

// Live broker connections go through our own /api/broker function (the broker app's secret stays on the server).
async function accessToken() {
  if (state.mode !== 'cloud' || !cloud) return null;
  try { const { data } = await cloud.sb.auth.getSession(); return data.session ? data.session.access_token : null; } catch { return null; }
}
async function brokerApi(body) {
  const token = await accessToken();
  if (!token) throw new Error('Sign in to connect a broker');
  const r = await fetch('api/broker', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, origin: location.origin }) });
  let d = null;
  try { d = await r.json(); } catch { d = null; }
  if (!r.ok) throw new Error((d && d.error) || (r.status === 404 ? 'Broker connections aren’t available on this site yet' : `The broker connection failed (${r.status})`));
  return d;
}

/** Step 1 of a live connection: go to the broker's own login page (it comes back to /connect/). */
export async function startBrokerLogin(brokerId) {
  const stateParam = `${brokerId}.${randomToken(12)}`;
  // localStorage (not sessionStorage): the Android app may be restarted while you're on the broker's page.
  try { localStorage.setItem('artha.broker.state', JSON.stringify({ state: stateParam, at: Date.now() })); } catch { /* private mode */ }
  const d = await brokerApi({ action: 'login', broker: brokerId, state: stateParam });
  if (!d || !d.url) throw new Error('Could not start the broker login');
  location.href = d.url;
}

/** Step 2: back on #/stocks?connect=<broker>&code=… → fetch holdings once and save them. */
export async function completeBrokerLogin(query) {
  const brokerId = String(query.connect || '');
  const b = brokerById(brokerId);
  if (query.error || !query.code) {
    toast(`${b.name} connection didn't finish${query.error ? ` — ${String(query.error).slice(0, 80)}` : ''}. Please try again.`, { tone: 'warn', icon: 'link_off', duration: 6000 });
    return;
  }
  let expected = null;
  try {
    const saved = JSON.parse(localStorage.getItem('artha.broker.state') || 'null');
    localStorage.removeItem('artha.broker.state');
    if (saved && Date.now() - saved.at < 20 * 60 * 1000) expected = saved.state;
  } catch { /* ignore */ }
  if (!expected || expected !== query.state) {
    // Returned in a different browser/tab: ask before importing anything.
    const ok = await confirmDialog({ title: `Import holdings from ${b.name}?`, body: `You just logged in to ${b.name}. Import your holdings into Artha now?`, confirmLabel: 'Import holdings' });
    if (!ok) return;
  }
  try {
    toast(`Fetching your ${b.name} holdings…`, { icon: 'sync' });
    const d = await brokerApi({ action: 'holdings', broker: brokerId, code: query.code });
    const holdings = (d && d.holdings) || [];
    if (!holdings.length) { toast(`${b.name} didn't return any holdings`, { icon: 'info' }); return; }
    await saveBrokerHoldings(brokerId, holdings, { method: 'api' });
  } catch (e) {
    toast((e && e.message) || 'Could not fetch holdings', { tone: 'error', icon: 'error', duration: 7000 });
  }
}

/** Token-based brokers (e.g. Dhan): read holdings once with a token the user pastes; nothing is stored. */
export async function connectWithToken(brokerId, creds) {
  const d = await brokerApi({ action: 'holdings', broker: brokerId, ...creds });
  return (d && d.holdings) || [];
}

/** Forget a broker; its investment account is removed too so net worth doesn't keep a stale value. */
export async function removeBroker(brokerId) {
  const pf = getPortfolio();
  const entry = pf.brokers[brokerId];
  if (!entry) return;
  const brokers = { ...pf.brokers };
  delete brokers[brokerId];
  await updateSettings({ portfolio: { ...pf, brokers } });
  if (entry.account_id && state.accounts.some((a) => a.id === entry.account_id)) await deleteAccount(entry.account_id);
  toast(`${entry.name || brokerById(brokerId).name} disconnected`, { icon: 'link_off' });
}

/** Utility for pages: quick filters that need "yesterday" etc. */
export const dayOffset = (n) => addDays(today(), n);
