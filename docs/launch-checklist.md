# Launch checklist

Phase 8 is done when every item passes. **Built and checked** items were verified in development on 2026-12-22 with seed data only. **Your step** items happen in Railway, with real providers or with people, and can't be done from the codebase. Tick them off here as they're done.

## Security review

| Item                                                                  | Status            | Evidence                                                                                                             |
| --------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------------------------------------- |
| Org walls in Postgres, with cross-org tests                           | Built and checked | 2,076 database tests pass, including every table × role × other organization (`packages/db/test/rls-matrix.test.ts`) |
| Every private API route refuses visitors                              | Built and checked | `apps/api/test/security.test.ts` walks all 150+ routes                                                               |
| Cross-site requests refused                                           | Built and checked | Same file, "cross-site requests"; checked through the dashboard's proxy too                                          |
| No SSNs, bank or card numbers kept                                    | Built and checked | API-wide check, tested on notes and forms                                                                            |
| 2FA for studio admins, owners, managers                               | Built and checked | Phase 0 and 1 tests                                                                                                  |
| Audit log; owners can read theirs                                     | Built and checked | Phase 1 and 8 tests; Activity log screen                                                                             |
| Dependencies have no known vulnerabilities                            | Built and checked | `pnpm audit`, production and development                                                                             |
| No secrets in the repository                                          | Built and checked | Secret scan of tracked files                                                                                         |
| Findings written up                                                   | Built and checked | `docs/security-review.md`                                                                                            |
| Real keys only in Railway variables, rotated from any used in testing | **Your step**     | `docs/operations.md` → Keys and rotation                                                                             |

## Backups and restore

| Item                                                  | Status            | Evidence                                                                                                                                                                |
| ----------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restore drill built and passing                       | Built and checked | `packages/db/test/phase8.test.ts` (a good copy passes; missing rows, row security switched off and a broken wall are all caught); drill run on the development database |
| Daily backups turned on in Railway                    | **Your step**     | Postgres service → Backups                                                                                                                                              |
| B2 restore drill, before the first client and monthly | **Your step**     | `docs/operations.md` → Restore drill, option 3 (passed on staging 2026-12-31). It shows on System health once passed                                                    |
| Bucket versioning or a 30-day delete rule             | **Your step**     | `docs/railway.md` → File storage                                                                                                                                        |

## Accessibility

| Item                                                      | Status            | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| --------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Automated audit, 390px and desktop                        | Built and checked | `scripts/a11y-audit.cjs`: 354 screens across studio, four client organizations, three portal personas and every widget; axe WCAG 2.2 AA plus one main heading, no sideways scrolling and 44px targets. Problems found and fixed: spoken names that didn't match visible text (booking days, campaign block buttons, suppression button), missing main headings (People, onboarding), a 32px button, a misused definition list on portal invoices |
| Keyboard-only tasks                                       | Built and checked | `scripts/keyboard-check.cjs`: dashboard sign-in, portal sign-in, booking a notary through the widget. Sign-in buttons were disabled until an email was typed, so keyboard users couldn't find them; fixed                                                                                                                                                                                                                                        |
| Screen reader pass (VoiceOver on iPhone, NVDA on Windows) | **Your step**     | With a person: sign in, book through the widget, register a child for an event, pay an invoice, read a message in the portal. Note anything confusing                                                                                                                                                                                                                                                                                            |

## Performance

| Item                                                         | Status            | Evidence                                                                                                                                                                                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Busiest API calls under 300 ms (p95) at a busy client's size | Built and checked | `scripts/perf-check.cjs` with 5,000 contacts, 2,000 cases, 20,000 notes and 3,000 messages: briefing 96 ms, contacts 9 ms, search 27 ms, one contact 83 ms, cases 17 ms, inbox 25 ms, duplicates 67 ms, widgets under 5 ms. Before the fixes the briefing took 2.2 s, the inbox 0.9 s and staff screens up to 2 s per query |
| Widgets small                                                | Built and checked | Largest 7.1 KB gzipped (budget 40 KB)                                                                                                                                                                                                                                                                                       |
| Indexes for every lookup                                     | Built and checked | Migration 0014                                                                                                                                                                                                                                                                                                              |

## Data export

| Item                                                  | Status            | Evidence                                                                                                               |
| ----------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Full export covers every client table                 | Built and checked | Test fails if a table is neither exported nor excluded with a reason; per-table row counts match for two organizations |
| Owners only, audited, no secrets in the file          | Built and checked | `apps/api/test/phase8.test.ts`                                                                                         |
| One real export opened in a spreadsheet by the studio | **Your step**     | Settings → Export on a seed organization in staging                                                                    |

## Legal pages

| Item                                                     | Status            | Evidence                                                                                               |
| -------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------ |
| Links in every footer, sign-in screen, portal and widget | Built and checked | Checked by the audit with example links; each organization can add its own privacy link                |
| Outline for the attorney                                 | Built and checked | `docs/data-inventory.md`                                                                               |
| Privacy policy and terms written and hosted              | **Your step**     | Then set `PRIVACY_URL` and `TERMS_URL`. Until both are set the studio gets a daily alert in production |
| Tax and financial clients: plan fit documented           | Built and checked | `docs/information-security.md`                                                                         |

