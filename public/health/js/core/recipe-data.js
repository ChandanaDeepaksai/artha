// Artha Health — recipe table: Indian home dishes + simple high-protein items. Rows are expanded into objects by foods.js.
// Row: [id, name, meals 'breakfast lunch dinner snack', region, minutes, 'ingredient g, …' (RAW grams, ONE serving), serving text,
//  'step | step', tags ('high-protein quick no-cook budget light one-pot side'), cooked weight of one serving (g, approx.)].
// Nutrition is never stored here — foods.js computes it from the ingredients, so portions scale consistently.
export const RECIPE_ROWS = [];
const add = (rows) => { RECIPE_ROWS.push(...rows); };

add([
  ['masala_oats', 'Masala oats', 'breakfast', 'any', 15,
    'oats 50, onion 30, tomato 40, peas 20, carrot 20, oil 5, green_chilli 3, turmeric 0.5, garam_masala 0.5, salt 1, water 200', '1 bowl',
    'Heat oil; sauté onion and chilli for 2 min | Add tomato, carrot, peas, turmeric and masala; cook 3 min | ' +
    'Add oats, water and salt; simmer 3–4 min, stirring | Serve hot', 'quick light', 320],
  ['idli_sambar', 'Idli with sambar & chutney', 'breakfast dinner', 'south', 30,
    'rice 22, urad_dal 8, toor_dal 20, onion 20, tomato 30, mixed_veg 40, tamarind 4, sambar_powder 4, oil 3, mustard_seeds 0.5, curry_leaves 1, ' +
    'coconut 12, chana_roasted 5, green_chilli 2, salt 2', '2 idlis + 1 katori sambar',
    'Soak rice and urad dal 5 h, grind and ferment overnight (or use ready batter) | Steam in idli moulds for 10–12 min | ' +
    'Pressure-cook dal; simmer with vegetables, tamarind and sambar powder | Temper mustard seeds and curry leaves in oil; add to sambar | ' +
    'Grind coconut, roasted chana and chilli into chutney', 'light budget', 260],
  ['poha', 'Kanda batata poha', 'breakfast snack', 'west', 15,
    'poha 50, onion 30, potato 30, peanuts 10, oil 6, mustard_seeds 0.5, turmeric 0.5, curry_leaves 1, green_chilli 3, lemon 5, coriander_leaves 3, ' +
    'sugar 2, salt 1', '1 plate',
    'Rinse poha and drain | Fry peanuts in oil; add mustard seeds, curry leaves, chilli and onion | ' +
    'Add diced potato and turmeric; cook covered till soft | Mix in poha, salt and sugar; steam 2 min | Finish with lemon and coriander', 'quick light budget',
    200],
  ['egg_bhurji_toast', 'Egg bhurji with toast', 'breakfast dinner', 'any', 15,
    'egg 150, onion 30, tomato 40, green_chilli 3, oil 5, turmeric 0.5, coriander_leaves 3, salt 1, bread_brown 56', '3-egg bhurji + 2 toast slices',
    'Heat oil; sauté onion and chilli | Add tomato, turmeric and salt; cook 2 min | Add beaten eggs and scramble on low heat | ' +
    'Top with coriander; serve with toasted bread', 'high-protein quick', 270],
  ['moong_chilla', 'Moong dal chilla with curd', 'breakfast dinner', 'north', 25,
    'moong_dal 60, onion 20, tomato 20, ginger 3, green_chilli 2, coriander_leaves 3, oil 6, salt 1, curd 100', '2 chillas + 100 g curd',
    'Soak moong dal 2–4 h; grind with ginger and chilli into a smooth batter | Mix in chopped onion, tomato, coriander and salt | ' +
    'Spread thin on a hot greased tawa; cook both sides | Serve with curd', 'high-protein budget', 300],
  ['paneer_paratha', 'Paneer paratha with curd', 'breakfast lunch', 'north', 30,
    'atta 70, paneer 60, onion 15, green_chilli 2, coriander_leaves 3, ghee 8, salt 1, curd 100', '2 parathas + 100 g curd',
    'Knead atta into a soft dough | Mix grated paneer with onion, chilli, coriander and salt | Stuff, roll and cook on a hot tawa with ghee | Serve with curd',
    'high-protein', 280],
  ['dal_rice', 'Dal chawal', 'lunch dinner', 'any', 35,
    'rice 60, toor_dal 40, onion 20, tomato 30, ghee 5, oil 3, cumin 1, turmeric 0.5, chilli_powder 0.5, garlic 3, salt 2', '1 katori dal + 1 katori rice',
    'Pressure-cook dal with turmeric for 3–4 whistles | Cook rice | Temper cumin and garlic in ghee and oil; add onion and tomato | ' +
    'Pour over the dal, add chilli and salt; simmer 5 min', 'budget one-pot', 380],
  ['rajma_chawal', 'Rajma chawal', 'lunch dinner', 'north', 45,
    'rajma 50, rice 60, onion 40, tomato 60, ginger 3, garlic 3, oil 8, cumin 1, chilli_powder 1, garam_masala 1, turmeric 0.5, salt 2',
    '1 katori rajma + 1 katori rice',
    'Soak rajma overnight; pressure-cook till soft | Sauté cumin, onion, ginger and garlic in oil | Add tomato and spices; cook till oil separates | ' +
    'Add rajma with its water; simmer 15 min | Serve with rice', 'budget', 400],
  ['chicken_curry_rice', 'Chicken curry with rice', 'lunch dinner', 'any', 40,
    'chicken_breast 150, onion 60, tomato 60, ginger 5, garlic 5, oil 10, curd 20, chilli_powder 1, turmeric 0.5, garam_masala 1.5, salt 2, rice 60',
    '1 katori chicken curry + 1 katori rice',
    'Marinate chicken in curd, turmeric and chilli | Sauté onion, ginger and garlic in oil till golden | ' +
    'Add tomato and garam masala; cook till oil separates | Add chicken and a little water; simmer 15–20 min | Serve with rice', 'high-protein', 450],
  ['paneer_tikka', 'Paneer tikka', 'dinner snack', 'north', 30,
    'paneer 150, curd 50, capsicum 50, onion 50, oil 5, lemon 5, chilli_powder 1, garam_masala 1, turmeric 0.5, salt 1', '8 tikka pieces (150 g paneer)',
    'Whisk curd with spices, lemon and salt | Coat paneer, capsicum and onion cubes; rest 15 min | Skewer and grill or pan-roast with oil till charred | ' +
    'Serve with mint chutney or salad', 'high-protein', 260],
  ['curd_rice', 'Curd rice', 'lunch dinner', 'south', 15,
    'rice 50, curd 150, milk 30, cucumber 20, oil 3, mustard_seeds 0.5, curry_leaves 1, green_chilli 2, ginger 2, salt 1', '1½ katori curd rice',
    'Mash cooked rice while warm | Mix in curd, milk, salt and grated cucumber | Temper mustard seeds, curry leaves, chilli and ginger in oil | ' +
    'Pour over and mix', 'quick light', 330],
  ['veg_pulao', 'Veg pulao with raita', 'lunch dinner', 'north', 35,
    'rice 70, mixed_veg 80, onion 30, ghee 5, oil 3, garam_masala 1, salt 2, curd 100, cucumber 30', '1½ katori pulao + raita',
    'Soak rice 20 min | Sauté whole spices and onion in ghee and oil | Add vegetables and rice; stir 2 min | ' +
    'Add water (1:2) and salt; cook covered till done | Mix curd with grated cucumber and salt for raita', 'one-pot', 420],
  ['chole_roti', 'Chole with roti', 'lunch dinner', 'north', 45,
    'chana 50, onion 40, tomato 60, ginger 3, garlic 3, oil 8, garam_masala 2, chilli_powder 1, salt 2, atta 60, ghee 3', '1 katori chole + 2 rotis',
    'Soak chana overnight; pressure-cook till soft | Sauté onion, ginger and garlic in oil; add tomato and masala | ' +
    'Add chana and simmer 15 min, mashing a few | Make rotis from atta; brush lightly with ghee', 'budget', 330],
  ['palak_paneer_roti', 'Palak paneer with roti', 'lunch dinner', 'north', 35,
    'spinach 150, paneer 80, onion 30, tomato 30, ginger 3, garlic 3, oil 6, garam_masala 1, cumin 1, salt 2, atta 60, ghee 3',
    '1 katori palak paneer + 2 rotis',
    'Blanch spinach 2 min; blend smooth | Sauté cumin, onion, ginger and garlic; add tomato | Add spinach purée and masala; simmer 5 min | ' +
    'Add paneer cubes; cook 3 min | Serve with rotis', 'high-protein', 360],
  ['grilled_fish', 'Grilled fish with sautéed vegetables', 'lunch dinner', 'any', 25,
    'fish 180, lemon 10, garlic 5, oil 8, chilli_powder 1, turmeric 0.5, black_pepper 0.5, salt 1, mixed_veg 100, onion 30',
    '1 fillet (180 g) + 1 cup vegetables',
    'Rub fish with lemon, garlic, spices and salt; rest 10 min | Grill or pan-sear 3–4 min a side | Sauté vegetables and onion in the remaining oil | ' +
    'Serve together', 'high-protein light', 300],
  ['sprouts_salad', 'Moong sprouts salad', 'breakfast snack', 'any', 10,
    'moong_whole 50, onion 20, tomato 30, cucumber 30, peanuts 10, lemon 5, green_chilli 2, coriander_leaves 3, salt 1', '1 bowl',
    'Soak whole moong overnight and sprout 1–2 days (or buy sprouts) | Steam the sprouts 3 min if you like | ' +
    'Toss with chopped onion, tomato, cucumber and peanuts | Season with lemon, chilli, coriander and salt', 'no-cook light budget', 230],
  ['greek_yogurt_fruit', 'Greek yogurt with fruit & almonds', 'breakfast snack', 'any', 5, 'greek_yogurt 200, banana 60, almonds 10',
    '1 cup yogurt + ½ banana + 8 almonds', 'Spoon yogurt into a bowl | Top with sliced banana | Add chopped almonds and eat chilled',
    'no-cook high-protein quick', 270],
  ['boiled_eggs', 'Boiled eggs', 'breakfast snack', 'any', 12, 'egg 100, salt 0.5, black_pepper 0.3', '2 eggs',
    'Boil eggs 9–10 min | Cool in cold water and peel | Season with salt and pepper', 'high-protein quick budget', 100],
  ['roasted_chana', 'Roasted chana', 'snack', 'any', 2, 'chana_roasted 40, salt 0.3', '1 small bowl (40 g)',
    'Measure about 40 g roasted chana | Toss with a pinch of salt (optional: chopped onion and lemon) | Eat slowly with water or buttermilk',
    'no-cook quick budget', 40],
  ['whey_shake', 'Whey protein shake', 'snack', 'any', 2, 'whey 30, milk 250', '1 scoop whey + 1 glass milk',
    'Pour milk into a shaker | Add 1 scoop whey | Shake 20 seconds and drink', 'high-protein quick no-cook', 280],
  ['upma', 'Rava upma', 'breakfast', 'south', 20,
    'sooji 50, onion 30, mixed_veg 40, oil 6, mustard_seeds 0.5, urad_dal 3, curry_leaves 1, green_chilli 2, ginger 3, peanuts 8, lemon 3, salt 1, water 150',
    '1 plate',
    'Dry-roast rava till aromatic; set aside | Temper mustard seeds, urad dal, peanuts, curry leaves, chilli and ginger in oil | ' +
    'Add onion and vegetables; cook 3 min | Add hot water and salt; stir in rava; cook covered 2 min | Finish with lemon', 'quick budget', 280],
  ['dosa_chutney', 'Dosa with coconut chutney', 'breakfast dinner', 'south', 25,
    'rice 45, urad_dal 15, oil 6, coconut 20, chana_roasted 8, green_chilli 2, salt 1', '2 dosas + chutney',
    'Soak rice and urad dal 5 h, grind and ferment overnight (or use ready batter) | Spread thin on a hot tawa; drizzle oil; cook till crisp | ' +
    'Grind coconut, roasted chana, chilli and salt into chutney | Serve hot', 'budget', 220],
  ['egg_curry_rice', 'Egg curry with rice', 'lunch dinner', 'any', 35,
    'egg 150, onion 50, tomato 60, ginger 3, garlic 3, oil 8, chilli_powder 1, turmeric 0.5, garam_masala 1, salt 2, rice 60', '3-egg curry + 1 katori rice',
    'Boil and peel eggs | Sauté onion, ginger and garlic in oil till golden | Add tomato and spices; cook till thick | ' +
    'Add a cup of water and the eggs; simmer 8 min | Serve with rice', 'high-protein budget', 420],
  ['soya_chunks_curry', 'Soya chunks curry with roti', 'lunch dinner', 'north', 30,
    'soya_chunks 40, onion 40, tomato 60, ginger 3, garlic 3, oil 7, garam_masala 1.5, chilli_powder 1, turmeric 0.5, salt 2, atta 60',
    '1 katori soya curry + 2 rotis',
    'Boil soya chunks 5 min; squeeze out the water | Sauté onion, ginger and garlic in oil | Add tomato and spices; cook till thick | ' +
    'Add soya and ½ cup water; simmer 8 min | Serve with rotis', 'high-protein budget', 330],
]);

