// Delta Exchange request signing (HMAC-SHA256, hex) using Web Crypto — works in Node 20+ and browsers.
// prehash = method + timestamp + path + queryString(with leading '?') + body

export async function hmacHex(secret, message) {
  const enc = new TextEncoder();
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new Error('Web Crypto not available (use Node 20+)');
  const key = await subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function buildQuery(params) {
  if (!params) return '';
  const entries = Object.entries(params).filter(([, v]) => v != null && v !== '');
  if (!entries.length) return '';
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
}

export async function signRequest({ secret, method, path, query = '', body = '', timestamp }) {
  const ts = String(timestamp || Math.floor(Date.now() / 1000));
  const signature = await hmacHex(secret, `${method.toUpperCase()}${ts}${path}${query}${body}`);
  return { signature, timestamp: ts };
}
