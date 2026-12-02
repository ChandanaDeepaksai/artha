// AI assistant shared by Artha and Artha Trade: streaming answers from /api/chat (your own LLM key,
// kept server-side), proactive suggestions, and an offline brain whenever the AI isn't reachable.
import { html, useState, useEffect, useRef, Fragment } from '../lib/ui.js';
import { localAnswer, QUICK_PROMPTS } from '../core/assistant-local.js';

const KEEP = 30;
let aiDownUntil = 0;

const Ico = ({ name, cls = '' }) => html`<span class=${`ms ${cls}`} aria-hidden="true">${name}</span>`;
const safe = (fn, fallback) => { try { return fn ? fn() : fallback; } catch (e) { console.warn('assistant', e); return fallback; } };

// ------------------------------------------------------------------ tiny, safe markdown renderer
function inline(text, keyBase = 'i') {
  const out = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|_[^_\s][^_]*?_|\[[^\]]+\]\((https?:\/\/[^)\s]+)\))/g;
  let last = 0;
  let m;
  let k = 0;
  while ((m = re.exec(text))) {
    const t = m[0];
    // _italic_ only at word edges, so snake_case names like LLM_API_KEY stay as typed.
    if (t[0] === '_' && (/\w/.test(text[m.index - 1] || '') || /\w/.test(text[m.index + t.length] || ''))) { re.lastIndex = m.index + 1; continue; }
    if (m.index > last) out.push(text.slice(last, m.index));
    const key = `${keyBase}${k++}`;
    if (t.startsWith('`')) out.push(html`<code key=${key}>${t.slice(1, -1)}</code>`);
    else if (t.startsWith('**')) out.push(html`<b key=${key}>${t.slice(2, -2)}</b>`);
    else if (t.startsWith('[')) { const label = t.slice(1, t.indexOf('](')); out.push(html`<a key=${key} href=${m[2]} target="_blank" rel="noopener noreferrer">${label}</a>`); }
    else out.push(html`<i key=${key}>${t.slice(1, -1)}</i>`);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Md({ text }) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const blocks = [];
  let cur = null;
  const flush = () => { if (cur) blocks.push(cur); cur = null; };
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    const ul = /^\s*[-*•]\s+(.*)$/.exec(line);
    const ol = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const h = /^\s*#{1,4}\s+(.*)$/.exec(line);
    if (h) { flush(); blocks.push({ t: 'h', items: [h[1]] }); continue; }
    if (ul || ol) {
      const t = ul ? 'ul' : 'ol';
      if (!cur || cur.t !== t) { flush(); cur = { t, items: [] }; }
      cur.items.push((ul || ol)[1]);
      continue;
    }
    if (!cur || cur.t !== 'p') { flush(); cur = { t: 'p', items: [] }; }
    cur.items.push(line.trim());
  }
  flush();
  return html`<${Fragment}>${blocks.map((b, i) => {
    if (b.t === 'h') return html`<h5 key=${i}>${inline(b.items[0], `h${i}`)}</h5>`;
    if (b.t === 'ul') return html`<ul key=${i}>${b.items.map((x, j) => html`<li key=${j}>${inline(x, `u${i}-${j}`)}</li>`)}</ul>`;
    if (b.t === 'ol') return html`<ol key=${i}>${b.items.map((x, j) => html`<li key=${j}>${inline(x, `o${i}-${j}`)}</li>`)}</ol>`;
    return html`<p key=${i}>${b.items.map((x, j) => html`<${Fragment} key=${j}>${j ? html`<br />` : ''}${inline(x, `p${i}-${j}`)}<//>`)}</p>`;
  })}<//>`;
}

// ------------------------------------------------------------------ transport
async function streamChat({ endpoint, app, messages, context, token, onDelta, signal }) {
  if (typeof location !== 'undefined' && location.protocol === 'file:') throw Object.assign(new Error('offline'), { down: true });
  if (Date.now() < aiDownUntil) throw Object.assign(new Error('AI unavailable'), { down: true });
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ app, messages, context }),
    signal,
  });
  if (!r.ok) {
    let err = '';
    try { err = (await r.json()).error || ''; } catch { /* not JSON */ }
    const e = new Error(err || `HTTP ${r.status}`);
    e.status = r.status;
    if ([401, 403, 404, 405, 501, 503].includes(r.status)) { e.down = true; aiDownUntil = Date.now() + 5 * 60000; }
    throw e;
  }
  if (!r.body || !r.body.getReader) { const t = await r.text(); onDelta(t); return t; }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    text += dec.decode(value, { stream: true });
    onDelta(text);
  }
  text += dec.decode();
  return text;
}

