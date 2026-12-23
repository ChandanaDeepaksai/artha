// Between the database and the logic: a stored job row ↔ the job object the matching, letters and rules work with. Used
// by the page and the server, so both always judge a job the same way. Pure.
import { arr, line, cut } from './text.js';
import { parseJob, jobKey, plainText } from './jobpost.js';
import { bestRole } from './match.js';
import { roleOf } from './roles.js';

const KEEP = ['cities', 'countries', 'mode', 'years', 'salary', 'skills', 'employment', 'restrictions', 'risks', 'notice', 'asks', 'subject', 'person', 'degree', 'full', 'location', 'pay', 'phones', 'also'];

/**
 * What a source knows about a job → a job_posts row (without user_id).
 * found: { title, company, location, url, applyUrl, linkedinId, text, pay, postedAt }
 * resumes: yours, to choose the right job when one post lists several.
 */
export function rowFrom(found, { source = 'manual', at = Date.now(), resumes = [] } = {}) {
  const text = plainText(found.text || '', 30000);
  const hint = { title: found.title, company: found.company, location: found.location, url: found.url, applyUrl: found.applyUrl };
  const p = parseJob(text || [found.title, found.company, found.location, found.pay].filter(Boolean).join('\n'), hint);
  if (found.mode && !p.mode) p.mode = found.mode;
  if (p.roles.length) {
    const one = bestRole(p.roles, resumes);
    Object.assign(p, { title: one.title, years: one.years || p.years, also: p.roles.filter((r) => r !== one).map((r) => r.title) });
  }
  const facts = Object.fromEntries(KEEP.filter((k) => p[k] != null && p[k] !== '' && !(Array.isArray(p[k]) && !p[k].length)).map((k) => [k, p[k]]));
  facts.location = line(found.location || arr(p.cities).join(', '), 140);
  if (found.pay && !p.salary) facts.pay = line(found.pay, 60);
  facts.full = !!text && p.full;
  const linkedinId = found.linkedinId || p.linkedinId || null;
  const row = {
    source, title: line(p.title || found.title, 160), company: line(p.company || found.company, 120), linkedin_id: linkedinId, url: found.url || (linkedinId ? `https://www.linkedin.com/jobs/view/${linkedinId}/` : ''),
    method: p.method === 'unknown' && linkedinId ? 'linkedin' : p.method, apply_to: p.applyTo || '', apply_url: found.applyUrl || p.applyUrl || '', description: text, facts,
    posted_at: found.postedAt || null, found_at: new Date(at).toISOString(),
  };
  row.key = jobKey({ title: row.title, company: row.company, cities: p.cities, linkedinId, url: row.url || cut(text, 200) });
  return { row, isJob: p.isJob };
}

/** Database row → job object. */
export function jobFrom(row) {
  const f = row.facts || {};
  return {
    id: row.id, source: row.source, title: row.title, company: row.company, linkedinId: row.linkedin_id, url: row.url, method: row.method, applyTo: row.apply_to, applyUrl: row.apply_url,
    description: row.description || '', postedAt: row.posted_at || row.found_at, foundAt: row.found_at, status: row.status, closed: row.status === 'closed',
    cities: arr(f.cities), countries: arr(f.countries), mode: f.mode || '', years: f.years || null, salary: f.salary || null, skills: f.skills || { must: [], nice: [] }, employment: f.employment || '',
    restrictions: arr(f.restrictions), risks: arr(f.risks), notice: f.notice || null, asks: arr(f.asks), subject: f.subject || '', person: f.person || '', degree: f.degree || null, full: !!f.full,
    location: f.location || arr(f.cities).join(', '), pay: f.pay || '', phones: arr(f.phones), also: arr(f.also),
  };
}

/** Résumé row → what matching needs. The label you gave it says what kind of job it's for. */
export const resumeFrom = (r) => ({ id: r.id, label: r.label, parsed: r.parsed && r.parsed.sections ? { ...r.parsed, role: roleOf(r.label) || r.parsed.role } : null, active: r.active !== false && !r.for_job });
