// Hiring posts from outside your network. LinkedIn doesn't send you the posts in its feed, but Google notices many public
// ones, and a free Google Alert (site:linkedin.com/posts hiring "Data Engineer" Pune) emails them to you. This reads that
// email: the title, the few lines Google shows and the link. Artha never opens the post itself. Pure.
import { block, line, uniq, plural } from './text.js';
import { parseJob, plainText } from './jobpost.js';
import { decode, htmlTokens } from './linkedin.js';

export const ALERT_SENDER = 'googlealerts-noreply@google.com';
const POST = /^https:\/\/(?:[a-z]{2,3}\.|www\.)?linkedin\.com\/(?:posts|feed\/update)\/[^\s?#]+/i;

/** Where a link in the email leads ("https://www.google.com/url?…&url=https://…"), when it's a LinkedIn post. */
function postUrl(href) {
  let to = decode(href);
  if (/^https:\/\/www\.google\.[a-z.]{2,6}\/url\?/i.test(to)) { const q = new URLSearchParams(to.slice(to.indexOf('?') + 1)); to = q.get('url') || q.get('q') || ''; }
  const m = POST.exec(to);
  return m ? m[0] : '';
}
const END = /^(?:unsubscribe from|create another|see more results|edit this alert|you have received this|receive this alert|sign in to manage|flag as irrelevant)/i;

/** The text part: a title, a source and a few lines, then the link in angle brackets. */
function fromText(text) {
  const out = [];
  let lines = [];
  for (const raw of block(String(text || ''), 60000).split('\n')) {
    const l = decode(raw).trim();
    if (END.test(l)) { lines = []; continue; }
    const at = l.search(/https?:\/\//);
    if (at >= 0) {
      const before = l.slice(0, at).replace(/[<([\s]+$/, '');
      if (before) lines.push(before);
      const url = postUrl(/^[^\s<>]+/.exec(l.slice(at))[0]);
      if (url) out.push({ url, lines });
      lines = [];
    } else if (/^[=_*-][\s=_*-]{4,}|^={2,}/.test(l)) lines = []; else if (l) lines.push(l);
  }
  return out;
}
/** The HTML part: the link holds the title, the lines after it belong to it. */
function fromHtml(html) {
  const out = [];
  let open = null;
  for (const t of htmlTokens(html)) {
    const url = t.href ? postUrl(t.href) : '';
    if (url) { open = out.find((x) => x.url === url); if (!open) { open = { url, lines: [] }; out.push(open); } open.lines.push(...t.lines); } else if (t.href || t.lines.some((l) => END.test(l))) open = null; else if (open) open.lines.push(...t.lines);
  }
  return out;
}

/** One found post → a job, or null. Google's title is "Kavya Rao on LinkedIn: We’re hiring …" or "Kavya Rao’s Post - LinkedIn". */
function jobOf({ url, lines }) {
  const [title = '', ...rest] = uniq(lines.map((l) => line(l, 600))).filter((l) => !/^(?:www\.)?linkedin(?:\.com)?$/i.test(l));
  const head = title.replace(/\s*[|–-]\s*LinkedIn\b.*$/i, '').replace(/\s*\|\s*\d+ comments?.*$/i, '');
  const m = /^(.{2,60}?)(?:(?:'|’)s? Post\b| on LinkedIn\b)\s*:?\s*(.*)$/i.exec(head);
  // An address cut off by "…" isn't an address.
  const text = plainText([m ? m[2] : head, ...rest].join('\n')).replace(/\S*@\S*?\s?(?:…|\.{3})/g, '…').trim();
  const j = parseJob(text);
  if (!j.isJob) return null;
  return { title: j.roles.length ? '' : j.title, company: j.company, location: j.cities.join(', '), linkedinId: null, url, text, person: m ? line(m[1], 80) : '' };
}

/** A Google Alerts email → the same shape as a LinkedIn notification, or null when no hiring post is in it. */
export function readSearchAlert(mail) {
  const from = String((mail && mail.from) || '');
  if ((/<([^>]+)>/.exec(from) || [null, from])[1].trim().toLowerCase() !== ALERT_SENDER) return null;
  const [a, b] = [fromText(mail.text), fromHtml(mail.html)];
  const size = (x) => (x ? x.lines.join(' ').length : 0);
  const found = uniq([...a, ...b].map((x) => x.url)).map((u) => { const [x, y] = [a.find((i) => i.url === u), b.find((i) => i.url === u)]; return size(x) >= size(y) ? x : y; });
  const jobs = found.map(jobOf).filter(Boolean).slice(0, 20);
  if (!jobs.length) return null;
  return { kind: 'job_alert', title: `Google found ${plural(jobs.length, 'hiring post')} on LinkedIn`, body: jobs.map((j) => [j.title, j.company, j.person].filter(Boolean).join(' — ') || line(j.text, 90)).slice(0, 6).join('\n'), person: '', jobs, application: null, url: jobs[0].url, recruiter: false, important: false };
}

/** What to search for: one per kind of job, with your cities. */
const ALSO = { Bengaluru: 'Bangalore', Gurugram: 'Gurgaon' };
export function alertSearch(role, cities = []) {
  const places = uniq(cities.flatMap((c) => [c, ALSO[c]]).filter(Boolean)).slice(0, 8).map((c) => (/\s/.test(c) ? `"${c}"` : c));
  return `site:linkedin.com/posts hiring "${String(role).replace(/"/g, '').trim()}"${places.length > 1 ? ` (${places.join(' OR ')})` : places.length ? ` ${places[0]}` : ''}`;
}
