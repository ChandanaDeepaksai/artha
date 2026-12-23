// Hiring posts the way people write them on LinkedIn (made-up companies and people): the job, the company, the place, how to
// apply and the years they ask for. And posts that only look like jobs.
import { eq, ok } from './assert.js';
import { parseJob } from '../public/jobs/js/core/jobpost.js';
import { rowFrom } from '../public/jobs/js/core/rows.js';

// [post, title, company (null: anything), first city, email address or way to apply, least years, most years]
const POSTS = [
  ['Data Engineer - Nimbus Analytics\nExperience: 2 years\nLocation: Pune\nMail cv to hr@nimbusanalytics.example', 'Data Engineer', 'Nimbus Analytics', 'Pune', 'hr@nimbusanalytics.example', 2],
  ['Join Palash Systems\nData Analyst, Pune\n1-3 yrs\nApply: jobs@palash.example', 'Data Analyst', 'Palash Systems', 'Pune', 'jobs@palash.example', 1, 3],
  ['Join Palash Systems as a Data Analyst! We are based in Hyderabad. Send your CV to jobs@palash.example', 'Data Analyst', 'Palash Systems', 'Hyderabad', 'jobs@palash.example'],
  ['🚀 We’re Hiring! 🚀\n\nPosition: Senior Python Developer\nCompany: Tidal Commerce Pvt. Ltd.\nLocation: Gurugram (WFO)\nExp: 5+ years\nImmediate joiners only\nSkills: Python, Django, AWS\n📩 careers@tidalcommerce.example', 'Senior Python Developer', 'Tidal Commerce Pvt. Ltd', 'Gurugram', 'careers@tidalcommerce.example', 5],
  ['Hiring Alert!! #Hiring\nWe are looking for a Machine Learning Engineer with 3-5 years of experience for our Bangalore office.\nMust have: Python, TensorFlow, MLOps\nInterested candidates can share their resume at talent@orbithealth.example\nRegards,\nSneha Kapoor\nHR, Orbit Health', 'Machine Learning Engineer', 'Orbit Health', 'Bengaluru', 'talent@orbithealth.example', 3, 5],
  ['Hello Connections,\n\nMy team at Godavari Payments is hiring Backend Engineers (Java) in Hyderabad.\nExperience - 2 to 4 yrs\nDM me your resume or drop it at rahul.k@godavaripay.example', 'Backend Engineer (Java)', 'Godavari Payments', 'Hyderabad', 'rahul.k@godavaripay.example', 2, 4],
  ['Dear Network,\nGreetings from Chinar Robotics!\nWe have an urgent requirement for GenAI Engineer.\nNotice period: Immediate to 15 days\nBudget: 25 LPA\nLocation: Chennai / Remote\nShare profiles to hr@chinar.example', 'GenAI Engineer', 'Chinar Robotics', 'Chennai', 'hr@chinar.example'],
  ['Data Scientist | Bengaluru | 4-6 Years\nTeesta Insurance is expanding its analytics team.\nTech: Python, SQL, scikit-learn\nApply here: https://forms.gle/abc123XYZ', 'Data Scientist', 'Teesta Insurance', 'Bengaluru', 'form', 4, 6],
  ['Now Hiring: DevOps Engineer (AWS, Terraform)\nJob Location: Noida\nExperience Required: 3+ Years\nJoin us at Kestrel Cloud and build with us.\nTo apply visit https://boards.greenhouse.io/kestrelcloud/jobs/12345', 'DevOps Engineer (AWS, Terraform)', 'Kestrel Cloud', 'Noida', 'site', 3],
  ['Freshers Opportunity 2025/2026 batch\nRole - Software Engineer Trainee\nCompany - Marigold Foods Tech\nCTC - 4.5 LPA\nLocation - Kochi\nApply Link: https://marigoldtech.example/careers/apply', 'Software Engineer Trainee', 'Marigold Foods Tech', 'Kochi', 'site'],
  ['We are hiring for the below positions at Banyan Data:\n1. Data Engineer\n2. Data Analyst\n3. BI Developer\nLocation: Mumbai\nSend CV: careers@banyandata.example', 'Data Engineer', 'Banyan Data', 'Mumbai', 'careers@banyandata.example'],
  ['Looking for AI Engineers who love building agents!\nYou will own LLM pipelines at Lotus AI Labs.\nOn-site in Bengaluru, 1-3 yrs.\nComment "interested" or DM me.', 'AI Engineer', 'Lotus AI Labs', 'Bengaluru', 'dm', 1, 3],
  ['Lotus AI Labs is hiring!\nAI Engineer – Applied Research\nBengaluru, India (Hybrid)\n2+ years\nEmail: founders@lotusailabs.example\nSubject: AI Engineer - <Your Name>', 'AI Engineer – Applied Research', 'Lotus AI Labs', 'Bengaluru', 'founders@lotusailabs.example', 2],
  ['Hi all, we have openings for Full Stack Developer (React + Node) in our client location Pune. 3 to 6 years exp. Please share cv to priya@staffco.example', 'Full Stack Developer (React + Node)', 'Staffco', 'Pune', 'priya@staffco.example', 3, 6],
  ['Urgent Requirement\nJob Title: Azure Data Engineer\nExperience: 4 - 8 Years\nWork Location: Hyderabad/Bangalore/Pune\nMode: Hybrid\nInterested? Send your updated CV to recruit@cobaltit.example with CTC, ECTC, NP', 'Azure Data Engineer', 'Cobaltit', 'Hyderabad', 'recruit@cobaltit.example', 4, 8],
  ['#hiring Product Analyst at Mahseer Media, Delhi NCR. 0-2 years. SQL, Excel, Mixpanel. jobs@mahseer.example', 'Product Analyst', 'Mahseer Media', 'Delhi', 'jobs@mahseer.example', 0, 2],
  ['Senior Software Engineer, Payments\nSaffron Pay · Bengaluru, Karnataka, India (On-site)\nAbout the job\nSaffron Pay builds payment rails.\nRequirements\n- 5+ years with Java or Kotlin\n- Kafka, PostgreSQL', 'Senior Software Engineer, Payments', 'Saffron Pay', 'Bengaluru', 'unknown', 5],
  ['About the job\nJob Description\nWe are looking for a Business Analyst to join our growing team in Kolkata.\nResponsibilities:\n- Gather requirements\nQualifications:\n- 2-4 years of experience\n- SQL, Power BI', 'Business Analyst', '', 'Kolkata', 'unknown', 2, 4],
  ['QA Automation Engineer required for Peepal Learning, Jaipur.\nSelenium, Java, API testing. 3-5 yrs.\nWhatsApp CV to 90000 00000 or mail hr@peepal.example', 'QA Automation Engineer', 'Peepal Learning', 'Jaipur', 'hr@peepal.example', 3, 5],
  ['My company, Tamarind Search, is growing!\nOpen roles:\n• ML Engineer – Ranking\n• Search Relevance Engineer\nRemote (India)\ncareers@tamarindsearch.example', 'ML Engineer – Ranking', 'Tamarind Search', null, 'careers@tamarindsearch.example'],
  ['Walk-in Drive for Java Developers on 20th Dec\nCompany: Cobalt IT Services\nVenue: Whitefield, Bangalore\nExperience: 2-5 Years\nContact: hr@cobaltit.example', 'Java Developer', 'Cobalt IT Services', 'Bengaluru', 'hr@cobaltit.example', 2, 5],
  ['Hey LinkedIn fam! 👋 We at Orbit Health need a rockstar Data Engineer (3+ yrs, Spark/Airflow) in Pune. Ping me or write to ds@orbithealth.example', 'Data Engineer', 'Orbit Health', 'Pune', 'ds@orbithealth.example', 3],
  ['Priya Nair\nTalent Acquisition Specialist at Nimbus Analytics\n\nWe’re hiring a Senior Data Analyst for our Bengaluru team!\n4+ years, SQL, Tableau, Python\nShare your resume: priya.nair@nimbusanalytics.example', 'Senior Data Analyst', 'Nimbus Analytics', 'Bengaluru', 'priya.nair@nimbusanalytics.example', 4],
  ['Hiring: Data Engineer\nPlease share your CV with me at meera.hiring@gmail.com\nTeesta Insurance, Kolkata\n3-6 years, Spark, Hive', 'Data Engineer', null, 'Kolkata', 'meera.hiring@gmail.com', 3, 6],
  ['Role: Associate Product Manager\nExp: 1-2 years\nCompany: Stealth\nLoc: Bangalore\nLink: https://www.linkedin.com/jobs/view/4012345678', 'Associate Product Manager', 'Stealth', 'Bengaluru', 'linkedin', 1, 2],
  ['We are #hiring! Frontend Developer (React.js)\nWork from home\n1+ years\nInternship also available\njobs@palash.example', 'Frontend Developer (React.js)', 'Palash', null, 'jobs@palash.example', 1],
  ['Exciting opportunity at Banyan Data!\n\nWe are seeking a talented ETL Developer to join our Hyderabad office.\n\nKey skills\n✅ Informatica\n✅ SQL\n✅ Unix\n\nExperience: 3 – 5 years\nNotice: 30 days max\n\nReach out: careers@banyandata.example', 'ETL Developer', 'Banyan Data', 'Hyderabad', 'careers@banyandata.example', 3, 5],
  ['NLP Engineer @ Kestrel AI\nBangalore | 2-5 yrs | 20-35 LPA\nApply → https://jobs.lever.co/kestrel/abc-123', 'NLP Engineer', 'Kestrel AI', 'Bengaluru', 'site', 2, 5],
  ['My team is looking for an SRE.\nIf you like Kubernetes and Go, DM me!\nPune, hybrid. 4+ years.', 'SRE', '', 'Pune', 'dm', 4],
  ['Tidal Commerce is urgently hiring for multiple positions:\n- Java Developer (3-5 yrs)\n- React Developer (2-4 yrs)\nLocation: Chennai\nEmail resumes to hr@tidalcommerce.example', 'Java Developer', 'Tidal Commerce', 'Chennai', 'hr@tidalcommerce.example'],
  ['Requirement: SAP FICO Consultant\nClient: Confidential\nLocation: Mumbai\nDuration: 6 months contract\nsend profiles to vendor@staffco.example', 'SAP FICO Consultant', 'Staffco', 'Mumbai', 'vendor@staffco.example'],
  ['Hi Everyone, One of my friends at Orbit Health is hiring for Data Science interns (stipend 25k). 6 months, Bengaluru. Send CV: intern@orbithealth.example', 'Data Science intern', 'Orbit Health', 'Bengaluru', 'intern@orbithealth.example'],
  ['We are hiring a Machine Learning Engineer in Pune\nPeepal Learning is hiring a Machine Learning Engineer in Pune, 2-4 years. PyTorch, MLOps. cv to jobs@pl.example', 'Machine Learning Engineer', 'Peepal Learning', 'Pune', 'jobs@pl.example', 2, 4],
];
const NOT_JOBS = [
  'I’m happy to share that I’m starting a new position as Data Engineer at Nimbus Analytics!',
  '#opentowork Hi connections, I am looking for a new role as a Data Analyst in Pune. 3 years of experience in SQL and Power BI. Please refer me. Reach me at someone@gmail.com',
  'Proud of the team for a great year! 2 million users and counting.',
  '5 tips to crack a Data Engineer interview: 1. SQL 2. Spark 3. System design. Follow for more!',
  'Actively seeking opportunities as a Python Developer. 2 years of experience. Resume attached. Any leads would be appreciated. CTC 6 LPA. mail: me.dev@gmail.com',
  'Kabir Sethi commented on this post: Congratulations! Well deserved promotion to Engineering Manager.',
  'Join our free webinar on becoming a Data Scientist, Saturday 7 pm. Register: https://events.example/ds',
];

