// GET /api/config → a tiny JS file exposing the PUBLIC Supabase settings to the browser.
// Only the project URL and the anon/publishable key are exposed (both are designed to be public;
// Row Level Security protects the data). The service-role key is NEVER sent to the browser.
export default function handler(req, res) {
  const url = (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim().replace(/\/+$/, '');
  const key = (
    process.env.SUPABASE_ANON_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    || process.env.SUPABASE_PUBLISHABLE_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
    || ''
  ).trim();
  const cfg = url && key ? { supabaseUrl: url, supabaseAnonKey: key } : {};
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
  res.end(`window.__ARTHA_CONFIG__ = ${JSON.stringify(cfg)};`);
}
