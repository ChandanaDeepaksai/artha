// Offline Health coach: answers common questions from the summary the app builds (see ../coach.js) whenever the online
// AI isn't available. Pure, deterministic and Node-safe. General wellness guidance — never a diagnosis or medical advice.

const fmtN = (v, unit = '') => (v == null || !Number.isFinite(Number(v)) ? '—' : `${new Intl.NumberFormat('en-IN').format(Math.round(Number(v)))}${unit}`);
const fmtKg = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v) * 10) / 10} kg`);
const signedKg = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Number(v) > 0 ? '+' : Number(v) < 0 ? '−' : ''}${Math.abs(Math.round(Number(v) * 10) / 10)} kg`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const fmtDay = (d) => (/^\d{4}-\d{2}-\d{2}/.test(String(d || '')) ? `${Number(d.slice(8, 10))} ${MONTHS[Number(d.slice(5, 7)) - 1]} ${d.slice(0, 4)}` : String(d || ''));
const txt = (x) => (x == null ? '' : typeof x === 'string' ? x : x.message || x.text || x.note || x.name || '');
const list = (arr, n = 6) => (Array.isArray(arr) ? arr.map(txt).filter(Boolean).slice(0, n) : []);
const MEDICAL = '_General guidance, not medical advice — check with your doctor if you have a medical condition or take regular medicines._';
/** 'Today is a veg day for you (Tuesday), so …' when today is one of a non-vegetarian's no-non-veg days (ctx.vegDayToday), else ''. */
function vegDayLine(ctx, so) {
  const v = ctx.vegDayToday;
  if (!v) return '';
  return `Today is a veg day for you${v.weekday ? ` (${v.weekday})` : ''}, so ${so}${v.eggs ? ' — eggs are fine' : ''}.`;
}

export const PATTERN_KEYS = { 1: 'omad', 2: 'two', 3: 'three', 4: 'three_snacks', 5: 'small_frequent', 6: 'small_frequent' };
const PATTERN_TITLES = { omad: 'One meal a day', two: 'Two meals a day (16:8)', three: 'Three meals a day', three_snacks: 'Three meals and snacks', small_frequent: '5–6 small meals' };

// Short, balanced fallback when the planner's detailed notes aren't available.
const FALLBACK = {
  omad: {
    summary: 'All of the day’s food in one sitting, usually inside a 1–2 hour window.',
    pros: ['Simple — one meal to plan and cook', 'Easy to stay under your calories on busy days', 'Some people feel more focused without frequent meals'],
    cons: ['Hard to eat enough protein, fibre and vegetables in one sitting', 'Hunger, low energy or overeating later are common at first', 'Not better for fat loss than other patterns when calories are the same'],
    tips: ['Build the meal around protein first, then vegetables, then carbs', 'Drink water through the day', 'If you lift, eat within a few hours after training'],
  },
  two: {
    summary: 'Two meals inside an 8-hour window (for example 12:00–20:00), fasting the other 16 hours.',
    pros: ['Fewer meals to plan, with room for two proper plates', 'Helps some people stop late-night snacking', 'Easier to reach protein than with one meal'],
    cons: ['Weight loss is similar to normal eating at the same calories', 'Morning hunger for the first week or two', 'Can clash with medicines that need food'],
    tips: ['Put 40–60 g of protein in each meal', 'Keep the window regular each day', 'Black coffee, tea and water are fine while fasting'],
  },
  three: {
    summary: 'Breakfast, lunch and dinner — the classic pattern.',
    pros: ['Easy to spread protein (about 0.4 g/kg per meal)', 'Fits family meals and most medicine timings', 'Steady energy for work and training'],
    cons: ['More cooking and planning than fewer meals', 'Easy to add extra snacks without noticing', 'Needs portions in check to stay in a calorie deficit'],
    tips: ['Protein in every meal', 'Keep dinner 2–3 hours before bed', 'Plan snacks instead of grazing'],
  },
  three_snacks: {
    summary: 'Three meals plus one or two planned snacks.',
    pros: ['Hunger stays low between meals', 'Snacks make it easy to close a protein gap', 'Good for long training days'],
    cons: ['Snacks can push calories up quickly', 'Needs planning so snacks stay protein-rich', 'More eating occasions to log'],
    tips: ['Make snacks protein-first (curd, eggs, chana, whey)', 'Keep snack portions fixed', 'Skip the snack on rest days if you’re not hungry'],
  },
  small_frequent: {
    summary: 'Five or six small meals every 2–3 hours.',
    pros: ['Small portions are easier on a sensitive stomach', 'Useful when you need lots of calories (gaining) or have a small appetite', 'Many chances to get protein in'],
    cons: ['No extra metabolism boost — total calories are what count', 'Lots of preparing and eating through the day', 'Easy to overeat if portions creep up'],
    tips: ['Pre-pack portions', 'Each mini-meal: some protein + some fibre', 'Stop eating 2 hours before sleep'],
  },
};

