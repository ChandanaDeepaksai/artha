// Application emails, follow-ups, recruiter replies and referral messages — written only from facts in your résumé and
// profile. The email that goes out automatically is always this one, never AI-written text. Pure.
import { arr, line, listOf, uniq, norm, cut, FREE_MAIL, emailDomain } from './text.js';
import { ASK_LABELS } from './jobpost.js';
import { roleOf, roleCloseness, roleLabel, dropLevel } from './roles.js';

const years = (y) => (!Number.isFinite(y) || y <= 0 ? '' : y < 1 ? `${Math.round(y * 12)} months` : `${Math.round(y * 10) / 10} year${Math.round(y * 10) / 10 === 1 ? '' : 's'}`);
const an = (w) => (/^(?:[aeiou]|hr\b|sd|ml\b|m\.|sre|sql|nlp|llm|ui\b|ux\b)/i.test(w) && !/^(?:uni|use|eu|ux|ui)/i.test(w) ? 'an' : 'a');
const lpa = (v) => (v == null || v === '' ? '' : /[a-z₹]/i.test(String(v)) ? line(v, 40) : `₹${v} LPA`);
export const noticeText = (d) => (d == null || d === '' || !Number.isFinite(Number(d)) ? '' : Number(d) <= 0 ? 'Immediate' : `${Number(d)} days`);

/** Total experience to state: what you typed in your profile, else what the résumé's dates add up to. */
export const yearsOf = (profile, parsed) => (Number.isFinite(profile && profile.years) ? profile.years : parsed ? parsed.years : null);

/** Your saved answer for each detail a post may ask for ('' when you haven't given one). */
export function answersFor(profile = {}, parsed = null, job = null) {
  const total = yearsOf(profile, parsed);
  const near = !job || !parsed || roleCloseness(roleOf(job.title), parsed.role) >= 0.8;
  return {
    total_exp: total === 0 ? 'Fresher' : years(total), relevant_exp: profile.relevantYears != null && profile.relevantYears !== '' ? years(Number(profile.relevantYears)) || 'Fresher' : near ? (total === 0 ? 'Fresher' : years(total)) : '',
    ctc: lpa(profile.ctc), ectc: lpa(profile.ectc), notice: noticeText(profile.noticeDays), location: line(profile.location, 60) || (parsed && parsed.location) || '',
    pref_location: listOf(arr(profile.cities), 4) + (profile.relocate ? `${arr(profile.cities).length ? ', ' : ''}open to relocating` : ''),
    linkedin: profile.linkedin || (parsed && parsed.linkedin) || '', github: profile.github || (parsed && parsed.github) || '', portfolio: profile.website || (parsed && parsed.website) || '',
    reason: line(profile.reason, 160), offers: line(profile.offers, 80), phone: line(profile.phone, 30) || (parsed && parsed.phone) || '',
  };
}

