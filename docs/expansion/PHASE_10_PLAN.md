# Phase 10 plan: staging on Railway

**Status:** Approved by Erica on 2026-12-31 ("Approved, Phase 10 plan with your recommendations"), including every recommendation in section A.

Phase 10 puts the platform on a staging copy at Railway, proves every outside service in test mode, adds independent backups and error tracking, and finishes three features: Stripe Connect (5.18), branded portal domains (5.17) and the keyboard check. Launch is after Phase 10 (`DECISIONS.md`, 2026-12-28).

Staging only. Stripe stays in test mode. Staging holds the fictional seed data and nothing else.

---

## A. Before approval: conflicts and things to decide

**Where the brief and the files differ, or a problem shows up:**

1. **The seed refuses to run on Railway.** The seed and reset commands refuse whenever `NODE_ENV=production`, and staging must run with `NODE_ENV=production` to behave like the real thing. **Proposal:** a staging marker, `PB_ENVIRONMENT=staging`, that only the staging services have. The seed then runs on staging only if both are true: the marker is set, and the database holds no organization the seed didn't create. Production never has the marker, so its guard stays as strong as before, and gains the second check. This changes a safety guard, so it needs your approval.
2. **Seed people can't receive email.** Every seed address is fictional (`@northside.example.org`). On staging the worker would send reminders and campaign emails to them. Those bounce, and bounces hurt your new domain's sending reputation at Resend. **Proposal:** on staging only, email goes only to addresses on `theproofandbatter.com`; anything else is logged and not sent. To test as an owner and a member, you make two forwarding addresses (checklist step 1), and I give you two lines of SQL that point the seed's Northside owner and member at them.
3. **Replies to platform email.** Platform emails (sign-in links, billing, alerts) have no Reply-To today, so a reply goes to the From address. If `hello@` isn't a real mailbox, replies bounce. **Recommendation:** send from `Proof & Batter <info@theproofandbatter.com>`. Replies then land in your Hostinger mailbox, and no code changes. The alternative is `hello@` plus a new reply-to setting pointing at `info@`, a small code change. Each client's own emails already have their own reply-to setting.
4. **Staging addresses.** You asked for `app.` and `portal.theproofandbatter.com`. Those are the production names. **Recommendation:** staging uses `staging-app.`, `staging-portal.` and `staging-api.theproofandbatter.com`, so the real names stay free for launch and nothing gets renamed later. The API needs its own public address for the Stripe and Resend webhooks.
5. **Claude needs an Anthropic account.** Anthropic isn't in your list of accounts. The Claude check needs an Anthropic API key and paid usage, which is a new paid service. **Recommendation:** an Anthropic account with a $20 monthly spend limit. Staging use is pennies. If you'd rather not now, the Claude check moves to "later", and drafting stays off on staging.
6. **Sentry and uptime need accounts.** Sentry's free Developer plan ($0, one user, 5,000 errors a month) and UptimeRobot's free plan ($0, 5-minute checks). Both are new providers, and Sentry adds a dependency (`@sentry/node`, `@sentry/nextjs`). Sentry is set so that it never receives personal details: no email addresses, request bodies, cookies or addresses with sign-in tokens in them.
7. **Railway's Pro plan.** Railway's daily backups need the Pro plan: $20 a month, with $20 of usage included. Staging should fit inside that, so it costs about $20 a month in all; production adds its own usage at launch. Railway is the approved stack, but this is the first paid plan, so please confirm.
8. **Branded domains have a limit.** Railway allows 20 custom domains per service. That's enough at launch scale (under 25 clients, and only Foundation and up). Each client's domain is added by hand in Railway. Past 20, Cloudflare for SaaS (100 domains free, then $0.10 each a month) would replace it, as its own decision.
9. **R2 has no versioning.** The runbook says to turn on versioning or a 30-day delete rule for the files bucket. R2 doesn't keep old versions. The nightly copy to Backblaze B2 (part 3) covers this: B2 keeps each overwritten or deleted file for 30 days.
10. **Smaller fixes, done with the plan:**
    - `docs/railway.md` names `proofandbatter.com` three times. Those become `theproofandbatter.com`; that's every use in the repository.
    - The calendar invites' IDs end in `@proofandbatter`. That isn't a domain, and changing it would orphan invites already sent, so it stays.
    - The runbook says "15 migrations"; there are 16.

