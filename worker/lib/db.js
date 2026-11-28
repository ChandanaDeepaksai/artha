// Supabase REST client for the worker (service-role key; bypasses RLS — keep it server-side only).
export function createDb({ url, key, fetchImpl = (...a) => fetch(...a) }) {
  const base = String(url || '').replace(/\/+$/, '');
  const headers = (prefer) => {
    const h = { apikey: key, 'Content-Type': 'application/json' };
    if (String(key).startsWith('eyJ')) h.Authorization = `Bearer ${key}`;
    if (prefer) h.Prefer = prefer;
    return h;
  };
  const qs = (q) => (q ? '?' + Object.entries(q).filter(([, v]) => v != null).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&') : '');
  async function req(method, table, { query, body, prefer } = {}) {
    const r = await fetchImpl(`${base}/rest/v1/${table}${qs(query)}`, { method, headers: headers(prefer), body: body ? JSON.stringify(body) : undefined });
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
  };
}
