// Pure helpers for the Trade Setup page: service status classification (with optional add-ons)
// and local worker .env generation from user-entered API keys.

const OPTIONAL_UNSET_RE = /\bnot set\b|\bnot configured\b|\boptional\b|no x accounts|no telegram|not used|paused/i;

function relAge(iso, nowMs) {
  if (!iso) return '—';
  const s = Math.max(0, Math.round((nowMs - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Classify a Setup service into 'ok' | 'bad' | 'idle' | 'opt', treating unset optional add-ons calmly. */
export function classifyServiceStatus(key, { demo = false, online = false, wstate = null, tests = null, optional = false, nowMs = Date.now() } = {}) {
  const w = wstate || {};
  const st = w.statuses || {};
  if (key === 'worker') {
    if (demo) return { state: 'ok', message: 'Demo engine running in your browser' };
    if (online) return { state: 'ok', message: `Online · ${relAge(w.heartbeat_at, nowMs)} ago · ${w.mode} mode` };
    return { state: 'bad', message: w.heartbeat_at ? `Last seen ${relAge(w.heartbeat_at, nowMs)} ago — check server` : 'Not connected yet' };
  }
  const t = tests && tests[key];
  if (t) {
    if (t === 'ok') return { state: 'ok', message: 'Test passed' };
    if (t === 'not configured' || t === 'demo') {
      return {
        state: optional ? 'opt' : 'idle',
        message: optional ? 'Optional — not connected' : (key === 'delta' ? 'Add your Delta API key below' : t),
      };
    }
    return { state: 'bad', message: t };
  }
  const x = st[key];
  if (!x) {
    return {
      state: optional ? 'opt' : 'idle',
      message: demo ? 'Not used in demo' : (optional ? 'Optional — not connected' : (key === 'delta' ? 'Add your Delta API key below' : 'Waiting for report')),
    };
  }
  if (x.ok === true) return { state: 'ok', message: x.message || 'Connected' };
  const msg = String(x.message || '');
  if (optional && (x.ok == null || OPTIONAL_UNSET_RE.test(msg))) {
    return { state: 'opt', message: /\bnot set\b|\bnot configured\b/i.test(msg) ? 'Optional — not connected' : (msg || 'Optional — not connected') };
  }
  if (x.ok == null) return { state: 'idle', message: msg || 'Waiting for report' };
  return { state: 'bad', message: msg || 'Check connection' };
}

/** Generate a minimal local worker .env from user-entered API keys (blank optional keys omitted). */
export function buildWorkerEnv({ uid = '', env = 'testnet', apiKey = '', apiSecret = '', xBearer = '', llmApiKey = '', telegramBotToken = '' } = {}) {
  const clean = (v) => String(v || '').trim().replace(/[\r\n]+/g, '');
  const lines = [
    '# Paste into ~/artha/worker/.env — never commit or share this file.',
    'SUPABASE_URL=https://YOUR-PROJECT.supabase.co',
    'SUPABASE_SERVICE_ROLE_KEY=your-service-role-key',
    `TRADE_USER_ID=${uid && uid !== 'demo' ? clean(uid) : '<your user id>'}`,
    '',
    `DELTA_ENV=${env === 'prod' ? 'prod' : 'testnet'}`,
    `DELTA_API_KEY=${clean(apiKey)}`,
    `DELTA_API_SECRET=${clean(apiSecret)}`,
    'LIVE_TRADING=false           # keep false until docs/OPERATIONS_RUNBOOK.md is done',
  ];
  if (env === 'prod') {
    lines.push('# LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK');
    lines.push('# LIVE_STAGE=canary');
  }
  const opt = [];
  if (clean(xBearer)) opt.push(`X_BEARER_TOKEN=${clean(xBearer)}`);
  if (clean(llmApiKey)) opt.push(`LLM_API_KEY=${clean(llmApiKey)}`);
  if (clean(telegramBotToken)) opt.push(`TELEGRAM_BOT_TOKEN=${clean(telegramBotToken)}`);
  lines.push('');
  if (opt.length) {
    lines.push('# Optional APIs');
    lines.push(...opt);
  } else {
    lines.push('# Optional APIs (X, AI, Telegram) omitted — not required for trading');
  }
  return lines.join('\n');
}
