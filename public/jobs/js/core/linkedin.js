// Reads what LinkedIn sends YOU — its notification emails and the notifications its app shows on your phone — and turns
// them into jobs, recruiter messages, application updates and network news. Artha never opens LinkedIn itself: LinkedIn has
// no API for notifications and doesn't allow bots on its site. Also understands the "thanks for applying" / interview /
// rejection emails that company hiring systems send, and replies to applications you emailed. Pure, no AI needed.
import { line, block, uniq, cut, hash, linkedinJobId, linkedinJobUrl, cleanUrl, norm } from './text.js';
import { plainText, parseJob } from './jobpost.js';
import { roleOf } from './roles.js';
import { citiesIn, countriesIn } from './places.js';

export const KINDS = {
  message: { label: 'Messages', icon: 'chat', one: 'Message' },
  job_alert: { label: 'Job alerts', icon: 'work', one: 'Job alert' },
  application: { label: 'Applications', icon: 'assignment_turned_in', one: 'Application update' },
  network: { label: 'Network', icon: 'group', one: 'Connection' },
  post: { label: 'Posts', icon: 'forum', one: 'Post activity' },
  profile: { label: 'Profile', icon: 'visibility', one: 'Profile activity' },
  other: { label: 'Other', icon: 'notifications', one: 'Notification' },
};

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', bull: '•', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', hellip: '…', zwnj: '', zwj: '', shy: '', copy: '©', reg: '®', trade: '™', rupee: '₹' };
export function decode(s) {
  let t = String(s || '');
  // LinkedIn sometimes escapes twice ("AT&amp;amp;T").
  for (let i = 0; i < 2 && /&(?:#\w+|\w+);/.test(t); i++) {
    t = t.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
      if (e[0] === '#') { const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ''; }
      return Object.prototype.hasOwnProperty.call(ENT, e.toLowerCase()) ? ENT[e.toLowerCase()] : m;
    });
  }
  return t;
}
const tidy = (s) => line(decode(s), 400);

/** Email HTML → [{ href?, lines: [text] }]: links with the text blocks inside them, and the text between links. */
export function htmlTokens(html) {
  const src = String(html || '').slice(0, 600000).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(style|script|head|title)\b[\s\S]*?<\/\1>/gi, ' ');
  const out = [];
  let cur = { lines: [] };
  let buf = '';
  const flush = () => { const t = tidy(buf); if (t) cur.lines.push(t); buf = ''; };
  const push = () => { flush(); if (cur.lines.length || cur.href) out.push(cur); };
  let last = 0;
  for (const m of src.matchAll(/<(\/?)([a-z][a-z0-9]*)\b([^>]*)>/gi)) {
    buf += src.slice(last, m.index);
    last = m.index + m[0].length;
    const tag = m[2].toLowerCase();
    if (tag === 'a') {
      push();
      const href = !m[1] && /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(m[3]);
      cur = href ? { href: decode(href[1] || href[2] || href[3] || '').trim(), lines: [] } : { lines: [] };
    } else if (/^(?:p|div|td|tr|table|br|li|ul|h[1-6]|section|hr)$/.test(tag)) flush();
  }
  buf += src.slice(last);
  push();
  return out;
}

