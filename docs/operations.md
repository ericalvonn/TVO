# Running Proof & Batter

What to set up before the first client goes live, and what to do each month and when something breaks. For first-time deployment see `railway.md`.

## Backups

**Daily backups.** Railway backs up Postgres volumes on a schedule. In the Railway project, open the Postgres service → Backups, and turn on **daily** backups (Railway's Pro plan) with at least 7 days kept. (Railway's default daily schedule keeps 6 days; staging uses it. Set 7 or more for production.)

**Nightly copy to Backblaze B2** (Phase 10), in addition to Railway's. A Railway cron service, `backup`, runs at 09:00 UTC (3 a.m. Central standard time, 4 a.m. daylight time). Its settings are recorded in `ops/backup/railway.json`, and it builds from `ops/backup/Dockerfile`. Each run:

- dumps the database with `pg_dump` of the server's own version, encrypts the dump with `BACKUP_ENCRYPTION_KEY` (AES-256-GCM) and uploads it to B2 as `postgres/<time>.dump.enc`. Without the key the dump can't be read; keep the key in your password manager as well as in Railway;
- mirrors the files bucket (R2) under `files/` in B2: it copies what's new or changed and deletes what R2 no longer has. B2 keeps deleted and overwritten versions for 30 days, which covers R2 having no versioning;
- keeps 30 days of dumps: B2's two lifecycle rules (one per folder, set in checklist step 5) hide each dump after 30 days, and delete deleted or replaced files 30 days later;
- records the result where System health and the monitor read it. A failed run exits with an error, so Railway shows it as failed.

The backup service's variables:

| Variable                                   | Value                                                                                                                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                             | `${{Postgres.DATABASE_URL}}` (the administrator connection)                                                                                                             |
| `BACKUP_ENCRYPTION_KEY`                    | `openssl rand -base64 32`, kept in your password manager too                                                                                                            |
| `B2_ENDPOINT`                              | The bucket's S3 endpoint with `https://` in front, e.g. `https://s3.us-east-005.backblazeb2.com`                                                                        |
| `B2_REGION`                                | The region in that endpoint, e.g. `us-west-004`                                                                                                                         |
| `B2_BUCKET`                                | The bucket's exact name, capitals included (staging: `Proof-and-Batter`)                                                                                                |
| `B2_KEY_ID`, `B2_APPLICATION_KEY`          | The application key limited to that bucket                                                                                                                              |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`    | The same as the api's. The endpoint is `https://<account id>.r2.cloudflarestorage.com`, with no `.us.` or other location in it (the bucket is in R2's default location) |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The R2 **read-only** token, not the api's                                                                                                                               |

Change `PG_MAJOR` in the Dockerfile when the database server's major version changes; the job refuses tools newer than the server.

**Restore drill, monthly and before the first client.** Two ways, both record the result on the studio's System health page:

1. **Quick drill** (a fresh backup, restored on the same server):

   ```bash
   DATABASE_URL=<admin URL> pnpm --filter @pb/db restore-drill
   ```

   It runs `pg_dump`, restores the copy into a scratch database, and checks it against the live one: the same migrations and database functions, every table present with at least as many rows, row security still on and forced with the same policies on every table, and, as `app_user`, a member of one organization seeing nothing of another's. Then it drops the copy. Add `--keep` to look at the copy afterwards. Run it from a machine with the Postgres client tools of the **same major version as the database** (a newer `pg_dump` writes settings an older server refuses); it finds `/usr/lib/postgresql/<version>/bin` itself, or set `PG_BIN` to their folder.

2. **Railway's own backups: in-place recovery only, not a drill.** Railway restores a volume backup only over the database it came from ("`backup restore` overwrites the current data"). A drill must never do that to the live database, so this one isn't run. Erica decided on 2026-12-31 to rely on drill 3 instead (see `DECISIONS.md`). Railway's backups stay on as a last resort after a real loss, restored in place. To compare a database that is already restored against the live one, the check is

   ```bash
   DATABASE_URL=<live admin URL> pnpm --filter @pb/db verify-restore <restored admin URL>
   ```

3. **B2 drill** (the restore drill: the nightly copy, restored into a new service): in Railway, add a **new, empty** Postgres service. Then, with the backup service's variables (for example through `railway run --service backup`, on a machine with the version-18 Postgres tools or Docker), run

   ```bash
   RESTORE_URL=<new service's admin URL> APP_DB_PASSWORD=<api's> AUTH_DB_PASSWORD=<api's> pnpm db:restore-from-b2
   ```

   It downloads the newest dump (or the one named with `--key=postgres/…`), decrypts it, creates the database roles on the new server, restores, and runs the same check as `verify-restore`. It refuses a database that already holds tables, and the live database. Delete the new service when done.

Run drill 3 before the first client and monthly, and drill 1 whenever you like. The monitor counts either as a restore test.

The monitor emails the studio when no restore test has passed in 35 days, and, in production, when no nightly B2 backup has succeeded in 36 hours.

