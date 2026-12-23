// Artha Jobs logic: reading résumés, job posts and LinkedIn's emails, matching, letters, auto-apply rules, tailoring and
// insights. All people and companies are made up.
import { eq, ok, near } from './assert.js';
import { findSkills, skillLabels, SKILLS, skillInfo, canonicalSkill } from '../public/jobs/js/core/skills.js';
import { roleOf, seniorityOf, titleCloseness, dropLevel } from '../public/jobs/js/core/roles.js';
import { sameCompany, companyKey, emailsIn, phonesIn, linkedinJobId, cleanUrl } from '../public/jobs/js/core/text.js';
import { parseResume, currentEmployers, looksLikeResume, dateRange } from '../public/jobs/js/core/resume.js';
import { checkResume } from '../public/jobs/js/core/checkup.js';
import { parseJob, jobKey, salaryLabel, salaryIn, yearsWanted, subjectWanted } from '../public/jobs/js/core/jobpost.js';
import { bestMatch, matchJob, skillGaps } from '../public/jobs/js/core/match.js';
import { applicationEmail, recruiterReply, referralMessage, resumeFileName, fillSubject, connectNote, followUpEmail } from '../public/jobs/js/core/letters.js';
import { decide, cleanRules, nextSlot, sendTime, stopBeforeSend, countForDay } from '../public/jobs/js/core/autopilot.js';
import { readLinkedInEmail, readLinkedInPush, readHiringEmail, replyKind, noticeKey } from '../public/jobs/js/core/linkedin.js';
import { readSearchAlert, alertSearch } from '../public/jobs/js/core/search-alert.js';
import { rowFrom, jobFrom, resumeFrom } from '../public/jobs/js/core/rows.js';
import { suggestEdits, guardEdit, applyEdits, splitItems } from '../public/jobs/js/core/tailor.js';
import { funnel, followUps, byResume, takeaways, perDay, uncoveredRoles } from '../public/jobs/js/core/insights.js';
import { prepFor } from '../public/jobs/js/core/interview.js';
import { interviewIcs } from '../public/jobs/js/core/calendar.js';

const NOW = Date.parse('2026-12-23T06:00:00Z'); // Wednesday, 11:30 in India
const at = new Date(NOW);
const RESUME = `Aarav Mehta
aarav.mehta@example.com | +91 90000 12345 | Bengaluru | linkedin.com/in/aarav-demo | github.com/aarav-demo
SUMMARY
AI Engineer with 2.5 years of experience building LLM products.

EXPERIENCE
AI Engineer\tJul 2025 – Present
Samvida Systems (Client: Tamarind Bank)\tBengaluru, India
• Built a support assistant with RAG (LangGraph, FAISS) that answers 62% of 9,000 monthly tickets.
• Shipped a FastAPI service with Docker that serves 45 requests per second.
Data Engineer\tJul 2024 – Jun 2025
Kaveri Cloud\tBengaluru, India
• Built Airflow and PySpark pipelines that load 120 GB of orders a day.
Data Engineering Intern\tJan 2024 – Jun 2024
Kaveri Cloud\tBengaluru, India
• Wrote SQL tests for 25 warehouse tables.

EDUCATION
PES University\t2020 – 2024
B.E. in Computer Science

SKILLS
Languages: Java, Bash, Python, SQL
GenAI: LangGraph, RAG, LoRA
Tools: Docker, Git, k8s`;
const parsed = parseResume(RESUME, { now: at });
const ai = { id: 'r-ai', label: 'AI Engineer', parsed };
const deParsed = parseResume(RESUME.replace(/AI Engineer with 2.5 years of experience building LLM products\./, 'Data Engineer who builds dependable pipelines.').replace(/GenAI: .*/, 'Data: Airflow, PySpark, Kafka, dbt').replace('Shipped a FastAPI service with Docker that serves 45 requests per second.', 'Moved 28 jobs to Kafka and cut failures by 70%.'), { now: at });
const de = { id: 'r-de', label: 'Data Engineer', parsed: deParsed };
const profile = { name: 'Aarav Mehta', phone: '+91 90000 12345', email: 'aarav.mehta@example.com', cities: ['Bengaluru', 'Pune'], noticeDays: 30, ctc: 14, ectc: 24, gradYear: 2024, employers: currentEmployers(parsed) };
const POST = `🚀 We're Hiring: 𝗔𝗜 𝗘𝗻𝗴𝗶𝗻𝗲𝗲𝗿 (2-4 Years) 🚀
📍 Location: Bangalore (Hybrid)
💰 CTC: 20 - 28 LPA
Company: Lotus AI Labs
Must have skills: Python, FastAPI, LLMs, RAG, LangGraph, Docker
Good to have: Kubernetes, AWS
Share your CV at kavya.rao@lotusailabs.example with below details:
Total Exp, Current CTC, Expected CTC, Notice Period
Please mention the subject line as "AI Engineer - <Name> - <Notice Period>"
Regards,
Kavya Rao`;
const jobOf = (text, hint = {}, extra = {}) => ({ id: 'j1', source: 'post', ...parseJob(text, hint), postedAt: at.toISOString(), description: text, ...extra });
const post = jobOf(POST);
const auto = { mode: 'auto' };
const judge = (job, { rules = auto, applications = [], resumes = [ai, de], prof = profile, ...x } = {}) => { const { best } = bestMatch(job, resumes, prof, cleanRules(rules), NOW); const letter = job.method === 'email' ? applicationEmail({ job, resume: resumes.find((r) => r.id === best.resumeId), profile: prof, match: best }) : null; return { best, letter, d: decide({ job, match: best, letter, rules, applications, now: NOW, ...x }) }; };

