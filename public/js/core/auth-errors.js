// Sign-in / sign-up errors (Supabase Auth messages) → friendly text under the right field.

/** Turns a sign-in / sign-up error into a friendly message and the field it belongs under (null = whole form). */
export function authError(raw, fallbackField = 'password') {
  const t = String(raw || '').trim();
  if (/invalid login credentials|invalid credentials/i.test(t)) return { field: 'password', message: 'Wrong email or password. Try again, or reset your password.' };
  if (/email not confirmed/i.test(t)) return { field: 'email', message: 'Please confirm your email first — open the link we sent you.' };
  if (/already registered|already exists|already been registered/i.test(t)) return { field: 'email', message: 'An account with this email already exists. Sign in instead.' };
  if (/signups? not allowed|signup is disabled/i.test(t)) return { field: 'email', message: 'New sign-ups are closed on this site.' };
  if (/rate limit|too many|for security purposes/i.test(t)) return { field: null, message: 'Too many attempts. Please wait a minute and try again.' };
  if (/failed to fetch|networkerror|network request failed|load failed/i.test(t)) return { field: null, message: "Can't reach the server. Check your internet connection and try again." };
  if (/password/i.test(t)) return { field: 'password', message: t };
  if (/email|user not found/i.test(t)) return { field: 'email', message: t };
  return { field: t ? fallbackField : null, message: t || 'Something went wrong. Please try again.' };
}
