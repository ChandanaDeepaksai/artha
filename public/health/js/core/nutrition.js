// Artha Health — energy & macro targets, protein-gap suggestions and eating-pattern guidance (pure, Node-safe).
// Formulas and thresholds (estimates, not medical advice):
// - BMR: Mifflin-St Jeor (1990): 10·kg + 6.25·cm − 5·age + 5 (men) / − 161 (women); unknown sex uses the midpoint (−78).
// - TDEE = BMR × activity factor (below), or the adaptive TDEE from logged intake + weight trend when the caller has one.
// - Lose: deficit = ratePerWeek × 7,700 kcal / 7, capped at 25 % of TDEE, never below BMR. Gain: +250–400 kcal.
// - Protein: minimum = ICMR-NIN RDA 0.83 g/kg (2020). Target 1.6 g/kg for people who train (1.8 when gaining, 2.0 when cutting —
//   ISSN position stand 2017: 1.4–2.0 g/kg; up to 2.2 when cutting). Non-trainers 1.0 (1.2 when cutting). BMI ≥ 30 uses the
//   weight at BMI 25 as reference. Fat 25 % (cutting) / 28 % of kcal; carbs fill the rest; fibre ≈ 15 g per 1,000 kcal (NIN);
//   water ≈ 35 ml/kg (+500 ml on training days). profile.targets.{kcal, protein, waterMl} override the computed numbers.
import { INGREDIENT_BY_ID, dietAllows, blockSet, ingredientBlocked, matchIngredient, fmtQty } from './foods.js';
import { foodRule } from './meds.js';

export const ACTIVITY = { sedentary: 1.2, light: 1.375, moderate: 1.55, active: 1.725, athlete: 1.9 };
const ACTIVITY_WORDS = {
  sedentary: 'mostly sitting', light: 'light activity', moderate: 'moderate activity', active: 'a very active routine',
  athlete: 'athlete-level training',
};
export const KCAL_PER_KG = 7700;

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const num = (v, d) => (isNum(v) ? Number(v) : d);
const r1 = (n) => Math.round(n * 10) / 10;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const fmt = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/** Mifflin-St Jeor basal metabolic rate (kcal/day). */
export function bmr({ sex, age, heightCm, weightKg } = {}) {
  const s = sex === 'male' ? 5 : sex === 'female' ? -161 : -78;
  return Math.round(10 * num(weightKg, 70) + 6.25 * num(heightCm, 165) - 5 * num(age, 30) + s);
}

