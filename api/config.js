// GET /api/config → a tiny JS file exposing the PUBLIC settings to the browser.
// Only the Supabase project URL and the anon/publishable key are exposed (both are designed to be public;
// Row Level Security protects the data), plus on/off flags for optional features. Secrets are NEVER sent.
import { enabledBrokers } from './broker.js';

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
  // Optional features the UI can offer (flags only).
  cfg.telegram = !!(process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const bot = (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
  if (cfg.telegram && /^[A-Za-z0-9_]{5,32}$/.test(bot)) cfg.telegramBot = bot;
  cfg.brokers = url && key ? enabledBrokers() : [];
  // Email capture: the domain of the private forwarding addresses (u-<token>@<domain>). Not a secret.
  const emailDomain = (process.env.EMAIL_INGEST_DOMAIN || '').trim().toLowerCase().replace(/^@/, '');
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(emailDomain) && (process.env.EMAIL_INGEST_SECRET || '').trim()) cfg.emailDomain = emailDomain;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=60, s-maxage=300');
  res.end(`window.__ARTHA_CONFIG__ = ${JSON.stringify(cfg)};`);
}
