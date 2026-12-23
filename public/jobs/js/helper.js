// The form filler for company application sites (a small Chrome / Edge extension, source in ../autofill/). It is packed here,
// in your browser, for your own Artha address: it accepts details only from your Artha pages.
import { makeZip } from './core/zip.js';
import { answersFor, applicationEmail, resumeFileName } from './core/letters.js';
import { isDocx, toB64 } from './files.js';
import { getJ, profileNow, resumeFile } from './store.js';

const FILES = ['background.js', 'bridge.js', 'fill.js', 'popup.html', 'popup.js'];
export const HELPER_VERSION = '1.0';

export function helperManifest({ protocol, hostname }) {
  return {
    manifest_version: 3, name: 'Artha form filler', version: HELPER_VERSION, description: 'Fills company application forms with your Artha details when you click it. Never submits, never runs on LinkedIn.',
    permissions: ['activeTab', 'scripting', 'storage'], optional_host_permissions: ['https://*/*'], background: { service_worker: 'background.js' },
    content_scripts: [{ matches: [`${protocol}//${hostname}/jobs/*`], js: ['bridge.js'], run_at: 'document_start' }],
    action: { default_popup: 'popup.html', default_title: 'Fill this form with Artha', default_icon: 'icon.png' }, icons: { 128: 'icon.png' },
  };
}

export async function buildHelper() {
  const get = async (url) => { const r = await fetch(new URL(url, document.baseURI)); if (!r.ok) throw new Error('Couldn’t make the form filler — check your connection and try again.'); return new Uint8Array(await r.arrayBuffer()); };
  const files = await Promise.all(FILES.map(async (name) => ({ name: `artha-form-filler/${name}`, data: await get(`autofill/${name}`) })));
  files.push({ name: 'artha-form-filler/icon.png', data: await get('../icons/icon-192.png') }, { name: 'artha-form-filler/manifest.json', data: JSON.stringify(helperManifest(location), null, 2) });
  return makeZip(files);
}

/** Is the filler installed in this browser? (It marks Artha's pages.) */
export const helperOn = () => !!document.documentElement.dataset.arthaFiller;

/** What the filler may type into one form. */
export function kitFor(view) {
  const p = profileNow();
  const parsed = (view.resume && view.resume.parsed) || {};
  const a = answersFor(p, view.resume && view.resume.parsed, view.job);
  const full = p.name || parsed.name || '';
  const [firstName, ...rest] = full.split(/\s+/);
  const num = (v) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : '');
  const years = num(p.years ?? parsed.years);
  return {
    job: `${view.job.title}${view.job.company ? ` at ${view.job.company}` : ''}`, fullName: full, firstName, lastName: rest.join(' '), email: p.email || parsed.email || '', phone: a.phone, city: a.location, linkedin: a.linkedin, github: a.github, website: a.portfolio,
    company: parsed.company || '', title: p.title || parsed.title || '', years, relevantYears: num(p.relevantYears) === '' ? years : num(p.relevantYears), ctc: p.ctc ?? '', ectc: p.ectc ?? '', notice: a.notice, noticeDays: num(p.noticeDays) === '' ? null : num(p.noticeDays), reason: a.reason,
    cover: applicationEmail({ job: view.job, resume: view.resume, profile: p, match: view.match }).body.replace(/My résumé is attached\.\s*/, ''),
  };
}
/** Hands the details and résumé for a form to the filler (only when it's installed). */
export async function handToHelper(view) {
  if (!helperOn()) return false;
  const kit = kitFor(view);
  try { const f = await resumeFile(view.resume); kit.resume = { name: resumeFileName(profileNow(), view.resume.parsed, { label: view.resume.label.split(' — ')[0] }, isDocx(view.resume) ? 'docx' : 'pdf'), mime: f.mime, data: toB64(f.bytes) }; } catch { /* the form still gets the answers */ }
  window.postMessage({ source: 'artha-jobs', kit }, location.origin);
  return getJ().phase === 'ready';
}
