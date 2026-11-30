-- Artha Health schema: 8 per-user tables with owner RLS + server-only reminder log.
CREATE TABLE IF NOT EXISTS health_profile (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  name text, age int, sex text, height numeric, weight numeric, goal_weight numeric,
  goal text, activity text, diet text, allergies text[], meals_per_day int DEFAULT 3,
  eating_window text DEFAULT '08:00-21:00', split text DEFAULT 'ppl', updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS health_weight (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date date NOT NULL, kg numeric NOT NULL, notes text, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS health_food_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date date NOT NULL, meal int, name text NOT NULL, grams numeric, kcal numeric, protein numeric, carbs numeric, fat numeric, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS health_workouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date date NOT NULL, text text, exercises jsonb, created_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS health_meds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name text NOT NULL, times text[], days int[], food_rule text, stock int, active bool DEFAULT true
);
CREATE TABLE IF NOT EXISTS health_doses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  med_id uuid REFERENCES health_meds(id) ON DELETE CASCADE,
  date date NOT NULL, time text NOT NULL, status text CHECK (status IN ('taken','skipped','missed')),
  UNIQUE (user_id, med_id, date, time)
);
CREATE TABLE IF NOT EXISTS health_daily (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date date NOT NULL, water_ml int DEFAULT 0, steps int DEFAULT 0, sleep_min int DEFAULT 0, heart_rate int, source text,
  UNIQUE (user_id, date)
);
CREATE TABLE IF NOT EXISTS health_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  date date NOT NULL, plan jsonb, locked_meals jsonb, UNIQUE (user_id, date)
);
CREATE TABLE IF NOT EXISTS health_reminder_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  med_id uuid, sent_at timestamptz DEFAULT now(), channel text, action text
);

ALTER TABLE health_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_weight ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_food_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_meds ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_doses ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_plans ENABLE ROW LEVEL SECURITY;

CREATE POLICY health_profile_owner ON health_profile USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_weight_owner ON health_weight USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_food_log_owner ON health_food_log USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_workouts_owner ON health_workouts USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_meds_owner ON health_meds USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_doses_owner ON health_doses USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_daily_owner ON health_daily USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());
CREATE POLICY health_plans_owner ON health_plans USING (user_id = auth.uid()) WITH CHECK (user_id = auth.uid());

ALTER PUBLICATION supabase_realtime ADD TABLE health_doses;