function whyOffline(e) {
  if (!e) return '';
  if (e.status === 401) return 'Sign in to use the AI assistant.';
  if (e.status === 503) return 'The online AI isn\u2019t switched on for this site yet — answering from your data on this device.';
  if (e.status === 429) return 'AI rate limit reached — try again in a few minutes.';
  if (e.status === 404 || e.status === 405) return 'The online AI isn\u2019t available here — answering from your data on this device.';
  return '';
}

// ------------------------------------------------------------------ component
/**
 * props: app ('artha'|'trade'|'health'), title, endpoint, getContext() → object, getSuggestions() → [{ title, body, tone, prompt }],
 * getToken() → Promise<string|null>; optional: localAnswerFn(question, context) (offline brain), prompts, placeholder, intro,
 * subtitle, fine (the small print).
 */
export function Assistant({ app, title = 'Artha AI', endpoint, getContext, getSuggestions, getToken, localAnswerFn, prompts: promptList, placeholder, intro, subtitle, fine, dockOnMobile = false }) {
  const storeKey = `artha.ai.${app}.v1`;
  const [open, setOpen] = useState(false);
  const [msgs, setMsgs] = useState(() => { try { return JSON.parse(sessionStorage.getItem(storeKey) || '[]'); } catch { return []; } });
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const abortRef = useRef(null);
  const listRef = useRef(null);
  const taRef = useRef(null);
  const busyRef = useRef(false);

  useEffect(() => { try { sessionStorage.setItem(storeKey, JSON.stringify(msgs.filter((m) => !m.pending).slice(-KEEP))); } catch { /* */ } }, [msgs]);
  useEffect(() => { if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight; }, [msgs, open]);
  useEffect(() => { if (open && taRef.current) setTimeout(() => taRef.current && taRef.current.focus(), 60); }, [open]);
  // Lets the page move toasts out from under the open panel (see assistant.css).
  useEffect(() => {
    document.documentElement.classList.toggle('ai-open', open);
    return () => document.documentElement.classList.remove('ai-open');
  }, [open]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onAsk = (e) => { setOpen(true); if (e.detail) setTimeout(() => ask(String(e.detail)), 30); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('artha:ask', onAsk);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('artha:ask', onAsk); };
  });

  async function ask(q) {
    const question = String(q == null ? input : q).trim();
    if (!question || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setInput('');
    const history = [...msgs.filter((m) => !m.pending), { role: 'user', content: question }];
    setMsgs([...history, { role: 'assistant', content: '', pending: true }]);
    const context = safe(getContext, {}) || {};
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    let partial = '';
    const put = (content, extra = {}) => setMsgs((m) => { const n = m.slice(); n[n.length - 1] = { role: 'assistant', content, ...extra }; return n; });
    try {
      const token = getToken ? await getToken() : null;
      const text = await streamChat({
        endpoint, app, context, token, signal: ctrl.signal,
        messages: history.slice(-12).map(({ role, content }) => ({ role, content })),
        onDelta: (t) => { partial = t; put(t, { pending: true }); },
      });
      put(text.trim() || '_No answer came back — please try again._', { mode: 'ai' });
    } catch (e) {
      if (e.name === 'AbortError') put(`${partial}${partial ? ' …' : '_Stopped._'}`, { mode: 'ai' });
      else if (partial) put(`${partial}\n\n_The connection dropped — answer may be incomplete._`, { mode: 'ai' });
      else put(safe(() => (localAnswerFn || localAnswer)(question, context), 'Sorry — I could not answer that.'), { mode: 'offline', note: whyOffline(e) });
    } finally {
      busyRef.current = false;
      setBusy(false);
      abortRef.current = null;
    }
  }

  const suggestions = open && !msgs.length ? (safe(getSuggestions, []) || []).slice(0, 4) : [];
  const prompts = promptList || (QUICK_PROMPTS && QUICK_PROMPTS[app]) || [];
  const onKeyDown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(); } };

  return html`<${Fragment}>
    ${!open && html`<button class=${dockOnMobile ? 'ai-fab docked-sm' : 'ai-fab'} onClick=${() => setOpen(true)} aria-label=${`Open ${title}`} title=${`${title} — ask anything`}><${Ico} name="auto_awesome" /><span class="ai-fab-label">Ask AI</span></button>`}
    ${open && html`<section class="ai-panel" role="dialog" aria-label=${title}>
      <header class="ai-head">
        <span class="ai-logo"><${Ico} name="auto_awesome" /></span>
        <div class="ai-title"><b>${title}</b><span>${busy ? 'Thinking…' : subtitle || 'Ask about your money, markets or the app'}</span></div>
        ${msgs.length > 0 && html`<button class="ai-icon" onClick=${() => { if (abortRef.current) abortRef.current.abort(); setMsgs([]); }} title="New chat" aria-label="New chat"><${Ico} name="edit_square" /></button>`}
        <button class="ai-icon" onClick=${() => setOpen(false)} title="Close" aria-label="Close assistant"><${Ico} name="close" /></button>
      </header>
      <div class="ai-body" ref=${listRef}>
        ${!msgs.length && html`<div class="ai-welcome">
          <h4>How can I help?</h4>
          <p>${intro || `I can see a summary of your ${app === 'trade' ? 'positions, P&L, signals, news and indicators' : 'spending, budgets, goals and net worth'} and answer in plain English.`}</p>
          ${suggestions.length > 0 && html`<div class="ai-section">Suggestions for you</div>
            <div class="ai-sugs">${suggestions.map((s, i) => html`<button class=${`ai-sug ${s.tone || ''}`} key=${i} onClick=${() => ask(s.prompt || s.title)}>
              <b>${s.title}</b>${s.body && html`<span>${s.body}</span>`}<em>Ask about this →</em>
            </button>`)}</div>`}
          ${prompts.length > 0 && html`<div class="ai-section">Try asking</div><div class="ai-chips">${prompts.map((p) => html`<button class="ai-chip" key=${p} onClick=${() => ask(p)}>${p}</button>`)}</div>`}
        </div>`}
        ${msgs.map((m, i) => (m.role === 'user'
          ? html`<div class="ai-msg user" key=${i}><div class="ai-bubble">${m.content}</div></div>`
          : html`<div class="ai-msg bot" key=${i}>
              <span class="ai-av"><${Ico} name="auto_awesome" /></span>
              <div class="ai-bubble">
                ${m.content ? html`<${Md} text=${m.content} />` : ''}
                ${m.pending && !m.content && html`<span class="ai-typing"><i></i><i></i><i></i></span>`}
                ${m.mode === 'offline' && html`<div class="ai-note"><${Ico} name="offline_bolt" />Offline assistant${m.note ? ` · ${m.note}` : ' · answers from your data on this device'}</div>`}
              </div>
            </div>`))}
      </div>
      <footer class="ai-foot">
        <div class="ai-compose">
          <textarea ref=${taRef} rows="1" placeholder=${placeholder || (app === 'trade' ? 'Ask about a trade, a coin or the news…' : 'Ask about your spending, budgets, goals…')} value=${input}
            onInput=${(e) => { setInput(e.currentTarget.value); e.currentTarget.style.height = 'auto'; e.currentTarget.style.height = `${Math.min(140, e.currentTarget.scrollHeight)}px`; }}
            onKeyDown=${onKeyDown} aria-label="Message"></textarea>
          ${busy
            ? html`<button class="ai-send stop" onClick=${() => abortRef.current && abortRef.current.abort()} title="Stop" aria-label="Stop"><${Ico} name="stop" /></button>`
            : html`<button class="ai-send" onClick=${() => ask()} disabled=${!input.trim()} title="Send (Enter)" aria-label="Send"><${Ico} name="arrow_upward" /></button>`}
        </div>
        <p class="ai-fine">${fine || `AI can be wrong — double-check numbers. ${app === 'trade' ? 'Not financial advice.' : ''} Your question and a summary of your data go to your own AI provider.`}</p>
      </footer>
    </section>`}
  <//>`;
}

/** Open the assistant from anywhere, optionally with a question. */
export function askAssistant(question) {
  window.dispatchEvent(new CustomEvent('artha:ask', { detail: question || '' }));
}
