// Writes a clean, single-column résumé PDF: real text in reading order, standard headings, working links — the layout
// application systems read best. Used for tailored versions and the demo; your own files are always sent unchanged.
import { arr } from './text.js';
import { textWidth, winAnsi } from './helvetica.js';

const PAGE = { w: 595.28, h: 841.89, mx: 46, my: 42 };
const INK = '0.09 0.10 0.11';
const SOFT = '0.36 0.38 0.42';

const esc = (codes) => codes.map((c) => (c === 40 || c === 41 || c === 92 ? `\\${String.fromCharCode(c)}` : c > 126 ? `\\${c.toString(8).padStart(3, '0')}` : String.fromCharCode(c))).join('');
const num = (n) => String(Math.round(n * 100) / 100);

function wrap(text, width, size, bold = false) {
  const out = [];
  let cur = '';
  for (const w of String(text).split(/\s+/).filter(Boolean)) {
    const next = cur ? `${cur} ${w}` : w;
    if (textWidth(next, size, bold) <= width || !cur) cur = next;
    else { out.push(cur); cur = w; }
  }
  if (cur) out.push(cur);
  return out;
}

/** One pass at a font size → { pages: [content], links: [[page, rect, url]] }. */
function compose(doc, size) {
  const width = PAGE.w - 2 * PAGE.mx;
  const lead = size * 1.34;
  const pages = [[]];
  const links = [];
  let y = PAGE.h - PAGE.my;
  const page = () => pages[pages.length - 1];
  const need = (h) => { if (y - h < PAGE.my) { pages.push([]); y = PAGE.h - PAGE.my; } };
  const put = (x, text, { s = size, bold = false, color = INK, url = '' } = {}) => {
    page().push(`BT /${bold ? 'F2' : 'F1'} ${num(s)} Tf ${color} rg 1 0 0 1 ${num(x)} ${num(y)} Tm (${esc(winAnsi(text))}) Tj ET`);
    if (url) links.push([pages.length - 1, [x, y - s * 0.25, x + textWidth(text, s, bold), y + s * 0.8], url]);
  };

  if (doc.name) { y -= 18; put((PAGE.w - textWidth(doc.name, 20, true)) / 2, doc.name, { s: 20, bold: true }); }
  if (doc.headline) { y -= lead * 1.15; put((PAGE.w - textWidth(doc.headline, size + 0.8)) / 2, doc.headline, { s: size + 0.8, color: SOFT }); }
  const items = arr(doc.contact).filter((c) => c && c.text);
  if (items.length) {
    const sep = '  |  ';
    const rows = [[]];
    let w = 0;
    for (const c of items) {
      const cw = textWidth(c.text, size) + (rows[rows.length - 1].length ? textWidth(sep, size) : 0);
      if (w + cw > width && rows[rows.length - 1].length) { rows.push([]); w = 0; }
      rows[rows.length - 1].push(c);
      w += cw;
    }
    for (const r of rows) {
      y -= lead * 1.1;
      let x = (PAGE.w - r.reduce((a, c, i) => a + textWidth(c.text, size) + (i ? textWidth(sep, size) : 0), 0)) / 2;
      r.forEach((c, i) => { if (i) { put(x, sep, { color: SOFT }); x += textWidth(sep, size); } put(x, c.text, { url: c.url }); x += textWidth(c.text, size); });
    }
  }

  const label = (t) => { const m = /^([^:]{2,34}):\s+(\S.*)$/.exec(t); return m ? [`${m[1]}: `, m[2]] : ['', t]; };
  const paragraph = (text, x, w, { boldLabel = false, bullet = false } = {}) => {
    const [head, rest] = boldLabel ? label(text) : ['', text];
    const hw = head ? textWidth(head, size, true) : 0;
    // The first line is shorter when a bold label ("Languages:") leads it.
    const words = rest.split(/\s+/).filter(Boolean);
    let first = '';
    while (words.length && textWidth(first ? `${first} ${words[0]}` : words[0], size) <= w - hw) first = first ? `${first} ${words.shift()}` : words.shift();
    const lines = [first, ...wrap(words.join(' '), w, size)];
    lines.forEach((l, i) => {
      need(lead);
      y -= lead;
      if (i === 0) { if (bullet) put(x - 10, '•'); if (head) put(x, head.trimEnd(), { bold: true }); }
      if (l) put(i === 0 ? x + hw : x, l);
    });
  };

  for (const s of arr(doc.sections)) {
    if (!arr(s.lines).length) continue;
    need(lead * 3.4);
    y -= lead * 1.65;
    put(PAGE.mx, String(s.title || '').toUpperCase(), { s: size + 1, bold: true });
    y -= 3.6;
    page().push(`${SOFT} RG 0.6 w ${num(PAGE.mx)} ${num(y)} m ${num(PAGE.w - PAGE.mx)} ${num(y)} l S`);
    y -= 1.5;
    const entries = ['experience', 'internships', 'projects', 'education'].includes(s.id);
    let prevBullet = true;
    s.lines.forEach((l, i) => {
      if (l.bullet) { paragraph(l.text, PAGE.mx + 14, width - 14, { boldLabel: s.id === 'skills', bullet: true }); prevBullet = true; return; }
      const [left, ...right] = String(l.text).split('\t');
      const lead1 = entries && prevBullet;
      if (right.length || (lead1 && l.text.length < 110)) {
        if (lead1 && i) y -= lead * 0.28;
        need(lead * 2);
        y -= lead;
        const r = right.join('  ');
        const rw = r ? textWidth(r, size) : 0;
        const lines = wrap(left, width - rw - 12, size, lead1);
        put(PAGE.mx, lines[0] || '', { bold: lead1 });
        if (r) put(PAGE.w - PAGE.mx - rw, r, { color: SOFT });
        for (const more of lines.slice(1)) { need(lead); y -= lead; put(PAGE.mx, more, { bold: lead1 }); }
      } else paragraph(l.text, PAGE.mx, width, { boldLabel: s.id === 'skills' });
      prevBullet = false;
    });
  }
  return { pages, links };
}