// sides & protein add-ons (the planner adds these to meals: tag 'side'; high-protein add-ons also come from snacks)
add([
  ['green_salad', 'Green salad (kachumber)', 'lunch dinner', 'any', 5, 'cucumber 100, tomato 60, capsicum 30, lemon 5, salt 0.5, black_pepper 0.2',
    '1 bowl salad', 'Chop cucumber, tomato and capsicum | Toss with lemon, salt and pepper | Eat it first, before the main dish', 'side light no-cook quick',
    195],
  ['curd_bowl', 'Bowl of curd', 'breakfast lunch dinner', 'any', 1, 'curd 150', '1 katori curd',
    'Take a katori of fresh curd | Add a pinch of salt or roasted jeera if you like | Eat with the meal', 'side quick no-cook', 150],
  ['fruit_bowl', 'Fruit bowl', 'breakfast lunch dinner snack', 'any', 5, 'banana 100, apple 100, papaya 100', '1 bowl fruit',
    'Wash and chop the fruit | Mix in a bowl | Eat fresh; add a squeeze of lemon if you like', 'side quick no-cook light', 300],
  ['roti_plain', 'Plain roti (phulka)', 'lunch dinner', 'any', 15, 'atta 60, water 35', '2 rotis',
    'Knead atta with water into a soft dough; rest 10 min | Roll thin circles | Cook on a hot tawa, then puff on the flame', 'side budget', 80],
  ['rice_plain', 'Steamed rice', 'lunch dinner', 'any', 20, 'rice 50', '1 katori rice',
    'Rinse rice 2–3 times | Cook in plenty of water (or 1:2 in a cooker) till soft | Fluff and serve', 'side budget', 150],
  ['buttermilk_glass', 'Masala chaas', 'lunch snack', 'any', 3, 'buttermilk 250, cumin 0.5, mint 2, salt 0.5', '1 glass',
    'Pour buttermilk into a glass | Add roasted jeera powder, chopped mint and salt | Stir and drink chilled', 'side quick no-cook light', 250],
  ['raita', 'Cucumber raita', 'lunch dinner', 'any', 5, 'curd 120, cucumber 40, cumin 0.5, salt 0.5', '1 katori raita',
    'Whisk curd smooth | Grate in cucumber | Season with roasted jeera and salt', 'side quick no-cook', 160],
  ['paneer_grilled', 'Grilled paneer cubes', 'lunch dinner snack', 'any', 10, 'paneer 100, oil 3, chilli_powder 0.5, black_pepper 0.3, lemon 3, salt 0.5',
    '100 g paneer cubes', 'Cut paneer into cubes | Toss with spices, salt and a few drops of oil | Pan-grill 2 min a side | Finish with lemon',
    'side high-protein quick', 100],
  ['egg_white_omelette', 'Egg-white omelette', 'breakfast snack', 'any', 10, 'egg_white 132, onion 20, tomato 20, green_chilli 2, oil 3, salt 0.5',
    '4-egg-white omelette', 'Whisk egg whites with salt | Add chopped onion, tomato and chilli | Cook on a greased pan, fold and serve',
    'side high-protein quick', 160],
  ['grilled_chicken', 'Tandoori-style grilled chicken', 'lunch dinner snack', 'north', 30,
    'chicken_breast 150, curd 20, lemon 5, ginger 3, garlic 3, oil 5, chilli_powder 1, garam_masala 1, salt 1', '150 g chicken',
    'Marinate chicken in curd, lemon, ginger-garlic and spices for 20 min | Grill, air-fry or pan-sear till cooked through | Rest 2 min and slice',
    'side high-protein', 130],
  ['soya_stirfry', 'Soya chunk stir-fry', 'lunch dinner snack', 'any', 15,
    'soya_chunks 30, onion 20, capsicum 30, oil 4, chilli_powder 0.5, garam_masala 0.5, salt 0.5', '1 katori stir-fry',
    'Boil soya chunks 5 min; squeeze dry | Stir-fry onion and capsicum in oil | Add soya, spices and salt; toss 3 min', 'side high-protein quick budget', 150],
  ['tofu_stirfry', 'Tofu stir-fry', 'lunch dinner snack', 'any', 15, 'tofu 150, capsicum 40, spring_onion 10, oil 4, black_pepper 0.3, salt 0.5', '150 g tofu',
    'Cube and pat the tofu dry | Sear in oil till golden | Add capsicum and spring onion; toss 2 min | Season with salt and pepper', 'side high-protein quick',
    190],
  ['chana_chaat', 'Chana chaat', 'snack', 'north', 10, 'chana 40, onion 20, tomato 30, lemon 5, green_chilli 2, coriander_leaves 3, salt 0.5', '1 bowl chaat',
    'Soak and pressure-cook chana (or use boiled chana) | Mix with chopped onion, tomato, chilli and coriander | Season with lemon, salt and chaat masala',
    'budget quick', 180],
  ['plant_protein_shake', 'Plant protein shake', 'snack', 'any', 2, 'plant_protein 30, soy_milk 250', '1 scoop + 1 glass soy milk',
    'Pour soy milk into a shaker | Add 1 scoop plant protein | Shake 20 seconds and drink', 'high-protein quick no-cook', 280],
  ['whey_water', 'Whey shake (with water)', 'snack', 'any', 1, 'whey 30, water 250', '1 scoop whey in water',
    'Pour cold water into a shaker | Add 1 scoop whey | Shake 20 seconds and drink', 'high-protein quick no-cook', 280],
  ['milk_glass', 'Glass of milk', 'snack', 'any', 2, 'milk 250', '1 glass milk', 'Warm the milk | Add a pinch of haldi or elaichi if you like | Drink warm',
    'quick no-cook', 250],
  ['peanut_butter_toast', 'Peanut butter toast', 'breakfast snack', 'any', 5, 'bread_brown 56, peanut_butter 16', '2 slices + 1 tbsp peanut butter',
    'Toast the bread | Spread peanut butter evenly | Add banana slices if you like', 'quick budget', 72],
]);