/** Which eating pattern a question is about: 1–5 meals, or null. */
export function askedMeals(q) {
  const s = String(q || '').toLowerCase();
  if (/\b(omad|one meal|1 meal|single meal|once a day|one time a day|1 time a day)\b/.test(s)) return 1;
  if (/\b(16[:/ ]?8|two meals|2 meals|twice a day|intermittent fasting|skip(ping)? breakfast)\b/.test(s)) return 2;
  if (/\b(5|6|five|six) (small )?meals|small (and )?frequent|frequent small|small meals\b/.test(s)) return 5;
  if (/\b(three|3) meals (and|\+|with) snacks?|\b(4|four) meals\b/.test(s)) return 4;
  if (/\b(three|3) meals\b/.test(s)) return 3;
  return null;
}

function intentOf(q) {
  const s = String(q || '').toLowerCase();
  if (askedMeals(s) || /fasting|meals? a day|how many (times|meals)|eating window|meal frequency|eating pattern/.test(s)) return 'pattern';
  if (/medicin|medication|tablet|pill|\bdoses?\b|capsule|syrup|thyrox|metformin|vitamin|\bb12\b|insulin/.test(s)) return 'meds';
  if (/pros and cons|pros & cons|advantages|disadvantages/.test(s)) return 'pattern';
  // "What can I make with eggs, onion and bread?" is about a meal from what's at home, not about protein numbers.
  if (/what (can|could|should) i (make|cook)|(make|cook) with\b|in my (kitchen|fridge)/.test(s)) return 'meal';
  if (/protein|whey|paneer|egg/.test(s)) return 'protein';
  if (/calori|kcal|how much (should|can) i eat|deficit|surplus|tdee|maintenance/.test(s)) return 'calories';
  if (/breakfast|lunch|dinner|snack|what (should|can|to) (i )?eat|meal|diet|recipe|cook|hungry/.test(s)) return 'meal';
  if (/weight|weigh|losing|lose|fat loss|plateau|stuck|gain|bmi|scale|kg\b/.test(s)) return 'weight';
  if (/train|workout|exercise|gym|sets?\b|reps?\b|lift|muscle|split|bench|squat|deadlift|progress/.test(s)) return 'train';
  if (/sleep|steps?\b|walk|water|hydrat|heart rate|resting/.test(s)) return 'activity';
  return 'summary';
}

