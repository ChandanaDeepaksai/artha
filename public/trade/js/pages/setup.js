// Setup: simple API-first connection for Delta Exchange (required) and optional X / AI / Telegram add-ons.
import { html, useState, useEffect } from '../../../js/lib/ui.js';
import { useT, runCommand, confirmT, toast, workerOnline, accessToken } from '../store.js';
import { Panel, Icon, Button, Field, timeAgo } from '../kit.js';
import { sealCredentials, validateCredentialInput, keyLast4 } from '../core/trade-vault.js';
import { classifyServiceStatus, buildWorkerEnv } from '../setup-helpers.js';

export { classifyServiceStatus, buildWorkerEnv };

async function keysApi(method, { body, query = '' } = {}) {
  const token = await accessToken();
  const r = await fetch(`/api/trade-keys${query}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || `Request failed (${r.status})`), { status: r.status });
  return j;
}

const KEY_STATUS = {
  pending: ['warn', 'Verifying…'],
  verified: ['ok', 'Verified'],
  failed: ['bad', 'Failed'],
  revoked: ['', 'Disconnected'],
};

const CORE_SERVICES = [
  ['worker', 'Trading server', 'dns'],
  ['market', 'Delta market data', 'show_chart'],
  ['delta', 'Delta account', 'account_balance'],
  ['clock', 'Server clock', 'schedule'],
];

const OPTIONAL_SERVICES = [
  ['x', 'X (Twitter)', 'forum'],
  ['llm', 'AI analyser', 'psychology'],
  ['telegram', 'Telegram', 'send'],
  ['news', 'News alerts', 'newspaper'],
  ['artha', 'Artha sync', 'account_balance_wallet'],
];

function copy(text, label = 'Copied') {
  try { navigator.clipboard.writeText(text).then(() => toast(label, { tone: 'good' }), () => toast('Copy failed — select and copy manually', { tone: 'warn' })); } catch { toast('Copy failed — select and copy manually', { tone: 'warn' }); }
}

function Code({ children, label = 'Copied' }) {
  const text = String(children);
  return html`<div class="code-wrap"><pre class="code">${text}</pre><button class="icon-btn code-copy" title="Copy" aria-label="Copy code" onClick=${() => copy(text, label)}><${Icon} name="content_copy" /></button></div>`;
}

/** Primary API connection card (supports browser-encrypted multi-user connect AND local .env generation). */
export function DeltaKeyPanel({ uid, demo, workerIp = '' }) {
  const [info, setInfo] = useState(null);
  const [apiIp, setApiIp] = useState('');
  const [unavailable, setUnavailable] = useState('');
  const [env, setEnv] = useState('testnet');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [xBearer, setXBearer] = useState('');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [telegramBotToken, setTelegramBotToken] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState('');

  async function load() {
    try {
      const data = await keysApi('GET');
      setInfo(data);
      setUnavailable('');
      keysApi('GET', { query: '?public_key=1' }).then((pk) => {
        if (pk && pk.worker_ip) setApiIp(pk.worker_ip);
      }).catch(() => {});
    } catch (e) {
      if (e.status === 503 || e.status === 404) setUnavailable(e.status === 404 ? 'Per-user key API not enabled on this deployment.' : e.message);
      else setUnavailable('');
    }
  }
  useEffect(() => { if (!demo && uid) load(); }, [uid, demo]);
  useEffect(() => {
    if (!info || info.status !== 'pending') return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [info && info.status]);

  function clearInputs() {
    setApiKey('');
    setApiSecret('');
    setXBearer('');
    setLlmApiKey('');
    setTelegramBotToken('');
  }

  async function connect() {
    const v = validateCredentialInput({
      env,
      api_key: apiKey,
      api_secret: apiSecret,
      x_bearer: xBearer,
      llm_api_key: llmApiKey,
      telegram_bot_token: telegramBotToken,
    });
    if (!v.ok) { toast(v.error, { tone: 'bad' }); return; }
    if (!ack) { toast('Please confirm the Delta key permissions first.', { tone: 'bad' }); return; }
    if (env === 'prod' && !(await confirmT({
      title: 'Connect a REAL-MONEY Delta key?',
      body: 'ARTHA can only place live orders if live trading is enabled for your account on the trading server. Use a key with Read + Trading permission only (never withdrawals), restricted to the trading server’s IP.',
      confirmLabel: 'Connect live key', danger: true, requireText: 'LIVE',
    }))) return;
    setBusy('c');
    try {
      const { public_key: publicKey } = await keysApi('GET', { query: '?public_key=1' });
      const payload = { apiKey: v.value.apiKey, apiSecret: v.value.apiSecret };
      if (v.value.xBearer) payload.xBearer = v.value.xBearer;
      if (v.value.llmApiKey) payload.llmApiKey = v.value.llmApiKey;
      if (v.value.telegramBotToken) payload.telegramBotToken = v.value.telegramBotToken;
      const sealed = await sealCredentials(payload, publicKey, { userId: uid, env });
      const last4 = keyLast4(v.value.apiKey);
      const extras = [v.value.xBearer && 'X', v.value.llmApiKey && 'AI', v.value.telegramBotToken && 'Telegram'].filter(Boolean);
      clearInputs();
      await keysApi('POST', { body: { action: 'connect', env, key_last4: last4, sealed, acknowledge: true } });
      toast(`Delta key ending ${last4}${extras.length ? ` + ${extras.join(', ')}` : ''} saved encrypted — verifying now.`, { tone: 'good' });
      await load();
    } catch (e) {
      toast(e.message, { tone: 'bad', duration: 8000 });
    } finally {
      setBusy('');
    }
  }

  async function disconnect() {
    if (!(await confirmT({
      title: 'Disconnect your Delta key?',
      body: 'ARTHA deletes its encrypted copy and stops managing your live trades (their exchange-side stops stay on Delta). Also delete the key in Delta → API Management.',
      confirmLabel: 'Disconnect', danger: true,
    }))) return;
    setBusy('d');
    try {
      const r = await keysApi('POST', { body: { action: 'disconnect' } });
      toast(r.warning || 'Delta key disconnected.', { tone: r.warning ? 'warn' : 'good', duration: r.warning ? 12000 : 4000 });
      await load();
    } catch (e) {
      toast(e.message, { tone: 'bad' });
    } finally {
      setBusy('');
    }
  }

  const ip = apiIp || workerIp;
  const deltaUrl = env === 'prod' ? 'https://www.delta.exchange/app' : 'https://demo.delta.exchange';
  const optionalFilled = [xBearer, llmApiKey, telegramBotToken].filter((v) => String(v || '').trim()).length;
  const anyFilled = !!(apiKey || apiSecret || optionalFilled);

  if (demo) {
    return html`<${Panel} title="Connect your APIs" icon="key">
      <div class="panel-body col gap-12">
        <div class="callout gold">
          <${Icon} name="science" />
          <span><b>No API keys needed in demo mode.</b> Charts, indicators, paper trading, risk rules and options tools work right out of the box.</span>
        </div>
        <p class="small text2">When you are ready to connect your Delta Exchange account, sign in with your Artha account. X (Twitter), AI and Telegram APIs are completely optional.</p>
        <div class="row wrap gap-8">
          <a class="btn btn-primary btn-sm" href="./#/setup"><${Icon} name="login" />Sign in to connect APIs</a>
        </div>
      </div>
    <//>`;
  }

  const connected = !unavailable && info && info.connected;
  const [tone, label] = (info && KEY_STATUS[info.status]) || ['', 'Not connected'];

  const optionalInputs = html`<details class="opt-apis">
    <summary>
      <span class="row gap-8">
        <${Icon} name="tune" class="muted" />
        <b>Optional APIs</b>
        <span class="xs muted">X (Twitter), AI, Telegram</span>
      </span>
      <span class="opt-tag">${optionalFilled ? `${optionalFilled} added` : 'Optional · skip if not needed'}</span>
    </summary>
    <div class="opt-apis-body col gap-10">
      <p class="xs muted">Leave all of these blank if you don’t need them. Manual trading, charts, risk limits, options hedges and price alerts work without X, AI or Telegram.</p>
      <${Field} label="X (Twitter) Bearer Token (optional)" hint=${html`Only needed to auto-read trader posts from X (<a href="https://developer.x.com" target="_blank" rel="noopener noreferrer">developer.x.com</a>). Leave blank to skip.`}>
        <input class="input mono" type="password" autocomplete="new-password" spellcheck="false" placeholder="Leave blank to skip X feed" value=${xBearer} onInput=${(e) => setXBearer(e.currentTarget.value)} />
      <//>
      <div class="form2">
        <${Field} label="AI API key (optional)" hint="Gemini or OpenAI-compatible key for complex posts.">
          <input class="input mono" type="password" autocomplete="new-password" spellcheck="false" placeholder="Optional" value=${llmApiKey} onInput=${(e) => setLlmApiKey(e.currentTarget.value)} />
        <//>
        <${Field} label="Telegram Bot Token (optional)" hint="From @BotFather for 24/7 trade & price alerts.">
          <input class="input mono" type="password" autocomplete="new-password" spellcheck="false" placeholder="Optional" value=${telegramBotToken} onInput=${(e) => setTelegramBotToken(e.currentTarget.value)} />
        <//>
      </div>
    </div>
  </details>`;

  const deltaInputs = html`
    <div class="row between wrap gap-8">
      <div class="grow" style="min-width:250px">
        <${Field} label="Delta Exchange environment">
          <select class="select" value=${env} onChange=${(e) => setEnv(e.currentTarget.value)}>
            <option value="testnet">Demo (testnet) — recommended first</option>
            <option value="prod">Live (real money)</option>
          </select>
        <//>
      </div>
      <a class="btn btn-line btn-sm" style="align-self:flex-end" href=${deltaUrl} target="_blank" rel="noopener noreferrer"><${Icon} name="open_in_new" />Get Delta API key</a>
    </div>
    <div class="form2">
      <${Field} label="Delta API key">
        <input class="input mono" autocomplete="off" spellcheck="false" placeholder="Paste API key" value=${apiKey} onInput=${(e) => setApiKey(e.currentTarget.value)} />
      <//>
      <${Field} label="Delta API secret">
        <input class="input mono" type="password" autocomplete="new-password" spellcheck="false" placeholder="Paste API secret" value=${apiSecret} onInput=${(e) => setApiSecret(e.currentTarget.value)} />
      <//>
    </div>
    ${ip ? html`<div class="ip-chip">
      <${Icon} name="lan" class="gold" />
      <span class="xs text2">Whitelist this IP in Delta API Management:</span>
      <code>${ip}</code>
      <button class="btn btn-ghost btn-xs" type="button" onClick=${() => copy(ip, 'Server IP copied')}><${Icon} name="content_copy" />Copy IP</button>
    </div>` : null}`;

  return html`<${Panel} title="Connect your APIs" icon="key">
    <div class="panel-body col gap-12">
      ${connected ? html`<div class="col gap-10">
        <div class="row between wrap gap-8">
          <span class="small">Delta <b>${info.env === 'prod' ? 'live (real money)' : 'demo (testnet)'}</b> · key ending <b class="mono">${info.key_last4}</b></span>
          <span class=${`pill ${tone}`} style="height:24px"><span class="dot"></span>${label}</span>
        </div>
        ${info.last_error ? html`<div class="callout bad xs"><${Icon} name="error" /><span>${info.last_error}</span></div>` : null}
        ${info.verified_at ? html`<div class="xs muted">Verified ${timeAgo(info.verified_at)} ago from the trading server.</div>` : null}
        <p class="xs muted">Want to change keys or add optional X, AI or Telegram tokens? Disconnect and reconnect with the updated keys.</p>
        <div class="row wrap gap-8">
          <${Button} variant="danger" icon="link_off" loading=${busy === 'd'} onClick=${disconnect}>Disconnect key<//>
        </div>
      </div>` : unavailable ? html`<div class="col gap-12">
        <p class="small text2">Paste your Delta Exchange API key below to generate a clean worker <code>.env</code> right in your browser (nothing leaves this tab). X, AI and Telegram are optional.</p>
        ${deltaInputs}
        ${optionalInputs}
        <div class="col gap-6">
          <div class="row between wrap gap-8">
            <span class="label">Ready-to-paste worker .env</span>
            ${anyFilled ? html`<button class="btn btn-ghost btn-xs" type="button" onClick=${clearInputs}><${Icon} name="backspace" />Clear keys from page</button>` : null}
          </div>
          <${Code} label=".env copied">${buildWorkerEnv({ uid, env, apiKey, apiSecret, xBearer, llmApiKey, telegramBotToken })}<//>
        </div>
        <div class="callout info xs">
          <${Icon} name="info" />
          <span>Want 1-click encrypted saving right on this page instead of editing <code>.env</code>? Add <code>TRADE_KEYS_PUBLIC_KEY</code> and <code>SUPABASE_SERVICE_ROLE_KEY</code> in Vercel env vars and run your worker with <code>MULTI_USER=true</code>.</span>
        </div>
      </div>` : html`<div class="col gap-12">
        <p class="small text2">Paste your Delta Exchange API key and secret. Keys are encrypted in your browser before sending — only the trading server can decrypt them, and ARTHA never shows them again.</p>
        ${deltaInputs}
        ${optionalInputs}
        <label class="row start gap-8 xs">
          <input type="checkbox" checked=${ack} onChange=${(e) => setAck(e.currentTarget.checked)} />
          <span>This Delta key has <b>Read + Trading</b> permission only — <b>no withdrawals</b> — and is IP-whitelisted to the trading server.</span>
        </label>
        <div class="row wrap gap-8">
          <${Button} variant="primary" icon="lock" loading=${busy === 'c'} disabled=${!uid} onClick=${connect}>Encrypt & connect<//>
        </div>
      </div>`}
    </div>
  <//>`;
}

