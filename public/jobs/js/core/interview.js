// Interview preparation from your own résumé and the job post: questions about every number you claim, the skills they
// asked for, and the gaps they will notice — each with a hint on how to answer. No AI needed. Pure.
import { arr, cut, listOf } from './text.js';
import { roleOf } from './roles.js';
import { relatedSkills } from './skills.js';

const ROLE_QUESTIONS = {
  ai: [['How do you decide between prompting, RAG and fine-tuning?', 'Compare cost, how fresh the knowledge must be, data you have, and latency. Give one example of each.'], ['How do you know an LLM feature is good enough to ship?', 'Evaluation set, metrics (faithfulness, relevancy), human review, and what you monitor after launch.'], ['How do you stop an agent from doing something harmful or expensive?', 'Tool permissions, step limits, validation, human approval, logging.']],
  ml: [['Your model is great offline and poor in production. What do you check?', 'Data drift, leakage, feature differences, label delay, serving bugs — in that order.'], ['How do you choose the metric?', 'Start from the cost of a false positive and a false negative for the business.'], ['Walk me through deploying and monitoring a model.', 'Packaging, rollout, drift and performance alerts, retraining, rollback.']],
  ds: [['A key metric dropped 10% yesterday. What do you do?', 'Check tracking first, then segment by platform, region and user type, then form hypotheses.'], ['How do you design an A/B test?', 'Hypothesis, primary metric, sample size, duration, guardrails, what you do if it’s flat.'], ['Explain a model to a non-technical manager.', 'Use one of your projects: what it predicts, how sure it is, what decision changes.']],
  de: [['How do you make a pipeline safe to re-run?', 'Idempotent writes, partition overwrite, dedupe keys, checkpoints.'], ['Data arrives late. How do you handle it?', 'Watermarks, reprocessing windows, and what consumers see meanwhile.'], ['How would you model this company’s orders?', 'Ask the questions first; grain, facts and dimensions, slowly changing dimensions.']],
  da: [['Write a query for the second-highest salary per department.', 'Window function: DENSE_RANK over partition; mention ties and nulls.'], ['How do you check a dashboard number is right?', 'Reconcile with the source, test edge cases, compare with a known total.'], ['Tell me about an insight that changed a decision.', 'Situation, what you found, what they did, the result.']],
  backend: [['Design an API for one of our features.', 'Resources, errors, pagination, idempotency, versioning, auth.'], ['An endpoint got slow last week. How do you find out why?', 'Traces and metrics first, then queries, locks, downstream calls, deploys.'], ['How do you avoid processing the same message twice?', 'Idempotency keys, unique constraints, exactly-once myths.']],
  frontend: [['A page feels slow. Where do you start?', 'Measure (LCP, INP), then bundle size, images, re-renders, network waterfalls.'], ['How do you manage state in a large React app?', 'Local first, server state separately, when a global store is worth it.'], ['How do you make a component accessible?', 'Semantics, keyboard, focus, contrast, screen-reader test.']],
  devops: [['Tell me about an incident you handled.', 'Detection, mitigation first, root cause, what you changed so it can’t happen again.'], ['How do you roll out a risky change?', 'Canary, feature flags, metrics to watch, automatic rollback.'], ['How do you keep secrets and access under control?', 'Least privilege, rotation, short-lived credentials, audit.']],
  qa: [['What would you automate first, and what never?', 'Stable, high-risk, repeated flows first; exploratory and fast-changing UI last.'], ['How do you deal with flaky tests?', 'Quarantine, find the cause (waits, data, order), fix or delete.']],
  pm: [['How do you decide what not to build?', 'Goal, evidence, effort, opportunity cost — with one real example.'], ['Tell me about a launch that didn’t work.', 'What you expected, what happened, what you changed.']],
  sde: [['Design a system you use every day.', 'Requirements, rough numbers, data model, APIs, bottlenecks, trade-offs.'], ['Tell me about a hard bug.', 'How you narrowed it down matters more than the fix.'], ['How do you review someone else’s code?', 'Correctness, tests, readability, tone.']],
};