function patternAnswer(q, ctx, deps) {
  const p = ctx.profile || {};
  const current = Math.max(1, Math.min(6, Number(p.mealsPerDay) || 3));
  const asked = askedMeals(q) || current;
  const key = PATTERN_KEYS[asked] || 'three';
  let info = null;
  if (deps && typeof deps.patternInfo === 'function') { try { info = deps.patternInfo(asked); } catch { info = null; } }
  if (!info && ctx.eatingPattern && ctx.eatingPattern.key === key) info = ctx.eatingPattern;
  const fb = FALLBACK[key];
  const title = (info && info.title) || PATTERN_TITLES[key];
  const pros = list(info && info.pros).length ? list(info.pros) : fb.pros;
  const cons = list(info && info.cons).length ? list(info.cons) : fb.cons;
  const tips = list(info && info.tips, 4).length ? list(info.tips, 4) : fb.tips;
  const personal = [...list(info && info.cautions, 5)];
  const t = ctx.targets || {};
  const protT = t.protein && (t.protein.target || t.protein.min);
  if (protT) {
    const perMeal = Math.round(protT / asked);
    personal.push(asked === 1
      ? `Protein: your target is about ${fmtN(protT, ' g')} a day — all of it in one meal is a lot to eat at once, and muscle building works best when protein is spread out. Make the meal protein-first (dal + paneer/chicken/eggs + curd) and aim for at least your minimum of ${fmtN(t.protein.min, ' g')}.`
      : `Protein: about ${fmtN(perMeal, ' g')} per meal reaches your ${fmtN(protT, ' g')} target${perMeal > 60 ? ' — that’s a big portion, so add a protein-rich side to each meal' : ''}.`);
  }
  for (const w of list(ctx.timingWarnings, 3)) personal.push(`Medicines: ${w}`);
  const cond = String(p.conditions || '').toLowerCase();
  if (asked <= 2 && /diab|sugar|insulin|pregnan|eating disorder|kidney|ulcer|acidity|gerd|low bp|hypotension/.test(cond)) {
    personal.push('Because of your health condition, talk to your doctor before you start fasting or move to fewer meals.');
  }
  if (asked <= 2 && Number(p.trainingDays) >= 4) personal.push(`You train ${p.trainingDays} days a week — keep a meal within a few hours after your workout so recovery doesn’t suffer.`);
  const lines = [
    `### ${title} — pros and cons for you`,
    (info && info.summary) || fb.summary,
    '',
    '**Pros**',
    ...pros.map((x) => `- ${x}`),
    '',
    '**Cons**',
    ...cons.map((x) => `- ${x}`),
  ];
  if (personal.length) lines.push('', '**For you**', ...personal.map((x) => `- ${x}`));
  lines.push('', '**Tips**', ...tips.map((x) => `- ${x}`));
  lines.push('', asked === current
    ? `This is your current pattern — your diet plan already suggests ${asked === 1 ? 'one complete meal' : `${asked} meals`} a day.`
    : `You’re on ${current === 1 ? 'one meal' : `${current} meals`} a day now. To switch, open **Profile & goals → How many times do you eat** — the diet plan will then suggest ${asked === 1 ? 'one complete meal' : `${asked} meals`}.`);
  lines.push('', 'For weight loss, the total calories and protein across the day matter much more than how many times you eat.', '', MEDICAL);
  return lines.join('\n');
}

function proteinAnswer(ctx) {
  const t = ctx.targets || {};
  const pr = t.protein || {};
  const eaten = (ctx.eaten && ctx.eaten.protein) || 0;
  if (!pr.target && !pr.min) return 'Finish your profile (age, height, weight and goal) and I’ll work out your protein numbers.';
  const meals = Math.max(1, Number((ctx.profile || {}).mealsPerDay) || 3);
  const gap = Math.max(0, Math.round((pr.target || pr.min) - eaten));
  const toMin = Math.max(0, Math.round((pr.min || 0) - eaten));
  const lines = [
    '### Your protein',
    `- **Minimum:** ${fmtN(pr.min, ' g')} a day — the ICMR-NIN recommended amount for adults (0.83 g per kg).`,
    `- **Your target:** ${fmtN(pr.target, ' g')} a day — higher because you ${Number((ctx.profile || {}).trainingDays) ? 'train' : 'want to keep muscle'}${(ctx.profile || {}).goal === 'lose' ? ' and you’re losing fat' : ''}.`,
    `- **Today so far:** ${fmtN(eaten, ' g')}${gap ? ` → **${fmtN(gap, ' g')} to go**${toMin ? ` (${fmtN(toMin, ' g')} to your minimum)` : ''}` : ' — target reached'}.`,
    meals > 1 ? `Spread over ${meals} meals that’s about ${fmtN((pr.target || pr.min) / meals, ' g')} per meal.` : 'With one meal a day, make that meal protein-first.',
  ];
  const ideas = (ctx.proteinIdeas || []).slice(0, 4);
  if (gap && ideas.length) {
    const veg = vegDayLine(ctx, 'these are all vegetarian');
    lines.push('', '**Easy ways to close today’s gap**', ...(veg ? [veg] : []), ...ideas.map((i) => `- ${i.label || i.name} — ${fmtN(i.protein, ' g')} protein, ${fmtN(i.kcal, ' kcal')}`));
  }
  return lines.join('\n');
}

