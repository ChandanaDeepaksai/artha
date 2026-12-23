# Email capture: record transactions from bank alert emails

Most banks email an alert for card spends, account debits and credits. With email capture, your mailbox forwards those alerts to a private Artha address. Artha reads them and records each payment the same way it handles bank SMS: amount, merchant, category, account and balance.

Email capture is useful on an iPhone, when you don't use the Android app, or as a backup to SMS capture. SMS is still faster and covers more payments, so keep it if you have it.

```
Bank ──email──▶ Gmail / Outlook ──filter: bank alerts only──▶ u-<token>@<capture domain>
                                                                       │
                                                  Cloudflare Email Routing (catch-all rule)
                                                                       │
                                               Email Worker  (cloudflare/email-worker.js)
                                                                       │  POST + shared secret
                                                                       ▼
                                          Artha  /api/ingest?source=email  → checks the sender,
                                          finds the alert sentence, records the transaction
```

## What it does, and its limits

- **Alerts arrive later than SMS.** Bank emails take from a few seconds to a few hours. A few banks send them in batches.
- **Some payments are never emailed.** Many banks send UPI alerts only by SMS, and some send email alerts only once you turn them on in net banking (look for *Alerts* or *Notifications*). Check with a small payment.
- **No double counting with SMS.** When the SMS and the email for one payment both reach Artha, the payment is recorded once. Most UPI and IMPS alerts share a reference number. Otherwise Artha compares the amount, the direction, the account digits and the time.
- **Only bank alerts count.** Artha accepts mail only from known bank, card and wallet senders (the list is `BANK_SENDER_DOMAINS` in [`public/js/core/email-parser.js`](../public/js/core/email-parser.js)). It ignores OTPs, statements, promotions, due-date reminders, collect requests and mandate set-up notices, even from your bank.
- **Formats vary.** If Artha can't read an email, it skips it and shows the reason under **Settings → Auto-capture (SMS & email) → Bank emails**.
- **Size limit.** The worker turns away emails over 1 MiB. Alerts are a few KB.

- **LinkedIn emails work too.** For [Artha Jobs](LINKEDIN_JOBS.md), the Gmail script under **Jobs → Connections** is simpler, and only it can send applications and read answers. If your mail isn't on Gmail, forward LinkedIn's emails (`from: linkedin.com`) to the same private address: new jobs, messages and application updates come in, and you send the applications yourself.

## Before you start

- **A domain on Cloudflare.** The free plan is enough: Email Routing and Workers are free at personal volumes.

  > [!IMPORTANT]
  > **Use the apex of a domain (`example.com`), not a subdomain (`in.example.com`).** Cloudflare's catch-all rule, which sends every `u-…@` address to the worker, only works on the apex of a zone. Two good options:
  > - A small dedicated domain, for example `artha-mail.in`. The addresses look like `u-3f9a…@artha-mail.in`.
  > - The apex of a domain you already use. Specific addresses you set up, such as `me@example.com`, keep working because specific rules win over the catch-all. Don't do this if that domain's catch-all already goes to your own inbox.
  >
  > If you must use a subdomain, a catch-all isn't possible. Instead, add each person's exact address under **Custom addresses** with the action **Send to a Worker** (see step 5).
- Artha deployed on Vercel with Supabase, as in the [README](../README.md).
- Node.js 18 or later on your computer, for `npx wrangler`.

## Set it up (once, for your Artha site)

### 1. Turn on Email Routing

In the Cloudflare dashboard, open your domain → **Email** → **Email Routing** → **Get started** / **Enable**. Cloudflare adds the MX and SPF records it needs.

- If the domain already receives mail through another provider, use a different domain instead.
- If the wizard asks you to create a first address, you can create one that forwards to your own inbox. It doesn't get in the way.

### 2. Create the shared secret

The worker sends this secret to Artha with every email, and Artha refuses email without it. Generate it once and keep it handy for steps 3 and 4:

```bash
openssl rand -hex 32
```

