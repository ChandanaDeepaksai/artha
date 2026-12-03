#!/usr/bin/env node
// Testnet-only API conformance run. It places and cancels 1-contract BTCUSD orders on Delta's DEMO
// exchange with your testnet key, to verify the exchange behaviours ARTHA's live-trading safety logic
// relies on but that cannot be checked from public endpoints (worker/lib/conformance.js lists them).
// It refuses to run unless DELTA_ENV=testnet, and it leaves the demo account flat when it finishes.
//
//   cd worker && DELTA_ENV=testnet node scripts/testnet-conformance.js
//
// Uses CONFORMANCE_DELTA_API_KEY / CONFORMANCE_DELTA_API_SECRET (falls back to DELTA_API_KEY /
// DELTA_API_SECRET): a TESTNET key with Read + Trading permission, whitelisted for this server's IP.
// The demo account must not hold a BTCUSD position or open BTCUSD orders. Exit code 0 = no failures.
// Run it before the testnet canary (docs/OPERATIONS_RUNBOOK.md §7) and after any Delta API change.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createDelta } from '../lib/delta.js';
import { runConformance } from '../lib/conformance.js';

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const envFile = join(here, '..', '.env');
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#') && process.env[m[1]] == null) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  const env = process.env;
  if (env.DELTA_ENV !== 'testnet') {
    console.error('Refusing to run: this script places real orders and only runs with DELTA_ENV=testnet (Delta demo account).');
    process.exit(2);
  }
  const apiKey = env.CONFORMANCE_DELTA_API_KEY || env.DELTA_API_KEY;
  const apiSecret = env.CONFORMANCE_DELTA_API_SECRET || env.DELTA_API_SECRET;
  if (!apiKey || !apiSecret) { console.error('Set CONFORMANCE_DELTA_API_KEY and CONFORMANCE_DELTA_API_SECRET (a testnet key with Read + Trading permission).'); process.exit(2); }
  const delta = createDelta({ env: 'testnet', apiKey, apiSecret });
  console.log('ARTHA testnet conformance · Delta testnet (demo money) · 1-contract BTCUSD orders\n');
  const { ok, checks } = await runConformance({ delta, log: { info: (line) => console.log(line) } });
  const failed = checks.filter((c) => c.status === 'fail');
  console.log(`\n${ok ? 'No failures: Delta behaves the way ARTHA\'s safety logic expects.' : `${failed.length} FAILURE(S) — do not enable live trading until each is understood and fixed:\n${failed.map((c) => `  - ${c.name}: ${c.detail}`).join('\n')}`}`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main().catch((e) => { console.error(e.message); process.exit(1); });