## Monitoring and alerts

| Item                                                                                                        | Status            | Evidence                                                                               |
| ----------------------------------------------------------------------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------- |
| Readiness check (database, worker, stuck jobs)                                                              | Built and checked | `/api/health/ready`; tests                                                             |
| Alerts: worker stopped, late or failed jobs, rejected webhooks, server errors, restore overdue, legal links | Built and checked | Tests send each once and not again within the hour                                     |
| System health page                                                                                          | Built and checked | Studio → System health                                                                 |
| Outside uptime checker on `/api/health/ready`                                                               | **Your step**     | `docs/operations.md` → Monitoring                                                      |
| A test alert received by the studio                                                                         | **Your step**     | Stop the worker for 15 minutes in staging (`WORKER=off`) and confirm the email arrives |

## Real providers (before the first client)

| Item                                                                                   | Status                                                                                                                                    |
| -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Email (Resend): sending domain verified, webhook secret set, one sign-in link received | Sign-in link received on staging 2027-01-01. Webhook secret: **your step**                                                                |
| Storage (R2, S3 or B2): bucket, key, CORS; one upload and download in staging          | Upload and download passed on staging 2027-01-01 (R2). Production bucket and key: **your step**                                           |
| Stripe: one test-mode payment and its webhook in staging                               | Passed on staging 2027-01-01: a client connected its own account, a customer paid it, a client paid the studio, and a refund was recorded |
| Twilio (only for clients who text): registration approved, one text and a STOP         | **Your step**                                                                                                                             |
| First studio admin created, two-factor on                                              | Done on staging 2027-01-01. Production: **your step** (`docs/railway.md` → First studio admin)                                            |
| Real client data only after this checklist is complete                                 | **Your step**                                                                                                                             |

## What is simulated, and not production-ready until tested live

Development and tests use stand-ins for every outside service. Each real adapter is written against the provider's documented API and tested with recorded or mocked responses. The last column says what has also been tried against the real service. Every stand-in refuses to start in production.

| Service                                | Stand-in (development and tests)                        | Real adapter                                                                                                | Live test done                                                          |
| -------------------------------------- | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Email                                  | Console (prints to the log) and in-memory               | Resend                                                                                                      | Staging 2027-01-01: sign-in link received                               |
| File storage                           | Local disk and in-memory                                | S3-compatible (R2, S3, B2), signed with AWS Signature V4; verified against AWS's published signing examples | Staging 2027-01-01: upload and download on R2                           |
| Payments                               | In-memory, with a test checkout page (development only) | Stripe (Connect Standard, hosted checkout)                                                                  | Staging 2027-01-01, test mode; live payments stay off until you approve |
| Texting                                | In-memory                                               | Twilio                                                                                                      | No                                                                      |
| Calendars                              | Built-in test calendar                                  | Google Calendar, Microsoft 365                                                                              | No                                                                      |
| Drafting (roadmap, Proof Room answers) | Test drafter                                            | Claude API                                                                                                  | No                                                                      |

The widgets, dashboard and portal have few unit tests of their own. Since 2026-12-28, end-to-end tests (`pnpm e2e`) cover eight main flows in a real browser against the development stand-ins; other screens are covered by the API tests, the accessibility audit and the keyboard checks.

## Pre-merge verification (2026-12-22)

- Full test suite: 2,359 tests, all passing, none skipped (database 2,076, API 203, providers 75, UI 5).
- Lint, formatting, typecheck (8 packages) and production builds (dashboard, portal, widgets): pass. CI passes.
- Migrations: all 15 apply to a brand-new database, a second run applies none, the seed loads, and row security is on and forced on all 76 application tables. The restore drill passes on that database.
- Dependencies: `pnpm audit` finds no known vulnerabilities (production and development).
- Secrets: a scan of the full git history finds no keys, tokens or private keys; the only match is AWS's documented example key in the signing test.
- Seed and test data: fictional names, reserved example domains and 555-01xx phone numbers only.

## Phase 9 re-run (2026-12-28, `main` at `6e113fc` plus the Phase 9 branch)

- Full test suite: 2,507 tests, all passing (database 2,215, API 212, providers 75, UI 5). Lint, formatting and typecheck pass.
- End-to-end: 13 tests, all passing, three runs in a row from a fresh database (about 30 seconds each). The eight flows, plus the three with public screens repeated at 390px.
- Row security: enabled and forced on all 80 application tables. CI now prints this in its summary and fails if a table lacks it.
- Accessibility audit: 350 screens on production builds, no axe (WCAG 2.2 AA) violations. 4 problems on 3 screens, **not yet fixed** (each needs its own approved change):
  - the portal's giving page (`/[org]/give`) has no main heading, at both widths;
  - the studio's organization page scrolls sideways at 390px when the organization has assistants or extras: that table doesn't stack on phones like the others.
- Keyboard check (`scripts/keyboard-check.cjs`): not re-run.
- Performance: every API call within budget at a busy client's size (briefing 104 ms at p95, slowest); largest widget 7.1 KB gzipped.
- The `site/` folder of widget test pages named in earlier instructions isn't in the repository; the audit now checks the portal's public pages, which embed the booking, events and donation widgets. The diagnostic, newsletter and request widgets are only checked through a site folder.
