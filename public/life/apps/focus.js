// Artha Focus — daily habits (auto-completed live from Artha Health & Artha Money + custom streaks),
// Pomodoro deep-work timer, tasks, mood journal and cross-app correlation insights.
import { html, useState, useEffect, useMemo, cx } from '../../js/lib/ui.js';
import { Card, Icon, Button, Badge, Field, Modal, Empty } from '../../js/components/common.js';
import { Ring } from '../../js/components/charts.js';
import { todayStr, addDays } from '../../js/lib/dates.js';
import { uuid } from '../../js/lib/util.js';
import { useL, updateData, openModal, closeModal, toast } from '../store.js';
import { mountLifeApp, Kpi } from '../shell.js';
import { evaluateAutoHabits, habitStreak, crossAppCorrelations, focusScore } from '../core/focus.js';

const MOODS = [
  { id: 'great', label: 'Energised', icon: 'bolt' },
  { id: 'good', label: 'Steady', icon: 'sentiment_satisfied' },
  { id: 'tired', label: 'Tired', icon: 'bedtime' },
  { id: 'stressed', label: 'Stressed', icon: 'psychology' },
];

function seedFocus(bridge, { empty } = {}) {
  const t0 = todayStr();
  if (empty) return { habits: [], tasks: [], journal: {}, pomoMinutes: {} };
  const days = (offs) => offs.map((n) => addDays(t0, n));
  return {
    habits: [
      { id: 'hb1', title: 'Read 20 pages', icon: 'menu_book', dates: days([-6, -5, -4, -3, -2, -1]) },
      { id: 'hb2', title: '10 min meditation', icon: 'self_improvement', dates: days([-5, -3, -2, -1, 0]) },
      { id: 'hb3', title: 'No phone 30 min before bed', icon: 'bedtime', dates: days([-4, -2, -1]) },
    ],
    tasks: [
      { id: 'tk1', title: 'Review quarterly SIP & tax-loss harvest list', done: false, tag: 'Money' },
      { id: 'tk2', title: 'Complete Push day + 160 g protein target', done: false, tag: 'Health' },
      { id: 'tk3', title: 'Prep slides for Monday design review', done: true, tag: 'Work' },
    ],
    journal: { [t0]: { mood: 'good', win: 'Hit morning workout before work and stayed on budget.', note: '' } },
    pomoMinutes: { [t0]: 50, [addDays(t0, -1)]: 75 },
  };
}

function AddHabitModal() {
  const [title, setTitle] = useState('');
  const [err, setErr] = useState('');
  async function save(e) {
    e.preventDefault();
    if (!title.trim()) { setErr('Name your habit'); return; }
    await updateData((d) => { d.habits = [...(d.habits || []), { id: uuid(), title: title.trim(), icon: 'star', dates: [] }]; return d; }, 'Habit added');
    closeModal();
  }
  return html`<${Modal} title="New habit" size="narrow" onClose=${closeModal}
    footer=${html`<${Button} variant="ghost" onClick=${closeModal}>Cancel<//><${Button} icon="add" onClick=${save}>Add habit<//>`}>
    <form class="col gap-12" onSubmit=${save} noValidate>
      <${Field} label="Habit" error=${err}><input class="input" placeholder="e.g. Read 20 pages, Journal, Stretch 10 min" value=${title} onInput=${(e) => { setTitle(e.currentTarget.value); setErr(''); }} /><//>
    </form>
  <//>`;
}

