# ARTHA Live Trading Readiness Audit

**Status (2026-12-03): code ready for the testnet conformance run and the testnet canary, then a
real-money canary on the operator's own account with enforced small caps. NOT approved for
`LIVE_STAGE=full` or for other people's money** until runbook §7 and §7b are completed and recorded
and a qualified Indian legal review is done.
**Branch:** `live-final` (on top of `main` 46f4147)
**Last reviewed:** 2026-12-03

This document is the release gate. Passing automated tests is necessary but not sufficient. No
production deployment or live-order enablement is authorized by this document: real-money orders
need the operator's explicit, recorded decision (runbook §10).

## 0. How real money is switched on (enforced in code)

| Stage | What the worker needs | What it allows |
|---|---|---|
| Off (default) | — | Paper trading; live plans are reconciled read-only |
| Testnet | `DELTA_ENV=testnet`, `LIVE_TRADING=true` | Demo-money orders, platform hard caps |
| Real-money canary | `DELTA_ENV=prod`, `LIVE_TRADING=true`, `LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK` (stage `canary` is the default) | 1 position, ≤ \$100 notional, ≤ 3x, 0.5% risk, 3% daily loss; no options hedges. `CANARY_MAX_*` can only lower these |
| Full | the above plus `LIVE_STAGE=full` | Platform hard caps (`HARD_MAX_*`, ≤ 2% risk, ≤ 20x, ≤ 10% daily loss, ≤ 5 positions, ≤ \$10k notional) |

`LIVE_TRADING=true` alone never sends a real-money order; an unknown `LIVE_STAGE` falls back to the
canary. Multi-user mode additionally needs each user in `LIVE_USER_ALLOWLIST` and a verified key.

## 1. Tranche 3 — go-live hardening (this branch)

### 1.1 What was checked

- **Merged `main`:** the squash merge of PR #2 dropped `public/vendor/qrcode.js` (Settings QR code and the
  UPI QR in the life suite broke). Restored; a new repo-integrity test fails if any vendor file or SQL
  migration referenced by the code or docs is missing.
- **Delta API conformance audit** (independent, read-only; public endpoints only, no keys): every endpoint,
  field, unit, signature detail and error path the worker uses, against Delta India's official docs, the
  official Python client and live public payloads from prod and testnet. Product ids, contract values and
  ticks match the built-in markets on prod; testnet ids/ticks differ and are loaded per environment.
