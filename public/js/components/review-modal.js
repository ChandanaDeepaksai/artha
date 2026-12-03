// Rapid triage modal for uncategorised transactions & transactions missing a linked account.
// Shows instant offline smart suggestions (history + Indian UPI/merchant heuristics) and optional
// cloud AI suggestions via POST /api/chat { mode: 'classify' }.
import { html, useState, useMemo, cx } from '../lib/ui.js';
import { Modal, Button, Icon, Badge, Segmented, Toggle, Field, Empty } from './common.js';
import { CategoryGrid, AccountSelect } from './tx-modal.js';
import {
  useStore, useDerived, closeModal, openModal, updateTransaction, learnRule, toast, markCardBill, markNotCardBill,
} from '../data/store.js';
import { arthaToken } from '../data/assistant-context.js';
import { money, plural } from '../lib/format.js';
import { fmtDayMonth } from '../lib/dates.js';
import { suggestTransaction, extractLast4, learnPolicy, paymentAppOf, NOT_CARD_BILL_TAG } from '../core/categorize.js';
import { methodLabel } from '../core/defaults.js';

const TYPE_OPTS = [
  { value: 'expense', label: 'Expense', icon: 'north_east' },
  { value: 'income', label: 'Income', icon: 'south_west' },
  { value: 'transfer', label: 'Transfer', icon: 'swap_horiz' },
];

export async function fetchAiClassifications(items, categories) {
  if (typeof location !== 'undefined' && location.protocol === 'file:') return null;
  const token = await arthaToken().catch(() => null);
  const res = await fetch('./api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({
      mode: 'classify',
      items: items.slice(0, 15).map((t) => ({
        id: t.id, merchant: t.merchant, amount: t.amount, type: t.type,
        date: t.date, time: t.time, method: t.method, note: t.note, raw: t.raw,
      })),
      categories: categories.filter((c) => !c.archived).map((c) => ({ key: c.key || c.id, name: c.name, type: c.type })),
    }),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return data && Array.isArray(data.suggestions) ? data.suggestions : null;
}

