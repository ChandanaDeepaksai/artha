// Artha Health app shell: sidebar, bottom nav, routing, onboarding gate, coach.
import { html, useState, useEffect } from './kit.js';
import { useStore } from './store.js';
import { Today } from './pages/today.js';
import { Diet } from './pages/diet.js';
import { Food } from './pages/food.js';
import { Train } from './pages/train.js';
import { Body } from './pages/body.js';
import { Meds } from './pages/meds.js';
import { Activity } from './pages/activity.js';
import { Insights } from './pages/insights.js';
import { Profile, Onboarding } from './pages/profile.js';
import { Connect } from './pages/connect.js';

const NAV = [
  { group: 'Overview', items: [{ path: '/', icon: 'today', label: 'Today' }] },
  { group: 'Eat', items: [{ path: '/diet', icon: 'restaurant_menu', label: 'Diet plan' }, { path: '/food', icon: 'restaurant', label: 'Food log' }] },
  { group: 'Move', items: [{ path: '/train', icon: 'fitness_center', label: 'Workouts' }, { path: '/activity', icon: 'directions_walk', label: 'Sleep & steps' }] },
  { group: 'Body & care', items: [{ path: '/body', icon: 'monitor_weight', label: 'Weight & body' }, { path: '/meds', icon: 'medication', label: 'Medicines' }] },
  { group: 'Review', items: [{ path: '/insights', icon: 'insights', label: 'Weekly report' }, { path: '/connect', icon: 'sync', label: 'Connections' }, { path: '/profile', icon: 'person', label: 'Profile & goals' }] },
];

const PAGES = {
  '/': Today,
  '/diet': Diet,
  '/food': Food,
  '/train': Train,
  '/body': Body,
  '/meds': Meds,
  '/activity': Activity,
  '/insights': Insights,
  '/profile': Profile,
  '/connect': Connect,
};

function useHashRoute() {
  const getPath = () => location.hash.replace(/^#/, '') || '/';
  const [path, setPath] = useState(getPath);
  useEffect(() => {
    const onHash = () => setPath(getPath());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  return [path, (p) => { location.hash = `#${p}`; }];
}

export function App() {
  const s = useStore();
  const [path, navigate] = useHashRoute();

  if (s.phase === 'boot') return html`<div class="h-page"><p class="muted">Loading Artha Health…</p></div>`;
  if (s.phase === 'not_setup') {
    return html`<div class="h-page"><div class="h-card"><h2>Health tables not set up</h2><p class="muted">Run <code>supabase/health-schema.sql</code> in Supabase SQL Editor, then reload.</p></div></div>`;
  }
  if (s.phase === 'error') {
    return html`<div class="h-page"><div class="h-card"><h2>Error</h2><p class="muted">${s.error}</p></div></div>`;
  }
  if (!s.profile && s.mode !== 'demo') return html`<${Onboarding} />`;

  const Page = PAGES[path] || Today;
  const backHref = s.mode === 'demo' ? '../?demo' : '../';

  return html`
    <div class="h-app">
      <aside class="h-sidebar">
        <div style="padding:8px 12px 12px;font-weight:800;font-size:16px">Artha Health</div>
        ${NAV.map((g) => html`
          <div class="h-sidebar-group">${g.group}</div>
          ${g.items.map((it) => html`
            <a class=${'h-sidebar-link' + (path === it.path ? ' active' : '')} href=${'#' + it.path} onClick=${(e) => { e.preventDefault(); navigate(it.path); }}>
              <span class="ms">${it.icon}</span><span>${it.label}</span>
            </a>
          `)}
        `)}
        <div style="margin-top:auto;padding-top:16px;border-top:1px solid var(--line)">
          <a class="h-sidebar-link" href=${backHref}><span class="ms">arrow_back</span><span>Back to Money</span></a>
        </div>
      </aside>
      <main class="h-main">
        ${s.mode === 'demo' && html`<div class="demo-banner"><span><b>Demo mode</b> — sample health data in this browser.</span></div>`}
        <div class="h-page">
          <${Page} navigate=${navigate} />
          <p class="h-disclaimer">Artha Health gives general wellness guidance, not medical advice. In an emergency, call 112.</p>
        </div>
      </main>
    </div>
  `;
}
