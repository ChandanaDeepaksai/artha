// Résumé text → facts: contact details, sections, jobs with dates, total experience, skills with where they were used,
// and the bullet points that can be quoted in an application. Everything here comes from the résumé's own words. Pure.
import { block, line, uniq, emailsIn, phonesIn, norm, arr } from './text.js';
import { findSkills } from './skills.js';
import { ROLES, roleOf } from './roles.js';
import { citiesIn } from './places.js';

const SECTIONS = [
  ['summary', /^(?:professional |career |executive |profile )?(?:summary|profile|objective|about(?: me)?|overview)(?: summary)?$/],
  ['experience', /^(?:(?:work|professional|relevant|industry|employment|corporate|job) )?(?:experience|employment|work history|employment history|career history|experiences)(?: summary| details| and internships?)?$|^experience and internships?$|^work$/],
  ['internships', /^(?:internships?|internship experience|industrial training|training and internships?|summer internships?)$/],
  ['projects', /^(?:(?:academic|personal|key|major|selected|notable|side|technical|relevant|college|open source) )?projects?(?: work| experience| undertaken| and publications?)?$/],
  ['education', /^(?:education|academics?|academic (?:background|qualifications?|details|profile|record)|educational (?:background|qualifications?|details)|qualifications?|education and (?:training|certifications?))$/],
  ['skills', /^(?:(?:technical|key|core|professional|relevant|it|computer|top|primary) )?(?:skills?|competenc(?:y|ies)|expertise|proficienc(?:y|ies)|technologies|tech stack|tools)(?: summary| set| and tools| and technologies| and interests| and expertise)?$|^skills? .{0,14}(?:tools|technologies)$|^areas of expertise$|^technical (?:proficiency|summary|knowledge)$/],
  ['certifications', /^(?:certifications?|licen[cs]es?(?: and certifications?)?|courses?|certificates?|courses? and certifications?|certifications? and (?:courses?|training|achievements?)|training)$/],
  ['achievements', /^(?:(?:key |academic )?achievements?|awards?|honou?rs?|accomplishments?|awards? and (?:achievements?|honou?rs?|recognitions?)|honou?rs? and awards?|achievements? and awards?|recognitions?|scholastic achievements?|positions? of responsibility|leadership|extra ?curricular(?: activities)?|co ?curricular(?: activities)?|volunteering|volunteer experience|activities)$/],
  ['publications', /^(?:publications?|research(?: papers?| experience| work)?|patents?|papers?)$/],
  ['languages', /^languages?(?: known| spoken)?$/],
  ['other', /^(?:interests?|hobbies|hobbies and interests?|personal (?:details?|information|profile)|declaration|references?|contact(?: details| information| me)?|links?|strengths?|additional information|miscellaneous)$/],
];
const BULLET = /^\s*(?:[•●▪■◦○◆◇►▶➢➤➔→✓✔❖∙·*]|[-–—](?=\s)|o(?=\s+[A-Z])|\(?\d{1,2}[.)](?=\s+[A-Z]))\s*/;

function headingOf(text) {
  const t = line(text, 80);
  if (!t || t.length > 46) return null;
  const inline = /^([A-Za-z &/,]{3,34})\s*[:|]\s*(\S.*)$/.exec(t);
  const label = norm((inline ? inline[1] : t).replace(/[:|\-–—_•\s]+$/, ''));
  if (!label || label.split(' ').length > 5) return null;
  // "S K I L L S" (letter-spaced headings) reads as "skills".
  const joined = /^(?:[a-z] ){3,}[a-z]$/.test(label) ? label.replace(/ /g, '') : label;
  for (const [id, re] of SECTIONS) if (re.test(joined)) return { id, title: (inline ? inline[1] : t).replace(/[:|\s]+$/, ''), rest: inline ? inline[2] : '' };
  return null;
}