export function ReviewQueueModal({ filter = 'all' }) {
  const s = useStore();
  const D = useDerived();
  const [skipped, setSkipped] = useState([]);
  const [aiMap, setAiMap] = useState({});
  const [aiBusy, setAiBusy] = useState(false);
  const [rememberOver, setRememberOver] = useState({});
  const [typeOver, setTypeOver] = useState({});
  const [accOver, setAccOver] = useState({});

  // Spending that looks like a credit card bill (e.g. a card bill paid in the Amazon Pay app).
  const checks = useMemo(() => new Map((D.cardBillChecks || []).map((c) => [c.tx.id, c])), [D.cardBillChecks]);

  const queue = useMemo(() => {
    const list = (s.transactions || []).filter((t) => {
      if (skipped.includes(t.id)) return false;
      const needCat = !t.category_id && t.type !== 'transfer';
      const needAcc = !t.account_id && !t.to_account_id && t.affects_balance !== false;
      const needCheck = checks.has(t.id);
      if (filter === 'category') return needCat;
      if (filter === 'account') return needAcc;
      if (filter === 'cardbill') return needCheck;
      return needCat || needAcc || needCheck;
    });
    // Money mistakes first: possible card bills counted as spending.
    return [...list.filter((t) => checks.has(t.id)), ...list.filter((t) => !checks.has(t.id))];
  }, [s.transactions, skipped, filter, s.dataVersion, checks]);

  const tx = queue[0] || null;
  const check = tx ? checks.get(tx.id) || null : null;
  const activeCats = useMemo(() => (s.categories || []).filter((c) => !c.archived), [s.categories]);
  const txType = tx ? (typeOver[tx.id] || tx.type) : 'expense';
  const txAcc = tx ? (accOver[tx.id] !== undefined ? accOver[tx.id] : tx.account_id) : null;

  const cats = useMemo(() => {
    if (txType === 'transfer') return activeCats.filter((c) => c.type === 'transfer');
    if (txType === 'income') return [...activeCats.filter((c) => c.type === 'income'), ...activeCats.filter((c) => c.type === 'expense')];
    return [...activeCats.filter((c) => c.type === 'expense'), ...activeCats.filter((c) => c.type === 'transfer')];
  }, [activeCats, txType]);

  const userName = (s.profile && s.profile.name) || '';
  const localSug = useMemo(() => (tx ? suggestTransaction({ ...tx, type: txType }, activeCats, s.transactions, { userName, accounts: s.accounts }) : null), [tx && tx.id, txType, activeCats, s.transactions, userName, s.accounts]);
  // "Remember" is never offered for payment apps / UPI IDs, and starts off for marketplaces.
  const via = tx ? paymentAppOf({ ...tx, type: txType }, s.accounts) : null;
  const policy = !tx ? { allowed: false, defaultOn: false, why: '' } : via ? learnPolicy(via.name, { type: txType }) : learnPolicy(tx.merchant, { type: txType });
  const remember = tx && rememberOver[tx.id] !== undefined ? rememberOver[tx.id] : policy.defaultOn;
  const setRemember = (v) => { if (tx) setRememberOver((m) => ({ ...m, [tx.id]: v })); };

  const suggestion = useMemo(() => {
    if (!tx) return null;
    const ai = aiMap[tx.id];
    if (ai) {
      const cat = activeCats.find((c) => c.key === ai.categoryKey || c.id === ai.categoryKey);
      if (cat) return { category: cat, type: ai.type || (cat.type === 'transfer' ? 'transfer' : tx.type), confidence: ai.confidence || 'medium', reason: ai.reason, source: 'ai' };
    }
    return localSug;
  }, [tx && tx.id, aiMap, activeCats, localSug]);

  async function askAi() {
    if (!queue.length) return;
    setAiBusy(true);
    try {
      const list = await fetchAiClassifications(queue, activeCats);
      if (list && list.length) {
        const next = { ...aiMap };
        for (const item of list) next[item.id] = item;
        setAiMap(next);
        toast(`AI suggested categories for ${plural(list.length, 'transaction')}`, { tone: 'success', icon: 'auto_awesome' });
      } else {
        toast('Online AI isn’t enabled here — using Artha’s built-in smart suggestions instead', { icon: 'offline_bolt' });
      }
    } catch {
      toast('Couldn’t reach online AI — using built-in smart suggestions', { icon: 'offline_bolt' });
    } finally {
      setAiBusy(false);
    }
  }

  async function applyPick(catId, overrideType = null) {
    if (!tx) return;
    const cat = activeCats.find((c) => c.id === catId);
    const nextType = overrideType || (cat && cat.type === 'transfer' ? 'transfer' : cat && cat.type === 'expense' && txType === 'transfer' ? 'expense' : txType);
    const patch = { category_id: catId || tx.category_id, type: nextType };
    if (nextType !== 'transfer' && tx.to_account_id) patch.to_account_id = null;
    if (txAcc) patch.account_id = txAcc;
    // Picking a spending category for a "was this a card bill?" item answers it: no.
    if (check && nextType === 'expense') {
      const tags = Array.isArray(tx.tags) ? tx.tags : [];
      if (!tags.includes(NOT_CARD_BILL_TAG)) patch.tags = [...tags, NOT_CARD_BILL_TAG];
    }
    const learn = remember && policy.allowed && !!catId && nextType !== 'transfer';
    await updateTransaction(tx.id, patch, { silent: learn });
    if (learn) await learnRule(tx.merchant, catId, { applyToPast: true });
  }

  async function saveAccountOnly() {
    if (!tx || !txAcc) return;
    await updateTransaction(tx.id, { account_id: txAcc, type: txType });
  }

  if (!tx) {
    return html`<${Modal} title="Review transactions" size="narrow" onClose=${closeModal}
      footer=${html`<${Button} icon="check" onClick=${closeModal}>Done<//>`}>
      <${Empty} icon="celebration" title="All caught up!">Every transaction has a category and an account, and nothing looks like a card bill counted as spending.<//>
    <//>`;
  }

  const missingCat = !tx.category_id && tx.type !== 'transfer';
  const missingAcc = !tx.account_id && !tx.to_account_id && tx.affects_balance !== false;
  const last4 = missingAcc ? extractLast4(tx) : '';
  const splitHref = `split/${s.mode === 'demo' ? '?demo' : ''}#/?fromTx=${encodeURIComponent(tx.id)}`;

  return html`<${Modal} title=${`Review transactions (${queue.length} left)`} onClose=${closeModal}
    footer=${html`
      <${Button} variant="ghost" class="left" onClick=${() => setSkipped((xs) => [...xs, tx.id])}>Skip<//>
      ${txType === 'expense' && !check && html`<a class="btn btn-soft" href=${splitHref} title="Split this bill with friends in Artha Split"><${Icon} name="group" size=${16} /><span>Split<span class="hide-sm"> bill</span></span></a>`}
      ${!check && html`<${Button} variant="secondary" icon="auto_awesome" loading=${aiBusy} onClick=${askAi} title="Use AI to classify remaining unfamiliar merchants">Ask AI<//>`}
      ${!missingCat && missingAcc && txAcc && html`<${Button} icon="check" onClick=${saveAccountOnly}>Link account<//>`}
    `}>
    <div class="col gap-16" data-test="review-modal">
      <div class="review-tx-card">
        <div class="row between start gap-12">
          <div class="grow" style="min-width:0">
            <div class="row gap-6 wrap">
              <b style="font-size:16px">${tx.merchant || 'Unknown merchant'}</b>
              ${missingCat && html`<${Badge} tone="warn">No category<//>`}
              ${missingAcc && html`<${Badge} tone="info">No account<//>`}
              ${check && html`<${Badge} tone="neg">Card bill?<//>`}
            </div>
            <div class="xs muted mt-4">${fmtDayMonth(tx.date)}${tx.time ? ` · ${tx.time}` : ''}${tx.method && tx.method !== 'other' ? ` · ${methodLabel(tx.method)}` : ''}${tx.app ? ` (${tx.app})` : ''}</div>
            ${tx.note && html`<div class="xs muted mt-4">Note: ${tx.note}</div>`}
          </div>
          <b class=${cx('num', tx.type === 'income' ? 'pos' : '')} style="font-size:20px">${tx.type === 'income' ? '+' : ''}${money(tx.amount)}</b>
        </div>
        ${tx.raw && html`<div class="xs muted mt-8" style="background:var(--bg);padding:8px 10px;border-radius:10px;font-family:var(--font-mono);word-break:break-word">${tx.raw}</div>`}
      </div>

      ${check && html`<div class="callout warn" data-test="review-cardbill">
        <${Icon} name="credit_score" />
        <div class="grow" style="min-width:0">
          <div><b>Was this a credit card bill?</b></div>
          <div class="xs muted">${check.reason}. Paying a card bill only moves money to the card — counting it as spending would count your card purchases twice.</div>
          <div class="row wrap gap-8 mt-8">
            <${Button} size="sm" icon="check" onClick=${() => markCardBill(tx)} data-test="confirm-cardbill">Yes, card bill<//>
            <${Button} size="sm" variant="secondary" onClick=${() => markNotCardBill(tx)} data-test="deny-cardbill">No, it was spending<//>
          </div>
        </div>
      </div>`}

      ${!check && suggestion && suggestion.category && html`<div class="callout pos" data-test="review-suggestion">
        <${Icon} name="auto_awesome" />
        <div class="grow">
          <div><b>Suggested: ${suggestion.category.name}</b>${suggestion.type !== tx.type ? ` (switch to ${suggestion.type})` : ''} <span class="xs muted">· ${suggestion.source === 'ai' ? 'AI' : suggestion.source === 'history' ? 'From your history' : 'Smart guess'}</span></div>
          <div class="xs muted">${suggestion.reason}</div>
        </div>
        <${Button} size="sm" icon="check" onClick=${() => applyPick(suggestion.category.id, suggestion.type)} data-test="accept-suggestion">Accept<//>
      </div>`}

      <div class="field">
        <span class="field-label">Transaction type</span>
        <${Segmented} block options=${TYPE_OPTS} value=${txType} onChange=${(v) => setTypeOver((m) => ({ ...m, [tx.id]: v }))} label="Transaction type" />
      </div>

      ${missingAcc && html`<div class="col gap-8">
        <${Field} label="Which bank account or card was this?" htmlFor="rev-acc" hint=${last4 ? `SMS mentions ending in ••${last4}` : 'Linking an account keeps its balance accurate'}>
          <${AccountSelect} id="rev-acc" accounts=${s.accounts} value=${txAcc} onChange=${(v) => setAccOver((m) => ({ ...m, [tx.id]: v }))} placeholder="Select an account…" />
        <//>
        <div>
          <${Button} size="sm" variant="soft" icon="add_card" onClick=${() => openModal('account', { preset: last4 ? { last4 } : {} })}>
            ${last4 ? `Add new account ending ••${last4}` : 'Add a new bank account or card'}
          <//>
        </div>
      </div>`}

      <div class="field">
        <span class="field-label">Pick a category (tap once to save & advance)</span>
        <${CategoryGrid} categories=${cats} value=${tx.category_id} suggested=${suggestion && suggestion.category && suggestion.category.id}
          onChange=${(id) => applyPick(id)} />
      </div>

      ${policy.allowed && txType !== 'transfer' ? html`<div class="col gap-4">
        <${Toggle} id="rev-remember" checked=${remember} onChange=${setRemember} label=${`Remember "${tx.merchant}" for future & similar past transactions`} />
        ${policy.why && html`<span class="xs muted">${policy.why}</span>`}
      </div>` : policy.why ? html`<div class="xs muted row gap-6"><${Icon} name="info" size=${16} /><span>${policy.why}</span></div>` : null}
    </div>
  <//>`;
}
