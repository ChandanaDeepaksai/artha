# ARTHA Live Trading Readiness Audit

**Status: NOT APPROVED for real-money live trading.**  
**Branch:** `feature/user-controlled-auto-trading`  
**Last reviewed:** 2026-12-02

This document is the release-gate checklist for the current implementation. Passing automated tests is necessary but not sufficient. No production deployment, merge to `main`, or live-order enablement is authorized by this audit.

## Implemented in the current audit tranche

- Live account snapshots are fail-closed; no paper-equity fallback is permitted in live mode.
- Live commands are processed after the current tick's reconciliation attempt.
- Live execution is blocked without a valid positive USD equity snapshot.
- Malformed/null Delta position sizes and missing/non-USD wallet balances abort reconciliation.
- Same-symbol multiple active ARTHA plans and opposite-side exchange positions lock reconciliation rather than being silently attributed.
- Stop-update fallback is permitted only after a definite bracket-not-found response; ambiguous network failures do not trigger a second mutation.
- Automatic kill-switch actions are scoped to ARTHA-tracked plans. The portfolio-wide Delta close-all/cancel-all operation was removed from the worker API to avoid affecting manual positions.
- Trade commands use a conditional pending-to-running database update so only one worker can claim a given pending command.
- Entry checks reject missing or stale exchange quotes (15-second maximum age).
- Daily realized P&L for still-open plans is calculated from exit fills timestamped today rather than cumulative plan P&L after any update.
- Setup documentation now explicitly warns that the legacy worker is single-account only and must keep `LIVE_TRADING=false` for public multi-user operation.
- A GitHub Actions workflow now runs the Node test suite on pushes to the feature branch and pull requests to `main`.

- Live account equity no longer falls back to paper equity when a live snapshot is missing.
- A failed live reconciliation invalidates the previous in-memory account snapshot.
- Live user commands are processed after the current tick's live reconciliation attempt.
- Live execution and position changes are blocked when the authenticated worker has no valid positive live equity snapshot.
- Reconciliation rejects malformed position rows and null/empty position sizes.
- Reconciliation requires a valid USD wallet balance and available balance; it no longer treats the first arbitrary wallet asset as USD.
- Regression tests were added for missing live snapshots, malformed position rows, missing USD wallet data, and null position sizes.

## Critical release blockers still open

### Multi-user account isolation
- This remains a hard public-launch blocker; the current worker is intentionally documented as private single-account only.
- Worker startup still uses one `TRADE_USER_ID` and one Delta API key/secret pair.
- No per-user encrypted credential vault, credential rotation/revocation flow, or isolated per-user Delta session exists.
- Worker database access uses the Supabase service-role key and therefore bypasses RLS. Every query/mutation must be demonstrably scoped to the authenticated tenant.
- Command claiming is not atomic across worker replicas; duplicate processing is possible.
- Do not launch public multi-user live trading until these are designed, implemented, and independently tested.

### Live order lifecycle and recovery
- Entry submission reconciliation by stable client order ID is implemented for ambiguous POST outcomes, but paginated order/fill recovery and full partial-fill lifecycle handling are still incomplete.
- Live close requests now persist a stable close intent before submission and refuse a second close while the prior intent is unresolved. Automated reconciliation of those close intents is still required; unresolved closes need operator intervention.
- Close requests still need a durable persisted idempotency intent before network submission.
- Partial fill attribution, target recovery, and hedge expiry settlement still need a durable execution ledger.
- Persist order intent before every exchange mutation, including entry, close, stop changes, take-profit placement/cancellation, and hedge actions.
- Reconcile `submission_unknown` entry intents by client order ID and order history. Absence from one position snapshot is not proof that an order failed.
- Close requests need stable persisted client order IDs; the current time-derived close ID is not a durable idempotency key across retries.
- Partial fills need a durable order/fill ledger and correct remaining-size calculation.
- Take-profit placement failures must produce an explicit degraded-protection state and recovery action, not only a log event.
- Stop/bracket updates must distinguish definite rejection from ambiguous timeout. Do not send a fallback bracket after an ambiguous first request.
- Reconcile exchange order state and actual positions after every ambiguous mutation.
- Validate exchange order IDs, product IDs, side, requested size, filled size, unfilled size, state, and average fill price before changing local plan state.

