// Sign in / sign up / demo entry.
import { html, useState } from '../lib/ui.js';
import { Brand, Button, Field, Icon, Segmented } from '../components/common.js';
import { useStore, enterDemo, auth } from '../data/store.js';
import { authError } from '../core/auth-errors.js';
import { isAndroidApp } from '../lib/android.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function Art() {
  return html`<aside class="auth-art">
    <${Brand} sub="Personal wealth" />
    <div>
      <h1 class="auth-headline">Every rupee, <em>beautifully</em> accounted for.</h1>
      <div class="auth-points">
        <div><span class="ms">bolt</span><span>Records every UPI & card spend automatically from bank SMS</span></div>
        <div><span class="ms">auto_awesome</span><span>Smart categories that learn your merchants</span></div>
        <div><span class="ms">notifications_active</span><span>Budget limits with instant over-spend alerts</span></div>
        <div><span class="ms">track_changes</span><span>Watchlists & streaks for any habit you want to cut back</span></div>
        <div><span class="ms">pie_chart</span><span>Net worth across banks, cards & stock brokers</span></div>
        <div><span class="ms">insights</span><span>Insights & forecasts that tell you what to do next</span></div>
      </div>
      <div class="auth-preview">
        <div class="glass">
          <span class="label">Net worth</span>
          <div style="font-family:var(--font-display);font-size:28px;letter-spacing:-.02em;margin-top:4px">₹16,72,230</div>
          <div class="xs" style="color:#9fe0c4;margin-top:2px">▲ ₹48,200 this month</div>
        </div>
        <div class="glass">
          <span class="label">Safe to spend</span>
          <div style="font-size:15px;font-weight:650;margin-top:6px">₹1,850 <span style="opacity:.6;font-weight:500">/ day</span></div>
          <div style="height:6px;border-radius:6px;background:rgba(255,255,255,.15);margin-top:10px;overflow:hidden"><div style="width:72%;height:100%;background:linear-gradient(90deg,#9fe0c4,#e9cf8f)"></div></div>
          <div class="xs" style="color:#9fe0c4;margin-top:8px">37% savings rate · all goals on pace</div>
        </div>
      </div>
    </div>
    <p class="xs" style="color:rgba(238,246,242,.55)">Private by design · encrypted and synced only to your account</p>
  </aside>`;
}

