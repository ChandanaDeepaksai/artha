// Word résumés: reads the text of a .docx and applies wording changes inside it, keeping your fonts, spacing and layout.
import { openZip, makeZip } from './zip.js';
import { xmlText } from '../../../js/core/xlsx.js';

const escXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const TOKEN = /<w:p(?=[\s>])[^>]*?(\/)?>|<\/w:p>|<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\s*\/>|<w:(?:br|cr)(?:\s[^>]*)?\/>|<w:noBreakHyphen\s*\/>|<w:numPr>|<w:pStyle\s[^>]*w:val="([^"]*)"[^>]*\/>/g;

/** Paragraphs of a WordprocessingML part: [{ text, bullet, runs: [{ from, to, text, at }], start, end }] (offsets into the XML). */
function paragraphs(xml) {
  const out = [];
  const stack = [];
  for (const m of xml.matchAll(TOKEN)) {
    const t = m[0];
    const top = stack[stack.length - 1];
    if (t.startsWith('</w:p')) { const p = stack.pop(); if (p) { p.end = m.index + t.length; out.push(p); } continue; }
    if (/^<w:p[\s>]/.test(t)) { if (!m[1]) stack.push({ text: '', bullet: false, runs: [], start: m.index, end: 0 }); continue; }
    if (!top) continue;
    if (t.startsWith('<w:t>') || /^<w:t\s/.test(t)) { const s = xmlText(m[2]); top.runs.push({ from: m.index, to: m.index + t.length, text: s, at: top.text.length }); top.text += s; } else if (t.startsWith('<w:tab')) top.text += '\t';
    else if (/^<w:(?:br|cr)/.test(t)) top.text += '\n';
    else if (t.startsWith('<w:noBreak')) top.text += '-';
    else if (t === '<w:numPr>' || /bullet|list/i.test(m[3] || '')) top.bullet = true;
  }
  return out;
}

const partsOf = (zip) => ['word/document.xml', ...zip.names.filter((n) => /^word\/(?:header|footer)\d*\.xml$/.test(n))];
const noFallback = (xml) => xml.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, ''); // text boxes are stored twice

