// Artha Jobs files: reading and writing PDFs, Word files and zips, LinkedIn's data export, and the demo's sample data.
import { eq, ok } from './assert.js';
import { inflateRaw, inflateZlib } from '../public/jobs/js/core/inflate.js';
import { makeZip, openZip, isZip, crc32 } from '../public/jobs/js/core/zip.js';
import { readPdf } from '../public/jobs/js/core/pdf-text.js';
import { writeResumePdf, pdfDocFor } from '../public/jobs/js/core/pdf-write.js';
import { readDocx, editDocx, diffWords } from '../public/jobs/js/core/docx.js';
import { buildTailored } from '../public/jobs/js/files.js';
import { parseResume } from '../public/jobs/js/core/resume.js';
import { readLinkedInExport, exportDate } from '../public/jobs/js/core/importers.js';
import { SAMPLE_RESUMES, demoSeed } from '../public/jobs/js/demo.js';
import { bestMatch } from '../public/jobs/js/core/match.js';
import { decide } from '../public/jobs/js/core/autopilot.js';
import { applicationEmail } from '../public/jobs/js/core/letters.js';
import { jobFrom, resumeFrom } from '../public/jobs/js/core/rows.js';

const bytes = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const text = (b) => String.fromCharCode(...b);
async function pack(data, format) {
  const s = new Blob([typeof data === 'string' ? bytes(data) : data]).stream().pipeThrough(new CompressionStream(format));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
const join = (...parts) => { const list = parts.map((p) => (typeof p === 'string' ? bytes(p) : p)); const out = new Uint8Array(list.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of list) { out.set(p, o); o += p.length; } return out; };
const thrown = (fn) => { try { fn(); } catch (e) { return e.message; } return ''; };
/** A minimal PDF from object bodies (strings or [dictionary, stream bytes]); no cross-reference table, so it's also a repair test. */
const pdf = (objects, trailer = '/Root 1 0 R') => join('%PDF-1.7\n', ...objects.map((o, i) => (Array.isArray(o) ? join(`${i + 1} 0 obj\n<<${o[0]} /Length ${o[1].length}>>\nstream\n`, o[1], '\nendstream\nendobj\n') : `${i + 1} 0 obj\n${o}\nendobj\n`)), `trailer\n<<${trailer} /Size ${objects.length + 1}>>\n%%EOF`);
const page = (content, font = '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>') => [
  '<</Type /Catalog /Pages 2 0 R>>', '<</Type /Pages /Kids [3 0 R] /Count 1>>', '<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>', ['', bytes(content)], font,
];
const say = (x, y, s, size = 11) => `BT /F1 ${size} Tf 1 0 0 1 ${x} ${y} Tm (${s}) Tj ET\n`;

export default { name: 'Artha Jobs: files', tests: [
  { name: 'inflate: stored, fixed and dynamic blocks, and whatever is left of a cut-off file', fn: async () => {
    const long = Array.from({ length: 4000 }, (_, i) => `line ${i} ${(i * 7919) % 97}`).join('\n');
    for (const s of ['', 'a', 'hello hello hello', long]) { eq(text(inflateRaw(await pack(s, 'deflate-raw'))), s); eq(text(inflateZlib(await pack(s, 'deflate'))), s); }
    const cut = await pack(long, 'deflate');
    const part = text(inflateZlib(cut.subarray(0, Math.floor(cut.length / 2))));
    ok(part.length > 1000 && long.startsWith(part.slice(0, 1000)), `${part.length}`);
  } },
  { name: 'zip: written archives read back; compressed entries from other tools too', fn: async () => {
    const z = makeZip([{ name: 'a.txt', data: 'héllo' }, { name: 'dir/b.bin', data: new Uint8Array([0, 255, 7]) }]);
    ok(isZip(z)); const r = openZip(z);
    eq(r.names, ['a.txt', 'dir/b.bin']); eq(r.text('a.txt'), 'héllo'); eq([...r.bytes('dir/b.bin')], [0, 255, 7]); eq(r.bytes('nope'), null);
    eq(crc32(bytes('123456789')) >>> 0, 0xcbf43926);
    const raw = bytes('Name\nPython\n'.repeat(40));
    const c = await pack(raw, 'deflate-raw');
    const le = (n, w) => { const o = new Uint8Array(w); for (let i = 0; i < w; i++) o[i] = (n >>> (8 * i)) & 255; return o; };
    const head = (sig, extra) => join(bytes(sig), ...extra);
    const local = head('PK\x03\x04', [le(20, 2), le(0, 2), le(8, 2), le(0, 4), le(crc32(raw), 4), le(c.length, 4), le(raw.length, 4), le(10, 2), le(0, 2), 'Skills.csv', c]);
    const central = head('PK\x01\x02', [le(20, 2), le(20, 2), le(0, 2), le(8, 2), le(0, 4), le(crc32(raw), 4), le(c.length, 4), le(raw.length, 4), le(10, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 2), le(0, 4), le(0, 4), 'Skills.csv']);
    const end = head('PK\x05\x06', [le(0, 4), le(1, 2), le(1, 2), le(central.length, 4), le(local.length, 4), le(0, 2)]);
    eq(openZip(join(local, central, end)).text('Skills.csv'), text(raw));
  } },
  { name: 'PDF: every sample résumé survives writing and reading, with working links', fn: () => {
    for (const s of SAMPLE_RESUMES) {
      const now = new Date('2026-12-23T06:00:00Z');
      const p = parseResume(s.text, { now });
      const r = readPdf(writeResumePdf(pdfDocFor(p)));
      const q = parseResume(r.lines, { links: r.links, now });
      eq([q.name, q.email, q.phone, q.years, q.title, q.gradYear], [p.name, p.email, p.phone, p.years, p.title, p.gradYear], s.label);
      eq(q.skills.map((x) => x.label).sort(), p.skills.map((x) => x.label).sort(), s.label);
      eq(q.bullets.map((b) => b.text), p.bullets.map((b) => b.text.replace(/₹\s?/g, 'Rs. ')), s.label); // the PDF's standard font has no ₹
      eq([r.pages, r.columns, r.unreadable], [1, 1, 0]); ok(r.links.some((l) => /linkedin/.test(l)));
    }
  } },
  { name: 'PDF: compressed pages, fonts with their own letter codes, spacing between words', fn: async () => {
    const cmap = '/CIDInit /ProcSet findresource begin 12 dict begin begincmap 1 begincodespacerange <0000> <FFFF> endcodespacerange 2 beginbfchar <0001> <0041> <0002> <20B9> endbfchar 1 beginbfrange <0010> <0012> <0062> endbfrange endcmap end end';
    const content = await pack('BT /F1 12 Tf 72 700 Td <000100100011> Tj [<0002> -600 <0012>] TJ ET', 'deflate');
    const doc = pdf(['<</Type /Catalog /Pages 2 0 R>>', '<</Type /Pages /Kids [3 0 R] /Count 1>>', '<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>',
      ['/Filter /FlateDecode', content], '<</Type /Font /Subtype /Type0 /BaseFont /ABCDEF+X /Encoding /Identity-H /DescendantFonts [7 0 R] /ToUnicode 6 0 R>>', ['', bytes(cmap)], '<</Type /Font /Subtype /CIDFontType2 /BaseFont /ABCDEF+X /DW 500>>']);
    eq(readPdf(doc).text, 'Abc₹ d');
  } },
  { name: 'PDF: objects packed in object streams', fn: async () => {
    const objs = ['<</Type /Catalog /Pages 2 0 R>>', '<</Type /Pages /Kids [3 0 R] /Count 1>>', '<</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources <</Font <</F1 5 0 R>>>>>>', '<</Type /Font /Subtype /Type1 /BaseFont /Helvetica>>'];
    let at = 0; const index = objs.map((o, i) => { const s = `${[1, 2, 3, 5][i]} ${at}`; at += o.length + 1; return s; }).join(' ');
    const body = `${index} ${objs.join(' ')}`;
    const packed = await pack(body, 'deflate');
    const doc = join('%PDF-1.7\n4 0 obj\n<</Length 60>>\nstream\n', say(72, 700, 'Packed objects are read'), '\nendstream\nendobj\n', `9 0 obj\n<</Type /ObjStm /N 4 /First ${index.length + 1} /Filter /FlateDecode /Length ${packed.length}>>\nstream\n`, packed, '\nendstream\nendobj\ntrailer\n<</Root 1 0 R>>\n%%EOF');
    eq(readPdf(doc).text, 'Packed objects are read');
  } },
  { name: 'PDF: two columns are read one after the other', fn: () => {
    let c = say(60, 740, 'Isha Kulkarni', 20);
    const left = ['SKILLS', 'Python, Java and SQL', 'Docker and Kubernetes', 'Kafka and PostgreSQL', 'Linux and Git', 'EDUCATION', 'COEP Technological', 'University, Pune', 'Class of 2023', 'LANGUAGES', 'English and Marathi', 'INTERESTS', 'Trekking in the Sahyadris', 'Open source search tools'];
    const right = ['EXPERIENCE', 'Backend Developer at Tamarind Search in Pune', 'Built services that answer 3,000 requests a second', 'Moved fourteen services to Kafka without downtime', 'Cut the cost of storage by a third in six months', 'Wrote the on-call guide used by five teams', 'PROJECTS', 'A small search engine for recipes in Marathi', 'Answers in under fifty milliseconds', 'Written in Java with a tiny index format', 'CERTIFICATIONS', 'Certified Kubernetes Application Developer', 'Java SE 17 Developer'];
    left.forEach((t, i) => { c += say(60, 690 - i * 18, t); });
    right.forEach((t, i) => { c += say(260, 690 - i * 18, t); });
    const r = readPdf(pdf(page(c)));
    eq(r.columns, 2);
    const t = r.text; ok(t.indexOf('Class of 2023') < t.indexOf('EXPERIENCE') || t.indexOf('PROJECTS') < t.indexOf('SKILLS'), t);
    ok(!/Java and SQL.*Backend/.test(t), 'lines of the two columns aren’t glued together');
  } },
  { name: 'PDF: locked, scanned and wrong files say what to do', fn: () => {
    ok(/locked/.test(thrown(() => readPdf(pdf(page(say(72, 700, 'x')), '/Root 1 0 R /Encrypt 9 0 R')))));
    ok(/no readable text/.test(thrown(() => readPdf(pdf(page('q 612 0 0 792 0 0 cm /Im1 Do Q'))))));
    ok(/isn’t a PDF/.test(thrown(() => readPdf(bytes('hello')))));
    ok(thrown(() => readPdf(bytes('%PDF-1.4 nothing here'))).length > 10);
  } },
  { name: 'Word: text, bullets and links are read; edits keep the formatting around them', fn: () => {
    const run = (t, b) => `<w:r>${b ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`;
    const para = (inner, list) => `<w:p>${list ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : ''}${inner}</w:p>`;
    const xml = `<?xml version="1.0"?><w:document xmlns:w="x"><w:body>${para(run('Isha Kulkarni', true))}${para(run('Tools: ', true) + run('Docker, k8s &amp; Git'))}${para(run('Built ') + run('Spring Boot', true) + run(' services.'), true)}</w:body></w:document>`;
    const file = makeZip([{ name: 'word/document.xml', data: xml }, { name: 'word/_rels/document.xml.rels', data: '<Relationships><Relationship Id="r1" Type="t/hyperlink" Target="https://github.com/isha-demo" TargetMode="External"/></Relationships>' }, { name: 'word/media/photo.png', data: new Uint8Array([1, 2, 3]) }]);
    const d = readDocx(file);
    eq(d.lines, ['Isha Kulkarni', 'Tools: Docker, k8s & Git', '• Built Spring Boot services.']); eq(d.links, ['https://github.com/isha-demo']);
    const r = editDocx(file, [{ before: 'Tools: Docker, k8s & Git', after: 'Tools: Docker, Kubernetes (k8s) & Git' }, { insertAfter: 'Built Spring Boot services.', text: 'Moved 14 services to Kafka <fast>.' }, { before: 'Not in the file', after: 'x' }]);
    eq([r.done, r.missed], [[0, 1], [2]]);
    eq(readDocx(r.bytes).lines, ['Isha Kulkarni', 'Tools: Docker, Kubernetes (k8s) & Git', '• Built Spring Boot services.', '• Moved 14 services to Kafka <fast>.']);
    const out = openZip(r.bytes); ok(/<w:b\/><\/w:rPr><w:t xml:space="preserve">Tools: <\/w:t>/.test(out.text('word/document.xml')), 'the bold label is still bold'); eq([...out.bytes('word/media/photo.png')], [1, 2, 3]);
    ok(/isn’t a Word document/.test(thrown(() => readDocx(makeZip([{ name: 'xl/workbook.xml', data: '<x/>' }])))));
    eq(diffWords('a b c', 'a x c'), [{ keep: 'a ' }, { drop: 'b' }, { add: 'x' }, { keep: ' c' }]);
    eq(diffWords('Docker, AWS', 'Docker, AWS, Redis'), [{ keep: 'Docker, AWS' }, { add: ', Redis' }], 'only what’s new is marked');
  } },
  { name: 'tailored résumés: every accepted change lands, in Word files and PDFs', fn: () => {
    const font = '<w:rPr><w:rFonts w:ascii="Calibri"/><w:sz w:val="21"/></w:rPr>';
    const para = (t, kind) => `<w:p w14:paraId="0A${t.length}">${kind === 'bullet' ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr><w:spacing w:after="40"/></w:pPr>' : kind === 'head' ? '<w:pPr><w:pStyle w:val="Heading2"/></w:pPr>' : ''}${t.split('\t').map((x) => `<w:r>${font}<w:t xml:space="preserve">${x}</w:t></w:r>`).join('<w:r><w:tab/></w:r>')}</w:p>`;
    const [one, two, skills] = ['Built Java and Spring Boot services that handle 3,000 requests per second.', 'Moved 14 services to Kafka and reduced failures by 40%.', 'Java, Spring Boot, Kafka, PostgreSQL, Docker, AWS'];
    const lines = [['Isha Kulkarni'], ['isha.kulkarni@example.com | +91 98765 00000 | Pune'], ['EXPERIENCE', 'head'], ['Backend Developer\tJan 2024 – Present'], ['Tamarind Search\tPune, India'], [one, 'bullet'], [two, 'bullet'], ['EDUCATION', 'head'], ['COEP\t2019 – 2023'], ['SKILLS', 'head'], [skills]];
    const word = makeZip([{ name: 'word/document.xml', data: `<w:document><w:body>${lines.map(([t, k]) => para(t, k)).join('')}</w:body></w:document>` }]);
    const parsed = parseResume(readDocx(word).text);
    const summary = `Backend Developer with 3 years of experience in Java, Spring Boot and Kafka. ${one}`;
    const edits = [
      { kind: 'summary', section: 'summary', text: summary }, { kind: 'rewrite', before: one, after: one.replace('Built Java', 'Built reliable Java') }, { kind: 'top', move: two, above: one },
      { kind: 'order', before: skills, after: 'Kafka, Java, Spring Boot, PostgreSQL, Docker, AWS' }, { kind: 'skill', before: skills, after: `${skills}, Redis`, confirm: 'Redis' }, { kind: 'wording', before: skills, after: skills.replace('PostgreSQL', 'Postgres (PostgreSQL)') },
    ];
    const want = ['Kafka, Java, Spring Boot, Postgres (PostgreSQL), Docker, AWS, Redis', summary, two, one.replace('Built Java', 'Built reliable Java')];
    for (const resume of [{ parsed, file_name: 'cv.docx' }, { parsed, file_name: 'cv.pdf' }]) {
      const r = buildTailored({ resume, bytes: word, edits });
      const got = r.parsed.text.replace(/^[•·-]\s*/gm, '').replace(/\n(?=[a-z])/g, ' ');
      eq([r.format, r.missed], [resume.file_name.slice(3), 0]);
      for (const w of want) ok(got.includes(w), `${resume.file_name}: ${w}\n---\n${got}`);
      ok(got.indexOf(summary) < got.search(/experience\n/i) && got.indexOf(two) < got.indexOf('Built reliable'), 'summary on top, the moved point first');
    }
    const xml = openZip(buildTailored({ resume: { parsed, file_name: 'cv.docx' }, bytes: word, edits }).bytes).text('word/document.xml');
    ok(/<w:pStyle w:val="Heading2"\/><\/w:pPr><w:r>[^/]*\/><w:sz w:val="21"\/><\/w:rPr><w:t xml:space="preserve">SUMMARY</.test(xml), 'the new heading looks like the others'); eq((xml.match(/<w:p[\s>]/g) || []).length, (xml.match(/<\/w:p>/g) || []).length);
    eq(new Set(xml.match(/w14:paraId="[^"]*"/g)).size, (xml.match(/w14:paraId=/g) || []).length, 'copied paragraphs don’t repeat an id');
    const cell = makeZip([{ name: 'word/document.xml', data: `<w:document><w:body><w:tbl><w:tr><w:tc>${para(one, 'bullet')}</w:tc><w:tc>${para(two, 'bullet')}</w:tc></w:tr></w:tbl></w:body></w:document>` }]);
    eq(editDocx(cell, [{ move: two, above: one }]).missed, [0], 'a table cell is never emptied');
  } },
  { name: 'LinkedIn data export: connections under a notes paragraph, applications, saved jobs, skills', fn: () => {
    const zip = makeZip([
      { name: 'Connections.csv', data: 'Notes:\n"When exporting your connection data, some emails are missing."\n\nFirst Name,Last Name,URL,Email Address,Company,Position,Connected On\nNikhil,Bose,https://www.linkedin.com/in/nikhil-demo,,"Chinar Robotics, Inc.",Tech Lead,12 Mar 2024\nNo,Company,,,,,01 Jan 2020\n' },
      { name: 'Jobs/Job Applications.csv', data: 'Application Date,Contact Email,Contact Phone Number,Company Name,Job Title,Job Url,Resume Name\n"11/2/26, 9:15 AM",a@example.com,,Palash Systems,Data Engineer,https://www.linkedin.com/jobs/view/4012345678,cv.pdf\n' },
      { name: 'Jobs/Saved Jobs.csv', data: 'Saved Date,Job Url,Job Title,Company Name\n"12/1/26, 10:00 AM",https://www.linkedin.com/jobs/view/4099999999,ML Engineer,Lotus AI Labs\n' }, { name: 'Skills.csv', data: 'Name\nPython\nUnderwater basket weaving\nk8s\n' }, { name: 'Messages.csv', data: 'secret' },
    ]);
    const r = readLinkedInExport(zip);
    eq([r.contacts.length, r.contacts[0].name, r.contacts[0].company_key, r.contacts[0].connected_on], [1, 'Nikhil Bose', 'chinar robotics', '2024-03-12']);
    eq([r.applied[0].company, r.applied[0].date, r.applied[0].linkedinId], ['Palash Systems', '2026-11-02', '4012345678']); eq(r.saved[0].title, 'ML Engineer'); eq(r.skills, ['Python', 'Kubernetes']);
    ok(!JSON.stringify(r).includes('secret'));
    eq(readLinkedInExport({ name: 'renamed.csv', text: 'First Name,Last Name,URL,Company,Position,Connected On\nTara,Iyer,,Palash,HR,3 Jan 2025' }).contacts.length, 1);
    ok(/Choose the \.zip/.test(thrown(() => readLinkedInExport(bytes('not a zip'))))); ok(/No connections/.test(thrown(() => readLinkedInExport({ name: 'x.csv', text: 'a,b\n1,2' }))));
    eq([exportDate('3/14/24, 9:15 AM'), exportDate('2024-03-12 10:00:00 UTC'), exportDate('')], ['2024-03-14', '2024-03-12', null]);
  } },
  { name: 'demo: made-up data only, and every part of the app has something to show', fn: () => {
    const now = new Date('2026-12-23T06:00:00Z');
    const d = demoSeed(now);
    const mails = [...new Set(JSON.stringify(d).match(/[\w.+-]+@[\w.-]+\.\w+/g))];
    eq(mails.filter((m) => !/\.example$|@example\.com$|^priya\.hr\.godavari@gmail\.com$/.test(m)), [], 'only example addresses');
    eq(new Set(d.jobs.map((j) => j.key)).size, d.jobs.length); ok(d.jobs.every((j) => j.title && j.company), 'every job has a name');
    const act = d.jobs.map((row) => { const job = jobFrom(row); const { best } = bestMatch(job, d.resumes.map(resumeFrom), d.settings.profile, d.settings.rules, now.getTime()); const resume = d.resumes.find((r) => r.id === best.resumeId); const letter = job.method === 'email' ? applicationEmail({ job, resume, profile: d.settings.profile, match: best }) : null; return decide({ job, match: best, letter, rules: d.settings.rules, applications: d.applications, now: now.getTime() }).action; });
    for (const a of ['send', 'review', 'list']) ok(act.includes(a), `${a} in ${act}`);
    for (const k of ['message', 'job_alert', 'application', 'network', 'profile', 'post']) ok(d.notices.some((n) => n.kind === k), k);
    for (const r of d.resumes) ok(readPdf(bytes(atob(d.files[r.id]))).text.includes('Aarav Mehta'), r.label);
  } },
] };
