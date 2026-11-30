// Exercise library for Artha Health: ~120 gym / home / bodyweight movements with the muscles they train,
// equipment, movement pattern and a typical rep range, plus a forgiving name matcher that understands Indian
// gym slang ("db", "bb", "ohp", "rdl", "lat pull down", "pec dec", "smith squat", "skull crushers"…).
// Pure data + functions: no DOM, safe to import in Node.
//
// Muscle mapping follows common EMG / anatomy references (e.g. ExRx.net "Exercise Directory"): `primary` = target
// muscles (1 set each for volume), `secondary` = synergists (½ set each — see workouts.js). Rep ranges are typical
// hypertrophy/strength ranges, not rules: heavy compounds lower (3–8), isolation higher (10–20), timed holds in seconds,
// cardio in minutes.

export const MUSCLES = ['chest', 'lats', 'upper_back', 'traps', 'front_delts', 'side_delts', 'rear_delts', 'biceps', 'triceps', 'forearms',
  'quads', 'hamstrings', 'glutes', 'calves', 'abs', 'obliques', 'lower_back'];

export const MUSCLE_LABELS = {
  chest: 'Chest', lats: 'Lats', upper_back: 'Upper back', traps: 'Traps', front_delts: 'Front delts', side_delts: 'Side delts',
  rear_delts: 'Rear delts', biceps: 'Biceps', triceps: 'Triceps', forearms: 'Forearms', quads: 'Quads', hamstrings: 'Hamstrings',
  glutes: 'Glutes', calves: 'Calves', abs: 'Abs', obliques: 'Obliques', lower_back: 'Lower back',
};

/** Muscle → body region, used for push/pull and upper/lower balance. */
export const MUSCLE_REGION = {
  chest: 'push', front_delts: 'push', side_delts: 'push', triceps: 'push',
  lats: 'pull', upper_back: 'pull', traps: 'pull', rear_delts: 'pull', biceps: 'pull', forearms: 'pull',
  quads: 'legs', hamstrings: 'legs', glutes: 'legs', calves: 'legs',
  abs: 'core', obliques: 'core', lower_back: 'core',
};

/** What each profile.equipment setting can use. */
export const EQUIPMENT_SETS = {
  gym: ['barbell', 'dumbbell', 'machine', 'cable', 'bodyweight', 'band', 'kettlebell', 'smith'],
  home: ['dumbbell', 'bodyweight', 'band', 'kettlebell'],
  bodyweight: ['bodyweight'],
};

const ex = (id, name, primary, secondary, equipment, pattern, compound, reps, aliases = [], unit = 'reps') =>
  ({ id, name, aliases, primary, secondary, equipment, pattern, compound, unit, reps });

