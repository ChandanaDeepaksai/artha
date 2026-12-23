// Public careers pages. Many companies publish their openings through a hiring system with an official, key-free API for
// reading them (Greenhouse, Lever, Ashby, SmartRecruiters, Workable, Recruitee). Artha uses those to find the full
// description behind a LinkedIn alert and to watch companies you like. Only these fixed hosts are ever contacted, so a
// link in a post can't make the server fetch anything else. These APIs only allow reading: applying needs the
// employer's own key, which is why you press Submit yourself. No LinkedIn pages are ever fetched.
import { companyKey, norm, overlap, line, block } from '../../public/jobs/js/core/text.js';
import { titleCloseness } from '../../public/jobs/js/core/roles.js';
import { citiesIn } from '../../public/jobs/js/core/places.js';

export const MAX_BYTES = 9 * 1024 * 1024;
const HOSTS = [/^boards-api\.greenhouse\.io$/, /^api(?:\.eu)?\.lever\.co$/, /^api\.ashbyhq\.com$/, /^api\.smartrecruiters\.com$/, /^apply\.workable\.com$/, /^[a-z0-9][a-z0-9-]{0,60}\.recruitee\.com$/];
export const allowedUrl = (url) => { try { const u = new URL(url); return u.protocol === 'https:' && !u.port && !u.username && HOSTS.some((re) => re.test(u.hostname)); } catch { return false; } };
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
const enc = encodeURIComponent;

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', bull: '•', middot: '·', hellip: '…' };
const unent = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(Math.min(0x10ffff, /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) || 32) : ENT[e.toLowerCase()] ?? m));
/** Job description HTML → readable text with headings and "- " points on their own lines. */
export function htmlText(html, max = 30000) {
  let s = String(html || '');
  if (/&lt;\/?(?:p|div|h\d|ul|li|strong)\b/i.test(s)) s = unent(s); // Greenhouse sends the HTML escaped
  s = s.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<li\b[^>]*>/gi, '\n- ').replace(/<(?:br|\/p|\/div|\/h\d|\/ul|\/ol|\/tr|h\d|p)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '');
  return block(unent(s).replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n- *\n/g, '\n- '), max);
}
const iso = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const job = (o) => ({ id: String(o.id || ''), title: line(o.title, 160), location: line(o.location, 140), url: o.url || '', applyUrl: o.applyUrl || o.url || '', text: o.text || '', postedAt: o.postedAt || null, mode: o.mode || '' });

