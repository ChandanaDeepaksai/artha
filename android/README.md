# Artha for Android

A small native companion app for the Artha web app — plain Java, no third-party libraries, no
Gradle. It does five things:

1. **Wraps the web app** (`https://artha-worker.vercel.app` by default) in a full-screen WebView,
   so Artha feels like a normal phone app: launcher icon, back button, file import, notifications.
2. **Captures bank and card SMS automatically.** When a transaction alert arrives ("Rs.500 debited
   from A/c XX1234 … UPI Ref …"), the app checks it on the phone and, if it looks like a real
   transaction, posts it to *your own* Artha site, which records it and checks your budgets.
   A notification shows what was recorded (or warns you when a budget is nearly used up).
   **Optional, off by default:** coupon SMS from a fixed list of brands (Swiggy, Zomato, Amazon,
   Flipkart, …) and bank card offers, so Deals can keep and remind you of your personal coupons.
   See [Coupons from brand SMS (opt-in)](#coupons-from-brand-sms-opt-in).
3. **Receives shares for Deals.** Share a screenshot of a price, cart or offer (or a product link)
   from Swiggy, Zomato, Amazon, Flipkart, BookMyShow, Blinkit or any other app to **Artha Deals**,
   and the web app's Deals page gets it. See [Share to Artha (Deals)](#share-to-artha-deals).
4. **Artha Health on the phone.** On Android 14 and later, the Health page (`/health/`) can read
   your steps, distance, calories, heart rate, sleep, weight, body fat, water and workouts from
   **Health Connect** (where Samsung Health, Google Fit, Fitbit, Mi Fitness and others keep them),
   and the app shows **medicine, water, workout and weigh-in reminders** at the right time, even
   offline, with Taken / Snooze / Skip for medicines. See
   [Artha Health: Health Connect and reminders](#artha-health-health-connect-and-reminders).
5. **LinkedIn for Artha Jobs.** Optional, off by default: the notifications the LinkedIn app shows
   (job alerts, messages, application updates, invitations) also go to your own Artha, and a
   hiring post or screenshot can be shared to **Artha Jobs**. See
   [Artha Jobs: LinkedIn notifications and shares](#artha-jobs-linkedin-notifications-and-shares).

Package `app.artha.android` · version 1.4.0 (5) · minSdk 24 (Android 7.0) · targetSdk/compileSdk 35.

---

## Install on a phone

1. On the phone, open `https://<your-site>/downloads/artha.apk` and download it. To check the file,
   compare its SHA-256 with `https://<your-site>/downloads/artha.apk.sha256`.
2. Open the downloaded file. When Android asks, allow your browser to **install unknown apps**.
3. **Google Play Protect may warn about, or block, the install.** Apps installed from a browser that
   ask for SMS permissions are treated as high risk, and in some regions, including India, Play
   Protect's enhanced fraud protection blocks them. Your options:
   - If you see **More details → Install anyway**, tap it.
   - If the install is blocked, install from a computer instead: turn on USB debugging, then run
     `adb install artha.apk`. Play Protect's install-time block doesn't apply to adb installs.
4. Open Artha and sign in **with email and password**. Magic-link emails open in your browser, not
   in the app, so the app wouldn't see that session.
5. In the web app's settings, connect the Android app. The page calls `ArthaAndroid.connect(...)`,
   then Android asks for the **SMS** permissions, and on Android 13+ also **Notifications**.
6. **Android 15 and later:** apps installed from a browser or file manager can't get SMS
   permissions until you allow it. You may see "Restricted setting" instead of the permission
   dialog. To fix it, open **Settings → Apps → Artha**, tap **⋮** (top right), choose **Allow
   restricted settings**, then go to **Permissions → SMS → Allow**. When the permission is blocked,
   `requestSmsPermission()` opens this settings page for you.
7. **Xiaomi / Redmi / POCO, Oppo / Realme / OnePlus, Vivo:** in the app's settings, turn on
   **Autostart** and set **Battery** to *No restrictions*. Otherwise the system may not deliver SMS
   to Artha while it's closed. On MIUI/HyperOS, also allow the *Notification SMS* special
   permission so older messages can be imported. The same settings keep **reminders** on time.
8. **Artha Health (optional):** open the Health page (`/health/`) in the app and tap *Connect* to
   allow Health Connect data (Android 14+), and turn on phone reminders there. Updating from 1.2.0
   keeps everything: the APK is signed with the same key.
9. **LinkedIn notifications (optional):** open **Artha Jobs → Connections → Your Android phone** in
   the app and switch on *Read LinkedIn's notifications*. Android opens its notification access
   screen: switch on **Artha**. If the switch is grey or says "Restricted setting" (Android 13+,
   apps installed from a website), open **Settings → Apps → Artha**, tap **⋮**, choose **Allow
   restricted settings** and try again.

## What gets sent (privacy)

- **Only transaction-like SMS leave the phone.** `SmsFilter` runs on the device, and the app
  forwards a message only when it has
  - an amount (`Rs` / `Rs.` / `INR` / `₹` + number, a number + `Rs`/`INR`, or SBI's
    "debited by 250.0" form), **and**
  - a transaction keyword (debited, credited, spent, paid, UPI, NEFT, IMPS, card, A/c, refund, …),
    **and**
  - no OTP / verification-code wording. The "Never share your OTP" footer that many real alerts
    carry is ignored for this check.

  On top of that, the app never sends:
  - money requests ("has requested money", collect requests)
  - future or failed debits
  - loan or card promotions
  - offers, delivery updates and dues reminders, unless the text clearly reports a completed
    payment
  - messages from a phone number that have no masked account/card number and no reference number.
    Personal chats such as "I paid Rs 500 for the tickets" stay on the phone.
- **Brand coupon SMS leave the phone only if you turn on "coupons from brand SMS"** (off by
  default, and only while the app is connected; disconnecting turns it off again). Even then,
  `OfferFilter` forwards a message only when it comes from one of the listed brand or bank sender
  IDs (never from a phone number), looks like a coupon or discount, and isn't an OTP, a PIN, a
  receipt or delivery update, or a transaction alert. See
  [Coupons from brand SMS (opt-in)](#coupons-from-brand-sms-opt-in).
- Messages go **only to your own site**. The capture URL must be `https://` on the host the app
  was built for (`Config.SITE_HOST`), or it is rejected.
- The app is idle until you connect it. Disconnecting deletes the capture URL and any queued
  messages, and turns coupons from brand SMS off.
- Message text is never logged. Messages waiting to be retried are stored only in the app's private
  storage (at most 200), and app backup is turned off.
- **Shared screenshots and text go only to your own Artha site, and only when you share them.**
  The app never looks at your photos, screenshots or other apps on its own, and it has no storage
  permission: it can read only the item you shared, through the one-time permission Android grants
  with the share. The prepared image or text stays in the app's memory (never on disk, never
  logged) until the Artha page on `https://SITE_HOST` collects it with `takeShared()`, and it is
  dropped when you close the app. No other site can collect it.
- **Health data is read on the phone and handed only to your own Artha site.** Artha reads Health
  Connect only when the Health page asks (`readHealth`), only while the app is open, and only the
  types you allowed; it never writes to Health Connect and never reads in the background. The
  daily summaries go to the page (your site, `https://SITE_HOST`, which saves them to your own
  account); the app itself doesn't upload them anywhere, store them or log them.
- **Reminders stay on the phone and work offline.** The reminder list (titles such as medicine
  names, times, days) is kept in the app's private storage (backup off). Lock-screen notifications
  hide the details ("Medicine reminder"). The only reminder data that leaves the phone is a dose
  you mark **Taken** or **Skip**: `{kind:"dose", medId, date, time, status, at}` to your own site's
  `/api/health?token=…` (same capture key; only while connected), so it is logged even if you never
  open the app. Tokens are never logged.
- **LinkedIn notifications leave the phone only if you turn that on**, in Artha *and* in Android's
  notification access. Android's switch would let an app see every notification, so the code is
  strict about it: `LinkedInListener` checks the package name first and drops everything that isn't
  `com.linkedin.android` without reading it, and while the option is off it asks Android not to be
  connected at all. `LinkedInFilter` also keeps sign-in codes, password and security messages on
  the phone. The rest goes only to your own site, over the same connection as bank SMS.

## How capture works

```
SMS_RECEIVED ──▶ SmsReceiver (only the telephony stack can send this: BROADCAST_SMS)
                 │  join multipart parts per sender; skip everything if not connected
                 ▼
               SmsFilter.isLikelyTransaction(sender, body)  ──yes──▶ transaction
                 │ no
                 ▼
               OfferFilter.isOffer(optedIn, sender, body)   ──yes──▶ coupon (only if opted in)
                 │ no
                 ▼
               stays on the phone

               Forwarder (goAsync + background thread), one persisted queue for both kinds
                 transaction: POST https://SITE/api/ingest?token=…  {"text","sender","receivedStamp"}
                 coupon:      POST https://SITE/api/ingest?token=…  {"text","sender","receivedAt","kind":"offer"}
                 LinkedIn:    POST https://SITE/api/ingest?token=…  {"text","sender","receivedAt","kind":"linkedin"}
                              (from LinkedInListener; sender = the notification's title)
                 ├─ 2xx  → transaction: lastForwardAt / lastMessage / forwarded++,
                 │         notify if ok && !ignored && !duplicate
                 │         (channel "captures"; level warn|over → channel "alerts",
                 │          "Artha · Budget alert"); tapping opens #/transactions
                 │         coupon: notify "Coupon saved: <offer.title>" only when the reply has
                 │          offer.title (quiet channel "coupons"); tapping opens #/deals
                 ├─ 4xx  → drop; lastMessage = "Capture key rejected — open Artha to reconnect"
                 │         (for a coupon only on 401/403; other 4xx drop it quietly)
                 └─ offline / timeout / 5xx / 408 / 429 → keep in the persisted queue (max 200,
                        of which at most 50 coupons) and schedule QueueJobService (JobScheduler,
                        any network, exponential backoff). The queue is also flushed when Artha
                        is opened.
```

Each message is saved to the queue before it is sent and removed once the server answers, so a
message survives the process being killed mid-upload. Connect and read timeouts are 8 seconds.
When the queue is full, the oldest coupon is dropped first, so coupons never push transactions out.
A queued coupon is discarded unsent if you turn the option off before it goes out.

## Coupons from brand SMS (opt-in)

Off by default. The web app's **Settings → This phone** toggle calls
`ArthaAndroid.setOfferSms(true)`. It only turns on while the app is connected, and disconnecting
turns it off again, so reconnecting never resumes it on its own. The setting is saved in the app's
private settings, and `getInfo().offerSms` reports it.

When it's on, `SmsReceiver` first gives every message to `SmsFilter` as before (transaction alerts
are forwarded exactly as without this option). A message that isn't a transaction is forwarded as
a coupon only when `OfferFilter` accepts all of this:

1. **Brand sender.** The sender's DLT header, the part after the 2-letter prefix (`VM-SWIGGY`,
   `JD-ZOMATO-P`; the `-P`/`-S`/`-T`/`-G` suffix is ignored), or a plain header (`SWIGGY`),
   case-insensitive, is one of:

   | Platform | Headers |
   |---|---|
   | Swiggy · Instamart | `SWIGGY` · `INSTMT` |
   | Zomato · District · EatSure | `ZOMATO` · `DSTRCT` · `EATSUR` |
   | Blinkit · Zepto · BigBasket | `BLINKT`, `BLNKIT` · `ZEPTON`, `ZEPTO` · `BIGBKT`, `BBASKT` |
   | Amazon · Flipkart · Myntra | `AMAZON`, `AMAZIN`, `AMZNIN` · `FLPKRT`, `FLIPKT` · `MYNTRA` |
   | BookMyShow · magicpin | `BMSHOW`, `BKMYSH` · `MAGICP` |
   | Uber · Ola · Rapido | `UBERIN`, `UBER` · `OLACAB` · `RAPIDO` |
   | PharmEasy · Tata 1mg · Apollo 24/7 · Netmeds | `PHRMEZ`, `PHMESY` · `TATA1M`, `ONEMGT` · `APOLLO` · `NETMED` |
   | Banks and cards | `HDFCBK`, `ICICIB`, `SBICRD`, `SBIINB`, `AXISBK`, `KOTAKB`, `IDFCFB`, `INDUSB`, `YESBNK`, `RBLBNK`, `HSBCIN`, `SCBANK`, `AMEXIN`, `ONECRD` |

   Phone numbers and numeric promotional headers never match, so personal messages are never
   forwarded.
2. **Looks like a coupon.** A % or ₹ discount or cashback ("60% off", "₹125 OFF", "Rs.75
   cashback", "save 25%", "cashback up to ₹50", "flat ₹150", "100 off"), or coupon wording
   ("coupon", "voucher", "promo code", "use code TRYNEW", "code: FIRST100"). A purely numeric code,
   such as "use code 4821", doesn't count.
3. **No OTP / verification / PIN / password wording.** The "never share your OTP" safety footer is
   ignored, as for transactions.
4. **Not a receipt or status update.** Receipts, invoices, "your order … delivered / confirmed /
   cancelled", order numbers, "out for delivery" and delivery-partner messages stay on the phone,
   even if they mention a discount.
5. **Not a transaction alert.** Those are left to `SmsFilter` (for example "Cashback of Rs.50
   credited to your A/c XX1234" is a transaction, not a coupon).

The server (`api/ingest.js`, `kind: "offer"`) parses the coupon, saves it and replies
`{ok:true, offer:{title, code, validUntil, platform}}` or `{ok:true, ignored:true}`. Only a reply
with `offer.title` shows a notification, "Coupon saved: <title> · code <code>", on the quiet
**Saved coupons** channel, and only if Artha's notifications are on. Tapping it opens `#/deals`.
Coupons never change the transaction status fields in `getInfo()` (`lastForwardAt`, `lastMessage`,
`forwarded`); queued ones count in `pending`.

## Artha Jobs: LinkedIn notifications and shares

**Notifications (opt-in).** LinkedIn has no way for an app to read a member's notifications, so
Artha reads the ones Android already shows you. The web app's **Artha Jobs → Connections → Your
Android phone** switch calls `ArthaAndroid.setLinkedInAlerts(true)`, then
`openNotificationAccess()`, which opens Android's own switch for Artha (Android 11+) or the list of
apps with notification access.

`LinkedInListener` (a `NotificationListenerService`) then, for each notification:

1. drops it unless it comes from `com.linkedin.android`, the option is on and the app is connected;
2. drops group summaries, ongoing ones and foreground-service ones;
3. takes the title and the longest text it carries (the last chat message, the expanded text or the
   line), at most 300 + 4,000 characters;
4. asks `LinkedInFilter` (pure Java, unit-tested): sign-in codes, password and account-security
   messages, upload progress, "you have 3 new notifications" and the same notification posted again
   within six hours stay on the phone;
5. gives the rest to `Forwarder` as `kind: "linkedin"`: the same persisted queue, retry and
   capture key as bank SMS. A queued one is discarded unsent if you turn the option off first.

The server (`api/ingest.js` → `api/_lib/jobs-server.js`) works out what it is (job alert, recruiter
message, application viewed, interview, rejection, …), adds jobs and updates applications.
Disconnecting the app turns the option off again, so reconnecting never resumes it by itself.
Artha never opens, clicks, answers or dismisses a notification.

**Share → Artha Jobs.** A second entry in the share sheet (`.ShareToJobs`, an alias of
`MainActivity`) takes one image or text, exactly like *Artha Deals* below, and opens
`SITE_URL/jobs/#/jobs?shared=1`. The page collects it with `takeShared()` and reads the job from it.

**Saving files.** A WebView can't save `blob:` downloads, so the Jobs page hands tailored resumes,
letters, calendar files and exports to `saveFile(name, mime, base64)`: at most 8 MB, only the types
in `ShareRules.downloadType` (PDF, Word, calendar, CSV, JSON, zip), written to **Downloads**
through MediaStore, which needs no storage permission on Android 10 and later. Below
Android 10 a message asks you to use the phone's browser.

## Share to Artha (Deals)

Artha shows up in Android's share sheet as **Artha Deals**. Share a screenshot of a price, cart or
offer, or a product link, from any app, and the web app's Deals page receives it.

What `MainActivity` accepts (no extra permissions):

| Intent | Type | What is kept |
|---|---|---|
| `ACTION_SEND` | `image/*` | the image (`EXTRA_STREAM`, or the share's `ClipData`); if no image can be read, the text instead |
| `ACTION_SEND` | `text/plain` | `EXTRA_TEXT`, trimmed, at most 20,000 characters, and `EXTRA_SUBJECT` (at most 1,000) |
| `ACTION_SEND_MULTIPLE` | `image/*` | the first image only |

An image shared with a caption keeps only the image. How a shared image is prepared
(`ShareInbox`, on a background thread):

1. It is read through the temporary URI permission that comes with the share. Only `content://`
   URIs are read: never `file://`, never Artha's own authorities, and never the SMS/MMS providers
   (Artha holds READ_SMS, so another app could otherwise use Artha to read MMS pictures).
2. `BitmapFactory` decodes it with an `inSampleSize` that keeps memory bounded. JPEGs are sampled
   to just above 1600 px. Other formats, such as PNG screenshots, are decoded at full size up to 8
   megapixels, because sampling them skips pixels and blurs small text.
3. The EXIF orientation of JPEG, HEIF and WebP photos is applied. PNG screenshots are always
   upright.
4. It is scaled down in filtered halving steps until the long side is at most **1600 px**, drawn
   over white (JPEG has no transparency) and encoded as **JPEG, quality 80**. Very tall scroll
   captures therefore come out narrow.
5. If the JPEG is larger than **3 MB**, the share is dropped with the toast "That image is too large
   to share. Try a smaller screenshot." An image that can't be read or decoded shows "Couldn't open
   that image", and a share with neither an image nor text shows "There was nothing to share".

The prepared share is kept **in memory only**, never on disk, and there is **at most one**: a new
share replaces the previous one, even one that is still being prepared. The page collects it with
`ArthaAndroid.takeShared()`, which also clears it. A share that nobody collected is dropped when the
app closes (Back on the last page).

Where the share lands. Each ready share gets exactly one nudge, so the page collects it once:

- **Artha wasn't running (cold start):** the app opens `SITE_URL/#/deals?shared=1` instead of the
  normal start page. Text is ready before the page loads. An image is prepared while the page
  loads; if it is ready only after the Deals page opened, `takeShared()` returns `""` at first and
  the page gets `{type:"shared"}` when the image is ready.
- **Artha was already open:** Android brings the running app to the front (`launchMode="singleTask"`,
  so the share arrives in `onNewIntent`). While an image is prepared, the thin progress bar at the
  top shows. When the share is ready:
  - if the web app is on its `#/deals` route (`#/deals`, `#/deals?c=…` and so on), the page gets
    `{type:"shared"}`;
  - otherwise the app takes it to `#/deals?shared=1`, with no event: in place
    (`location.hash = "#/deals?shared=1"`) when the web app's page is showing, or by loading
    `SITE_URL/#/deals?shared=1` from the error screen, a broker page, or another page of the site
    such as `/trade/`.

  If the share fails, the app shows the toast and stays where it was.
- Reopening Artha from Recents never replays an old share (`FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`),
  and neither does Android restoring the app after it was killed in the background.

What the page should do: call `takeShared()` when the Deals page opens with `?shared=…` and on every
`shared` event. Each share is returned once, so a `""` can simply mean another call already got it.
On a cold start, `""` can also mean the image is still being prepared: show the normal Deals screen
and wait for the `shared` event rather than reporting that nothing arrived.

```js
const raw = window.ArthaAndroid?.takeShared?.() || '';
const share = raw ? JSON.parse(raw) : null; // {kind:"image", dataUrl, mime, name} | {kind:"text", text, subject}
```

The site's CSP allows `data:` images (`img-src … data:`), so `dataUrl` can go straight into an
`<img>`. `connect-src` doesn't allow `data:`, so `fetch(dataUrl)` is blocked; decode the base64 with
`atob()` if you need a `Blob`.

## Artha Health: Health Connect and reminders

The Health app (`SITE_URL/health/`, opened from Artha like `/trade/`) uses the same bridge. Two
parts live on the phone: reading **Health Connect** and showing **reminders**.

### Health Connect (Android 14+)

Health Connect is the phone's shared health store: Samsung Health, Google Fit, Fitbit, Mi Fitness,
smart scales and others sync into it. Artha uses the **framework API** that is part of Android 14
and later (`android.health.connect.HealthConnectManager`), not the Jetpack library (no Gradle).

- **Below Android 14** `healthInfo()` says `{"available":false,"reason":"sdk"}` and `readHealth`
  answers `error:"sdk"`; the web app offers a Samsung Health CSV import or manual entry instead.
  `reason:"unavailable"` means Android 14+ without Health Connect (rare: no system service or
  permissions defined, e.g. some work profiles).
- **Asking for access.** `requestHealth()` makes a normal runtime-permission request
  (`Activity.requestPermissions`) for the `android.permission.health.READ_*` permissions that are
  still missing; on Android 14+ the system hands health permissions to Health Connect's own
  permission screen (the user picks data types there). Health permissions are never mixed with
  other permissions in one request. Health Connect stops showing that screen after the user
  declines twice, so after two refusals in a row — or when a refusal comes back within 0.6 s,
  meaning no screen was shown — the app opens Health Connect's page for Artha instead
  (`android.health.connect.action.MANAGE_HEALTH_PERMISSIONS` with `EXTRA_PACKAGE_NAME`, falling
  back to Health Connect's home and then the app's system settings). `openHealthSettings()` opens
  that page directly. Either way a `health-permission` event follows when you come back; it is also
  emitted on resume whenever the granted set changed.
- **Privacy rationale screen (required).** Health Connect only lets an app ask for health
  permissions when it declares a rationale screen: `HealthPrivacyActivity`, reached through an
  `<activity-alias>` for `android.intent.action.VIEW_PERMISSION_USAGE` +
  `android.intent.category.HEALTH_PERMISSIONS`, guarded by
  `android.permission.START_VIEW_PERMISSION_USAGE` (only the system holds it). It's the "privacy
  policy" link in Health Connect's screens: a short native page saying what is read, that it goes
  only to your own site, and how to turn it off.
- **Permissions** (all read-only; Artha never writes to Health Connect):

  | Type (`granted`/`missing`) | Permission | Used for |
  |---|---|---|
  | `steps` | `READ_STEPS` | daily steps |
  | `distance` | `READ_DISTANCE` | daily distance (km) |
  | `activeCalories` | `READ_ACTIVE_CALORIES_BURNED` | daily active kcal, workout kcal |
  | `totalCalories` | `READ_TOTAL_CALORIES_BURNED` | daily total kcal |
  | `basalMetabolicRate` | `READ_BASAL_METABOLIC_RATE` | Health Connect's total-kcal figure includes basal calories and needs this; without it the app sums the apps' total-calorie records itself |
  | `heartRate` | `READ_HEART_RATE` | daily average heart rate |
  | `restingHeartRate` | `READ_RESTING_HEART_RATE` | resting heart rate |
  | `sleep` | `READ_SLEEP` | minutes asleep, bed/wake time |
  | `weight` | `READ_WEIGHT` | weight (latest of the day) |
  | `bodyFat` | `READ_BODY_FAT` | body fat % (latest of the day) |
  | `hydration` | `READ_HYDRATION` | water (ml) |
  | `exercise` | `READ_EXERCISE` | workouts (type, time, title) |
  | — (`history`) | `READ_HEALTH_DATA_HISTORY` | data older than 30 days (Android 15+, or 14 with a Health Connect update; requested only where the device defines it) |

  Without the history permission Health Connect returns data from at most 30 days before the
  first grant, so `readHealth(days)` is capped at 30 days (365 with it).
- **Foreground only.** Reads happen only when the page calls `readHealth()` while Artha is
  visible (Health Connect refuses background reads without another permission Artha doesn't ask
  for); otherwise the answer is `error:"background"`. Reads run one at a time on a background
  thread.
- **What a read does** (`HealthConnect` + the pure, unit-tested `HealthDays`), for each local day
  of the **device time zone** from `today − (days − 1)` to today:
  - steps, distance, active kcal, total kcal, average heart rate, resting heart rate and water use
    Health Connect's **aggregation per day** (local midnight to midnight; today until now), which
    removes duplicates when several apps record the same thing (by the user's app priority);
  - sleep sessions are read as records and counted on the **wake-up date** (local date of the
    end). Minutes asleep come from the stages (light, deep, REM, "sleeping"; awake excluded) or the
    whole session without stages. Overlapping sessions from two apps count once (the one with stage
    data wins, then the longer); separate sessions ending the same day (naps) add up;
    `sleepStart`/`sleepEnd` are those of the longest. Sessions over 24 h are ignored;
  - weight and body fat: the **latest** reading of each day;
  - workouts: sessions by local start date (at most 20 a day). The same workout recorded by two
    apps (same type, overlapping by half or more) is kept once. `kcal` is the active calories (else
    total) during the session, for the 40 most recent workouts.

### Reminders

`setReminders(json)` replaces the phone's reminder list (`"[]"` turns them off). The web app sends
it after a medicine or the reminder settings change (`reminderSchedule()` in
`public/health/js/core/meds.js`). Items:

```js
{ id: 'med:<id>' | 'water' | 'workout' | 'weigh' | …,  // unique; the first of a duplicate id wins
  kind: 'med' | 'water' | 'workout' | 'weigh',
  title: 'Metformin 500 mg', body: 'After food',        // ≤ 100 / ≤ 300 chars; empty title = a default
  times: ['08:00', '21:00'],                            // 'HH:MM' (also 'H:MM', 'HH:MM:SS'); at most 48
  days: [0, 1, 2, 3, 4, 5, 6],                          // 0 = Sunday; missing or [] = every day
  start: '2026-11-01', end: '2026-12-31',               // optional, inclusive, 'YYYY-MM-DD'
  medId: '<id>',                                        // optional for meds; else id without 'med:'
  every: 120, from: '09:00', to: '21:00' }              // optional water series, added to times
```

Invalid items are skipped (`skipped` in the reply), at most 100 are kept, and the input must be a
JSON array (otherwise `{ok:false, error:"invalid"}` and nothing changes). The list is validated
(`ReminderMath`, unit-tested) and kept in the app's private storage, so **reminders work offline
and with the page closed**. Times are in the **device time zone** (travel moves them with you).

- **Alarm strategy.** One exact alarm (`AlarmManager.setExactAndAllowWhileIdle`, `RTC_WAKEUP`, so it
  fires in Doze) for the earliest upcoming occurrence of any reminder or snooze. When it fires, the
  app shows every occurrence due since the previous alarm — at most an hour late (after the phone
  was off, for example; older ones are skipped) and at most 20 at once — then arms the next one.
  It is re-armed on boot (`BOOT_COMPLETED`), app update (`MY_PACKAGE_REPLACED`), clock and
  time-zone changes (`TIME_SET`, `TIMEZONE_CHANGED`), exact-alarm permission changes, every
  `setReminders` and whenever the app opens (a force-stop drops alarms). A new list never fires
  reminders that are already past. `USE_EXACT_ALARM` gives exact alarms on Android 13+;
  Android 12/12L use `SCHEDULE_EXACT_ALARM` (`maxSdkVersion` 32); if that was revoked, an inexact
  `setAndAllowWhileIdle` is used and `reminderInfo().exact` is false.
- **Notifications.** Medicines use the **Medicines** channel (high importance) with **Taken**,
  **Snooze 10 min** and **Skip**, one notification per dose ("Dose at 08:00 · After food"). Water,
  workout and weigh-in use **Health reminders** (default importance); a new one replaces the
  previous one of the same reminder. On the lock screen only "Medicine reminder" / "Health
  reminder" shows. Nothing is posted while notifications are off for Artha (POST_NOTIFICATIONS on
  Android 13+, or the system toggle); the alarm still runs, so they resume once allowed. The first
  time a non-empty list is set on Android 13+, the app asks for the notification permission once
  (the usual `permission` event follows). The channels are created when reminders are first set.
- **Tapping** opens the Health app: `SITE_URL/health/#/meds` for medicines, `#/train` for a
  workout, `#/body` for a weigh-in and `#/` for water — in place if the Health app is showing.
- **Actions.** Taken / Skip / Snooze clear the notification and add an item to a queue (at most 100,
  persisted) that the page reads with `takeReminderEvents()`; while Artha is open the page also gets
  `{type:"reminder-action", …same fields}` right away (still queued: log doses idempotently by
  `(id or medId, date, time)`). Snooze shows the same dose again 10 minutes later. **Taken** and
  **Skip** of a medicine are also sent to your site, so the dose is logged even if you never open
  the app: `POST https://SITE_HOST/api/health?token=<capture key>` with
  `{"kind":"dose","medId","date","time","status":"taken"|"skipped","at"}`. The URL is derived from
  the connected capture URL (same key; nothing is sent when not connected, and disconnecting drops
  queued reports). It uses the same retry pattern as SMS capture: a persisted queue (at most 100,
  one entry per dose), JobScheduler retry on offline / 5xx / 408 / 429, other 4xx dropped.

## JavaScript bridge (`window.ArthaAndroid`)

The web app talks to the phone through this bridge. **The names below are a fixed contract** — the
web app depends on them.

`webView.addJavascriptInterface(new Bridge(...), "ArthaAndroid")`. Every method first checks that
the WebView's current top-level page is `https://` + `Config.SITE_HOST` (any page of the site,
including `/health/` and `/jobs/`). If not, it does nothing; `getInfo()`, `healthInfo()`,
`linkedInInfo()`, `setReminders()` and `reminderInfo()` return `"{}"`, `takeShared()` returns `""` and
`takeReminderEvents()` returns `"[]"`.

| Method | Behaviour |
|---|---|
| `String getInfo()` | Returns a JSON string: `{"app":"artha-android","version":"1.4.0","versionCode":5,"sdk":<Build.VERSION.SDK_INT>,"device":"<manufacturer model>","connected":<bool>,"endpointId":"<last 6 chars of the capture token or empty>","sms":{"receive":<bool>,"read":<bool>},"notifications":<bool: system allows them AND enabled in the app>,"lastForwardAt":<epoch ms or 0>,"lastMessage":"<last server reply or empty>","forwarded":<int>,"pending":<int queued>,"offerSms":<bool: coupons from brand SMS are on (opted in AND connected)>,"linkedIn":<bool: LinkedIn notifications are on, allowed in Android AND connected>,"health":{"available":<bool: Health Connect usable>},"reminders":{"count":<int>}}` |
| `void connect(String endpointUrl)` | `endpointUrl` is the full capture URL, e.g. `https://site/api/ingest?token=<hex>`. It must be https with host == `SITE_HOST`; otherwise it is ignored. Saves it and emits `{type:"connected", endpointId}`. If RECEIVE_SMS + READ_SMS aren't granted, it requests them (plus POST_NOTIFICATIONS on API 33+) and emits `{type:"permission", …}` when the result arrives. If they are already granted, it emits `permission` right away. |
| `void disconnect()` | Clears the saved endpoint, the pending queue and queued dose reports (and cancels the retry job), turns coupons from brand SMS and LinkedIn notifications off, then emits `{type:"disconnected"}`. Phone reminders keep working. |
| `void requestSmsPermission()` | If an SMS permission is permanently denied (asked before and `shouldShowRequestPermissionRationale` is now false) or blocked as a restricted setting, opens the app's system settings page (`Settings.ACTION_APPLICATION_DETAILS_SETTINGS`). Otherwise asks again. Emits `permission` after the result, or when you come back from Settings. |
| `void readSmsHistory(int days)` | Runs in the background and needs READ_SMS; without it, emits `{type:"sms-history", error:"permission"}`. Reads `content://sms/inbox` newer than now − days, newest first (`days` clamped to 1..365, at most 2000 rows read), keeps only messages that pass `SmsFilter`, and emits `{type:"sms-history", items:[{"text","sender","date"}]}`. If the query fails for another reason: `{type:"sms-history", error:"failed"}`. |
| `void setNotifications(boolean on)` | Saves the in-app preference (requests POST_NOTIFICATIONS on 13+ if needed) and emits `permission`. |
| `void openAppSettings()` | Opens the app's details page in system settings. When you come back, a `permission` event is emitted. |
| `String takeShared()` | Deals and Jobs share target. Returns the one pending share as a JSON string and clears it: `{"kind":"image","dataUrl":"data:image/jpeg;base64,…","mime":"image/jpeg","name":"<shared file name, as .jpg>"}` or `{"kind":"text","text":"<at most 20,000 chars>","subject":"<EXTRA_SUBJECT or empty>"}`. Returns `""` when nothing is waiting (for example, it was already taken) or an image is still being prepared. See [Share to Artha (Deals)](#share-to-artha-deals). |
| `void setOfferSms(boolean on)` | Coupons from brand SMS (opt-in, off by default). Saves the choice and emits `{type:"offerSms", on:<bool>}` with the resulting state. Turning it on only works while connected: when not connected, it stays off and the event says `on:false`. See [Coupons from brand SMS (opt-in)](#coupons-from-brand-sms-opt-in). |
| `String healthInfo()` | Health Connect status: `{"available":<bool>,"reason":"sdk"\|"unavailable" (only when not available),"sdk":<int>,"granted":[<type>],"missing":[<type>],"history":<bool: READ_HEALTH_DATA_HISTORY granted>,"historySupported":<bool: this device has that permission>}`. Types: `steps`, `distance`, `activeCalories`, `totalCalories`, `basalMetabolicRate`, `heartRate`, `restingHeartRate`, `sleep`, `weight`, `bodyFat`, `hydration`, `exercise`. See [Health Connect](#health-connect-android-14). |
| `void requestHealth()` | Asks for the missing Health Connect read permissions (Health Connect's own screen), or opens Health Connect's page for Artha once it stopped asking. Emits `{type:"health-permission", …healthInfo fields}` after the result or on return. Below Android 14 / without Health Connect it emits the event right away (`available:false`). |
| `void readHealth(int days)` | Runs in the background and emits `{type:"health-data", from, to, tz, source:"health_connect", days:[…], error?, failed?}` — see below. `days` is clamped to 1..30 (1..365 with the history permission). |
| `void openHealthSettings()` | Opens Health Connect's permission page for Artha (fallbacks: Health Connect home, app settings). Emits `health-permission` when you come back. |
| `String setReminders(String json)` | Replaces the phone reminders (see [Reminders](#reminders)). Returns `{"ok":true,"count":<kept>,"skipped":<dropped>}` or `{"ok":false,"error":"invalid"}`. Schedules the next exact alarm right away. |
| `String reminderInfo()` | `{"exact":<bool: exact alarms allowed>,"notifications":<bool: Artha may post notifications>,"channels":{"meds":<bool>,"health":<bool>} (false = that channel is switched off in system settings),"count":<int>,"next":"<ISO time of the next alarm, e.g. 2026-11-30T21:00:00+05:30>"\|null}` |
| `String takeReminderEvents()` | Returns and clears the queued notification actions (oldest first, at most 100): `[{"id":"med:abc","kind":"med","date":"2026-11-30","time":"08:00","action":"taken"\|"skipped"\|"snoozed","at":"2026-11-30T08:02:15+05:30","medId":"abc" (meds only)}]`. `"[]"` when empty. |
| `String linkedInInfo()` | `{"on":<bool: switched on in Artha AND connected>,"access":<bool: allowed in Android's notification access>,"connected":<bool>}`. |
| `void setLinkedInAlerts(boolean on)` | LinkedIn notifications for Artha Jobs (opt-in, off by default). Turning it on only works while connected. Emits `{type:"linkedIn", on, access, connected}` with the result. |
| `void openNotificationAccess()` | Opens Android's notification access switch for Artha (Android 11+) or the list of apps. Emits `linkedIn` when you come back. |
| `void saveFile(String name, String mime, String base64)` | Saves a file made by the page into Downloads (Android 10+, at most 8 MB, a fixed list of types) and shows a short message. See [Artha Jobs](#artha-jobs-linkedin-notifications-and-shares). |

**Events from the phone to the page** are delivered on the UI thread, and only while a page on the
site host is showing:

```js
window.dispatchEvent(new CustomEvent('artha-android', { detail: <json> }));
// detail.type: "connected" | "disconnected" | "permission" | "sms-history" | "shared" | "offerSms"
//            | "health-permission" | "health-data" | "reminder-action" | "linkedIn"
// permission: { type:"permission", sms:{receive:bool, read:bool}, notifications:bool }
// shared:     { type:"shared" }   a share is ready and #/deals (or /jobs/) is showing: call takeShared()
// offerSms:   { type:"offerSms", on:bool }   after setOfferSms(), with the resulting state
// linkedIn:   { type:"linkedIn", on:bool, access:bool, connected:bool }   after setLinkedInAlerts() or Settings
// health-permission: { type:"health-permission", available, reason?, sdk, granted, missing, history, historySupported }
// reminder-action:   { type:"reminder-action", id, kind, date, time, action, at, medId? }  (also queued)
```

`health-data` (one per `readHealth` call; days run oldest to newest and every day is present,
values `null` when there is no data; times are ISO-8601 with the device offset):

```json
{ "type": "health-data", "from": "2026-11-24", "to": "2026-11-30", "tz": "Asia/Kolkata",
  "source": "health_connect",
  "days": [ { "date": "2026-11-30", "steps": 8421, "distanceKm": 6.12, "activeKcal": 412,
              "totalKcal": 2216, "restingHr": 61, "avgHr": 78, "sleepMin": 440,
              "sleepStart": "2026-11-29T23:00:00+05:30", "sleepEnd": "2026-11-30T06:20:00+05:30",
              "weightKg": 72.9, "bodyFat": 21.5, "hydrationMl": 1750,
              "exercises": [ { "id": "<Health Connect record id>", "start": "2026-11-30T18:05:00+05:30",
                               "end": "2026-11-30T18:55:00+05:30", "type": "strength_training",
                               "title": "Push day", "kcal": 310 } ] } ],
  "failed": ["sleep"] }
```

- `error` (then `days` is `[]`): `"sdk"` (below Android 14), `"unavailable"`, `"permission"`
  (nothing allowed, or access was refused), `"background"` (Artha wasn't visible), `"rate-limit"`
  (Health Connect's read quota), `"busy"`, `"timeout"` or `"failed"`.
- `failed` (only when the rest was read): parts that couldn't be read — `"totals"`,
  `"totalCalories"`, `"sleep"`, `"weight"`, `"bodyFat"`, `"exercise"`.
- `exercises[].type` is Health Connect's exercise type in snake_case (`running`, `walking`,
  `strength_training`, `weightlifting`, `yoga`, `biking`, `hiit`, `swimming_pool`, …; `other` for
  unknown values). `title` and `kcal` may be `null`. Call `readHealth(7)` for a routine refresh;
  every day costs Health Connect calls (its read quota is per app).

The JSON is always built with `org.json.JSONObject`, never by joining strings. A `permission`
event is also emitted when the activity resumes and the permission state has changed (for example,
you changed it in Settings); `health-permission` likewise when the Health Connect grants changed.

### Stock-broker logins inside the app

Links to other hosts normally open in the external browser. The exception is the hosts in
`MainActivity.ALLOWED_INAPP_HOSTS` and their subdomains: kite.zerodha.com, kite.trade, zerodha.com,
api/login.upstox.com, upstox.com, api-t1/api/login.fyers.in, fyers.in, smartapi.angelbroking.com,
smartapi.angelone.in, angelone.in, angelbroking.com, dhan.co, web.dhan.co and auth.dhan.co. These
load **in the same WebView**, so a "connect your broker" round trip comes back to the app. To allow
another broker, add its host to that list.

These pages never get the bridge. Before the WebView loads one of them, the app removes
`window.ArthaAndroid`, and it adds it back only when the site is about to load again. On top of
that, every bridge call re-checks the WebView's top-level URL on the UI thread, and refuses if the
check can't complete in time. As a safety net, if page script uses `history.back()` or
`history.forward()` to jump between the site and a broker page, the app fixes the bridge and
reloads that page.

`localStorage` and `sessionStorage` survive the round trip: it's the same WebView, so to the page
it's the same tab. One exception: if Android kills the app while you are on the broker page (for
example while you switch to an authenticator app), the WebView starts fresh and `sessionStorage`
is lost. `localStorage` always survives. Keep anything the callback needs (such as an OAuth
`state`) in `localStorage`.

### Other WebView behaviour

- JavaScript and DOM storage are on (the Supabase session lives in `localStorage`).
  `setSupportMultipleWindows(false)`, file access is off, and mixed content is blocked. The user
  agent gets ` ArthaAndroid/1.4.0` appended.
- `tel:` opens the dialer (`ACTION_DIAL`) and `mailto:` / `sms:` use `ACTION_SENDTO`.
- `intent:` links can only open BROWSABLE activities of other apps: component, selector and flags
  are stripped, and `browser_fallback_url` is used when no app can handle the link. Other schemes
  such as `upi:` are handed to Android. `javascript:`, `file:` and `content:` navigations are
  blocked.
- File inputs (CSV / XML / JSON import) open the system file picker (`ACTION_GET_CONTENT`, any
  type).
- `http(s)` downloads go through `DownloadManager`. `blob:` downloads (backup exports) show the
  toast "Export is available on the website"; the Jobs page uses `saveFile` instead.
- Offline or load errors show a native "Can't reach Artha / You're offline" screen with a
  **Try again** button. If the WebView's renderer process dies, the app replaces the WebView
  instead of crashing.
- Back goes back through the WebView history (skipping finished broker-login pages) and closes the
  app when there is nowhere to go back to.
- Tapping a notification opens the app at `#/transactions` (a "Coupon saved" note opens `#/deals`).
  This uses the `open` extra, which only accepts hash routes. Hash routes (from notifications and
  shares) are applied in place when the web app's own page (`SITE_URL/`) is showing. From the error
  screen, a broker page or another page of the site such as `/trade/` or `/connect/`, the app loads
  `SITE_URL/#/<route>` instead.
- Reminder notifications open the **Health app** instead: they add the `page` extra, and the only
  page accepted is `health` (`SITE_URL/health/`; any other value is ignored), so an intent can only
  ever open the site's own pages. The route (`#/meds`, `#/train`, `#/body`, `#/`) is applied in place
  when the Health app is showing, otherwise `SITE_URL/health/#/<route>` is loaded.
- Reopening Artha from Recents restores the page you were on rather than replaying the
  notification that first opened it.
- Edge-to-edge (enforced at targetSdk 35): the status bar, navigation bar, display cutout and
  keyboard (IME) sizes are applied as padding on the WebView's container, so nothing sits under the
  bars and the keyboard never covers an input. The theme is light: `#F6F5F1` behind dark
  status-bar and navigation-bar icons, with brand `#0E5A4A` accents.

## Build

Requirements: a JDK 11 or newer (`javac`, `java`, `jar`, `keytool`), plus `curl`, `unzip` and
`zip`. You don't need Android Studio or Gradle.

```bash
cd android
./build.sh https://your-site.vercel.app      # default: https://artha-worker.vercel.app
```

`build.sh`:

1. On first run, downloads `platforms/android-35` (android.jar) and `build-tools/36.1.0`
   (aapt2, d8, zipalign, apksigner) from dl.google.com into `$ANDROID_SDK`
   (default `~/android-sdk-artha`) and verifies their SHA-1 checksums.
2. Builds and runs `test/SmsFilterTest.java`, `test/OfferFilterTest.java`,
   `test/ShareRulesTest.java`, `test/ReminderMathTest.java`, `test/HealthDaysTest.java` and
   `test/LinkedInFilterTest.java` on the JVM. The build stops if any check fails.
3. Writes `build/gen/app/artha/android/Config.java` with `SITE_URL`, `SITE_HOST` and the version.
4. `aapt2 compile` + `aapt2 link` (manifest, resources, `R.java`).
5. `javac --release 11 -classpath android.jar`, then `d8 --min-api 24` → `classes.dex`.
6. Zips `classes.dex` into the APK, runs `zipalign -p 4`, then signs with `apksigner` (v2 + v3;
   apksigner leaves out v1 because minSdk is 24).
7. Writes `../public/downloads/artha.apk` and `../public/downloads/artha.apk.sha256`.

**Signing key.** The first build creates `signing/artha-release.jks` (PKCS12, alias `artha`,
RSA 2048) with a random password. The password is stored in `signing/README.txt`; the build can
also read it from the `ARTHA_KS_PASS` environment variable. `signing/` and `build/` are
git-ignored. **Back up `signing/`:** every update must be signed with the same key, otherwise
Android refuses to install it over the old version.

Check the result:

```bash
B=~/android-sdk-artha/build-tools/36.1.0
$B/aapt2 dump badging ../public/downloads/artha.apk
$B/aapt2 dump xmltree --file AndroidManifest.xml ../public/downloads/artha.apk
$B/apksigner verify --verbose --print-certs ../public/downloads/artha.apk
```

Install on a device connected over USB: `adb install -r ../public/downloads/artha.apk`.

## Tests

```bash
S=src/app/artha/android
javac --release 11 -d build/test $S/SmsFilter.java $S/OfferFilter.java $S/ShareRules.java \
  $S/MiniJson.java $S/CivilTime.java $S/ReminderMath.java $S/HealthDays.java $S/LinkedInFilter.java \
  test/SmsFilterTest.java test/OfferFilterTest.java test/ShareRulesTest.java \
  test/ReminderMathTest.java test/HealthDaysTest.java test/LinkedInFilterTest.java
java -cp build/test SmsFilterTest      # exit status 1 on any failure
java -cp build/test OfferFilterTest    # exit status 1 on any failure
java -cp build/test ShareRulesTest     # exit status 1 on any failure
java -cp build/test ReminderMathTest   # exit status 1 on any failure
java -cp build/test HealthDaysTest     # exit status 1 on any failure
java -cp build/test LinkedInFilterTest # exit status 1 on any failure
```

The tests run 26 real-world-style alerts that must be forwarded: HDFC, ICICI, SBI, Axis and Kotak
UPI debits and credits, card spends, an ATM withdrawal, NEFT and IMPS credits, a refund, a
reversal, Union Bank, Canara, Amex, Federal and PNB formats, and a phone-number sender with a real
alert. They also run 20 messages that must stay on the phone (OTPs, promotions, personal chats,
delivery updates, money and collect requests, a dues reminder, a future auto-debit, a failed
transaction, a recharge, an empty body) and 10 sender-ID checks.

`OfferFilterTest` (81 checks) runs 21 brand and bank coupon SMS that must be forwarded when the
user opted in (Swiggy, Zomato, Blinkit, Zepto, Amazon, Flipkart, Myntra, BookMyShow, Uber, Rapido,
PharmEasy, Instamart, Tata 1mg, BigBasket, HDFC, ICICI and Axis offers; prefixed, suffixed,
lower-case and plain headers). It checks that the same 21 are **not** forwarded without the
opt-in, and runs 24 messages that must stay on the phone even with it: personal numbers, brands
not on the list, look-alike and numeric headers, OTPs, verification codes, delivery and ride PINs,
a numeric pickup code, receipts, an out-for-delivery update, bank transactions with cashback
wording, a loan promotion, a dues reminder, plain marketing and empty input. Plus 15
header-to-platform checks.

`ShareRulesTest` (78 checks) covers the Android-free rules of the share target in `ShareRules`:
which shared URIs may be read (`file://`, SMS/MMS providers and Artha's own authorities are
refused), `inSampleSize` and output sizes for screenshots, photos and scroll captures, text
clipping without splitting emoji, file names, `#/deals` route detection, and the names and types
`saveFile` may write to Downloads. The image decoding itself uses Android APIs and is not covered by
these JVM tests.

`LinkedInFilterTest` (28 checks) runs LinkedIn notifications that must be forwarded (messages, job
alerts, "is hiring" news, application views, invitations, a title without text, a message that only
mentions a "code review") and ones that must stay on the phone (sign-in and verification codes,
one-time passwords, new-device and unusual-activity messages, upload progress, "You have 5 new
notifications", empty ones), the six-hour repeat check and text clipping. The listener itself (`LinkedInListener.java`) uses Android APIs and is not
covered by these JVM tests.

`ReminderMathTest` (118 checks) covers `MiniJson` (strict parsing, escaping, depth limit),
`CivilTime` (dates 1950–2100 and every local time of 2026 in nine zones, including daylight-saving
gaps and overlaps, checked against java.time; time/date parsing; ISO offsets), `setReminders`
validation (kinds, ids, times, days, start/end, water series, caps, duplicate ids, normalized
storage), next-trigger times (later today, tomorrow, weekdays, start/end dates, DST nights, other
time zones), due windows across midnight, the late limit and clock changes, snooze, routes,
notification ids, the health endpoint derived from the capture URL (host, scheme, port, user-info
and token checks) and the exact JSON of reminder events and dose reports.

`HealthDaysTest` (42 checks) covers the Android-free shaping of Health Connect data: day limits,
permission names, exercise types, minutes asleep from stages, sleep attributed to the wake-up date
(duplicates from two apps, naps, after-midnight wake-ups, bad sessions), the latest weight per
day, duplicate workouts, per-day splitting of fallback calorie totals, and the exact JSON of a day
and of the `health-data` event. The Health Connect calls themselves (`HealthConnect.java`) use
Android APIs and are not covered by these JVM tests.

**Decision: dues and statement reminders are not forwarded.** They aren't money movements, and the
server would ignore them anyway. Balance-only alerts, such as "A/c XX1234 balance is Rs 12,345",
may be forwarded; the server replies `ignored`.

## Files

```
android/
  AndroidManifest.xml        permissions, activities (launcher + share targets, Health Connect
                             privacy screen + alias), SMS and reminder receivers, job service
  build.sh                   Gradle-free build (see above)
  res/                       theme, colours, strings, vector icons (adaptive + API 24-25 fallback)
  src/app/artha/android/
    MainActivity.java        WebView host, navigation, insets, permissions, shares, bridge actions
    Bridge.java              @JavascriptInterface methods (window.ArthaAndroid)
    ShareInbox.java          Deals share target: reads the shared image/text, the one pending share
    ShareRules.java          pure-Java rules for shares (unit-tested on the JVM)
    SmsReceiver.java         SMS_RECEIVED → filters → Forwarder
    SmsFilter.java           pure-Java privacy pre-filter (unit-tested on the JVM)
    OfferFilter.java         pure-Java opt-in brand coupon filter (unit-tested on the JVM)
    LinkedInListener.java    opt-in notification listener for the LinkedIn app only → Forwarder
    LinkedInFilter.java      pure-Java rules for which of those are news (unit-tested on the JVM)
    Forwarder.java           HTTP POST, reply handling, persisted retry queue
    QueueJobService.java     JobScheduler retry (captures and dose reports)
    Notifier.java            "captures" / "alerts" / "coupons" channels and notifications
    Prefs.java               SharedPreferences wrapper
    HealthConnect.java       Health Connect reads (Android 14+ framework API; the only android.health user)
    HealthDays.java          pure-Java daily summaries from Health Connect data (unit-tested)
    HealthPrivacyActivity.java  the privacy rationale Health Connect links to
    Reminders.java           reminder storage, exact alarm, notifications, actions, event queue
    ReminderReceiver.java    alarm / Taken / Snooze / Skip / boot / time-change receiver
    ReminderMath.java        pure-Java reminder validation and timing (unit-tested)
    CivilTime.java           pure-Java local dates/times in a time zone (no java.time on API 24-25)
    MiniJson.java            tiny pure-Java JSON reader/writer (testable without org.json)
    DoseSync.java            Taken / Skipped doses → POST /api/health?token=…, persisted retry queue
  test/SmsFilterTest.java    plain-JVM test runner (no JUnit)
  test/OfferFilterTest.java  plain-JVM test runner for OfferFilter
  test/ShareRulesTest.java   plain-JVM test runner for ShareRules
  test/ReminderMathTest.java plain-JVM test runner for MiniJson, CivilTime and ReminderMath
  test/HealthDaysTest.java   plain-JVM test runner for HealthDays
  test/LinkedInFilterTest.java  plain-JVM test runner for LinkedInFilter
  signing/                   release keystore + password (generated, git-ignored)
  build/                     build output (git-ignored)
public/downloads/artha.apk (+ .sha256)   the signed APK served by the site
```