// ------------------------------------------------------------------ dates
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DATE = `(?:${MON}\\.?,?[\\s,.'’\\-]*(?:20|19)?\\d{2}|\\d{1,2}\\s?[/.]\\s?(?:20|19)\\d{2}|(?:20|19)\\d{2})`;
const NOW = '(?:present|current(?:ly)?|now|till date|till now|to date|ongoing|today|date)';
const RANGE = new RegExp(`(${DATE})\\s*(?:[-–—~]+|to|till|until)\\s*(${DATE}|${NOW})|(?:since|from)\\s+(${DATE})(?!\\s*(?:[-–—]|to))`, 'i');

function parseDate(s, end = false) {
  const t = String(s || '').toLowerCase().trim();
  let m = new RegExp(`(${MON})\\.?,?[\\s,.'’\\-]*((?:20|19)?\\d{2})`).exec(t);
  if (m) return { y: Number(m[2].length === 2 ? `20${m[2]}` : m[2]), m: MONTHS.indexOf(m[1].slice(0, 3)) + 1 };
  m = /(\d{1,2})\s?[/.]\s?((?:20|19)\d{2})/.exec(t);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 12) return { y: Number(m[2]), m: Number(m[1]) };
  m = /((?:20|19)\d{2})/.exec(t);
  return m ? { y: Number(m[1]), m: end ? 12 : 1, yearOnly: true } : null;
}

const idx = (d) => d.y * 12 + (d.m - 1);

/** First date range in a line → { start: 'YYYY-MM', end: 'YYYY-MM'|null, current, months, text } or null. */
export function dateRange(text, now = new Date()) {
  const m = RANGE.exec(String(text || ''));
  if (!m) return null;
  const a = parseDate(m[1] || m[3]);
  if (!a) return null;
  const today = { y: now.getFullYear(), m: now.getMonth() + 1 };
  const current = !m[2] || new RegExp(`^${NOW}$`, 'i').test(m[2].trim());
  let b = current ? today : parseDate(m[2], true);
  if (!b) return null;
  if (a.yearOnly && b.yearOnly) b = { y: b.y, m: 1 }; // "2019 – 2021" is about two years, not three
  if (idx(b) > idx(today)) b = today;
  const months = idx(b) - idx(a) + (a.yearOnly && b.y === a.y ? 6 : a.yearOnly ? 0 : 1);
  if (months < 0 || a.y < 1970) return null;
  const fmt = (d) => `${d.y}-${String(d.m).padStart(2, '0')}`;
  return { start: fmt(a), end: current ? null : fmt(b), current, months, from: idx(a), to: idx(a) + months, text: m[0] };
}

