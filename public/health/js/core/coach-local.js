// Offline Health coach: intent detection + balanced answers without an LLM key.
import { eatingPatternInfo } from './nutrition.js';

export const HEALTH_PROMPTS = [
  'Pros and cons of eating one meal a day for me',
  'How do I close my protein gap today?',
  'What should I train today?',
  'Why is my weight plateauing?',
];

export function detectHealthIntent(q = '') {
  const s = String(q).toLowerCase();
  if (/omad|one meal|two meal|16:8|eating pattern|fasting|meals per day/.test(s)) return 'pattern';
  if (/protein|gap|vegetarian|paneer|whey/.test(s)) return 'protein';
  if (/train|workout|gym|squat|bench|stall|deload/.test(s)) return 'training';
  if (/weight|plateau|scale|tdee|calorie/.test(s)) return 'weight';
  if (/med|medicine|pill|dose|refill/.test(s)) return 'meds';
  if (/sleep|step|water|activity/.test(s)) return 'activity';
  return 'general';
}

export function localHealthAnswer(q = '', ctx = {}) {
  const intent = detectHealthIntent(q);
  const profile = ctx.profile || {};
  if (intent === 'pattern') {
    const n = /one meal|omad/.test(q.toLowerCase()) ? 1 : /two meal|16:8/.test(q.toLowerCase()) ? 2 : profile.meals_per_day || 3;
    const info = eatingPatternInfo(n, profile);
    return [
      `**${info.title}**`,
      `Pros:\n- ${info.pros.join('\n- ')}`,
      `Cons:\n- ${info.cons.join('\n- ')}`,
      info.forYou.length ? `For you:\n- ${info.forYou.join('\n- ')}` : '',
    ].filter(Boolean).join('\n\n');
  }
  if (intent === 'protein') {
    const gap = Math.max(0, (ctx.targets?.protein || 100) - (ctx.todayFood?.p || 0));
    return gap > 0
      ? `You have **${Math.round(gap)} g** of protein left today. Easy vegetarian options: 1 scoop whey (~25 g), 150 g hung curd (~14 g), or 40 g boiled soy chunks (~21 g).`
      : `You've hit your protein target for today (${ctx.todayFood?.p || 0} g).`;
  }
  if (intent === 'training') {
    return ctx.suggestedSession
      ? `Today's suggested session: **${ctx.suggestedSession.label}** (${ctx.suggestedSession.exercises.map((e) => e.name).join(', ')}).`
      : 'Log your sets on the Train page to get double-progression advice.';
  }
  if (intent === 'weight') {
    return ctx.weight?.plateau
      ? 'Your 14-day trend is flat. Check weekly average calories, steps, and sleep before cutting further.'
      : `Current trend: **${ctx.weight?.trend ?? '—'} kg**. Keep logging morning weigh-ins for a clean 7-day average.`;
  }
  if (intent === 'meds') {
    return 'Check the Medicines tab for today’s Taken/Skip timeline, adherence, and refill alerts.';
  }
  return 'Ask me about your eating pattern (1–6 meals), protein gap, today’s workout, weight trend, or medicines.';
}