function caloriesAnswer(ctx) {
  const t = ctx.targets || {};
  if (!t.kcal) return 'Finish your profile (age, height, weight, activity and goal) and I’ll work out your calories.';
  const eaten = (ctx.eaten && ctx.eaten.kcal) || 0;
  const left = Math.round(t.kcal - eaten);
  const lines = [
    '### Your calories',
    `- **Daily target:** ${fmtN(t.kcal, ' kcal')}${t.tdee ? ` (you burn about ${fmtN(t.tdee, ' kcal')} a day)` : ''}.`,
    `- **Today:** ${fmtN(eaten, ' kcal')} eaten → ${left >= 0 ? `**${fmtN(left, ' kcal')} left**` : `**${fmtN(-left, ' kcal')} over**`}.`,
  ];
  if (ctx.adaptiveTdee && ctx.adaptiveTdee.tdee) lines.push(`- From your own weigh-ins and food log, you really burn about **${fmtN(ctx.adaptiveTdee.tdee, ' kcal')}** a day (${ctx.adaptiveTdee.confidence || 'medium'} confidence).`);
  for (const e of list(t.explain, 3)) lines.push(`- ${e}`);
  return lines.join('\n');
}

function mealAnswer(q, ctx) {
  const s = String(q || '').toLowerCase();
  const slot = /breakfast/.test(s) ? 'breakfast' : /lunch/.test(s) ? 'lunch' : /dinner|tonight/.test(s) ? 'dinner' : /snack/.test(s) ? 'snack' : null;
  const t = ctx.targets || {};
  const eaten = ctx.eaten || {};
  const leftK = t.kcal ? Math.round(t.kcal - (eaten.kcal || 0)) : null;
  const leftP = t.protein ? Math.round((t.protein.target || t.protein.min || 0) - (eaten.protein || 0)) : null;
  const meals = (ctx.plan && ctx.plan.meals) || [];
  const now = ctx.now || '12:00';
  const pick = (slot && meals.find((m) => m.slot === slot)) || meals.find((m) => !m.eaten && String(m.time || '') >= now) || meals[0];
  const lines = [];
  const veg = vegDayLine(ctx, pick ? 'today’s plan is vegetarian' : 'keep today’s meals vegetarian');
  if (pick) {
    lines.push(`### ${pick.label || 'Next meal'}${pick.time ? ` · ${pick.time}` : ''}`, `**${pick.name}**${pick.portion ? ` — ${pick.portion}` : ''}${pick.kcal ? ` (${fmtN(pick.kcal, ' kcal')}, ${fmtN(pick.protein, ' g')} protein)` : ''}`);
    if (pick.items && pick.items.length > 1) lines.push(...pick.items.map((i) => `- ${txt(i)}`));
    if (veg) lines.push(veg);
    lines.push('Don’t have something? Open **Diet plan → I don’t have these** and tell me what’s in your kitchen.');
  } else {
    lines.push('### What to eat', 'Open **Diet plan** — it plans your meals around your goal, your taste and what’s in your kitchen.');
    if (veg) lines.push(veg);
  }
  if (leftK != null) lines.push('', `You have about **${fmtN(Math.max(0, leftK), ' kcal')}** and **${fmtN(Math.max(0, leftP), ' g')} protein** left for today.`);
  const ideas = (ctx.proteinIdeas || []).slice(0, 3);
  if (leftP > 15 && ideas.length) lines.push('Protein-rich add-ons:', ...ideas.map((i) => `- ${i.label || i.name} — ${fmtN(i.protein, ' g')} protein`));
  return lines.join('\n');
}

