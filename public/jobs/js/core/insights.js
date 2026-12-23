// What your job search is telling you: how applications move along, which résumé gets answers, what to follow up today,
// and what to learn next. Pure.
import { arr, listOf, plural, sameCompany, uniq } from './text.js';
import { skillGaps } from './match.js';
import { roleOf, roleLabel } from './roles.js';
import { localTime } from './autopilot.js';

export const STAGES = [
  { id: 'applied', label: 'Applied', icon: 'send' }, { id: 'replied', label: 'In touch', icon: 'forum' }, { id: 'interview', label: 'Interview', icon: 'event' },
  { id: 'offer', label: 'Offer', icon: 'celebration' }, { id: 'rejected', label: 'Not selected', icon: 'block' },
];
const RANK = { applied: 1, viewed: 1, replied: 2, interview: 3, offer: 4 };
export const stageOf = (a) => a.stage || 'applied';
export const isSent = (a) => a.status === 'sent' || a.status === 'done';
const sentAt = (a) => Date.parse(a.sent_at || a.created_at || 0);

/** Applied → answered → interview → offer, with rates. A rejection counts as an answer. */
export function funnel(applications) {
  const list = arr(applications).filter(isSent);
  const best = (a) => Math.max(RANK[stageOf(a)] || 0, ...arr(a.events).map((e) => RANK[e.stage] || 0));
  const n = list.length;
  const answered = list.filter((a) => best(a) >= 2 || stageOf(a) === 'rejected').length;
  const interviews = list.filter((a) => best(a) >= 3).length;
  const offers = list.filter((a) => best(a) >= 4).length;
  return { applied: n, answered, interviews, offers, answerRate: n ? answered / n : 0, interviewRate: n ? interviews / n : 0 };
}

/** Applications to nudge: sent `days`+ ago, nothing back, not nudged yet, still fresh enough to matter. */
export function followUps(applications, { days = 7, now = Date.now() } = {}) {
  return arr(applications).filter((a) => isSent(a) && stageOf(a) === 'applied' && !a.followed_up_at && now - sentAt(a) >= days * 864e5 && now - sentAt(a) <= 45 * 864e5)
    .sort((a, b) => sentAt(b) - sentAt(a));
}

function compare(applications, keyOf, labelOf) {
  const by = new Map();
  for (const a of arr(applications).filter(isSent)) { const k = keyOf(a); if (!k) continue; if (!by.has(k)) by.set(k, []); by.get(k).push(a); }
  return [...by].map(([k, list]) => ({ key: k, label: labelOf(k), ...funnel(list) })).sort((a, b) => b.answerRate - a.answerRate || b.applied - a.applied);
}
export const byResume = (applications, resumes) => compare(applications, (a) => a.resume_id, (id) => (arr(resumes).find((r) => r.id === id) || { label: 'Removed résumé' }).label);
export const byRole = (applications) => compare(applications, (a) => roleOf(a.title) || 'other', (id) => (id === 'other' ? 'Other roles' : roleLabel(id)));
const METHOD = { email: 'Emailed directly', site: 'Company website', linkedin: 'LinkedIn', form: 'Online form', other: 'Other' };
export const byMethod = (applications) => compare(applications, (a) => a.method || 'other', (m) => METHOD[m] || METHOD.other);

/** Applications per day for the last `days` days: [{ date, n }]. */
export function perDay(applications, { days = 28, now = Date.now(), tz = 'Asia/Kolkata' } = {}) {
  const counts = {};
  for (const a of arr(applications).filter(isSent)) { const d = localTime(sentAt(a), tz).date; counts[d] = (counts[d] || 0) + 1; }
  return Array.from({ length: days }, (_, i) => { const date = localTime(now - (days - 1 - i) * 864e5, tz).date; return { date, n: counts[date] || 0 }; });
}

