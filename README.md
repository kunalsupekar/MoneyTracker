# Money Tracker

Personal Slice card and expense tracker. It's a static site plus Netlify Functions, with data in Neon Postgres. It's laid out for an iPhone and scales up to a laptop.

```
public/                 the website (index.html, app.css, app.js, manifest, icons)
netlify/functions/      API: auth (login/logout), state (GET), entries, config (settings/fixed/trips)
netlify/lib/http.mjs    shared: DB client, session cookie, input checks
db/schema.sql           tables + views (card_outstanding, receivable_status)
scripts/seed.mjs        applies the schema and loads seed/initial-state.json (private, gitignored)
```

## 1. Database (Neon)

1. Create a Neon project and copy its connection string.
2. Install Node 22+ and run `cp .env.example .env`. Fill in `.env`:
   - `DATABASE_URL`: the Neon connection string
   - `SESSION_SECRET` and `INGEST_KEY`: long random strings (`openssl rand -base64 48`)
   - `APP_PASSWORD`: the password you'll type on the phone
3. `npm install`, then `npm run db:seed`. It prints the card outstanding (₹1,78,723).
   `npm run db:reset` wipes everything and reseeds.

## 2. Run locally (optional)

```
npm i -g netlify-cli
netlify dev          # http://localhost:8888, reads .env
```

## 3. Deploy (Netlify)

1. Push this repo to GitHub. `seed/` and `.env` are gitignored.
2. In Netlify, choose **Add new site → Import from Git**. No build command is needed; publish dir `public` and functions dir `netlify/functions` come from `netlify.toml`.
3. Under **Site configuration → Environment variables**, add the same four variables as `.env`.
4. Deploy, then open the `*.netlify.app` URL and sign in.

## 4. Your own domain (DNS stays at GoDaddy)

Use a subdomain such as `money.yourdomain.com`. One CNAME is enough, and nothing else in your DNS changes.

1. In Netlify, go to **Domain management → Add a domain** and enter `money.yourdomain.com`. Netlify will say the domain is "awaiting external DNS".
2. In GoDaddy, go to **My Products → DNS → Add record**:
   - Type `CNAME`, Name `money`, Value `<your-site>.netlify.app`, TTL 1 hour
3. Back in Netlify, choose **HTTPS → Verify DNS configuration**. A Let's Encrypt certificate is issued automatically, usually within minutes.

The login cookie is `Secure` and `HttpOnly`, so the site must be served over HTTPS, which Netlify does.

## 5. Put it on the iPhone home screen

Open the site in **Safari**, tap **Share → Add to Home Screen**. It opens full screen like an app, with the ₹ icon. Sign in once and you stay signed in for 90 days. Let iCloud Keychain save the password.

## 6. Import Slice transactions automatically (free)

```
Main Gmail --(filter forwards Slice alerts)--> dedicated Gmail --(Apps Script, every 5 min)--> /api/ingest --> Neon
```

What it reads (formats taken from real Slice emails, Dec 2026):

| Slice email | Becomes |
|---|---|
| "₹80 spent on your slice credit card ... To <merchant> ... RRN <n>" | card spend, category guessed from the merchant |
| "We've received your repayment of ₹17,000 for the slice credit card" | bill payment (card outstanding goes down) |
| "You've added ₹620 to your Vacation atom" | saving named "Vacation atom" |

So for Slice you never add spends or bill payments by hand: only bank/UPI spends. Card movements dated on or before the opening-balance date (`settings.balance_as_of`, 6 Dec 2026) still show in Spends, but they don't change the card balance again, because the opening balance already includes them. The **RRN** is the duplicate check, so a transaction is added once however many times its email arrives. Bank/UPI spends from your bank account you still add with **+ → Spend → Bank / UPI**.

### A. One-time setup

1. **Create a dedicated Gmail account** that receives only Slice mail.
2. **In your main Gmail, on a computer** (Gmail on the web; the phone app can't do this):
   - **Settings → See all settings → Forwarding and POP/IMAP → Add a forwarding address** → the dedicated address. Open the confirmation email in the dedicated account and click the link.
   - In the search box type `{"slice credit card" "Team slice"}` (the braces mean OR; atom emails only say "Team slice") → click the sliders icon → **Create filter** → tick **Forward it to** → the dedicated address → **Create filter**.
3. **In the dedicated account**, open [script.google.com](https://script.google.com) → **New project** → replace everything with `apps-script/Code.gs` → **Save**.
   - **Project Settings** (gear) → **Script properties** → add `API_URL` = `https://<your site>/api/ingest` and `INGEST_KEY` = the `INGEST_KEY` value from Netlify / `.env`.

### B. Back-fill this month (emails that arrived before the filter)

A filter only forwards *new* mail. For December so far:

1. In main Gmail on the web, search `{"slice credit card" "Team slice"} after:2026/11/30`.
2. Tick the select-all box. If Gmail offers "Select all conversations that match this search", click it.
3. **⋮ (More) → Forward as attachment** → To: the dedicated address → **Send**. One email carries them all.
4. In the script editor, choose **testParse** → **Run**. Allow access the first time. Each transaction is listed with amount, merchant and date in the Execution log.
5. Change `DRY_RUN = true` to `false` → **Save** → choose **run** → **Run**. The log says `Server: {"inserted":N,"duplicates":0}`. Open the app: they're under **Spends**, tagged `email`.

### C. From now on

In the script editor, choose **installTrigger** → **Run** once. Every 5 minutes the script picks up newly forwarded alerts and sends them to the app. Nothing more to do.

If an alert ever shows up in the log as `NOT READ` (for example, a refund or a bill-payment email whose wording isn't known yet), it stays unlabelled and is retried. Send a masked copy of that email so the parser can learn its wording.

## How it works on the phone

- **Card** (home): utilisation, the limit bar (owed back / your own / available), a "pay ₹X by <date>" reminder once the statement day is set, this month's money, and recent entries.
- **Spends**: a month at a time: total (card vs bank/UPI vs trips), last 6 months, spending by category, every spend (tap its category to change it).
- **+** opens the add sheet: spend (Slice card or bank/UPI, category, optional split), saving, bill paid, got money back, someone owes me, trip expense, refund, extra income. After each save, **Undo** appears for 6 seconds.
- **People**: what each person owes, with **Paid in full** or **Got part** buttons.
- **Plan**: the month-by-month path to zero, total savings (and where they are), and trip budgets.
- **Gear icon** (top right): extra income, fixed costs, card settings (salary, limit, statement day, set outstanding from the Slice app), and the full activity list with delete.

The app refreshes whenever you switch back to it, so spends added by the email ingest (build step 3) show up without reloading.
