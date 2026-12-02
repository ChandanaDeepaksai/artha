#!/usr/bin/env node
// Generates the credential-vault key pair for MULTI_USER mode.
//
//   node worker/scripts/gen-vault-keys.js --out /etc/artha-trade/vault
//
// Writes private.pem (mode 0600) and public.pem into the directory and prints where each goes:
//   * public.pem  → TRADE_KEYS_PUBLIC_KEY on Vercel (the website can only ENCRYPT with it)
//   * private.pem → the worker only: TRADE_KEYS_PRIVATE_KEY_FILE=/etc/artha-trade/vault/private.pem
// Never commit, email or paste the private key anywhere else. Losing it means every user must
// reconnect their Delta key; leaking it (together with a database copy) exposes users' keys.
// Rotation: generate a new pair, move the old private key path to TRADE_KEYS_PRIVATE_KEY_PREVIOUS_FILE,
// deploy the new public key to Vercel; the worker re-seals stored keys with the new key automatically.
import { mkdirSync, writeFileSync, chmodSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateVaultKeys } from '../../public/trade/js/core/trade-vault.js';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const out = outIdx >= 0 ? resolve(args[outIdx + 1] || '') : null;
if (!out) {
  console.error('Usage: node worker/scripts/gen-vault-keys.js --out <directory>   (the private key is written to a 0600 file, never printed)');
  process.exit(2);
}
if (existsSync(join(out, 'private.pem'))) {
  console.error(`${join(out, 'private.pem')} already exists. Move it away first (or use it as TRADE_KEYS_PRIVATE_KEY_PREVIOUS_FILE when rotating).`);
  process.exit(1);
}
mkdirSync(out, { recursive: true, mode: 0o700 });
const { kid, publicKeyPem, privateKeyPem } = await generateVaultKeys();
writeFileSync(join(out, 'private.pem'), privateKeyPem, { mode: 0o600 });
chmodSync(join(out, 'private.pem'), 0o600);
writeFileSync(join(out, 'public.pem'), publicKeyPem, { mode: 0o644 });
console.log(`Vault key ${kid} written to ${out}

1) Worker (.env on the trading server, never anywhere else):
   MULTI_USER=true
   TRADE_KEYS_PRIVATE_KEY_FILE=${join(out, 'private.pem')}

2) Vercel → Project → Settings → Environment Variables:
   TRADE_KEYS_PUBLIC_KEY = (contents of ${join(out, 'public.pem')}; newlines may be written as \\n)

Single line for Vercel:
${publicKeyPem.trim().replace(/\n/g, '\\n')}
`);