const SYSTEMS = {
  greenhouse: {
    name: 'Greenhouse',
    list: (t) => `https://boards-api.greenhouse.io/v1/boards/${enc(t)}/jobs`,
    jobs: (d) => (d.jobs || []).map((j) => job({ id: j.id, title: j.title, location: j.location && j.location.name, url: j.absolute_url, postedAt: iso(j.first_published || j.updated_at) })),
    company: (d) => d.jobs && d.jobs[0] && d.jobs[0].company_name,
    detail: (t, id) => `https://boards-api.greenhouse.io/v1/boards/${enc(t)}/jobs/${enc(id)}`,
    one: (d) => job({ id: d.id, title: d.title, location: d.location && d.location.name, url: d.absolute_url, text: htmlText(d.content), postedAt: iso(d.first_published || d.updated_at) }),
  },
  lever: {
    name: 'Lever',
    list: (t) => `https://api.lever.co/v0/postings/${enc(t)}?mode=json&limit=200`,
    jobs: (d) => (Array.isArray(d) ? d : []).map((j) => job({ id: j.id, title: j.text, location: [(j.categories && (j.categories.allLocations || [j.categories.location])) || []].flat().filter(Boolean).join(' / '), url: j.hostedUrl, applyUrl: j.applyUrl, postedAt: iso(j.createdAt), mode: j.workplaceType === 'on-site' ? 'onsite' : j.workplaceType || '', text: block([j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${htmlText(l.content)}`), j.additionalPlain].filter(Boolean).join('\n\n'), 30000) })),
  },
  ashby: {
    name: 'Ashby',
    list: (t) => `https://api.ashbyhq.com/posting-api/job-board/${enc(t)}?includeCompensation=true`,
    jobs: (d) => (d.jobs || []).filter((j) => j.isListed !== false).map((j) => job({ id: j.id, title: j.title, location: [j.location, ...(j.secondaryLocations || []).map((x) => x.location)].filter(Boolean).slice(0, 5).join(' / '), url: j.jobUrl, applyUrl: j.applyUrl, postedAt: iso(j.publishedAt), mode: j.isRemote ? 'remote' : String(j.workplaceType || '').toLowerCase(), text: block([j.descriptionPlain, j.compensation && j.compensation.compensationTierSummary].filter(Boolean).join('\n\n'), 30000) })),
  },
  smartrecruiters: {
    name: 'SmartRecruiters',
    list: (t) => `https://api.smartrecruiters.com/v1/companies/${enc(t)}/postings?limit=100`,
    jobs: (d, t) => (d.content || []).map((j) => job({ id: j.id, title: j.name, location: j.location && (j.location.fullLocation || [j.location.city, j.location.country].filter(Boolean).join(', ')), url: `https://jobs.smartrecruiters.com/${enc(t)}/${enc(j.id)}`, postedAt: iso(j.releasedDate), mode: j.location && j.location.remote ? 'remote' : '' })),
    company: (d) => d.content && d.content[0] && d.content[0].company && d.content[0].company.name,
    detail: (t, id) => `https://api.smartrecruiters.com/v1/companies/${enc(t)}/postings/${enc(id)}`,
    one: (d, t) => { const s = (d.jobAd && d.jobAd.sections) || {}; return job({ id: d.id, title: d.name, location: d.location && (d.location.fullLocation || d.location.city), url: `https://jobs.smartrecruiters.com/${enc(t)}/${enc(d.id)}`, applyUrl: d.applyUrl, postedAt: iso(d.releasedDate), text: block(['jobDescription', 'qualifications', 'additionalInformation'].map((k) => s[k] && `${s[k].title || ''}\n${htmlText(s[k].text)}`).filter(Boolean).join('\n\n'), 30000) }); },
  },
  workable: {
    name: 'Workable',
    list: (t) => `https://apply.workable.com/api/v1/widget/accounts/${enc(t)}?details=true`,
    jobs: (d) => (d.jobs || []).map((j) => job({ id: j.shortcode, title: j.title, location: [j.city, j.country].filter(Boolean).join(', '), url: j.url, applyUrl: j.application_url, postedAt: iso(j.published_on), mode: j.telecommuting ? 'remote' : '', text: htmlText(j.description) })),
    company: (d) => d.name,
  },
  recruitee: {
    name: 'Recruitee',
    list: (t) => `https://${t.toLowerCase()}.recruitee.com/api/offers/`,
    jobs: (d, t) => (d.offers || []).map((j) => job({ id: j.slug, title: j.title, location: j.location, url: j.careers_url || `https://${t}.recruitee.com/o/${enc(j.slug)}`, applyUrl: j.careers_apply_url, postedAt: iso(String(j.published_at || '').replace(' UTC', 'Z').replace(' ', 'T')), mode: j.remote ? 'remote' : j.hybrid ? 'hybrid' : '', text: [htmlText(j.description), htmlText(j.requirements)].filter(Boolean).join('\n\n') })),
  },
};
export const boardName = (ats) => (SYSTEMS[ats] || {}).name || '';

/** { ats, token, id } from a careers link, or null. */
export function boardFromUrl(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  const host = u.hostname.toLowerCase();
  const p = u.pathname.split('/').filter(Boolean).map((x) => { try { return decodeURIComponent(x); } catch { return x; } });
  const make = (ats, token, id) => (token && TOKEN.test(token) ? { ats, token, id: id ? String(id) : null } : null);
  if (/^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/.test(host)) return p[0] === 'embed' ? make('greenhouse', u.searchParams.get('for'), u.searchParams.get('token')) : make('greenhouse', p[0], p[1] === 'jobs' ? p[2] : null);
  if (host === 'boards-api.greenhouse.io') return make('greenhouse', p[2], p[4]);
  if (/^jobs(?:\.eu)?\.lever\.co$/.test(host)) return make('lever', p[0], p[1]);
  if (host === 'jobs.ashbyhq.com') return make('ashby', p[0], p[1]);
  if (/^(?:jobs|careers)\.smartrecruiters\.com$/.test(host)) return make('smartrecruiters', p[0], (p[1] || '').split('-')[0]);
  if (host === 'apply.workable.com') return make('workable', p[0], p[1] === 'j' ? p[2] : null);
  const r = /^([a-z0-9-]+)\.recruitee\.com$/.exec(host);
  return r ? make('recruitee', r[1], p[0] === 'o' ? p[1] : null) : null;
}

/** Likely account names for a company: "Nimbus Analytics Pvt Ltd" → nimbusanalytics, nimbus-analytics, NimbusAnalytics. */
export function tokensFor(company) {
  const words = companyKey(company).split(' ').filter(Boolean);
  if (!words.length) return [];
  const core = words.filter((w) => !/^(?:technologies|technology|solutions|services|software|systems|labs|group|global|india|digital|the)$/.test(w));
  const camel = words.map((w) => w[0].toUpperCase() + w.slice(1)).join('');
  return [...new Set([words.join(''), words.join('-'), core.join(''), camel].filter((t) => t.length >= 3 && TOKEN.test(t)))].slice(0, 4);
}

/** getJson(url) → parsed JSON or null. Refuses hosts that aren't on the list, redirects, slow and oversized answers. */
export function jsonGetter(fetchImpl, { timeoutMs = 8000 } = {}) {
  return async (url) => {
    if (!allowedUrl(url)) return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'ArthaJobs/1.0 (personal job tracker)' }, redirect: 'error', signal: ctrl.signal });
      if (!r.ok || Number((r.headers && r.headers.get && r.headers.get('content-length')) || 0) > MAX_BYTES) return null;
      const text = await r.text();
      return text.length > MAX_BYTES ? null : JSON.parse(text);
    } catch { return null; } finally { clearTimeout(timer); }
  };
}

export async function listJobs(getJson, { ats, token }) {
  const s = SYSTEMS[ats];
  if (!s || !TOKEN.test(String(token || ''))) return { company: '', jobs: [] };
  const d = await getJson(s.list(token));
  return d ? { company: line((s.company && s.company(d)) || '', 100), jobs: s.jobs(d, token).filter((j) => j.title) } : null;
}

/** The full posting (systems whose list has no description need a second call). */
export async function fullJob(getJson, { ats, token }, item) {
  const s = SYSTEMS[ats];
  if (item.text || !s || !s.detail) return item;
  const d = await getJson(s.detail(token, item.id));
  return d ? { ...item, ...Object.fromEntries(Object.entries(s.one(d, token)).filter(([, v]) => v)) } : item;
}

/** Best posting for a title seen elsewhere, or null when nothing is close enough. */
export function pickJob(jobs, { title, location = '' }) {
  const cities = citiesIn(location);
  const ranked = jobs.map((j) => {
    const same = overlap(j.title, title);
    const exact = norm(j.title) === norm(title);
    const near = cities.length && citiesIn(j.location).some((c) => cities.includes(c));
    const remote = /remote|anywhere/i.test(`${j.location} ${j.mode}`);
    // The same title in another city is a different opening: better no match than the wrong description.
    const elsewhere = cities.length && !near && !remote && !!j.location;
    return { j, score: (exact ? 1.4 : same * 0.8 + titleCloseness(j.title, title) * 0.3) + (near ? 0.25 : 0) + (remote && /remote/i.test(location) ? 0.15 : 0) - (elsewhere ? 0.6 : 0) };
  }).sort((a, b) => b.score - a.score);
  return ranked[0] && ranked[0].score >= 0.95 ? ranked[0].j : null;
}

/**
 * Finds which system a company uses by trying its likely account names. To avoid mixing up companies with similar names,
 * a match needs the board's own company name to agree, or one of its jobs to match `title`.
 */
export async function findBoard(getJson, company, { title = '', location = '' } = {}) {
  const tokens = tokensFor(company);
  for (const token of tokens) {
    const tries = await Promise.all(Object.keys(SYSTEMS).map(async (ats) => {
      if (ats === 'recruitee' && !/^[a-z0-9-]+$/i.test(token)) return null;
      if (ats !== 'smartrecruiters' && token !== token.toLowerCase()) return null;
      const r = await listJobs(getJson, { ats, token });
      return r && r.jobs.length ? { ats, token, ...r } : null;
    }));
    const hits = tries.filter(Boolean).map((h) => ({ ...h, pick: title ? pickJob(h.jobs, { title, location }) : null }));
    const sure = hits.find((h) => h.pick) || hits.find((h) => h.company && companyKey(h.company).replace(/ /g, '') === companyKey(company).replace(/ /g, '')) || (!title ? hits[0] : null);
    if (sure) return sure;
  }
  return null;
}