export default { name: 'Artha Jobs: reading, matching and deciding', tests: [
  { name: 'skills: everyday words aren’t skills, spellings are unified, every related skill exists', fn: () => {
    const plain = skillLabels('We excel in teamwork; go further with us. Swift delivery, express shipping, rest assured you will rust never.');
    for (const s of ['Excel', 'Go', 'Swift', 'Express', 'REST APIs', 'Rust']) ok(!plain.includes(s), `${s} in “${plain}”`);
    const real = skillLabels('Go, Rust and Swift; React.js, Node, REST APIs, C++ and C#. k8s, CI-CD. JavaScript not Java. PostgreSQL');
    for (const s of ['Go', 'Rust', 'Swift', 'REST APIs', 'C++', 'C#', 'Kubernetes', 'CI/CD', 'JavaScript', 'PostgreSQL']) ok(real.includes(s), `${s} missing in ${real}`);
    eq(SKILLS.flatMap((s) => s.related.filter((r) => !skillInfo(r))), []);
    eq(canonicalSkill('k8s'), 'Kubernetes');
    eq(findSkills('').size, 0);
  } },
  { name: 'roles and seniority from titles', fn: () => {
    const want = { 'Senior Data Engineer II': 'de', 'Generative AI Developer': 'ai', 'Java Full Stack Developer': 'fullstack', 'React Developer': 'frontend', 'Business Analyst': 'ba', 'QA Automation Engineer': 'qa', Accountant: 'finance', 'HR Executive': 'hr', 'Embedded C Engineer': 'embedded', 'Power BI Developer': 'da' };
    for (const [t, r] of Object.entries(want)) eq(roleOf(t), r, t);
    eq(seniorityOf('Senior ML Engineer').id, 'senior');
    ok(titleCloseness('Sr. AI Engineer', 'AI Engineer') > 0.9 && titleCloseness('Accountant', 'AI Engineer') < 0.3);
    eq(dropLevel('Sr. Data Engineer (Remote) - II'), 'data engineer');
  } },
  { name: 'companies, emails, phones and links', fn: () => {
    ok(sameCompany('Nimbus Analytics Pvt. Ltd.', 'Nimbus Analytics')); ok(!sameCompany('Tata Motors', 'Tata Steel')); ok(!sameCompany('Acme', 'Acme Bank'));
    eq(companyKey('Nimbus Analytics Private Limited'), 'nimbus analytics');
    eq(emailsIn('mail hr [at] acme [dot] com or careers@x-y.co.in; logo@2x.png'), ['hr@acme.com', 'careers@x-y.co.in']);
    eq(phonesIn('+91-90000 12345 | 2021 - 2025').length, 1);
    eq(linkedinJobId('https://www.linkedin.com/comm/jobs/view/4001234567?trackingId=abc'), '4001234567');
    eq(linkedinJobId('https://in.linkedin.com/jobs/view/data-engineer-at-acme-3911122233?x=1'), '3911122233');
    eq(cleanUrl('https://acme.com/jobs/1?utm_source=li&gh_jid=22'), 'https://acme.com/jobs/1?gh_jid=22');
  } },
  { name: 'résumé: contact, jobs, experience without internships, skills and where they were used', fn: () => {
    eq([parsed.name, parsed.email, parsed.location, parsed.title, parsed.company.split(' (')[0]], ['Aarav Mehta', 'aarav.mehta@example.com', 'Bengaluru', 'AI Engineer', 'Samvida Systems']);
    near(parsed.years, 2.5, 0.11); eq(parsed.internMonths, 6); eq([parsed.role, parsed.gradYear], ['ai', 2024]);
    eq(currentEmployers(parsed), ['Samvida Systems', 'Tamarind Bank']);
    const s = Object.fromEntries(parsed.skills.map((x) => [x.label, x]));
    ok(s.RAG.used && s.Java && !s.Java.used, 'used vs only listed');
    ok(looksLikeResume(parsed) && !looksLikeResume(parseResume('Invoice no 42\nTotal ₹500\nThank you')));
  } },
  { name: 'résumé: “Languages: …” and “Tools: …” inside Skills stay there; a GitHub link isn’t the skill Git', fn: () => {
    eq(parsed.sections.map((x) => x.id), ['header', 'summary', 'experience', 'education', 'skills']);
    eq(parsed.sections[4].lines.length, 3);
    ok(!parseResume(RESUME.replace(', Git, k8s', ', k8s')).skills.some((x) => x.label === 'Git'));
    eq(parseResume(`${RESUME}\n\nLanguages: English, Hindi\n\nCERTIFICATIONS\nAWS Certified Developer`).certifications.length, 1);
  } },
  { name: 'résumé dates', fn: () => {
    const months = (t) => (dateRange(t, at) || {}).months;
    eq([months('Jan 2020 - Mar 2022'), months('2019 – 2021'), months('Aug 2026 to till date'), months('Just text')], [27, 24, 5, undefined]);
    ok(dateRange("Aug '23 – Present", at).current);
  } },
  { name: 'résumé check-up explains each problem', fn: () => {
    const weak = parseResume('Dev Rao\nExperience\nAnalyst\tJan 2025 – Present\nBanyan Retail\n• Responsible for weekly reports for the leadership team.\n• Worked on dashboards for operations and finance teams.\n• Helped marketing with campaign analysis in the enviroment.\nMarital status: single\nSkills\nExcel, SQL', { now: at });
    const ids = checkResume(weak, { pages: 3, columns: 2, unreadable: 0.2 }).checks.filter((c) => !c.ok).map((c) => c.id);
    for (const id of ['fonts', 'contact', 'sections', 'columns', 'length', 'numbers', 'verbs', 'private', 'typos']) ok(ids.includes(id), `${id} in ${ids}`);
    ok(checkResume(parsed, { pages: 1, columns: 1, unreadable: 0 }).score >= 80);
  } },
  { name: 'job posts: fancy letters, asks, subject line and address', fn: () => {
    eq([post.title, post.company, post.method, post.applyTo, post.person], ['AI Engineer', 'Lotus AI Labs', 'email', 'kavya.rao@lotusailabs.example', 'Kavya Rao']);
    eq(post.asks, ['total_exp', 'ctc', 'ectc', 'notice']); eq(post.subject, 'AI Engineer - <Name> - <Notice Period>');
    eq([post.years.min, post.years.max, post.mode, salaryLabel(post.salary)], [2, 4, 'hybrid', '₹20–28 LPA']);
    ok(post.skills.must.includes('RAG') && post.skills.nice.includes('Kubernetes') && !post.skills.must.includes('AWS'));
    ok(!parseJob('Chinar Robotics is hiring an AI Engineer. Python and Docker. careers@chinarrobotics.example').skills.must.includes('Robotics'), 'the company’s name isn’t a skill');
  } },
  { name: 'job posts: scams, restrictions and addresses that aren’t for applications', fn: () => {
    const scam = parseJob('URGENT HIRING!! Data Entry Operator work from home. Earn ₹5000 per day. No interview. Registration fee ₹499 refundable. WhatsApp only 98765 43210');
    ok(scam.risks.filter((r) => r.high).length >= 2 && !scam.salary, JSON.stringify(scam.risks));
    eq(parseJob('We never charge a registration fee. Hiring Data Analyst, SQL. jobs@kaveri.example').risks, []);
    const us = parseJob('Senior ML Engineer at Acme Robotics, Boston\nMust be authorized to work in the United States. We are unable to provide visa sponsorship.\nIf you need an accommodation, email accommodations@acmerobotics.example');
    eq(us.applyTo, ''); ok(us.restrictions.some((r) => r.code === 'work_auth') && us.restrictions.some((r) => r.code === 'visa'));
    eq(parseJob('Hiring SDE interns | 2025, 2026 batch | Pune | https://careers.orbit.example/jobs/1').restrictions[0].years, [2025, 2026]);
  } },
  { name: 'job posts: experience and pay in many forms', fn: () => {
    eq([yearsWanted('Minimum two years of experience').min, yearsWanted('10+ years in business. Experience: 2 - 4 Yrs').min, yearsWanted('Freshers can apply').max, yearsWanted('5+ years in software, 2+ years with Spark').min], [2, 2, 1, 5]);
    eq(['12 LPA', 'upto 18 LPA', '₹8,00,000 - ₹12,00,000 per annum', '$120k - $150k'].map((x) => salaryLabel(salaryIn(x))), ['₹12 LPA', 'up to ₹18 LPA', '₹8–12 LPA', '$120k–$150k']);
    eq(subjectWanted('Mention ‘Data Engineer – Pune’ in the subject'), 'Data Engineer – Pune');
    eq(jobKey({ title: 'Senior Data Engineer', company: 'Nimbus Pvt Ltd', cities: ['Pune'] }), jobKey({ title: 'Data Engineer (Senior)', company: 'Nimbus', cities: ['Pune'] }));
  } },
  { name: 'matching picks the right résumé and explains itself', fn: () => {
    const a = bestMatch(post, [ai, de], profile, {}, NOW);
    eq(a.best.resumeId, 'r-ai'); ok(a.best.score >= 80 && a.best.confidence !== 'low', `${a.best.score}`); eq(a.best.blockers, []);
    const b = bestMatch(jobOf('Data Engineer at Nimbus Analytics, Bengaluru. 2-4 years. Kafka, Airflow, PySpark, SQL, dbt, Python. jobs@nimbus.example'), [ai, de], profile, {}, NOW);
    eq(b.best.resumeId, 'r-de');
    ok(b.best.why.includes('skills'));
    const c = matchJob(jobOf('Accountant with Tally and GST, 1-2 years, Delhi', { title: 'Accountant' }), ai, profile, {}, NOW);
    ok(c.score < 50, `${c.score}`);
  } },
  { name: 'matching: a title alone is never called a strong match; deal-breakers are named', fn: () => {
    const t = matchJob(jobOf('', { title: 'AI Engineer', company: 'Peepal Learning', location: 'Bengaluru' }), ai, profile, {}, NOW);
    eq([t.confidence, t.label], ['low', 'Likely match']); ok(t.score <= 82);
    const far = matchJob(jobOf('Lead AI Engineer, 8+ years of experience, Delhi. Python, LLMs, RAG'), ai, profile, {}, NOW);
    ok(far.blockers.some((b) => b.code === 'years') && far.blockers.some((b) => b.code === 'place'));
    ok(matchJob(jobOf('AI Engineer at Tamarind Bank. Python', { title: 'AI Engineer', company: 'Tamarind Bank' }), ai, profile, {}, NOW).blockers.some((b) => b.code === 'company'), 'the current client is off limits');
    eq(skillGaps([jobOf('AI Engineer. Python, Scala, Terraform, RAG'), jobOf('Data Engineer. SQL, Scala, Terraform, Kafka')], [ai]).map((g) => g.skill).sort(), ['Scala', 'Terraform']);
  } },
  { name: 'application email: only résumé facts, the details asked for, the subject as asked', fn: () => {
    const { best, letter } = judge(post);
    eq(letter.subject, 'AI Engineer - Aarav Mehta - 30 days'); eq(letter.to, 'kavya.rao@lotusailabs.example'); eq(letter.missing, []);
    ok(letter.body.startsWith('Hi Kavya,') && /Current CTC: ₹14 LPA/.test(letter.body) && /Notice period: 30 days/.test(letter.body), letter.body);
    for (const l of letter.body.split('\n').filter((x) => x.startsWith('• '))) ok(parsed.text.includes(l.slice(2)), `not in the résumé: ${l}`);
    ok(!/undefined|null|NaN/.test(letter.body));
    const empty = applicationEmail({ job: post, resume: ai, profile: { name: 'Aarav Mehta' }, match: best });
    eq(empty.missing.map((m) => m.id).sort(), ['ctc', 'ectc', 'notice']);
    ok(applicationEmail({ job: { ...post, person: '' }, resume: ai, profile, match: best }).body.startsWith('Dear Hiring Team,'));
  } },
  { name: 'replies, referrals, follow-ups and file names', fn: () => {
    const r = recruiterReply({ message: 'Could you share your current CTC and notice period?', person: 'Priya Nair', profile, parsed });
    ok(/^Hi Priya,/.test(r.text) && /Current CTC: ₹14 LPA/.test(r.text) && !/Expected/.test(r.text) && !r.missing.length, r.text);
    eq(recruiterReply({ message: 'Expected CTC?', profile: {}, parsed }).missing.map((m) => m.id), ['ectc']);
    ok(/comfortable referring me/.test(referralMessage({ contact: { name: 'Rahul Verma', company: 'Lotus AI Labs' }, job: post, profile, parsed })));
    ok(connectNote({ person: 'Kavya Rao', job: post, profile }).length <= 200);
    ok(/^Re: /.test(followUpEmail({ job: post, application: { subject: 'Application', sent_at: at.toISOString() }, profile }).subject));
    eq(resumeFileName(profile, parsed, ai), 'Aarav-Mehta-AI-Engineer.pdf');
    eq(fillSubject('AI Engineer | Your Name | Exp', { name: 'A B', total_exp: '2 years' }).text, 'AI Engineer | A B | 2 years');
  } },
  { name: 'auto-apply sends only when everything is clear', fn: () => {
    const { d } = judge(post);
    eq(d.action, 'send'); eq(d.sendAfter, '2026-12-23T06:15:00.000Z');
    eq(judge(post, { rules: { mode: 'ask' } }).d.action, 'review'); eq(judge(post, { rules: { mode: 'off' } }).d.action, 'list'); eq(judge(post, { rules: { mode: 'auto', paused: true } }).d.action, 'review');
    eq(judge(post, { connected: false }).d.action, 'review'); eq(judge(post, { hasFile: false }).d.action, 'review');
    eq(judge(post, { prof: { ...profile, noticeDays: '' } }).d.reasons.some((r) => r.code === 'missing'), true);
    eq(judge(post, { prof: { ...profile, noticeDays: '' } }).d.action, 'review');
    eq(judge(jobOf(POST.replace('Docker', 'Rust, Tableau, Salesforce')), { rules: { mode: 'auto', minScore: 90 } }).d.reasons[0].code, 'score'); eq(judge(post, { rules: { mode: 'auto', exclude: ['Lotus AI Labs Pvt Ltd'] } }).d.action, 'list');
    eq(judge({ ...post, method: 'linkedin' }).d.reasons.some((r) => r.code === 'manual'), true);
  } },
  { name: 'auto-apply never applies twice, never bursts, and respects personal addresses', fn: () => {
    const sent = (x) => ({ id: 'a1', kind: 'apply', method: 'email', auto: true, status: 'sent', sent_at: '2026-12-10T05:00:00Z', company: 'Lotus AI Labs Pvt Ltd', title: 'ML Engineer', to_email: 'x@y.example', ...x });
    eq(judge(post, { applications: [sent()] }).d.action, 'review');
    eq(judge(post, { applications: [sent({ title: 'AI Engineer' })] }).d.reasons[0].code, 'applied');
    eq(judge(post, { applications: [sent({ job_id: 'j1', status: 'queued' })] }).d.action, 'list');
    eq(judge(post, { applications: [sent({ status: 'cancelled', title: 'AI Engineer' })] }).d.action, 'send');
    const personal = { ...jobOf(POST.replace('kavya.rao@lotusailabs.example', 'kavya.hr@gmail.com')) };
    eq(judge(personal).d.action, 'review'); eq(judge(personal, { rules: { mode: 'auto', personalMail: true } }).d.action, 'send');
    const many = [];
    for (let i = 0; i < 12; i++) many.push({ auto: true, method: 'email', status: 'queued', send_after: new Date(sendTime(NOW, cleanRules({ perDay: 5 }), many, 'Asia/Kolkata')).toISOString() });
    const times = many.map((m) => Date.parse(m.send_after));
    ok(times.every((t, i) => !i || t - times[i - 1] >= 6 * 60000), 'at least six minutes apart');
    eq([countForDay(many, '2026-12-23', 'Asia/Kolkata'), countForDay(many, '2026-12-24', 'Asia/Kolkata')], [5, 5]);
  } },
  { name: 'sending hours, and the last check before an email leaves', fn: () => {
    const slot = (t) => new Date(nextSlot(Date.parse(t), cleanRules({}), 'Asia/Kolkata')).toISOString();
    eq([slot('2026-12-23T03:00:00Z'), slot('2026-12-23T14:00:00Z'), slot('2026-12-25T13:30:00Z')], ['2026-12-23T04:00:00.000Z', '2026-12-24T04:00:00.000Z', '2026-12-28T04:00:00.000Z']);
    const app = { id: 'x', status: 'queued', auto: true, method: 'email', to_email: 'a@b.example', send_after: '2026-12-23T05:59:00Z' };
    const stop = (rules, extra = {}) => stopBeforeSend({ application: { ...app, ...extra }, job: { company: 'Lotus' }, rules, now: NOW });
    eq(stop(auto), null); ok(stop({ mode: 'ask' })); ok(stop({ mode: 'auto', paused: true })); ok(stop({ mode: 'auto', exclude: ['Lotus'] })); eq(stop({ mode: 'ask' }, { auto: false }), null);
    ok(stop(auto, { send_after: '2026-12-23T08:00:00Z' })); ok(stop(auto, { status: 'sending' }));
    const r = cleanRules({ mode: 'nonsense', minScore: 5, perDay: 9999, from: '20:00', to: '08:00', days: [], exclude: ['  ', 'A'] });
    eq([r.mode, r.minScore, r.perDay, r.from, r.to, r.days.length, r.exclude], ['ask', 50, 30, '09:30', '18:30', 5, ['A']]);
  } },
  { name: 'LinkedIn job alerts: HTML cards and plain text give the same jobs', fn: () => {
    const v = (id) => `https://www.linkedin.com/comm/jobs/view/${id}/?trackingId=abc%3D&amp;refId=x`;
    const html = `<html><head><style>.a{}</style></head><body><h2>Your job alert for data engineer</h2><table><tr><td><a href="${v('4001234567')}"><img alt="x"></a></td><td><a href="${v('4001234567')}">Data Engineer</a><a href="${v('4001234567')}"><p>Nimbus Analytics · Bengaluru, Karnataka, India (Hybrid)</p><p>Easy Apply</p><p>3 school alumni</p></a></td></tr><tr><td><a href="${v('4009876543')}">Senior Data Engineer &amp;amp; Analytics</a><a href="${v('4009876543')}"><p>AT&amp;amp;T Labs · Hyderabad (On-site)</p><p>Actively recruiting</p></a></td></tr></table><a href="https://www.linkedin.com/comm/jobs/search?k=1">See all jobs</a><p>This email was intended for Aarav Mehta (AI Engineer)</p></body></html>`;
    const a = readLinkedInEmail({ from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: '“data engineer”: Nimbus Analytics - Data Engineer and more', html, text: '' });
    eq(a.kind, 'job_alert'); eq(a.jobs.map((j) => [j.title, j.company, j.linkedinId]), [['Data Engineer', 'Nimbus Analytics', '4001234567'], ['Senior Data Engineer & Analytics', 'AT&T Labs', '4009876543']]);
    const b = readLinkedInEmail({ from: 'jobalerts-noreply@linkedin.com', subject: '30+ new jobs', text: 'Your job alert for data engineer\n30+ new jobs match your preferences.\n\nData Engineer\nNimbus Analytics\nBengaluru, Karnataka, India\nView job: https://www.linkedin.com/comm/jobs/view/4001234567/?x=1\n\n---------------------------------------------------------\n\nML Engineer\nLotus AI Labs\nRemote\nThis company is actively hiring\nView job: https://www.linkedin.com/comm/jobs/view/4005555555/?x=1' });
    eq(b.jobs.map((j) => [j.title, j.company]), [['Data Engineer', 'Nimbus Analytics'], ['ML Engineer', 'Lotus AI Labs']]);
  } },
  { name: 'hiring posts in LinkedIn’s emails and phone notifications become jobs', fn: () => {
    const post = 'We are hiring: AI Engineer (1-3 years)\nLocation: Bengaluru\nMust have: Python, LLMs, RAG\nShare your CV at kavya@lotusailabs.example with your notice period\nCompany: Lotus AI Labs';
    const mail = (text) => readLinkedInEmail({ from: 'LinkedIn <notifications-noreply@linkedin.com>', subject: 'Kavya Rao shared a post: We are hiring', text });
    const seen = (n) => n.jobs.map((j) => [j.title, j.company, /kavya@lotusailabs\.example/.test(j.text)]);
    const want = [['AI Engineer', 'Lotus AI Labs', true]];
    eq([mail(post), mail(`Kavya Rao shared a post\n\n${post}`), mail(`Kavya Rao\nHR Manager at Lotus AI Labs\n\n${post}`), mail(`Kavya Rao\n${post}`)].map(seen), [want, want, want, want]);
    eq(mail(`Kavya Rao\nHR Manager at Lotus AI Labs\n\n${post}`).role, 'HR Manager at Lotus AI Labs');
    const long = post.replace('Share your CV', `${'You will build and run language model services for real customers. '.repeat(40)}\nShare your CV`);
    eq(seen(mail(`Kavya Rao shared a post\n\n${long}`)), want, 'the address at the end of a long post counts');
    eq(seen(readLinkedInPush({ title: 'Kavya Rao posted', text: post })), want);
    eq(seen(readLinkedInPush({ title: 'Kavya Rao posted', text: 'Proud of the team for a great year!' })), []);
  } },
  { name: 'Google Alerts about LinkedIn posts: hiring posts become jobs, everything else is left out', fn: () => {
    const go = (u) => `https://www.google.com/url?rct=j&sa=t&url=${u}&ct=ga&cd=CAEYACoU&usg=AOvVaw2x`;
    const [p1, p2, p3] = ['kavya-demo_hiring-activity-7201', 'dev-demo_dataengineer-activity-7202', 'tips-demo_interview-activity-7203'].map((x) => `https://www.linkedin.com/posts/${x}`);
    const text = `=== Web - 4 new results for [site:linkedin.com/posts hiring "Data Engineer" Pune] ===\n\nKavya Rao on LinkedIn: We’re hiring a Data Engineer in Pune\nLinkedIn\nWe’re hiring a Data Engineer in Pune. 2-4 years with Spark, Airflow and SQL. Send your CV to jobs@palash.example with ...\n<${go(p1)}>\n\nDev Shah's Post - LinkedIn\nOrbit Health is looking for a Data Engineer, 3+ years. Mail your resume to careers@orbithe...\n<${go(p2)}>\n\n5 tips for your Data Engineer interview | LinkedIn\nRead these before your next round.\n<${go(p3)}>\n\nData Engineer news\nExample Times\nWe are hiring a Data Engineer\n<${go('https://news.example/data')}>\n\n- - - - - - - - - - - - - - - - - - - -\nUnsubscribe from this Google Alert:\n<https://www.google.com/alerts/remove?s=1>`;
    const html = `<table><tr><td><a href="${go(p1).replace(/&/g, '&amp;')}"><span>Kavya Rao on LinkedIn: We’re hiring a Data Engineer in Pune</span></a><div>LinkedIn</div><div>We’re hiring a Data Engineer in Pune. 2-4 years with Spark, Airflow and SQL. Send your CV to jobs@palash.example with …</div><a href="https://www.google.com/alerts/share?s=1">Flag as irrelevant</a></td></tr><tr><td><a href="${go(p2).replace(/&/g, '&amp;')}">Dev Shah's Post - LinkedIn</a><div>Orbit Health is looking for a Data Engineer, 3+ years. Mail your resume to careers@orbithe…</div></td></tr></table>`;
    const mail = (x) => readSearchAlert({ from: 'Google Alerts <googlealerts-noreply@google.com>', subject: 'Google Alert - site:linkedin.com/posts hiring', ...x });
    for (const n of [mail({ text }), mail({ html }), mail({ text, html })]) {
      eq(n.jobs.map((j) => [j.title, j.company, j.url, j.person, /palash|orbithe\b/.test(j.text)]), [['Data Engineer', 'Palash', p1, 'Kavya Rao', true], ['Data Engineer', 'Orbit Health', p2, 'Dev Shah', false]]);
      eq(n.title, 'Google found 2 hiring posts on LinkedIn');
    }
    const [one, two] = mail({ text }).jobs.map((j) => rowFrom(j, { source: 'search' }).row);
    eq([one.method, one.apply_to, two.method, two.apply_to], ['email', 'jobs@palash.example', 'unknown', ''], 'a cut-off address is never used');
    const job = jobFrom(one); const { best } = bestMatch(job, [de], profile, { mode: 'auto', minScore: 50 }, NOW);
    const d = decide({ job, match: best, letter: applicationEmail({ job, resume: de, profile, match: best }), rules: { mode: 'auto', minScore: 50 }, now: NOW });
    eq(d.action, 'review', 'never sent by itself'); ok(d.reasons.some((r) => r.code === 'found'));
    eq([readSearchAlert({ from: 'googlealerts-noreply@google.com.evil.example', text }), mail({ text: 'Example Times\nNothing about jobs\n<https://www.google.com/url?url=https://news.example/x>' })], [null, null]);
    eq([alertSearch('Data Engineer', ['Pune']), alertSearch('AI Engineer', ['Bengaluru', 'New Delhi']), alertSearch('QA')], ['site:linkedin.com/posts hiring "Data Engineer" Pune', 'site:linkedin.com/posts hiring "AI Engineer" (Bengaluru OR Bangalore OR "New Delhi")', 'site:linkedin.com/posts hiring "QA"']);
  } },
  { name: 'LinkedIn messages, application updates, invitations — and nothing secret', fn: () => {
    const m = readLinkedInEmail({ from: 'Priya Nair via LinkedIn <messages-noreply@linkedin.com>', subject: 'Priya just messaged you', text: 'Priya Nair\nTalent Acquisition at Nimbus Analytics\n\nHi Aarav, we have an opening for an AI Engineer (2-4 years). Could you share your resume, current CTC and notice period?\n\nView message: https://www.linkedin.com/comm/messaging/thread/2-abc==/?midToken=1\n\nThis email was intended for Aarav Mehta' });
    eq([m.kind, m.person, m.role, m.recruiter, m.important], ['message', 'Priya Nair', 'Talent Acquisition at Nimbus Analytics', true, true]);
    ok(!/intended for/.test(m.body) && /messaging\/thread/.test(m.url));
    const app = (subject, text) => readLinkedInEmail({ from: 'jobs-noreply@linkedin.com', subject, text }).application;
    eq([app('Aarav, your application was sent to Nimbus Analytics', 'Your application was sent to Nimbus Analytics\n\nData Engineer\nNimbus Analytics\nBengaluru, India\nView job: https://www.linkedin.com/comm/jobs/view/4001234567/?x=1').status, app('Your application was viewed by Orbit Health', 'x').status, app('Your application to ML Engineer at Tidal Commerce', 'Your update from Tidal Commerce\nUnfortunately, we will not be moving forward with your application.').status], ['applied', 'viewed', 'rejected']);
    eq(readLinkedInEmail({ from: 'invitations@linkedin.com', subject: 'Kabir Sethi wants to connect', text: 'Hi' }).kind, 'network');
    eq(readLinkedInEmail({ from: 'security-noreply@linkedin.com', subject: 'Here’s your PIN 123456', text: 'Your pin is 123456' }), null);
    eq(readLinkedInEmail({ from: 'LinkedIn <x@linkedin.com.evil.example>', subject: 'Job alert', text: '' }), null, 'look-alike sender');
  } },
  { name: 'LinkedIn phone notifications', fn: () => {
    eq(readLinkedInPush({ title: 'Priya Nair', text: 'We have an opening for a Data Engineer role. Can you share your CV?' }).recruiter, true);
    const j = readLinkedInPush({ title: 'LinkedIn', text: 'Nimbus Analytics is hiring a Data Engineer in Bengaluru' });
    eq([j.kind, j.jobs[0].title, j.jobs[0].company], ['job_alert', 'Data Engineer', 'Nimbus Analytics']);
    eq(readLinkedInPush({ title: 'LinkedIn', text: 'Your verification code is 482913' }), null);
    eq(readLinkedInPush({ title: '', text: '' }), null);
    ok(noticeKey(j, '2026-12-23T01:00:00Z') === noticeKey(j, '2026-12-23T09:00:00Z'), 'once a day');
  } },
  { name: 'answers to applications are understood', fn: () => {
    const k = { interview: 'We would like to schedule a call this week. Which slots suit you?', rejected: 'Unfortunately, we have decided to move forward with other candidates.', assessment: 'Please complete the test on HackerRank by Friday.', info: 'Please share your current CTC and notice period.', received: 'Thank you for applying. We will review your application and get back to you.', auto: 'I am out of office until Monday.', offer: 'We are pleased to offer you the position.', bounce: 'Address not found: your message wasn’t delivered' };
    for (const [kind, text] of Object.entries(k)) eq(replyKind(text), kind, text);
    eq(replyKind('Thanks, noted.\n\nOn Mon, Aarav wrote:\n> unfortunately'), 'reply', 'your own quoted words don’t count');
    eq(['Can we talk on Monday at 4 pm? Please share your current CTC as well.', 'Are you free for a call tomorrow?', 'Please share your availability for joining and current CTC.'].map((x) => replyKind(x)), ['interview', 'interview', 'info']);
    const h = readHiringEmail({ from: 'Nimbus Analytics <no-reply@greenhouse-mail.io>', subject: 'Thank you for applying to Nimbus Analytics', text: 'Hi Aarav, thank you for applying to the Data Engineer role at Nimbus Analytics. We will review your application.' });
    eq([h.company, h.title, h.kind], ['Nimbus Analytics', 'Data Engineer', 'received']);
    eq(readHiringEmail({ from: 'shop@greenhouse-plants.example', subject: 'Your order', text: 'x' }), null);
  } },
  { name: 'a stored job reads back the same; a résumé’s label says what it’s for', fn: () => {
    const { row, isJob } = rowFrom({ text: POST }, { source: 'share', at: NOW });
    const j = jobFrom({ id: 'x', status: 'new', ...row });
    ok(isJob); eq([j.title, j.applyTo, j.asks.length, j.years.min, j.person], ['AI Engineer', 'kavya.rao@lotusailabs.example', 4, 2, 'Kavya Rao']);
    eq(rowFrom({ title: 'Data Engineer', company: 'Nimbus', linkedinId: '123456789' }).row.method, 'linkedin');
    eq(resumeFrom({ id: 'r', label: 'Data Analyst', parsed }).parsed.role, 'da'); eq(resumeFrom({ id: 'r', label: 'My CV', parsed }).parsed.role, 'ai');
    eq(resumeFrom({ id: 'r', label: 'X', parsed, for_job: 'j' }).active, false);
  } },
  { name: 'tailoring uses only what’s true, and skills need your yes', fn: () => {
    const job = jobOf('Data Engineer at Godavari Payments. 2-5 years. SQL, Python, PySpark, Airflow, Kafka. Kubernetes and Tableau needed. Bengaluru');
    const { best } = bestMatch(job, [ai], profile, {}, NOW);
    const edits = suggestEdits({ resume: ai, job, match: best, resumes: [ai, de], profile, jobText: job.description });
    const by = (k) => edits.filter((e) => e.kind === k);
    ok(by('evidence').some((e) => /Kafka/.test(e.text) && e.from === 'r-de'), 'brings proof from the other résumé');
    ok(by('wording').some((e) => /Kubernetes \(k8s\)/.test(e.after)));
    ok(by('order').some((e) => /^Languages: (?:Python, SQL|SQL, Python)/.test(e.after)), JSON.stringify(by('order')));
    ok(by('skill').every((e) => e.confirm) && by('skill').some((e) => e.confirm === 'Tableau'));
    const out = applyEdits(parsed, edits.filter((e) => e.kind !== 'skill'));
    eq(out.applied, edits.filter((e) => e.kind !== 'skill').length);
    ok(!JSON.stringify(out.sections).includes('Tableau'));
    eq(splitItems('Languages: Java, Go (Gin, Echo), SQL.').items, ['Java', 'Go (Gin, Echo)', 'SQL']);
  } },
  { name: 'a company’s name stops at the end of its line', fn: () => {
    const company = (t) => parseJob(t).company;
    eq([company('Backend Engineer at Saffron Pay\nLocation: Pune\nSkills: Java'), company('Data Engineer - Nimbus Analytics\nExperience: 2 years'), company('Chinar Robotics\nWe are hiring an AI Engineer\nMail careers@chinarrobotics.example'), company('Join Palash Systems\nData Analyst, Pune')], ['Saffron Pay', 'Nimbus Analytics', 'Chinar Robotics', 'Palash Systems']);
  } },
  { name: 'suggested rewrites are fact-checked', fn: () => {
    const g = (after) => guardEdit({ before: 'Shipped a FastAPI service with Docker that serves 45 requests per second.', after }, { resumeText: parsed.text });
    ok(g('Delivered a FastAPI service in Docker serving 45 requests per second.').ok);
    ok(!g('Delivered a FastAPI service serving 4,500 requests per second.').ok, 'a new number'); ok(!g('Delivered a FastAPI service for Stripe serving 45 requests per second.').ok, 'a new name');
    eq(g('Shipped a FastAPI service on Kubernetes and Redis serving 45 requests per second.').confirm, ['Redis']);
    ok(!guardEdit({ before: 'Never wrote this.', after: 'x' }, { resumeText: parsed.text }).ok);
  } },
  { name: 'insights: rates, follow-ups, what works', fn: () => {
    const mk = (i, x) => ({ id: `a${i}`, status: 'sent', method: 'email', title: 'AI Engineer', company: `C${i}`, resume_id: 'r-ai', stage: 'applied', sent_at: new Date(NOW - 10 * 864e5).toISOString(), events: [], ...x });
    const apps = [mk(1, { stage: 'interview' }), mk(2, { stage: 'rejected' }), mk(3), mk(4, { followed_up_at: 'x' }), mk(5, { status: 'queued' }), mk(6, { stage: 'rejected', events: [{ stage: 'interview' }] })];
    const f = funnel(apps); eq([f.applied, f.answered, f.interviews], [5, 3, 2]);
    eq(followUps(apps, { now: NOW }).map((a) => a.id), ['a3']);
    eq(byResume(apps, [ai])[0].label, 'AI Engineer'); eq(perDay(apps, { now: NOW }).reduce((a, d) => a + d.n, 0), 5);
    eq(uncoveredRoles([1, 2, 3].map(() => ({ title: 'Product Manager' })), [ai]).map((r) => r.role), ['pm']);
    ok(takeaways({ jobs: [], applications: [], resumes: [] }).length === 0, 'no advice without data');
  } },
  { name: 'interview prep asks about real numbers from the résumé', fn: () => {
    const { best } = bestMatch(post, [ai], profile, {}, NOW);
    const p = prepFor({ job: post, resume: ai, match: best });
    ok(p.claims.some((c) => /62%/.test(c.q)) && p.claims.every((c) => !/and 9,000 m\?/.test(c.q)), JSON.stringify(p.claims.map((c) => c.q)));
    ok(p.role.length >= 3 && p.ask.some((q) => q.includes('Lotus AI Labs')) && p.skills.length);
    ok(prepFor({ job: { title: 'AI Engineer', skills: {} }, resume: ai, match: null }).claims.length > 0, 'works without a job post');
  } },
  { name: 'interview calendar file', fn: () => {
    const ics = interviewIcs({ id: 'a1', title: 'AI Engineer, Platform', company: 'Lotus', start: '2027-01-05T10:00:00Z', notes: 'Line one\nरोहित will join, bring questions about the evaluation set and the roadmap for next quarter please', now: NOW });
    ok(ics.includes('DTSTART:20270105T100000Z') && ics.includes('DTEND:20270105T104500Z') && ics.includes('AI Engineer\\, Platform at Lotus'));
    ok(ics.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75), 'long lines are folded');
    let err = ''; try { interviewIcs({ id: 'x', title: 'x', start: 'nope' }); } catch (e) { err = e.message; } ok(/date and time/.test(err));
  } },
] };
