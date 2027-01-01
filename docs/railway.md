# Railway setup

For the launch in order, with a check after each step, see `docs/launch-runbook.md`.

Phase 0 ships configuration only. Nothing has been created on Railway yet.

## 1. Project and database

1. Create a Railway project and add **PostgreSQL** (version 16 or later).
2. Connect this GitHub repository.

## 2. Services

Create three services from the repository. Railway stopped reading `railway.json` files ("Config as code") on 2026-12-01. Each file is now the record of its service's settings: copy them onto the service under **Settings** (build command, watch paths, pre-deploy command, start command, health check path, restart policy). Also set `PORT`: `4000` on api (the apps call `http://api.railway.internal:4000`), `3000` on dashboard and `3001` on portal. Leave the root directory as the repository root (the packages are shared). If you change a `railway.json`, change the service's settings to match.

| Service   | Settings from                 | Public domain                                       |
| --------- | ----------------------------- | --------------------------------------------------- |
| api       | `apps/api/railway.json`       | Optional (the apps reach it privately)              |
| dashboard | `apps/dashboard/railway.json` | e.g. `app.theproofandbatter.com`                    |
| portal    | `apps/portal/railway.json`    | e.g. `portal.theproofandbatter.com`                 |
| backup    | `ops/backup/railway.json`     | None (a nightly cron job; see `docs/operations.md`) |

## 3. Variables

**api**

| Variable                              | Value                                                                                                                                                          |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                            | `production`                                                                                                                                                   |
| `DATABASE_URL`                        | `${{Postgres.DATABASE_URL}}` (used only by the pre-deploy step)                                                                                                |
| `APP_DB_PASSWORD`, `AUTH_DB_PASSWORD` | Two different random strings of 32+ characters                                                                                                                 |
| `APP_DATABASE_URL`                    | Postgres private URL, with user `app_user` and `APP_DB_PASSWORD`                                                                                               |
| `AUTH_DATABASE_URL`                   | Postgres private URL, with user `app_auth` and `AUTH_DB_PASSWORD`                                                                                              |
| `AUTH_SECRET`                         | `openssl rand -base64 48`                                                                                                                                      |
| `ENCRYPTION_KEYS`                     | `k1:` followed by `openssl rand -base64 32`                                                                                                                    |
| `DASHBOARD_URL`, `PORTAL_URL`         | The public URLs above                                                                                                                                          |
| `TRUST_PROXY`                         | `true`                                                                                                                                                         |
| `EMAIL_PROVIDER`                      | Must be set to a real provider. The API refuses to start in production without one.                                                                            |
| `STORAGE_PROVIDER`                    | `s3`, with `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (see below). The API refuses to start in production without it. |
| `PRIVACY_URL`, `TERMS_URL`            | Proof & Batter's hosted privacy policy and terms of use (https)                                                                                                |
| `ALERT_EMAILS`                        | Optional: where alerts go. Default: every studio admin                                                                                                         |
| `API_PUBLIC_URL`                      | The api's public URL (used for webhooks)                                                                                                                       |

Provider variables for email, payments, texting, calendars and drafting are listed in `apps/api/.env.example`.

**dashboard** and **portal**

| Variable  | Value                                                                  |
| --------- | ---------------------------------------------------------------------- |
| `API_URL` | The api service's private URL, e.g. `http://api.railway.internal:4000` |

All three also take `SENTRY_DSN` (optional), each with its own Sentry project's DSN. Unset: no error tracking.

Keep every secret in Railway variables. Never commit them.

## 4. What happens on deploy

The api's pre-deploy step runs `pnpm db:bootstrap && pnpm db:migrate && pnpm db:seed-staging`. That creates the database roles if needed, sets their passwords, and applies new migrations. Seed data is never loaded in production: the seed command refuses to run there, and the last step does nothing. The one exception is a staging environment with `PB_ENVIRONMENT=staging`: it loads the fictional seed once, into an empty database (see "Staging first" in `docs/launch-runbook.md`).

## 5. First studio admin

Studio admin rights can't be granted through the app. After the first deploy, an operator connects with the Railway database URL and runs:

```sql
INSERT INTO users (email, name, platform_role, email_verified)
VALUES ('you@theproofandbatter.com', 'Your Name', 'studio_admin', true);
```

That person then signs in at the dashboard and sets up two-factor.

## File storage

Create a private bucket (Cloudflare R2 is the cheapest; AWS S3 and Backblaze B2 work the same way) and an access key limited to that bucket. Add the dashboard and portal URLs to the bucket's CORS rules for `PUT` with the `content-type` header, so browsers can upload straight to it. Turn on versioning or a 30-day delete rule, so a deleted file can be recovered.

## Before the first client goes live

Work through `docs/launch-checklist.md`. The parts done in Railway:

- Turn on daily backups for the Postgres service (Backups tab), then run the full restore drill in `docs/operations.md`.
- Add an outside uptime check on `https://<api>/api/health/ready`.
- Set `PRIVACY_URL` and `TERMS_URL`. Until they are set, the studio gets a daily alert.
