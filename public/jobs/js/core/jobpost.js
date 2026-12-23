// A job description, a LinkedIn "we're hiring" post or a forwarded message → structured facts: role, company, place,
// experience, pay, must-have and nice-to-have skills, how to apply (and exactly what the post asks you to send), plus
// warnings about restrictions and scams. Works on plain text, without AI. Pure.
import { block, line, uniq, norm, emailsIn, phonesIn, linksIn, linkedinJobId, emailDomain, isFreeMail, companyKey, cleanUrl, hash } from './text.js';
import { findSkills } from './skills.js';
import { roleOf, dropLevel } from './roles.js';
import { citiesIn, countriesIn } from './places.js';
import { degreeIn } from './resume.js';

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{E0020}-\u{E007F}\ufe0f\u200d]/gu;
/** Fancy "𝗯𝗼𝗹𝗱" letters and emoji, common in LinkedIn posts, → plain text. */
export const plainText = (s, max = 30000) => block(String(s || '').normalize('NFKC').replace(EMOJI, ' '), max).replace(/[ \t]{2,}/g, ' ');

// ------------------------------------------------------------------ title and company
const MODE_WORDS = /^(?:remote|hybrid|on-?site|wfo|wfh|full[- ]?time|part[- ]?time|contract(?:ual)?|permanent|c2h|ncr|pan india|immediate(?: joiners?)?|freshers?|\d.*)$/i;
const isPlace = (s) => MODE_WORDS.test(s.trim()) || (s.trim().split(/\s+/).length <= 3 && (citiesIn(s).length > 0 || /^india$/i.test(s.trim())));
const STOP_TITLE = /\s*(?:\||•|·|\/\/|\bwork from\b|\bremote\b|\bwho\b|\bwith\b|\bto join\b|\bto work\b|\bto help\b|\bhaving\b|\bfor (?:our|my|a|one|the)\b|\bin (?:our|my|the|client)\b|\bon\s+\d|\bat\s+(?=[A-Z])|\bin\s+(?=[A-Z])|\bexp(?:erience)?\b|\blocation\b|\bbased\b|[!?]|\.\s|\.$|$)/;
const FRONT = /^(?:(?:an?|the|for|some|multiple|several|passionate|talented|experienced|skilled|motivated|enthusiastic|dynamic|rock-?star|ninja|great|smart|strong|awesome|exceptional|curious|hands-on)\s+)+/i;
function tidyTitle(s) {
  let t = line(String(s || '').replace(/^[\s:–—\-*•#>]+/, '').replace(/^\(?\d{1,2}[.)]\s+/, '').replace(/#(\w+)/g, '$1'), 160);
  t = t.replace(/\((?:[^)]*(?:year|yr|exp|remote|hybrid|on-?site|location|only|candidates?|\d)[^)]*)\)/gi, ' ').replace(/\b\d+\s*(?:\+|-|–|to)?\s*\d*\s*(?:years?|yrs?)\b.*$/i, '');
  const m = STOP_TITLE.exec(t);
  if (m && m.index > 2) t = t.slice(0, m.index);
  t = t.replace(FRONT, '').replace(/\b(?:urgent(?:ly)?|hiring|required|needed|wanted|openings?|positions?|roles?|vacancy|job)\b/gi, ' ');
  t = t.replace(/\s+/g, ' ').replace(/^[\s,:;–—-]+|[\s,:;–—(-]+$/g, '').trim();
  // "Data Analyst, Pune" and "SDE – Remote": a place or a way of working at the end isn't part of the title.
  for (let e = /\s*(?:[–—|,]|\s-)\s*([^–—|,]+)$/.exec(t); e && e.index > 2 && isPlace(e[1]); e = /\s*(?:[–—|,]|\s-)\s*([^–—|,]+)$/.exec(t)) t = t.slice(0, e.index);
  t = t.replace(/\b(engineer|developer|analyst|scientist|architect|designer|manager|intern|tester|executive|associate|consultant|lead|recruiter|accountant)s\b/gi, '$1');
  if (t && t === t.toLowerCase()) t = t.replace(/(^|[\s/-])\p{L}/gu, (c) => c.toUpperCase()).replace(/\b(?:Ai|Ml|Qa|Ui|Ux|Hr|Sde|Bi|Sql|Aws|Nlp|Llm)\b/g, (w) => w.toUpperCase());
  return t.split(/\s+/).length <= 9 ? t : '';
}
const LABEL_TITLE = /^\W{0,4}(?:job\s*(?:title|role|profile|position)|role|position|designation|opening|title|profile|job|we(?:'|’)?re hiring|we are hiring|hiring(?: for)?|now hiring|urgent(?:ly)? hiring(?: for)?|open(?:ing)?s? for|vacancy(?: for)?|requirement(?: for)?|looking for)\s*[:\-–—]+\s*(.{3,120})$/im;
const HIRING = /\b(?:hiring|looking (?:for|to hire)|seeking|searching for|in search of|recruiting|openings? for|vacanc(?:y|ies) for|requirement for|walk[- ]?in(?: drives?| interviews?)? for|need|join us as)\b[\s:\-–!]*(?:(?:an?|the|for|some|talented|passionate|experienced|skilled|motivated|dynamic|strong|multiple|our|new|\d+\+?)\s+)*([A-Za-z#(][^\n]{2,110})/gi;
/** Lines about how to apply, not about what the job is ("Mail hr@…", "WhatsApp your CV to …"). */
const CONTACT = /@[\w-]+\.|https?:|\d{5}|\b(?:whats ?app|contact|regards|send|share|mail|dm|interested|comment|subject)\b/i;

function findTitle(text, hint) {
  if (hint.title) return line(hint.title, 140);
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const good = (s) => { const t = tidyTitle(s); return t && roleOf(t) && !CONTACT.test(t) ? t : ''; };
  const lab = LABEL_TITLE.exec(text);
  if (lab) { const t = tidyTitle(lab[1]); if (t && !CONTACT.test(t) && (roleOf(t) || t.split(' ').length <= 5)) return t; }
  const tries = [
    ...[...text.matchAll(/\bjoin(?:ing)?\b[^\n]{0,70}?\bas\s+(?:an?\s+|our\s+|the\s+)?([^\n.!]{3,90})/gi)].map((m) => m[1]),
    ...[...text.matchAll(HIRING)].map((m) => m[1]),
    ...[...text.matchAll(/^\W{0,4}(.{3,80}?)\s+(?:is\s+|are\s+|urgently\s+)*(?:required|needed|wanted)\b/gim)].map((m) => m[1]),
    ...lines.slice(0, 6).map((l) => (/^(.{3,80}?)\s+(?:at|@)\s+([A-Z].{1,60})$/.exec(l) || [])[1]),
    ...lines.slice(0, 10).filter((l) => l.length <= 90 && l.split(/\s+/).length <= 10 && !CONTACT.test(l) && !/[.!?]$/.test(l)),
  ];
  for (const s of tries) { const t = s && good(s); if (t) return t; }
  return '';
}

const NAME = "[A-Z][\\w&.'’-]*(?: (?:(?:of|and|&) )?[A-Z0-9][\\w&.'’-]*){0,4}"; // stays on one line
const COMPANY = [
  /^\W{0,4}(?:company(?: name)?|organi[sz]ation|employer|client)\s*[:\-–—]+\s*(.{2,80})$/im,
  new RegExp(`\\b(${NAME}) (?:is|are) (?:now |currently |actively |urgently |also )?(?:hiring|looking for|looking to|seeking|expanding|recruiting|growing)`),
  new RegExp(`\\b(?:[Mm]y|[Oo]ur) (?:company|firm|startup|start-up),? (${NAME})(?=[\\s,.!]|$)`),
  new RegExp(`\\b[Jj]oin(?:ing)? (?:us at |us @ |(?:the|our) team at |the )?(${NAME})(?=\\s+(?:as|and|to|in|team|for|if)\\b|[!.,\\n(]|$)`),
  new RegExp(`\\b(?:[Ww]e at|[Hh]ere at|[Tt]eam at|[Gg]reetings from|[Oo]pportunit(?:y|ies) (?:at|with)|[Ww]orking (?:at|with)|[Cc]areers? at|[Rr]oles? at|[Pp]ositions? at|[Oo]penings? at|[Hh]iring at|[Vv]acanc(?:y|ies) at|[Rr]equired for|[Nn]eeded for|[Ll]ife at) (${NAME})`),
  /^about\s+(?!us\b|the\b|you\b|role\b|job\b|this\b|company\b)([A-Z][\w&.'’ -]{1,50}?)\s*:?\s*$/im,
].map((re) => new RegExp(re.source, `${re.flags}g`)); // "We are hiring" comes first in many posts, the company's name after it
const NOT_COMPANY = /^(?:we|i|our|us|you|this|they|it|he|she|hi|hello|dear|team|who|if|the|all|everyone|hiring|join|job|jobs|remote|india|linkedin|network|connections|apply|urgent|company)$/i;
// Words that name a team or a field: "Software Engineer - Payments Platform" doesn't work for a company called that.
const FIELD = new Set('applied research payments payment platform backend frontend front back end full stack data growth infra infrastructure core risk search ranking engineering cloud mobile web product operations analytics ai ml genai trust safety security quality support services internal tools developer experience business finance marketing sales design trainee intern lead senior junior and of the for team i ii iii'.split(' '));
const tidyCompany = (s) => line(String(s || '').replace(/\s*[|•·].*$/, '').replace(/\s+(?:is|are|has|have|we)\b.*$/i, '').replace(/[.,;:!)\s–—-]+$/g, '').replace(/^(?:the company|our client|a leading|leading|confidential)\b.*$/i, ''), 80);
const JOB_NOUN = /\b(?:engineer|developer|analyst|scientist|architect|designer|manager|intern|tester|executive|associate|consultant|lead|recruiter|accountant|specialist|trainee|officer|administrator|programmer|writer|editor|director|coordinator|assistant|sde|sdet)s?\b/i;
const asCompany = (s) => { const c = tidyCompany(s); return c && !NOT_COMPANY.test(c) && !JOB_NOUN.test(c) && !isPlace(c) && !c.toLowerCase().split(/[\s&]+/).filter(Boolean).every((w) => FIELD.has(w)) ? c : ''; };

function findCompany(text, title, hint, emails) {
  if (hint.company) return line(hint.company, 100);
  for (const re of COMPANY) for (const m of text.matchAll(re)) { const c = asCompany(m[1]); if (c) return c; }
  const lines = text.split('\n').map((l) => l.trim());
  // LinkedIn's job page: "Saffron Pay · Bengaluru, Karnataka, India (On-site)"
  for (const l of lines.slice(0, 8)) { const m = /^(.{2,60}?)\s+[·•]\s+(.+)$/.exec(l); if (m && (citiesIn(m[2]).length || /\b(?:on-?site|hybrid|remote|india)\b/i.test(m[2]))) { const c = asCompany(m[1]); if (c) return c; } }
  // "Data Engineer - Nimbus Analytics", "Product Analyst at Mahseer Media, Delhi NCR"
  if (title) {
    const start = title.split(/\s+/).slice(0, 2).join(' ');
    const own = lines.find((l) => l.includes(start));
    const parts = own ? own.slice(own.indexOf(start)).split(/\s+[-–—|@]\s+|\s*[,|]\s+|\s+at\s+/).slice(1) : [];
    for (const p of parts) if (new RegExp(`^${NAME}$`).test(p.replace(/[.!]+$/, '')) && !findSkills(p).size) { const c = asCompany(p); if (c) return c; }
  }
  const corp = emails.find((e) => !isFreeMail(e));
  const d = corp ? emailDomain(corp).replace(/(?:\.(?:com|in|co|io|ai|net|org|tech|dev|app|global|careers|jobs|example|uk))+$/i, '').split('.').pop() : '';
  const key = d.replace(/[^a-z0-9]/g, '');
  if (key.length > 3) {
    // "nimbusanalytics.in" or "nimbus.io", and the post says "Nimbus Analytics" somewhere: use its spelling.
    const near = [];
    for (const m of text.matchAll(/#?[A-Z][\w&'’]*(?:[ .-][A-Z][\w&'’]*){0,4}/g)) {
      const words = (m[0].startsWith('#') ? m[0].slice(1).replace(/([a-z])([A-Z])/g, '$1 $2') : m[0]).split(/\s+/);
      for (let i = 0; i < words.length; i++) for (let k = 1; k <= 4 && i + k <= words.length; k++) { const w = words.slice(i, i + k); const flat = w.join('').toLowerCase().replace(/[^a-z0-9]/g, ''); if (flat === key || (flat.startsWith(key) && k > 1)) near.push([flat === key ? 0 : k === words.length - i ? 1 : 2, w.join(' ')]); }
    }
    const c = near.sort((a, b) => a[0] - b[0]).map((x) => asCompany(x[1])).find(Boolean);
    if (c) return c;
  }
  for (const m of text.matchAll(new RegExp(`\\b(?:at|@) (${NAME})|^(?:HR|Talent Acquisition|TA|Recruiter|Hiring Manager|(?:Co-?)?Founder|CEO)[\\w &-]{0,30}?\\s*[,|@–—-]\\s*(${NAME})\\s*$`, 'gm'))) { const c = asCompany(m[1] || m[2]); if (c) return c; }
  return d.length > 2 ? (d.length <= 4 ? d.toUpperCase() : d[0].toUpperCase() + d.slice(1)) : '';
}

const MANY = /\b(?:multiple|following|below|several|various|these|open|many) (?:job )?(?:roles?|positions?|openings?|profiles?|vacanc(?:y|ies))\b(?!\s*(?:and|&)\s*respons)|\b(?:roles|positions|openings|vacancies|profiles)\s*(?:open)?\s*[:\-–]/i;
const TITLE_END = new RegExp(`${JOB_NOUN.source}(?:\\s+(?:I{1,3}|[1-4]|L\\d))?(?=\\s*(?:$|[-–—(,|:/\\d]|with\\b|in\\b|at\\b|for\\b))`, 'i');
/** A post for several jobs ("1. Data Engineer 2. BI Developer") → [{ title, years }]; [] when it's about one. */
function rolesIn(text) {
  const found = [];
  const add = (s, whole = s) => { const t = TITLE_END.test(s) ? tidyTitle(s) : ''; if (t && roleOf(t) && !found.some((x) => x.title === t)) found.push({ title: t, years: yearsWanted(whole) }); };
  if (MANY.test(text)) for (const l of text.split('\n')) { const s = l.trim().replace(/^[^\p{L}\d]+/u, '').replace(/^\(?\d{1,2}[.)]\s*/, ''); if (s.split(/\s+/).length <= 12 && !CONTACT.test(s) && !MANY.test(s)) add(s, l); }
  if (found.length > 1) return found.slice(0, 10);
  // "Hiring Java Developer, React Developer and QA Engineer"
  for (const m of text.matchAll(HIRING)) {
    const parts = m[1].split(/[.!?](?:\s|$)/)[0].split(/\s*(?:,|\/|&|\||\band\b|\bor\b)\s*/i).filter((x) => x.split(/\s+/).length <= 5 && !/^(?:to|our|you|who|work|join|with)\b/i.test(x) && TITLE_END.test(x));
    if (parts.length > 1) { found.length = 0; parts.forEach((x) => add(x)); break; }
  }
  return found.length > 1 ? found.slice(0, 10) : [];
}

/** Somebody looking for a job, or announcing a new one: not a job to apply to. */
const SEEKER = /#?\bopen ?to ?work\b|\bI(?:(?:'|’)?m| am)(?: \w+){0,3} (?:looking|seeking|searching)\b|\blooking for (?:a |my )?(?:new|next|better|full[- ]time|entry[- ]level) (?:role|opportunit|job|position|challenge)|\bmy next (?:role|opportunity|job|challenge)\b|\b(?:any leads|refer me|referrals? (?:would|will) (?:be|help))\b|\bI(?:'|’)?m (?:starting|joining)\b|\bhappy to share that I\b|\bstarting a new position\b/i;
const EMPLOYER = /\b(?:we(?:'|’)?re|we are|is|are|am|team is) (?:now |actively |currently |urgently )?(?:hiring|recruiting)\b|\bhiring (?:for|an?|alert)\b|(?:^|\n)\W{0,4}(?:now |urgent(?:ly)? )?hiring\b|\bvacanc|\bopenings? for\b/i;

// ------------------------------------------------------------------ years, pay, place
const WORD_NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
export function yearsWanted(text) {
  const t = String(text || '').replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\b(?=\s*(?:\(\d+\))?\s*\+?\s*(?:years?|yrs?|to))/gi, (w) => WORD_NUM[w.toLowerCase()]).replace(/(\d)\s*\(\d+\)/g, '$1');
  const found = [];
  const taken = [];
  const push = (m, min, max, labelled) => {
    const end = m.index + m[0].length;
    if (taken.some(([a, b]) => m.index < b && end > a)) return; // "1-3 years of experience" isn't also "3 years"
    taken.push([m.index, end]);
    const ctx = t.slice(Math.max(0, m.index - 70), m.index + m[0].length + 50).toLowerCase();
    if (!(min >= 0 && min <= 25) || (max != null && (max < min || max > 35))) return;
    if (min >= 10 && /\b(?:founded|legacy|our company|we have been|in business|heritage|history|established|serving|clients for)\b/.test(ctx)) return;
    if (/\b(?:bond|contract period|service agreement|warranty|old company|age)\b/.test(ctx)) return;
    found.push({ min, max: max ?? null, text: m[0].trim(), labelled, general: /experience|exp\b|yoe/.test(ctx) });
  };
  const Y = '(?:years?|yrs?|yoe)\\b\\.?';
  for (const m of t.matchAll(new RegExp(`(?:experience|exp|yoe)[ \\t]*(?:required|needed|range|level)?[ \\t]*[:\\-–—]+[ \\t]*(?:min(?:imum)?[ \\t]*)?(\\d{1,2}(?:\\.\\d)?)\\s*\\+?(?:\\s*(?:-|–|—|to)\\s*(\\d{1,2}(?:\\.\\d)?))?\\s*\\+?\\s*(?:${Y})?`, 'gi'))) push(m, Number(m[1]), m[2] ? Number(m[2]) : null, true);
  for (const m of t.matchAll(new RegExp(`(\\d{1,2}(?:\\.\\d)?)\\s*\\+?\\s*(?:-|–|—|to)\\s*(\\d{1,2}(?:\\.\\d)?)\\s*\\+?\\s*${Y}`, 'gi'))) push(m, Number(m[1]), Number(m[2]), false);
  for (const m of t.matchAll(new RegExp(`(\\d{1,2}(?:\\.\\d)?)\\s*(?:\\+|plus)\\s*${Y}`, 'gi'))) push(m, Number(m[1]), null, false);
  for (const m of t.matchAll(new RegExp(`(?:minimum|min\\.?|at ?least|over|more than|above)\\s*(?:of\\s*)?(\\d{1,2})\\s*\\+?\\s*${Y}`, 'gi'))) push(m, Number(m[1]), null, false);
  for (const m of t.matchAll(new RegExp(`(\\d{1,2})\\s*${Y}(?:\\s+of)?\\s+(?:[\\w/&-]+\\s+){0,4}(?:experience|exp)\\b`, 'gi'))) push(m, Number(m[1]), null, false);
  const pool = found.filter((f) => f.labelled).length ? found.filter((f) => f.labelled) : found.filter((f) => f.general).length ? found.filter((f) => f.general) : found;
  if (pool.length) {
    // "5+ years in software, 2+ years with Spark": the overall requirement is the largest minimum; keep a range if one was given for it.
    const top = pool.reduce((a, f) => (f.min > a.min || (f.min === a.min && f.max != null && a.max == null) ? f : a));
    return { min: top.min, max: top.max, text: top.text };
  }
  if (/\b(?:freshers?(?: can apply)?|recent graduates?|entry[- ]level|no (?:prior )?experience (?:required|needed)|202\d (?:batch|pass ?outs?|graduates?))\b/i.test(t)) return { min: 0, max: 1, text: 'Freshers' };
  return null;
}

const toNum = (s) => Number(String(s).replace(/,/g, ''));
/** Pay → yearly { min, max, currency, text }. Understands LPA, lakhs, monthly stipends, and $ / € / £ ranges. */
export function salaryIn(text) {
  const t = String(text || '').replace(/\u00a0/g, ' ');
  let m = /(?:(up ?to|max(?:imum)?)\s*)?(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*(?:l|lpa|lakhs?|lacs?)?\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*(?:lpa|l\.?p\.?a\.?|lakhs?|lacs?|l\b)/i.exec(t);
  if (m && Number(m[3]) >= Number(m[2]) && Number(m[3]) <= 500) return { min: Number(m[2]) * 1e5, max: Number(m[3]) * 1e5, currency: 'INR', text: m[0].trim() };
  m = /(up ?to|max(?:imum)?|upto)?\s*(?:₹|rs\.?|inr)?\s*(\d{1,3}(?:\.\d{1,2})?)\s*\+?\s*(?:lpa|l\.p\.a\.?|lakhs?\s*(?:per annum|p\.?a\.?|\/ ?(?:year|annum)|ctc)|lacs? per annum)/i.exec(t);
  if (m && Number(m[2]) > 0 && Number(m[2]) <= 500) return { min: m[1] ? null : Number(m[2]) * 1e5, max: Number(m[2]) * 1e5, currency: 'INR', text: m[0].trim() };
  m = /(?:₹|rs\.?|inr)\s*(\d[\d,]{3,12})(?:\s*(?:-|–|—|to)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]{3,12}))?\s*(?:\/-)?\s*(per month|\/ ?month|monthly|p\.?m\.?\b|a month|per annum|\/ ?year|per year|yearly|p\.?a\.?\b|annually)?/i.exec(t);
  if (m) {
    const a = toNum(m[1]);
    const b = m[2] ? toNum(m[2]) : a;
    const monthly = m[3] ? /month|p\.?m/i.test(m[3]) : b < 150000;
    const k = monthly ? 12 : 1;
    const other = /^\s*(?:\/-)?\s*(?:per|a|\/)\s*(?:day|hour|week|task|lead)/i.test(t.slice(m.index + m[0].length));
    if (!other && b >= a && b * k >= 60000 && b * k <= 5e7) return { min: a * k, max: b * k, currency: 'INR', text: m[0].trim(), ...(monthly ? { monthly: true } : {}) };
  }
  m = /([$€£])\s*(\d{2,3}(?:,\d{3})|\d{2,3}\s*k)(?:\.\d+)?\s*(?:-|–|—|to)\s*[$€£]?\s*(\d{2,3}(?:,\d{3})|\d{2,3}\s*k)/i.exec(t);
  if (m) {
    const n = (s) => (/k/i.test(s) ? parseFloat(s) * 1000 : toNum(s));
    return { min: n(m[2]), max: n(m[3]), currency: { $: 'USD', '€': 'EUR', '£': 'GBP' }[m[1]], text: m[0].trim() };
  }
  return null;
}

/** "₹12–18 LPA", "$120k–150k" for showing. */
export function salaryLabel(s) {
  if (!s || (!s.min && !s.max)) return '';
  if (s.currency === 'INR') {
    const l = (n) => `${Math.round((n / 1e5) * 10) / 10}`;
    if (s.monthly && (s.max || s.min) < 1.2e6) return `₹${Math.round((s.min || s.max) / 12 / 100) / 10}k${s.max && s.min && s.max !== s.min ? `–${Math.round(s.max / 12 / 100) / 10}k` : ''} / month`;
    return s.min && s.max && s.min !== s.max ? `₹${l(s.min)}–${l(s.max)} LPA` : s.min ? `₹${l(s.min)}${s.max ? '' : '+'} LPA` : `up to ₹${l(s.max)} LPA`;
  }
  const sym = { USD: '$', EUR: '€', GBP: '£' }[s.currency] || `${s.currency} `;
  const k = (n) => `${sym}${Math.round(n / 1000)}k`;
  return s.min && s.max && s.min !== s.max ? `${k(s.min)}–${k(s.max)}` : k(s.min || s.max);
}

export function workMode(text) {
  const t = String(text || '');
  if (/\b(?:not (?:a )?remote|no remote|remote (?:is )?not|100% (?:on-?site|in[- ]office)|work from office|wfo|5 days (?:a week )?(?:from |in )?(?:the )?office)\b/i.test(t)) return 'onsite';
  if (/\bhybrid\b/i.test(t)) return 'hybrid';
  if (/\b(?:fully remote|100% remote|remote(?:[- ]first)?|work from (?:home|anywhere)|wfh)\b/i.test(t)) return 'remote';
  if (/\b(?:on-?site|in[- ]office|work from office)\b/i.test(t)) return 'onsite';
  return '';
}

// ------------------------------------------------------------------ skills by importance
const NICE = /\b(?:nice[- ]to[- ]have|good[- ]to[- ]have|preferred(?: qualifications?| skills?)?|bonus(?: points)?|is a plus|as a plus|a plus|an? (?:added )?advantage|added advantage|desirable|desired|optional|brownie points|familiarity with|exposure to|it(?:'|’)s great if)\b/i;
const NICE_HEAD = /^\W{0,4}(?:nice|good) to have|^\W{0,4}(?:preferred|bonus|desired|desirable|optional|plus|additional)\b/i;
const SKIP_HEAD = /^\W{0,4}(?:about (?:us|the (?:company|team|organi[sz]ation)|[A-Z]\w+)|who we are|our (?:company|story|values|culture|mission)|why (?:join|work|us)|benefits|perks|what we offer|we offer|compensation|equal opportunity|eeo|diversity|disclaimer|how to apply|application process|life at)\b/i;
const HEAD = /^\W{0,4}[A-Z][A-Za-z'’ /&-]{2,60}:?\s*$|:\s*$/;

function splitSkills(text) {
  const must = new Map();
  const nice = new Map();
  let zone = 'must';
  for (const l of text.split('\n')) {
    const t = l.trim();
    if (!t) continue;
    if (t.length < 80 && HEAD.test(t)) zone = NICE_HEAD.test(t) ? 'nice' : SKIP_HEAD.test(t) ? 'skip' : 'must';
    else if (t.length < 60 && NICE_HEAD.test(t) && /:/.test(t)) zone = 'nice';
    const found = findSkills(t);
    if (!found.size) continue;
    // "Must: Python. Nice to have: Go" on one line: split at the marker.
    const cutAt = zone === 'must' ? t.search(NICE) : -1;
    for (const [label, e] of found) {
      const isNice = zone === 'nice' || (cutAt >= 0 && (e.at[0] > cutAt || cutAt > t.length - 45));
      if (zone === 'skip') continue;
      const map = isNice ? nice : must;
      map.set(label, (map.get(label) || 0) + e.count);
    }
  }
  const order = (m) => [...m.entries()].sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  const mustList = order(must);
  return { must: mustList, nice: order(nice).filter((s) => !must.has(s)) };
}

// ------------------------------------------------------------------ how to apply
const NOT_FOR_CV = /accommodat|disabilit|privacy|gdpr|legal|press|media|fraud|scam|report|abuse|security@|noreply|no-reply|donotreply|unsubscribe|support@|help@|grievance|investor|sales@|info-?sec/i;
const CV_CUE = /\b(?:send|share|mail|e-?mail|drop|forward|submit|apply|cv|resume|résumé|profile|reach|write|contact|interested|refer)\b/i;

function pickEmail(text, emails) {
  let best = null;
  for (const e of emails) {
    const at = text.toLowerCase().indexOf(e.split('@')[0]);
    const near = at < 0 ? text : text.slice(Math.max(0, at - 220), at + e.length + 90);
    if (NOT_FOR_CV.test(e) || /\b(?:accommodation|disabilit|privacy|fraudulent|scam|report (?:it|this)|data protection)\b/i.test(near)) continue;
    const score = (CV_CUE.test(near) ? 2 : 0) + (/\b(?:hr|career|careers|jobs?|talent|recruit|hiring|resume|cv|people)\b/i.test(e.replace(/[._-]/g, ' ')) ? 1 : 0) + (isFreeMail(e) ? 0 : 0.5);
    if (!best || score > best.score) best = { email: e, score };
  }
  return best && best.score >= 1 ? best.email : best && text.length < 1800 ? best.email : '';
}

const ASKS = [
  ['total_exp', 'Total experience', /\btotal (?:work |years of )?(?:exp(?:erience)?|yoe)\b|\byears? of exp(?:erience)?\s*(?:[:,\-–]|$)|^\W*(?:experience|exp|yoe)\s*[:\-–]?\s*_*$/im],
  ['relevant_exp', 'Relevant experience', /\brel(?:evant|\.)? (?:years of )?exp(?:erience)?\b/i],
  ['ctc', 'Current CTC', /\b(?:current|present|existing)\s*(?:\/\s*last\s*)?(?:ctc|salary|package|compensation|fixed)\b|\bcctc\b|\bc\.?ctc\b/i],
  ['ectc', 'Expected CTC', /\b(?:expected|exp\.?|desired)\s*(?:ctc|salary|package|compensation)\b|\bectc\b|\be\.?ctc\b|\bcurrent (?:and|&|\/) expected (?:ctc|salary)\b/i],
  ['notice', 'Notice period', /\bnotice\s*period\b|\b(?:np|lwd)\b(?=\s*[:,\-–\n/)]|$)|\blast working (?:day|date)\b|\bhow soon can you join\b|\bavailability to join\b/i],
  ['location', 'Current location', /\bcurrent\s*(?:location|city)\b|\bpresent location\b/i],
  ['pref_location', 'Preferred location', /\bpreferred\s*(?:location|city)\b|\b(?:willing|open|ready|okay|ok) (?:to|for) relocat|\brelocation\s*[:?]/i],
  ['linkedin', 'LinkedIn', /\blinkedin (?:profile|url|link|id)\b/i],
  ['github', 'GitHub', /\bgithub (?:profile|url|link|id)\b/i],
  ['portfolio', 'Portfolio', /\bportfolio (?:link|url)?\b/i],
  ['reason', 'Reason for change', /\breason for (?:job )?(?:change|leaving|switch)\b/i],
  ['offers', 'Offers in hand', /\b(?:offers? in hand|any (?:other )?offers?|holding (?:any )?offers?)\b/i],
  ['phone', 'Phone', /\b(?:contact|mobile|phone) (?:number|no)\b/i],
];
export const ASK_LABELS = Object.fromEntries(ASKS.map(([id, label]) => [id, label]));

/** What the post asks applicants to include, only when it really is a request ("share CV with CTC, notice period…"). */
function asksIn(text) {
  const start = text.search(/\b(?:share|send|mail|mention|include|along with|with (?:the )?(?:below|following)|following details|below details|details (?:required|needed)|please (?:share|provide|mention|fill))\b/i);
  if (start < 0) return [];
  const zone = text.slice(start);
  return ASKS.filter(([, , re]) => re.test(zone)).map(([id]) => id);
}

/** The subject line a post insists on: “Mention ‘Data Engineer – Pune’ in the subject”. */
export function subjectWanted(text) {
  const t = String(text || '');
  const pats = [
    /subject(?:\s*line)?\s*(?:of the (?:mail|email)\s*)?(?:should be|must be|as|is|:|-|–|=|format)*\s*[:\-–]?\s*["“”'‘«]([^"“”'’»\n]{4,140})["”“'’»]/i,
    /["“'‘]([^"”'’\n]{4,140})["”'’]\s*(?:in|as|on) (?:the )?(?:mail |email )?subject/i,
    /^\W{0,4}(?:email |mail )?subject(?:\s*line)?\s*[:\-–]\s*([^\n]{4,140})$/im,
    /\bwith (?:the )?subject(?:\s*line)?\s+([A-Z][^\n.]{4,120})/,
  ];
  for (const re of pats) { const m = re.exec(t); if (m) return line(m[1], 140); }
  return '';
}

function noticeWanted(text) {
  const t = String(text || '');
  const upTo = /\bimmediate(?:ly)?(?:\s*joiners?)?\s*(?:to|-|–|or|\/)\s*(?:max(?:imum)?\s*)?(?:\d{1,2}\s*(?:-|–)\s*)?(\d{1,2})\s*days/i.exec(t);
  if (upTo) return { days: Number(upTo[1]), text: `Joins within ${upTo[1]} days`, strict: false };
  if (/\bimmediate(?:ly)?\s*(?:joiners?|joining|available|availability|start)\b/i.test(t)) {
    const m = /immediate(?:ly)?[^.\n]{0,40}?(\d{1,2})\s*(?:-|–|to)?\s*(\d{1,2})?\s*days/i.exec(t);
    return { days: m ? Number(m[2] || m[1]) : 15, text: 'Immediate joiners', strict: /\bimmediate(?:ly)?\s*joiners?\s*only\b|\bonly immediate\b/i.test(t) };
  }
  const m = /(?:notice period|np)\s*(?:[:\-–]|of|is|should be|must be|less than|within|up ?to|max(?:imum)?)*\s*(?:0\s*(?:-|–|to)\s*)?(\d{1,3})\s*days/i.exec(t) || /\b(?:join|joining)\s*(?:within|in)\s*(\d{1,3})\s*days/i.exec(t);
  return m ? { days: Number(m[1]), text: `Joins within ${m[1]} days`, strict: false } : null;
}

// ------------------------------------------------------------------ warnings
const RISKS = [
  ['fee', 'Asks for money', /\b(?:registration|processing|training|security|refundable|joining|application|placement|laptop|documentation|verification)\s*(?:fees?|charges?|deposits?|amount)\b|\bpay (?:rs\.?|₹|inr)\s*\d|\bconsultancy (?:fees?|charges?)\b/i, /\b(?:no|zero|without|free of|not? (?:charge|ask|require)|never (?:ask|charge)|don(?:'|’)?t (?:ask|charge))\b[^.\n]{0,60}$/i],
  ['unreal', 'Promises that sound too good', /\bearn\s*(?:up ?to\s*)?(?:rs\.?|₹|inr|\$)?\s*[\d,]+\s*(?:k\b)?[^.\n]{0,20}(?:per|a|\/)\s*(?:day|week|hour)|\bdaily pay(?:out|ment)|\b(?:guaranteed (?:job|placement|income)|100% (?:job|placement) (?:guarantee|assurance)|without interview|no interview|direct joining|backdoor|proxy interview)\b/i],
  ['docs', 'Asks for ID or bank details up front', /\b(?:aadha+r|pan card|bank (?:account )?(?:details|statement)|otp|passport copy|cancelled cheque)\b/i],
  ['chat', 'Only reachable on a chat app', /\b(?:whats ?app|telegram)\s*(?:only|me|us|on|at|no|number|:)|\bt\.me\/|\bwa\.me\//i],
];

function risksIn(text, emails, company) {
  const out = [];
  for (const [code, label, re, unless] of RISKS) {
    const m = re.exec(text);
    if (!m) continue;
    if (unless && unless.test(text.slice(Math.max(0, m.index - 80), m.index))) continue;
    if (code === 'chat' && emails.some((e) => !isFreeMail(e))) continue;
    out.push({ code, text: label, high: code !== 'chat' });
  }
  if (emails.length && emails.every(isFreeMail) && company) out.push({ code: 'freemail', text: `Uses a personal address, not one from ${company}`, high: false });
  return out;
}

function restrictionsIn(text) {
  const out = [];
  let m = /\b(?:only\s+)?(female|male|women|men|ladies)\s*(?:candidates?|applicants?)?\s*only\b|\bonly\s+(female|male|women|men)\b/i.exec(text);
  if (m) out.push({ code: 'gender', text: `Says “${line(m[0], 40)}”` });
  m = /\b(?:u\.?s\.?a?\.? citizens?(?:hip)?|security clearance|green card(?: holders?)?)\b/i.exec(text);
  if (m) out.push({ code: 'clearance', text: `Needs ${/clearance/i.test(m[0]) ? 'a security clearance' : 'US citizenship or a green card'}` });
  m = /\b(?:no (?:visa )?sponsorship|(?:not|unable to|cannot|can't|won't) (?:provide |offer )?(?:visa )?sponsor(?:ship)?|without (?:visa )?sponsorship)\b/i.exec(text);
  if (m) out.push({ code: 'visa', text: 'No visa sponsorship' });
  m = /\b(?:authori[sz]ed to work|right to work|eligible to work|work authori[sz]ation)\s+in\s+(the\s+)?(U\.?S\.?A?\b\.?|U\.?K\.?\b|EU\b|[A-Z][a-z]+(?:\s[A-Z][a-z]+){0,2})/.exec(text);
  if (m && !/india/i.test(m[2])) out.push({ code: 'work_auth', text: `Needs the right to work in ${m[1] || ''}${m[2]}` });
  m = /\b((?:20[12]\d)(?:\s*(?:\/|,|-|–|and|&|or)\s*(?:20)?[12]\d)*)\s*(?:batch|pass ?outs?|passouts?|graduates?)\b|\b(?:batch|pass ?outs?)(?: of)?\s*[:\-–]?\s*((?:20[12]\d)(?:\s*(?:\/|,|-|–|and|&|or)\s*(?:20)?[12]\d)*)/i.exec(text);
  if (m) {
    const ys = uniq((m[1] || m[2]).match(/(?:20)?[12]\d/g).map((y) => Number(y.length === 2 ? `20${y}` : y))).sort((a, b) => a - b);
    const range = ys.length === 2 && /-|–/.test(m[1] || m[2]) ? Array.from({ length: ys[1] - ys[0] + 1 }, (_, i) => ys[0] + i) : ys;
    out.push({ code: 'batch', text: `For ${range.join(', ')} graduates`, years: range });
  }
  if (/\b(?:tier[- ]?1|premier|top[- ]tier)\s*(?:institutes?|colleges?|institutions?)\b|\bonly (?:iit|nit)/i.test(text)) out.push({ code: 'college', text: 'Prefers tier-1 colleges' });
  return out;
}

const HIRING_WORDS = /\b(?:hiring|job|role|position|opening|vacanc|opportunit|responsibilit|requirements?|qualifications?|experience|apply|resume|cv|candidate|joining|joiners|recruit|intern(?:ship)?|we(?:'|’)?re looking|years? of exp|lpa|ctc|jd)\b/gi;

/**
 * Free text → job facts. `hint` holds what's already known from the source ({ title, company, location, url, applyUrl }).
 */
export function parseJob(input, hint = {}) {
  const text = plainText(input);
  const all = [hint.title, hint.location, text].filter(Boolean).join('\n');
  const emails = emailsIn(text).filter((e) => !/linkedin\.com$/.test(e));
  const links = linksIn(text);
  const roles = hint.title ? [] : rolesIn(text);
  const named0 = roles.length ? roles[0].title : findTitle(text, hint);
  const company = findCompany(text, named0, hint, emails);
  const title = hint.title || !company ? named0 : ((t) => (t && roleOf(t) ? t : named0))(named0.replace(new RegExp(`\\s*(?:[-–—|,@]|\\bat\\b)\\s*${company.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*$`, 'i'), ''));
  const cities = citiesIn([hint.location, (/^\W{0,4}(?:job |work )?(?:location|city|place|based (?:in|at))s?\s*[:\-–—]+\s*(.+)$/im.exec(text) || [])[1]].filter(Boolean).join(' '));
  const named = cities.length ? cities : citiesIn(all).slice(0, 6);
  const form = links.find((l) => /forms\.gle|docs\.google\.com\/forms|typeform|airtable\.com\/.*form|tally\.so|zfrmz|forms\.office/i.test(l)) || '';
  const liJob = [hint.url, ...links].map(linkedinJobId).find(Boolean) || null;
  const site = hint.applyUrl || links.find((l) => !/linkedin\.com|lnkd\.in|forms|wa\.me|t\.me|whatsapp|youtube|youtu\.be|instagram|facebook|twitter|x\.com\//i.test(l) && /career|job|apply|greenhouse|lever\.co|ashbyhq|workable|smartrecruiters|recruitee|myworkday|zohorecruit|keka|darwinbox|freshteam|icims|taleo|successfactors|naukri|instahyre|cutshort|wellfound|hirist|unstop/i.test(l)) || '';
  const applyTo = pickEmail(text, emails);
  const short = links.find((l) => /\/\/lnkd\.in\//i.test(l)) || '';
  const method = applyTo ? 'email' : site ? 'site' : form ? 'form' : liJob || short ? 'linkedin' : /\b(?:dm|inbox|message) me\b|\bcomment\b.{0,20}\binterested\b/i.test(text) ? 'dm' : hint.url && /linkedin\.com\/(?!posts\/|feed\/)/i.test(hint.url) ? 'linkedin' : 'unknown';
  const words = new Set((text.match(HIRING_WORDS) || []).map((w) => w.toLowerCase()));
  const years = roles.length ? roles[0].years || yearsWanted(all) : yearsWanted(all);
  const salary = salaryIn(all);
  // Two signs that this is a job: hiring words, a way to apply, the years or pay it asks for, a place.
  const signals = (applyTo ? 2 : 0) + (words.size >= 2 ? 2 : words.size) + (site || form || liJob || method === 'dm' ? 1 : 0) + (years ? 1 : 0) + (salary ? 1 : 0) + (cities.length ? 1 : 0) + (EMPLOYER.test(text) ? 1 : 0);
  const deg = /\b(?:must have|required|require|minimum|qualification|education|degree)\b/i.test(text) ? degreeIn((/^.*\b(?:qualification|education|degree|graduat|b\.?\s?tech|bachelor|master|m\.?\s?tech|mba)\b.*$/im.exec(text) || [''])[0]) : null;
  const person = (/\b(?:[Cc]ontact|[Rr]each out to|[Rr]egards|[Tt]hanks(?: (?:and|&) [Rr]egards)?|[Rr]ecruiter|[Pp]osted by|HR(?=\s*[:\-–]))\s*[:,\-–]?\s*\n?\s*([A-Z][a-z]+(?:\s[A-Z][a-z]+){0,2})(?=[\s,.|\n(]|$)/.exec(text) || [])[1] || '';
  return {
    title, roles, company, cities: named, countries: countriesIn([hint.location, named.join(' '), title].filter(Boolean).join(' ')).length ? countriesIn([hint.location, named.join(' '), title].filter(Boolean).join(' ')) : countriesIn(text.slice(0, 1500)),
    mode: workMode(all), years, salary, skills: splitSkills(company.length > 3 ? all.split(company).join(' ') : all), // "Chinar Robotics" doesn't ask for robotics
    employment: /\bintern(?:ship)?s?\b/i.test(`${title}\n${text.slice(0, 400)}`) ? 'internship' : /\b(?:contract(?:ual)?|c2h|c2c|freelance)\b/i.test(text.slice(0, 1500)) ? 'contract' : /\bpart[- ]time\b/i.test(text) ? 'part-time' : 'full-time',
    emails, phones: phonesIn(text), links: links.slice(0, 12), linkedinId: liJob, method, applyTo, applyUrl: site || form || (liJob ? '' : short || cleanUrl(hint.url) || ''),
    subject: applyTo ? subjectWanted(text) : '', asks: applyTo || form ? asksIn(text) : [], person: person && !roleOf(person) && !/^(?:Team|Hiring|Human|The|For|All)\b/.test(person) ? person : '',
    notice: noticeWanted(text), degree: deg ? deg.id : null, restrictions: restrictionsIn(text), risks: risksIn(text, emails, company),
    isJob: !!title && (!!hint.title || (signals >= 2 && !(SEEKER.test(text) && !EMPLOYER.test(text)))), full: text.length >= 350,
  };
}

/** The same job seen twice (alert + post + company site) gets the same key. */
export function jobKey({ title, company, cities = [], linkedinId, url }) {
  if (company && title) return `job:${companyKey(company).replace(/ /g, '-')}:${dropLevel(title).replace(/ /g, '-').slice(0, 60)}:${norm(title).match(/\b(?:senior|sr|junior|jr|lead|principal|staff|intern|ii|iii|1|2|3)\b/)?.[0] || ''}:${cities[0] ? norm(cities[0]) : ''}`;
  if (linkedinId) return `li:${linkedinId}`;
  return `x:${hash(`${norm(title)}|${norm(company)}|${url || ''}`)}`;
}
