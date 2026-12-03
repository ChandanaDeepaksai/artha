// What the trading server last reported, in words, for the warnings shown on every page (pure, unit-tested).

/** The worker writes a heartbeat every few seconds; older than this and it counts as offline (as in store.workerOnline). */
export const HEARTBEAT_MS = 30000;

/** 'local' (demo engine in the browser) | 'online' | 'stale' (seen before, silent now) | 'never' (no heartbeat yet). */
export function workerState({ mode, wstate } = {}, now = Date.now()) {
  if (mode !== 'cloud') return 'local';
  const at = wstate ? Date.parse(wstate.heartbeat_at) : NaN;
  if (!Number.isFinite(at)) return 'never';
  return now - at < HEARTBEAT_MS ? 'online' : 'stale';
}

/**
 * Positions the worker reported as having no ARTHA stop on Delta, and what the person should do about it. What ARTHA
 * does next depends on whether its server is still running, so the advice does too.
 * → null, or { rows, list: 'BTCUSD long, …', serverUp, action }
 */
export function protectionAlert({ mode, wstate } = {}, now = Date.now()) {
  const rows = ((wstate && wstate.statuses && wstate.statuses.protection) || []).filter((r) => r && !r.protected);
  if (!rows.length) return null;
  const ws = workerState({ mode, wstate }, now);
  const serverUp = ws === 'online' || ws === 'local';
  return {
    rows,
    list: rows.map((r) => `${r.symbol} ${r.side}`).join(', '),
    serverUp,
    action: serverUp
      ? 'ARTHA is putting it back and will close the position itself if the price reaches the stop; new entries are paused. Check the position on Delta now.'
      : 'The trading server is not responding, so ARTHA cannot put the stop back or close the position for you — set a stop or close it on Delta now.',
  };
}
