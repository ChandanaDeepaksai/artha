#!/usr/bin/env node
// Artha Trade worker — run on an always-on server with a STATIC public IP (Delta requires
// IP whitelisting for trading keys).   node index.js   (Node 20+; no npm dependencies)
//
// Two modes:
//  * MULTI_USER=true (public service): every user connects their own Delta key on the Setup page;
//    keys are sealed by the website and opened here with TRADE_KEYS_PRIVATE_KEY. See supervisor.js.
//  * otherwise (legacy, private single account): TRADE_USER_ID + DELTA_API_KEY/SECRET from this file.
//    Never use this mode for other people's money.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { createDb } from './lib/db.js';
import { createDelta } from './lib/delta.js';
import { createX } from './lib/x.js';
import { createLlm } from './lib/llm.js';
import { createNotifier } from './lib/notify.js';
import { createBot, WORKER_VERSION } from './bot.js';
import { liveConfigFromEnv } from './limits.js';
import { createLease } from './lib/lease.js';
import { createResearch } from './lib/research.js';

const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
/** Secret from NAME or from the file at NAME_FILE (preferred: keeps PEM keys out of the environment). */
const secret = (name) => {
  if (env[`${name}_FILE`]) return readFileSync(env[`${name}_FILE`], 'utf8');
  return env[name] || '';
};
const multiUser = String(env.MULTI_USER || '').toLowerCase() === 'true';
const missing = ['SUPABASE_URL', ...(multiUser ? [] : ['TRADE_USER_ID'])].filter((k) => !env[k]);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
if (!serviceKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
if (multiUser && !secret('TRADE_KEYS_PRIVATE_KEY')) missing.push('TRADE_KEYS_PRIVATE_KEY (or TRADE_KEYS_PRIVATE_KEY_FILE)');
if (multiUser && env.DELTA_ENV !== 'testnet' && env.DELTA_ENV !== 'prod') missing.push('DELTA_ENV (exactly "testnet" or "prod")');
if (missing.length) {
  console.error(`Missing required settings: ${missing.join(', ')} (copy .env.example to .env)`);
  process.exit(1);
}
if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error('Node 20 or newer is required.');
  process.exit(1);
}

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = {
  info: (...a) => console.log(stamp(), ...a),
  warn: (...a) => console.warn(stamp(), 'WARN', ...a),
  error: (...a) => console.error(stamp(), 'ERROR', ...a),
};

const db = createDb({ url: env.SUPABASE_URL, key: serviceKey });
const x = createX({ bearer: env.X_BEARER_TOKEN });
const llm = createLlm({ baseUrl: env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: env.LLM_API_KEY, model: env.LLM_MODEL });
const notify = createNotifier({ token: env.TELEGRAM_BOT_TOKEN });
// Live orders: testnet needs LIVE_TRADING=true; real money (prod) also needs LIVE_TRADING_CONFIRM and
// starts in the canary stage (tiny caps) until the operator sets LIVE_STAGE=full. See limits.js.
const deltaEnvName = multiUser ? env.DELTA_ENV : (env.DELTA_ENV === 'testnet' ? 'testnet' : 'prod');
const liveConfig = liveConfigFromEnv(env, deltaEnvName);
const liveTrading = liveConfig.liveTrading;
const limits = liveConfig.limits;
const stage = liveConfig.stage;
const pollSeconds = Math.max(2, Number(env.POLL_SECONDS) || 10);
// Only one worker process may trade (see lib/lease.js and supabase/migrations/20261205_trade_worker_lease.sql).
const lease = createLease({ db, holder: `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`, host: hostname(), log });

// The Quant lab's monthly research run: one per server, on its own thread (see quant-thread.js).
const research = createResearch({ log });
// Strategy signals read the real market, also while orders go to Delta's demo exchange (its history is short and thin).
const signalDelta = deltaEnvName === 'prod' ? null : createDelta({ env: 'prod' });

// Dead-man switch: ping an external monitor (e.g. healthchecks.io) after healthy loops, at most once a
// minute. If pings stop, the monitor alerts you — even when this server is completely down.
let lastPing = 0;
async function healthPing() {
  if (!env.HEALTHCHECK_PING_URL || Date.now() - lastPing < 60000) return;
  lastPing = Date.now();
  try { await fetch(env.HEALTHCHECK_PING_URL, { method: 'GET', signal: AbortSignal.timeout(5000) }); } catch (e) { log.warn(`health ping failed: ${e.message}`); }
}

async function publicIp() {
  try { return (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) })).text()).trim(); } catch { return null; }
}

