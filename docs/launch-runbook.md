# Proof & Batter launch runbook

A step-by-step guide to launching the Proof & Batter Business Suite (API, dashboard and portal) on Railway. It does not cover the ACTS website in `sites/acts`, which is a separate site hosted on Hostinger.

The details live in `docs/railway.md`, `docs/operations.md` and `docs/launch-checklist.md`. This page puts them in order, and marks where you stop and check.

**Who does this:** you, signed in to Railway, Stripe, Resend, Cloudflare (or another S3-compatible store) and, if you use them, Twilio, Google Cloud and Microsoft Entra. Claude can't sign in to these from a cloud session.

**Time:** about 2 hours for steps 1 to 8. Live payments (step 10) come later, on a separate decision.

Each step ends with **Check:** something you can see. Don't go on until it's true.

---

## Staging first

Do every step below first in a Railway environment named `staging`, with test-mode keys, before production. The full staging checklist, with every click, is section B of `docs/expansion/PHASE_10_PLAN.md`. Staging differs from production in these ways:

- **Addresses:** `staging-app.`, `staging-portal.` and `staging-api.theproofandbatter.com`. Production uses `app.`, `portal.` and `api.`.
- **`PB_ENVIRONMENT=staging`** on the api service. Production never has it. With it:
  - **Seed data loads once.** The first deploy loads the fictional seed into the empty database; later deploys skip it, so test changes are kept. If the database holds organizations but none from the seed, the deploy stops instead.
  - **Email reaches only `theproofandbatter.com` addresses.** Everything else, including every seed address, is logged as "not sent". Set `STAGING_EMAIL_DOMAINS` to change the list.
