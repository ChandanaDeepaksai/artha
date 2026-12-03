// Single-worker lease: only one worker process may run the trading loop at a time.
//
// Two workers on the same database would each see the same plans and could each send an order
// for them. The lease is a row in public.trade_worker_lease, claimed and renewed through a database
// function that uses the DATABASE clock (worker clocks may differ): a worker holds the lease while
// it keeps renewing it; another worker can take it over only after it has expired.
//
// renew() returns true while this process holds the lease. On any error (missing migration,
// database unreachable) it returns false: no lease, no trading — exchange-side stops stay active.

export const LEASE_TTL_SECONDS = 30;

export function createLease({ db, name = 'trade-worker', holder, host = '', ttlSeconds = LEASE_TTL_SECONDS, log = console, now = () => Date.now() }) {
  if (!holder) throw new Error('lease holder id is required');
  let held = false;
  let lastError = null;
  let lostAt = 0;
  return {
    get held() { return held; },
    get lastError() { return lastError; },
    async renew() {
      try {
        const got = await db.rpc('claim_trade_worker_lease', { p_name: name, p_holder: holder, p_host: host, p_ttl_seconds: ttlSeconds });
        const ok = got === true || (Array.isArray(got) && got[0] === true);
        if (held && !ok) { lostAt = now(); log.error(`[lease] LOST the trading lease "${name}" — another worker took over; this worker stops trading`); }
        if (!held && ok) log.info(`[lease] holding the trading lease "${name}" as ${holder}`);
        held = ok;
        lastError = null;
      } catch (e) {
        lastError = String((e && e.message) || e);
        if (held) log.error(`[lease] could not renew the trading lease (${lastError}); pausing trading until it is renewed`);
        held = false;
      }
      return held;
    },
    async release() {
      if (!held) return;
      try { await db.rpc('release_trade_worker_lease', { p_name: name, p_holder: holder }); } catch (e) { log.warn(`[lease] release failed: ${e.message}`); }
      held = false;
    },
    lostAt: () => lostAt,
  };
}
