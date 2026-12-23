// Tenant-scoped database facade for one user's bot session in the multi-user worker.
// Every query is forced onto that user's rows and every written row is stamped with that user id.
// Any attempt to read or write another user's rows, or a table outside the trading allow-list,
// throws — so a bug in the bot can never leak or corrupt another tenant's data, even though the
// worker's underlying connection uses the service role (which bypasses RLS).
const TENANT_TABLES = new Set(['trade_settings', 'trade_state', 'trade_tweets', 'trade_plans', 'trade_events', 'trade_commands', 'trade_equity', 'trade_quant', 'accounts']);

export class TenantViolation extends Error {
  constructor(message) {
    super(message);
    this.name = 'TenantViolation';
  }
}

export function createScopedDb(db, userId) {
  if (!userId || typeof userId !== 'string') throw new TenantViolation('A scoped database needs a user id');
  const want = `eq.${userId}`;
  const table = (name) => {
    if (!TENANT_TABLES.has(name)) throw new TenantViolation(`Table ${name} is not available to a user session`);
    return name;
  };
  const scopeQuery = (name, q = {}) => {
    table(name);
    if (q.user_id != null && String(q.user_id) !== want) throw new TenantViolation(`Cross-tenant query blocked on ${name}`);
    return { ...q, user_id: want };
  };
  const scopeRow = (name, row) => {
    table(name);
    if (!row || typeof row !== 'object') throw new TenantViolation(`Invalid row for ${name}`);
    if (row.user_id != null && row.user_id !== userId) throw new TenantViolation(`Cross-tenant write blocked on ${name}`);
    return { ...row, user_id: userId };
  };
  return {
    userId,
    select: (name, q) => db.select(name, scopeQuery(name, q)),
    insert: (name, rows, opts) => db.insert(name, Array.isArray(rows) ? rows.map((r) => scopeRow(name, r)) : scopeRow(name, rows), opts),
    update: (name, q, patch) => {
      if (patch && patch.user_id != null && patch.user_id !== userId) throw new TenantViolation(`Cross-tenant update blocked on ${name}`);
      return db.update(name, scopeQuery(name, q), patch);
    },
    remove: (name, q) => db.remove(name, scopeQuery(name, q)),
  };
}
