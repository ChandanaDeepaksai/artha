// Reads LinkedIn's own data export (LinkedIn → Settings → Data privacy → Get a copy of your data): the .zip or any CSV in
// it. Used for people you know at a company, jobs you already applied to or saved, and the skills on your profile.
// Everything is read on your device. Pure.
import { openZip, isZip } from './zip.js';
import { line, linkedinJobId, linkedinJobUrl, companyKey } from './text.js';
import { parseCSV } from '../../../js/core/csv.js';
import { canonicalSkill, skillInfo } from './skills.js';

const key = (h) => String(h || '').replace(/^\ufeff/, '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();

/** CSV text → rows as objects. LinkedIn puts a "Notes:" paragraph above some headers, which is skipped. */
function table(text, mustHave) {
  const rows = parseCSV(String(text || ''));
  const at = rows.findIndex((r) => mustHave.every((k) => r.map(key).includes(k)));
  if (at < 0) return null;
  const heads = rows[at].map(key);
  return rows.slice(at + 1).filter((r) => r.some((c) => String(c).trim())).map((r) => Object.fromEntries(heads.map((h, i) => [h, String(r[i] ?? '').trim()])));
}

const MONTH = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/** "12 Mar 2024", "3/14/24, 9:15 AM", "2024-03-12" → ISO date or null. */
export function exportDate(s) {
  const t = String(s || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})/.exec(t);
  if (m && MONTH[m[2].toLowerCase()]) return `${m[3]}-${String(MONTH[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(t); // LinkedIn writes month first
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  return null;
}

const READERS = [
  ['contacts', /connections?\.csv$/i, ['first name', 'last name', 'company'], (r) => {
    const name = line(`${r['first name']} ${r['last name']}`, 100);
    return name && r.company ? { name, company: line(r.company, 120), company_key: companyKey(r.company), position: line(r.position, 140), url: /^https:\/\/www\.linkedin\.com\//.test(r.url || '') ? r.url : '', connected_on: exportDate(r['connected on']) } : null;
  }],
  ['applied', /job applications?.*\.csv$/i, ['company name', 'job title', 'application date'], (r) => {
    const id = linkedinJobId(r['job url']);
    return r['job title'] || r['company name'] ? { title: line(r['job title'], 140), company: line(r['company name'], 120), url: id ? linkedinJobUrl(id) : '', linkedinId: id, date: exportDate(r['application date']), resume: line(r['resume name'], 120) } : null;
  }],
  ['saved', /saved jobs?.*\.csv$/i, ['job title', 'company name', 'saved date'], (r) => {
    const id = linkedinJobId(r['job url']);
    return r['job title'] ? { title: line(r['job title'], 140), company: line(r['company name'], 120), url: id ? linkedinJobUrl(id) : '', linkedinId: id, date: exportDate(r['saved date']) } : null;
  }],
  ['skills', /(?:^|\/)skills\.csv$/i, ['name'], (r) => canonicalSkill(r.name) || null],
];

/**
 * A .zip (Uint8Array) or one CSV ({ name, text }) → { contacts, applied, saved, skills, found: [labels] }.
 */
export function readLinkedInExport(input) {
  const out = { contacts: [], applied: [], saved: [], skills: [], found: [] };
  const files = [];
  if (input instanceof Uint8Array || input instanceof ArrayBuffer) {
    if (!isZip(input)) throw new Error('Choose the .zip file LinkedIn sent you, or one of the .csv files inside it.');
    const zip = openZip(input);
    for (const n of zip.names) if (READERS.some(([, re]) => re.test(n))) files.push({ name: n, text: zip.text(n) });
  } else if (input && typeof input.text === 'string') files.push(input);
  for (const f of files) {
    // A renamed file is recognised by its columns.
    const byName = READERS.filter(([, re]) => re.test(f.name || ''));
    for (const [id, , must, map] of byName.length ? byName : READERS.filter(([x]) => x !== 'skills')) {
      const rows = table(f.text, must);
      if (!rows) continue;
      const got = rows.map(map).filter(Boolean);
      if (got.length) { out[id].push(...got); if (!out.found.includes(id)) out.found.push(id); }
      break;
    }
  }
  out.skills = [...new Set(out.skills)].filter((s) => skillInfo(s)).slice(0, 80);
  if (!out.found.length) throw new Error('No connections, applications, saved jobs or skills found in that file. In LinkedIn, ask for the full archive (or tick Connections and Jobs).');
  return out;
}