**After a real loss:** restore Railway's latest backup (or, if Railway's backups are gone, the B2 copy with drill 3) into a new Postgres service, run `verify-restore` against it, point `DATABASE_URL`, `APP_DATABASE_URL` and `AUTH_DATABASE_URL` at it, and redeploy the API. Run `pnpm db:bootstrap` if the restored server lost the role passwords. Files are unaffected (they're in the bucket).

## Monitoring and alerts

**Health checks.**

| Address                 | What it says                                                                                                                     | Use                           |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------- |
| `GET /api/health`       | The API is up and reaches the database.                                                                                          | Railway's deploy health check |
| `GET /api/health/ready` | Also: a background worker checked in within 10 minutes and no job is stuck for 30. Answers 503 with the failing parts otherwise. | An outside uptime checker     |

**Uptime checker.** Point any outside checker (UptimeRobot, Better Stack, Cronitor; the free tiers are enough) at `https://<api host>/api/health/ready` every 5 minutes, alerting the studio by email or text on two failures in a row. Add `https://<dashboard host>/sign-in` and `https://<portal host>/` too. This is the only check that catches the whole API being down, since the built-in monitor runs inside it.

**Built-in alerts.** Every 5 minutes the API checks for problems and emails each studio admin (or `ALERT_EMAILS`, comma-separated), at most once an hour per problem:

- the background worker stopped checking in (reminders, emails, texts and billing stop);
- jobs overdue by more than 15 minutes, or jobs that gave up after every retry;
- 5 or more webhooks from one provider rejected in an hour (wrong signing secret, or forged events);
- 5 or more server errors in an hour;
- in production: no passed restore test in 35 days, no successful B2 backup in 36 hours, or the legal links not set (daily).

**System health** (Studio → System health) shows the same in one place: worker check-ins, jobs waiting, overdue, retrying and failed (kinds and errors only, never their content), rejected webhooks, server errors by route, alerts sent, the last restore test, the last B2 backup (and the last failed one), which providers are connected, and the legal links.

**Error tracking (Sentry).** With `SENTRY_DSN` set, the API (server errors and failed jobs), the dashboard and the portal (broken pages, in the browser and on the server) each send unexpected errors to their own Sentry project: `pb-api`, `pb-dashboard` and `pb-portal`. Refusals (4xx) aren't sent. `packages/ui/src/reporting.ts` rebuilds every report from a short list of allowed fields, so it never holds who the person is, their IP address, page addresses, requests, cookies or the values of variables, and emails, numbers, links and keys are taken out of messages. Tests check what is really sent. Tracing, logs and session replay are off: they would collect far more, and the free plan allows 5,000 errors a month. To add a field, add it there and to its test.

The dashboard and portal build the DSN into their pages, so redeploy them after changing it. To turn error tracking off, remove `SENTRY_DSN` and redeploy.

Logs are Railway's: JSON lines from the API, with cookies and authorization headers removed.

## When something breaks

| Alert                        | First steps                                                                                                                                                                                                                             |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Background jobs have stopped | Check the API service is running and its logs for "job worker tick failed". Restarting the API restarts the worker. If you run extra API instances with `WORKER=off`, make sure one still has the worker on.                            |
| Jobs running late            | Usually a provider slow or down (email, texting, calendar). Check the provider's status page; jobs retry on their own.                                                                                                                  |
| Jobs gave up                 | System health lists the kind and the last error. Fix the cause (an expired calendar connection, a bounced address, a provider key), then the next scheduled run picks it up. Nothing is resent automatically, so check what was missed. |
| Webhooks rejected            | Compare the provider's signing secret with the API's variable (`RESEND_WEBHOOK_SECRET`, `STRIPE_WEBHOOK_SECRET`, `TWILIO_AUTH_TOKEN` and `API_PUBLIC_URL`). If they match, someone may be sending fake events: they're refused anyway.  |
| Server errors                | The API logs have the stack trace for each one. System health shows which route.                                                                                                                                                        |

**A suspected breach** (someone seeing another organization's records, a leaked key, a lost studio laptop): rotate the affected keys first (the variables in Railway; `ENCRYPTION_KEYS` takes a new first key and keeps the old one so stored tokens still decrypt), end sessions by rotating `AUTH_SECRET`, then use the audit log (Studio → Audit) to see what was viewed or changed, by whom, and when. Tell affected clients promptly; their written information security plans and Texas law (Business and Commerce Code §521.053) set notice duties for some data. Get legal advice on notice.

## Keys and rotation

Every secret lives in Railway variables, never in the repository. Rotate yearly, and at once when someone with access leaves:

- `AUTH_SECRET` (signs sessions; rotating signs everyone out),
- `ENCRYPTION_KEYS` (add a new key first in the list; keep old ones until nothing uses them),
- provider keys: email, Stripe, Twilio, storage, and the database role passwords (`APP_DB_PASSWORD`, `AUTH_DB_PASSWORD`, then redeploy so `db:bootstrap` sets them).

## Checks before each release

```bash
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

CI runs the same on every push. Before launch and after big changes, also run the accessibility audit (`scripts/a11y-audit.cjs`) and the performance check (`scripts/perf-check.cjs`) against a development stack with seed data.