export const EXERCISES = [
  // ---------------------------------------------------------------- chest
  ex('bench_press', 'Barbell bench press', ['chest'], ['front_delts', 'triceps'], 'barbell', 'push', true, [6, 10],
    ['bench', 'bench press', 'flat bench', 'flat bench press', 'bb bench', 'bb bench press', 'barbell bench', 'chest press barbell']),
  ex('incline_bench_press', 'Incline barbell bench press', ['chest'], ['front_delts', 'triceps'], 'barbell', 'push', true, [6, 10],
    ['incline bench', 'incline bb press', 'incline barbell press', 'incline bench bb']),
  ex('decline_bench_press', 'Decline bench press', ['chest'], ['triceps', 'front_delts'], 'barbell', 'push', true, [6, 10],
    ['decline bench', 'decline press', 'decline bb press']),
  ex('close_grip_bench', 'Close-grip bench press', ['triceps', 'chest'], ['front_delts'], 'barbell', 'push', true, [6, 10],
    ['cgbp', 'close grip bench', 'close grip press', 'close grip bench press', 'narrow grip bench']),
  ex('db_bench_press', 'Dumbbell bench press', ['chest'], ['front_delts', 'triceps'], 'dumbbell', 'push', true, [8, 12],
    ['db press', 'db bench', 'db bench press', 'dumbbell press', 'flat db press', 'flat dumbbell press', 'db chest press', 'dumbbell chest press']),
  ex('incline_db_press', 'Incline dumbbell press', ['chest'], ['front_delts', 'triceps'], 'dumbbell', 'push', true, [8, 12],
    ['incline db press', 'incline db', 'incline dumbbell press', 'incline db bench', 'incline dumbbell bench press', 'incline press']),
  ex('decline_db_press', 'Decline dumbbell press', ['chest'], ['triceps', 'front_delts'], 'dumbbell', 'push', true, [8, 12],
    ['decline db press', 'decline dumbbell press']),
  ex('db_fly', 'Dumbbell fly', ['chest'], ['front_delts'], 'dumbbell', 'isolation', false, [10, 15],
    ['db fly', 'db flyes', 'dumbbell flyes', 'flat fly', 'chest fly', 'flat db fly']),
  ex('incline_db_fly', 'Incline dumbbell fly', ['chest'], ['front_delts'], 'dumbbell', 'isolation', false, [10, 15],
    ['incline fly', 'incline db fly', 'incline flyes']),
  ex('cable_fly', 'Cable fly (crossover)', ['chest'], ['front_delts'], 'cable', 'isolation', false, [10, 15],
    ['cable crossover', 'crossover', 'cable fly', 'cable flyes', 'standing cable fly', 'cable cross']),
  ex('pec_deck', 'Pec deck (machine fly)', ['chest'], ['front_delts'], 'machine', 'isolation', false, [10, 15],
    ['pec dec', 'pec deck', 'pec fly', 'machine fly', 'butterfly', 'fly machine', 'peck deck']),
  ex('chest_press_machine', 'Machine chest press', ['chest'], ['front_delts', 'triceps'], 'machine', 'push', true, [8, 12],
    ['chest press', 'machine chest press', 'seated chest press', 'machine press', 'hammer strength chest press']),
  ex('smith_bench_press', 'Smith machine bench press', ['chest'], ['front_delts', 'triceps'], 'smith', 'push', true, [6, 10],
    ['smith bench', 'smith bench press', 'smith flat press']),
  ex('smith_incline_press', 'Smith machine incline press', ['chest'], ['front_delts', 'triceps'], 'smith', 'push', true, [6, 10],
    ['smith incline', 'smith incline press', 'incline smith press']),
  ex('dip', 'Dip (chest)', ['chest', 'triceps'], ['front_delts'], 'bodyweight', 'push', true, [6, 12],
    ['dips', 'chest dip', 'parallel bar dip', 'weighted dip']),
  ex('push_up', 'Push-up', ['chest'], ['front_delts', 'triceps', 'abs'], 'bodyweight', 'push', true, [10, 25],
    ['pushup', 'push ups', 'press up', 'press ups']),
  ex('incline_push_up', 'Incline push-up', ['chest'], ['front_delts', 'triceps'], 'bodyweight', 'push', true, [10, 25],
    ['incline pushup', 'wall push up', 'table push up']),
  ex('knee_push_up', 'Knee push-up', ['chest'], ['front_delts', 'triceps'], 'bodyweight', 'push', true, [10, 25],
    ['knee pushup', 'kneeling push up']),
  ex('decline_push_up', 'Decline push-up', ['chest', 'front_delts'], ['triceps', 'abs'], 'bodyweight', 'push', true, [8, 20],
    ['decline pushup', 'feet elevated push up']),
  ex('diamond_push_up', 'Diamond push-up', ['triceps', 'chest'], ['front_delts'], 'bodyweight', 'push', true, [8, 20],
    ['diamond pushup', 'close grip push up', 'triangle push up']),
  ex('hindu_push_up', 'Hindu push-up (dand)', ['chest', 'front_delts', 'triceps'], ['lower_back', 'abs'], 'bodyweight', 'push', true, [10, 25],
    ['dand', 'dands', 'hindu pushup', 'dand baithak']),
  ex('band_chest_press', 'Band chest press', ['chest'], ['front_delts', 'triceps'], 'band', 'push', true, [12, 20],
    ['resistance band chest press', 'band press']),

  // ---------------------------------------------------------------- shoulders
  ex('ohp', 'Overhead press', ['front_delts'], ['side_delts', 'triceps', 'upper_back'], 'barbell', 'push', true, [5, 8],
    ['ohp', 'overhead press', 'military press', 'standing press', 'barbell shoulder press', 'bb shoulder press', 'strict press']),
  ex('db_shoulder_press', 'Dumbbell shoulder press', ['front_delts'], ['side_delts', 'triceps'], 'dumbbell', 'push', true, [8, 12],
    ['db shoulder press', 'dumbbell shoulder press', 'seated db press', 'db ohp', 'shoulder press', 'seated dumbbell press']),
  ex('arnold_press', 'Arnold press', ['front_delts'], ['side_delts', 'triceps'], 'dumbbell', 'push', true, [8, 12], ['arnold', 'arnolds']),
  ex('machine_shoulder_press', 'Machine shoulder press', ['front_delts'], ['side_delts', 'triceps'], 'machine', 'push', true, [8, 12],
    ['shoulder press machine', 'machine shoulder press', 'machine ohp']),
  ex('smith_shoulder_press', 'Smith machine shoulder press', ['front_delts'], ['side_delts', 'triceps'], 'smith', 'push', true, [6, 10],
    ['smith shoulder press', 'smith ohp', 'smith military press']),
  ex('landmine_press', 'Landmine press', ['front_delts', 'chest'], ['triceps', 'abs'], 'barbell', 'push', true, [8, 12],
    ['landmine', 'landmine shoulder press']),
  ex('pike_push_up', 'Pike push-up', ['front_delts'], ['triceps', 'side_delts', 'upper_back'], 'bodyweight', 'push', true, [6, 15],
    ['pike pushup', 'pike press']),
  ex('lateral_raise', 'Lateral raise', ['side_delts'], ['traps'], 'dumbbell', 'isolation', false, [12, 20],
    ['lateral raises', 'lat raise', 'side raise', 'side lateral raise', 'side lateral', 'db lateral raise', 'laterals', 'side raises', 'side delt raise']),
  ex('cable_lateral_raise', 'Cable lateral raise', ['side_delts'], ['traps'], 'cable', 'isolation', false, [12, 20],
    ['cable lateral', 'cable lateral raise', 'cable side raise', 'single arm cable lateral']),
  ex('machine_lateral_raise', 'Machine lateral raise', ['side_delts'], ['traps'], 'machine', 'isolation', false, [12, 20],
    ['lateral raise machine', 'machine laterals']),
  ex('band_lateral_raise', 'Band lateral raise', ['side_delts'], ['traps'], 'band', 'isolation', false, [15, 25],
    ['band lateral', 'resistance band lateral raise']),
  ex('front_raise', 'Front raise', ['front_delts'], ['side_delts'], 'dumbbell', 'isolation', false, [10, 15],
    ['front raises', 'db front raise', 'plate front raise', 'plate raise']),
  ex('rear_delt_fly', 'Rear delt fly', ['rear_delts'], ['upper_back'], 'dumbbell', 'isolation', false, [12, 20],
    ['reverse fly', 'rear fly', 'rear delt fly', 'bent over fly', 'reverse flyes', 'bent over lateral raise', 'rear delt raise']),
  ex('reverse_pec_deck', 'Reverse pec deck', ['rear_delts'], ['upper_back'], 'machine', 'isolation', false, [12, 20],
    ['reverse pec dec', 'reverse pec deck', 'rear delt machine', 'reverse machine fly']),
  ex('face_pull', 'Face pull', ['rear_delts'], ['upper_back', 'traps'], 'cable', 'isolation', false, [12, 20],
    ['face pulls', 'rope face pull', 'facepull']),
  ex('band_pull_apart', 'Band pull-apart', ['rear_delts'], ['upper_back', 'traps'], 'band', 'isolation', false, [15, 25],
    ['pull apart', 'band pull aparts', 'band pullapart']),
  ex('upright_row', 'Upright row', ['side_delts', 'traps'], ['biceps', 'front_delts'], 'barbell', 'pull', true, [8, 12],
    ['upright rows', 'bb upright row', 'cable upright row']),
  ex('shrug', 'Barbell shrug', ['traps'], ['forearms'], 'barbell', 'isolation', false, [10, 15], ['shrugs', 'bb shrug', 'barbell shrugs']),
  ex('db_shrug', 'Dumbbell shrug', ['traps'], ['forearms'], 'dumbbell', 'isolation', false, [10, 15], ['db shrug', 'db shrugs', 'dumbbell shrugs']),

  // ---------------------------------------------------------------- back
  ex('pull_up', 'Pull-up', ['lats'], ['biceps', 'upper_back', 'rear_delts', 'forearms'], 'bodyweight', 'pull', true, [5, 12],
    ['pullup', 'pull ups', 'pullups', 'wide grip pull up', 'weighted pull up']),
  ex('chin_up', 'Chin-up', ['lats', 'biceps'], ['upper_back', 'forearms'], 'bodyweight', 'pull', true, [5, 12],
    ['chinup', 'chin ups', 'chins', 'underhand pull up']),
  ex('assisted_pull_up', 'Assisted pull-up (machine)', ['lats'], ['biceps', 'upper_back'], 'machine', 'pull', true, [6, 12],
    ['assisted pullup', 'assisted pull up machine', 'assisted chin up', 'band assisted pull up']),
  ex('lat_pulldown', 'Lat pulldown', ['lats'], ['biceps', 'upper_back', 'rear_delts'], 'cable', 'pull', true, [8, 12],
    ['lat pull down', 'lat pulldown', 'pulldown', 'pull down', 'wide grip pulldown', 'lat pull', 'front pulldown']),
  ex('close_grip_pulldown', 'Close-grip pulldown', ['lats'], ['biceps', 'upper_back'], 'cable', 'pull', true, [8, 12],
    ['v bar pulldown', 'close grip lat pulldown', 'close grip pulldown', 'neutral grip pulldown']),
  ex('straight_arm_pulldown', 'Straight-arm pulldown', ['lats'], ['triceps', 'rear_delts'], 'cable', 'isolation', false, [10, 15],
    ['straight arm pulldown', 'cable pullover', 'straight arm pull down', 'rope pullover']),
  ex('barbell_row', 'Barbell row', ['upper_back', 'lats'], ['rear_delts', 'biceps', 'lower_back'], 'barbell', 'pull', true, [6, 10],
    ['bent over row', 'bb row', 'barbell row', 'bent row', 'pendlay row', 'bent over barbell row', 'yates row']),
  ex('dumbbell_row', 'One-arm dumbbell row', ['lats', 'upper_back'], ['rear_delts', 'biceps'], 'dumbbell', 'pull', true, [8, 12],
    ['db row', 'one arm row', 'single arm row', 'single arm db row', 'one arm db row', 'dumbbell rows', 'kroc row', 'single arm dumbbell row']),
  ex('seated_cable_row', 'Seated cable row', ['upper_back', 'lats'], ['biceps', 'rear_delts'], 'cable', 'pull', true, [8, 12],
    ['cable row', 'seated row', 'low row', 'seated cable rows', 'close grip row']),
  ex('t_bar_row', 'T-bar row', ['upper_back', 'lats'], ['rear_delts', 'biceps', 'lower_back'], 'barbell', 'pull', true, [6, 10],
    ['t bar row', 'tbar row', 't bar', 'landmine row']),
  ex('chest_supported_row', 'Chest-supported row', ['upper_back', 'lats'], ['rear_delts', 'biceps'], 'dumbbell', 'pull', true, [8, 12],
    ['chest supported row', 'incline db row', 'seal row', 'incline bench row']),
  ex('machine_row', 'Machine row', ['upper_back', 'lats'], ['biceps', 'rear_delts'], 'machine', 'pull', true, [8, 12],
    ['machine row', 'hammer strength row', 'seated machine row', 'iso row']),
  ex('inverted_row', 'Inverted row', ['upper_back', 'lats'], ['biceps', 'rear_delts'], 'bodyweight', 'pull', true, [8, 15],
    ['inverted rows', 'australian pull up', 'body row', 'table row', 'bodyweight row']),
  ex('band_row', 'Band row', ['upper_back', 'lats'], ['biceps', 'rear_delts'], 'band', 'pull', true, [12, 20], ['resistance band row', 'band rows']),
  ex('db_pullover', 'Dumbbell pullover', ['lats', 'chest'], ['triceps'], 'dumbbell', 'isolation', false, [10, 15], ['pullover', 'db pullover', 'pullovers']),
  ex('deadlift', 'Deadlift', ['hamstrings', 'glutes', 'lower_back'], ['quads', 'traps', 'forearms', 'upper_back', 'lats'], 'barbell', 'hinge', true, [3, 6],
    ['deadlifts', 'dl', 'conventional deadlift', 'dead lift', 'deads', 'barbell deadlift']),
  ex('sumo_deadlift', 'Sumo deadlift', ['glutes', 'quads', 'hamstrings'], ['lower_back', 'traps', 'forearms'], 'barbell', 'hinge', true, [3, 6],
    ['sumo', 'sumo dl', 'sumo deadlift']),
  ex('trap_bar_deadlift', 'Trap-bar deadlift', ['quads', 'glutes', 'hamstrings'], ['lower_back', 'traps', 'forearms'], 'barbell', 'hinge', true, [4, 8],
    ['trap bar', 'hex bar deadlift', 'trap bar deadlift', 'hex bar']),
  ex('rack_pull', 'Rack pull', ['lower_back', 'glutes', 'traps'], ['hamstrings', 'forearms', 'upper_back'], 'barbell', 'hinge', true, [3, 6],
    ['rack pulls', 'block pull']),
  ex('back_extension', 'Back extension', ['lower_back'], ['glutes', 'hamstrings'], 'bodyweight', 'hinge', false, [10, 20],
    ['hyperextension', 'hyper extension', 'back extensions', 'roman chair', 'hypers', '45 degree back extension']),
  ex('good_morning', 'Good morning', ['hamstrings', 'lower_back'], ['glutes'], 'barbell', 'hinge', true, [8, 12], ['good mornings', 'bb good morning']),
  ex('superman', 'Superman hold', ['lower_back'], ['glutes', 'upper_back'], 'bodyweight', 'core', false, [10, 20], ['supermans', 'superman raise']),

  // ---------------------------------------------------------------- arms
  ex('biceps_curl', 'Dumbbell biceps curl', ['biceps'], ['forearms'], 'dumbbell', 'isolation', false, [8, 12],
    ['curl', 'curls', 'bicep curl', 'biceps curl', 'db curl', 'dumbbell curl', 'alternate curl', 'alternating db curl', 'db bicep curl']),
  ex('barbell_curl', 'Barbell curl', ['biceps'], ['forearms'], 'barbell', 'isolation', false, [8, 12],
    ['bb curl', 'barbell curl', 'standing barbell curl', 'straight bar curl']),
  ex('ez_bar_curl', 'EZ-bar curl', ['biceps'], ['forearms'], 'barbell', 'isolation', false, [8, 12], ['ez curl', 'ez bar curl', 'ez barbell curl']),
  ex('hammer_curl', 'Hammer curl', ['biceps', 'forearms'], [], 'dumbbell', 'isolation', false, [8, 12],
    ['hammer curls', 'hammer', 'db hammer curl', 'hammers', 'cross body hammer curl']),
  ex('preacher_curl', 'Preacher curl', ['biceps'], ['forearms'], 'barbell', 'isolation', false, [8, 12],
    ['preacher', 'preacher curls', 'scott curl', 'ez preacher curl', 'machine preacher curl']),
  ex('incline_db_curl', 'Incline dumbbell curl', ['biceps'], ['forearms'], 'dumbbell', 'isolation', false, [8, 12],
    ['incline curl', 'incline db curl', 'incline dumbbell curls']),
  ex('concentration_curl', 'Concentration curl', ['biceps'], [], 'dumbbell', 'isolation', false, [10, 15],
    ['concentration curls', 'seated concentration curl']),
  ex('cable_curl', 'Cable curl', ['biceps'], ['forearms'], 'cable', 'isolation', false, [10, 15],
    ['cable curls', 'cable bicep curl', 'rope curl', 'cable biceps curl', 'bayesian curl']),
  ex('band_curl', 'Band curl', ['biceps'], ['forearms'], 'band', 'isolation', false, [12, 20], ['resistance band curl', 'band bicep curl']),
  ex('triceps_pushdown', 'Triceps pushdown', ['triceps'], [], 'cable', 'isolation', false, [10, 15],
    ['pushdown', 'pushdowns', 'tricep pushdown', 'triceps pushdown', 'rope pushdown', 'cable pushdown', 'tricep rope', 'push down',
      'tricep push down', 'rope push down', 'v bar pushdown', 'tricep rope pushdown', 'triceps rope']),
  ex('overhead_triceps_extension', 'Overhead triceps extension', ['triceps'], [], 'cable', 'isolation', false, [10, 15],
    ['overhead extension', 'overhead tricep extension', 'french press', 'rope overhead extension', 'cable overhead extension', 'triceps extension']),
  ex('db_overhead_extension', 'Dumbbell overhead triceps extension', ['triceps'], [], 'dumbbell', 'isolation', false, [10, 15],
    ['db overhead extension', 'db tricep extension', 'dumbbell tricep extension', 'seated db extension', 'single arm overhead extension']),
  ex('skull_crusher', 'Skull crusher', ['triceps'], [], 'barbell', 'isolation', false, [8, 12],
    ['skull crushers', 'skullcrusher', 'lying triceps extension', 'lying tricep extension', 'ez skull crusher', 'nose breaker']),
  ex('triceps_kickback', 'Triceps kickback', ['triceps'], [], 'dumbbell', 'isolation', false, [10, 15],
    ['kickback', 'kickbacks', 'tricep kickback', 'db kickback']),
  ex('bench_dip', 'Bench dip', ['triceps'], ['chest', 'front_delts'], 'bodyweight', 'push', true, [10, 20],
    ['bench dips', 'tricep dips', 'chair dip', 'triceps dip']),
  ex('band_pushdown', 'Band triceps pushdown', ['triceps'], [], 'band', 'isolation', false, [12, 20], ['band pushdown', 'resistance band pushdown']),
  ex('wrist_curl', 'Wrist curl', ['forearms'], [], 'dumbbell', 'isolation', false, [12, 20], ['wrist curls', 'forearm curl', 'reverse wrist curl']),
  ex('reverse_curl', 'Reverse curl', ['forearms', 'biceps'], [], 'barbell', 'isolation', false, [10, 15], ['reverse curls', 'reverse grip curl']),
  ex('farmer_walk', 'Farmer\'s walk', ['forearms', 'traps'], ['abs', 'obliques', 'glutes'], 'dumbbell', 'carry', true, [30, 60],
    ['farmers walk', 'farmer carry', 'farmers carry', 'farmer walk'], 'time'),
  ex('dead_hang', 'Dead hang', ['forearms'], ['lats'], 'bodyweight', 'isolation', false, [20, 60], ['hang', 'bar hang'], 'time'),

  // ---------------------------------------------------------------- legs
  ex('squat', 'Barbell back squat', ['quads', 'glutes'], ['hamstrings', 'lower_back', 'abs'], 'barbell', 'squat', true, [5, 8],
    ['squats', 'back squat', 'bb squat', 'barbell squat', 'high bar squat', 'low bar squat', 'back squats']),
  ex('front_squat', 'Front squat', ['quads'], ['glutes', 'upper_back', 'abs'], 'barbell', 'squat', true, [5, 8], ['front squats', 'bb front squat']),
  ex('goblet_squat', 'Goblet squat', ['quads', 'glutes'], ['abs', 'upper_back'], 'dumbbell', 'squat', true, [8, 15],
    ['goblet squats', 'db squat', 'dumbbell squat', 'kb goblet squat', 'kettlebell squat']),
  ex('smith_squat', 'Smith machine squat', ['quads', 'glutes'], ['hamstrings'], 'smith', 'squat', true, [6, 12],
    ['smith squat', 'smith machine squat', 'smith squats']),
  ex('hack_squat', 'Hack squat', ['quads'], ['glutes'], 'machine', 'squat', true, [8, 12], ['hack squats', 'hack squat machine', 'machine hack squat']),
  ex('leg_press', 'Leg press', ['quads', 'glutes'], ['hamstrings'], 'machine', 'squat', true, [8, 12],
    ['leg press machine', 'leg press', '45 degree leg press', 'lp', 'incline leg press']),
  ex('bulgarian_split_squat', 'Bulgarian split squat', ['quads', 'glutes'], ['hamstrings'], 'dumbbell', 'lunge', true, [8, 12],
    ['bss', 'bulgarian', 'bulgarian split squats', 'rear foot elevated split squat', 'rfess', 'split squat']),
  ex('lunge', 'Walking lunge', ['quads', 'glutes'], ['hamstrings', 'calves'], 'dumbbell', 'lunge', true, [8, 12],
    ['lunges', 'walking lunge', 'walking lunges', 'db lunge', 'dumbbell lunges', 'reverse lunge', 'forward lunge']),
  ex('bodyweight_lunge', 'Bodyweight lunge', ['quads', 'glutes'], ['hamstrings'], 'bodyweight', 'lunge', true, [10, 20],
    ['bw lunge', 'bodyweight lunges', 'alternating lunge', 'static lunge']),
  ex('step_up', 'Step-up', ['quads', 'glutes'], ['hamstrings', 'calves'], 'dumbbell', 'lunge', true, [8, 12], ['step ups', 'box step up', 'db step up']),
  ex('leg_extension', 'Leg extension', ['quads'], [], 'machine', 'isolation', false, [10, 15],
    ['leg extensions', 'quad extension', 'leg ext', 'knee extension']),
  ex('leg_curl', 'Lying leg curl', ['hamstrings'], ['calves'], 'machine', 'isolation', false, [10, 15],
    ['leg curl', 'leg curls', 'hamstring curl', 'lying leg curl', 'ham curl', 'prone leg curl']),
  ex('seated_leg_curl', 'Seated leg curl', ['hamstrings'], [], 'machine', 'isolation', false, [10, 15], ['seated leg curls', 'seated hamstring curl']),
  ex('nordic_curl', 'Nordic hamstring curl', ['hamstrings'], ['glutes'], 'bodyweight', 'isolation', false, [3, 8],
    ['nordic', 'nordics', 'nordic curl', 'nordic hamstring curl']),
  ex('rdl', 'Romanian deadlift', ['hamstrings', 'glutes'], ['lower_back', 'forearms'], 'barbell', 'hinge', true, [6, 10],
    ['rdl', 'rdls', 'romanian deadlift', 'romanian dl', 'bb rdl', 'barbell rdl']),
  ex('db_rdl', 'Dumbbell Romanian deadlift', ['hamstrings', 'glutes'], ['lower_back', 'forearms'], 'dumbbell', 'hinge', true, [8, 12],
    ['db rdl', 'dumbbell rdl', 'dumbbell romanian deadlift', 'db romanian deadlift']),
  ex('stiff_leg_deadlift', 'Stiff-leg deadlift', ['hamstrings', 'glutes'], ['lower_back'], 'barbell', 'hinge', true, [6, 10],
    ['sldl', 'stiff leg deadlift', 'stiff legged deadlift', 'straight leg deadlift']),
  ex('single_leg_rdl', 'Single-leg Romanian deadlift', ['hamstrings', 'glutes'], ['lower_back', 'abs'], 'dumbbell', 'hinge', true, [8, 12],
    ['single leg rdl', 'sl rdl', 'one leg rdl', 'single leg deadlift']),
  ex('hip_thrust', 'Barbell hip thrust', ['glutes'], ['hamstrings'], 'barbell', 'hinge', true, [8, 12],
    ['hip thrusts', 'hip thrust', 'barbell hip thrust', 'glute thrust', 'hip thruster', 'bb hip thrust']),
  ex('glute_bridge', 'Glute bridge', ['glutes'], ['hamstrings'], 'bodyweight', 'hinge', false, [12, 20],
    ['glute bridges', 'bridge', 'hip bridge', 'single leg glute bridge']),
  ex('cable_kickback', 'Cable glute kickback', ['glutes'], ['hamstrings'], 'cable', 'isolation', false, [10, 15],
    ['glute kickback', 'cable glute kickback', 'donkey kick', 'donkey kicks']),
  ex('hip_abduction', 'Hip abduction (machine)', ['glutes'], [], 'machine', 'isolation', false, [12, 20],
    ['abductor', 'abduction machine', 'hip abductor', 'outer thigh', 'abductors']),
  ex('banded_side_walk', 'Banded side walk', ['glutes'], [], 'band', 'isolation', false, [12, 20], ['monster walk', 'lateral band walk', 'band walk']),
  ex('kettlebell_swing', 'Kettlebell swing', ['glutes', 'hamstrings'], ['lower_back', 'abs', 'forearms'], 'kettlebell', 'hinge', true, [12, 20],
    ['kb swing', 'kettlebell swings', 'swings', 'kb swings', 'russian swing']),
  ex('calf_raise', 'Standing calf raise', ['calves'], [], 'machine', 'isolation', false, [10, 15],
    ['calf raises', 'calf raise', 'standing calf raise', 'calves', 'calf', 'smith calf raise', 'machine calf raise']),
  ex('seated_calf_raise', 'Seated calf raise', ['calves'], [], 'machine', 'isolation', false, [12, 20], ['seated calf raises', 'seated calves']),
  ex('single_leg_calf_raise', 'Single-leg calf raise', ['calves'], [], 'bodyweight', 'isolation', false, [12, 20],
    ['single leg calf raise', 'bodyweight calf raise', 'step calf raise', 'db calf raise']),
  ex('bodyweight_squat', 'Bodyweight squat', ['quads', 'glutes'], ['hamstrings', 'calves'], 'bodyweight', 'squat', true, [15, 30],
    ['air squat', 'air squats', 'bodyweight squats', 'bw squat', 'baithak', 'baithaks', 'uthak baithak', 'sit stand']),
  ex('jump_squat', 'Jump squat', ['quads', 'glutes'], ['calves', 'hamstrings'], 'bodyweight', 'squat', true, [10, 20], ['jump squats', 'squat jump']),
  ex('pistol_squat', 'Pistol squat', ['quads', 'glutes'], ['hamstrings', 'abs'], 'bodyweight', 'squat', true, [3, 10],
    ['pistol', 'pistols', 'single leg squat']),
  ex('wall_sit', 'Wall sit', ['quads'], ['glutes'], 'bodyweight', 'squat', false, [30, 90], ['wall sits', 'wall squat'], 'time'),
  ex('sumo_squat', 'Sumo squat', ['quads', 'glutes'], ['hamstrings'], 'dumbbell', 'squat', true, [10, 15], ['sumo squats', 'plie squat', 'db sumo squat']),
  ex('band_squat', 'Band squat', ['quads', 'glutes'], ['hamstrings'], 'band', 'squat', true, [15, 25], ['resistance band squat']),
  ex('power_clean', 'Power clean', ['glutes', 'hamstrings', 'traps'], ['quads', 'upper_back', 'calves'], 'barbell', 'hinge', true, [2, 5],
    ['clean', 'power cleans', 'hang clean']),

  // ---------------------------------------------------------------- core
  ex('plank', 'Plank', ['abs'], ['obliques', 'lower_back', 'front_delts'], 'bodyweight', 'core', false, [30, 60],
    ['planks', 'front plank', 'elbow plank', 'forearm plank'], 'time'),
  ex('side_plank', 'Side plank', ['obliques'], ['abs', 'glutes'], 'bodyweight', 'core', false, [20, 45], ['side planks'], 'time'),
  ex('hollow_hold', 'Hollow hold', ['abs'], ['obliques'], 'bodyweight', 'core', false, [20, 45], ['hollow body hold', 'hollow'], 'time'),
  ex('crunch', 'Crunch', ['abs'], [], 'bodyweight', 'core', false, [15, 25], ['crunches', 'ab crunch', 'abs crunch']),
  ex('cable_crunch', 'Cable crunch', ['abs'], ['obliques'], 'cable', 'core', false, [10, 15], ['cable crunches', 'rope crunch', 'kneeling cable crunch']),
  ex('hanging_leg_raise', 'Hanging leg raise', ['abs'], ['obliques', 'forearms'], 'bodyweight', 'core', false, [8, 15],
    ['hanging leg raises', 'hanging knee raise', 'knee raises', 'hanging knee raises', 'captain chair', 'captains chair']),
  ex('lying_leg_raise', 'Lying leg raise', ['abs'], [], 'bodyweight', 'core', false, [10, 20], ['leg raise', 'leg raises', 'lying leg raises']),
  ex('russian_twist', 'Russian twist', ['obliques'], ['abs'], 'bodyweight', 'core', false, [15, 30], ['russian twists', 'twists']),
  ex('bicycle_crunch', 'Bicycle crunch', ['abs', 'obliques'], [], 'bodyweight', 'core', false, [15, 30], ['bicycle crunches', 'bicycles', 'cycle crunch']),
  ex('ab_wheel', 'Ab wheel rollout', ['abs'], ['lats', 'obliques'], 'bodyweight', 'core', false, [6, 15],
    ['ab rollout', 'ab wheel', 'ab roller', 'rollout', 'rollouts', 'ab wheel rollouts']),
  ex('mountain_climber', 'Mountain climber', ['abs'], ['front_delts', 'quads'], 'bodyweight', 'core', false, [20, 40], ['mountain climbers']),
  ex('dead_bug', 'Dead bug', ['abs'], ['obliques'], 'bodyweight', 'core', false, [10, 20], ['dead bugs', 'deadbug']),
  ex('sit_up', 'Sit-up', ['abs'], ['obliques'], 'bodyweight', 'core', false, [15, 25], ['situp', 'sit ups', 'situps']),
  ex('pallof_press', 'Pallof press', ['obliques', 'abs'], [], 'cable', 'core', false, [10, 15], ['pallof', 'anti rotation press']),
  ex('woodchopper', 'Cable woodchopper', ['obliques'], ['abs'], 'cable', 'core', false, [10, 15], ['woodchop', 'woodchoppers', 'wood chop', 'cable chop']),

  // ---------------------------------------------------------------- cardio & conditioning (minutes; not counted as muscle sets)
  ex('running', 'Running', ['quads', 'calves'], ['hamstrings', 'glutes'], 'bodyweight', 'cardio', false, [20, 45],
    ['run', 'jog', 'jogging', 'treadmill', 'treadmill run', 'outdoor run'], 'time'),
  ex('walking', 'Walking', ['calves'], ['quads', 'glutes'], 'bodyweight', 'cardio', false, [20, 60],
    ['walk', 'brisk walk', 'incline walk', 'treadmill walk', 'incline treadmill walk', 'evening walk', 'morning walk'], 'time'),
  ex('cycling', 'Cycling', ['quads'], ['glutes', 'calves', 'hamstrings'], 'machine', 'cardio', false, [20, 45],
    ['cycle', 'bike', 'stationary bike', 'spin', 'spinning', 'cycling', 'exercise bike'], 'time'),
  ex('rowing_machine', 'Rowing machine', ['upper_back', 'quads'], ['lats', 'hamstrings', 'biceps'], 'machine', 'cardio', false, [10, 30],
    ['rower', 'erg', 'rowing', 'row machine', 'rowing machine'], 'time'),
  ex('elliptical', 'Elliptical', ['quads'], ['glutes', 'calves'], 'machine', 'cardio', false, [20, 40], ['cross trainer', 'elliptical trainer'], 'time'),
  ex('stair_climber', 'Stair climber', ['quads', 'glutes'], ['calves'], 'machine', 'cardio', false, [10, 30],
    ['stairmaster', 'stair master', 'stepper', 'stair climbing', 'stairs'], 'time'),
  ex('jump_rope', 'Jump rope', ['calves'], ['quads', 'front_delts'], 'bodyweight', 'cardio', false, [5, 15],
    ['skipping', 'skipping rope', 'jumping rope', 'rope skipping', 'skip'], 'time'),
  ex('swimming', 'Swimming', ['lats', 'front_delts'], ['upper_back', 'quads'], 'bodyweight', 'cardio', false, [20, 45], ['swim', 'laps'], 'time'),
  ex('hiit', 'HIIT circuit', ['quads'], ['glutes', 'abs'], 'bodyweight', 'cardio', false, [10, 25], ['hiit', 'circuit', 'tabata', 'interval training'], 'time'),
  ex('yoga', 'Yoga', ['abs'], ['hamstrings', 'lower_back'], 'bodyweight', 'cardio', false, [20, 60], ['yoga session', 'stretching', 'mobility'], 'time'),
  ex('surya_namaskar', 'Surya namaskar', ['abs'], ['front_delts', 'hamstrings', 'quads'], 'bodyweight', 'cardio', false, [6, 12],
    ['surya namaskar', 'sun salutation', 'suryanamaskar', 'surya namaskars', 'sun salutations']),
  ex('burpee', 'Burpee', ['quads', 'chest'], ['front_delts', 'abs', 'glutes'], 'bodyweight', 'cardio', false, [10, 20], ['burpees']),
  ex('jumping_jack', 'Jumping jack', ['calves'], ['side_delts', 'quads'], 'bodyweight', 'cardio', false, [20, 50], ['jumping jacks', 'star jumps']),
];

