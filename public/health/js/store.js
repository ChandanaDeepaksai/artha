// Artha Health state store: profile, weight, food, workouts, meds, doses, daily, plans.
import { useState, useEffect } from './kit.js';
import { dailyTargets } from './core/nutrition.js';
import { ewmaTrend, adaptiveTdee } from './core/weight.js';
import { dayTotals } from './core/foods.js';
import { planDay } from './core/meal-planner.js';
import * as repo from './repo.js';
import * as demo from './demo.js';

let _state = {
  phase: 'boot',
  mode: repo.isDemo() ? 'demo' : 'cloud',
  user: null,
  profile: null,
  weights: [],
  foodLog: [],
  workouts: [],
  meds: [],
  doses: [],
  daily: [],
  plans: [],
  selectedDate: new Date().toISOString().slice(0, 10),
  error: null,
};

const _listeners = new Set();
function notify() { _listeners.forEach((fn) => fn({ ..._state })); }
export function setState(patch) { Object.assign(_state, patch); notify(); }

export function useStore() {
  const [s, setS] = useState(_state);
  useEffect(() => {
    _listeners.add(setS);
    return () => _listeners.delete(setS);
  }, []);
  const targets = s.profile ? dailyTargets(s.profile) : { kcal: 2000, protein: 120, carbs: 220, fat: 65, water: 2500, steps: 8000, sleep: 450 };
  const todayStr = s.selectedDate || new Date().toISOString().slice(0, 10);
  const todayFood = (s.foodLog || []).filter((f) => f.date === todayStr);
  const intake = dayTotals(todayFood);
  const weightTrend = ewmaTrend(s.weights || []);
  const realTdee = adaptiveTdee(s.weights || [], s.foodLog || []);
  const plan = s.profile ? planDay(s.profile, todayStr) : [];
  return { ...s, targets, intake, todayFood, weightTrend, realTdee, plan };
}

export async function boot() {
  if (repo.isDemo()) {
    const todayStr = new Date().toISOString().slice(0, 10);
    setState({
      phase: 'ready',
      mode: 'demo',
      profile: demo.getDemoProfile(),
      weights: demo.getDemoWeights(todayStr),
      foodLog: demo.getDemoMeals(todayStr),
      workouts: demo.getDemoWorkouts(todayStr),
      meds: demo.getDemoMeds(),
      doses: demo.getDemoDoses(todayStr),
      daily: demo.getDemoDaily(todayStr),
      plans: demo.getDemoPlans(todayStr),
    });
    return;
  }
  const sb = window.supabaseClient;
  if (!sb) { setState({ phase: 'ready', mode: 'demo' }); return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { setState({ phase: 'auth' }); return; }
  const res = await repo.loadAll(session.user.id);
  if (res.mode === 'not_setup') { setState({ phase: 'not_setup', user: session.user }); return; }
  if (res.mode === 'error') { setState({ phase: 'error', error: res.error }); return; }
  setState({ phase: 'ready', mode: 'cloud', user: session.user, ...res.data });
}

export async function saveProfile(profile) {
  const saved = await repo.saveProfile(_state.user?.id, profile);
  setState({ profile: saved });
}

export async function addFood(entry) {
  const row = { id: crypto.randomUUID(), date: _state.selectedDate, ...entry };
  await repo.addRow('health_food_log', _state.user?.id, row);
  setState({ foodLog: [row, ..._state.foodLog] });
}

export async function deleteFood(id) {
  await repo.deleteRow('health_food_log', id);
  setState({ foodLog: _state.foodLog.filter((f) => f.id !== id) });
}

export async function addWeight(kg, notes = '') {
  const row = { id: crypto.randomUUID(), date: _state.selectedDate, kg: +kg, notes };
  await repo.addRow('health_weight', _state.user?.id, row);
  setState({ weights: [row, ..._state.weights] });
}

export async function addWorkout(entry) {
  const row = { id: crypto.randomUUID(), date: _state.selectedDate, ...entry };
  await repo.addRow('health_workouts', _state.user?.id, row);
  setState({ workouts: [row, ..._state.workouts] });
}

export async function logDose(medId, time, status) {
  const row = { id: crypto.randomUUID(), med_id: medId, date: _state.selectedDate, time, status };
  await repo.addRow('health_doses', _state.user?.id, row);
  const meds = _state.meds.map((m) => (m.id === medId && status === 'taken' && m.stock > 0 ? { ...m, stock: m.stock - 1 } : m));
  setState({ doses: [row, ..._state.doses], meds });
}

export async function addWater(ml) {
  const d = _state.selectedDate;
  const existing = _state.daily.find((x) => x.date === d);
  if (existing) {
    const updated = { ...existing, water_ml: (existing.water_ml || 0) + ml };
    setState({ daily: _state.daily.map((x) => (x.date === d ? updated : x)) });
  } else {
    const row = { id: crypto.randomUUID(), date: d, water_ml: ml, steps: 0, sleep_min: 0 };
    await repo.addRow('health_daily', _state.user?.id, row);
    setState({ daily: [row, ..._state.daily] });
  }
}