async function main() {
  const ip = await publicIp();
  let loop;
  if (multiUser) {
    const { createOpener } = await import('../public/trade/js/core/trade-vault.js');
    const { createSupervisor } = await import('./supervisor.js');
    const opener = await createOpener([secret('TRADE_KEYS_PRIVATE_KEY'), secret('TRADE_KEYS_PRIVATE_KEY_PREVIOUS')]);
    if (env.DELTA_API_KEY || env.DELTA_API_SECRET) log.warn('MULTI_USER=true ignores DELTA_API_KEY/DELTA_API_SECRET: every user connects their own key.');
    const allowlist = String(env.LIVE_USER_ALLOWLIST || '').split(',').map((s) => s.trim()).filter(Boolean);
    const supervisor = createSupervisor({
      db, opener, deltaEnv: env.DELTA_ENV, liveTrading, liveAllowlist: allowlist, stage,
      makeDelta: (o) => createDelta(o), publicDelta: createDelta({ env: env.DELTA_ENV }),
      x, llm, notify, llmBaseUrl: env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai', llmModel: env.LLM_MODEL,
      log, pollSeconds, appUrl: env.APP_URL || '', limits,
      maxSessions: Math.max(1, Number(env.MAX_SESSIONS) || 25), publicIp: ip, research, signalDelta,
    });
    log.info(`Artha Trade worker ${WORKER_VERSION} · MULTI-USER · Delta ${env.DELTA_ENV} · vault key ${opener.currentKid} · live orders ${liveTrading ? `ENABLED for ${allowlist.length} allow-listed user(s)` : 'disabled'} · stage ${stage} · caps ${JSON.stringify(limits)}`);
    loop = () => supervisor.tick();
  } else {
    const delta = createDelta({ env: deltaEnvName, apiKey: env.DELTA_API_KEY, apiSecret: env.DELTA_API_SECRET });
    const bot = createBot({ db, delta, x, llm, notify, userId: env.TRADE_USER_ID, liveTrading, pollSeconds, log, appUrl: env.APP_URL || '', limits, stage, publicIp: ip, research, signals: signalDelta });
    log.info(`Artha Trade worker ${WORKER_VERSION} · single account (private use only) · Delta ${delta.env} · live orders ${liveTrading ? 'ENABLED' : 'disabled'} · stage ${stage} · caps ${JSON.stringify(limits)} · X ${x.configured ? 'on' : 'off'} · AI ${llm.configured ? llm.model : 'off'}`);
    let started = false;
    loop = async () => {
      if (!started) { await bot.start(); started = true; }
      await bot.tick();
    };
  }
  if (String(env.LIVE_TRADING || '').toLowerCase() === 'true' && liveConfig.problems.length) {
    log.warn(`Live orders stay DISABLED: ${liveConfig.problems.join('; ')}`);
  }
  if (liveTrading && stage === 'canary') log.warn(`REAL MONEY · CANARY stage: one position, max $${limits.maxNotionalUsd} notional, ${limits.maxLeverage}x, ${limits.maxRiskPct}% risk, ${limits.maxDailyLossPct}% daily loss. Set LIVE_STAGE=full only after the canary review (docs/OPERATIONS_RUNBOOK.md).`);
  if (ip) log.info(`Public IP of this server: ${ip}  ← whitelist it for every Delta API key used here`);
  let busy = false;
  let pausedSince = 0;
  const every = Math.max(1, Number(env.TICK_SECONDS) || 3) * 1000;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      // No lease, no trading loop: another worker holds it, or the database can't be reached.
      if (!(await lease.renew())) {
        if (!pausedSince || Date.now() - pausedSince > 60000) {
          pausedSince = Date.now();
          log.warn(`Trading loop paused: this worker does not hold the trading lease${lease.lastError ? ` (${lease.lastError}${/claim_trade_worker_lease/.test(lease.lastError) ? ' — run supabase/migrations/20261205_trade_worker_lease.sql' : ''})` : ' (another worker is running)'}`);
        }
        return;
      }
      pausedSince = 0;
      await loop();
      await healthPing();
    } catch (e) {
      log.error('tick failed:', e.message);
    } finally {
      busy = false;
    }
  }, every);
}

const stop = async (signal) => {
  log.info(`stopping (${signal})`);
  await lease.release().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', () => { stop('SIGINT'); });
process.on('SIGTERM', () => { stop('SIGTERM'); });
process.on('unhandledRejection', (e) => log.error('unhandled', e && e.message ? e.message : e));
main().catch((e) => { log.error(e && e.message ? e.message : e); process.exit(1); });
