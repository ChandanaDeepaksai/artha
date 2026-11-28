#!/usr/bin/env node
// Artha Trade worker — run on an always-on server with a STATIC public IP (Delta requires
// IP whitelisting for trading keys).   node index.js   (Node 20+; no npm dependencies)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createDb } from './lib/db.js';
import { createDelta } from './lib/delta.js';
import { createX } from './lib/x.js';
import { createLlm } from './lib/llm.js';
import { createNotifier } from './lib/notify.js';
import { createBot, WORKER_VERSION } from './bot.js';

const here = dirname(fileURLToPath(import.meta.url));
const envFile = join(here, '.env');
if (existsSync(envFile)) {
  for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const env = process.env;
const need = ['SUPABASE_URL', 'TRADE_USER_ID'];
const missing = need.filter((k) => !env[k]);
const serviceKey = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY;
if (!serviceKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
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
const delta = createDelta({ env: env.DELTA_ENV === 'testnet' ? 'testnet' : 'prod', apiKey: env.DELTA_API_KEY, apiSecret: env.DELTA_API_SECRET });
const x = createX({ bearer: env.X_BEARER_TOKEN });
const llm = createLlm({ baseUrl: env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai', apiKey: env.LLM_API_KEY, model: env.LLM_MODEL });
const notify = createNotifier({ token: env.TELEGRAM_BOT_TOKEN });
const liveTrading = String(env.LIVE_TRADING || '').toLowerCase() === 'true';

const bot = createBot({ db, delta, x, llm, notify, userId: env.TRADE_USER_ID, liveTrading, pollSeconds: Math.max(2, Number(env.POLL_SECONDS) || 10), log, appUrl: env.APP_URL || '' });

async function main() {
  log.info(`Artha Trade worker ${WORKER_VERSION} · Delta ${delta.env} · live orders ${liveTrading ? 'ENABLED' : 'disabled'} · X ${x.configured ? 'on' : 'off'} · AI ${llm.configured ? llm.model : 'off'}`);
  try {
    const ip = await (await fetch('https://api.ipify.org')).text();
    log.info(`Public IP of this server: ${ip}  ← whitelist it for your Delta API key`);
  } catch { /* offline */ }
  await bot.start();
  let busy = false;
  const every = Math.max(1, Number(env.TICK_SECONDS) || 3) * 1000;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      await bot.tick();
    } catch (e) {
      log.error('tick failed:', e.message);
    } finally {
      busy = false;
    }
  }, every);
}

process.on('SIGINT', () => { log.info('stopping'); process.exit(0); });
process.on('SIGTERM', () => { log.info('stopping'); process.exit(0); });
process.on('unhandledRejection', (e) => log.error('unhandled', e && e.message ? e.message : e));
main().catch((e) => { log.error(e); process.exit(1); });
