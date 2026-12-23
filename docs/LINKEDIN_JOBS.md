# Artha Jobs: LinkedIn, résumés and applications

Artha Jobs (`/jobs/`) reads the news LinkedIn sends you, finds the jobs in it, picks the résumé that fits each one, and applies. Where an email is enough, it applies by itself. Where only you can press the button, it has everything ready.

Try it without an account at `/jobs/?demo`.

## What is automatic, and what needs a tap

LinkedIn has no way for an app to read a member's notifications or feed, or to press Easy Apply. Its rules also forbid bots, scrapers and browser plug-ins that do it, and accounts that use them get restricted. So Artha never opens linkedin.com. It works with what LinkedIn **sends to you**, and it applies where applying is an email.

| | What happens |
|---|---|
| Job alerts, hiring posts, recruiter messages, "your application was viewed" | **By itself.** Read from LinkedIn's emails every 10 minutes, and from the LinkedIn app's notifications on your Android phone. |
| Public hiring posts from people you don't know | **Found by itself, sent after your OK.** A free Google Alert per role emails you the posts Google notices; Artha lists the ones that fit. Google finds some posts, not all, and shows only the start of each. |
| Choosing the résumé | **By itself**, for every job. You can pick another. |
| A post with an email address ("share your CV at hr@…") | **By itself** when the job meets your rules, or after your OK, whichever you choose. Sent from your own Gmail with the résumé attached. |
| Answers to those emails | **By itself.** Read from the same thread; interviews, rejections and questions move the application along. |
| LinkedIn Easy Apply | **One tap.** Résumé, answers and link are ready on one screen. You press Easy Apply. |
| A company's own form | **One click.** The form filler types your details and attaches the résumé. You check it and press Submit. |
| "Comment or DM me" posts | **One tap.** The message is written; you send it. |
| A hiring post you see in your feed | **Two taps.** Copy its text and paste it under *Add a job*, or share a screenshot of it to *Artha Jobs* from your phone (reading pictures needs the AI key). LinkedIn's own Share button may pass only a link, which Artha can't open. |

## Set it up

### Once, for the site

1. Supabase → **SQL Editor** → run [`supabase/jobs-schema.sql`](../supabase/jobs-schema.sql) after `schema.sql`. It's safe to run again.
2. Vercel needs `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY`, which Artha already uses.
3. Optional: `LLM_API_KEY` (reads screenshots, polishes letters, suggests sharper résumé wording), `TELEGRAM_BOT_TOKEN` (messages about strong matches and recruiters), `CRON_SECRET` (the daily check of the companies you watch).

### Once, for you (about five minutes)