- **Chaos soak:** a stateful Delta simulator (`tests/fake-delta-exchange.js`: matching, brackets, netting,
  fills, pagination, lagging snapshots, lost/ambiguous writes, 5xx/429, thin books, races, users deleting
  ARTHA's stop or trading manually on the same market) drives `createLive` and the full bot through seeded
  episodes with invariant checks (`tests/trade-chaos.test.js`).

### 1.2 Defects found and fixed

| # | Severity | Finding | Fix (with regression test) |
|---|---|---|---|
| A1 | High | Position decisions used `/v2/positions/margined`, which Delta documents can lag fills by up to 10 s: a just-filled entry could be finalized as "closed", its targets cancelled and the live position orphaned | Decisions use the real-time `GET /v2/positions` for every product with an active plan; margined data only feeds the account view. A reduction within 15 s of opening is re-checked before acting |
| A2 | High | Moving the stop of an open position edited the filled entry's bracket (`PUT /v2/orders/bracket` → `open_order_not_found`), then tried a second position bracket (Delta allows one): breakeven and manual stop moves silently failed | Resting entry → bracket edit; open position → edit the stop-loss leg (`PUT /v2/orders`); no leg → a reduce-only stop for the plan's own contracts; several legs → refuse and alert |
| A3 | High (unverified) | Client-order-id lookups may not return closed/cancelled orders: an executed close could be declared "safe to retry"; a filled-and-stopped entry could be dropped, hiding its loss from the daily limit | "Not found" is trusted only after also searching `GET /v2/orders/history`; a failed search holds |
| A4 | Medium | Wrong-side take-profits were only warned about but still sent (immediate partial exits) | Never sent: bracket target = furthest valid target; partial targets must be beyond the entry |
| A5 | Medium | Tickers are CDN-cached for 5–10 s but were dated by arrival, so the 15 s freshness guard was really ~25 s | Quote age from the ticker's own timestamp (clock-skew corrected); live entries read the uncached order book (≤ 5 s old) for spread, depth and slippage |
| A6 | Medium | Sizing ignored fees (taker 0.05% + 18% GST, both legs) and stop slippage: losses at the stop reached 1.05–1.57× the risk budget | Loss per contract includes fees and slippage, so "1% risk" means at most ~1% lost |
| A7 | Low–Med | Bare HTTP 404s (CDN/proxy) counted as "order gone"; string-form Delta errors lost their code; no 429 back-off; preflight used prod product ids on testnet and said a read-only key suffices (Delta requires Trading permission); unvalidated product metadata; latent tick-rounding bug; leverage response not checked; docs listed non-Indian hosts (Delta only whitelists Indian IPs) | All fixed: Delta's JSON code required; codes kept; `X-RATE-LIMIT-RESET` honoured per lane; environment ids; product validation; robust rounding; leverage must match or no entry; docs corrected |
| C1 | High | Closing a plan left the unfilled remainder of a partly filled limit entry resting: a later fill opened a position nobody managed | When a position ends, the plan's still-resting entry and every other open order carrying its client-order-id prefix (targets, protection stops) are cancelled before it is closed |
| C6 | Medium | Re-placed protection stops were position-wide brackets: they close the whole position, including contracts that are not ARTHA's, and Delta allows only one | Protection stops are reduce-only stop orders sized to the plan's own contracts |
| C2 | High | A resting entry adopted any same-direction position on its market as its own fill (a manual contract could be managed and closed by ARTHA) | Only what the entry order itself filled is adopted; more locks reconciliation; an unidentified entry is not adopted until reconciled |
| C3 | Medium | Realized P&L read fills from 120 s before opening, so the previous trade's stop on the same market was booked again | Window starts at the plan's own entry submission (5 s skew margin) and fills of orders older than the entry are skipped |
| C4 | Medium | If fills could not be read when a position closed, the trade was finalized at P&L 0 (exchange stop) or from a partial estimate without the entry commission (own close) — the daily-loss limit undercounted | The plan stays open with the result pending and is retried; after 10 minutes an estimate is booked (exchange closes: a conservative exit at the stop) and the user is told. A close that is still settling keeps its reason |
| C7 | High | Ownership was inferred from the net position: after ARTHA's own exits (targets, exchange stop legs, its closes) the user's same-direction contracts on that market could become ARTHA's remaining position, and a resting entry could fill against a user's opposite position while reconciliation was locked | Exits are attributed from Delta's order records (target orders by id, stop/target legs seen at the previous sync, the close order's own fill), growth of a resting entry is counted, and anything beyond what ARTHA can prove it holds locks reconciliation; closes never exceed what ARTHA tracks; before locking on a conflicting position ARTHA cancels its own resting entry there |
| C5 | Low | An invalid orders response crashed a stop move | Validated |
| G1 | Medium | Clock drift: Delta rejects signatures older than 5 s, so a drifting server would lose control of its positions | Clock measured against Delta (uncached endpoint) every 10 minutes and in preflight; entries pause beyond 2 s; hourly alerts |

### 1.3 New safety layers

- **Protection monitor:** every open live position must have a stop-loss resting on Delta. A missing stop
  is re-placed (at most every 30 s) as a reduce-only stop-market order for exactly the plan's contracts —
  never a position-wide bracket, which would also close contracts that are not ARTHA's — the user is
  alerted (Telegram, red banner), and new entries pause. If the price is already through the stop, the
  position is closed.
