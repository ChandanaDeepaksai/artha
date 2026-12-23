# ARTHA Trade — Operations Runbook

This runbook covers running the trading worker as a service for other people (multi-user mode),
proving it on Delta's testnet, and the checklist that must be complete before **anyone** trades
real money through it. It assumes the code in this repository at or after the "safety tranche 2"
changes. Nothing here is legal or financial advice.

> [!IMPORTANT]
> Real-money orders require every switch: `LIVE_TRADING=true` **and**
> `LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK` on the worker (prod only), the user's id in
> `LIVE_USER_ALLOWLIST`, a Delta key the worker verified from its static IP, the key's environment
> equal to `DELTA_ENV`, the worker holding the single-worker lease, and the user choosing Live mode in
> the app. On prod the worker starts in the **canary stage** (1 position, $100 per trade, 3x, 0.5% risk,
> 3% daily loss) until you set `LIVE_STAGE=full`. Keep `LIVE_TRADING=false` until the go-live
> checklist at the end of this document is complete and signed off.

## 1. Architecture in one paragraph

The website (Vercel, `public/` + `api/`) and Supabase hold user data. Browsers can only **read**
their own trading rows; they queue commands and edit validated settings
(`supabase/migrations/20261203_trade_least_privilege.sql`). The **worker** (this repo's `worker/`,
on a server with a static IP) is the only component that writes trading state and talks to Delta.
In multi-user mode each user connects their own Delta key on the Setup page: the browser seals it
with the vault **public** key, the website stores the sealed box (it cannot read it), and the worker
opens it with the vault **private** key, verifies it from its static IP, and runs an isolated
session per user (`worker/supervisor.js`).

## 2. Host

