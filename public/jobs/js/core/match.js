// How well a job fits: skills, kind of role, experience, place and pay — with the reasons, and the things that rule a job
// out. The same function picks which of your résumés to send. Everything is explainable; no AI involved. Pure.
import { arr, uniq, sameCompany, norm, plural, clamp } from './text.js';
import { coverage, relatedSkills, skillInfo } from './skills.js';
import { roleOf, roleInfo, roleCloseness, titleCloseness, seniorityOf } from './roles.js';
import { sameArea } from './places.js';

const LIGHT = new Set(['Git', 'Agile', 'Code Review', 'Leadership', 'Stakeholder Management', 'Project Management', 'Linux', 'Data Structures & Algorithms', 'System Design', 'Excel', 'Dashboards', 'KPIs & Metrics', 'Test Automation', 'Unit Testing']);
export const LEVELS = [[80, 'Strong match', 'pos'], [65, 'Good match', 'brand'], [50, 'Stretch', 'warn'], [0, 'Weak match', 'neg']];
export const levelOf = (score) => LEVELS.find(([min]) => score >= min);

const fmtYears = (y) => `${Math.round(y * 10) / 10}`;
export const yearsText = (y) => (!y ? '' : y.max != null && y.max !== y.min ? (y.min === 0 && y.max <= 1 ? 'Freshers' : `${fmtYears(y.min)}–${fmtYears(y.max)} years`) : y.min === 0 ? 'Freshers' : `${fmtYears(y.min)}+ years`);

/** Which of several jobs in one post suits you best: [{ title, years }] → one of them. */
export function bestRole(roles, resumes) {
  const mine = arr(resumes).filter((r) => r && r.parsed && r.active !== false);
  const fit = (t) => Math.max(0, ...mine.flatMap((r) => [titleCloseness(t, r.label || ''), titleCloseness(t, r.parsed.title || '') * 0.9]));
  return roles.map((r, i) => ({ r, i, n: fit(r.title) })).sort((a, b) => b.n - a.n || a.i - b.i)[0].r;
}

/** Skills this person can honestly claim: in the résumé, plus the ones they confirmed in their profile. */
export function knownSkills(resume, profile = {}) {
  return new Set([...arr(resume && resume.skills).map((s) => s.label), ...arr(profile.skills)]);
}

function skillPart(job, resume, profile) {
  const light = !['pm', 'projectm', 'ba', 'ops', 'hr', 'sales', 'qa', 'da'].includes(roleOf(job.title));
  let must = arr(job.skills && job.skills.must).slice(0, 14);
  const nice = arr(job.skills && job.skills.nice).slice(0, 8);
  let guessed = false;
  if (must.length < 3) {
    // Only a title to go on: compare with what that kind of job usually needs, and say so.
    const info = roleInfo(roleOf(job.title));
    if (info) { must = uniq([...must, ...info.skills.slice(0, 6)]); guessed = true; }
  }
  const known = knownSkills(resume, profile);
  const used = new Set(arr(resume && resume.skills).filter((s) => s.used).map((s) => s.label));
  let got = 0;
  let all = 0;
  const have = []; const close = []; const missing = [];
  for (const [list, base] of [[must, 1], [nice, 0.4]]) {
    for (const s of list) {
      const w = base * (light && LIGHT.has(s) ? 0.4 : 1);
      const c = coverage(s, known);
      all += w;
      got += w * (c === 1 ? (used.has(s) ? 1 : 0.88) : c);
      if (c === 1) have.push(s);
      else if (c) close.push({ want: s, have: relatedSkills(s).find((r) => known.has(r)), nice: list === nice });
      else missing.push({ skill: s, nice: list === nice });
    }
  }
  return { value: all ? got / all : 0.5, have, close, missing: missing.filter((m) => !m.nice).map((m) => m.skill), niceMissing: missing.filter((m) => m.nice).map((m) => m.skill), guessed, wanted: must.length };
}

function rolePart(job, resume, label) {
  const names = uniq([label, resume && resume.headline, resume && resume.title].filter(Boolean));
  return Math.max(roleCloseness(roleOf(job.title), resume && resume.role), ...names.map((n) => titleCloseness(job.title, n)), 0);
}