// breakfasts
add([
  ['besan_chilla', 'Besan chilla with curd', 'breakfast dinner', 'north', 20,
    'besan 50, tomato 30, capsicum 20, green_chilli 2, coriander_leaves 3, oil 6, salt 1, curd 100', '2 chillas + 100 g curd',
    'Whisk besan with water into a smooth batter | Add chopped tomato, capsicum, chilli, coriander and salt | ' +
    'Spread on a hot greased tawa; cook both sides | Serve with curd', 'budget quick', 260],
  ['tofu_bhurji_toast', 'Tofu bhurji with toast', 'breakfast dinner', 'any', 15,
    'tofu 150, onion 30, tomato 40, capsicum 20, oil 5, turmeric 0.5, green_chilli 2, coriander_leaves 3, salt 1, bread_brown 56',
    'tofu bhurji + 2 toast slices',
    'Crumble tofu with your hands | Sauté onion, chilli and capsicum in oil | Add tomato, turmeric and salt; cook 2 min | ' +
    'Add tofu, cook 3 min and serve with toast', 'high-protein quick', 300],
  ['paneer_bhurji_toast', 'Paneer bhurji with toast', 'breakfast dinner', 'north', 15,
    'paneer 100, onion 30, tomato 40, capsicum 20, oil 4, turmeric 0.5, garam_masala 0.5, salt 1, bread_brown 56', 'paneer bhurji + 2 toast slices',
    'Crumble paneer | Sauté onion and capsicum in oil | Add tomato, turmeric and masala; cook 2 min | Add paneer and salt; cook 2 min and serve with toast',
    'high-protein quick', 260],
  ['masala_omelette_toast', 'Masala omelette with toast', 'breakfast dinner', 'any', 10,
    'egg 100, egg_white 66, onion 20, tomato 20, green_chilli 2, coriander_leaves 3, oil 4, salt 1, bread_brown 56',
    '2 eggs + 2 whites omelette + 2 toast slices',
    'Whisk eggs and whites with salt | Add chopped onion, tomato, chilli and coriander | Cook on a greased pan and fold | Serve with toast',
    'high-protein quick', 300],
  ['oats_porridge', 'Oats porridge with banana', 'breakfast', 'any', 10, 'oats 50, milk 250, banana 50, almonds 8', '1 bowl porridge',
    'Simmer oats in milk for 4–5 min, stirring | Top with sliced banana | Add chopped almonds', 'quick', 330],
  ['overnight_oats', 'Overnight oats with Greek yogurt', 'breakfast', 'any', 5, 'oats 40, milk 150, greek_yogurt 100, chia 8, apple 50', '1 jar',
    'Mix oats, milk, yogurt and chia in a jar | Refrigerate overnight | Top with chopped apple in the morning', 'high-protein no-cook quick', 340],
  ['ragi_dosa', 'Ragi dosa with chutney', 'breakfast dinner', 'south', 20,
    'ragi_flour 40, sooji 10, curd 30, onion 20, oil 5, coconut 15, chana_roasted 5, green_chilli 2, salt 1', '2 ragi dosas + chutney',
    'Mix ragi, rava, curd, onion and salt with water into a thin batter | Pour on a hot tawa, drizzle oil; cook till crisp | ' +
    'Grind coconut, roasted chana and chilli into chutney | Serve hot', 'budget', 200],
  ['pesarattu', 'Pesarattu (moong dosa)', 'breakfast dinner', 'south', 25,
    'moong_whole 60, rice 10, ginger 3, green_chilli 2, onion 20, oil 6, coconut 15, salt 1', '2 pesarattu + chutney',
    'Soak whole moong and rice 4–6 h | Grind with ginger, chilli and salt | Spread on a hot tawa, top with onion, drizzle oil; cook till crisp | ' +
    'Serve with coconut chutney', 'budget', 230],
  ['uttapam', 'Onion-tomato uttapam', 'breakfast dinner', 'south', 20,
    'idli_batter 150, onion 30, tomato 30, capsicum 20, oil 6, coriander_leaves 3, coconut 15, salt 0.5', '2 uttapams + chutney',
    'Spread thick rounds of batter on a hot tawa | Top with chopped onion, tomato, capsicum and coriander | Drizzle oil; cook both sides | ' +
    'Serve with coconut chutney', 'budget', 260],
  ['aloo_paratha', 'Aloo paratha with curd', 'breakfast lunch', 'north', 30,
    'atta 70, potato 100, onion 15, green_chilli 2, coriander_leaves 3, ghee 8, salt 1, curd 100', '2 parathas + 100 g curd',
    'Boil and mash potatoes with onion, chilli, coriander and salt | Stuff into atta dough balls and roll | Cook on a hot tawa with ghee | Serve with curd', '',
    300],
  ['methi_thepla', 'Methi thepla with curd', 'breakfast lunch snack', 'west', 25,
    'atta 60, besan 10, methi 30, curd 20, oil 8, turmeric 0.5, chilli_powder 0.5, salt 1, curd 100', '3 theplas + 100 g curd',
    'Knead atta, besan, chopped methi, curd, spices and salt into a dough | Roll thin rounds | Cook on a hot tawa with a little oil | Serve with curd',
    'budget', 260],
  ['dhokla', 'Khaman dhokla', 'breakfast snack', 'west', 25,
    'besan 50, curd 20, sugar 5, lemon 5, oil 5, mustard_seeds 1, curry_leaves 1, green_chilli 2, salt 1', '4 pieces',
    'Whisk besan, curd, lemon, sugar, salt and water; rest 10 min | Add fruit salt and steam 15 min | ' +
    'Temper mustard seeds, curry leaves and chilli in oil | Pour over and cut into pieces', 'light', 160],
  ['veg_sandwich', 'Veg sandwich with mint chutney', 'breakfast snack', 'any', 10,
    'bread_brown 84, cucumber 40, tomato 40, onion 20, butter 8, mint 5, coriander_leaves 5, green_chilli 2, salt 0.5', '1½ sandwiches (3 slices)',
    'Blend mint, coriander and chilli into chutney | Butter the bread and spread chutney | Layer sliced cucumber, tomato and onion | ' +
    'Close, cut and serve (toast if you like)', 'quick no-cook', 190],
  ['sabudana_khichdi', 'Sabudana khichdi', 'breakfast snack', 'west', 20,
    'sabudana 60, peanuts 20, potato 40, oil 6, cumin 1, green_chilli 2, lemon 5, sugar 2, salt 1', '1 plate',
    'Soak sabudana 4–6 h; drain well | Crush roasted peanuts | Fry cumin, chilli and diced potato in oil till soft | ' +
    'Add sabudana, peanuts, salt and sugar; cook till translucent | Finish with lemon', '', 220],
  ['appam_stew', 'Appam with vegetable stew', 'breakfast dinner', 'south', 30,
    'rice 50, coconut 40, sugar 3, mixed_veg 100, oil 4, black_pepper 0.5, curry_leaves 1, salt 1', '2 appams + 1 katori stew',
    'Grind soaked rice with half the coconut; ferment overnight with sugar | Cook ladlefuls in an appam pan, covered | ' +
    'Simmer vegetables in coconut milk from the rest of the coconut with pepper and curry leaves | Serve together', '', 330],
  ['puttu_kadala', 'Puttu with kadala curry', 'breakfast', 'south', 35,
    'rice 60, coconut 30, kala_chana 40, onion 20, oil 5, garam_masala 1, chilli_powder 0.5, curry_leaves 1, salt 1', '1 puttu + 1 katori kadala',
    'Soak kala chana overnight; pressure-cook | Layer rice flour and grated coconut in a puttu maker; steam 8 min | ' +
    'Cook chana with onion, spices and coconut | Serve together', 'budget', 340],
  ['veg_dalia', 'Vegetable dalia', 'breakfast dinner', 'north', 20, 'dalia 50, mixed_veg 60, onion 20, oil 5, cumin 1, turmeric 0.5, salt 1, water 200',
    '1 bowl', 'Roast dalia in oil for 2 min | Add cumin, onion and vegetables; sauté | Add water, turmeric and salt | Pressure-cook 2 whistles',
    'light budget one-pot', 330],
  ['cornflakes_milk', 'Cornflakes with milk & banana', 'breakfast', 'any', 3, 'cornflakes 40, milk 200, banana 50', '1 bowl',
    'Pour cornflakes into a bowl | Add cold or warm milk | Top with sliced banana', 'quick no-cook', 290],
  ['muesli_curd', 'Muesli with curd & apple', 'breakfast', 'any', 3, 'muesli 50, curd 150, apple 50', '1 bowl',
    'Spoon curd into a bowl | Add muesli | Top with chopped apple', 'quick no-cook', 250],
]);