/** Daily targets with plain-words `explain` lines. */
export function targets(profile = {}, { weightKg, adaptiveTdee = null, trainingDay = false } = {}) {
  const p = profile || {};
  const w = num(weightKg, num(p.startKg, 70));
  const h = num(p.heightCm, 165);
  const age = num(p.age, 30);
  const b = bmr({ sex: p.sex, age, heightCm: h, weightKg: w });
  const act = ACTIVITY[p.activity] ? p.activity : 'light';
  const adaptive = isNum(adaptiveTdee) ? Number(adaptiveTdee) : adaptiveTdee && isNum(adaptiveTdee.tdee) ? Number(adaptiveTdee.tdee) : null;
  const useAdaptive = adaptive !== null && adaptive >= 1000 && adaptive <= 6000;
  const tdee = Math.round(useAdaptive ? adaptive : b * ACTIVITY[act]);
  const explain = [
    `At complete rest your body burns about ${fmt(b)} kcal a day (BMR, Mifflin-St Jeor formula from your age ${age}, height ${h} cm and weight ${r1(w)} kg).`,
    useAdaptive ? `From your logged food and weight trend you actually burn about ${fmt(tdee)} kcal a day.`
      : `With ${ACTIVITY_WORDS[act]} (×${ACTIVITY[act]}) you burn about ${fmt(tdee)} kcal a day in total (TDEE).`,
  ];
  const goal = p.goal === 'lose' || p.goal === 'gain' ? p.goal : 'maintain';
  let kcal = tdee;
  if (goal === 'lose') {
    const rate = num(p.ratePerWeek, 0.5) > 0 ? num(p.ratePerWeek, 0.5) : 0.5;
    const want = Math.round((rate * KCAL_PER_KG) / 7);
    const cap = Math.round(tdee * 0.25);
    kcal = Math.max(b, tdee - Math.min(want, cap));
    const capped = want > cap ? `; we cap the cut at 25% of your burn (${fmt(cap)} kcal) so it stays sustainable` : '';
    const floor = kcal === b ? `, and never go below your BMR (${fmt(b)} kcal)` : '';
    explain.push(`Losing ${rate} kg a week needs about ${fmt(want)} kcal less per day${capped}${floor}. ` +
      `Target: about ${fmt(Math.round(kcal / 10) * 10)} kcal a day.`);
  } else if (goal === 'gain') {
    const surplus = isNum(p.ratePerWeek) && Number(p.ratePerWeek) > 0 ? clamp(Math.round((Number(p.ratePerWeek) * KCAL_PER_KG) / 7 / 10) * 10, 250, 400) : 300;
    kcal = tdee + surplus;
    explain.push(`To gain mostly muscle, not fat, eat about ${surplus} kcal above your burn: ${fmt(Math.round(kcal / 10) * 10)} kcal a day.`);
  } else {
    explain.push(`To keep your weight steady, eat about what you burn: ${fmt(Math.round(kcal / 10) * 10)} kcal a day.`);
  }
  kcal = Math.round(kcal / 10) * 10;
  const o = p.targets || {};
  if (isNum(o.kcal) && Number(o.kcal) > 0) {
    kcal = Math.round(Number(o.kcal));
    explain.push(`You set your own calorie target, so we use ${fmt(kcal)} kcal.`);
  }

  const bmi = w / (h / 100) ** 2;
  const refKg = bmi >= 30 ? 25 * (h / 100) ** 2 : w;
  const trains = num(p.trainingDays, 0) > 0;
  const perKg = trains ? (goal === 'lose' ? 2.0 : goal === 'gain' ? 1.8 : 1.6) : goal === 'lose' ? 1.2 : 1.0;
  const min = Math.round(0.83 * refKg);
  let target = Math.max(min, Math.round(perKg * refKg));
  if (isNum(o.protein) && Number(o.protein) > 0) target = Math.round(Number(o.protein));
  const max = Math.max(target, Math.round(2.2 * refKg));
  explain.push(`Protein: at least ${min} g a day (ICMR-NIN RDA, 0.83 g per kg${bmi >= 30 ? ` of a healthy reference weight, ${Math.round(refKg)} kg` : ''}). ` +
    (isNum(o.protein) && Number(o.protein) > 0 ? `You set ${target} g as your target.`
      : `Aim for about ${target} g (${perKg} g/kg)${trains ? ` because you train${goal === 'lose' ? ' and are cutting — it protects muscle' : ''}` +
        '; the ISSN suggests 1.4–2.0 g/kg for active people' : ''}.`));

  const fatPct = goal === 'lose' ? 0.25 : 0.28;
  const fat = Math.round((kcal * fatPct) / 9);
  const carbs = Math.max(0, Math.round((kcal - target * 4 - fat * 9) / 4));
  const fiber = Math.max(20, Math.round((kcal * 15) / 1000));
  let waterMl = Math.round((35 * w) / 50) * 50 + (trainingDay ? 500 : 0);
  if (isNum(o.waterMl) && Number(o.waterMl) > 0) waterMl = Math.round(Number(o.waterMl));
  explain.push(`Fat about ${Math.round(fatPct * 100)}% of calories (${fat} g); carbs make up the rest (${carbs} g).`);
  const trainingWater = trainingDay && !(isNum(o.waterMl) && Number(o.waterMl) > 0) ? ' + 500 ml for training' : '';
  explain.push(`Fibre about ${fiber} g (NIN: ~15 g per 1,000 kcal) and water about ${r1(waterMl / 1000)} L (35 ml per kg${trainingWater}).`);
  return { bmr: b, tdee, kcal, protein: { min, target, max }, carbs, fat, fiber, waterMl, explain, goal, perKg, weightKg: r1(w), bmi: r1(bmi) };
}

// ---------------------------------------------------------------- protein gap