export function AuthPage() {
  const s = useStore();
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);
  const [errors, setErrors] = useState({});

  const clearErr = (k) => setErrors((e) => (e[k] ? { ...e, [k]: '' } : e));

  async function run(fn, focusField = 'password') {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
    } catch (e) {
      const { field, message } = authError(e && e.message, focusField);
      if (field) setErrors((x) => ({ ...x, [field]: message }));
      else setMsg({ tone: 'neg', text: message });
    } finally {
      setBusy(false);
    }
  }

  function validate({ needPassword = true } = {}) {
    const next = {};
    const em = email.trim();
    if (!em) next.email = 'Type your email address';
    else if (!EMAIL_RE.test(em)) next.email = 'Enter a valid email address';
    if (needPassword) {
      if (!password) next.password = 'Type your password';
      else if (mode === 'signup' && password.length < 8) next.password = 'Use at least 8 characters';
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  const submit = (e) => {
    e.preventDefault();
    if (s.recovery) {
      const next = {};
      if (!password) next.password = 'Type your new password';
      else if (password.length < 8) next.password = 'Use at least 8 characters';
      setErrors(next);
      if (Object.keys(next).length) return;
      return run(() => auth.updatePassword(password), 'password');
    }
    if (mode === 'reset') {
      if (!validate({ needPassword: false })) return;
      return run(async () => { await auth.resetPassword(email.trim()); setMsg({ tone: 'pos', text: 'Check your inbox for a reset link.' }); }, 'email');
    }
    if (!validate({ needPassword: true })) return;
    if (mode === 'signup') {
      return run(async () => {
        const r = await auth.signUp(email.trim(), password, name.trim());
        if (r.needsConfirmation) setMsg({ tone: 'pos', text: 'Almost there — confirm your email from the link we just sent, then sign in.' });
      }, 'password');
    }
    return run(() => auth.signIn(email.trim(), password), 'password');
  };

  if (s.recovery) {
    return html`<div class="auth"><${Art} /><div class="auth-form-wrap"><form class="auth-form" noValidate onSubmit=${submit}>
      <h1>Set a new password</h1><p class="sub">Choose a strong password for your account.</p>
      <${Field} label="New password" htmlFor="rec-password" error=${errors.password}>
        <input id="rec-password" class="input" type="password" aria-invalid=${!!errors.password} value=${password}
          onInput=${(e) => { setPassword(e.currentTarget.value); clearErr('password'); }} autocomplete="new-password" />
      <//>
      ${msg && html`<div class=${`callout ${msg.tone} mt-16`}><${Icon} name="info" /><span>${msg.text}</span></div>`}
      <${Button} type="submit" block size="lg" class="mt-20" loading=${busy}>Update password<//>
    </form></div></div>`;
  }

  return html`<div class="auth">
    <${Art} />
    <div class="auth-form-wrap">
      ${s.cloudEnabled ? html`<form class="auth-form" noValidate onSubmit=${submit}>
        <h1>${mode === 'signup' ? 'Create your account' : mode === 'reset' ? 'Reset password' : 'Welcome back'}</h1>
        <p class="sub">${mode === 'signup' ? 'Your private money HQ — set up in a minute.' : mode === 'reset' ? "We'll email you a secure reset link." : 'Sign in to see where your money stands.'}</p>
        ${mode !== 'reset' && html`<div class="mb-16"><${Segmented} block options=${[{ value: 'signin', label: 'Sign in' }, { value: 'signup', label: 'Create account' }]} value=${mode} onChange=${(v) => { setMode(v); setMsg(null); setErrors({}); }} /></div>`}
        <div class="col gap-12">
          ${mode === 'signup' && html`<${Field} label="Your name" htmlFor="auth-name" error=${errors.name}><input id="auth-name" class="input" aria-invalid=${!!errors.name} value=${name} onInput=${(e) => { setName(e.currentTarget.value); clearErr('name'); }} autocomplete="name" placeholder="What should we call you?" /><//>`}
          <${Field} label="Email" htmlFor="auth-email" error=${errors.email}><input id="auth-email" class="input" type="email" aria-invalid=${!!errors.email} value=${email} onInput=${(e) => { setEmail(e.currentTarget.value); clearErr('email'); }} autocomplete="email" placeholder="you@example.com" /><//>
          ${mode !== 'reset' && html`<${Field} label="Password" htmlFor="auth-password" error=${errors.password}><input id="auth-password" class="input" type="password" aria-invalid=${!!errors.password} value=${password} onInput=${(e) => { setPassword(e.currentTarget.value); clearErr('password'); }} autocomplete=${mode === 'signup' ? 'new-password' : 'current-password'} placeholder=${mode === 'signup' ? 'At least 8 characters' : 'Enter your password'} /><//>`}
        </div>
        ${mode === 'signin' && html`<div class="row between mt-12 small"><span></span><button type="button" class="link-btn" onClick=${() => { setMode('reset'); setMsg(null); setErrors({}); }}>Forgot password?</button></div>`}
        ${msg && html`<div class=${`callout ${msg.tone} mt-16`}><${Icon} name=${msg.tone === 'pos' ? 'mark_email_read' : 'error'} /><span>${msg.text}</span></div>`}
        <${Button} type="submit" block size="lg" class="mt-20" loading=${busy}>${mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Sign in'}<//>
        ${mode === 'signin' && !isAndroidApp() && html`<${Button} variant="secondary" block class="mt-12" icon="mail" disabled=${busy} onClick=${() => { if (!validate({ needPassword: false })) return; run(async () => { await auth.magicLink(email.trim()); setMsg({ tone: 'pos', text: 'Magic link sent — open it on this device to sign in.' }); }, 'email'); }}>Email me a magic link<//>`}
        ${mode === 'reset' && html`<button type="button" class="link-btn small mt-16" onClick=${() => { setMode('signin'); setErrors({}); }}>← Back to sign in</button>`}
        <div class="or">or</div>
        <${Button} variant="ghost" block icon="visibility" onClick=${enterDemo}>Explore the demo with sample data<//>
      </form>` : html`<div class="auth-form">
        <h1>Welcome to Artha</h1>
        <p class="sub">Your personal finance HQ: automatic transaction tracking, smart budgets, stock broker portfolios, savings goals and a live net-worth dashboard.</p>
        <${Button} block size="lg" icon="rocket_launch" onClick=${enterDemo}>Explore the live demo<//>
        <div class="callout info mt-20"><${Icon} name="cloud_off" /><span>Cloud sync is not active on this link yet — explore the interactive preview with sample data right now.</span></div>
        ${s.error && html`<div class="callout neg mt-12"><${Icon} name="error" /><span>${s.error}</span></div>`}
      </div>`}
    </div>
  </div>`;
}