// lunch & dinner (1)
add([
  ['khichdi', 'Moong dal khichdi with curd', 'lunch dinner', 'any', 25, 'rice 45, moong_dal 30, peas 30, ghee 5, cumin 1, turmeric 0.5, salt 1.5, curd 100',
    '1½ katori khichdi + 100 g curd',
    'Rinse rice and dal | Temper cumin in ghee; add peas, rice, dal, turmeric and salt | Add 3 cups water; pressure-cook 3 whistles | Serve with curd',
    'one-pot light budget', 450],
  ['sambar_rice', 'Sambar rice', 'lunch dinner', 'south', 35,
    'rice 60, toor_dal 35, mixed_veg 60, tamarind 5, sambar_powder 6, oil 5, mustard_seeds 0.5, curry_leaves 1, salt 2', '1½ katori sambar rice',
    'Pressure-cook dal and rice separately | Simmer vegetables with tamarind and sambar powder | Add mashed dal and salt; boil 5 min | ' +
    'Temper mustard seeds and curry leaves in oil | Mix with rice or serve alongside', 'budget one-pot', 450],
  ['rasam_rice_poriyal', 'Rasam rice with beans poriyal', 'lunch dinner', 'south', 30,
    'rice 60, toor_dal 15, tomato 60, tamarind 5, sambar_powder 3, black_pepper 0.5, garlic 3, oil 7, beans 100, coconut 10, mustard_seeds 0.5, salt 2',
    '1 katori rice + rasam + 1 katori poriyal',
    'Boil tomato, tamarind, cooked dal, pepper, garlic and rasam powder for rasam | Temper with mustard seeds in oil | ' +
    'Stir-fry chopped beans with grated coconut and salt for poriyal | Serve with rice', 'light budget', 450],
  ['fish_curry_rice', 'Fish curry with rice', 'lunch dinner', 'south', 35,
    'fish 150, onion 40, tomato 40, coconut 20, tamarind 3, oil 8, chilli_powder 1.5, turmeric 0.5, coriander_powder 2, curry_leaves 1, salt 2, rice 60',
    '1 katori fish curry + 1 katori rice',
    'Sauté onion and curry leaves in oil | Add tomato, spices and ground coconut; cook 5 min | Add tamarind water and fish; simmer 8–10 min | Serve with rice',
    'high-protein', 470],
  ['machher_jhol', 'Machher jhol with rice', 'lunch dinner', 'east', 35,
    'fish 150, potato 50, tomato 30, mustard_oil 10, turmeric 0.5, chilli_powder 1, cumin 1, salt 2, rice 70', '1 katori jhol + 1 katori rice',
    'Rub fish with turmeric and salt; lightly fry in mustard oil | Fry potato wedges and cumin | Add tomato, spices and water; simmer | ' +
    'Add fish and cook 5 min | Serve with rice', 'high-protein', 480],
  ['chicken_biryani', 'Chicken biryani with raita', 'lunch dinner', 'south', 60,
    'chicken_thigh 120, rice 75, onion 50, curd 40, ghee 5, oil 6, ginger 4, garlic 4, garam_masala 2, mint 3, salt 2, cucumber 30', '1 plate biryani + raita',
    'Marinate chicken in curd, ginger-garlic and masala | Fry onions golden in oil and ghee | Par-boil rice | ' +
    'Layer chicken, onions, mint and rice; cook covered on low (dum) 25 min | Serve with cucumber raita', 'high-protein', 450],
  ['egg_fried_rice', 'Egg fried rice', 'lunch dinner', 'any', 20, 'rice 60, egg 100, mixed_veg 60, spring_onion 15, oil 8, black_pepper 0.5, salt 1.5',
    '1 plate',
    'Cook rice and cool it | Scramble eggs in a hot wok; set aside | Stir-fry vegetables in oil | Add rice, eggs, spring onion, salt and pepper; toss 2 min',
    'quick', 380],
  ['chicken_roti', 'Chicken curry with roti', 'lunch dinner', 'north', 40,
    'chicken_breast 150, onion 50, tomato 50, ginger 3, garlic 3, oil 8, chilli_powder 1, turmeric 0.5, garam_masala 1.5, salt 2, atta 60',
    '1 katori chicken curry + 2 rotis',
    'Sauté onion, ginger and garlic in oil till golden | Add tomato and spices; cook till oil separates | ' +
    'Add chicken and a little water; simmer 15–20 min | Serve with rotis', 'high-protein', 380],
  ['mutton_curry_rice', 'Mutton curry with rice', 'lunch dinner', 'any', 60,
    'mutton 120, onion 50, tomato 50, curd 30, ginger 4, garlic 4, oil 10, chilli_powder 1, garam_masala 1.5, turmeric 0.5, salt 2, rice 60',
    '1 katori mutton curry + 1 katori rice',
    'Marinate mutton in curd and spices | Brown onion, ginger and garlic in oil | Add mutton and tomato; sear 5 min | ' +
    'Pressure-cook with water till tender | Serve with rice', 'high-protein', 450],
  ['prawn_curry_rice', 'Prawn curry with rice', 'lunch dinner', 'west', 30,
    'prawns 150, coconut 25, onion 30, tomato 30, oil 8, chilli_powder 1, turmeric 0.5, tamarind 3, curry_leaves 1, salt 2, rice 60',
    '1 katori prawn curry + 1 katori rice',
    'Grind coconut with chilli and turmeric | Sauté onion and curry leaves in oil; add tomato | Add the coconut paste, tamarind water and prawns | ' +
    'Simmer 5–6 min; serve with rice', 'high-protein', 450],
  ['aloo_gobi_roti', 'Aloo gobi with roti', 'lunch dinner', 'north', 30,
    'potato 100, cauliflower 150, onion 30, tomato 40, oil 8, cumin 1, turmeric 0.5, chilli_powder 0.5, garam_masala 1, salt 2, atta 60',
    '1 katori aloo gobi + 2 rotis',
    'Sauté cumin and onion in oil | Add potato, cauliflower, tomato and spices | Cook covered on low till tender | Serve with rotis', 'budget', 380],
  ['bhindi_dal_roti', 'Bhindi, dal & roti', 'lunch dinner', 'north', 35,
    'bhindi 150, onion 30, oil 8, chilli_powder 0.5, coriander_powder 1, salt 2, moong_dal 25, ghee 3, cumin 0.5, atta 60',
    '1 katori bhindi + ½ katori dal + 2 rotis',
    'Stir-fry sliced bhindi with onion and spices in oil till crisp | Cook moong dal; temper with cumin in ghee | Make rotis | Serve together', 'budget', 420],
  ['baingan_bharta_roti', 'Baingan bharta with roti & curd', 'lunch dinner', 'north', 35,
    'brinjal 200, onion 40, tomato 50, garlic 4, oil 8, chilli_powder 0.5, salt 2, atta 60, curd 100', '1 katori bharta + 2 rotis + 100 g curd',
    'Roast brinjal on the flame; peel and mash | Sauté garlic and onion in oil; add tomato | Add the mash, chilli and salt; cook 5 min | ' +
    'Serve with rotis and curd', 'budget', 420],
  ['dal_sabzi_roti', 'Dal, sabzi & roti thali', 'lunch dinner', 'north', 40,
    'toor_dal 40, ghee 5, onion 20, tomato 30, cumin 1, turmeric 0.5, atta 60, mixed_veg 100, oil 5, salt 2', '1 katori dal + 1 katori sabzi + 2 rotis',
    'Pressure-cook dal with turmeric; temper with cumin, onion and tomato in ghee | Stir-fry vegetables in oil with salt and spices | Make rotis | ' +
    'Serve together', 'budget', 470],
  ['kadhi_chawal', 'Kadhi chawal', 'lunch dinner', 'north', 30,
    'curd 150, besan 20, oil 6, cumin 1, turmeric 0.5, chilli_powder 0.5, curry_leaves 1, salt 2, rice 60', '1 katori kadhi + 1 katori rice',
    'Whisk curd, besan, turmeric and water | Simmer 15 min, stirring | Temper cumin, curry leaves and chilli in oil; pour over | Serve with rice', 'budget',
    420],
  ['matar_paneer_roti', 'Matar paneer with roti', 'lunch dinner', 'north', 30,
    'paneer 80, peas 60, onion 40, tomato 60, ginger 3, oil 7, garam_masala 1, turmeric 0.5, salt 2, atta 60', '1 katori matar paneer + 2 rotis',
    'Sauté onion and ginger in oil; add tomato purée and spices | Add peas and a little water; simmer 5 min | Add paneer cubes; cook 3 min | Serve with rotis',
    'high-protein', 420],
  ['palak_tofu_roti', 'Palak tofu with roti', 'lunch dinner', 'north', 30,
    'spinach 150, tofu 150, onion 30, tomato 30, ginger 3, garlic 3, oil 6, garam_masala 1, cumin 1, salt 2, atta 60', '1 katori palak tofu + 2 rotis',
    'Blanch spinach and blend smooth | Sauté cumin, onion, ginger and garlic; add tomato | Add spinach purée and masala; simmer 5 min | ' +
    'Add tofu cubes; cook 3 min and serve with rotis', 'high-protein', 400],
]);

