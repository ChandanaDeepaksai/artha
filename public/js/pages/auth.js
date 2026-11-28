// Sign in / sign up / demo entry.
import { html, useState } from '../lib/ui.js';
import { Brand, Button, Field, Icon, Segmented } from '../components/common.js';
import { useStore, enterDemo, auth } from '../data/store.js';

function Art() {
  return html`<aside class="auth-art">
    <${Brand} sub="Personal wealth" />
    <div>
      <h1 class="auth-headline">Every rupee, <em>beautifully</em> accounted for.</h1>
      <div class="auth-points">
        <div><span class="ms">bolt</span><span>Auto-captures every UPI & card spend from bank SMS</span></div>
        <div><span class="ms">auto_awesome</span><span>Smart categories that learn your merchants</span></div>
        <div><span class="ms">notifications_active</span><span>Budget limits with instant over-spend alerts</span></div>
        <div><span class="ms">no_food</span><span>Diet & cut-back mode with streaks</span></div>
        <div><span class="ms">pie_chart</span><span>Net worth across banks, cards & investments</span></div>
        <div><span class="ms">insights</span><span>Insights that tell you what to do next</span></div>
      </div>
      <div class="auth-preview">
        <div class="glass">
          <span class="label">Net worth</span>
          <div style="font-family:var(--font-display);font-size:28px;letter-spacing:-.02em;margin-top:4px">₹16,72,230</div>
          <div class="xs" style="color:#9fe0c4;margin-top:2px">▲ ₹48,200 this month</div>
        </div>
        <div class="glass">
          <span class="label">Eating out</span>
          <div style="font-size:15px;font-weight:650;margin-top:6px">₹4,650 <span style="opacity:.6;font-weight:500">/ ₹4,000</span></div>
          <div style="height:6px;border-radius:6px;background:rgba(255,255,255,.15);margin-top:10px;overflow:hidden"><div style="width:100%;height:100%;background:linear-gradient(90deg,#f3a78f,#e2734f)"></div></div>
          <div class="xs" style="color:#ffc2ae;margin-top:8px">Over budget — 3-day streak to reset</div>
        </div>
      </div>
    </div>
    <p class="xs" style="color:rgba(238,246,242,.55)">Private by design · your data stays in your own database</p>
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

  async function run(fn) {
    setBusy(true);
    setMsg(null);
    try { await fn(); } catch (e) { setMsg({ tone: 'neg', text: e.message || 'Something went wrong' }); } finally { setBusy(false); }
  }
  const submit = (e) => {
    e.preventDefault();
    if (s.recovery) return run(() => auth.updatePassword(password));
    if (mode === 'reset') return run(async () => { await auth.resetPassword(email); setMsg({ tone: 'pos', text: 'Check your inbox for a reset link.' }); });
    if (mode === 'signup') {
      return run(async () => {
        const r = await auth.signUp(email, password, name);
        if (r.needsConfirmation) setMsg({ tone: 'pos', text: 'Almost there — confirm your email from the link we just sent, then sign in.' });
      });
    }
    return run(() => auth.signIn(email, password));
  };

  if (s.recovery) {
    return html`<div class="auth"><${Art} /><div class="auth-form-wrap"><form class="auth-form" onSubmit=${submit}>
      <h1>Set a new password</h1><p class="sub">Choose a strong password for your account.</p>
      <${Field} label="New password"><input class="input" type="password" minlength="8" required value=${password} onInput=${(e) => setPassword(e.currentTarget.value)} autocomplete="new-password" /><//>
      ${msg && html`<div class=${`callout ${msg.tone} mt-16`}><${Icon} name="info" /><span>${msg.text}</span></div>`}
      <${Button} type="submit" block size="lg" class="mt-20" loading=${busy}>Update password<//>
    </form></div></div>`;
  }

  return html`<div class="auth">
    <${Art} />
    <div class="auth-form-wrap">
      ${s.cloudEnabled ? html`<form class="auth-form" onSubmit=${submit}>
        <h1>${mode === 'signup' ? 'Create your account' : mode === 'reset' ? 'Reset password' : 'Welcome back'}</h1>
        <p class="sub">${mode === 'signup' ? 'Your private money HQ — set up in a minute.' : mode === 'reset' ? "We'll email you a secure reset link." : 'Sign in to see where your money stands.'}</p>
        ${mode !== 'reset' && html`<div class="mb-16"><${Segmented} block options=${[{ value: 'signin', label: 'Sign in' }, { value: 'signup', label: 'Create account' }]} value=${mode} onChange=${(v) => { setMode(v); setMsg(null); }} /></div>`}
        <div class="col gap-12">
          ${mode === 'signup' && html`<${Field} label="Your name" htmlFor="auth-name"><input id="auth-name" class="input" value=${name} onInput=${(e) => setName(e.currentTarget.value)} autocomplete="name" placeholder="What should we call you?" /><//>`}
          <${Field} label="Email" htmlFor="auth-email"><input id="auth-email" class="input" type="email" required value=${email} onInput=${(e) => setEmail(e.currentTarget.value)} autocomplete="email" placeholder="you@example.com" /><//>
          ${mode !== 'reset' && html`<${Field} label="Password" htmlFor="auth-password"><input id="auth-password" class="input" type="password" required minlength=${mode === 'signup' ? 8 : 1} value=${password} onInput=${(e) => setPassword(e.currentTarget.value)} autocomplete=${mode === 'signup' ? 'new-password' : 'current-password'} placeholder=${mode === 'signup' ? 'At least 8 characters' : ''} /><//>`}
        </div>
        ${mode === 'signin' && html`<div class="row between mt-12 small"><span></span><button type="button" class="link-btn" onClick=${() => { setMode('reset'); setMsg(null); }}>Forgot password?</button></div>`}
        ${msg && html`<div class=${`callout ${msg.tone} mt-16`}><${Icon} name=${msg.tone === 'pos' ? 'mark_email_read' : 'error'} /><span>${msg.text}</span></div>`}
        <${Button} type="submit" block size="lg" class="mt-20" loading=${busy}>${mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset link' : 'Sign in'}<//>
        ${mode === 'signin' && html`<${Button} variant="secondary" block class="mt-12" icon="mail" disabled=${!email || busy} onClick=${() => run(async () => { await auth.magicLink(email); setMsg({ tone: 'pos', text: 'Magic link sent — open it on this device to sign in.' }); })}>Email me a magic link<//>`}
        ${mode === 'reset' && html`<button type="button" class="link-btn small mt-16" onClick=${() => setMode('signin')}>← Back to sign in</button>`}
        <div class="or">or</div>
        <${Button} variant="ghost" block icon="visibility" onClick=${enterDemo}>Explore the demo with sample data<//>
      </form>` : html`<div class="auth-form">
        <h1>Welcome to Artha</h1>
        <p class="sub">Your personal finance HQ: automatic transaction capture, smart budgets, diet-friendly spending limits, goals and a live net-worth portfolio.</p>
        <${Button} block size="lg" icon="rocket_launch" onClick=${enterDemo}>Explore the live demo<//>
        <div class="callout info mt-20"><${Icon} name="cloud_off" /><span>This deployment isn't connected to a database yet, so sign-in is disabled. Add <code>SUPABASE_URL</code> and <code>SUPABASE_ANON_KEY</code> in your hosting settings (see README) to enable private accounts that sync across devices.</span></div>
        ${s.error && html`<div class="callout neg mt-12"><${Icon} name="error" /><span>${s.error}</span></div>`}
      </div>`}
    </div>
  </div>`;
}