### 3. Deploy the worker

```bash
cd cloudflare
cp wrangler.toml.example wrangler.toml    # then set ARTHA_INGEST_URL to https://<your-site>/api/ingest?source=email
npx wrangler login
npx wrangler secret put EMAIL_INGEST_SECRET   # paste the secret from step 2
npx wrangler deploy
```

The worker is called `artha-email` and has no dependencies. `?source=email` is added to the URL automatically if you leave it out.

### 4. Add the settings in Vercel

In Vercel → your project → **Settings → Environment Variables**, add:

| Name | Value |
|---|---|
| `EMAIL_INGEST_SECRET` | The same secret as in step 2. It must match the Cloudflare secret exactly. |
| `EMAIL_INGEST_DOMAIN` | Your capture domain, for example `artha-mail.in`. Artha builds each person's address `u-<token>@<this domain>` from it. |

Then **redeploy**. Vercel only applies new variables to new deployments.

### 5. Send the domain's mail to the worker

Go to **Email Routing → Routing rules → Catch-all address → Edit**. Set the action to **Send to a Worker** and the destination to **artha-email**, then save and make sure the rule is **Active**.

Subdomain instead of the apex: under **Custom addresses → Create address**, enter the full `u-<token>` address from the person's Settings page, choose **Send to a Worker → artha-email**, and repeat this for every person.

### 6. Update the database

In Supabase → **SQL Editor**, run [`supabase/migrations/20261204_email_capture.sql`](../supabase/migrations/20261204_email_capture.sql). It adds two columns to `profiles`:

- `email_token` (text, unique, `^[a-z0-9]{16,64}$`): the random part of each person's address.
- `email_status` (jsonb, written by the server): `last_email_at`, `last_result`, `last_subject` and `gmail_confirmation` (`{ code, url, at }`).

### 7. Check that mail gets through

Send any email from your personal address to your Artha address (step 1 below shows it). Within a minute, **Settings → Auto-capture (SMS & email) → Bank emails** should show it under *Last email received* as *ignored — not a bank sender*. That means the route, the worker, the secret and the database all work. Nothing is recorded, because the email didn't come from a bank.

## Set it up (each person)

### 1. Copy your address

In Artha, open **Settings → Auto-capture (SMS & email) → Bank emails** and copy your address, `u-<token>@<capture domain>`. Treat it like a password: anyone who knows it can send mail to your Artha.

### 2a. Gmail

1. **Add the forwarding address.** In Gmail, go to **Settings (gear) → See all settings → Forwarding and POP/IMAP → Add a forwarding address**. Paste your Artha address, then click **Next → Proceed → OK**.
2. **Enter the confirmation code.** Gmail sends a confirmation email to that address. Artha recognises it and shows the confirmation code under **Settings → Auto-capture (SMS & email) → Bank emails** (tap **Refresh** after a minute). Enter the code back in Gmail and click **Verify**.
3. **Keep "Disable forwarding" selected** and click **Save Changes**. You don't want Gmail to forward *all* your mail; the filter in the next step forwards only bank alerts.
4. **Create the filter.** Paste the search below into the Gmail search bar and press Enter; you should see your bank emails. Then:
   1. Open the search options (the sliders icon at the right of the search bar).
   2. Click **Create filter**.
   3. Tick **Forward it to** and choose your Artha address.
   4. Click **Create filter**.

   ```
   from:(hdfcbank.net OR hdfcbank.com OR hdfcbank.bank.in OR icicibank.com OR icici.bank.in OR sbi.co.in OR onlinesbi.sbi OR sbi.bank.in OR sbicard.com OR axisbank.com OR axis.bank.in OR kotak.com OR kotak.bank.in OR kotakbank.com OR idfcfirstbank.com OR yesbank.in OR indusind.com OR rblbank.com OR federalbank.co.in OR aubank.in OR au.bank.in OR bankofbaroda.com OR bankofbaroda.co.in OR pnb.co.in OR canarabank.com OR unionbankofindia.co.in OR bankofindia.co.in OR iob.in OR indianbank.in OR centralbankofindia.co.in OR idbibank.co.in OR bandhanbank.com OR equitasbank.com OR ujjivansfb.in OR southindianbank.com OR karnatakabank.com OR kvb.co.in OR dcbbank.com OR hsbc.co.in OR sc.com OR citi.com OR citibank.co.in OR dbs.com OR americanexpress.com OR aexp.com OR onecard.app OR getonecard.app OR slicepay.in OR jupiter.money OR fi.money OR niyo.co OR paytm.com OR paytmbank.com OR phonepe.com OR cred.club OR amazonpay.in)
   ```

   This is the list Artha accepts, minus two entries: `amazon.in`, which also sends every shopping email, and `bank.in`, which is RBI's bank-only domain and is already covered by the bank names above. Shorten the list to the banks and cards you use: Artha ignores everything else anyway, and a short list means fewer emails leave your mailbox. For Amazon Pay emails sent from amazon.in, add a second filter with `from:amazon.in "Amazon Pay"`.

