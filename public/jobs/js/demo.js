// Sample data for the Jobs demo: one made-up person, made-up companies. The LinkedIn emails and posts below go through the
// same readers as real ones, so the demo shows exactly what the app does.
import { parseResume, currentEmployers } from './core/resume.js';
import { readLinkedInEmail, readLinkedInPush, noticeKey } from './core/linkedin.js';
import { rowFrom } from './core/rows.js';
import { writeResumePdf, pdfDocFor } from './core/pdf-write.js';
import { companyKey } from './core/text.js';

const HEAD = 'Aarav Mehta\naarav.mehta@example.com | +91 90000 12345 | Bengaluru | linkedin.com/in/aarav-mehta-demo | github.com/aaravmehta-demo\n';
const EDU = 'EDUCATION\nPES University\t2020 – 2024\nB.E. in Computer Science, CGPA 8.4';

export const SAMPLE_RESUMES = [
  { label: 'AI Engineer', text: `${HEAD}
SUMMARY
AI Engineer with 2.5 years of experience building LLM products and the data pipelines behind them.

EXPERIENCE
AI Engineer\tJul 2025 – Present
Samvida Systems\tBengaluru, India
• Built a support assistant with RAG (LangGraph, FAISS, Gemini) that answers 62% of 9,000 monthly tickets without a human.
• Cut hallucinated answers from 11% to 2.4% by adding a RAGAS evaluation set of 1,200 questions to CI/CD.
• Shipped a FastAPI inference service with vLLM and Docker that serves 45 requests per second at 380 ms p95.
• Mentored two interns and introduced prompt reviews for a team of 7 engineers.
Data Engineer\tJul 2024 – Jun 2025
Kaveri Cloud\tBengaluru, India
• Built Airflow and PySpark pipelines that load 120 GB of orders a day into BigQuery with 99.9% on-time runs.
• Modelled 40 dbt tables used by 60 analysts and reduced query costs by 35%.

PROJECTS
Job matcher\tSource code
• Fine-tuned a sentence transformer with LoRA in PyTorch on 20K job pairs and reached 0.91 AUC.

${EDU}

SKILLS
Languages: Python, SQL, TypeScript, Bash
GenAI: LangGraph, LangChain, RAG, FAISS, Prompt Engineering, LoRA, vLLM
Data and cloud: Airflow, PySpark, BigQuery, dbt, Docker, GCP, FastAPI

CERTIFICATIONS
Google Cloud Professional Machine Learning Engineer` },
  { label: 'Data Engineer', text: `${HEAD}
SUMMARY
Data Engineer who builds dependable batch and streaming pipelines on GCP and AWS.

EXPERIENCE
AI Engineer\tJul 2025 – Present
Samvida Systems\tBengaluru, India
• Built a Kafka and PySpark stream that turns 3 million support events a day into features for an LLM assistant.
• Moved 28 cron jobs to Airflow with data quality checks and cut failed runs by 70%.
• Set up Terraform for the data platform on AWS (S3, Glue, Redshift) and reduced setup time from 3 days to 2 hours.
Data Engineer\tJul 2024 – Jun 2025
Kaveri Cloud\tBengaluru, India
• Built Airflow and PySpark pipelines that load 120 GB of orders a day into BigQuery with 99.9% on-time runs.
• Modelled 40 dbt tables used by 60 analysts and reduced query costs by 35%.
Data Engineering Intern\tJan 2024 – Jun 2024
Kaveri Cloud\tBengaluru, India
• Wrote SQL tests for 25 warehouse tables and found 14 broken joins before launch.

${EDU}

SKILLS
Languages: Java, Bash, Python, SQL
Data: Airflow, PySpark, Kafka, dbt, BigQuery, Redshift, Data Modeling
Tools: Docker, Terraform, Git, k8s

CERTIFICATIONS
AWS Certified Data Engineer – Associate` },
  { label: 'Data Analyst', text: `${HEAD}
EXPERIENCE
Data Engineer\tJul 2024 – Jun 2025
Kaveri Cloud\tBengaluru, India
• Responsible for weekly sales reports for the leadership team.
• Worked on Power BI dashboards for operations and finance.
• Helped the marketing team with campaign analysis in Excel and SQL.
• Found a pricing error with a cohort analysis that recovered ₹18 lakh in one quarter.
Data Engineering Intern\tJan 2024 – Jun 2024
Kaveri Cloud\tBengaluru, India
• Involved in cleaning customer data for reporting.

${EDU}

SKILLS
SQL, Excel, Power BI, Tableau, Python, Statistics, A/B testing, Google Analytics` },
];