- **Software stop:** if the mark price stays through a plan's stop by 0.15% for 5 s and Delta still holds
  the position, ARTHA closes it (reduce-only). It never fires for a position that is already flat.
- **Entry guards (live):** fresh two-sided market, product `operational` and not reduce-only, spread
  ≤ 20 bps, enough visible depth and estimated slippage ≤ 30 bps for market orders, every open position
  protected, server clock within 2 s of Delta's, and no contracts already held on that market (real-time).
- **Single worker:** a database lease (`20261205_trade_worker_lease.sql`) lets exactly one worker trade; a
  second copy pauses and sends nothing. Exchange stops keep protecting positions meanwhile.
- **Testnet conformance run** (`worker/scripts/testnet-conformance.js`): with the operator's demo key it
  proves the exchange behaviours above that cannot be checked without credentials (fill reports, real-time
  positions, stop-leg detection and editing, finding finished orders again, not-found and cancel codes,
  increasing order ids, leverage confirmation, USD wallet row) and leaves the demo account flat.

### 1.4 Evidence

- **Automated tests:** see the walkthrough for the exact final count on this branch (Node 22; includes 46
  go-live tests, the repo-integrity suite and the chaos suite). Every fix in §1.2 was mutation-checked:
  reverting it makes at least one test fail.
- **SQL:** the worker-lease migration was executed in PGlite (PostgreSQL in WebAssembly) with Supabase-like
  roles: idempotent; mutual exclusion; takeover only after expiry; only the holder can release; invalid
  TTLs rejected; browser roles cannot call the functions or read the table.
- **Delta public data (2026-12-03):** prod BTCUSD 27 / 0.001 / 0.5, ETHUSD 3136 / 0.01 / 0.05, SOLUSD
  14823 / 1 / 0.0001, XRPUSD 14969 / 1 / 0.0001 (id / contract value / tick); testnet BTCUSD 84 (tick 0.1),
  ETHUSD 1699, SOLUSD 92572, XRPUSD 93723. Tickers `public,max-age=10` (CDN), single ticker `max-age=5`,
  order book and candles uncached. Signing, query encoding, units (`start_time` in µs), page sizes,
  `DELETE` body and error classification verified against the docs.

### 1.5 Still open (be honest with users)

- **Needs the operator's key (testnet first):** everything the conformance run checks; real rate-limit
  behaviour; portfolio-margin leverage behaviour; the exact bracket semantics on partial fills.
- **Accounting limits:** funding payments are not in realized/daily P&L (wallet equity includes them);
  realized P&L comes from Delta's fills by product, time window and order-id ordering, not a full per-order
  ledger, so manual trades on an ARTHA market inside a trade's window can still distort its P&L (the
  one-owner rule blocks most such cases); exchange bracket legs and target orders keep their original size
  after partial exits, so if the user adds contracts on that market they can close some of them.
- **Residual ownership races:** if the user trades on ARTHA's market at the very moment an ARTHA exit or
  entry fill happens (between two 5-second syncs, before ARTHA has seen the exit order), ARTHA can still
  briefly treat a user contract as its own. The chaos soak finds this only under heavy fault injection.
- **Hedges:** options hedges are disabled in the canary; partial option fills and expiry settlement from
  exchange data are not implemented.
- **Operations:** hosting with a static Indian IP, monitoring, backups and the restore drill are operator
  actions (runbook §2, §5, §9). There is no hot standby (the lease prevents duplicates, not downtime).
- **Legal/compliance:** FIU-IND/PMLA registration questions, advice/portfolio-management regulation for
  copy-trading, Delta's terms for third-party automation, DPDP Act obligations — not reviewed.

### 1.6 Strategies (Quant lab, added 2026-12-23)

Until now the bot only followed posts and manual orders. With the Quant lab it opens trades by itself, so this is
what stands between a strategy and real money (method and results: [QUANT_LAB.md](QUANT_LAB.md)):

- **Same path as every order:** `runAction` → risk check → user's rules → kill switch, daily loss limit, position
  limit → live entry guards → bracket order with a stop. Platform caps and canary caps apply unchanged.
