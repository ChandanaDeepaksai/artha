// Résumé check-up: what a recruiter or an application system (ATS) would trip over, with a fix for each. The score is a
// guide, not a promise: every item says what was found, so nothing here is a black box. Pure.
import { plural, clamp } from './text.js';
import { hasMetric } from './resume.js';

const WEAK = /^(?:responsible for|worked on|work(?:ing)? on|helped(?: to| with)?|assisted(?: in| with)?|involved in|participated in|was part of|part of|tasked with|duties included|handled|did|supported)\b/i;
const PRIVATE = [['date of birth', /\b(?:date of birth|d\.?o\.?b\.?)\b/i], ['marital status', /\bmarital status\b/i], ['father’s name', /\bfather'?’?s name\b/i], ['religion', /\breligion\s*:/i], ['nationality', /\bnationality\s*:/i], ['passport number', /\bpassport (?:no|number)\b/i], ['Aadhaar', /\baadha+r\b/i], ['PAN', /\bpan (?:no|number|card)\b/i], ['full address', /\b(?:permanent|residential|home) address\b/i]];
const TYPOS = { managment: 'management', enviroment: 'environment', recieved: 'received', acheived: 'achieved', acheivement: 'achievement', sucessful: 'successful', sucessfully: 'successfully', developement: 'development', responsibilty: 'responsibility', responsibilites: 'responsibilities', experiance: 'experience', expereince: 'experience', knowlege: 'knowledge', knowlegde: 'knowledge', optimzed: 'optimized', implimented: 'implemented', maintainance: 'maintenance', pyhton: 'Python', kuberentes: 'Kubernetes', postgress: 'Postgres', analaysis: 'analysis', buisness: 'business', techonologies: 'technologies', technolgies: 'technologies', comunication: 'communication', definately: 'definitely', seperate: 'separate', occured: 'occurred', refered: 'referred', programing: 'programming', algorithims: 'algorithms', gurugaon: 'Gurugram', banglore: 'Bengaluru', langauge: 'language', univeristy: 'university', engg: 'engineering' };

const quote = (s) => `“${s.length > 90 ? `${s.slice(0, 88).replace(/\s+\S*$/, '')}…` : s}”`;

/**
 * parsed: parseResume(); file: { pages, columns, unreadable, images }.
 * → { score, checks: [{ id, ok, level: 'high'|'medium'|'low', title, detail, items? }] } with the problems first.
 */
export function checkResume(parsed, file = {}) {
  const checks = [];
  const add = (id, ok, level, title, detail = '', items) => checks.push({ id, ok, level, title, detail, ...(items && items.length ? { items } : {}) });
  const has = new Set(parsed.sections.map((s) => s.id));
  const fresher = parsed.years < 1;
  const bullets = parsed.bullets.filter((b) => b.section !== 'achievements');

  if (file.unreadable > 0.03) add('fonts', false, 'high', 'Some text can’t be read by software', `About ${Math.round(file.unreadable * 100)}% of the letters have no machine-readable text, so application systems will see gaps. Export the PDF again from Word, Google Docs or Overleaf.`);
  add('contact', !!(parsed.email && parsed.phone), 'high', parsed.email && parsed.phone ? 'Email and phone are easy to find' : `${[!parsed.email && 'Email', !parsed.phone && 'Phone number'].filter(Boolean).join(' and ')} not found`, parsed.email && parsed.phone ? '' : 'Put both on the first lines, as plain text (not inside a picture or a header).');
  add('linkedin', !!parsed.linkedin, 'low', parsed.linkedin ? 'LinkedIn link included' : 'No LinkedIn link', parsed.linkedin ? '' : 'Recruiters look you up anyway — give them the right link.');
  const work = has.has('experience') || has.has('internships') || (fresher && has.has('projects'));
  const missing = [!work && (fresher ? 'Projects' : 'Experience'), !has.has('education') && 'Education', !has.has('skills') && 'Skills'].filter(Boolean);
  add('sections', !missing.length, 'high', missing.length ? `No “${missing.join('”, “')}” heading found` : 'Standard section headings', missing.length ? 'Use plain headings — application systems look for these exact words.' : '');
  const undated = parsed.jobs.filter((j) => !j.start);
  if (parsed.jobs.length) add('dates', !undated.length, 'medium', undated.length ? `${plural(undated.length, 'job')} without clear dates` : 'Every job has dates', undated.length ? 'Write them like “Aug 2024 – Present”.' : '', undated.map((j) => j.title || j.company).slice(0, 3));
  if (file.columns > 1) add('columns', false, 'medium', 'Two-column layout', 'Some application systems read straight across both columns and mix the sentences up. A single column is safest.');
  const maxPages = parsed.years >= 8 ? 3 : parsed.years >= 3 ? 2 : 1;
  if (file.pages) add('length', file.pages <= Math.max(maxPages, 1) || (file.pages === 2 && parsed.years >= 2), 'medium', file.pages <= maxPages ? `${plural(file.pages, 'page')} — a good length` : `${plural(file.pages, 'page')} is long for ${parsed.years < 1 ? 'a fresher' : `${plural(parsed.years, 'year')} of experience`}`, file.pages <= maxPages ? '' : `Aim for ${plural(maxPages, 'page')}: keep the last few years and the work closest to the job.`);

  if (bullets.length) {
    const withNumbers = bullets.filter((b) => b.metric).length;
    const share = withNumbers / bullets.length;
    add('numbers', share >= 0.4, 'medium', share >= 0.4 ? `${withNumbers} of ${bullets.length} points show a measurable result` : `Only ${withNumbers} of ${bullets.length} points show a number`, share >= 0.4 ? '' : 'Add the size, time saved, users or money for the ones you can back up. If you don’t know a number, leave it out.', share >= 0.4 ? [] : bullets.filter((b) => !b.metric).slice(0, 3).map((b) => quote(b.text)));
    const weak = bullets.filter((b) => WEAK.test(b.text));
    add('verbs', !weak.length, 'medium', weak.length ? `${plural(weak.length, 'point')} with a weak opening` : 'Points start with strong verbs', weak.length ? 'Say what you did: “Built”, “Reduced”, “Led” instead of “Responsible for” or “Worked on”.' : '', weak.slice(0, 3).map((b) => quote(b.text)));
    const first = {};
    for (const b of bullets) { const w = (/^[A-Za-z]+/.exec(b.text) || [''])[0].toLowerCase(); if (w.length > 2) first[w] = (first[w] || 0) + 1; }
    const rep = Object.entries(first).filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1])[0];
    if (rep) add('repeat', false, 'low', `“${rep[0][0].toUpperCase()}${rep[0].slice(1)}” starts ${rep[1]} points`, 'Vary the opening verbs so each point reads as a new achievement.');
    const long = bullets.filter((b) => b.text.split(/\s+/).length > 42);
    if (long.length) add('long', false, 'low', `${plural(long.length, 'point')} longer than three lines`, 'Split or trim them — most readers skim the first few words.', long.slice(0, 2).map((b) => quote(b.text)));
  } else add('bullets', false, 'high', 'No bullet points under your work', 'Describe each job or project in 2–5 short points.');

  const listedOnly = parsed.skills.filter((s) => s.listed && !s.used);
  const listed = parsed.skills.filter((s) => s.listed);
  if (listed.length >= 6 && listedOnly.length / listed.length > 0.5) add('proof', false, 'low', `${listedOnly.length} listed skills never appear in your work`, 'Interviewers ask about these first. Mention where you used the important ones, or drop them.', listedOnly.slice(0, 6).map((s) => s.label));
  if (parsed.skills.length < 5) add('skills', false, 'medium', 'Very few skills found', 'List the tools and methods you use, spelled the way job posts spell them.');
  const priv = PRIVATE.filter(([, re]) => re.test(parsed.text)).map(([l]) => l);
  if (priv.length) add('private', false, 'medium', `Personal details to remove: ${priv.join(', ')}`, 'They aren’t needed to apply, and they can be misused.');
  if (/(?:^|[.\n]\s*)(?:I|My)\s+(?:am|have|was|did|work|led|built)\b/.test(parsed.text)) add('person', false, 'low', 'Written as “I” / “my”', 'Résumé points usually drop the “I”: “Built…”, not “I built…”.');
  const typos = Object.keys(TYPOS).filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(parsed.text));
  if (typos.length) add('typos', false, 'medium', plural(typos.length, 'spelling mistake'), '', typos.slice(0, 5).map((w) => `${w} → ${TYPOS[w]}`));
  if (!has.has('summary') && parsed.years >= 1) add('summary', false, 'low', 'No summary at the top', 'Two lines that name your role, years and strongest skills help a recruiter place you in seconds.');

  const cost = { high: 18, medium: 9, low: 4 };
  const score = clamp(100 - checks.filter((c) => !c.ok).reduce((a, c) => a + cost[c.level], 0), 15, 100);
  const order = { high: 0, medium: 1, low: 2 };
  checks.sort((a, b) => Number(a.ok) - Number(b.ok) || order[a.level] - order[b.level]);
  return { score, checks };
}

export const checkTone = (score) => (score >= 80 ? 'pos' : score >= 60 ? 'warn' : 'neg');
export { hasMetric };