// lunch & dinner (2)
add([
  ['soya_pulao', 'Soya pulao with curd', 'lunch dinner', 'any', 30, 'rice 60, soya_chunks 30, mixed_veg 60, onion 30, oil 6, garam_masala 1, salt 2, curd 100',
    '1½ katori pulao + 100 g curd',
    'Soak soya chunks in hot water; squeeze dry | Sauté onion and whole spices in oil | Add soya, vegetables and rice; stir 2 min | ' +
    'Add water and salt; cook covered | Serve with curd', 'high-protein one-pot budget', 440],
  ['lobia_roti', 'Lobia curry with roti', 'lunch dinner', 'north', 40,
    'lobia 50, onion 40, tomato 60, ginger 3, garlic 3, oil 7, garam_masala 1, chilli_powder 0.5, salt 2, atta 60', '1 katori lobia + 2 rotis',
    'Soak lobia 4 h; pressure-cook till soft | Sauté onion, ginger and garlic in oil; add tomato and spices | Add lobia and simmer 10 min | Serve with rotis',
    'budget', 400],
  ['masoor_dal_rice', 'Masoor dal with rice', 'lunch dinner', 'east', 30,
    'masoor_dal 40, rice 60, onion 20, mustard_oil 5, garlic 3, turmeric 0.5, cumin 0.5, salt 2', '1 katori dal + 1 katori rice',
    'Boil masoor dal with turmeric till soft | Temper cumin, garlic and onion in mustard oil | Pour over the dal, add salt; simmer 3 min | Serve with rice',
    'budget one-pot', 380],
  ['litti_chokha', 'Litti chokha', 'lunch dinner', 'east', 50,
    'atta 80, sattu 40, mustard_oil 5, ghee 8, brinjal 100, potato 50, tomato 50, onion 20, garlic 3, salt 2', '3 littis + 1 katori chokha',
    'Mix sattu with onion, garlic, mustard oil and salt for the filling | Stuff into atta dough balls; bake or roast till firm | ' +
    'Roast brinjal, potato and tomato; mash with garlic and salt for chokha | Brush littis with ghee and serve', '', 420],
  ['pav_bhaji', 'Pav bhaji', 'lunch dinner', 'west', 35, 'bread_white 70, potato 80, mixed_veg 100, onion 30, tomato 60, butter 15, garam_masala 2, salt 2',
    '1 katori bhaji + 2 pav',
    'Boil and mash potatoes and vegetables | Cook onion and tomato in half the butter with pav bhaji masala | ' +
    'Add the mash and water; simmer 10 min, mashing | Toast pav with the rest of the butter and serve', '', 380],
  ['lemon_rice', 'Lemon rice with curd', 'lunch dinner', 'south', 15,
    'rice 60, peanuts 15, lemon 10, oil 6, mustard_seeds 0.5, chana_dal 5, curry_leaves 1, turmeric 0.5, salt 1.5, curd 100',
    '1½ katori lemon rice + 100 g curd',
    'Cook rice and spread to cool | Temper mustard seeds, chana dal, peanuts and curry leaves in oil | ' +
    'Add turmeric, rice, salt and lemon juice; mix gently | Serve with curd', 'quick budget', 330],
  ['ven_pongal', 'Ven pongal with chutney', 'breakfast lunch', 'south', 30,
    'rice 45, moong_dal 25, ghee 8, black_pepper 1, cumin 1, ginger 3, cashews 5, curry_leaves 1, salt 1.5, coconut 15, chana_roasted 5',
    '1½ katori pongal + chutney',
    'Pressure-cook rice and moong dal with water till mushy | Temper pepper, cumin, ginger, cashews and curry leaves in ghee | ' +
    'Mix into the pongal with salt | Serve with coconut chutney', 'one-pot', 420],
  ['chicken_salad', 'Grilled chicken salad', 'lunch dinner', 'any', 25,
    'chicken_breast 150, cucumber 60, tomato 60, capsicum 40, olive_oil 7, lemon 10, black_pepper 0.5, salt 1', '1 big bowl',
    'Season chicken with salt and pepper; grill or pan-sear | Chop the vegetables | Slice the chicken over the salad | Dress with olive oil and lemon',
    'high-protein light quick', 330],
  ['chicken_wrap', 'Chicken roti wrap', 'lunch dinner', 'any', 25,
    'atta 60, chicken_breast 120, onion 30, curd 30, capsicum 30, oil 5, chilli_powder 1, garam_masala 1, salt 1', '2 wraps',
    'Cook spiced chicken strips with onion and capsicum in oil | Make 2 rotis | Spread curd (or hung curd) on the rotis | Fill with chicken, roll and serve',
    'high-protein', 330],
  ['paneer_kathi_roll', 'Paneer kathi roll', 'lunch dinner snack', 'east', 25,
    'atta 60, paneer 80, onion 30, capsicum 30, curd 20, oil 5, chilli_powder 0.5, garam_masala 1, salt 1', '2 rolls',
    'Toss paneer cubes with curd and spices | Pan-roast with onion and capsicum in oil | Make 2 rotis or parathas | Fill, roll and serve', 'high-protein', 300],
  ['egg_roll', 'Kolkata egg roll', 'lunch dinner snack', 'east', 20, 'atta 60, egg 100, onion 30, oil 8, green_chilli 2, ketchup 10, salt 1', '2 egg rolls',
    'Roll out 2 thin parathas | Cook on a tawa; pour beaten egg on top and flip | Fill with sliced onion, chilli and ketchup | Roll up and serve', 'quick',
    260],
  ['tofu_fried_rice', 'Tofu veg fried rice', 'lunch dinner', 'any', 20, 'rice 60, tofu 120, mixed_veg 60, spring_onion 15, oil 8, black_pepper 0.5, salt 1.5',
    '1 plate', 'Cook rice and cool it | Sear tofu cubes in oil; set aside | Stir-fry vegetables | Add rice, tofu, spring onion, salt and pepper; toss 2 min',
    'high-protein quick', 400],
  ['dal_makhani_roti', 'Dal makhani with roti', 'lunch dinner', 'north', 60,
    'urad_dal 40, rajma 10, butter 8, cream 10, onion 30, tomato 50, ginger 3, garlic 3, garam_masala 1, salt 2, atta 60', '1 katori dal makhani + 2 rotis',
    'Soak whole urad and rajma overnight; pressure-cook till very soft | Cook onion, ginger, garlic and tomato in butter | ' +
    'Add the dal and masala; simmer 20 min, mashing a little | Finish with cream; serve with rotis', '', 420],
  ['quinoa_pulao', 'Quinoa vegetable pulao with curd', 'lunch dinner', 'any', 25, 'quinoa 60, mixed_veg 80, onion 20, oil 5, cumin 1, salt 1.5, curd 100',
    '1½ katori pulao + 100 g curd',
    'Rinse quinoa well | Sauté cumin, onion and vegetables in oil | Add quinoa, salt and 2× water; cook covered 15 min | Serve with curd', 'one-pot', 400],
  ['millet_khichdi', 'Millet khichdi with curd', 'lunch dinner', 'south', 30,
    'millet 45, moong_dal 30, mixed_veg 50, ghee 5, cumin 1, turmeric 0.5, salt 1.5, curd 100', '1½ katori khichdi + 100 g curd',
    'Rinse millet and dal | Temper cumin in ghee; add vegetables, millet, dal and turmeric | Add 3½ cups water and salt; pressure-cook 3 whistles | ' +
    'Serve with curd', 'one-pot budget', 450],
  ['jowar_bhakri_pithla', 'Jowar bhakri with pithla', 'lunch dinner', 'west', 35,
    'jowar_atta 70, besan 30, onion 30, oil 7, garlic 3, green_chilli 2, mustard_seeds 0.5, turmeric 0.5, salt 2', '2 bhakris + 1 katori pithla',
    'Knead jowar flour with warm water; pat into bhakris and roast on a tawa | Temper mustard seeds, garlic, chilli and onion in oil | ' +
    'Whisk besan with water and turmeric; pour in and stir till thick | Serve hot', 'budget', 330],
  ['ragi_mudde_sambar', 'Ragi mudde with sambar', 'lunch dinner', 'south', 35,
    'ragi_flour 60, toor_dal 25, mixed_veg 60, tamarind 4, sambar_powder 4, oil 4, mustard_seeds 0.5, salt 2', '2 ragi balls + 1 katori sambar',
    'Boil water, add ragi flour and stir hard into a smooth dough; shape into balls | Cook dal; simmer with vegetables, tamarind and sambar powder | ' +
    'Temper mustard seeds in oil and add | Serve together', 'budget', 400],
]);

