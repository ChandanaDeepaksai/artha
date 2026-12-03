// Chaos / soak harness for live trading: drives the REAL worker/live.js (createLive) and worker/bot.js
// (createBot + the in-memory fakeDb) against tests/fake-delta-exchange.js — a stateful, seeded Delta
// simulator with fault injection — through many randomized episodes, and checks invariants after every
// tick. Every episode is reproducible from (seed, harness, episode).
//
// Run (Node 22):   node tests/run-node.js                      (whole suite, chaos included)
//                  node tests/trade-chaos.test.js [--live|--bot] [--episodes N] [--seed S]
//                  node tests/trade-chaos.test.js --live --seed S --episode E --trace   (replay one episode)
//                  node tests/trade-chaos.test.js --repro         (minimal reproductions of reported bugs)
// Env:             CHAOS_SEED, CHAOS_EPISODES (live), CHAOS_BOT_EPISODES, CHAOS_STRICT=1 (known-open
//                  violations fail too), CHAOS_VERBOSE=1 (print every violation).
//
// Invariants (see INVARIANTS below): (a) one entry per plan, no blind retries; (b) ARTHA never touches the
// user's manual contracts/orders; (c) ARTHA exposure within [0, plan size]; (d) reconciliation never guesses:
// no terminal plan with exchange contracts, sizes converge within a lag window, stuck entries resolve;
// (e) every open position has an exchange stop or is flattened, and a software stop backs it up; (f) the
// kill switch leaves ARTHA flat or reports what is unresolved, manual positions untouched; (g) realized P&L
// matches the exchange; (h) no unexpected exceptions; (i) client order ids unique per intent.
import { ok } from './assert.js';
import { createFakeDelta, createRng, hashSeed, planKey, planKeyOfClientId, FAULTS } from './fake-delta-exchange.js';
import * as liveMod from '../worker/live.js';
import * as botMod from '../worker/bot.js';
import { fakeDb } from './trade-worker.test.js';
import { DEFAULT_RISK } from '../public/trade/js/core/risk.js';
import { MARKETS, roundToTick } from '../public/trade/js/core/markets.js';
import { HARD_LIMIT_DEFAULTS } from '../worker/limits.js';

const { createLive, clientOrderId } = liveMod;
const ENV = typeof process !== 'undefined' && process.env ? process.env : {};
const now0 = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export const CHAOS = {
  seed: Number(ENV.CHAOS_SEED) || 20261203,
  liveEpisodes: Number(ENV.CHAOS_EPISODES) || 300,
  botEpisodes: Number(ENV.CHAOS_BOT_EPISODES) || 60,
  strict: ENV.CHAOS_STRICT === '1',
  verbose: ENV.CHAOS_VERBOSE === '1',
};

const T0 = Date.parse('2026-12-01T04:00:00Z');
const TICK_MS = 5000; // the bot reconciles every 5 s
const SETTLE_TICKS = 34; // 170 s without faults: longer than ENTRY_UNKNOWN_GRACE_MS + a close-intent grace
const LAG_WINDOW = 3; // consecutive healthy, fresh syncs a size mismatch may persist
export const PROTECT_GRACE_TICKS = 12; // 60 s of healthy syncs to re-protect (retry every 30 s) or flatten
export const SOFT_STOP_GRACE_TICKS = 4; // 20 s of healthy syncs with the mark through the stop (+buffer)
const PNL_TOL = 0.02; // USD; realized P&L is rounded to cents once per booking
const TERMINAL = new Set(['closed', 'cancelled', 'error', 'rejected', 'expired', 'blocked']);
const LIVE_ACTIVE = new Set(['placed', 'open']);
const ACTIVE_ORDER = new Set(['open', 'pending']);
const ASSETS = Object.keys(MARKETS);
const QUIET = { info() {}, warn() {}, error() {}, log() {} };

export const INVARIANTS = {
  a: 'at most one entry (opening) order per plan — no duplicate or blind retries',
  b: "ARTHA's own API calls never close, cancel or edit the user's manual contracts/orders",
  'b-exchange': "an ARTHA exchange-side stop/target closed manual contracts (Delta nets per product)",
  c: 'ARTHA exposure per plan stays within [0, size_contracts] in the plan direction',
  'c-cross': "one plan's order closed another plan's contracts",
  d1: 'no plan is terminal (closed/cancelled/error) while Delta still holds its contracts',
  'd1-orders': 'no terminal plan keeps a live order that can still open exposure',
  d2: "an open plan's `remaining` equals its exchange contracts within the lag window",
  d4: 'a placed plan whose entry order already ended on Delta does not stay "placed"',
  d5: 'an unknown entry Delta never received is released once the market is flat with no orders',
  converge: 'after faults stop, every plan agrees with the exchange',
  e1: 'every open ARTHA position has a stop-loss on Delta, or is flattened, within the grace period',
  e2: "a position whose mark is through its plan stop (+buffer) is closed within the grace period (software stop)",
  f1: 'kill switch: no ARTHA exposure is left on a plan the kill switch reported as resolved',
  f2: "kill switch: the user's manual contracts and orders are untouched",
  g: 'realized P&L booked on a finished plan matches what its fills realized on the exchange (clean fills window)',
  'g-window': 'P&L includes fills of the previous plan on the same product (look-back window)',
  'g-fetch': 'P&L finalized from the running estimate because Delta fills could not be read',
  'g-fetch-own': "P&L of a plan ARTHA closed itself finalized from the close order's estimate because Delta fills could not be read",
  'g-attribution': 'P&L differs only because the user traded the same product inside the fills window (documented limitation)',
  d3: "a plan opened on contracts it never traded (it adopted the user's position)",
  h: 'no unexpected exception (only deliberate fail-closed errors, injected faults and exchange rejections)',
  i: 'client order ids are unique per intent and at most 32 characters',
};

/** Root causes the soak found (each has a minimal reproduction in `repros`). */
export const CAUSES = {
  E: 'settleFlat/close left a partly filled resting entry live; it filled later as an orphan position (fixed: settleFlat cancels a resting entry)',
  C: 'a placed plan adopted a same-direction manual position as its entry fill (fixed: adoption capped by what the entry order filled)',
  A: "realizedFromFills look-back (opened_at − 120 s) booked the previous plan's fills (fixed: window from entry_submitted_at − 5 s, order_id ≥ entry)",
  B: 'finalize kept the running estimate when GET /v2/fills failed (fixed: P&L pending, retried, conservative estimate after 10 min)',
  B2: "when GET /v2/fills fails right after ARTHA's OWN close, the plan is finalized from its running estimate (close-order price, earlier reductions booked at target prices — even a manual trim —, entry commission missing) and never revisited",
  F: 'moveStop called .filter on a non-array open-orders page (fixed)',
  C2: "ARTHA's ownership is inferred from the net position: once its own contracts are closed by an exit it cannot attribute — the entry's stop/TP leg (possibly between two syncs right after the entry filled) or the user trimming on Delta — the user's same-direction contracts become ARTHA's remaining position (its stop, software stop, close and kill switch then act on them). Narrowed: target-fill shrinks are now attributed via order records and lock",
  H: "a resting ARTHA entry stayed live while the user held an opposite position on that market; its fill netted against (closed) the user's contracts (fixed: ARTHA cancels its own resting entry before the conflict/excess lock)",
  D: 'manual fills on the same product inside the fills window are booked to the plan (documented limitation)',
  G: 'exit orders are sized to the plan/original fill, not to what ARTHA still holds: after partial exits they can close the user\'s contracts on that product (documented design risk)',
  I: "the protection report was computed before sync's own breakeven stop placement, so protect() re-placed a stop in the same second with the same time-based client id (duplicate_client_order_id) (fixed: sync reports stops it placed, ids unique within a second)",
};
/**
 * Causes that are still open (or accepted as documented limitations). A violation explained by one of
 * them is counted and printed but does not fail the registered suite (CHAOS_STRICT=1 fails on them too).
 * A violation with any other cause — including a regression of a fixed one — fails the suite.
 */
export const KNOWN_OPEN = Object.fromEntries(['C2', 'B2', 'D', 'G'].map((k) => [k, CAUSES[k]]));

// Messages of errors ARTHA throws on purpose when it cannot be sure (fail closed).
const FAIL_CLOSED = [
  /reconciliation (is )?locked/i, /reconciliation aborted/i, /refusing to (guess|assume)/i, /manual reconciliation required/i,
  /reconciliation required/i, /not fully confirmed/i, /Could not confirm cancellation/i, /still being reconciled/i,
  /response (for \S+ )?is invalid/i, /has an invalid size/i, /did not decrease/i, /changed side/i, /no contracts left to close/i,
  /ownership is ambiguous/i, /side conflicts/i, /side does not match/i, /larger than the ARTHA plan/i, /malformed row/i,
  /wallet balance is missing/i, /available balance is missing/i, /equity is invalid/i, /duplicate position rows/i,
  /Invalid stop price/i, /Invalid take-profit prices/i, /Close percentage/i, /No market for/i, /Size is zero/i,
  /no stop price to protect/i, /more than \d+ pages of (open orders|fills|Delta order history)/i, /order history response is invalid/i,
  /that ARTHA does not manage; nothing was sent/i, /instead of the requested .*the entry was not sent/i, /will not guess which one to move/i,
  /has no contracts to protect/i, /returned no valid details for the \S+ entry order/i, /the plan was not changed/i,
];
// Exchange rejections that mean ARTHA sent something malformed (never expected from correct code).
const BAD_REQUEST_REJECTS = new Set(['duplicate_client_order_id', 'client_order_id_too_long', 'invalid_size', 'invalid_limit_price', 'invalid_stop_price',
  'invalid_side', 'invalid_order_type', 'invalid_product', 'bad_schema', 'unknown_route_in_fake', 'invalid_cursor', 'invalid_leverage']);
