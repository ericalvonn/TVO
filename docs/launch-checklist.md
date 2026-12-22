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

| Item                                                      | Status            | Evidence                                                                                                                                                                |
| --------------------------------------------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Restore drill built and passing                           | Built and checked | `packages/db/test/phase8.test.ts` (a good copy passes; missing rows, row security switched off and a broken wall are all caught); drill run on the development database |
| Daily backups turned on in Railway                        | **Your step**     | Postgres service → Backups                                                                                                                                              |
| Full drill from a Railway backup, before the first client | **Your step**     | `docs/operations.md` → Restore drill, option 2. It shows on System health once passed                                                                                   |
| Bucket versioning or a 30-day delete rule                 | **Your step**     | `docs/railway.md` → File storage                                                                                                                                        |

## Accessibility

| Item                                                      | Status            | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Automated audit, 390px and desktop                        | Built and checked | `scripts/a11y-audit.cjs`: about 360 screens across studio, four client organizations, three portal personas and every widget; axe WCAG 2.2 AA plus one main heading, no sideways scrolling and 44px targets. Problems found and fixed: spoken names that didn't match visible text (booking days, campaign block buttons, suppression button), missing main headings (People, onboarding), a 32px button, a misused definition list on portal invoices |
| Keyboard-only tasks                                       | Built and checked | `scripts/keyboard-check.cjs`: dashboard sign-in, portal sign-in, booking a notary through the widget. Sign-in buttons were disabled until an email was typed, so keyboard users couldn't find them; fixed                                                                                                                                                                                                                                              |
| Screen reader pass (VoiceOver on iPhone, NVDA on Windows) | **Your step**     | With a person: sign in, book through the widget, register a child for an event, pay an invoice, read a message in the portal. Note anything confusing                                                                                                                                                                                                                                                                                                  |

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

| Item                                                                                   | Status                                                 |
| -------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Email (Resend): sending domain verified, webhook secret set, one sign-in link received | **Your step**                                          |
| Storage (R2, S3 or B2): bucket, key, CORS; one upload and download in staging          | **Your step**                                          |
| Stripe: one test-mode payment and its webhook in staging                               | **Your step**                                          |
| Twilio (only for clients who text): registration approved, one text and a STOP         | **Your step**                                          |
| First studio admin created, two-factor on                                              | **Your step** (`docs/railway.md` → First studio admin) |
| Real client data only after this checklist is complete                                 | **Your step**                                          |