export default function Setup() {
  const s = useT();
  const w = s.wstate || {};
  const st = w.statuses || {};
  const online = workerOnline();
  const demo = s.mode === 'demo';
  const uid = (s.user && s.user.id) || '';
  const [tests, setTests] = useState(null);
  const [busy, setBusy] = useState('');
  const [eq, setEq] = useState('10000');

  const statusOf = (k, optional = false) => classifyServiceStatus(k, { demo, online, wstate: w, tests, optional });

  async function test() {
    setBusy('t');
    try { setTests(await runCommand('test_connections', {})); } catch { /* toast */ } finally { setBusy(''); }
  }
  async function reset() {
    const v = Number(eq) || 10000;
    if (!(await confirmT({ title: 'Reset the paper account?', body: `Cancels all paper plans and restarts paper equity at $${v.toLocaleString('en-US')}. Live trades and history are not touched.`, confirmLabel: 'Reset paper account', danger: true }))) return;
    setBusy('r');
    try { await runCommand('reset_paper', { equity: v }, { success: 'Paper account reset' }); } catch { /* toast */ } finally { setBusy(''); }
  }

  const install = `# Ubuntu 22.04 / 24.04 on a server with a static Indian IP
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
git clone https://github.com/<you>/artha.git ~/artha
cd ~/artha/worker && cp .env.example .env && nano .env
node index.js                # prints this server's public IP

# keep it running (restarts on crash / reboot)
sudo cp artha-trade.service /etc/systemd/system/
sudo systemctl enable --now artha-trade`;

  const optErrors = OPTIONAL_SERVICES
    .map(([k, label]) => ({ k, label, ...statusOf(k, true) }))
    .filter((x) => x.state === 'bad');

  return html`<div>
    <div class="page-head">
      <div>
        <h1 class="page-title">Setup</h1>
        <p class="page-sub">Connect your Delta Exchange API keys to trade. X (Twitter), AI and Telegram are optional.</p>
      </div>
      <${Button} icon="network_check" loading=${busy === 't'} onClick=${test}>Test connections<//>
    </div>

    <div class="status-grid core-grid">${CORE_SERVICES.map(([k, label, icon]) => {
      const x = statusOf(k, false);
      const pillTone = x.state === 'ok' ? 'ok' : x.state === 'bad' ? 'bad' : '';
      const pillText = x.state === 'ok' ? 'OK' : x.state === 'bad' ? 'Issue' : (k === 'delta' ? 'Not set' : '—');
      return html`<div class="status-card" key=${k}>
        <div class="row between"><span class="row gap-8"><${Icon} name=${icon} class="gold" /><b>${label}</b></span><span class=${`pill ${pillTone}`} style="height:22px"><span class="dot"></span>${pillText}</span></div>
        <div class="xs muted mt-8" style="word-break:break-word">${x.message}</div>
      </div>`;
    })}</div>

    <div class="opt-strip mt-10" aria-label="Optional add-ons">
      <span class="label">Optional add-ons</span>
      <div class="opt-pills">${OPTIONAL_SERVICES.map(([k, label, icon]) => {
        const x = statusOf(k, true);
        const cls = x.state === 'ok' ? 'ok' : x.state === 'bad' ? 'bad' : '';
        const badge = x.state === 'ok' ? 'Connected' : x.state === 'bad' ? 'Issue' : 'Optional';
        return html`<span class=${`opt-pill ${cls}`} key=${k} title=${x.message}>
          <span class="dot"></span>
          <${Icon} name=${icon} />
          <b>${label}</b>
          <span class="opt-state">${badge}</span>
        </span>`;
      })}</div>
    </div>
    ${optErrors.length > 0 && html`<div class="callout bad xs mt-8"><${Icon} name="error" /><span>${optErrors.map((e) => `${e.label}: ${e.message}`).join(' · ')}</span></div>`}

    <div class="grid mt-14">
      <div class="s7 stack">
        <${DeltaKeyPanel} uid=${uid} demo=${demo} workerIp=${st.worker_ip || ''} />
      </div>
      <div class="s5 stack">
        <${Panel} title="Paper account" icon="restart_alt">
          <div class="panel-body col gap-10">
            <${Field} label="Starting equity (USD)"><div class="ig"><input class="input mono" type="number" min="100" step="100" value=${eq} onInput=${(e) => setEq(e.currentTarget.value)} /><span class="suffix">USD</span></div><//>
            <${Button} variant="danger" icon="restart_alt" loading=${busy === 'r'} onClick=${reset}>Reset paper account<//>
          </div>
        <//>
        <${Panel} title="Safety at a glance" icon="verified_user">
          <div class="panel-body col gap-8 small text2">
            <div class="row start gap-8"><${Icon} name="lock" class="gold" /><span>Real-money orders stay <b>off by default</b> until Live mode is on here and enabled on the server.</span></div>
            <div class="row start gap-8"><${Icon} name="shield" class="gold" /><span>Every order passes the risk engine: stop-loss required, sized to your risk %, max leverage and daily-loss kill switch.</span></div>
            <div class="row start gap-8"><${Icon} name="key" class="gold" /><span>Your API keys stay private — sealed in this browser (or your own server’s <code>.env</code>) and never shown again.</span></div>
          </div>
        <//>
        <div class="callout warn xs"><${Icon} name="warning" /><span><b>Risk warning.</b> Leveraged crypto futures can lose money fast. Practise on Delta testnet first. In India, crypto gains are taxed at 30% + 1% TDS.</span></div>
      </div>
    </div>

    <details class="adv-setup panel mt-14">
      <summary class="adv-summary">
        <span class="row gap-10">
          <${Icon} name="terminal" class="gold" />
          <span class="col gap-4" style="gap:2px">
            <b>Self-hosting & server setup (advanced)</b>
            <span class="xs muted">First-time worker install, Supabase SQL migrations, static IP & User ID</span>
          </span>
        </span>
        <${Icon} name="expand_more" class="adv-chev muted" />
      </summary>
      <div class="panel-body col gap-14 adv-body">
        <div class="col gap-6">
          <span class="label">Your User ID (TRADE_USER_ID)</span>
          <div class="row gap-8" style="max-width:460px">
            <input class="input mono" readonly value=${demo ? 'Sign in to see your id' : uid} onFocus=${(e) => e.currentTarget.select()} aria-label="User id" />
            <${Button} icon="content_copy" disabled=${demo || !uid} onClick=${() => copy(uid, 'User id copied')}>Copy<//>
          </div>
        </div>
        <ol class="steps">
          <li><b>Database (one-time).</b> In Supabase SQL Editor run <code>supabase/trade-schema.sql</code>, then every migration in <code>supabase/migrations/</code> oldest first, and verify with <code>supabase/tests/verify_trade_rls.sql</code>.</li>
          <li><b>Static Indian IP server.</b> Delta only accepts trading keys from whitelisted Indian IPs (e.g. Oracle Cloud Always Free Mumbai/Hyderabad, Lightsail Mumbai or DigitalOcean Bangalore). Install Node 22 and start the worker:<${Code} label="Commands copied">${install}<//></li>
          <li><b>Multi-user 1-click connect & go-live.</b> Set <code>MULTI_USER=true</code> on the worker and <code>TRADE_KEYS_PUBLIC_KEY</code> + <code>SUPABASE_SERVICE_ROLE_KEY</code> on Vercel so every user connects keys directly in this form. Keep <code>LIVE_TRADING=false</code> until you complete <code>docs/OPERATIONS_RUNBOOK.md</code>.</li>
        </ol>
      </div>
    </details>
  </div>`;
}