// snacks
add([
  ['makhana_roasted', 'Roasted makhana', 'snack', 'any', 8, 'makhana 30, ghee 3, black_pepper 0.3, salt 0.5', '2 cups',
    'Warm ghee in a pan | Roast makhana on low heat 5–6 min till crisp | Season with salt and pepper', 'light quick', 33],
  ['peanut_chaat', 'Peanut chaat', 'snack', 'any', 10, 'peanuts 30, onion 15, tomato 15, lemon 5, coriander_leaves 2, salt 0.5', '1 small bowl',
    'Roast or boil peanuts | Mix with chopped onion, tomato and coriander | Season with lemon and salt', 'quick budget', 65],
  ['sattu_drink', 'Sattu drink', 'breakfast snack', 'east', 3, 'sattu 40, water 250, lemon 10, cumin 0.5, salt 1', '1 glass',
    'Whisk sattu into cold water | Add lemon juice, roasted jeera and salt | Stir well and drink', 'quick no-cook budget', 300],
  ['trail_mix', 'Nuts & raisins mix', 'snack', 'any', 1, 'almonds 10, walnuts 10, peanuts 10, raisins 10', '1 small handful (40 g)',
    'Mix the nuts and raisins | Portion 40 g into a box | Eat slowly — nuts are calorie-dense', 'quick no-cook', 40],
  ['corn_chaat', 'Sweet corn chaat', 'snack', 'any', 10, 'corn 100, onion 15, tomato 20, lemon 5, butter 5, chilli_powder 0.3, salt 0.5', '1 cup',
    'Boil or steam corn kernels | Toss with butter, onion and tomato | Season with lemon, chilli and salt', 'quick light', 140],
  ['banana_smoothie', 'Banana peanut-butter smoothie', 'breakfast snack', 'any', 5, 'milk 250, banana 100, peanut_butter 16', '1 tall glass',
    'Add milk, banana and peanut butter to a blender | Blend till smooth | Drink fresh', 'quick no-cook', 360],
  ['sweet_potato_chaat', 'Sweet potato chaat', 'snack', 'north', 20, 'sweet_potato 150, lemon 5, chilli_powder 0.3, cumin 0.5, salt 0.5', '1 bowl',
    'Boil or roast sweet potato; peel and cube | Toss with lemon, roasted jeera, chilli and salt | Eat warm', 'light budget', 150],
]);