const BY_ID = new Map(EXERCISES.map((e) => [e.id, e]));

/** Exercise by id, or null. */
export const exerciseById = (id) => (id && BY_ID.get(id)) || null;

/** 'push' | 'pull' | 'legs' | 'core' | 'cardio' — from the first primary muscle (cardio by pattern). */
export function regionOf(x) {
  if (!x) return null;
  if (x.pattern === 'cardio') return 'cardio';
  return MUSCLE_REGION[x.primary[0]] || 'core';
}

/** True for leg-dominant movements (bigger load jumps, longer recovery). */
export const isLowerBody = (x) => !!x && (['squat', 'hinge', 'lunge'].includes(x.pattern) || regionOf(x) === 'legs');

/** Allowed equipment list for 'gym' | 'home' | 'bodyweight' | an explicit array. Unknown → everything. */
export function equipmentList(equipment) {
  if (Array.isArray(equipment) && equipment.length) return equipment;
  return EQUIPMENT_SETS[equipment] || EQUIPMENT_SETS.gym;
}

// ---------------------------------------------------------------- name matching

const SYNONYMS = {
  db: 'dumbbell', dbs: 'dumbbell', dumbell: 'dumbbell', dumbel: 'dumbbell', dumbbel: 'dumbbell', bb: 'barbell', kb: 'kettlebell',
  tricep: 'triceps', tri: 'triceps', bicep: 'biceps', incl: 'incline', decl: 'decline', ext: 'extension', extn: 'extension', lat: 'lat',
  flye: 'fly', flie: 'fly', machin: 'machine', mach: 'machine', bw: 'bodyweight', ez: 'ez', hammerstrength: 'hammer strength',
  rdls: 'rdl', ohps: 'ohp', dl: 'dl', bulgarians: 'bulgarian', sqaut: 'squat', squart: 'squat', benchpress: 'bench press',
};
const JOINS = [['pull down', 'pulldown'], ['push down', 'pushdown'], ['pull up', 'pullup'], ['push up', 'pushup'], ['press up', 'pushup'],
  ['chin up', 'chinup'], ['sit up', 'situp'], ['step up', 'stepup'], ['dead lift', 'deadlift'], ['pec dec', 'pecdeck'], ['pec deck', 'pecdeck'],
  ['peck deck', 'pecdeck'], ['skull crusher', 'skullcrusher'], ['hyper extension', 'hyperextension'], ['t bar', 'tbar'], ['face pull', 'facepull'],
  ['pull over', 'pullover'], ['kick back', 'kickback'], ['cross over', 'crossover'], ['work out', 'workout']];