// Practical protein foods with a base portion (g) and the most we'd suggest at once (portions).
const GAP_FOODS = [
  ['whey', 30, 2], ['greek_yogurt', 200, 1.5], ['soya_chunks', 30, 2], ['egg_white', 132, 1.5], ['chicken_breast', 150, 1.5],
  ['fish', 150, 1.5], ['paneer', 100, 1.5], ['tofu', 150, 1.5], ['egg', 100, 2], ['curd', 200, 1.5], ['milk', 250, 2],
  ['chana_roasted', 40, 1.5], ['moong_whole', 50, 1.5], ['soy_milk', 250, 2], ['plant_protein', 30, 2], ['peanuts', 30, 1],
  ['hung_curd', 150, 1.5], ['skim_milk_powder', 30, 1.5], ['tempeh', 100, 1.5],
];
const COUNT = {
  whey: [30, 'scoop whey', 'scoops whey'], plant_protein: [30, 'scoop plant protein', 'scoops plant protein'], egg: [50, 'egg', 'eggs'],
  egg_white: [33, 'egg white', 'egg whites'],
};
const LIQUID = new Set(['milk', 'soy_milk', 'buttermilk']);
const shortName = (it) => it.name.replace(/\s*\(.*?\)\s*/g, ' ').trim();

export function amountLabel(id, g) {
  const c = COUNT[id];
  if (c) {
    const n = Math.round((g / c[0]) * 2) / 2;
    return `${fmtQty(n)} ${n > 1 ? c[2] : c[1]}`;
  }
  const it = INGREDIENT_BY_ID[id];
  const name = !it ? id : id === 'soya_chunks' ? 'soya chunks (dry)' : shortName(it).toLowerCase().replace('greek', 'Greek');
  return `${Math.round(g)} ${LIQUID.has(id) ? 'ml' : 'g'} ${name}`;
}

const portionOf = (id, g) => {
  const it = INGREDIENT_BY_ID[id];
  return { id, name: it.name, g: Math.round(g), label: amountLabel(id, g), protein: (it.per100.protein * g) / 100, kcal: (it.per100.kcal * g) / 100 };
};

/** 2–4 practical combos that close a protein gap with the fewest calories, preferring foods the user has. Pass the diet of the day
 * in question (dietOn) — vegetarian on a non-vegetarian's no-non-veg days; `jain` leaves out sprouts and anything not Jain. */
export function proteinGapFoods(gapG, { diet, jain = false, allergies = [], dislikes = [], have = [] } = {}) {
  const gap = Number(gapG) || 0;
  if (gap <= 0) return [];
  const block = blockSet(allergies, dislikes);
  const haveSet = new Set((have || []).map((x) => (INGREDIENT_BY_ID[x] ? x : matchIngredient(x))).filter(Boolean));
  const foods = GAP_FOODS.filter(([id]) => {
    const it = INGREDIENT_BY_ID[id];
    return it && dietAllows(diet, it.diet) && !ingredientBlocked(id, block) && (!jain || (it.jain && id !== 'moong_whole'));
  });
  const options = [];
  const steps = [0.5, 1, 1.5, 2];
  const isSupp = (id) => INGREDIENT_BY_ID[id].group === 'supplement';
  const wheyOk = foods.some(([id]) => id === 'whey');
  const consider = (parts) => {
    if (parts.filter((x) => isSupp(x.id)).length > 1) return; // never two powders in one idea
    const protein = parts.reduce((s, x) => s + x.protein, 0);
    const kcal = parts.reduce((s, x) => s + x.kcal, 0);
    if (protein < gap * 0.85) return;
    const owned = parts.filter((x) => haveSet.has(x.id)).length / parts.length;
    const over = Math.max(0, protein - gap * 1.3);
    const score = (kcal / protein) * (1 - 0.3 * owned) + over * 0.15 + (parts.length - 1) * 0.6 + (parts.some((x) => isSupp(x.id)) ? 1.5 : 0) +
      (parts.some((x) => x.id === 'plant_protein') && wheyOk ? 0.5 : 0);
    options.push({ parts, protein, kcal, score, owned });
  };
  for (const [id, g, max] of foods) for (const s of steps) if (s <= max) consider([portionOf(id, g * s)]);
  for (const [a, ga] of foods) for (const [b2, gb, maxb] of foods) {
    if (a >= b2) continue;
    const pa = portionOf(a, ga);
    for (const s of steps) if (s <= maxb) consider([pa, portionOf(b2, gb * s)]);
  }
  options.sort((x, y) => x.score - y.score);
  // Always show the best idea built from what the user already has (if any), then the leanest others.
  const ownedBest = options.find((o) => o.owned > 0);
  const ordered = ownedBest ? [options[0], ownedBest, ...options.filter((o) => o !== options[0] && o !== ownedBest)] : options;
  const out = [];
  const used = new Map();
  let supps = 0;
  for (const o of ordered) {
    const key = o.parts.map((x) => x.id).sort().join('+');
    if (out.some((x) => x.id === key)) continue;
    if (o.parts.some((x) => (used.get(x.id) || 0) >= 2)) continue;
    const supp = o.parts.some((x) => isSupp(x.id));
    if (supp && supps >= 1) continue;
    if (supp) supps++;
    o.parts.forEach((x) => used.set(x.id, (used.get(x.id) || 0) + 1));
    out.push({
      id: key, name: o.parts.map((x) => shortName(INGREDIENT_BY_ID[x.id])).join(' + '), label: o.parts.map((x) => x.label).join(' + '),
      grams: o.parts.reduce((s, x) => s + x.g, 0), protein: r1(o.protein), kcal: Math.round(o.kcal),
      items: o.parts.map(({ id, name, g, label }) => ({ id, name, g, label })), have: o.parts.every((x) => haveSet.has(x.id)),
    });
    if (out.length >= 4) break;
  }
  return out;
}

