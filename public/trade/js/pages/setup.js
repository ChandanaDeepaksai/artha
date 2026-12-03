// Setup: connect the always-on worker (static IP) to Supabase, Delta, X, AI and Telegram — with live status.
import { html, useState, useEffect } from '../../../js/lib/ui.js';
import { useT, runCommand, confirmT, toast, workerOnline, accessToken } from '../store.js';
import { Panel, Icon, Badge, Button, Field, timeAgo } from '../kit.js';
import { sealCredentials, validateCredentialInput, keyLast4 } from '../core/trade-vault.js';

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

/** Per-user Delta key (multi-user worker). The key is sealed in this browser; servers never see it. */
export function DeltaKeyPanel({ uid, demo }) {
  const [info, setInfo] = useState(null);
  const [unavailable, setUnavailable] = useState('');
  const [env, setEnv] = useState('testnet');
  const [apiKey, setApiKey] = useState('');
  const [apiSecret, setApiSecret] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState('');

  async function load() {
    try {
      setInfo(await keysApi('GET'));
      setUnavailable('');
    } catch (e) {
      if (e.status === 503 || e.status === 404) setUnavailable(e.status === 404 ? 'This site has no per-user key service.' : e.message);
      else setUnavailable('');
    }
  }
  useEffect(() => { if (!demo && uid) load(); }, [uid, demo]);
  useEffect(() => {
    if (!info || info.status !== 'pending') return undefined;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [info && info.status]);

  async function connect() {
    const v = validateCredentialInput({ env, api_key: apiKey, api_secret: apiSecret });
    if (!v.ok) { toast(v.error, { tone: 'bad' }); return; }
    if (!ack) { toast('Please confirm the key settings first.', { tone: 'bad' }); return; }
    if (env === 'prod' && !(await confirmT({ title: 'Connect a REAL-MONEY Delta key?', body: 'ARTHA can only place live orders for you if the operator has enabled live trading for your account. Use a key with trading permission only (never withdrawals), restricted to the trading server’s IP.', confirmLabel: 'Connect live key', danger: true, requireText: 'LIVE' }))) return;
    setBusy('c');
    try {
      const { public_key: publicKey } = await keysApi('GET', { query: '?public_key=1' });
      const sealed = await sealCredentials({ apiKey: v.value.apiKey, apiSecret: v.value.apiSecret }, publicKey, { userId: uid, env });
      const last4 = keyLast4(v.value.apiKey);
      setApiKey('');
      setApiSecret('');
      await keysApi('POST', { body: { action: 'connect', env, key_last4: last4, sealed, acknowledge: true } });
      toast(`Key ending ${last4} saved encrypted — the trading server is verifying it.`, { tone: 'good' });
      await load();
    } catch (e) {
      toast(e.message, { tone: 'bad', duration: 8000 });
    } finally {
      setBusy('');
    }
  }
  async function disconnect() {
    if (!(await confirmT({ title: 'Disconnect your Delta key?', body: 'ARTHA deletes its encrypted copy and stops managing your live trades (their exchange-side stops stay on Delta). Also delete the key in Delta → API Management.', confirmLabel: 'Disconnect', danger: true }))) return;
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

  if (demo) return null;
  if (unavailable) {
    return html`<${Panel} title="Your Delta API key" icon="key">
      <div class="panel-body small text2">Per-user keys aren’t enabled on this site (${unavailable}). If you run your own worker, put your key in its <code>.env</code> instead.</div>
    <//>`;
  }
  const connected = info && info.connected;
  const [tone, label] = (info && KEY_STATUS[info.status]) || ['', 'Not connected'];
  return html`<${Panel} title="Your Delta API key" icon="key">
    <div class="panel-body col gap-10">
      ${connected ? html`<div class="col gap-6">
        <div class="row between"><span class="small">Delta ${info.env === 'prod' ? 'live (real money)' : 'demo (testnet)'} · key ending <b class="mono">${info.key_last4}</b></span><span class=${`pill ${tone}`} style="height:22px"><span class="dot"></span>${label}</span></div>
        ${info.last_error ? html`<div class="callout bad xs"><${Icon} name="error" /><span>${info.last_error}</span></div>` : null}
        ${info.verified_at ? html`<div class="xs muted">Verified ${timeAgo(info.verified_at)} ago from the trading server.</div>` : null}
        <${Button} variant="danger" icon="link_off" loading=${busy === 'd'} onClick=${disconnect}>Disconnect key<//>
      </div>` : html`<div class="col gap-8">
        <p class="small text2">Connect your own Delta Exchange key. It is encrypted in this browser before it is sent; only the trading server can decrypt it, and ARTHA never shows it again.</p>
        <${Field} label="Environment"><select class="input" value=${env} onChange=${(e) => setEnv(e.currentTarget.value)}><option value="testnet">Demo (testnet) — recommended first</option><option value="prod">Live (real money)</option></select><//>
        <${Field} label="API key"><input class="input mono" autocomplete="off" spellcheck="false" value=${apiKey} onInput=${(e) => setApiKey(e.currentTarget.value)} /><//>
        <${Field} label="API secret"><input class="input mono" type="password" autocomplete="new-password" spellcheck="false" value=${apiSecret} onInput=${(e) => setApiSecret(e.currentTarget.value)} /><//>
        <label class="row start gap-8 xs"><input type="checkbox" checked=${ack} onChange=${(e) => setAck(e.currentTarget.checked)} /><span>This key has <b>Read + Trading</b> permission only — <b>no withdrawals</b> — and is whitelisted to the trading server’s IP address.</span></label>
        <${Button} icon="lock" loading=${busy === 'c'} disabled=${!uid} onClick=${connect}>Encrypt & connect<//>
      </div>`}
    </div>
  <//>`;
}

const SERVICES = [
  ['worker', 'Trading worker', 'dns'],
  ['market', 'Delta market data', 'show_chart'],
  ['delta', 'Delta account', 'account_balance'],
  ['x', 'X (Twitter) feed', 'forum'],
  ['llm', 'AI analyser', 'psychology'],
  ['telegram', 'Telegram alerts', 'send'],
  ['artha', 'Artha net-worth sync', 'account_balance_wallet'],
  ['news', 'News alerts (worker)', 'newspaper'],
  ['clock', 'Server clock vs Delta', 'schedule'],
];

function copy(text, label = 'Copied') {
  try { navigator.clipboard.writeText(text).then(() => toast(label, { tone: 'good' }), () => toast('Copy failed — select and copy manually', { tone: 'warn' })); } catch { toast('Copy failed — select and copy manually', { tone: 'warn' }); }
}

function Code({ children }) {
  const text = String(children);
  return html`<div class="code-wrap"><pre class="code">${text}</pre><button class="icon-btn code-copy" title="Copy" onClick=${() => copy(text)}><${Icon} name="content_copy" /></button></div>`;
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

  const status = (k) => {
    if (k === 'worker') return demo ? { ok: true, message: 'Demo engine running in your browser' } : online ? { ok: true, message: `Heartbeat ${timeAgo(w.heartbeat_at)} ago · v${w.worker_version} · ${w.mode} mode` } : { ok: false, message: w.heartbeat_at ? `Last seen ${timeAgo(w.heartbeat_at)} ago — is it running?` : 'Not connected yet — follow the steps below' };
    const t = tests && tests[k];
    if (t) return { ok: t === 'ok', none: t === 'not configured' || t === 'demo', message: t === 'ok' ? 'Test passed' : t };
    const x = st[k];
    return x ? { ok: !!x.ok, none: x.ok == null, message: x.message } : { none: true, message: demo ? 'Not used in the demo' : 'No report yet' };
  };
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

  const envText = `# Single-account worker (private use). For a public multi-user service use
# MULTI_USER=true instead — see worker/.env.example and docs/OPERATIONS_RUNBOOK.md.
# Never share this file or commit it.
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
TRADE_USER_ID=${uid && uid !== 'demo' ? uid : '<your user id from this page>'}

DELTA_ENV=testnet            # testnet = Delta demo account · prod = real money
DELTA_API_KEY=
DELTA_API_SECRET=
LIVE_TRADING=false           # keep false until the go-live checklist in docs/OPERATIONS_RUNBOOK.md is done
# Real money (DELTA_ENV=prod) also needs this exact phrase; prod starts in the small-cap "canary" stage.
# LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK
# LIVE_STAGE=canary          # switch to full only after the canary review (runbook §7b)

X_BEARER_TOKEN=              # developer.x.com · pay-per-use
POLL_SECONDS=10

LLM_API_KEY=                 # optional · Gemini / OpenAI-compatible
TELEGRAM_BOT_TOKEN=          # optional · trade + price + news alerts
APP_URL=https://your-app.vercel.app   # optional · 24/7 news alerts`;

  const install = `# Ubuntu 22.04 / 24.04 on a server with a static public IP
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs git
git clone https://github.com/<you>/artha.git ~/artha
cd ~/artha/worker && cp .env.example .env && nano .env
node index.js                # first line prints this server's public IP

# keep it running (restarts on crash / reboot)
sudo cp artha-trade.service /etc/systemd/system/
sudo systemctl enable --now artha-trade
journalctl -u artha-trade -f`;

  return html`<div>
    <div class="page-head"><div><h1 class="page-title">Setup</h1><p class="page-sub">Connect the always-on worker that reads posts and talks to Delta Exchange.</p></div>
      <${Button} icon="network_check" loading=${busy === 't'} onClick=${test}>Test connections<//></div>
    <div class="status-grid">${SERVICES.map(([k, label, icon]) => {
      const x = status(k);
      return html`<div class="status-card" key=${k}>
        <div class="row between"><span class="row gap-8"><${Icon} name=${icon} class="gold" /><b>${label}</b></span><span class=${`pill ${x.none ? '' : x.ok ? 'ok' : 'bad'}`} style="height:22px"><span class="dot"></span>${x.none ? '—' : x.ok ? 'OK' : 'Issue'}</span></div>
        <div class="xs muted mt-8" style="word-break:break-word">${x.message}</div>
      </div>`;
    })}</div>

    <div class="grid mt-14">
      <div class="s7 stack">
        <${Panel} title="Connect your worker" icon="rocket_launch">
          <div class="panel-body">
            <ol class="steps">
              <li><b>Database.</b> In the same Supabase project as Artha, open SQL Editor and run, in order: <code>supabase/trade-schema.sql</code>, then every file in <code>supabase/migrations/</code> oldest first (<code>20261202_trade_tenant_integrity.sql</code>, <code>20261203_trade_least_privilege.sql</code>, <code>20261203b_trade_credentials.sql</code>, <code>20261204_email_capture.sql</code>, <code>20261205_trade_worker_lease.sql</code> — without the last one the worker pauses its trading loop). Finally run <code>supabase/tests/verify_trade_rls.sql</code>: it must finish with only “ok:” notices and no error. Review the migration comments before validating historical constraints.</li>
              <li><b>A server with a static IP.</b> Delta only accepts trading API keys from whitelisted IPs, so the worker can’t run on Vercel. Delta only whitelists IP addresses located in India: an Oracle Cloud “Always Free” VM (Mumbai/Hyderabad) works; so does any small VPS in an Indian region (Lightsail Mumbai, DigitalOcean Bangalore, Linode Mumbai) with a reserved IP.</li>
              <li><b>Install & run</b> (Node 20+, no npm packages):<${Code}>${install}<//></li>
              <li><b>Fill <code>.env</code></b> — your user id is pre-filled:<${Code}>${envText}<//></li>
              <li><b>Delta API key.</b> Start with the Delta <a href="https://demo.delta.exchange" target="_blank" rel="noopener noreferrer">demo account</a> (DELTA_ENV=testnet). Under API Management create a key with <i>Read</i> + <i>Trading</i>, and whitelist the IP the worker printed.</li>
              <li><b>X API.</b> At <a href="https://developer.x.com" target="_blank" rel="noopener noreferrer">developer.x.com</a> create an app and copy its Bearer token. Reads are pay-per-use (about $0.005 per post), so two accounts posting ~30 times a day cost roughly $9/month.</li>
              <li><b>Optional:</b> an AI key for deeper reads of messy posts, and a Telegram bot (@BotFather) for instant alerts — put your chat id in Autopilot.</li>
              <li><b>Real-money orders stay off by default.</b> For a service other people use, run the worker with <code>MULTI_USER=true</code>: each user connects their own key in “Your Delta API key” (encrypted in their browser; only the worker can decrypt it), and every user gets an isolated session. Live orders additionally need <code>LIVE_TRADING=true</code> and the user’s id in <code>LIVE_USER_ALLOWLIST</code>. Do not enable them until the go-live checklist in <code>docs/OPERATIONS_RUNBOOK.md</code> (testnet canary, preflight, monitoring, legal review) is complete.</li>
            </ol>
          </div>
        <//>
      </div>
      <div class="s5 stack">
        <${DeltaKeyPanel} uid=${uid} demo=${demo} />
        <${Panel} title="Your user id" icon="badge">
          <div class="panel-body col gap-8">
            <p class="small text2">The worker trades for this account (TRADE_USER_ID).</p>
            <div class="row gap-8"><input class="input mono" readonly value=${demo ? 'Sign in to see your id' : uid} onFocus=${(e) => e.currentTarget.select()} aria-label="User id" /><${Button} icon="content_copy" disabled=${demo || !uid} onClick=${() => copy(uid, 'User id copied')}>Copy<//></div>
          </div>
        <//>
        <${Panel} title="Safety model" icon="verified_user">
          <div class="panel-body col gap-8 small text2">
            <div class="row start gap-8"><${Icon} name="lock" class="gold" /><span>Real orders need <b>every</b> switch: Live mode here, <code>LIVE_TRADING=true</code> on the worker (plus <code>LIVE_TRADING_CONFIRM</code> for real money, which starts in a small-cap canary stage), your account on its live allow-list (multi-user mode), and a verified Delta key with a whitelisted IP.</span></div>
            <div class="row start gap-8"><${Icon} name="shield" class="gold" /><span>Every order passes the risk engine: stop required, risk-based size, max leverage/notional/positions, no chasing, and a daily loss limit that trips the kill switch.</span></div>
            <div class="row start gap-8"><${Icon} name="history" class="gold" /><span>Posts older than your max age (e.g. after downtime) are analysed but never traded. Deleted or edited posts are not un-traded automatically — watch alerts.</span></div>
            <div class="row start gap-8"><${Icon} name="key" class="gold" /><span>Your Delta key is encrypted in your browser and can only be decrypted by the trading worker; the website stores the sealed box and never sees the key. Browsers can only read their own trading data — the worker alone writes it.</span></div>
          </div>
        <//>
        <${Panel} title="Paper account" icon="restart_alt">
          <div class="panel-body col gap-10">
            <${Field} label="Starting equity (USD)"><div class="ig"><input class="input mono" type="number" min="100" step="100" value=${eq} onInput=${(e) => setEq(e.currentTarget.value)} /><span class="suffix">USD</span></div><//>
            <${Button} variant="danger" icon="restart_alt" loading=${busy === 'r'} onClick=${reset}>Reset paper account<//>
          </div>
        <//>
        <div class="callout warn"><${Icon} name="warning" /><span><b>Risk warning.</b> Copy-trading leveraged crypto futures can lose more than you expect, fast. Posts can be sarcastic, deleted, hacked or wrong, and bots can misread them. This software is a tool, not advice. In India, crypto gains are taxed at 30% plus 1% TDS — keep your journal export for your CA.</span></div>
      </div>
    </div>
  </div>`;
}