// Jain-friendly mains (no onion, garlic, ginger, potato or other roots)
add([
  ['jain_dal_roti', 'Jain dal tadka with roti', 'lunch dinner', 'north', 30,
    'toor_dal 40, tomato 40, ghee 5, cumin 1, hing 0.2, turmeric 0.5, chilli_powder 0.5, salt 2, atta 60', '1 katori dal + 2 rotis',
    'Pressure-cook dal with turmeric | Temper cumin and hing in ghee; add tomato and chilli | Add the dal and salt; simmer 5 min | Serve with rotis', 'budget',
    360],
  ['paneer_capsicum_roti', 'Paneer capsicum sabzi with roti', 'lunch dinner', 'north', 25,
    'paneer 80, capsicum 80, tomato 60, oil 6, cumin 1, garam_masala 1, turmeric 0.5, salt 2, atta 60', '1 katori sabzi + 2 rotis',
    'Temper cumin in oil | Add capsicum and tomato; cook 4 min | Add spices, salt and paneer cubes; toss 3 min | Serve with rotis', 'high-protein quick', 330],
  ['lauki_chana_dal_rice', 'Lauki chana dal with rice', 'lunch dinner', 'any', 35,
    'chana_dal 35, lauki 120, tomato 30, ghee 5, cumin 1, turmeric 0.5, chilli_powder 0.5, salt 2, rice 60', '1 katori dal + 1 katori rice',
    'Soak chana dal 30 min | Pressure-cook with chopped lauki, tomato and turmeric | Temper cumin in ghee; add chilli and salt | Serve with rice',
    'budget one-pot', 430],
  ['bhindi_roti_curd', 'Bhindi sabzi with roti & curd', 'lunch dinner', 'north', 30,
    'bhindi 150, tomato 30, oil 7, coriander_powder 1, chilli_powder 0.5, turmeric 0.5, salt 2, atta 60, curd 100', '1 katori bhindi + 2 rotis + 100 g curd',
    'Wash, dry and slice bhindi | Stir-fry in oil till no longer sticky | Add tomato, spices and salt; cook 5 min | Serve with rotis and curd', 'budget', 380],
  ['moong_dal_rice', 'Moong dal tadka with rice', 'lunch dinner', 'any', 25,
    'moong_dal 40, tomato 30, ghee 5, cumin 1, hing 0.2, turmeric 0.5, salt 2, rice 60', '1 katori dal + 1 katori rice',
    'Pressure-cook moong dal with turmeric | Temper cumin and hing in ghee; add tomato | Add the dal and salt; simmer 3 min | Serve with rice', 'budget light',
    380],
  ['peas_paneer_pulao', 'Peas & paneer pulao', 'lunch dinner', 'north', 30, 'rice 60, peas 50, paneer 50, ghee 5, cumin 1, garam_masala 1, salt 2, curd 100',
    '1½ katori pulao + 100 g curd',
    'Soak rice 20 min | Fry cumin and whole spices in ghee; add peas and paneer cubes | Add rice, salt and water (1:2); cook covered | Serve with curd',
    'one-pot', 440],
]);

