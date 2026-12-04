// Envelope encryption for users' exchange API credentials ("sealed boxes").
//
// The user's browser seals their Delta key + secret with the vault PUBLIC key (served by
// /api/trade-keys), so the website's servers never see the plaintext: they only store the box.
// Only the trading worker holds the PRIVATE key (TRADE_KEYS_PRIVATE_KEY, plus
// TRADE_KEYS_PRIVATE_KEY_PREVIOUS while rotating). A database leak or a compromised website
// deployment therefore reveals no stored exchange credentials. (A compromised website could still
// serve tampered JavaScript to future visitors — the same trust every web app places in its host.)
//
// Format v1: RSA-OAEP with SHA-256 wraps a random AES-256-GCM data key. The AES-GCM additional data
// binds each ciphertext to its user id and exchange environment, so a sealed box copied onto another
// user's row (or switched from testnet to prod) fails to open. Uses WebCrypto only (Node 20+, browsers).

export const VAULT_ALG = 'RSA-OAEP-256+A256GCM';
const RSA = { name: 'RSA-OAEP', hash: 'SHA-256' };
const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export class VaultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'VaultError';
    this.code = 'vault_error';
  }
}

function subtle() {
  const c = globalThis.crypto;
  if (!c || !c.subtle) throw new VaultError('WebCrypto is not available here (Node 20 or newer is required)');
  return c.subtle;
}
const b64 = (bytes) => {
  const u = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
};
const unb64 = (str) => {
  const s = atob(String(str || ''));
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
};