/** .docx bytes → { text, lines, links }. Throws when it isn't a Word document. */
export function readDocx(bytes) {
  const zip = openZip(bytes);
  if (!zip.names.includes('word/document.xml')) throw new Error('That file isn’t a Word document (.docx).');
  const lines = [];
  const body = [];
  for (const part of partsOf(zip)) {
    const target = part === 'word/document.xml' ? body : lines;
    if (/footer/.test(part)) continue;
    for (const p of paragraphs(noFallback(zip.text(part) || ''))) for (const l of p.text.split('\n')) target.push(p.bullet && l.trim() ? `• ${l.trim()}` : l.replace(/\s+$/, ''));
  }
  const all = [...lines, ...body];
  const rels = zip.text('word/_rels/document.xml.rels') || '';
  const links = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => (/TargetMode="External"/.test(m[0]) ? xmlText((/Target="([^"]+)"/.exec(m[0]) || [])[1] || '') : '')).filter((u) => /^(?:https?:|mailto:)/i.test(u));
  return { text: all.join('\n'), lines: all, links: [...new Set(links)] };
}

const same = (a, b) => a.replace(/[\s\u00a0]+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim().toLowerCase() === b.replace(/[\s\u00a0]+/g, ' ').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").trim().toLowerCase();

/** Word-by-word comparison → [{ keep: 'text' } | { drop: 'text' } | { add: 'text' }]. */
export function diffWords(a, b) {
  const words = (s) => s.match(/\s+|[\p{L}\p{N}+#%₹$/.'’-]+|[^\s]/gu) || []; // "AWS," is a word and a comma
  const x = words(a);
  const y = words(b);
  const n = x.length;
  const m = y.length;
  if (n * m > 4e6) return [{ drop: a }, { add: b }]; // pages of text: not worth comparing word by word
  const len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) len[i][j] = x[i] === y[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  const out = [];
  const push = (k, t) => { const last = out[out.length - 1]; if (last && last[k] !== undefined) last[k] += t; else out.push({ [k]: t }); };
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { push('keep', x[i]); i++; j++; } else if (i < n && (j >= m || len[i + 1][j] >= len[i][j + 1])) push('drop', x[i++]);
    else push('add', y[j++]);
  }
  return out;
}

/** Rewrites one paragraph's text word by word, so words that stay keep their bold / italic. null = it can't be done. */
function retext(p, next) {
  const owner = new Array(p.text.length).fill(-1); // which run each character belongs to (-1: tabs and line breaks)
  p.runs.forEach((r, k) => { for (let i = 0; i < r.text.length; i++) owner[r.at + i] = k; });
  const made = p.runs.map(() => '');
  let at = 0;
  let last = -1;
  for (const d of diffWords(p.text, next)) {
    if (d.keep !== undefined) { for (const ch of d.keep) { const k = owner[at++]; if (k >= 0) { made[k] += ch; last = k; } } continue; }
    if (d.drop !== undefined) {
      for (let i = 0; i < d.drop.length; i++) if (owner[at + i] < 0) return null;
      // Replacement text takes the look of the words it replaces.
      last = owner[at];
      at += d.drop.length;
      continue;
    }
    if (/[\t\n]/.test(d.add)) return null;
    const k = last >= 0 ? last : 0;
    if (!p.runs[k]) return null;
    made[k] += d.add;
  }
  return p.runs.map((r, k) => ({ from: r.from, to: r.to, xml: `<w:t xml:space="preserve">${escXml(made[k])}</w:t>` }));
}

/** A paragraph copied with other words in it: same bullet, font and spacing. */
function copyWith(xml, p, text) {
  let made = xml.slice(p.start, p.end);
  for (const r of [...p.runs].reverse()) made = `${made.slice(0, r.from - p.start)}<w:t xml:space="preserve">${r === p.runs[0] ? escXml(text) : ''}</w:t>${made.slice(r.to - p.start)}`;
  return made.replace(/\sw14:(?:paraId|textId)="[^"]*"/g, '').replace(/<w:bookmark(?:Start|End)\b[^>]*\/>/g, ''); // these must stay unique
}
/** A plain paragraph in the font of another one, without its bullet. */
function plainLike(xml, p, text) {
  const head = xml.slice(p.start, p.runs[0].from);
  const ppr = /<w:pPr>([\s\S]*?)<\/w:pPr>/.exec(head);
  const look = [...head.slice(ppr ? ppr.index + ppr[0].length : 0).matchAll(/<w:rPr>[\s\S]*?<\/w:rPr>/g)].pop();
  const keep = ppr ? (ppr[1].match(/<w:spacing\b[^>]*\/>/) || []).join('') : '';
  return `<w:p>${keep ? `<w:pPr>${keep}</w:pPr>` : ''}<w:r>${look ? look[0] : ''}<w:t xml:space="preserve">${escXml(text)}</w:t></w:r></w:p>`;
}

// Points are moved and added while the lines they refer to are still the original ones; a new section goes in last.
const phase = (e) => (e.move ? 0 : e.insertAfter ? 1 : e.heading ? 3 : 2);
const letters = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/**
 * Applies changes to a .docx. edits: [{ before, after }] (replace a paragraph or a phrase), [{ insertAfter, text }] (add a
 * point after another one, with the same formatting), [{ move, above }] (move a point up) or [{ heading, text, above }] (a new
 * short section before the heading `above`). → { bytes, done: [index], missed: [index] }
 */
export function editDocx(bytes, edits) {
  const zip = openZip(bytes);
  if (!zip.names.includes('word/document.xml')) throw new Error('That file isn’t a Word document (.docx).');
  let xml = noFallback(zip.text('word/document.xml'));
  const done = [];
  const missed = [];
  edits.map((e, i) => [e, i]).sort((x, y) => phase(x[0]) - phase(y[0]) || x[1] - y[1]).forEach(([e, i]) => {
    const ps = paragraphs(xml);
    let changes = null;
    if (e.move) {
      const p = ps.find((x) => same(x.text, e.move));
      const q = ps.find((x) => same(x.text, e.above));
      const between = p && q && q.end <= p.start ? xml.slice(q.start, p.end) : '<w:tc>';
      if (!/<\/?w:(?:tc|txbxContent)[\s>]/.test(between)) changes = [{ from: p.start, to: p.end, xml: '' }, { from: q.start, to: q.start, xml: xml.slice(p.start, p.end) }]; // never out of a table cell
    } else if (e.insertAfter) {
      const p = ps.find((x) => same(x.text, e.insertAfter));
      if (p && p.runs.length) changes = [{ from: p.end, to: p.end, xml: copyWith(xml, p, e.text) }];
    } else if (e.heading) {
      const h = ps.find((x) => x.runs.length && letters(x.text) === letters(e.above));
      const like = h && (ps.find((x) => x.bullet && x.runs.length) || ps.find((x) => x.runs.length && x.start > h.end));
      if (like) changes = [{ from: h.start, to: h.start, xml: `${copyWith(xml, h, h.text === h.text.toUpperCase() ? e.heading.toUpperCase() : e.heading)}${plainLike(xml, like, e.text)}` }];
    } else {
      const whole = ps.find((x) => same(x.text, e.before));
      if (whole) changes = retext(whole, e.after);
      else {
        const part = ps.find((x) => x.text.includes(e.before));
        if (part) changes = retext(part, part.text.replace(e.before, () => e.after));
      }
    }
    if (!changes) { missed.push(i); return; }
    for (const c of changes.sort((x, y) => y.from - x.from)) xml = xml.slice(0, c.from) + c.xml + xml.slice(c.to);
    done.push(i);
  });
  const files = zip.names.filter((n) => !n.endsWith('/')).map((name) => ({ name, data: name === 'word/document.xml' ? xml : zip.bytes(name) || new Uint8Array(0) }));
  const up = (a, b) => a - b;
  return { bytes: makeZip(files), done: done.sort(up), missed: missed.sort(up) };
}