// Transport faults as worker/lib/delta.js words them (what the fake injects).
const INJECTED_TEXT = /timed out after \d+ms|network error \(fetch failed|: (?:502|503|504) |: 429 |empty or non-JSON success response/;
// A JavaScript runtime error surfacing in a log message is always a bug, whatever else the message says.
const JS_ERROR_TEXT = /TypeError|ReferenceError|RangeError|SyntaxError|Cannot read properties|is not a function|is not defined|Maximum call stack/;
// Errors the bot is expected to log as part of normal operation under chaos (beyond fail-closed ones):
// dashboard commands refused by the risk checks (core/risk.js checkPlan blockers) and similar.
const BOT_EXPECTED = [/Hedge/i, /Live account reconciliation is unavailable/i, /Live trading is switched off/i,
  /not chasing/i, /rounds to zero/i, /Kill switch is on/i, /Already \d+ open trades/i, /already has a live trade/i, /not in your allowed assets/i,
  /Stop loss is not (below|above) the entry/i, /already through the stop loss/i, /more than 15% away/i, /Daily loss limit/i, /no longer awaiting approval/i,
  /No pending update/i, /Plan not found/i, /No stop loss in the plan/i, /Direction is unclear/i, /is not tradable here/i, /technical checks agree/i];

const iso = (w) => new Date(w.clock.t).toISOString();
const dirOf = (side) => (side === 'long' ? 1 : -1);
const bump = (bag, k, n = 1) => { bag[k] = (bag[k] || 0) + n; };
const fmt = (n, d = 2) => (Number.isFinite(n) ? n.toFixed(d) : String(n));

// ============================================================================ market / fault profiles
function pickProfile(rng, kind) {
  const W = (s) => ({ lost: 0.012 * s, net_before: 0.006 * s, gw_before: 0.006 * s, rate_limit: 0.008 * s, timeout_after: 0.015 * s, gw_after: 0.01 * s, empty_after: 0.008 * s });
  const R = (s) => ({ get_5xx: 0.02 * s, get_timeout: 0.012 * s, get_net: 0.008 * s, get_empty: 0.006 * s, rate_limit: 0.006 * s });
  const P = (s) => ({ stale: 0.3 * s, dup_rows: 0.01 * s, dup_zero: 0.02 * s, malformed: 0.004 * s });
  const roll = rng.next();
  let name;
  let faults;
  let race = 0;
  if (roll < 0.17) { name = 'calm'; faults = {}; }
  else if (roll < 0.38) { name = 'writes'; faults = W(1); }
  else if (roll < 0.55) { name = 'reads'; faults = { ...R(1), thin_book: 0.08 }; }
  else if (roll < 0.70) { name = 'lag'; faults = { ...P(1) }; race = 0.05; }
  else if (roll < 0.92) { name = 'chaos'; faults = { ...W(0.7), ...R(0.7), ...P(0.5), thin_book: 0.05 }; race = 0.08; }
  // Beyond Delta's documented contract: even the real-time GET /v2/positions lags. Reported separately.
  else { name = 'lag-rt'; faults = { ...P(1), stale_rt: 0.15 }; race = 0.05; }
  const regime = rng.pick(['quiet', 'normal', 'normal', 'wild']);
  return {
    name, regime,
    exchange: {
      faults, raceProb: race,
      volScale: { quiet: 0.6, normal: 1, wild: 1.7 }[regime],
      drift: rng.float(-3e-5, 3e-5),
      jumpPerSec: { quiet: 0.0003, normal: 0.0008, wild: 0.002 }[regime],
      bracketEditAfterFill: rng.chance(0.7) ? 'not_found' : 'edit',
      clientLookup: rng.chance(0.7) ? 'all' : 'open',
      partialFillProb: rng.float(0.15, 0.5),
      depthScale: rng.chance(0.1) ? 0.05 : 1,
      balance: 25000,
    },
    user: {
      manual: name === 'calm' ? 0.02 : 0.035, // user trades other markets on the same account
      sameMarket: kind === 'bot' ? 0.002 : 0.004, // user trades ARTHA's market (forces locks)
      closeArtha: 0.004, // user closes ARTHA's position on Delta's UI
      cancelStop: 0.008, // user deletes ARTHA's stop on Delta's UI
      cancelTp: 0.003,
      cancelEntry: 0.002, // user cancels ARTHA's resting entry on Delta's UI
      race: name === 'calm' ? 0 : 0.004, // user trades ARTHA's market at the instant ARTHA reads/acts on it
      jump: { quiet: 0.001, normal: 0.003, wild: 0.006 }[regime],
    },
    storm: name === 'calm' ? 0 : 0.01,
  };
}

// ============================================================================ invariant checker
class Checker {
  constructor(w) {
    this.w = w;
    this.found = new Map();
    this.counts = {};
    this.errors = {};
    this.events = {};
    this.mismatch = {};
    this.placedStale = {};
    this.unknownStale = {};
    this.unprot = {};
    this.through = {};
    this.pnlChecked = new Set();
    this.settled = new Set();
    this.openingAttempts = new Map();
    this.cursor = 0;
    this.maxUnprotected = 0;
    this.adopted = new Set();
    this.openSeen = new Set();
    this.adoptKind = {};
  }
  /** Which root cause (CAUSES key) explains a violation, if any. */
  causeOf(inv, planId, msg, extra) {
    if (planId && this.adopted.has(planId)) return this.adoptKind[planId] || 'C';
    // The user traded the product while ARTHA was closing (ARTHA saw the new contracts in its position read).
    // If ARTHA's tracked size was accurate, closing them anyway is a sizing bug of close(); if an exit of its
    // own (a target fill) had not been booked yet, its ownership limit was stale — the C2 ledger problem.
    if (extra.racedClose) return extra.staleTracked ? 'C2' : null;
    if (/^g/.test(inv) && (extra.tags || []).includes('own_order_closed_user_contracts')) return 'C2';
    if (inv === 'd1-orders' && extra.entryLeft) return 'E';
    if ((inv === 'd1' || inv === 'f1') && extra.orphanEntry) return 'E';
    if (inv === 'g-fetch') return 'B';
    if (inv === 'g-fetch-own') return 'B2';
    if (inv === 'g-window') return 'A';
    if (inv === 'g-attribution') return 'D';
    if (inv === 'b-exchange' && (extra.role === 'sl_child' || extra.role === 'tp_child')) return 'G';
    if ((inv === 'b' || inv === 'f2') && extra.role === 'tp') return 'G'; // reduce-only targets sized to the plan, not to what it holds
    if ((inv === 'b' || inv === 'f2') && extra.role === 'entry') return 'H';
    // ARTHA closed / put a whole-position stop on contracts it believed were its own: ownership inferred
    // from the net position after its own contracts shrank (C2).
    if ((inv === 'b' || inv === 'f2') && (extra.role === 'close' || extra.role == null || /^other:|^reduce$/.test(extra.role))) return 'C2';
    if ((inv === 'b-exchange' || inv === 'f2') && (extra.role === 'pos_sl' || extra.role === 'stop')) return 'C2';
    if (inv === 'h' && /reading 'filter'/.test(msg) && /moveStop/.test(extra.stack || '')) return 'F';
    if (inv === 'i' && /duplicate_client_order_id/.test(msg) && /protect|re-placing|stop/i.test(msg)) return 'I';
    return null;
  }
  add(inv, planId, msg, extra = {}) {
    bump(this.counts, inv);
    const key = `${inv}:${planId || '-'}`;
    if (this.found.has(key)) return;
    const w = this.w;
    this.found.set(key, { inv, plan: planId || null, msg, harness: w.harness, seed: w.seed, episode: w.episode, tick: w.tick, phase: w.phase, profile: `${w.prof.name}/${w.prof.regime}/${w.prof.exchange.bracketEditAfterFill}/${w.prof.exchange.clientLookup}`, beyondContract: w.prof.name === 'lag-rt', recent: recentFaults(w), extra, ...extra });
  }
  error(e, where) {
    if (e && e.fakeDeltaBug) throw e; // the simulator itself is broken: fail loudly, never blame ARTHA
    if (e && e.chaos) {
      if (e.chaos.kind === 'reject') {
        bump(this.errors, `reject:${e.chaos.code}`);
        if (BAD_REQUEST_REJECTS.has(e.chaos.code)) this.add(e.chaos.code === 'duplicate_client_order_id' || e.chaos.code === 'client_order_id_too_long' ? 'i' : 'h', null, `${where}: Delta rejected a malformed ARTHA request (${e.message})`);
      } else bump(this.errors, `injected:${e.chaos.kind}`);
      return;
    }
    const msg = String((e && e.message) || e);
    if (FAIL_CLOSED.some((r) => r.test(msg))) { bump(this.errors, `fail_closed:${where}`); return; }
    this.add('h', null, `${where} threw an unexpected error: ${msg}`, { stack: String((e && e.stack) || '').split('\n').slice(0, 5).join(' | ') });
  }
  noteEvents(events) { for (const e of events || []) bump(this.events, e.kind); }
  /** A close during which the user traded the same product: what ARTHA's orders did is judged on its own. */
  closeDone(closing) {
    if (!closing || !closing.raced) return;
    const { ex } = this.w;
    for (const v of ex.drainViolations()) this.add(v.inv, ex.planIdOfKey(v.plan) || v.plan, v.msg, { during: this.w.phase, role: v.role, racedClose: true, staleTracked: closing.staleTracked });
  }
  /** An 'error' event the bot logged after catching an exception: injected faults and fail-closed only. */
  botError(message) {
    const full = String(message || '');
    if (JS_ERROR_TEXT.test(full)) { this.add('h', null, `bot logged a JavaScript error: ${full.slice(0, 300)}`); return; }
    if (/kill switch ON/i.test(full)) { bump(this.errors, 'bot:kill_report'); return; }
    if (INJECTED_TEXT.test(full)) { bump(this.errors, 'bot:injected'); return; }
    if (FAIL_CLOSED.some((r) => r.test(full))) { bump(this.errors, 'bot:fail_closed'); return; }
    if (BOT_EXPECTED.some((r) => r.test(full))) { bump(this.errors, 'bot:expected'); return; }
    const reject = /Delta (?:GET|POST|PUT|DELETE) \S+: ([a-z_]+)\b/.exec(full);
    if (reject) {
      bump(this.errors, `bot:reject:${reject[1]}`);
      if (BAD_REQUEST_REJECTS.has(reject[1])) this.add(reject[1] === 'duplicate_client_order_id' ? 'i' : 'h', null, `bot logged a malformed-request rejection: ${full.slice(0, 300)}`);
      return;
    }
    this.add('h', null, `bot logged an unexpected error: ${full.slice(0, 300)}`);
  }

  /** Calls since the last tick: opening orders per plan (a) and client order id hygiene (i). */
  scanCalls() {
    const { ex } = this.w;
    const fresh = ex.callsSince(this.cursor);
    this.cursor = ex.callSeq();
    for (const c of fresh) {
      if (c.method !== 'POST' || c.path !== '/v2/orders' || !c.body) continue;
      const b = c.body;
      const cid = b.client_order_id;
      if (cid != null && String(cid).length > 32) this.add('i', null, `client order id longer than 32 characters: ${cid}`);
      if (b.reduce_only || b.stop_order_type) continue;
      const key = planKeyOfClientId(cid);
      if (!key) { this.add('a', null, `opening order sent without an ARTHA client order id: ${JSON.stringify(b).slice(0, 200)}`); continue; }
      const prev = this.openingAttempts.get(key) || [];
      prev.push({ cid, fault: c.fault, outcome: c.outcome, tick: this.w.tick });
      this.openingAttempts.set(key, prev);
      if (prev.length > 1) this.add('a', ex.planIdOfKey(key) || key, `plan sent ${prev.length} opening orders: ${prev.map((x) => `${x.cid}@${x.tick}(${x.fault || x.outcome})`).join(', ')}`);
    }
  }

  tick({ syncOk, fresh }) {
    const w = this.w;
    const { ex } = w;
    for (const v of ex.drainViolations()) this.add(v.inv, ex.planIdOfKey(v.plan) || v.plan, v.msg, { during: w.phase, role: v.role });
    this.scanCalls();
    let unprotected = 0;
    for (const plan of w.allPlans()) unprotected += this.checkPlan(plan, syncOk, fresh);
    this.maxUnprotected = Math.max(this.maxUnprotected, unprotected);
  }

  checkPlan(plan, syncOk, fresh) {
    const w = this.w;
    const { ex } = w;
    const id = plan.id;
    // A finished plan that is flat with no live order can never change again (only its own orders could
    // give it contracts), so it is checked once.
    if (this.settled.has(id) && TERMINAL.has(plan.status)) return 0;
    const t = ex.truth.plan(id);
    const dir = dirOf(plan.side);
    const held = dir * t.qty;
    const size = Math.floor(Number(plan.size_contracts) || 0);
    if (held < 0) this.add('c', id, `holds ${t.qty} ${t.symbol} contracts against its ${plan.side} direction (over-closed)`);
    if (held > size && size > 0) this.add('c', id, `holds ${held} ${t.symbol} contracts, more than its size ${size}`);
    const mine = ex.truth.orders({ planId: id });
    const liveOrders = mine.filter((o) => ACTIVE_ORDER.has(o.state));
    const symbol = MARKETS[plan.asset] ? MARKETS[plan.asset].symbol : plan.asset;
    if (plan.status === 'open') {
      // Adoption: ARTHA's remaining equals its own contracts plus the user's same-direction contracts on that
      // market — it took the net position as its own, when the plan opened / kept filling (C) or after its own
      // contracts shrank below its tracked size so the ownership lock no longer fires (C2). Judged right after
      // a healthy, fresh sync (no fill can land between ARTHA's read and this check).
      const rem = Math.floor(Number(plan.remaining) || 0);
      const manual = ex.truth.manualQty(plan.asset) * dir;
      const firstOpen = !this.openSeen.has(id);
      this.openSeen.add(id);
      if (manual > 0 && rem > held && rem === held + manual && syncOk && fresh && !this.adopted.has(id)) {
        this.adopted.add(id);
        // C: the entry never filled at all (fixed); C2: ARTHA's own contracts were (partly) closed by its exits —
        // stop/target legs, possibly between two syncs right after the entry filled — and the net position left
        // over is the user's.
        this.adoptKind[id] = firstOpen && !t.fills.length ? 'C' : 'C2';
        this.add('d3', id, `${firstOpen ? 'opened' : 'is open'} with remaining ${rem} while only ${held} of the ${symbol} contracts are its own — the other ${manual} are the user's${t.fills.length ? ` (its own ${t.fills.length} fill(s) were already offset by its exits)` : ''}`);
      }
    }
    if (TERMINAL.has(plan.status)) {
      if (t.qty !== 0) this.add('d1', id, `${plan.status} (${plan.close_reason || '-'}) while Delta still holds ${held} of its ${symbol} contracts`, { status: plan.status, reason: plan.close_reason, orphanEntry: this.orphanEntryFill(plan) });
      const opening = liveOrders.filter((o) => !o.reduce_only && !o.close_on_trigger && !o.stop_order_type);
      if (opening.length) this.add('d1-orders', id, `${plan.status} (${plan.close_reason || '-'}) but its ${opening.map((o) => `${o.role} ${o.id} (${o.unfilled_size}/${o.size} unfilled)`).join(', ')} can still open exposure`, { entryLeft: opening.some((o) => o.role === 'entry') });
      if (!this.pnlChecked.has(id) && t.qty === 0 && !liveOrders.length) { this.pnlChecked.add(id); this.checkPnl(plan, t); }
      if (t.qty === 0 && !liveOrders.length) this.settled.add(id);
    }
    if (plan.status === 'open') {
      // Documented "busy" states where remaining legitimately differs from the exchange: a close being
      // reconciled, cancellations being retried, realized P&L waiting for Delta's fills (pnl_pending_since).
      const busy = plan.orders && (plan.orders.close_intent || (plan.orders.pending_cancel || []).length || plan.orders.pnl_pending_since);
      const rem = Math.floor(Number(plan.remaining) || 0);
      if (rem === held) this.mismatch[id] = 0;
      else if (!busy && syncOk && fresh) {
        const n = (this.mismatch[id] || 0) + 1;
        this.mismatch[id] = n;
        if (n >= LAG_WINDOW) this.add('d2', id, `open with remaining ${rem} but Delta holds ${held} of its ${symbol} contracts for ${n} healthy syncs`);
      }
    }
    if (plan.status === 'placed') {
      const entries = mine.filter((o) => o.role === 'entry');
      const liveEntry = entries.some((o) => ACTIVE_ORDER.has(o.state));
      if (entries.length && !liveEntry && syncOk && fresh && !held) {
        const n = (this.placedStale[id] || 0) + 1;
        this.placedStale[id] = n;
        const e = entries[entries.length - 1];
        const filled = e.size - e.unfilled_size;
        if (n >= LAG_WINDOW + 1) this.add('d4', id, `still "placed" ${n} healthy syncs after its entry ${e.id} ended on Delta (${e.state}, ${filled}/${e.size} filled${filled ? `, exchange P&L ${fmt(t.pnl)} USD not booked` : ''})`, { filled });
      } else this.placedStale[id] = 0;
      const unknown = plan.orders && plan.orders.submission_unknown && !entries.length;
      const age = w.clock.t - (Date.parse((plan.orders && plan.orders.entry_submitted_at) || plan.updated_at || '') || w.clock.t);
      const quiet = ex.truth.netQty(plan.asset) === 0 && !ex.truth.orders({ asset: plan.asset, active: true }).length;
      if (unknown && syncOk && quiet && age > (liveMod.ENTRY_UNKNOWN_GRACE_MS || 120000) + 2 * TICK_MS) {
        const n = (this.unknownStale[id] || 0) + 1;
        this.unknownStale[id] = n;
        if (n >= LAG_WINDOW + 1) this.add('d5', id, `entry Delta never received is still "placed" ${Math.round(age / 1000)} s after submission on a flat, order-free market`);
      } else this.unknownStale[id] = 0;
    }
    let unprotected = 0;
    if (LIVE_ACTIVE.has(plan.status) && held > 0) {
      const prot = ex.truth.protection(plan.asset, dir);
      if (prot.covered < held) {
        unprotected = 1;
        if (syncOk) this.unprot[id] = (this.unprot[id] || 0) + 1;
        if (this.unprot[id] > PROTECT_GRACE_TICKS) this.add('e1', id, `${held} ${t.symbol} contracts without a stop-loss on Delta for ${this.unprot[id]} healthy syncs (stops cover ${prot.covered})`);
      } else this.unprot[id] = 0;
      const stop = Number(plan.stop_loss);
      const buf = Number.isFinite(botMod.SOFT_STOP_BUFFER) ? botMod.SOFT_STOP_BUFFER : 0.0015;
      const mark = ex.truth.mark(plan.asset);
      const through = stop > 0 && (dir > 0 ? mark <= stop * (1 - buf) : mark >= stop * (1 + buf));
      if (through) {
        if (syncOk) this.through[id] = (this.through[id] || 0) + 1;
        if (this.through[id] > SOFT_STOP_GRACE_TICKS) this.add('e2', id, `mark ${fmt(mark, 4)} is through the stop ${stop} with ${held} ${t.symbol} contracts still open for ${this.through[id]} healthy syncs`);
      } else this.through[id] = 0;
    } else { this.unprot[id] = 0; this.through[id] = 0; }
    return unprotected;
  }

  /** Did the plan's own entry order fill after the plan was declared finished (an orphan position)? */
  orphanEntryFill(plan) {
    const end = Date.parse(plan.closed_at || plan.updated_at || '');
    if (!Number.isFinite(end)) return false;
    const key = planKey(plan.id);
    return this.w.ex.truth.fills({ asset: plan.asset, from: end + 1 }).some((f) => f._owner === key && f._orderRole === 'entry');
  }

  checkPnl(plan, t) {
    const booked = Number(plan.realized_pnl) || 0;
    const diff = booked - t.pnl;
    if (!t.fills.length && Math.abs(booked) <= PNL_TOL) return;
    if (Math.abs(diff) <= PNL_TOL) return;
    const d = diagnosePnl(this.w, plan, t);
    // A failed fills read after ARTHA's OWN close keeps the running estimate (close-order fill price, earlier
    // reductions booked at target prices, configured fee rates): B2, accepted. After an exchange-side close
    // the plan must wait for its fills instead (B, fixed). ARTHA's own close shows as a priced close fill.
    const ownClose = (plan.fills || []).some((f) => f && !['entry', 'take_profit', 'exchange_reduce', 'hedge', 'exchange_closed'].includes(f.type) && Number(f.contracts) > 0 && Number(f.price) > 0);
    const fetchInv = d.tags.includes('fills_fetch_failed') && (ownClose || (plan.close_reason && plan.close_reason !== 'exchange_closed')) ? 'g-fetch-own' : 'g-fetch';
    const inv = d.tags.includes('fills_fetch_failed') ? fetchInv : d.tags.includes('other_plan_fills_in_window') ? 'g-window' : d.tags.includes('manual_fills_in_window') ? 'g-attribution' : 'g';
    this.add(inv, plan.id, `${plan.status} (${plan.close_reason || '-'}) booked ${fmt(booked)} USD but its fills realized ${fmt(t.pnl)} (diff ${fmt(diff)}): ${d.text}`, { booked, truth: t.pnl, tags: d.tags });
  }

  /** After faults stopped and the user fixed manual contracts: every plan must agree with the exchange. */
  converge() {
    const w = this.w;
    const { ex } = w;
    for (const plan of w.allPlans()) {
      const t = ex.truth.plan(plan.id);
      const held = dirOf(plan.side) * t.qty;
      if (plan.status === 'open') {
        const rem = Math.floor(Number(plan.remaining) || 0);
        if (rem !== held) this.add('converge', plan.id, `after ${SETTLE_TICKS} fault-free syncs: open with remaining ${rem}, Delta holds ${held}`);
        if (plan.orders && plan.orders.close_intent) this.add('converge', plan.id, `after ${SETTLE_TICKS} fault-free syncs a close intent is still unresolved (${plan.orders.close_intent.client_order_id})`);
        if (plan.orders && (plan.orders.pending_cancel || []).length) this.add('converge', plan.id, `after ${SETTLE_TICKS} fault-free syncs order cancellations are still pending: ${plan.orders.pending_cancel.join(',')}`);
      }
      if (plan.status === 'placed') {
        const live = ex.truth.orders({ planId: plan.id, role: 'entry', active: true });
        // An unknown entry is only released on a flat market with no open orders (by design): while the user
        // holds a position or orders there, waiting is the documented behaviour, not a liveness bug.
        const quiet = ex.truth.netQty(plan.asset) === 0 && !ex.truth.orders({ asset: plan.asset, active: true }).length;
        const waitingByDesign = plan.orders && plan.orders.submission_unknown && !quiet;
        if (!live.length && !held && !waitingByDesign) this.add('converge', plan.id, `after ${SETTLE_TICKS} fault-free syncs still "placed" without a live entry order on Delta (${plan.orders && plan.orders.submission_unknown ? 'submission unknown' : 'entry ended'})`);
      }
    }
  }

  /** Kill switch outcome: exposure left only on plans still reported active; manual book untouched. */
  kill(before, label) {
    const w = this.w;
    const { ex } = w;
    for (const v of ex.drainViolations()) this.add(v.inv === 'b' || v.inv === 'b-exchange' ? 'f2' : v.inv, ex.planIdOfKey(v.plan) || v.plan, `${label}: ${v.msg}`, { role: v.role });
    for (const plan of w.allPlans()) {
      const t = ex.truth.plan(plan.id);
      const opening = ex.truth.orders({ planId: plan.id, active: true }).filter((o) => !o.reduce_only && !o.close_on_trigger && !o.stop_order_type);
      if ((t.qty !== 0 || opening.length) && !LIVE_ACTIVE.has(plan.status)) {
        this.add('f1', plan.id, `${label}: plan reported ${plan.status} (${plan.close_reason || '-'}) but ARTHA still has ${t.qty} ${t.symbol || plan.asset} contracts${opening.length ? ` and ${opening.length} live opening order(s)` : ''} on Delta`, { orphanEntry: opening.some((o) => o.role === 'entry') || this.orphanEntryFill(plan) });
      }
    }
    // f2: the user's manual contracts are only ever touched by ARTHA's own orders through the netting
    // ledger (raised above as b/b-exchange → f2); the user changing them during the kill switch is fine.
    const ordersNow = new Set(ex.truth.orders({ kind: 'manual', active: true }).map((o) => o.id));
    for (const id of before.manualOrders) {
      const o = ex.truth.order(id);
      if (!ordersNow.has(id) && o && o.cancellation_reason === 'cancelled_by_api') this.add('f2', null, `${label}: the user's order ${id} was cancelled by ARTHA`);
    }
  }

  result() {
    // Causes are assigned at the end: an adoption is only recognised a sync or two after its first symptom.
    const found = [...this.found.values()].map((f) => ({ ...f, cause: this.causeOf(f.inv, f.plan, f.msg, f.extra || {}) }));
    return { found, counts: this.counts, errors: this.errors, events: this.events, maxUnprotected: this.maxUnprotected };
  }
}

function recentFaults(w) {
  const calls = w.ex.calls;
  const out = [];
  for (let i = calls.length - 1; i >= 0 && out.length < 6; i--) {
    const c = calls[i];
    if (c.fault || c.race) out.push(`${c.fault || 'race'}:${c.method} ${c.path.replace(/client_order_id\/.*/, 'client_order_id/…')}@${new Date(c.t).toISOString().slice(11, 19)}`);
    if (w.clock.t - c.t > 120000) break;
  }
  return out;
}

/**
 * Why does a finished plan's booked P&L differ from what its own fills realized? Replays ARTHA's formula
 * (closing-side fills against entry_fill, minus every commission) over exactly the fills Delta returned to
 * it while finalizing, to tell contamination (fills that are not the plan's), a failed fills read (running
 * estimate kept) and an entry-price basis problem apart.
 */
function diagnosePnl(w, plan, t) {
  const { ex } = w;
  const m = MARKETS[plan.asset];
  const key = planKey(plan.id);
  const tags = [];
  const notes = [];
  const closed = Date.parse(plan.closed_at || '') || w.clock.t;
  const fetches = ex.calls.filter((c) => c.path === '/v2/fills' && c.t >= closed - 2000 && c.t <= closed + 2000 && String((c.query || {}).product_ids || '') === String(m.productId));
  const failed = fetches.some((c) => c.fault);
  const byId = new Map(ex.truth.fills({ asset: plan.asset }).map((f) => [f.id, f]));
  // One fetch = the pages sharing a start_time. Another plan on the same product may read its own window in
  // the same tick, so each fetch is replayed separately rather than as one union.
  const groups = new Map();
  for (const c of fetches) {
    const k = String((c.query || {}).start_time);
    groups.set(k, [...(groups.get(k) || []), ...(c.fillIds || [])]);
  }
  const rowsOf = (ids) => [...new Set(ids)].map((id) => byId.get(id)).filter(Boolean);
  const seen = rowsOf(fetches.flatMap((c) => c.fillIds || []));
  const own = (f) => (f._touched || []).some((x) => x.key === key);
  const entryId = Number(plan.orders && plan.orders.entry);
  const afterEntry = (f) => !(entryId > 0) || Number(f.order_id) >= entryId;
  const entry = Number(plan.entry_fill) || 0;
  const dir = dirOf(plan.side);
  const closeSide = plan.side === 'long' ? 'sell' : 'buy';
  const replay = (rows) => {
    let gross = 0;
    let fees = 0;
    for (const f of rows) {
      fees += Number(f.commission) || 0;
      if (f.side === closeSide) gross += (Number(f.price) - entry) * dir * f.size * m.contractValue;
    }
    return Math.round((gross - fees) * 100) / 100;
  };
  const booked = Number(plan.realized_pnl) || 0;
  const matches = (rows) => Math.abs(booked - replay(rows)) <= PNL_TOL;
  if (failed) { tags.push('fills_fetch_failed'); notes.push('GET /v2/fills failed while finalizing'); }
  let used = null;
  let usedStart = null;
  for (const [start, ids] of groups) {
    const rows = rowsOf(ids);
    used = matches(rows) ? rows : matches(rows.filter(afterEntry)) ? rows.filter(afterEntry) : null;
    if (used) { usedStart = start; break; }
  }
  if (used) {
    const foreign = used.filter((f) => !own(f));
    const ownOrderOnUser = foreign.filter((f) => f._owner === key);
    const fromPlans = foreign.filter((f) => f._owner !== 'manual' && f._owner !== key);
    const fromUser = foreign.filter((f) => f._owner === 'manual');
    if (ownOrderOnUser.length) { tags.push('own_order_closed_user_contracts'); notes.push(`${ownOrderOnUser.length} fill(s) of its own orders closed the user's contracts and were booked as its exit`); }
    if (fromPlans.length) { tags.push('other_plan_fills_in_window'); notes.push(`${fromPlans.length} fill(s) of another ARTHA plan on ${m.symbol} were booked to this plan (window from ${new Date(Number(usedStart) / 1000).toISOString().slice(11, 19)})`); }
    if (fromUser.length) { tags.push('manual_fills_in_window'); notes.push(`${fromUser.length} manual fill(s) on ${m.symbol} were booked to this plan`); }
    if (!foreign.length) {
      const opening = used.filter((f) => own(f) && f.side !== closeSide);
      const avg = opening.reduce((a, f) => a + Number(f.price) * f.size, 0) / Math.max(1, opening.reduce((a, f) => a + f.size, 0));
      tags.push('entry_price_basis');
      notes.push(`booked from its own fills but against entry_fill ${entry} (its own entry fills average ${fmt(avg, 4)})`);
      if (ex.truth.fills({ asset: plan.asset, from: (t.firstFillT || 0) - 120000, to: closed }).some((f) => f._owner === 'manual')) tags.push('manual_fills_in_window');
    }
  } else if (!failed) {
    tags.push(plan.fills && plan.fills.some((f) => f && f.estimated) ? 'estimate_kept' : 'unexplained');
    notes.push(seen.length ? 'booked value matches no replay of the fills Delta returned' : 'no fills read while finalizing');
  }
  if (TERMINAL.has(plan.status) && plan.status !== 'closed' && t.fills.length) { tags.push('traded_but_not_closed'); notes.push(`plan is ${plan.status} but traded ${t.fills.length} fill(s) on Delta`); }
  if (!tags.length) tags.push('unexplained');
  return { tags, text: notes.join('; ') || 'no cause found' };
}

// ============================================================================ shared plan helpers
function makePlan(w, asset) {
  const { rng, ex } = w;
  const m = MARKETS[asset];
  const q = ex.truth.quote(asset);
  const side = rng.chance(0.5) ? 'long' : 'short';
  const dir = dirOf(side);
  const kind = rng.pick(['market', 'market', 'limit', 'zone']);
  let entryLow = null;
  let entryHigh = null;
  let ref = dir > 0 ? q.ask : q.bid;
  if (kind !== 'market') {
    const off = rng.chance(0.15) ? -rng.float(0.0003, 0.0015) : rng.float(0.0005, 0.006); // mostly resting, sometimes marketable
    const center = q.mark * (1 - dir * off);
    if (kind === 'limit') { entryLow = entryHigh = roundToTick(center, m.tick); ref = entryLow; }
    else {
      const half = q.mark * rng.float(0.0003, 0.0015);
      entryLow = roundToTick(center - half, m.tick);
      entryHigh = roundToTick(center + half, m.tick);
      ref = roundToTick((entryLow + entryHigh) / 2, m.tick);
    }
  }
  const base = dir > 0 ? Math.min(ref, q.bid) : Math.max(ref, q.ask);
  const dist = base * rng.float(0.003, 0.012);
  const stop = roundToTick(base - dir * dist, m.tick);
  const top = dir > 0 ? Math.max(ref, q.ask) : Math.min(ref, q.bid);
  const tps = [...new Set(Array.from({ length: rng.int(1, 3) }, (_, k) => roundToTick(top + dir * dist * (k + 1) * rng.float(0.7, 1.3), m.tick)))].sort((a, b) => (a - b) * dir);
  const size = Math.max(1, Math.floor(rng.float(150, 2500) / (ref * m.contractValue)));
  const at = iso(w);
  return {
    id: rng.uuid(), source: 'manual', author: 'chaos', asset, product_symbol: m.symbol, side, entry_type: kind, entry_low: entryLow, entry_high: entryHigh,
    stop_loss: stop, take_profits: tps, leverage: rng.int(2, 10), size_contracts: size, remaining: size, status: 'approved', mode: 'live',
    blockers: [], orders: {}, fills: [], tp_index: 0, realized_pnl: 0, fees: 0, created_at: at, updated_at: at,
  };
}
/** A stop the bot would accept (protectionProblem): protective side of a fresh price or of the entry. */
function newStop(w, plan) {
  const { rng, ex } = w;
  const m = MARKETS[plan.asset];
  const dir = dirOf(plan.side);
  const px = ex.truth.mark(plan.asset);
  const cur = Number(plan.stop_loss) || px * (1 - dir * 0.01);
  let s;
  if (plan.status === 'open') {
    const be = Number(plan.entry_fill);
    const r = rng.next();
    if (r < 0.3 && be > 0 && (be - px) * dir < 0) s = be;
    else if (r < 0.8) s = cur + (px - cur) * rng.float(0.2, 0.7);
    else s = cur - (px - cur) * rng.float(0.1, 0.5);
    s = roundToTick(s, m.tick);
    if ((s - px) * dir >= 0 || !(s > 0)) return null;
  } else {
    const ref = Number(plan.entry_low ?? px);
    s = roundToTick(ref * (1 - dir * rng.float(0.003, 0.01)), m.tick);
    if ((s - ref) * dir >= 0) return null;
  }
  return s === cur ? null : s;
}
function newTps(w, plan) {
  const { rng, ex } = w;
  const m = MARKETS[plan.asset];
  const dir = dirOf(plan.side);
  const px = ex.truth.mark(plan.asset);
  const r = Math.max(px * 0.002, Math.abs(px - (Number(plan.stop_loss) || px * 0.99)));
  const tps = [...new Set(Array.from({ length: rng.int(1, 3) }, (_, k) => roundToTick(px + dir * r * (k + 1) * rng.float(0.6, 1.2), m.tick)))].sort((a, b) => (a - b) * dir);
  return tps.every((tp) => (tp - px) * dir > 0) ? tps : null;
}

// ============================================================================ the user, on Delta's UI
function userActs(w) {
  const { rng, ex, prof } = w;
  const plans = w.allPlans();
  const arthaOn = (a) => plans.some((p) => p.asset === a && LIVE_ACTIVE.has(p.status)) || ex.truth.arthaQty(a) !== 0;
  const others = ASSETS.filter((a) => !arthaOn(a));
  const mine = ASSETS.filter(arthaOn);
  const sizeFor = (a, usd) => Math.max(1, Math.floor(usd / (ex.truth.mark(a) * MARKETS[a].contractValue)));
  if (others.length && rng.chance(prof.user.manual)) {
    const a = rng.pick(others);
    const q = ex.truth.quote(a);
    const side = rng.chance(0.5) ? 'buy' : 'sell';
    const r = rng.next();
    if (r < 0.4) ex.manual.market(a, side, sizeFor(a, rng.float(100, 1500)));
    else if (r < 0.7) ex.manual.limit(a, side, sizeFor(a, rng.float(100, 1500)), side === 'buy' ? q.bid * (1 - rng.float(0.001, 0.02)) : q.ask * (1 + rng.float(0.001, 0.02)));
    else if (r < 0.85) ex.manual.closePosition(a);
    else { const own = ex.truth.orders({ kind: 'manual', active: true }); if (own.length) ex.manual.cancel(rng.pick(own).id); }
  }
  if (mine.length && rng.chance(prof.user.sameMarket)) {
    const a = rng.pick(mine);
    const net = ex.truth.netQty(a);
    const side = net === 0 ? (rng.chance(0.5) ? 'buy' : 'sell') : (rng.chance(0.6) ? (net > 0 ? 'buy' : 'sell') : (net > 0 ? 'sell' : 'buy'));
    ex.manual.market(a, side, Math.max(1, Math.floor(Math.max(1, Math.abs(net)) * rng.float(0.1, 0.4))));
    w.userFixes.push({ at: w.tick + rng.int(3, 25), asset: a }); // the user follows ARTHA's "close the extra contracts" advice
  }
  if (rng.chance(prof.user.closeArtha)) {
    const held = ASSETS.filter((a) => ex.truth.arthaQty(a) !== 0);
    if (held.length) ex.manual.closePosition(rng.pick(held));
  }
  if (rng.chance(prof.user.cancelStop)) {
    const stops = ex.truth.orders({ kind: 'artha', active: true }).filter((o) => o.stop_order_type === 'stop_loss_order');
    if (stops.length) ex.manual.cancel(rng.pick(stops).id);
  }
  if (rng.chance(prof.user.cancelTp)) {
    const tps = ex.truth.orders({ kind: 'artha', active: true }).filter((o) => o.role === 'tp' || o.role === 'tp_child');
    if (tps.length) ex.manual.cancel(rng.pick(tps).id);
  }
  if (rng.chance(prof.user.cancelEntry)) {
    const entries = ex.truth.orders({ kind: 'artha', active: true, role: 'entry' });
    if (entries.length) ex.manual.cancel(rng.pick(entries).id);
  }
  if (rng.chance(prof.user.jump)) ex.jump(rng.pick(ASSETS), (rng.chance(0.5) ? 1 : -1) * rng.float(0.008, 0.035));
}
/** The user removes manual contracts from ARTHA's markets (ARTHA's lock message asks for exactly that). */
function userFixes(w, all = false) {
  const { ex } = w;
  const due = all ? w.userFixes.splice(0) : w.userFixes.filter((f) => f.at <= w.tick);
  if (!all) w.userFixes = w.userFixes.filter((f) => f.at > w.tick);
  const assets = new Set(due.map((f) => f.asset));
  if (all) for (const a of ASSETS) if (ex.truth.manualQty(a) !== 0 && (ex.truth.arthaQty(a) !== 0 || w.allPlans().some((p) => p.asset === a && LIVE_ACTIVE.has(p.status)))) assets.add(a);
  for (const a of assets) {
    const q = ex.truth.manualQty(a);
    if (q !== 0) ex.manual.market(a, q > 0 ? 'sell' : 'buy', Math.abs(q));
  }
}
function maybeStorm(w) {
  const { rng, ex } = w;
  if (w.stormLeft > 0) { if (--w.stormLeft === 0) ex.setFaultScale(1); return; }
  if (w.prof.storm && rng.chance(w.prof.storm)) { w.stormLeft = rng.int(2, 8); ex.setFaultScale(4); }
}
/**
 * The user trades ARTHA's product at the very moment ARTHA reads its real-time position (between two of
 * ARTHA's calls), then removes the contracts a few ticks later as ARTHA's lock message asks. Only position
 * reads are raced: a manual trade landing between ARTHA's last read and its order is an unavoidable netting
 * race (ARTHA's order then nets against the user's brand-new contracts), not something ARTHA can prevent.
 * Uses its own random stream so the rest of the episode does not depend on how many calls ARTHA makes.
 */
function installUserRace(w, epSeed) {
  const rr = createRng(hashSeed(epSeed, 'user-race'));
  w.ex.setOnCall((method, path, query) => {
    if (w.phase !== 'run' || !w.prof.user.race || w.inRace) return;
    const pid = method === 'GET' && path === '/v2/positions' ? Number(query && query.product_id) : null;
    const asset = pid ? ASSETS.find((a) => MARKETS[a].productId === pid) : null;
    // Races are 10× likelier while ARTHA is closing a position (the user reacting at the same moment).
    const closing = w.closing && w.closing.asset === asset;
    if (!asset || !rr.chance(closing ? Math.max(0.05, w.prof.user.race * 10) : w.prof.user.race)) return;
    w.inRace = true;
    try {
      const net = w.ex.truth.netQty(asset);
      const side = net > 0 || (net === 0 && rr.chance(0.5)) ? 'buy' : 'sell';
      const size = Math.max(1, Math.round(Math.abs(net) * rr.float(0.05, 0.3)));
      w.ex.manual.market(asset, rr.chance(0.75) ? side : (side === 'buy' ? 'sell' : 'buy'), size);
      w.userFixes.push({ at: w.tick + rr.int(2, 12), asset });
      if (closing) w.closing.raced = true;
      bump(w.stats.actions, closing ? 'user_race_during_close' : 'user_race');
    } finally { w.inRace = false; }
  });
}
function manualSnapshot(w) {
  return { manual: Object.fromEntries(ASSETS.map((a) => [a, w.ex.truth.manualQty(a)])), manualOrders: w.ex.truth.orders({ kind: 'manual', active: true }).map((o) => o.id) };
}

// ============================================================================ createLive harness
// The bot's responsibilities around live.js are emulated exactly as worker/bot.js implements them:
// actions only after a successful sync, close intents persisted before the close is sent (fresh client
// id per attempt, no second close while one is unresolved), execute errors mark the plan "error",
// the protection monitor (re-place a missing stop every PROTECT_RETRY_MS, close if breached) and the
// software stop (mark through stop by SOFT_STOP_BUFFER for SOFT_STOP_DELAY_MS).
async function runLiveEpisode(seed, episode, opts = {}) {
  const epSeed = hashSeed(seed, 'live', episode);
  const rng = createRng(hashSeed(epSeed, 'harness'));
  const prof = pickProfile(rng, 'live');
  const clock = { t: T0 + (episode % 997) * 86400000 };
  const trace = opts.trace ? [] : null;
  const ex = createFakeDelta({ seed: epSeed, clock, ...prof.exchange, trace: trace ? (m) => trace.push(m) : null });
  const live = createLive(ex, { log: QUIET, now: () => new Date(clock.t) });
  const risk = { ...DEFAULT_RISK, breakeven_after_tp1: rng.chance(0.7) };
  const store = new Map();
  const w = {
    harness: 'live', seed, episode, prof, rng, ex, live, clock, risk, tick: 0, phase: 'run', lastState: null, protection: null,
    protectTried: {}, softSince: {}, killed: false, userFixes: [], stormLeft: 0, trace, store,
    allPlans: () => [...store.values()],
    save: (p) => { store.set(p.id, p); return p; },
    stats: { plans: 0, kills: 0, actions: {} },
  };
  w.check = new Checker(w);
  installUserRace(w, epSeed);
  const ticks = opts.ticks || rng.int(50, 200);
  for (let i = 0; i < ticks; i++) await liveStep(w, true);
  w.phase = 'settle';
  ex.setFaultScale(0);
  ex.setRace(0);
  userFixes(w, true);
  for (let i = 0; i < SETTLE_TICKS; i++) await liveStep(w, false);
  w.check.converge();
  if (!w.killed && rng.chance(0.35)) {
    w.phase = 'final-kill';
    await liveKillSwitch(w, 'final kill switch');
    for (let i = 0; i < 4; i++) await liveStep(w, false);
  }
  ex.selfCheck();
  return { ...w.check.result(), ticks: w.tick, plans: w.allPlans(), stats: w.stats, exStats: ex.stats, trace };
}

async function liveStep(w, running) {
  const { ex } = w;
  w.tick++;
  ex.step(TICK_MS);
  if (running) { userActs(w); maybeStorm(w); }
  userFixes(w);
  const seq = ex.callSeq();
  let ok = false;
  try {
    const res = await w.live.sync(w.allPlans().filter((p) => !TERMINAL.has(p.status)), w.risk);
    for (const p of res.plans) w.save(p);
    w.lastState = res.state;
    w.protection = Array.isArray(res.protection) ? res.protection : null;
    w.check.noteEvents(res.events);
    ok = true;
  } catch (e) { w.check.error(e, 'sync'); }
  const fresh = !ex.callsSince(seq).some((c) => c.fault === 'stale' || c.race);
  if (ok) { await liveProtection(w); await liveSoftStop(w); }
  if (ok && running) await liveActions(w);
  w.check.tick({ syncOk: ok, fresh });
}

async function liveProtection(w) {
  if (!w.protection || typeof w.live.protect !== 'function') return;
  const retry = Number(liveMod.PROTECT_RETRY_MS) || 30000;
  for (const r of w.protection) {
    const plan = w.store.get(r.planId);
    if (!plan) continue;
    if (r.protected) { delete w.protectTried[r.planId]; continue; }
    const tried = w.protectTried[r.planId];
    if (tried && w.clock.t - tried < retry) continue;
    w.protectTried[r.planId] = w.clock.t;
    bump(w.stats.actions, 'protect');
    try {
      const out = await w.live.protect(plan, w.ex.truth.mark(plan.asset));
      if (out && out.breached) await liveClose(w, plan, 100, 'unprotected_stop_breached');
    } catch (e) { w.check.error(e, 'protect'); }
  }
}
async function liveSoftStop(w) {
  const buf = Number.isFinite(botMod.SOFT_STOP_BUFFER) ? botMod.SOFT_STOP_BUFFER : 0.0015;
  const delay = Number.isFinite(botMod.SOFT_STOP_DELAY_MS) ? botMod.SOFT_STOP_DELAY_MS : 5000;
  for (const plan of w.allPlans().filter((p) => p.status === 'open' && Number(p.stop_loss) > 0 && Number(p.remaining) > 0)) {
    const px = w.ex.truth.mark(plan.asset);
    const stop = Number(plan.stop_loss);
    const through = plan.side === 'long' ? px <= stop * (1 - buf) : px >= stop * (1 + buf);
    if (!through) { delete w.softSince[plan.id]; continue; }
    if (!w.softSince[plan.id]) { w.softSince[plan.id] = w.clock.t; continue; }
    if (w.clock.t - w.softSince[plan.id] < delay) continue;
    if (plan.orders && plan.orders.close_intent) continue;
    delete w.softSince[plan.id];
    bump(w.stats.actions, 'software_stop');
    await liveClose(w, plan, 100, 'software_stop');
  }
}

function freeAsset(w) {
  const st = w.lastState;
  if (!st) return null;
  const plans = w.allPlans();
  if (plans.filter((p) => LIVE_ACTIVE.has(p.status)).length >= 3) return null;
  if (w.protection && w.protection.some((r) => !r.protected)) return null; // the bot pauses entries while unprotected
  const free = ASSETS.filter((a) => {
    const m = MARKETS[a];
    const onMarket = (row) => row && (row.symbol === m.symbol || Number(row.product_id) === Number(m.productId));
    return !plans.some((p) => p.asset === a && LIVE_ACTIVE.has(p.status))
      && !(st.positions || []).some((row) => onMarket(row) && Number(row.size))
      && !(st.orders || []).some(onMarket);
  });
  return free.length ? w.rng.pick(free) : null;
}

async function liveActions(w) {
  const { rng } = w;
  if (!w.killed && rng.chance(0.12)) {
    const asset = freeAsset(w);
    if (asset) {
      const plan = makePlan(w, asset);
      w.ex.registerPlan(plan.id, asset);
      w.save(plan);
      w.stats.plans++;
      bump(w.stats.actions, `execute_${plan.entry_type}`);
      try {
        const res = await w.live.apply(plan, { type: 'execute' }, w.ex.truth.mark(asset), w.risk);
        w.save(res.plan);
        w.check.noteEvents(res.events);
      } catch (e) {
        w.check.error(e, 'execute');
        w.save({ ...plan, status: 'error', notes: String(e.message).slice(0, 300), updated_at: iso(w) });
      }
    }
  }
  for (const id of w.allPlans().filter((p) => LIVE_ACTIVE.has(p.status)).map((p) => p.id)) {
    const plan = w.store.get(id);
    if (!plan || !LIVE_ACTIVE.has(plan.status)) continue;
    const r = rng.next();
    if (plan.status === 'placed') {
      if (r < 0.04) await liveCancel(w, plan, 'manual');
      else if (r < 0.06) await liveMoveSl(w, plan);
      continue;
    }
    if (r < 0.025) await liveClose(w, plan, rng.pick([100, 100, 100, 50, 25]), 'manual_close');
    else if (r < 0.055) await liveMoveSl(w, plan);
    else if (r < 0.065) await liveSetTps(w, plan);
    else if (r < 0.07) await liveClose(w, plan, 100, 'Author cancelled', 'cancel');
  }
  if (!w.killed && rng.chance(0.004)) await liveKillSwitch(w, 'kill switch');
}

async function liveClose(w, plan0, percent, reason, type = 'close') {
  let plan = w.store.get(plan0.id);
  if (!plan || plan.status !== 'open') return null;
  if (plan.orders && plan.orders.close_intent) return null; // bot: a close is already unresolved — no second close
  bump(w.stats.actions, `close_${reason}`);
  const seq = (Number(plan.orders && plan.orders.close_seq) || 0) + 1;
  const cid = clientOrderId(plan.id, `c${seq}`);
  const key = String(reason || 'manual_close').toLowerCase().replace(/[^a-z]+/g, '_');
  plan = w.save({ ...plan, orders: { ...(plan.orders || {}), close_seq: seq, close_intent: { client_order_id: cid, percent: Number(percent) || 100, requested_at: iso(w), reason: key } } });
  w.closing = { asset: plan.asset, planId: plan.id, raced: false, staleTracked: Math.floor(Number(plan.remaining) || 0) > dirOf(plan.side) * w.ex.truth.plan(plan.id).qty };
  try {
    const res = await w.live.apply(plan, { type, percent, reason, clientOrderId: cid }, w.ex.truth.mark(plan.asset), w.risk);
    w.save({ ...res.plan, pending_update: null });
    w.check.noteEvents(res.events);
    return res.plan;
  } catch (e) { w.check.error(e, type); return null; } finally { w.check.closeDone(w.closing); w.closing = null; }
}
async function liveCancel(w, plan, reason) {
  bump(w.stats.actions, 'cancel_entry');
  try {
    const res = await w.live.apply(plan, { type: 'cancel', reason }, w.ex.truth.mark(plan.asset), w.risk);
    w.save({ ...res.plan, pending_update: null });
    w.check.noteEvents(res.events);
  } catch (e) { w.check.error(e, 'cancel'); }
}
async function liveMoveSl(w, plan) {
  const price = newStop(w, plan);
  if (price == null) return;
  bump(w.stats.actions, 'move_sl');
  try {
    const res = await w.live.apply(plan, { type: 'move_sl', price }, w.ex.truth.mark(plan.asset), w.risk);
    w.save({ ...res.plan, pending_update: null });
  } catch (e) { w.check.error(e, 'move_sl'); }
}
async function liveSetTps(w, plan) {
  const prices = newTps(w, plan);
  if (!prices) return;
  bump(w.stats.actions, 'set_tps');
  try {
    const res = await w.live.apply(plan, { type: 'set_tps', prices }, w.ex.truth.mark(plan.asset), w.risk);
    w.save({ ...res.plan, pending_update: null });
    w.check.noteEvents(res.events);
  } catch (e) { w.check.error(e, 'set_tps'); }
}
/** bot.killSwitch: two passes — cancel resting entries, close open plans — then report what is left. */
async function liveKillSwitch(w, label) {
  w.killed = true;
  w.stats.kills++;
  const before = manualSnapshot(w);
  for (let pass = 0; pass < 2; pass++) {
    for (const p of w.allPlans()) {
      if (p.status === 'placed') await liveCancel(w, p, 'kill_switch');
      else if (p.status === 'open') await liveClose(w, p, 100, 'kill_switch');
    }
    if (!w.allPlans().some((p) => LIVE_ACTIVE.has(p.status))) break;
  }
  w.check.kill(before, label);
}

// ============================================================================ createBot harness
// The real bot loop (liveTick → protectionTick → softStopTick → commands → riskMonitor) with the
// in-memory Supabase fake; the user drives it through dashboard commands and trades on Delta directly.
async function runBotEpisode(seed, episode, opts = {}) {
  const epSeed = hashSeed(seed, 'bot', episode);
  const rng = createRng(hashSeed(epSeed, 'harness'));
  const prof = pickProfile(rng, 'bot');
  const clock = { t: T0 + (episode % 997) * 86400000 + 5 * 3600000 };
  const trace = opts.trace ? [] : null;
  const ex = createFakeDelta({ seed: epSeed, clock, ...prof.exchange, trace: trace ? (m) => trace.push(m) : null });
  const db = fakeDb();
  db.tables.trade_settings = [{
    user_id: 'u1', bot_enabled: false, mode: 'live', auto_execute: false, kill_switch: false, sources: [],
    risk: { breakeven_after_tp1: rng.chance(0.7), max_positions: 3, max_daily_loss_pct: 3 }, hedge: { enabled: false },
    paper_equity: 10000, paper_start_equity: 10000, fx_usd_inr: 88, sync_to_artha: false, alerts: { enabled: false },
  }];
  const idRng = createRng(hashSeed(epSeed, 'uuid'));
  const restoreUuid = seededUuids(idRng);
  let bot;
  const w = {
    harness: 'bot', seed, episode, prof, rng, ex, clock, tick: 0, phase: 'run', db, userFixes: [], stormLeft: 0, trace,
    allPlans: () => db.tables.trade_plans || [],
    stats: { plans: 0, kills: 0, actions: {}, commands: {} },
  };
  w.check = new Checker(w);
  installUserRace(w, epSeed);
  try {
    bot = botMod.createBot({ db, delta: ex, x: null, llm: null, notify: { configured: false }, userId: 'u1', liveTrading: true, pollSeconds: 10, log: QUIET, now: () => new Date(clock.t), limits: HARD_LIMIT_DEFAULTS, stage: 'testnet' });
    w.bot = bot;
    await bot.start();
    const ticks = opts.ticks || rng.int(60, 160);
    for (let i = 0; i < ticks; i++) await botStep(w, true);
    w.phase = 'settle';
    ex.setFaultScale(0);
    ex.setRace(0);
    userFixes(w, true);
    for (let i = 0; i < SETTLE_TICKS; i++) await botStep(w, false);
    w.check.converge();
    if (rng.chance(0.35)) {
      w.phase = 'final-kill';
      await botCommand(w, 'kill_switch', { on: true });
      await botStep(w, false);
    }
    ex.selfCheck();
  } finally { restoreUuid(); }
  return { ...w.check.result(), ticks: w.tick, plans: w.allPlans(), stats: w.stats, exStats: ex.stats, trace };
}

function seededUuids(rng) {
  const c = globalThis.crypto;
  if (!c) return () => {};
  try {
    Object.defineProperty(c, 'randomUUID', { value: () => rng.uuid(), configurable: true, writable: true });
    return () => { try { delete c.randomUUID; } catch { /* ignore */ } };
  } catch { return () => {}; }
}

async function botCommand(w, type, payload) {
  bump(w.stats.commands, type);
  await w.db.insert('trade_commands', { user_id: 'u1', type, payload, status: 'pending', created_at: iso(w) });
}

async function botStep(w, running) {
  const { ex, db, rng } = w;
  w.tick++;
  ex.step(TICK_MS);
  if (running) { userActs(w); maybeStorm(w); }
  userFixes(w);
  if (running) await botCommands(w);
  const seq = ex.callSeq();
  const killsBefore = (db.tables.trade_commands || []).filter((c) => c.type === 'kill_switch' && c.status !== 'pending').length;
  const settingsBefore = !!(db.tables.trade_settings[0] && db.tables.trade_settings[0].kill_switch);
  const before = manualSnapshot(w);
  try { await w.bot.tick(); } catch (e) { w.check.error(e, 'bot.tick'); }
  // The bot catches action errors and logs them as 'error' events: hold them to the same standard.
  const evs = db.tables.trade_events || [];
  for (; (w.evCursor || 0) < evs.length; w.evCursor = (w.evCursor || 0) + 1) {
    const ev = evs[w.evCursor || 0];
    bump(w.check.events, ev.kind);
    if (ev.kind === 'error') w.check.botError(ev.message);
  }
  const calls = ex.callsSince(seq);
  for (const p of w.allPlans()) if (!w.seen || !w.seen.has(p.id)) { (w.seen ||= new Set()).add(p.id); ex.registerPlan(p.id, p.asset); if (p.mode === 'live') w.stats.plans++; }
  const syncOk = !!w.bot.state().liveState;
  const fresh = !calls.some((c) => c.fault === 'stale' || c.race);
  const kills = (db.tables.trade_commands || []).filter((c) => c.type === 'kill_switch' && c.status !== 'pending');
  const killedNow = !settingsBefore && db.tables.trade_settings[0].kill_switch;
  if (kills.length > killsBefore || killedNow) {
    const last = kills[kills.length - 1];
    if (killedNow || (last && last.payload && last.payload.on !== false)) {
      w.stats.kills++;
      w.check.kill(before, killedNow && !(last && last.payload && last.payload.on !== false && kills.length > killsBefore) ? 'daily-loss kill switch' : 'kill switch');
      if (last && last.result && last.payload && last.payload.on !== false) {
        const unresolved = new Set((last.result.unresolved || []).map((u) => u.planId));
        for (const p of w.allPlans()) if (LIVE_ACTIVE.has(p.status) && !unresolved.has(p.id)) w.check.add('f1', p.id, `kill switch result omits plan ${p.asset} ${p.status} from "unresolved"`);
        if (last.result.ok && w.allPlans().some((p) => LIVE_ACTIVE.has(p.status))) w.check.add('f1', null, 'kill switch reported ok while ARTHA plans are still active');
      }
    }
  }
  w.check.tick({ syncOk, fresh });
  void rng;
}

async function botCommands(w) {
  const { rng, ex, db } = w;
  const settings = db.tables.trade_settings[0];
  const plans = w.allPlans();
  const active = plans.filter((p) => LIVE_ACTIVE.has(p.status));
  if (!settings.kill_switch && rng.chance(0.12) && active.length < 3) {
    const st = w.bot.state().liveState;
    const free = ASSETS.filter((a) => !active.some((p) => p.asset === a) && ex.truth.netQty(a) === 0);
    if (st && free.length) {
      const asset = rng.pick(free);
      const tmp = makePlan(w, asset);
      const limit = tmp.entry_type !== 'market';
      await botCommand(w, 'place_order', {
        asset, side: tmp.side, entry_type: limit ? 'limit' : 'market', entry_low: limit ? tmp.entry_low : null, entry_high: limit ? tmp.entry_low : null,
        stop_loss: tmp.stop_loss, take_profits: tmp.take_profits, leverage: Math.min(tmp.leverage, 5),
      });
    }
  }
  for (const p of active) {
    const r = rng.next();
    if (p.status === 'placed') { if (r < 0.03) await botCommand(w, 'cancel_plan', { planId: p.id }); continue; }
    if (r < 0.02) await botCommand(w, 'close_plan', { planId: p.id, percent: rng.pick([100, 100, 50]) });
    else if (r < 0.05) { const price = newStop(w, p); if (price != null) await botCommand(w, 'move_sl', { planId: p.id, price }); }
    else if (r < 0.06) { const prices = newTps(w, p); if (prices) await botCommand(w, 'set_tps', { planId: p.id, prices }); }
  }
  if (!settings.kill_switch && rng.chance(0.006)) await botCommand(w, 'kill_switch', { on: true });
  else if (settings.kill_switch && rng.chance(0.08)) await botCommand(w, 'kill_switch', { on: false });
  if (rng.chance(0.002)) ex.jump(rng.pick(ASSETS), (rng.chance(0.5) ? 1 : -1) * rng.float(0.05, 0.08)); // crash: may trip the daily-loss limit
}

// ============================================================================ aggregation and report
function emptyAgg(name) {
  return { name, episodes: 0, ticks: 0, plans: 0, statuses: {}, faults: {}, rejects: {}, errors: {}, events: {}, manual: {}, actions: {}, commands: {}, kills: 0, triggered: 0, fills: 0, found: [], counts: {}, ms: 0, staleEffective: 0, race: 0 };
}
function fold(agg, r) {
  agg.episodes++;
  agg.ticks += r.ticks;
  agg.plans += r.plans.filter((p) => p.mode === 'live').length;
  for (const p of r.plans) bump(agg.statuses, p.status);
  for (const [k, v] of Object.entries(r.exStats.faults)) bump(agg.faults, k, v);
  for (const [k, v] of Object.entries(r.exStats.rejects)) bump(agg.rejects, k, v);
  for (const [k, v] of Object.entries(r.exStats.manual)) bump(agg.manual, k, v);
  for (const [k, v] of Object.entries(r.errors)) bump(agg.errors, k, v);
  for (const [k, v] of Object.entries(r.events)) bump(agg.events, k, v);
  for (const [k, v] of Object.entries(r.stats.actions || {})) bump(agg.actions, k, v);
  for (const [k, v] of Object.entries(r.stats.commands || {})) bump(agg.commands, k, v);
  for (const [k, v] of Object.entries(r.counts)) bump(agg.counts, k, v);
  agg.kills += r.stats.kills;
  agg.triggered += r.exStats.triggered;
  agg.fills += r.exStats.fills;
  agg.staleEffective += r.exStats.staleEffective;
  agg.race += r.exStats.race;
  agg.found.push(...r.found);
}
const line = (bag) => Object.entries(bag).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(' · ') || '—';
export function summarize(agg, { verbose = CHAOS.verbose } = {}) {
  const out = [];
  out.push(`[chaos] ${agg.name}: ${agg.episodes} episodes · ${agg.ticks} ticks (${Math.round((agg.ticks * TICK_MS) / 3600000)} h simulated) · ${agg.plans} live plans · ${agg.fills} fills · ${agg.triggered} stops/targets triggered · ${agg.kills} kill switches · ${(agg.ms / 1000).toFixed(1)} s`);
  out.push(`[chaos]   plan outcomes: ${line(agg.statuses)}`);
  out.push(`[chaos]   faults injected: ${line(agg.faults)} · stale snapshots that differed ${agg.staleEffective} · races ${agg.race}`);
  out.push(`[chaos]   exchange rejections: ${line(agg.rejects)}`);
  out.push(`[chaos]   ARTHA errors: ${line(agg.errors)}`);
  out.push(`[chaos]   user on Delta: ${line(agg.manual)}`);
  if (Object.keys(agg.actions).length) out.push(`[chaos]   ARTHA actions: ${line(agg.actions)}`);
  if (Object.keys(agg.commands).length) out.push(`[chaos]   dashboard commands: ${line(agg.commands)}`);
  const byInv = {};
  const beyond = [];
  for (const f of agg.found) {
    if (f.beyondContract) beyond.push(f);
    else (byInv[f.inv] ||= []).push(f);
  }
  const invs = Object.keys(byInv).sort();
  const causes = {};
  for (const f of agg.found) if (!f.beyondContract) bump(causes, f.cause ? `${f.cause}` : 'unexplained');
  out.push(`[chaos]   violations: ${invs.length ? invs.map((k) => `${k} ${byInv[k].length}`).join(' · ') : 'none'}`);
  if (invs.length) out.push(`[chaos]   by root cause: ${Object.entries(causes).sort().map(([k, v]) => `${k}${KNOWN_OPEN[k] ? ' (open/accepted)' : CAUSES[k] ? ' (REGRESSION of a fixed bug)' : ''}: ${v}`).join(' · ')}`);
  const quiet = Object.keys(KNOWN_OPEN).filter((k) => !causes[k]);
  if (quiet.length && agg.episodes >= 50) out.push(`[chaos]   known open causes not seen in this run (fixed?): ${quiet.join(', ')}`);
  const gTags = {};
  for (const f of agg.found) if (/^g/.test(f.inv) && !f.beyondContract) for (const t of f.tags || []) bump(gTags, t);
  if (Object.keys(gTags).length) out.push(`[chaos]   P&L mismatch tags: ${line(gTags)}`);
  for (const k of invs) {
    const list = byInv[k].slice().sort((a, b) => (a.cause ? 1 : 0) - (b.cause ? 1 : 0));
    for (const f of (verbose ? list : list.slice(0, 2))) {
      out.push(`[chaos]     ${k}${f.cause ? `[${f.cause}]` : '[UNEXPLAINED]'} ${f.harness} seed=${f.seed} ep=${f.episode} tick=${f.tick} ${f.phase} [${f.profile}] plan=${f.plan || '—'}: ${f.msg}${f.recent && f.recent.length ? ` {recent: ${f.recent.join(', ')}}` : ''}${f.stack ? ` {${f.stack}}` : ''}`);
    }
    if (!verbose && list.length > 2) out.push(`[chaos]     … ${list.length - 2} more ${k}`);
  }
  if (beyond.length) {
    const b = {};
    for (const f of beyond) bump(b, f.inv);
    out.push(`[chaos]   beyond Delta's documented contract (GET /v2/positions lagging too; not asserted): ${line(b)}`);
    if (verbose) for (const f of beyond) out.push(`[chaos]     ${f.inv} ${f.harness} seed=${f.seed} ep=${f.episode} tick=${f.tick}: ${f.msg}`);
  }
  return out.join('\n');
}

export async function runLiveSoak({ seed = CHAOS.seed, episodes = CHAOS.liveEpisodes, from = 0 } = {}) {
  const agg = emptyAgg('createLive');
  const t0 = now0();
  for (let e = from; e < from + episodes; e++) fold(agg, await runLiveEpisode(seed, e));
  agg.ms = now0() - t0;
  return agg;
}
export async function runBotSoak({ seed = CHAOS.seed, episodes = CHAOS.botEpisodes, from = 0 } = {}) {
  const agg = emptyAgg('createBot');
  const t0 = now0();
  const saved = Object.fromEntries(Object.values(MARKETS).map((m) => [m.asset, m.verifiedEnv]));
  try {
    for (let e = from; e < from + episodes; e++) fold(agg, await runBotEpisode(seed, e));
  } finally {
    for (const m of Object.values(MARKETS)) { if (saved[m.asset] === undefined) delete m.verifiedEnv; else m.verifiedEnv = saved[m.asset]; }
  }
  agg.ms = now0() - t0;
  return agg;
}
export { runLiveEpisode, runBotEpisode };

function assertClean(agg) {
  const bad = agg.found.filter((f) => !f.beyondContract && (CHAOS.strict || !f.cause || !KNOWN_OPEN[f.cause]));
  if (bad.length) {
    const byInv = {};
    for (const f of bad) bump(byInv, f.inv);
    const first = bad[0];
    throw new Error(`${bad.length} invariant violation(s) [${line(byInv)}]; first: ${first.inv} ${first.harness} seed=${first.seed} ep=${first.episode} tick=${first.tick}: ${first.msg}`);
  }
}

// ============================================================================ tests
const tests = [
  { name: 'fake exchange: netting, brackets, reduce-only, OCO, wallet and error shapes behave like Delta', async fn() {
    const ex = createFakeDelta({ seed: 5, faults: {}, partialFillProb: 0, jumpPerSec: 0, volScale: 0 });
    const pid = MARKETS.BTC.productId;
    const o = await ex.post('/v2/orders', { product_id: pid, size: 10, side: 'buy', order_type: 'market_order', client_order_id: 'arabcdef0123456789e', bracket_stop_loss_price: '59400', bracket_take_profit_price: '61200' });
    ok(o.state === 'closed' && o.unfilled_size === 0 && Number(o.average_fill_price) > 0, 'market entry fills at once');
    const legs = (await ex.get('/v2/orders', { states: 'open,pending' })).filter((x) => x.bracket_order);
    ok(legs.length === 2 && legs.every((x) => x.size === 10 && x.reduce_only && x.state === 'pending'), 'bracket legs become pending reduce-only orders sized to the fill');
    const pos = await ex.get('/v2/positions', { product_id: pid });
    ok(pos.size === 10, `position ${pos.size}`);
    const tp = await ex.post('/v2/orders', { product_id: pid, size: 15, side: 'sell', order_type: 'limit_order', limit_price: '60600', reduce_only: true, time_in_force: 'gtc', client_order_id: 'arabcdef0123456789t1' });
    ok(tp.state === 'open', 'reduce-only target rests');
    ex.setMark('BTC', 59300); // the stop leg fires: position flat, the other leg and the target are cancelled
    ok(ex.truth.netQty('BTC') === 0, 'stop closed the position');
    ok((await ex.get('/v2/orders', { states: 'open,pending' })).length === 0, 'OCO + flat cancel every reduce-only order');
    const plan = ex.truth.plan('abcdef01-2345-6789');
    const w = ex.truth.wallet();
    ok(Math.abs(w.balance - (25000 + plan.pnl)) < 1e-6, `wallet moves with realized P&L and commissions (${w.balance} vs ${25000 + plan.pnl})`);
    let e = null;
    try { await ex.post('/v2/orders', { product_id: pid, size: 1, side: 'buy', order_type: 'market_order', client_order_id: 'arabcdef0123456789e' }); } catch (x) { e = x; }
    ok(e && e.code === 'duplicate_client_order_id' && !liveMod.isAmbiguousError(e), 'duplicate client order id is a definite rejection');
    e = null;
    try { await ex.del('/v2/orders', { id: o.id, product_id: pid }); } catch (x) { e = x; }
    ok(e && liveMod.isNotFoundError(e), 'cancelling a finished order answers open_order_not_found');
    for (const kind of ['lost', 'timeout_after', 'gw_after', 'empty_after']) {
      ex.queueFault({ method: 'POST', path: '/v2/orders', kind });
      e = null;
      try { await ex.post('/v2/orders', { product_id: pid, size: 1, side: 'buy', order_type: 'market_order', client_order_id: `xfault${kind}` }); } catch (x) { e = x; }
      ok(e && liveMod.isAmbiguousError(e) && e.chaos.executed === (kind !== 'lost'), `${kind}: ambiguous, executed=${kind !== 'lost'}`);
    }
    ex.queueFault({ method: 'POST', path: '/v2/orders', kind: 'rate_limit' });
    e = null;
    try { await ex.post('/v2/orders', { product_id: pid, size: 1, side: 'buy', order_type: 'market_order', client_order_id: 'xfault429' }); } catch (x) { e = x; }
    ok(e && e.status === 429 && !liveMod.isAmbiguousError(e), '429 is a definite rejection');
    const page = await ex.getPage('/v2/fills', { product_ids: String(pid), page_size: 2 });
    ok(page.result.length === 2 && page.meta.after, 'fills paginate with meta.after');
    ex.selfCheck();
  } },
  { name: 'fake exchange: deterministic replay — same seed, same calls → identical fills and wallet', async fn() {
    const run = async () => {
      const r = await runLiveEpisode(7, 3, { ticks: 60 });
      return JSON.stringify([r.exStats.fills, r.exStats.faults, r.plans.map((p) => [p.status, p.remaining, p.realized_pnl])]);
    };
    const a = await run();
    const b = await run();
    ok(a === b, 'an episode must replay identically from its seed');
  } },
  { name: 'chaos: createLive soak — invariants hold under faults, races and manual trading', async fn() {
    const agg = await runLiveSoak();
    console.log(summarize(agg));
    ok(agg.plans > agg.episodes, `episodes must exercise real trading (${agg.plans} plans)`);
    assertClean(agg);
  } },
  { name: 'chaos: createBot soak — the real bot loop, kill switch and protection monitor', async fn() {
    const agg = await runBotSoak();
    console.log(summarize(agg));
    ok(agg.plans > 0, 'bot episodes must place live plans');
    assertClean(agg);
  } },
];

export default { name: 'trade-chaos', tests };

// ============================================================================ minimal reproductions
// One deterministic scenario per bug found by the soak (frozen market: no random walk, no faults unless
// queued). Each asserts the CORRECT behaviour, so it FAILS on the code it was written against. They are
// deliberately not part of the registered suite: run `node tests/trade-chaos.test.js --repro`, and move a
// repro into `tests` above once its fix lands.
const RISK = { ...DEFAULT_RISK, breakeven_after_tp1: false };
function reproWorld(opts = {}) {
  const ex = createFakeDelta({ seed: 11, faults: {}, partialFillProb: 0, jumpPerSec: 0, volScale: 0, drift: 0, ...opts });
  const live = createLive(ex, { log: QUIET, now: () => new Date(ex.clock.t) });
  return { ex, live };
}
function reproPlan(ex, over = {}) {
  const at = new Date(ex.clock.t).toISOString();
  const plan = {
    id: createRng(hashSeed('repro', JSON.stringify(over), ex.clock.t)).uuid(), source: 'manual', asset: 'BTC', side: 'long', entry_type: 'market', entry_low: null, entry_high: null,
    stop_loss: 59400, take_profits: [60600, 61200], leverage: 5, size_contracts: 10, remaining: 10, status: 'approved', mode: 'live',
    orders: {}, fills: [], tp_index: 0, realized_pnl: 0, fees: 0, created_at: at, updated_at: at, ...over,
  };
  ex.registerPlan(plan.id, plan.asset);
  return plan;
}
async function syncOne(live, plan, risk = RISK) {
  const res = await live.sync([plan], risk);
  return res.plans.find((p) => p.id === plan.id) || plan;
}
/** bot.runAction close semantics: persist a close intent with a fresh client id, then close. */
async function closeLikeBot(live, plan, ex, percent = 100, reason = 'manual_close') {
  const seq = (Number(plan.orders && plan.orders.close_seq) || 0) + 1;
  const cid = clientOrderId(plan.id, `c${seq}`);
  const p = { ...plan, orders: { ...(plan.orders || {}), close_seq: seq, close_intent: { client_order_id: cid, percent, requested_at: new Date(ex.clock.t).toISOString(), reason } } };
  return (await live.apply(p, { type: 'close', percent, reason, clientOrderId: cid }, ex.truth.mark(p.asset), RISK)).plan;
}

export const repros = [
  { name: 'E · closing a partly filled plan must cancel the rest of its resting entry (else it fills later as an orphan position)', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { entry_type: 'limit', entry_low: 59700, entry_high: 59700, stop_loss: 59100, take_profits: [60300, 60900] }), 60000, RISK)).plan;
    ex.fillResting(p.orders.entry, 4); // 4 of 10 contracts fill
    ex.step(20000);
    p = await syncOne(live, p);
    ok(p.status === 'open' && p.remaining === 4, `precondition: plan open with 4 contracts (got ${p.status}/${p.remaining})`);
    ex.step(20000);
    p = await closeLikeBot(live, p, ex); // the user (or the kill switch) closes it
    ok(p.status === 'closed', `precondition: plan closed (got ${p.status})`);
    const entry = ex.truth.order(p.orders.entry);
    const resting = entry.state === 'open' ? entry.unfilled_size : 0;
    if (resting) ex.fillResting(entry.id, resting); // the market comes back to the entry price
    const left = ex.truth.plan(p.id).qty;
    ok(!resting && left === 0, `plan is "closed" but its entry ${entry.id} kept resting with ${resting} contracts; after it filled ARTHA holds ${left} BTCUSD contracts nobody manages`);
  } },
  { name: 'C · a manual trade on the market of a resting ARTHA entry must not be adopted as the entry fill', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { asset: 'ETH', side: 'short', entry_type: 'limit', entry_low: 3015, entry_high: 3015, stop_loss: 3040, take_profits: [2990, 2960], size_contracts: 20, remaining: 20 }), 3000, RISK)).plan;
    ok(p.status === 'placed', 'precondition: entry rests');
    ex.manual.market('ETH', 'sell', 1); // the user shorts 1 ETH contract on Delta's UI
    ex.step(5000);
    let adopted = false;
    try { p = await syncOne(live, p); adopted = p.status === 'open'; } catch { /* locking is an acceptable answer */ }
    if (adopted) {
      ex.step(20000);
      p = await closeLikeBot(live, p, ex); // ARTHA now "closes its position"
    }
    ok(!adopted, `ARTHA marked the plan open with remaining ${p.remaining} from the user's contract (its own entry is unfilled); closing it then left the user's manual ETH position at ${ex.truth.manualQty('ETH')} (was −1)`);
  } },
  { name: 'A · realized P&L of a plan must not include fills of the previous plan on the same product (120 s look-back)', async fn() {
    const { ex, live } = reproWorld();
    ex.setMark('SOL', 150);
    let p1 = (await live.execute(reproPlan(ex, { asset: 'SOL', stop_loss: 148.5, take_profits: [152, 154], size_contracts: 10, remaining: 10 }), 150, RISK)).plan;
    ex.step(20000);
    ex.setMark('SOL', 148.2); // the exchange stop closes plan 1
    ex.step(5000);
    p1 = await syncOne(live, p1);
    ok(p1.status === 'closed', `precondition: plan 1 closed by its stop (got ${p1.status})`);
    ex.step(30000);
    ex.setMark('SOL', 148.4);
    let p2 = (await live.execute(reproPlan(ex, { asset: 'SOL', stop_loss: 147, take_profits: [150, 151], size_contracts: 2, remaining: 2 }), 148.4, RISK)).plan;
    ex.step(20000);
    ex.setMark('SOL', 148.6);
    p2 = await closeLikeBot(live, p2, ex);
    const truth = ex.truth.plan(p2.id).pnl;
    ok(p2.status === 'closed' && Math.abs(p2.realized_pnl - truth) <= PNL_TOL, `plan 2 booked ${p2.realized_pnl} USD but its own fills realized ${fmt(truth)}: plan 1's stop-out fill (sell 10 SOL @ ~148.2, ${Math.round((Date.parse(p2.opened_at) - Date.parse(p1.closed_at)) / 1000)} s earlier) was counted as plan 2's exit`);
  } },
  { name: 'B · a stop-out must not be finalized with an incomplete estimate when Delta fills cannot be read', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { stop_loss: 59400, take_profits: [60600, 61200] }), 60000, RISK)).plan;
    ex.step(20000);
    ex.setMark('BTC', 59300); // exchange stop fires
    ex.step(5000);
    ex.queueFault({ method: 'GET', path: '/v2/fills', kind: 'get_5xx', times: 1 });
    p = await syncOne(live, p);
    const truth = ex.truth.plan(p.id).pnl;
    const finalWithWrongPnl = p.status === 'closed' && Math.abs(Number(p.realized_pnl) - truth) > PNL_TOL;
    ok(!finalWithWrongPnl, `plan finalized "${p.close_reason}" with realized_pnl ${p.realized_pnl} (the running estimate) although its fills realized ${fmt(truth)}; the plan is never revisited, so the daily-loss limit never sees this loss`);
  } },
  { name: 'F · moving the stop of an open plan fails closed (no TypeError) when Delta returns an empty open-orders body', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex), 60000, RISK)).plan;
    ex.step(20000);
    p = await syncOne(live, p);
    ex.queueFault({ method: 'GET', path: '/v2/orders', kind: 'get_empty', times: 1 });
    let err = null;
    try { await live.moveStop(p, 59600); } catch (e) { err = e; }
    ok(!(err instanceof TypeError), `moveStop threw ${err && err.name}: ${err && err.message}`);
  } },
  { name: 'G · (design risk) after partial exits, an exchange bracket leg sized to the original fill can close the user\'s manual contracts', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { take_profits: [60300, 61200] }), 60000, RISK)).plan; // bracket legs: 10 contracts
    ex.step(20000);
    p = await closeLikeBot(live, p, ex, 50); // ARTHA closes 5 of its 10 contracts
    ex.manual.market('BTC', 'buy', 3); // the user adds 3 manual contracts on the same product (ARTHA locks and asks to remove them)
    ex.setMark('BTC', 59300); // before they do, the exchange stop fires: its leg is still sized 10
    const manualLeft = ex.truth.manualQty('BTC');
    ok(manualLeft === 3, `the bracket stop (sized to the original 10-contract fill) closed ${3 - manualLeft} of the user's 3 manual contracts`);
  } },
  { name: 'C2 · after ARTHA\'s own position shrinks (target fill), the user\'s contracts on that product must not become ARTHA\'s', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { take_profits: [60300, 60900, 61500] }), 60000, RISK)).plan; // TP1: reduce-only 5 @ 60300
    ex.step(20000);
    ex.manual.market('BTC', 'buy', 2); // the user adds 2 contracts on ARTHA's market
    ex.step(5000);
    let locked = false;
    try { p = await syncOne(live, p); } catch { locked = true; }
    ok(locked, 'precondition: reconciliation locks while the user holds extra contracts');
    ex.fillResting(p.orders.tps[0], 5); // ARTHA's TP1 fills: ARTHA now holds 5, the user still 2 (net 7)
    ex.step(20000);
    locked = false;
    try { p = await syncOne(live, p); } catch { locked = true; } // locking is an acceptable answer
    const own = ex.truth.plan(p.id).qty;
    ok(locked || Number(p.remaining) <= own, `ARTHA tracks ${p.remaining} BTCUSD contracts but holds ${own}: once its own position shrank below its tracked size the lock disappeared and the user's 2 contracts were adopted (its stop/close now act on them)`);
  } },
  { name: 'H · a resting ARTHA entry must not fill against an opposite position the user opened on that market (reconciliation is locked)', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { asset: 'ETH', entry_type: 'limit', entry_low: 2985, entry_high: 2985, stop_loss: 2960, take_profits: [3010, 3040] }), 3000, RISK)).plan;
    ex.manual.market('ETH', 'sell', 2); // the user shorts 2 ETH contracts on Delta's UI
    ex.step(5000);
    let lockMsg = '';
    try { p = await syncOne(live, p); } catch (e) { lockMsg = e.message; }
    ok(/conflicts|locked/i.test(lockMsg), `precondition: reconciliation locks on the conflicting position (${lockMsg || 'no lock'})`);
    const entry = ex.truth.order(p.orders.entry);
    if (entry.state === 'open') ex.fillResting(entry.id, entry.unfilled_size); // the market dips to ARTHA's limit
    ok(ex.truth.manualQty('ETH') === -2, `ARTHA's resting entry stayed live during the lock and its fill closed ${2 + ex.truth.manualQty('ETH')} of the user's 2 short contracts`);
  } },
  { name: 'I · the protection monitor must not re-place a stop the same sync already placed (one-second client ids collide)', async fn() {
    const { ex, live } = reproWorld();
    let p = (await live.execute(reproPlan(ex, { take_profits: [60300, 61200] }), 60000, RISK)).plan; // TP1 5 @ 60300
    ex.step(20000);
    ex.manual.cancel(ex.truth.orders({ planId: p.id, active: true }).find((o) => o.role === 'sl_child').id); // the user deletes ARTHA's stop
    ex.fillResting(p.orders.tps[0], 5); // TP1 fills
    ex.step(5000);
    const res = await live.sync([p], { ...RISK, breakeven_after_tp1: true }); // breakeven move: no stop leg → a new plan stop is placed
    p = res.plans.find((x) => x.id === p.id) || p;
    const report = (res.protection || []).find((r) => r.planId === p.id);
    let err = null;
    if (report && !report.protected) { try { await live.protect(p, ex.truth.mark('BTC')); } catch (e) { err = e; } } // what bot.protectionTick does next
    const stops = ex.truth.orders({ planId: p.id, active: true }).filter((o) => o.stop_order_type === 'stop_loss_order');
    ok(!err && stops.length === 1, `sync placed a breakeven stop but reported the plan unprotected; protect() then ${err ? `was rejected (${err.code || err.message})` : `placed another stop (${stops.length} stops rest)`} — with a fresh id it would leave 2 stops and moveStop then refuses ("will not guess which one to move")`);
  } },
];

