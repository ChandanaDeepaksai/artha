// Supabase REST client for the worker (service-role key; bypasses RLS — keep it server-side only).
import { fetchWithTimeout } from './http.js';

export function createDb({ url, key, fetchImpl = (...a) => fetch(...a), timeoutMs = 10000 }) {
  const base = String(url || '').replace(/\/+$/, '');
  const headers = (prefer) => {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    if (String(key).startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
    if (prefer) h.Prefer = prefer;
    return h;
  };
  const qs = (q) => (q ? '?' + Object.entries(q).filter(([, v]) => v != null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '');
  async function req(method, table, { query, body, prefer } = {}) {
    const write = method !== 'GET' && method !== 'HEAD';
    const timeoutMessage = `Supabase ${method} ${table} timed out after ${timeoutMs}ms${write ? '; the write may have completed, so reconcile before retrying' : ''}`;
    const r = await fetchWithTimeout(fetchImpl, `${base}/rest/v1/${table}${qs(query)}`, { method, headers: headers(prefer), body: body ? JSON.stringify(body) : undefined }, { timeoutMs, message: timeoutMessage });
    const text = await r.text();
    if (!r.ok) throw new Error(`Supabase ${method} ${table} ${r.status}: ${text.slice(0, 240)}`);
    return text ? JSON.parse(text) : null;
  }
  return {
    select: (table, query = {}) => req('GET', table, { query: { select: '*', ...query } }),
    insert: async (table, rows, { upsert = false, onConflict } = {}) => {
      const out = await req('POST', table, {
        query: onConflict ? { on_conflict: onConflict } : undefined,
        body: rows,
        prefer: `${upsert ? 'resolution=merge-duplicates,' : ''}return=representation`,
      });
      return Array.isArray(rows) ? out : out && out[0];
    },
    update: async (table, filters, patch) => req('PATCH', table, { query: filters, body: patch, prefer: 'return=representation' }),
    remove: (table, filters) => req('DELETE', table, { query: filters }),
    /** Call a Postgres function exposed by PostgREST (POST /rest/v1/rpc/<fn>). */
    rpc: (fn, args = {}) => req('POST', `rpc/${fn}`, { body: args }),
  };
}
