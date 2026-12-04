# Deploying SeranDesk for free

Everything here runs on free plans. No card is needed anywhere.

| Part | Where | Free plan |
| --- | --- | --- |
| Database | Neon, `production` branch (Singapore) | 100 compute-hours and 0.5 GB storage per month. The database sleeps after 5 minutes idle |
| API (NestJS) | Render, Singapore | 750 hours a month, enough for one service all month. 512 MB RAM |
| Staff screens (Next.js) | Vercel Hobby | Personal and non-commercial use only. See [Limits](#limits) |
| Email | Gmail SMTP with an App Password | About 500 emails a day |
| Keep-awake ping | cron-job.org | Free |

```text
phone / laptop ──► https://serandesk.vercel.app ──/api/*──► https://serandesk-api.onrender.com ──► Neon (Singapore)
                     (staff screens)               proxied       (API)
```

The browser only talks to the Vercel site. Vercel passes `/api/*` on to
Render. The session cookie is then a first-party cookie, so iPhones stay
signed in, and you don't need to buy a domain.

Do the steps in this order. Each one needs a URL from the step before it.

---

## 1. Gmail App Password (5 minutes)

1. Use the Gmail account the emails should come from. Turn on **2-Step
   Verification** at <https://myaccount.google.com/security>.
2. Open <https://myaccount.google.com/apppasswords>. Create one named
   `SeranDesk` and copy the 16 letters.
3. Keep these three values for step 4:
   - `SMTP_USER`: your Gmail address
   - `SMTP_PASS`: the 16-letter app password. Spaces are fine.
   - `MAIL_FROM`: `SeranDesk <your.address@gmail.com>`

## 2. Set up the production database (once, from your machine)

The `production` branch has never been migrated. Run this in PowerShell. The
connection strings come straight from the Neon CLI and are never written to a
file.

```powershell
cd "e:\Personal projects\serandesk\apps\api"
$env:DATABASE_URL_UNPOOLED = (neon connection-string production --project-id empty-pine-57348141)
$env:DATABASE_URL = (neon connection-string production --project-id empty-pine-57348141 --pooled)
npx prisma migrate status    # should list 12 migrations not yet applied
npx prisma migrate deploy    # applies them
npx prisma migrate status    # "Database schema is up to date!"
```

Close that PowerShell window afterwards. It is the only place those
variables were set.

Keep the two connection strings for step 4. Print them with:

```powershell
neon connection-string production --project-id empty-pine-57348141 --pooled   # DATABASE_URL
neon connection-string production --project-id empty-pine-57348141            # DATABASE_URL_UNPOOLED
```

## 3. Push the code to GitHub

```powershell
cd "e:\Personal projects\serandesk"
git status        # check that no .env file is listed
git add -A
git commit -m "Check-out, real email and free deployment"
git push origin main
```

## 4. API on Render

1. Sign up at <https://render.com> with your GitHub account.
2. Choose **New > Blueprint** and pick the `Serandesk` repository. Render
   reads `render.yaml` and proposes `serandesk-api`.
3. Fill in the values it asks for:

   | Key | Value |
   | --- | --- |
   | `DATABASE_URL` | the **pooled** string from step 2 |
   | `DATABASE_URL_UNPOOLED` | the direct string from step 2 |
   | `APP_URL` | `https://serandesk.vercel.app`. Use your guess for now and correct it in step 5 if Vercel gives a different name |
   | `API_PUBLIC_URL` | `https://serandesk-api.onrender.com`. Use the name Render shows if it is different |
   | `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | from step 1 |

4. Apply. The first build takes a few minutes.
5. Check that <https://serandesk-api.onrender.com/api/health> answers with
   `"status":"ok"`.

## 5. Staff screens on Vercel

1. Sign up at <https://vercel.com> with GitHub, then choose **Add New > Project**
   and import `Serandesk`.
2. Set **Root Directory** to `apps/web`. The framework is detected as Next.js.
3. Add these **Environment Variables**:

   | Key | Value |
   | --- | --- |
   | `NEXT_PUBLIC_API_URL` | `/api` |
   | `API_ORIGIN` | `https://serandesk-api.onrender.com` (your Render address, with no `/api` on the end) |

4. Deploy. If the site address is not the one you put in `APP_URL`, go back to
   Render, fix `APP_URL`, and save. Render restarts the API on its own.

## 6. Keep the API awake (cron-job.org)

Render's free plan puts the API to sleep after 15 minutes without a request.
The first visit after that waits about a minute, and the calendar sync stops
while it sleeps.

1. Sign up at <https://cron-job.org>.
2. Create a job:
   - URL: `https://serandesk-api.onrender.com/api/health/live`
   - Schedule: every **10 minutes**

Use `/api/health/live`, **not** `/api/health`. `live` never touches the
database, so the database can still sleep. Pinging `/api/health` every 10
minutes would keep the database awake all month and use up the 100 free
compute-hours.

## 7. First use

1. Open the Vercel site and choose **Create an account**. The confirmation
   email now arrives in a real inbox.
2. Create the business (**YARA RETREAT**, Villa), add rooms, and invite
   reception.
3. Run through the [checklist](#checklist).

---

## Checklist

- [ ] Registration email arrives (check Spam the first time and mark it "Not spam")
- [ ] Sign in on an **iPhone in Safari**, close the tab, and come back. You should still be signed in
- [ ] Invite a receptionist. The email arrives, and accepting it lands them in the business
- [ ] Booking, then check-in, bill and **check-out** on today's date
- [ ] Guest bill link (`/b/...`) opens on a phone with no sign-in
- [ ] Add to Home Screen works (needs HTTPS, which Vercel gives you)
- [ ] An iCal address from a room's channel page starts with `https://serandesk-api.onrender.com`
- [ ] Forgot password: the email arrives and the reset works

## Updating

Push to `main`. Render and Vercel both redeploy on their own.

A change that adds a migration needs step 2 again **before** the push.
Migrations here only ever add things, so the running version keeps working
while they apply.

## Limits

These are the limits of a free setup. Know them before a paying customer
relies on it.

- **Vercel Hobby is for personal and non-commercial use.** It is fine for the
  YARA pilot while SeranDesk is not charging anyone. Before you take payment
  from a customer, move to Vercel Pro (about $20 a month) or to a host that
  allows commercial use on its free plan (Netlify or Cloudflare).
- **If the ping stops, the API sleeps.** The next visit then waits about a
  minute. cron-job.org emails you when a job keeps failing.
- **Gmail sends about 500 emails a day** and shows your Gmail address as the
  sender. A custom domain with Brevo or Resend looks more professional later.
- **Neon Free:** 0.5 GB storage, 100 compute-hours a month, and a 6-hour
  restore window. Check usage in the Neon console now and then. Once the
  hours run out the database stops until the next month, so watch that
  number.
- **No backups beyond Neon's 6-hour history on Free.** Take a manual snapshot
  in the Neon console before anything risky.