// ---------------------------------------------------------------- eating patterns

const SOURCES = {
  liu: { label: 'Liu et al. 2022, NEJM — calorie restriction with or without time-restricted eating', url: 'https://doi.org/10.1056/NEJMoa2114833' },
  lowe: { label: 'Lowe et al. 2020, JAMA Internal Medicine — TREAT trial (16:8)', url: 'https://doi.org/10.1001/jamainternmed.2020.4153' },
  schoenfeld15: { label: 'Schoenfeld, Aragon & Krieger 2015, Nutrition Reviews — meal frequency meta-analysis', url: 'https://doi.org/10.1093/nutrit/nuu017' },
  schoenfeld18: { label: 'Schoenfeld & Aragon 2018, JISSN — protein per meal for muscle', url: 'https://doi.org/10.1186/s12970-018-0215-1' },
  stote: { label: 'Stote et al. 2007, AJCN — one vs three meals a day', url: 'https://doi.org/10.1093/ajcn/85.4.981' },
  issn: { label: 'Jäger et al. 2017, ISSN position stand — protein and exercise', url: 'https://doi.org/10.1186/s12970-017-0177-8' },
};

const PATTERNS = {
  omad: {
    title: 'One meal a day (OMAD)',
    summary: 'All of the day\'s food in one sitting. When calories are the same, it loses about as much weight as normal meal timing — the main effect is ' +
      'that eating less often makes it easier for some people to eat less.',
    pros: ['Very simple: one meal to plan, cook and log', 'Fewer food decisions on busy days', 'Easier calorie control for people who like big, filling meals'],
    cons: [
      'Hard to fit enough protein, fibre, fruit and vegetables into one plate', 'Muscle gain works best with protein spread over 3–4 meals',
      'Very large meals can cause bloating, heaviness or acid reflux', 'Hunger, irritability or overeating later in the day are common',
      'Training quality can drop if you train long after your meal',
      'A small crossover trial saw more hunger and higher blood pressure and LDL cholesterol on one meal a day than on three',
    ],
    tips: [
      'Eat protein first and include two protein sources (e.g. {pairs})',
      'Fill half the plate with vegetables or salad, add fruit for fibre',
      'Drink water through the day; add a pinch of salt or {saltyDrink} if you feel light-headed',
      'If hunger or training suffers, try two meals (16:8) as a middle ground',
    ],
    sources: ['liu', 'lowe', 'schoenfeld15', 'schoenfeld18', 'stote'],
  },
  two: {
    title: 'Two meals a day (16:8 style)',
    summary: 'Two meals inside an 8-hour window. Trials show similar weight loss to regular meal timing when calories match, and many people find it easy ' +
      'to stick to.',
    pros: ['Simple routine with fewer meals to prepare', 'Long overnight break can curb late-night snacking', 'Easier than one meal to hit protein and fibre'],
    cons: [
      'Each meal is large — around 50% of the day\'s food', 'Morning training on an empty stomach feels hard for some',
      'No metabolic advantage by itself; results come from the calories you eat',
    ],
    tips: [
      'Put 40–60 g protein in each meal if you train', 'Break the fast with a balanced plate, not just sweets or fried snacks',
      'Keep water, tea or black coffee in the fasting hours',
    ],
    sources: ['lowe', 'liu', 'schoenfeld15'],
  },
  three: {
    title: 'Three meals a day',
    summary: 'Breakfast, lunch and dinner — the classic pattern that suits most routines and makes protein, fibre and micronutrients easy to cover.',
    pros: ['Easy to spread protein (3 × 25–40 g)', 'Steady energy for work and training', 'Fits family meals and Indian home cooking'],
    cons: ['Needs three times to cook or carry food', 'Snacking between meals can add hidden calories'],
    tips: [
      'Build each plate around a protein: {proteins}', 'Keep 4–5 hours between meals',
      'Add a protein snack on heavy training days',
    ],
    sources: ['schoenfeld15', 'schoenfeld18', 'issn'],
  },
  three_snacks: {
    title: 'Three meals + a snack',
    summary: 'Three main meals plus one planned snack — handy for active people or long gaps between lunch and dinner.',
    pros: ['Protein spread over 4 feedings, which suits muscle building', 'Stops you arriving at dinner starving', 'A good pre- or post-workout slot'],
    cons: ['The snack must be planned, or it turns into biscuits and namkeen', 'Slightly more prep than three meals'],
    tips: ['Make the snack protein-led: {snacks}', 'Keep the snack around 10% of your calories'],
    sources: ['schoenfeld18', 'issn', 'schoenfeld15'],
  },
  small_frequent: {
    title: 'Five or six small meals',
    summary: 'Smaller meals every 2–3 hours. There is no metabolic advantage when calories are equal, but it suits big appetites, people trying to gain, ' +
      'or anyone who feels heavy after large meals.',
    pros: ['Easier to eat a lot when gaining weight', 'Small meals can help with reflux or heaviness', 'Regular protein feeds through the day'],
    cons: ['More planning and cooking', 'Grazing can add calories without you noticing', 'No fat-burning boost — "stoking the metabolism" is a myth'],
    tips: [
      'Plan each mini-meal with a protein source', 'Pre-portion snacks instead of eating from the packet',
      'Keep main meals balanced so snacks don\'t replace vegetables',
    ],
    sources: ['schoenfeld15', 'schoenfeld18'],
  },
};