function yearsPart(job, years) {
  const said = job.years;
  const implied = seniorityOf(job.title);
  const need = said || (implied.min != null ? { min: implied.min, max: implied.max, implied: true } : null);
  if (!need || years == null) return { value: 0.75, need: null, gap: 0 };
  const gap = Math.max(0, need.min - years);
  const over = need.max != null ? years - need.max : 0;
  const value = gap > 0 ? (gap <= 0.5 ? 0.9 : gap <= 1 ? 0.7 : gap <= 2 ? 0.35 : 0.08) : over > 5 ? 0.45 : over > 2 ? 0.7 : 1;
  return { value, need, gap: Math.round(gap * 10) / 10, over };
}

function placePart(job, profile) {
  const cities = arr(job.cities);
  const mine = uniq([...arr(profile.cities), profile.location].filter(Boolean));
  const home = profile.country || 'India';
  const abroad = arr(job.countries).length > 0 && !arr(job.countries).includes(home);
  if (job.mode === 'remote' && !abroad) return { value: profile.remoteOk === false ? 0.6 : 1, note: 'Remote' };
  if (abroad) return { value: 0.1, block: `Based in ${job.countries[0]}`, note: job.countries[0] };
  if (!cities.length) return { value: 0.75, note: '' };
  const near = cities.find((c) => mine.some((m) => sameArea(c, m)));
  if (near) return { value: 1, note: near };
  if (!mine.length) return { value: 0.75, note: cities[0] };
  if (profile.relocate) return { value: 0.85, note: `${cities[0]} (relocation)` };
  return { value: 0.25, block: `In ${cities.slice(0, 2).join(' / ')} — not one of your cities`, note: cities[0] };
}

function freshPart(job, now) {
  if (!job.postedAt) return 0.8;
  const days = (now - Date.parse(job.postedAt)) / 864e5;
  return !Number.isFinite(days) ? 0.8 : days <= 3 ? 1 : days <= 14 ? 0.8 : days <= 30 ? 0.5 : 0.2;
}

/** Why this job can't be applied to automatically. `hard` ones are never sent; the others need your eyes first. */
function blockersFor(job, years, place, profile, rules, now) {
  const out = [];
  const add = (code, text, hard = true) => out.push({ code, text, hard });
  const never = [...arr(profile.employers), ...arr(rules.exclude)];
  const hit = job.company && never.find((c) => sameCompany(c, job.company));
  if (hit) add('company', arr(profile.employers).some((c) => sameCompany(c, job.company)) ? `${job.company} is your current employer or client` : `You asked to skip ${job.company}`);
  const words = arr(rules.excludeWords).filter((w) => w && ` ${norm(`${job.title} ${job.employment}`)} `.includes(` ${norm(w)} `));
  if (words.length) add('word', `Contains “${words[0]}”, which you skip`);
  const maxGap = Number.isFinite(rules.maxGap) ? rules.maxGap : 1;
  if (years.gap > maxGap) add('years', `Asks for ${years.need.implied ? `a ${seniorityOf(job.title).label.toLowerCase()} level (about ${yearsText(years.need)})` : yearsText(years.need)} — you have ${profile.shownYears}`);
  if (place.block) add('place', place.block);
  const min = Number(profile.minLpa) > 0 ? Number(profile.minLpa) * 1e5 : 0;
  if (min && job.salary && job.salary.currency === 'INR' && job.salary.max && job.salary.max < min && job.employment !== 'internship') add('pay', `Pays less than your minimum of ₹${profile.minLpa} LPA`);
  if (job.employment === 'internship' && years.have >= 1) add('intern', 'It’s an internship');
  for (const r of arr(job.restrictions)) {
    if (r.code === 'batch') { if (profile.gradYear && !arr(r.years).includes(Number(profile.gradYear))) add('batch', `${r.text} — you graduated in ${profile.gradYear}`); else if (!profile.gradYear) add('batch', r.text, false); } else if (r.code === 'visa' && !arr(job.countries).some((c) => c !== (profile.country || 'India'))) { /* irrelevant at home */ } else add(r.code, r.text, r.code === 'clearance' || r.code === 'work_auth');
  }
  for (const r of arr(job.risks)) add(`risk:${r.code}`, r.text, !!r.high);
  const notice = Number(profile.noticeDays);
  if (job.notice && Number.isFinite(notice) && notice > job.notice.days + 15) add('notice', `${job.notice.text} wanted — your notice period is ${notice} days`, job.notice.strict);
  if (job.deadline && Date.parse(job.deadline) < now) add('closed', 'The last date to apply has passed');
  if (job.closed) add('closed', 'No longer accepting applications');
  return out;
}