Gmail forwards only mail that arrives after the filter exists; it never re-sends old emails.

### 2b. Outlook.com / Outlook on the web

1. Go to **Settings (gear) → Mail → Rules → Add new rule** and name it *Artha bank alerts*.
2. Under **Add a condition**, choose **Sender address includes** and add your banks' domains, for example `hdfcbank.net`, `icicibank.com`, `sbi.co.in`, `axisbank.com`, `kotak.com`, `sbicard.com`.
3. Under **Add an action**, choose **Redirect to** and enter your Artha address.
4. Click **Save**.

> [!WARNING]
> Choose **Redirect to**, not **Forward to**. A forwarded email comes from *you*, so Artha rejects it as *not a bank sender*. A redirected email keeps the bank as the sender.
>
> Work and school Microsoft 365 accounts often have automatic forwarding to outside addresses turned off by the administrator. Use a personal mailbox for this.

### 2c. Other mail services

Any rule that **redirects** the original email unchanged works, as long as the bank stays the sender. Rules that forward with "FW:" and your own address as the sender don't.

## Security

- **Shared secret.** The worker sends `x-artha-email-secret` with every email. Artha refuses email without the correct secret, so nobody can post fake emails straight to your site. The secret lives only in Cloudflare (as a worker secret) and Vercel (as an environment variable).
- **A private, random address for each person.** The `u-<token>` address can't be guessed. If it leaks, make a new one under **Settings → Auto-capture (SMS & email) → Bank emails**. Mail to the old address then bounces with *This Artha address is not active*, and you update your Gmail forwarding address and filter.
- **Bank senders only.** Mail counts only when the sender's domain is on the list, either exactly or as a subdomain (`alerts.sbi.co.in`). Look-alikes such as `hdfcbank.net.evil.com` or `myhdfcbank.net` are rejected, and so are tricks with the display name.
  - The sender of an email can be forged. Anyone who knows your address could send a fake bank alert, which would add a transaction you can see and delete. That's why the address is random and can be replaced.
- **The email itself isn't stored.** Artha keeps only the alert sentence it found, at most 600 characters, in the transaction's `raw` field. The rest of the email (greeting, footers, links, other content) is thrown away.
  - `profiles.email_status` keeps only the time, the result and the subject of the last email.
  - The worker never logs message bodies.
- **Gmail verification links.** Artha only ever shows Google's own link (`https://mail-settings.google.com/…` or `https://mail.google.com/mail/vf-…`) from Gmail's confirmation email, which must come from `forwarding-noreply@google.com`.
- **Cloudflare is in the path.** Mail passes through your own Cloudflare account on its way to Artha.

## Troubleshooting

