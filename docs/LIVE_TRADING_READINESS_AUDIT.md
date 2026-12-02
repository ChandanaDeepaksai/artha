# ARTHA Live Trading Readiness Audit

**Status: NOT APPROVED for real-money trading.** Code is ready for a **testnet canary**; the
operator go-live gate (docs/OPERATIONS_RUNBOOK.md §10) is open.
**Branches:** `feature/user-controlled-auto-trading` (PR #1) + `safety-tranche-2` (this tranche)
**Last reviewed:** 2026-12-02

This document is the release gate. Passing automated tests is necessary but not sufficient. No
production deployment, merge to `main`, or live-order enablement is authorized by this audit.

## 1. Independent verification of PR #1's claims

Each claim was checked by reading the code and by tests against a fake Delta exchange.
"Partial" means the claim holds for the happy path but a failure mode remained; every partial item
was fixed in tranche 2 with a regression test.

| # | PR #1 claim | Verdict | What was wrong | Fixed in tranche 2 |
|---|---|---|---|---|
| 1 | Live trading fails closed on missing/invalid equity or reconciliation | Verified | — | Also locks until product ids/ticks for the worker's own Delta environment are loaded (prod and testnet ids differ; defaults are prod) |
| 2 | Paper equity never substitutes live equity | Verified | Without a snapshot the daily-loss kill switch silently cannot act | User alerted (event + Telegram) after 60 s of failed reconciliation with live exposure; recovery announced |
| 3 | Entries blocked on missing/stale (>15 s) quotes | Verified (entries only) | Stop/target edits were not checked against a fresh price | Stops on the wrong side of the market, passed targets and automatic stop-widening are refused |
| 4 | Ambiguous entries reconciled by client order id | Partial | 5xx gateway errors, resets and empty 2xx bodies were treated as definite rejections (possible untracked position); an entry Delta never received stayed "placed" forever | One classifier (`isAmbiguousError`); unknown entries released only after 120 s **and** a flat market with no orders |
| 5 | Close intent persisted before submission | Partial | No automatic resolution: a rejected or never-sent close blocked that plan (and the kill switch) forever; a partly filled close was booked as a take-profit and moved the stop | Intents resolved from Delta's own order record; partial closes booked as closes; never-received closes released after 60 s ("safe to retry") |
| 6 | Reconciliation locks on conflicting positions / multiple plans | Partial | Duplicate position rows silently overwrote each other; manual contracts on the same market were adopted as ARTHA's | Duplicate rows and positions larger than the plan can own lock; an entry that keeps filling is tracked |
| 7 | No stop fallback after an ambiguous failure | Verified | — | "Not found" classification ignores transport errors (e.g. DNS `ENOTFOUND`) |
| 8 | Kill switch no longer closes the whole portfolio | Partial | `close()` still closed the entire exchange position on that market (manual contracts included); the UI said "everything closed" | Closes size against the plan's own contracts; two passes (partly filled entries); `{resolved, unresolved}` summary; honest UI/Telegram copy |
| 9 | Conditional (atomic) command claiming | Verified | The old note here saying claiming was not atomic was outdated | — |
| 10 | Daily P&L from dated exit fills | Partial | Plans closed today re-counted earlier days' partial exits; day boundary was UTC (05:30 IST) | Dated exit fills for every plan; local trading day (IST default); take-profit fills booked when they happen |
| 11 | Tenant-integrity migration | Partial (migration content verified) | RLS stayed `FOR ALL`: any signed-in browser session could rewrite worker-owned state (plan status, close intents, fills, kill switch, paper equity, command results) | Least-privilege migration + self-checking verification script |
| 12 | Setup warnings | Verified | — | Updated for multi-user mode |

## 2. Additional defects found and fixed

- A stop/target closing a position made the leftover reduce-only target cancels fail with
  `open_order_not_found`, which threw inside reconciliation and **locked live trading permanently**.
  Cancels are now idempotent; unconfirmed cancels are retried (`orders.pending_cancel`).
- Replacement take-profits reused the old client order ids; hedges reused ids across cycles (false
  reconciliation risk). Ids are now versioned per intent.
- Cancelling a partly filled resting entry marked the plan cancelled and orphaned the filled contracts.
- Fills were read from a single page of 50; realized P&L now reads every page.
- Risk settings were unbounded server-side. The worker enforces platform caps in live mode
  (`worker/limits.js`, `HARD_MAX_*`), and the database validates every settings write.
- Built-in market metadata is prod-only; a failed product refresh on testnet could have sent orders
  with wrong product ids (BTCUSD is 27 on prod, 84 on testnet; tick 0.5 vs 0.1 — checked against both
  public APIs). Live trading now waits for metadata of its own environment.

## 3. Evidence

- **Tests:** 947/947 pass under Node 22, the CI runner (888 from PR #1 + 59 new, in
  `tests/trade-safety-audit.test.js`, `trade-safety-worker.test.js`, `trade-multiuser.test.js`,
  `trade-preflight.test.js`).
- **Red phase:** the 13 original audit tests fail against the PR #1 code and pass after the fixes.
- **Mutation check:** 18 protections were disabled one at a time; 17 made at least one test fail.
  The 18th (retrying `pending_cancel` ids separately) is redundant by design, because those ids are
  always also retried from `orders.tps`.
- **SQL:** the schema and all migrations were executed in PGlite (PostgreSQL compiled to WebAssembly)
  with Supabase-like roles and default grants: every file applies twice (idempotent), the verification
  script passes, and the same script **fails** against PR #1's schema ("browser session could update
  trade_plans").
- **Delta public APIs:** BTCUSD/ETHUSD/XRPUSD/SOLUSD exist on prod and testnet, settle in USD, and
  list responses carry `meta.after` pagination cursors.
- **Not verifiable without an operator key:** authenticated Delta behaviour (wallet assets on the
  account, exact "order not found" response for client order ids, bracket behaviour on partial fills).
  `worker/preflight.js` and the testnet canary (runbook §7) cover these.

## 4. Status of the PR #1 release blockers

| Area | Status after tranche 2 | Still open |
|---|---|---|
| Multi-user isolation | Done in code: per-user Delta keys sealed in the browser (RSA-OAEP-256 + AES-256-GCM, bound to user + environment), verified from the worker's static IP; one isolated session per user (own Delta client, tenant-scoped db, own error boundary); live orders need `LIVE_TRADING` + `LIVE_USER_ALLOWLIST` + verified key | Canary with several real testnet accounts; one worker process only (no leader election or high availability); capacity beyond `MAX_SESSIONS` |
| Order lifecycle and recovery | Ambiguity classifier; entry/close intent reconciliation with grace periods; idempotent cancels; partial-fill-aware entry cancel; plan-scoped closes; versioned client ids | A durable per-order execution ledger (fills attributed by order id rather than product + side); explicit "degraded protection" state when a target order fails to place |
| Position and account reconciliation | Duplicate-row and ownership locks; growth tracking; paginated fills | Funding payments are not included in realized P&L; fills are still attributed per product while the one-owner rule holds |
| Risk and market data | Server-side validation (DB) and platform caps (worker); fresh-price checks for stop/target edits | Spread, liquidity and slippage guards on entries |
| Kill switch | Scoped to ARTHA plans, re-reads positions, two passes, reports what is still exposed | Delta's deadman switch deliberately not used (it can remove protective orders) |
| Hedges | Versioned ids; existing intent persistence | Partial option fills and expiry settlement from exchange data |
| API / DB security | Least-privilege RLS, validated settings, command quotas, persistent rate limiter, sealed credentials table invisible to browsers | Items outside the trading path are unchanged: capture tokens in URLs, per-instance AI quotas, CORS on other endpoints, Android SMS policy review, iOS ingestion |
| Operations | Preflight, dead-man ping, hardened systemd unit, runbook | Everything in runbook §10 is an operator action |

## 5. Release decision

**Current decision: NO-GO for real money.**

Next allowed step: deploy to **Delta testnet** with `MULTI_USER=true`, `LIVE_TRADING=true` and
`LIVE_USER_ALLOWLIST` limited to test accounts, and run the canary in runbook §7.

Real-money trading may be considered only after every item in runbook §10 is complete: preflight on
prod, canary results documented, monitoring and backups proven, qualified Indian legal review, and an
explicit, recorded decision by the operator. A green test suite, a verified Delta connection or this
document are not, on their own, permission to enable real-money orders.