1. **Résumés** → upload one PDF or Word file for each kind of job and name it after the job ("Data Engineer", "AI Engineer"). The name decides which jobs it's used for.
2. **Profile & answers** → notice period, current and expected CTC, cities. Posts ask for these, and an application that needs one you haven't filled in waits for you.
3. **Connections → Gmail → Connect Gmail** → copy the script, paste it at [script.new](https://script.new), choose `connectArtha` and press **Run**. Google asks for permission once.
4. **LinkedIn → Settings → Notifications** → switch on *Email* for "Searching for a job" and "Messaging". Then **LinkedIn → Jobs → Job alerts** → one alert per role and city, daily, by email. This is where most of your matches come from.
5. **Auto-apply** → choose *Ask me first* or *Automatic*, and set your rules.

Optional extras, all under **Connections**:

- **Your Android phone**: LinkedIn's notifications the moment they appear, and *Artha Jobs* in the share menu for screenshots and copied text. Needs the Artha app 1.4 or newer.
- **Hiring posts from all of LinkedIn**: the page writes a search for each of your roles, such as `site:linkedin.com/posts hiring "Data Engineer" Pune`. Paste it at [google.com/alerts](https://www.google.com/alerts) and have it sent to your Gmail.
- **Your LinkedIn data**: LinkedIn → Settings → Data privacy → *Get a copy of your data* (in a browser). The file shows who you know at each company and what you already applied to.
- **Companies to watch**: Artha checks their careers pages and adds openings that fit. Works with Greenhouse, Lever, Ashby, SmartRecruiters, Workable and Recruitee.
- **Form filler**: a small Chrome or Edge extension.

## How it decides

**The match** (0–100%) compares the post with each résumé: skills, kind of role, years of experience, place and pay. The job page shows every reason. A job known only by its title is called a "likely match", never a strong one.

**An email goes out by itself only when all of this is true:**

- auto-apply is on and not paused, and the match is at or above your minimum (75% unless you change it);
- the description is known, not only the title;
- nothing rules the job out: too much experience asked for, a pay range below your minimum, a batch or location you don't fit, a company you excluded, or your own employer;
- the address is a company's, unless you allowed personal ones, and the post shows no sign of a scam;
- your profile has every detail the post asks for;
- you haven't applied to the company in the last 90 days or written to that person in the last two weeks;
- today's limit (10) isn't used up, and it's a working day between 9:30 and 18:30.

Then it waits 15 more minutes so you can change or cancel it. All of these numbers are yours to change. If anything is unclear, the job waits for you.

**What it writes** comes only from your résumé and profile. When the online AI polishes a letter, the result is thrown away if a number or fact changed.

## Changes to your résumé

- **Check-up**: every résumé gets a score with the reasons, such as missing contact details, points without results, or a layout that application systems can't read.
- **For one job**: Artha suggests a summary that names the role, points from your other résumés that prove a missing skill, the post's own spelling of things you already list, and a better order. A skill you haven't listed is added only after you say you have it.
- **Files**: a Word file is changed in place and keeps its design. A PDF can't be edited, so Artha writes a clean one-column PDF with the same content.

## The Gmail script

It runs inside your Google account every 10 minutes. You can read every line of it, and delete it at [script.google.com](https://script.google.com/home) whenever you like.

- It reads emails from linkedin.com and known hiring systems, Google Alerts about LinkedIn posts, and answers in threads Artha started. Nothing else in the mailbox.
- It sends the applications you approved or your rules allow. Each one is in your *Sent* folder.
- It never deletes, moves or marks anything. Sign-in codes and security emails are thrown away unread.
- Artha stores only the SHA-256 of the script's key. If you lose the script, make a new one; the old one stops working.

Before each email the server checks your rules again, and it hands out each email once, so two runs can't send it twice. If a run is cut off while sending, the next one looks in *Sent* before doing anything.

## The form filler

It runs only when you click its icon on a form. It fills empty fields it recognises and attaches the résumé. It leaves alone: personal questions (gender, date of birth, ID numbers), consent boxes, questions about one skill ("years with Kubernetes?"), anything asking why, and fields that people can't see. It never presses Submit and refuses to run on LinkedIn.

If the form sits in a frame from the company's hiring system, the browser asks you to allow that one site.

## Privacy

- Everything is in your own Supabase project, protected by row-level security. Only you can read it.
- Résumés are read on your device.
- AI features are optional and run when you press them. They send that job and the lines they need to your own AI provider. The coach gets a short summary without your phone number, addresses or résumé text.
- The Android app looks only at notifications from the LinkedIn app. It drops everything else without reading it, and it keeps sign-in codes on the phone.

## If something doesn't work

| What you see | What to do |
|---|---|
| "Artha Jobs isn't set up on this site yet" | Run `supabase/jobs-schema.sql`, then reload. |
| "Waiting for the first run" after pasting the script | In the script editor, choose `connectArtha` (not another function) and press **Run**, then allow access. Google shows "Google hasn't verified this app" because you wrote it: *Advanced → Go to …*. |
| "Quiet since …" on Gmail | Google paused the script. Open it at script.google.com and run `connectArtha` again. |
| Connected, but few jobs | LinkedIn sends what you switched on. Add job alerts (daily, by email) for each role and city. |
| Jobs say "Only the title is known" | LinkedIn's alert emails have no descriptions, and Artha can't open LinkedIn pages. Press *Look on the company's site*, or paste the description. |
| An application says "Not sent" | The reason is on it. Most often the address doesn't exist, or Gmail's daily limit is reached. |
| The phone switch is grey, or "Restricted setting" | Settings → Apps → Artha → ⋮ → *Allow restricted settings*, then switch it on again. Android does this for apps installed from a website. |
| *Connect Gmail* says to open Artha on its own address | Google has to reach your site, so this works only on the `https://` address, not on localhost. |

## For developers

```
public/jobs/js/core/     pure logic, shared by the page, the server and the tests: reading résumés and posts, matching,
                         letters, auto-apply rules, tailoring, LinkedIn emails, PDF / Word / zip readers and writers
public/jobs/js/pages/    the screens · store.js: data and actions · repo.js: Supabase or, in the demo, this browser
public/jobs/autofill/    the form filler's source (zipped in the browser for your own address)
api/jobs.js              page actions, the Gmail script's calls, the daily check
api/_lib/jobs-*.js       the server's side of the same logic, AI prompts and fact checks, careers-page readers
api/ingest.js            phone notifications and forwarded LinkedIn emails
supabase/jobs-schema.sql tables, row-level security, and the checks that stop a page from marking an email as sent
android/                 LinkedInListener, LinkedInFilter, the second share target
```

Tests: `npm test` runs `tests/jobs-core`, `jobs-posts`, `jobs-files` and `jobs-api` with the rest. `jobs-api` runs the generated Gmail script against a pretend Gmail and the real API code. If you change the script, raise `SCRIPT_VERSION` in `public/jobs/js/core/gmail-script.js`.