// Numbers with their unit ("62%", "9,000 monthly tickets", "380 ms"); team sizes aren't something you measured.
const metricBits = (t) => (t.match(/(?:[₹$€£]\s?)?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|x\b|k\b|m\b|lakhs?\b|crores?\b|[KMGT]B\b|ms\b)|\+)?(?:\s(?:(?:monthly|daily|weekly|concurrent|active)\s)?(?:hours?|users?|records?|days?|minutes?|requests?|tickets?|tables?|questions?|orders?|customers?|analysts?|people|engineers?|interns?|members?|teams?))?/gi) || [])
  .map((x) => x.trim()).filter((x) => !/^(?:19|20)\d{2}$/.test(x) && !/\b(?:engineers?|interns?|members?|people|teams?)$/i.test(x) && !/^\d$/.test(x));

/**
 * → { claims: [{ q, hint, from }], skills: [{ q, hint }], gaps: [{ q, hint }], role: [{ q, hint }], ask: [text] }
 */
export function prepFor({ job, resume, match }) {
  const parsed = resume && resume.parsed;
  const must = new Set(arr(job.skills && job.skills.must));
  const claims = arr(parsed && parsed.bullets).filter((b) => b.metric && metricBits(b.text).length)
    .map((b) => ({ b, n: b.skills.filter((s) => must.has(s)).length })).sort((a, b) => b.n - a.n).slice(0, 5)
    .map(({ b }) => {
      const rank = (x) => (/%|x$/.test(x) ? 0 : /[a-z₹$]/i.test(x) ? 1 : 2);
      const nums = metricBits(b.text).sort((x, y) => rank(x) - rank(y)).slice(0, 2);
      return { q: `“${cut(b.text, 130)}” — how did you measure ${listOf(nums, 2)}?`, hint: 'Say what was measured before and after, over what period, on how much data, and your own part in it.', from: b.text };
    });
  const used = new Set(arr(parsed && parsed.skills).filter((s) => s.used).map((s) => s.label));
  const skills = arr(match && match.have).slice(0, 5).map((s) => {
    const b = parsed.bullets.find((x) => x.skills.includes(s));
    return { q: `Tell me about your work with ${s}.`, hint: b ? `Use: “${cut(b.text, 120)}”. Add one decision you made and one thing that went wrong.` : used.has(s) ? 'Pick one project: the problem, your choice, the result.' : 'It’s only listed in your skills, with no project behind it — prepare a real example or expect a follow-up.' };
  });
  const gaps = [
    ...arr(match && match.missing).slice(0, 3).map((s) => { const near = relatedSkills(s).find((r) => used.has(r)); return { q: `We use ${s}. Have you worked with it?`, hint: near ? `Be direct: not in production, but you’ve used ${near}, and say what carries over and how you’d ramp up.` : 'Be direct that you haven’t, then show how fast you picked up something similar.' }; }),
    ...(match && match.gap > 0 && match.years ? [{ q: `We’re looking for ${match.years.min}+ years. Why should we consider you?`, hint: 'Answer with scope and results, not years: what you owned end to end and the outcome.' }] : []),
  ];
  const role = (ROLE_QUESTIONS[roleOf(job.title)] || ROLE_QUESTIONS.sde).map(([q, hint]) => ({ q, hint }));
  const ask = [
    'What would success look like in the first three months?', `What is the hardest problem the team${job.company ? ` at ${job.company}` : ''} is working on right now?`, 'How does the team decide what to build next?',
    must.has('LLMs') || must.has('Machine Learning') ? 'How do you evaluate models before and after release?' : 'How do code reviews and releases work here?', 'What happens after this round, and when should I expect to hear back?',
  ];
  return { claims, skills, gaps, role, ask };
}