const SUBJECT_KEYS = [
  ['name', /^(?:your |full |candidate(?:'?s)? |applicant )?name$/], ['title', /^(?:job |the )?(?:role|position|title|designation|profile|job title|role name|position name|job role)$/],
  ['total_exp', /^(?:total |years of |no of years |yrs of )?(?:exp|experience|yoe|years)$/], ['notice', /^(?:notice|notice period|np|lwd)$/], ['location', /^(?:current )?(?:location|city)$/],
  ['ctc', /^(?:current )?ctc$|^cctc$/], ['ectc', /^(?:expected ctc|ectc)$/], ['phone', /^(?:mobile|phone|contact)(?: (?:no|number))?$/],
];
/** Fills "Data Engineer - <Name> - <Notice Period>" with your details. → { text, missing } */
export function fillSubject(wanted, values) {
  const missing = [];
  const look = (raw) => {
    const k = SUBJECT_KEYS.find(([, re]) => re.test(norm(raw)));
    if (!k) return null;
    if (!values[k[0]]) missing.push(k[0]);
    return values[k[0]] || '';
  };
  let t = String(wanted || '').replace(/[<[{(]\s*([^<>[\]{}()]{2,40}?)\s*[>\]})]/g, (m, inner) => { const v = look(inner); return v == null ? m : v; });
  t = t.split(/(\s*[|_/–—,]\s*|\s+-\s+|-(?=[A-Z<[]))/).map((p, i) => { if (i % 2) return p; const v = look(p); return v == null ? p : v; }).join('');
  return { text: line(t.replace(/\s{2,}/g, ' '), 180), missing: uniq(missing) };
}

/** Your résumé's own points that best show what the job asks for (used as they are, never reworded). */
export function evidence(job, parsed, max = 3) {
  const must = new Set(arr(job.skills && job.skills.must));
  const nice = new Set(arr(job.skills && job.skills.nice));
  const jt = roleOf(job.title);
  return arr(parsed && parsed.bullets)
    .map((b, i) => ({ b, score: b.skills.reduce((a, s) => a + (must.has(s) ? 2 : nice.has(s) ? 1 : 0), 0) + (b.metric ? 1.5 : 0) + (b.section === 'experience' ? 1 : 0) + (jt && jt === parsed.role ? 0.3 : 0) - i * 0.03 - (b.text.length > 300 ? 1.5 : 0) }))
    .filter((x) => x.b.text.length > 40 && x.score > 0.6 && (x.b.section !== 'achievements' || x.b.metric))
    .sort((a, b) => b.score - a.score).slice(0, max).map((x) => x.b.text.replace(/\s+/g, ' ').replace(/[;,]$/, '.'));
}

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || '';
const greet = (person) => (person ? `Hi ${firstName(person)},` : 'Dear Hiring Team,');

/** File name the employer sees: "Aarav-Mehta-Data-Engineer.pdf". */
export function resumeFileName(profile, parsed, resume, ext = 'pdf') {
  const name = (profile && profile.name) || (parsed && parsed.name) || 'Resume';
  const role = (resume && resume.label) || roleLabel(parsed && parsed.role);
  const slug = (s) => String(s).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${[slug(name), role && role !== 'Other' ? slug(role) : 'Resume'].filter(Boolean).join('-').slice(0, 80)}.${ext}`;
}

/**
 * The application email. → { to, subject, body, missing: [{ id, label }] }; `missing` lists details the post asks for that
 * aren't in your profile yet (such an email is never sent automatically).
 */
export function applicationEmail({ job, resume, profile = {}, match = null, extraLine = '' }) {
  const parsed = (resume && resume.parsed) || null;
  const name = line(profile.name, 80) || (parsed && parsed.name) || '';
  const a = answersFor(profile, parsed, job);
  const title = line(job.title, 120) || (resume && resume.label) || 'the open';
  const missing = [];
  let subject = `Application for ${title}${name ? ` – ${name}` : ''}${a.total_exp && a.total_exp !== 'Fresher' ? ` (${a.total_exp})` : ''}`;
  if (job.subject) {
    const f = fillSubject(job.subject, { ...a, name, title });
    if (f.text) subject = f.text;
    missing.push(...f.missing);
  }
  const now = parsed && parsed.jobs.find((j) => j.current && !j.intern);
  const role = line(profile.title, 80) || (now && now.title) || (parsed && parsed.headline) || '';
  const have = arr(match && match.have).filter((s) => !['Git', 'Agile'].includes(s));
  const used = new Set(arr(parsed && parsed.skills).filter((s) => s.used).map((s) => s.label));
  const working = have.filter((s) => used.has(s));
  const alsoKnow = have.filter((s) => !used.has(s));
  const intro = [`${['post', 'share', 'search'].includes(job.source) ? 'I saw your post and would' : 'I’d'} like to apply for the ${title} role${job.company ? ` at ${job.company}` : ''}.`];
  if (role && a.total_exp && a.total_exp !== 'Fresher') intro.push(`I’m ${an(role)} ${role} with ${a.total_exp} of experience${working.length >= 2 ? `, working with ${listOf(working, 4)}` : ''}.`);
  else if (parsed && parsed.gradYear) intro.push(`I ${parsed.gradYear > new Date().getFullYear() ? 'graduate' : 'graduated'} in ${parsed.gradYear}${working.length >= 2 ? ` and have built projects with ${listOf(working, 4)}` : ''}.`);
  else if (working.length >= 2) intro.push(`I work with ${listOf(working, 5)}.`);
  const points = evidence(job, parsed);
  const parts = [intro.join(' ')];
  if (points.length) parts.push(`Some work that fits this role:\n${points.map((p) => `• ${p}`).join('\n')}`);
  if (alsoKnow.length && have.length >= 3) parts.push(`From your list I also know ${listOf(alsoKnow, 5)}.`);
  const asks = arr(job.asks);
  if (asks.length) {
    const rows = asks.map((id) => { if (!a[id]) missing.push(id); return a[id] ? `${ASK_LABELS[id]}: ${a[id]}` : ''; }).filter(Boolean);
    if (rows.length) parts.push(`The details you asked for:\n${rows.join('\n')}`);
  }
  if (extraLine) parts.push(line(extraLine, 300));
  parts.push(`My résumé is attached.${!asks.includes('notice') && a.notice ? (a.notice === 'Immediate' ? ' I can join immediately.' : ` My notice period is ${a.notice}.`) : ''} I’d be glad to talk whenever it suits you.`);
  const sign = [name, line(profile.phone, 30) || (parsed && parsed.phone), profile.email || (parsed && parsed.email), a.linkedin, asks.includes('github') ? '' : a.github].filter(Boolean);
  return {
    to: job.applyTo || '', subject, body: `${greet(job.person)}\n\n${parts.join('\n\n')}\n\nRegards,\n${sign.join('\n')}`,
    missing: uniq(missing).map((id) => ({ id, label: ASK_LABELS[id] || id })),
  };
}

/** A short nudge sent in the same email thread. */
export function followUpEmail({ job, application, profile = {}, parsed = null }) {
  const name = line(profile.name, 80) || (parsed && parsed.name) || '';
  const when = application && application.sent_at ? new Date(application.sent_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' }) : '';
  return { subject: `Re: ${application && application.subject ? application.subject : `Application for ${job.title}`}`, body: `${greet(job.person)}\n\nI applied for the ${job.title} role${job.company ? ` at ${job.company}` : ''}${when ? ` on ${when}` : ''} and wanted to check whether there’s any update. I’m still very interested, and happy to share anything else that helps.\n\nRegards,\n${name}` };
}

const wants = (text) => {
  const t = String(text || '');
  const ids = [];
  const test = [['total_exp', /\b(?:total|overall|years of|how many years|your) (?:years of )?exp(?:erience)?\b/i], ['relevant_exp', /\brelevant exp/i], ['ctc', /\b(?:current|present) (?:ctc|salary|package|compensation)|\bcctc\b/i], ['ectc', /\bexpected (?:ctc|salary|package|compensation)|\bectc\b|\bcurrent (?:and|&|\/) expected\b/i], ['notice', /\bnotice period\b|\bhow soon\b|\blast working|\bjoin(?:ing)? (?:date|immediately)/i], ['location', /\b(?:current )?location\b|\bwhere are you (?:based|located)/i], ['pref_location', /\brelocat/i], ['phone', /\b(?:contact|phone|mobile) (?:number|no)|\bnumber to (?:reach|call)/i], ['reason', /\breason for (?:change|leaving|switch)/i], ['offers', /\boffers? in hand/i]];
  for (const [id, re] of test) if (re.test(t)) ids.push(id);
  return ids;
};

/**
 * Draft answer to a recruiter (LinkedIn message or email). tone: 'yes' | 'later' | 'interview'. → { text, missing }
 */
export function recruiterReply({ message = '', person = '', job = null, profile = {}, parsed = null, tone = 'yes', attach = false }) {
  const a = answersFor(profile, parsed, job);
  const hi = `Hi ${firstName(person) || 'there'},`;
  const sign = line(profile.name, 80) || (parsed && parsed.name) || '';
  if (tone === 'later') return { text: `${hi}\n\nThank you for thinking of me. I’m not looking to move right now, but I’d be happy to stay in touch for the future.\n\nRegards,\n${sign}`, missing: [] };
  const missing = [];
  const rows = wants(message).map((id) => { if (!a[id]) { missing.push({ id, label: ASK_LABELS[id] }); return ''; } return `${ASK_LABELS[id]}: ${a[id]}`; }).filter(Boolean);
  const about = job && job.title ? ` the ${job.title} role${job.company ? ` at ${job.company}` : ''}` : ' this role';
  const text = tone === 'interview'
    ? `${hi}\n\nThank you — I’d be glad to talk about${about}. ${line(profile.availability, 160) || 'I’m available on weekdays; please share a time that works for you.'}${a.phone ? `\n\nYou can reach me on ${a.phone}.` : ''}\n\nRegards,\n${sign}`
    : `${hi}\n\nThank you for reaching out. I’m interested in${about} and would like to know more.${rows.length ? `\n\n${rows.join('\n')}` : ''}\n\n${attach ? 'I’ve attached my latest résumé.' : a.linkedin ? 'I can send my latest résumé — which email address suits you best?' : 'I can send my latest résumé by email.'}\n\nRegards,\n${sign}`;
  return { text, missing };
}

/** Asking someone you know for a referral. */
export function referralMessage({ contact, job, profile = {}, parsed = null, match = null }) {
  const y = years(yearsOf(profile, parsed));
  const skills = listOf(arr(match && match.have), 3);
  return `Hi ${firstName(contact.name)},\n\nHope you’re doing well! I saw that ${contact.company || job.company} is hiring for ${an(job.title)} ${job.title}, and it looks like a good fit for me${y || skills ? ` — I have ${[y && `${y} of experience`, skills && `hands-on work with ${skills}`].filter(Boolean).join(' and ')}` : ''}.\n\nWould you be comfortable referring me? I can send my résumé and a short note you can forward${job.url ? `. The job: ${job.url}` : '.'}\n\nNo pressure at all if it isn’t possible. Thank you!\n${firstName(profile.name || (parsed && parsed.name))}`;
}

/** A connection note that fits LinkedIn's limit (200 characters on free accounts). */
export function connectNote({ person = '', job, profile = {} }) {
  return cut(`Hi ${firstName(person) || 'there'}, I’ve applied for the ${dropLevel(job.title) ? job.title : 'open'} role${job.company ? ` at ${job.company}` : ''} and would love to connect. Thanks, ${firstName(profile.name)}`, 200);
}

export const mailDomainIsPersonal = (email) => FREE_MAIL.has(emailDomain(email));