/** Accepts PEM text with real or escaped ("\n") newlines, as environment variables often store it. */
function pemToDer(pem, label) {
  const text = String(pem || '').replace(/\\n/g, '\n');
  const m = new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`).exec(text);
  if (!m) throw new VaultError(`Expected a PEM-encoded ${label.toLowerCase()}`);
  return unb64(m[1].replace(/\s+/g, ''));
}
const derToPem = (der, label) => `-----BEGIN ${label}-----\n${b64(der).match(/.{1,64}/g).join('\n')}\n-----END ${label}-----\n`;

export const credentialAad = (userId, env) => `artha-trade-credentials:v1:${userId}:${env}`;

export async function importPublicKey(pem) {
  return subtle().importKey('spki', pemToDer(pem, 'PUBLIC KEY'), RSA, true, ['encrypt']);
}
async function importPrivateKey(pem) {
  return subtle().importKey('pkcs8', pemToDer(pem, 'PRIVATE KEY'), RSA, true, ['decrypt']);
}
/** Key id: first 16 hex chars of SHA-256 over the public key (SPKI DER). */
export async function keyIdOf(publicKey) {
  const spki = await subtle().exportKey('spki', publicKey);
  const digest = new Uint8Array(await subtle().digest('SHA-256', spki));
  return [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
async function publicFromPrivate(privateKey) {
  const jwk = await subtle().exportKey('jwk', privateKey);
  return subtle().importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RSA-OAEP-256', ext: true }, RSA, true, ['encrypt']);
}

async function sealWith(publicKey, kid, { apiKey, apiSecret, xBearer, llmApiKey, telegramBotToken }, { userId, env }) {
  if (!userId || !env) throw new VaultError('A user id and exchange environment are required to seal credentials');
  const dataKey = await subtle().generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const raw = await subtle().exportKey('raw', dataKey);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const payload = { k: apiKey, s: apiSecret };
  if (xBearer) payload.x = xBearer;
  if (llmApiKey) payload.l = llmApiKey;
  if (telegramBotToken) payload.t = telegramBotToken;
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: utf8.encode(credentialAad(userId, env)) }, dataKey, utf8.encode(JSON.stringify(payload)));
  const wk = await subtle().encrypt({ name: 'RSA-OAEP' }, publicKey, raw);
  return { v: 1, alg: VAULT_ALG, kid, wk: b64(wk), iv: b64(iv), ct: b64(ct) };
}

/** Seal { apiKey, apiSecret } for one user + environment with a PEM public key (website side). */
export async function sealCredentials(creds, publicKeyPem, binding) {
  const publicKey = await importPublicKey(publicKeyPem);
  return sealWith(publicKey, await keyIdOf(publicKey), creds, binding);
}

/**
 * Worker side: load one or more private keys (current first, then previous ones during rotation).
 * Returns { currentKid, kids, open(sealed, binding), reseal(creds, binding) }.
 */
export async function createOpener(privateKeyPems) {
  const keys = new Map();
  let currentKid = null;
  for (const pem of (privateKeyPems || []).filter((p) => p && String(p).trim())) {
    const privateKey = await importPrivateKey(pem);
    const publicKey = await publicFromPrivate(privateKey);
    const kid = await keyIdOf(publicKey);
    if (!currentKid) currentKid = kid;
    keys.set(kid, { privateKey, publicKey });
  }
  if (!keys.size) throw new VaultError('TRADE_KEYS_PRIVATE_KEY is not set on the worker');
  return {
    currentKid,
    kids: [...keys.keys()],
    async open(sealed, { userId, env, keyLast4: expectLast4 = null }) {
      if (!sealed || typeof sealed !== 'object' || sealed.v !== 1 || sealed.alg !== VAULT_ALG) throw new VaultError('Unsupported or missing credential format');
      const entry = keys.get(sealed.kid);
      if (!entry) throw new VaultError(`This worker has no private key for credential key id ${sealed.kid}; reconnect the API key or restore the previous vault key`);
      let plain;
      try {
        const raw = await subtle().decrypt({ name: 'RSA-OAEP' }, entry.privateKey, unb64(sealed.wk));
        const dataKey = await subtle().importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
        plain = await subtle().decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv), additionalData: utf8.encode(credentialAad(userId, env)) }, dataKey, unb64(sealed.ct));
      } catch {
        throw new VaultError('The stored API key could not be decrypted (tampered, copied from another user or environment, or sealed with another key)');
      }
      let obj;
      try { obj = JSON.parse(fromUtf8.decode(plain)); } catch { obj = null; }
      if (!obj || typeof obj.k !== 'string' || typeof obj.s !== 'string' || !obj.k || !obj.s) throw new VaultError('The stored API key payload is invalid');
      if (expectLast4 != null && obj.k.slice(-4) !== expectLast4) throw new VaultError('The stored API key does not match its recorded last four characters; reconnect it');
      const out = { apiKey: obj.k, apiSecret: obj.s };
      if (typeof obj.x === 'string' && obj.x) out.xBearer = obj.x;
      if (typeof obj.l === 'string' && obj.l) out.llmApiKey = obj.l;
      if (typeof obj.t === 'string' && obj.t) out.telegramBotToken = obj.t;
      return out;
    },
    /** Re-seal with the current key (used to migrate credentials after a key rotation). */
    async reseal(creds, binding) {
      const entry = keys.get(currentKid);
      return sealWith(entry.publicKey, currentKid, creds, binding);
    },
    async currentPublicKeyPem() {
      return derToPem(await subtle().exportKey('spki', keys.get(currentKid).publicKey), 'PUBLIC KEY');
    },
  };
}

/** Generate a vault key pair (PEM). 3072-bit by default; tests may pass 2048 for speed. */
export async function generateVaultKeys({ modulusLength = 3072 } = {}) {
  const pair = await subtle().generateKey({ ...RSA, modulusLength, publicExponent: new Uint8Array([1, 0, 1]) }, true, ['encrypt', 'decrypt']);
  return {
    kid: await keyIdOf(pair.publicKey),
    publicKeyPem: derToPem(await subtle().exportKey('spki', pair.publicKey), 'PUBLIC KEY'),
    privateKeyPem: derToPem(await subtle().exportKey('pkcs8', pair.privateKey), 'PRIVATE KEY'),
  };
}

const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/**
 * Structural check of a sealed box submitted by a browser (the server cannot decrypt it). The worker
 * still verifies the contents, the user binding and the key itself before anything is used.
 */
export function validateSealedBox(sealed, expectedKid) {
  if (!sealed || typeof sealed !== 'object' || Array.isArray(sealed)) return 'The encrypted key is missing.';
  if (sealed.v !== 1 || sealed.alg !== VAULT_ALG) return 'Unsupported encrypted key format; reload the page and try again.';
  if (sealed.kid !== expectedKid) return 'The site’s encryption key changed; reload the page and try again.';
  const ok = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max && B64.test(v);
  if (!ok(sealed.iv, 16, 16) || !ok(sealed.wk, 300, 1100) || !ok(sealed.ct, 24, 2400)) return 'The encrypted key is malformed; reload the page and try again.';
  if (Object.keys(sealed).some((k) => !['v', 'alg', 'kid', 'wk', 'iv', 'ct'].includes(k))) return 'The encrypted key has unexpected fields.';
  return null;
}

/** Never show more than the last four characters of an API key. */
export const keyLast4 = (apiKey) => String(apiKey || '').slice(-4);

/** Validate a credential submission (Delta required; X, AI and Telegram optional). Returns { ok, error?, value? }. Never echoes secrets. */
export function validateCredentialInput({ env, api_key: apiKey, api_secret: apiSecret, x_bearer: xBearer, llm_api_key: llmApiKey, telegram_bot_token: telegramBotToken } = {}) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  const secret = typeof apiSecret === 'string' ? apiSecret.trim() : '';
  if (env !== 'testnet' && env !== 'prod') return { ok: false, error: 'Choose the Delta environment: testnet (demo) or prod (real money).' };
  if (!/^[\x21-\x7e]{8,256}$/.test(key)) return { ok: false, error: 'The API key looks wrong — paste the key exactly as Delta shows it.' };
  if (!/^[\x21-\x7e]{16,512}$/.test(secret)) return { ok: false, error: 'The API secret looks wrong — paste the secret exactly as Delta shows it.' };
  if (key === secret) return { ok: false, error: 'The API key and secret must be different.' };
  const value = { env, apiKey: key, apiSecret: secret };
  const optional = [
    ['xBearer', xBearer, 'The X (Twitter) bearer token looks wrong — paste it without spaces, or leave it blank.'],
    ['llmApiKey', llmApiKey, 'The AI API key looks wrong — paste it without spaces, or leave it blank.'],
    ['telegramBotToken', telegramBotToken, 'The Telegram bot token looks wrong — paste it without spaces, or leave it blank.'],
  ];
  for (const [field, raw, err] of optional) {
    const v = typeof raw === 'string' ? raw.trim() : '';
    if (!v) continue;
    if (!/^[\x21-\x7e]{8,512}$/.test(v)) return { ok: false, error: err };
    value[field] = v;
  }
  return { ok: true, value };
}
