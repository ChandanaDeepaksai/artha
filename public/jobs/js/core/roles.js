// Role families: what kind of job a title is, how close two kinds of jobs are, and how senior a title sounds. Used to pick
// the right résumé for a job even when only the title is known (a LinkedIn alert has no description).
import { norm, overlap } from './text.js';

// `test`: patterns tried in order (first family that matches wins, so specific ones come first). `skills`: what the job usually needs.
export const ROLES = [
  { id: 'ai', label: 'AI / GenAI Engineer', test: [/\b(?:gen(?:erative)? ?ai|genai|llm|agentic|prompt)\b/, /\b(?:ai|artificial intelligence|nlp)\b.*\b(?:engineer|developer|scientist|architect|specialist|researcher|intern|lead|consultant)\b/, /\b(?:engineer|developer|scientist|architect)\b.*\b(?:ai|llms?|nlp)\b/], skills: ['Python', 'LLMs', 'Generative AI', 'RAG', 'LangChain', 'AI Agents', 'Machine Learning', 'Vector Databases', 'Prompt Engineering'], near: { ml: 0.85, ds: 0.65, backend: 0.4, sde: 0.4, de: 0.35 } },
  { id: 'ml', label: 'Machine Learning Engineer', test: [/\b(?:machine learning|ml|mlops|deep learning|computer vision|perception)\b/], skills: ['Python', 'Machine Learning', 'Deep Learning', 'PyTorch', 'TensorFlow', 'MLOps', 'Scikit-learn', 'SQL', 'Docker'], near: { ai: 0.85, ds: 0.8, de: 0.45, backend: 0.35, sde: 0.35 } },
  { id: 'ds', label: 'Data Scientist', test: [/\bdata scien(?:ce|tist)\b/, /\b(?:applied|research|decision) scien(?:ce|tist)\b/, /\bquant(?:itative)? (?:analyst|researcher)\b/, /\bstatistician\b/], skills: ['Python', 'SQL', 'Machine Learning', 'Statistics', 'Data Science', 'Pandas & NumPy', 'Scikit-learn', 'A/B Testing'], near: { ml: 0.8, da: 0.7, ai: 0.65, de: 0.45 } },
  { id: 'da', label: 'Data Analyst', test: [/\b(?:data|business intelligence|bi|reporting|mis|insights?|analytics|product|marketing|web|operations|risk|fraud|sql) analy(?:st|tics)\b/, /\banalytics (?:associate|specialist|consultant|manager|lead)\b/, /\b(?:tableau|power bi|bi|looker|qlik) (?:developer|analyst|engineer|consultant)\b/, /\bmis\b/], skills: ['SQL', 'Excel', 'Data Analysis', 'Power BI', 'Tableau', 'Python', 'Dashboards', 'Statistics', 'KPIs & Metrics'], near: { ds: 0.65, ba: 0.65, de: 0.5, finance: 0.4 } },
  { id: 'de', label: 'Data Engineer', test: [/\b(?:data|big data|etl|analytics|databricks|snowflake|data platform|data warehouse|data pipeline) (?:platform )?(?:engineer|engineering|developer|architect)\b/, /\bdata engineer/], skills: ['SQL', 'Python', 'Spark', 'Airflow', 'ETL', 'Data Pipelines', 'Data Warehousing', 'Kafka', 'AWS', 'Data Modeling'], near: { da: 0.55, ds: 0.45, ml: 0.45, backend: 0.5, devops: 0.4, sde: 0.4 } },
  { id: 'devops', label: 'DevOps / Cloud Engineer', test: [/\b(?:devops|dev ops|sre|site reliability|cloud|infrastructure|platform|kubernetes|systems?) (?:reliability )?(?:engineer|engineering|architect|administrator|admin|specialist)\b/, /\b(?:devops|sre)\b/, /\b(?:linux|network) (?:administrator|admin|engineer)\b/], skills: ['AWS', 'Docker', 'Kubernetes', 'Terraform', 'CI/CD', 'Linux', 'Monitoring', 'Bash', 'Python'], near: { backend: 0.5, sde: 0.4, de: 0.35, security: 0.4 } },
  { id: 'security', label: 'Security Engineer', test: [/\b(?:security|cyber ?security|infosec|soc|penetration|vapt|appsec|devsecops)\b/], skills: ['Cybersecurity', 'Penetration Testing', 'Cloud Security', 'Networking', 'Linux', 'Python'], near: { devops: 0.4, backend: 0.25 } },
  { id: 'qa', label: 'QA / Test Engineer', test: [/\b(?:qa|sdet|quality assurance|test(?:ing)?|automation) (?:automation )?(?:engineer|analyst|lead|developer|specialist|architect)\b/, /\bsdet\b/, /\b(?:software )?tester\b/], skills: ['Test Automation', 'Selenium', 'Manual Testing', 'API Testing', 'Java', 'Python', 'CI/CD'], near: { sde: 0.45, backend: 0.4 } },
  { id: 'embedded', label: 'Embedded / Hardware Engineer', test: [/\b(?:embedded|firmware|vlsi|fpga|rtl|hardware|pcb|asic|physical design|design verification|electronics|iot|robotics)\b/], skills: ['Embedded Systems', 'C', 'C++', 'VLSI', 'PCB Design', 'IoT'], near: { electrical: 0.55, sde: 0.35 } },
  { id: 'mobile', label: 'Mobile Developer', test: [/\b(?:android|ios|flutter|react native|mobile|swift|kotlin)\b.*\b(?:developer|engineer|sde|architect|lead|intern)?\b/], skills: ['Android', 'iOS', 'Kotlin', 'Swift', 'Flutter', 'React Native', 'REST APIs'], near: { frontend: 0.5, sde: 0.55, fullstack: 0.4 } },
  { id: 'fullstack', label: 'Full Stack Developer', test: [/\bfull ?-?stack\b/, /\bme[ar]n stack\b/, /\bweb developer\b/], skills: ['JavaScript', 'React', 'Node.js', 'HTML', 'CSS', 'SQL', 'REST APIs', 'MongoDB', 'Git'], near: { frontend: 0.8, backend: 0.8, sde: 0.75, mobile: 0.4 } },
  { id: 'frontend', label: 'Frontend Developer', test: [/\b(?:front ?-?end|ui|react|angular|vue|javascript|next ?js)\b.*\b(?:developer|engineer|sde|architect|lead|intern)\b/], skills: ['JavaScript', 'TypeScript', 'React', 'HTML', 'CSS', 'Next.js', 'Git'], near: { fullstack: 0.8, sde: 0.55, mobile: 0.45, design: 0.35 } },
  { id: 'backend', label: 'Backend Developer', test: [/\b(?:back ?-?end|api|server ?side|java|python|node(?: ?js)?|golang|go|spring|django|php|laravel|ruby|dotnet|c|scala|microservices)\b.*\b(?:developer|engineer|sde|architect|lead|programmer|intern)\b/, /\b(?:developer|engineer|sde|architect|lead|programmer)\b.*\b(?:java|python|node(?: ?js)?|golang|spring|django|php|laravel|ruby|dotnet)\b/], skills: ['REST APIs', 'Microservices', 'SQL', 'Java', 'Python', 'Node.js', 'System Design', 'Docker', 'PostgreSQL'], near: { sde: 0.85, fullstack: 0.8, devops: 0.45, de: 0.5, ai: 0.35 } },
  { id: 'electrical', label: 'Electrical Engineer', test: [/\b(?:electrical|power systems?|power electronics|instrumentation|plc|scada|substation)\b/], skills: ['Power Systems', 'MATLAB', 'PLC & SCADA', 'CAD'], near: { embedded: 0.55, mechanical: 0.35 } },
  { id: 'mechanical', label: 'Mechanical / Civil Engineer', test: [/\b(?:mechanical|civil|structural|production|manufacturing|site) engineer\b/, /\b(?:cad|autocad) (?:designer|engineer|drafter)\b/], skills: ['CAD', 'Project Management'], near: { electrical: 0.35 } },
  { id: 'pm', label: 'Product Manager', test: [/\bproduct (?:manager|owner|lead|management|associate|specialist)\b/, /\b(?:apm|associate product)\b/, /\bhead of product\b/], skills: ['Product Management', 'Agile', 'Stakeholder Management', 'KPIs & Metrics', 'Data Analysis', 'A/B Testing'], near: { ba: 0.55, projectm: 0.55, da: 0.35 } },
  { id: 'projectm', label: 'Project / Program Manager', test: [/\b(?:project|program|programme|delivery|scrum|engineering) (?:manager|master|lead|coordinator)\b/], skills: ['Project Management', 'Agile', 'Stakeholder Management', 'Leadership'], near: { pm: 0.55, ba: 0.5 } },
  { id: 'ba', label: 'Business Analyst', test: [/\bbusiness (?:systems? )?analyst\b/, /\b(?:functional|requirements?|process|strategy) (?:analyst|consultant)\b/, /\bmanagement consultant\b/], skills: ['Business Analysis', 'SQL', 'Excel', 'Stakeholder Management', 'Agile', 'Data Analysis'], near: { da: 0.65, pm: 0.55, projectm: 0.5 } },
  { id: 'design', label: 'UI / UX Designer', test: [/\b(?:ui|ux|ui ux|product|visual|graphic|interaction|motion) (?:ui |ux )?design(?:er)?\b/, /\b(?:designer|video editor)\b/], skills: ['Figma', 'UI Design', 'UX Design', 'Graphic Design'], near: { frontend: 0.3 } },
  { id: 'marketing', label: 'Marketing', test: [/\b(?:marketing|seo|sem|growth|content|social media|brand|copywriter|content writer|performance marketing)\b/], skills: ['Digital Marketing', 'SEO', 'Content Writing', 'Social Media', 'Google Analytics', 'Email Marketing'], near: { sales: 0.4, da: 0.25 } },
  { id: 'sales', label: 'Sales & Support', test: [/\b(?:sales|business development|account (?:executive|manager)|inside sales|customer (?:success|support|service)|bde|bdm|pre ?sales|relationship manager)\b/], skills: ['Sales', 'CRM', 'Customer Support', 'Stakeholder Management'], near: { marketing: 0.4 } },
  { id: 'finance', label: 'Finance & Accounting', test: [/\b(?:account(?:ant|ing|s)|finance|financial|audit(?:or)?|tax|chartered|ca|treasury|credit analyst|investment|equity research|fp a)\b/], skills: ['Accounting', 'Excel', 'Financial Analysis', 'Taxation', 'Audit'], near: { da: 0.35, ba: 0.35 } },
  { id: 'ops', label: 'Operations & Admin', test: [/\b(?:operations|admin(?:istrative|istration)?|back ?office|data entry|office|executive assistant|supply chain|logistics|procurement|warehouse|store) (?:executive|assistant|associate|manager|operator|coordinator|specialist|officer|analyst|administrator|lead)\b/, /\bdata entry\b/], skills: ['Excel', 'Stakeholder Management', 'ERP'], near: { hr: 0.35, finance: 0.3, sales: 0.3 } },
  { id: 'hr', label: 'HR & Recruiting', test: [/\b(?:hr|human resources?|recruiter|recruitment|talent acquisition|people operations|payroll)\b/], skills: ['Recruitment', 'HR Operations', 'Stakeholder Management'], near: {} },
  { id: 'sde', label: 'Software Engineer', test: [/\b(?:software|sde|swe|programmer|systems? software|member of technical staff|mts)\b|\bapplications? (?:developer|engineer|architect|support)\b/, /\b(?:developer|engineer)\b/], skills: ['Data Structures & Algorithms', 'System Design', 'Java', 'Python', 'JavaScript', 'SQL', 'REST APIs', 'Git'], near: { backend: 0.85, fullstack: 0.75, frontend: 0.55, mobile: 0.5, ai: 0.4, ml: 0.35, de: 0.4, devops: 0.4, qa: 0.4 } },
];
const BY_ID = new Map(ROLES.map((r) => [r.id, r]));
export const roleInfo = (id) => BY_ID.get(id) || null;
export const roleLabel = (id) => (BY_ID.get(id) || { label: 'Other' }).label;