// Food examples in the tips follow the profile: diet, Jain and allergies/dislikes (a vegan with a soy allergy never reads
// "paneer" or "soya"). Each word is checked against its ingredient row.
const PROTEIN_WORDS = {
  chicken: 'chicken_breast', fish: 'fish', eggs: 'egg', dal: 'toor_dal', paneer: 'paneer', curd: 'curd', chana: 'chana', soya: 'soya_chunks',
  rajma: 'rajma', tofu: 'tofu', peanuts: 'peanuts', seeds: 'pumpkin_seeds',
};
const PROTEIN_ORDER = {
  nonveg: ['chicken', 'dal', 'fish', 'curd', 'eggs', 'paneer', 'chana', 'soya', 'rajma', 'tofu', 'peanuts', 'seeds'],
  egg: ['eggs', 'dal', 'paneer', 'curd', 'chana', 'soya', 'rajma', 'tofu', 'peanuts', 'seeds'],
  veg: ['dal', 'paneer', 'curd', 'chana', 'soya', 'rajma', 'tofu', 'peanuts', 'seeds'],
  vegan: ['dal', 'chana', 'rajma', 'soya', 'tofu', 'peanuts', 'seeds'],
  any: ['dal', 'paneer', 'curd', 'eggs', 'chicken', 'soya', 'chana', 'rajma', 'peanuts', 'seeds'],
};
const SNACK_WORDS = [
  ['curd', 'curd'], ['sprouts', 'moong_whole'], ['roasted chana', 'chana_roasted'], ['boiled eggs', 'egg'], ['a whey shake', 'whey'],
  ['paneer cubes', 'paneer'], ['peanuts', 'peanuts'], ['roasted seeds', 'pumpkin_seeds'], ['a soya stir-fry', 'soya_chunks'],
  ['a plant-protein shake', 'plant_protein'],
];
const orList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : xs[0] || '');

