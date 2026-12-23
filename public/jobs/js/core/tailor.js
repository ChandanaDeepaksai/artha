// Tailoring: what to change in a résumé for one job, and applying the changes you accept. Rules first: a suggestion may only
// use what your résumés (or you) say is true. Anything new needs your "yes, I've done this", and numbers that aren't in
// your résumé are never added — for AI suggestions too. Pure.
import { arr, norm, uniq, line, listOf, hash } from './text.js';
import { findSkills, relatedSkills } from './skills.js';
import { yearsOf } from './letters.js';
import { roleOf } from './roles.js';

// Pure synonyms: the same thing under two names, so using the post's spelling changes nothing but the wording.
const SAME = [
  ['Kubernetes', 'k8s'], ['PostgreSQL', 'Postgres'], ['JavaScript', 'JS'], ['Generative AI', 'GenAI'], ['Machine Learning', 'ML'], ['Natural Language Processing', 'NLP'], ['Golang', 'Go'],
  ['React.js', 'ReactJS'], ['Node.js', 'NodeJS'], ['Next.js', 'NextJS'], ['Retrieval-Augmented Generation', 'RAG'], ['Large Language Models', 'LLMs'], ['Google Cloud Platform', 'GCP'], ['Amazon Web Services', 'AWS'],
  ['Continuous Integration', 'CI/CD'], ['Scikit-learn', 'sklearn'], ['Site Reliability Engineering', 'SRE'], ['Power BI', 'PowerBI'], ['Infrastructure as Code', 'IaC'], ['Test-Driven Development', 'TDD'], ['Object-Oriented Programming', 'OOP'],
  ['User Acceptance Testing', 'UAT'], ['Exploratory Data Analysis', 'EDA'], ['Search Engine Optimization', 'SEO'], ['A/B testing', 'split testing'], ['Hugging Face', 'HuggingFace'],
];
const hasWord = (text, w) => new RegExp(`(?<![A-Za-z0-9+#])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[ -]/g, '[ -]')}(?![A-Za-z0-9+#])`, /^[A-Z0-9/+#-]{2,6}s?$/.test(w) ? '' : 'i').exec(text);

const skillLines = (parsed) => parsed.sections.filter((s) => s.id === 'skills').flatMap((s) => s.lines.map((l) => l.text));

/** Splits "Languages: Java, Go (Gin), SQL." into a label and its items; commas inside brackets don't split. */
export function splitItems(text) {
  const m = /^([^:]{2,40}:\s*)?(.*?)(\.?)$/.exec(text);
  const items = [];
  let depth = 0;
  let cur = '';
  for (const ch of m[2]) {
    if (ch === '(') depth++;
    if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && !depth) { items.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return { label: m[1] || '', items: items.filter(Boolean), end: m[3] };
}

/**
 * Suggestions for one job, most useful first: [{ id, kind, title, why, before?, after?, insertAfter?, text?, confirm?, from? }].
 * kinds: 'summary' | 'evidence' | 'wording' | 'order' | 'top' | 'skill' (needs confirm) — AI adds 'rewrite'.
 */
export function suggestEdits({ resume, job, match, resumes = [], profile = {}, jobText = '' }) {
  const parsed = resume.parsed;
  const out = [];
  const add = (s) => out.push({ id: hash(`${s.kind}|${s.before || ''}|${s.after || ''}|${s.text || ''}|${s.confirm || ''}`), ...s });
  const must = arr(job.skills && job.skills.must);
  const wanted = new Set([...must, ...arr(job.skills && job.skills.nice)]);
  const post = `${job.title}\n${jobText || job.description || ''}`;

  // 1. Summary that names the role and the matching skills.
  const sum = parsed.sections.find((s) => s.id === 'summary');
  const usedSet = new Set(parsed.skills.filter((s) => s.used).map((s) => s.label));
  const used = [...wanted].filter((s) => usedSet.has(s));
  const y = yearsOf(profile, parsed);
  const now = parsed.jobs.find((j) => j.current && !j.intern) || parsed.jobs[0];
  // The title you already give yourself in this résumé, else your current job's.
  const own = sum ? sum.lines.map((l) => l.text).join(' ').split(/\s(?:with|who|having|that|turning|building|skilled|experienced|specializ|specialis|working)|[.,;|–—]/i)[0].trim() : '';
  const role = (own.length < 50 && roleOf(own) ? own.replace(/^(?:an?|the)\s+/i, '') : '') || parsed.headline || (now && now.title) || resume.label || '';
  const best = [...parsed.bullets].filter((b) => b.metric && b.section !== 'achievements').map((b) => ({ b, n: b.skills.filter((s) => wanted.has(s)).length })).sort((a, b) => b.n - a.n)[0];
  if (role && used.length >= 2) {
    const text = `${role}${y ? ` with ${Math.round(y * 10) / 10} year${Math.round(y * 10) / 10 === 1 ? '' : 's'} of experience` : ''} in ${listOf(used, 4)}.${best && best.n && best.b.text.length < 190 ? ` ${best.b.text.replace(/[.;]?$/, '.')}` : ''}`;
    const old = sum ? sum.lines.map((l) => l.text).join(' ') : '';
    const covers = old ? used.slice(0, 4).filter((s) => findSkills(old).has(s)).length : 0;
    if (!old) add({ kind: 'summary', title: 'Add a two-line summary', why: 'It puts the role and your matching skills where a recruiter looks first. Every fact is from your résumé.', text, section: 'summary' });
    else if (covers < Math.min(2, used.length)) add({ kind: 'summary', title: 'Point the summary at this job', why: `The post is about ${listOf(must, 3)}; your summary doesn’t mention ${listOf(used.filter((s) => !findSkills(old).has(s)), 3)}.`, before: old, after: text, multi: sum.lines.length > 1 });
  }

  // 2. Skills missing here but proven in another of your résumés.
  const others = resumes.filter((r) => r.id !== resume.id && r.parsed);
  const known = new Set(parsed.skills.map((s) => s.label));
  const covered = new Set();
  for (const s of must.filter((x) => !known.has(x))) {
    const src = others.map((r) => ({ r, b: r.parsed.bullets.find((b) => b.skills.includes(s) && b.text.length < 320) })).find((x) => x.b);
    if (!src || covered.has(src.b.text)) continue;
    covered.add(src.b.text);
    const anchor = [...parsed.bullets].filter((b) => b.section === 'experience').pop() || parsed.bullets[parsed.bullets.length - 1];
    add({ kind: 'evidence', title: `Bring over your ${s} work`, why: `The post asks for ${s}. Your “${src.r.label || 'other'}” résumé already shows it.`, text: src.b.text, insertAfter: anchor ? anchor.text : '', from: src.r.id });
  }

  // 3. The post's spelling for things you already have.
  for (const pair of SAME) {
    for (const [mine, theirs] of [pair, [pair[1], pair[0]]]) {
      const hit = hasWord(parsed.text, mine);
      if (!hit || !hasWord(post, theirs) || hasWord(parsed.text, theirs) || hasWord(post, mine)) continue;
      const where = skillLines(parsed).find((l) => hasWord(l, mine));
      if (!where) continue;
      add({ kind: 'wording', title: `Write “${theirs}” as the post does`, why: `You wrote “${hit[0]}”. Application systems often match the exact words.`, before: where, after: where.replace(hit[0], `${theirs} (${hit[0]})`) });
    }
  }

  // 4. Matching skills first in each skills line.
  for (const l of skillLines(parsed)) {
    const { label, items, end } = splitItems(l);
    if (items.length < 4) continue;
    const isHit = (it) => [...findSkills(it).keys()].some((s) => must.includes(s));
    const hits = items.filter(isHit);
    if (!hits.length || items.slice(0, hits.length).every(isHit)) continue;
    add({ kind: 'order', title: 'Put the matching skills first', why: `${listOf(hits, 3)} ${hits.length === 1 ? 'is' : 'are'} what this post asks for.`, before: l, after: `${label}${[...hits, ...items.filter((it) => !hits.includes(it))].join(', ')}${end}` });
  }

  // 5. The most relevant point first within the latest job.
  if (now && now.bullets.length >= 3) {
    const score = (t) => { const f = findSkills(t); return [...f.keys()].reduce((a, s) => a + (must.includes(s) ? 2 : wanted.has(s) ? 1 : 0), 0); };
    const ranked = now.bullets.map((t, i) => ({ t, i, n: score(t) })).sort((a, b) => b.n - a.n || a.i - b.i)[0];
    if (ranked.i >= 2 && ranked.n >= 4 && ranked.n > score(now.bullets[0]) + 1) add({ kind: 'top', title: 'Lead with your most relevant point', why: 'It covers more of what this post asks for than the point that’s first today.', move: ranked.t, above: now.bullets[0] });
  }

  // 6. Skills nobody has shown yet: only if they're true.
  const all = new Set([...known, ...others.flatMap((r) => r.parsed.skills.map((s) => s.label)), ...arr(profile.skills)]);
  for (const s of arr(match && match.missing).filter((x) => !all.has(x)).slice(0, 5)) {
    const near = relatedSkills(s).find((r) => all.has(r));
    const target = skillLines(parsed)[0] || '';
    const parts = splitItems(target);
    add({ kind: 'skill', confirm: s, title: `Have you used ${s}?`, why: `The post asks for it and none of your résumés mention it.${near ? ` You do have ${near}, which is close.` : ''} Add it only if you can talk about it in an interview.`, ...(target ? { before: target, after: `${parts.label}${[...parts.items, s].join(', ')}${parts.end}` } : { text: s, section: 'skills' }) });
  }
  // Confirmed in the profile but not written in this résumé.
  const confirmed = must.filter((s) => !known.has(s) && arr(profile.skills).includes(s));
  if (confirmed.length && skillLines(parsed)[0]) {
    const l = skillLines(parsed)[0];
    const parts = splitItems(l);
    add({ kind: 'wording', title: `Add ${listOf(confirmed, 3)} to your skills`, why: 'You told Artha you know this, but the résumé doesn’t say so.', adds: confirmed, before: l, after: `${parts.label}${[...parts.items, ...confirmed].join(', ')}${parts.end}` });
  }
  return out;
}

const numbersIn = (s) => (String(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((n) => n.replace(/,/g, ''));
const COMMON = new Set('the a an and or of in on for to with by from at as into over under using via per across our their its this that these those built led designed created developed delivered reduced increased improved cut automated launched managed owned drove shipped wrote migrated optimized optimised scaled deployed implemented introduced analysed analyzed engineered architected'.split(' '));

/**
 * Checks a suggested rewrite against what's true. → { ok, problems: [text], confirm: [skills] }.
 * Not ok: the original isn't in the résumé, or a number appears that isn't in it. `confirm`: skills only you can vouch for.
 */
export function guardEdit(edit, { resumeText, known = [], jobTitle = '' }) {
  const problems = [];
  const have = norm(resumeText);
  if (edit.before && !have.includes(norm(edit.before))) problems.push('The original sentence isn’t in this résumé');
  const mine = new Set(numbersIn(resumeText));
  const added = uniq(numbersIn(edit.after)).filter((n) => !mine.has(n));
  if (added.length) problems.push(`Adds a number that isn’t in your résumé (${added.slice(0, 3).join(', ')})`);
  const knownSet = new Set([...known, ...findSkills(resumeText).keys()]);
  const confirm = [...findSkills(edit.after).keys()].filter((s) => !knownSet.has(s));
  // A company, product or certificate name that never appears in the résumé.
  const names = uniq((String(edit.after).replace(/^[A-Z]/, (c) => c.toLowerCase()).match(/(?<![.!?]\s)\b[A-Z][A-Za-z]{2,}(?:\s+[A-Z][A-Za-z]{2,})*/g) || []))
    .filter((n) => !have.includes(norm(n)) && !norm(jobTitle).includes(norm(n)) && !findSkills(n).size && !n.split(' ').every((w) => COMMON.has(w.toLowerCase())));
  if (names.length) problems.push(`Mentions ${names.slice(0, 2).join(', ')}, which isn’t in your résumé`);
  return { ok: !problems.length, problems, confirm };
}

/** Applies accepted suggestions to the résumé's sections → new sections (for the PDF) and how many could be applied. */
export function applyEdits(parsed, edits) {
  const sections = JSON.parse(JSON.stringify(parsed.sections));
  const same = (a, b) => norm(a) === norm(b);
  let applied = 0;
  // Points are moved and added while the lines they refer to are still the original ones; a new section goes in last.
  const phase = (e) => (e.move ? 0 : e.insertAfter ? 1 : e.before ? 2 : 3);
  for (const e of [...edits].sort((a, b) => phase(a) - phase(b))) {
    let hit = false;
    if (e.move) {
      for (const s of sections) {
        const from = s.lines.findIndex((l) => same(l.text, e.move));
        const to = s.lines.findIndex((l) => same(l.text, e.above));
        if (from > to && to >= 0) { const [l] = s.lines.splice(from, 1); s.lines.splice(to, 0, l); hit = true; break; }
      }
    } else if (e.before) {
      const sum = e.kind === 'summary' && sections.find((s) => s.id === 'summary');
      if (sum) { sum.lines = [{ text: e.after, bullet: false }]; hit = true; } else {
        const all = sections.flatMap((s) => s.lines);
        const l = all.find((x) => same(x.text, e.before)) || all.find((x) => x.text.includes(e.before));
        if (l) { l.text = same(l.text, e.before) ? e.after : l.text.replace(e.before, () => e.after); hit = true; }
      }
    } else if (e.text && e.insertAfter) {
      for (const s of sections) { const i = s.lines.findIndex((l) => same(l.text, e.insertAfter)); if (i >= 0) { s.lines.splice(i + 1, 0, { text: e.text, bullet: true }); hit = true; break; } }
    } else if (e.text && e.section) {
      let s = sections.find((x) => x.id === e.section);
      if (!s) { s = { id: e.section, title: e.section === 'summary' ? 'Summary' : 'Skills', lines: [] }; const at = sections.findIndex((x) => x.id !== 'header'); sections.splice(e.section === 'summary' ? Math.max(0, at) : sections.length, 0, s); }
      s.lines.push({ text: e.text, bullet: false });
      hit = true;
    }
    if (hit) applied++;
  }
  return { sections, applied };
}

/** Two accepted changes to one line (a new order and a new skill, say) become one, so neither is lost. */
export function mergeEdits(edits) {
  const out = [];
  for (const e of edits) {
    const twin = e.before && out.find((x) => x.before && norm(x.before) === norm(e.before));
    if (twin) twin.after = mergeLine(e.before, twin.after, e.after); else out.push({ ...e });
  }
  return out;
}
function mergeLine(before, a, b) {
  const [was, one, two] = [before, a, b].map((l) => splitItems(l));
  if (was.items.length < 3) return b; // a sentence, not a list: the later wording wins
  const [added, gone] = [two.items.filter((x) => !was.items.includes(x)), was.items.filter((x) => !two.items.includes(x))];
  let items = one.items;
  if (added.length && added.length === gone.length) items = items.map((x) => (gone.includes(x) ? added[gone.indexOf(x)] : x)); // another spelling
  else if (added.length || gone.length) items = [...items.filter((x) => !gone.includes(x)), ...added];
  else { const place = (x) => (two.items.includes(x) ? two.items.indexOf(x) : 1e3); items = [...items].sort((x, y) => place(x) - place(y)); }
  return `${one.label}${uniq(items).join(', ')}${one.end}`;
}

/** Accepted suggestions → changes for a Word file. null where only the PDF version works (a summary of several lines). */
export const docxEdits = (edits, parsed) => edits.map((e) => {
  if (e.multi) return null;
  if (e.move) return { move: e.move, above: e.above };
  if (e.insertAfter) return { insertAfter: e.insertAfter, text: e.text };
  if (e.before) return { before: e.before, after: e.after };
  const first = parsed.sections.find((s) => s.id !== 'header');
  return e.section === 'summary' && first ? { heading: 'Summary', text: e.text, above: first.title } : null;
});

export const editTitle = (e) => line(e.title, 120);
