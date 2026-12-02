// Setup: connect the always-on worker (static IP) to Supabase, Delta, X, AI and Telegram — with live status.
import { html, useState } from '../../../js/lib/ui.js';
import { useT, runCommand, confirmT, toast, workerOnline } from '../store.js';
import { Panel, Icon, Badge, Button, Field, timeAgo } from '../kit.js';

const SERVICES = [
  ['worker', 'Trading worker', 'dns'],
  ['market', 'Delta market data', 'show_chart'],
  ['delta', 'Delta account', 'account_balance'],
  ['x', 'X (Twitter) feed', 'forum'],
  ['llm', 'AI analyser', 'psychology'],
  ['telegram', 'Telegram alerts', 'send'],
  ['artha', 'Artha net-worth sync', 'account_balance_wallet'],
  ['news', 'News alerts (worker)', 'newspaper'],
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

  const envText = `# PRIVATE SINGLE-ACCOUNT WORKER ONLY — not a public multi-user credential setup
# Never share this file or commit it. Public multi-user live trading is not supported yet.
SUPABASE_URL=https://YOUR-PROJECT.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
TRADE_USER_ID=${uid && uid !== 'demo' ? uid : '<your user id from this page>'}

DELTA_ENV=testnet            # testnet = Delta demo account · prod = real money
DELTA_API_KEY=
DELTA_API_SECRET=
LIVE_TRADING=false           # keep false: public multi-user live trading is not ready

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
              <li><b>Database.</b> In the same Supabase project as Artha, open SQL Editor and run <code>supabase/trade-schema.sql</code>, then <code>supabase/migrations/20261202_trade_tenant_integrity.sql</code>. Review the migration comments before validating historical constraints.</li>
              <li><b>A server with a static IP.</b> Delta only accepts trading API keys from whitelisted IPs, so the worker can’t run on Vercel. An Oracle Cloud “Always Free” VM (Mumbai/Hyderabad) works; so does any small VPS (Lightsail, DigitalOcean, Hetzner) with a reserved IP.</li>
              <li><b>Install & run</b> (Node 20+, no npm packages):<${Code}>${install}<//></li>
              <li><b>Fill <code>.env</code></b> — your user id is pre-filled:<${Code}>${envText}<//></li>
              <li><b>Delta API key.</b> Start with the Delta <a href="https://demo.delta.exchange" target="_blank" rel="noopener noreferrer">demo account</a> (DELTA_ENV=testnet). Under API Management create a key with <i>Read</i> + <i>Trading</i>, and whitelist the IP the worker printed.</li>
              <li><b>X API.</b> At <a href="https://developer.x.com" target="_blank" rel="noopener noreferrer">developer.x.com</a> create an app and copy its Bearer token. Reads are pay-per-use (about $0.005 per post), so two accounts posting ~30 times a day cost roughly $9/month.</li>
              <li><b>Optional:</b> an AI key for deeper reads of messy posts, and a Telegram bot (@BotFather) for instant alerts — put your chat id in Autopilot.</li>
              <li><b>Do not enable real-money orders yet.</b> This worker currently supports one configured user and one shared Delta credential pair; it is not safe for public multi-user live trading. Keep <code>LIVE_TRADING=false</code> until per-user encrypted credentials, isolated worker sessions, recovery controls, and independent release verification are complete.</li>
            </ol>
          </div>
        <//>
      </div>
      <div class="s5 stack">
        <${Panel} title="Your user id" icon="badge">
          <div class="panel-body col gap-8">
            <p class="small text2">The worker trades for this account (TRADE_USER_ID).</p>
            <div class="row gap-8"><input class="input mono" readonly value=${demo ? 'Sign in to see your id' : uid} onFocus=${(e) => e.currentTarget.select()} aria-label="User id" /><${Button} icon="content_copy" disabled=${demo || !uid} onClick=${() => copy(uid, 'User id copied')}>Copy<//></div>
          </div>
        <//>
        <${Panel} title="Safety model" icon="verified_user">
          <div class="panel-body col gap-8 small text2">
            <div class="row start gap-8"><${Icon} name="lock" class="gold" /><span>Real orders need <b>three</b> switches: Live mode here, <code>LIVE_TRADING=true</code> on the worker, and Delta keys with a whitelisted IP.</span></div>
            <div class="row start gap-8"><${Icon} name="shield" class="gold" /><span>Every order passes the risk engine: stop required, risk-based size, max leverage/notional/positions, no chasing, and a daily loss limit that trips the kill switch.</span></div>
            <div class="row start gap-8"><${Icon} name="history" class="gold" /><span>Posts older than your max age (e.g. after downtime) are analysed but never traded. Deleted or edited posts are not un-traded automatically — watch alerts.</span></div>
            <div class="row start gap-8"><${Icon} name="key" class="gold" /><span>Secrets live only in the worker’s <code>.env</code>. The website uses Supabase row-level security and never sees your Delta or X keys.</span></div>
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