function weightAnswer(ctx) {
  const w = ctx.weight || {};
  const p = ctx.profile || {};
  if (w.latest == null && w.trend == null) return 'Add a few weigh-ins (Weight & body → Add weight) and I’ll show your real trend — daily weight jumps around by 0.5–1 kg from water and food, so the trend matters more than any single day.';
  const lines = [
    '### Your weight',
    `- **Latest:** ${fmtKg(w.latest)} · **trend:** ${fmtKg(w.trend)}${w.bmi ? ` · BMI ${Math.round(w.bmi * 10) / 10}` : ''}`,
    `- **Last 7 days:** ${signedKg(w.change7)} · **last 30 days:** ${signedKg(w.change30)}`,
  ];
  if (w.ratePerWeek != null) lines.push(`- **Pace:** ${signedKg(w.ratePerWeek)} per week${p.ratePerWeek ? ` (your goal: ${p.goal === 'gain' ? '+' : '−'}${p.ratePerWeek} kg/week)` : ''}`);
  if (w.projection && w.projection.date && p.goalKg) lines.push(`- At this pace you’d reach **${fmtKg(p.goalKg)}** around **${fmtDay(w.projection.date)}**${w.projection.weeks ? ` (~${Math.round(w.projection.weeks)} weeks)` : ''}.`);
  // Pace is negative when losing: compare its size with ~1% of your weight a week (the guide the Weight page uses too).
  const rate = w.ratePerWeek == null ? null : Number(w.ratePerWeek);
  const kg = Number(w.trend) || Number(w.latest) || 0;
  if (w.plateau) {
    lines.push('', '**Looks like a plateau.** Things that usually help:', '- Weigh and log everything for a week (oil and snacks add up fast)', '- Add 2,000 steps a day', '- Sleep 7–8 hours', '- If it lasts 3+ weeks, eat about 100–150 kcal less');
  } else if (p.goal === 'lose' && rate != null && rate < 0 && kg > 0 && -rate > kg * 0.01) {
    lines.push('', 'You’re losing faster than about 1% of your weight a week — eat a little more so you keep muscle and energy.');
  } else if (p.goal === 'lose' && rate != null && rate <= -0.1) {
    lines.push('', 'You’re on track — keep protein high and training steady.');
  } else if (p.goal === 'lose' && rate != null && rate >= 0.1) {
    lines.push('', 'Your trend is going up while your goal is to lose — log everything for a week (oil, snacks and drinks add up) and add a daily walk.');
  } else if (p.goal === 'gain' && rate != null && rate > 0.5) {
    lines.push('', 'You’re gaining faster than about 0.5 kg a week — a smaller surplus adds more muscle and less fat.');
  }
  if (ctx.adaptiveTdee && ctx.adaptiveTdee.tdee) lines.push('', `Based on your weigh-ins and food log you burn about **${fmtN(ctx.adaptiveTdee.tdee, ' kcal')}** a day.`);
  return lines.join('\n');
}

function trainAnswer(q, ctx) {
  const tr = ctx.training || {};
  const sug = tr.suggestion;
  const lines = [];
  const analyse = /analy|how (am|is)|progress|review|stall|pr\b|record/.test(String(q || '').toLowerCase());
  if (!analyse && sug && sug.title) {
    lines.push(`### ${tr.workedOutToday ? 'Next session' : 'Today'}: ${sug.title}`);
    if (sug.reason) lines.push(sug.reason);
    for (const e of (sug.exercises || []).slice(0, 8)) lines.push(`- **${e.name}** — ${e.sets || 3} × ${e.reps || '8–12'}${e.kg ? ` @ ${e.kg} kg` : ''}`);
    lines.push('', 'After the session, tell me what you did — e.g. “bench 4x8 70kg, rows 3x10 55kg” in **Workouts → Log a workout**.');
  } else {
    lines.push('### Your training');
  }
  if (tr.sessionsThisWeek != null) lines.push(`- **This week:** ${tr.sessionsThisWeek} session${tr.sessionsThisWeek === 1 ? '' : 's'}${(ctx.profile || {}).trainingDays ? ` of ${(ctx.profile || {}).trainingDays} planned` : ''}${tr.streakWeeks ? ` · ${tr.streakWeeks}-week streak` : ''}`);
  for (const pr of list(tr.prs, 3)) lines.push(`- 🏆 ${pr}`);
  for (const st of list(tr.stalls, 3)) lines.push(`- ⚠️ ${st}`);
  for (const nt of list(tr.notes, 3)) lines.push(`- ${nt}`);
  if (lines.length === 1) lines.push('Log a few workouts and I’ll analyse your volume, progress and balance.');
  return lines.join('\n');
}

function medsAnswer(q, ctx) {
  const today = ctx.medsToday || [];
  const meds = ctx.meds || [];
  if (!meds.length && !today.length) return 'You haven’t added any medicines. Open **Medicines → Add medicine** and I’ll remind you at the right time.';
  const word = { taken: 'taken ✓', skipped: 'skipped', missed: 'missed', due: 'due now', upcoming: 'later today' };
  const lines = ['### Medicines today'];
  if (today.length) for (const d of today) lines.push(`- **${d.time}** ${d.name}${d.dose ? ` (${d.dose})` : ''} — ${word[d.status] || d.status}`);
  else lines.push('- Nothing scheduled today.');
  const adh = meds.filter((m) => m.adherence30 != null);
  if (adh.length) lines.push('', `**Last 30 days:** ${adh.map((m) => `${m.name} ${m.adherence30}%`).join(' · ')}`);
  const refill = meds.filter((m) => m.refill && m.refill.needsRefill);
  if (refill.length) lines.push(`**Refill soon:** ${refill.map((m) => `${m.name}${m.refill.daysLeft != null ? ` (${m.refill.daysLeft} days left)` : ''}`).join(', ')}`);
  for (const w of list(ctx.timingWarnings, 3)) lines.push(`- ${w}`);
  if (/miss|forgot|late|double/.test(String(q || '').toLowerCase())) {
    lines.push('', 'If you missed a dose, follow the advice on the medicine’s leaflet or ask your pharmacist — don’t take a double dose to make up for it unless they tell you to.');
  }
  lines.push('', MEDICAL);
  return lines.join('\n');
}