**Costs (staging):**

| Item                                                | Cost                      |
| --------------------------------------------------- | ------------------------- |
| Railway Pro, staging usage included                 | about $20 a month         |
| R2 (free tier: 10 GB, plenty for staging)           | $0                        |
| B2 ($6 per TB a month)                              | under $1 a month          |
| Resend (free tier: 3,000 emails a month, 100 a day) | $0                        |
| Sentry Developer plan                               | $0                        |
| UptimeRobot free plan                               | $0                        |
| Anthropic, if approved                              | under $20 a month, capped |

All of it is well under the $150 ceiling.

**Optional, to let me check staging myself:** this session can't reach your domain or Railway's addresses. If you allow `staging-api.`, `staging-app.` and `staging-portal.theproofandbatter.com` in this session's network settings, I can run the health checks and a short browser check against staging myself. Otherwise you run the checks, and I tell you exactly what to look at.

---

## B. Your checklist, in order

Values never go in the repository, in chat, or in a document: only in Railway's variables and your password manager. Where a step says "copy", paste it straight into your password manager.

Steps 1 to 8 can be done now. Step 9, the first deploy, waits for part 1's pull request to merge, because the seed and the email limit need it.

### 1. Hostinger (mail): two test forwarders

1. In Hostinger → Emails → `theproofandbatter.com` → Forwarders, create:
   - `staging-owner@theproofandbatter.com` → `info@theproofandbatter.com`
   - `staging-member@theproofandbatter.com` → `info@theproofandbatter.com`
2. Check that a DMARC record exists: DNS → look for a TXT record named `_dmarc`. If there isn't one, add TXT `_dmarc` with the value `v=DMARC1; p=none; rua=mailto:info@theproofandbatter.com`. Gmail and Yahoo expect one from every sender.

**Check:** an email you send to `staging-owner@` arrives in `info@`.

### 2. Railway: plan, project, database

1. Upgrade to the **Pro** plan (Account → Plans).
2. **New Project** → name it `proof-and-batter`.
3. Railway creates an environment called `production`. Leave it empty. In the environment menu (top), choose **New Environment** → name it `staging` → **Empty environment**. Do everything below in `staging`.
4. **+ New** → **Database** → **PostgreSQL**.
5. Open the Postgres service → **Backups** → turn on **Daily**.

**Check:** the environment menu shows `staging`, and Postgres shows a daily backup schedule.

### 3. Railway: the three services (don't deploy yet)

1. **+ New** → **GitHub Repo** → `ericalvonn/TVO`. Do this three times, renaming the services `api`, `dashboard` and `portal`.
2. For each, open **Settings**:
   - **Source:** branch `main`. Root directory: leave it empty.
   - **Settings:** copied from `apps/api/railway.json`, `apps/dashboard/railway.json` and `apps/portal/railway.json` respectively, because Railway stopped reading those files on 2026-12-01 (done for staging on 2026-12-31 through the Railway CLI, with `PORT` 4000, 3000 and 3001).
3. If Railway starts a deploy on its own, cancel it. It fails without variables, which is harmless.

### 4. Cloudflare R2: the files bucket