const alert = (label, jobs) => ({
  from: 'LinkedIn Job Alerts <jobalerts-noreply@linkedin.com>', subject: `“${label}”: ${jobs[0][2]} - ${jobs[0][1]} and more`,
  text: `Your job alert for ${label}\n${jobs.length} new jobs match your preferences.\n\n${jobs.map(([id, t, c, p]) => `${t}\n${c}\n${p}\nView job: https://www.linkedin.com/comm/jobs/view/${id}/?trackingId=demo\n\n---------------------------------------------------------\n`).join('\n')}`,
});
// [hours ago, email or phone notification]
const MAIL = [
  [2, alert('ai engineer', [['4100000001', 'Machine Learning Engineer', 'Indus Robotics', 'Bengaluru, Karnataka, India (Hybrid)'], ['4100000002', 'Senior AI Engineer', 'Tidal Commerce', 'Hyderabad, Telangana, India'], ['4100000003', 'AI Engineer', 'Samvida Systems', 'Bengaluru, Karnataka, India']])],
  [5, alert('data engineer', [['4100000004', 'Data Engineer', 'Nimbus Analytics', 'Bengaluru, Karnataka, India'], ['4100000005', 'Data Engineer II', 'Orbit Health', 'Pune, Maharashtra, India'], ['4100000006', 'Analytics Engineer', 'Banyan Retail', 'Remote, India']])],
  [3, { from: 'Meera Kulkarni via LinkedIn <messages-noreply@linkedin.com>', subject: 'Meera just messaged you', text: 'Meera Kulkarni\nTalent Partner at Orbit Health\n\nHi Aarav, I liked your work on LLM evaluation. We have an opening for an ML Engineer in Pune (hybrid, 2-4 years). Could you share your current CTC, expected CTC and notice period?\n\nView message: https://www.linkedin.com/comm/messaging/thread/2-demo/' }],
  [26, { from: 'Rohit Sen via LinkedIn <messages-noreply@linkedin.com>', subject: 'Rohit just messaged you', text: 'Rohit Sen\n\nHappy birthday Aarav! Hope all is well.\n\nView message: https://www.linkedin.com/comm/messaging/thread/2-demo2/' }],
  [20, { from: 'LinkedIn <jobs-noreply@linkedin.com>', subject: 'Your application was viewed by Banyan Retail', text: 'Your application was viewed by Banyan Retail' }],
  [49, { from: 'invitations@linkedin.com', subject: 'Kabir Sethi wants to connect', text: 'Kabir Sethi\nEngineering Manager at Nimbus Analytics\nHi Aarav, I’d like to join your LinkedIn network.' }],
  [70, { from: 'notifications-noreply@linkedin.com', subject: 'You appeared in 23 searches this week', text: 'You appeared in 23 searches this week' }],
  [8, { push: true, title: 'LinkedIn', text: 'Ananya Rao commented on your post: Congratulations on the launch!' }],
];
// [hours ago, source, text, extra facts]
const POSTS = [
  [1, 'post', `Kavya Rao posted: We're hiring!\n\nRole: Generative AI Engineer (2-4 years)\nCompany: Lotus AI Labs\nLocation: Bengaluru (Hybrid)\nCTC: 20-28 LPA\n\nMust have:\n- Python, FastAPI\n- LLMs, RAG, LangGraph or LangChain\n- Vector databases\n- Docker and CI/CD\nGood to have:\n- Kubernetes, AWS\n\nShare your CV at careers@lotusailabs.example with your current CTC, expected CTC and notice period. Please use the subject line "GenAI Engineer - <Name> - <Notice Period>".\nRegards,\nKavya Rao`],
  [4, 'share', 'Forwarded: Urgent requirement\nRole: Data Engineer\nExp: 2-5 years\nLocation: Hyderabad / Bengaluru\nSkills: SQL, Python, PySpark, Airflow, Kafka, AWS\nGood to have: Kubernetes, Terraform\nImmediate joiners or up to 30 days notice.\nClient: Godavari Payments\nSend profiles to priya.hr.godavari@gmail.com with total experience, current CTC, expected CTC, notice period.'],
  [6, 'share', 'EARN ₹5,000 PER DAY from home!\nRole: Data Entry Operator\nCompany: Quick Global Jobs\nNo interview, direct joining. Pay ₹499 registration fee (refundable) to confirm your seat. WhatsApp only 90000 00000.'],
  [9, 'site', 'About Indus Robotics\nWe build picking robots for warehouses in India.\n\nWhat you will do\n- Own the perception and language models our robots use\n- Build evaluation sets and monitor models in production\n\nRequirements\n- 2+ years of experience with machine learning in production\n- Strong Python and PyTorch\n- Experience with MLOps, Docker and Kubernetes\n- LLM fine-tuning is important for this role\n\nNice to have\n- ROS, C++\n\nWe offer health insurance and learning budgets. We are an equal opportunity employer.', { title: 'Applied ML Engineer', company: 'Indus Robotics', location: 'Bengaluru', url: 'https://boards.greenhouse.io/indusrobotics-demo/jobs/101', applyUrl: 'https://boards.greenhouse.io/indusrobotics-demo/jobs/101' }],
  [30, 'manual', 'Data Analyst at Banyan Retail, Pune (on-site). 1-3 years of experience. SQL, Excel, Power BI, Tableau, statistics and stakeholder management. 8-12 LPA. Apply: https://banyanretail.example/careers/data-analyst', { title: 'Data Analyst', company: 'Banyan Retail', location: 'Pune' }],
  [52, 'post', 'Looking for a Staff Machine Learning Engineer with 8+ years of experience to lead recommendations at Tidal Commerce, Hyderabad. PyTorch, Spark, Kubernetes, leadership. Mail talent@tidalcommerce.example'],
];
// [days ago, title, company, resume, method, stage, days until answer, extra]
const PAST = [
  [3, 'ML Engineer', 'Orbit Health', 0, 'email', 'interview', 1, { interview: 26 }], [6, 'Analytics Engineer', 'Banyan Retail', 1, 'linkedin', 'applied', null, { viewed: true }], [9, 'LLM Engineer', 'Peepal Learning', 0, 'email', 'replied', 2, {}],
  [10, 'Data Engineer', 'Godrej Lane Logistics', 1, 'email', 'applied', null, {}], [12, 'Data Platform Engineer', 'Chenab Bank Tech', 1, 'linkedin', 'rejected', 6, {}], [14, 'AI Engineer', 'Mahseer Media', 0, 'linkedin', 'applied', null, {}],
  [17, 'Data Analyst', 'Saffron Travels', 2, 'linkedin', 'rejected', 5, {}], [19, 'GenAI Developer', 'Neem Health', 0, 'email', 'interview', 3, {}], [22, 'Business Analyst', 'Teesta Insurance', 2, 'site', 'applied', null, {}],
  [24, 'Data Engineer', 'Kosi Analytics', 1, 'email', 'replied', 4, {}], [26, 'Data Analyst', 'Marigold Foods', 2, 'linkedin', 'applied', null, {}], [28, 'AI Engineer', 'Deodar Software', 0, 'email', 'applied', null, { followed: true }],
];
const PEOPLE = [['Kabir Sethi', 'Nimbus Analytics', 'Engineering Manager'], ['Sana Qureshi', 'Nimbus Analytics Pvt Ltd', 'Senior Data Engineer'], ['Rohit Sen', 'Lotus AI Labs', 'Product Manager'], ['Ananya Rao', 'Indus Robotics', 'ML Engineer'], ['Vikram Nair', 'Chenab Bank Tech', 'Architect'], ['Divya Menon', 'Kaveri Cloud', 'Data Lead'], ['Arjun Pillai', 'Tidal Commerce', 'Recruiter']];