- **More gates on top**, all checked by the worker: the strategies switched on, the user's approval (typed `LIVE`), a
  paper trial the worker counted itself (180 four-hour candles on paper and 10 finished trades; the browser can't write
  it), automatic trading allowed, no pause after a large fall. Switched off, it can only close what it opened.
- **Verified:** the trades the bot makes over weeks of candles are the ones the history test makes; one bracket order
  with a stop per trade against the simulated exchange; canary caps hold; restarts, late candles, a missing migration
  and two users side by side; grants, guard and row level security of the new table on a real PostgreSQL; the page,
  the worker and the database together on live Delta prices, on paper.
- **Not verified:** a strategy order on Delta's testnet or a real account, and a paper trial of 30 days. The results are
  from history. In the canary the strategies can hold one position of at most $100, so it proves the orders and not
  the profit.

## 2. Release decision

**Current decision: NO-GO for `LIVE_STAGE=full` and for anyone else's money. GO for the next step only:**

1. Apply the migrations (incl. `20261205_trade_worker_lease.sql`) and deploy the worker on a host with a
   static Indian IP and NTP.
2. `DELTA_ENV=testnet`: run `scripts/testnet-conformance.js` (must pass), `preflight.js`, then the testnet
   canary (runbook §7, ≥ 1 week).
3. Only then the real-money canary (runbook §7b): own account, small balance, `LIVE_TRADING_CONFIRM`,
   stage `canary`, ≥ 2 weeks and 20 round trips, every trade reconciled against Delta.
4. `LIVE_STAGE=full` only after reviewing the canary, completing runbook §10 and the legal review — an
   explicit, recorded operator decision.

A green test suite, a verified Delta connection or this document are not, on their own, permission to
enable real-money orders.

---

## Appendix — Tranche 2 (2026-12-02): verification of PR #1

Each PR #1 claim was checked by reading the code and by tests against a fake Delta exchange; every
"partial" item was fixed with a regression test.

| # | PR #1 claim | Verdict | Fixed in tranche 2 |
|---|---|---|---|
| 1 | Live trading fails closed on missing/invalid equity or reconciliation | Verified | Also locks until product ids/ticks for the worker's own Delta environment are loaded |
| 2 | Paper equity never substitutes live equity | Verified | User alerted after 60 s of failed reconciliation with live exposure; recovery announced |
| 3 | Entries blocked on missing/stale quotes | Verified (entries only) | Stops on the wrong side, passed targets and automatic stop-widening refused |
| 4 | Ambiguous entries reconciled by client order id | Partial | One ambiguity classifier; unknown entries released only after 120 s and a flat market with no orders |
| 5 | Close intent persisted before submission | Partial | Intents resolved from Delta's order record; partial closes booked; never-received closes released after 60 s |
| 6 | Reconciliation locks on conflicting positions / multiple plans | Partial | Duplicate rows and positions larger than the plan can own lock |
| 7 | No stop fallback after an ambiguous failure | Verified | "Not found" ignores transport errors |
| 8 | Kill switch no longer closes the whole portfolio | Partial | Closes only the plan's own contracts; two passes; honest `{resolved, unresolved}` summary |
| 9 | Conditional command claiming | Verified | — |
| 10 | Daily P&L from dated exit fills | Partial | Dated exit fills for every plan; local (IST) trading day |
| 11 | Tenant-integrity migration | Partial | Least-privilege RLS migration + self-checking verification script |
| 12 | Setup warnings | Verified | Updated for multi-user mode |

Other tranche-2 fixes: idempotent cancels (a stop/target closing a position no longer locks trading),
versioned client order ids, partial-fill-aware entry cancels, paginated fills, server-side risk caps,
per-environment product metadata. Multi-user mode: per-user keys sealed in the browser
(RSA-OAEP-256 + AES-256-GCM), verified from the worker's static IP, one isolated session per user.