/** Kinds of jobs that keep showing up without a matching résumé: [{ role, label, jobs }]. */
export function uncoveredRoles(jobs, resumes) {
  const mine = new Set(arr(resumes).flatMap((r) => [roleOf(r.label), r.parsed && r.parsed.role]).filter(Boolean));
  const count = {};
  for (const j of arr(jobs)) { const r = roleOf(j.title); if (r && !mine.has(r)) count[r] = (count[r] || 0) + 1; }
  return Object.entries(count).filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1]).map(([role, n]) => ({ role, label: roleLabel(role), jobs: n }));
}

/** People you know at a company (from your own LinkedIn data export). */
export const contactsAt = (contacts, company) => (company ? arr(contacts).filter((c) => sameCompany(c.company, company)) : []);

/** Plain-English takeaways, only when there's enough data behind them. [{ tone, icon, title, body, to? }] */
export function takeaways({ jobs = [], applications = [], resumes = [], contacts = [], profile = {}, now = Date.now(), people = (c) => contactsAt(contacts, c) }) {
  const out = [];
  const f = funnel(applications);
  const res = byResume(applications, resumes).filter((r) => r.applied >= 5);
  if (res.length >= 2 && res[0].answerRate >= res[res.length - 1].answerRate + 0.15) out.push({ tone: 'win', icon: 'description', title: `“${res[0].label}” gets the most answers`, body: `${Math.round(res[0].answerRate * 100)}% of ${res[0].applied} applications were answered, against ${Math.round(res[res.length - 1].answerRate * 100)}% for “${res[res.length - 1].label}”.`, to: '/resumes' });
  const m = byMethod(applications).filter((r) => r.applied >= 5);
  const mail = m.find((x) => x.key === 'email');
  const li = m.find((x) => x.key === 'linkedin');
  if (mail && li && mail.answerRate >= li.answerRate + 0.1) out.push({ tone: 'tip', icon: 'mail', title: 'Direct emails work better for you', body: `${Math.round(mail.answerRate * 100)}% of emailed applications were answered, against ${Math.round(li.answerRate * 100)}% on LinkedIn. Prefer posts that name a person or an address.` });
  if (f.applied >= 20 && f.answerRate < 0.05) out.push({ tone: 'warn', icon: 'tips_and_updates', title: 'Few answers so far', body: `${plural(f.answered, 'answer')} from ${f.applied} applications. Raise your minimum match, tailor the résumé for your top few jobs each week, and ask people you know for referrals.`, to: '/autopilot' });
  const gap = skillGaps(jobs, resumes, profile).filter((g) => g.share >= 0.25)[0];
  if (gap) out.push({ tone: 'tip', icon: 'school', title: `${gap.skill} keeps coming up`, body: `It’s in ${gap.jobs} of your jobs (${Math.round(gap.share * 100)}%) but in none of your résumés. If you know it, add it; if not, it’s the most useful thing to learn next.`, to: '/insights' });
  const role = uncoveredRoles(jobs, resumes)[0];
  if (role) out.push({ tone: 'tip', icon: 'note_add', title: `No résumé for ${role.label} jobs`, body: `${role.jobs} of your jobs are ${role.label} roles. A résumé written for them would match much better.`, to: '/resumes' });
  const warm = jobs.filter((j) => ['new', 'saved'].includes(j.status) && people(j.company).length);
  const places = uniq(warm.map((j) => j.company));
  if (places.length) out.push({ tone: 'win', icon: 'group', title: `You know someone at ${plural(places.length, 'company', 'companies')} hiring now`, body: `${places.length > 3 ? `${places.slice(0, 3).join(', ')} and ${places.length - 3} more` : listOf(places)}. A referral usually gets a faster look than a cold application.`, to: '/jobs?show=people' });
  const due = followUps(applications, { now });
  if (due.length >= 3) out.push({ tone: 'tip', icon: 'schedule_send', title: `${due.length} applications could use a follow-up`, body: 'A short, polite nudge after a week is normal and often gets the first answer.', to: '/applications?show=follow' });
  return out;
}