1. Cloudflare → **R2** → **Create bucket** → name `pb-staging-files`, location Automatic. Leave public access **off**.
2. Bucket → **Settings** → **CORS Policy** → **Edit** → paste:

   ```json
   [
     {
       "AllowedOrigins": [
         "https://staging-app.theproofandbatter.com",
         "https://staging-portal.theproofandbatter.com"
       ],
       "AllowedMethods": ["PUT"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   Clients' own portal addresses (part 6) don't go in this list: the portal only downloads files, and browsers upload from the dashboard.

3. R2 → **Manage API tokens** → **Create API token** → **Object Read & Write**, applied to **`pb-staging-files` only**. Copy the Access Key ID and Secret Access Key.
4. Create a **second** token: **Object Read only**, `pb-staging-files` only. The backup job uses it, so it can never change your files. Copy both values.
5. Copy your **account ID**, shown on the R2 overview. The endpoint is `https://<account id>.r2.cloudflarestorage.com`. If the token page shows an endpoint with a location in it, such as `.us.`, leave that part out: the bucket is in R2's default location, and R2 refuses requests to the wrong one (`403 AccessDenied`).

   R2 must be turned on first (R2 → **Purchase R2**, which asks for a card; staging stays in the free tier).

### 5. Backblaze B2: the backup bucket

