// Files on this device: reading the résumés you upload, building tailored versions and saving things to your downloads.
import { androidCall, isAndroidApp } from '../../js/lib/android.js';
import { readPdf } from './core/pdf-text.js';
import { readDocx, editDocx } from './core/docx.js';
import { isZip } from './core/zip.js';
import { parseResume, looksLikeResume } from './core/resume.js';
import { writeResumePdf, pdfDocFor } from './core/pdf-write.js';
import { applyEdits, docxEdits, mergeEdits } from './core/tailor.js';

export const MAX_FILE = 3 * 1024 * 1024;
export const PDF = 'application/pdf';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function toB64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return btoa(s);
}
export function fromB64(data) {
  const s = atob(String(data || '').replace(/^data:[^,]*,/, ''));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
export const isDocx = (r) => /\.docx$/i.test((r && r.file_name) || '') || (r && r.mime) === DOCX;

/** PDF or Word bytes → { parsed, info, mime, kind }. Throws an Error with a sentence that says what to do. */
export function readResumeBytes(bytes, name = '') {
  const head = String.fromCharCode(...bytes.subarray(0, 8));
  if (head.startsWith('\xd0\xcf\x11\xe0')) throw new Error('That’s the old Word format (.doc). In Word choose File → Save as → .docx or PDF, then upload that.');
  if (isZip(bytes)) {
    const d = readDocx(bytes);
    const parsed = parseResume(d.lines, { links: d.links });
    if (parsed.text.length < 80) throw new Error('That Word file has almost no text in it. Is it the right file?');
    return { parsed, info: { kind: 'docx', columns: 1, unreadable: 0, images: 0 }, mime: DOCX, kind: 'docx' };
  }
  if (!/%PDF-/.test(String.fromCharCode(...bytes.subarray(0, 1024)))) throw new Error(`${name ? `“${name}”` : 'That file'} isn’t a PDF or Word (.docx) file.`);
  const r = readPdf(bytes);
  const pages = Array.isArray(r.pages) ? r.pages.length : Number(r.pages) || 1;
  return { parsed: parseResume(r.lines, { links: r.links }), info: { kind: 'pdf', pages, columns: r.columns || 1, unreadable: r.unreadable || 0, images: r.images || 0 }, mime: PDF, kind: 'pdf' };
}

/** A File from an <input> → { bytes, name, …readResumeBytes }. */
export async function readResumeFile(file) {
  if (file.size > MAX_FILE) throw new Error('That file is over 3 MB. Résumés are usually far smaller — remove large pictures and export it again.');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const r = readResumeBytes(bytes, file.name);
  return { ...r, bytes, name: file.name, resume: looksLikeResume(r.parsed) };
}

/** Pasted résumé text → a clean PDF made from it. */
export function resumeFromText(text, label) {
  const parsed = parseResume(text);
  if (!looksLikeResume(parsed)) throw new Error('That doesn’t look like a résumé yet. Paste all of it, including your contact details, experience and skills.');
  const bytes = writeResumePdf(pdfDocFor(parsed), { maxPages: 2 });
  return { parsed, bytes, name: `${label || parsed.headline || 'Resume'}.pdf`, mime: PDF, kind: 'pdf', resume: true, info: { kind: 'pdf', pages: 1, columns: 1, unreadable: 0, images: 0, made: true } };
}

/**
 * A new version of a résumé with the changes you accepted. Word files are edited in place and keep their design; PDFs can't
 * be edited, so a clean one-column PDF is written from the same content.
 */
export function buildTailored({ resume, bytes, edits, profile = {} }) {
  const parsed = resume.parsed;
  const list = mergeEdits(edits);
  if (isDocx(resume)) {
    const word = docxEdits(list, parsed);
    const r = word.every(Boolean) ? editDocx(bytes, word) : null;
    if (r && r.done.length === list.length) {
      const back = readResumeBytes(r.bytes);
      return { ...back, bytes: r.bytes, applied: list.length, missed: 0, format: 'docx' };
    }
  }
  const { sections, applied } = applyEdits(parsed, list);
  const out = writeResumePdf(pdfDocFor(parsed, { sections, profile }), { maxPages: Math.max(1, Math.min(3, (resume.file_info && resume.file_info.pages) || 1)) });
  const back = readResumeBytes(out);
  return { ...back, parsed: { ...back.parsed, name: back.parsed.name || parsed.name }, bytes: out, applied, missed: list.length - applied, format: 'pdf' };
}

/** Saves bytes or text as a download (in the Android app: to the phone's Downloads folder). → true when it worked. */
export function saveFile(name, data, mime = 'application/octet-stream') {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  if (isAndroidApp()) return androidCall('saveFile', name, mime, toB64(bytes));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return true;
}
