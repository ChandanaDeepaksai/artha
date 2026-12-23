// The jobs coach: what the AI sees (a compact summary of your own job search), suggestions, and the built-in answers used
// when the online AI isn't available.
import { allViews, waiting, queued, sentApps, dueFollowUps, needReply, interviews, mainResumes, profileNow, rulesNow, gmailState, getJ, whenText, agoText, peopleAt } from './store.js';
import { funnel, byResume, byRole, takeaways, uncoveredRoles } from './core/insights.js';
import { skillGaps } from './core/match.js';
import { noticeText } from './core/letters.js';
import { arr, cut, listOf, plural } from './core/text.js';

export const JOBS_PROMPTS = ['What should I do first today?', 'Which jobs fit me best?', 'Which résumé gets the most answers?', 'What should I learn next?', 'Who should I follow up with?', 'How do I answer “expected CTC”?'];

const jobLine = (v) => `${v.match ? `${v.match.score}% ` : ''}${v.job.title}${v.job.company ? ` at ${v.job.company}` : ''}`;
const appLine = (a) => `${a.title}${a.company ? ` at ${a.company}` : ''}`;

/** Addresses and phone numbers have no business in an AI prompt. */
const scrub = (v) => (typeof v === 'string' ? v.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '(address)').replace(/\+?\d[\d\s-]{8,}\d/g, (n) => (n.replace(/\D/g, '').length >= 10 && !/^20\d\d-/.test(n) ? '(number)' : n)) : Array.isArray(v) ? v.map(scrub) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, scrub(x)])) : v);

/** A small summary for the AI: never the résumé text, addresses or phone numbers; messages and answers only as their first words. */
export function jobsContext() {
  const s = getJ();
  const p = profileNow();
  const r = rulesNow();
  const w = waiting();
  const jobs = s.jobs.map((j) => ({ title: j.title, company: j.company, skills: (j.facts || {}).skills, status: j.status }));
  return scrub({
    now: new Date().toString().slice(0, 21), mode: s.mode,
    profile: { targetRoles: arr(p.roles), cities: arr(p.cities), relocate: !!p.relocate, noticePeriod: noticeText(p.noticeDays), currentCtcLpa: p.ctc || null, expectedCtcLpa: p.ectc || null, minimumLpa: p.minLpa || null },
    resumes: mainResumes().map((x) => ({ label: x.label, years: x.parsed.years, title: x.parsed.title, skills: arr(x.parsed.skills).slice(0, 18).map((k) => k.label) })),
    autoApply: { mode: r.mode, paused: r.paused, minimumMatch: r.minScore, perDay: r.perDay, gmail: gmailState().id },
    bestJobs: [...w.mail, ...w.tap].slice(0, 10).map((v) => ({ title: v.job.title, company: v.job.company, match: v.match && v.match.score, why: v.match && v.match.why, missingSkills: v.match && v.match.missing.slice(0, 5), howToApply: v.job.method, resume: v.resume && v.resume.label, knowSomeone: v.people.length > 0, needs: v.decision.reasons.filter((x) => !x.ok).map((x) => x.text).slice(0, 3) })),
    goingOut: queued().slice(0, 6).map((a) => ({ job: appLine(a), when: whenText(a.send_after) })),
    applications: { ...funnel(sentApps()), recent: sentApps().slice(0, 12).map((a) => ({ job: appLine(a), stage: a.stage, sent: agoText(a.sent_at), via: a.method, lastAnswer: a.last_reply ? cut(a.last_reply.text, 160) : null })) },
    byResume: byResume(sentApps(), s.resumes), byRole: byRole(sentApps()),
    followUpsDue: dueFollowUps().slice(0, 8).map(appLine), interviews: interviews().slice(0, 5).map((a) => ({ job: appLine(a), when: whenText(a.interview_at) })),
    messages: needReply().slice(0, 6).map((n) => ({ from: n.person || n.title, role: n.role, says: cut(n.body, 200) })),
    skillsToLearn: skillGaps(jobs, mainResumes(), p).slice(0, 8), rolesWithoutResume: uncoveredRoles(jobs, mainResumes()),
  });
}

export function jobsSuggestions() {
  const out = [];
  const w = waiting();
  if (interviews()[0]) out.push({ icon: 'event', tone: 'win', title: `Prepare for ${interviews()[0].company || interviews()[0].title}`, body: `Interview ${whenText(interviews()[0].interview_at)}`, prompt: `Help me prepare for my interview for ${appLine(interviews()[0])}. What will they ask, based on my résumé?` });
  if (w.mail.length + w.tap.length) out.push({ icon: 'work', title: 'Pick my top three jobs for today', body: `${plural(w.mail.length + w.tap.length, 'good match', 'good matches')} waiting`, prompt: 'Which three jobs should I apply to first today, and why?' });
  if (dueFollowUps().length) out.push({ icon: 'schedule_send', title: 'Write a follow-up', body: `${plural(dueFollowUps().length, 'application')} without an answer`, prompt: `Write a short, polite follow-up for ${appLine(dueFollowUps()[0])}.` });
  out.push({ icon: 'insights', title: 'How is my job search going?', body: 'Answers, interviews and what to change', prompt: 'How is my job search going, and what should I change?' });
  return out;
}