const NOISE = /^(?:easy apply|view job|apply(?: now)?|see (?:all|more).*|view (?:all|more).*|promoted|new|viewed|reposted.*|actively (?:recruiting|hiring)|be an early applicant|fast growing|top applicant|save|dismiss|show (?:all|more).*|\d+\+? (?:applicants?|connections?|alumni|school alum\w*|company alum\w*|mutual.*|people.*)|\d+ (?:school|company) alum.*|.*\bconnections? works? here|.*\balumn\w+ works? here|(?:posted |reposted )?\d+ (?:minute|hour|day|week|month)s? ago|just now|today|yesterday|with your profile|apply with (?:resume|your).*|this company is actively.*|response time.*|you(?:'|’)d be a top applicant|medical.*benefits?.*|[|·•\-–—]+|https?:\S+|linkedin)$/i;
const PLACE_WORDS = /\b(?:remote|hybrid|on-?site|metropolitan|area|india|region|district|state|province|united|kingdom|greater)\b/i;
const looksPlace = (s) => PLACE_WORDS.test(s) || citiesIn(s).length > 0 || countriesIn(s).length > 0 || /^[A-Z][\w .'-]+,\s*[A-Z][\w .'-]+(?:,\s*[A-Z][\w .'-]+)?$/.test(s);

/** Lines of one job card → { title, company, location }. Handles "Company · Location" and separate lines. */
function cardFrom(lines) {
  const l = uniq(lines.map((x) => tidy(x)).filter((x) => x && !NOISE.test(x)));
  if (!l.length) return null;
  const title = l[0].replace(/\s*\((?:verified job)\)\s*$/i, '');
  let company = '';
  let location = '';
  let extra = '';
  for (const x of l.slice(1, 7)) {
    const dot = x.split(/\s+[·•|]\s+/);
    if (!company && dot.length >= 2 && dot[0]) { company = dot[0]; location = location || dot.slice(1).join(' · '); continue; }
    if (!location && company && looksPlace(x)) { location = x; continue; }
    if (!company && !(looksPlace(x) && x.includes(','))) { company = x; continue; }
    if (!location && looksPlace(x)) location = x;
    else if (/[₹$€£]|\blpa\b|\/yr|per (?:year|month)/i.test(x)) extra = x;
  }
  return { title: line(title, 140), company: line(company, 100), location: line(location, 120), pay: line(extra, 80) };
}

function jobsFromHtml(html) {
  const tokens = htmlTokens(html);
  const by = new Map();
  let open = null;
  for (const t of tokens) {
    const id = t.href ? linkedinJobId(t.href) : null;
    if (id) {
      if (!by.has(id)) by.set(id, []);
      by.get(id).push(...t.lines);
      open = id;
    } else if (t.href && /linkedin\.com/i.test(t.href) && t.lines.some((x) => NOISE.test(x))) open = null; // "See all jobs": the cards end here
    else if (open && !t.href) by.get(open).push(...t.lines.slice(0, 6));
  }
  const out = [];
  for (const [id, lines] of by) {
    const c = cardFrom(lines);
    if (c && c.title && c.title.length >= 3) out.push({ ...c, linkedinId: id, url: linkedinJobUrl(id) });
  }
  return out;
}

function jobsFromText(text) {
  const out = [];
  let lines = [];
  for (const raw of block(String(text || ''), 60000).split('\n')) {
    const l = raw.trim();
    if (/^[-_=*—]{4,}$/.test(l)) { lines = []; continue; }
    const id = linkedinJobId(l);
    if (id) {
      const near = lines.slice(-6);
      // The card is the last run of lines before "View job: https://…"; an intro paragraph above it is not part of it.
      const from = near.findIndex((x, i) => i < near.length - 1 && roleOf(x) && x.length < 100);
      const c = cardFrom(from > 0 ? near.slice(from) : near);
      if (c && c.title && !out.some((j) => j.linkedinId === id)) out.push({ ...c, linkedinId: id, url: linkedinJobUrl(id) });
      lines = [];
      continue;
    }
    if (!l) { if (lines.length && lines[lines.length - 1].length > 100) lines = []; continue; }
    if (/^(?:your job alert|\d+\+? new jobs?|jobs? (?:similar|you)|see all|manage|unsubscribe|this email|©|new jobs?)/i.test(l)) { lines = []; continue; }
    lines.push(l);
  }
  return out;
}

/** Jobs in a LinkedIn email (HTML part first, text part as backup), without duplicates. */
export function jobsInEmail({ html, text }) {
  const a = jobsFromHtml(html);
  const b = jobsFromText(text);
  const best = a.length && a.every((j) => j.company) ? a : b.length >= a.length ? b : a;
  const other = best === a ? b : a;
  return best.map((j) => { const o = other.find((x) => x.linkedinId === j.linkedinId); return o ? { ...j, company: j.company || o.company, location: j.location || o.location, pay: j.pay || o.pay } : j; });
}

// ------------------------------------------------------------------ what kind of notification is it?
const FOOTER = /^(?:unsubscribe|manage (?:your )?(?:job alerts?|email|notification)|this email was (?:intended|sent)|you are receiving|you(?:'|’)re receiving|©|\(c\)|linkedin (?:corporation|ireland|and the linkedin)|help\b|learn why we included this|view (?:message|profile|post|comment|application|job|invitation)|reply\b|accept\b|ignore\b|see (?:all|more|who)|open (?:linkedin|in app)|get the (?:new )?linkedin app|https?:|download the app|view in browser|privacy|1000 w\.? maude|[-_=—]{4,})/i;

/** The human part of a notification email: no footers, buttons or links. */
export function bodyText({ text, html }) {
  const raw = block(String(text || ''), 30000) || htmlTokens(html).flatMap((t) => t.lines).join('\n');
  const out = [];
  for (const l of raw.split('\n')) {
    const t = decode(l).replace(/https?:\/\/\S+/g, '').replace(/[\u034f\u200c\u00ad]/g, '').replace(/\s+/g, ' ').trim();
    if (/^(?:unsubscribe|this email was (?:intended|sent)|©|you are receiving|you(?:'|’)re receiving)/i.test(t)) break;
    if (!t || FOOTER.test(t) || /^[:|·\-\s]*$/.test(t)) continue;
    if (out[out.length - 1] !== t) out.push(t);
  }
  return out.join('\n').slice(0, 6000);
}

const SECRET = /\b(?:verification code|security code|one[- ]time|pin is|your pin|here(?:'|’)s your (?:pin|code)|sign[- ]?in code|reset your password|password reset|confirm (?:your|this) (?:email|sign)|new (?:device|sign[- ]?in)|unusual (?:activity|sign))\b/i;
const RECRUIT = /\b(?:opportunit(?:y|ies)|opening|role|position|hiring|vacanc(?:y|ies)|job|jd|job description|ctc|lpa|notice period|resume|résumé|cv|interview|recruit(?:er|ing|ment)|talent|candidate|open to|looking for a change|years of experience|your (?:profile|background|experience))\b/gi;

const nameIn = (s) => { const m = /^([A-Z][\p{L}.'’-]+(?:\s+[A-Z][\p{L}.'’-]*){0,3})(?=\s+(?:just\s+)?(?:sent|messaged|wants|accepted|commented|mentioned|replied|liked|reacted|shared|posted|invited|viewed|endorsed|tagged|is hiring|has|and)\b|:|$)/u.exec(String(s || '').trim()); return m && !/^(?:You|Your|New|Job|Hi|LinkedIn|The|This|See|People|Someone)\b/.test(m[1]) ? m[1] : ''; };

function applicationFrom(all, subject) {
  const t = all;
  let m = /(?:your )?application (?:was |has been )?(?:sent|submitted) to\s+(.{2,80}?)(?:[.!\n]|$)/i.exec(t);
  if (m) return { status: 'applied', company: tidyCo(m[1]) };
  m = /(?:your )?application (?:was |has been )?viewed by\s+(.{2,80}?)(?:[.!\n]|$)/i.exec(t) || /^(.{2,80}?)\s+viewed your application/im.exec(t);
  if (m) return { status: 'viewed', company: tidyCo(m[1]) };
  m = /your (?:recent )?application (?:to|for)\s+(?:the\s+)?(.{3,100}?)\s+(?:at|with)\s+(.{2,80}?)(?:[.!,\n]|$)/i.exec(subject) || /your (?:recent )?application (?:to|for)\s+(?:the\s+)?(.{3,100}?)\s+(?:at|with)\s+(.{2,80}?)(?:[.!,\n]|$)/i.exec(t);
  const upd = /your update from\s+(.{2,80}?)(?:[.!\n]|$)/i.exec(t);
  const no = /\b(?:unfortunately|not (?:be )?mov(?:e|ing) forward|no longer (?:under consideration|accepting)|not (?:been )?selected|decided to (?:move forward|proceed) with other|other candidates)\b/i.test(t);
  if (m || upd) return { status: no ? 'rejected' : 'update', title: m ? line(m[1], 120) : '', company: tidyCo(m ? m[2] : upd[1]) };
  if (/\bapplication\b/i.test(subject) && no) return { status: 'rejected', company: '' };
  return null;
}
const tidyCo = (s) => line(String(s || '').replace(/[.!,;:]+$/, ''), 90);

function kindOf(from, subject, body) {
  const box = String(from || '').toLowerCase().split('@')[0];
  const s = `${subject}\n${body.slice(0, 600)}`;
  if (/\bapplication\b.{0,40}\b(?:sent|submitted|viewed|update)|\byour (?:recent )?application\b|\byour update from\b|\bviewed your application\b/i.test(s) && !/apply|applicants? for your job/i.test(subject)) return 'application';
  if (/^(?:messages?-|messaging|inmail|hit-reply|inmail-hit-reply)/.test(box) || /\b(?:sent you (?:a|an|\d+) (?:new )?(?:message|inmail)|messaged you|new messages?|new inmail|replied to your message)\b/i.test(subject)) return 'message';
  if (/^(?:jobalerts?|jobs-|jobs$|job-)/.test(box) || /\bjob alert\b|\bnew jobs?\b|\bjobs? (?:for you|similar|in|matching|recommend)|\bis hiring\b|\bactively recruiting\b|[“"][^”"]+[”"]:\s/i.test(subject)) return 'job_alert';
  if (/^invitations?/.test(box) || /\b(?:wants to connect|invitation|invited you|accepted your (?:invitation|request)|added you|join your (?:linkedin )?network|you have (?:an|\d+) invitations?|new connection|suggested connection|people you may know)\b/i.test(s)) return 'network';
  if (/\b(?:appeared in \d+ search(?:es)?|search appearances?|viewed your profile|profile views?|who(?:'|’)s viewed|endorsed you|skill assessment)\b/i.test(s)) return 'profile';
  if (/\b(?:commented on|mentioned you|reacted to|liked your|reposted|shared a post|posted|tagged you|replied to your comment|your post|trending|followers?)\b/i.test(s)) return 'post';
  return 'other';
}

/** Does this look like a recruiter or a job approach (rather than small talk)? */
export function recruiterScore(text) {
  const hits = new Set((String(text || '').match(RECRUIT) || []).map((w) => w.toLowerCase()));
  return hits.size;
}

/**
 * One LinkedIn email → { kind, title, body, person, jobs, application, url, recruiter, important } or null when it must not
 * be kept (sign-in codes, password mail) or isn't from LinkedIn.
 */
export function readLinkedInEmail(mail) {
  const from = String((mail && mail.from) || '');
  const addr = (/<([^>]+)>/.exec(from) || [null, from])[1].trim().toLowerCase();
  if (!/@(?:[a-z0-9-]+\.)*linkedin\.com$/.test(addr)) return null;
  const subject = tidy(mail.subject);
  const body = bodyText(mail);
  if (SECRET.test(subject) || /^security-/.test(addr) || SECRET.test(body.slice(0, 160))) return null;
  const kind = kindOf(addr, subject, body);
  const jobs = kind === 'job_alert' || kind === 'application' || kind === 'post' || kind === 'other' ? jobsInEmail(mail) : [];
  const n = { kind, title: subject || KINDS[kind].one, body: '', person: '', jobs: [], application: null, url: '', recruiter: false, important: false };
  if (kind === 'job_alert' || (jobs.length && kind !== 'application')) {
    n.jobs = jobs;
    if (!jobs.length) {
      // One job named in the subject only: "Nimbus Analytics is hiring a Data Engineer".
      const m = /^(.+?) is (?:now |actively )?(?:hiring|recruiting)(?: for)?:?\s+(?:an? )?(.+?)[.!]?$/i.exec(subject);
      if (m && roleOf(m[2])) n.jobs = [{ title: line(m[2], 140), company: tidyCo(m[1]), location: '', linkedinId: null, url: '' }];
    }
    n.kind = 'job_alert';
    n.body = n.jobs.length ? n.jobs.slice(0, 4).map((j) => [j.title, j.company].filter(Boolean).join(' — ')).join('\n') : cut(body, 400);
    return n;
  }
  if (kind === 'application') {
    const a = applicationFrom(`${subject}\n${body}`, subject) || { status: 'update', company: '' };
    const card = jobs[0] || null;
    n.application = { status: a.status, company: a.company || (card && card.company) || '', title: a.title || (card && card.title) || '', linkedinId: card ? card.linkedinId : null, location: card ? card.location : '' };
    n.body = cut(body, 500);
    n.url = card ? card.url : '';
    n.important = a.status === 'rejected' || a.status === 'update';
    return n;
  }
  n.person = nameIn(subject) || (/\bfrom\s+([A-Z][\p{L}.'’-]+(?:\s+[A-Z][\p{L}.'’-]*){0,3})/u.exec(subject) || [])[1] || nameIn(body.split('\n')[0]);
  // "Priya just messaged you" + a first line "Priya Nair", then her headline: keep the full name, drop both from the text.
  let lines = body.split('\n').filter((l) => l !== subject);
  const [first = '', second = ''] = lines;
  if (n.person && first.startsWith(n.person)) {
    if (NAME_LINE.test(first)) {
      n.person = first;
      n.role = second && second.length < 120 && !/[.!?]$/.test(second) && lines.length > 2 && !POST_LINE.test(second) ? second : '';
      lines = lines.slice(n.role ? 2 : 1);
    } else if (nameIn(first) === n.person && first.length < 90 && !first.includes(':')) lines = lines.slice(1); // "Kavya Rao shared a post"
  }
  const full = lines.join('\n');
  n.body = cut(full, 1500);
  const thread = /https:\/\/www\.linkedin\.com\/(?:comm\/)?(?:messaging\/thread\/[\w=-]+|feed\/update\/[\w:%-]+|posts\/[\w%-]+|in\/[\w%-]+)/i.exec(`${mail.text || ''} ${mail.html || ''}`);
  n.url = thread ? thread[0].replace('/comm/', '/') : '';
  if (kind === 'message') {
    n.recruiter = recruiterScore(n.body || subject) >= 2 || /inmail/i.test(`${addr} ${subject}`);
    n.important = true;
  }
  if (kind === 'post' || kind === 'other') { n.jobs = jobInPost(full, n.url); if (n.jobs.length) n.kind = 'post'; }
  return n;
}

const NAME_LINE = /^\p{Lu}[\p{L}.'’-]*(?:\s+\p{Lu}[\p{L}.'’-]*){0,4}$/u;
// The first words of a hiring post, not somebody's headline.
const POST_LINE = /\b(?:hiring|we are|we(?:'|’)re|looking for|openings?|vacanc(?:y|ies)|walk[- ]?in|urgent|required)\b|\b(?:role|position|location|experience|company)\s*:/i;
/** A hiring post that says how to apply → its job, else []. */
function jobInPost(text, url) {
  const j = parseJob(text);
  return j.isJob && (j.applyTo || j.applyUrl) ? [{ title: j.roles.length ? '' : j.title, company: j.company, location: j.cities.join(', '), linkedinId: j.linkedinId, url, text: plainText(text, 6000) }] : [];
}

/** A notification the LinkedIn app showed on the phone → the same shape, or null when there's nothing worth keeping. */
export function readLinkedInPush(p) {
  const title = tidy(p && p.title);
  const text = block(decode(String((p && (p.bigText || p.text)) || '')), 4000);
  const all = [title, text].filter(Boolean).join('\n');
  if (!all || SECRET.test(all)) return null;
  const n = { kind: 'other', title: title && title !== 'LinkedIn' ? title : cut(text.split('\n')[0], 120), body: '', person: '', jobs: [], application: null, url: '', recruiter: false, important: false };
  const app = /\bapplication\b/i.test(all) ? applicationFrom(all, title) : null;
  if (app) return { ...n, kind: 'application', application: { ...app, title: app.title || '', linkedinId: null, location: '' }, body: cut(text, 500), important: app.status === 'rejected' || app.status === 'update' };
  let kind = kindOf('', title, text);
  // The app shows a chat as "Priya Nair" + the message text.
  const person = /^[A-Z][\p{L}.'’-]+(?:\s+[A-Z][\p{L}.'’-]*){0,3}$/u.test(title) && !/^(?:LinkedIn|Job|New|Jobs)\b/.test(title) ? title : '';
  if (kind === 'other' && person && text) kind = 'message';
  const hiring = /^(.+?) is (?:now |actively )?(?:hiring|recruiting)(?: for)?:?\s+(?:an? )?(.+?)(?:[.!]|\s+in\s+(.+))?$/im.exec(all) || null;
  const at = /^(?:new job:?\s*)?(.{3,90}?)\s+at\s+(.{2,60}?)(?:\s+in\s+(.+?))?(?:\s+and \d+.*)?$/im.exec(text) || null;
  if (kind === 'job_alert' || (kind !== 'message' && hiring && roleOf(hiring[2]))) {
    if (hiring && roleOf(hiring[2])) n.jobs = [{ title: line(hiring[2], 140), company: tidyCo(hiring[1]), location: line(hiring[3] || '', 80), linkedinId: null, url: '' }];
    else if (at && roleOf(at[1])) n.jobs = [{ title: line(at[1], 140), company: tidyCo(at[2]), location: line(at[3] || '', 80), linkedinId: null, url: '' }];
    return { ...n, kind: 'job_alert', body: cut(text, 400) };
  }
  n.kind = kind;
  n.person = person || nameIn(title) || nameIn(text);
  n.body = cut(text, 1500);
  if (kind === 'message') { n.recruiter = recruiterScore(text) >= 2; n.important = true; } else if (kind === 'post' || kind === 'other') { n.jobs = jobInPost(text, ''); if (n.jobs.length) n.kind = 'post'; }
  return n;
}

export const noticeKey = (n, at) => `${n.kind}:${hash(`${norm(n.title)}|${norm(n.body).slice(0, 200)}|${String(at || '').slice(0, 10)}`)}`;

// ------------------------------------------------------------------ hiring systems and replies
/** What an answer to an application says. */
export function replyKind(text, from = '') {
  const t = String(text || '').split(/\n\s*(?:On .{5,120} wrote:|-{2,}\s*Original Message|From:\s)/i)[0].slice(0, 6000);
  if (/\b(?:mailer-daemon|postmaster)\b/i.test(from) || /\b(?:address not found|delivery (?:has )?failed|undeliverable|wasn(?:'|’)t delivered|could(?:n(?:'|’)t| not) be delivered|user unknown|mailbox (?:is )?full)\b/i.test(t)) return 'bounce';
  if (/\b(?:out of (?:the )?office|automatic reply|auto-?reply|on (?:annual |maternity )?leave (?:until|till|from)|limited access to (?:my )?email)\b/i.test(t)) return 'auto';
  if (/\b(?:unfortunately|regret to inform|not (?:be )?(?:mov(?:e|ing)|proceed(?:ing)?) (?:forward|ahead|further)?|position (?:has been|is) (?:filled|closed)|not (?:been )?(?:selected|shortlisted)|(?:decided|chosen) to (?:move forward|proceed|go) with (?:an)?other|other candidates (?:whose|who)|won(?:'|’)t be (?:moving|proceeding)|will not be (?:moving|proceeding))\b/i.test(t)) return 'rejected';
  if (/\b(?:offer letter|pleased to (?:offer|extend)|happy to (?:offer you|extend)|we(?:'|’)d like to offer you)\b/i.test(t)) return 'offer';
  if (/\b(?:online (?:assessment|test)|coding (?:test|challenge|round|assessment)|hackerrank|codility|hackerearth|take[- ]home|assignment|assessment link|complete the (?:test|assessment))\b/i.test(t)) return 'assessment';
  if (/\b(?:interview|schedule (?:a|your|the)|book a (?:slot|time)|calendly|(?:google|ms|microsoft) (?:meet|teams)|zoom link|telephonic|virtual (?:round|discussion)|(?:first|next|technical|hr) round|(?:available|availability) (?:for(?! (?:joining|immediate|relocat))|on|this|tomorrow|today)|slot(?:s)?|shortlisted|quick (?:call|chat)|connect over (?:a )?call|discuss (?:this|the) (?:role|opportunity|position)|(?:can|could|shall) we (?:talk|speak|connect|meet|have a (?:call|chat|word))|are you (?:free|available) (?:to|at|on|for a|this|next|tomorrow|today)|(?:suitable|convenient|good) time (?:to|for))\b/i.test(t)) return 'interview';
  if (/\?/.test(t) && /\b(?:ctc|notice period|expected|salary|location|relocate|experience in|years|confirm|share your|provide|details|updated (?:cv|resume))\b/i.test(t)) return 'info';
  if (/\b(?:please|kindly) (?:share|provide|fill|send|confirm)\b/i.test(t)) return 'info';
  if (/\b(?:received your (?:application|resume|cv|profile)|thank(?:s| you) for (?:applying|your (?:application|interest))|will (?:review|get back|be in touch|revert)|under review|we have received)\b/i.test(t)) return 'received';
  return 'reply';
}

export const REPLY_LABELS = { interview: 'Interview invite', info: 'Asks for details', assessment: 'Assessment', rejected: 'Not selected', offer: 'Offer', received: 'Received', auto: 'Automatic reply', bounce: 'Not delivered', reply: 'Reply' };
/** Application stage that follows from a reply, or null when nothing changes. */
export const stageAfter = (kind) => ({ interview: 'interview', assessment: 'interview', offer: 'offer', rejected: 'rejected', info: 'replied', reply: 'replied' })[kind] || null;

export const HIRING_SENDERS = ['greenhouse-mail.io', 'greenhouse.io', 'hire.lever.co', 'lever.co', 'ashbyhq.com', 'myworkday.com', 'myworkdayjobs.com', 'smartrecruiters.com', 'workablemail.com', 'workable.com', 'recruitee.com', 'icims.com', 'successfactors.com', 'taleo.net', 'jobvite.com', 'bamboohr.com', 'keka.com', 'darwinbox.in', 'zohorecruit.com', 'freshteam.com', 'teamtailor-mail.com', 'breezy-mail.com', 'jazz.co', 'applytojob.com', 'eightfold.ai', 'turbohire.co', 'instahyre.com'];

/** "Thanks for applying to Nimbus" from a company's hiring system → { company, title, kind } or null. */
export function readHiringEmail(mail) {
  const from = String((mail && mail.from) || '');
  const addr = (/<([^>]+)>/.exec(from) || [null, from])[1].trim().toLowerCase();
  const domain = addr.split('@')[1] || '';
  if (!HIRING_SENDERS.some((d) => domain === d || domain.endsWith(`.${d}`))) return null;
  const subject = tidy(mail.subject);
  const body = bodyText(mail);
  const all = `${subject}\n${body}`;
  if (SECRET.test(all.slice(0, 400)) || !/\b(?:appl(?:y|ied|ying|ication)|interview|candidate|position|role|assessment|offer|recruit)/i.test(all)) return null;
  const who = tidyCo((/^\s*"?([^"<]+?)"?\s*</.exec(from) || [])[1] || '').replace(/\s*(?:hiring|recruiting|recruitment|talent(?: acquisition)?|careers?|jobs?|people|hr)?\s*(?:team|department)?\s*$/i, '');
  const pats = [/(?:applying|application|interest|applied)\s+(?:to|at|in|with)\s+(?:the\s+.{3,80}?\s+(?:role|position|job)\s+(?:at|with)\s+)?([A-Z][\w&.'’ -]{1,60}?)(?=[.!,\n|–—-]|\s+(?:for|as|has|is|and|we|team)\b|$)/, /\b(?:role|position|job|opening|opportunity)\s+(?:at|with)\s+([A-Z][\w&.'’ -]{1,60}?)(?=[.!,\n|–—-]|$)/];
  let company = '';
  for (const re of pats) { const m = re.exec(all); if (m && !roleOf(m[1])) { company = tidyCo(m[1]); break; } }
  if (!company || /^(?:our|the|this|us|your)\b/i.test(company)) company = who && !/no-?reply|notification/i.test(who) ? who : company;
  const t = /(?:for|to|as)\s+(?:the\s+|our\s+)?(?:position of\s+|role of\s+)?([A-Z][\w/&,()+#. -]{3,90}?)\s+(?:role|position|job|opening|opportunity|at\b)/.exec(all) || /(?:role|position|job)\s*[:–-]\s*([^\n|]{3,90})/i.exec(all);
  const title = t && roleOf(t[1]) ? line(t[1], 120) : '';
  return { company, title, kind: replyKind(all, from), body: cut(body, 900), subject };
}

/** What to call a notice in the list: "Nimbus Analytics viewed your application". */
export const appStatusText = (a) => ({ applied: `Applied to ${a.company || 'a job'}`, viewed: `${a.company || 'An employer'} viewed your application`, rejected: `${a.company || 'An employer'} went with other candidates`, update: `Update from ${a.company || 'an employer'}` })[a.status] || 'Application update';

export { cleanUrl };