async function runRepros() {
  let failed = 0;
  for (const r of repros) {
    try { await r.fn(); console.log(`  ok    ${r.name}`); } catch (e) { failed++; console.log(`  FAIL  ${r.name}\n          ${e.message}`); }
  }
  console.log(`${failed}/${repros.length} reproductions fail on the current worker code (a FAIL means the bug is present)`);
}

// ============================================================================ CLI
const argv = typeof process !== 'undefined' && Array.isArray(process.argv) ? process.argv : [];
if (argv[1] && /trade-chaos\.test\.js$/.test(argv[1]) && /trade-chaos\.test\.js$/.test(import.meta.url)) {
  const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i > 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : def; };
  const seed = Number(arg('seed', CHAOS.seed));
  const which = arg('bot', false) ? 'bot' : arg('live', false) ? 'live' : 'both';
  if (arg('repro', false)) {
    await runRepros();
  } else if (arg('episode', null) != null) {
    const ep = Number(arg('episode'));
    const r = which === 'bot' ? await runBotEpisode(seed, ep, { trace: !!arg('trace', false) }) : await runLiveEpisode(seed, ep, { trace: !!arg('trace', false) });
    if (r.trace) console.log(r.trace.join('\n'));
    const agg = emptyAgg(which === 'bot' ? 'createBot' : 'createLive');
    fold(agg, r);
    console.log(summarize(agg, { verbose: true }));
    for (const p of r.plans) console.log(`  plan ${p.id} ${p.asset} ${p.side} ${p.entry_type} ${p.status} (${p.close_reason || '-'}) size ${p.size_contracts} remaining ${p.remaining} realized ${p.realized_pnl}`);
  } else {
    const episodes = arg('episodes', null);
    if (which !== 'bot') console.log(summarize(await runLiveSoak({ seed, episodes: episodes ? Number(episodes) : CHAOS.liveEpisodes }), { verbose: !!arg('verbose', CHAOS.verbose) }));
    if (which !== 'live') console.log(summarize(await runBotSoak({ seed, episodes: episodes ? Number(episodes) : CHAOS.botEpisodes }), { verbose: !!arg('verbose', CHAOS.verbose) }));
  }
}
