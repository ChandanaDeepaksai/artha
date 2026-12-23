// Text helpers shared by Artha Jobs: cleaning, company names, links and small number / date formatting. Pure.

export const arr = (v) => (Array.isArray(v) ? v : []);
export const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
export const uniq = (list) => [...new Set(list)];
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One trimmed line of at most `max` characters. */
export function line(v, max = 200) {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202f\u2060\ufeff]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max).trim();
}

/** Multi-line text: tidy line endings, no invisible characters, at most one blank line in a row. */
export function block(v, max = 20000) {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u200b-\u200f\u2060\ufeff\u00ad]/g, '').replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

/** Lower-case words only: for comparing names and sentences whatever their punctuation. */
export const norm = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9+#]+/g, ' ').trim();

/** A short stable id (not for security). */
export function hash(s) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (const ch of String(s)) {
    const c = ch.codePointAt(0);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// ------------------------------------------------------------------ companies
const LEGAL = /\b(?:private|pvt|limited|ltd|llp|llc|inc|incorporated|corp|corporation|co|company|gmbh|ag|sa|sas|bv|plc|pte|pty|srl|opc)\b/g;
const SOFT = /\b(?:technologies|technology|tech|solutions|services|software|systems|labs|lab|group|global|india|international|consulting|consultancy|consultants|digital|studio|studios|the)\b/g;

/** "Nimbus Analytics Pvt. Ltd." → "nimbus analytics" (legal endings dropped). */
const KEYS = new Map(); // hundreds of jobs are compared with thousands of contacts and applications
export function companyKey(name) {
  const raw = String(name || '');
  if (KEYS.has(raw)) return KEYS.get(raw);
  const k = norm(raw.replace(/\((?:[^)]*)\)/g, ' ').replace(/\./g, '')).replace(LEGAL, ' ').replace(/\s+/g, ' ').trim() || norm(raw);
  if (KEYS.size > 8000) KEYS.clear();
  KEYS.set(raw, k);
  return k;
}

/** Same employer? "Hitachi Digital" = "Hitachi Digital Services Pvt Ltd", but "Tata Motors" ≠ "Tata Steel". */
export function sameCompany(a, b) {
  const x = companyKey(a);
  const y = companyKey(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const core = (k) => k.replace(SOFT, ' ').replace(/\s+/g, ' ').trim();
  const cx = core(x);
  const cy = core(y);
  if (cx && cx === cy) return true;
  // One name is the other plus only generic words ("hitachi" vs "hitachi digital services" stays different: "digital" is generic too).
  const [s, l] = x.length <= y.length ? [x, y] : [y, x];
  return s.length >= 5 && s.includes(' ') && l.startsWith(`${s} `);
}

// ------------------------------------------------------------------ links and contacts
const EMAIL_RE = /[a-z0-9][a-z0-9._%+-]{0,63}@(?:[a-z0-9-]+\.)+[a-z]{2,24}/gi;
/** Email addresses in a text, lower-cased; "hr [at] acme (dot) com" is understood. */
export function emailsIn(text) {
  const t = String(text || '')
    .replace(/\s*[[({]\s*(?:at|@)\s*[\])}]\s*/gi, '@').replace(/\s*[[({]\s*(?:dot|\.)\s*[\])}]\s*/gi, '.')
    .replace(/([a-z0-9])\s+@\s*([a-z0-9-]+\.[a-z])/gi, '$1@$2');
  return uniq([...t.matchAll(EMAIL_RE)].map((m) => m[0].toLowerCase().replace(/\.$/, ''))).filter((e) => !/\.(?:png|jpe?g|gif|svg|webp)$/.test(e));
}

export const FREE_MAIL = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'yahoo.co.in', 'ymail.com', 'outlook.com', 'outlook.in', 'hotmail.com', 'live.com', 'msn.com', 'rediffmail.com', 'rediff.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'zohomail.in', 'zohomail.com', 'mail.com', 'gmx.com']);
export const emailDomain = (e) => String(e || '').split('@')[1]?.toLowerCase() || '';
export const isFreeMail = (e) => FREE_MAIL.has(emailDomain(e));

/** Links in a text, without trailing punctuation. */
export function linksIn(text) {
  return uniq([...String(text || '').matchAll(/\bhttps?:\/\/[^\s<>"'`]+/gi)].map((m) => m[0].replace(/[)\].,;:!?*]+$/, '')));
}

/** Indian and international phone numbers as typed (10+ digits). */
export function phonesIn(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/(?:\+?\d[\d\s().-]{8,17}\d)/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 10 || digits.length > 13 || /^(?:19|20)\d{2}(?:19|20)\d{2}/.test(digits)) continue;
    if (/^\d{4}\s*[-–]\s*\d{4}/.test(m[0])) continue; // "2021 - 2025"
    out.push(m[0].trim());
  }
  return uniq(out);
}

/** LinkedIn job id from any LinkedIn job link ("/comm/jobs/view/123?…", "?currentJobId=123"), or null. */
export function linkedinJobId(url) {
  const s = String(url || '').replace(/&amp;/g, '&');
  if (!/linkedin\.com/i.test(s)) return null;
  const m = /\/jobs\/view\/(?:[^/?#]*?-)?(\d{6,})/i.exec(s) || /[?&](?:currentJobId|jobId)=(\d{6,})/i.exec(s);
  return m ? m[1] : null;
}
export const linkedinJobUrl = (id) => `https://www.linkedin.com/jobs/view/${id}/`;

/** Tracking-free link (LinkedIn job links become the plain job page). */
export function cleanUrl(url) {
  const s = String(url || '').trim().replace(/&amp;/g, '&');
  if (!/^https?:\/\//i.test(s)) return '';
  const id = linkedinJobId(s);
  if (id) return linkedinJobUrl(id);
  try {
    const u = new URL(s);
    for (const k of [...u.searchParams.keys()]) if (/^(?:utm_|trk|tracking|refid|lipi|midtoken|midsig|eid|otptoken|gclid|fbclid|mc_|li_)/i.test(k)) u.searchParams.delete(k);
    return u.href.slice(0, 1000);
  } catch { return ''; }
}

// ------------------------------------------------------------------ sentences
const STOP = new Set('a an and are as at be by for from has have in into is it its of on or our that the their this to was we were will with you your'.split(' '));
export const words = (s) => norm(s).split(' ').filter((w) => w && !STOP.has(w));

/** 0–1: how much of the shorter phrase's words are in the other one. */
export function overlap(a, b) {
  const x = new Set(words(a));
  const y = new Set(words(b));
  if (!x.size || !y.size) return 0;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

/** "Python, SQL and Airflow" */
export function listOf(items, max = 6) {
  const l = items.slice(0, max);
  if (l.length <= 1) return l[0] || '';
  return `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`;
}

export const cut = (s, n) => { const t = String(s || ''); return t.length <= n ? t : `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…`; };