- **Your studio admin address (step 6) must be on `theproofandbatter.com`**, for example `info@`, or the link to create your password is never sent.
- **To sign in as a seed owner or member,** point two seed people at the forwarders `staging-owner@` and `staging-member@theproofandbatter.com` (Postgres → Data → Query):

  ```sql
  UPDATE users SET email = 'staging-owner@theproofandbatter.com' WHERE email = 'olivia.owner@northside.example.org';
  UPDATE users SET email = 'staging-member@theproofandbatter.com' WHERE email = 'maria.member@northside.example.org';
  ```

  Olivia (Northside's owner) then sets up two-factor on first sign-in, like you.

---

## 0. Before you start

Have these ready:

- [ ] The domains: `app.` (dashboard) and `portal.` (portal) on the Proof & Batter domain, and optionally `api.` (needed for webhooks; see step 3).
- [ ] The privacy policy and terms of use from your attorney, hosted at two https addresses. If they aren't ready yet you can still deploy, but don't let any client in until they are; the studio gets a daily reminder until both are set.
- [ ] A password manager entry to hold the secrets you generate. Never paste them into chat, email, a commit or a document.

Generate the four secrets now, on your own computer:

```bash
openssl rand -base64 48
```

Run that once for `AUTH_SECRET`.

```bash
openssl rand -hex 24
```

Run that twice, for `APP_DB_PASSWORD` and `AUTH_DB_PASSWORD` (they must differ). Hex avoids characters that would need escaping in a database URL.

```bash
openssl rand -base64 32
```

Run that once, and put `k1:` in front of it for `ENCRYPTION_KEYS`.

---

## 1. Railway project and database

1. Create a new Railway project. Add **PostgreSQL** (version 16 or later).
2. Open the Postgres service → **Backups** → turn on **daily backups**. Do this before anything else touches the database.
3. Connect the GitHub repository `ericalvonn/TVO`, branch `main` (the default branch, which is protected: changes reach it only through an approved pull request). Merging into `main` deploys if the service deploys automatically, and the API runs any new migrations first (see section 4 of `docs/railway.md`).

**Check:** the Postgres service is running, and the Backups tab shows a daily schedule.

---

## 2. Services

Create three services from the repository. Railway stopped reading `railway.json` files ("Config as code") on 2026-12-01. Each file is now the record of its service's settings: copy them onto the service under **Settings** (build command, watch paths, pre-deploy command, start command, health check path, restart policy). Also set `PORT`: `4000` on api (the apps call `http://api.railway.internal:4000`), `3000` on dashboard and `3001` on portal. Leave the root directory as the repository root (the packages are shared). If you change a `railway.json`, change the service's settings to match.

| Service   | Settings from                 | Public domain                        |
| --------- | ----------------------------- | ------------------------------------ |
| api       | `apps/api/railway.json`       | `api.` (needed for webhooks; step 3) |
| dashboard | `apps/dashboard/railway.json` | `app.`                               |
| portal    | `apps/portal/railway.json`    | `portal.`                            |

Don't deploy yet. Set the variables first.

---

## 3. Outside services (test mode first)

Set these up now, so their keys are ready for step 4.

**At a glance: what you create for each service before staging**

| Service                      | Needed for staging        | You create                                                                  | Railway variables                                                                                          | DNS records                                                                                        | Webhook address                                                     |
| ---------------------------- | ------------------------- | --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Email (Resend)               | Yes                       | Account, verified sending domain, sending API key, webhook                  | `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM`, `RESEND_WEBHOOK_SECRET`; optional `REPLY_DOMAIN`  | The SPF, DKIM and return-path records Resend shows for the domain; MX for the reply domain if used | `https://api.<domain>/api/webhooks/resend`                          |
| Storage (R2, S3 or B2)       | Yes                       | Private bucket, key limited to it, CORS rule                                | `STORAGE_PROVIDER=s3`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | None                                                                                               | None                                                                |
| Payments (Stripe, test mode) | Yes                       | Account, Connect (Standard) on, test secret key, two webhook endpoints      | `PAYMENTS_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                   | None                                                                                               | `https://api.<domain>/api/webhooks/payments` (platform and Connect) |
| Texting (Twilio)             | Only for clients who text | Account, Messaging Service, number, carrier brand and campaign registration | `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `API_PUBLIC_URL`                         | None                                                                                               | `https://api.<domain>/api/webhooks/sms` (incoming and status)       |
| Google Calendar              | Only if offered           | Google Cloud OAuth client (web), consent screen                             | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                                 | None                                                                                               | Redirect `https://app.<domain>/api/calendar/callback`               |
| Microsoft 365 calendar       | Only if offered           | Entra app registration with a client secret                                 | `MS_CLIENT_ID`, `MS_CLIENT_SECRET`                                                                         | None                                                                                               | Same redirect                                                       |
| AI drafting (Claude)         | Optional                  | Anthropic account, API key, a monthly spend limit                           | `ANTHROPIC_API_KEY`; optional `ROADMAP_DAILY_LIMIT`                                                        | None                                                                                               | None                                                                |

Each service's key goes only into Railway's variables, never into a file or a message. Every service starts in test mode; live payments are step 10, a separate decision.

**Email: Resend (required; the API won't start without it)**

1. Add and verify the sending domain (the DNS records Resend gives you).
2. Create an API key with sending access → `RESEND_API_KEY`.
3. Add a webhook to `https://api.<your domain>/api/webhooks/resend` with every `email.*` event → its signing secret is `RESEND_WEBHOOK_SECRET`.
4. Optional, for replies to land in the inbox: set up an inbound reply domain → `REPLY_DOMAIN`.

**File storage: Cloudflare R2 or similar (required)**

1. Create a **private** bucket. Turn on versioning or a 30-day delete rule.
2. Create an access key limited to that bucket → `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`. Note the endpoint (`S3_ENDPOINT`), region (`S3_REGION`, `auto` on R2) and bucket name (`S3_BUCKET`).
3. CORS: allow `PUT` from `https://app.<domain>` and `https://portal.<domain>`, with the `content-type` header.

**Payments: Stripe, in TEST mode (required; the API won't start without a Stripe key)**

1. In the Stripe dashboard, make sure **Test mode** is on.
2. Turn on Connect (Standard accounts).
3. Copy the **test** secret key (it starts `sk_test_`) → `STRIPE_SECRET_KEY`.
4. Add two webhook endpoints, both to `https://api.<your domain>/api/webhooks/payments`:
   - **Your account:** `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `invoice.paid`, `customer.subscription.deleted`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.
   - **Connected accounts:** the same events, plus `account.updated` and `account.application.deauthorized`.
   - Without the dispute events, a disputed payment keeps showing as paid. Without `account.application.deauthorized`, the Money page doesn't notice when a client removes the connection in Stripe.
5. `STRIPE_WEBHOOK_SECRET` is the two signing secrets, platform first, joined by a comma.

**Optional: only if you'll use them now**

- **Texting (Twilio):** this needs carrier registration (brand and campaign), which can take days. Leave `SMS_PROVIDER` unset until it's approved; texting stays off. When it's ready, see `apps/api/.env.example`.
- **Calendars:** a Google Cloud OAuth client and/or a Microsoft Entra app, with redirect URI `https://app.<domain>/api/calendar/callback`.
- **AI drafting (roadmaps and Proof Room answers):** an Anthropic API key → `ANTHROPIC_API_KEY`. Without it, drafting is off and staff write from scratch.

---

## 4. Variables

**api** (Variables tab; use the Raw editor to paste them all at once)

| Variable                                                                            | Value                                                                             |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `NODE_ENV`                                                                          | `production`                                                                      |
| `DATABASE_URL`                                                                      | `${{Postgres.DATABASE_URL}}`                                                      |
| `APP_DB_PASSWORD`, `AUTH_DB_PASSWORD`                                               | From step 0                                                                       |
| `APP_DATABASE_URL`                                                                  | The Postgres **private** URL, with user `app_user` and password `APP_DB_PASSWORD` |
| `AUTH_DATABASE_URL`                                                                 | The same, with user `app_auth` and password `AUTH_DB_PASSWORD`                    |
| `AUTH_SECRET`, `ENCRYPTION_KEYS`                                                    | From step 0                                                                       |
| `DASHBOARD_URL`, `PORTAL_URL`                                                       | `https://app.<domain>`, `https://portal.<domain>`                                 |
| `API_PUBLIC_URL`                                                                    | `https://api.<domain>`                                                            |
| `TRUST_PROXY`                                                                       | `true`                                                                            |
| `EMAIL_PROVIDER`, `EMAIL_FROM`                                                      | `resend`, and e.g. `Proof & Batter <hello@<domain>>` on the verified domain       |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`                                           | From step 3                                                                       |
| `STORAGE_PROVIDER`                                                                  | `s3`                                                                              |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | From step 3                                                                       |
| `PAYMENTS_PROVIDER`                                                                 | `stripe`                                                                          |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`                                        | The **test-mode** values from step 3                                              |
| `PRIVACY_URL`, `TERMS_URL`                                                          | Your attorney's hosted pages, when ready                                          |
| `ALERT_EMAILS`                                                                      | Optional; default is every studio admin                                           |

**dashboard** and **portal**

| Variable  | Value                                                          |
| --------- | -------------------------------------------------------------- |
| `API_URL` | The api's private URL, e.g. `http://api.railway.internal:4000` |

**Check:** no variable holds a placeholder, and the Stripe key starts `sk_test_`.

---

## 5. First deploy (this runs the production migrations)

1. Deploy **api**. Its pre-deploy step creates the database roles and applies all 19 migrations, each in its own transaction. Seed data is never loaded in production (on staging, see "Staging" below).
2. Watch the deploy log. You should see `applied 0001_…` through `applied 0019_…`, then `Applied 19 migration(s).` and `Not a staging environment: seed skipped.`
3. Deploy **dashboard** and **portal**.

**Check:** `https://api.<domain>/api/health` answers, and `https://api.<domain>/api/health/ready` answers OK (if it names a problem, fix that before going on).

If a migration fails, the deploy stops and nothing is half-applied. Read the error, fix it, and deploy again.

---

## 6. First studio admin

Studio admin rights can't be granted through the app. In the Postgres service → **Data** → **Query**, run (with your own email and name):

```sql
INSERT INTO users (email, name, platform_role, email_verified)
VALUES ('you@<domain>', 'Your Name', 'studio_admin', true);
```

Then redeploy **api**. When it starts, it emails a one-time temporary password to any studio admin who has no password. Sign in at `https://app.<domain>` with it, create your own password, and set up two-factor when asked.

**If you're ever locked out:** another studio admin can send you a temporary password from the studio's own page under **Clients**. If you are the only admin, run this with your email and redeploy **api**; it emails you a new one:

```sql
DELETE FROM auth.accounts WHERE provider_id = 'credential'
  AND user_id = (SELECT id FROM users WHERE email = 'you@<domain>' AND platform_role = 'studio_admin');
DELETE FROM auth.temp_passwords
  WHERE user_id = (SELECT id FROM users WHERE email = 'you@<domain>' AND platform_role = 'studio_admin');
```

**Check:** you're signed in, two-factor is on, and **Studio → System health** shows the background worker checking in.

---

## 7. Prove each service works (test mode)

Do each of these yourself, with test data only:

- [ ] **Email:** you received your temporary password (step 6). Then in Resend, the webhook shows deliveries.
- [ ] **Storage:** upload a file to a test organization's vault, download it, delete it.
- [ ] **Payments:** connect a test Stripe account to a test organization. Pay a test invoice with card `4242 4242 4242 4242`, then refund it. Both show in the dashboard, and the Stripe webhook page shows the events succeeding.
- [ ] **Calendars** (if set up): connect one calendar and book a test appointment.
- [ ] **Texting** (if set up): send one text to your own phone, then reply STOP.
- [ ] **AI drafting** (if set up): draft one roadmap for a test lead and one Proof Room answer for a test organization; both wait for approval, and every answer sentence cites a vault item.

**Check:** System health shows no rejected webhooks and no server errors.

---

## 8. Backups, monitoring, legal

1. **Restore drill:** wait for the first daily backup. Restore it into a **new** Postgres service, then from your computer (with Postgres 16 client tools installed) run:

   ```bash
   DATABASE_URL=<live admin URL> pnpm --filter @pb/db verify-restore <restored admin URL>
   ```

   Then delete the restored service. See `docs/operations.md` for the full steps.

2. **Uptime check:** in an outside uptime service (UptimeRobot, Better Stack, or similar), add `https://api.<domain>/api/health/ready`, checked every minute or so, alerting you.
3. **Legal:** once `PRIVACY_URL` and `TERMS_URL` are set, open a widget and the portal and see both links.

**Check:** System health shows a passed restore test, and the uptime service shows the check up.

---

## 9. Before the first real client

Work through `docs/launch-checklist.md`. The items that are yours:

- [ ] Daily backups on, and a restore drill passed (step 8).
- [ ] Privacy policy and terms live.
- [ ] Every service you use proved in step 7.
- [ ] Screen-reader pass with a person (VoiceOver on iPhone or Mac, NVDA on Windows).
- [ ] For tax and financial clients: `docs/information-security.md` walked through and recorded in their written security plan.
- [ ] Recommended: an outside penetration test within the first year.

Until all of these are done, use test organizations and test data only.

---

## 10. Turning on live payments (a separate decision)

Do this only after step 9, and only when you decide to.

1. In Stripe, finish account activation (business details, bank account) and turn off **Test mode**.
2. Recreate both webhook endpoints from step 3 in live mode.
3. In the api's variables, replace `STRIPE_SECRET_KEY` with the live key (`sk_live_`) and `STRIPE_WEBHOOK_SECRET` with the two live signing secrets. Redeploy the api.
4. Connected client accounts made in test mode don't carry over: each client organization connects its live Stripe account again from its dashboard.
5. Make one small real payment (for example $1 to a studio invoice) and refund it.

**Check:** the payment and refund appear in the dashboard and in Stripe, and System health shows no rejected webhooks.

---

## If something goes wrong

- **A deploy breaks the app:** in Railway, redeploy the service's previous deployment. The migrations are additive, so earlier code still runs.
- **The database needs to go back:** there are no down migrations. Restore the backup from before the deploy into a new Postgres service, check it with `verify-restore`, then point `DATABASE_URL`, `APP_DATABASE_URL` and `AUTH_DATABASE_URL` at it and redeploy the api. Anything written after that backup is lost, so take a manual backup right before each production deploy.
- **A key may have leaked:** rotate it as in `docs/operations.md` → Keys and rotation.
- **Payments misbehave after going live:** put the test-mode Stripe values back and redeploy the api. Checkout then stops taking real money; existing payments are untouched in Stripe.