// hearty sides (help a one- or two-meal plate reach the day's calories)
add([
  ['dal_bowl', 'Bowl of dal tadka', 'lunch dinner', 'any', 25, 'toor_dal 35, tomato 30, ghee 5, cumin 1, hing 0.2, turmeric 0.5, salt 1.5', '1 katori dal',
    'Pressure-cook dal with turmeric | Temper cumin and hing in ghee; add tomato | Add the dal and salt; simmer 3 min', 'side budget', 180],
  ['paratha_side', 'Plain parathas', 'breakfast lunch dinner', 'north', 15, 'atta 90, oil 10, salt 1', '2 parathas',
    'Knead atta into a soft dough | Roll, fold and roll again into triangles or rounds | Cook on a hot tawa with a little oil till golden', 'side', 140],
  ['nuts_side', 'Handful of nuts', 'lunch dinner snack', 'any', 1, 'almonds 15, walnuts 10', '1 small handful (25 g)',
    'Portion 25 g of nuts | Eat after the meal or as a snack | Keep to a handful — nuts are calorie-dense', 'side quick no-cook', 25],
]);

// more egg dishes (eggs are fine at any meal)
add([
  ['egg_paratha', 'Anda paratha with curd', 'breakfast lunch dinner', 'north', 20,
    'atta 70, egg 100, onion 20, green_chilli 2, coriander_leaves 3, oil 8, salt 1, curd 100', '2 egg parathas + 100 g curd',
    'Roll out a paratha and cook one side | Pour beaten egg with onion, chilli and coriander over it; flip | ' +
    'Cook with a little oil till golden | Serve with curd', 'high-protein', 300],
]);

// Dish families: the planner never puts two dishes of the same family in one day (e.g. chicken curry with rice + with roti),
// and a meal's protein add-on is never from the main's family. Same main protein + a shared dish word (e.g. "curry") also
// counts as the same dish (see sameDish in foods.js), so only groups the names can't reveal are listed here.
export const RECIPE_FAMILIES = {
  chicken_curry: ['chicken_curry_rice', 'chicken_roti'],
  dal: ['dal_rice', 'jain_dal_roti', 'dal_sabzi_roti', 'moong_dal_rice', 'masoor_dal_rice', 'lauki_chana_dal_rice', 'dal_bowl', 'bhindi_dal_roti'],
  khichdi: ['khichdi', 'millet_khichdi', 'ven_pongal'],
  sambar: ['idli_sambar', 'sambar_rice', 'ragi_mudde_sambar'],
  idli_dosa: ['idli_sambar', 'dosa_chutney', 'uttapam', 'ragi_dosa', 'pesarattu', 'appam_stew'],
  seafood_curry: ['fish_curry_rice', 'machher_jhol', 'prawn_curry_rice'],
  paneer_curry: ['palak_paneer_roti', 'matar_paneer_roti', 'paneer_capsicum_roti', 'peas_paneer_pulao'],
  pulao: ['veg_pulao', 'soya_pulao', 'peas_paneer_pulao', 'quinoa_pulao', 'chicken_biryani'],
  flavoured_rice: ['curd_rice', 'lemon_rice'],
  bhurji_toast: ['egg_bhurji_toast', 'masala_omelette_toast', 'paneer_bhurji_toast', 'tofu_bhurji_toast'],
  cereal_bowl: ['masala_oats', 'oats_porridge', 'overnight_oats', 'muesli_curd', 'cornflakes_milk'],
  paratha: ['paneer_paratha', 'aloo_paratha', 'methi_thepla', 'paratha_side', 'egg_paratha'],
  chilla: ['moong_chilla', 'besan_chilla'],
  roll: ['chicken_wrap', 'paneer_kathi_roll', 'egg_roll'],
  grilled_chicken: ['grilled_chicken', 'chicken_salad'],
  shake: ['whey_shake', 'whey_water', 'plant_protein_shake', 'banana_smoothie', 'milk_glass', 'sattu_drink'],
  fried_rice: ['egg_fried_rice', 'tofu_fried_rice'],
};