const titleNorm = (t) => norm(String(t || '').replace(/\.net\b/gi, ' dotnet ').replace(/\bc\+\+|\bc#/gi, ' c ').replace(/\bnode\.js\b/gi, ' nodejs ').replace(/\([^)]*\)/g, (m) => ` ${m.slice(1, -1)} `));

/** Role family of a job title, or null when it isn't recognised. */
export function roleOf(title) {
  const t = titleNorm(title);
  if (!t) return null;
  // "AI Engineer Trainer – Sales": the head of the title decides before the tail does.
  const head = titleNorm(String(title).split(/\s[-–—|,@]\s|\s\bat\b\s/i)[0]);
  for (const s of head && head !== t ? [head, t] : [t]) for (const r of ROLES) if (r.id !== 'sde' && r.test.some((re) => re.test(s))) return r.id;
  return BY_ID.get('sde').test.some((re) => re.test(t)) ? 'sde' : null;
}

/** 0–1 closeness of two role families. */
export function roleCloseness(a, b) {
  if (!a || !b) return 0.3;
  if (a === b) return 1;
  return Math.max((BY_ID.get(a) || { near: {} }).near[b] || 0, (BY_ID.get(b) || { near: {} }).near[a] || 0);
}

/** Closeness of a job title to something the person does or wants (title text and role family together). */
export function titleCloseness(title, other) {
  const fam = roleCloseness(roleOf(title), roleOf(other));
  const same = overlap(dropLevel(title), dropLevel(other));
  return Math.max(fam, same >= 0.99 ? 1 : same * 0.8);
}

const LEVEL = /\b(?:senior|sr|junior|jr|lead|principal|staff|associate|intern(?:ship)?|trainee|fresher|entry level|mid level|head|i{1,3}|iv|[1-5]|l[1-7]|remote|hybrid|onsite|contract|full time|part time|urgent|hiring|immediate joiners?)\b/g;
export const dropLevel = (t) => titleNorm(t).replace(LEVEL, ' ').replace(/\s+/g, ' ').trim();

/** { id, label, min, max }: the years of experience a title usually implies. */
export function seniorityOf(title) {
  const t = titleNorm(title);
  const is = (re) => re.test(t);
  if (is(/\b(?:interns?|internships?|trainee|apprentice)\b/)) return { id: 'intern', label: 'Intern', min: 0, max: 1 };
  if (is(/\b(?:fresher|graduate|entry level|campus)\b/)) return { id: 'entry', label: 'Entry level', min: 0, max: 1.5 };
  if (is(/\b(?:junior|jr|associate (?:software|data|ai|ml|engineer|developer|analyst|consultant)|sde ?1|sde i|engineer i|analyst i|l3)\b/)) return { id: 'junior', label: 'Junior', min: 0, max: 3 };
  if (is(/\b(?:director|vp|vice president|chief|cto|head of)\b/)) return { id: 'director', label: 'Director', min: 12, max: 30 };
  if (is(/\b(?:principal|distinguished|staff|architect)\b/)) return { id: 'staff', label: 'Staff / Principal', min: 8, max: 20 };
  if (is(/\b(?:manager)\b/) && !is(/\b(?:product|account|relationship|social media|community|project|program) manager\b/)) return { id: 'manager', label: 'Manager', min: 7, max: 18 };
  if (is(/\b(?:lead|tech lead|team lead)\b/)) return { id: 'lead', label: 'Lead', min: 6, max: 14 };
  if (is(/\b(?:senior|sr|sde ?3|sde iii|engineer iii|l5)\b/)) return { id: 'senior', label: 'Senior', min: 4.5, max: 10 };
  if (is(/\b(?:sde ?2|sde ii|engineer ii|analyst ii|l4)\b/)) return { id: 'mid', label: 'Mid level', min: 2, max: 6 };
  return { id: '', label: '', min: null, max: null };
}