function TodayFocusPage() {
  const s = useL();
  const t0 = todayStr();
  const auto = useMemo(() => evaluateAutoHabits(t0, s.bridge), [t0, s.bridge]);
  const habits = s.data.habits || [];
  const tasks = s.data.tasks || [];
  const pomoToday = Number((s.data.pomoMinutes || {})[t0]) || 0;
  const [newTask, setNewTask] = useState('');

  // Pomodoro state
  const [secs, setSecs] = useState(25 * 60);
  const [running, setRunning] = useState(false);
  useEffect(() => {
    if (!running) return undefined;
    const id = setInterval(() => {
      setSecs((v) => {
        if (v <= 1) {
          setRunning(false);
          updateData((d) => { d.pomoMinutes = { ...(d.pomoMinutes || {}), [t0]: (Number((d.pomoMinutes || {})[t0]) || 0) + 25 }; return d; }, '25 min focus session logged!');
          return 25 * 60;
        }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [running, t0]);

  const manualDone = habits.filter((h) => (h.dates || []).includes(t0)).length;
  const autoDone = auto.filter((a) => a.done).length;
  const score = focusScore({ habitsDone: manualDone + autoDone, habitsTotal: habits.length + auto.length, pomoMinutes: pomoToday, tasksDone: tasks.filter((x) => x.done).length, tasksTotal: tasks.length });

  const toggleHabit = (id) => updateData((d) => {
    d.habits = (d.habits || []).map((h) => {
      if (h.id !== id) return h;
      const has = (h.dates || []).includes(t0);
      return { ...h, dates: has ? h.dates.filter((x) => x !== t0) : [...(h.dates || []), t0] };
    });
    return d;
  });

  const addTask = async (e) => {
    e.preventDefault();
    if (!newTask.trim()) return;
    await updateData((d) => { d.tasks = [{ id: uuid(), title: newTask.trim(), done: false, tag: 'Focus' }, ...(d.tasks || [])]; return d; });
    setNewTask('');
  };

  const toggleTask = (id) => updateData((d) => { d.tasks = (d.tasks || []).map((t) => (t.id === id ? { ...t, done: !t.done } : t)); return d; });
  const delTask = (id) => updateData((d) => { d.tasks = (d.tasks || []).filter((t) => t.id !== id); return d; });

  const mm = String(Math.floor(secs / 60)).padStart(2, '0');
  const ss = String(secs % 60).padStart(2, '0');

  return html`<div class="stack">
    <div class="l-kpis">
      <${Kpi} label="Focus score" value=${`${score}/100`} sub="Habits + deep work + tasks" icon="auto_awesome" tone=${score >= 70 ? 'pos' : ''} />
      <${Kpi} label="Auto-habits" value=${`${autoDone}/${auto.length}`} sub="Live from Health & Money" icon="bolt" tone=${autoDone >= auto.length - 1 ? 'pos' : ''} />
      <${Kpi} label="Custom habits" value=${`${manualDone}/${habits.length}`} sub="Checked off today" icon="task_alt" />
      <${Kpi} label="Deep work today" value=${`${pomoToday} min`} sub="Goal: 90 min / day" icon="timer" />
    </div>

    <div class="grid">
      <${Card} class="span-7" title="Auto-tracked habits (live)" sub="Completed automatically from your Artha Health and Artha Money activity">
        <div class="col gap-8">${auto.map((a) => html`<div class=${cx('l-habit-row', a.done && 'done')} key=${a.key}>
          <button type="button" class=${cx('l-habit-chk', a.done && 'on')} disabled aria-label=${a.title}><${Icon} name=${a.done ? 'check' : a.icon} size=${16} /></button>
          <div class="grow"><b>${a.title}</b><div class="xs muted">${a.detail}</div></div>
          <${Badge} tone=${a.done ? 'pos' : ''}>${a.source}<//>
        </div>`)}</div>

        <div class="divider"></div>
        <div class="row between mb-8"><b>Your custom habits</b><${Button} size="sm" variant="secondary" icon="add" onClick=${() => openModal('add-habit')}>Add habit<//></div>
        ${habits.length ? html`<div class="col gap-8">${habits.map((h) => {
          const st = habitStreak(h.dates, t0);
          const on = (h.dates || []).includes(t0);
          return html`<div class=${cx('l-habit-row', on && 'done')} key=${h.id}>
            <button type="button" class=${cx('l-habit-chk', on && 'on')} onClick=${() => toggleHabit(h.id)} aria-label=${`Toggle ${h.title}`} aria-pressed=${on}>${on && html`<${Icon} name="check" size=${16} />`}</button>
            <div class="grow"><b>${h.title}</b><div class="xs muted">Streak ${st.current}d · best ${st.best}d</div></div>
            <div class="l-dots" title="Last 7 days">${st.last7.map((d) => html`<i class=${d.done ? 'on' : ''} title=${d.date}></i>`)}</div>
          </div>`;
        })}</div>` : html`<p class="xs muted">No custom habits yet — add one to start tracking streaks.</p>`}
      <//>

      <div class="span-5 stack">
        <${Card} title="Pomodoro timer" sub="25-minute deep-work blocks">
          <div class="l-pomo">
            <${Ring} value=${1 - secs / (25 * 60)} size=${148} thickness=${10} color="#0e5a4a">
              <div class="l-pomo-time">${mm}:${ss}</div>
            <//>
            <div class="row gap-8">
              <${Button} icon=${running ? 'pause' : 'play_arrow'} onClick=${() => setRunning(!running)}>${running ? 'Pause' : 'Start 25m'}<//>
              <${Button} variant="secondary" icon="refresh" onClick=${() => { setRunning(false); setSecs(25 * 60); }}>Reset<//>
              <${Button} variant="ghost" size="sm" onClick=${() => updateData((d) => { d.pomoMinutes = { ...(d.pomoMinutes || {}), [t0]: (Number((d.pomoMinutes || {})[t0]) || 0) + 25 }; return d; }, '+25 min logged')}>+25m<//>
            </div>
          </div>
        <//>

        <${Card} title="Today’s top tasks" sub="Keep it to 3–5 priorities">
          <form class="row gap-8 mb-12" onSubmit=${addTask}>
            <input class="input grow" placeholder="Add a priority…" value=${newTask} onInput=${(e) => setNewTask(e.currentTarget.value)} />
            <${Button} type="submit" size="sm" icon="add">Add<//>
          </form>
          ${tasks.length ? html`<div class="col gap-8">${tasks.map((t) => html`<div class=${cx('l-habit-row', t.done && 'done')} key=${t.id}>
            <button type="button" class=${cx('l-habit-chk', t.done && 'on')} aria-label=${`${t.done ? 'Uncheck' : 'Complete'} ${t.title}`} aria-pressed=${!!t.done} onClick=${() => toggleTask(t.id)}>${t.done && html`<${Icon} name="check" size=${16} />`}</button>
            <span class="grow" style=${t.done ? 'text-decoration:line-through;color:var(--muted)' : ''}>${t.title}</span>
            <button class="icon-btn sm" aria-label="Delete task" onClick=${() => delTask(t.id)}><${Icon} name="close" /></button>
          </div>`)}</div>` : html`<p class="xs muted">No tasks for today yet.</p>`}
        <//>
      </div>
    </div>
  </div>`;
}

function CorrelationsPage() {
  const s = useL();
  const insights = useMemo(() => crossAppCorrelations(s.bridge), [s.bridge]);
  return html`<div class="stack">
    <${Card} title="Cross-app behavioural insights" sub="Patterns found by linking your Artha Health (sleep, workouts), Artha Money (spending, delivery) and Artha Trade (win rate) by date">
      ${insights.length ? html`<div class="col gap-12">${insights.map((ins) => html`<div class=${`l-note ${ins.tone}`} key=${ins.id}>
        <${Icon} name=${ins.icon} />
        <div><b>${ins.title}</b><div>${ins.body}</div></div>
      </div>`)}</div>` : html`<${Empty} icon="insights" title="Building your cross-app map">Once you have at least a few days of Health sleep/workouts plus Money spending, correlations will appear here automatically.<//>`}
    <//>
  </div>`;
}

function JournalPage() {
  const s = useL();
  const t0 = todayStr();
  const entry = (s.data.journal || {})[t0] || { mood: 'good', win: '', note: '' };
  const [win, setWin] = useState(entry.win || '');
  const [note, setNote] = useState(entry.note || '');
  const [mood, setMood] = useState(entry.mood || 'good');

  async function save(e) {
    e.preventDefault();
    await updateData((d) => { d.journal = { ...(d.journal || {}), [t0]: { mood, win: win.trim(), note: note.trim() } }; return d; }, 'Journal saved');
  }
  const past = Object.entries(s.data.journal || {}).sort((a, b) => b[0].localeCompare(a[0]));
  return html`<div class="stack">
    <${Card} title="Daily 2-minute check-in" sub=${t0}>
      <form class="col gap-12" onSubmit=${save}>
        <${Field} label="Energy & mood">
          <div class="l-moods">${MOODS.map((m) => html`<button type="button" class=${cx('l-mood', mood === m.id && 'on')} key=${m.id} onClick=${() => setMood(m.id)}>
            <${Icon} name=${m.icon} size=${18} />${m.label}
          </button>`)}</div>
        <//>
        <${Field} label="One win today"><input class="input" placeholder="What went well?" value=${win} onInput=${(e) => setWin(e.currentTarget.value)} /><//>
        <${Field} label="Notes / gratitude"><textarea class="textarea" rows="3" placeholder="Anything on your mind…" value=${note} onInput=${(e) => setNote(e.currentTarget.value)}></textarea><//>
        <div><${Button} type="submit" icon="check">Save check-in<//></div>
      </form>
    <//>
    ${past.length > 0 && html`<${Card} title="Recent check-ins">
      <div class="list">${past.map(([d, v]) => html`<div class="list-row" key=${d}>
        <${Badge}>${d}<//><div class="grow"><b>${v.win || '(No win logged)'}</b>${v.note && html`<div class="xs muted">${v.note}</div>`}</div><${Badge} tone="brand">${v.mood}<//>
      </div>`)}</div>
    <//>`}
  </div>`;
}

mountLifeApp({
  id: 'focus',
  name: 'Focus',
  seed: seedFocus,
  primaryAction: { label: 'Add habit', icon: 'add', run: () => openModal('add-habit') },
  routes: [
    { path: '/', label: 'Today', short: 'Today', icon: 'task_alt', title: 'Daily habits & focus', sub: 'Health + Money habits auto-ticked alongside your routines and Pomodoro timer', page: TodayFocusPage },
    { path: '/correlations', label: 'Cross-app insights', short: 'Insights', icon: 'insights', title: 'Sleep × Money × Trading', sub: 'Patterns across your entire Artha life data', page: CorrelationsPage },
    { path: '/journal', label: 'Journal', short: 'Journal', icon: 'edit_note', title: 'Mood & daily journal', sub: 'Two-minute daily reflection and energy log', page: JournalPage },
  ],
  modals: { 'add-habit': AddHabitModal },
  ai: {
    prompts: ['How is my focus score today?', 'What cross-app patterns stand out?', 'Which auto-habits are still open today?'],
    intro: 'Ask about today’s habits, streaks, or cross-app patterns between Health, Money and Trade.',
    context: (s) => ({ today: todayStr(), auto: evaluateAutoHabits(todayStr(), s.bridge), correlations: crossAppCorrelations(s.bridge), habits: s.data.habits, pomoToday: (s.data.pomoMinutes || {})[todayStr()] || 0 }),
    suggestions: (s) => {
      const ins = crossAppCorrelations(s.bridge);
      return ins.length ? [{ title: ins[0].title, body: ins[0].body, prompt: 'What cross-app patterns stand out?' }] : [];
    },
    answer: (q, ctx) => {
      if (/pattern|correlat|sleep/i.test(q)) {
        const list = ctx.correlations || [];
        return list.length ? list.map((x) => `- **${x.title}:** ${x.body}`).join('\n') : 'No strong cross-app correlations yet — keep logging sleep, workouts and expenses for a couple of weeks.';
      }
      const open = (ctx.auto || []).filter((a) => !a.done);
      return open.length
        ? `Still open today from Health & Money:\n${open.map((a) => `- **${a.title}** (${a.detail})`).join('\n')}`
        : 'All auto-tracked Health and Money habits are done today!';
    },
  },
});
