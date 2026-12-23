// The auto-apply rules. `decide` says what happens to a job by itself: an email that can go out automatically, something
// that waits for your OK, or just a listing. The same function runs in the browser (to explain) and on the server (to
// act), so what you see is what happens. When anything is unclear it never sends. Pure.
import { arr, isObj, sameCompany, uniq, plural, norm } from './text.js';
import { mailDomainIsPersonal } from './letters.js';

export const DEFAULT_RULES = {
  mode: 'ask', // 'off' (just list jobs) | 'ask' (prepare, you approve) | 'auto' (send by itself)
  paused: false, minScore: 75, perDay: 10, undoMin: 15, days: [1, 2, 3, 4, 5], from: '09:30', to: '18:30',
  personalMail: false, maxGap: 1, againDays: 90, exclude: [], excludeWords: [], followUpDays: 7, extraLine: '',
};
const LIMIT = { minScore: [50, 95], perDay: [1, 30], undoMin: [5, 240], maxGap: [0, 5], againDays: [7, 365], followUpDays: [3, 30] };

/** Settings from storage → safe settings (unknown values fall back to the defaults, numbers stay inside sane limits). */
export function cleanRules(raw) {
  const r = { ...DEFAULT_RULES, ...(isObj(raw) ? raw : {}) };
  if (!['off', 'ask', 'auto'].includes(r.mode)) r.mode = 'ask';
  for (const [k, [lo, hi]] of Object.entries(LIMIT)) { const n = Number(r[k]); r[k] = Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : DEFAULT_RULES[k]; }
  for (const k of ['from', 'to']) if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(r[k]))) r[k] = DEFAULT_RULES[k];
  if (r.from >= r.to) { r.from = DEFAULT_RULES.from; r.to = DEFAULT_RULES.to; }
  r.days = uniq(arr(r.days).map(Number).filter((d) => d >= 0 && d <= 6));
  if (!r.days.length) r.days = [...DEFAULT_RULES.days];
  for (const k of ['exclude', 'excludeWords']) r[k] = uniq(arr(r[k]).map((x) => String(x).trim()).filter(Boolean)).slice(0, 200);
  r.paused = !!r.paused;
  r.personalMail = !!r.personalMail;
  r.extraLine = String(r.extraLine || '').slice(0, 300);
  return r;
}

const fmts = new Map();
/** Local date, minutes since midnight and weekday of an instant. */
export function localTime(ms, tz = 'Asia/Kolkata') {
  let f = fmts.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); fmts.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const date = `${p.year}-${p.month}-${p.day}`;
  return { date, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute), weekday: new Date(`${date}T00:00:00Z`).getUTCDay() };
}
const mins = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** The first moment at or after `ms` that falls inside the sending days and hours. */
export function nextSlot(ms, rules, tz) {
  let t = ms;
  for (let i = 0; i < 10; i++) {
    const l = localTime(t, tz);
    const ok = rules.days.includes(l.weekday);
    if (ok && l.minutes < mins(rules.from)) return t + (mins(rules.from) - l.minutes) * 60000;
    if (ok && l.minutes < mins(rules.to)) return t;
    t += (1440 - l.minutes) * 60000; // midnight, then check that day
  }
  return t;
}

const SENT = new Set(['queued', 'sending', 'sent']);
const dayOf = (a) => a.sent_at || a.send_after || a.created_at;

/** Emails already sent or queued for a local day. */
export function countForDay(applications, date, tz) {
  return arr(applications).filter((a) => a.method === 'email' && a.auto && SENT.has(a.status) && dayOf(a) && localTime(Date.parse(dayOf(a)), tz).date === date).length;
}

/** When the next automatic email can go: after the undo time, in the sending window, spaced out, within the daily limit. */
export function sendTime(now, rules, applications, tz) {
  let t = nextSlot(now + rules.undoMin * 60000, rules, tz);
  const queued = arr(applications).filter((a) => a.auto && (a.status === 'queued' || a.status === 'sent')).map((a) => Date.parse(dayOf(a))).filter((x) => Number.isFinite(x) && x > now - 3600e3).sort((a, b) => a - b);
  for (let guard = 0; guard < 400; guard++) {
    const clash = queued.find((q) => Math.abs(q - t) < 6 * 60000); // never a burst: at least six minutes apart
    if (clash != null) { t = nextSlot(clash + 6 * 60000, rules, tz); continue; }
    const l = localTime(t, tz);
    if (countForDay(applications, l.date, tz) < rules.perDay) return t;
    t = nextSlot(t + (1440 - l.minutes) * 60000, rules, tz);
  }
  return t;
}

/**
 * What to do with a job.
 * job: stored job (with parsed facts), match: bestMatch().best, letter: applicationEmail(), applications: all of them.
 * → { action: 'send' | 'review' | 'list', sendAfter, reasons: [{ code, text, ok }] }
 */