| Problem | What to do |
|---|---|
| Gmail's confirmation code never appears in Artha | 1. Check that the catch-all rule is **Active** and set to **Send to a Worker → artha-email**, and that `EMAIL_INGEST_DOMAIN` matches the domain in your address. 2. Look at Cloudflare → Email Routing → **Activity log**. 3. Watch the worker live with `npx wrangler tail artha-email`. |
| Cloudflare can't route mail to a `*@sub.example.com` catch-all | Catch-all works only on a domain's apex. Use the apex or a dedicated domain, or add each address under **Custom addresses** (step 5). |
| Worker log: `Artha rejected the shared secret (HTTP 401)` | `EMAIL_INGEST_SECRET` is different in Cloudflare and Vercel. Run `npx wrangler secret put EMAIL_INGEST_SECRET` and set the same value in Vercel, then redeploy Vercel. Gmail retries the delayed emails on its own. |
| Worker log: `not configured` | Set `ARTHA_INGEST_URL` in `wrangler.toml` and the `EMAIL_INGEST_SECRET` secret, then run `npx wrangler deploy` again. |
| Worker log: `Artha error HTTP 503` | `EMAIL_INGEST_SECRET` isn't set in Vercel, or Vercel is down. Emails are retried, so nothing is lost while you fix it. |
| Bounce: *This Artha address is not active* | You made a new address. Update Gmail's forwarding address and filter, or your Outlook rule. |
| Bounce: *No such Artha address* | The address doesn't start with `u-` followed by your token. Copy it again from Settings. |
| *Last email received: ignored — not a bank sender* | The email was forwarded (Outlook **Forward to**: use **Redirect to**), or the sender's domain isn't on the list. Request new domains with the sender address. |
| *ignored — an OTP / a statement / an offer / a reminder, not a payment / a payment request* | Working as intended: these aren't payments. |
| *ignored — no completed payment found* | Artha didn't recognise this bank's format. Add the payment by hand (or paste the alert text in **Transactions → Import**) and report the email format. |
| A bank's alerts never arrive | That bank may not email alerts for this kind of payment (UPI often only by SMS). Turn on email alerts in its net banking, and check that the Gmail filter matches its sender. |
| One payment shows up twice | It can happen when the SMS and the email carry different references and Artha can't match them, for example because the times or account digits differ. Delete one. |

To see what the worker does with each email, run `npx wrangler tail artha-email` while you send a test message. It logs only status lines, never content.

## For developers: how the worker and Artha talk

For every email, the worker sends `POST <ARTHA_INGEST_URL>?source=email`. The body is the raw message (RFC 822 / MIME, at most 1 MiB, read as UTF-8), sent with these headers:

| Header | Value |
|---|---|
| `content-type` | `text/plain; charset=utf-8` |
| `x-artha-format` | `rfc822` |
| `x-artha-email-secret` | `EMAIL_INGEST_SECRET` |
| `x-artha-recipient` | The envelope recipient (`u-<token>@…`) |
| `x-artha-envelope-from` | The envelope sender |

Artha reads the email with `parseEmail()` from [`public/js/core/email-parser.js`](../public/js/core/email-parser.js), in this order: *unreadable → not a bank sender → OTP / statement / promotion / reminder / request → no transaction → recorded*.

What each Artha reply makes the worker do. A thrown error is a temporary SMTP failure, so the sending server retries later; `setReject` is a permanent bounce.

| Artha replies | Worker does |
|---|---|
| `200` (recorded, duplicate, ignored with a reason, or Gmail confirmation stored) | Done. |
| `401` / `403` (wrong or missing shared secret) | Logs one config line and fails temporarily. The email arrives once the secret is fixed. |
| `404` / `410` (unknown or replaced address) | Bounces with *This Artha address is not active*. |
| Other `4xx`, for example `400` (no `u-<token>` recipient, empty body) | Logs the status and drops the email. |
| `5xx` (for example `503` when `EMAIL_INGEST_SECRET` isn't set in Vercel) or a network error | Retries once after `RETRY_DELAY_MS` (1 s), then fails temporarily. |

Because senders retry, Artha must handle the same email arriving twice. A re-delivered copy has the same `Message-ID`, so it's recorded once.