function activityAnswer(ctx) {
  const days = (ctx.last7 || []).filter(Boolean);
  const avg = (k) => { const v = days.map((d) => Number(d[k])).filter((x) => x > 0); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const steps = avg('steps');
  const sleep = avg('sleepMin');
  const p = ctx.profile || {};
  const d = ctx.day || {};
  const lines = ['### Steps, sleep & water'];
  lines.push(`- **Steps:** ${fmtN(d.steps)} today · ${fmtN(steps)} a day on average this week (goal ${fmtN(p.stepsGoal || 8000)})`);
  if (sleep) lines.push(`- **Sleep:** ${Math.floor(sleep / 60)} h ${String(Math.round(sleep % 60)).padStart(2, '0')} min a night on average (goal ${p.sleepGoalH || 8} h)`);
  if (ctx.targets && ctx.targets.waterMl) lines.push(`- **Water:** ${fmtN(d.waterMl || 0, ' ml')} of ${fmtN(ctx.targets.waterMl, ' ml')} today`);
  if (d.restingHr) lines.push(`- **Resting heart rate:** ${d.restingHr} bpm`);
  if (sleep && sleep < 420) lines.push('', 'Short sleep makes hunger and cravings stronger — a regular bedtime is one of the easiest wins for fat loss.');
  if (steps && steps < (p.stepsGoal || 8000)) lines.push('A 15-minute walk after dinner adds about 1,500–2,000 steps and helps blood sugar after the meal.');
  return lines.join('\n');
}

function summaryAnswer(ctx) {
  const t = ctx.targets || {};
  const e = ctx.eaten || {};
  const tr = ctx.training || {};
  const meds = ctx.medsToday || [];
  const lines = ['### Today so far'];
  if (t.kcal) lines.push(`- **Food:** ${fmtN(e.kcal || 0)} of ${fmtN(t.kcal, ' kcal')} · protein ${fmtN(e.protein || 0)} of ${fmtN(t.protein && t.protein.target, ' g')}`);
  if (ctx.vegDayToday) lines.push(`- **Veg day:** no meat, chicken or fish today${ctx.vegDayToday.eggs ? ' (eggs are fine)' : ''}`);
  lines.push(`- **Workout:** ${tr.workedOutToday ? 'done ✓' : tr.suggestion && tr.suggestion.title ? `suggested — ${tr.suggestion.title}` : 'rest day'}`);
  if (meds.length) lines.push(`- **Medicines:** ${meds.filter((m) => m.status === 'taken').length} of ${meds.length} taken`);
  if (ctx.day && ctx.day.steps != null) lines.push(`- **Steps:** ${fmtN(ctx.day.steps)}`);
  lines.push('', 'Ask me things like:', '- “How much protein do I need?”', '- “Pros and cons of one meal a day for me”', '- “What should I train today?”', '- “Why isn’t my weight going down?”', '- “What can I make with eggs, onion and bread?”');
  return lines.join('\n');
}

/**
 * Answer `question` from the app's summary `ctx`. `deps.patternInfo(mealsPerDay)` (optional) returns the planner's
 * detailed pros/cons for any pattern, so questions about a pattern you don't follow yet are answered too.
 */
export function localCoach(question, ctx = {}, deps = {}) {
  const c = ctx || {};
  switch (intentOf(question)) {
    case 'meds': return medsAnswer(question, c);
    case 'pattern': return patternAnswer(question, c, deps);
    case 'protein': return proteinAnswer(c);
    case 'calories': return caloriesAnswer(c);
    case 'meal': return mealAnswer(question, c);
    case 'weight': return weightAnswer(c);
    case 'train': return trainAnswer(question, c);
    case 'activity': return activityAnswer(c);
    default: return summaryAnswer(c);
  }
}

export { intentOf as coachIntent };
