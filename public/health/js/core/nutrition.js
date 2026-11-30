// Nutrition math: Mifflin-St Jeor BMR, TDEE, protein 0.83-2.0 g/kg, eatingPatternInfo, proteinGapFoods, dailyTargets.
import { PROTEIN_ADDONS } from './recipe-data.js';
import { allowedByDiet, containsAllergen } from './foods.js';

export const ACTIVITY_FACTORS = {
  sedentary: 1.2,
  light: 1.375,
  moderate: 1.55,
  active: 1.725,
  very_active: 1.9,
};

export function bmrMifflinStJeor({ weight_kg, height_cm, age, sex = 'female' }) {
  const w = Number(weight_kg) || 65;
  const h = Number(height_cm) || 165;
  const a = Number(age) || 28;
  const base = 10 * w + 6.25 * h - 5 * a;
  return Math.round(sex === 'male' ? base + 5 : base - 161);
}

export function dailyTargets(profile = {}) {
  const w = Number(profile.weight_kg) || 65;
  const bmr = bmrMifflinStJeor(profile);
  const factor = ACTIVITY_FACTORS[profile.activity_level] || ACTIVITY_FACTORS.moderate;
  const tdee = Math.round(bmr * factor);
  const goal = profile.goal_type || 'maintain';
  let kcal = tdee;
  if (goal === 'lose') {
    const deficit = Math.min(Math.round(tdee * 0.25), 500);
    kcal = Math.max(bmr, tdee - deficit);
  } else if (goal === 'gain') {
    kcal = tdee + 300;
  }
  const proteinMin = Math.round(w * 0.83); // ICMR-NIN 2020 minimum
  const mult = goal === 'lose' || profile.training_days >= 3 ? 1.8 : 1.6;
  const proteinTarget = Math.min(Math.round(w * 2.0), Math.max(proteinMin, Math.round(w * mult)));
  const fat = Math.round((kcal * 0.28) / 9);
  const carbs = Math.max(50, Math.round((kcal - proteinTarget * 4 - fat * 9) / 4));
  const water_ml = Math.round(w * 35);
  return { bmr, tdee, kcal, proteinMin, protein: proteinTarget, carbs, fat, water_ml };
}

export function proteinGapFoods(gapG, { diet = 'veg', allergies = [], limit = 4 } = {}) {
  if (!(gapG > 0)) return [];
  return PROTEIN_ADDONS
    .filter((a) => allowedByDiet(a, diet) && !containsAllergen(a, allergies))
    .map((a) => ({ ...a, servings: Math.max(1, Math.min(2, Math.round(gapG / a.p))) }))
    .sort((a, b) => Math.abs(a.p - gapG) - Math.abs(b.p - gapG))
    .slice(0, limit);
}

export function eatingPatternInfo(mealsPerDay = 3, profile = {}) {
  const n = Math.max(1, Math.min(6, Number(mealsPerDay) || 3));
  const map = {
    1: {
      title: 'One meal a day (OMAD)',
      pros: [
        'Simple structure with one planned plate and zero daytime meal prep.',
        'Can naturally lower daily calorie intake for people who prefer one large meal (Stote et al., AJCN 2007).',
      ],
      cons: [
        'Harder to hit high protein targets in one sitting; muscle protein synthesis plateaus per meal (Schoenfeld & Aragon, 2018).',
        'Higher risk of afternoon fatigue, GI fullness, or blood-sugar dips.',
      ],
    },
    2: {
      title: 'Two meals (16:8 window)',
      pros: [
        'Clear eating window reduces late-night snacking.',
        'Two solid meals make 30–40 g protein per sitting realistic (Lowe et al., JAMA IM 2020).',
      ],
      cons: [
        'Time-restricted eating shows similar fat loss to calorie-matched 3-meal diets (Liu et al., NEJM 2022).',
        'Morning workouts may feel flat if the first meal is late.',
      ],
    },
    3: {
      title: 'Three balanced meals',
      pros: [
        'Evenly spaces protein (25–40 g) across morning, midday and evening.',
        'Fits family meals and social schedules with minimal friction.',
      ],
      cons: [
        'Long gaps between lunch and dinner can trigger evening snacking if lunch is light.',
      ],
    },
    4: {
      title: 'Three meals + 1 snack',
      pros: [
        'Bridges the afternoon gap with a high-protein snack (curd, sprouts, whey).',
        'Easy way to close a 15–25 g protein gap without oversized dinners.',
      ],
      cons: [
        'Extra eating occasion requires planning so snacks do not become extra calories.',
      ],
    },
    5: {
      title: 'Five smaller meals',
      pros: [
        'Helps lifters or people with higher calorie needs hit protein across 4–5 feedings (ISSN 2017).',
        'Reduces post-meal heaviness.',
      ],
      cons: [
        'More dishes to prep and track.',
      ],
    },
    6: {
      title: 'Six small meals',
      pros: [
        'Useful for high-calorie muscle gain or smaller appetites.',
      ],
      cons: [
        'No fat-loss advantage over 3 meals at the same calories (Schoenfeld et al., 2015).',
      ],
    },
  };
  const base = map[n] || map[3];
  const forYou = [];
  if (n <= 2 && (profile.training_days || 0) >= 4) {
    forYou.push(`You train ${profile.training_days} days/week — splitting protein across 3+ sittings helps recovery.`);
  }
  if (profile.diabetes || profile.pregnant) {
    forYou.push('Extended fasting (1–2 meals) is not recommended with diabetes medication or pregnancy.');
  }
  return { mealsPerDay: n, ...base, forYou };
}