1. B2 → **Buckets** → **Create a Bucket**:
   - Name: e.g. `pb-staging-backups` (B2 names are global; add a few letters if it's taken). Staging's bucket is `Proof-and-Batter`. `B2_BUCKET` must match it exactly, capitals included.
   - Files: **Private**.
   - Default encryption: **Enable** (SSE-B2).
   - Object Lock: leave off.
2. Bucket → **Lifecycle Settings** → **Use custom lifecycle rules**, and add two:
   - File path `postgres/`: days till hide `30`, days till delete `1`. This keeps 30 nightly database copies.
   - File path `files/`: days till hide empty, days till delete `30`. This keeps a deleted or replaced file for 30 days.
3. **Application Keys** → **Add a New Application Key**:
   - Name: `pb-staging-backup-job`.
   - Allow access to: **this bucket only**. Then check the key's row under **Application Keys**: its **Bucket** column must name this bucket. A key made for another bucket, or in another Backblaze login, fails with `404 NoSuchBucket`.
   - Type of access: **Read and Write**.
   - Allow List All Bucket Names: leave unticked.

   Copy the **keyID** and **applicationKey**; B2 shows the key only once.

4. Copy the bucket's **Endpoint**, shown on the Buckets page, e.g. `s3.us-west-004.backblazeb2.com`.

### 6. Resend: the staging key and webhook

1. **API Keys** → **Create API Key** → name `staging`, permission **Sending access**, domain `theproofandbatter.com`. Copy it.
2. **Webhooks** → **Add Endpoint** → `https://staging-api.theproofandbatter.com/api/webhooks/resend`, with every `email.*` event. Copy its **signing secret** (starts `whsec_`).

### 7. Stripe (test mode)

1. Turn on **Test mode** (top right). Every step below is in test mode.
2. **Connect** → get started → **Standard** accounts.
3. **Developers** → **API keys** → copy the **Secret key** (starts `sk_test_`).
4. **Developers** → **Webhooks** → **Add endpoint**, twice, both to `https://staging-api.theproofandbatter.com/api/webhooks/payments`:
   - **Events on your account:** `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `invoice.paid`, `customer.subscription.deleted`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`.
   - **Events on connected accounts:** the same events, plus `account.updated` and `account.application.deauthorized`.

   The dispute and disconnect events are for part 5. Adding them now is fine, because the API ignores events it doesn't handle yet.

5. Copy each endpoint's **signing secret**: platform first, then Connect.

### 8. Railway variables (names only; values come from your password manager)

Make the secrets on your Mac: open **Terminal** and paste each line, one at a time. Each prints a new random value; copy it.

```bash
openssl rand -base64 48
```

That one is for `AUTH_SECRET`.

```bash
openssl rand -hex 24
```

Run that twice: once for `APP_DB_PASSWORD`, once for `AUTH_DB_PASSWORD`.

```bash
openssl rand -base64 32
```

Run that twice: once for `ENCRYPTION_KEYS` (put `k1:` in front of it), and once for `BACKUP_ENCRYPTION_KEY`, used in part 3. Keep that last one safe: without it, the B2 backups can't be opened.

**api** → Variables → **Raw Editor**:

| Variable                                   | Value                                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                 | `production`                                                                                |
| `PB_ENVIRONMENT`                           | `staging` (new, part 1)                                                                     |
| `DATABASE_URL`                             | `${{Postgres.DATABASE_URL}}`                                                                |
| `APP_DB_PASSWORD`, `AUTH_DB_PASSWORD`      | From Terminal                                                                               |
| `APP_DATABASE_URL`, `AUTH_DATABASE_URL`    | Postgres private URL with user `app_user` / `app_auth` and their passwords (runbook step 4) |
| `AUTH_SECRET`, `ENCRYPTION_KEYS`           | From Terminal                                                                               |
| `DASHBOARD_URL`                            | `https://staging-app.theproofandbatter.com`                                                 |
| `PORTAL_URL`                               | `https://staging-portal.theproofandbatter.com`                                              |
| `API_PUBLIC_URL`                           | `https://staging-api.theproofandbatter.com`                                                 |
| `TRUST_PROXY`                              | `true`                                                                                      |
| `EMAIL_PROVIDER`                           | `resend`                                                                                    |
| `EMAIL_FROM`                               | `Proof & Batter <info@theproofandbatter.com>` (or `hello@`, per decision 3)                 |
| `RESEND_API_KEY`, `RESEND_WEBHOOK_SECRET`  | From step 6                                                                                 |
| `STORAGE_PROVIDER`                         | `s3`                                                                                        |
| `S3_ENDPOINT`                              | `https://<account id>.r2.cloudflarestorage.com`                                             |
| `S3_REGION`                                | `auto`                                                                                      |
| `S3_BUCKET`                                | `pb-staging-files`                                                                          |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The **Read & Write** token from step 4                                                      |
| `PAYMENTS_PROVIDER`                        | `stripe`                                                                                    |
| `STRIPE_SECRET_KEY`                        | `sk_test_…` from step 7                                                                     |
| `STRIPE_WEBHOOK_SECRET`                    | Both signing secrets, platform first, joined by a comma                                     |
| `PRIVACY_URL`                              | `https://theproofandbatter.com/privacy`                                                     |
| `TERMS_URL`                                | `https://theproofandbatter.com/terms`                                                       |

**dashboard** and **portal**: `API_URL` = `http://api.railway.internal:4000`.

Added later, when their parts merge:

- **Part 3:** a fourth service, `backup`, built from `ops/backup/Dockerfile` with the settings in `ops/backup/railway.json` (a cron schedule, no public address). Its variables, listed in `docs/operations.md` under "Nightly copy to Backblaze B2", are the read-only R2 token, the `B2_*` values from step 5 and `BACKUP_ENCRYPTION_KEY`.
- **Part 4:** `SENTRY_DSN` on all three services.
- **Claude, if approved:** `ANTHROPIC_API_KEY` on api.

**Check:** no value is a placeholder, and the Stripe key starts `sk_test_`.

### 9. Addresses, first deploy and first admin (after part 1 merges)

1. In each service → **Settings** → **Networking** → **Custom Domain**, add:
   - api: `staging-api.theproofandbatter.com`
   - dashboard: `staging-app.theproofandbatter.com`
   - portal: `staging-portal.theproofandbatter.com`

   Railway shows a DNS record for each, usually a CNAME and sometimes a TXT record. Paste what it shows into this conversation, and I'll write the exact Hostinger records for Claude in your chat to add.

2. Deploy **api**. The log should end with `Applied 17 migration(s).` and the seed loading (staging, deployed before part 3, shows `applied 0017_phase10_backups.sql` on its next deploy). Then deploy **dashboard** and **portal**.
3. In Postgres → **Data** → **Query**, run the first-admin SQL I give you (runbook step 6, with your email). Then sign in at `https://staging-app.theproofandbatter.com` and set up two-factor.

**Check:** `https://staging-api.theproofandbatter.com/api/health/ready` says OK, you're signed in with two-factor, and System health shows the worker checking in.

### Later steps

These happen as their parts merge:

- Sentry and UptimeRobot accounts (part 4);
- adding the backup service (part 3);
- an Anthropic key (if approved);
- the D&B and Experian applications (part 7).

---

## C. What Claude builds

Each part below is its own branch and pull request, which you approve before it merges. Merging into `main` deploys to staging only; the `production` environment stays empty until launch. Times are my working days, not yours.

| #   | Part                                | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Approx. time                          | What you do                                                                                 |
| --- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------- | ------------------------------------------------------------------------------------------- |
| 0   | **This plan** (docs only)           | Records the 2026-12-31 decisions, fixes the domain in `docs/railway.md`, refreshes the branch table                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Done with this PR                     | Approve                                                                                     |
| 1   | **Staging support**                 | `PB_ENVIRONMENT=staging`: the seed runs on staging under the two conditions in A1, and email goes only to `theproofandbatter.com` addresses. The runbook gets a staging section, the 16-migration count, the new Stripe events and the domain. Tests that production still refuses the seed                                                                                                                                                                                                                                                                                                                                                                              | 1 day                                 | Checklist steps 1–9                                                                         |
| 2   | **Live test-mode checks**           | Runs runbook step 7 on staging with you: sign-in email arrives; R2 upload, download and delete; Stripe test payment, full refund, partial refund (after part 5) and both webhooks; Claude if approved. Results recorded in the launch checklist. Texting (needs carrier registration, days) and calendars (a Google OAuth client, about an hour of your time) are listed as later                                                                                                                                                                                                                                                                                        | 0.5–1 day, plus about 1 hour of yours | Click through the checks with me                                                            |
| 3   | **Backups to B2**                   | A nightly Railway cron service at 3:00 a.m. Central. It takes a Postgres dump with the same-version tools the restore drill uses, encrypts it with `BACKUP_ENCRYPTION_KEY` (AES-256) and uploads it to B2, then copies new and changed R2 files to B2. B2 also encrypts at rest and keeps 30 days. The R2 key it uses is read-only, and its B2 key reaches only that bucket. Each run is recorded where System health already looks, and the monitor alerts if none succeeds in 36 hours. Adds a "restore from B2" command, and the restore drill runs both ways: Railway's backup and the B2 copy, each into a new Postgres service, each checked with `verify-restore` | 2–3 days                              | Add the backup service and its variables; run the drill with me                             |
| 4   | **Sentry and uptime**               | Error reporting from the API, dashboard and portal, with personal details stripped before anything leaves: no emails, bodies, cookies or token-bearing addresses. Off when `SENTRY_DSN` isn't set. Uptime monitors on `/api/health/ready`, the dashboard sign-in page and the portal                                                                                                                                                                                                                                                                                                                                                                                     | 1 day                                 | Create the two free accounts; paste `SENTRY_DSN`; add three monitors from a list I give you |
| 5   | **Stripe Connect (5.18)**           | **Partial refunds:** recorded against the payment, the invoice shows what was refunded, and only a full refund reopens it. **Disputes:** the payment and invoice show "Disputed"; the owner and studio are emailed; a won dispute clears the flag, a lost one marks the amount refunded. **Offboarding:** when a client disconnects their Stripe account, or the studio offboards them, payments stop cleanly, open checkout links stop working, and the Money page says so. One additive migration. No platform fee                                                                                                                                                     | 2–3 days                              | Test a dispute and a partial refund in Stripe test mode with me                             |
| 6   | **Branded portal domains (5.17)**   | A studio screen to add a client's domain (Foundation and up only), with the DNS records to give the client. The worker checks the records. Only after verification does the portal answer for that domain, and every page still runs under that organization's row security: the address alone never grants access. Sign-in and the browser upload rule (R2 CORS) learn the new domain. New table `org_domains`, justified in the audit (5.17). Adding the domain in Railway and R2 is a manual step per client, shown on the screen. Tested on staging with `demo-portal.theproofandbatter.com` for the seed's Northside organization                                   | 3–4 days                              | Add the test domain in Railway, plus its DNS record through Claude in your chat             |
| 7   | **Bureau applications** (docs only) | A list of what you send D&B and Experian, and the questions to ask them (below). No reporting is built or sent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 0.5 day                               | Send the applications; tell me their answers                                                |
| 8   | **Keyboard check re-run**           | Runs `scripts/keyboard-check.cjs` on production builds, fixes nothing silently, records the result. Any bug found becomes its own proposed change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | 0.5 day                               | Nothing                                                                                     |

**Total:** about 11–14 working days. That's more than the roadmap's 7–10, mainly because of the B2 backups. Parts 1, 3, 4, 5, 6 and 8 can be built while you work through the checklist; part 2 waits for staging to be up.

### Part 7 detail: what to send the bureaus

**What both will ask for:**

- The legal name: The Village Oasis LLC, doing business as Proof & Batter.
- The address: 13211 Arbor Villa Ln., Houston, TX 77044.
- Website, phone, a contact person and your EIN. Give the EIN to them directly; the platform never stores it.
- Your D-U-N-S number. D&B gives one free if you don't have one.
- **What you'd report:** whether your clients, as businesses, pay Proof & Batter's invoices on time. That's net terms, the amount owed, and days early or late each month. Under 25 accounts at the start.
- **How:** a monthly file, which the platform would build and you approve before anything is sent.

**Questions for both:**

1. Can we report only the clients who have agreed in writing, or must we report every account (full-file)? This is the open decision.
2. Is there a minimum number of accounts or months of history before we can start?
3. What file format, and how often? Monthly? By upload or through a portal?
4. Is there any cost, contract or membership?
5. What are our duties when a client disputes something we reported, and how fast must we answer?
6. What security or audit requirements do you have for furnishers? (We never store bank or card numbers; payments go through Stripe.)
7. **To Experian:** does the membership's full-file rule apply to a business-services firm reporting its own clients?
8. **To D&B:** does the Trade Exchange program accept a firm reporting under 25 accounts?

Equifax isn't on the list: it needs at least 500 trade records from a firm that isn't a licensed lender.

---

## D. What could go wrong

| Risk                                                 | What happens                                                    | How it's handled                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| A staging email reaches a fictional address          | Bounces hurt the domain's sending reputation                    | Part 1 limits staging mail to `theproofandbatter.com`; until it merges, nothing is deployed                                                       |
| The seed's new staging path runs on production       | Fictional data mixed into real data                             | Two conditions: the staging marker (production never has it) and no non-seed organization in the database. A test proves production still refuses |
| `BACKUP_ENCRYPTION_KEY` is lost                      | The B2 backups can't be opened; Railway's own backups still can | You keep it in your password manager; the drill proves you have it, monthly                                                                       |
| A secret pasted in the wrong place                   | A key leaks                                                     | Values go only into Railway and your password manager. If one leaks, rotate it (runbook, "Keys and rotation")                                     |
| DNS records mistyped at Hostinger                    | A staging address doesn't load                                  | I give the exact records; Railway shows a green check once they're right                                                                          |
| Stripe webhook secrets swapped or in the wrong order | Webhooks are rejected                                           | System health shows rejected webhooks; fix the order and redeploy                                                                                 |
| A Railway deploy fails                               | The service keeps running the previous version                  | Read the log, fix, redeploy; migrations are each one transaction                                                                                  |
| More than 20 branded domains                         | Railway refuses the 21st                                        | Not expected at launch scale; Cloudflare for SaaS is the next step, as its own decision                                                           |
| A dispute arrives before part 5 merges               | It's ignored; the payment still looks paid                      | Staging only, test mode; part 5 adds handling before launch                                                                                       |
| Sentry receives personal details                     | Privacy leak to a third party                                   | Scrubbing before send, and a test that checks what would be sent                                                                                  |

## E. What stays the same

- No live payments, no production deploy, no real client data.
- No new tables except `org_domains` (5.17). Part 5's migration only adds columns or values to existing money tables.
- Nothing changes in `sites/acts` or the live marketing site.
- Branches marked "needs approval" stay untouched.
