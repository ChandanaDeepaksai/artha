# ARTHA Trade — Operations Runbook

This runbook covers running the trading worker as a service for other people (multi-user mode),
proving it on Delta's testnet, and the checklist that must be complete before **anyone** trades
real money through it. It assumes the code in this repository at or after the "safety tranche 2"
changes. Nothing here is legal or financial advice.

> [!IMPORTANT]
> Real-money orders require every switch: `LIVE_TRADING=true` on the worker, the user's id in
> `LIVE_USER_ALLOWLIST`, a Delta key the worker verified from its static IP, the key's environment
> equal to `DELTA_ENV`, and the user choosing Live mode in the app. Keep `LIVE_TRADING=false` until
> the go-live checklist at the end of this document is complete and signed off.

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

Any always-on Linux server with a **static public IPv4** works (Delta whitelists API keys by IP).
Oracle Cloud's Always Free tier (Mumbai or Hyderabad region) has worked for this kind of workload;
**check the current free-tier terms, capacity and idle-reclamation policy before relying on it**, and
reserve the public IP (an ephemeral IP changes on stop/start and breaks every user's whitelist).
Paid alternatives: Lightsail, DigitalOcean, Hetzner, Linode with a reserved/floating IP.

> [!WARNING]
> Run **exactly one** worker process per Supabase project. There is no leader election: two workers
> would both run every user's session and could act on the same signal twice. Commands are claimed
> atomically, but tweet handling, target placement and reconciliation are not designed for replicas.
> For a host move, stop the old worker before starting the new one.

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
   `supabase/migrations/` oldest first, then `supabase/tests/verify_trade_rls.sql`. The verification
   rolls itself back and must end with only `ok:` notices. All files are safe to re-run.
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
  failed reconciliation with live exposure), kill-switch results that list anything not closed, and
  recovery notices.
- **Logs**: `journalctl -u artha-trade`; set `SystemMaxUse=` in `/etc/systemd/journald.conf` so logs
  cannot fill the disk. Logs never contain API secrets; user ids are shortened to 8 characters.
- **Daily**: glance at Supabase `trade_events` with `kind in ('risk','error')` and at
  `trade_credentials` rows with `status = 'failed'`.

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

Kill-switch behaviour: it cancels pending plans, cancels resting ARTHA entries, closes ARTHA's own
contracts (two passes, so a partly filled entry is closed too), and reports any plan it could not
close with the reason. It never touches positions or orders the user opened outside ARTHA.

## 7. Testnet canary (must pass before any real money)

Use Delta's demo exchange (`DELTA_ENV=testnet`), a testnet API key with Read + Trading permission
(no withdrawals) whitelisted to the worker IP, `MULTI_USER=true`, `LIVE_TRADING=true`, and
`LIVE_USER_ALLOWLIST` containing only your own test account. Record the outcome of every step.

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

Keep the canary running for at least a week of normal market activity with no unexplained events.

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
- [ ] Preflight passes on **prod** with a read-only key from the worker host.
- [ ] Testnet canary (section 7) completed and documented, including the failure-injection steps.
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

Sign-off: the operator explicitly decides to set `LIVE_TRADING=true`, recorded with the date, the
commit hash and the allow-list at that time.
