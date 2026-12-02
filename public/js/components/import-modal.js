// Import transactions: paste SMS, Android SMS backup (XML) or bank statement (CSV).
import { html, useState, useMemo, useRef, useEffect, cx } from '../lib/ui.js';
import { Modal, Button, Icon, Field, Segmented, Toggle, Badge } from './common.js';
import { AccountSelect } from './tx-modal.js';
import { useStore, closeModal, addTransactions, toast } from '../data/store.js';
import { parseSms, splitMessages, parseSmsBackupXml, isLikelyFinancialSender } from '../core/sms-parser.js';
import { buildTransaction, stripPrivate } from '../core/categorize.js';
import { parseCSV, detectHeader, guessMapping, detectDateOrder, rowsToTransactions } from '../core/csv.js';
import { money, plural } from '../lib/format.js';
import { fmtDayMonth } from '../lib/dates.js';
import { uuid } from '../lib/util.js';

const TABS = [
  { value: 'sms', label: 'Paste SMS', icon: 'sms' },
  { value: 'backup', label: 'SMS backup', icon: 'phone_android' },
  { value: 'csv', label: 'Bank statement', icon: 'table_chart' },
];

function readFile(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result || ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

export function ImportModal({ tab: initialTab = 'sms', messages = null, title = 'Import transactions' }) {
  const s = useStore();
  const settings = (s.profile && s.profile.settings) || {};
  const [tab, setTab] = useState(initialTab);
  const [stage, setStage] = useState('input');
  const [text, setText] = useState('');
  const [rows, setRows] = useState([]);
  const [info, setInfo] = useState(null);
  const [csv, setCsv] = useState(null);
  const [accountId, setAccountId] = useState((s.accounts.find((a) => a.type === 'bank' && !a.archived) || {}).id || null);
  const [affects, setAffects] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);
  const [textErr, setTextErr] = useState('');
  const fileRef = useRef(null);

  const existingRefs = useMemo(() => new Set(s.transactions.map((t) => t.ref).filter(Boolean)), [s.transactions]);

  function markDuplicates(list) {
    const seen = new Set();
    return list.map((t) => {
      const dup = !!t.ref && (existingRefs.has(t.ref) || seen.has(t.ref));
      if (t.ref) seen.add(t.ref);
      return { ...t, _key: uuid(), _sel: !dup, _dup: dup };
    });
  }

  function parseMessages(list) {
    const out = [];
    let ignored = 0;
    for (const m of list) {
      const p = parseSms(m.text, { receivedAt: m.receivedAt, timeZone: settings.timezone || undefined, sender: m.sender });
      if (!p) { ignored++; continue; }
      out.push(buildTransaction(p, {
        rules: s.rules, categories: s.categories, accounts: s.accounts,
        defaultUpiApp: s.profile && s.profile.default_upi_app, raw: m.text, source: 'import',
      }));
    }
    const marked = markDuplicates(out);
    setRows(marked);
    setInfo({ found: marked.length, ignored, dups: marked.filter((r) => r._dup).length });
    setStage('preview');
  }

  // Messages handed over by the Android app ("Import past bank SMS") go straight to the preview.
  useEffect(() => {
    if (Array.isArray(messages) && messages.length) {
      setTab('backup');
      parseMessages(messages.map((m) => ({ text: String(m.text || ''), sender: m.sender || undefined, receivedAt: Number(m.date || m.receivedAt) || undefined })));
    }
  }, []);

  function parsePasted() {
    if (!text.trim()) { setTextErr('Paste at least one bank or card SMS'); return; }
    parseMessages(splitMessages(text).map((t) => ({ text: t })));
  }

  async function onFile(file) {
    if (!file) return;
    const content = await readFile(file);
    if (tab === 'backup' || /\.xml$/i.test(file.name)) {
      const msgs = parseSmsBackupXml(content);
      const fin = msgs.filter((m) => !m.sender || isLikelyFinancialSender(m.sender));
      if (!msgs.length) { toast('No messages found in that file', { tone: 'error' }); return; }
      setTab('backup');
      parseMessages(fin);
      return;
    }
    const all = parseCSV(content);
    if (all.length < 2) { toast('That CSV looks empty', { tone: 'error' }); return; }
    const hi = detectHeader(all);
    const headers = all[hi].map((h, i) => h || `Column ${i + 1}`);
    const body = all.slice(hi + 1).filter((r) => r.length >= 2);
    const mapping = guessMapping(headers);
    const order = detectDateOrder(body.slice(0, 40).map((r) => r[mapping.date]));
    setCsv({ name: file.name, headers, body, mapping, order });
    setTab('csv');
    setStage('map');
  }

  function previewCsv() {
    const list = rowsToTransactions(csv.body, { mapping: csv.mapping, order: csv.order, accountId, accounts: s.accounts, rules: s.rules, categories: s.categories, affectsBalance: affects });
    if (!list.length) { toast('No rows could be read — check the column mapping', { tone: 'error' }); return; }
    const marked = markDuplicates(list);
    setRows(marked);
    setInfo({ found: marked.length, ignored: csv.body.length - list.length, dups: marked.filter((r) => r._dup).length });
    setStage('preview');
  }

  const selected = rows.filter((r) => r._sel);
  const setRow = (key, patch) => setRows((list) => list.map((r) => (r._key === key ? { ...r, ...patch } : r)));
  const catsFor = (r) => s.categories.filter((c) => !c.archived && (r.type === 'transfer' ? c.type === 'transfer' : r.type === 'income' ? c.type !== 'transfer' : c.type === 'expense'));

  async function doImport() {
    setBusy(true);
    try {
      const drafts = selected.map((r) => {
        const { _key, _sel, _dup, ...rest } = r;
        return { ...stripPrivate(rest), affects_balance: affects };
      });
      const res = await addTransactions(drafts);
      toast(`Imported ${plural(res.inserted, 'transaction')}${res.skipped ? ` · ${res.skipped} duplicates skipped` : ''}`, { tone: 'success', icon: 'download_done', duration: 5000 });
      closeModal();
    } finally {
      setBusy(false);
    }
  }

  const footer = stage === 'preview'
    ? html`<div class="left"><${Toggle} id="imp-affects" checked=${affects} onChange=${setAffects} label="Update account balances" /></div>
      <${Button} variant="ghost" onClick=${() => setStage(tab === 'csv' ? 'map' : 'input')}>Back<//>
      <${Button} icon="download" loading=${busy} disabled=${!selected.length} onClick=${doImport}>Import ${selected.length || ''}<//>`
    : stage === 'map'
      ? html`<${Button} variant="ghost" onClick=${() => { setCsv(null); setStage('input'); }}>Back<//><${Button} icon="visibility" onClick=${previewCsv}>Preview<//>`
      : tab === 'sms'
        ? html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="auto_awesome" onClick=${parsePasted}>Read messages<//>`
        : html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//>`;

  return html`<${Modal} title=${title} size="wide" onClose=${closeModal} footer=${footer}>
    ${stage === 'input' && html`<div class="col gap-16">
      <${Segmented} options=${TABS} value=${tab} onChange=${(v) => setTab(v)} label="Import source" />
      ${tab === 'sms' && html`<div class="col gap-8">
        <p class="muted small">Paste one or many bank / credit-card SMS (separate messages with a blank line). Artha reads the amount, merchant, account, date and UPI reference, skips OTPs, requests and reminders, and auto-categorises everything.</p>
        <textarea id="import-sms" class="textarea mono" rows="9" aria-invalid=${!!textErr} aria-label="Bank SMS" value=${text} onInput=${(e) => { setText(e.currentTarget.value); setTextErr(''); }}
          placeholder=${'Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678\n\nSpent Rs.1,299 On HDFC Bank Card 7788 At BIGTREE ENTERTAINMENT On 2026-11-22:19:05:44'}></textarea>
        ${textErr && html`<span class="field-error" role="alert">${textErr}</span>`}
      </div>`}
      ${(tab === 'backup' || tab === 'csv') && html`<div class="col gap-12">
        <div class=${cx('drop', drag && 'on')} onClick=${() => fileRef.current && fileRef.current.click()}
          onDragOver=${(e) => { e.preventDefault(); setDrag(true); }} onDragLeave=${() => setDrag(false)}
          onDrop=${(e) => { e.preventDefault(); setDrag(false); onFile(e.dataTransfer.files[0]); }}>
          <${Icon} name=${tab === 'backup' ? 'phone_android' : 'upload_file'} />
          <p class="mt-8"><b>${tab === 'backup' ? 'Drop your SMS backup (.xml)' : 'Drop a bank or card statement (.csv)'}</b></p>
          <p class="muted small mt-4">or click to choose a file — it is read in your browser, never uploaded elsewhere</p>
          <input ref=${fileRef} type="file" class="hidden" accept=${tab === 'backup' ? '.xml,text/xml' : '.csv,text/csv'} onChange=${(e) => onFile(e.currentTarget.files[0])} />
        </div>
        ${tab === 'backup' ? html`<div class="callout info"><${Icon} name="lightbulb" /><span>On Android, install <b>SMS Backup & Restore</b>, tap <i>Back up now</i> (messages only) and share the .xml file to yourself. Artha keeps only bank and card messages and can import months of history in seconds.</span></div>`
          : html`<div class="callout info"><${Icon} name="lightbulb" /><span>Download your statement from net banking as CSV (or open the Excel file and <i>Save as CSV</i>). Artha detects the date, narration, debit and credit columns automatically and extracts merchants from UPI narrations.</span></div>`}
      </div>`}
    </div>`}

    ${stage === 'map' && csv && html`<div class="col gap-16">
      <p class="muted small"><b>${csv.name}</b> · ${plural(csv.body.length, 'row')}. Check the column mapping:</p>
      <div class="form-grid">
        ${[['date', 'Date'], ['desc', 'Description / narration'], ['debit', 'Debit / withdrawal'], ['credit', 'Credit / deposit'], ['amount', 'Amount (single column)'], ['type', 'Dr/Cr column']].map(([k, label]) => html`
          <${Field} label=${label}>
            <select class="select" value=${csv.mapping[k]} onChange=${(e) => setCsv({ ...csv, mapping: { ...csv.mapping, [k]: Number(e.currentTarget.value) } })}>
              <option value="-1">— none —</option>
              ${csv.headers.map((h, i) => html`<option value=${i}>${h}</option>`)}
            </select>
          <//>`)}
        <${Field} label="Date format">
          <select class="select" value=${csv.order} onChange=${(e) => setCsv({ ...csv, order: e.currentTarget.value })}>
            <option value="dmy">Day / Month / Year</option><option value="mdy">Month / Day / Year</option>
          </select>
        <//>
        <${Field} label="Statement account"><${AccountSelect} accounts=${s.accounts} value=${accountId} onChange=${setAccountId} /><//>
      </div>
      <div class="table-wrap"><table class="table">
        <thead><tr>${csv.headers.map((h) => html`<th>${h}</th>`)}</tr></thead>
        <tbody>${csv.body.slice(0, 3).map((r) => html`<tr>${csv.headers.map((_, i) => html`<td class="small">${r[i]}</td>`)}</tr>`)}</tbody>
      </table></div>
    </div>`}

    ${stage === 'preview' && html`<div class="col gap-12">
      <div class="row wrap gap-8">
        <${Badge} tone="brand" icon="receipt_long">${plural(info.found, 'transaction')} found<//>
        ${info.dups > 0 && html`<${Badge} tone="warn" icon="content_copy">${info.dups} already imported<//>`}
        ${info.ignored > 0 && html`<${Badge} icon="block">${info.ignored} skipped (not transactions)<//>`}
        <span class="grow"></span>
        <button class="link-btn small" onClick=${() => setRows(rows.map((r) => ({ ...r, _sel: !r._dup })))}>Select new</button>
        <button class="link-btn small" onClick=${() => setRows(rows.map((r) => ({ ...r, _sel: false })))}>Clear</button>
      </div>
      ${rows.length === 0 ? html`<div class="callout warn"><${Icon} name="info" /><span>No completed transactions were found. OTPs, payment requests, due-date reminders and promotions are ignored on purpose.</span></div>`
        : html`<div class="table-wrap"><table class="table">
          <thead><tr><th></th><th>Date</th><th>Merchant</th><th>Category</th><th>Account</th><th class="num">Amount</th></tr></thead>
          <tbody>${rows.map((r) => html`<tr key=${r._key} class=${r._dup ? 'dup' : ''}>
            <td><input type="checkbox" checked=${r._sel} onChange=${(e) => setRow(r._key, { _sel: e.currentTarget.checked })} aria-label="Include" /></td>
            <td class="small" style="white-space:nowrap">${fmtDayMonth(r.date)}${r.time ? html`<div class="xs muted">${r.time}</div>` : ''}</td>
            <td style="min-width:140px"><div class="truncate" style="max-width:220px;font-weight:600">${r.merchant}</div>${r._dup && html`<span class="xs warn-text">duplicate</span>`}</td>
            <td style="min-width:170px"><select class="select" value=${r.category_id || ''} onChange=${(e) => setRow(r._key, { category_id: e.currentTarget.value || null })}>
              <option value="">Uncategorised</option>${catsFor(r).map((c) => html`<option value=${c.id}>${c.name}</option>`)}
            </select></td>
            <td style="min-width:150px"><${AccountSelect} accounts=${s.accounts} value=${r.type === 'transfer' && !r.account_id ? r.to_account_id : r.account_id} onChange=${(v) => setRow(r._key, r.type === 'transfer' && !r.account_id ? { to_account_id: v } : { account_id: v })} placeholder="—" /></td>
            <td class="num" style=${`font-weight:650;white-space:nowrap;color:${r.type === 'income' ? 'var(--pos)' : r.type === 'transfer' ? 'var(--muted)' : 'var(--ink)'}`}>${r.type === 'income' ? '+' : ''}${money(r.amount, { decimals: r.amount % 1 ? 2 : 0 })}</td>
          </tr>`)}</tbody>
        </table></div>`}
      <p class="xs muted">Tip: balances are usually already correct for past transactions, so "Update account balances" is off by default.</p>
    </div>`}
  <//>`;
}