/**
 * { name, headline, contact: [{ text, url }], sections: [{ id, title, lines: [{ text, bullet }] }] } → PDF bytes.
 * Shrinks the text a little (never below 8.6 pt) to fit `maxPages`.
 */
export function writeResumePdf(doc, { maxPages = 1 } = {}) {
  let made = null;
  for (const size of [10.2, 9.9, 9.6, 9.3, 9, 8.8, 8.6]) { made = compose(doc, size); if (made.pages.length <= maxPages) break; }
  const objs = [];
  const add = (s) => { objs.push(s); return objs.length; };
  const catalog = add('');
  const tree = add('');
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids = made.pages.map((ops, i) => {
    const body = ops.join('\n');
    const content = add(`<< /Length ${body.length} >>\nstream\n${body}\nendstream`);
    const annots = made.links.filter((l) => l[0] === i).map(([, r, url]) => add(`<< /Type /Annot /Subtype /Link /Rect [${r.map(num).join(' ')}] /Border [0 0 0] /A << /S /URI /URI (${esc(winAnsi(url))}) >> >>`));
    return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${content} 0 R${annots.length ? ` /Annots [${annots.map((a) => `${a} 0 R`).join(' ')}]` : ''} >>`);
  });
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R /Lang (en) >>`;
  objs[tree - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] >>`;
  const info = add(`<< /Title (${esc(winAnsi(`${doc.name || 'Resume'}${doc.headline ? ` - ${doc.headline}` : ''}`))}) /Author (${esc(winAnsi(doc.name || ''))}) /Producer (Artha) >>`);
  let out = '%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n';
  const offsets = objs.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj\n${o}\nendobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}

/** Résumé facts (parseResume) + changed sections → the document writeResumePdf needs. */
export function pdfDocFor(parsed, { sections = parsed.sections, headline = '', profile = {} } = {}) {
  const url = (u) => String(u || '').replace(/^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');
  const contact = [
    { text: profile.email || parsed.email, url: parsed.email ? `mailto:${profile.email || parsed.email}` : '' }, { text: profile.phone || parsed.phone }, { text: parsed.location },
    { text: url(profile.linkedin || parsed.linkedin), url: profile.linkedin || parsed.linkedin }, { text: url(profile.github || parsed.github), url: profile.github || parsed.github }, { text: url(profile.website || parsed.website), url: profile.website || parsed.website },
  ].filter((c) => c.text);
  return { name: parsed.name || profile.name || '', headline: headline || parsed.headline || '', contact, sections: sections.filter((s) => s.id !== 'header' && !(s.id === 'other' && /contact|personal/i.test(s.title))) };
}
