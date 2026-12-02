// Artha — Cloudflare Email Worker for email capture.
//
// Email Routing hands every message sent to u-<token>@<your capture domain> to this worker (catch-all
// rule → "Send to a Worker"). The worker relays the raw MIME to Artha's /api/ingest?source=email with a
// shared secret; Artha finds the bank alert in it and records the transaction. Message bodies are never
// logged here. Self-contained (no imports, no npm packages), so `npx wrangler deploy` needs no build step.
//
// Bindings (see wrangler.toml.example):
//   ARTHA_INGEST_URL     var     https://<your-site>/api/ingest (?source=email is added when missing)
//   EMAIL_INGEST_SECRET  secret  same value as EMAIL_INGEST_SECRET in Vercel (`wrangler secret put …`)
//   RETRY_DELAY_MS       var     optional, delay before the single retry (default 1000)
//
// Outcomes: a thrown error is a temporary SMTP failure (the sending server — e.g. Gmail — retries later);
// message.setReject() is a permanent bounce.

const MAX_RAW_BYTES = 1048576; // bank alerts are a few KB; anything over 1 MiB is not one
const TOKEN_LOCAL_RE = /^u-([a-z0-9]{16,64})(?:\+[^@]*)?$/; // same rule as emailTokenFromRecipient()
const ADDR_RE = /[^\s<>()",;:@[\]\\]{1,128}@[a-z0-9.-]+/i;

/** Recipient addresses in a header-style value; quoted display names and (comments) are skipped. */
function recipients(value) {
  const s = String(value == null ? '' : value).slice(0, 20000);
  const out = [];
  let angle = null;
  let text = '';
  const flush = () => {
    const a = String(angle != null ? angle : (ADDR_RE.exec(text.slice(0, 1000)) || [''])[0]).trim().toLowerCase();
    if (/^[^\s@]{1,128}@[a-z0-9.-]+$/.test(a)) out.push(a);
    angle = null;
    text = '';
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') { if (s[i] === '\\') i++; i++; }
      text += ' ';
    } else if (c === '(') {
      let depth = 1;
      i++;
      while (i < s.length && depth > 0) { if (s[i] === '\\') i++; else if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++; }
      i--;
      text += ' ';
    } else if (c === '<') {
      const end = s.indexOf('>', i + 1);
      if (end < 0) { text += ' '; continue; }
      angle = s.slice(i + 1, end);
      i = end;
    } else if (c === ',') flush();
    else text += c;
  }
  flush();
  return out;
}

/**
 * Recipient (message.to, or a header-style list) → the lowercase capture token of the first
 * 'u-<token>@…' address (token: 16–64 chars of [a-z0-9], '+tag' allowed), or null.
 */
export function tokenFrom(to) {
  try {
    for (const addr of recipients(to)) {
      const m = TOKEN_LOCAL_RE.exec(addr.slice(0, addr.lastIndexOf('@')));
      if (m) return m[1];
    }
  } catch (e) { /* fall through */ }
  return null;
}

/** ARTHA_INGEST_URL → absolute http(s) URL with ?source=email, or null when missing / invalid. */
export function ingestUrl(base) {
  const s = String(base == null ? '' : base).trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!u.searchParams.has('source')) u.searchParams.set('source', 'email');
  return u.toString();
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** POST once more after a network error or a 5xx. Resolves with the last response; rejects if both attempts threw. */
async function deliver(url, body, headers, retryDelayMs) {
  for (let attempt = 1; ; attempt++) {
    try {
      const init = { method: 'POST', headers, body };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') init.signal = AbortSignal.timeout(25000);
      const res = await fetch(url, init);
      if (res.status < 500 || attempt >= 2) return res;
    } catch (e) {
      if (attempt >= 2) throw e;
    }
    if (retryDelayMs > 0) await sleep(retryDelayMs);
  }
}

const errText = (e) => String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200);

export default {
  async email(message, env) {
    const cfg = env || {};
    if (Number(message.rawSize) > MAX_RAW_BYTES) {
      message.setReject('Message too large for Artha email capture');
      return;
    }
    if (!tokenFrom(message.to)) {
      message.setReject('No such Artha address');
      return;
    }
    const url = ingestUrl(cfg.ARTHA_INGEST_URL);
    const secret = String(cfg.EMAIL_INGEST_SECRET || '');
    if (!url || !secret) {
      console.error('[artha-email] not configured: set ARTHA_INGEST_URL (wrangler.toml [vars]) and EMAIL_INGEST_SECRET (npx wrangler secret put EMAIL_INGEST_SECRET)');
      throw new Error('Artha email capture is not configured'); // temporary failure: delivered once fixed
    }

    const buf = await new Response(message.raw).arrayBuffer();
    if (buf.byteLength > MAX_RAW_BYTES) {
      message.setReject('Message too large for Artha email capture');
      return;
    }
    const raw = new TextDecoder('utf-8').decode(buf);
    const headers = {
      'content-type': 'text/plain; charset=utf-8',
      'x-artha-format': 'rfc822',
      'x-artha-email-secret': secret,
      'x-artha-recipient': String(message.to || ''),
      'x-artha-envelope-from': String(message.from || ''),
    };
    const delay = Number.isFinite(Number(cfg.RETRY_DELAY_MS)) && cfg.RETRY_DELAY_MS !== '' ? Math.max(0, Number(cfg.RETRY_DELAY_MS)) : 1000;

    let res;
    try {
      res = await deliver(url, raw, headers, delay);
    } catch (e) {
      console.error(`[artha-email] could not reach Artha: ${errText(e)}`);
      throw new Error('Artha is unreachable'); // temporary failure: the sender retries later
    }
    if (res.status === 401 || res.status === 403) {
      console.error(`[artha-email] Artha rejected the shared secret (HTTP ${res.status}): set the same EMAIL_INGEST_SECRET in Cloudflare (npx wrangler secret put EMAIL_INGEST_SECRET) and in Vercel, then redeploy Vercel`);
      throw new Error('Artha rejected the email secret'); // temporary failure: delivered once the secret is fixed
    }
    if (res.status === 404 || res.status === 410) {
      message.setReject('This Artha address is not active'); // unknown or rotated token: bounce so the sender notices
      return;
    }
    if (res.status >= 500) {
      console.error(`[artha-email] Artha error HTTP ${res.status}`);
      throw new Error(`Artha error HTTP ${res.status}`); // temporary failure
    }
    if (res.status >= 400) console.error(`[artha-email] Artha did not accept the email (HTTP ${res.status})`);
  },
};