/** Personal food words for the eating-pattern tips: { proteins, pairs, snacks, saltyDrink }. */
export function foodExamples(profile = {}) {
  const p = profile || {};
  const block = blockSet(p.allergies, p.dislikes);
  const ok = (id) => {
    const it = INGREDIENT_BY_ID[id];
    return !!it && dietAllows(p.diet, it.diet) && !ingredientBlocked(id, block) && (!p.jain || it.jain) && !(p.jain && id === 'moong_whole');
  };
  const proteins = (PROTEIN_ORDER[p.diet] || PROTEIN_ORDER.any).filter((w) => ok(PROTEIN_WORDS[w]));
  const list = proteins.length ? proteins : ['dal'];
  const pairs = [[list[0], list[1]], [list[2], list[3]]].filter((x) => x[0] && x[1]).map((x) => x.join(' + '));
  const snacks = SNACK_WORDS.filter(([, id]) => ok(id)).map(([w]) => w).slice(0, 5);
  return {
    proteins: orList(list.slice(0, 5)), pairs: pairs.join(', ') || list[0], snacks: orList(snacks.length ? snacks : ['roasted chana']),
    saltyDrink: ok('buttermilk') ? 'buttermilk' : 'lemon water',
  };
}

const patternKey = (n) => (n <= 1 ? 'omad' : n === 2 ? 'two' : n === 3 ? 'three' : n === 4 ? 'three_snacks' : 'small_frequent');

/** Pros, cons and personal cautions for the profile's eating pattern (mealsPerDay 1–6). Not medical advice. */
export function eatingPatternInfo(profile = {}, { meds = [] } = {}) {
  const p = profile || {};
  const n = clamp(Math.round(num(p.mealsPerDay, 3)), 1, 6);
  const key = patternKey(n);
  const base = PATTERNS[key];
  const t = targets(p);
  const w = num(p.startKg, t.weightKg);
  const conditions = [p.medicalId && p.medicalId.conditions, p.conditions].flat().filter(Boolean).join(' ').toLowerCase();
  const cautions = [];
  const days = num(p.trainingDays, 0);
  if (days >= 3 && n <= 2) {
    const perMeal = Math.round(0.4 * w);
    cautions.push(`You train ${days} days a week. Muscle building works best with about ${perMeal} g protein (0.4 g/kg) over 3–4 meals; ` +
      `with ${n === 1 ? 'one meal' : 'two meals'} you'd need about ${Math.round(t.protein.target / n)} g in ${n === 1 ? 'one sitting' : 'each meal'}.`);
  }
  const askDoctor = 'talk to your doctor before cutting down meals.';
  if (n <= 2) {
    if (num(p.age, 30) < 18) cautions.push(`You're under 18 — growing bodies need regular meals; ${askDoctor}`);
    if (p.pregnant || p.breastfeeding || /pregnan|breastfeed|lactat/.test(conditions)) {
      cautions.push(`Pregnancy and breastfeeding need steady nutrition — ${askDoctor}`);
    }
    if (t.bmi < 18.5) cautions.push(`Your BMI is ${t.bmi} (underweight) — fewer meals makes it harder to eat enough; ${askDoctor}`);
    if (/diabet|sugar|insulin/.test(conditions)) {
      cautions.push('With diabetes — especially on insulin or sulfonylureas (e.g. glimepiride, gliclazide) — long gaps can cause low blood sugar. ' +
        'Talk to your doctor first.');
    }
    if (/eating disorder|anorexi|bulimi|binge/.test(conditions)) {
      cautions.push(`With a history of eating disorders, strict meal timing can be risky — ${askDoctor}`);
    }
    if (/reflux|gerd|acidity|ulcer/.test(conditions)) {
      cautions.push('Very large meals can make reflux or acidity worse — smaller, more frequent meals may suit you better.');
    }
    // Only medicines that need food: one taken on an empty stomach (e.g. thyroxine) isn't "taken with food".
    if ((meds || []).some((m) => m && m.active !== false && ['with', 'after', 'before'].includes(foodRule(m.with_food ?? m.withFood))) || p.medsWithFood) {
      cautions.push('Some of your medicines are taken with food — check their timing fits your eating window, or ask your doctor.');
    }
  }
  const words = foodExamples(p);
  const fill = (list) => list.map((x) => x.replace(/\{(\w+)\}/g, (m, k) => words[k] || m));
  return {
    key, mealsPerDay: n, title: base.title, summary: base.summary, pros: fill(base.pros), cons: fill(base.cons), cautions, tips: fill(base.tips),
    sources: base.sources.map((s) => SOURCES[s]), disclaimer: 'General information, not medical advice.',
  };
}
