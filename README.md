# Artha — your personal money HQ

A live, private, beautifully designed personal-finance web app built for India-first money habits:

- **Automatic tracking** of every UPI (PhonePe, Google Pay, Paytm, CRED…) and card transaction from your **bank SMS**. Install the small **Artha Android app**, allow SMS once, and every payment is recorded by itself (iPhone: a one-time Shortcut). No bank passwords, no third-party aggregators.
- **Smart auto-categorisation** (Swiggy/Zomato → Eating Out, BookMyShow → Entertainment, Amazon → Food & Groceries, Uber → Transport, …) with 600+ built-in keywords and legal-entity names (e.g. *Bundl Technologies* = Swiggy, *Bigtree Entertainment* = BookMyShow). Re-categorise once and it remembers the merchant forever.
- **Budgets with alerts** per category, a daily "safe to spend" number, pace projections and instant warnings — in the app, as a phone notification from the Android app, and optionally on Telegram.
- **Cut-back watchlists** for whatever habit *you* want to rein in (food delivery, shopping, cabs, going out…): weekly limits, clean-day streaks, late-night and weekend patterns. Nothing is restricted until you pick it.
- **Accounts & net worth**: bank accounts, cash, wallets, credit cards (utilisation & due dates), stocks, mutual funds, FDs, PPF/EPF/NPS, gold, property and loans, with daily net-worth history.
- **Stocks from your broker** (Zerodha, Groww, Upstox, Angel One, Dhan, Fyers, ICICI Direct, HDFC Sky, Kotak, 5paisa, Paytm Money, Motilal Oswal, Sharekhan or any other): pick your broker, connect it or upload its holdings file, and see every holding valued with the latest available prices. Several brokers combine into one portfolio, and the total flows into net worth. See [section 3](#3-stocks--every-broker-in-one-place).
- **Deals, like BuyHatke**: pick a category (food, groceries, dining, movies, shopping, rides, medicines), search once — *mushroom biryani* — and see every app’s **final price after the best coupon and your card offers**, sorted low to high, with tips like “add ₹20 to unlock ₹50 off” (limit ₹50, adjustable). Live prices from Swiggy and Zomato’s official connections; any other app via a shared screenshot. See [section 4](#4-deals--the-lowest-final-price-across-apps).
- **Savings goals** with monthly plans, **recurring payments** (rent, EMIs, SIPs, subscriptions) with reminders and automatic detection, and an **insights engine** with a financial-health score, 50/30/20 check, spending calendar, top merchants and a what-if simulator.
- **Planner**: a 30/60/90-day **cash-flow forecast** (salary, bills, card dues and your normal daily spend → lowest balance and a safe-to-spend-per-day number), a **debt payoff** planner (avalanche vs snowball, interest saved by paying extra) and a **financial-freedom** calculator built from your real spending.
- **Reports**: a printable **month in review** (vs last month and your 3-month average, budgets kept or missed, unusual spends, wins and watch-outs, CSV export), the **year at a glance** with a category × month heatmap, and your spending habits by weekday and time of day.
- **Imports**: past bank SMS straight from the Android app (last 90 days), pasted SMS, Android *SMS Backup & Restore* XML and bank-statement CSVs. Full JSON/CSV export.
- An **Android app** you download from your own site, installable as an app on any other phone (PWA), works on any screen size, light "ivory & emerald" theme.
- **Artha Trade** (`/trade/`): a crypto-futures terminal for Delta Exchange in the same light Artha theme (dark is one click away). It has live charts, indicator cards that open their own charts, signal analysis for the X/Twitter accounts you choose, an autopilot with hard risk limits and options hedging. It also has live news with price impact, your own **price alerts** plus automatic alerts for sudden moves and big candles, a **Markets** screener (multi-timeframe trend, volatility, funding, correlation), a **Backtest** lab for indicator strategies, and performance analytics including when you trade best. Your trading equity flows into Artha's net worth. See [section 6](#6-artha-trade--crypto-futures-terminal--autopilot-trade).
- **Artha Health** (`/health/`, opens like Artha Trade, with **Back to Artha** at the top): a diet plan built around you — with exactly as many meals as you eat (one meal a day, 16:8, three meals, snacks) and the AI coach's pros and cons for your pattern — "I don't have these, I have these" recipe swaps, calorie and **protein tracking** with your minimum and foods to reach it, gym logging ("bench 4x8 60kg") with suggested sessions and progress analysis, daily weight with the real trend, **medicine reminders** on your phone, and steps, sleep and weight from **Samsung Health / Health Connect** or Apple Health. See [section 7](#7-artha-health--diet-training-weight--medicines-health).
- **Artha Jobs** (`/jobs/`): your LinkedIn job search in one place. It reads LinkedIn's emails and phone notifications, finds the jobs in them, picks the best of your role-specific résumés for each one, **applies by email by itself** within rules you set, gets Easy Apply and company forms ready for one tap, suggests what to change in your résumé, and follows answers, interviews and follow-ups. See [section 8](#8-artha-jobs--linkedin-résumés--applications-jobs).
- **Artha Life Suite** (`/split/`, `/tax/`, `/vault/`, `/focus/`, `/travel/`, `/home/`): 6 integrated companion apps sharing the same ivory & emerald Artha theme, same login, `← Back to Artha` navigation and live read-only access to your Money, Trade and Health data:
  - **Split** (`/split/`): free Splitwise synced to bank SMS/Money transactions, equal/exact/%/shares splitting, minimum-transfer debt simplification (+ Simplified / Pairwise toggle), scannable UPI QR (`upi://pay`) settle-up, auto-matched incoming UPI credits, and true personal spend summary.
  - **Tax** (`/tax/`): India FY 2025–26 / 2026–27 Old vs New Regime comparison (₹12L Sec 87A rebate + marginal relief), HRA, Equity STCG (20%) & LTCG (12.5% above ₹1.25L) + tax-loss harvesting, Crypto VDA (Sec 115BBH 30% on profitable trades + Sec 194S 1% TDS from Artha Trade), Advance Tax schedule & CA CSV/print pack.
  - **Vault** (`/vault/`): insurance policies, gadget warranties (auto-spotting electronics ≥₹5,000 and other big purchases ≥₹8,000 from Money), ID/vehicle/rent renewals, Term & Health coverage-gap check, and a printable **In Case of Emergency (ICE)** family binder uniting Vault policies, Money accounts and Health Medical ID.
  - **Focus** (`/focus/`): daily habits auto-ticked live from Health & Money (steps, protein, workout, meds, zero food-delivery, daily spend) + custom streaks, 25-min Pomodoro timer, priorities, daily journal, and cross-app correlations (sleep × food delivery × gym × trading win rate).
  - **Travel** (`/travel/`): trips & itineraries, auto-matched trip spends, Indian credit-card airport lounge & forex markup optimiser (using cards from Accounts + 90-day spend threshold check + custom card perks), packing lists, currency converter and Split hand-off.
  - **Home** (`/home/`): vehicle tank-to-tank km/L & ₹/km fuel tracker with auto-detected petrol-pump SMS spends, utility bill trends & ≥25% spike alerts (plus custom local station/provider tracking), and appliance servicing (AC/RO).
- **AI assistant** in all apps: ask anything about your spending, budgets, goals, stocks, positions, indicators, the news, your diet, training, taxes, bills, habits, trips or home, and get proactive suggestions. It uses your own AI key, kept server-side, and has an offline brain that answers from your data when no key is set.

**Stack:** zero-build static front-end (Preact + htm, hand-made SVG charts and CSS; TradingView Lightweight Charts for trading) · Supabase (Postgres + Auth + Row Level Security + Realtime) · a few small Vercel serverless functions · a tiny native Android app (plain Java, no libraries) · an optional always-on Node worker for trading. Everything runs on free tiers.

---

## 1. Deploy it (about 15 minutes, all free)

You need three free accounts: **GitHub**, **Supabase** and **Vercel**. Do these steps from your personal computer.

### Step 1 — Create the database (Supabase)

1. Go to <https://supabase.com> → **New project**. Pick a name (e.g. `artha`), a strong database password, and the region closest to you (e.g. *Mumbai*). Wait ~2 minutes for it to start.
2. Open **SQL Editor → New query**, paste the entire contents of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. You should see "Success. No rows returned". Do the same with [`supabase/deals-schema.sql`](supabase/deals-schema.sql) (Deals), [`supabase/health-schema.sql`](supabase/health-schema.sql) (Artha Health), [`supabase/life-schema.sql`](supabase/life-schema.sql) (Split, Tax, Vault, Focus, Travel & Home), and [`supabase/jobs-schema.sql`](supabase/jobs-schema.sql) (Artha Jobs).
3. Open **Project Settings → API Keys** (or **Data API**) and copy:
   - **Project URL** — e.g. `https://abcd1234.supabase.co`
   - **anon / publishable key** — safe to expose in the browser
   - **service_role / secret key** — *keep this secret*, it is only used by the server function

### Step 2 — Put the code on GitHub

```bash
cd artha                      # the folder containing this README
git init
git add .
git commit -m "Artha: personal finance tracker"
git branch -M main
git remote add origin https://github.com/<you>/artha.git   # create an empty PRIVATE repo first
git push -u origin main
```

### Step 3 — Host it (Vercel)

1. Go to <https://vercel.com/new> → **Import** your `artha` repository.
2. Framework preset: **Other**. Leave build & output settings as they are (`vercel.json` already points the site at `public/`).
3. Open **Environment Variables** and add:

   | Name | Value |
   |---|---|
   | `SUPABASE_URL` | your Project URL |
   | `SUPABASE_ANON_KEY` | your anon / publishable key |
   | `SUPABASE_SERVICE_ROLE_KEY` | your service_role / secret key |
   | `TELEGRAM_BOT_TOKEN` | *(optional)* see Telegram alerts below |
   | `TELEGRAM_BOT_USERNAME` | *(optional)* your bot's username without the @, so Settings can link straight to it |
   | `KITE_API_KEY` + `KITE_API_SECRET`, `UPSTOX_API_KEY` + `UPSTOX_API_SECRET`, `FYERS_APP_ID` + `FYERS_SECRET_KEY`, `ANGEL_API_KEY` | *(optional)* live broker connections on the Stocks page — see [section 3](#3-stocks--every-broker-in-one-place). Without them, people upload their broker's holdings file instead. |
   | `LLM_API_KEY` | *(optional)* turns on the AI assistant, the 5-minute AI news brief, reading shared screenshots in Deals and Artha Jobs, Artha Health's meal photos, AI chef and workout reading, and Artha Jobs' letter polishing and résumé ideas. A free Gemini key from aistudio.google.com works, and a Gemini key also powers the Deals card-offer refresh. |
   | `LLM_BASE_URL`, `LLM_MODEL` | *(optional)* any OpenAI-compatible API. Defaults: Gemini's OpenAI endpoint and `gemini-2.5-flash`. |
   | `SWIGGY_MCP_ENABLED`, `ZOMATO_MCP_ENABLED` | *(optional)* `true` once Swiggy / Zomato have allowlisted `https://<your-site>/connect/` for live prices in Deals — see [section 4](#4-deals--the-lowest-final-price-across-apps). |
   | `CRON_SECRET` | *(optional)* any long random string; protects the daily Deals offer refresh, the Artha Health Telegram briefing / reminders and Artha Jobs' daily check of the companies you watch. |
   | `SITE_URL` | *(optional)* your site's address, used in Artha Health's Telegram messages and the Open Food Facts User-Agent (defaults to the request's address). |
   | `AI_ALLOW_DEMO` | *(optional)* `true` lets signed-out demo visitors use the AI (10 questions/hour per IP). Leave it unset to keep your key private. |

4. Click **Deploy**. In ~30 seconds you get a live URL like `https://artha-yourname.vercel.app`.

> Using Vercel's Supabase integration instead? It creates `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` — Artha understands those names too.

### Step 4 — Connect auth to your URL

In Supabase → **Authentication → URL Configuration**:
- **Site URL**: `https://artha-yourname.vercel.app`
- **Redirect URLs**: add the same URL

### Step 5 — Create your account (and decide who else can join)

1. Open your Vercel URL → **Create account** → confirm the email → sign in. Artha seeds your categories, 25+ keyword rules and a cash account automatically.
2. **Just for you?** In Supabase → **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up" so nobody else can register. **Sharing with family or friends?** Leave sign-ups on: everyone gets their own private account, and Row Level Security means each person can only ever read their own rows.

### Step 6 — Make it yours (5 minutes)

1. **Add → Bank account or card** (top-right **Add** menu, the **Add account** button on the Overview, or **Accounts → Add account**) for each bank account and credit card. Enter the **last 4 digits** — that's how SMS are matched to accounts. Add investments, gold, property and loans for a true net worth.
2. **Stocks** → pick your broker → connect it or upload its holdings file (add as many brokers as you use).
3. **Deals** → add the credit cards you use (cards in Accounts are picked up automatically) and set your top-up limit.
4. **Budgets** → tap **Suggest budgets** after a few weeks of data, or edit limits per category. To cut back on something, add it to your **watchlist** with a weekly limit — nothing is restricted by default.
5. **Phone:** on Android, install the Artha app (Settings → Auto-capture (SMS & email) shows a download button and a QR code) and allow SMS. On iPhone, follow the one-time Shortcut steps on the same page. Details below.
6. Import history: the Android app offers your last 90 days of bank SMS right after you allow SMS; otherwise use **Transactions → Import → SMS backup / Bank statement**.
7. On an iPhone or computer, open the site and choose **Add to Home Screen** / **Install** — it behaves like a native app.

Closed the **Get set up** card on the Overview by mistake? Bring it back from **Settings → Profile & preferences → Setup guide → Show on Overview**. You can always add bank accounts from the **Add** menu at the top right (**Add → Bank account or card**), the **Add account** button on the Overview's net-worth card, or **Accounts → Add account** — on a phone, tap **+** → **Bank account or card**.

---

## 2. Automatic transaction capture (the magic part)

Every bank sends an SMS for every debit and credit, whichever UPI app or card you used. Artha reads those SMS and records each payment for you: amount, merchant, category, account and balance.

### Android: the Artha app (recommended)

1. On your phone, open your site → **Settings → Auto-capture (SMS & email)** → **Download for Android**. On a computer the same page shows a QR code to scan. The file is `https://<your-site>/downloads/artha.apk`, and `https://<your-site>/app/` is a short install page you can share with family.
2. Open the file and allow your browser to install apps. Open Artha and sign in with your email and password.
3. Tap **Allow SMS access** once. From then on every bank or card SMS is recorded automatically, even when the app is closed. A notification tells you what was recorded ("₹450 · Swiggy → Eating Out") and warns you when a budget runs low.
4. Artha then offers to import your bank SMS from the last 90 days. You review them before anything is saved. You can do this later from **Settings → Auto-capture (SMS & email) → Import past bank SMS**.

Only transaction-like SMS leave the phone. The app checks every message on the phone first, so OTPs, personal chats, promotions and money requests stay there. Messages that arrive while you're offline are queued and sent when you're back online.

> [!NOTE]
> **If Android blocks the install.** The app requests SMS access for optional bank-transaction capture, so Google Play Protect may block a sideloaded APK. There is no app-side fix that guarantees an override; don't disable Play Protect. The supported distribution route is Google Play, after the app and its SMS-permission use have passed Google's review. You can still use Artha in your browser without installing the app.
> - **Android 13 and later:** if the SMS permission shows *Restricted setting*, open **Settings → Apps → Artha → ⋮ → Allow restricted settings**, then allow SMS.
> - **Xiaomi, Oppo, Vivo, Realme, OnePlus:** turn on **Autostart** and set **Battery** to *No restrictions*.
>
> The app shows these hints itself when they apply.

**Build the app for your own site.** The APK in `public/downloads/` opens `https://artha-worker.vercel.app`. To point it at another site, rebuild it. You need JDK 11+. The script downloads the Android SDK parts it needs and runs the SMS-filter tests first.

```bash
cd android && ./build.sh https://artha-yourname.vercel.app
```

It writes `public/downloads/artha.apk` and its `.sha256`. Commit both and push. The first build creates a signing key in `android/signing/`, which is git-ignored. **Back that folder up somewhere safe:** Android only installs an update over an existing install when it's signed with the same key. See [`android/README.md`](android/README.md) for the full details.

### iPhone (Shortcuts)

On an iPhone, **Settings → Auto-capture (SMS & email)** shows these steps with your personal link:

1. **Shortcuts → Automation → New → Message**, *Message Contains* `debited` → **Run Immediately**. Repeat for `spent` and `credited`.
2. Action **Get Contents of URL**: your capture link, Method **POST**, Request Body **JSON**, field `text` = *Shortcut Input → Content*.
3. **Get Dictionary Value** `message` → **Show Notification**.

### Other SMS apps and the capture API (advanced)

Prefer MacroDroid or another "SMS to webhook" forwarder? Open **Settings → Auto-capture (SMS & email) → Advanced** for your personal capture link. Every capture method calls the same endpoint:

```
POST https://artha-yourname.vercel.app/api/ingest?token=<your capture key>
Content-Type: application/json

{ "text": "Sent Rs.450.00 From HDFC Bank A/C *4521 To SWIGGY On 26/11/26 Ref 633012345678" }
```

Artha accepts the default JSON of most forwarders (`text`, `from`, `receivedStamp`). It parses amount, direction, merchant, UPI ID, account digits, date and time, reference number and balance. It ignores OTPs, collect requests, due reminders, promotions and failed payments, and de-duplicates by reference. Then it categorises the payment, updates balances (syncing them exactly when the SMS contains "Avl Bal" or "Avl Limit"), checks budgets and weekly limits, and responds with:

```json
{ "ok": true, "level": "over",
  "message": "₹450 · Swiggy → Eating Out & Delivery\n⚠️ Eating Out & Delivery budget exceeded: ₹4,450 of ₹4,000 (111%)." }
```

Your open dashboard updates live (Supabase Realtime) and pops a toast. **Settings → Auto-capture (SMS & email) → See how a message is read** lets you test any SMS.

### Bank alert emails (optional backup to SMS)

Each person can get a private forwarding address (`u-<token>@<your domain>`); a Gmail filter or an Outlook rule sends bank alert emails there and they're recorded like SMS (the same payment arriving by SMS and email is recorded once). It needs a domain on Cloudflare (free Email Routing + a small Email Worker in `cloudflare/`), two Vercel variables (`EMAIL_INGEST_SECRET`, `EMAIL_INGEST_DOMAIN`) and `supabase/migrations/20261204_email_capture.sql`. Step-by-step: **[docs/EMAIL_CAPTURE.md](docs/EMAIL_CAPTURE.md)**.

### Telegram alerts (optional)

Create a bot with **@BotFather**, then set `TELEGRAM_BOT_TOKEN` in Vercel and redeploy. Also set `TELEGRAM_BOT_USERNAME` so Settings links straight to your bot. Message your bot, get your chat ID from **@userinfobot** and paste it in **Settings → Auto-capture (SMS & email) → Advanced**. Artha messages you whenever a budget is crossed.

### Import history

- **Android app**: your last 90 days of bank SMS, as described above.
- **Any Android phone**: *SMS Backup & Restore* → back up messages → import the `.xml` in **Transactions → Import → SMS backup**.
- **Any bank or card**: download a statement as CSV (or open the Excel file and *Save as CSV*) → **Import → Bank statement**. Columns are detected automatically, and UPI narrations such as `UPI-SWIGGY-swiggy@icici-…` become clean merchants.

---

## 3. Stocks — every broker in one place

Open **Stocks** from the sidebar (under **Markets**, right below Trading), or from **More** on a phone. Pick the broker or trading app you use, and Artha offers the best way it supports:

| Way | Brokers | What happens |
|---|---|---|
| **Connect** | Zerodha, Upstox, Fyers and Angel One, once the site owner adds their API keys (below) | You log in on the broker's own page and approve read access. Artha reads your holdings once and never sees your password. |
| **Access token** | Dhan (free, valid 24 hours), Groww (needs Groww's paid Trading API) | Paste a token from the broker's API page. Holdings are read once. |
| **Upload holdings file** | Every broker | Download the holdings report (CSV or Excel) from your broker. The page tells you exactly where to find it. The file is read on your device. Zerodha Console's Excel file, Groww's holdings statement and most broker formats are recognised. |
| **Type them in** | Any | Add holdings by hand. |

You see a preview before anything is saved, and you can add as many brokers as you use. Each broker becomes an investment account (for example "Zerodha · Stocks") whose balance follows the latest available value, so your stocks count towards net worth, the Planner and the assistant. Holdings of the same stock at different brokers are combined, or you can view them broker by broker. Prices load when you open the page, refresh every five minutes while it is visible, and can be requested with **Refresh prices**: NSE/BSE references come from Yahoo Finance and mutual funds use AMFI's daily NAV. These are portfolio-tracking references, not a licensed real-time market feed; prices can be delayed or rate-limited. Broker connections fetch holdings on demand, not as a continuous portfolio stream. When no quote is available, Artha uses the price from your last sync. Use the sync button to update a broker's holdings, or **Disconnect** to remove the broker and its account. A licensed NSE/BSE streaming feed requires a separate provider account and credentials.

**Turn on live connections (optional, site owner).** Create an app in each broker's developer console and register this redirect URL, **including the trailing slash**: `https://<your-site>/connect/`. Then add the keys in Vercel → **Environment Variables** and redeploy:

| Broker | Where to create the app | Environment variables |
|---|---|---|
| Zerodha | Kite Connect developer console (the free *Personal* plan includes holdings) | `KITE_API_KEY`, `KITE_API_SECRET` |
| Upstox | Upstox Developer Apps | `UPSTOX_API_KEY`, `UPSTOX_API_SECRET` |
| Fyers | Fyers API dashboard (the App ID looks like `XXXX-100`) | `FYERS_APP_ID`, `FYERS_SECRET_KEY` |
| Angel One | Angel One SmartAPI (publisher login) | `ANGEL_API_KEY` |

> [!NOTE]
> Zerodha and Fyers "individual" apps only accept the account that created them. Other people using your site see a friendly message and can upload their holdings file instead. Dhan and Groww tokens work for anyone and need no site keys. The broker's access token is used once to read holdings and is never stored.

## 4. Deals — the lowest final price across apps

Open **Deals** (sidebar → Money, or **More** on a phone). It has three tabs.

**Compare.** Pick a category — Food delivery, Groceries, Dining out, Movies & events, Shopping, Rides or Medicines — and search once, e.g. *mushroom biryani*. Every option is listed with its **final price**: item total + fees − the best coupon − your best card offer (cashback counts too), sorted from low to high.

- **Your cards.** Credit cards in Accounts are used automatically; add more under **Your cards** (bank + card name, never a card number). Mark a card *Comparing* to see “with this card you’d pay ₹X” for cards you don’t have.
- **Card limits.** Card cashback stops counting once its monthly / billing-cycle / quarterly limit is used up. Artha works out what each card has already earned from your card payments (e.g. “Your Swiggy HDFC Bank cashback (up to ₹1,500) is used up for 3 Nov – 2 Dec”). Spend-unlocked offers (e.g. “₹25,000 card spend in the last 3 months”) only count when your card’s recent payments qualify.
- **Smart top-ups.** When adding a little unlocks a bigger discount (say a ₹120 item and an offer above ₹140), Deals suggests the add-on — a real item from the same menu when it knows one — and shows the new final price, e.g. “Add Raita (₹25) → pay ₹13.75 less”. The limit starts at ₹50; change it under **Your preferences**.
- **Movie offers.** “Buy 1 get 1” and “50% off the 2nd ticket” are counted when you book 2 or more tickets, including bank offers such as ICICI Sapphiro / Rubyx / Coral on BookMyShow and Axis MY Zone on District.
- **Price memory.** Artha remembers the final prices you’ve seen, so an option can say “₹40 below your usual”.
- **Groceries → Basket.** Paste a shopping list (or a recipe — AI turns it into a list) and compare the whole basket per app with one delivery fee each, plus a “split it across two apps” suggestion when that’s cheaper.
- **Bell and bookmark on every option.** The bell creates a price alert; the bookmark saves it as a *usual order*.
- **Checkout rules.** One coupon per order on food and grocery apps; on Amazon, Flipkart, Myntra and AJIO, bank discounts add on top of coupons; one payment method per order; first-order coupons only if you say you’re new; Swiggy One, Zomato Gold and Prime perks only if you have them. Fees the app didn’t share are typical amounts marked **est.** until a real cart or a cart screenshot shows them.

**My savings.**
- **Deals saved you ₹X.** When you tap **Open in app**, Artha remembers the option; when the payment SMS arrives it matches the payment (same app, close amount, within 3 hours). It then counts what you saved: per order, the bigger of “off the bill with offers” and “less than the next cheapest app”. It also flags orders where you paid more than Deals showed. The total also appears on the Overview and in Reports → Month in review.
- **Best card for each app.** From your last 6 months of app orders: which of your cards earns most on each app (after caps), what you mostly pay with, and how much switching would earn. Cards you don’t have are listed with the extra they would earn on your own orders (“Compare” adds one to your comparisons).
- **Are memberships worth it?** Swiggy One, Zomato Gold and Amazon Prime are checked against your real orders: delivery fees saved plus the Amazon Pay ICICI Prime uplift, against the plan price (change it to what you actually pay).

**Alerts & coupons.**
- **Price alerts.** “Tell me when mushroom biryani is ₹250 or less” (any app, or one app), or “new offers on Swiggy for HDFC Bank cards”. They’re checked every morning; you get a message in Deals and, if Telegram is set up, on Telegram. **Check now** runs them on demand.
- **Usual orders.** Saved dishes and items, re-priced every Friday (Swiggy order history can be imported once Swiggy is connected). You get a message when another app is at least ₹30 cheaper; **Check all** prices them on demand.
- **Your coupons.** Paste a promo message (“Use code TREAT125 for ₹125 off above ₹399, valid till 30 Dec”) and it’s used in every comparison until it expires; you’re reminded 2 days before. In the Android app (1.2.0+) you can turn on **Save coupons from brand SMS** (off by default): only promo messages from brands like Swiggy, Zomato and Amazon are sent, never OTPs, personal messages or receipts.
- **Budget-aware nudges.** When a budget that Deals can help with (eating out, groceries, shopping…) is 80% used, the Overview suggests your cheapest usual order or comparing before you order.

The AI assistant knows all of this too: ask “Which card should I use on Swiggy?”, “Is Swiggy One worth it?”, “What are my coupons?” or “How much did Deals save me?”.

### Where prices and offers come from (nothing is scraped)

| Source | What it gives | How it stays current |
|---|---|---|
| **Swiggy** (official MCP) | Food, Instamart, Dineout and Scenes: live prices for your saved address, Swiggy’s coupons, the exact bill (**Exact bill** puts the item in your Swiggy cart, ready to order), Instamart basket prices and your order history for usual orders | Live on every search, once you connect Swiggy (phone + OTP on Swiggy’s own page) |
| **Zomato** (official MCP) | Restaurants and menus near you | Live, once you connect (Zomato allows personal use only) |
| **Share to Artha** | Any other app: Amazon Now, Flipkart Minutes, Blinkit, Zepto, BigBasket, BookMyShow, District, Uber, Ola, Rapido, 1mg, PharmEasy… | Take a screenshot of the price or your cart and share it (Android app: **Share → Artha Deals**; installed web app: the share sheet; computer: upload or paste). AI reads the price, fees and offers; the price is kept for 30 days |
| **Card rewards** | Swiggy HDFC, HDFC Millennia, Amazon Pay ICICI, Flipkart Axis, Airtel Axis, SBI Cashback, HSBC Live+, Tata Neu Infinity, plus movie offers (ICICI Sapphiro / Rubyx / Coral, Axis MY Zone / Neo, IndusInd Signature Legend) | Built in from the banks’ published terms, with links, in `public/js/core/deal-catalog.js` (checked November 2026) |
| **Public card offers** | Current bank and wallet offers for each app | **Refresh card offers** (and a daily refresh) asks Gemini with Google Search grounding; every offer keeps its source link |
| **Your coupons** | Promo codes from messages you paste, or brand SMS the Android app forwards (opt-in) | Saved with their expiry date; reminders 2 days before |
| **Offers you saw** | Anything else | **Deals → Offers → Add an offer you saw** — paste it as the app shows it |
| **Membership prices** | Swiggy One, Zomato Gold, Amazon Prime plans | Published prices (checked November 2026, with links); apps often show members other prices, so you can type yours |

Each app also has a one-tap link that opens the same search in the app (or copies your search when the app has no public search link).

> [!IMPORTANT]
> **Swiggy and Zomato must approve your site before live prices work on it.** Both only accept login redirects they have allowlisted.
> - **Swiggy:** build and test on your own computer first (`http://localhost` is allowed without approval). Then apply at [Swiggy Builders Club](https://mcp.swiggy.com/builders/access/) — individual developers are welcome — with `https://<your-site>/connect/` as the redirect URI and an honest description: a personal price comparison that shows Swiggy’s prices with Swiggy branding. Swiggy reviews each use case, so approval isn’t guaranteed. Once approved, set `SWIGGY_MCP_ENABLED=true` in Vercel and redeploy.
> - **Zomato:** request personal-use access with [Zomato’s form](https://forms.eternal.com/form/ja8hap2tpm) and ask them to allowlist the same redirect URI, then set `ZOMATO_MCP_ENABLED=true`. Zomato doesn’t allow third-party apps for other people yet.
>
> Until then, Deals still works with shared screenshots, typed prices, the built-in card rewards, your coupons and offers you add. Live basket prices, live price alerts and Friday usual-order checks need Swiggy connected.

**Set it up:** run [`supabase/deals-schema.sql`](supabase/deals-schema.sql) (again, if you ran an older version — it’s safe to re-run). It stores app connections, the shared offer cache, and your alerts, messages, coupons and price memory. `LLM_API_KEY` turns on screenshot reading and recipe → basket; a Gemini key (the default) also turns on the card-offer refresh. Set `CRON_SECRET` to any long random string to protect the daily job (03:00 IST: offer refresh, price and offer alerts, coupon reminders, and on Fridays usual orders). Alerts also go to Telegram when `TELEGRAM_BOT_TOKEN` is set and your chat ID is saved in Settings.

---

## 5. How categorisation works

Rules are keyword lists (`swiggy|zomato|eatsure`). Keywords of ≤4 letters match whole words only (so `ola` ≠ *motorola*, `cred` ≠ *credit*); longer ones match anywhere; `/regex/` is supported. When several rules match, **your** rules (priority 10) beat built-ins, then the longest keyword wins (`amazon prime` → Subscriptions beats `amazon` → Groceries).

As requested, **Amazon is mapped to *Food & Groceries*** and **BookMyShow/BMS to *Entertainment***. Change anything in **Settings → Auto-categorisation**, or simply re-categorise a transaction and tick *"Always categorise … as …"*.

Refunds are smart: a credit from a merchant in an expense category (e.g. an Amazon refund) reduces that category's spending instead of counting as income. Transfers (card bill payments, ATM withdrawals, investments/SIPs, self-transfers) never count as spending.

**Payment apps never decide a category.** A UPI / net-banking payment to Amazon Pay, Paytm, PhonePe, Google Pay, BillDesk, Razorpay, BBPS and similar says nothing about what was bought, so Artha reads the message instead: a credit card bill becomes a *Credit Card Bill* transfer, a wallet top-up a transfer into the wallet, and electricity / recharge / FASTag / insurance / EMI / SIP payments go to their categories. When the bank's debit and the card's own "payment received" message match (same amount, within 3 days), the debit is filed as the card bill automatically. Anything still unclear is left for **Quick review** (with a suggestion) instead of being guessed — and older rows that look like a card bill counted as spending are flagged there. A card purchase at "AMAZON PAY IN" is still an Amazon order and follows your Amazon rule. "Always categorise" is never offered for payment apps or UPI IDs, starts off for marketplaces such as Amazon and Flipkart, and only re-files past transactions when you tick that option.

---

## 6. Artha Trade — crypto futures terminal & autopilot (`/trade/`)

A pro trading terminal for **Delta Exchange India** in Artha's own light theme. It lives in the same project, shares your Artha login and feeds your net worth. Open it from the sidebar (**Markets → Trading ↗**) or at `https://<your-app>/trade/`; **Back to Artha** at the top left takes you back to your money (Artha Health works the same way). A full demo runs at `/trade/?demo`, with sample posts from the fictional accounts *demo_alpha* and *demo_beta* paper-traded on live Delta prices.

| Page | What you get |
|---|---|
| **Terminal** | Live BTC/ETH/XRP/SOL perpetuals (Delta WebSocket + REST backup), TradingView Lightweight Charts with EMA 20/50/200, Bollinger, VWAP, Supertrend, RSI and MACD. Live **Order book & trades** (depth ladder, spread, buyer/seller imbalance, bid/ask walls, 1 m & 5 m taker flow, click-to-prefill limit price) and **Key levels & volume profile** (PDH/PDL/PDC, weekly/monthly opens, floor pivots, visible-range POC/VAH/VAL, one-click *Show on chart*). Wick and candle-pattern markers, support/resistance and a 9-check technical read. Order ticket with risk-based sizing, ATR “smart levels”, R:R and liquidation estimate. Positions, orders, history and a bot activity log. |
| **Markets** | Screener for all four perpetuals: 24 h / 7 d / 30 d change, funding (per 8 h and yearly), open interest, 30-day realized volatility, ATR %, RSI on 1 h / 4 h / 1 d, trend score and distance from the 30-day high/low. Plus a multi-timeframe trend matrix, a correlation heatmap with BTC beta, relative performance, **When the market moves** (7 × 24 IST hourly volatility heatmap with busiest/quietest hours and weekend vs weekday comparison) and plain-English takeaways. |
| **Signals** | Every post from the X accounts you add in Autopilot (each set to auto-trade or ask first; none are pre-set), analysed within seconds. Trade plans (entry/zone, SL, TPs, leverage), updates (cancel, close, take 50% off, SL to entry, move SL/TP) and commentary with sentiment. Shows the bot’s decision, with one-click approve, reject or apply. Includes an analyser playground and **Simulate**, which rehearses a post through the whole pipeline on paper. |
| **Autopilot** | Bot on/off, auto-execute or ask first, per-source auto-trade, paper/live mode (typed confirmation), kill switch, all risk rules, options protection and Telegram alerts. **My trading rules**: write the rules you trade by — auto-checked ones (max trades a day, stop after N losses in a row, cool-down after a loss, minimum reward:risk, max leverage / risk, trading or quiet hours, no weekends, never add to a loser, avoid a coin + direction) block any trade that breaks them, manual or autopilot; checklist rules in your own words must be ticked before every manual trade, and the autopilot holds its signals for your approval while you have any. |
| **Quant lab** | **The bot's own strategies.** It builds 436 strategies from ten ideas, tests them on six years of real prices, lets the ideas that hold up vote together, trades the result (on paper until you approve real money) and takes the vote away from one that stops working. A new search runs every month. Shows each strategy's vote per coin, honest results (+6.4% a year in two years it had never seen, worst fall −7.1%, more than half of the months losing), its record since you switched it on, and a builder to test your own idea. How it works and its limits: [docs/QUANT_LAB.md](docs/QUANT_LAB.md). |
| **Options** | Live BTC/ETH option chain (IV, delta). **Protect open positions**: one click buys a put for a long or a call for a short, or turn on auto-protection within a premium budget. Strategy builder with payoff and Black-Scholes “today” curve: protective put/call, collar, straddle, strangle, spreads. |
| **Performance** | **Mistakes to stop repeating** (the trade coach: revenge trades, overtrading, trading on after a losing streak, missing or blown stops, targets under 1R, oversized risk, high leverage, your worst hours, weekend trades, losing setups and sources — each with its cost, a one-tap rule and *Ask Trade AI*), equity curve, **Drawdown** (underwater chart, recovery & days since peak), daily P&L, P&L calendar, **Risk lab** (1,000-path Monte Carlo fan chart for your next 50/100/250 trades, risk of ruin, ¼/½/full Kelly sizing vs your risk, SQN), win rate, profit factor, expectancy, R-multiples, edge by source/market/direction, and a trade journal with CSV export (handy for tax). **When you trade best**: P&L by weekday, time of day and holding time, win/loss streaks and takeaways. |
| **Backtest** | Test EMA-cross, RSI mean-reversion, Supertrend, Bollinger, MACD and Donchian strategies on Delta history with stop/target (ATR multiples), risk-based sizing, fees and slippage. It shows the equity curve vs buy-and-hold, drawdown, trades on the chart, monthly returns, stats (win rate, profit factor, expectancy, max drawdown, Sharpe), a trades table with CSV export and a parameter-sweep heatmap. Signals fill at the next bar's open, and the stop is assumed to fill first when a bar touches both. Funding isn't modelled. |
| **News** | Headlines from Cointelegraph, CoinDesk, Decrypt, The Block, Bitcoin Magazine, Google News (crypto and macro) and the Federal Reserve, refreshed every 5 minutes. Each story shows the coins it affects, bullish/bearish sentiment, impact level, a one-line expected effect and the **actual move since it was published**. Also a market-mood gauge per coin and an optional AI brief. |
| **Setup** | Live status of the autopilot server (the worker), Delta, X, AI, Telegram and Artha sync, a connection test, your user id, and copy-paste setup commands. |

Under the main chart, **indicator cards** show live readings. Click a card to open that indicator in its own chart below; the price chart stays clean. The cards are moving averages, Bollinger, VWAP, Supertrend, RSI, MACD, Stochastic RSI, ADX/DMI, ATR, Volume/OBV, wicks & patterns, and support/resistance. All charts scroll, zoom and crosshair together. It opens in Artha's light theme with the Inter font, like the main app; balances and prices use the same font with tabular figures (cents set smaller). The theme menu in the header switches light/dark/auto and the font (Inter, Plus Jakarta Sans, Manrope, Sora, DM Sans).

**Alerts.** Sudden moves (default: 1% within 5 minutes), unusually big candles (2.5× normal range on 5m/1h, with wick reading) and high-impact news trigger:
- in-app toasts and the bell list;
- an optional sound and a browser notification;
- Telegram messages around the clock from the worker.

**Your price alerts.** Click **Set alert** above the chart (or **+ Price alert** in the bell) to be told when, say, BTC reaches 60,000. Each alert fires once: a toast and chime in the app, and Telegram from the worker 24/7. Active alerts are drawn on the chart and listed in the bell and in Autopilot.

**Your rules and past mistakes, before every trade.** When you place an order (or approve an autopilot plan), a pre-trade check shows any past mistake the trade repeats — e.g. *“You lost a trade 12 min ago. Trades you opened this soon after a loss: 33% won, net −$70”* — and your rules as a checklist. The order button stays disabled until every checklist rule is ticked, and a broken auto-checked rule blocks the trade outright. The worker enforces the same auto-checked rules on its side (run `supabase/migrations/20261207_trade_rules.sql` once so rules can be saved).

Tune or test all of these in **Autopilot → Price & news alerts**.

### How it works

```
 X / Twitter ──► worker (your static-IP server) ──► Delta Exchange India (orders, positions, fills)
                   ▲        │
      commands     │        ▼  plans · posts · events · equity (Supabase, row-level security)
 (approve, close,  │        │
   kill switch…)   └── Artha Trade UI on Vercel (/trade/) ◄── live market data straight from Delta
```

- The **website never sees your Delta or X keys** — only the worker has them, in its `.env`. Buttons in the UI write to a `trade_commands` table that the worker picks up within ~3 seconds.
- The worker polls X every 10 s (`POLL_SECONDS`), so the bot typically reacts 5–15 s after a post.
- A post goes through **analyse** (rules engine, optionally refined by AI) → **risk checks** → **execute or ask you** → **manage** (follow-ups from the same author) → **log & alert**.
- Live entries carry an **exchange-side bracket** (stop loss + final target), so you stay protected even if the worker goes offline. Earlier targets are reduce-only limit orders (50/30/20 split by default), and after TP1 the stop moves to breakeven.

| The author posts… | The bot… |
|---|---|
| “Long BTC 95,000–95,800 · SL 93,900 · TP 97k / 99k · 10x” | creates a plan, sizes it from your risk %, checks every rule, then places it (or asks you) |
| “Cancel” / “structure changed, cancel that” (not filled yet) | cancels the resting order |
| “Cancel” / “closing” (already filled) | closes at market (setting: *“Cancel” also closes a filled trade*) |
| “Move SL to entry” / “SL to BE” | moves the stop to your fill price (never through the market) |
| “Stop to 94,500” / “new target 101k” | moves the stop / replaces targets |
| “Taking 50% off” | closes half |
| Anything else | logs it as commentary with sentiment, no trade |

Updates are matched to **that author’s** open plan: a reply thread wins, then the market named, and an ambiguous post is ignored rather than guessed.

### Set it up (after the Artha steps above)

1. **Database.** In the same Supabase project, run [`supabase/trade-schema.sql`](supabase/trade-schema.sql) in the SQL Editor, then every file in [`supabase/migrations/`](supabase/migrations) oldest first. They lock the trading tables down (browsers can read their own rows, queue commands and edit validated settings; only the worker writes trading state) and add the sealed per-user exchange-key table. Then run [`supabase/tests/verify_trade_rls.sql`](supabase/tests/verify_trade_rls.sql): it rolls itself back and must end with only `ok:` notices. All of these are safe to re-run, so run them again after every update.
2. **Website.** Already deployed with Artha. Open `/trade/` and sign in with your Artha account. Charts, the analyser and paper tools work right away; the header shows *Autopilot offline* until step 4.
3. **A server with a static public IP.** Delta only accepts trading API keys from **whitelisted IPs**, so the bot can’t run on Vercel.
   - **Oracle Cloud Always Free** (₹0): create an *Always Free* VM (Ubuntu 24.04) in Mumbai or Hyderabad. Under *Networking → IP Management*, reserve a public IP and attach it to the VM. No inbound ports are needed except SSH; the worker only makes outbound calls.
   - Or any small VPS with a fixed IP **in India** (Delta only whitelists Indian IP addresses): AWS Lightsail (Mumbai), DigitalOcean (Bangalore), Linode (Mumbai).
4. **Install and run the worker** (Node 20+, no npm packages):
   ```bash
   curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs git
   git clone https://github.com/<you>/artha.git ~/artha && cd ~/artha/worker
   cp .env.example .env && nano .env      # fill in the values below
   node index.js                          # prints this server's public IP — whitelist it on Delta
   sudo cp artha-trade.service /etc/systemd/system/ && sudo systemctl enable --now artha-trade
   journalctl -u artha-trade -f           # live logs
   ```
   Prefer Docker? From the repo root: `docker build -f worker/Dockerfile -t artha-trade . && docker run -d --restart=always --env-file worker/.env artha-trade`.

   | `.env` | Value |
   |---|---|
   | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | same project as Artha (service key stays on the server) |
   | `TRADE_USER_ID` | copy from **Artha Trade → Setup** |
   | `DELTA_ENV` | `testnet` (Delta demo account) first, `prod` for real money |
   | `DELTA_API_KEY`, `DELTA_API_SECRET` | Delta → API Management → key with *Read* + *Trading*, IP-whitelisted |
   | `LIVE_TRADING` | `false` until you are ready; must be `true` **and** Live mode on for real orders |
   | `LIVE_TRADING_CONFIRM` | prod only: real-money orders also need exactly `I-ACCEPT-REAL-MONEY-RISK` (testnet doesn't) |
   | `LIVE_STAGE` | prod only: `canary` (default — 1 position, ≤ \$100 notional, ≤ 3x, 0.5% risk, 3% daily loss) until the canary review is done, then `full` |
   | `X_BEARER_TOKEN` | developer.x.com → your app → *Keys and tokens* → Bearer token |
   | `LLM_API_KEY` (+ `LLM_BASE_URL`, `LLM_MODEL`) | optional AI analyser — Gemini (aistudio.google.com) or any OpenAI-compatible API |
   | `TELEGRAM_BOT_TOKEN` | optional — alerts for every decision, sudden moves, big candles and news; chat id goes in Autopilot |
   | `APP_URL` | optional — your deployed site, e.g. `https://artha-you.vercel.app`, so the worker can send 24/7 news alerts |
5. **X API cost.** X is pay-per-use: you are billed per post returned (about $0.005 at the time of writing; check X’s pricing page), and the worker only asks for new posts (`since_id`). Two accounts posting ~30 times a day comes to roughly $9/month.
6. **Quant lab (optional).** Run [`supabase/migrations/20261223_trade_quant.sql`](supabase/migrations/20261223_trade_quant.sql) if you haven't yet, restart the worker, then switch the strategies on in **Trade → Quant lab**. They trade on paper. Real money needs 30 days and 10 finished trades on paper, your approval, and everything in step 8.
7. **Tune Autopilot.** Add the X accounts you want to follow (none are pre-set), then review the risk rules (defaults: 1% risk per trade, max 10x, 3 open trades, 3% daily loss limit, stop required, no chasing more than 0.6% past the entry, posts older than 10 minutes never traded) and options protection.
8. **Go live last, in stages.** Paper-trade until Performance convinces you. Then:
   1. **Demo account:** `DELTA_ENV=testnet` with testnet keys and `LIVE_TRADING=true`; run `node worker/scripts/testnet-conformance.js` (places and cancels 1-contract demo orders to prove Delta behaves the way the safety logic assumes), `node worker/preflight.js`, then the testnet canary in [docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md) §7.
   2. **Real-money canary:** `DELTA_ENV=prod`, `LIVE_TRADING=true`, `LIVE_TRADING_CONFIRM=I-ACCEPT-REAL-MONEY-RISK` (stage `canary` is the default), your own account and a small balance you can afford to lose; restart the worker, check the log says `stage canary`, and switch **Autopilot → Trading mode → Live** (you have to type LIVE). Run it for at least two weeks / 20 round trips (runbook §7b).
   3. **Full:** only after reviewing the canary, set `LIVE_STAGE=full` (and `HARD_MAX_*` deliberately for your size).

**Running it for other people (multi-user mode).** The steps above run one private account. For a
service other people use, run the worker with `MULTI_USER=true`: every user connects their own Delta
key on **Setup → Your Delta API key** (encrypted in their browser with the vault public key; only the
worker's private key can open it), each user gets an isolated session, and real orders additionally
need `LIVE_TRADING=true` plus the user's id in `LIVE_USER_ALLOWLIST`. Platform caps (`HARD_MAX_*`)
bound every user's live risk. Generate the vault keys with `node worker/scripts/gen-vault-keys.js
--out /etc/artha-trade/vault`, run `node worker/preflight.js` from the server, and follow
[docs/OPERATIONS_RUNBOOK.md](docs/OPERATIONS_RUNBOOK.md) — including the testnet canary and the go-live
checklist — before allowing anyone real money. Current release status:
[docs/LIVE_TRADING_READINESS_AUDIT.md](docs/LIVE_TRADING_READINESS_AUDIT.md).

**Updating later.** Push the new code to GitHub (Vercel redeploys the website by itself), re-run `supabase/trade-schema.sql` and the files in `supabase/migrations/` (all safe to repeat), then `supabase/tests/verify_trade_rls.sql`, then update the worker: `cd ~/artha && git pull && sudo systemctl restart artha-trade`. With Docker, rebuild the image and start a new container.

### Safety model

- Real orders need **three switches**: Live mode in the UI, `LIVE_TRADING=true` on the worker, and Delta keys from a whitelisted IP — plus, on Delta prod, `LIVE_TRADING_CONFIRM`; prod starts in the small-cap **canary** stage. Paper mode is the default.
- Live positions are watched every 5 s: each must have a stop-loss resting on Delta (a missing one is put back, the user is alerted and new entries pause); if the price goes through the stop and the position is still open, ARTHA closes it itself (software stop).
- Live entries only go out into an orderly market: fresh quotes (dated by Delta's own timestamps), product trading normally (not reduce-only), tight spread and enough order-book depth for the size (slippage guard), and the server clock within 2 s of Delta's.
- Only one worker can trade at a time (a database lease), so a second copy of the worker can't send duplicate orders.
- Every order, from a post or the ticket, passes the **risk engine**:
  - a stop loss on the correct side;
  - risk-based size, capped by max notional, max leverage and available margin;
  - max open trades, no chasing, entry within 15% of the market;
  - analyser confidence and, optionally, technical confluence;
  - a **daily loss limit that trips the kill switch**.
- **Kill switch** (header or Autopilot): closes every ARTHA position, cancels ARTHA's orders and blocks new trades until released. Positions and orders you opened yourself on Delta are never touched; anything it couldn't close is listed.
- Posts older than your max age (after downtime) are analysed but never traded. Delta nets positions per market, so live mode allows one live plan per asset.

> [!CAUTION]
> Copy-trading leveraged crypto futures is high risk. Posts can be sarcastic, deleted, edited, hacked or simply wrong. Levels that appear only inside an image are not read, and any analyser can misread a post. Execution code was built from Delta’s API documentation and tested against a simulated exchange — **not** against a real Delta account — so start on Delta’s demo environment. Nothing here is investment advice. In India, gains on crypto (VDAs) are taxed at 30% with 1% TDS; keep your journal export for your CA.

## 7. Artha Health — diet, training, weight & medicines (`/health/`)

A separate app in the same Artha theme. Open it like Artha Trade — sidebar → **Wellbeing → Health ↗** — or go straight to
`/health/`; **Back to Artha** at the top of the sidebar (the ← button on a phone) takes you back to your money. It uses your
Artha sign-in; your health data lives in your own Artha database and only you can read it.
Try it without signing in at `/health/?demo` (a sample person with two months of data, stored only in your browser).

**What it does**

| | |
|---|---|
| **Today** | Calories, protein, water and steps rings; the next meal; today's suggested workout ("What did you train today?"); medicines due; weight; a health score and quick questions for the coach. |
| **Diet plan** | A plan built from your goal, body, diet (**Vegetarian** — with an explicit *"Do you eat eggs?"* choice plus Jain and Vegan options — or **Non-vegetarian**, with optional no-non-veg weekdays such as Tue/Thu/Sat and a *Veg day* plan), allergies, dislikes, cuisine and cooking time — with **exactly as many meals as you eat** (one meal a day, two meals in an eating window, three meals, meals + snacks, 5–6 small meals). One meal a day becomes one complete plate that still reaches your protein. Swap or lock any meal, log it as eaten, and see the **pros and cons of your eating pattern** (the AI coach explains them for you). |
| **"I don't have these"** | Tick what's missing, type what you have ("eggs, bread, pyaz, dahi") and get dishes you can make now with swaps (paneer → tofu…), or ask the AI chef. The shopping list opens in **Deals → Groceries → Basket** to compare prices across apps. |
| **Food log** | Search Indian foods by everyday names (dahi, anda, roti, katori portions), barcode (Open Food Facts), **snap a photo** (AI estimate you can edit), copy yesterday's meals. Shows your **minimum protein** (ICMR-NIN 0.83 g/kg) and your target, and foods to close the gap. |
| **Workouts** | Type your session the way you'd text it ("bench 4x8 60kg, squats 5x5 100") or use the set editor. Suggests today's session from your split, progression ("add 2.5 kg to bench"), stalls, personal records, weekly sets per muscle (10–20 guideline) and consistency. |
| **Weight & body** | Daily weigh-ins with the smoothed trend underneath, pace per week, projection to your goal, plateau help, measurements, and your real calorie burn worked out from your own weigh-ins + food log. |
| **Medicines** | Doses at the right time with Taken / Skip, adherence, refill warnings (with a **Buy on Deals** link) and notes when a medicine's food timing clashes with your eating window. |
| **Sleep, steps & water** | From Samsung Health / Health Connect / Apple Health or your own entries. |
| **Weekly report** | Score, highlights and what to focus on next week. |
| **Coach** | The ✨ button: answers from a summary of your own data (your AI key, server-side). Without AI it still answers common questions offline. General guidance, not medical advice. |

**Connect your health apps** (Health → Connections)

- **Samsung Health (Android 14+)** — in Samsung Health → ⋮ → Settings → Health Connect, allow it to share. Then, in the
  Artha Android app (1.3+), open Health → Connections → **Connect Health Connect**. Steps, sleep, heart rate, weight,
  water and workouts come in automatically every time you open the app (Google Fit, Fitbit and most watches work the
  same way through Health Connect). Health Connect only shares about 30 days from before you connected.
- **Apple Health (iPhone)** — copy your private link from Connections and add the Shortcuts automation shown there
  (Time of Day → Find Health Samples → Get Contents of URL, POST JSON). Your iPhone must be unlocked when it runs.
- **Import a file** — a Samsung Health "Download personal data" CSV (weight / pedometer) or any spreadsheet saved as CSV
  with a date and weight or steps.

**Reminders**

- **Android app** — exact-time notifications with **Taken / Snooze / Skip** (doses marked from the notification are saved
  even if Artha is closed). Allow notifications and "Alarms & reminders" for Artha.
- **Browser** — while Artha Health is open in a tab (Connections → Reminders → In this browser).
- **Telegram** (optional) — a 07:00 morning summary (Vercel Cron) and medicine reminders. Reminders need an external
  scheduler to call `GET /api/health?cron=reminders` every 5–10 minutes with `Authorization: Bearer <CRON_SECRET>`
  (Vercel Hobby crons run at most once a day) — for example cron-job.org or a GitHub Actions schedule.

**Set it up** (after the Artha steps above)

1. Supabase → SQL Editor → run `supabase/health-schema.sql` (safe to run again).
2. Optional environment variables in Vercel (then redeploy):
   - `LLM_API_KEY` (+ `LLM_BASE_URL`, `LLM_MODEL`) — meal photos, the AI chef, workout text and the coach (same key as the Artha assistant).
   - `SUPABASE_SERVICE_ROLE_KEY` — Apple Shortcuts / phone capture and Telegram jobs.
   - `CRON_SECRET`, `TELEGRAM_BOT_TOKEN` — Telegram briefings and reminders.
   - `SITE_URL` — links in messages and the Open Food Facts User-Agent (defaults to your site).
3. Open `/health/`, sign in with your Artha account and answer the short setup (about a minute).

**Privacy & safety** — Artha only reads from Samsung Health / Health Connect / Apple Health; it never writes to them.
AI features send only what they need (a meal photo, your list of ingredients, your workout text, or a summary for the
coach) to your own AI provider. Nutrition numbers come from IFCT 2017 (NIN) / USDA / Open Food Facts and are estimates.
Artha Health gives general wellness guidance, not medical advice — talk to your doctor about medicines, conditions and
big diet changes, especially before fasting if you have diabetes, take glucose-lowering medicines, or are pregnant.

---

## 8. Artha Jobs — LinkedIn, résumés & applications (`/jobs/`)

A separate app in the same Artha theme and sign-in: sidebar → **LinkedIn jobs ↗**, or `/jobs/`. Try it at `/jobs/?demo`.

LinkedIn has no way for an app to read your notifications or press Easy Apply, and its rules forbid bots that do it. So Artha
Jobs never opens linkedin.com. It reads what LinkedIn **sends you**, and applies by itself where applying is an email:

| | |
|---|---|
| **LinkedIn** | Job alerts, hiring posts, recruiter messages, "your application was viewed" and invitations, from LinkedIn's emails (every 10 minutes) and, with the Android app 1.4+, from its phone notifications. Public hiring posts outside your network come through free Google Alerts. Recruiter messages come with a reply ready to copy. |
| **Résumés** | One for each kind of job (PDF or Word). Artha scores every job against each of them, says why, and uses the best. Each résumé gets a check-up. |
| **Auto-apply** | A post with an email address is answered from **your own Gmail** with the résumé attached and the details the post asks for (CTC, notice period…). By itself or after your OK: you choose, with a minimum match, daily limit, hours and time to undo. |
| **Apply now** | Easy Apply, company forms and "DM me" posts, one at a time with résumé, answers and message ready. An optional browser extension fills company forms; you press Submit. |
| **Better résumé for a job** | A summary that names the role, proof from your other résumés, the post's own wording. Only true things: numbers are never invented, and a skill is added only when you say you have it. Word files keep their design. |
| **Applications** | What went out, answers (read from the same thread), interviews with preparation questions from your own résumé, follow-ups after a week. |
| **Insights & coach** | Which résumé gets answers, what to learn next, and the ✨ button. |

**Set it up**

1. Supabase → SQL Editor → run `supabase/jobs-schema.sql` (safe to run again).
2. Open `/jobs/`, upload your résumés and fill in **Profile & answers**.
3. **Connections → Gmail**: copy the script, paste it at script.new, run `connectArtha`.
4. On LinkedIn, switch on email notifications and make job alerts for your roles and cities.
5. **Auto-apply**: choose *Ask me first* or *Automatic*.

Everything else — the rules, what the script can and can't do, the form filler, privacy and fixes — is in
[docs/LINKEDIN_JOBS.md](docs/LINKEDIN_JOBS.md).

---

## 9. Run locally

```bash
# Demo mode (no database needed): http://localhost:8080/?demo  ·  trading: /trade/?demo  ·  health: /health/?demo  ·  jobs: /jobs/?demo
python3 -m http.server 8080 --directory public

# Full stack incl. API functions (needs Node 18+ and the Vercel CLI)
npx vercel dev
```

Tests (`npm test`): 1,271 checks covering the SMS parser for 20+ banks, categoriser, smart unknown-merchant suggestions & AI classification (`/api/chat` classify mode), analytics, CSV import, balances and the `/api/ingest` endpoint against a fake Supabase, plus broker holdings files (Zerodha, Groww, Upstox, Dhan…), stock valuation, the quotes and broker APIs, and Deals: coupon parsing, the final-price, top-up, card-limit and movie-offer rules, card advice, membership value, matching picks to payments, price memory, basket splitting, offer SMS in `/api/ingest`, and `/api/deals` (basket, recipe, usual orders, the daily alerts job) against fake Swiggy, Zomato, Gemini and Telegram servers. For Artha Health they cover the Indian food and recipe data, veg / egg / non-veg / Jain / vegan rules and no-non-veg weekdays, unknown-food macro estimates, calorie and protein targets, the meal planner for one to six meals a day (allergies, variety, eating window), pantry swaps, the workout parser, custom-exercise muscle inference and progression, weight trend and adaptive TDEE, medicine schedules and adherence, the health score, the offline coach and CSV import, plus `/api/health` (photos, AI chef rules, barcodes, phone capture, Telegram jobs) against fake servers. For the 6 Life Suite apps (`tests/life-suite.test.js`) they cover bill splitting, Simplified vs Pairwise debts, UPI deep links & settlement matching, India FY 2025–26/26–27 Old vs New tax regimes (87A rebate + marginal relief, HRA, STCG/LTCG, crypto VDA 115BBH/194S, advance tax), Vault warranty & big-purchase detection, coverage gaps & ICE binder, Focus auto-habits, streaks & cross-app correlations, Travel card lounges/forex & custom card overrides, and Home km/L mileage, custom local fuel/utility tracking & utility spike detection. For Artha Jobs (`tests/jobs-*.test.js`) they cover reading résumés (PDF, Word) and 33 kinds of hiring post, LinkedIn's emails and phone notifications, Google Alerts, matching, letters, every auto-apply rule, tailoring that never invents facts, the LinkedIn data export, and `/api/jobs` with the real Gmail script against a pretend Gmail: nothing sent twice, nothing sent early, nobody else's data. `android/build.sh` also runs the Android SMS-filter, coupon-filter, LinkedIn-filter, share, reminder-timing and Health Connect data tests. For trading they cover:
- the tweet analyser (100+ real-world phrasings);
- indicators and candle patterns, checked against textbook values;
- the risk engine, paper broker, options maths and hedges;
- Delta request signing and public socket compact ticker / mark-price parsing;
- key levels (PDH/PDL, floor pivots, weekly/monthly opens), volume profile (POC/VAH/VAL), order-book depth, imbalance, walls and aggressor flow;
- Risk lab (deterministic Monte Carlo, risk of ruin, Kelly sizing, SQN, underwater drawdown) and IST hourly market seasonality;
- the full worker loop (post → plan → fill → “SL to entry” → cancel, approvals, kill switch, hedges) and live order handling, both against a simulated Delta exchange;
- the news engine (parsing nine real feeds, de-duplication, coin tagging, bullish/bearish scoring) and `/api/news`;
- sudden-move, big-candle and price-level alerts (browser and worker), and the AI assistant (`/api/chat`, offline answers, trade suggestions);
- the Markets screener maths (volatility, trend, correlation, funding) and the backtester (no look-ahead, stop-first fills, fees and slippage, stats);
- the Quant lab: no strategy can see the future, money in the history test adds up to the cent, random prices produce no strategies, and the bot's trades over weeks of candles are the ones the history test makes;
- the Planner (cash-flow forecast, debt payoff, financial freedom) and Reports (month in review, year overview, unusual spends).

To run them, serve the project root (`python3 -m http.server 8765`) and open `http://localhost:8765/tests/run.html`, or run `node tests/run-node.js` with Node 20+.

A shareable demo with realistic sample data is always available at `https://<your-app>/?demo` — it lives only in the visitor's browser.

Added new icons in the code? Run `python3 scripts/update-icons.py` to refresh the Material Symbols subsets across all 9 `index.html` files (only used icons are downloaded, for speed).

The worker can run on your laptop in paper mode (`cd worker && cp .env.example .env && node index.js`). Only live trading needs the whitelisted static IP.

---

## 10. Project structure

```
public/                    static site (served by Vercel)
  index.html               app shell (fonts, icons, config, entry module)
  css/app.css              the design system
  js/main.js, js/app.js    bootstrap, routing, layout, Android app hook-up
  js/pages/                Overview, Transactions, Budgets, Accounts (portfolio.js), Stocks, Deals (+ deal-panels.js: savings,
                           cards, memberships, coupons, alerts, usual orders; deal-basket.js), Goals, Planner,
                           Insights, Reports, Recurring, Settings, Auth
  js/components/           primitives, SVG charts, transaction / import / editor modals
  js/core/                 pure logic shared with the API: SMS parser, categoriser, analytics, insights, CSV, demo data,
                           broker holdings files & valuation (holdings.js), a small Excel reader (xlsx.js),
                           Deals offer engine (deals.js), apps / cards / card rewards (deal-catalog.js), demo prices,
                           card limits / card advice / memberships / savings / price memory (deal-insights.js),
                           grocery basket and split-cart maths (basket.js)
  js/data/                 store, Supabase repository, local (demo) repository, balance rules, assistant context,
                           Deals settings, alerts, coupons, price memory and /api/deals calls (deals.js)
  js/lib/android.js        bridge to the Android app (connect, permissions, past SMS)
  app/                     /app/: install page for the Android app
  connect/                 /connect/: where broker logins come back to
  downloads/               artha.apk and its SHA-256
  vendor/                  Preact, hooks, htm, supabase-js, QR code generator (vendored; no build step, no CDN at runtime)
api/ingest.js              POST endpoint for SMS capture
api/config.js              exposes the PUBLIC Supabase URL/anon key and which broker connections are on
api/quotes.js              stock prices (Yahoo Finance) and mutual-fund NAVs (AMFI) for the Stocks page
api/broker.js              read-only broker logins and holdings (Zerodha, Upstox, Fyers, Angel One, Dhan, Groww)
api/deals.js (+ api/_lib/) Deals: official Swiggy/Zomato MCP connections, screenshot reading, card-offer refresh,
                           basket / recipe / usual orders, daily alerts job (price & offer alerts, reminders, usuals)
api/chat.js, api/news.js   AI assistant (Artha, Trade and Health coach) and crypto news
api/jobs.js (+ _lib/jobs-*) Artha Jobs: the Gmail script's calls, AI letters and résumé ideas (fact-checked), careers pages,
                           daily check
api/health.js (+ _lib/)    Artha Health: meal photos, AI chef, workout reading, barcodes (Open Food Facts), phone /
                           Apple Shortcuts capture, Telegram briefing and medicine reminders
android/                   Artha for Android: plain-Java SMS capture, Health Connect reading and medicine reminders,
                           build.sh (no Gradle), filter / reminder / health-data tests
supabase/schema.sql        tables, RLS policies, balance triggers, realtime
supabase/trade-schema.sql  trading tables (settings, posts, plans, events, commands, equity), RLS, realtime
supabase/deals-schema.sql  Deals: app connections (server-only), sign-in clients, shared offer cache, your alerts,
                           messages, coupons and price memory (row-level security)
supabase/health-schema.sql Artha Health: profile, weight, food log, workouts, medicines & doses, daily totals, meal plans
                           (row-level security, realtime) and the server-only reminder log
supabase/jobs-schema.sql   Artha Jobs: settings, résumés, jobs, applications, LinkedIn news, connections (row-level
                           security, realtime) and the server-only careers-page cache
supabase/life-schema.sql   Life Suite: `life_modules` (user_id, module, data jsonb) with RLS & realtime for Split, Tax,
                           Vault, Focus, Travel and Home
public/life/               Shared Life Suite foundation (`bridge.js`, `store.js`, `shell.js`, `life.css`),
  core/                    6 pure engines (`split.js`, `tax.js`, `vault.js`, `focus.js`, `travel.js`, `home.js`)
  apps/                    6 complete sub-app UIs with offline/online AI assistants and cross-app links
public/{split,tax,vault,focus,travel,home}/
                           PWA entry shells (`index.html` + `manifest.webmanifest`) for all 6 Life Suite apps
public/health/             Artha Health: diet, food, workouts, weight, medicines, sleep & steps (same origin and login)
  js/app.js, js/store.js   shell, routes, AI coach; data in your own health tables (or this browser in the demo),
                           Health Connect sync, phone reminders, live updates
  js/pages/                Today, Diet plan, Food log, Workouts, Weight & body, Medicines, Sleep & steps, Weekly report,
                           Connections, Profile & goals (+ first-run setup)
  js/core/                 pure logic: Indian food & recipe database (IFCT 2017 / USDA), targets (Mifflin-St Jeor,
                           ICMR-NIN protein), meal planner for 1–6 meals a day + eating-pattern pros/cons, pantry swaps,
                           exercise library & workout parser, progression, weight trend & adaptive TDEE, medicine
                           schedules & adherence, health score & weekly report, offline coach, CSV import
public/jobs/               Artha Jobs: LinkedIn news, résumés, applications (same origin and login)
  js/app.js, js/store.js   shell, routes, data and actions; repo.js: your own job tables (or this browser in the demo)
  js/pages/                Today, Jobs, Job, Apply now, LinkedIn, Applications, Résumés, Auto-apply, Insights,
                           Connections, Profile & answers, Interview prep
  js/core/                 pure logic shared with the API: résumé and post readers, matching, letters, auto-apply rules,
                           tailoring, LinkedIn emails, the Gmail script, PDF / Word / zip readers and writers
  autofill/                the form filler extension's source (zipped in the browser for your own address)
public/trade/              Artha Trade: terminal in Artha's light theme, same origin and login
  js/app.js, js/store.js   shell, routing, Supabase realtime, worker commands
  js/theme.js              light / dark / auto theme and font (theme-boot.js applies it before first paint)
  js/pages/                Terminal, Markets, Signals, Autopilot, Quant lab, Options, Performance, Backtest, News, Setup
  js/components/           price chart, order ticket, order book & trades, key levels & volume profile, tables, payoff
  js/core/                 pure logic shared with the worker: tweet analyser, indicators & patterns, risk engine,
                           decision engine, paper broker, options & hedges, stats, depth, key levels, Risk lab
                           (Monte Carlo, Kelly, SQN, drawdown), IST seasonality, Delta request signing
  js/core/quant/           the Quant lab: rules, votes, history test, statistics, monthly search, orders (docs/QUANT_LAB.md)
  js/demo-engine.js        in-browser stand-in for the worker (demo mode)
worker/                    always-on trading bot (Node 20+, zero dependencies): X polling, Delta execution, commands,
                           strategies (quant.js) and their monthly search on its own thread
scripts/update-icons.py    refreshes the icon subsets in the index.html files
scripts/quant-research.mjs repeats the Quant lab's research on public prices and prints every number
tests/                     parser, logic, API, stocks, deals, trading & worker tests (browser + Node runners)
```

## 11. Security & privacy

- Your data lives in **your** Supabase project. Stock prices are fetched by your own `/api/quotes` function (Yahoo Finance, AMFI) using only ticker symbols and ISINs, and fonts load from Google Fonts. Nothing else leaves your project.
- Every table has **Row Level Security** (`user_id = auth.uid()`); the browser only holds the public anon key.
- The service-role key exists only in Vercel's server environment and is used solely by `/api/ingest`, which authenticates each request with your random 48-character capture key (regenerate it any time in Settings).
- Strict security headers and a Content-Security-Policy are set in `vercel.json`.
- If Artha is just for you, turn off sign-ups after creating your account (Step 5).
- **Broker connections are read-only.** `/api/broker` uses the broker's access token once to read holdings and never stores it. API secrets stay in Vercel's server environment. Holdings are saved in your own profile row, protected by RLS.
- **The Android app** forwards only transaction-like SMS (filtered on the phone) to your own site, authenticated with your capture key. **Settings → Auto-capture (SMS & email) → Advanced → Make a new link** stops the old link at once. Keep `android/signing/` private and backed up.
- **Deals:** Swiggy and Zomato logins use their official OAuth (you type your phone number and OTP on their page). The tokens live only in a server-side table (`deal_links`, row-level security with no policies, so only the server can read it) and never reach the browser. Shared screenshots go only to your own site, are read once and aren’t stored; only the price you confirm is saved in your profile. Deals never asks for card numbers. Coupons from brand SMS are off until you turn them on; then only promo messages from known brand senders are forwarded (never OTPs, personal messages, receipts or transactions), and turning it off stops them at once. Your alerts, messages, coupons and price memory live in your own tables with row-level security.
- Export a JSON backup from **Settings → Import, export & backup** now and then.
- **Artha Health:** your health data lives in your own tables with row-level security (only you can read your rows). The Android app reads Health Connect only while Artha Health is open and only the types you allowed, and never writes to it; Apple Health data arrives only through the Shortcut you create. AI features send only what they need (a meal photo, your ingredients, your workout text, or a summary for the coach) to your own AI provider. It gives general wellness guidance, not medical advice.
- **Artha Jobs:** your résumés, applications and LinkedIn news live in your own tables with row-level security. The Gmail script runs in your own Google account, reads only LinkedIn's and hiring systems' emails and answers to your applications, and Artha stores only its key's SHA-256. The Android app looks only at the LinkedIn app's notifications, only if you switch that on. Artha never opens linkedin.com.
- Trading keys (Delta, X, AI, Telegram) live only in the worker's `.env` on your server; the browser talks to the worker solely through your own RLS-protected Supabase rows.

## 12. Troubleshooting

| Symptom | Fix |
|---|---|
| Jobs: “isn’t set up on this site yet”, Gmail stays on “Waiting”, few jobs come in | See [docs/LINKEDIN_JOBS.md](docs/LINKEDIN_JOBS.md#if-something-doesnt-work). |
| Sign-in page says "isn't connected to a database" | `SUPABASE_URL` / `SUPABASE_ANON_KEY` missing in Vercel → add them and **Redeploy**. |
| "Couldn't load your data" after sign-in | Run `supabase/schema.sql` in the SQL editor (again is fine). |
| Confirmation email link opens localhost | Set **Site URL** in Supabase → Authentication → URL Configuration. |
| `/api/ingest` returns 500 "Server not configured" | Add `SUPABASE_SERVICE_ROLE_KEY` in Vercel and redeploy. |
| `/api/ingest` returns 401 | Use the URL with `?token=` from Settings; regenerate the key if unsure. |
| SMS ignored | Paste it into **Settings → Auto-capture (SMS & email) → See how a message is read**. OTPs, requests, reminders and promos are skipped on purpose. If a real transaction is missed, add a rule or share the format. |
| Wrong account matched | Make sure the account's *last 4 digits* match the SMS (ICICI shows 3 digits — that works too). |
| Supabase says the project is paused | Free projects pause after ~1 week with no activity. Click **Restore** in the Supabase dashboard; daily SMS capture keeps it active. |
| Artha Trade: “Did you run supabase/trade-schema.sql?” | Run `supabase/trade-schema.sql` in the SQL editor. |
| Artha Trade: prices or the 24 h stats show “—” | Delta's public socket stopped serving its documented `v2/ticker` channel in 2026 (it answers “subscription forbidden”). This version streams `mark_price` (every ~2 s) and `ticker` (every ~5 s) instead, and fills funding, open interest and volume from REST. If your network blocks WebSockets the header says **Polling** and prices refresh every 4 s. |
| Artha Trade: *Autopilot offline* | Check `journalctl -u artha-trade -f` on the server; `TRADE_USER_ID` must equal the id on the Setup page. |
| Delta: `ip_not_whitelisted_for_api_key` | Whitelist the IP the worker prints at start-up for that API key (and use a reserved/static IP). |
| Delta: `Signature Mismatch` / `SignatureExpired` | The server clock must be accurate (`timedatectl set-ntp true`); signatures are valid for 5 seconds. |
| X: 401 / 429 | Re-copy the Bearer token / you hit the rate limit — the worker backs off automatically. |
| Live mode but no orders | The worker also needs `LIVE_TRADING=true` and Delta keys — Setup shows what's missing. |
| AI assistant says “Offline assistant” | Add `LLM_API_KEY` in Vercel and redeploy, and sign in (demo visitors need `AI_ALLOW_DEMO=true`). Offline answers still use your data. |
| News page: “runs as a Vercel function” | News comes from `/api/news`. A plain static server can't run it — use `npx vercel dev` locally, or deploy. |
| Android: “App blocked to protect your device” | Play Protect blocks browser-installed apps that read SMS in some regions, including India. Tap **More details → Install anyway** if offered; otherwise install from a computer with `adb install artha.apk`. |
| Android: *Restricted setting* instead of the SMS permission | **Settings → Apps → Artha → ⋮ → Allow restricted settings**, then allow SMS. |
| Android: SMS not recorded while the app is closed | On Xiaomi, Oppo, Vivo, Realme and OnePlus phones turn on **Autostart** and set **Battery** to *No restrictions* for Artha. |
| Deals: “… hasn’t approved this site yet” | Swiggy / Zomato only accept login redirects they’ve allowlisted. Apply as described in [section 4](#4-deals--the-lowest-final-price-across-apps), then set `SWIGGY_MCP_ENABLED` / `ZOMATO_MCP_ENABLED` and redeploy. Meanwhile share screenshots. |
| Deals: screenshot isn’t read | Needs `LLM_API_KEY` in Vercel. Use a screenshot that shows the item name and price (or the cart’s bill), or tap **Type it instead**. |
| Deals: “Refresh card offers” is missing | The refresh uses Gemini’s Google Search grounding, so `LLM_API_KEY` must be a Gemini key and `LLM_BASE_URL` must be unset or point at Gemini. |
| Deals: Swiggy logs you out of the app | Swiggy’s MCP and the Swiggy app can clash when used at the same time. Use one, then the other. |
| Deals: “Alerts aren’t set up on this site yet” | Run `supabase/deals-schema.sql` again (it adds the alerts, coupons and price-memory tables). |
| Deals: price alerts never fire | They’re checked once a day (03:00 IST) by the Vercel cron, which needs `CRON_SECRET`. Live checks need Swiggy connected; use **Check now** to test. For Telegram, set `TELEGRAM_BOT_TOKEN` and your chat ID. |
| Deals: “Deals saved you” stays empty | It needs the payment SMS: open the deal with **Open in app**, pay, and make sure SMS capture is on. Payments are matched within 3 hours and about ±15% of the price shown. |
| Deals: brand-SMS coupons don’t appear | Turn on **Settings → This phone → Save coupons from brand SMS** (Android app 1.2.0 or newer, SMS access allowed). Only messages from known brand senders that look like offers are saved. |
| Health: “Artha Health isn’t set up on this site yet” | Run `supabase/health-schema.sql` in the SQL editor (again is fine), then reload. |
| Split / Tax / Vault / Focus / Travel / Home: “isn’t set up on this site yet” | Run `supabase/life-schema.sql` once in Supabase → SQL Editor, then reload. |
| Health: no Connect button for Health Connect | It needs the Artha Android app 1.3+ on Android 14 or newer. On older phones import a Samsung Health CSV (Connections → Import a file). |
| Health: Samsung Health numbers don’t arrive | In Samsung Health → ⋮ → Settings → Health Connect, allow it to share; then open Artha Health in the app (it reads only while open) and tap **Sync now**. |
| Health: medicine reminders are late or missing | Allow notifications and **Alarms & reminders** for Artha (Android Settings → Apps → Artha) and set Battery to *No restrictions* on Xiaomi, Oppo, Vivo, Realme and OnePlus. |
| Health: meal photos / AI chef say “isn’t switched on” | Add `LLM_API_KEY` in Vercel and redeploy. The food search, planner and swaps work without it. |
| Health: Apple Shortcut gets 401 | Copy the private link again from Connections (it uses your Artha capture key; making a new link in Artha settings changes it). |
| Health: Telegram reminders never come | The 07:00 briefing runs on Vercel Cron (`CRON_SECRET`, `TELEGRAM_BOT_TOKEN`, your chat ID in Artha settings). Dose reminders need an outside scheduler calling `/api/health?cron=reminders` every 5–10 minutes. |
| Stocks: “isn't switched on for this site yet” | That broker's API keys aren't set in Vercel. Upload the holdings file instead, or add the keys ([section 3](#3-stocks--every-broker-in-one-place)) and redeploy. |
| Stocks: “linked to a different account” (Zerodha, Fyers) | Their individual developer apps only accept the account that created them (the broker says “The user is not enabled for the app”). Other people should upload their holdings file. |
| Broker login comes back to a 404 or an error | The redirect URL registered with the broker must be exactly `https://<your-site>/connect/`, with the trailing slash. |
| Stocks: prices look old | Prices come from Yahoo Finance and AMFI through `/api/quotes` and can be delayed or briefly rate-limited. Artha then shows the price from your last sync; tap **Refresh prices** later. |

## 13. Credits

Preact (MIT), htm (Apache-2.0), supabase-js (MIT), TradingView Lightweight Charts™ (Apache-2.0 — keep the TradingView attribution link on charts), QR Code Generator by Kazuhiko Arase (MIT), Material Symbols (Apache-2.0), Inter, Fraunces & JetBrains Mono (SIL OFL). Market data © Delta Exchange; stock prices from Yahoo Finance and mutual-fund NAVs from AMFI. Food composition from the Indian Food Composition Tables 2017 (ICMR-NIN) and USDA FoodData Central; barcode data from Open Food Facts (ODbL). Everything else in this repository is yours.