// ------------------------------------------------------------------ lines → sections
/** Joins wrapped lines back together. Input: strings, or { text, x } from the PDF reader (x = where the line starts). */
export function logicalLines(raw) {
  const out = [];
  let prev = null;
  let lastRaw = '';
  let section = 'header';
  for (const item of raw) {
    const src = typeof item === 'string' ? { text: item } : item;
    const text = String(src.text || '').replace(/[ \u00a0]+/g, ' ').replace(/ ?\t ?/g, '\t').trim();
    if (!text) { prev = null; lastRaw = ''; continue; }
    const head = headingOf(text);
    // "Languages: Java, Go" or "Tools: Git" inside the skills section is a line of it, not a new section.
    if (head && !(head.rest && section === 'skills' && ['languages', 'skills'].includes(head.id))) {
      section = head.id;
      prev = { head, text: head.title, x: src.x };
      out.push(prev);
      if (head.rest) { prev = { text: head.rest, x: src.x, bullet: false }; out.push(prev); }
      lastRaw = text;
      continue;
    }
    if (BULLET.test(text) && text.replace(BULLET, '').trim()) {
      prev = { bullet: true, text: text.replace(BULLET, '').trim(), x: src.x };
      out.push(prev);
      lastRaw = text;
      continue;
    }
    const dated = /\t/.test(text) || RANGE.test(text);
    let joins = false;
    if (prev && !prev.head && !dated) {
      const lower = /^[a-z(%₹$&,;]|^\d+(?:\.\d+)?%/.test(text);
      const wrapped = lastRaw.length >= 62;
      if (prev.bullet) joins = src.x != null && prev.x != null ? src.x > prev.x + 1.5 || (lower && wrapped) : (lower && lastRaw.length >= 30) || (wrapped && !/[.;:!?]$/.test(prev.text));
      else joins = wrapped && !/\t/.test(prev.text) && (lower || !/[.;:!?|]$/.test(prev.text)) && !RANGE.test(prev.text) && prev.text.length > 60;
    }
    if (joins) prev.text = /[a-z]-$/.test(prev.text) && /^[a-z]/.test(text) ? prev.text.slice(0, -1) + text : `${prev.text} ${text}`;
    else { prev = { bullet: false, text, x: src.x }; out.push(prev); }
    lastRaw = text;
  }
  return out;
}

function toSections(lines) {
  const sections = [{ id: 'header', title: '', lines: [] }];
  for (const l of lines) {
    if (l.head) sections.push({ id: l.head.id, title: l.head.title, lines: [] });
    else sections[sections.length - 1].lines.push({ text: l.text, bullet: !!l.bullet });
  }
  return sections;
}

// ------------------------------------------------------------------ jobs
const NOT_COMPANY = /^(?:experience letter|certificate|link|github|website|remote|hybrid|on-?site|full[- ]time|part[- ]time|contract|internship|source code|india|live demo|demo|code)$/i;
const pieces = (s) => String(s).split(/\t|\s\|\s|\s[–—-]\s|\s@\s|\s•\s|\s·\s|,\s(?=[A-Z])|\sat\s(?=[A-Z])/).map((x) => x.replace(/^[\s,|–—-]+|[\s,|–—(-]+$/g, '').trim()).filter(Boolean);

const ACTION = /^(?:built|led|cut|ran|wrote|grew|won|set up|drove|made|took|spearheaded|[a-z]+ed|[a-z]+ing)\b/i;
/** A sentence about work done, as opposed to a heading such as "Data Engineer, Banyan Retail". */
const isStatement = (t) => !/\t/.test(t) && (/[.;]$/.test(t) || t.split(/\s+/).length > 11 || (ACTION.test(t) && t.split(/\s+/).length > 4 && !/^(?:engineering|accounting|marketing|consulting|manufacturing|testing|training|nursing)\b/i.test(t)));

function readJobs(lines, section, now) {
  const jobs = [];
  let header = [];
  let cur = null;
  const open = () => {
    const dated = header.map((h) => dateRange(h, now));
    const at = dated.findIndex(Boolean);
    if (at < 0) {
      // No dates: a role line followed by bullets is still a job ("Freelance Web Developer").
      const t = header.find((h) => roleOf(h));
      if (t && section !== 'projects') { cur = { title: line(pieces(t).find((p) => roleOf(p)) || t, 120), company: '', start: null, end: null, current: false, months: 0, bullets: [] }; jobs.push(cur); }
      header = [];
      return;
    }
    const r = dated[at];
    const parts = header.flatMap((h, i) => pieces(i === at ? h.replace(r.text, ' ').replace(/\(\s*\)/g, ' ') : h));
    const title = parts.find((p) => roleOf(p) || /\bintern\b/i.test(p)) || '';
    const company = parts.find((p) => p !== title && !NOT_COMPANY.test(p) && !dateRange(p, now) && !(citiesIn(p).length && p.split(/\s+/).length <= 3) && /[A-Za-z]{2}/.test(p)) || '';
    cur = { title: line(title, 120), company: line(company, 120), location: citiesIn(header.join(' '))[0] || '', start: r.start, end: r.end, current: r.current, months: r.months, from: r.from, to: r.to, bullets: [] };
    cur.intern = section === 'internships' || /\b(?:intern|internship|trainee|apprentice)\b/i.test(header.join(' '));
    jobs.push(cur);
    header = [];
  };
  lines.forEach((l, i) => {
    if (!l.bullet && (dateRange(l.text, now) || (l.text.length < 90 && !isStatement(l.text)))) {
      // A second dated line with no bullets in between starts the next job.
      if (header.some((h) => dateRange(h, now)) && dateRange(l.text, now)) open();
      header.push(l.text);
      return;
    }
    if (header.length) open();
    if (cur) cur.bullets.push(l.text);
    if (i === lines.length - 1 && header.length) open();
  });
  if (header.length) open();
  return jobs;
}

/** Months covered by at least one job (overlapping jobs aren't counted twice). */
export function monthsCovered(jobs) {
  const spans = jobs.filter((j) => j.start && j.to > j.from).map((j) => [j.from, j.to]).sort((a, b) => a[0] - b[0]);
  let total = 0;
  let end = -Infinity;
  for (const [a, b] of spans) { total += Math.max(0, b - Math.max(a, end)); end = Math.max(end, b); }
  return total;
}

// ------------------------------------------------------------------ people
const NAME = /^[A-Z][\p{L}.'’-]*(?:\s+(?:[A-Z][\p{L}.'’-]*|[A-Z]\.?)){1,4}$/u;
function nameOf(lines, email, big = []) {
  for (const l of [...big, ...lines.slice(0, 12)]) {
    const first = l.split(/\t|\s[|•·]\s/)[0].replace(/\b(?:resume|résumé|curriculum vitae|cv)\b/gi, '').replace(/^name\s*:\s*/i, '').trim();
    if (!first || /@|\d|https?:/.test(first) || headingOf(first) || degreeIn(`${first} `) || first.split(/\s+/).length > 5) continue;
    const t = first === first.toUpperCase() ? first.toLowerCase().replace(/(^|[\s.'-])\p{L}/gu, (c) => c.toUpperCase()) : first;
    if (NAME.test(t) && !roleOf(t) && !citiesIn(t).length) return t;
  }
  const local = String(email || '').split('@')[0].replace(/\d+/g, '');
  return /[._]/.test(local) ? local.split(/[._]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : '';
}

const E = '(?=[\\s,(/&-]|$)';
const DEGREES = [
  ['phd', 5, /\b(?:ph\.?\s?d|doctorate)\b/i], ['masters', 4, new RegExp(`\\b(?:m\\.?\\s?tech\\b|m\\.?\\s?e\\.?${E}|m\\.?\\s?s\\.?${E}|m\\.?\\s?sc\\b|mca\\b|m\\.?\\s?com\\b|m\\.\\s?a\\.?${E}|mba\\b|pgdm\\b|pgp\\b|master(?:'?s)?\\b)`, 'i')],
  ['bachelors', 3, new RegExp(`\\b(?:b\\.?\\s?tech\\b|b\\.\\s?e\\.?${E}|be${E}(?=\\s*(?:in|,|\\())|b\\.?\\s?sc\\b|bca\\b|b\\.?\\s?com\\b|bba\\b|b\\.\\s?a\\.?${E}|bachelor(?:'?s)?\\b)`, 'i')], ['diploma', 2, /\bdiploma\b/i],
];
export function degreeIn(text) {
  for (const [id, level, re] of DEGREES) if (re.test(text)) return { id, level };
  return null;
}

/** Numbers that measure something: 40%, 3x, 2M+, ₹5 Cr, 200 hours, 2,000 users… (years and versions don't count). */
export const hasMetric = (s) => /(?:[₹$€£]\s?\d)|\d[\d,.]*\s?(?:%|x\b|×|k\b|m\b|mn\b|bn\b|cr\b|crore|lakh|million|billion|\+)|\b\d[\d,.]*\s*(?:users|customers|clients|engineers|developers|teams?|people|members|hours|hrs|days|minutes|mins|seconds|ms|requests|records|rows|events|pipelines|services|apis|dashboards|reports|models|projects|tickets|stores|cities|tb|gb|qps|rps|tps|leads|calls|orders|transactions|products|students|analysts)\b/i.test(String(s));

function linkFor(links, text, host, re) {
  const all = [...links, ...[...String(text).matchAll(re)].map((m) => m[0])];
  const hit = all.map((u) => String(u).trim()).find((u) => u.toLowerCase().includes(host) && re.test((re.lastIndex = 0, u)));
  re.lastIndex = 0;
  if (!hit) return '';
  return /^https?:/i.test(hit) ? hit.replace(/[),.;]+$/, '') : `https://${hit.replace(/^\/+|[),.;]+$/g, '')}`;
}

/**
 * Résumé text (or the PDF reader's lines) → facts. `links`: hyperlinks behind words such as "GitHub".
 */
export function parseResume(input, { links = [], now = new Date() } = {}) {
  const raw = Array.isArray(input) ? input : block(String(input || ''), 60000).split('\n');
  const lines = logicalLines(raw);
  const sections = toSections(lines);
  const text = lines.map((l) => l.text.replace(/\t/g, '  ')).join('\n');
  const rawText = raw.map((l) => (typeof l === 'string' ? l : l.text)).join('\n');
  const inSec = (...ids) => sections.filter((s) => ids.includes(s.id)).flatMap((s) => s.lines);
  const top = sections[0].lines.map((l) => l.text);
  const contactText = [...top, ...inSec('other').map((l) => l.text), rawText.slice(0, 1500)].join('\n');

  const email = emailsIn(contactText)[0] || emailsIn(rawText)[0] || (links.find((l) => /^mailto:/i.test(l)) || '').replace(/^mailto:/i, '').split('?')[0] || '';
  const phone = phonesIn(contactText)[0] || '';
  const linkedin = linkFor(links, rawText, 'linkedin.com/in/', /(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/in\/[\w%-]+\/?/gi);
  const github = linkFor(links, rawText, 'github.com/', /(?:https?:\/\/)?(?:www\.)?github\.com\/[\w-]+(?![\w/-])/gi);
  const website = links.find((l) => /^https?:/i.test(l) && !/linkedin|github|google\.com|credly|coursera|udemy|hackerrank|leetcode|kaggle|drive\./i.test(l)) || '';

  const experience = [...inSec('experience').length ? readJobs(inSec('experience'), 'experience', now) : [], ...inSec('internships').length ? readJobs(inSec('internships'), 'internships', now) : []];
  const jobs = experience.filter((j) => j.title || j.company);
  const fullTime = jobs.filter((j) => !j.intern);
  let months = monthsCovered(fullTime);
  const internMonths = monthsCovered(jobs.filter((j) => j.intern));
  if (!months) {
    const said = /(\d{1,2}(?:\.\d)?)\s*\+?\s*(?:years?|yrs?)(?:\s+of)?\s+(?:\w+\s+){0,3}(?:experience|exp)\b/i.exec(text);
    if (said) months = Math.round(Number(said[1]) * 12);
  }

  // Skills, and whether they were used in a job / project or only listed.
  const usedText = [...inSec('experience', 'internships', 'projects', 'publications').map((l) => l.text)].join('\n');
  const used = findSkills(usedText);
  const body = sections.filter((s) => s.id !== 'header').flatMap((s) => [s.title, ...s.lines.map((l) => l.text)]).join('\n');
  const all = findSkills(`${top.join('\n').replace(/\S+@\S+|\b(?:https?:\/\/|www\.)\S+|\S*(?:github|linkedin|gitlab|leetcode|kaggle)\S*/gi, ' ')}\n${body.replace(/\bhttps?:\/\/\S+/gi, ' ')}`);
  const listed = findSkills(inSec('skills', 'certifications').map((l) => l.text).join('\n'));
  const skills = [...all].map(([label, e]) => ({ label, n: e.count, used: used.has(label), listed: listed.has(label), as: [...e.as].slice(0, 4) }))
    .sort((a, b) => Number(b.used) - Number(a.used) || b.n - a.n || a.label.localeCompare(b.label));

  const bullets = sections.filter((s) => ['experience', 'internships', 'projects', 'achievements'].includes(s.id))
    .flatMap((s) => s.lines.filter((l) => l.bullet || (l.text.length > 45 && isStatement(l.text) && !dateRange(l.text, now))).map((l) => ({ text: l.text, section: s.id, skills: [...findSkills(l.text).keys()], metric: hasMetric(l.text) })));

  const eduText = inSec('education').map((l) => l.text).join('\n');
  const degree = degreeIn(eduText || text);
  const gradYear = [...eduText.matchAll(/\b(?:20|19)\d{2}\b/g)].map((m) => Number(m[0])).filter((y) => y <= now.getFullYear() + 6).sort((a, b) => b - a)[0] || null;

  // The kind of job this résumé is for: its headline, then the latest job, then what its skills look like.
  // In a PDF the name is almost always the largest text on the page, wherever the layout puts it.
  const sizes = raw.filter((l) => typeof l === 'object' && l.size && (l.page || 1) === 1).sort((a, b) => b.size - a.size);
  const big = sizes.length ? sizes.filter((l) => l.size >= sizes[0].size * 0.97).map((l) => l.text) : [];
  const name = nameOf(top.length ? top : rawText.split('\n'), email, big);
  const headline = top.concat(inSec('summary').map((l) => l.text)).map((t) => t.split(/\t|\s[|•·]\s/)[0]).find((t) => t !== name && t.length < 70 && roleOf(t) && !/@/.test(t)) || '';
  const latest = [...fullTime].sort((a, b) => (b.to || 0) - (a.to || 0))[0] || jobs[0] || null;
  const summaryRole = roleOf((inSec('summary')[0] || { text: '' }).text.split(/\s(?:with|who|having|turning|building|skilled|experienced|specializ)/i)[0].slice(0, 60));
  const have = new Set(skills.map((s) => s.label));
  const bySkills = ROLES.map((r) => ({ id: r.id, score: r.skills.reduce((a, s, i) => a + (have.has(s) ? 1.4 - i * 0.08 : 0), 0) / r.skills.reduce((a, _s, i) => a + 1.4 - i * 0.08, 0) })).sort((a, b) => b.score - a.score);
  const role = roleOf(headline) || summaryRole || (latest && roleOf(latest.title)) || (bySkills[0].score > 0.3 ? bySkills[0].id : null);

  return {
    name, email, phone, linkedin, github, website, location: citiesIn([...top, ...inSec('other').map((l) => l.text)].join(' '))[0] || (latest && latest.location) || '',
    headline: line(headline, 90), role, title: latest ? latest.title : '', company: latest && latest.current ? latest.company : '',
    years: Math.round((months / 12) * 10) / 10, internMonths, jobs: jobs.map(({ from: _f, to: _t, ...j }) => j), // eslint-disable-line no-unused-vars
    skills, bullets, degree: degree ? degree.id : null, gradYear,
    certifications: inSec('certifications').map((l) => line(l.text.replace(/\t/g, ' — '), 140)).filter(Boolean).slice(0, 12),
    sections: sections.filter((s) => s.lines.length || s.id !== 'header').map((s) => ({ id: s.id, title: s.title, lines: s.lines.slice(0, 200) })),
    text,
  };
}

/** Employers in the résumé that are current: applications must never go to them. "Acme (Client: Globex)" gives both. */
export function currentEmployers(parsed) {
  const out = [];
  for (const j of arr(parsed && parsed.jobs)) {
    if (!j.current || !j.company) continue;
    const m = /^(.*?)\s*\((?:client|for|via|payroll|deployed at)\s*[:\-]?\s*([^)]+)\)/i.exec(j.company);
    if (m) out.push(m[1].trim(), m[2].trim());
    else out.push(j.company.replace(/\s*\([^)]*\)\s*/g, ' ').trim());
  }
  return uniq(out.filter(Boolean));
}

/** Is this text a résumé at all? (Guards against uploading an invoice or an offer letter by mistake.) */
export function looksLikeResume(parsed) {
  const ids = new Set(parsed.sections.map((s) => s.id));
  const score = (parsed.email ? 1 : 0) + (parsed.phone ? 1 : 0) + (ids.has('experience') || ids.has('internships') ? 2 : 0) + (ids.has('education') ? 1 : 0) + (ids.has('skills') ? 1 : 0) + (ids.has('projects') ? 1 : 0) + (parsed.skills.length >= 3 ? 1 : 0);
  return score >= 3;
}