const b64 = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192)); return btoa(s); };

export function demoSeed(now = new Date()) {
  const t = now.getTime();
  const ago = (h) => new Date(t - h * 3600e3).toISOString();
  let n = 0;
  const id = (p) => `${p}0000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  const resumes = [];
  const files = {};
  for (const [i, r] of SAMPLE_RESUMES.entries()) {
    const parsed = parseResume(r.text, { now });
    const rid = id('a');
    const pdf = writeResumePdf(pdfDocFor(parsed));
    files[rid] = b64(pdf);
    resumes.push({ id: rid, label: r.label, file_name: `Aarav Mehta ${r.label}.pdf`, mime: 'application/pdf', size: pdf.length, file_info: { pages: 1, columns: 1, unreadable: 0, images: 0 }, parsed, active: true, parent_id: null, for_job: null, created_at: ago(24 * (40 - i)), updated_at: ago(24 * (40 - i)) });
  }
  const jobs = [];
  const notices = [];
  const addJob = (found, source, h) => {
    const { row } = rowFrom(found, { source, at: t - h * 3600e3 });
    if (!jobs.some((j) => j.key === row.key)) jobs.push({ id: id('b'), status: 'new', score: null, resume_id: null, decision: null, needs_review: false, note: '', enriched_at: null, updated_at: ago(h), ...row });
  };
  for (const [h, m] of MAIL) {
    const x = m.push ? readLinkedInPush(m) : readLinkedInEmail(m);
    if (!x) continue;
    notices.push({ id: id('c'), key: noticeKey(x, ago(h)), kind: x.kind, title: x.title, body: x.body, person: x.person, role: x.role || '', recruiter: x.recruiter, important: x.important, handled: false, url: x.url, jobs: x.jobs.length, application: x.application, channel: m.push ? 'phone' : 'email', at: ago(h), created_at: ago(h) });
    for (const j of x.jobs) addJob(j, 'linkedin', h);
  }
  for (const [h, source, text, extra] of POSTS) addJob({ text, ...(extra || {}) }, source, h);
  const applications = PAST.map(([d, title, company, r, method, stage, after, x]) => {
    const sent = ago(d * 24 + 3);
    const events = [{ at: sent, type: 'sent', text: method === 'email' ? `Emailed to jobs@${companyKey(company).replace(/ /g, '')}.example` : 'Applied' }];
    if (x.viewed) events.push({ at: ago(20), type: 'viewed', text: `${company} viewed your application` });
    const kind = { interview: 'interview', replied: 'info', rejected: 'rejected' }[stage];
    const at = after ? ago((d - after) * 24) : null;
    const text = { interview: 'Thanks for applying. We’d like to schedule a 45-minute interview this week. Which slots suit you?', info: 'Thanks for your interest. Please share your current CTC, expected CTC and notice period.', rejected: 'Thank you for your time. Unfortunately, we’ve decided to move forward with other candidates.' }[kind];
    if (kind) events.push({ at, type: kind, text, stage });
    if (x.followed) events.push({ at: ago(20 * 24), type: 'follow', text: 'Follow-up sent' });
    return {
      id: id('d'), kind: 'apply', parent_id: null, job_id: null, resume_id: resumes[r].id, title, company, method, auto: method === 'email' && d < 20, status: method === 'email' ? 'sent' : 'done', stage,
      to_email: method === 'email' ? `jobs@${companyKey(company).replace(/ /g, '')}.example` : null, subject: `Application for ${title} – Aarav Mehta (2.5 years)`, body: '', send_after: null, sent_at: sent, thread_id: null, followed_up_at: x.followed ? ago(20 * 24) : null,
      interview_at: x.interview ? new Date(t + x.interview * 3600e3).toISOString() : null, last_reply: kind ? { at, from: `talent@${companyKey(company).replace(/ /g, '')}.example`, kind, text } : null, events, error: null, note: '', created_at: sent, updated_at: at || sent,
    };
  });
  return {
    settings: {
      profile: { name: 'Aarav Mehta', email: 'aarav.mehta@example.com', phone: '+91 90000 12345', linkedin: 'https://linkedin.com/in/aarav-mehta-demo', github: 'https://github.com/aaravmehta-demo', location: 'Bengaluru', cities: ['Bengaluru', 'Hyderabad', 'Pune'], relocate: false, remoteOk: true, roles: ['AI Engineer', 'Data Engineer'], ctc: 14, ectc: 24, noticeDays: 30, minLpa: 15, gradYear: 2024, skills: [], employers: currentEmployers(resumes[0].parsed) },
      rules: { mode: 'auto', minScore: 75, perDay: 10 }, watch: [{ name: 'Indus Robotics', ats: 'greenhouse', token: 'indusrobotics-demo', system: 'Greenhouse', jobs: 14 }], setup: { done: true },
    },
    connector: { last_sync_at: ago(0.1), saved: notices.length, version: 1 },
    resumes, files, jobs, notices, applications,
    contacts: PEOPLE.map(([name, company, position]) => ({ id: id('e'), name, company, company_key: companyKey(company), position, url: '', connected_on: '2025-03-12' })),
  };
}