export default { name: 'Artha Jobs: hiring posts', tests: [
  { name: `reads ${POSTS.length} kinds of hiring post`, fn: () => {
    for (const [text, title, company, city, how, min, max] of POSTS) {
      const j = parseJob(text);
      const about = `${JSON.stringify(text.slice(0, 50))}: `;
      ok(j.isJob, `${about}seen as a job`);
      eq([j.title, company === null ? null : j.company, j.cities[0] || null, j.applyTo || j.method], [title, company, city, how], about.slice(0, -2));
      if (min !== undefined) eq(j.years && j.years.min, min, `${about}years`);
      if (max !== undefined) eq(j.years && j.years.max, max, `${about}years`);
    }
  } },
  { name: 'one post, several jobs: the one that suits your résumés is used', fn: () => {
    const post = 'We are hiring for the below positions at Banyan Data:\n1. Data Engineer (3-5 yrs)\n2. BI Developer (1-2 yrs)\n3) Java Developer\nLocation: Mumbai\nSend CV: careers@banyandata.example';
    eq(parseJob(post).roles.map((r) => [r.title, r.years && r.years.min]), [['Data Engineer', 3], ['BI Developer', 1], ['Java Developer', null]]);
    const mine = (label) => [{ id: 'r', label, active: true, parsed: { title: '', skills: [] } }];
    const row = (label) => rowFrom({ text: post }, { resumes: mine(label) }).row;
    eq([row('Backend Developer').title, row('Data Engineer').title, row('Power BI Developer').title], ['Java Developer', 'Data Engineer', 'BI Developer']);
    eq([row('Power BI Developer').facts.years.min, row('Power BI Developer').facts.also], [1, ['Data Engineer', 'Java Developer']]);
    eq(rowFrom({ text: post, title: 'Java Developer' }).row.title, 'Java Developer', 'a title you typed wins');
    eq(parseJob('Hiring React Developer, QA Engineer and Data Analyst in Pune. hr@palash.example').roles.map((r) => r.title), ['React Developer', 'QA Engineer', 'Data Analyst']);
    for (const one of ['Hiring: Data Engineer\nRoles and responsibilities:\n- Mentor junior engineers\n- Work with analysts\nhr@palash.example', 'We are looking for a Senior Data Engineer, Payments, to join our team. Work with product managers and data scientists. jobs@palash.example']) eq(parseJob(one).roles, [], one.slice(0, 40));
  } },
  { name: 'job seekers, promotions and advice aren’t jobs', fn: () => { for (const t of NOT_JOBS) ok(!parseJob(t).isJob, t.slice(0, 60)); } },
] };
