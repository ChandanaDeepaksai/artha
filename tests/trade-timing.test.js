// Tests for Performance → "When you trade best" (timingStats in public/trade/js/core/stats.js).
import { eq, ok } from './assert.js';
import { timingStats } from '../public/trade/js/core/stats.js';

// Fixed "local time" = UTC so the test doesn't depend on the machine's timezone.
const utc = (ms) => { const d = new Date(ms); return { day: (d.getUTCDay() + 6) % 7, hour: d.getUTCHours() }; };
const trade = (opened, hours, pnl) => ({ status: 'closed', opened_at: opened, closed_at: new Date(Date.parse(opened) + hours * 36e5).toISOString(), realized_pnl: pnl });

const tests = [
  { name: 'buckets by weekday, time of day and holding time', fn() {
    const plans = [
      trade('2026-11-23T09:15:00Z', 0.5, 120), // Monday 09:15, 30 min
      trade('2026-11-23T10:00:00Z', 2, 80), // Monday 10:00, 2 h
      trade('2026-11-24T21:30:00Z', 30, -150), // Tuesday 21:30, 30 h
      trade('2026-11-25T09:45:00Z', 6, 40), // Wednesday 09:45, 6 h
      { status: 'open', opened_at: '2026-11-25T09:45:00Z', realized_pnl: 999 }, // ignored
    ];
    const t = timingStats(plans, { local: utc });
    eq(t.trades, 4);
    eq([t.byDay[0].trades, t.byDay[0].pnl, t.byDay[0].winRate], [2, 200, 1]);
    eq([t.byDay[1].pnl, t.byDay[2].pnl, t.byDay[6].trades], [-150, 40, 0]);
    eq(t.bySession.map((g) => g.trades), [0, 0, 3, 0, 0, 1]);
    eq(t.bySession[2].pnl, 240);
    eq(t.byHold.map((g) => g.trades), [1, 1, 1, 1, 0]);
    eq(t.byHold[3].pnl, -150);
  } },
  { name: 'streaks ignore break-even trades', fn() {
    const pnls = [10, 20, 0, 30, -5, -6, -7, -8, 15];
    const plans = pnls.map((p, i) => trade(`2026-11-0${1 + (i % 9)}T12:00:00Z`, 1, p).valueOf());
    plans.forEach((p, i) => { p.closed_at = `2026-11-10T${String(10 + i).padStart(2, '0')}:00:00Z`; });
    const t = timingStats(plans, { local: utc });
    eq(t.streaks.longestWin, 3, 'win, win, (break-even), win');
    eq(t.streaks.longestLoss, 4);
    eq(t.streaks.current, { kind: 'win', count: 1 });
    ok(t.notes.some((n) => /Longest losing streak: 4/.test(n)), 'streak take-away');
  } },
  { name: 'take-aways need enough trades per bucket', fn() {
    const plans = [
      ...[0, 1, 2].map((i) => trade(`2026-11-2${3 + i}T09:00:00Z`, 1, 50)), // 08–12 winners
      ...[0, 1, 2].map((i) => trade(`2026-11-2${3 + i}T22:00:00Z`, 1, -40)), // 20–24 losers
    ];
    const t = timingStats(plans, { local: utc });
    ok(t.notes.some((n) => n.startsWith('Your best entries come 08–12')), 'best window');
    ok(t.notes.some((n) => n.startsWith('Trades opened 20–24 lose on balance')), 'worst window');
    eq(timingStats(plans.slice(0, 2), { local: utc }).notes, [], 'too few trades → no claims');
    eq(timingStats([]).trades, 0);
  } },
];

export default { name: 'trade-timing', tests };
