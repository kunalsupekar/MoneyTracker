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

## 6. Daily import of Slice transactions (free, automatic)

```
Main Gmail --(filter: from Slice -> forward)--> dedicated Gmail --(Apps Script, every 5 min)--> /api/ingest --> Neon
```

1. **Create a new Gmail account** just for this, e.g. `kunal.slice.alerts@gmail.com`. Nothing ever gets access to your main inbox.
2. **Forward Slice emails from your main Gmail.** On a computer, open Gmail on the web (the phone app can't do this):
   - **Settings → Forwarding and POP/IMAP → Add a forwarding address** → the new account. Confirm the code that arrives there.
   - **Search** `from:(<Slice's sender address>)` → **Create filter → Forward it to** the new account. Tick "Also apply to matching conversations" to forward the last few too.
3. **Install the script.** Sign in to [script.google.com](https://script.google.com) **as the new account**, create a project, and paste `apps-script/Code.gs` into it.
   - Under **Project Settings → Script properties**, add `API_URL` = `https://money.yourdomain.com/api/ingest` and `INGEST_KEY` (the same value as in Netlify).
   - Run **testParse**. The log shows how each Slice email was read. Check the amounts and merchants.
   - Set `DRY_RUN = false`, then run **installTrigger** once.

From then on, card spends appear in the app within about 5 minutes, tagged `email`, with a category guessed from the merchant. Each email is imported only once, even if it arrives twice. **Bank/UPI spends you add yourself:** tap **+ → Spend → Bank / UPI**.

## How it works on the phone

- **Card** (home): utilisation, the limit bar (owed back / your own / available), a "pay ₹X by <date>" reminder once the statement day is set, this month's money, and recent entries.
- **Spends**: a month at a time: total (card vs bank/UPI vs trips), last 6 months, spending by category, every spend (tap its category to change it).
- **+** opens the add sheet: spend (Slice card or bank/UPI, category, optional split), saving, bill paid, got money back, someone owes me, trip expense, refund, extra income. After each save, **Undo** appears for 6 seconds.
- **People**: what each person owes, with **Paid in full** or **Got part** buttons.
- **Plan**: the month-by-month path to zero, total savings (and where they are), and trip budgets.
- **Gear icon** (top right): extra income, fixed costs, card settings (salary, limit, statement day, set outstanding from the Slice app), and the full activity list with delete.

The app refreshes whenever you switch back to it, so spends added by the email ingest (build step 3) show up without reloading.
