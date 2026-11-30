// Indian home recipes + PROTEIN_ADDONS.
export const RECIPES = [
  {
    id: 'moong_chilla', name: 'Moong dal chilla with paneer', slot: ['breakfast', 'snack'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 15, family: 'chilla',
    items: [{ id: 'moong_dal', g: 60 }, { id: 'paneer', g: 60 }, { id: 'onion', g: 30 }, { id: 'oil', g: 5 }],
    steps: ['Soak and grind moong dal with ginger.', 'Cook thin crepes on a tawa, stuff with grated paneer & onion.'],
  },
  {
    id: 'poha_peanuts', name: 'Kanda poha with peanuts', slot: ['breakfast', 'snack'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'west', prepMin: 15, family: 'poha',
    items: [{ id: 'poha', g: 60 }, { id: 'onion', g: 40 }, { id: 'peas', g: 30 }, { id: 'peanuts', g: 20 }, { id: 'oil', g: 5 }],
    steps: ['Rinse poha.', 'Temper mustard seeds, curry leaves, onion & peas; toss poha and roasted peanuts.'],
  },
  {
    id: 'oats_whey', name: 'Protein oats with banana', slot: ['breakfast', 'snack'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 8, family: 'oats',
    items: [{ id: 'oats', g: 45 }, { id: 'milk', g: 200 }, { id: 'whey', g: 30 }, { id: 'banana', g: 100 }],
    steps: ['Simmer oats in milk for 4 min.', 'Cool slightly, stir in whey and sliced banana.'],
  },
  {
    id: 'egg_bhurji_toast', name: 'Anda bhurji with whole wheat toast', slot: ['breakfast', 'dinner'],
    diet: ['egg', 'nonveg'], cuisine: 'north', prepMin: 12, family: 'eggs',
    items: [{ id: 'egg', g: 150 }, { id: 'onion', g: 40 }, { id: 'tomato', g: 50 }, { id: 'bread', g: 60 }, { id: 'oil', g: 5 }],
    steps: ['Sauté onion & tomato, scramble 3 eggs with turmeric & chilli.', 'Serve with 2 toasted slices.'],
  },
  {
    id: 'besan_chilla', name: 'Besan chilla with dahi', slot: ['breakfast', 'snack'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 12, family: 'chilla',
    items: [{ id: 'besan', g: 60 }, { id: 'onion', g: 30 }, { id: 'tomato', g: 30 }, { id: 'dahi', g: 150 }, { id: 'oil', g: 5 }],
    steps: ['Whisk besan with water, spices, onion & tomato.', 'Cook on tawa and serve with a katori of dahi.'],
  },
  {
    id: 'paneer_bhurji_roti', name: 'Paneer bhurji & 2 rotis', slot: ['lunch', 'dinner'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 20, family: 'paneer',
    items: [{ id: 'paneer', g: 120 }, { id: 'onion', g: 50 }, { id: 'tomato', g: 60 }, { id: 'atta', g: 60 }, { id: 'oil', g: 7 }],
    steps: ['Sauté onion & tomato, crumble paneer with spices.', 'Serve hot with 2 phulkas.'],
  },
  {
    id: 'dal_chawal_dahi', name: 'Toor dal, rice & dahi', slot: ['lunch', 'dinner'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 25, family: 'dal_rice',
    items: [{ id: 'toor_dal', g: 50 }, { id: 'rice', g: 60 }, { id: 'dahi', g: 150 }, { id: 'ghee', g: 5 }],
    steps: ['Pressure-cook dal with turmeric; temper with cumin & ghee.', 'Serve with steamed rice and dahi.'],
  },
  {
    id: 'rajma_chawal', name: 'Rajma chawal & cucumber salad', slot: ['lunch', 'dinner'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 30, family: 'rajma',
    items: [{ id: 'rajma', g: 60 }, { id: 'rice', g: 60 }, { id: 'onion', g: 40 }, { id: 'tomato', g: 60 }, { id: 'cucumber', g: 100 }, { id: 'oil', g: 5 }],
    steps: ['Simmer boiled rajma in onion-tomato masala.', 'Serve with rice and sliced cucumber.'],
  },
  {
    id: 'palak_paneer_roti', name: 'Palak paneer & 2 rotis', slot: ['lunch', 'dinner'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 25, family: 'paneer',
    items: [{ id: 'palak', g: 150 }, { id: 'paneer', g: 110 }, { id: 'atta', g: 60 }, { id: 'onion', g: 30 }, { id: 'oil', g: 6 }],
    steps: ['Blanch and blend palak; simmer with spices and paneer cubes.', 'Serve with 2 rotis.'],
  },
  {
    id: 'soy_pulao', name: 'Soya chunk pulao & dahi', slot: ['lunch', 'dinner'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 20, family: 'pulao',
    items: [{ id: 'soy_chunks', g: 45 }, { id: 'rice', g: 60 }, { id: 'peas', g: 40 }, { id: 'dahi', g: 120 }, { id: 'oil', g: 6 }],
    steps: ['Boil and squeeze soy chunks.', 'Cook with rice, peas and whole spices; serve with dahi.'],
  },
  {
    id: 'chicken_rice_bowl', name: 'Grilled chicken, brown rice & broccoli', slot: ['lunch', 'dinner'],
    diet: ['nonveg'], cuisine: 'any', prepMin: 20, family: 'chicken',
    items: [{ id: 'chicken_breast', g: 160 }, { id: 'brown_rice', g: 60 }, { id: 'broccoli', g: 120 }, { id: 'oil', g: 6 }],
    steps: ['Marinate chicken in spices & lemon, pan-sear.', 'Serve with steamed brown rice and sautéed broccoli.'],
  },
  {
    id: 'fish_curry_rice', name: 'Home-style fish curry & rice', slot: ['lunch', 'dinner'],
    diet: ['nonveg'], cuisine: 'south', prepMin: 25, family: 'fish',
    items: [{ id: 'fish_rohu', g: 160 }, { id: 'rice', g: 65 }, { id: 'onion', g: 40 }, { id: 'tomato', g: 50 }, { id: 'oil', g: 7 }],
    steps: ['Simmer onion-tomato-turmeric gravy, gently poach fish.', 'Serve with steamed rice.'],
  },
  {
    id: 'tofu_stir_fry', name: 'Tofu & capsicum stir-fry with quinoa', slot: ['lunch', 'dinner'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 18, family: 'tofu',
    items: [{ id: 'tofu', g: 150 }, { id: 'capsicum', g: 80 }, { id: 'quinoa', g: 55 }, { id: 'oil', g: 6 }],
    steps: ['Pan-sear tofu cubes with capsicum and soy-garlic.', 'Serve over cooked quinoa.'],
  },
  {
    id: 'chole_roti', name: 'Pindi chole & 2 rotis', slot: ['lunch', 'dinner'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 25, family: 'chole',
    items: [{ id: 'chole', g: 65 }, { id: 'atta', g: 60 }, { id: 'onion', g: 40 }, { id: 'tomato', g: 50 }, { id: 'oil', g: 6 }],
    steps: ['Simmer boiled chickpeas in spiced tomato-onion gravy.', 'Serve with 2 rotis.'],
  },
  {
    id: 'sprouts_chaat', name: 'Moong sprouts & peanut chaat', slot: ['snack', 'breakfast'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 10, family: 'sprouts',
    items: [{ id: 'sprouts', g: 120 }, { id: 'peanuts', g: 20 }, { id: 'onion', g: 30 }, { id: 'tomato', g: 40 }, { id: 'cucumber', g: 50 }],
    steps: ['Toss steamed sprouts with chopped onion, tomato, cucumber, roasted peanuts and chaat masala.'],
  },
  {
    id: 'greek_yogurt_bowl', name: 'Hung curd bowl with almonds & apple', slot: ['snack', 'breakfast'],
    diet: ['veg', 'egg', 'nonveg'], cuisine: 'any', prepMin: 5, family: 'yogurt',
    items: [{ id: 'greek_yogurt', g: 180 }, { id: 'almonds', g: 15 }, { id: 'apple', g: 120 }],
    steps: ['Top chilled hung curd with chopped apple and sliced almonds.'],
  },
  {
    id: 'sattu_shake', name: 'Masala sattu buttermilk', slot: ['snack'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 3, family: 'sattu',
    items: [{ id: 'sattu', g: 35 }, { id: 'onion', g: 15 }],
    steps: ['Whisk sattu into chilled water with roasted cumin, black salt and lemon.'],
  },
  {
    id: 'bhindi_dal_roti', name: 'Bhindi sabzi, masoor dal & 2 rotis', slot: ['lunch', 'dinner'],
    diet: ['vegan', 'veg', 'egg', 'nonveg'], cuisine: 'north', prepMin: 25, family: 'dal_roti',
    items: [{ id: 'bhindi', g: 120 }, { id: 'masoor_dal', g: 45 }, { id: 'atta', g: 60 }, { id: 'oil', g: 7 }],
    steps: ['Stir-fry bhindi with amchur; cook masoor dal.', 'Serve with 2 rotis.'],
  },
];

export const PROTEIN_ADDONS = [
  { id: 'addon_whey', name: '1 scoop whey in water', diet: ['veg', 'egg', 'nonveg'], allergens: ['dairy'], kcal: 111, p: 24.6, c: 1.2, f: 0.6 },
  { id: 'addon_greek', name: '1 katori hung curd (150 g)', diet: ['veg', 'egg', 'nonveg'], allergens: ['dairy'], kcal: 146, p: 13.5, c: 5.4, f: 7.5 },
  { id: 'addon_paneer', name: '80 g grilled paneer', diet: ['veg', 'egg', 'nonveg'], allergens: ['dairy'], kcal: 212, p: 14.6, c: 1.0, f: 16.6 },
  { id: 'addon_eggs', name: '2 boiled eggs', diet: ['egg', 'nonveg'], allergens: ['egg'], kcal: 143, p: 12.6, c: 0.7, f: 9.5 },
  { id: 'addon_soy', name: '40 g boiled soy chunks', diet: ['vegan', 'veg', 'egg', 'nonveg'], allergens: ['soy'], kcal: 138, p: 20.8, c: 13.2, f: 0.2 },
  { id: 'addon_tofu', name: '120 g pan-seared tofu', diet: ['vegan', 'veg', 'egg', 'nonveg'], allergens: ['soy'], kcal: 173, p: 19.0, c: 3.4, f: 10.4 },
  { id: 'addon_sattu', name: '2 tbsp sattu drink (30 g)', diet: ['vegan', 'veg', 'egg', 'nonveg'], allergens: [], kcal: 114, p: 6.3, c: 18.6, f: 1.7 },
  { id: 'addon_chicken', name: '100 g grilled chicken breast', diet: ['nonveg'], allergens: [], kcal: 120, p: 22.5, c: 0, f: 2.6 },
];

export const RECIPE_MAP = new Map(RECIPES.map((r) => [r.id, r]));