### Position and account reconciliation
- Use exchange position identity and product ID checks; reject ambiguous or duplicate matching rows.
- Detect opposite-side positions and size increases/decreases that cannot be attributed to a tracked ARTHA plan.
- Do not assume a plan owns the entire exchange position when the user can trade the same product manually.
- Use the correct real-time position endpoint for decisions and verify endpoint semantics against current Delta India documentation.
- Paginate fill history and deduplicate by exchange fill ID.
- Associate fills with plan-owned exchange order/client IDs, not merely product and opposite side.
- Include actual commissions, funding, partial exits, and settlement in P&L.
- Do not finalize a plan or hedge using estimated prices when exchange fill/settlement data is unavailable.
- Reconcile unknown entries and closing intents against order history before changing plan status.

### Risk and market-data controls
- Validate all risk settings server-side for type, range, and cross-field consistency.
- Add quote timestamps and a strict maximum quote age; reject live entries and risk-changing operations on stale market data.
- Add spread, liquidity, slippage, and price-deviation guards to live order submission.
- Ensure daily loss is calculated from a deduplicated, date-scoped execution ledger and includes fees/funding and realized partial exits.
- Revalidate risk limits immediately before each live order, including hedge, TP, and follow-up orders.
- Add per-user maximum open risk, notional, leverage, exposure, and daily loss constraints enforced by the worker.

### Kill switch and protective orders
- Current portfolio-wide close/cancel endpoints can affect manual positions and orders outside ARTHA. Replace with tracked-order/position-scoped actions or require a clearly confirmed portfolio-wide emergency action.
- Verify every cancellation and close by re-reading exchange orders and positions.
- Never report the kill switch as successful while any tracked exposure or unresolved order remains.
- Design a recovery path for partial close, API outage, IP whitelist failure, worker crash, and Delta outage.
- Evaluate Delta Deadman Switch carefully; its cancellation behaviour may remove protective orders and it does not close positions.

### Hedge lifecycle
- Handle partial fills and unresolved buy/sell orders with durable order intents and fill reconciliation.
- Verify actual option settlement/expiry outcomes; do not use model marks as confirmed settlement prices.
- Prevent duplicate hedge orders across worker restarts and concurrent ticks.

### API, database, and application security
- Added a tenant-integrity migration that adds composite user/plan foreign keys for trade events and tweets, an allow-list for worker command types, bounded object payload validation, and tenant-oriented indexes. Existing historical rows must be inspected before validating the NOT VALID constraints.
- Remove capture tokens from URLs and request bodies; use authenticated headers, rotation/revocation, replay protection, and rate limits.
- Replace per-instance in-memory AI quotas with persistent atomic quotas.
- Restrict CORS to approved origins and redact secrets/personal data from logs.
- Add tenant-safe composite foreign keys and ownership constraints for account/category/plan relationships.
- Review all service-role operations, webhook authentication, request-size limits, and abuse controls.
- Review Android SMS permissions against Google Play policy before distribution; design a separate iOS-compatible ingestion flow.

## Production operations gate

- Deploy worker to a permanent host with static public IPv4; verify current free-tier terms and regional capacity before choosing a provider.
- Configure process supervision, restart policy, graceful shutdown, health/heartbeat monitoring, alerting, and log retention.
- Configure secure secret delivery, least privilege, backups, restore drills, and incident-response procedures.
- Verify Delta India account/API permissions and IP allowlisting with read-only access first.
- Run failure-injection and recovery tests against Delta Demo/read-only paths before any live-order canary.
- Keep live orders disabled until every critical blocker is closed and the user explicitly approves the live launch.

## Release decision

**Current decision: NO-GO.** The implemented tranche improves fail-closed account snapshot handling, but the remaining blockers above are substantial. Do not interpret this document, a green test suite, or a successful Delta connection check as permission to enable real-money orders.