/** Built-in answers from your own data: used when the online AI is off, busy or unreachable. */
export function jobsAnswer(q) {
  const t = String(q || '').toLowerCase();
  const s = getJ();
  const w = waiting();
  const top = [...w.mail, ...w.tap].sort((a, b) => b.match.score - a.match.score);
  const f = funnel(sentApps());
  const p = profileNow();
  if (!mainResumes().length) return 'Start by adding your résumés: open **Résumés** and upload one PDF or Word file for each kind of job. Everything else builds on them.';
  if (/first|today|next step|should i do|start/.test(t)) {
    const steps = [];
    if (interviews()[0]) steps.push(`**Prepare for ${appLine(interviews()[0])}** — ${whenText(interviews()[0].interview_at)}.`);
    if (needReply().length) steps.push(`**Answer ${plural(needReply().length, 'message')}** on LinkedIn (${listOf(needReply().slice(0, 3).map((n) => n.person || n.title), 3)}).`);
    if (w.mail.length) steps.push(`**Approve ${plural(w.mail.length, 'email')}** — best: ${jobLine(w.mail[0])}.`);
    if (w.tap.length) steps.push(`**Apply to ${plural(w.tap.length, 'job')} yourself** in *Apply now* — best: ${jobLine(w.tap[0])}.`);
    if (dueFollowUps().length) steps.push(`**Follow up** on ${plural(dueFollowUps().length, 'application')}.`);
    return steps.length ? steps.map((x, i) => `${i + 1}. ${x}`).join('\n') : 'Nothing needs you right now. Share a few LinkedIn posts to Artha, or add companies to watch in **Connections**.';
  }
  if (/follow.?up|nudge|remind/.test(t)) return dueFollowUps().length ? `No answer yet from:\n${dueFollowUps().slice(0, 6).map((a) => `- **${appLine(a)}** — applied ${agoText(a.sent_at)}`).join('\n')}\n\nOpen **Applications → Follow up** and Artha writes the message for you.` : 'Nobody to follow up with yet. Artha suggests it when an application has been quiet for a week.';
  if (/which r[eé]sum[eé]|r[eé]sum[eé].*(best|most|answers|work)/.test(t)) { const rows = byResume(sentApps(), s.resumes); return rows.length ? `${rows.map((r) => `- **${r.label}**: ${r.answered} of ${r.applied} answered, ${plural(r.interviews, 'interview')}`).join('\n')}${rows.some((r) => r.applied < 5) ? '\n\nThat’s still a small number of applications, so treat it as a hint.' : ''}` : 'No applications yet, so there’s nothing to compare.'; }
  if (/learn|skill|gap|missing/.test(t)) { const g = skillGaps(s.jobs.map((j) => ({ title: j.title, skills: (j.facts || {}).skills })), mainResumes(), p); return g.length ? `Asked for in your jobs but not in your résumés:\n${g.slice(0, 6).map((x) => `- **${x.skill}** — ${plural(x.jobs, 'job')}${x.near ? ` (you have ${x.near}, which is close)` : ''}`).join('\n')}\n\nIf you already know one, add it in **Profile & answers**.` : 'No skill is missing often enough to stand out yet. More jobs with full descriptions will show a pattern.'; }
  if (/ctc|salary|pay|expected/.test(t)) return `${p.ectc ? `Your saved expectation is **₹${p.ectc} LPA**${p.ctc ? ` (current ₹${p.ctc} LPA)` : ''}.` : 'You haven’t saved an expected CTC yet — add it in **Profile & answers**.'}\n\n- If a form needs a number, give your target, not the lowest you’d take.\n- In a call, ask for their range first: “What range is budgeted for this role?”\n- Give one number with a reason: scope, current pay and what similar roles offer.`;
  if (/fit|best job|which job|top/.test(t)) return top.length ? `Your best open matches:\n${top.slice(0, 5).map((v) => `- **${jobLine(v)}** — ${v.match.why}${v.people.length ? `; you know ${v.people[0].name} there` : ''}`).join('\n')}` : 'No open matches above your minimum right now. Lower it a little in **Auto-apply**, or add more job alerts on LinkedIn.';
  if (/know|referr|connection/.test(t)) { const warm = top.filter((v) => v.people.length); return warm.length ? warm.slice(0, 5).map((v) => `- **${jobLine(v)}** — ${listOf(peopleAt(v.job.company).slice(0, 3).map((c) => c.name), 3)}`).join('\n') : 'None of your open matches are at companies where you know someone (import your LinkedIn connections in **Connections** to check).'; }
  if (/interview/.test(t)) return interviews().length ? `${interviews().map((a) => `- **${appLine(a)}** — ${whenText(a.interview_at)}`).join('\n')}\n\nOpen the job and tap **Interview prep** for questions based on your own résumé.` : 'No interviews on the calendar. When one comes, add its time in **Applications** and Artha prepares questions from your résumé.';
  const tips = takeaways({ jobs: s.jobs.map((j) => ({ title: j.title, company: j.company, status: j.status, skills: (j.facts || {}).skills })), applications: sentApps(), resumes: mainResumes(), profile: p, people: peopleAt });
  return `**${f.applied}** applications, **${f.answered}** answered, **${f.interviews}** interviews. ${queued().length ? `${plural(queued().length, 'email')} going out. ` : ''}${top.length ? `${plural(top.length, 'good match', 'good matches')} waiting for you.` : ''}${tips.length ? `\n\n${tips.slice(0, 3).map((x) => `- **${x.title}** — ${x.body}`).join('\n')}` : ''}`;
}