Any always-on Linux server with a **static public IPv4 located in India** works. Delta whitelists API
keys by IP and its docs state that only IP addresses located in India can be whitelisted (trading and
read-only keys alike), so pick an Indian region.
Oracle Cloud's Always Free tier (Mumbai or Hyderabad region) has worked for this kind of workload;
**check the current free-tier terms, capacity and idle-reclamation policy before relying on it**, and
reserve the public IP (an ephemeral IP changes on stop/start and breaks every user's whitelist).
Paid alternatives in Indian regions: AWS Lightsail/EC2 (Mumbai, Hyderabad), DigitalOcean (Bangalore),
Linode/Akamai (Mumbai), Google Cloud or Azure India regions — with a reserved/static IP.

> [!WARNING]
> Run **one** worker process per Supabase project. The worker enforces this with a lease in the
> database (`supabase/migrations/20261205_trade_worker_lease.sql`): a second copy logs "Trading loop
> paused … another worker is running" and sends nothing until the first one has been gone for 30 s.
> It is a safety net, not a cluster: there is no hot standby. For a host move, stop the old worker
> (it releases the lease on SIGTERM) before starting the new one.

Minimum: 1 vCPU, 1 GB RAM, Ubuntu 22.04/24.04, NTP enabled (Delta rejects badly skewed request
signatures; `timedatectl` should show "System clock synchronized: yes").

Hardening basics: SSH keys only, `ufw` allowing only SSH inbound (the worker needs no inbound ports),
unattended security upgrades, a dedicated non-root user.

## 3. Secrets layout

| Secret | Where it lives | Who can read it |
|---|---|---|
| Supabase service-role key | `/etc/artha-trade/env` on the worker (0600) and Vercel env | worker, Vercel functions |
| Vault private key | `/etc/artha-trade/vault/private.pem` (0600, never anywhere else) | worker only |
| Vault public key | Vercel env `TRADE_KEYS_PUBLIC_KEY` | anyone (it is public) |
| Users' Delta keys | `trade_credentials.sealed` (encrypted) | nobody but the worker |
| Telegram / X / LLM tokens | `/etc/artha-trade/env` | worker |

Generate the vault keys **on the worker**:

```bash
cd ~/artha/worker
sudo install -d -m 0700 -o "$USER" /etc/artha-trade
node scripts/gen-vault-keys.js --out /etc/artha-trade/vault   # private.pem is written 0600, never printed
```

Put the printed single-line public key into Vercel → Settings → Environment Variables as
`TRADE_KEYS_PUBLIC_KEY`, and redeploy. Back the private key up offline (encrypted password manager or
hardware token). Losing it means every user must reconnect their key; leaking it together with a
database copy exposes users' keys — rotate immediately (section 8).

## 4. Deploy (first time and every update)

1. **Database** (Supabase SQL editor), in order: `supabase/trade-schema.sql`, then every file in
   `supabase/migrations/` oldest first (including `20261205_trade_worker_lease.sql` — without it the
   worker never starts its trading loop — `20261207_trade_rules.sql`, which lets users save their
   trading rules, and `20261223_trade_quant.sql`, which the Quant lab's strategies need), then
   `supabase/tests/verify_trade_rls.sql`. The
   verification rolls itself back and must end with only `ok:` notices. All files are safe to re-run.
2. **Website**: push to GitHub; Vercel redeploys. Required env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`, `TRADE_KEYS_PUBLIC_KEY`.
3. **Worker**: `cd ~/artha && git pull`, review `worker/.env.example` for new settings, update
   `/etc/artha-trade/env`, then `sudo systemctl restart artha-trade`. Keep `LIVE_TRADING=false` and
   `DELTA_ENV=testnet` until section 7 is done.
4. **CI**: GitHub Actions (`.github/workflows/node-tests.yml`) must be green on the commit you deploy.

### systemd

`worker/artha-trade.service` is a hardened unit. Install it with your paths:

```bash
sudo cp worker/artha-trade.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now artha-trade
journalctl -u artha-trade -f
```

The first log lines show the mode, Delta environment, vault key id, live-order state, platform caps
and the server's public IP (whitelist this IP on every Delta key used here).

## 5. Monitoring and alerting

- **Dead-man switch**: create a check at healthchecks.io (or similar) with a 2–5 minute grace period
  and set `HEALTHCHECK_PING_URL`. The worker pings at most once a minute while its loop is healthy;
  you are alerted when the server is down, crash-looping or frozen.
- **Per-user alerts**: users who set a Telegram chat id get reconciliation-loss alerts (after 60 s of
  failed reconciliation with live exposure), **"no stop-loss on Delta"** alerts (every 10 minutes while
  a live position has no resting stop), software-stop closes, kill-switch results that list anything
  not closed, and recovery notices.
- **Protection**: the Autopilot page shows a red "No stop-loss on Delta" banner while any live
  position is unprotected; `trade_state.statuses.protection` has the per-position status.
- **Clock**: the worker compares its clock with Delta's every 10 minutes (`trade_state.statuses.clock`).
  Beyond 2 s it pauses new live entries and alerts hourly — Delta rejects signed requests older than
  5 s, so a drifting clock would eventually lock the worker out of its own positions.
- **Market data**: Delta's CDN caches the public tickers for up to 10 s. Quote age is taken from the
  ticker's own timestamp, and live entries read the (uncached) order book, which must be ≤ 5 s old.
- **Logs**: `journalctl -u artha-trade`; set `SystemMaxUse=` in `/etc/systemd/journald.conf` so logs
  cannot fill the disk. Logs never contain API secrets; user ids are shortened to 8 characters.
- **Daily**: glance at Supabase `trade_events` with `kind in ('risk','error')` and at
  `trade_credentials` rows with `status = 'failed'`.
- **Strategies (Quant lab)**: `trade_state.statuses.quant` says whether they vote, wait for prices or are
  off. Every four hours the worker reads the new candles about 20 s after they close; a missing candle is
  never guessed, the strategies wait and say so. State is one row per user in `trade_quant`.
- **Monthly search**: once every 30 days, and when a user presses *Run now* (at most once an hour), one
  thread downloads about 4 MB of public prices from `data.binance.vision` (allow it in an outbound
  firewall) and tests every idea. It is shared by all users, never blocks the trading loop, needs roughly
  250 MB of memory while it runs and stops itself after 15 minutes. If the archive can't be reached it uses
  Delta's shorter history.

## 6. Incident response

| Situation | Do this |
|---|---|
| Something is wrong with live trading in general | Set `LIVE_TRADING=false` and restart the worker. Open positions keep their exchange-side stop and final target on Delta. |
| One user's trades look wrong | Remove their id from `LIVE_USER_ALLOWLIST`, restart; ask them to use the kill switch (it closes only ARTHA's trades) and to check Delta. |
| "Reconciliation is locked" for a user | Read the event: it names the cause (manual contracts on an ARTHA market, duplicate rows, side conflict, unresolved close, product metadata). Resolve it on Delta; the lock clears on the next sync. |
| A close shows "still being reconciled" | Wait 60 s: if Delta never received it, ARTHA releases it ("safe to retry"); if it partly filled, the fill is booked. Check the order on Delta by its client order id (shown in the event). |
| Vault private key may be exposed | Rotate (section 8) **and** ask every user to delete and recreate their Delta key. |
| Supabase service-role key exposed | Rotate it in Supabase, update Vercel and the worker, review `trade_*` tables for tampering. |
| Worker host lost | Rebuild from this runbook on a host with the **same reserved IP**; restore `/etc/artha-trade` from your offline backup. |
| "No stop-loss on Delta" alert | ARTHA re-places a reduce-only stop for its own contracts every 30 s and closes the position itself if the price reaches the plan's stop. Open Delta: if the stop is there, ARTHA's detection disagrees with Delta's order format — report it and keep `LIVE_STAGE=canary`; if it isn't, place it by hand or close the position. New entries stay paused until every position is protected. |
| "Server clock is … off Delta's" | Fix time sync: `timedatectl` must show "System clock synchronized: yes" (`sudo timedatectl set-ntp true`, or `chronyc tracking` with chrony). Entries resume within a minute of the clock being right. |
| "The strategies fell …% from their best point" | The strategies reached the user's own limit and open nothing new; open trades are still closed when their signal ends. Look at Quant lab → *Since you switched them on* before pressing **Resume**. |
| Strategies should stop at once | Quant lab → switch off, then *Close it now*. For everything: the kill switch. For all users: `LIVE_TRADING=false` and restart. |
| "The strategies need a one-time database update" | Run `supabase/migrations/20261223_trade_quant.sql`. The worker notices within ten minutes. |
| Worker log "Trading loop paused … lease" | Another worker holds the lease (stop it), or the lease migration was not run, or Supabase is unreachable. Exchange stops keep protecting open positions meanwhile. |

Kill-switch behaviour: it cancels pending plans, cancels resting ARTHA entries, closes ARTHA's own
contracts (two passes, so a partly filled entry is closed too), and reports any plan it could not
close with the reason. It never touches positions or orders the user opened outside ARTHA.

## 7. Testnet canary (must pass before any real money)

Use Delta's demo exchange (`DELTA_ENV=testnet`), a testnet API key with Read + Trading permission
(no withdrawals) whitelisted to the worker IP, `MULTI_USER=true`, `LIVE_TRADING=true`, and
`LIVE_USER_ALLOWLIST` containing only your own test account. Record the outcome of every step.

0. **API conformance (2 minutes):** with a clean demo account (no BTCUSD position or orders),
   `cd worker && DELTA_ENV=testnet node scripts/testnet-conformance.js` → no FAIL lines. It places and
   cancels 1-contract demo orders to prove, with your key, what the code assumes about Delta: market +
   bracket entries report their fill, the real-time position updates at once, the bracket's stop leg
   is recognised by the protection monitor, moving an open position's stop by editing that leg works,
   finished orders can be found again (directly or in the order history), and "not found" / repeated
   cancels are recognised. Keep its output with the canary record. Any FAIL → stop and fix first.
1. `cd worker && node preflight.js` with your testnet key → no FAIL lines. Note how an unknown client
   order id is reported.
2. Connect the key on the Setup page → status turns **Verified** within ~15 s. Connect a wrong
   secret → **Failed** with a clear reason. Connect from a non-whitelisted key → IP explanation.
3. Market entry with stop and targets (small size) → entry, bracket stop/final target visible on
   Delta, reduce-only partial targets placed. Cancel the plan → reduce-only close of ARTHA's size only.
4. Limit entry far from the market, then cancel → plan cancelled, no position.
5. Limit entry that partly fills (thin size at the touch), then cancel → plan stays **open** with the
   filled contracts; confirm on Delta the bracket stop still protects them; close it.
6. Let a partial target fill → plan remaining shrinks, target fill booked, stop moves to breakeven
   (if enabled).
7. Open a manual position on another market, then let ARTHA trade a different one → no interference.
   Try to start an ARTHA trade on the market where you hold the manual position → blocked with the
   "one product, one owner" reason.
8. Add manual contracts to a market where ARTHA holds a plan → reconciliation locks with the reason;
   remove them → unlocks.
9. Network failure during a close: block egress to Delta (`sudo ufw deny out to any port 443` for a
   few seconds, or pull the network) while closing → close stays "unresolved", no duplicate order;
   restore the network → resolved from Delta's order record.
10. Restart the worker in the middle of an open plan and during a pending close → state resumes, no
    duplicate orders.
11. Kill switch with one open plan and one resting entry → both resolved; Telegram/UI summary says so.
    Repeat while Delta is unreachable → summary lists what could not be closed.
12. Disconnect the key on the Setup page → session drops to read-only; ARTHA warns about open trades.
13. Run 2–3 test users at once; make one user's key invalid → the others keep trading normally.
14. Daily loss limit: set a tiny limit, take a small loss → kill switch trips once, at the user's
    local (IST) day boundary logic.

15. Protection monitor: with an open plan, cancel its stop-loss order by hand on Delta → within ~30 s
    the Autopilot page shows "No stop-loss on Delta", Telegram alerts, and ARTHA places a reduce-only stop for its contracts
    again (the banner clears). **This step also proves ARTHA reads Delta's stop orders correctly** — if
    the banner appears while Delta shows a stop, stop the canary and report it.
16. Software stop: move a plan's stop close to the market, cancel the exchange stop on Delta, and let
    the mark price cross it → ARTHA closes the position itself ("software stop" event).
17. Entry guards: on a thin product (or with `max_spread_bps` set very low) a market entry is blocked
    with the spread/liquidity reason; nothing reaches Delta.
18. Single worker: start a second worker with the same settings → it logs "Trading loop paused" and
    sends nothing; stop the first → the second takes over within ~30 s.
19. Clock and data freshness: preflight shows a `server clock` PASS line. Optional, on a disposable
    canary host only: `sudo timedatectl set-ntp false && sudo date -s '+3 seconds'` → within a minute
    the Setup statuses show the clock problem and live entries are blocked with the clock reason;
    `sudo timedatectl set-ntp true` → entries allowed again.

Keep the canary running for at least a week of normal market activity with no unexplained events.

## 7b. Real-money canary (after the testnet canary)

Only after section 7 is complete and documented:

1. Prod key for **your own account only** (Read + Trading, no withdrawals, IP-whitelisted), a small
   balance you can afford to lose entirely, `DELTA_ENV=prod`, `LIVE_TRADING=true`,
   `LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK`, `LIVE_STAGE=canary` (default),
   `LIVE_USER_ALLOWLIST=<your user id>`. Optionally make the canary even smaller with
   `CANARY_MAX_NOTIONAL_USD` / `CANARY_MAX_LEVERAGE`.
2. `node preflight.js` on the worker host → no FAIL lines. The startup log must say
   `stage canary` and show the canary caps.
3. Trade manually first (Place order with a stop), then allow one trusted source to auto-trade.
4. Run for **at least two weeks and 20 round-trip trades**. For every trade check on Delta: the stop was
   resting the whole time, sizes and fills match ARTHA's ledger, there were no duplicate orders, and the
   entry slippage stayed within the guard. Reconcile the realized P&L with Delta's statement (ARTHA does
   not yet include funding payments).
5. Review every `risk`/`error` event. Any unexplained event, any false "no stop-loss" alert, or any
   mismatch between ARTHA and Delta → stay in the canary and fix it first.
6. Only then: decide (and record — date, commit, results) to set `LIVE_STAGE=full`, with `HARD_MAX_*`
   set deliberately for your size.

## 8. Vault key rotation

1. `node scripts/gen-vault-keys.js --out /etc/artha-trade/vault-new`
2. On the worker: `TRADE_KEYS_PRIVATE_KEY_FILE=/etc/artha-trade/vault-new/private.pem` and
   `TRADE_KEYS_PRIVATE_KEY_PREVIOUS_FILE=/etc/artha-trade/vault/private.pem`; restart.
3. Vercel: set the new `TRADE_KEYS_PUBLIC_KEY`; redeploy.
4. The worker re-seals each stored key with the new vault key the next time it starts that user's
   session. When `select count(*) from trade_credentials where kid <> '<new kid>' and status <> 'revoked'`
   is 0, remove the previous key and shred the old file.

## 9. Backups and restore drill

Check what your Supabase plan includes (daily backups / PITR). On the free plan schedule your own
`pg_dump` of the `public` schema (encrypted, off-site). Once a quarter restore into a scratch
project, run `verify_trade_rls.sql`, and point a testnet worker at it. The vault private key backup
is part of the drill: a restored database is useless without it.

## 10. Go-live checklist (all required)

Engineering
- [ ] CI green on the exact commit deployed; `verify_trade_rls.sql` passes on production.
- [ ] All migrations applied on production, including `20261205_trade_worker_lease.sql`, `20261207_trade_rules.sql`
      and `20261223_trade_quant.sql`.
- [ ] `scripts/testnet-conformance.js` passes on testnet from the worker host (output kept).
- [ ] Preflight passes on **prod** from the worker host (Delta requires Read + Trading permission for
      the account checks; preflight never sends a write).
- [ ] Testnet canary (section 7) completed and documented, including the failure-injection,
      protection-monitor and single-worker steps.
- [ ] Real-money canary (section 7b) completed and reviewed before `LIVE_STAGE=full`.
- [ ] If strategies are to trade real money: their paper trial (30 days and 10 trades, counted by the worker) looked at
      trade by trade, and [QUANT_LAB.md](QUANT_LAB.md) read, limits included. In the canary they can hold one position
      only, so the canary tests the orders, not the strategies.
- [ ] Monitoring live: dead-man switch alerting to you, Telegram alerts tested.
- [ ] Backups configured and one restore drill done; vault key backed up offline.
- [ ] `HARD_MAX_*` caps set deliberately for the first cohort (lower than the defaults is fine).

Product and people
- [ ] Users see and accept the risk disclosure; keys are trading-only (no withdrawals), IP-whitelisted.
- [ ] Support path and incident contact defined; you can reach every allow-listed user.
- [ ] Start with yourself only, then a few users with small caps; widen slowly.

Legal and compliance (get qualified Indian legal advice — this list is not advice)
- [ ] Whether operating this service makes you a virtual digital asset service provider that must
      register with FIU-IND under the PMLA, and what KYC/record-keeping that implies.
- [ ] Whether copy-trading third-party posts is regulated advice or portfolio management in your case,
      and the terms of use / disclaimers you need.
- [ ] Delta Exchange's API and platform terms for third-party automation on users' accounts.
- [ ] Data protection obligations under the Digital Personal Data Protection Act, 2023 (consent,
      purpose limitation, breach handling) and a privacy policy.
- [ ] Tax reporting obligations for users (30% tax on VDA gains, 1% TDS) are explained to them.

Sign-off: the operator explicitly decides to set `LIVE_TRADING=true` +
`LIVE_TRADING_CONFIRM` (canary), and later `LIVE_STAGE=full`, each recorded with the date, the commit
hash, the caps and the allow-list at that time.
