#!/usr/bin/env node
// Read-only pre-launch checks against Delta Exchange with YOUR OWN key. It never sends, changes or
// cancels an order: the client is wrapped so POST/PUT/DELETE throw before reaching the network.
//
//   cd worker && node preflight.js
//
// Uses DELTA_ENV and PREFLIGHT_DELTA_API_KEY / PREFLIGHT_DELTA_API_SECRET (falls back to
// DELTA_API_KEY / DELTA_API_SECRET). Run it from the trading server, so the IP whitelist is tested too.
// It verifies the exchange behaviours the live-trading safety logic depends on: the USD wallet row,
// position/order response shapes, how "order not found" is reported for client order ids (close
// intents and unknown entries are released based on it), fill pagination and product metadata.
// Exit code 0 = no failures. Run it on testnet first, then on prod. Delta requires a key with Trading
// permission for orders, positions and wallet reads (a read-only key fails those checks); preflight
// itself still never sends a write.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createDelta } from './lib/delta.js';
import { runPreflight } from './lib/preflight-checks.js';

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const envFile = join(here, '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const env = process.env;
  if (env.DELTA_ENV !== 'testnet' && env.DELTA_ENV !== 'prod') { console.error('Set DELTA_ENV to "testnet" or "prod".'); process.exit(2); }
  const apiKey = env.PREFLIGHT_DELTA_API_KEY || env.DELTA_API_KEY;
  const apiSecret = env.PREFLIGHT_DELTA_API_SECRET || env.DELTA_API_SECRET;
  if (!apiKey || !apiSecret) { console.error('Set PREFLIGHT_DELTA_API_KEY and PREFLIGHT_DELTA_API_SECRET (a key with Read + Trading permission; preflight never sends a write).'); process.exit(2); }
  let ip = null;
  try { ip = (await (await fetch('https://api.ipify.org', { signal: AbortSignal.timeout(5000) })).text()).trim(); } catch { /* offline */ }
  const delta = createDelta({ env: env.DELTA_ENV, apiKey, apiSecret });
  console.log(`ARTHA preflight · Delta ${env.DELTA_ENV} · read-only${String(env.LIVE_TRADING).toLowerCase() === 'true' ? ' · WARNING: LIVE_TRADING=true in this environment' : ''}\n`);
  const { ok, checks } = await runPreflight({ delta, ip });
  for (const c of checks) console.log(`${c.status.toUpperCase().padEnd(4)}  ${c.name}: ${c.detail}`);
  console.log(`\n${ok ? 'No failures.' : 'FAILURES found — do not enable live trading until they are resolved.'}`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message); process.exit(1); });