export function decide({ job, match, letter, rules: raw, applications = [], hasFile = true, now = Date.now(), tz = 'Asia/Kolkata', connected = true }) {
  const rules = cleanRules(raw);
  const reasons = [];
  const say = (code, text, ok = false) => { reasons.push({ code, text, ok }); return ok; };
  const done = (action, extra = {}) => ({ action, sendAfter: null, reasons, ...extra });

  if (!match || !match.resumeId) { say('no-resume', 'Upload a résumé first'); return done('list'); }
  const mine = arr(applications).filter((a) => !['cancelled', 'failed'].includes(a.status));
  const again = (a) => a.company && job.company && sameCompany(a.company, job.company) && now - Date.parse(dayOf(a) || 0) < rules.againDays * 864e5;
  const same = mine.find((a) => a.job_id === job.id || (norm(a.title) === norm(job.title) && again(a)));
  if (same) { say('applied', same.status === 'queued' ? 'Already waiting to be sent' : 'You already applied to this job'); return done('list'); }
  const hard = match.blockers.filter((b) => b.hard);
  if (hard.length) { hard.forEach((b) => say(b.code, b.text)); return done('list'); }
  if (match.score < rules.minScore) { say('score', `${match.score}% is below your minimum of ${rules.minScore}%`); return done('list'); }
  say('score', `${match.score}% match`, true);
  if (rules.mode === 'off') { say('off', 'Auto-apply is off'); return done('list'); }

  // From here on the job is worth applying to; anything unresolved means "ask first".
  const stop = [];
  const hold = (code, text) => { stop.push(code); say(code, text); };
  match.blockers.filter((b) => !b.hard && b.code !== 'risk:freemail').forEach((b) => hold(b.code, b.text)); // personal addresses: see below
  const recent = mine.find(again);
  if (recent) hold('company-again', `You already applied to ${job.company}${recent.title ? ` for ${recent.title}` : ''} in the last ${plural(rules.againDays, 'day')}`);
  const part = job.source === 'search'; // a search engine shows only the start of a post, and it may be old
  if (part && job.method === 'email') hold('found', 'Google found this post and shows only part of it — check that it’s still open');
  if (match.confidence === 'low') hold('title-only', 'Only the title is known — read the description first');
  if (job.method !== 'email' || !job.applyTo) {
    hold('manual', job.method === 'linkedin' ? 'LinkedIn doesn’t let apps press Easy Apply — it’s ready for you to submit' : job.method === 'site' ? 'Company website form — ready for you to submit' : job.method === 'form' ? 'Online form — ready for you to submit' : job.method === 'dm' ? 'The post asks for a direct message' : part ? 'Google shows only the start of this post — open it to see how to apply' : 'No way to apply found in the post');
  } else {
    if (mine.some((a) => a.to_email && a.to_email.toLowerCase() === job.applyTo.toLowerCase() && now - Date.parse(dayOf(a) || 0) < 14 * 864e5)) hold('same-person', `You emailed ${job.applyTo} in the last two weeks`);
    if (mailDomainIsPersonal(job.applyTo) && !rules.personalMail) hold('personal-mail', `${job.applyTo} is a personal address, not a company one`);
    if (letter && letter.missing.length) hold('missing', `The post asks for ${letter.missing.map((m) => m.label.toLowerCase()).join(', ')} — add it to your profile`);
    if (!hasFile) hold('no-file', 'This résumé has no file to attach');
  }
  if (rules.mode === 'ask' && !stop.length) hold('ask', 'You chose to approve each application');
  if (rules.paused && !stop.length) hold('paused', 'Auto-apply is paused');
  if (!connected && !stop.length) hold('not-connected', 'Connect Gmail so Artha can send it');
  if (stop.length) return done('review');
  const sendAfter = sendTime(now, rules, mine, tz);
  say('send', 'Meets all your rules', true);
  return done('send', { sendAfter: new Date(sendAfter).toISOString() });
}

/** Last check right before an email leaves (rules may have changed since it was queued). → null or the reason to stop. */
export function stopBeforeSend({ application, job, rules: raw, applications = [], now = Date.now(), tz = 'Asia/Kolkata' }) {
  const rules = cleanRules(raw);
  if (application.status !== 'queued') return 'No longer waiting to be sent';
  if (application.send_after && Date.parse(application.send_after) > now + 30000) return 'Not due yet';
  if (!application.to_email) return 'No email address';
  if (!application.auto) return null; // you pressed Send yourself
  if (rules.mode !== 'auto' || rules.paused) return 'Auto-apply is paused or switched off';
  if (job && arr(rules.exclude).some((c) => sameCompany(c, job.company))) return `You asked to skip ${job.company}`;
  const today = localTime(now, tz).date;
  const sentToday = arr(applications).filter((a) => a.id !== application.id && a.auto && a.method === 'email' && (a.status === 'sent' || a.status === 'sending') && localTime(Date.parse(dayOf(a)), tz).date === today).length;
  if (sentToday >= rules.perDay) return `Daily limit of ${rules.perDay} reached`;
  return null;
}