/** Compares one job with one résumé. resume: { id, label, parsed }. */
export function matchJob(job, resume, profile = {}, rules = {}, now = Date.now()) {
  const parsed = (resume && resume.parsed) || null;
  const have = Number.isFinite(profile.years) ? profile.years : parsed ? parsed.years : null;
  const prof = { ...profile, shownYears: have == null ? 'not said' : have < 1 ? (have ? `${plural(Math.round(have * 12), 'month')}` : 'none yet') : `${plural(Math.round(have * 10) / 10, 'year')}` };
  const sk = skillPart(job, parsed, profile);
  const role = rolePart(job, parsed, resume && resume.label);
  const yrs = { ...yearsPart(job, have), have };
  const place = placePart(job, profile);
  const fresh = freshPart(job, now);
  const raw = 100 * (0.46 * sk.value + 0.25 * role + 0.16 * yrs.value + 0.09 * place.value + 0.04 * fresh);
  const confidence = sk.guessed ? 'low' : job.full && sk.wanted >= 4 ? 'high' : 'medium';
  const blockers = blockersFor(job, yrs, place, prof, rules, now);
  // A deal-breaker shouldn't hide behind a high number: experience far off, or the wrong kind of work.
  let score = role < 0.35 ? Math.min(raw, 45) : raw;
  if (yrs.gap > 2) score = Math.min(score, 58);
  if (confidence === 'low') score = Math.min(score, 82);
  score = Math.round(clamp(score, 0, 99));
  const [, label, tone] = confidence === 'low' && score >= 65 ? [65, 'Likely match', 'brand'] : levelOf(score); // only the title is known
  return {
    score, label, tone, confidence, resumeId: resume ? resume.id : null,
    parts: { skills: Math.round(sk.value * 100), role: Math.round(role * 100), years: Math.round(yrs.value * 100), place: Math.round(place.value * 100) },
    have: sk.have, close: sk.close, missing: sk.missing, niceMissing: sk.niceMissing, guessed: sk.guessed, wanted: sk.wanted,
    years: yrs.need, gap: yrs.gap, placeNote: place.note || '', blockers, why: whyText(job, sk, yrs, place, prof),
  };
}

function whyText(job, sk, yrs, place, prof) {
  const bits = [];
  if (sk.guessed) bits.push('Judged from the title only');
  else if (sk.have.length) bits.push(`You have ${sk.have.length} of ${sk.have.length + sk.close.length + sk.missing.length + sk.niceMissing.length} skills`);
  else bits.push('None of the listed skills are in your résumé');
  if (yrs.need && !yrs.need.implied) bits.push(yrs.gap ? `asks ${yearsText(yrs.need)}, you have ${prof.shownYears}` : 'experience fits');
  if (place.note) bits.push(place.note);
  return bits.join(' · ');
}

/**
 * Best résumé for a job. → { best: match, all: [match] } sorted by fit (skills and role decide; ties go to the résumé
 * whose label names the job). `match` is null when there are no résumés.
 */
export function bestMatch(job, resumes, profile = {}, rules = {}, now = Date.now()) {
  const all = arr(resumes).filter((r) => r && r.parsed && r.active !== false)
    .map((r) => ({ m: matchJob(job, r, profile, rules, now), rank: 0, label: r.label }))
    .map((x) => ({ ...x, rank: x.m.score + x.m.parts.skills * 0.02 + titleCloseness(job.title, x.label || '') * 3 }))
    .sort((a, b) => b.rank - a.rank).map((x) => x.m);
  return { best: all[0] || null, all };
}

/** Skills wanted often across jobs but missing from every résumé: [{ skill, jobs, share }]. */
export function skillGaps(jobs, resumes, profile = {}) {
  const known = new Set(arr(resumes).flatMap((r) => [...knownSkills(r.parsed, profile)]));
  const count = new Map();
  let n = 0;
  for (const j of jobs) {
    const must = arr(j.skills && j.skills.must);
    if (must.length < 3) continue;
    n++;
    for (const s of uniq(must)) if (!known.has(s) && !LIGHT.has(s)) count.set(s, (count.get(s) || 0) + 1);
  }
  return [...count].map(([skill, c]) => ({ skill, jobs: c, share: n ? c / n : 0, group: (skillInfo(skill) || {}).group, near: relatedSkills(skill).find((r) => known.has(r)) || null }))
    .filter((x) => x.jobs >= 2).sort((a, b) => b.jobs - a.jobs || a.skill.localeCompare(b.skill));
}