const KEEP = new Set(['press', 'biceps', 'triceps', 'abs', 'cross', 'glutes', 'swiss', 'plus', 'chess', 'lats']);

function singular(w) {
  if (w.length <= 3 || KEEP.has(w)) return w === 'lats' ? 'lat' : w === 'glutes' ? 'glute' : w;
  if (w === 'calves') return 'calf';
  if (/ies$/.test(w)) return w.slice(0, -3) + 'y';
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(sh|ch|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

/** Normalise an exercise name: lower case, synonyms, singular words, joined compounds ("pull ups" → "pullup"). */
export function normName(s) {
  let t = String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/&/g, ' and ')
    .replace(/\b(1|one|single)[\s-]*(arm|leg|hand)(ed)?\b/g, 'single $2')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  if (!t) return '';
  t = t.split(' ').map((w) => SYNONYMS[w] || w).map(singular).map((w) => SYNONYMS[w] || w).join(' ');
  for (const [a, b] of JOINS) t = t.replace(new RegExp(`\\b${a}\\b`, 'g'), b);
  return t.replace(/\s+/g, ' ').trim();
}

// Optimal-string-alignment distance (Levenshtein + adjacent transpositions), capped for speed.
function osa(a, b, cap = 3) {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

let INDEX = null;
function index() {
  if (INDEX) return INDEX;
  INDEX = [];
  EXERCISES.forEach((x, order) => {
    const seen = new Set();
    for (const raw of [x.id.replace(/_/g, ' '), x.name, ...x.aliases]) {
      const key = normName(raw);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      INDEX.push({ x, key, tokens: key.split(' '), compact: key.replace(/ /g, ''), order });
    }
  });
  return INDEX;
}

function tokenSim(q, k) {
  if (q === k) return 1;
  if (q.length >= 4 && k.startsWith(q)) return 0.85;
  if (q.length >= 5 && k.length >= 5 && osa(q, k, 1) <= 1) return 0.85;
  return 0;
}

// Words that describe how a lift is done rather than which lift it is ("flat barbell bench press" is still bench press).
const MODIFIERS = new Set(['flat', 'standing', 'seated', 'heavy', 'light', 'barbell', 'dumbbell', 'machine', 'cable', 'wide', 'close', 'narrow',
  'grip', 'neutral', 'strict', 'slow', 'tempo', 'paused', 'pause', 'explosive', 'weighted', 'normal', 'regular', 'conventional', 'single',
  'double', 'alternate', 'alternating', 'both', 'arm', 'hand', 'each', 'side', 'full', 'partial', 'half', 'my', 'the', 'a', 'and', 'with', 'on',
  'working', 'top', 'backoff', 'medium', 'hard', 'easy', 'rope', 'bar', 'straight', 'v', 'plate', 'kg', 'lb', 'set', 'rep', 'warmup', 'superset',
  'drop', 'dropset', 'giant', 'hammer', 'strength', 'smith', 'band', 'resistance', 'bodyweight', 'kettlebell', 'ez', 'low', 'high', 'mid',
  'overhand', 'underhand', 'reverse', 'pronated', 'supinated', 'unilateral', 'bilateral', 'iso', 'lateral']);

function scoreKey(q, qTokens, qCompact, e) {
  if (e.key === q) return { score: 100, strong: true };
  if (e.compact === qCompact) return { score: 98, strong: true };
  if (qCompact.length >= 5 && osa(qCompact, e.compact, 2) <= (qCompact.length >= 9 ? 2 : 1)) return { score: 90, strong: true };
  const kt = e.tokens;
  if (qTokens.every((w) => kt.includes(w))) return { score: 80 - 3 * (kt.length - qTokens.length), strong: true };
  if (kt.every((w) => qTokens.includes(w))) {
    const extras = qTokens.filter((w) => !kt.includes(w));
    const plain = extras.filter((w) => !MODIFIERS.has(w)).length;
    const core = kt.filter((w) => !MODIFIERS.has(w)).length;
    const score = (kt.length === 1 ? 62 : 72) - 2 * (extras.length - plain) - 6 * plain + 2 * core;
    return { score, strong: plain === 0 && core > 0 };
  }
  let sum = 0;
  const used = new Set();
  for (const w of qTokens) {
    let best = 0;
    let bestI = -1;
    kt.forEach((k, i) => {
      if (used.has(i)) return;
      const s = tokenSim(w, k);
      if (s > best) { best = s; bestI = i; }
    });
    if (bestI >= 0) used.add(bestI);
    sum += best;
  }
  const soft = sum / qTokens.length;
  const cover = used.size / kt.length;
  return { score: soft >= 0.6 ? 75 * soft * (0.5 + 0.5 * cover) : 0, strong: soft >= 0.9 && cover === 1 };
}

/** Ranked matches for a free-text name: [{ exercise, score, strong }] (best first). Empty query lists everything allowed. */
export function searchExercises(query, { limit = 10, equipment, muscle } = {}) {
  const q = normName(query);
  const allowed = equipment ? new Set(equipmentList(equipment)) : null;
  const best = new Map();
  const qTokens = q ? q.split(' ') : [];
  const qCompact = q.replace(/ /g, '');
  for (const e of index()) {
    if (allowed && !allowed.has(e.x.equipment)) continue;
    if (muscle && !e.x.primary.includes(muscle) && !e.x.secondary.includes(muscle)) continue;
    const s = q ? scoreKey(q, qTokens, qCompact, e) : { score: 50, strong: false };
    if (s.score <= 0) continue;
    const prev = best.get(e.x.id);
    if (!prev || s.score > prev.score) best.set(e.x.id, { exercise: e.x, score: s.score, strong: s.strong, order: e.order });
  }
  return [...best.values()].sort((a, b) => b.score - a.score || a.order - b.order).slice(0, limit)
    .map(({ exercise, score, strong }) => ({ exercise, score: Math.round(score), strong }));
}

/**
 * Best match with confidence: { exercise, score, strong } | null. `strong` = the name clearly is this exercise
 * ("flat barbell bench press" → bench_press); weak = a close relative ("Zercher squat" ~ squat) — callers keep the user's
 * name for weak matches but may use the exercise for muscle maths.
 */
export function matchExercise(name) {
  if (!name) return null;
  if (BY_ID.has(name)) return { exercise: BY_ID.get(name), score: 100, strong: true };
  const [top] = searchExercises(name, { limit: 1 });
  return top && top.score >= 55 ? top : null;
}

/**
 * Fuzzy lookup: 'bench' → bench_press, 'db press' → db_bench_press, 'ohp', 'rdl', 'lat pull down', 'pec dec', 'skull crushers'…
 * Returns the exercise object (use `.id`) or null when nothing is a confident match.
 */
export function findExercise(name) {
  const m = matchExercise(name);
  return m ? m.exercise : null;
}

const MUSCLE_HINTS = [
  ['chest', /\b(chest|pec|pecs|bench|fly|flye|flyes|crossover|push\s*up|pushup|dip|dips)\b/i],
  ['quads', /\b(squat|squats|quad|quads|leg\s*press|leg\s*ext|lunge|lunges|split\s*squat|hack|sissy|step\s*up)\b/i],
  ['hamstrings', /\b(hamstring|hamstrings|rdl|romanian|leg\s*curl|nordic|good\s*morning|stiff\s*leg)\b/i],
  ['glutes', /\b(glute|glutes|hip\s*thrust|bridge|kickback|abduct|sumo)\b/i],
  ['calves', /\b(calf|calves|soleus|tibialis)\b/i],
  ['lats', /\b(lat|lats|pulldown|pull\s*down|pull\s*up|pullup|chin\s*up|chinup|pullover)\b/i],
  ['upper_back', /\b(row|rows|rowing|back|t[\s-]*bar|inverted|seal\s*row)\b/i],
  ['traps', /\b(trap|traps|shrug|shrugs|upright\s*row|farmer)\b/i],
  ['side_delts', /\b(lateral\s*raise|side\s*raise|side\s*delt|lu\s*raise)\b/i],
  ['rear_delts', /\b(rear\s*delt|face\s*pull|reverse\s*fly|reverse\s*pec)\b/i],
  ['front_delts', /\b(shoulder|delt|delts|ohp|overhead|military|arnold|front\s*raise|landmine\s*press)\b/i],
  ['biceps', /\b(bicep|biceps|curl|curls|preacher|hammer|concentration|spider)\b/i],
  ['triceps', /\b(tricep|triceps|pushdown|push\s*down|skull|extension|kickback|close\s*grip|jm\s*press)\b/i],
  ['forearms', /\b(forearm|forearms|wrist|grip|reverse\s*curl)\b/i],
  ['obliques', /\b(oblique|obliques|side\s*plank|woodchop|russian\s*twist|pallof)\b/i],
  ['lower_back', /\b(lower\s*back|hyperextension|back\s*ext|deadlift|superman|bird\s*dog)\b/i],
  ['abs', /\b(ab|abs|core|crunch|plank|sit\s*up|situp|leg\s*raise|hollow|v[\s-]*up|dragon\s*flag|dead\s*bug)\b/i],
];

/** Best-effort muscle group inference for custom / unlisted gym exercises (returns MUSCLES key or null). */
export function inferMuscleGroup(name) {
  const s = String(name || '').trim();
  if (!s) return null;
  for (const [muscle, re] of MUSCLE_HINTS) if (re.test(s)) return muscle;
  return null;
}
